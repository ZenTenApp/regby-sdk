/**
 * The ReGBY round trip over the DM relays: send a request to the broker and
 * read the reply that names it in `e`, in the envelope the request used.
 *
 * Requests go out as NIP-17 gift wraps by default, or as NIP-04 kind 4s when
 * the app sets `envelope: 'nip04'`. The subscription opens before the
 * publish, so a fast reply cannot be missed. Nothing the relays say is
 * trusted: a kind 4 must be signed by the broker, a wrap sealed by it, and
 * either must name the request in `e`.
 */
import type { Filter } from 'nostr-tools/filter';
import { SimplePool } from 'nostr-tools/pool';
import { verifyEvent, type Event as NostrEvent, type VerifiedEvent } from 'nostr-tools/pure';

import { decryptKind4Content, encryptKind4Content, kind4Template } from '../envelope/nip04';
import { openWrap, wrapMessage } from '../envelope/nip17';
import type { IncidentReporter, ReportedAction } from '../guardian/types';
import type { MatchStore } from '../match/store';
import { isCode, normalizeCode } from '../protocol/code';
import {
  DEFAULT_BROKER_CLIENT_NAME,
  DEFAULT_CLOCK_SKEW_SECONDS,
  DEFAULT_EVENT_EXPIRY_SECONDS,
  DEFAULT_MAX_EVENT_BYTES,
  GIFT_WRAP_KIND,
  HEX_PUBKEY_RE,
  MAX_EXPIRY_SECONDS,
  NIP04_KIND,
} from '../protocol/constants';
import { RegbyError, isRegbyError, toRegbyError, type RelayFailure } from '../protocol/errors';
import { codeExpiresAt } from '../protocol/expiry';
import { CODE_TAG, FROM_TAG, INTENT_TAG, REPLY_INTENT, isFailureFor, type FailureIntent, type RequestIntent } from '../protocol/intents';
import { assertRequestable, type RelayLimits } from '../protocol/limits';
import { codeTagMismatch, hasTag, nonceTag, readCodeTag, readIntent, readPubkeyTag, relayTags } from '../protocol/tags';
import { utf8Length } from '../protocol/text';
import { systemClock, unixSeconds } from '../protocol/time';
import type { ChatMessage, Cipher, RegbySigner } from '../types';
import { TimeoutError, deferred, failingAs, throwIfAborted, withTimeout } from './async';
import { DEFAULT_TIMEOUTS, SILENT_LOGGER } from './defaults';
import { callListener } from './listeners';
import type { BrokerMessage } from './messages';
import { CodeSessionImpl } from './code-session';
import { RelayGate } from './relays';
import type {
  AuthSigner,
  ContentPolicy,
  Envelope,
  FollowUp,
  FollowUpOptions,
  CodeSession,
  PoolCloseReason,
  PoolSubscription,
  Redeemed,
  RegbyClient,
  RegbyClientOptions,
  RegbyLogger,
  RegbyPool,
  RegbyTimeouts,
  RequestOptions,
} from './types';
import { assertClientName, assertRelayUrls, hexPubkey } from './validate';

/**
 * How far before this device's clock to read wraps from. A wrap shows neither
 * author nor `e`, so replies and follow-ups are found by recipient and time,
 * stamped by their sender's clock. A device clock running fast moves the
 * window past them, so the window covers as far ahead as relays let a clock
 * run: they commonly refuse events stamped over 15 minutes in the future.
 */
const WRAP_LOOKBACK_SECONDS = 15 * 60;

/** Opened wraps kept per client: each NIP-17 subscription reads every wrap to this key. */
const OPENED_WRAPS_MAX = 256;

/** Event ids remembered per subscription, so one that several relays or a resubscription bring is handled once. */
const SEEN_IDS_MAX = 1024;

/** The longest wait before reopening a relay subscription: `resubscribeMs` doubles up to here. */
const RESUBSCRIBE_MAX_MS = 30_000;

/** A relay subscription that lived this long held: its reopening starts the backoff over and reads on from its opening. */
const RESUBSCRIBE_STABLE_MS = 60_000;

/** Only `redeem()` puts objects here, so a follow-up cannot be pointed at another merchant. */
const issuedRedeems = new WeakSet<Redeemed>();

