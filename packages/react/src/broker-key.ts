import { lookupBrokerKey, type BrokerKey, type BrokerKeyLookup, type BrokerKeyOptions, type BrokerSource } from '@regby/sdk/broker-key';
import type { IncidentReporter } from '@regby/sdk/guardian';
import { useEffect, useState } from 'react';

import { useStoreSnapshot } from './store';

const RESOLVING: BrokerKey = { status: 'resolving' };

export type UseBrokerKeyOptions = Omit<BrokerKeyOptions, 'signal'>;

/** A lookup and what it was asked, so a verdict is never shown for sources it was not asked about. */
interface Running {
  lookup: BrokerKeyLookup;
  sources: readonly BrokerSource[];
  quorum: number | undefined;
}

/**
 * The broker's key, looked up from `sources` once per mount and held only in
 * memory; `resolving` until then. Pass `sources` and the options' functions
 * as stable values (module constants or memoised): a new one asks again.
 * Under StrictMode the first lookup is stopped and its answers dropped.
 */
export function useBrokerKey(sources: readonly BrokerSource[], options: UseBrokerKeyOptions = {}): BrokerKey {
  const { quorum, timeoutMs, fetch, pool } = options;
  const [running, setRunning] = useState<Running | null>(null);
  useEffect(() => {
    const lookup = lookupBrokerKey(sources, {
      ...(quorum === undefined ? {} : { quorum }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(fetch === undefined ? {} : { fetch }),
      ...(pool === undefined ? {} : { pool }),
    });
    setRunning({ lookup, sources, quorum });
    return () => lookup.stop();
  }, [sources, quorum, timeoutMs, fetch, pool]);
  // Until the effect swaps in a lookup for new sources, the old verdict is not theirs.
  const current = running !== null && running.sources === sources && running.quorum === quorum ? running.lookup : null;
  return useStoreSnapshot(current, RESOLVING);
}

/**
 * Tells `reporter` when the broker's key could not be verified, or a source
 * is wrong or silent. The client cannot: there is none until the key is known.
 * A null `reporter`, while signed out, hears of the verdict once there is one.
 */
export function useBrokerKeyReports(reporter: IncidentReporter | null, verdict: BrokerKey): void {
  useEffect(() => {
    reporter?.report({ kind: 'broker-key', verdict });
  }, [reporter, verdict]);
}
