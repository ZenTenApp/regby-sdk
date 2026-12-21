import type { BrokerSource } from '../broker-key/types';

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

/** Relays that carry the guardian profiles' kind 0: profile indexers, not DM relays. */
const GUARDIAN_RELAYS: readonly string[] = ['wss://purplepag.es', 'wss://relay.primal.net', 'wss://relay.snort.social'];

/**
 * The "regby Guardian" profile: it names the public broker's key, and takes
 * the reports apps send through `@regby/sdk/guardian`.
 */
export const REGBY_GUARDIAN = 'npub1jttzggaszvtnky6mdkh89934ss9230xkddrzzkz0tw8yd5ksuryq2pvu3x';

/** The same for the staging broker. */
export const REGBY_STAGING_GUARDIAN = 'npub12qu4lrvzgahv5lmsn8pdx20fysz206fh2ga2fmd75kxehrhlluyqvq43tu';

/**
 * Where the public broker's key is published, for `@regby/sdk/broker-key`:
 * a NIP-05 name on two domains, and a profile whose `about` names the key.
 * Any two that agree decide it, so one compromised domain or profile can
 * neither swap the key nor, alone, block it.
 */
export const REGBY_BROKER_SOURCES: readonly BrokerSource[] = [
  { kind: 'nip05', label: 'regby@regby.org', address: 'regby@regby.org' },
  { kind: 'nip05', label: 'regby@nostr.box', address: 'regby@nostr.box' },
  {
    kind: 'profile',
    label: 'regby Guardian',
    npub: REGBY_GUARDIAN,
    relays: GUARDIAN_RELAYS,
  },
];

/** The same three places for the staging broker. */
export const REGBY_STAGING_BROKER_SOURCES: readonly BrokerSource[] = [
  { kind: 'nip05', label: 'regby-staging@regby.org', address: 'regby-staging@regby.org' },
  { kind: 'nip05', label: 'regby-staging@nostr.box', address: 'regby-staging@nostr.box' },
  {
    kind: 'profile',
    label: 'regby-staging Guardian',
    npub: REGBY_STAGING_GUARDIAN,
    relays: GUARDIAN_RELAYS,
  },
];
