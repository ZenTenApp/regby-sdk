/**
 * A broker in memory that follows the spec's state machine, so apps test the
 * whole exchange without the real one: request, redeem, a retry inside the
 * minute, conflicts with their notices, expired, locked and not found, in
 * both envelopes, replies in the request's envelope and notices in the
 * merchant's. Ported from regby-middleware `src/server.ts` and `src/store.ts`
 * minus persistence, rate limits and the blacklist; a protocol change lands
 * in the spec first, then here. A CI run of the client against the real
 * broker is planned (PLAN.md, phase 3).
 */
import { generateSecretKey, getPublicKey, verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure';

import { DEFAULT_TIMEOUTS, SILENT_LOGGER } from '../client/defaults';
import { RelayGate } from '../client/relays';
import type { AuthSigner, Envelope, RegbyPool } from '../client/types';
import { decryptKind4Content, encryptKind4Content, kind4Template } from '../envelope/nip04';
import { openWrapWithKey, wrapWithKeyAndCopy } from '../envelope/nip17';
import { parseCodeRequest, parseRedeem, readRequestIntent, type ParseResult } from '../protocol/broker';
import { clampStart } from '../protocol/expiry';
import {
  CODE_ANSWER_SECONDS,
  CODE_LENGTH,
  CODE_SPACE,
  CODE_REUSE_SECONDS,
  CODE_TTL_SECONDS,
  DEFAULT_BROKER_CLIENT_NAME,
  DEFAULT_CLOCK_SKEW_SECONDS,
  DEFAULT_EVENT_EXPIRY_SECONDS,
  GIFT_WRAP_KIND,
  NIP04_KIND,
} from '../protocol/constants';
import {
  CODE_TAG,
  CONFLICT_INTENT,
  DELIVERED_INTENT,
  FROM_TAG,
  INTENT_TAG,
  REPLY_INTENT,
  REQUEST_INTENTS,
  TO_TAG,
  type BrokerIntent,
  type FailureIntent,
} from '../protocol/intents';
import { relayTags, replyHead } from '../protocol/tags';
import { systemClock, unixSeconds } from '../protocol/time';
import { localSigner } from '../signers/local';
import type { MemoryNetwork } from './memory-network';

export interface FakeBrokerSettings {
  /** Default: a fresh key. */
  secretKey?: Uint8Array;
  clockSkewSeconds?: number;
  clientName?: string;
  /** Epoch ms. */
  clock?: () => number;
  /** The next code to issue; default random. A taken number is skipped, as on a collision. */
  nextCode?: () => string;
}

/** Where the broker reads and writes: a memory network, or any pool and its relay URLs. */
export type FakeBrokerOptions = FakeBrokerSettings & ({ network: MemoryNetwork } | { pool: RegbyPool; relays: readonly string[] });

export interface FakeCode {
  readonly code: string;
  readonly content: string;
  readonly merchant: string;
  readonly envelope: Envelope;
  readonly expiresAt: number;
  readonly redeemedBy: string | null;
}

export interface FakeBroker {
  readonly pubkey: string;
  /** AUTH to the relays and start answering. */
  start(): Promise<void>;
  stop(): void;
  /** While true, every code request is answered `regby_code_busy`, as a full store would. */
  setBusy(busy: boolean): void;
  codes(): readonly FakeCode[];
}

/** Who a broker message goes to, on which thread, in which envelope. */
interface Target {
  recipient: string;
  requestId: string;
  envelope: Envelope;
}

interface Row {
  code: string;
  content: string;
  /** Wall clock at issue: decides when the number may be reused. */
  createdAt: number;
  expiresAt: number;
  retainUntil: number;
  redeemedBy: string | null;
  /** The merchant's code request: where its notices go. */
  origin: Target;
  /** Every customer counted for this code, with their notice's `created_at`. */
  redeemers: Map<string, number>;
}

interface Notice {
  origin: Target;
  at: number;
}

type RedeemResult =
  | { ok: true; row: Row; notice: Notice | null }
  | { ok: false; reason: FailureIntent; notice: Notice | null };

interface Request {
  envelope: Envelope;
  id: string;
  pubkey: string;
  createdAt: number;
  tags: string[][];
  /** Plain text: decrypted only when read, for a kind 4. */
  open: () => Promise<string>;
}

const MAX_ISSUE_ATTEMPTS = 20;

/** A uniform code from `crypto.getRandomValues`, never `Math.random`. */
function randomCode(): string {
  const limit = Math.floor(0x1_0000_0000 / CODE_SPACE) * CODE_SPACE;
  const buffer = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buffer);
    const value = buffer[0] ?? limit;
    if (value < limit) return String(value % CODE_SPACE).padStart(CODE_LENGTH, '0');
  }
}

