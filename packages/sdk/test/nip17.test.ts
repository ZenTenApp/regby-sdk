import { nip17, nip44, nip59 } from 'nostr-tools';
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, type Event as NostrEvent } from 'nostr-tools/pure';
import { describe, expect, it } from 'vitest';

import { GIFT_WRAP_KIND, openWrap, openWrapWithKey, wrapMessage, wrapWithKey, wrapWithKeyAndCopy } from '../src/index';
import { localSigner } from '../src/signers/local';
import type { RegbySigner } from '../src/types';

const BROKER_SK = generateSecretKey();
const BROKER = getPublicKey(BROKER_SK);
const NOW = 1_795_000_000;
const REQUEST = { created_at: NOW, tags: [['p', BROKER], ['i', 'request_regby_code']], content: 'hello' };

function client() {
  const secretKey = generateSecretKey();
  const signer = localSigner(secretKey);
  return { secretKey, signer, nip44: signer.nip44 };
}

/** A message sealed by `sealKey` and wrapped for `recipient`, with none of the SDK's checks. */
function forged(recipient: string, inner: Record<string, unknown>, sealKey = BROKER_SK, tamper = (seal: NostrEvent) => seal): NostrEvent {
  const seal = finalizeEvent(
    { kind: 13, created_at: NOW, tags: [], content: nip44.encrypt(JSON.stringify(inner), nip44.getConversationKey(sealKey, recipient)) },
    sealKey,
  );
  return nip59.createWrap(tamper(seal), recipient);
}

function reply(recipient: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    pubkey: BROKER,
    created_at: NOW,
    kind: 14,
    tags: [['p', recipient], ['e', 'a'.repeat(64)], ['i', 'regby_content']],
    content: 'the text',
    ...overrides,
  };
}

const fromBroker = (self: string) => ({ recipient: self, sender: BROKER });

describe('wrapMessage', () => {
  it('seals with the signer, wraps with a one-time key, at the real time', async () => {
    const { signer, nip44: cipher } = client();
    const { wrap, message } = await wrapMessage(signer, cipher, BROKER, REQUEST, [['client', 'test']]);

    expect(wrap.kind).toBe(GIFT_WRAP_KIND);
    expect(wrap.created_at).toBe(NOW);
    expect(wrap.pubkey).not.toBe(signer.pubkey);
    expect(wrap.tags).toEqual([['p', BROKER], ['client', 'test']]);

    const opened = nip59.unwrapEvent(wrap, BROKER_SK);
    expect(opened.pubkey).toBe(signer.pubkey);
    expect(opened.kind).toBe(14);
    expect(opened.tags).toEqual(REQUEST.tags);
    expect(opened.content).toBe('hello');
    expect(message.id).toBe(opened.id);
  });

  it('wraps the same message for the sender, under its own one-time key', async () => {
    const { secretKey, signer, nip44: cipher } = client();
    const { wrap, message, buildCopy } = await wrapMessage(signer, cipher, BROKER, REQUEST, [['client', 'test']]);
    const copy = await buildCopy();

    expect(copy.tags).toEqual([['p', signer.pubkey], ['client', 'test']]);
    expect(copy.pubkey).not.toBe(wrap.pubkey);
    const opened = nip59.unwrapEvent(copy, secretKey);
    expect(opened.tags).toEqual(REQUEST.tags);
    expect(opened.id).toBe(message.id);
  });

  it("repeats the wrap's expiration on the message; the seal stays bare", async () => {
    const { secretKey, signer, nip44: cipher } = client();
    const expiration = ['expiration', String(NOW + 60)];
    const { wrap, message, buildCopy } = await wrapMessage(signer, cipher, BROKER, REQUEST, [expiration, ['client', 'test']]);

    expect(nip59.unwrapEvent(wrap, BROKER_SK).tags).toEqual([...REQUEST.tags, expiration]);
    expect(nip59.unwrapEvent(await buildCopy(), secretKey).tags).toEqual([...REQUEST.tags, expiration]);
    expect(message.tags).toEqual([...REQUEST.tags, expiration]);
    const seal: unknown = JSON.parse(nip44.decrypt(wrap.content, nip44.getConversationKey(BROKER_SK, wrap.pubkey)));
    expect(seal).toMatchObject({ kind: 13, tags: [] });
  });

  it('asks the signer for the copy only when it is built', async () => {
    const { signer, nip44: cipher } = client();
    let signed = 0;
    const counting: RegbySigner = {
      ...signer,
      signEvent: (template) => {
        signed += 1;
        return signer.signEvent(template);
      },
    };
    const { buildCopy } = await wrapMessage(counting, cipher, BROKER, REQUEST, []);
    expect(signed).toBe(1);
    await buildCopy();
    expect(signed).toBe(2);
  });

  it('never opens its own copy as a broker reply', async () => {
    const { signer, nip44: cipher } = client();
    const { buildCopy } = await wrapMessage(signer, cipher, BROKER, REQUEST, []);
    expect(await openWrap(cipher, await buildCopy(), fromBroker(signer.pubkey))).toBeNull();
  });
});

