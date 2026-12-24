import { npubEncode } from 'nostr-tools/nip19';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrEvent } from 'nostr-tools/pure';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  checkBrokerSources,
  DEFAULT_BROKER_QUORUM,
  DEFAULT_BROKER_SOURCE_TIMEOUT_MS,
  lookupBrokerKey,
  resolveBrokerKey,
  type BrokerSource,
  type FetchLike,
  type ProfilePool,
} from '../src/broker-key/index';
import { resolveBrokerSource } from '../src/broker-key/lookup';
import { resolveNip05 } from '../src/broker-key/nip05';
import { keyInAbout, newestEvent, readProfileAbout } from '../src/broker-key/profile';
import { tallyBrokerKey } from '../src/broker-key/tally';
import type { LabelledAnswer, SourceAnswer } from '../src/broker-key/types';
import { RegbyError } from '../src/protocol/errors';
import { REGBY_BROKER_SOURCES, REGBY_STAGING_BROKER_SOURCES } from '../src/relays/index';
import { uncaughtDuring } from './helpers';

const A = 'aa'.repeat(32);
const B = 'bb'.repeat(32);
const C = 'cc'.repeat(32);

afterEach(() => {
  vi.useRealTimers();
});

/** A fetch that answers from a `name@domain` to pubkey table, as each domain's nostr.json would. */
function nostrJson(listed: Readonly<Record<string, string>>) {
  return vi.fn<FetchLike>((url) => {
    const { hostname, searchParams } = new URL(url);
    const name = searchParams.get('name') ?? '';
    const pubkey = listed[`${name}@${hostname}`];
    const names = pubkey === undefined ? {} : { [name]: pubkey };
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ names }) });
  });
}

