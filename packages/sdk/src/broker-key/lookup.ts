/**
 * The broker's key, voted from its sources: each one is asked once, all at
 * once, and a key is used once enough of them name it that no other key could
 * still outvote it. Nothing is pinned, cached or fallen back on: sources that
 * disagree with no key final give `mismatch`, too few answers give `failed`.
 */
import { deferred, throwIfAborted } from '../client/async';
import { notifyAll } from '../client/listeners';
import { RegbyError } from '../protocol/errors';
import { resolveNip05 } from './nip05';
import { readProfileAbout } from './profile';
import { checkBrokerSources } from './sources';
import { tallyBrokerKey } from './tally';
import type { BrokerKey, BrokerKeyLookup, BrokerKeyOptions, BrokerSource, LabelledAnswer, SettledBrokerKey } from './types';

/** Two sources must agree: one compromised domain or profile cannot swap the key. */
export const DEFAULT_BROKER_QUORUM = 2;
export const DEFAULT_BROKER_SOURCE_TIMEOUT_MS = 8_000;

/** The per-source deadline `options` asks for, checked before anything is asked. */
function sourceTimeoutMs(options: BrokerKeyOptions): number {
  const timeoutMs = options.timeoutMs ?? DEFAULT_BROKER_SOURCE_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs must be a positive number of ms');
  return timeoutMs;
}

function ask(source: BrokerSource, signal: AbortSignal, timeoutMs: number, options: BrokerKeyOptions): Promise<string | null> {
  switch (source.kind) {
    case 'nip05':
      return resolveNip05(source.address, { signal, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
    case 'profile':
      return readProfileAbout(source.npub, source.relays, {
        // Half the deadline once connected, so the relays that did answer
        // are read before it even when one never finishes.
        maxWait: timeoutMs / 2,
        signal,
        ...(options.pool === undefined ? {} : { pool: options.pool }),
      });
  }
}

/**
 * The hex key `source` names, or null on any failure, once `signal` aborts,
 * or past `timeoutMs`. The deadline holds even for a `fetch` or pool that
 * ignores its signal.
 */
export async function resolveBrokerSource(source: BrokerSource, options: BrokerKeyOptions = {}): Promise<string | null> {
  const { signal } = options;
  if (signal?.aborted === true) return null;
  const timeoutMs = sourceTimeoutMs(options);
  const deadline = new AbortController();
  const stop = (): void => deadline.abort();
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener('abort', stop, { once: true });
  const ended = new Promise<null>((resolve) => {
    deadline.signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  try {
    return await Promise.race([ask(source, deadline.signal, timeoutMs, options), ended]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

const sameVerdict = (a: BrokerKey, b: BrokerKey): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Ask every source at once and tally as each answers. A `resolved` verdict
 * may still gain names in `against` or `unanswered` as late sources answer or
 * reach their deadline; its key never changes. Throws a `TypeError` for
 * sources `checkBrokerSources` refuses.
 */
export function lookupBrokerKey(sources: readonly BrokerSource[], options: BrokerKeyOptions = {}): BrokerKeyLookup {
  const quorum = options.quorum ?? DEFAULT_BROKER_QUORUM;
  checkBrokerSources(sources, quorum);
  const timeoutMs = sourceTimeoutMs(options);
  const controller = new AbortController();
  const stop = (): void => {
    controller.abort();
    options.signal?.removeEventListener('abort', stop);
  };
  if (options.signal?.aborted === true) stop();
  options.signal?.addEventListener('abort', stop, { once: true });

  const answers: LabelledAnswer[] = sources.map(({ label }) => ({ label, answer: { status: 'pending' } }));
  const listeners = new Set<() => void>();
  let snapshot = tallyBrokerKey(answers, quorum);

  const asked = sources.map((source, index) =>
    resolveBrokerSource(source, { ...options, timeoutMs, signal: controller.signal }).then((pubkey) => {
      if (controller.signal.aborted) return;
      answers[index] = { label: source.label, answer: pubkey === null ? { status: 'failed' } : { status: 'named', pubkey } };
      const next = tallyBrokerKey(answers, quorum);
      if (sameVerdict(next, snapshot)) return;
      snapshot = next;
      notifyAll(listeners);
    }),
  );
  // Every answer is in: nothing is left to stop, so let go of the caller's signal.
  void Promise.all(asked).then(() => options.signal?.removeEventListener('abort', stop));

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stop,
  };
}

/**
 * The verdict as soon as it is settled: the first `resolved`, or `mismatch`
 * or `failed`. Sources still out are then dropped, so a late outvoted or
 * failed source is not reported; `lookupBrokerKey` keeps listening for it.
 * Rejects with `aborted` when `signal` aborts first, and with a `TypeError`
 * for sources `checkBrokerSources` refuses.
 */
export async function resolveBrokerKey(sources: readonly BrokerSource[], options: BrokerKeyOptions = {}): Promise<SettledBrokerKey> {
  const { signal } = options;
  throwIfAborted(signal);
  const lookup = lookupBrokerKey(sources, options);
  const settled = deferred<SettledBrokerKey>();
  const check = (): void => {
    const verdict = lookup.getSnapshot();
    if (verdict.status !== 'resolving') settled.resolve(verdict);
  };
  const abort = (): void => settled.reject(new RegbyError('aborted', { cause: signal?.reason }));
  const unsubscribe = lookup.subscribe(check);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await settled.promise;
  } finally {
    unsubscribe();
    lookup.stop();
    signal?.removeEventListener('abort', abort);
  }
}
