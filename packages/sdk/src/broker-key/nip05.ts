/**
 * NIP-05 lookup: the pubkey a name's domain lists in its nostr.json. The
 * broker's key is voted from answers like this one, so any doubt about an
 * answer is a failure, never a guess.
 */
import { NIP05_REGEX } from 'nostr-tools/nip05';

import { HEX_PUBKEY_RE } from '../protocol/constants';
import { isRecord } from './json';
import type { FetchLike } from './types';

/** The platform's `fetch`, looked up per call so a test or polyfill set later is the one used. */
const platformFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

/** `address` as the name to look up and the domain that answers, both lower case; null if it is not NIP-05. */
export function parseNip05(address: string): { name: string; domain: string } | null {
  const match = NIP05_REGEX.exec(address);
  const domain = match?.[2];
  if (match === null || domain === undefined) return null;
  // A bare domain is `_@domain`; names and domains are case-insensitive.
  return { name: (match[1] ?? '_').toLowerCase(), domain: domain.toLowerCase() };
}

/**
 * The 64-hex pubkey `address`'s domain lists for its name, or null on any
 * failure: offline, refused, redirected, malformed, or not listed.
 */
export async function resolveNip05(address: string, options: { signal?: AbortSignal; fetch?: FetchLike } = {}): Promise<string | null> {
  const parsed = parseNip05(address);
  if (parsed === null) return null;
  const { name, domain } = parsed;
  const fetcher = options.fetch ?? platformFetch;
  try {
    // NIP-05 fetchers must not follow redirects: the domain itself must answer.
    // Never from the HTTP cache: a source that changes its key must count on
    // the next lookup, not once a stale `max-age` runs out.
    const res = await fetcher(`https://${domain}/.well-known/nostr.json?name=${encodeURIComponent(name)}`, {
      redirect: 'error',
      cache: 'no-store',
      signal: options.signal ?? null,
    });
    if (!res.ok) return null;
    const body = await res.json();
    const names = isRecord(body) ? body.names : undefined;
    const pubkey = isRecord(names) ? names[name] : undefined;
    return typeof pubkey === 'string' && HEX_PUBKEY_RE.test(pubkey) ? pubkey : null;
  } catch {
    return null;
  }
}
