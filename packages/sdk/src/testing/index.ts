/**
 * `@regby/sdk/testing`: relays and a broker in memory, so an app tests its
 * whole ReGBY flow without sockets or the real broker.
 *
 *     const network = createMemoryNetwork();
 *     const broker = createFakeBroker({ network });
 *     await broker.start();
 *     const client = createRegbyClient({ signer, broker: { pubkey: broker.pubkey }, relays: network.relays,
 *       clientName: 'my-app', pool: network.pool() });
 */
export {
  createMemoryNetwork,
  MEMORY_RELAY_OPTIONS,
  type MemoryNetwork,
  type MemoryNetworkOptions,
  type MemoryPool,
  type MemoryRelayControl,
  type MemoryRelayOptions,
} from './memory-network';
export { createFakeBroker, type FakeBroker, type FakeBrokerOptions, type FakeBrokerSettings, type FakeCode } from './fake-broker';
