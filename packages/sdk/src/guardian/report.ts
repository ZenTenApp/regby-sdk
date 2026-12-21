/**
 * Which incidents Guardian hears of, and the words it reads: fixed phrases,
 * relay URLs, source labels and a request's id. The one outside voice is a
 * relay's own message, quoted short and without the keys and codes a relay
 * can see. The shared text has no way in.
 */
import type { BrokerKey } from '../broker-key/types';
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

const CODE_WARNING_TEXT: Readonly<Record<CodeWarning, string>> = {
  conflict: 'conflict: another customer typed the code too',
  different: 'text mismatch: the broker delivered another text than the one sent',
  unreadable: 'text unreadable: the broker\'s delivery notice did not decrypt',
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

/** A list of source labels as one line, or no line when it is empty. */
const sourcesLine = (says: string, labels: readonly string[]): string[] => (labels.length === 0 ? [] : [`${says}: ${labels.join(', ')}`]);

function errorLines(action: ReportedAction, { reason, relayFailures }: RegbyError): string[] | null {
  return REPORTED_REASONS[reason] ? [`error: ${reason}`, `during: ${action}`, ...relayFailures.map(relayLine)] : null;
}

function brokerKeyLines(verdict: BrokerKey): string[] | null {
  switch (verdict.status) {
    case 'resolving':
      return null;
    case 'failed':
      return ['broker key: too few sources answered'];
    case 'mismatch':
      return ['broker key: the sources do not match', ...sourcesLine('sources', verdict.sources)];
    case 'resolved': {
      const wrong = [...sourcesLine('names another key', verdict.against), ...sourcesLine('did not answer', verdict.unanswered)];
      return wrong.length === 0 ? null : ['broker key: resolved with a warning', ...wrong];
    }
  }
}

/** What `incident` tells Guardian, most important line first, or null when it is not worth a report. */
export function incidentLines(incident: Incident): string[] | null {
  switch (incident.kind) {
    case 'error':
      return errorLines(incident.action, incident.error);
    case 'code':
      return [CODE_WARNING_TEXT[incident.warning], `request: ${incident.requestId}`];
    case 'broker-key':
      return brokerKeyLines(incident.verdict);
  }
}
