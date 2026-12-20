import { decode as decodeNip19 } from 'nostr-tools/nip19';

/** `npub` as 64 hex, or null for anything else (an nsec, a bad checksum). Operators publish keys as npubs; the wire wants hex. */
export function npubToHex(npub: string): string | null {
  try {
    const decoded = decodeNip19(npub);
    return decoded.type === 'npub' ? decoded.data : null;
  } catch {
    return null;
  }
}
