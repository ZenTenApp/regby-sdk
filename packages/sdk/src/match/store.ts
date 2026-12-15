/**
 * Match records: what a merchant client keeps from each event 5, so a later
 * direct message tagged with the code (event 6) can be recognised as coming
 * from that exchange's customer instead of a stranger. Spec, "After the match".
 *
 * A record is found by code AND customer, never by code alone: numbers are
 * reused after 72 hours, and the tag is whatever the sender wrote, while the
 * event's pubkey is covered by its signature.
 */
import { HEX_PUBKEY_RE } from '../protocol/constants';
import { isCode } from '../protocol/code';
import { readCodeTag, type Tags } from '../protocol/tags';
import { systemClock, unixSeconds } from '../protocol/time';

export interface MatchRecord {
  /** The code the merchant was given (event 2). */
  readonly code: string;
  /** The `to` of event 5: who got the text. */
  readonly customer: string;
  /** The text the merchant sent in event 1. */
  readonly content: string;
  /** The `created_at` of event 5, unix seconds. */
  readonly matchedAt: number;
}

/** Where records persist: memory, localStorage, AsyncStorage, a file. */
export interface MatchStorage {
  load(): Promise<readonly MatchRecord[]>;
  save(records: readonly MatchRecord[]): Promise<void>;
}

export interface MatchStore {
  /** Keep a match. Replaces an earlier record of the same code and customer. */
  record(record: MatchRecord): Promise<void>;
  /** Drop a match, e.g. after a conflict voided the exchange. */
  forget(code: string, customer: string): Promise<void>;
  /** The record a direct message belongs to, or null for a stranger. */
  recognize(message: { pubkey: string; tags: Tags }): Promise<MatchRecord | null>;
  /** Every live record, newest first. */
  list(): Promise<readonly MatchRecord[]>;
}

export interface MatchStoreOptions {
  storage?: MatchStorage;
  /** Records older than this are dropped. Default 7 days. */
  maxAgeSeconds?: number;
  /** At most this many records, newest kept. Default 500. */
  maxCount?: number;
  /** Epoch ms. */
  clock?: () => number;
}

const DEFAULT_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const DEFAULT_MAX_COUNT = 500;

export function isMatchRecord(value: unknown): value is MatchRecord {
  if (typeof value !== 'object' || value === null) return false;
  const fields = value as Record<string, unknown>;
  return (
    typeof fields.code === 'string' &&
    isCode(fields.code) &&
    typeof fields.customer === 'string' &&
    HEX_PUBKEY_RE.test(fields.customer) &&
    typeof fields.content === 'string' &&
    typeof fields.matchedAt === 'number' &&
    Number.isSafeInteger(fields.matchedAt)
  );
}

/** Records kept in memory only, for tests and sessions that need no persistence. */
export function memoryMatchStorage(initial: readonly MatchRecord[] = []): MatchStorage {
  let records = [...initial];
  return {
    load: () => Promise.resolve(records),
    save: (next) => {
      records = [...next];
      return Promise.resolve();
    },
  };
}

/** Any string key-value store: `localStorage`, React Native AsyncStorage, MMKV wrapped likewise. */
export interface KeyValueStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
}

/** Records as JSON under one key. Unreadable or invalid data reads as no records. */
export function keyValueMatchStorage(storage: KeyValueStorage, key = 'regby.matches'): MatchStorage {
  return {
    load: async () => {
      const raw = await storage.getItem(key);
      if (raw === null) return [];
      try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(isMatchRecord) : [];
      } catch {
        return [];
      }
    },
    save: async (records) => {
      await storage.setItem(key, JSON.stringify(records));
    },
  };
}

export function createMatchStore(options: MatchStoreOptions = {}): MatchStore {
  const storage = options.storage ?? memoryMatchStorage();
  const maxAgeSeconds = options.maxAgeSeconds ?? DEFAULT_MAX_AGE_SECONDS;
  const maxCount = options.maxCount ?? DEFAULT_MAX_COUNT;
  const clock = options.clock ?? systemClock;

  let cache: MatchRecord[] | null = null;
  // Every operation runs after the previous one, so async storage never interleaves a load and a save.
  let queue: Promise<unknown> = Promise.resolve();

  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  const bounded = (records: readonly MatchRecord[]): MatchRecord[] => {
    const oldest = unixSeconds(clock()) - maxAgeSeconds;
    return records
      .filter((record) => record.matchedAt >= oldest)
      .sort((a, b) => b.matchedAt - a.matchedAt)
      .slice(0, maxCount);
  };

  const load = async (): Promise<MatchRecord[]> => {
    cache ??= bounded((await storage.load()).filter(isMatchRecord));
    return cache;
  };

  const store = async (records: MatchRecord[]): Promise<void> => {
    cache = bounded(records);
    await storage.save(cache);
  };

  const isMatch = (record: MatchRecord, code: string, customer: string): boolean =>
    record.code === code && record.customer === customer;

  return {
    record: (record) =>
      serial(async () => {
        if (!isMatchRecord(record)) throw new TypeError('Not a match record');
        const others = (await load()).filter((existing) => !isMatch(existing, record.code, record.customer));
        await store([{ ...record }, ...others]);
      }),
    forget: (code, customer) =>
      serial(async () => {
        const records = await load();
        const kept = records.filter((record) => !isMatch(record, code, customer));
        if (kept.length !== records.length) await store(kept);
      }),
    recognize: (message) =>
      serial(async () => {
        const code = readCodeTag(message.tags);
        if (code === undefined) return null;
        return bounded(await load()).find((record) => isMatch(record, code, message.pubkey)) ?? null;
      }),
    list: () => serial(async () => bounded(await load())),
  };
}
