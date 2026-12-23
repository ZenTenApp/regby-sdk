/**
 * A whole ReGBY exchange from Node, both sides in one process.
 *
 *   pnpm start                      in memory: fake relays and broker, no network
 *   REGBY_BROKER_PUBKEY=<hex> pnpm start
 *                                   live: the reference DM relays and that broker
 *
 * The merchant requests a code for a text; the customer redeems it and gets the
 * text; the merchant hears who got it, and the customer follows up directly.
 */
import { createRegbyClient, formatCode, generateLocalSigner, type RegbyClient, type RegbyClientOptions } from '@regby/sdk/client';
import { createMatchStore } from '@regby/sdk/match';

const TEXT = 'Any text you want to share';

type Wiring = Pick<RegbyClientOptions, 'broker' | 'relays'> & Partial<Pick<RegbyClientOptions, 'pool'>>;

/** Where the two clients talk: live relays, or a fresh memory network and broker. */
async function wire(): Promise<{ mode: string; wiring: () => Wiring; stop: () => void }> {
  const live = process.env.REGBY_BROKER_PUBKEY;
  if (live !== undefined && live !== '') {
    const { REGBY_REFERENCE_RELAYS } = await import('@regby/sdk/relays');
    return { mode: 'live', wiring: () => ({ broker: { pubkey: live }, relays: REGBY_REFERENCE_RELAYS }), stop: () => undefined };
  }
  const { createFakeBroker, createMemoryNetwork } = await import('@regby/sdk/testing');
  const network = createMemoryNetwork();
  const broker = createFakeBroker({ network });
  await broker.start();
  return {
    mode: 'memory',
    wiring: () => ({ broker: { pubkey: broker.pubkey }, relays: network.relays, pool: network.pool() }),
    stop: () => broker.stop(),
  };
}

async function main(): Promise<void> {
  const { mode, wiring, stop } = await wire();
  console.log(`mode: ${mode}`);
  const matches = createMatchStore();
  const clients: RegbyClient[] = [];
  const client = (extra: Partial<RegbyClientOptions> = {}): RegbyClient => {
    const created = createRegbyClient({
      signer: generateLocalSigner(),
      clientName: 'regby-sdk-demo',
      envelope: 'nip17', // the default, hides who talks to the broker; 'nip04' for a signer without NIP-44
      ...wiring(),
      ...extra,
    });
    clients.push(created);
    return created;
  };

  try {
    const merchant = client({ matches });
    const customer = client();
    const followUp = new Promise<string>((resolve) => {
      merchant.listenFollowUps(({ message, match }) => {
        resolve(`${message.content} (${match === null ? 'stranger' : 'the matched customer'})`);
      });
    });

    const session = await merchant.request(TEXT);
    const { code, expiresAt } = session.getSnapshot();
    console.log(`merchant: code ${formatCode(code)}, ${Math.round((expiresAt - Date.now()) / 1000)} s left`);

    const redeemed = await customer.redeem(code);
    console.log(`customer: got "${redeemed.content}" from ${redeemed.from.slice(0, 8)}…`);

    await new Promise<void>((resolve) => {
      const check = (): void => {
        const snapshot = session.getSnapshot();
        if (snapshot.phase !== 'redeemed') return;
        console.log(`merchant: redeemed by ${snapshot.customer?.slice(0, 8) ?? '?'}…, text ${snapshot.textCheck ?? '?'}`);
        unsubscribe();
        resolve();
      };
      const unsubscribe = session.subscribe(check);
      check();
    });

    await customer.sendFollowUp(redeemed, 'got it, thanks');
    console.log(`merchant: follow-up "${await followUp}"`);
    session.stop();
  } finally {
    for (const c of clients) c.close();
    stop();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
