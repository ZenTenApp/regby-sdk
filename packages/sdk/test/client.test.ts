import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Event as NostrEvent } from 'nostr-tools/pure';
import { npubEncode } from 'nostr-tools/nip19';

import { DEFAULT_MAX_TEXT_JSON_BYTES, relayTags, wrapMessage } from '../src/index';
import { formatCode, generateLocalSigner, type Redeemed } from '../src/client/index';
import { createMatchStore } from '../src/match/store';
import type { FollowUp } from '../src/client/types';
import { harness, nip04Only, nip44Only, settle, waitForSnapshot, type Harness } from './helpers';

let current: Harness | null = null;
async function setup(...args: Parameters<typeof harness>): Promise<Harness> {
  current = await harness(...args);
  return current;
}
afterEach(() => {
  current?.cleanup();
  current = null;
  vi.useRealTimers();
});

const TEXT = 'defito://base/0x075e&amount=EURC:1.00&order_id=9f2c';

/** Every event the relays stored. */
const stored = (network: Harness['network']): NostrEvent[] => network.relays.flatMap((url) => [...network.relay(url).events()]);

describe.each([
  ['NIP-17', 'nip17', 1059],
  ['NIP-04', 'nip04', 4],
] as const)('a full exchange over %s', (_, envelope, kind) => {
  it('requests a code, redeems it, and tells the merchant who got the text', async () => {
    const { client, network } = await setup();
    const matches = createMatchStore();
    const merchant = client({ envelope, matches });
    const customer = client({ envelope });

    const session = await merchant.request(TEXT);
    const { code } = session.getSnapshot();
    expect(code).toMatch(/^\d{8}$/);
    expect(session.getSnapshot().phase).toBe('live');

    // Typed as the merchant screen shows it.
    const redeemed = await customer.redeem(formatCode(code));
    expect(redeemed).toMatchObject({ code, content: TEXT, from: merchant.pubkey });

    const snapshot = await waitForSnapshot(session, (s) => s.phase === 'redeemed');
    expect(snapshot).toMatchObject({ customer: customer.pubkey, textCheck: 'same', conflicts: 0 });
    await settle();
    expect(await matches.list()).toEqual([expect.objectContaining({ code, customer: customer.pubkey, content: TEXT })]);
    expect(new Set(stored(network).map((event) => event.kind))).toEqual(new Set([kind]));
  });

  it('redeems a code given as a number, leading zeros and all', async () => {
    const { client } = await setup();
    const merchant = client({ envelope });
    const session = await merchant.request(TEXT);
    const redeemed = await client({ envelope }).redeem(Number(session.getSnapshot().code));
    expect(redeemed).toMatchObject({ code: session.getSnapshot().code, content: TEXT });
  });

  it('pairs the two without a text, each learning who the other is', async () => {
    const { client } = await setup();
    const merchant = client({ envelope });
    const customer = client({ envelope });
    const session = await merchant.request();
    const redeemed = await customer.redeem(session.getSnapshot().code);
    expect(redeemed.content).toBe('');
    expect(redeemed.from).toBe(merchant.pubkey);
    const snapshot = await waitForSnapshot(session, (s) => s.phase === 'redeemed');
    expect(snapshot.customer).toBe(customer.pubkey);
  });

  it("carries the longest text that fits, every event within the relays' cap", async () => {
    // The text limit is measured on the broker's largest reply alone; the
    // request carries a nonce that reply does not, so it must fit as well.
    const { client } = await setup();
    const merchant = client({ envelope });
    // The two quotes JSON adds are part of the threshold.
    const longest = 'x'.repeat(DEFAULT_MAX_TEXT_JSON_BYTES - 2);
    const session = await merchant.request(longest);
    const redeemed = await client({ envelope }).redeem(session.getSnapshot().code);
    expect(redeemed.content).toBe(longest);
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');
  });

  it('mints a new code for the same text asked again within the second', async () => {
    // One frozen second: the broker answers a request id once, so two
    // requests alike in text and stamp must still differ in id.
    const now = Date.now();
    const { client } = await setup({ clock: () => now });
    const merchant = client({ envelope });
    for (const text of [TEXT, '']) {
      const first = await merchant.request(text);
      const second = await merchant.request(text);
      expect(second.getSnapshot().code).not.toBe(first.getSnapshot().code);
    }
  });
});

