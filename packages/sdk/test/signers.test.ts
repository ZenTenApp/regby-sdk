import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure';
import { describe, expect, it } from 'vitest';

import { generateLocalSigner, localSigner } from '../src/signers/local';
import { nip07Signer, type Nip07Provider } from '../src/signers/nip07';

const TEMPLATE: EventTemplate = { kind: 1, created_at: 1_795_000_000, tags: [], content: 'hi' };

describe('localSigner', () => {
  it('holds its own copy: the caller may wipe its buffer at once', async () => {
    const key = generateSecretKey();
    const pubkey = getPublicKey(key);
    const signer = localSigner(key);
    key.fill(0);
    const event = await signer.signEvent({ ...TEMPLATE });
    expect(event.pubkey).toBe(pubkey);
  });

  it('round-trips both ciphers with a peer', async () => {
    const a = generateLocalSigner();
    const b = generateLocalSigner();
    expect(await b.nip44.decrypt(a.pubkey, await a.nip44.encrypt(b.pubkey, 'hello'))).toBe('hello');
    expect(await b.nip04.decrypt(a.pubkey, await a.nip04.encrypt(b.pubkey, 'hello'))).toBe('hello');
  });

  // A relay re-challenges AUTH after the operation that supplied the key returned;
  // a signer that fails then wedges the socket.
  it('keeps signing past dispose until every holder releases', async () => {
    const signer = generateLocalSigner();
    const release = signer.retain();
    signer.dispose();
    expect(signer.disposed).toBe(false);
    await expect(signer.signEvent({ ...TEMPLATE })).resolves.toBeDefined();
    release();
    release();
    expect(signer.disposed).toBe(true);
    await expect(signer.signEvent({ ...TEMPLATE })).rejects.toMatchObject({ reason: 'signer' });
    await expect(signer.nip44.encrypt(signer.pubkey, 'x')).rejects.toMatchObject({ reason: 'signer' });
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => localSigner(new Uint8Array(31))).toThrow(expect.objectContaining({ reason: 'signer' }));
  });
});

describe('nip07Signer', () => {
  function provider(overrides: Partial<Nip07Provider> = {}): Nip07Provider {
    const key = generateSecretKey();
    const local = localSigner(key);
    return {
      getPublicKey: () => Promise.resolve(local.pubkey),
      signEvent: (template) => Promise.resolve(finalizeEvent(template, key)),
      nip44: local.nip44,
      ...overrides,
    };
  }

  it('signs through the provider and keeps its ciphers', async () => {
    const signer = await nip07Signer(provider());
    expect(signer.nip44).not.toBeNull();
    expect(signer.nip04).toBeNull();
    const event = await signer.signEvent({ ...TEMPLATE });
    expect(event.pubkey).toBe(signer.pubkey);
  });

  it('refuses a provider signature that does not verify', async () => {
    const bad = provider({
      signEvent: (template) => {
        const event: NostrEvent = finalizeEvent(template, generateSecretKey());
        return Promise.resolve({ ...event, sig: '0'.repeat(128) });
      },
    });
    const signer = await nip07Signer(bad);
    await expect(signer.signEvent({ ...TEMPLATE })).rejects.toMatchObject({ reason: 'signer' });
  });

  it('refuses a validly signed event other than the one asked for', async () => {
    const key = generateSecretKey();
    const swapping = await nip07Signer({
      getPublicKey: () => Promise.resolve(getPublicKey(key)),
      signEvent: (template) => Promise.resolve(finalizeEvent({ ...template, content: 'swapped' }, key)),
      nip44: localSigner(key).nip44,
    });
    await expect(swapping.signEvent({ ...TEMPLATE })).rejects.toMatchObject({ reason: 'signer' });
  });

  it('refuses a provider with neither cipher, or none at all', async () => {
    const full = provider();
    const bare: Nip07Provider = { getPublicKey: () => full.getPublicKey(), signEvent: (t) => full.signEvent(t) };
    await expect(nip07Signer(bare)).rejects.toMatchObject({ reason: 'signer' });
    await expect(nip07Signer(undefined)).rejects.toMatchObject({ reason: 'signer' });
  });
});