describe('openWrap and openWrapWithKey agree', () => {
  const openers = [
    ['openWrap', async (wrap: NostrEvent, key: Uint8Array, options: Parameters<typeof openWrapWithKey>[2]) =>
      openWrap(localSigner(key).nip44, wrap, options)],
    ['openWrapWithKey', (wrap: NostrEvent, key: Uint8Array, options: Parameters<typeof openWrapWithKey>[2]) =>
      Promise.resolve(openWrapWithKey(wrap, key, options))],
  ] as const;

  describe.each(openers)('%s', (_, open) => {
    it('opens a broker reply addressed to this key and recomputes its id', async () => {
      const { secretKey, signer } = client();
      const message = await open(forged(signer.pubkey, reply(signer.pubkey, { id: 'f'.repeat(64) })), secretKey, fromBroker(signer.pubkey));
      expect(message?.content).toBe('the text');
      if (message === null) return;
      const { id, ...unsigned } = message;
      expect(id).toBe(getEventHash(unsigned));
      expect(id).not.toBe('f'.repeat(64));
    });

    it('drops a wrap sealed by anyone but the expected sender', async () => {
      const { secretKey, signer } = client();
      const impostor = generateSecretKey();
      const wrap = forged(signer.pubkey, reply(signer.pubkey, { pubkey: getPublicKey(impostor) }), impostor);
      expect(await open(wrap, secretKey, fromBroker(signer.pubkey))).toBeNull();
      // Any sender is fine when none is expected, as for a follow-up.
      expect(await open(wrap, secretKey, { recipient: signer.pubkey, sender: null })).not.toBeNull();
    });

    it('drops a message the seal signer did not write', async () => {
      const { secretKey, signer } = client();
      const wrap = forged(signer.pubkey, reply(signer.pubkey, { pubkey: getPublicKey(generateSecretKey()) }));
      expect(await open(wrap, secretKey, { recipient: signer.pubkey, sender: null })).toBeNull();
    });

    it('drops a seal with a broken signature', async () => {
      const { secretKey, signer } = client();
      const wrap = forged(signer.pubkey, reply(signer.pubkey), BROKER_SK, (seal) => ({ ...seal, sig: '0'.repeat(128) }));
      expect(await open(wrap, secretKey, fromBroker(signer.pubkey))).toBeNull();
    });

    it.each([
      ['not kind 14', { kind: 4 }],
      ['addressed to someone else', { tags: [['p', 'b'.repeat(64)]] }],
      ['a group', { tags: [['p', 'b'.repeat(64)], ['p', 'c'.repeat(64)]] }],
      ['addressed to nobody', { tags: [] }],
    ])('drops a message %s', async (_label, overrides) => {
      const { secretKey, signer } = client();
      expect(await open(forged(signer.pubkey, reply(signer.pubkey, overrides)), secretKey, fromBroker(signer.pubkey))).toBeNull();
    });

    it('drops a wrap for another key, a non-wrap or an oversized one', async () => {
      const { signer } = client();
      const other = client();
      const wrap = forged(signer.pubkey, reply(signer.pubkey));
      expect(await open(wrap, other.secretKey, fromBroker(other.signer.pubkey))).toBeNull();
      expect(await open({ ...wrap, kind: 4 }, other.secretKey, fromBroker(signer.pubkey))).toBeNull();
      expect(await open({ ...wrap, content: 'x'.repeat(40_000) }, other.secretKey, fromBroker(signer.pubkey))).toBeNull();
    });
  });
});

describe('broker side, sync', () => {
  const SENDER_SK = generateSecretKey();
  const SENDER = getPublicKey(SENDER_SK);

  it('a request opens to the message it carries, at its real time', () => {
    const wrap = wrapWithKey(SENDER_SK, BROKER, { created_at: NOW, tags: [['p', BROKER]], content: '' }, [['client', 'test']]);
    expect(wrap.created_at).toBe(NOW);
    const message = openWrapWithKey(wrap, BROKER_SK, { recipient: BROKER, sender: null });
    expect(message?.pubkey).toBe(SENDER);
    expect(message?.content).toBe('');
  });

  it('a reply is wrapped for its recipient and for the sender too', () => {
    const tags = [['p', SENDER], ['e', 'a'.repeat(64)], ['i', 'regby_code']];
    const { wrap, copy, message } = wrapWithKeyAndCopy(BROKER_SK, SENDER, { created_at: NOW, tags, content: 'text' }, [['client', 'test']]);
    expect(wrap.tags).toEqual([['p', SENDER], ['client', 'test']]);
    expect(copy.tags).toEqual([['p', BROKER], ['client', 'test']]);
    const received = openWrapWithKey(wrap, SENDER_SK, { recipient: SENDER, sender: BROKER });
    const kept = openWrapWithKey(copy, BROKER_SK, { recipient: null, sender: BROKER });
    expect(received).toEqual(message);
    expect(kept).toEqual(message);
    // Back in the broker's inbox it is no request: it names someone else.
    expect(openWrapWithKey(copy, BROKER_SK, { recipient: BROKER, sender: null })).toBeNull();
  });

  it('a wrap from a standard NIP-17 client opens too, backdated or not', () => {
    const wrap = nip17.wrapEvent(SENDER_SK, { publicKey: BROKER }, 'from another client');
    expect(openWrapWithKey(wrap, BROKER_SK, { recipient: BROKER, sender: null })?.content).toBe('from another client');
  });
});
