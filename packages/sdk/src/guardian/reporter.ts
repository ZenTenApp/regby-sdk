/**
 * Sends Guardian what went wrong, as NIP-17 messages from a throwaway key of
 * the reporter's own: the user is never asked to sign one, and no report
 * names them. It has its own sockets and lifetime, apart from any client: a
 * broker key warning comes before there is a client, and an app may close its
 * client while a report is still on its way.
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
import { generateLocalSigner, type LocalSigner } from '../signers/local';
import type { MessageTemplate } from '../types';
import { incidentText, type IncidentText } from './report';
import type { GuardianReporter, GuardianReporterOptions, Incident, ReporterPool } from './types';

/**
 * How long relays keep a report: 10 days, less a minute to absorb clock skew
 * at a relay that allows exactly 10. `MAX_EXPIRY_SECONDS` bounds requests and
 * replies, not reports.
 */
export const DEFAULT_REPORT_EXPIRY_SECONDS = 10 * 24 * 60 * 60 - 60;

const DEFAULT_RETRY_MS = 60_000;

/** Reports one reporter sends at most, so a fault that keeps changing its words cannot flood Guardian. */
const REPORTS_MAX = 20;

/**
 * The report as one text the relays carry: what happened, the details, then
 * which app and when. Details are cut from the end when it does not fit: a
 * long list of relays is what may go.
 */
function reportText({ summary, details }: IncidentText, footer: readonly string[]): string {
  const kept = [...details];
  const text = (): string =>
    [summary, kept, footer]
      .filter((section) => section.length > 0)
      .map((section) => section.join('\n'))
      .join('\n\n');
  while (kept.length > 0 && !fitsRelays(text())) kept.pop();
  // A cut between two blocks leaves the blank line that parted them.
  while (kept[kept.length - 1] === '') kept.pop();
  return text();
}

class Reporter implements GuardianReporter {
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
  /** Every report's sender, made at the first: Guardian reads one reporter's reports as one conversation. */
  private sender: LocalSigner | null = null;
  /** One delivery at a time, so a burst of reports opens one set of sockets at a time and arrives in order. */
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  /** Settles on `close()`, which cuts short a wait before a retry. */
  private readonly ended = deferred<null>();

  constructor(options: GuardianReporterOptions) {
    assertRelayUrls(options.relays);
    assertClientName(options.clientName);
    const expirySeconds = options.expirySeconds ?? DEFAULT_REPORT_EXPIRY_SECONDS;
    if (!Number.isInteger(expirySeconds) || expirySeconds <= 0) throw new TypeError('expirySeconds must be a whole number of at least 1');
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
    if (this.closed) return;
    const said = incidentText(incident);
    if (said === null) return;
    const key = [...said.summary, ...said.details].join('\n');
    if (this.reported.has(key) || this.reported.size >= REPORTS_MAX) return;
    this.reported.add(key);

    const now = this.clock();
    const text = reportText(said, [`App: ${this.app}`, `SDK Version: ${SDK_VERSION}`, `Time: ${new Date(now).toISOString()}`]);
    // The subject rides inside the seal, unseen by relays. `reportText` leaves
    // no room for it: `fitsRelays` sizes for a broker reply, whose tags outweigh
    // a report's by far more than a subject adds.
    const tags = [['p', this.guardian]];
    if (said.subject !== null) tags.push(['subject', said.subject]);
    const message: MessageTemplate = { created_at: unixSeconds(now), tags, content: text };
    const sender = (this.sender ??= generateLocalSigner());
    this.queue = this.queue.then(() => this.deliver(sender, message)).catch(() => this.logger.warn('Report dropped'));
  }

  close(): void {
    this.closed = true;
    this.sender?.dispose();
    this.ended.resolve(null);
  }

  /** Send one report, trying once more later when no relay took it. */
  private async deliver(sender: LocalSigner, message: MessageTemplate): Promise<void> {
    // close() wiped the sender: sealing now would only fail.
    if (this.isClosed()) return;
    const report = await this.seal(sender, message);
    if (await this.attempt(report)) return;
    // Timing out is this wait's normal end.
    await withTimeout(this.ended.promise, this.retryMs).catch(() => undefined);
    if ((await this.attempt(report)) || this.isClosed()) return;
    this.logger.warn('No relay took the report');
  }

  /** One round over the relays on sockets of its own; resolves whether any relay took the report. */
  private async attempt(report: VerifiedEvent): Promise<boolean> {
    if (this.isClosed()) return false;
    // The relays want a login, any login: a fresh one each round, so no relay
    // can tie two rounds together.
    const login = generateLocalSigner();
    const pool = this.createPool();
    const gate = new RelayGate(pool, (template) => login.signEvent(template), DEFAULT_TIMEOUTS, this.logger);
    try {
      const { ready } = await gate.ready(this.relays);
      if (ready.length === 0 || this.isClosed()) return false;
      const { accepted } = await gate.publish(ready, report);
      return accepted > 0;
    } finally {
      pool.destroy();
      login.dispose();
    }
  }

  private async seal(sender: LocalSigner, message: MessageTemplate): Promise<VerifiedEvent> {
    const tags = relayTags(message.created_at + this.expirySeconds, this.clientName);
    const { wrap } = await wrapMessage(sender, sender.nip44, this.guardian, message, tags);
    return wrap;
  }

  /** A call, since `close()` may run during any await and a narrowed field would not show it. */
  private isClosed(): boolean {
    return this.closed;
  }
}

/**
 * A reporter, one per page or app run: it needs no signed-in user. Creating
 * it does nothing until the first report, so it is safe in a React render.
 * Throws a `TypeError` for options it cannot use.
 */
export function createGuardianReporter(options: GuardianReporterOptions): GuardianReporter {
  return new Reporter(options);
}
