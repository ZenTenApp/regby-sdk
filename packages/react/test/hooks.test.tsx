import { createRegbyClient, generateLocalSigner, type FollowUp, type RegbyClient } from '@regby/sdk/client';
import { createFakeBroker, createMemoryNetwork, type FakeBroker, type MemoryNetwork } from '@regby/sdk/testing';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RegbyProvider, useCountdown, useFollowUps, useRequest, useRedeem, useSendFollowUp } from '../src/index';

const TEXT = 'defito://base/0x075e&amount=EURC:1.00';

let network: MemoryNetwork;
let broker: FakeBroker;
let clients: RegbyClient[];

function client(): RegbyClient {
  const created = createRegbyClient({
    signer: generateLocalSigner(),
    broker: { pubkey: broker.pubkey },
    relays: network.relays,
    clientName: 'regby-react-test',
    pool: network.pool(),
    timeouts: { requestMs: 2_000, challengeWaitMs: 50 },
  });
  clients.push(created);
  return created;
}

const wrapperFor =
  (regby: RegbyClient | null) =>
  ({ children }: { children: ReactNode }) => (
    <StrictMode>
      <RegbyProvider client={regby}>{children}</RegbyProvider>
    </StrictMode>
  );

beforeEach(async () => {
  network = createMemoryNetwork();
  broker = createFakeBroker({ network });
  await broker.start();
  clients = [];
});

afterEach(() => {
  cleanup();
  for (const c of clients) c.close();
  broker.stop();
  vi.useRealTimers();
});

describe('useRequest and useRedeem', () => {
  it('request, redeem, and the merchant screen follows the code to redeemed', async () => {
    const merchant = client();
    const customer = client();
    const request = renderHook(() => useRequest(), { wrapper: wrapperFor(merchant) });
    const redeem = renderHook(() => useRedeem(), { wrapper: wrapperFor(customer) });

    await act(() => request.result.current.request(TEXT));
    expect(request.result.current.status).toBe('success');
    const code = request.result.current.snapshot?.code ?? '';
    expect(code).toMatch(/^\d{8}$/);
    expect(request.result.current.snapshot?.phase).toBe('live');

    await act(() => redeem.result.current.redeem(code));
    expect(redeem.result.current.redeemed).toMatchObject({ content: TEXT, from: merchant.pubkey });

    await waitFor(() => expect(request.result.current.snapshot?.phase).toBe('redeemed'));
    expect(request.result.current.snapshot?.customer).toBe(customer.pubkey);
  });

  it('keeps failures in state, never throws', async () => {
    const redeem = renderHook(() => useRedeem(), { wrapper: wrapperFor(client()) });
    let result: unknown;
    await act(async () => {
      result = await redeem.result.current.redeem('2026-09-21');
    });
    expect(result).toBeNull();
    expect(redeem.result.current).toMatchObject({ status: 'error', error: { reason: 'invalid-code' } });

    act(() => redeem.result.current.reset());
    expect(redeem.result.current).toMatchObject({ status: 'idle', error: null });
  });

  it('reports a signed-out provider', async () => {
    const request = renderHook(() => useRequest(), { wrapper: wrapperFor(null) });
    await act(() => request.result.current.request(TEXT));
    expect(request.result.current.error?.reason).toBe('closed');
  });

  it('stops the session on a new request and on unmount', async () => {
    const request = renderHook(() => useRequest(), { wrapper: wrapperFor(client()) });
    await act(() => request.result.current.request(TEXT));
    const first = request.result.current.session;
    await act(() => request.result.current.request('second'));
    const second = request.result.current.session;
    expect(second).not.toBe(first);

    request.unmount();
    // A stopped session hears nothing more: redeem both and they stay live.
    const customer = client();
    for (const session of [first, second]) {
      const code = session?.getSnapshot().code ?? '';
      await customer.redeem(code);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(first?.getSnapshot().phase).toBe('live');
    expect(second?.getSnapshot().phase).toBe('live');
  });

  it('needs a provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderHook(() => useRequest())).toThrow(/RegbyProvider/);
  });
});

describe('follow-ups', () => {
  it('delivers event 6 from the customer to the merchant', async () => {
    const merchant = client();
    const customer = client();
    const received: FollowUp[] = [];
    renderHook(() => useFollowUps((followUp) => received.push(followUp)), { wrapper: wrapperFor(merchant) });
    const send = renderHook(() => useSendFollowUp(), { wrapper: wrapperFor(customer) });

    const session = await merchant.request(TEXT);
    const redeemed = await customer.redeem(session.getSnapshot().code);
    let sent = false;
    await act(async () => {
      sent = await send.result.current.send(redeemed, 'paid');
    });
    expect(sent).toBe(true);
    await waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({ code: redeemed.code, message: { content: 'paid', pubkey: customer.pubkey } });
    session.stop();
  });
});

describe('useCountdown', () => {
  it('ticks down whole seconds, on the second, and stops at 0', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const expiresAt = Date.now() + 2_500;
    const { result } = renderHook(() => useCountdown(expiresAt));
    expect(result.current).toBe(3);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(result.current).toBe(0);
  });

  it('is null without an expiry', () => {
    expect(renderHook(() => useCountdown(null)).result.current).toBeNull();
  });
});
