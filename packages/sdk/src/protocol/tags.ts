/** Reading and building the tags every ReGBY event carries. */
import { bytesToHex } from 'nostr-tools/utils';

import { HEX_PUBKEY_RE } from './constants';
import { CODE_TAG, INTENT_TAG, NONCE_TAG, type BrokerIntent } from './intents';

export type Tags = readonly (readonly string[])[];

/** The first value of the first `name` tag. */
export function tagValue(tags: Tags, name: string): string | undefined {
  return tags.find((tag) => tag[0] === name)?.[1];
}

/** Whether any `name` tag has `value`. */
export function hasTag(tags: Tags, name: string, value: string): boolean {
  return tags.some((tag) => tag[0] === name && tag[1] === value);
}

/** A pairing tag's pubkey (`from`, `to`), or null when absent or not lowercase hex. */
export function readPubkeyTag(tags: Tags, name: string): string | null {
  const value = tagValue(tags, name);
  return value !== undefined && HEX_PUBKEY_RE.test(value) ? value : null;
}

export function readIntent(tags: Tags): string | undefined {
  return tagValue(tags, INTENT_TAG);
}

export function readCodeTag(tags: Tags): string | undefined {
  return tagValue(tags, CODE_TAG);
}

/**
 * Whether a broker message is about a code other than `code`. One naming no
 * code breaks the spec; `strict` decides whether that counts, for brokers
 * that predate the tag.
 */
export function codeTagMismatch(tags: Tags, code: string, strict: boolean): boolean {
  const tagged = readCodeTag(tags);
  if (tagged === undefined) return strict;
  return tagged !== code;
}

/**
 * The tags relays read and enforce: on a kind 4 itself, or on the wrap
 * around a NIP-17 message. The DM relays refuse a write without `client`;
 * the spec keeps the `expiration` of requests and replies within 72 hours.
 */
export function relayTags(expiresAt: number, clientName: string): string[][] {
  return [
    ['expiration', String(expiresAt)],
    ['client', clientName],
  ];
}

/**
 * A fresh `regby_nonce` tag, 128 random bits: unique across every device on
 * one key. Without it the same code request sent again within a second
 * repeats an id the broker has handled, and the merchant reads the earlier
 * code. A redeem needs none: the earlier reply is the right answer.
 */
export function nonceTag(): string[] {
  return [NONCE_TAG, bytesToHex(crypto.getRandomValues(new Uint8Array(16)))];
}

/** The tags every broker reply opens with: its recipient, the request it answers, its intent. */
export function replyHead(recipient: string, requestId: string, intent: BrokerIntent): string[][] {
  return [
    ['p', recipient],
    ['e', requestId],
    [INTENT_TAG, intent],
  ];
}
