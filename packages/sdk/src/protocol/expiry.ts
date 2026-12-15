/**
 * When a code stops working, on this device's clock. The broker judges expiry
 * on its own clock, from the request's `created_at` clamped into its skew
 * window, so a countdown from the device clock alone would end early or late.
 */
import { CODE_TTL_SECONDS, DEFAULT_CLOCK_SKEW_SECONDS } from './constants';

/** The broker's anchor for a code's minute: the request time, clamped to its own clock. */
export function clampStart(createdAt: number, brokerNow: number, skewSeconds = DEFAULT_CLOCK_SKEW_SECONDS): number {
  if (createdAt > brokerNow + skewSeconds) return brokerNow;
  if (createdAt < brokerNow - skewSeconds) return brokerNow - skewSeconds;
  return createdAt;
}

/**
 * Local epoch ms at which the broker stops honouring a code. The reply's
 * `created_at` floors the broker clock, so the real broker time is up to a
 * second past it on arrival; one second off the end covers that, leaving only
 * relay delay on the reply to run late.
 */
export function codeExpiresAt(
  requestCreatedAt: number,
  brokerNow: number,
  receivedAtMs: number,
  skewSeconds = DEFAULT_CLOCK_SKEW_SECONDS,
): number {
  const secondsLeft = clampStart(requestCreatedAt, brokerNow, skewSeconds) + CODE_TTL_SECONDS - brokerNow - 1;
  return receivedAtMs + secondsLeft * 1000;
}