export function createFakeBroker(options: FakeBrokerOptions): FakeBroker {
  const { pool, relays } =
    'network' in options
      ? { pool: options.network.pool(), relays: [...options.network.relays] }
      : { pool: options.pool, relays: [...options.relays] };
  const secretKey = options.secretKey === undefined ? generateSecretKey() : new Uint8Array(options.secretKey);
  const pubkey = getPublicKey(secretKey);
  const signer = localSigner(secretKey);
  const skew = options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;
  const clientName = options.clientName ?? DEFAULT_BROKER_CLIENT_NAME;
  const clock = options.clock ?? systemClock;
  const nextCode = options.nextCode ?? randomCode;
  const onauth: AuthSigner = (template) => signer.signEvent(template);
  const gate = new RelayGate(pool, onauth, DEFAULT_TIMEOUTS, SILENT_LOGGER);
  const rows = new Map<string, Row>();
  /** Events already read: each relay hands the same one. */
  const seen = new Set<string>();
  /** Requests already answered, by message id: a NIP-17 request can reach the broker in wraps with different ids. */
  const answered = new Set<string>();
  const subs: { close(): void }[] = [];
  let busy = false;
  let ready: string[] = [];

  const now = (): number => unixSeconds(clock());

  const purge = (at: number): void => {
    const cutoff = at - CODE_REUSE_SECONDS;
    for (const [code, row] of rows) if (row.createdAt <= cutoff) rows.delete(code);
  };

  const issue = (content: string, at: number, startedAt: number, origin: Target): Row | null => {
    purge(at);
    const expiresAt = startedAt + CODE_TTL_SECONDS;
    if (expiresAt <= at) return null;
    for (let attempt = 0; attempt < MAX_ISSUE_ATTEMPTS; attempt += 1) {
      const code = nextCode();
      if (rows.has(code)) continue;
      const row: Row = {
        code,
        content,
        createdAt: at,
        expiresAt,
        retainUntil: startedAt + CODE_ANSWER_SECONDS,
        redeemedBy: null,
        origin,
        redeemers: new Map(),
      };
      rows.set(code, row);
      return row;
    }
    return null;
  };

  /** Count a customer once per code; the notice is dated past the attempt and the code's last notice. */
  const count = (row: Row, customer: string, at: number): Notice | null => {
    if (row.redeemers.has(customer)) return null;
    const noticeAt = Math.max(at, ...row.redeemers.values()) + 1;
    row.redeemers.set(customer, noticeAt);
    return { origin: row.origin, at: noticeAt };
  };

  const redeem = (code: string, customer: string, at: number): RedeemResult => {
    const row = rows.get(code);
    if (row === undefined || at >= row.createdAt + CODE_REUSE_SECONDS) return { ok: false, reason: 'regby_code_not_found', notice: null };
    if (at >= row.retainUntil) return { ok: false, reason: 'regby_code_locked', notice: null };
    if (at >= row.expiresAt) return { ok: false, reason: 'regby_code_expired', notice: null };
    if (row.redeemedBy === customer) return { ok: true, row, notice: null };
    const won = row.redeemedBy === null;
    if (won) row.redeemedBy = customer;
    const notice = count(row, customer, at);
    return won ? { ok: true, row, notice } : { ok: false, reason: 'regby_code_already_redeemed', notice };
  };

  const reply = async (
    target: Target,
    intent: BrokerIntent,
    content: string,
    extraTags: string[][],
    createdAt: number,
  ): Promise<void> => {
    const head = replyHead(target.recipient, target.requestId, intent);
    const wrapTags = relayTags(createdAt + DEFAULT_EVENT_EXPIRY_SECONDS, clientName);
    if (target.envelope === 'nip17') {
      const { wrap, copy } = wrapWithKeyAndCopy(
        secretKey,
        target.recipient,
        { created_at: createdAt, tags: [...head, ...extraTags], content },
        wrapTags,
      );
      if ((await gate.publish(ready, wrap)).accepted > 0) await gate.publish(ready, copy);
      return;
    }
    const encrypted = await encryptKind4Content(signer.nip04, target.recipient, content);
    await gate.publish(ready, await signer.signEvent(kind4Template(createdAt, [...head, ...wrapTags, ...extraTags], encrypted)));
  };

  const read = (event: NostrEvent): Request | null => {
    if (event.kind === NIP04_KIND) {
      if (!verifyEvent(event)) return null;
      return {
        envelope: 'nip04',
        id: event.id,
        pubkey: event.pubkey,
        createdAt: event.created_at,
        tags: event.tags,
        open: () => decryptKind4Content(signer.nip04, event.pubkey, event.content),
      };
    }
    // A sender copy names its own recipient, so it fails here as not addressed to the broker.
    const message = openWrapWithKey(event, secretKey, { recipient: pubkey, sender: null });
    if (message === null) return null;
    return {
      envelope: 'nip17',
      id: message.id,
      pubkey: message.pubkey,
      createdAt: message.created_at,
      tags: message.tags,
      open: () => Promise.resolve(message.content),
    };
  };

  const parse = async (request: Request): Promise<ParseResult | null> => {
    const intent = readRequestIntent(request.tags);
    if (intent === null) return null;
    if (intent === 'request_regby_content') return parseRedeem(request.tags);
    try {
      return parseCodeRequest(await request.open());
    } catch {
      return null;
    }
  };

  const handle = async (event: NostrEvent): Promise<void> => {
    if (seen.has(event.id)) return;
    seen.add(event.id);
    const request = read(event);
    if (request === null || request.pubkey === pubkey || answered.has(request.id)) return;
    answered.add(request.id);
    const parsed = await parse(request);
    if (!parsed?.ok) return;
    const target: Target = { recipient: request.pubkey, requestId: request.id, envelope: request.envelope };
    const message = parsed.message;
    const at = now();

    if (message.intent === 'request_regby_code') {
      const row = busy ? null : issue(message.content, at, clampStart(request.createdAt, at, skew), target);
      if (row === null) {
        await reply(target, 'regby_code_busy', '', [], at);
        return;
      }
      await reply(target, REPLY_INTENT.request_regby_code, message.content, [[CODE_TAG, row.code]], at);
      return;
    }

    const result = redeem(message.code, request.pubkey, at);
    const codeTag = [CODE_TAG, message.code];
    if (!result.ok) {
      await reply(target, result.reason, '', [codeTag], at);
      if (result.notice !== null) await reply(result.notice.origin, CONFLICT_INTENT, '', [codeTag], result.notice.at);
      return;
    }
    const { row, notice } = result;
    await reply(target, REPLY_INTENT.request_regby_content, row.content, [codeTag, [FROM_TAG, row.origin.recipient]], at);
    if (notice !== null) {
      await reply(notice.origin, DELIVERED_INTENT, row.content, [codeTag, [TO_TAG, request.pubkey]], notice.at);
    }
  };

  return {
    pubkey,
    async start() {
      ({ ready } = await gate.ready(relays));
      if (ready.length === 0) throw new Error('fake broker: no relay reachable');
      const since = now() - 60;
      const onevent = (event: NostrEvent): void => {
        void handle(event);
      };
      subs.push(
        pool.subscribeMany(
          ready,
          { kinds: [NIP04_KIND], '#p': [pubkey], [`#${INTENT_TAG}`]: [...REQUEST_INTENTS], since },
          { onevent, onauth },
        ),
        pool.subscribeMany(ready, { kinds: [GIFT_WRAP_KIND], '#p': [pubkey], since }, { onevent, onauth }),
      );
    },
    stop() {
      for (const sub of subs.splice(0)) sub.close();
    },
    setBusy(next) {
      busy = next;
    },
    codes() {
      return [...rows.values()].map((row) => ({
        code: row.code,
        content: row.content,
        merchant: row.origin.recipient,
        envelope: row.origin.envelope,
        expiresAt: row.expiresAt,
        redeemedBy: row.redeemedBy,
      }));
    },
  };
}