/** A request ready to publish, and how its replies are found and read. */
interface Outgoing {
  event: VerifiedEvent;
  /** What replies name in `e`: the kind 4's id, or the NIP-17 message's. */
  id: string;
  filter: Filter;
  read: (event: NostrEvent) => Promise<BrokerMessage | null>;
  /** NIP-17's sender copy; null for a kind 4, which its author reads as is. */
  buildCopy: (() => Promise<VerifiedEvent>) | null;
}

interface Reply {
  /** The broker's refusal, or null for the success reply. */
  failure: FailureIntent | null;
  tags: string[][];
  /** Broker clock, unix seconds. */
  createdAt: number;
  /** Local epoch ms it arrived. */
  receivedAt: number;
  /** Plain text for a success, `""` for a failure. */
  content: string;
}

interface SentRequest {
  reply: Promise<Reply>;
  createdAt: number;
  id: string;
  close: () => void;
}

/** The cache key of a wrap opened expecting `sender`, or anyone when null. */
const openedKey = (wrapId: string, sender: string | null): string => `${wrapId}:${sender ?? '*'}`;

/** The first relay's reason in a pool's `onclose`, for the log. */
function closeReason(reasons: readonly PoolCloseReason[]): string {
  const first = reasons[0];
  if (first === undefined) return '';
  return typeof first === 'string' ? first : first.reason;
}

/** Drop the oldest keys past `max`: a Set or a Map iterates in insertion order. */
function trimOldest(keys: Set<string> | Map<string, unknown>, max: number): void {
  for (const key of keys.keys()) {
    if (keys.size <= max) return;
    keys.delete(key);
  }
}

/**
 * The one runtime gap the SDK can still report. A missing `TextDecoder`
 * never gets this far: nostr-tools builds one as it loads, so the import
 * itself throws, and the setup docs say to load the polyfill first.
 */
function assertEnvironment(): void {
  const scope = globalThis as { crypto?: { getRandomValues?: unknown } };
  if (typeof scope.crypto?.getRandomValues !== 'function') {
    throw new RegbyError('environment', {
      message: 'crypto.getRandomValues is missing. On React Native, import react-native-get-random-values first.',
    });
  }
}

const ENVELOPES: readonly string[] = ['nip04', 'nip17'] satisfies Envelope[];

function validateOptions(options: RegbyClientOptions): void {
  if (!HEX_PUBKEY_RE.test(options.signer.pubkey)) throw new TypeError('signer.pubkey must be 64 lowercase hex characters');
  assertRelayUrls(options.relays);
  // Plain JS callers can still pass the retired 'auto'.
  if (options.envelope !== undefined && !ENVELOPES.includes(options.envelope)) {
    throw new TypeError("envelope must be 'nip04' or 'nip17'");
  }
  assertClientName(options.clientName);
  const expiry = options.eventExpirySeconds;
  if (expiry !== undefined && (expiry <= 0 || expiry > MAX_EXPIRY_SECONDS)) {
    throw new TypeError(`eventExpirySeconds must be within 1..${MAX_EXPIRY_SECONDS}`);
  }
}

class Client implements RegbyClient {
  readonly pubkey: string;
  private readonly signer: RegbySigner;
  private readonly brokerPubkey: string;
  private readonly clockSkewSeconds: number;
  private readonly relays: readonly string[];
  private readonly clientName: string;
  private readonly envelope: Envelope;
  private readonly pool: RegbyPool;
  private readonly ownPool: SimplePool | null;
  private readonly gate: RelayGate;
  private readonly contentPolicy: ContentPolicy | null;
  private readonly matches: MatchStore | null;
  private readonly reporter: IncidentReporter | null;
  private readonly limits: RelayLimits;
  private readonly eventExpirySeconds: number;
  private readonly strictCodeTag: boolean;
  private readonly timeouts: RegbyTimeouts;
  private readonly logger: RegbyLogger;
  private readonly clock: () => number;
  private readonly release: () => void;
  private readonly onauth: AuthSigner;
  /** Every open `subscribe`, by its closer. */
  private readonly subscriptions = new Set<() => void>();
  /** Aborted by `close()`: every call still waiting rejects with `closed`. */
  private readonly closing = new AbortController();
  /** Live code sessions: their timers would otherwise outlive the client. */
  private readonly sessions = new Set<CodeSession>();
  /** Opened wraps by id and expected sealer, so no wrap is decrypted twice: each decrypt may be an extension prompt. */
  private readonly openedWraps = new Map<string, Promise<ChatMessage | null>>();
  private closed = false;

