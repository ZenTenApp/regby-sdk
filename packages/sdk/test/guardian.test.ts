import { npubEncode } from 'nostr-tools/nip19';
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BrokerKey } from '../src/broker-key/types';
import { CodeSessionImpl } from '../src/client/code-session';
import { SILENT_LOGGER } from '../src/client/defaults';
import { generateLocalSigner, type LocalSigner, type RegbyClientOptions } from '../src/client/index';
import { createGuardianReporter } from '../src/guardian/index';
import type { GuardianReporter, GuardianReporterOptions, Incident } from '../src/guardian/types';
import {
  CODE_TAG,
  DELIVERED_INTENT,
  GIFT_WRAP_KIND,
  INTENT_TAG,
  MAX_EXPIRY_SECONDS,
  RegbyError,
  TO_TAG,
  openWrap,
  tagValue,
  type ChatMessage,
  type RegbyErrorReason,
} from '../src/index';
import { createMemoryNetwork, type MemoryNetwork, type MemoryRelayOptions } from '../src/testing/index';
import type { Cipher, RegbySigner } from '../src/types';
import { version } from '../package.json';
import { harness, nip04Only, settle, waitForSnapshot, type Harness } from './helpers';

const TEN_DAYS = 10 * 24 * 60 * 60;
const DM1 = 'wss://dm1.regby.test';
const DM2 = 'wss://dm2.regby.test';
/** Relays that let Guardian's reports live 10 days. */
const RELAYS: readonly MemoryRelayOptions[] = [DM1, DM2].map((url) => ({ url, maxExpirySeconds: TEN_DAYS }));
const TEXT = 'defito://base/0x075e&amount=EURC:1.00&order_id=9f2c';

const guardian = generateLocalSigner();
const reporters: GuardianReporter[] = [];
let current: Harness | null = null;

afterEach(() => {
  for (const reporter of reporters.splice(0)) reporter.close();
  current?.cleanup();
  current = null;
});

function reporterOn(network: MemoryNetwork, options: Partial<GuardianReporterOptions> = {}): GuardianReporter {
  const reporter = createGuardianReporter({
    signer: generateLocalSigner(),
    guardian: guardian.pubkey,
    relays: network.relays,
    clientName: 'my-app',
    retryMs: 50,
    createPool: () => network.pool(),
    ...options,
  });
  reporters.push(reporter);
  return reporter;
}

/** `signer`, with a spy on each signature it is asked for. */
function watchedSigner(signer: RegbySigner = generateLocalSigner()) {
  const signEvent = vi.fn<RegbySigner['signEvent']>((template) => signer.signEvent(template));
  return { signer: { ...signer, signEvent } satisfies RegbySigner, signEvent };
}

/** Every report on `url`, wrap and message, oldest first. */
async function reportsOn(network: MemoryNetwork, url = DM1): Promise<{ wrap: NostrEvent; message: ChatMessage }[]> {
  const wraps = network
    .relay(url)
    .events()
    .filter((event) => event.kind === GIFT_WRAP_KIND && tagValue(event.tags, 'p') === guardian.pubkey);
  const opened = await Promise.all(wraps.map((wrap) => openWrap(guardian.nip44, wrap, { recipient: guardian.pubkey, sender: null })));
  return wraps.flatMap((wrap, index) => {
    const message = opened[index];
    return message === null || message === undefined ? [] : [{ wrap, message }];
  });
}

/** The first `count` reports' texts, once they are in. */
async function texts(network: MemoryNetwork, count = 1): Promise<string[]> {
  return vi.waitFor(async () => {
    const reports = await reportsOn(network);
    expect(reports.length).toBeGreaterThanOrEqual(count);
    return reports.map(({ message }) => message.content);
  }, 3_000);
}

const failure = (reason: RegbyErrorReason, message?: string): Incident => ({
  kind: 'error',
  action: 'redeem',
  error: new RegbyError(reason, message === undefined ? {} : { relayFailures: [{ relay: DM2, stage: 'publish', message }] }),
});
const resolved = (lists: { against?: string[]; unanswered?: string[] } = {}): BrokerKey => ({
  status: 'resolved',
  pubkey: 'ab'.repeat(32),
  by: ['one', 'two'],
  against: lists.against ?? [],
  unanswered: lists.unanswered ?? [],
});

