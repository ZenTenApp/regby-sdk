/**
 * Where the demo's clients talk. With `VITE_REGBY_BROKER_PUBKEY` set: the
 * reference DM relays and that broker. Without: relays and a broker in
 * memory, so the page works offline. Each mode is imported on demand, so a
 * build carries only the one it uses.
 */
import type { RegbyClientOptions } from '@regby/sdk/client';

export type Wiring = Pick<RegbyClientOptions, 'broker' | 'relays'> & Partial<Pick<RegbyClientOptions, 'pool'>>;

export interface Network {
  mode: 'live' | 'memory';
  /** Options for one more participant: in memory, each gets a pool of its own. */
  connect: () => Wiring;
}

export async function startNetwork(): Promise<Network> {
  const live = import.meta.env.VITE_REGBY_BROKER_PUBKEY as string | undefined;
  if (live !== undefined && live !== '') {
    const { REGBY_REFERENCE_RELAYS } = await import('@regby/sdk/relays');
    return { mode: 'live', connect: () => ({ broker: { pubkey: live }, relays: REGBY_REFERENCE_RELAYS }) };
  }
  const { createFakeBroker, createMemoryNetwork } = await import('@regby/sdk/testing');
  const network = createMemoryNetwork();
  const broker = createFakeBroker({ network });
  await broker.start();
  return {
    mode: 'memory',
    connect: () => ({ broker: { pubkey: broker.pubkey }, relays: network.relays, pool: network.pool() }),
  };
}
