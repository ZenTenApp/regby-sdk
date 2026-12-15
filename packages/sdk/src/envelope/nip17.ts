/**
 * NIP-17 envelope: a kind 14 message, sealed (kind 13, signed by the sender,
 * NIP-44 to the recipient) and gift wrapped (kind 1059, signed by a one-time
 * key, NIP-44 again). Relays see only whom a wrap is for.
 *
 * Built here rather than with nostr-tools' `nip59`, for two rules the broker
 * relies on:
 *   - a wrap and its seal carry the message's real time, not one backdated up
 *     to two days: the broker reads only recent wraps;
 *   - opening checks the seal's signature and that the seal's signer wrote
 *     the message, which `nip59.unwrapEvent` skips, so anyone could otherwise
 *     put words in another pubkey's mouth.
 *
 * Two paths share every check: an async one over a `Cipher` (an extension or
 * any signer) and a sync one over a raw key (the broker, size measuring).
 */
import { decrypt as nip44Decrypt, encrypt as nip44Encrypt, getConversationKey } from 'nostr-tools/nip44';
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  validateEvent,
  verifyEvent,
  type Event as NostrEvent,
  type EventTemplate,
  type VerifiedEvent,
} from 'nostr-tools/pure';

import { CHAT_KIND, DEFAULT_MAX_EVENT_BYTES, GIFT_WRAP_KIND, SEAL_KIND } from '../protocol/constants';
import type { ChatMessage, Cipher, EventSigner, MessageTemplate } from '../types';

type Unsigned = Omit<ChatMessage, 'id'>;

/** Default bound on a wrap's content before any decrypt: far past what a 4096-byte relay passes. */
const DEFAULT_MAX_WRAP_CONTENT = DEFAULT_MAX_EVENT_BYTES * 8;

function isUnsigned(value: unknown): value is Unsigned {
  return validateEvent(value) && Number.isSafeInteger(value.created_at);
}

function isSigned(value: unknown): value is NostrEvent {
  return isUnsigned(value) && 'id' in value && typeof value.id === 'string' && 'sig' in value && typeof value.sig === 'string';
}

/**
 * The kind 14 `author` sends for `template`, carrying its wraps' NIP-40
 * expiration too: relays read it on the wrap, but a client that keeps opened
 * messages sees only the message. The seal stays bare, as NIP-59 requires.
 */
export function chatMessage(author: string, template: MessageTemplate, wrapTags: readonly string[][]): ChatMessage {
  const expiration = wrapTags.filter((tag) => tag[0] === 'expiration');
  const unsigned: Unsigned = {
    created_at: template.created_at,
    tags: [...template.tags, ...expiration],
    content: template.content,
    kind: CHAT_KIND,
    pubkey: author,
  };
  return { ...unsigned, id: getEventHash(unsigned) };
}

function sealTemplate(sealed: string, createdAt: number): EventTemplate {
  return { kind: SEAL_KIND, created_at: createdAt, tags: [], content: sealed };
}

/** Wrap a signed seal for `recipient` under a one-time key, wiped once used. */
function wrapSeal(seal: VerifiedEvent, recipient: string, wrapTags: readonly string[][]): VerifiedEvent {
  const oneTimeKey = generateSecretKey();
  try {
    return finalizeEvent(
      {
        kind: GIFT_WRAP_KIND,
        created_at: seal.created_at,
        tags: [['p', recipient], ...wrapTags.map((tag) => [...tag])],
        content: nip44Encrypt(JSON.stringify(seal), getConversationKey(oneTimeKey, recipient)),
      },
      oneTimeKey,
    );
  } finally {
    oneTimeKey.fill(0);
  }
}

async function sealAndWrap(
  signer: EventSigner,
  nip44: Cipher,
  message: ChatMessage,
  recipient: string,
  wrapTags: readonly string[][],
): Promise<VerifiedEvent> {
  const sealed = await nip44.encrypt(recipient, JSON.stringify(message));
  const seal = await signer.signEvent(sealTemplate(sealed, message.created_at));
  return wrapSeal(seal, recipient, wrapTags);
}

function sealAndWrapWithKey(
  secretKey: Uint8Array,
  message: ChatMessage,
  recipient: string,
  wrapTags: readonly string[][],
): VerifiedEvent {
  const sealed = nip44Encrypt(JSON.stringify(message), getConversationKey(secretKey, recipient));
  return wrapSeal(finalizeEvent(sealTemplate(sealed, message.created_at), secretKey), recipient, wrapTags);
}

export interface WrappedMessage {
  /** The wrap to publish. */
  wrap: VerifiedEvent;
  /** The message inside, and its id, which replies name in `e`. */
  message: ChatMessage;
  /**
   * Seal and wrap the same message for the sender, as NIP-17 asks, so the
   * user's other clients show it. Built only when called, so an extension's
   * prompts for it can wait until the request is done with.
   */
  buildCopy: () => Promise<VerifiedEvent>;
}