describe('a report', () => {
  it("is a NIP-17 message from the user's key that only Guardian can open, kept 10 days", async () => {
    const signer = generateLocalSigner();
    const now = Date.UTC(2026, 11, 21, 12);
    const network = createMemoryNetwork({ relays: RELAYS, clock: () => now });
    reporterOn(network, { signer, appVersion: '2.0.0', clock: () => now }).report(failure('timeout'));
    await texts(network);

    for (const url of [DM1, DM2]) {
      const [report, ...rest] = await reportsOn(network, url);
      if (report === undefined) throw new Error(`no report on ${url}`);
      expect(rest).toEqual([]);
      const { wrap, message } = report;
      expect(verifyEvent(wrap)).toBe(true);
      // Relays see a one-time key, Guardian sees the user.
      expect(wrap.pubkey).not.toBe(signer.pubkey);
      expect(message.pubkey).toBe(signer.pubkey);
      expect(wrap.created_at).toBe(now / 1000);
      expect(tagValue(wrap.tags, 'expiration')).toBe(String(now / 1000 + TEN_DAYS - 60));
      expect(tagValue(wrap.tags, 'client')).toBe('my-app');
      expect(message.content).toBe(`error: timeout\napp: my-app 2.0.0\nsdk: ${version}\ntime: 2026-12-21T12:00:00.000Z\nduring: redeem`);
    }
  });

  it('takes Guardian as an npub', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    reporterOn(network, { guardian: npubEncode(guardian.pubkey) }).report(failure('timeout'));
    expect(await texts(network)).toHaveLength(1);
  });

  it("logs in to the relays under a throwaway key, never the user's", async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const { signer, signEvent } = watchedSigner();
    reporterOn(network, { signer }).report(failure('timeout'));
    await texts(network);
    // The seal alone: one signature however many relays there are.
    expect(signEvent.mock.calls.map(([template]) => template.kind)).toEqual([13]);
  });

  it("quotes a relay's words on one line, cut short", async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    reporterOn(network).report(failure('not-published', `blocked:\nerror: forged\u202E ${'x'.repeat(500)}`));
    const [text = ''] = await texts(network);
    const lines = text.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines.at(-1)).toMatch(/^wss:\/\/dm2\.regby\.test publish: blocked: error: forged x+$/);
    expect(lines.at(-1)?.length).toBeLessThan(200);
  });

  it('quotes no key or code a relay repeats', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const { pubkey } = generateLocalSigner();
    reporterOn(network).report(failure('not-published', `blocked: ${pubkey} (${npubEncode(pubkey)}) sent 1234\u200B5678`));
    const [text = ''] = await texts(network);
    expect(text.split('\n').at(-1)).toBe(`${DM2} publish: blocked: [removed] ([removed]) sent [removed]`);
  });

  it('drops relay lines rather than outgrow what a relay takes', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const relayFailures = Array.from({ length: 40 }, (_, i) => ({ relay: `wss://r${i}.test`, stage: 'publish' as const, message: 'x'.repeat(200) }));
    reporterOn(network).report({ kind: 'error', action: 'request', error: new RegbyError('not-published', { relayFailures }) });
    const [text = ''] = await texts(network);
    expect(text).toContain('error: not-published');
    expect(text).toContain('wss://r0.test');
    expect(text).not.toContain('wss://r39.test');
  });
});

