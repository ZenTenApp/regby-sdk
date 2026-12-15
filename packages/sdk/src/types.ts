/**
 * The identity a ReGBY client signs, encrypts and decrypts with, whatever
 * holds the key: this process (`localSigner`), a NIP-07 extension, a remote
 * signer, a platform keystore.
 */
import type { EventTemplate, VerifiedEvent } from 'nostr-tools/pure';

/** One encryption scheme between this key and a peer. */
export interface Cipher {
  encrypt(peer: string, plaintext: string): Promise<string>;
  decrypt(peer: string, ciphertext: string): Promise<string>;
}

export interface EventSigner {
  /** 32-byte lowercase hex. */
  readonly pubkey: string;
  signEvent(template: EventTemplate): Promise<VerifiedEvent>;
}

export interface RegbySigner extends EventSigner {
  /** NIP-04, for kind 4 requests. Null when the signer lacks it. */
  readonly nip04: Cipher | null;
  /** NIP-44, for NIP-17 seals. Null when the signer lacks it. */
  readonly nip44: Cipher | null;
  /**
   * Keep the key usable until the returned release runs, even past the
   * owner's dispose. A relay re-challenges AUTH on its own schedule, and a
   * signer that fails then wedges the socket, so a client holds the signer
   * for as long as it may be asked to sign.
   */
  retain?(): () => void;
}

/** The inner kind 14 message of a NIP-17 DM. Its `id` is always recomputed, never taken from the sender. */
export interface ChatMessage {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
}

/** What a message carries before the sender and kind are filled in. */
export interface MessageTemplate {
  created_at: number;
  tags: string[][];
  content: string;
}
