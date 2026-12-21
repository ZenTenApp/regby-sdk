/**
 * Sends Guardian what went wrong, as NIP-17 messages from the user's own key.
 * It has its own sockets and lifetime, apart from any client: a broker key
 * warning comes before there is a client, and an app may close its client
 * while a report is still on its way.
 */
import { SimplePool } from 'nostr-tools/pool';
import type { VerifiedEvent } from 'nostr-tools/pure';

import { version as SDK_VERSION } from '../../package.json';
import { deferred, withTimeout } from '../client/async';
import { DEFAULT_TIMEOUTS, SILENT_LOGGER } from '../client/defaults';
import { RelayGate } from '../client/relays';
import type { RegbyLogger } from '../client/types';
import { assertClientName, assertRelayUrls, hexPubkey } from '../client/validate';
import { wrapMessage } from '../envelope/nip17';
import { fitsRelays } from '../protocol/limits';
import { relayTags } from '../protocol/tags';
import { systemClock, unixSeconds } from '../protocol/time';
import { generateLocalSigner } from '../signers/local';
import type { Cipher, EventSigner, RegbySigner } from '../types';
import { incidentLines } from './report';
import type { GuardianReporter, GuardianReporterOptions, Incident, ReporterPool } from './types';

/**
 * How long relays keep a report: 10 days, less a minute to absorb clock skew
 * at a relay that allows exactly 10. Past `MAX_EXPIRY_SECONDS`, so the relays
 * must allow it for Guardian.
 */
export const DEFAULT_REPORT_EXPIRY_SECONDS = 10 * 24 * 60 * 60 - 60;

const DEFAULT_RETRY_MS = 60_000;

/** Reports one reporter sends at most, so a fault that keeps changing its words cannot flood Guardian. */
const REPORTS_MAX = 20;

/** How long the user has to approve sealing a report in an extension. */
const SEAL_TIMEOUT_MS = 60_000;

/** `lines` as one text the relays carry, dropping from the end what does not fit. */
function fittingText(lines: readonly string[]): string {
  const kept = [...lines];
  while (kept.length > 1 && !fitsRelays(kept.join('\n'))) kept.pop();
  return kept.join('\n');
}

class Reporter implements GuardianReporter {
  private readonly signer: RegbySigner;
  private readonly guardian: string;
  private readonly relays: readonly string[];
  private readonly clientName: string;
  private readonly app: string;
  private readonly expirySeconds: number;
  private readonly retryMs: number;
  private readonly createPool: () => ReporterPool;
  private readonly logger: RegbyLogger;
  private readonly clock: () => number;
  /** What was reported, so a warning that keeps coming back is sent once. */
  private readonly reported = new Set<string>();
  /** One delivery at a time, so an extension never shows two reports' prompts at once. */
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  /** Settles on `close()`, which cuts short a wait before a retry. */
  private readonly ended = deferred<null>();

  constructor(options: GuardianReporterOptions) {
    assertRelayUrls(options.relays);
    assertClientName(options.clientName);
    const expirySeconds = options.expirySeconds ?? DEFAULT_REPORT_EXPIRY_SECONDS;
    if (!Number.isInteger(expirySeconds) || expirySeconds <= 0) throw new TypeError('expirySeconds must be a whole number of at least 1');
    this.signer = options.signer;
    this.guardian = hexPubkey(options.guardian, 'guardian');
    this.relays = options.relays;
    this.clientName = options.clientName;
    this.app = options.appVersion === undefined ? options.clientName : `${options.clientName} ${options.appVersion}`;
    this.expirySeconds = expirySeconds;
    this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
    this.createPool = options.createPool ?? (() => new SimplePool());
    this.logger = options.logger ?? SILENT_LOGGER;
    this.clock = options.clock ?? systemClock;
  }

  report(incident: Incident): void {
    const { nip44 } = this.signer;
    if (this.closed || nip44 === null) return;
    const lines = incidentLines(incident);
    if (lines === null) return;
    const said = lines.join('\n');
    if (this.reported.has(said) || this.reported.size >= REPORTS_MAX) return;
    this.reported.add(said);

    const now = this.clock();
    const [headline = '', ...details] = lines;
    // Details last: a long list of relays is what may be cut.
    const text = fittingText([headline, `app: ${this.app}`, `sdk: ${SDK_VERSION}`, `time: ${new Date(now).toISOString()}`, ...details]);
    // Held only while a report needs it, so an idle reporter keeps no key alive.
    const release = this.signer.retain?.() ?? (() => undefined);
    this.queue = this.queue
      .then(() => this.deliver(nip44, text, unixSeconds(now)))
      .catch(() => this.logger.warn('Report dropped'))
      .finally(release);
  }

  close(): void {
    this.closed = true;
    this.ended.resolve(null);
  }

  /** Send one report, trying once more later when no relay took it. */
  private async deliver(nip44: Cipher, text: string, createdAt: number): Promise<void> {
    let sealed: VerifiedEvent | null = null;
    // Sealed once and only when a relay is there to take it: each seal may be two extension prompts.
    const wrap = async (): Promise<VerifiedEvent> => (sealed ??= await this.seal(nip44, text, createdAt));
    if (await this.attempt(wrap)) return;
    // Timing out is this wait's normal end.
    await withTimeout(this.ended.promise, this.retryMs).catch(() => undefined);
    if ((await this.attempt(wrap)) || this.isClosed()) return;
    this.logger.warn('No relay took the report');
  }

  /** One round over the relays on sockets of its own; resolves whether any relay took the report. */
  private async attempt(wrap: () => Promise<VerifiedEvent>): Promise<boolean> {
    if (this.isClosed()) return false;
    // The relays want a login, any login. A throwaway one spares the user a
    // prompt per relay and does not tell the relays who is reporting.
    const login = generateLocalSigner();
    const pool = this.createPool();
    const gate = new RelayGate(pool, (template) => login.signEvent(template), DEFAULT_TIMEOUTS, this.logger);
    try {
      const { ready } = await gate.ready(this.relays);
      if (ready.length === 0 || this.isClosed()) return false;
      const report = await wrap();
      if (this.isClosed()) return false;
      const { accepted } = await gate.publish(ready, report);
      return accepted > 0;
    } finally {
      pool.destroy();
      login.dispose();
    }
  }

  private async seal(nip44: Cipher, text: string, createdAt: number): Promise<VerifiedEvent> {
    const template = { created_at: createdAt, tags: [['p', this.guardian]], content: text };
    const tags = relayTags(createdAt + this.expirySeconds, this.clientName);
    // The encrypt prompt may be answered after close() or the timeout: no second prompt then.
    const signer: EventSigner = {
      pubkey: this.signer.pubkey,
      signEvent: (event) => (this.closed ? Promise.reject(new Error('The reporter is closed')) : this.signer.signEvent(event)),
    };
    try {
      const { wrap } = await withTimeout(wrapMessage(signer, nip44, this.guardian, template, tags), SEAL_TIMEOUT_MS);
      return wrap;
    } catch (err) {
      // The user said no, or the signer is broken: either way, do not ask again.
      this.close();
      throw err;
    }
  }

  /** A call, since `close()` may run during any await and a narrowed field would not show it. */
  private isClosed(): boolean {
    return this.closed;
  }
}

/**
 * A reporter for one signed-in identity. Creating it does nothing until the
 * first report, so it is safe in a React render. Throws a `TypeError` for
 * options it cannot use.
 */
export function createGuardianReporter(options: GuardianReporterOptions): GuardianReporter {
  return new Reporter(options);
}
