/**
 * A guardian profile: the one key its kind 0 `about` names. Only the newest
 * kind 0 counts, checked here rather than trusted from the relays, since an
 * older one may name a retired key.
 */
import { SimplePool } from 'nostr-tools/pool';
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure';

import { npubToHex } from '../protocol/npub';
import { isRecord } from './json';
import type { ProfilePool } from './types';

const PROFILE_KIND = 0;
/** A key as an `about` may write it: an npub, or 64 lowercase hex not part of a longer run. */
const KEY_RE = /npub1[02-9ac-hj-np-z]{58}|\b[0-9a-f]{64}\b/g;

/**
 * The single key a kind 0 content's `about` names, as hex, or null when it
 * names none, several, an npub that does not decode, or the content is not a
 * profile. The same key written twice, as npub or hex, counts once.
 */
export function keyInAbout(content: string): string | null {
  let profile: unknown;
  try {
    profile = JSON.parse(content);
  } catch {
    return null;
  }
  const about = isRecord(profile) ? profile.about : undefined;
  if (typeof about !== 'string') return null;
  const named = new Set((about.match(KEY_RE) ?? []).map((key) => (key.startsWith('npub1') ? npubToHex(key) : key)));
  const [only] = named;
  return named.size === 1 && typeof only === 'string' ? only : null;
}

/** NIP-01's pick among replaceable events: the newest, then the lowest id. */
export function newestEvent(events: readonly NostrEvent[]): NostrEvent | null {
  let best: NostrEvent | null = null;
  for (const event of events) {
    if (best === null || event.created_at > best.created_at || (event.created_at === best.created_at && event.id < best.id)) {
      best = event;
    }
  }
  return best;
}

export interface ProfileReadOptions {
  /** How long a relay may take once connected. */
  maxWait: number;
  signal?: AbortSignal;
  pool?: ProfilePool;
}

/**
 * The key `npub`'s newest signed profile names in its `about`, read from
 * `relays`; null on any failure. Never an older profile's key: if the newest
 * names none, there is none.
 */
export async function readProfileAbout(npub: string, relays: readonly string[], options: ProfileReadOptions): Promise<string | null> {
  const author = npubToHex(npub);
  // A function, since the signal may abort while the relays answer.
  const aborted = (): boolean => options.signal?.aborted === true;
  if (author === null || aborted()) return null;
  // nostr-tools starts `maxWait` only once a relay connects. A connect limit
  // below it makes the pool cap connecting at 0.8 to 0.9 of it, so a read
  // ends within about twice `maxWait`, however slow a relay is.
  let own: SimplePool | null = null;
  if (options.pool === undefined) {
    own = new SimplePool();
    own.maxWaitForConnection = options.maxWait / 2;
  }
  const pool = options.pool ?? own;
  if (pool === null) return null;
  // Only a pool of our own is closed: the app's sockets stay the app's.
  const close = (): void => own?.destroy();
  options.signal?.addEventListener('abort', close, { once: true });
  try {
    const events = await pool.querySync([...relays], { kinds: [PROFILE_KIND], authors: [author] }, { maxWait: options.maxWait });
    if (aborted()) return null;
    const profile = newestEvent(events.filter((event) => event.kind === PROFILE_KIND && event.pubkey === author && verifyEvent(event)));
    return profile === null ? null : keyInAbout(profile.content);
  } catch {
    return null;
  } finally {
    options.signal?.removeEventListener('abort', close);
    close();
  }
}
