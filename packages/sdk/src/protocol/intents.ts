/**
 * The ReGBY intent vocabulary. The `i` tag decides what a message means,
 * never its content: a success may carry empty content, and a failure always
 * does. Every list here is a runtime array so types and checks cannot drift.
 */

/** Tag carrying the intent. Single-letter, so relays index it. */
export const INTENT_TAG = 'i';
/** Tag carrying the code: the only place it travels, never in content. */
export const CODE_TAG = 'regby_code';
/** The merchant's pubkey, on `regby_content`. */
export const FROM_TAG = 'from';
/** The customer's pubkey, on `regby_content_delivered`. */
export const TO_TAG = 'to';
/**
 * Random hex on every code request, so no two share an id: the broker answers
 * an id once. Not NIP-13's `nonce`, which claims proof of work.
 */
export const NONCE_TAG = 'regby_nonce';

/** The two intents a client sends to the broker. */
export const REQUEST_INTENTS = ['request_regby_code', 'request_regby_content'] as const;
export type RequestIntent = (typeof REQUEST_INTENTS)[number];

/** The success reply to each request. */
export const REPLY_INTENT = {
  request_regby_code: 'regby_code',
  request_regby_content: 'regby_content',
} as const satisfies Record<RequestIntent, string>;
export type ReplyIntent = (typeof REPLY_INTENT)[RequestIntent];

/**
 * The failure replies to each request. A client that does not know a failure
 * never matches it to its request and waits out the timeout, so a broker must
 * not send a new one before clients support it.
 */
export const FAILURE_INTENTS = {
  request_regby_code: ['regby_code_busy'],
  request_regby_content: [
    'regby_code_not_found',
    'regby_code_expired',
    'regby_code_already_redeemed',
    'regby_code_locked',
  ],
} as const satisfies Record<RequestIntent, readonly string[]>;
export type FailureIntent = (typeof FAILURE_INTENTS)[RequestIntent][number];

/** Event 5: the broker tells the merchant who got the text (`to`). Once per code. */
export const DELIVERED_INTENT = 'regby_content_delivered';

/**
 * A customer was refused because another one redeemed the code first. Sent
 * to the merchant once per refused pubkey, bare: no `to`, empty content. A
 * security signal: the exchange is void.
 */
export const CONFLICT_INTENT = 'regby_conflict';

export type NoticeIntent = typeof DELIVERED_INTENT | typeof CONFLICT_INTENT;

/** Every intent a broker sends. */
export type BrokerIntent = ReplyIntent | FailureIntent | NoticeIntent;

const ALL_FAILURES: readonly string[] = [...FAILURE_INTENTS.request_regby_code, ...FAILURE_INTENTS.request_regby_content];

/** Whether `intent` is a failure reply to `request`. */
export function isFailureFor(request: RequestIntent, intent: string): intent is FailureIntent {
  return (FAILURE_INTENTS[request] as readonly string[]).includes(intent);
}

/** Whether `intent` is any failure reply. */
export function isFailureIntent(intent: string): intent is FailureIntent {
  return ALL_FAILURES.includes(intent);
}
