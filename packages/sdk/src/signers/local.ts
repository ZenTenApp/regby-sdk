/**
 * A key held in this process. The signer owns a copy of the key, so the
 * caller can wipe its own buffer at once; the copy is zeroed only when the
 * owner has disposed AND every holder has released. A relay re-challenges
 * AUTH on its own schedule, often after the operation that supplied the key
 * returned, and a signer that throws then (or signs with zeroed bytes) wedges
 * the socket for everyone on it.
 */
import { decrypt as nip04Decrypt, encrypt as nip04Encrypt } from 'nostr-tools/nip04';
import { decrypt as nip44Decrypt, encrypt as nip44Encrypt, getConversationKey } from 'nostr-tools/nip44';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';

import { RegbyError } from '../protocol/errors';
import type { Cipher, RegbySigner } from '../types';

export interface LocalSigner extends RegbySigner {
  readonly nip04: Cipher;
  readonly nip44: Cipher;
  retain(): () => void;
  /** The owner is done. The key is zeroed once every holder has released too. */
  dispose(): void;
  /** Whether the key has been zeroed. */
  readonly disposed: boolean;
}

const SECRET_KEY_BYTES = 32;

/** A signer over a copy of `secretKey`; the caller keeps, and may wipe, its own buffer. */
export function localSigner(secretKey: Uint8Array): LocalSigner {
  if (secretKey.length !== SECRET_KEY_BYTES) throw new RegbyError('signer', { message: 'A secret key is 32 bytes' });
  const key = new Uint8Array(secretKey);
  const pubkey = getPublicKey(key);
  let holders = 0;
  let owned = true;
  let zeroed = false;

  const settle = (): void => {
    if (owned || holders > 0 || zeroed) return;
    zeroed = true;
    key.fill(0);
  };

  /** Run `use` on the live key, or reject once it is gone. */
  const withKey = <T>(use: (live: Uint8Array) => T): Promise<T> => {
    if (zeroed) return Promise.reject(new RegbyError('signer', { message: 'The signer was disposed' }));
    try {
      return Promise.resolve(use(key));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new RegbyError('signer', { cause: err }));
    }
  };

  return {
    pubkey,
    signEvent: (template) => withKey((live) => finalizeEvent(template, live)),
    nip04: {
      encrypt: (peer, plaintext) => withKey((live) => nip04Encrypt(live, peer, plaintext)),
      decrypt: (peer, ciphertext) => withKey((live) => nip04Decrypt(live, peer, ciphertext)),
    },
    nip44: {
      encrypt: (peer, plaintext) => withKey((live) => nip44Encrypt(plaintext, getConversationKey(live, peer))),
      decrypt: (peer, ciphertext) => withKey((live) => nip44Decrypt(ciphertext, getConversationKey(live, peer))),
    },
    retain: () => {
      holders += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders -= 1;
        settle();
      };
    },
    dispose: () => {
      owned = false;
      settle();
    },
    get disposed() {
      return zeroed;
    },
  };
}

/** A fresh throwaway identity, e.g. for a guest session. */
export function generateLocalSigner(): LocalSigner {
  const key = generateSecretKey();
  try {
    return localSigner(key);
  } finally {
    key.fill(0);
  }
}
