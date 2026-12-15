/**
 * Everything that can stop a ReGBY call, as a reason code. Apps word each
 * reason themselves; `REGBY_ERROR_TEXT_EN` is an optional default. The broker
 * sends no text with a failure, by design, so nothing here comes from it.
 */
import type { FailureIntent } from './intents';

export type RegbyErrorReason =
  /** A broker refusal, named by its intent. */
  | FailureIntent
  /** Input that is not an eight-digit code. Nothing was sent. */
  | 'invalid-code'
  /** Text whose largest reply would not fit the relays. Nothing was sent. */
  | 'too-long'
  /** Text with bytes the broker refuses. Nothing was sent. */
  | 'binary'
  /** The app's `ContentPolicy` refused the text. */
  | 'content-policy'
  /** No relay could be reached. */
  | 'no-relay'
  /** No relay accepted the request. */
  | 'not-published'
  /** The broker did not answer in time. */
  | 'timeout'
  /** The caller's `AbortSignal` fired. */
  | 'aborted'
  /** The broker's answer broke the protocol. */
  | 'malformed'
  /** The signer refused or failed to sign or encrypt, or lacks what the request needs. */
  | 'signer'
  /** The runtime lacks an API the SDK needs (see the message). */
  | 'environment'
  /** The client was closed. */
  | 'closed';

export const REGBY_ERROR_TEXT_EN: Readonly<Record<RegbyErrorReason, string>> = {
  regby_code_busy: 'ReGBY is busy right now. Try again in a moment.',
  regby_code_not_found: 'Code not found. Ask for a new code.',
  regby_code_expired: 'Code expired. Ask for a new code.',
  regby_code_already_redeemed: 'Someone else redeemed this code first. Ask for a new code.',
  regby_code_locked: 'Code no longer valid. Ask for a new code.',
  'invalid-code': 'Enter the 8-digit code.',
  'too-long': 'This text is too long for ReGBY. Shorten it and try again.',
  binary: 'This text contains characters ReGBY cannot carry.',
  'content-policy': 'This text is not accepted here.',
  'no-relay': 'Could not reach the ReGBY relays. Check your connection.',
  'not-published': 'No relay accepted the request. Try again.',
  timeout: 'ReGBY did not answer in time. Try again.',
  aborted: 'The request was cancelled.',
  malformed: 'ReGBY sent an answer this app could not read.',
  signer: 'Your key could not sign or encrypt the request.',
  environment: 'This app is missing something ReGBY needs to run.',
  closed: 'ReGBY was closed.',
};

/** One relay that let a call down, so an app can tell a dead relay from a refusing one. */
export interface RelayFailure {
  relay: string;
  /** Where it failed: the socket, NIP-42 AUTH, or the relay refusing the event. */
  stage: 'connect' | 'auth' | 'publish';
  /** The relay's or the socket's own words, such as `blocked: ...`. For logs, not users. */
  message: string;
}

export interface RegbyErrorOptions {
  /** What failed underneath, kept for logs; never shown as is. */
  cause?: unknown;
  /** Developer-facing detail, replacing the default English text. */
  message?: string;
  relayFailures?: readonly RelayFailure[];
}

export class RegbyError extends Error {
  override readonly name = 'RegbyError';
  readonly reason: RegbyErrorReason;
  /** On `no-relay` and `not-published`: every relay's failure. Empty otherwise. */
  readonly relayFailures: readonly RelayFailure[];

  constructor(reason: RegbyErrorReason, options: RegbyErrorOptions = {}) {
    super(options.message ?? REGBY_ERROR_TEXT_EN[reason], options.cause === undefined ? undefined : { cause: options.cause });
    this.reason = reason;
    this.relayFailures = Object.freeze([...(options.relayFailures ?? [])]);
  }
}

export function isRegbyError(err: unknown): err is RegbyError {
  return err instanceof RegbyError;
}

/** `err` as a `RegbyError`; anything else reads as an answer that broke the protocol. */
export function toRegbyError(err: unknown): RegbyError {
  return err instanceof RegbyError ? err : new RegbyError('malformed', { cause: err });
}
