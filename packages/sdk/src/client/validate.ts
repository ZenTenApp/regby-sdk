/** Checks on what an app configures, shared by everything that opens relays. Each throws a `TypeError`: a wiring mistake, not a user's problem. */
import { HEX_PUBKEY_RE } from '../protocol/constants';
import { npubToHex } from '../protocol/npub';

/** `key` as the wire wants it, hex. Operators publish keys as npubs. `option` names it in the error. */
export function hexPubkey(key: string, option: string): string {
  if (HEX_PUBKEY_RE.test(key)) return key;
  const hex = npubToHex(key);
  if (hex !== null) return hex;
  throw new TypeError(`${option} must be an npub or 64 lowercase hex characters`);
}

export function assertRelayUrls(relays: readonly string[]): void {
  if (relays.length === 0) throw new TypeError('relays must name at least one relay');
  if (!relays.every((url) => typeof url === 'string' && /^wss?:\/\//.test(url))) {
    throw new TypeError('relays must be ws:// or wss:// URLs');
  }
}

/** The DM relays refuse writes without a `client` tag. */
export function assertClientName(clientName: string): void {
  if (clientName.trim() === '') throw new TypeError('clientName must not be empty');
}
