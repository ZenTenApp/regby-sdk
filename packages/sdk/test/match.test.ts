import { describe, expect, it } from 'vitest';

import { createMatchStore, keyValueMatchStorage, memoryMatchStorage, type MatchRecord } from '../src/match/store';

const ALICE = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const NOW_MS = 1_795_000_000_000;
const NOW = NOW_MS / 1000;

const record = (overrides: Partial<MatchRecord> = {}): MatchRecord => ({
  code: '42891337',
  customer: ALICE,
  content: 'defito://x',
  matchedAt: NOW,
  ...overrides,
});

const tagged = (pubkey: string, code: string) => ({ pubkey, tags: [['p', BOB], ['regby_code', code]] });

describe('MatchStore', () => {
  it('recognises a message by code and sender together, never by code alone', async () => {
    const store = createMatchStore({ clock: () => NOW_MS });
    await store.record(record());
    expect(await store.recognize(tagged(ALICE, '42891337'))).toMatchObject({ customer: ALICE });
    // Someone who copied the code gains nothing: the pubkey is signed, the tag is not.
    expect(await store.recognize(tagged(BOB, '42891337'))).toBeNull();
    expect(await store.recognize(tagged(ALICE, '11111111'))).toBeNull();
    expect(await store.recognize({ pubkey: ALICE, tags: [] })).toBeNull();
  });

  it('keeps one record per code and customer, and many per customer', async () => {
    const store = createMatchStore({ clock: () => NOW_MS });
    await store.record(record({ content: 'first' }));
    await store.record(record({ content: 'second' }));
    await store.record(record({ code: '11111111' }));
    const all = await store.list();
    expect(all).toHaveLength(2);
    expect(all.find((r) => r.code === '42891337')?.content).toBe('second');
  });

  it('forgets a voided match', async () => {
    const store = createMatchStore({ clock: () => NOW_MS });
    await store.record(record());
    await store.forget('42891337', ALICE);
    expect(await store.recognize(tagged(ALICE, '42891337'))).toBeNull();
  });

  it('bounds records by age and count', async () => {
    const store = createMatchStore({ clock: () => NOW_MS, maxAgeSeconds: 60, maxCount: 2 });
    await store.record(record({ code: '00000001', matchedAt: NOW - 120 }));
    await store.record(record({ code: '00000002', matchedAt: NOW - 3 }));
    await store.record(record({ code: '00000003', matchedAt: NOW - 2 }));
    await store.record(record({ code: '00000004', matchedAt: NOW - 1 }));
    expect((await store.list()).map((r) => r.code)).toEqual(['00000004', '00000003']);
  });

  it('persists through a storage adapter and refuses junk in it', async () => {
    const backing = new Map<string, string>();
    const kv = { getItem: (key: string) => backing.get(key) ?? null, setItem: (key: string, value: string) => void backing.set(key, value) };
    await createMatchStore({ storage: keyValueMatchStorage(kv), clock: () => NOW_MS }).record(record());
    const reloaded = createMatchStore({ storage: keyValueMatchStorage(kv), clock: () => NOW_MS });
    expect(await reloaded.recognize(tagged(ALICE, '42891337'))).not.toBeNull();

    backing.set('regby.matches', JSON.stringify([{ code: 'nope' }, record({ code: '22222222' })]));
    expect((await createMatchStore({ storage: keyValueMatchStorage(kv), clock: () => NOW_MS }).list()).map((r) => r.code)).toEqual([
      '22222222',
    ]);
    backing.set('regby.matches', '{not json');
    expect(await createMatchStore({ storage: keyValueMatchStorage(kv) }).list()).toEqual([]);
  });

  it('refuses a malformed record', async () => {
    const store = createMatchStore({ storage: memoryMatchStorage() });
    await expect(store.record(record({ customer: 'npub1nope' }))).rejects.toThrow(TypeError);
  });
});
