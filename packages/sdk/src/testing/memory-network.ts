/**
 * Relays in memory, behaving like the reference DM relays where it matters to
 * ReGBY: NIP-42 AUTH before reads, a kind 4 served only to its author and
 * recipient, a gift wrap only to its recipient, a `client` tag and a capped
 * `expiration` on every write, a size cap, and (optionally) no gift wraps.
 * A subscription made before AUTH sees nothing, as on dm2, so a client that
 * forgets to AUTH first fails here as it would there.
 *
 * Runs anywhere: no sockets, so app tests in Node, browsers and React Native
 * test runners can use it.
 */
import { matchFilter, type Filter } from 'nostr-tools/filter';
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure';

import type { AuthSigner, PoolRelay, PoolSubscribeParams, PoolSubscription, RegbyPool } from '../client/types';
import { AUTH_KIND, DEFAULT_MAX_EVENT_BYTES, GIFT_WRAP_KIND, MAX_EXPIRY_SECONDS, NIP04_KIND } from '../protocol/constants';
import { tagValue } from '../protocol/tags';
import { utf8Length } from '../protocol/text';
import { systemClock, unixSeconds } from '../protocol/time';

export interface MemoryRelayOptions {
  url: string;
  /** Default true. Off, it refuses gift wraps, as dm1 does from one-time keys. */
  acceptsGiftWraps?: boolean;
  /** Default true: AUTH before reads and writes, and DMs only to their parties. */
  requireAuth?: boolean;
  /** Ms after connecting before the AUTH challenge lands. Default 0. */
  challengeDelayMs?: number;
  /** Default 4096. */
  maxEventBytes?: number;
  /** The furthest `expiration` it takes, in seconds. Default 72 h, the spec's limit on requests and replies; reports to Guardian need 10 days. */
  maxExpirySeconds?: number;
}

export interface MemoryPool extends RegbyPool {
  /**
   * Drop this pool's sockets to `urls`, or to every relay, as sleep or a
   * network change does: each subscription on them closes with a reason, as
   * nostr-tools reports it, and AUTH is gone, so the next call connects and
   * AUTHs afresh.
   */
  disconnect(urls?: readonly string[]): void;
  destroy(): void;
}

export interface MemoryRelayControl {
  readonly url: string;
  /** Refuse connections, as a relay that is down. */
  setDown(down: boolean): void;
  /**
   * Leave AUTH from `pubkey`'s pools pending forever, as nostr-tools does
   * after a signer fails, until the pool closes the relay.
   */
  wedgeAuthFor(pubkey: string | null): void;
  /** Every event the relay stored. */
  events(): readonly NostrEvent[];
}

export interface MemoryNetwork {
  /** The relays' URLs, for `createRegbyClient`. */
  readonly relays: readonly string[];
  /** A pool for one participant, as an app would hold. */
  pool(): MemoryPool;
  relay(url: string): MemoryRelayControl;
}

export interface MemoryNetworkOptions {
  relays?: readonly MemoryRelayOptions[];
  /** Epoch ms. */
  clock?: () => number;
}

/** Two relays taking either envelope, as dm2 and dm3 of the reference set do. */
export const MEMORY_RELAY_OPTIONS: readonly MemoryRelayOptions[] = [{ url: 'wss://dm1.regby.test' }, { url: 'wss://dm2.regby.test' }];

const NO_CHALLENGE = "can't perform auth, no challenge was received";

/**
 * What nostr-tools leaves behind once a relay's AUTH went wrong: a promise
 * that never settles, cached for the socket, so every later call hangs too.
 */
const pending = (): Promise<string> => new Promise<string>(() => undefined);

interface Subscription {
  filter: Filter;
  onevent: (event: NostrEvent) => void;
  /** This relay's part of the subscription ended, for `reason`. */
  onclose: (reason: string) => void;
  /** Who the reader was when it subscribed: the relays judge a REQ by the AUTH it was sent under. */
  reader: string | null;
  seen: Set<string>;
  pool: PoolState;
}

interface PoolState {
  authed: Map<string, string>;
  connectedAt: Map<string, number>;
  wedged: Set<string>;
  subs: Set<Subscription>;
  closed: boolean;
}

class MemoryRelay implements MemoryRelayControl {
  readonly url: string;
  readonly stored: NostrEvent[] = [];
  readonly subs = new Set<Subscription>();
  down = false;
  wedgedPubkey: string | null = null;
  private readonly challenge: string;