  constructor(options: RegbyClientOptions) {
    assertEnvironment();
    validateOptions(options);
    this.signer = options.signer;
    this.pubkey = options.signer.pubkey;
    this.brokerPubkey = hexPubkey(options.broker.pubkey, 'broker.pubkey');
    this.clockSkewSeconds = options.broker.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;
    this.relays = options.relays;
    this.clientName = options.clientName;
    this.envelope = options.envelope ?? 'nip17';
    if (options.pool === undefined) {
      // Ping, so a socket that died without a close (sleep, a network change) is noticed and resubscribed.
      const own = new SimplePool({ enablePing: true });
      this.ownPool = own;
      this.pool = own;
    } else {
      this.ownPool = null;
      this.pool = options.pool;
    }
    this.contentPolicy = options.contentPolicy ?? null;
    this.matches = options.matches ?? null;
    this.reporter = options.reporter ?? null;
    this.limits = {
      maxEventBytes: options.maxEventBytes ?? DEFAULT_MAX_EVENT_BYTES,
      brokerClientName: options.broker.clientName ?? DEFAULT_BROKER_CLIENT_NAME,
    };
    this.eventExpirySeconds = options.eventExpirySeconds ?? DEFAULT_EVENT_EXPIRY_SECONDS;
    this.strictCodeTag = options.strictCodeTag ?? true;
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
    this.logger = options.logger ?? SILENT_LOGGER;
    this.clock = options.clock ?? systemClock;
    this.release = options.signer.retain?.() ?? (() => undefined);
    this.onauth = (template) => this.signer.signEvent(template);
    this.gate = new RelayGate(this.pool, this.onauth, this.timeouts, this.logger);
  }

  request(text = '', options: RequestOptions = {}): Promise<CodeSession> {
    return this.reporting('request', () => this.requestCode(text, options));
  }

  redeem(input: string | number, options: RequestOptions = {}): Promise<Redeemed> {
    return this.reporting('redeem', () => this.redeemCode(input, options));
  }

  sendFollowUp(redeemed: Redeemed, content: string, options: RequestOptions = {}): Promise<void> {
    return this.reporting('send-follow-up', () => this.publishFollowUp(redeemed, content, options));
  }

  private async requestCode(text: string, options: RequestOptions): Promise<CodeSession> {
    assertRequestable(text, this.limits);
    this.applyPolicy(text);
    // Notices can reach a relay before the reply: hold them until the session exists.
    const early: BrokerMessage[] = [];
    let session: CodeSessionImpl | null = null;
    const request = await this.send('request_regby_code', text, [nonceTag()], options, (message) => {
      if (session === null) early.push(message);
      else void session.receive(message);
    });
    try {
      const reply = await request.reply;
      this.assertOpen();
      if (reply.failure !== null) throw new RegbyError(reply.failure);
      // The code travels only in its tag; the content is our own text echoed.
      const code = readCodeTag(reply.tags);
      if (code === undefined || !isCode(code)) throw new RegbyError('malformed');
      const expiresAt = codeExpiresAt(request.createdAt, reply.createdAt, reply.receivedAt, this.clockSkewSeconds);
      const live: CodeSessionImpl = new CodeSessionImpl({
        code,
        expiresAt,
        requestId: request.id,
        sentText: text,
        strictCodeTag: this.strictCodeTag,
        noticeGraceMs: this.timeouts.noticeGraceMs,
        clock: this.clock,
        logger: this.logger,
        matches: this.matches,
        reporter: this.reporter,
        // Its last timer, or stop(): the session is done with the client then.
        closeSubscription: () => {
          request.close();
          this.sessions.delete(live);
        },
      });
      session = live;
      this.sessions.add(live);
      for (const message of early) void live.receive(message);
      return live;
    } catch (err) {
      request.close();
      throw err;
    }
  }