describe('what is reported', () => {
  const REPORTED: readonly RegbyErrorReason[] = ['regby_code_busy', 'no-relay', 'not-published', 'timeout', 'malformed', 'signer'];
  const SKIPPED: readonly RegbyErrorReason[] = [
    'regby_code_not_found',
    'regby_code_expired',
    'regby_code_already_redeemed',
    'regby_code_locked',
    'invalid-code',
    'too-long',
    'binary',
    'content-policy',
    'aborted',
    'closed',
    'environment',
  ];

  it("sends ReGBY's failures, not the user's own input or a refused code", async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const reporter = reporterOn(network);
    for (const reason of [...SKIPPED, ...REPORTED]) reporter.report(failure(reason));
    const sent = await texts(network, REPORTED.length);
    expect(sent.map((text) => text.split('\n')[0])).toEqual(REPORTED.map((reason) => `error: ${reason}`));
  });

  it('sends every broker key verdict that warns or blocks, and no other', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const reporter = reporterOn(network);
    const verdicts: BrokerKey[] = [
      { status: 'resolving' },
      resolved(),
      resolved({ unanswered: ['three'] }),
      resolved({ against: ['three'] }),
      { status: 'mismatch', sources: ['one', 'two'] },
      { status: 'failed' },
    ];
    for (const verdict of verdicts) reporter.report({ kind: 'broker-key', verdict });
    const sent = await texts(network, 4);
    const own = sent.map((text) => text.split('\n').filter((line) => !/^(app|sdk|time): /.test(line)));
    expect(own).toEqual([
      ['broker key: resolved with a warning', 'did not answer: three'],
      ['broker key: resolved with a warning', 'names another key: three'],
      ['broker key: the sources do not match', 'sources: one, two'],
      ['broker key: too few sources answered'],
    ]);
  });

  it('sends the same thing once, and at most 20 in all', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const reporter = reporterOn(network);
    for (let i = 0; i < 3; i += 1) reporter.report(failure('timeout'));
    for (let i = 0; i < 30; i += 1) reporter.report(failure('not-published', `blocked ${i}`));
    await texts(network, 20);
    await settle(100);
    const sent = await texts(network, 20);
    expect(sent).toHaveLength(20);
    expect(sent.filter((text) => text.startsWith('error: timeout'))).toHaveLength(1);
  });

  it('sends nothing for a signer without NIP-44', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const { signer, signEvent } = watchedSigner(nip04Only());
    reporterOn(network, { signer }).report(failure('timeout'));
    await settle();
    expect(signEvent).not.toHaveBeenCalled();
    expect(network.relay(DM1).events()).toEqual([]);
  });
});

