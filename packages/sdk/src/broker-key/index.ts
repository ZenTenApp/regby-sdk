/**
 * `@regby/sdk/broker-key`: find the broker's key from the places that publish
 * it, NIP-05 names and a guardian profile, and use it only once enough of
 * them agree. `@regby/sdk/relays` has the public broker's sources.
 *
 *     const verdict = await resolveBrokerKey(REGBY_BROKER_SOURCES);
 *     if (verdict.status !== 'resolved') throw new Error(`broker key ${verdict.status}`);
 *     const client = createRegbyClient({ broker: { pubkey: verdict.pubkey }, ... });
 *
 * Runs anywhere `fetch` and `WebSocket` do; both can be passed in.
 */
export { DEFAULT_BROKER_QUORUM, DEFAULT_BROKER_SOURCE_TIMEOUT_MS, lookupBrokerKey, resolveBrokerKey } from './lookup';
export { checkBrokerSources } from './sources';
export type {
  BrokerKey,
  BrokerKeyLookup,
  BrokerKeyOptions,
  BrokerSource,
  FetchLike,
  LabelledAnswer,
  ProfilePool,
  SettledBrokerKey,
  SourceAnswer,
} from './types';
