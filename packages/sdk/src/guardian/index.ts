/**
 * `@regby/sdk/guardian`: tell the broker's operator what went wrong in front
 * of a user, as an encrypted NIP-17 message from the user's key to the
 * operator's "Guardian" profile. Off unless an app creates a reporter; an app
 * that does should tell its users.
 *
 *     const reporter = createGuardianReporter({ signer, guardian: REGBY_GUARDIAN,
 *       relays: REGBY_REFERENCE_RELAYS, clientName: 'my-app' });
 *     const client = createRegbyClient({ reporter, ... });
 */
export { DEFAULT_REPORT_EXPIRY_SECONDS, createGuardianReporter } from './reporter';
export type {
  CodeWarning,
  GuardianReporter,
  GuardianReporterOptions,
  Incident,
  IncidentReporter,
  ReportedAction,
  ReporterPool,
} from './types';
