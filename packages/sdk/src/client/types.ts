/** The public shape of `@regby/sdk/client`. */
import type { Filter } from 'nostr-tools/filter';
import type { Event as NostrEvent, EventTemplate, VerifiedEvent } from 'nostr-tools/pure';

import type { IncidentReporter } from '../guardian/types';
import type { MatchRecord, MatchStore } from '../match/store';
import type { RegbyError } from '../protocol/errors';
import type { ChatMessage, RegbySigner } from '../types';

/** How requests travel: NIP-17 gift wraps, or NIP-04 kind 4 events. */
export type Envelope = 'nip04' | 'nip17';

export interface BrokerConfig {
  /** The broker's key, as an npub or 64 lowercase hex. `@regby/sdk/broker-key` finds the public broker's. */
  pubkey: string;
  /** The broker's `REGBY_CLOCK_SKEW_SECONDS`; decides the countdown. Default 30. */
  clockSkewSeconds?: number;
  /** The broker's `client` tag, part of every reply's size. Default `regby-middleware`. */
  clientName?: string;
}

/** The app's own verdict on a text. Runs before a request and after a redeem, so both ends agree. */
export interface ContentPolicy {
  /** Throw to refuse. The thrown value becomes the `cause` of a `content-policy` error. */
  check(text: string): void;
}

export interface RegbyTimeouts {
  /** Wait for the broker's answer. Default 20 s. */
  requestMs: number;
  /** Connect to a relay. Default 6 s. */
  connectMs: number;
  /** One AUTH round, which may wait on an extension prompt. Default 15 s. */
  authMs: number;
  /** Wait for a relay's AUTH challenge before treating it as open. Default 1 s. */
  challengeWaitMs: number;
  /** One relay's answer to a publish. Default 10 s. */
  publishMs: number;
  /** Keep listening for a merchant's notices this long past the code's expiry. Default 30 s. */
  noticeGraceMs: number;
  /**
   * First wait before a relay subscription that ended unasked (its socket
   * dropped, or the relay closed it) is opened again; it doubles on each
   * failure, up to 30 s. Default 1 s.
   */
  resubscribeMs: number;
}

export type LogFields = Readonly<Record<string, string | number | boolean | null>>;

