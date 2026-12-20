import { afterEach, describe, expect, it, vi } from 'vitest';

import { readProfileAbout } from '../src/broker-key/profile';

const pool = vi.hoisted(() => ({
  maxWaitForConnection: 3_000,
  querySync: vi.fn(() => Promise.resolve([])),
  destroy: vi.fn(),
}));
// A function, not an arrow: the code under test calls it with `new`.
const SimplePool = vi.hoisted(() =>
  vi.fn(function SimplePool() {
    return pool;
  }),
);

vi.mock('nostr-tools/pool', () => ({ SimplePool }));

const NPUB = 'npub1jttzggaszvtnky6mdkh89934ss9230xkddrzzkz0tw8yd5ksuryq2pvu3x';

afterEach(() => {
  vi.clearAllMocks();
});

describe('readProfileAbout with a pool of its own', () => {
  it('caps connecting below maxWait, so one slow relay cannot outlast the deadline, and closes the pool', async () => {
    expect(await readProfileAbout(NPUB, ['wss://profiles.regby.test'], { maxWait: 4_000 })).toBeNull();
    expect(pool.maxWaitForConnection).toBe(2_000);
    expect(pool.destroy).toHaveBeenCalledOnce();
  });

  it('closes the pool as soon as the caller leaves', () => {
    pool.querySync.mockReturnValueOnce(new Promise(() => undefined));
    const controller = new AbortController();
    void readProfileAbout(NPUB, ['wss://profiles.regby.test'], { maxWait: 4_000, signal: controller.signal });
    expect(pool.destroy).not.toHaveBeenCalled();
    controller.abort();
    expect(pool.destroy).toHaveBeenCalledOnce();
  });

  it('never closes a pool the app passed in', async () => {
    const own = { querySync: vi.fn(() => Promise.resolve([])) };
    expect(await readProfileAbout(NPUB, ['wss://profiles.regby.test'], { maxWait: 4_000, pool: own })).toBeNull();
    expect(SimplePool).not.toHaveBeenCalled();
  });
});
