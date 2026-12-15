/**
 * The broker's side of reading a request, pure, as the spec says. The fake
 * broker reads with it; regby-middleware is to move onto it (PLAN.md, phase 6).
 */
import { isCode } from './code';
import { checkRequestable, DEFAULT_RELAY_LIMITS, type RelayLimits } from './limits';
import { INTENT_TAG, REQUEST_INTENTS, type RequestIntent } from './intents';
import { readCodeTag, type Tags } from './tags';

/** A request the broker acts on: a merchant's code request or a customer's redeem. */
export type InboundMessage =
  | { intent: 'request_regby_code'; content: string }
  | { intent: 'request_regby_content'; code: string };

/**
 * Why a request is dropped without a reply. `binary` and `too-long` are kept
 * apart from `silent` so operators can see them.
 */
export type ParseFailure = 'silent' | 'binary' | 'too-long';

export type ParseResult = { ok: true; message: InboundMessage } | { ok: false; reason: ParseFailure };

/**
 * The first recognised request intent in `tags`, or null. Reply intents are
 * never accepted, so a reply echoed back never enters processing.
 */
export function readRequestIntent(tags: Tags): RequestIntent | null {
  for (const tag of tags) {
    if (tag[0] !== INTENT_TAG) continue;
    const match = REQUEST_INTENTS.find((intent) => intent === tag[1]);
    if (match !== undefined) return match;
  }
  return null;
}

/** A code request's decrypted text: refused only for bytes or size, never for what it says. */
export function parseCodeRequest(content: string, limits: RelayLimits = DEFAULT_RELAY_LIMITS): ParseResult {
  const check = checkRequestable(content, limits);
  if (!check.ok) return { ok: false, reason: check.reason };
  return { ok: true, message: { intent: 'request_regby_code', content } };
}

/** A redeem, read from its first `regby_code` tag alone, trimmed. Its content is never read. */
export function parseRedeem(tags: Tags): ParseResult {
  const code = readCodeTag(tags)?.trim();
  if (code === undefined || !isCode(code)) return { ok: false, reason: 'silent' };
  return { ok: true, message: { intent: 'request_regby_content', code } };
}