describe('envelopes', () => {
  it('sends NIP-17 by default', async () => {
    const { client, network } = await setup();
    const merchant = client({ signer: nip44Only() });
    await merchant.request(TEXT);
    const kinds = new Set(stored(network).map((event) => event.kind));
    expect([...kinds]).toEqual([1059]);
  });

  it('answers each side in its own envelope: a NIP-17 merchant, a NIP-04 customer', async () => {
    const { client, network } = await setup();
    const merchant = client({ signer: nip44Only() });
    const customer = client({ signer: nip04Only(), envelope: 'nip04' });
    const session = await merchant.request(TEXT);
    expect((await customer.redeem(session.getSnapshot().code)).content).toBe(TEXT);
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');
    expect(stored(network).filter((event) => event.pubkey === customer.pubkey).map((event) => event.kind)).toContain(4);
  });

  it('never switches envelope: a signer without the cipher fails the call', async () => {
    const { client, network } = await setup();
    await expect(client({ signer: nip04Only() }).request(TEXT)).rejects.toMatchObject({ reason: 'signer' });
    await expect(client({ signer: nip44Only(), envelope: 'nip04' }).request(TEXT)).rejects.toMatchObject({ reason: 'signer' });
    expect(stored(network)).toEqual([]);
  });

  it('takes a relay that refuses gift wraps in its stride', async () => {
    const { client, network } = await setup({
      network: { relays: [{ url: 'wss://dm1.regby.test', acceptsGiftWraps: false }, { url: 'wss://dm2.regby.test' }] },
    });
    const session = await client({ envelope: 'nip17' }).request(TEXT);
    await client({ envelope: 'nip17' }).redeem(session.getSnapshot().code);
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');
    expect(network.relay('wss://dm1.regby.test').events()).toEqual([]);
  });

  it('takes the broker key as an npub', async () => {
    const { client, broker } = await setup();
    const session = await client({ broker: { pubkey: npubEncode(broker.pubkey) } }).request(TEXT);
    expect(session.getSnapshot().phase).toBe('live');
  });

  it('refuses options the client cannot use', async () => {
    const { client, broker } = await setup();
    const npub = npubEncode(broker.pubkey);
    // Swap the last checksum character for another, whatever the random key made it.
    const badChecksum = `${npub.slice(0, -1)}${npub.endsWith('x') ? 'q' : 'x'}`;
    expect(() => client({ broker: { pubkey: badChecksum } })).toThrow(TypeError);
    expect(() => client({ broker: { pubkey: broker.pubkey.toUpperCase() } })).toThrow(TypeError);
    const relayObjects = [{ url: 'wss://dm1.regby.test' }] as unknown as string[];
    expect(() => client({ relays: relayObjects })).toThrow(TypeError);
    expect(() => client({ envelope: 'auto' as 'nip04' })).toThrow(TypeError);
  });

  it('shows relays nothing but recipients under NIP-17', async () => {
    const { client, network } = await setup();
    const session = await client({ envelope: 'nip17' }).request(TEXT);
    await client({ envelope: 'nip17' }).redeem(session.getSnapshot().code);
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');
    const events = stored(network);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.kind).toBe(1059);
      expect(event.tags.map((tag) => tag[0]).sort()).toEqual(['client', 'expiration', 'p']);
      expect(JSON.stringify(event)).not.toContain(session.getSnapshot().code);
    }
  });
});

