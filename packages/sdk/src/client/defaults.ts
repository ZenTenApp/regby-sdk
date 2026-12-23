/** Client defaults, shared with the fake broker so both treat relays alike. */
import type { RegbyLogger, RegbyTimeouts } from './types';

export const DEFAULT_TIMEOUTS: Readonly<RegbyTimeouts> = {
  requestMs: 20_000,
  connectMs: 6_000,
  authMs: 15_000,
  challengeWaitMs: 1_000,
  publishMs: 10_000,
  noticeGraceMs: 30_000,
  resubscribeMs: 1_000,
};

export const SILENT_LOGGER: RegbyLogger = { debug: () => undefined, warn: () => undefined };
