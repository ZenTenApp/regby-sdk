import { RegbyError, toRegbyError, type RegbyClient } from '@regby/sdk/client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useRegbyClient } from './context';

export type RequestStatus = 'idle' | 'pending' | 'success' | 'error';

export type RequestState<T> =
  | { readonly status: 'idle' | 'pending'; readonly data: null; readonly error: null }
  | { readonly status: 'success'; readonly data: T; readonly error: null }
  | { readonly status: 'error'; readonly data: null; readonly error: RegbyError };

const IDLE = { status: 'idle', data: null, error: null } as const;
const PENDING = { status: 'pending', data: null, error: null } as const;

interface Attempt<T> {
  controller: AbortController;
  held: { value: T } | null;
}

export interface Action<A extends unknown[], T> {
  state: RequestState<T>;
  /** Resolves with the result, or null on a failure (then in `state`) or when replaced. Never rejects. */
  run: (...args: A) => Promise<T | null>;
  reset: () => void;
}

/**
 * One request at a time against the provider's client. A new run, a reset,
 * a client change or an unmount aborts the last attempt and disposes its
 * result, so a code session is never left listening behind the screen.
 * `perform` and `dispose` must be stable: module functions, not closures.
 */
export function useAction<A extends unknown[], T>(
  perform: (client: RegbyClient, signal: AbortSignal, ...args: A) => Promise<T>,
  dispose: (value: T) => void,
): Action<A, T> {
  const client = useRegbyClient();
  const [state, setState] = useState<RequestState<T>>(IDLE);
  const current = useRef<Attempt<T> | null>(null);

  const drop = useCallback(() => {
    const last = current.current;
    current.current = null;
    if (last === null) return;
    last.controller.abort();
    if (last.held !== null) dispose(last.held.value);
  }, [dispose]);

  // A new client is a new identity: what the last one held is not this one's.
  useEffect(() => {
    setState(IDLE);
    return drop;
  }, [client, drop]);

  const run = useCallback(
    async (...args: A): Promise<T | null> => {
      drop();
      const attempt: Attempt<T> = { controller: new AbortController(), held: null };
      current.current = attempt;
      if (client === null) {
        setState({ status: 'error', data: null, error: new RegbyError('closed', { message: 'No signed-in ReGBY client' }) });
        return null;
      }
      setState(PENDING);
      try {
        const value = await perform(client, attempt.controller.signal, ...args);
        if (current.current !== attempt) {
          dispose(value);
          return null;
        }
        attempt.held = { value };
        setState({ status: 'success', data: value, error: null });
        return value;
      } catch (err) {
        if (current.current === attempt) setState({ status: 'error', data: null, error: toRegbyError(err) });
        return null;
      }
    },
    [client, perform, dispose, drop],
  );

  const reset = useCallback(() => {
    drop();
    setState(IDLE);
  }, [drop]);

  return { state, run, reset };
}