  constructor(
    readonly options: Required<MemoryRelayOptions>,
    private readonly clock: () => number,
  ) {
    this.url = options.url;
    this.challenge = `challenge-${options.url}`;
  }

  setDown(down: boolean): void {
    this.down = down;
  }

  wedgeAuthFor(pubkey: string | null): void {
    this.wedgedPubkey = pubkey;
  }

  events(): readonly NostrEvent[] {
    return [...this.stored];
  }

  private nowSeconds(): number {
    return unixSeconds(this.clock());
  }

  /** AUTH for one pool: fails until the challenge lands, as nostr-tools does, then signs. */
  async auth(pool: PoolState, sign: AuthSigner): Promise<string> {
    if (pool.wedged.has(this.url)) return pending();
    const connectedAt = pool.connectedAt.get(this.url) ?? this.clock();
    if (!this.options.requireAuth || this.clock() - connectedAt < this.options.challengeDelayMs) {
      throw new Error(NO_CHALLENGE);
    }
    const known = pool.authed.get(this.url);
    if (known !== undefined) return 'authenticated';
    let signed: NostrEvent;
    try {
      signed = await sign({
        kind: AUTH_KIND,
        created_at: this.nowSeconds(),
        tags: [
          ['relay', this.url],
          ['challenge', this.challenge],
        ],
        content: '',
      });
    } catch {
      pool.wedged.add(this.url);
      return pending();
    }
    if (this.wedgedPubkey !== null && signed.pubkey === this.wedgedPubkey) {
      pool.wedged.add(this.url);
      return pending();
    }
    if (signed.kind !== AUTH_KIND || tagValue(signed.tags, 'challenge') !== this.challenge || !verifyEvent(signed)) {
      throw new Error('auth-required: invalid AUTH event');
    }
    pool.authed.set(this.url, signed.pubkey);
    return 'authenticated';
  }

  /** Why the relay refuses `event`, or null to accept it. */
  private refusal(event: NostrEvent): string | null {
    if (!verifyEvent(event)) return 'invalid: bad signature';
    if (event.kind === GIFT_WRAP_KIND && !this.options.acceptsGiftWraps) return 'blocked: gift wraps are not accepted';
    if (tagValue(event.tags, 'client') === undefined) return 'invalid: missing required tag: client';
    const expiration = tagValue(event.tags, 'expiration');
    if (expiration !== undefined && Number(expiration) > this.nowSeconds() + this.options.maxExpirySeconds) {
      return 'invalid: expiration too far in the future';
    }
    if (utf8Length(JSON.stringify(event)) > this.options.maxEventBytes) return 'blocked: event exceeds size limit';
    return null;
  }

  /** Whether `reader` may see `event` on this relay. */
  readable(event: NostrEvent, reader: string | null): boolean {
    if (!this.options.requireAuth) return true;
    const recipient = tagValue(event.tags, 'p');
    if (event.kind === NIP04_KIND) return reader !== null && (reader === event.pubkey || reader === recipient);
    if (event.kind === GIFT_WRAP_KIND) return reader !== null && reader === recipient;
    return true;
  }

  private live(event: NostrEvent): boolean {
    const expiration = tagValue(event.tags, 'expiration');
    return expiration === undefined || Number(expiration) > this.nowSeconds();
  }

  accept(event: NostrEvent): string {
    const refusal = this.refusal(event);
    if (refusal !== null) throw new Error(refusal);
    if (this.stored.some((stored) => stored.id === event.id)) return 'duplicate: already have this event';
    this.stored.push(event);
    for (const sub of this.subs) this.offer(sub, event);
    return '';
  }

  offer(sub: Subscription, event: NostrEvent): void {
    if (sub.pool.closed || sub.seen.has(event.id)) return;
    if (!matchFilter(sub.filter, event) || !this.readable(event, sub.reader) || !this.live(event)) return;
    sub.seen.add(event.id);
    // Async, as over a socket: a handler never runs inside the publish that caused it.
    void Promise.resolve().then(() => {
      if (!sub.pool.closed && this.subs.has(sub)) sub.onevent(event);
    });
  }
}

