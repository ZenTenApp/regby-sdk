/**
 * Wire constants. Each is fixed by the ReGBY spec (regby-middleware
 * `docs/spec.md`) or by the reference DM relays; a drift here is a request
 * the broker or the relays silently drop.
 */

/**
 * The spec revision this SDK speaks: the date of the last wire change in
 * regby-middleware `docs/spec.md`. Bumped with the minor version whenever
 * the wire changes.
 */
export const PROTOCOL_REVISION = '2026-12-18';

/** NIP-04 encrypted DM. */
export const NIP04_KIND = 4;
/** NIP-59 gift wrap, the outer layer of a NIP-17 message. */
export const GIFT_WRAP_KIND = 1059;
/** NIP-59 seal, signed by the real sender. */
export const SEAL_KIND = 13;
/** NIP-17 chat message: the ReGBY event itself, unsigned. */
export const CHAT_KIND = 14;
/** NIP-42 relay authentication. */
export const AUTH_KIND = 22242;

/** A code is exactly this many decimal digits. */
export const CODE_LENGTH = 8;
/** How many codes there are: 00000000 to 99999999. */
export const CODE_SPACE = 10 ** CODE_LENGTH;

/** A code is redeemable for one minute from its (skew-clamped) request time. */
export const CODE_TTL_SECONDS = 60;

/** A code answers `regby_code_expired` until one hour, then `regby_code_locked`. */
export const CODE_ANSWER_SECONDS = 60 * 60;

/** A number is never issued again within 72 hours; past that it answers `regby_code_not_found`. */
export const CODE_REUSE_SECONDS = 72 * 60 * 60;

/** The furthest NIP-40 expiration the spec allows on a request or reply, from its `created_at`. */
export const MAX_EXPIRY_SECONDS = 72 * 60 * 60;

/** What a request asks: one minute under that limit, to absorb clock skew. */
export const DEFAULT_EVENT_EXPIRY_SECONDS = MAX_EXPIRY_SECONDS - 60;

/** The reference broker's `REGBY_CLOCK_SKEW_SECONDS`. Set per broker in `BrokerConfig`. */
export const DEFAULT_CLOCK_SKEW_SECONDS = 30;

/** The broker's cheap first bound on text characters; `fitsRelays` is the real limit. */
export const MAX_CONTENT_CHARS = 4096;

/** The reference relays refuse an event whose JSON is over this many bytes. */
export const DEFAULT_MAX_EVENT_BYTES = 4096;

/** The reference broker's `client` tag, part of the size of every reply it sends. */
export const DEFAULT_BROKER_CLIENT_NAME = 'regby-middleware';

/** 32-byte lowercase hex, the only pubkey form on the wire. */
export const HEX_PUBKEY_RE = /^[0-9a-f]{64}$/;
