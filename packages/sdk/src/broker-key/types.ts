/** The public shape of `@regby/sdk/broker-key`. */
import type { Filter } from 'nostr-tools/filter';
import type { Event as NostrEvent } from 'nostr-tools/pure';

/**
 * One place that names the broker's key. `label` is how a verdict names the
 * source, for the user and for logs.
 */
export type BrokerSource =
  /** A NIP-05 name, `name@domain`: the key its domain's nostr.json lists. */
  | { kind: 'nip05'; label: string; address: string }
  /** A profile whose newest kind 0 `about` names the key, as its one npub or 64 hex, read from `relays`. */
  | { kind: 'profile'; label: string; npub: string; relays: readonly string[] };

/** What one source said: nothing yet, a key (hex), or nothing usable. */
export type SourceAnswer = { status: 'pending' } | { status: 'named'; pubkey: string } | { status: 'failed' };

export interface LabelledAnswer {
  label: string;
  answer: SourceAnswer;
}

/**
 * What each source said so far, in the order the sources were given: for
 * showing and reporting what went wrong. The key to use is a `resolved`
 * verdict's `pubkey`, never one picked from here.
 */
interface Answers {
  answers: readonly LabelledAnswer[];
}

/**
 * The verdict on the broker's key. Only `resolved` gives a key to use;
 * `mismatch` means a source is wrong or compromised, and the app should
 * stop rather than pick one.
 */
export type BrokerKey =
  | { status: 'resolving' }
  /**
   * Final: no source still out could give another key the quorum. `by` names
   * the sources that named `pubkey`; `against` those that named another key,
   * outvoted; `unanswered` those that failed: down, past the deadline, or
   * unreadable. Either of the last two is worth a warning. A source still out
   * is in no list until it answers or times out.
   */
  | ({ status: 'resolved'; pubkey: string; by: readonly string[]; against: readonly string[]; unanswered: readonly string[] } & Answers)
  /** Sources named different keys and no one key is final. */
  | ({ status: 'mismatch'; sources: readonly string[] } & Answers)
  /** Too few sources answered to reach the quorum. */
  | ({ status: 'failed' } & Answers);

/**
 * A verdict no further answer turns into a key. With a quorum of 3 or more,
 * a `failed` may still become `mismatch` as late sources answer.
 */
export type SettledBrokerKey = Exclude<BrokerKey, { status: 'resolving' }>;

/**
 * The part of `fetch` a NIP-05 lookup uses. Default: the platform's, read
 * when the lookup runs. A custom one should honour `cache: 'no-store'`, or
 * a changed nostr.json goes unseen until its cache entry expires.
 */
export type FetchLike = (
  url: string,
  init: { redirect: 'error'; cache: 'no-store'; signal: AbortSignal | null },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** The part of nostr-tools' `SimplePool` a profile read uses. */
export interface ProfilePool {
  querySync(relays: string[], filter: Filter, params?: { maxWait?: number }): Promise<NostrEvent[]>;
}

export interface BrokerKeyOptions {
  /** How many sources must name the same key. Default 2. */
  quorum?: number;
  /** One source's time limit; past it the source counts as failed. Default 8 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
  fetch?: FetchLike;
  /**
   * Read profiles through the app's pool, which keeps its own connect
   * timeout. Default: a pool of its own per read, closed after.
   */
  pool?: ProfilePool;
}

/** A running lookup. A `subscribe`/`getSnapshot` store, as `CodeSession` is. */
export interface BrokerKeyLookup {
  /** The same object until an answer changes the verdict. */
  getSnapshot(): BrokerKey;
  /** Calls `listener` on every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Stop asking. Sources still out stay pending; their late answers are dropped. */
  stop(): void;
}