  private async redeemCode(input: string | number, options: RequestOptions): Promise<Redeemed> {
    const code = normalizeCode(input);
    if (code === null) throw new RegbyError('invalid-code');
    // The broker reads the code from the tag alone; the content stays empty.
    // No nonce: asked again within the second, the earlier reply answers it.
    const request = await this.send('request_regby_content', '', [[CODE_TAG, code]], options);
    try {
      const reply = await request.reply;
      if (codeTagMismatch(reply.tags, code, this.strictCodeTag)) throw new RegbyError('malformed');
      if (reply.failure !== null) throw new RegbyError(reply.failure);
      // A success always names the merchant; one without it broke protocol.
      const from = readPubkeyTag(reply.tags, FROM_TAG);
      if (from === null) throw new RegbyError('malformed');
      this.applyPolicy(reply.content);
      const redeemed = Object.freeze({ code, content: reply.content, from }) as Redeemed;
      issuedRedeems.add(redeemed);
      return redeemed;
    } finally {
      request.close();
    }
  }

  private async publishFollowUp(redeemed: Redeemed, content: string, options: RequestOptions): Promise<void> {
    const tags = followUpTags(redeemed);
    this.assertOpen();
    const nip44 = this.signer.nip44;
    if (nip44 === null) throw new RegbyError('signer', { message: 'A follow-up is NIP-17 and needs a NIP-44 signer' });
    throwIfAborted(options.signal);
    const { urls, failures: unready } = await this.interruptible(this.readyRelays(), options.signal);
    const createdAt = unixSeconds(this.clock());
    const { wrap, buildCopy } = await this.interruptible(
      failingAs('signer', () =>
        wrapMessage(this.signer, nip44, redeemed.from, { created_at: createdAt, tags, content }, this.wrapTags(createdAt)),
      ),
      options.signal,
    );
    if (utf8Length(JSON.stringify(wrap)) > this.limits.maxEventBytes) throw new RegbyError('too-long');
    const published = await this.interruptible(this.gate.publish(urls, wrap), options.signal);
    if (published.accepted === 0) throw new RegbyError('not-published', { relayFailures: [...unready, ...published.failures] });
    void this.publishCopy(urls, buildCopy);
  }

  listenFollowUps(listener: (followUp: FollowUp) => void, options: FollowUpOptions = {}): () => void {
    this.assertOpen();
    const nip44 = this.signer.nip44;
    let cancelled = false;
    let closeSub: (() => void) | null = null;
    const fail = (err: unknown): void => {
      if (cancelled) return;
      this.reportFailure('listen-follow-ups', err);
      options.onError?.(toRegbyError(err));
    };
    if (nip44 === null) {
      fail(new RegbyError('signer', { message: 'Follow-ups are NIP-17 and need a NIP-44 signer' }));
      return () => undefined;
    }
    const since = options.since ?? unixSeconds(this.clock()) - WRAP_LOOKBACK_SECONDS;
    const deliver = async (wrap: NostrEvent): Promise<void> => {
      const message = await this.openOnce(nip44, wrap, null);
      if (message === null || message.pubkey === this.pubkey || message.pubkey === this.brokerPubkey) return;
      // Event 6 carries a code and no intent: it is not addressed to the broker.
      const code = readCodeTag(message.tags);
      if (code === undefined || !isCode(code) || readIntent(message.tags) !== undefined) return;
      const match = this.matches === null ? null : await this.matches.recognize(message);
      if (!cancelled) callListener(() => listener({ message, code, match }));
    };
    // A relay down now is tried again, as a dropped one is: an inbox opened offline comes alive with the network.
    this.gate.ready(this.relays).then(({ ready, failures }) => {
      if (cancelled || this.closed) return;
      if (ready.length === 0) fail(new RegbyError('no-relay', { relayFailures: failures }));
      const filter = { kinds: [GIFT_WRAP_KIND], '#p': [this.pubkey], since };
      closeSub = this.subscribe(ready, filter, (wrap) => {
        deliver(wrap).catch(fail);
      }, failures.map((failure) => failure.relay));
    }, fail);
    return () => {
      cancelled = true;
      closeSub?.();
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closing.abort();
    for (const session of [...this.sessions]) session.stop();
    for (const unsubscribe of [...this.subscriptions]) unsubscribe();
    this.ownPool?.destroy();
    this.release();
  }

  /** Run a public call, telling the reporter what stopped it. The caller gets the failure untouched. */
  private async reporting<T>(action: ReportedAction, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      this.reportFailure(action, err);
      throw err;
    }
  }

  /**
   * Only ReGBY's own failures are for the operator. After `close()` a call
   * fails because its sockets were cut, and an error that is no `RegbyError`
   * is the app's: a bad argument, or a listener or store that threw.
   */
  private reportFailure(action: ReportedAction, error: unknown): void {
    if (!this.closed && isRegbyError(error)) this.reporter?.report({ kind: 'error', action, error });
  }

