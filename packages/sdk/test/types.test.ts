import type { SimplePool } from 'nostr-tools/pool';
import { describe, expectTypeOf, it } from 'vitest';

import type { FetchLike, ProfilePool } from '../src/broker-key/types';
import type { RegbyPool, Redeemed } from '../src/client/types';
import type { RegbySigner } from '../src/types';
import type { LocalSigner } from '../src/signers/local';

describe('types', () => {
  it("accepts nostr-tools' SimplePool as a shared pool", () => {
    expectTypeOf<SimplePool>().toExtend<RegbyPool>();
  });

  it("reads profiles through nostr-tools' SimplePool and the platform's fetch", () => {
    expectTypeOf<SimplePool>().toExtend<ProfilePool>();
    expectTypeOf<typeof fetch>().toExtend<FetchLike>();
  });

  it('keeps Redeemed unforgeable by shape alone', () => {
    expectTypeOf<{ code: string; content: string; from: string }>().not.toExtend<Redeemed>();
  });

  it('makes a local signer a full signer', () => {
    expectTypeOf<LocalSigner>().toExtend<RegbySigner>();
  });
});