export function createMemoryNetwork(options: MemoryNetworkOptions = {}): MemoryNetwork {
  const clock = options.clock ?? systemClock;
  const relays = new Map<string, MemoryRelay>();
  for (const relay of options.relays ?? MEMORY_RELAY_OPTIONS) {
    relays.set(
      relay.url,
      new MemoryRelay(
        {
          url: relay.url,
          acceptsGiftWraps: relay.acceptsGiftWraps ?? true,
          requireAuth: relay.requireAuth ?? true,
          challengeDelayMs: relay.challengeDelayMs ?? 0,
          maxEventBytes: relay.maxEventBytes ?? DEFAULT_MAX_EVENT_BYTES,
          maxExpirySeconds: relay.maxExpirySeconds ?? MAX_EXPIRY_SECONDS,
        },
        clock,
      ),
    );
  }
  const urls = [...relays.keys()];

  const find = (url: string): MemoryRelay => {
    const relay = relays.get(url);
    if (relay === undefined) throw new Error(`no memory relay at ${url}`);
    return relay;
  };

  const pool = (): MemoryPool => {
    const state: PoolState = {
      authed: new Map(),
      connectedAt: new Map(),
      wedged: new Set(),
      subs: new Set(),
      closed: false,
    };

    const connect = (url: string): MemoryRelay => {
      const relay = find(url);
      if (relay.down) throw new Error(`connection failed: ${url}`);
      if (!state.connectedAt.has(url)) state.connectedAt.set(url, clock());
      return relay;
    };

    /** The socket to `url` is gone: its AUTH, and every subscription on it, for `reason`. */
    const forget = (url: string, reason: string): void => {
      state.authed.delete(url);
      state.connectedAt.delete(url);
      state.wedged.delete(url);
      const relay = relays.get(url);
      if (relay === undefined) return;
      for (const sub of [...state.subs]) {
        if (!relay.subs.delete(sub)) continue;
        state.subs.delete(sub);
        sub.onclose(reason);
      }
    };

    return {
      // Through then(), so a refused connection rejects instead of throwing.
      ensureRelay: (url): Promise<PoolRelay> =>
        Promise.resolve().then(() => {
          const relay = connect(url);
          return { auth: (sign: AuthSigner) => relay.auth(state, sign) };
        }),

      subscribeMany: (urls, filter, params: PoolSubscribeParams): PoolSubscription => {
        const subs: { relay: MemoryRelay; sub: Subscription }[] = [];
        const seen = new Set<string>();
        // As nostr-tools: `onclose` once every relay's part has closed, with each one's reason.
        const reasons: { url: string; reason: string }[] = [];
        const closed = (url: string, reason: string): void => {
          reasons.push({ url, reason });
          // Async, as over a socket.
          if (reasons.length === urls.length) void Promise.resolve().then(() => params.onclose?.(reasons));
        };
        for (const url of urls) {
          let relay: MemoryRelay;
          try {
            relay = connect(url);
          } catch (err) {
            // nostr-tools passes a failed connection's message, not "Error: ...".
            closed(url, err instanceof Error ? err.message : String(err));
            continue;
          }
          const sub: Subscription = {
            filter,
            onevent: (event) => params.onevent?.(event),
            onclose: (reason) => closed(url, reason),
            reader: state.authed.get(url) ?? null,
            // One set across the subscription's relays: the pool drops an id it already gave.
            seen,
            pool: state,
          };
          relay.subs.add(sub);
          state.subs.add(sub);
          subs.push({ relay, sub });
          for (const event of relay.stored) relay.offer(sub, event);
        }
        return {
          close: () => {
            for (const { relay, sub } of subs) {
              if (!relay.subs.delete(sub)) continue;
              state.subs.delete(sub);
              sub.onclose('closed by caller');
            }
          },
        };
      },

      publish: (urls, event, params = {}): Promise<string>[] =>
        urls.map(async (url) => {
          let relay: MemoryRelay;
          try {
            relay = connect(url);
          } catch (err) {
            // nostr-tools rejects an unreachable relay's publish with a bare string.
            // eslint-disable-next-line @typescript-eslint/only-throw-error
            throw `connection failure: ${String(err)}`;
          }
          if (state.wedged.has(url)) return pending();
          if (relay.options.requireAuth && !state.authed.has(url)) {
            if (params.onauth === undefined) throw new Error('auth-required: authenticate first');
            await relay.auth(state, params.onauth);
          }
          return relay.accept(event);
        }),

      close: (urls) => {
        for (const url of urls) forget(url, 'relay connection closed by us');
      },

      disconnect: (urls = [...relays.keys()]) => {
        for (const url of urls) forget(url, 'relay connection closed');
      },

      destroy: () => {
        state.closed = true;
        for (const url of relays.keys()) forget(url, 'relay connection closed by us');
      },
    };
  };

  return { relays: urls, pool, relay: find };
}
