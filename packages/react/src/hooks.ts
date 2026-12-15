import {
  toRegbyError,
  type FollowUp,
  type FollowUpOptions,
  type CodeSession,
  type CodeSnapshot,
  type RegbyClient,
  type RegbyError,
  type Redeemed,
} from '@regby/sdk/client';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

import { useRegbyClient } from './context';
import { useAction, type RequestStatus } from './request';

const requestWith = (client: RegbyClient, signal: AbortSignal, text = ''): Promise<CodeSession> =>
  client.request(text, { signal });
const redeemWith = (client: RegbyClient, signal: AbortSignal, input: string | number): Promise<Redeemed> =>
  client.redeem(input, { signal });
const sendWith = (client: RegbyClient, signal: AbortSignal, redeemed: Redeemed, content: string): Promise<true> =>
  client.sendFollowUp(redeemed, content, { signal }).then(() => true as const);
const stopSession = (session: CodeSession): void => session.stop();
const keep = (): void => undefined;
const noSubscription = (): (() => void) => () => undefined;

export interface UseRequestResult {
  status: RequestStatus;
  error: RegbyError | null;
  session: CodeSession | null;
  /** The code's live state: phase, code, expiry, who redeemed it. */
  snapshot: CodeSnapshot | null;
  /** Request a code, with an optional text, stopping the last session. Resolves with the session, or null on failure. */
  request: (text?: string) => Promise<CodeSession | null>;
  /** Stop the session and go back to idle. */
  reset: () => void;
}

/** The merchant side: request a code and watch it. The session stops on unmount. */
export function useRequest(): UseRequestResult {
  const { state, run, reset } = useAction(requestWith, stopSession);
  const snapshot = useCodeSession(state.data);
  return { status: state.status, error: state.error, session: state.data, snapshot, request: run, reset };
}

/** A code session's snapshot, re-rendering on every notice and on expiry. */
export function useCodeSession(session: CodeSession | null): CodeSnapshot | null {
  const subscribe = useCallback(
    (listener: () => void) => (session === null ? noSubscription() : session.subscribe(listener)),
    [session],
  );
  const getSnapshot = useCallback(() => session?.getSnapshot() ?? null, [session]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface UseRedeemResult {
  status: RequestStatus;
  error: RegbyError | null;
  redeemed: Redeemed | null;
  /** Redeem a typed or pasted code. Resolves with the result, or null on failure. */
  redeem: (input: string | number) => Promise<Redeemed | null>;
  reset: () => void;
}

/** The customer side: redeem a code. A pending redeem is aborted on unmount. */
export function useRedeem(): UseRedeemResult {
  const { state, run, reset } = useAction(redeemWith, keep);
  return { status: state.status, error: state.error, redeemed: state.data, redeem: run, reset };
}

export interface UseSendFollowUpResult {
  status: RequestStatus;
  error: RegbyError | null;
  /** Send event 6 to the redeem's merchant. Resolves true once a relay took it. */
  send: (redeemed: Redeemed, content: string) => Promise<boolean>;
  reset: () => void;
}

/** The customer's direct follow-up to the merchant after a redeem (event 6). */
export function useSendFollowUp(): UseSendFollowUpResult {
  const { state, run, reset } = useAction(sendWith, keep);
  const send = useCallback(
    async (redeemed: Redeemed, content: string): Promise<boolean> => (await run(redeemed, content)) ?? false,
    [run],
  );
  return { status: state.status, error: state.error, send, reset };
}

export type UseFollowUpsOptions = FollowUpOptions;

/**
 * The merchant's inbox for follow-ups (event 6) while mounted. `match` says
 * whether the sender is the customer who redeemed that code; null is a stranger.
 */
export function useFollowUps(listener: (followUp: FollowUp) => void, options: UseFollowUpsOptions = {}): void {
  const client = useRegbyClient();
  const latest = useRef({ listener, onError: options.onError });
  // Declared first, so it runs before the subscription below on every commit.
  useEffect(() => {
    latest.current = { listener, onError: options.onError };
  });
  const { since } = options;
  useEffect(() => {
    if (client === null) return undefined;
    try {
      return client.listenFollowUps((followUp) => latest.current.listener(followUp), {
        ...(since === undefined ? {} : { since }),
        onError: (error) => latest.current.onError?.(error),
      });
    } catch (err) {
      // A client closed before the provider moved on: report it, never throw from an effect.
      latest.current.onError?.(toRegbyError(err));
      return undefined;
    }
  }, [client, since]);
}

/**
 * Whole seconds until `expiresAt` (local epoch ms), down to 0; null for none.
 * Re-renders once a second, on the second.
 */
export function useCountdown(expiresAt: number | null, clock: () => number = Date.now): number | null {
  const getSnapshot = useCallback(
    () => (expiresAt === null ? null : Math.max(0, Math.ceil((expiresAt - clock()) / 1000))),
    [expiresAt, clock],
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      if (expiresAt === null) return noSubscription();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const schedule = (): void => {
        const left = expiresAt - clock();
        if (left <= 0) return;
        timer = setTimeout(() => {
          notify();
          schedule();
        }, left % 1000 || 1000);
      };
      schedule();
      return () => clearTimeout(timer);
    },
    [expiresAt, clock],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
