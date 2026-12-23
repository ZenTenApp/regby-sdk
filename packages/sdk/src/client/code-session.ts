/**
 * A requested code as a store: the broker's notices about it (event 5,
 * `regby_conflict`) and its expiry, folded into one snapshot. The phase lives
 * here so no app re-derives it: a conflict outranks a redemption, because
 * either customer may be the one at the counter, and expiry is on the broker
 * clock, mapped to this device.
 */
import type { CodeWarning, IncidentReporter } from '../guardian/types';
import type { MatchStore } from '../match/store';
import { CONFLICT_INTENT, DELIVERED_INTENT, TO_TAG } from '../protocol/intents';
import { codeTagMismatch, readIntent, readPubkeyTag } from '../protocol/tags';
import { notifyAll } from './listeners';
import type { BrokerMessage } from './messages';
import type { CodePhase, CodeSession, CodeSnapshot, RegbyLogger, TextCheck } from './types';

export interface CodeSessionParams {
  code: string;
  expiresAt: number;
  requestId: string;
  /** The text event 1 carried, to check event 5's echo against and to record. */
  sentText: string;
  strictCodeTag: boolean;
  noticeGraceMs: number;
  clock: () => number;
  logger: RegbyLogger;
  matches: MatchStore | null;
  reporter: IncidentReporter | null;
  /** Stop the relay subscription the notices arrive on. */
  closeSubscription: () => void;
}

export class CodeSessionImpl implements CodeSession {
  readonly requestId: string;
  private readonly params: CodeSessionParams;
  private readonly listeners = new Set<() => void>();
  private readonly timers: ReturnType<typeof setTimeout>[] = [];
  private delivered: { customer: string; textCheck: TextCheck } | null = null;
  private deliveredPending = false;
  private conflicts = 0;
  private expired = false;
  private stopped = false;
  private snapshot: CodeSnapshot;

  constructor(params: CodeSessionParams) {
    this.params = params;
    this.requestId = params.requestId;
    const left = params.expiresAt - params.clock();
    this.expired = left <= 0;
    this.snapshot = this.build();
    if (!this.expired) this.timers.push(setTimeout(() => this.expire(), left));
    // Keep listening a while past expiry, so a redeem in the code's last second still lands.
    this.timers.push(setTimeout(params.closeSubscription, Math.max(0, left) + params.noticeGraceMs));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): CodeSnapshot {
    return this.snapshot;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.params.closeSubscription();
  }

  /** A broker message naming this code's request that is not its reply. */
  async receive(message: BrokerMessage): Promise<void> {
    if (this.stopped) return;
    const intent = readIntent(message.tags);
    if (intent !== DELIVERED_INTENT && intent !== CONFLICT_INTENT) return;
    if (codeTagMismatch(message.tags, this.params.code, this.params.strictCodeTag)) {
      this.params.logger.warn('Notice names another code, ignored', { intent });
      return;
    }
    if (intent === CONFLICT_INTENT) {
      this.conflicts += 1;
      this.forgetMatch();
      this.warn('conflict');
      this.emit();
      return;
    }
    // Event 5 comes once per code; the pool may still hand a copy from another relay.
    if (this.delivered !== null || this.deliveredPending) return;
    const customer = readPubkeyTag(message.tags, TO_TAG);
    if (customer === null) {
      this.params.logger.warn('Delivered notice names no customer, ignored');
      return;
    }
    this.deliveredPending = true;
    // The echoed text is what the broker says it delivered: a broker serving
    // the customer something else shows up here.
    const textCheck = await message.text().then(
      (text): TextCheck => (text === this.params.sentText ? 'same' : 'different'),
      (): TextCheck => 'unreadable',
    );
    // stop() may have run during the await; the rule's narrowing cannot see that.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (this.stopped) return;
    this.delivered = { customer, textCheck };
    this.recordMatch(customer, message.createdAt);
    if (textCheck !== 'same') this.warn(textCheck);
    this.emit();
  }

  private warn(warning: CodeWarning): void {
    this.params.reporter?.report({ kind: 'code', warning, requestId: this.requestId });
  }

  private expire(): void {
    this.expired = true;
    this.emit();
  }

  private phase(): CodePhase {
    if (this.conflicts > 0) return 'conflict';
    if (this.delivered !== null) return 'redeemed';
    return this.expired ? 'expired' : 'live';
  }

  private build(): CodeSnapshot {
    return {
      phase: this.phase(),
      code: this.params.code,
      expiresAt: this.params.expiresAt,
      customer: this.delivered?.customer ?? null,
      textCheck: this.delivered?.textCheck ?? null,
      conflicts: this.conflicts,
    };
  }

  private emit(): void {
    if (this.stopped) return;
    this.snapshot = this.build();
    notifyAll(this.listeners);
  }

  /** One record per code, and never for a voided exchange. */
  private recordMatch(customer: string, matchedAt: number): void {
    const { matches, code, sentText, logger } = this.params;
    if (matches === null || this.conflicts > 0) return;
    matches.record({ code, customer, content: sentText, matchedAt }).catch(() => {
      logger.warn('Could not store the match record');
    });
  }

  /** A conflict voids the exchange, so whoever got the text is not recognised by it. */
  private forgetMatch(): void {
    const { matches, code, logger } = this.params;
    if (matches === null || this.delivered === null) return;
    matches.forget(code, this.delivered.customer).catch(() => {
      logger.warn('Could not drop the match record');
    });
  }
}
