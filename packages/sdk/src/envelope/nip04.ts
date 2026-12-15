/**
 * NIP-04 envelope: a kind 4 event. Supported for existing clients; NIP-17 is
 * recommended. Empty content travels as a raw `""`, never encrypted, in both
 * directions, so a receiver checks for it before decrypting.
 *
 * NIP-04 does not authenticate the sender: a successful decrypt proves
 * nothing about who wrote the ciphertext. Authorship rests on the event
 * signature alone.
 */
import type { EventTemplate } from 'nostr-tools/pure';

import { DEFAULT_MAX_EVENT_BYTES, NIP04_KIND } from '../protocol/constants';
import type { Cipher } from '../types';

/** NIP-04 ciphertext of `plaintext` for `peer`, or `""` for empty text. */
export function encryptKind4Content(cipher: Cipher, peer: string, plaintext: string): Promise<string> {
  return plaintext === '' ? Promise.resolve('') : cipher.encrypt(peer, plaintext);
}

/**
 * Plaintext of a kind 4's content from `peer`. `""` is read without a
 * decrypt. Content past `maxLength` is refused before decrypting: nothing
 * bigger than the relays' cap came through them honestly.
 */
export function decryptKind4Content(
  cipher: Cipher,
  peer: string,
  content: string,
  maxLength = DEFAULT_MAX_EVENT_BYTES,
): Promise<string> {
  if (content === '') return Promise.resolve('');
  if (content.length > maxLength) return Promise.reject(new Error('kind 4 content over the relay limit'));
  return cipher.decrypt(peer, content);
}

/** A kind 4 to sign over already encrypted content. */
export function kind4Template(createdAt: number, tags: readonly string[][], content: string): EventTemplate {
  return { kind: NIP04_KIND, created_at: createdAt, tags: tags.map((tag) => [...tag]), content };
}