describe('the code minute', () => {
  it('serves the winner again on a retry, without a second notice', async () => {
    const { client } = await setup();
    const merchant = client();
    const customer = client();
    const session = await merchant.request(TEXT);
    const { code } = session.getSnapshot();
    await customer.redeem(code);
    const again = await customer.redeem(code);
    expect(again.content).toBe(TEXT);
    await settle(100);
    expect(session.getSnapshot()).toMatchObject({ phase: 'redeemed', conflicts: 0 });
  });

  it('refuses a second customer and voids the exchange for the merchant', async () => {
    const { client } = await setup();
    const matches = createMatchStore();
    const merchant = client({ matches });
    const session = await merchant.request(TEXT);
    const { code } = session.getSnapshot();
    const first = client();
    await first.redeem(code);
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');

    const second = client();
    await expect(second.redeem(code)).rejects.toMatchObject({ reason: 'regby_code_already_redeemed' });
    const snapshot = await waitForSnapshot(session, (s) => s.phase === 'conflict');
    // The conflict names nobody; the winner stays named, but the match is void.
    expect(snapshot).toMatchObject({ conflicts: 1, customer: first.pubkey });
    await settle();
    expect(await matches.list()).toEqual([]);

    // Refused again: no further notice.
    await expect(second.redeem(code)).rejects.toMatchObject({ reason: 'regby_code_already_redeemed' });
    await settle(100);
    expect(session.getSnapshot().conflicts).toBe(1);
  });

  it('answers by age: expired, locked, then not found', async () => {
    let now = Date.now();
    const clock = () => now;
    const { client } = await setup({ clock });
    const session = await client({ clock }).request(TEXT);
    const { code } = session.getSnapshot();
    const customer = client({ clock });

    now += 61_000;
    await expect(customer.redeem(code)).rejects.toMatchObject({ reason: 'regby_code_expired' });
    now += 60 * 60_000;
    await expect(customer.redeem(code)).rejects.toMatchObject({ reason: 'regby_code_locked' });
    now += 72 * 60 * 60_000;
    await expect(customer.redeem(code)).rejects.toMatchObject({ reason: 'regby_code_not_found' });
    session.stop();
  });

  it('marks the session expired when the minute ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { client } = await setup();
    const session = await client().request(TEXT);
    expect(session.getSnapshot().phase).toBe('live');
    const left = session.getSnapshot().expiresAt - Date.now();
    expect(left).toBeGreaterThan(55_000);
    expect(left).toBeLessThanOrEqual(60_000);
    await vi.advanceTimersByTimeAsync(left + 1);
    expect(session.getSnapshot().phase).toBe('expired');
  });
});