/** Receives what the client does. Never given content, codes or keys. */
export interface RegbyLogger {
  debug(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
}

export type AuthSigner = (template: EventTemplate) => Promise<VerifiedEvent>;

export interface PoolRelay {
  auth(sign: AuthSigner): Promise<string>;
}

/** Why one relay closed a subscription: nostr-tools gives a string in older releases, `{ url, reason }` in newer ones. */
export type PoolCloseReason = string | { url: string; reason: string };

export interface PoolSubscribeParams {
  onevent?: (event: NostrEvent) => void;
  onauth?: AuthSigner;
  /** Every relay of the subscription has closed it, a dropped socket included; one reason per relay. */
  onclose?: (reasons: readonly PoolCloseReason[]) => void;
}

export interface PoolSubscription {
  close(reason?: string): void;
}

/**
 * The part of nostr-tools' `SimplePool` the client uses. Pass the app's own
 * pool to share its sockets: `close()` leaves them open. The client only drops
 * a relay's socket whose AUTH never settled, since nostr-tools leaves it
 * wedged for every caller. Create the pool with `enablePing: true`, as the
 * client does its own, so a socket that died silently is noticed.
 */
export interface RegbyPool {
  ensureRelay(url: string, params?: { connectionTimeout?: number }): Promise<PoolRelay>;
  subscribeMany(relays: string[], filter: Filter, params: PoolSubscribeParams): PoolSubscription;
  publish(relays: string[], event: NostrEvent, params?: { onauth?: AuthSigner }): Promise<string>[];
  close(relays: string[]): void;
}

export interface RegbyClientOptions {
  signer: RegbySigner;
  broker: BrokerConfig;
  /**
   * The DM relays the broker reads, as `wss://` URLs; `@regby/sdk/relays` has
   * the reference set. Every one should take the envelope in use: a relay that
   * refuses gift wraps still costs an AUTH, an extension prompt with NIP-07.
   * The reference set's dm1 refuses them until its config is fixed.
   */
  relays: readonly string[];
  /** This app's `client` tag; the DM relays refuse writes without one. */
  clientName: string;
  /**
   * Default `nip17`: gift wraps that hide from relays who talks to the
   * broker, and need a signer with NIP-44. `nip04` sends kind 4 events, for a
   * signer without NIP-44, but shows relays both sides.
   * Never switched silently: a signer that lacks the cipher fails the call
   * with `signer`. Follow-ups are NIP-17 either way.
   */
  envelope?: Envelope;
  /** Share the app's relay sockets. Default: a pool of the client's own. */
  pool?: RegbyPool;
  contentPolicy?: ContentPolicy;
  /** Records each match (event 5) and drops it on a conflict. */
  matches?: MatchStore;
  /** Told of every call ReGBY failed and every warning about a code. `@regby/sdk/guardian` has one that tells the broker's operator. */
  reporter?: IncidentReporter;
  /** The relays' cap on an event's JSON, in bytes. Default 4096. */
  maxEventBytes?: number;
  /** Request `expiration`, seconds after `created_at`. Default 72 h less a minute. */
  eventExpirySeconds?: number;
  /**
   * Refuse a broker answer that does not name its code in `regby_code`, as
   * the spec requires. Turn off only for a broker that predates the tag.
   * Default true.
   */
  strictCodeTag?: boolean;
  timeouts?: Partial<RegbyTimeouts>;
  logger?: RegbyLogger;
  /** Epoch ms. */
  clock?: () => number;
}

/**
 * Where a requested code stands. `live` until the broker's deadline, then
 * `expired`; a redeem in the last second may still turn it `redeemed` within
 * `noticeGraceMs`. `conflict` outranks both.
 */
export type CodePhase = 'live' | 'expired' | 'redeemed' | 'conflict';

/** Whether the text the broker reports delivering is the text the merchant sent. */
export type TextCheck = 'same' | 'different' | 'unreadable';

export interface CodeSnapshot {
  /** `conflict` outranks `redeemed`: someone else typed the code too, so the exchange is void. */
  readonly phase: CodePhase;
  /** The eight digits, unformatted; `formatCode` spaces them for display. */
  readonly code: string;
  /** Local epoch ms the broker stops honouring the code. */
  readonly expiresAt: number;
  /** The customer who got the text (event 5), hex. Null until then; kept through a conflict. */
  readonly customer: string | null;
  /** Set with `customer`: whether the text the broker reports delivering is the one sent. */
  readonly textCheck: TextCheck | null;
  /** Conflict notices so far: customers refused after the first, unnamed. */
  readonly conflicts: number;
}

/** A requested code and what the broker reports about it. A `subscribe`/`getSnapshot` store. */
export interface CodeSession {
  /** Event 1's id: what the broker's notices name in `e`. */
  readonly requestId: string;
  /** Calls `listener` on every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** The same object until something changes. */
  getSnapshot(): CodeSnapshot;
  /** Stop listening for notices and timers. The snapshot stays readable. */
  stop(): void;
}

declare const redeemedBrand: unique symbol;

/** A redeemed code. Only `redeem()` makes one, so a follow-up can only go to that redeem's merchant. */
export interface Redeemed {
  readonly [redeemedBrand]: true;
  /** The eight digits, normalised from the input. */
  readonly code: string;
  /** The merchant's text as sent, past the `contentPolicy`. Show it through `displayableContent()`. */
  readonly content: string;
  /** The merchant, hex: the pubkey that signed event 1. */
  readonly from: string;
}

/** A direct message tagged with a code: event 6 as a merchant receives it. */
export interface FollowUp {
  /** The NIP-17 message: `pubkey` is the sender, `content` their text. */
  readonly message: ChatMessage;
  /** The code its `regby_code` tag names. */
  readonly code: string;
  /** The exchange it belongs to, when a `MatchStore` knows the code and sender. Null: a stranger. */
  readonly match: MatchRecord | null;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface FollowUpOptions {
  /** Read wraps from this unix second. Default: 15 minutes ago, so a device clock running fast still hears what arrives. */
  since?: number;
  onError?: (error: RegbyError) => void;
}

export interface RegbyClient {
  readonly pubkey: string;
  /**
   * Request a code (event 1). Resolves once the broker answers (event 2).
   * Without `text` the code only pairs the two sides; with it, the customer
   * gets the text on redeem.
   */
  request(text?: string, options?: RequestOptions): Promise<CodeSession>;
  /**
   * Redeem a code (event 3). Resolves with the merchant's text (event 4).
   * `input` is the code as typed ("42 89 13 37") or a number (42891337),
   * padded to eight digits; see `normalizeCode`.
   */
  redeem(input: string | number, options?: RequestOptions): Promise<Redeemed>;
  /** Event 6: a NIP-17 message to the redeem's merchant, tagged with its code. */
  sendFollowUp(redeemed: Redeemed, content: string, options?: RequestOptions): Promise<void>;
  /** Merchant side: NIP-17 messages to this key tagged with a code. Returns the unsubscribe. */
  listenFollowUps(listener: (followUp: FollowUp) => void, options?: FollowUpOptions): () => void;
  /** Close every subscription, release the signer, and close the client's own pool. */
  close(): void;
}