/** A fetch that only ends by its signal aborting, or never if `ignoreSignal`. */
function hangingFetch(ignoreSignal = false) {
  return vi.fn<FetchLike>(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        if (ignoreSignal) return;
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
}

const nip05 = (address: string): BrokerSource => ({ kind: 'nip05', label: address, address });

describe('resolveNip05', () => {
  it('reads the pubkey the domain lists for the name, fresh and without following redirects', async () => {
    const fetch = nostrJson({ 'regby@regby.org': A });
    expect(await resolveNip05('regby@regby.org', { fetch })).toBe(A);
    expect(fetch).toHaveBeenCalledWith('https://regby.org/.well-known/nostr.json?name=regby', {
      redirect: 'error',
      cache: 'no-store',
      signal: null,
    });
  });

  it('looks a name up in lower case and a bare domain up as _', async () => {
    const fetch = nostrJson({ 'regby@regby.org': A, '_@nostr.box': B });
    expect(await resolveNip05('ReGBY@regby.org', { fetch })).toBe(A);
    expect(await resolveNip05('nostr.box', { fetch })).toBe(B);
  });

  it('asks nothing for an address that is not NIP-05', async () => {
    const fetch = nostrJson({});
    expect(await resolveNip05('not an address', { fetch })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['the name is not listed', { names: { other: A } }],
    ['the key is not 64 lowercase hex', { names: { regby: A.toUpperCase() } }],
    ['the key is an npub', { names: { regby: npubEncode(A) } }],
    ['names is missing', { relays: {} }],
    ['the body is not an object', [A]],
  ])('fails when %s', async (_case, body) => {
    const fetch = vi.fn<FetchLike>(() => Promise.resolve({ ok: true, json: () => Promise.resolve(body) }));
    expect(await resolveNip05('regby@regby.org', { fetch })).toBeNull();
  });

  it('fails on an error status, a bad body or a refused request', async () => {
    const status = vi.fn<FetchLike>(() => Promise.resolve({ ok: false, json: () => Promise.resolve({ names: { regby: A } }) }));
    const body = vi.fn<FetchLike>(() => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError('bad json')) }));
    const refused = vi.fn<FetchLike>(() => Promise.reject(new TypeError('redirect')));
    for (const fetch of [status, body, refused]) expect(await resolveNip05('regby@regby.org', { fetch })).toBeNull();
  });

  it("uses the platform's fetch, looked up when called", async () => {
    vi.stubGlobal('fetch', nostrJson({ 'regby@regby.org': A }));
    try {
      expect(await resolveNip05('regby@regby.org')).toBe(A);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('keyInAbout', () => {
  const npubA = npubEncode(A);

  it('reads the one npub the about names', () => {
    expect(keyInAbout(JSON.stringify({ name: 'regby Guardian', about: `ReGBY broker: ${npubA}` }))).toBe(A);
  });

  it('reads the one key the about names in hex', () => {
    expect(keyInAbout(JSON.stringify({ about: A }))).toBe(A);
    expect(keyInAbout(JSON.stringify({ about: `ReGBY broker: ${A}.` }))).toBe(A);
  });

  it('counts the same key written twice once, either way', () => {
    expect(keyInAbout(JSON.stringify({ about: `${npubA}\n${npubA}` }))).toBe(A);
    expect(keyInAbout(JSON.stringify({ about: `${npubA} ${A}` }))).toBe(A);
  });

  it.each([
    ['two npubs', JSON.stringify({ about: `${npubA} ${npubEncode(B)}` })],
    ['none', JSON.stringify({ about: 'no key here' })],
    ['a bad checksum', JSON.stringify({ about: npubA.slice(0, -1) + (npubA.endsWith('q') ? 'p' : 'q') })],
    ['no about', JSON.stringify({ name: 'regby Guardian' })],
    ['an about that is not text', JSON.stringify({ about: [npubA] })],
    ['content that is not JSON', npubA],
    ['two keys in hex', JSON.stringify({ about: `${A} ${B}` })],
    ['an npub and another key in hex', JSON.stringify({ about: `${npubA} ${B}` })],
    ['a key in hex beside an npub that does not decode', JSON.stringify({ about: `${A} ${npubA.slice(0, -1)}${npubA.endsWith('q') ? 'p' : 'q'}` })],
    ['hex in capitals', JSON.stringify({ about: A.toUpperCase() })],
    ['hex inside a longer run', JSON.stringify({ about: `${A}0` })],
  ])('gives nothing for %s', (_case, content) => {
    expect(keyInAbout(content)).toBeNull();
  });
});

describe('newestEvent', () => {
  const event = (id: string, created_at: number) => ({ id, created_at }) as NostrEvent;

  it('picks the newest, then the lowest id', () => {
    expect(newestEvent([event('b', 1), event('c', 2), event('a', 1)])?.id).toBe('c');
    expect(newestEvent([event('b', 2), event('a', 2)])?.id).toBe('a');
    expect(newestEvent([])).toBeNull();
  });
});

describe('readProfileAbout', () => {
  const guardian = generateSecretKey();
  const guardianHex = getPublicKey(guardian);
  const guardianNpub = npubEncode(guardianHex);
  const RELAYS = ['wss://profiles.regby.test'];

  const profile = (about: string, created_at: number, key: Uint8Array = guardian): NostrEvent =>
    finalizeEvent({ kind: 0, created_at, tags: [], content: JSON.stringify({ about }) }, key);

  /** A pool that serves `events` as the relays would, whatever the filter. */
  function servedPool(events: readonly NostrEvent[]) {
    return { querySync: vi.fn<ProfilePool['querySync']>(() => Promise.resolve([...events])) };
  }

  it("reads the newest profile's npub from the relays, within maxWait", async () => {
    const pool = servedPool([profile(npubEncode(B), 100), profile(npubEncode(A), 200)]);
    expect(await readProfileAbout(guardianNpub, RELAYS, { maxWait: 500, pool })).toBe(A);
    expect(pool.querySync).toHaveBeenCalledWith(RELAYS, { kinds: [0], authors: [guardianHex] }, { maxWait: 500 });
  });

  it('never falls back to an older profile when the newest names no key', async () => {
    const pool = servedPool([profile(npubEncode(A), 100), profile('retired', 200)]);
    expect(await readProfileAbout(guardianNpub, RELAYS, { maxWait: 500, pool })).toBeNull();
  });

  it("ignores a forged profile and another author's", async () => {
    const real = profile(npubEncode(A), 100);
    // JSON drops the verified mark finalizeEvent caches on the object.
    const forged = JSON.parse(JSON.stringify({ ...real, created_at: 300, content: JSON.stringify({ about: npubEncode(B) }) })) as NostrEvent;
    const stranger = profile(npubEncode(C), 400, generateSecretKey());
    const pool = servedPool([real, forged, stranger]);
    expect(await readProfileAbout(guardianNpub, RELAYS, { maxWait: 500, pool })).toBe(A);
  });

  it('fails for a key that is not an npub, or relays that fail', async () => {
    const pool = servedPool([profile(npubEncode(A), 100)]);
    expect(await readProfileAbout(guardianHex, RELAYS, { maxWait: 500, pool })).toBeNull();
    const failing = { querySync: () => Promise.reject(new Error('relays down')) };
    expect(await readProfileAbout(guardianNpub, RELAYS, { maxWait: 500, pool: failing })).toBeNull();
  });

  it('drops an answer that arrives after the caller left', async () => {
    const controller = new AbortController();
    const pool = {
      querySync: () => {
        controller.abort();
        return Promise.resolve([profile(npubEncode(A), 100)]);
      },
    };
    expect(await readProfileAbout(guardianNpub, RELAYS, { maxWait: 500, pool, signal: controller.signal })).toBeNull();
  });
});

describe('tallyBrokerKey', () => {
  const pending: SourceAnswer = { status: 'pending' };
  const failed: SourceAnswer = { status: 'failed' };
  const named = (pubkey: string): SourceAnswer => ({ status: 'named', pubkey });
  const labelled = (answers: SourceAnswer[], labels = ['one', 'two', 'three', 'four']): LabelledAnswer[] =>
    answers.map((answer, index) => ({ label: labels[index] ?? String(index), answer }));
  const tally = (...answers: SourceAnswer[]) => tallyBrokerKey(labelled(answers), 2);

  describe('2 of 3', () => {
    it('resolves on all three agreeing', () => {
      expect(tally(named(A), named(A), named(A))).toEqual({ status: 'resolved', pubkey: A, by: ['one', 'two', 'three'], against: [], unanswered: [], answers: labelled([named(A), named(A), named(A)]) });
    });

    it('resolves as soon as two agree, the third still out', () => {
      expect(tally(named(A), pending, named(A))).toEqual({ status: 'resolved', pubkey: A, by: ['one', 'three'], against: [], unanswered: [], answers: labelled([named(A), pending, named(A)]) });
    });

    it('resolves over one source naming another key, and names it', () => {
      expect(tally(named(A), named(B), named(A))).toEqual({ status: 'resolved', pubkey: A, by: ['one', 'three'], against: ['two'], unanswered: [], answers: labelled([named(A), named(B), named(A)]) });
    });

    it('resolves over one source that failed, and names it', () => {
      expect(tally(failed, named(A), named(A))).toEqual({ status: 'resolved', pubkey: A, by: ['two', 'three'], against: [], unanswered: ['one'], answers: labelled([failed, named(A), named(A)]) });
    });

    it.each([
      ['nothing answered', [pending, pending, pending]],
      ['one key so far', [named(A), pending, pending]],
      ['two keys, one source left to decide', [named(A), named(B), pending]],
      ['one failed, one key so far', [failed, named(A), pending]],
    ])('waits with %s', (_case, answers) => {
      expect(tally(...answers)).toEqual({ status: 'resolving' });
    });

    it('blocks when every source names its own key', () => {
      expect(tally(named(A), named(B), named(C))).toEqual({ status: 'mismatch', sources: ['one', 'two', 'three'], answers: labelled([named(A), named(B), named(C)]) });
    });

    it('blocks when two keys are named and the third failed', () => {
      expect(tally(named(A), named(B), failed)).toEqual({ status: 'mismatch', sources: ['one', 'two'], answers: labelled([named(A), named(B), failed]) });
    });

    it.each([
      ['all failed', [failed, failed, failed]],
      ['only one answered', [named(A), failed, failed]],
    ])('fails when %s', (_case, answers) => {
      expect(tally(...answers)).toEqual({ status: 'failed', answers: labelled(answers) });
    });
  });

  describe('2 of 2', () => {
    it('resolves only when both agree', () => {
      expect(tally(named(A), named(A))).toEqual({ status: 'resolved', pubkey: A, by: ['one', 'two'], against: [], unanswered: [], answers: labelled([named(A), named(A)]) });
      expect(tally(named(A), named(B))).toEqual({ status: 'mismatch', sources: ['one', 'two'], answers: labelled([named(A), named(B)]) });
      expect(tally(named(A), failed)).toEqual({ status: 'failed', answers: labelled([named(A), failed]) });
    });
  });

  describe('3 of 4', () => {
    const labelled3 = (answers: SourceAnswer[]): LabelledAnswer[] => labelled(answers, ['1', '2', '3', '4']);
    const tally3 = (...answers: SourceAnswer[]) => tallyBrokerKey(labelled3(answers), 3);

    it('fails early, and a late source naming another key turns that into a mismatch', () => {
      expect(tally3(named(A), failed, failed, pending)).toEqual({ status: 'failed', answers: labelled3([named(A), failed, failed, pending]) });
      expect(tally3(named(A), failed, failed, named(B))).toEqual({ status: 'mismatch', sources: ['1', '4'], answers: labelled3([named(A), failed, failed, named(B)]) });
    });
  });

  describe('2 of 4', () => {
    it('never breaks a tie, nor resolves while a source could still tie', () => {
      expect(tally(named(A), named(A), named(B), named(B))).toEqual({ status: 'mismatch', sources: ['one', 'two', 'three', 'four'], answers: labelled([named(A), named(A), named(B), named(B)]) });
      expect(tally(named(A), named(A), named(B), pending)).toEqual({ status: 'resolving' });
    });
  });
});

describe('resolveBrokerSource', () => {
  const source = nip05('regby@regby.org');

  it('fails a source that runs past its deadline, even one that ignores its signal', async () => {
    vi.useFakeTimers();
    for (const fetch of [hangingFetch(), hangingFetch(true)]) {
      let settled = false;
      const answer = resolveBrokerSource(source, { fetch }).finally(() => (settled = true));
      await vi.advanceTimersByTimeAsync(DEFAULT_BROKER_SOURCE_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await answer).toBeNull();
    }
  });

  it('cancels the request with the caller', async () => {
    const fetch = hangingFetch();
    const controller = new AbortController();
    const answer = resolveBrokerSource(source, { fetch, signal: controller.signal });
    const signal = fetch.mock.calls[0]?.[1].signal;
    expect(signal?.aborted).toBe(false);
    controller.abort();
    expect(signal?.aborted).toBe(true);
    expect(await answer).toBeNull();
  });

  it('asks nothing once the caller has gone', async () => {
    const fetch = hangingFetch();
    const controller = new AbortController();
    controller.abort();
    expect(await resolveBrokerSource(source, { fetch, signal: controller.signal })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gives the relays of a profile source half its time limit, so one slow relay cannot sink the rest', async () => {
    const pool = { querySync: vi.fn<ProfilePool['querySync']>(() => Promise.resolve([])) };
    const guardian = REGBY_BROKER_SOURCES[2];
    if (guardian?.kind !== 'profile') throw new Error('the third reference source is a profile');
    expect(await resolveBrokerSource(guardian, { pool, timeoutMs: 1_234 })).toBeNull();
    expect(pool.querySync).toHaveBeenCalledWith([...guardian.relays], expect.anything(), { maxWait: 617 });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses a time limit of %s', async (timeoutMs) => {
    await expect(resolveBrokerSource(nip05('regby@regby.org'), { fetch: hangingFetch(), timeoutMs })).rejects.toThrow(TypeError);
  });
});

describe('lookupBrokerKey', () => {
  const SOURCES = [nip05('regby@regby.org'), nip05('regby@nostr.box'), nip05('regby@npub.cx')];

  /** A fetch whose answers the test hands out one domain at a time. */
  function heldFetch() {
    const waiting = new Map<string, (pubkey: string | null) => void>();
    const fetch = vi.fn<FetchLike>(
      (url) =>
        new Promise((resolve) => {
          const { hostname } = new URL(url);
          waiting.set(hostname, (pubkey) =>
            resolve({ ok: pubkey !== null, json: () => Promise.resolve({ names: { regby: pubkey } }) }),
          );
        }),
    );
    const answer = async (domain: string, pubkey: string | null) => {
      waiting.get(domain)?.(pubkey);
      // Past every microtask the answer runs through: fetch, the JSON read, the tally.
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { fetch, answer };
  }

  it('asks every source at once and resolves as soon as two agree', async () => {
    const { fetch, answer } = heldFetch();
    const lookup = lookupBrokerKey(SOURCES, { fetch });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(lookup.getSnapshot()).toEqual({ status: 'resolving' });
    const listener = vi.fn();
    lookup.subscribe(listener);
    await answer('regby.org', A);
    expect(lookup.getSnapshot()).toEqual({ status: 'resolving' });
    await answer('npub.cx', A);
    expect(lookup.getSnapshot()).toEqual({
      status: 'resolved',
      pubkey: A,
      by: ['regby@regby.org', 'regby@npub.cx'],
      against: [],
      unanswered: [],
      answers: [
        { label: 'regby@regby.org', answer: { status: 'named', pubkey: A } },
        { label: 'regby@nostr.box', answer: { status: 'pending' } },
        { label: 'regby@npub.cx', answer: { status: 'named', pubkey: A } },
      ],
    });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('keeps telling every listener when one throws, and raises its error', async () => {
    const after = vi.fn();
    const raised = await uncaughtDuring(async () => {
      const lookup = lookupBrokerKey(SOURCES, { fetch: nostrJson({ 'regby@regby.org': A, 'regby@nostr.box': A }) });
      lookup.subscribe(() => {
        throw new Error('a bug in the app');
      });
      lookup.subscribe(after);
      await vi.waitFor(() => expect(lookup.getSnapshot().status).toBe('resolved'));
    });
    expect(after).toHaveBeenCalled();
    expect(raised).not.toHaveLength(0);
    for (const err of raised) expect(err).toHaveProperty('message', 'a bug in the app');
  });

  it.each([
    ['disagrees', B, { against: ['regby@npub.cx'], unanswered: [] }, { status: 'named', pubkey: B }],
    ['fails', null, { against: [], unanswered: ['regby@npub.cx'] }, { status: 'failed' }],
  ] as const)('keeps the key and names a late source that %s', async (_case, late, named, said) => {
    const { fetch, answer } = heldFetch();
    const lookup = lookupBrokerKey(SOURCES, { fetch });
    await answer('regby.org', A);
    await answer('nostr.box', A);
    const listener = vi.fn();
    lookup.subscribe(listener);
    await answer('npub.cx', late);
    expect(lookup.getSnapshot()).toEqual({
      status: 'resolved',
      pubkey: A,
      by: ['regby@regby.org', 'regby@nostr.box'],
      ...named,
      answers: [
        { label: 'regby@regby.org', answer: { status: 'named', pubkey: A } },
        { label: 'regby@nostr.box', answer: { status: 'named', pubkey: A } },
        { label: 'regby@npub.cx', answer: said },
      ],
    });
    expect(listener).toHaveBeenCalledOnce();
  });

  it("keeps each snapshot's answers as they were when it was taken", async () => {
    const { fetch, answer } = heldFetch();
    const lookup = lookupBrokerKey(SOURCES, { fetch });
    await answer('regby.org', A);
    await answer('nostr.box', A);
    const first = lookup.getSnapshot();
    await answer('npub.cx', B);
    expect(lookup.getSnapshot()).not.toBe(first);
    expect(first.status === 'resolved' ? first.answers[2] : null).toEqual({ label: 'regby@npub.cx', answer: { status: 'pending' } });
  });

  it('gives the same snapshot until the verdict changes', async () => {
    const { fetch, answer } = heldFetch();
    const lookup = lookupBrokerKey(SOURCES, { fetch });
    const first = lookup.getSnapshot();
    await answer('regby.org', null);
    expect(lookup.getSnapshot()).toBe(first);
  });

  it('drops answers once stopped', async () => {
    const { fetch, answer } = heldFetch();
    const lookup = lookupBrokerKey(SOURCES, { fetch });
    lookup.stop();
    expect(fetch.mock.calls.every(([, init]) => init.signal?.aborted === true)).toBe(true);
    await answer('regby.org', A);
    await answer('nostr.box', A);
    expect(lookup.getSnapshot()).toEqual({ status: 'resolving' });
  });

  it('refuses, before asking anything, sources it would not tally', () => {
    const fetch = hangingFetch();
    expect(() => lookupBrokerKey([nip05('regby@regby.org')], { fetch })).toThrow(TypeError);
    expect(() => lookupBrokerKey(SOURCES, { fetch, timeoutMs: 0 })).toThrow(TypeError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lets go of the caller's signal once every source has answered", async () => {
    const { fetch, answer } = heldFetch();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    lookupBrokerKey(SOURCES, { fetch, signal: controller.signal });
    await answer('regby.org', A);
    await answer('nostr.box', A);
    expect(remove).not.toHaveBeenCalled();
    await answer('npub.cx', A);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('checkBrokerSources', () => {
  const guardian = (npub: string, label = 'regby Guardian'): BrokerSource => ({ kind: 'profile', label, npub, relays: ['wss://profiles.regby.test'] });
  const npubA = npubEncode(A);

  it('takes sources each run by a different party', () => {
    expect(() => checkBrokerSources(REGBY_BROKER_SOURCES, 2)).not.toThrow();
    expect(() => checkBrokerSources([nip05('regby@regby.org'), guardian(npubA)], 2)).not.toThrow();
  });

  it.each([
    ['a quorum below 1', [nip05('regby@regby.org'), nip05('regby@nostr.box')], 0],
    ['a fractional quorum', [nip05('regby@regby.org'), nip05('regby@nostr.box')], 1.5],
    ['fewer sources than the quorum', [nip05('regby@regby.org')], 2],
    ['two names on one domain', [nip05('regby@regby.org'), nip05('other@REGBY.org')], 2],
    ['a bare domain and a name on it', [nip05('regby.org'), nip05('regby@regby.org')], 2],
    ['one profile twice', [guardian(npubA, 'one'), guardian(npubA, 'two')], 2],
    ['a shared label', [nip05('regby@regby.org'), { ...nip05('regby@nostr.box'), label: 'regby@regby.org' }], 2],
    ['an address that is not NIP-05', [nip05('regby@regby.org'), nip05('not an address')], 2],
    ['a profile that is not an npub', [nip05('regby@regby.org'), guardian(A)], 2],
    ['a profile with no relays', [nip05('regby@regby.org'), { ...guardian(npubA), relays: [] }], 2],
    ['a kind it cannot ask', [nip05('regby@regby.org'), { kind: 'dns', label: 'dns', address: 'regby.org' } as unknown as BrokerSource], 2],
  ] as const)('refuses %s', (_case, sources, quorum) => {
    expect(() => checkBrokerSources(sources, quorum)).toThrow(TypeError);
  });
});

describe('resolveBrokerKey', () => {
  it('settles on two agreeing names without waiting for the third', async () => {
    const fetch = nostrJson({ 'regby@regby.org': A, 'regby@nostr.box': A });
    const sources = [nip05('regby@regby.org'), nip05('regby@nostr.box'), nip05('regby@hangs.test')];
    const hanging = hangingFetch();
    const routed = vi.fn<FetchLike>((url, init) => (url.includes('hangs.test') ? hanging(url, init) : fetch(url, init)));
    expect(await resolveBrokerKey(sources, { fetch: routed })).toEqual({
      status: 'resolved',
      pubkey: A,
      by: ['regby@regby.org', 'regby@nostr.box'],
      against: [],
      unanswered: [],
      answers: [
        { label: 'regby@regby.org', answer: { status: 'named', pubkey: A } },
        { label: 'regby@nostr.box', answer: { status: 'named', pubkey: A } },
        { label: 'regby@hangs.test', answer: { status: 'pending' } },
      ],
    });
    // Settled, the lookup stops asking.
    expect(hanging.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  });

  it('settles on a mismatch or a failure', async () => {
    const sources = [nip05('regby@regby.org'), nip05('regby@nostr.box')];
    expect(await resolveBrokerKey(sources, { fetch: nostrJson({ 'regby@regby.org': A, 'regby@nostr.box': B }) })).toEqual({
      status: 'mismatch',
      sources: ['regby@regby.org', 'regby@nostr.box'],
      answers: [
        { label: 'regby@regby.org', answer: { status: 'named', pubkey: A } },
        { label: 'regby@nostr.box', answer: { status: 'named', pubkey: B } },
      ],
    });
    expect(await resolveBrokerKey(sources, { fetch: nostrJson({ 'regby@regby.org': A }) })).toEqual({
      status: 'failed',
      answers: [
        { label: 'regby@regby.org', answer: { status: 'named', pubkey: A } },
        { label: 'regby@nostr.box', answer: { status: 'failed' } },
      ],
    });
  });

  it('rejects, never throws, for sources it would not tally', async () => {
    const verdict = resolveBrokerKey([nip05('regby@regby.org')]);
    await expect(verdict).rejects.toThrow(TypeError);
  });

  it('rejects as aborted with the caller', async () => {
    const controller = new AbortController();
    const verdict = resolveBrokerKey([nip05('regby@regby.org'), nip05('regby@nostr.box')], {
      fetch: hangingFetch(),
      signal: controller.signal,
    });
    controller.abort();
    await expect(verdict).rejects.toSatisfy((err) => err instanceof RegbyError && err.reason === 'aborted');
  });
});

describe('the reference broker sources', () => {
  it.each([
    ['production', REGBY_BROKER_SOURCES],
    ['staging', REGBY_STAGING_BROKER_SOURCES],
  ])('give %s three parties, one of them a guardian profile', (_env, sources) => {
    expect(() => checkBrokerSources(sources, DEFAULT_BROKER_QUORUM)).not.toThrow();
    expect(sources).toHaveLength(3);
    expect(sources.filter((source) => source.kind === 'profile')).toHaveLength(1);
  });
});