describe('failures', () => {
  it('reports a busy broker', async () => {
    const { client, broker } = await setup();
    broker.setBusy(true);
    await expect(client().request(TEXT)).rejects.toMatchObject({ reason: 'regby_code_busy' });
  });

  it('times out when the broker is silent', async () => {
    const { client, broker } = await setup();
    broker.stop();
    await expect(client({ timeouts: { requestMs: 200 } }).redeem('12345678')).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('stops on abort', async () => {
    const { client, broker } = await setup();
    broker.stop();
    const controller = new AbortController();
    const pending = client().redeem('12345678', { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ reason: 'aborted' });
  });

  it('refuses before sending: a bad code, a long text, bytes', async () => {
    const { client, network } = await setup();
    const c = client();
    await expect(c.redeem('2026-09-21')).rejects.toMatchObject({ reason: 'invalid-code' });
    await expect(c.request('x'.repeat(1026))).rejects.toMatchObject({ reason: 'too-long' });
    await expect(c.request('a\u0000b')).rejects.toMatchObject({ reason: 'binary' });
    expect(stored(network)).toEqual([]);
  });

  it('runs the content policy at both ends', async () => {
    const { client } = await setup();
    const onlyInvoices = {
      check: (text: string) => {
        if (!text.startsWith('defito://')) throw new Error('not an invoice');
      },
    };
    await expect(client({ contentPolicy: onlyInvoices }).request('hello')).rejects.toMatchObject({ reason: 'content-policy' });
    const session = await client().request('hello');
    const failure: unknown = await client({ contentPolicy: onlyInvoices })
      .redeem(session.getSnapshot().code)
      .catch((err: unknown) => err);
    expect(failure).toMatchObject({ reason: 'content-policy' });
    expect(failure).toHaveProperty('cause.message', 'not an invoice');
  });

  it('reports no relay when all are down, naming each', async () => {
    const { client, network } = await setup();
    for (const url of network.relays) network.relay(url).setDown(true);
    const failure = await client()
      .request(TEXT)
      .catch((err: unknown) => err);
    expect(failure).toMatchObject({ reason: 'no-relay' });
    expect(failure).toHaveProperty(
      'relayFailures',
      network.relays.map((relay) => ({ relay, stage: 'connect', message: expect.any(String) as unknown })),
    );
  });

  it('reports not published when every relay refuses the request, with why', async () => {
    const { client, network } = await setup({
      network: { relays: [{ url: 'wss://tiny.regby.test', maxEventBytes: 600 }, { url: 'wss://down.regby.test' }] },
    });
    network.relay('wss://down.regby.test').setDown(true);
    const failure = await client()
      .request(TEXT)
      .catch((err: unknown) => err);
    expect(failure).toMatchObject({ reason: 'not-published' });
    expect(failure).toHaveProperty('relayFailures', [
      { relay: 'wss://down.regby.test', stage: 'connect', message: expect.any(String) as unknown },
      { relay: 'wss://tiny.regby.test', stage: 'publish', message: expect.stringMatching(/size/) as unknown },
    ]);
  });

  it('drops a relay whose AUTH never settles and goes on with the rest', async () => {
    const { client, network } = await setup();
    const customerSigner = generateLocalSigner();
    network.relay('wss://dm1.regby.test').wedgeAuthFor(customerSigner.pubkey);
    const session = await client().request(TEXT);
    const customer = client({ signer: customerSigner, timeouts: { authMs: 150 } });
    await expect(customer.redeem(session.getSnapshot().code)).resolves.toMatchObject({ content: TEXT });
  });

  it('works with relays that never send a challenge', async () => {
    const { client } = await setup({ network: { relays: [{ url: 'wss://open.regby.test', requireAuth: false }] } });
    const session = await client().request(TEXT);
    await expect(client().redeem(session.getSnapshot().code)).resolves.toMatchObject({ content: TEXT });
  });

  it('refuses to work once closed', async () => {
    const { client } = await setup();
    const c = client();
    c.close();
    await expect(c.request(TEXT)).rejects.toMatchObject({ reason: 'closed' });
  });
});

describe('follow-ups (event 6)', () => {
  it('reaches the merchant tagged with the code, recognised as the match', async () => {
    const { client } = await setup();
    const merchant = client({ matches: createMatchStore() });
    const customer = client();
    const received: FollowUp[] = [];
    const stop = merchant.listenFollowUps((followUp) => received.push(followUp));

    const session = await merchant.request(TEXT);
    const redeemed = await customer.redeem(session.getSnapshot().code);
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');
    await settle();
    await customer.sendFollowUp(redeemed, 'defifrom://paid');
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({
      code: redeemed.code,
      message: { pubkey: customer.pubkey, content: 'defifrom://paid' },
      match: { customer: customer.pubkey, code: redeemed.code },
    });
    stop();
  });

  it('treats a stranger who copied the code as a stranger', async () => {
    const { client, network } = await setup();
    const merchant = client({ matches: createMatchStore() });
    const received: FollowUp[] = [];
    merchant.listenFollowUps((followUp) => received.push(followUp));
    const session = await merchant.request(TEXT);
    const { code } = session.getSnapshot();
    await client().redeem(code);
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');

    const stranger = generateLocalSigner();
    const now = Math.floor(Date.now() / 1000);
    const { wrap } = await wrapMessage(
      stranger,
      stranger.nip44,
      merchant.pubkey,
      { created_at: now, tags: [['p', merchant.pubkey], ['regby_code', code]], content: 'pay me instead' },
      relayTags(now + 600, 'stranger'),
    );
    await Promise.allSettled(network.pool().publish(['wss://dm1.regby.test'], wrap, { onauth: (t) => stranger.signEvent(t) }));
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({ code, match: null, message: { pubkey: stranger.pubkey } });
  });

  it('takes only a Redeemed that redeem() returned', async () => {
    const { client } = await setup();
    const forged = { code: '12345678', content: '', from: 'b'.repeat(64) } as unknown as Redeemed;
    await expect(client().sendFollowUp(forged, 'x')).rejects.toThrow(TypeError);
  });
});

describe('lifecycle', () => {
  it('holds a local signer past its owner, and lets go on close', async () => {
    const { client } = await setup();
    const signer = generateLocalSigner();
    const c = client({ signer });
    signer.dispose();
    expect(signer.disposed).toBe(false);
    await expect(c.request(TEXT)).resolves.toBeDefined();
    c.close();
    expect(signer.disposed).toBe(true);
  });

  it('stops its code sessions on close, timers included', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { client } = await setup();
    const merchant = client();
    const session = await merchant.request(TEXT);
    merchant.close();
    // A session still running would turn expired here, and hold a process open until then.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(session.getSnapshot().phase).toBe('live');
  });

  it('leaves a shared pool open on close', async () => {
    const { client, network, broker } = await setup();
    const pool = network.pool();
    const merchant = client({ pool });
    merchant.close();
    const other = client({ pool });
    const session = await other.request(TEXT);
    expect(session.getSnapshot().code).toMatch(/^\d{8}$/);
    expect(broker.codes()).toHaveLength(1);
  });
});
