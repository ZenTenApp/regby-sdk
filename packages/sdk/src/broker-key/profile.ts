/**
 * A profile used as a signpost: the one npub its kind 0 `about` names. Only
 * the newest kind 0 counts, checked here rather than trusted from the relays,
 * since an older one may name a retired key.
 */
import { SimplePool } from 'nostr-tools/pool';
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure';

import { npubToHex } from '../protocol/npub';
import { isRecord } from './json';
import type { ProfilePool } from './types';

const PROFILE_KIND = 0;
const NPUB_RE = /npub1[02-9ac-hj-np-z]{58}/g;

/**
 * The hex key of the single npub in a kind 0 content's `about`, or null when
 * it names none, several, or the content is not a profile. The same npub
 * written twice counts once.
 */
export function npubInAbout(content: string): string | null {
  let profile: unknown;
  try {
    profile = JSON.parse(content);
  } catch {
    return null;
  }
  const about = isRecord(profile) ? profile.about : undefined;
  if (typeof about !== 'string') return null;
  const named = new Set(about.match(NPUB_RE));
  const [only] = named;
  return named.size === 1 && only !== undefined ? npubToHex(only) : null;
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
    return profile === null ? null : npubInAbout(profile.content);
  } catch {
    return null;
  } finally {
    options.signal?.removeEventListener('abort', close);
    close();
  }
}
