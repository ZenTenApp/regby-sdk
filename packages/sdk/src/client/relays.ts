/**
 * Relay access for the client: connect and AUTH before reading, publish with
 * an honest accepted count. Every step is bounded, because each one has hung
 * in production:
 *   - the DM relays answer a REQ sent before AUTH with an empty EOSE instead
 *     of `auth-required`, so a reactive `onauth` alone never sees the reply;
 *   - nostr-tools caches a relay's AUTH promise, and a signer that throws
 *     leaves it pending forever, wedging every later publish on that socket;
 *   - a publish to a relay that never connected resolves or rejects with a
 *     `connection failure` string, which must not count as accepted.
 */
import type { Event as NostrEvent } from 'nostr-tools/pure';

import type { RelayFailure } from '../protocol/errors';
import { TimeoutError, delay, withTimeout } from './async';
import type { AuthSigner, PoolRelay, RegbyLogger, RegbyPool, RegbyTimeouts } from './types';

const CHALLENGE_POLL_MS = 100;

function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : '';
}

/** nostr-tools' wording before a relay's challenge lands: a retry, not a refusal. */
function isMissingChallenge(err: unknown): boolean {
  return message(err).includes('no challenge');
}

export class RelayGate {
  constructor(
    private readonly pool: RegbyPool,
    private readonly onauth: AuthSigner,
    private readonly timeouts: RegbyTimeouts,
    private readonly logger: RegbyLogger,
  ) {}

  /**
   * Connect and AUTH every relay in `urls`; resolves with those usable and
   * why the rest are not. A relay that connects but refuses AUTH is kept,
   * since a publish there may still be accepted. A relay whose AUTH never
   * settles is closed, so the next call builds a fresh socket.
   */
  async ready(urls: readonly string[]): Promise<{ ready: string[]; failures: RelayFailure[] }> {
    const results = await Promise.all(urls.map(async (url) => ({ url, failure: await this.readyOne(url) })));
    return {
      ready: results.filter((result) => result.failure === null).map((result) => result.url),
      failures: results.flatMap((result) => (result.failure === null ? [] : [result.failure])),
    };
  }

  /** Null when the relay is usable. */
  private async readyOne(url: string): Promise<RelayFailure | null> {
    let relay: PoolRelay;
    try {
      relay = await withTimeout(
        this.pool.ensureRelay(url, { connectionTimeout: this.timeouts.connectMs }),
        this.timeouts.connectMs + 1000,
      );
    } catch (err) {
      this.logger.warn('Relay unreachable', { relay: url, reason: message(err) });
      return { relay: url, stage: 'connect', message: message(err) };
    }
    const deadline = Date.now() + this.timeouts.challengeWaitMs;
    for (;;) {
      try {
        await withTimeout(relay.auth(this.onauth), this.timeouts.authMs);
        return null;
      } catch (err) {
        if (err instanceof TimeoutError) {
          this.logger.warn('Relay AUTH never settled, dropping the socket', { relay: url });
          this.pool.close([url]);
          return { relay: url, stage: 'auth', message: message(err) };
        }
        if (!isMissingChallenge(err)) {
          this.logger.warn('Relay refused AUTH', { relay: url, reason: message(err) });
          return null;
        }
        // No challenge yet: an open relay never sends one, so go on unauthenticated.
        if (Date.now() >= deadline) return null;
        await delay(CHALLENGE_POLL_MS);
      }
    }
  }

  /** Publish `event` to `urls`; resolves with how many relays accepted it and why the rest did not. */
  async publish(urls: readonly string[], event: NostrEvent): Promise<{ accepted: number; failures: RelayFailure[] }> {
    const attempts = this.pool.publish([...urls], event, { onauth: this.onauth });
    const results = await Promise.allSettled(attempts.map((attempt) => withTimeout(attempt, this.timeouts.publishMs)));
    let accepted = 0;
    const failures: RelayFailure[] = [];
    results.forEach((result, index) => {
      const relay = urls[index] ?? 'unknown';
      if (result.status === 'fulfilled' && !result.value.startsWith('connection failure')) {
        accepted += 1;
        return;
      }
      const reason = result.status === 'fulfilled' ? result.value : message(result.reason);
      this.logger.warn('Relay refused publish', { relay, reason });
      failures.push({ relay, stage: reason.startsWith('connection failure') ? 'connect' : 'publish', message: reason });
    });
    return { accepted, failures };
  }
}