  /**
   * Publish one request and hand back its reply. `onNotice` sees every other
   * message the broker sends naming this request: a merchant's notices.
   */
  private async send(
    intent: RequestIntent,
    plaintext: string,
    extraTags: string[][],
    { signal }: RequestOptions,
    onNotice?: (message: BrokerMessage) => void,
  ): Promise<SentRequest> {
    this.assertOpen();
    throwIfAborted(signal);
    const cipher = this.envelopeCipher();
    const { urls, failures: unready } = await this.interruptible(this.readyRelays(), signal);
    const createdAt = unixSeconds(this.clock());
    const tags = [['p', this.brokerPubkey], [INTENT_TAG, intent], ...extraTags];
    const outgoing = await this.interruptible(
      this.envelope === 'nip17'
        ? this.wrapRequest(cipher, createdAt, tags, plaintext)
        : this.kind4Request(cipher, createdAt, tags, plaintext),
      signal,
    );

    const replied = deferred<Reply>();
    let answered = false;
    const onMessage = (message: BrokerMessage): void => {
      if (!hasTag(message.tags, 'e', outgoing.id)) return;
      const replyIntent = readIntent(message.tags);
      if (replyIntent === undefined) return;
      const failure = isFailureFor(intent, replyIntent) ? replyIntent : null;
      if (replyIntent !== REPLY_INTENT[intent] && failure === null) {
        onNotice?.(message);
        return;
      }
      if (answered) return;
      answered = true;
      const reply = { failure, tags: message.tags, createdAt: message.createdAt, receivedAt: this.clock() };
      if (failure !== null) {
        replied.resolve({ ...reply, content: '' });
        return;
      }
      message.text().then(
        (content) => replied.resolve({ ...reply, content }),
        (err: unknown) => replied.reject(new RegbyError('malformed', { cause: err })),
      );
    };

    const close = this.subscribe(urls, outgoing.filter, (event) => {
      outgoing.read(event).then(
        (message) => {
          if (message !== null) onMessage(message);
        },
        () => undefined,
      );
    });

    const reply = withTimeout(this.interruptible(replied.promise, signal), this.timeouts.requestMs).catch((err: unknown) => {
      throw err instanceof TimeoutError ? new RegbyError('timeout') : err;
    });
    // The broker can answer before the publish settles: observe the reply now,
    // or an early refusal is an unhandled rejection.
    reply.catch(() => undefined);
    /** The request never went out: settle the reply too, so its timer and listeners go with it. */
    const abandon = (err: unknown): never => {
      replied.reject(err);
      close();
      throw err;
    };

    const { accepted, failures } = await this.interruptible(this.gate.publish(urls, outgoing.event), signal).catch(abandon);
    this.logger.debug('Request published', { intent, envelope: this.envelope, relays: urls.length, accepted });
    if (accepted === 0) abandon(new RegbyError('not-published', { relayFailures: [...unready, ...failures] }));
    // Only for a request that went out, and only once its reply settles, so an
    // extension's prompts for the copy hold back neither request nor answer.
    const { buildCopy } = outgoing;
    if (buildCopy !== null) {
      const sendCopy = (): void => void this.publishCopy(urls, buildCopy);
      reply.then(sendCopy, sendCopy);
    }
    return { reply, createdAt, id: outgoing.id, close };
  }

  /** A NIP-04 kind 4 request. Empty content is never encrypted. */
  private async kind4Request(nip04: Cipher, createdAt: number, tags: string[][], plaintext: string): Promise<Outgoing> {
    const broker = this.brokerPubkey;
    const content = await failingAs('signer', () => encryptKind4Content(nip04, broker, plaintext));
    const event = await failingAs('signer', () =>
      this.signer.signEvent(kind4Template(createdAt, [...tags, ...this.wrapTags(createdAt)], content)),
    );
    const maxLength = this.limits.maxEventBytes;
    return {
      event,
      id: event.id,
      buildCopy: null,
      filter: { kinds: [NIP04_KIND], authors: [broker], '#p': [this.pubkey], '#e': [event.id] },
      // The relay filter is not a trust boundary, and a shared pool may not verify.
      read: (incoming) => {
        if (incoming.kind !== NIP04_KIND || incoming.pubkey !== broker || !verifyEvent(incoming)) return Promise.resolve(null);
        return Promise.resolve({
          id: incoming.id,
          tags: incoming.tags,
          createdAt: incoming.created_at,
          text: () => decryptKind4Content(nip04, broker, incoming.content, maxLength),
        });
      },
    };
  }

