/**
 * How long a text may be. A code is issued before anyone knows the customer's
 * envelope, and a reply too big for the relays would be refused after the code
 * is spent, so the largest reply decides for every request: event 5,
 * `regby_content_delivered`, as a NIP-17 wrap, encrypted twice and padded in
 * steps by NIP-44. The broker drops a text whose wrapped event 5 would not
 * fit; clients run the same check before sending.
 */
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';

import { wrapWithKey } from '../envelope/nip17';
import { DEFAULT_BROKER_CLIENT_NAME, DEFAULT_MAX_EVENT_BYTES, MAX_CONTENT_CHARS } from './constants';
import { RegbyError } from './errors';
import { CODE_TAG, DELIVERED_INTENT, TO_TAG } from './intents';
import { relayTags, replyHead } from './tags';
import { isBinaryText, utf8Length } from './text';
import { unixSeconds } from './time';

export interface RelayLimits {
  /** The relays' cap on an event's JSON, in bytes. */
  maxEventBytes: number;
  /** The broker's `client` tag, part of every reply's size. */
  brokerClientName: string;
}

export const DEFAULT_RELAY_LIMITS: Readonly<RelayLimits> = {
  maxEventBytes: DEFAULT_MAX_EVENT_BYTES,
  brokerClientName: DEFAULT_BROKER_CLIENT_NAME,
};

/**
 * `measureMaxTextJsonBytes(DEFAULT_RELAY_LIMITS)`, shipped so the first check
 * costs nothing: measuring builds about twelve wraps, slow on Hermes. A test
 * recomputes it.
 */
export const DEFAULT_MAX_TEXT_JSON_BYTES = 1027;

/** JSON bytes of the largest reply carrying `content`, built with a throwaway key: only lengths matter. */
function largestReplyBytes(content: string, limits: RelayLimits): number {
  const key = generateSecretKey();
  try {
    const pubkey = getPublicKey(key);
    const now = unixSeconds(Date.now());
    const tags = [...replyHead(pubkey, pubkey, DELIVERED_INTENT), [CODE_TAG, '00000000'], [TO_TAG, pubkey]];
    const wrap = wrapWithKey(key, pubkey, { created_at: now, tags, content }, relayTags(now, limits.brokerClientName));
    return utf8Length(JSON.stringify(wrap));
  } finally {
    key.fill(0);
  }
}

/**
 * The most JSON bytes a text may take. The largest reply's size depends on
 * nothing but that length (keys, ids and stamps are fixed width; NIP-44 pads
 * in steps and never shrinks), so bisection finds it once.
 */
export function measureMaxTextJsonBytes(limits: RelayLimits): number {
  let fits = 0;
  let fails = limits.maxEventBytes;
  while (fails - fits > 1) {
    const mid = Math.floor((fits + fails) / 2);
    if (largestReplyBytes('x'.repeat(mid), limits) <= limits.maxEventBytes) fits = mid;
    else fails = mid;
  }
  // `JSON.stringify` of `fits` ASCII letters adds the two quotes.
  return fits + 2;
}

const limitsKey = (limits: RelayLimits): string => `${limits.maxEventBytes}:${limits.brokerClientName}`;

/** Measured thresholds by limits, the reference ones shipped. */
const measured = new Map([[limitsKey(DEFAULT_RELAY_LIMITS), DEFAULT_MAX_TEXT_JSON_BYTES]]);

function maxTextJsonBytes(limits: RelayLimits): number {
  const key = limitsKey(limits);
  let value = measured.get(key);
  if (value === undefined) {
    value = measureMaxTextJsonBytes(limits);
    measured.set(key, value);
  }
  return value;
}

/**
 * Whether every reply carrying `text` fits the relays. Measured as relays
 * measure, in JSON bytes, so line breaks, quotes and non-ASCII text count for
 * what they take. Cheap enough to run as the user types.
 */
export function fitsRelays(text: string, limits: RelayLimits = DEFAULT_RELAY_LIMITS): boolean {
  return utf8Length(JSON.stringify(text)) <= maxTextJsonBytes(limits);
}

export type RequestableCheck = { ok: true } | { ok: false; reason: 'binary' | 'too-long' };

/** What the broker would do with `text` as a code request. Empty text is valid. */
export function checkRequestable(text: string, limits: RelayLimits = DEFAULT_RELAY_LIMITS): RequestableCheck {
  if (isBinaryText(text)) return { ok: false, reason: 'binary' };
  if (text.length > MAX_CONTENT_CHARS || !fitsRelays(text, limits)) return { ok: false, reason: 'too-long' };
  return { ok: true };
}

/** Throw the reason the broker would drop `text`, before sending it. */
export function assertRequestable(text: string, limits: RelayLimits = DEFAULT_RELAY_LIMITS): void {
  const check = checkRequestable(text, limits);
  if (!check.ok) throw new RegbyError(check.reason);
}
