import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Event as NostrEvent } from 'nostr-tools/pure';
import { npubEncode } from 'nostr-tools/nip19';

import { DEFAULT_MAX_TEXT_JSON_BYTES, NONCE_TAG, relayTags, tagValue, wrapMessage } from '../src/index';
import { formatCode, generateLocalSigner, type Redeemed } from '../src/client/index';
import { createMatchStore } from '../src/match/store';
import type { FollowUp } from '../src/client/types';
import { MAX_EXPIRY_SECONDS } from '../src/protocol/constants';
import { MEMORY_RELAY_OPTIONS } from '../src/testing/index';
import { harness, heldSigner, nip04Only, nip44Only, settle, uncaughtDuring, waitForSnapshot, type Harness } from './helpers';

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

  it('reads the text again for a code redeemed again within the second', async () => {
    // A redeem carries no nonce: asked again in one frozen second it repeats
    // its id, the broker drops it as handled, and the earlier reply answers.
    const now = Date.now();
    const { client } = await setup({ clock: () => now });
    const { code } = (await client({ envelope }).request(TEXT)).getSnapshot();
    const customer = client({ envelope });
    expect((await customer.redeem(code)).content).toBe(TEXT);
    expect((await customer.redeem(code)).content).toBe(TEXT);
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

  it('puts a nonce on a code request, and none on a redeem', async () => {
    // NIP-04, whose tags relays can read.
    const { client, network } = await setup();
    const merchant = client({ envelope: 'nip04' });
    const customer = client({ envelope: 'nip04' });
    const session = await merchant.request(TEXT);
    await customer.redeem(session.getSnapshot().code);
    // Each side publishes its one request, and a kind 4 has no sender copy.
    const nonced = (author: string): boolean =>
      stored(network).some((event) => event.pubkey === author && tagValue(event.tags, NONCE_TAG) !== undefined);
    expect(nonced(merchant.pubkey)).toBe(true);
    expect(nonced(customer.pubkey)).toBe(false);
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

  it("rebuilds a shared pool's socket whose AUTH never settled, so the next call reaches that relay again", async () => {
    const { client, network } = await setup();
    const customerSigner = generateLocalSigner();
    const dm1 = network.relay('wss://dm1.regby.test');
    const fromCustomer = (): boolean => dm1.events().some((event) => event.pubkey === customerSigner.pubkey);
    dm1.wedgeAuthFor(customerSigner.pubkey);
    const merchant = client();
    // NIP-04, so the customer's own requests can be told apart on the relay.
    const customer = client({ signer: customerSigner, envelope: 'nip04', timeouts: { authMs: 150 } });
    await customer.redeem((await merchant.request(TEXT)).getSnapshot().code);
    expect(fromCustomer()).toBe(false);
    dm1.wedgeAuthFor(null);
    await customer.redeem((await merchant.request(TEXT)).getSnapshot().code);
    expect(fromCustomer()).toBe(true);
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

describe('abort and close', () => {
  it.each([
    ['NIP-17', 'nip17', 13],
    ['NIP-04', 'nip04', 4],
  ] as const)('publishes nothing once aborted during the signature (%s)', async (_, envelope, kind) => {
    const { client, network, broker } = await setup();
    const held = heldSigner([kind]);
    const controller = new AbortController();
    const pending = client({ signer: held.signer, envelope }).request(TEXT, { signal: controller.signal });
    await held.asked;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ reason: 'aborted' });
    // The extension's answer comes late: nothing may go out on it.
    held.release();
    await settle(100);
    expect(stored(network)).toEqual([]);
    expect(broker.codes()).toEqual([]);
  });

  it('publishes nothing once closed during the signature, and says closed', async () => {
    const { client, network, broker } = await setup();
    const held = heldSigner([13]);
    const merchant = client({ signer: held.signer });
    const pending = merchant.request(TEXT);
    await held.asked;
    merchant.close();
    await expect(pending).rejects.toMatchObject({ reason: 'closed' });
    held.release();
    await settle(100);
    expect(stored(network)).toEqual([]);
    expect(broker.codes()).toEqual([]);
  });

  it('stops a follow-up aborted during the signature', async () => {
    const { client, network } = await setup();
    const merchant = client();
    const held = heldSigner([13]);
    const customer = client({ signer: held.signer, envelope: 'nip04' });
    const session = await merchant.request(TEXT);
    const redeemed = await customer.redeem(session.getSnapshot().code);
    // Past the broker's notice to the merchant, so only the follow-up could add an event.
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');
    await settle();
    const before = stored(network).length;
    const controller = new AbortController();
    const pending = customer.sendFollowUp(redeemed, 'hello', { signal: controller.signal });
    await held.asked;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ reason: 'aborted' });
    held.release();
    await settle(100);
    expect(stored(network)).toHaveLength(before);
  });

  it('rejects a call still waiting for the broker with closed, not a timeout', async () => {
    const { client, broker } = await setup();
    broker.stop();
    const merchant = client({ timeouts: { requestMs: 60_000 } });
    const pending = merchant.request(TEXT);
    await settle(100);
    merchant.close();
    await expect(pending).rejects.toMatchObject({ reason: 'closed' });
  });

  it('leaves no timer running when nothing was published', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { client } = await setup({ network: { relays: [{ url: 'wss://tiny.regby.test', maxEventBytes: 600 }] } });
    await expect(client().request(TEXT)).rejects.toMatchObject({ reason: 'not-published' });
    // A reply timer left behind would hold a Node process open for requestMs.
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('dropped sockets', () => {
  it.each(['nip17', 'nip04'] as const)('still sees the redeem when the merchant drops off mid-code (%s)', async (envelope) => {
    const { client, network } = await setup();
    const pool = network.pool();
    const merchant = client({ pool, envelope, timeouts: { resubscribeMs: 100 } });
    const session = await merchant.request(TEXT);
    pool.disconnect();
    // The redeem lands while the merchant is away; reopening reads it back.
    await client({ envelope }).redeem(session.getSnapshot().code);
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');
  });

  it('keeps a follow-up inbox open across a dropped socket, each follow-up once', async () => {
    const { client, network } = await setup();
    const pool = network.pool();
    const merchant = client({ pool, timeouts: { resubscribeMs: 20 } });
    const customer = client();
    const received: string[] = [];
    merchant.listenFollowUps((followUp) => received.push(followUp.message.content));
    const redeemed = await customer.redeem((await merchant.request(TEXT)).getSnapshot().code);
    pool.disconnect();
    await customer.sendFollowUp(redeemed, 'after the drop');
    await vi.waitFor(() => expect(received).toEqual(['after the drop']));
    pool.disconnect();
    await settle(200);
    expect(received).toEqual(['after the drop']);
  });

  it('reads back a follow-up sent while the merchant slept, however long ago the drop is noticed', async () => {
    const { client, network } = await setup();
    const pool = network.pool();
    let slept = 0;
    const merchant = client({ pool, clock: () => Date.now() + slept, timeouts: { resubscribeMs: 300 } });
    const customer = client();
    const received: string[] = [];
    merchant.listenFollowUps((followUp) => received.push(followUp.message.content));
    const redeemed = await customer.redeem((await merchant.request(TEXT)).getSnapshot().code);
    // It wakes half an hour on and only then notices the socket went; the follow-up came early in the sleep.
    slept = 30 * 60_000;
    pool.disconnect();
    await customer.sendFollowUp(redeemed, 'while asleep');
    await vi.waitFor(() => expect(received).toEqual(['while asleep']), { timeout: 3_000 });
  });

  it('opens an inbox started offline once the relays come back', async () => {
    const { client, network } = await setup();
    const merchant = client({ timeouts: { resubscribeMs: 20 } });
    const customer = client();
    const redeemed = await customer.redeem((await merchant.request(TEXT)).getSnapshot().code);
    for (const url of network.relays) network.relay(url).setDown(true);
    const onError = vi.fn();
    const received: string[] = [];
    merchant.listenFollowUps((followUp) => received.push(followUp.message.content), { onError });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(expect.objectContaining({ reason: 'no-relay' })));
    for (const url of network.relays) network.relay(url).setDown(false);
    await customer.sendFollowUp(redeemed, 'back online');
    await vi.waitFor(() => expect(received).toEqual(['back online']), { timeout: 3_000 });
  });

  it('stops reopening once closed', async () => {
    const { client, network } = await setup();
    const pool = network.pool();
    const merchant = client({ pool, timeouts: { resubscribeMs: 20 } });
    merchant.listenFollowUps(() => undefined);
    await merchant.request(TEXT);
    const subscribeMany = vi.spyOn(pool, 'subscribeMany');
    pool.disconnect();
    merchant.close();
    await settle(200);
    expect(subscribeMany).not.toHaveBeenCalled();
  });
});

describe('clock skew', () => {
  // The memory relays judge `expiration` by their own clock. A fast device's
  // still keeps the spec, which counts from `created_at`, so let them take it.
  const lenient = { relays: MEMORY_RELAY_OPTIONS.map((relay) => ({ ...relay, maxExpirySeconds: MAX_EXPIRY_SECONDS + 3_600 })) };
  const fast = (): number => Date.now() + 10 * 60_000;

  it.each(['nip17', 'nip04'] as const)('pairs between devices whose clocks run ten minutes fast (%s)', async (envelope) => {
    const { client } = await setup({ network: lenient });
    const session = await client({ envelope, clock: fast }).request(TEXT);
    expect(session.getSnapshot().phase).toBe('live');
    await expect(client({ envelope, clock: fast }).redeem(session.getSnapshot().code)).resolves.toMatchObject({ content: TEXT });
    await waitForSnapshot(session, (s) => s.phase === 'redeemed');
  });

  it('hears follow-ups on a merchant whose clock runs ten minutes fast', async () => {
    const { client } = await setup({ network: lenient });
    const merchant = client({ clock: fast });
    const customer = client();
    const received: string[] = [];
    merchant.listenFollowUps((followUp) => received.push(followUp.message.content));
    const redeemed = await customer.redeem((await merchant.request(TEXT)).getSnapshot().code);
    await customer.sendFollowUp(redeemed, 'hello');
    await vi.waitFor(() => expect(received).toEqual(['hello']));
  });
});

describe('app listeners', () => {
  it('keeps telling every session listener when one throws, and raises its error', async () => {
    const { client } = await setup();
    const session = await client().request(TEXT);
    const after = vi.fn();
    const raised = await uncaughtDuring(async () => {
      session.subscribe(() => {
        throw new Error('a bug in the app');
      });
      session.subscribe(after);
      await client().redeem(session.getSnapshot().code);
      await waitForSnapshot(session, (s) => s.phase === 'redeemed');
    });
    expect(after).toHaveBeenCalled();
    expect(raised).not.toHaveLength(0);
    for (const err of raised) expect(err).toHaveProperty('message', 'a bug in the app');
  });
});