  /** A NIP-17 request: the message sealed by the signer, wrapped by a one-time key. */
  private async wrapRequest(nip44: Cipher, createdAt: number, tags: string[][], plaintext: string): Promise<Outgoing> {
    const template = { created_at: createdAt, tags, content: plaintext };
    const { wrap, message, buildCopy } = await failingAs('signer', () =>
      wrapMessage(this.signer, nip44, this.brokerPubkey, template, this.wrapTags(createdAt)),
    );
    return {
      event: wrap,
      id: message.id,
      buildCopy,
      // A wrap shows neither author nor `e`: read every wrap to this key from
      // around the request, and keep those the broker sealed.
      filter: { kinds: [GIFT_WRAP_KIND], '#p': [this.pubkey], since: createdAt - WRAP_LOOKBACK_SECONDS },
      read: async (incoming) => {
        const opened = await this.openOnce(nip44, incoming, this.brokerPubkey);
        if (opened === null) return null;
        return { id: opened.id, tags: opened.tags, createdAt: opened.created_at, text: () => Promise.resolve(opened.content) };
      },
    };
  }

  private openOnce(nip44: Cipher, wrap: NostrEvent, sender: string | null): Promise<ChatMessage | null> {
    const key = openedKey(wrap.id, sender);
    const known = this.openedWraps.get(key);
    if (known !== undefined) return known;
    const opened = openWrap(nip44, wrap, {
      recipient: this.pubkey,
      sender,
      maxContentLength: this.limits.maxEventBytes,
    });
    this.remember(key, opened);
    return opened;
  }

  private remember(key: string, opened: Promise<ChatMessage | null>): void {
    this.openedWraps.set(key, opened);
    trimOldest(this.openedWraps, OPENED_WRAPS_MAX);
  }

  /** Publish a sender copy. Only the user's other clients read it, so a failure costs the copy alone. */
  private async publishCopy(urls: readonly string[], buildCopy: () => Promise<VerifiedEvent>): Promise<void> {
    const copy = await buildCopy().catch(() => null);
    if (copy === null || this.closed) return;
    // It comes back on reply filters; it is our own, so mark it opened as nothing.
    for (const sender of [this.brokerPubkey, null]) this.remember(openedKey(copy.id, sender), Promise.resolve(null));
    await this.gate.publish(urls, copy);
  }

  /**
   * Hold `filter` open on every relay in `urls`, and on each in `waiting` once
   * it can be readied, until the returned function runs. Each relay has a
   * subscription of its own: nostr-tools ends one for good when its socket
   * drops and says so only through `onclose`, so that relay is readied again
   * (AUTH first, or the DM relays show nothing) and resubscribed. Each event
   * reaches `onevent` once, whichever relay or resubscription brings it, and
   * none after the close.
   */
  private subscribe(
    urls: readonly string[],
    filter: Filter,
    onevent: (event: NostrEvent) => void,
    waiting: readonly string[] = [],
  ): () => void {
    let open = true;
    const seen = new Set<string>();
    const deliver = (event: NostrEvent): void => {
      if (!open || seen.has(event.id)) return;
      seen.add(event.id);
      trimOldest(seen, SEEN_IDS_MAX);
      onevent(event);
    };
    const holds = [
      ...urls.map((url) => this.holdOpen(url, filter, deliver, true)),
      ...waiting.map((url) => this.holdOpen(url, filter, deliver, false)),
    ];
    const close = (): void => {
      if (!open) return;
      open = false;
      this.subscriptions.delete(close);
      for (const release of holds) release();
    };
    this.subscriptions.add(close);
    return close;
  }

