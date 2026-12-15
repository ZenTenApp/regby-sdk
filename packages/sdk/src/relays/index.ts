/**
 * The reference DM relays: NIP-42 AUTH, `client` tag required, NIP-40
 * expiration capped at 72 h, events capped at 4096 bytes. Both take either
 * envelope. The broker also reads wss://dm3.npub.cx, which is left out: it
 * takes a gift wrap only from a client logged in as the wrap's author, which
 * a one-time key never is (probed 2026-11-29), so under NIP-17, and for every
 * follow-up, it would cost an AUTH and carry nothing. An app on the default
 * NIP-04 envelope may add it.
 *
 * Its own entry, so these URLs ship only in apps that import them: some apps
 * scan their bundle for relay hosts and fail on any not on their list.
 */
export const REGBY_REFERENCE_RELAYS: readonly string[] = ['wss://dm1.zentext.me', 'wss://dm2.nostr.box'];