describe('delivery', () => {
  it('tries once more when no relay is up, and is content with one', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    network.relay(DM1).setDown(true);
    network.relay(DM2).setDown(true);
    reporterOn(network, { retryMs: 100 }).report(failure('no-relay'));
    await settle(50);
    network.relay(DM1).setDown(false);
    expect(await texts(network)).toHaveLength(1);
    expect(network.relay(DM2).events()).toEqual([]);
  });

  it('gives up after the retry, having sealed the report once', async () => {
    // Memory relays refuse an expiration past 72 h by default, so every try fails.
    const network = createMemoryNetwork();
    const { signer, signEvent } = watchedSigner();
    const warn = vi.fn();
    reporterOn(network, { signer, logger: { debug: () => undefined, warn } }).report(failure('timeout'));
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('No relay took the report'));
    const refusals = warn.mock.calls.filter(([message]) => message === 'Relay refused publish');
    expect(refusals).toHaveLength(4);
    expect(signEvent).toHaveBeenCalledTimes(1);
  });

  it('reaches such a relay with an expiry under its cap', async () => {
    const network = createMemoryNetwork();
    reporterOn(network, { expirySeconds: MAX_EXPIRY_SECONDS }).report(failure('timeout'));
    expect(await texts(network)).toHaveLength(1);
  });

  it('asks a signer that refused no more', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const signer = generateLocalSigner();
    const encrypt = vi.fn(() => Promise.reject(new Error('declined')));
    const reporter = reporterOn(network, { signer: { ...signer, nip44: { ...signer.nip44, encrypt } } });
    reporter.report(failure('timeout'));
    reporter.report(failure('malformed'));
    await settle();
    reporter.report(failure('no-relay'));
    await settle();
    expect(encrypt).toHaveBeenCalledTimes(1);
    expect(network.relay(DM1).events()).toEqual([]);
  });

  it('stops on close, retry included', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    network.relay(DM1).setDown(true);
    network.relay(DM2).setDown(true);
    const reporter = reporterOn(network);
    reporter.report(failure('no-relay'));
    await settle(20);
    reporter.close();
    network.relay(DM1).setDown(false);
    reporter.report(failure('timeout'));
    await settle(100);
    expect(network.relay(DM1).events()).toEqual([]);
  });

  it('asks for no signature, and sends nothing, when closed during the encrypt prompt', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const { signer, signEvent } = watchedSigner();
    const { nip44 } = signer;
    if (nip44 === null) throw new Error('a local signer has NIP-44');
    let approve: () => void = () => undefined;
    const approved = new Promise<void>((resolve) => {
      approve = resolve;
    });
    const encrypt = vi.fn<Cipher['encrypt']>(async (...args) => {
      await approved;
      return nip44.encrypt(...args);
    });
    const reporter = reporterOn(network, { signer: { ...signer, nip44: { ...nip44, encrypt } } });
    reporter.report(failure('timeout'));
    await vi.waitFor(() => expect(encrypt).toHaveBeenCalled());
    reporter.close();
    approve();
    await settle();
    expect(signEvent).not.toHaveBeenCalled();
    expect(network.relay(DM1).events()).toEqual([]);
  });

  it("holds the user's key only while a report needs it", async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    const signer: LocalSigner = generateLocalSigner();
    const reporter = reporterOn(network, { signer });
    reporter.report(failure('timeout'));
    signer.dispose();
    expect(signer.disposed).toBe(false);
    expect(await texts(network)).toHaveLength(1);
    await vi.waitFor(() => expect(signer.disposed).toBe(true));
  });

  it('closes every pool it opened', async () => {
    const network = createMemoryNetwork({ relays: RELAYS });
    let open = 0;
    const createPool = () => {
      const pool = network.pool();
      const destroy = pool.destroy.bind(pool);
      open += 1;
      return {
        ...pool,
        destroy: () => {
          open -= 1;
          destroy();
        },
      };
    };
    reporterOn(network, { createPool }).report(failure('timeout'));
    await texts(network);
    await vi.waitFor(() => expect(open).toBe(0));
  });
});

