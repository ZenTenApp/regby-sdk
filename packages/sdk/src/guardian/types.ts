/** The public shape of `@regby/sdk/guardian`. */
import type { BrokerKey } from '../broker-key/types';
import type { RegbyLogger, RegbyPool, TextCheck } from '../client/types';
import type { RegbyError } from '../protocol/errors';
import type { RegbySigner } from '../types';

/** What the user was doing when an error stopped it. */
export type ReportedAction = 'request' | 'redeem' | 'send-follow-up' | 'listen-follow-ups';

/** What the broker's notices about a requested code warn of. */
export type CodeWarning = 'conflict' | Exclude<TextCheck, 'same'>;

/**
 * Something that went wrong in front of the user. An incident is what
 * happened, not what is sent: the reporter decides whether it is worth a
 * report and what of it goes in.
 */
export type Incident =
  | { kind: 'error'; action: ReportedAction; error: RegbyError }
  /** `requestId` is event 1's id, which the broker's own records name too. */
  | { kind: 'code'; warning: CodeWarning; requestId: string }
  | { kind: 'broker-key'; verdict: BrokerKey };

/** Takes incidents. `createRegbyClient` tells its `reporter` what it runs into. */
export interface IncidentReporter {
  /** Returns at once and never throws: a report must not delay or change what the user sees. */
  report(incident: Incident): void;
}

export interface GuardianReporter extends IncidentReporter {
  /** Take no more reports and drop those not yet on their way, as on sign-out. */
  close(): void;
}

/** A pool the reporter may close when it is done: nostr-tools' `SimplePool`, or a memory one in tests. */
export interface ReporterPool extends RegbyPool {
  destroy(): void;
}

export interface GuardianReporterOptions {
  /** The user's signer: it seals each report, so Guardian knows whose it is. Without NIP-44 nothing is sent. */
  signer: RegbySigner;
  /** Who reads the reports, as an npub or 64 lowercase hex. `@regby/sdk/relays` has the public broker's. */
  guardian: string;
  /** DM relays Guardian reads. Each must take gift wraps, and an `expiration` as far out as `expirySeconds`. */
  relays: readonly string[];
  /** This app's `client` tag, named in the report too. */
  clientName: string;
  /** This app's version, named in the report. */
  appVersion?: string;
  /** How long relays keep a report, in seconds. Default 10 days. */
  expirySeconds?: number;
  /** Wait before the one retry when no relay took a report. Default 60 s. */
  retryMs?: number;
  /**
   * Makes the pool for each delivery, which the reporter closes after it.
   * For tests. Never hand out the app's own pool: the reporter logs in to
   * the relays under a throwaway key, which would become that pool's login.
   */
  createPool?: () => ReporterPool;
  logger?: RegbyLogger;
  /** Epoch ms. */
  clock?: () => number;
}