/** Seal `template` with the signer's key and wrap it for `recipient`. */
export async function wrapMessage(
  signer: EventSigner,
  nip44: Cipher,
  recipient: string,
  template: MessageTemplate,
  wrapTags: readonly string[][],
): Promise<WrappedMessage> {
  const message = chatMessage(signer.pubkey, template, wrapTags);
  const wrap = await sealAndWrap(signer, nip44, message, recipient, wrapTags);
  return { wrap, message, buildCopy: () => sealAndWrap(signer, nip44, message, signer.pubkey, wrapTags) };
}

/** `wrapMessage` for a key held in this process, synchronously. */
export function wrapWithKey(
  secretKey: Uint8Array,
  recipient: string,
  template: MessageTemplate,
  wrapTags: readonly string[][],
): VerifiedEvent {
  return sealAndWrapWithKey(secretKey, chatMessage(getPublicKey(secretKey), template, wrapTags), recipient, wrapTags);
}

/** One message wrapped for `recipient` and again for the sender, each under its own one-time key. */
export function wrapWithKeyAndCopy(
  secretKey: Uint8Array,
  recipient: string,
  template: MessageTemplate,
  wrapTags: readonly string[][],
): { wrap: VerifiedEvent; copy: VerifiedEvent; message: ChatMessage } {
  const message = chatMessage(getPublicKey(secretKey), template, wrapTags);
  return {
    message,
    wrap: sealAndWrapWithKey(secretKey, message, recipient, wrapTags),
    copy: sealAndWrapWithKey(secretKey, message, message.pubkey, wrapTags),
  };
}

export interface OpenOptions {
  /**
   * The only pubkey the message may be addressed to, as its sole `p` tag. A
   * group message is dropped: its other recipients have seen it, a code
   * included. Null skips the check (reading a sender copy).
   */
  recipient: string | null;
  /** The pubkey that must have sealed the message, or null for anyone. */
  sender: string | null;
  /** Bound on the wrap's content before any decrypt. */
  maxContentLength?: number;
}

/** The seal inside a wrap, if it is one `sender` validly signed. */
function readSeal(json: string, sender: string | null, maxContentLength: number): NostrEvent | null {
  const seal: unknown = JSON.parse(json);
  if (!isSigned(seal) || seal.kind !== SEAL_KIND) return null;
  if (sender !== null && seal.pubkey !== sender) return null;
  if (!verifyEvent(seal) || seal.content.length > maxContentLength) return null;
  return seal;
}

/** The message inside a seal, if its signer wrote it and it is addressed as `recipient` asks. */
function readMessage(json: string, sealer: string, recipient: string | null): ChatMessage | null {
  const inner: unknown = JSON.parse(json);
  if (!isUnsigned(inner) || inner.kind !== CHAT_KIND || inner.pubkey !== sealer) return null;
  if (recipient !== null) {
    const recipients = inner.tags.filter((tag) => tag[0] === 'p');
    if (recipients.length !== 1 || recipients[0]?.[1] !== recipient) return null;
  }
  const unsigned: Unsigned = {
    pubkey: inner.pubkey,
    created_at: inner.created_at,
    kind: inner.kind,
    tags: inner.tags,
    content: inner.content,
  };
  return { ...unsigned, id: getEventHash(unsigned) };
}

function isOpenable(wrap: NostrEvent, maxContentLength: number): boolean {
  return wrap.kind === GIFT_WRAP_KIND && wrap.content.length <= maxContentLength;
}

/**
 * Open a wrap with `nip44` and return its message, or null when any check
 * fails. The sender is checked before the seal is opened, so a stranger's
 * wrap costs one decrypt, not two: each decrypt may be an extension prompt.
 */
export async function openWrap(nip44: Cipher, wrap: NostrEvent, options: OpenOptions): Promise<ChatMessage | null> {
  const max = options.maxContentLength ?? DEFAULT_MAX_WRAP_CONTENT;
  if (!isOpenable(wrap, max)) return null;
  try {
    const seal = readSeal(await nip44.decrypt(wrap.pubkey, wrap.content), options.sender, max);
    if (seal === null) return null;
    return readMessage(await nip44.decrypt(seal.pubkey, seal.content), seal.pubkey, options.recipient);
  } catch {
    return null;
  }
}

/** `openWrap` with a key held in this process, synchronously. */
export function openWrapWithKey(wrap: NostrEvent, secretKey: Uint8Array, options: OpenOptions): ChatMessage | null {
  const max = options.maxContentLength ?? DEFAULT_MAX_WRAP_CONTENT;
  if (!isOpenable(wrap, max)) return null;
  try {
    const seal = readSeal(nip44Decrypt(wrap.content, getConversationKey(secretKey, wrap.pubkey)), options.sender, max);
    if (seal === null) return null;
    const json = nip44Decrypt(seal.content, getConversationKey(secretKey, seal.pubkey));
    return readMessage(json, seal.pubkey, options.recipient);
  } catch {
    return null;
  }
}