  /**
   * One relay's part of `subscribe`. A close nobody asked for reopens it after
   * a backoff. The caller's own timeout, not this, decides how long a call
   * waits.
   */
  private holdOpen(url: string, initial: Filter, onevent: (event: NostrEvent) => void, readyNow: boolean): () => void {
    let released = false;
    let filter = initial;
    let sub: PoolSubscription | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;

    const subscribe = (): void => {
      const openedAt = this.clock();
      sub = this.pool.subscribeMany([url], filter, {
        onevent,
        onauth: this.onauth,
        onclose: (reasons) => {
          if (released) return;
          sub = null;
          const held = this.clock() - openedAt >= RESUBSCRIBE_STABLE_MS;
          failures = held ? 0 : failures + 1;
          // One that held had read everything up to its opening, so read
          // again from there: the drop itself may be noticed hours late, on
          // waking from sleep, and what came since carries its sender's clock.
          if (held && filter.since !== undefined) {
            filter = { ...filter, since: Math.max(filter.since, unixSeconds(openedAt) - WRAP_LOOKBACK_SECONDS) };
          }
          this.logger.warn('Relay subscription closed, opening it again', { relay: url, reason: closeReason(reasons) });
          retry();
        },
      });
    };
    const retry = (): void => {
      const wait = Math.min(this.timeouts.resubscribeMs * 2 ** failures, RESUBSCRIBE_MAX_MS);
      timer = setTimeout(() => {
        timer = null;
        void this.gate.ready([url]).then(({ ready }) => {
          if (released) return;
          if (ready.length > 0) {
            subscribe();
            return;
          }
          failures += 1;
          retry();
        });
      }, wait);
    };

    if (readyNow) subscribe();
    else retry();
    return () => {
      released = true;
      if (timer !== null) clearTimeout(timer);
      sub?.close();
      sub = null;
    };
  }

  /** The cipher the configured envelope needs. No fallback: the app chose what relays may see. */
  private envelopeCipher(): Cipher {
    if (this.envelope === 'nip17') {
      if (this.signer.nip44 === null) throw new RegbyError('signer', { message: 'The nip17 envelope needs a signer with NIP-44; set envelope to nip04 for one without' });
      return this.signer.nip44;
    }
    if (this.signer.nip04 === null) throw new RegbyError('signer', { message: 'The nip04 envelope needs a signer with NIP-04; set envelope to nip17 for one without' });
    return this.signer.nip04;
  }

  /** The relays usable now, and why the rest are not: a later `not-published` reports both. */
  private async readyRelays(): Promise<{ urls: string[]; failures: RelayFailure[] }> {
    const { ready, failures } = await this.gate.ready(this.relays);
    if (ready.length === 0) throw new RegbyError('no-relay', { relayFailures: failures });
    this.assertOpen();
    return { urls: ready, failures };
  }

  private wrapTags(createdAt: number): string[][] {
    return relayTags(createdAt + this.eventExpirySeconds, this.clientName);
  }

  private applyPolicy(text: string): void {
    if (this.contentPolicy === null) return;
    try {
      this.contentPolicy.check(text);
    } catch (err) {
      throw new RegbyError('content-policy', { cause: err });
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new RegbyError('closed');
  }

  /**
   * `step`, or a rejection as soon as the call is aborted or the client
   * closes. Connecting, AUTH and an extension's prompt can each take many
   * seconds; the step runs on, but the call no longer waits for it, so a call
   * aborted before its publish sends nothing and a closed client starts
   * nothing new.
   */
  private interruptible<T>(step: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    const stopped = deferred<never>();
    const onAbort = (): void => stopped.reject(new RegbyError('aborted', { cause: signal?.reason }));
    const onClose = (): void => stopped.reject(new RegbyError('closed'));
    signal?.addEventListener('abort', onAbort, { once: true });
    this.closing.signal.addEventListener('abort', onClose, { once: true });
    if (signal?.aborted === true) onAbort();
    if (this.closed) onClose();
    return Promise.race([step, stopped.promise]).finally(() => {
      signal?.removeEventListener('abort', onAbort);
      this.closing.signal.removeEventListener('abort', onClose);
    });
  }
}

/** A ReGBY client for one signed-in identity. Close it on sign-out. */
export function createRegbyClient(options: RegbyClientOptions): RegbyClient {
  return new Client(options);
}

/**
 * Event 6's tags: `p` the redeem's merchant and the code it redeemed. For an
 * app that sends follow-ups through its own DM stack; NIP-17 only.
 */
export function followUpTags(redeemed: Redeemed): string[][] {
  if (!issuedRedeems.has(redeemed)) throw new TypeError('A follow-up takes a Redeemed returned by redeem()');
  return [
    ['p', redeemed.from],
    [CODE_TAG, redeemed.code],
  ];
}
