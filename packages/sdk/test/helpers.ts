import { createRegbyClient, generateLocalSigner, type CodeSession, type CodeSnapshot, type RegbyClient, type RegbyClientOptions } from '../src/client/index';
import { createFakeBroker, createMemoryNetwork, type FakeBroker, type MemoryNetwork, type MemoryNetworkOptions } from '../src/testing/index';
import { deferred } from '../src/client/async';
import type { RegbySigner } from '../src/types';

export interface Harness {
  network: MemoryNetwork;
  broker: FakeBroker;
  client: (options?: Partial<RegbyClientOptions>) => RegbyClient;
  cleanup: () => void;
}

export interface HarnessOptions {
  network?: MemoryNetworkOptions;
  clock?: () => number;
}

/** Memory relays, a started fake broker, and a factory for clients wired to both. */
export async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const clock = options.clock;
  const network = createMemoryNetwork({ ...options.network, ...(clock === undefined ? {} : { clock }) });
  const broker = createFakeBroker({ network, ...(clock === undefined ? {} : { clock }) });
  await broker.start();
  const clients: RegbyClient[] = [];
  return {
    network,
    broker,
    client: (overrides = {}) => {
      const client = createRegbyClient({
        signer: generateLocalSigner(),
        broker: { pubkey: broker.pubkey },
        relays: network.relays,
        clientName: 'regby-sdk-test',
        pool: network.pool(),
        ...(clock === undefined ? {} : { clock }),
        ...overrides,
        // After the overrides, so a test's own timeouts add to these instead of replacing them.
        timeouts: { requestMs: 2_000, challengeWaitMs: 50, ...overrides.timeouts },
      });
      clients.push(client);
      return client;
    },
    cleanup: () => {
      for (const client of clients) client.close();
      broker.stop();
    },
  };
}

/** A signer that only speaks NIP-04, as some extensions. */
export function nip04Only(signer: RegbySigner = generateLocalSigner()): RegbySigner {
  return { pubkey: signer.pubkey, signEvent: (t) => signer.signEvent(t), nip04: signer.nip04, nip44: null };
}

/** A signer that only speaks NIP-44, as signers that dropped NIP-04. */
export function nip44Only(signer: RegbySigner = generateLocalSigner()): RegbySigner {
  return { pubkey: signer.pubkey, signEvent: (t) => signer.signEvent(t), nip04: null, nip44: signer.nip44 };
}

/**
 * A signer whose signature on any of `kinds` waits for `release()`, as an
 * extension prompt the user has not answered yet. `asked` settles once one
 * is waiting.
 */
export function heldSigner(kinds: readonly number[]): { signer: RegbySigner; asked: Promise<void>; release: () => void } {
  const base = generateLocalSigner();
  const asked = deferred<undefined>();
  const released = deferred<undefined>();
  const signer: RegbySigner = {
    pubkey: base.pubkey,
    nip04: base.nip04,
    nip44: base.nip44,
    signEvent: async (template) => {
      if (kinds.includes(template.kind)) {
        asked.resolve(undefined);
        await released.promise;
      }
      return base.signEvent(template);
    },
  };
  return { signer, asked: asked.promise, release: () => released.resolve(undefined) };
}

/** Resolves with the first snapshot that `accept` takes. */
export function waitForSnapshot(session: CodeSession, accept: (snapshot: CodeSnapshot) => boolean, ms = 2_000): Promise<CodeSnapshot> {
  return new Promise((resolve, reject) => {
    const check = (): boolean => {
      const snapshot = session.getSnapshot();
      if (!accept(snapshot)) return false;
      clearTimeout(timer);
      unsubscribe();
      resolve(snapshot);
      return true;
    };
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`snapshot never matched; last: ${JSON.stringify(session.getSnapshot())}`));
    }, ms);
    const unsubscribe = session.subscribe(() => void check());
    check();
  });
}

export const settle = (ms = 50): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What was raised on a task of its own while `run` lasted: where the SDK
 * puts an app listener's error. Held back from vitest, which fails the run
 * on any uncaught error.
 */
export async function uncaughtDuring(run: () => Promise<void>): Promise<unknown[]> {
  const caught: unknown[] = [];
  const keep = (err: unknown): void => {
    caught.push(err);
  };
  const vitest = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', keep);
  try {
    await run();
    await settle();
  } finally {
    process.off('uncaughtException', keep);
    for (const listener of vitest) process.on('uncaughtException', listener);
  }
  return caught;
}
