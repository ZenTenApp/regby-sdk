import type { BrokerKey, BrokerSource, FetchLike } from '@regby/sdk/broker-key';
import type { IncidentReporter } from '@regby/sdk/guardian';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useBrokerKey, useBrokerKeyReports } from '../src/index';

const A = 'aa'.repeat(32);
const B = 'bb'.repeat(32);

const nip05 = (address: string): BrokerSource => ({ kind: 'nip05', label: address, address });
const SOURCES: readonly BrokerSource[] = [nip05('regby@regby.org'), nip05('regby@nostr.box')];

type Answer = Awaited<ReturnType<FetchLike>>;
const listing = (pubkey: string): Answer => ({ ok: true, json: () => Promise.resolve({ names: { regby: pubkey } }) });

/** A fetch answering each domain from `listed`, as its nostr.json would. */
const nostrJson = (listed: Readonly<Record<string, string>>): FetchLike =>
  vi.fn<FetchLike>((url) => {
    const pubkey = listed[new URL(url).hostname];
    return Promise.resolve(pubkey === undefined ? { ok: false, json: () => Promise.resolve({}) } : listing(pubkey));
  });

const hanging = () => vi.fn<FetchLike>(() => new Promise<Answer>(() => undefined));

/** Lets a held answer run through the lookup and the re-render. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

afterEach(cleanup);

describe('useBrokerKey', () => {
  it('resolves once both names list the same key', async () => {
    const fetch = nostrJson({ 'regby.org': A, 'nostr.box': A });
    const { result } = renderHook(() => useBrokerKey(SOURCES, { fetch }));
    expect(result.current).toEqual({ status: 'resolving' });
    await waitFor(() =>
      expect(result.current).toEqual({
        status: 'resolved',
        pubkey: A,
        by: ['regby@regby.org', 'regby@nostr.box'],
        against: [],
        unanswered: [],
        answers: [
          { label: 'regby@regby.org', answer: { status: 'named', pubkey: A } },
          { label: 'regby@nostr.box', answer: { status: 'named', pubkey: A } },
        ],
      }),
    );
  });

  it('blocks when the names list different keys', async () => {
    const fetch = nostrJson({ 'regby.org': A, 'nostr.box': B });
    const { result } = renderHook(() => useBrokerKey(SOURCES, { fetch }));
    await waitFor(() =>
      expect(result.current).toEqual({
        status: 'mismatch',
        sources: ['regby@regby.org', 'regby@nostr.box'],
        answers: [
          { label: 'regby@regby.org', answer: { status: 'named', pubkey: A } },
          { label: 'regby@nostr.box', answer: { status: 'named', pubkey: B } },
        ],
      }),
    );
  });

  it('fails when a name is not listed', async () => {
    const fetch = nostrJson({ 'regby.org': A });
    const { result } = renderHook(() => useBrokerKey(SOURCES, { fetch }));
    await waitFor(() =>
      expect(result.current).toEqual({
        status: 'failed',
        answers: [
          { label: 'regby@regby.org', answer: { status: 'named', pubkey: A } },
          { label: 'regby@nostr.box', answer: { status: 'failed' } },
        ],
      }),
    );
  });

  it('asks once per mount, however often it renders', () => {
    const fetch = hanging();
    const { rerender } = renderHook(() => useBrokerKey(SOURCES, { fetch }));
    rerender();
    rerender();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://regby.org/.well-known/nostr.json?name=regby',
      'https://nostr.box/.well-known/nostr.json?name=regby',
    ]);
  });

  it('keeps only the answers to the live lookup under StrictMode', async () => {
    const held: ((answer: Answer) => void)[] = [];
    const fetch = vi.fn<FetchLike>(() => new Promise<Answer>((resolve) => held.push(resolve)));
    const { result } = renderHook(() => useBrokerKey(SOURCES, { fetch }), { wrapper: StrictMode });
    expect(held).toHaveLength(4);
    const [staleOne, staleTwo, liveOne, liveTwo] = held;
    liveOne?.(listing(A));
    liveTwo?.(listing(A));
    await settle();
    // The stopped first lookup answering another key must not turn this into a mismatch.
    staleOne?.(listing(B));
    staleTwo?.(listing(B));
    await settle();
    expect(result.current).toMatchObject({ status: 'resolved', pubkey: A });
  });

  it('never shows one set of sources the verdict on another', async () => {
    const fetch = nostrJson({ 'regby.org': A, 'nostr.box': A });
    const rendered: string[] = [];
    const { result, rerender } = renderHook(
      ({ sources }) => {
        const verdict = useBrokerKey(sources, { fetch });
        rendered.push(verdict.status);
        return verdict;
      },
      { initialProps: { sources: SOURCES } },
    );
    await waitFor(() => expect(result.current.status).toBe('resolved'));
    rendered.length = 0;
    rerender({ sources: [nip05('regby-staging@regby.org'), nip05('regby-staging@nostr.box')] });
    // Every render before the new lookup answers, the first included.
    expect(new Set(rendered)).toEqual(new Set(['resolving']));
  });

  it('stops the lookup on unmount', () => {
    const fetch = hanging();
    const { unmount } = renderHook(() => useBrokerKey(SOURCES, { fetch }));
    unmount();
    expect(fetch.mock.calls.map(([, init]) => init.signal?.aborted)).toEqual([true, true]);
  });
});

describe('useBrokerKeyReports', () => {
  const FAILED: BrokerKey = { status: 'failed', answers: [] };
  const MISMATCH: BrokerKey = { status: 'mismatch', sources: ['regby@regby.org', 'regby@nostr.box'], answers: [] };
  interface Props {
    reporter: IncidentReporter | null;
    verdict: BrokerKey;
  }

  it('hands each verdict to the reporter, one reached before the reporter included', () => {
    const report = vi.fn<IncidentReporter['report']>();
    const reporter = { report };
    const initialProps: Props = { reporter: null, verdict: FAILED };
    const { rerender } = renderHook(({ reporter, verdict }: Props) => useBrokerKeyReports(reporter, verdict), { initialProps });
    expect(report).not.toHaveBeenCalled();

    rerender({ reporter, verdict: FAILED });
    rerender({ reporter, verdict: FAILED });
    expect(report.mock.calls).toEqual([[{ kind: 'broker-key', verdict: FAILED }]]);

    rerender({ reporter, verdict: MISMATCH });
    expect(report).toHaveBeenLastCalledWith({ kind: 'broker-key', verdict: MISMATCH });
  });
});
