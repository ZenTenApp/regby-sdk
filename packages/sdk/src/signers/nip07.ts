/**
 * A NIP-07 signer: a browser extension (Alby, nos2x, ...) or anything that
 * speaks its interface. Kept in its own entry because it is the only module
 * that reads `globalThis.nostr`, and only when called.
 */
import { getEventHash, verifyEvent, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure';

import { HEX_PUBKEY_RE } from '../protocol/constants';
import { RegbyError } from '../protocol/errors';
import type { Cipher, RegbySigner } from '../types';

/** The part of `window.nostr` ReGBY uses. */
export interface Nip07Provider {
  getPublicKey(): Promise<string>;
  signEvent(event: EventTemplate): Promise<NostrEvent>;
  nip04?: Cipher;
  nip44?: Cipher;
}

function globalProvider(): Nip07Provider | undefined {
  return (globalThis as { nostr?: Nip07Provider }).nostr;
}

/**
 * Connect a NIP-07 provider, `globalThis.nostr` by default. It needs NIP-44
 * (for NIP-17) or NIP-04. Every event it hands back is checked again, both
 * that it is the event asked for and that the signature holds: an extension
 * is another program, and a bad event would otherwise surface only as a
 * relay silently dropping the request.
 */
export async function nip07Signer(provider: Nip07Provider | undefined = globalProvider()): Promise<RegbySigner> {
  if (provider === undefined) throw new RegbyError('signer', { message: 'No NIP-07 signer found' });
  const nip04 = provider.nip04 ?? null;
  const nip44 = provider.nip44 ?? null;
  if (nip04 === null && nip44 === null) {
    throw new RegbyError('signer', { message: 'The NIP-07 signer supports neither NIP-44 nor NIP-04' });
  }
  const pubkey = await provider.getPublicKey();
  if (!HEX_PUBKEY_RE.test(pubkey)) throw new RegbyError('signer', { message: 'The NIP-07 signer gave an invalid pubkey' });
  return {
    pubkey,
    nip04,
    nip44,
    signEvent: async (template) => {
      const event = await provider.signEvent(template);
      if (event.id !== getEventHash({ ...template, pubkey }) || !verifyEvent(event)) {
        throw new RegbyError('signer', { message: 'The NIP-07 signer returned another event or an invalid signature' });
      }
      return event;
    },
  };
}
