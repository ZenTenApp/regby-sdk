/**
 * Which incidents Guardian hears of, and the words it reads: fixed phrases,
 * relay URLs, source labels, the keys the broker's sources named and a
 * request's id. The one outside voice is a relay's own message, quoted short
 * and without the keys and codes a relay can see. The shared text has no way
 * in.
 */
import { npubEncode } from 'nostr-tools/nip19';

import type { BrokerKey, LabelledAnswer, SettledBrokerKey, SourceAnswer } from '../broker-key/types';
import type { RegbyError, RegbyErrorReason, RelayFailure } from '../protocol/errors';
import { displayableContent } from '../protocol/text';
import type { CodeWarning, Incident, ReportedAction } from './types';

/**
 * The reasons worth a report: ReGBY, a relay or the signer let the user down.
 * Not the user's own input or choice, not a refused code, which the broker
 * records itself, and not a runtime that could not seal a report either.
 */
const REPORTED_REASONS: Readonly<Record<RegbyErrorReason, boolean>> = {
  regby_code_busy: true,
  regby_code_not_found: false,
  regby_code_expired: false,
  regby_code_already_redeemed: false,
  regby_code_locked: false,
  'invalid-code': false,
  'too-long': false,
  binary: false,
  'content-policy': false,
  'no-relay': true,
  'not-published': true,
  timeout: true,
  aborted: false,
  malformed: true,
  signer: true,
  environment: false,
  closed: false,
};

/** What a report says: what happened first, then the details that may be cut to fit the relays. */
export interface IncidentText {
  /**
   * The NIP-17 `subject`, which Guardian's client shows as the conversation's
   * title: set only for the broker's key, where it is all Guardian needs to
   * know at a glance.
   */
  subject: string | null;
  summary: readonly string[];
  details: readonly string[];
}

const ACTION_TEXT: Readonly<Record<ReportedAction, string>> = {
  request: 'requesting a code',
  redeem: 'redeeming a code',
  'send-follow-up': 'sending a follow-up',
  'listen-follow-ups': 'listening for follow-ups',
};

const CODE_WARNING_TEXT: Readonly<Record<CodeWarning, string>> = {
  conflict: 'Code conflict: another customer typed the same code.',
  different: 'Text mismatch: the broker delivered another text than the one sent.',
  unreadable: "Text unreadable: the broker's delivery notice did not decrypt.",
};

/** Enough of a relay's own words to tell why, and no more. */
const RELAY_WORDS_MAX = 120;

/**
 * What a relay saw of the exchange and could quote back: an npub, a pubkey or
 * event id, a code. Longer digit runs go too: Safari 14 has no lookbehind to
 * single out eight.
 */
const QUOTED_RE = /npub1[0-9a-z]+|[0-9a-f]{64}|\d{8,}/gi;

/** A relay writes its message freely: kept on one line, so it cannot pass for a line of the report. */
function relayWords(message: string): string {
  const { text } = displayableContent(message);
  return text.replace(QUOTED_RE, '[removed]').replace(/\s+/g, ' ').trim().slice(0, RELAY_WORDS_MAX);
}

const relayLine = ({ relay, stage, message }: RelayFailure): string => `${relay} ${stage}: ${relayWords(message)}`;

/**
 * A request the relays took but the broker never answered: the one error that
 * says the broker itself may be down, worded so whatever the user was doing.
 * Request and redeem read alike, so a page sends it once.
 */
const TIMEOUT_TEXT = 'Middleware did not answer in time, might be unreachable';

function errorText(action: ReportedAction, { reason, relayFailures }: RegbyError): IncidentText | null {
  if (!REPORTED_REASONS[reason]) return null;
  return {
    subject: null,
    summary: [reason === 'timeout' ? TIMEOUT_TEXT : `Error while ${ACTION_TEXT[action]}: ${reason}`],
    details: relayFailures.length === 0 ? [] : ['Relays that failed:', ...relayFailures.map(relayLine)],
  };
}

/** What a source said, as the lines under its label: the key it named both ways, so it reads against any client. */
function answerLines(answer: SourceAnswer): string[] {
  switch (answer.status) {
    case 'named':
      return [npubEncode(answer.pubkey), answer.pubkey];
    case 'failed':
      return ['did not answer, or named no usable key'];
    case 'pending':
      return ['had not answered yet'];
  }
}

/** Each source as a block of its own, in the order the app gave them. */
const sourceBlocks = (answers: readonly LabelledAnswer[]): string[] =>
  answers.flatMap(({ label, answer }) => ['', label, ...answerLines(answer)]).slice(1);

/**
 * Whether the user can still use ReGBY, in one line Guardian reads at a
 * glance, or null when no source was outvoted or silent. Which source went
 * wrong, and how, is in the blocks below it.
 */
function brokerKeySummary(verdict: SettledBrokerKey): string | null {
  switch (verdict.status) {
    case 'failed':
    case 'mismatch':
      return 'ReGBY is out of order';
    case 'resolved':
      if (verdict.against.length === 0 && verdict.unanswered.length === 0) return null;
      // How many sources named the key, of all asked: `2of3` with the reference three.
      return `ReGBY is ${verdict.by.length}of${verdict.answers.length}`;
  }
}

function brokerKeyText(verdict: BrokerKey): IncidentText | null {
  if (verdict.status === 'resolving') return null;
  const summary = brokerKeySummary(verdict);
  return summary === null ? null : { subject: summary, summary: [summary], details: sourceBlocks(verdict.answers) };
}

/** What `incident` tells Guardian, or null when it is not worth a report. */
export function incidentText(incident: Incident): IncidentText | null {
  switch (incident.kind) {
    case 'error':
      return errorText(incident.action, incident.error);
    case 'code':
      return { subject: null, summary: [CODE_WARNING_TEXT[incident.warning], `Request id: ${incident.requestId}`], details: [] };
    case 'broker-key':
      return brokerKeyText(incident.verdict);
  }
}
