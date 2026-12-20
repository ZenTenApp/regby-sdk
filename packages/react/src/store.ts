import { useCallback, useSyncExternalStore } from 'react';

/** A `subscribe`/`getSnapshot` store, as the SDK's `CodeSession` and broker key lookup are. */
export interface SnapshotStore<T> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): T;
}

export const noSubscription = (): (() => void) => () => undefined;

/** `store`'s snapshot, re-rendering on every change; `fallback`, a stable value, while there is no store. */
export function useStoreSnapshot<T, F>(store: SnapshotStore<T> | null, fallback: F): T | F {
  const subscribe = useCallback(
    (listener: () => void) => (store === null ? noSubscription() : store.subscribe(listener)),
    [store],
  );
  const getSnapshot = useCallback((): T | F => (store === null ? fallback : store.getSnapshot()), [store, fallback]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