describe('options', () => {
  const network = createMemoryNetwork();
  it.each([
    ['a guardian that is no key', { guardian: 'npub1nope' }, /guardian must be an npub/],
    ['no relays', { relays: [] }, /at least one relay/],
    ['a relay that is no URL', { relays: ['dm1'] }, /ws:\/\//],
    ['no client name', { clientName: ' ' }, /clientName/],
    ['no expiry', { expirySeconds: 0 }, /expirySeconds/],
  ])('refuses %s', (_, options, message) => {
    expect(() => reporterOn(network, options)).toThrow(message);
  });
});

describe('a client with a reporter', () => {
  async function setup(): Promise<{ on: Harness; wired: (signer?: LocalSigner) => Partial<RegbyClientOptions> }> {
    const on = await harness({ network: { relays: RELAYS } });
    current = on;
    return { on, wired: (signer = generateLocalSigner()) => ({ signer, envelope: 'nip17', reporter: reporterOn(on.network, { signer }) }) };
  }

  it('reports what stopped a call, and rejects with the same error as without one', async () => {
    const { on, wired } = await setup();
    on.broker.setBusy(true);
    const signer = generateLocalSigner();
    await expect(on.client(wired(signer)).request(TEXT)).rejects.toMatchObject({ reason: 'regby_code_busy' });
    const [text = ''] = await texts(on.network);
    expect(text).toContain('error: regby_code_busy');
    expect(text).toContain('during: request');
    expect((await reportsOn(on.network))[0]?.message.pubkey).toBe(signer.pubkey);
  });

  it('gets a report out after the client closed', async () => {
    const { on, wired } = await setup();
    on.broker.stop();
    const customer = on.client({ ...wired(), timeouts: { requestMs: 100, challengeWaitMs: 50 } });
    await expect(customer.redeem('12345678')).rejects.toMatchObject({ reason: 'timeout' });
    customer.close();
    expect((await texts(on.network))[0]).toContain('during: redeem');
  });

  it('reports nothing for a call cut off by closing the client', async () => {
    const { on, wired } = await setup();
    on.broker.stop();
    const report = vi.fn<GuardianReporter['report']>();
    const merchant = on.client({ ...wired(), reporter: { report }, timeouts: { requestMs: 100, challengeWaitMs: 50 } });
    const call = merchant.request(TEXT);
    await settle(20);
    merchant.close();
    await expect(call).rejects.toBeInstanceOf(RegbyError);
    expect(report).not.toHaveBeenCalled();
  });

  it("reports nothing for the app's own mistakes", async () => {
    const { on, wired } = await setup();
    const report = vi.fn<GuardianReporter['report']>();
    const merchant = on.client({ ...wired(), reporter: { report } });
    const customer = on.client({ ...wired(), reporter: { report } });
    const onError = vi.fn();
    const listener = vi.fn(() => {
      throw new Error('a bug in the app');
    });
    merchant.listenFollowUps(listener, { onError });
    const session = await merchant.request(TEXT);
    const redeemed = await customer.redeem(session.getSnapshot().code);
    // A copy is not what redeem() gave: the SDK refuses it with a TypeError.
    await expect(customer.sendFollowUp({ ...redeemed }, 'hello')).rejects.toBeInstanceOf(TypeError);
    await customer.sendFollowUp(redeemed, 'hello');
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect(listener).toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('reports a conflict by its request, with neither the text, the code nor a customer', async () => {
    const { on, wired } = await setup();
    const session = await on.client(wired()).request(TEXT);
    const { code } = session.getSnapshot();
    const [first, second] = [on.client(), on.client()];
    await first.redeem(code);
    await expect(second.redeem(code)).rejects.toMatchObject({ reason: 'regby_code_already_redeemed' });
    await waitForSnapshot(session, (snapshot) => snapshot.phase === 'conflict');
    const [text = ''] = await texts(on.network);
    expect(text).toContain('conflict: another customer typed the code too');
    expect(text).toContain(`request: ${session.requestId}`);
    for (const secret of [TEXT, code, first.pubkey, second.pubkey]) expect(text).not.toContain(secret);
  });

  it.each([
    ['different', 'text mismatch', () => Promise.resolve('defito://base/0xevil')],
    ['unreadable', 'text unreadable', () => Promise.reject(new Error('bad padding'))],
  ])('reports a delivered text that is %s', async (textCheck, words, text) => {
    // The fake broker is honest, so the notice of one that is not is made by hand.
    const network = createMemoryNetwork({ relays: RELAYS });
    const requestId = 'cd'.repeat(32);
    const session = new CodeSessionImpl({
      code: '12345678',
      expiresAt: Date.now() + 60_000,
      requestId,
      sentText: TEXT,
      strictCodeTag: true,
      noticeGraceMs: 0,
      clock: Date.now,
      logger: SILENT_LOGGER,
      matches: null,
      reporter: reporterOn(network),
      closeSubscription: () => undefined,
    });
    const tags = [[INTENT_TAG, DELIVERED_INTENT], [CODE_TAG, '12345678'], [TO_TAG, 'ab'.repeat(32)]];
    await session.receive({ id: 'ef'.repeat(32), tags, createdAt: 0, text });
    session.stop();
    expect(session.getSnapshot().textCheck).toBe(textCheck);
    const [report = ''] = await texts(network);
    expect(report).toContain(words);
    expect(report).toContain(`request: ${requestId}`);
    expect(report).not.toContain('0xevil');
  });

  it('reports nothing for an exchange that went well or a mistyped code', async () => {
    const { on, wired } = await setup();
    const report = vi.fn<GuardianReporter['report']>();
    const session = await on.client({ ...wired(), reporter: { report } }).request(TEXT);
    const customer = on.client(wired());
    await expect(customer.redeem('123')).rejects.toMatchObject({ reason: 'invalid-code' });
    await customer.redeem(session.getSnapshot().code);
    await waitForSnapshot(session, (snapshot) => snapshot.phase === 'redeemed');
    await settle();
    expect(report).not.toHaveBeenCalled();
    expect(await reportsOn(on.network)).toEqual([]);
  });
});
