import { npubToHex } from '../protocol/npub';
import { parseNip05 } from './nip05';
import type { BrokerSource } from './types';

/** Who answers for `source`: a NIP-05 domain's web server, or a profile's key; null for a malformed source. */
function party(source: BrokerSource): string | null {
  switch (source.kind) {
    case 'nip05': {
      const parsed = parseNip05(source.address);
      return parsed === null ? null : `nip05:${parsed.domain}`;
    }
    case 'profile': {
      const author = npubToHex(source.npub);
      return author === null || source.relays.length === 0 ? null : `profile:${author}`;
    }
    default:
      // Plain JS callers can pass any kind; one the lookup cannot ask must not count.
      return null;
  }
}

/**
 * Throws a `TypeError` unless `sources` can elect a key with `quorum`: each
 * well formed, labelled once, and each run by a different party. Two names on
 * one domain are one web server, so counting both would let that one server
 * reach a quorum of 2 alone.
 */
export function checkBrokerSources(sources: readonly BrokerSource[], quorum: number): void {
  if (!Number.isInteger(quorum) || quorum < 1) throw new TypeError('quorum must be a whole number of at least 1');
  if (sources.length < quorum) throw new TypeError(`${sources.length} broker sources cannot reach a quorum of ${quorum}`);
  const labels = new Set<string>();
  const parties = new Set<string>();
  for (const source of sources) {
    const runBy = party(source);
    if (runBy === null) {
      throw new TypeError(
        source.kind === 'profile'
          ? `${source.label}: a profile source needs an npub and at least one relay`
          : `${source.label}: not a NIP-05 address`,
      );
    }
    if (labels.has(source.label)) throw new TypeError(`${source.label}: two broker sources share this label`);
    if (parties.has(runBy)) throw new TypeError(`${source.label}: another broker source is run by the same party`);
    labels.add(source.label);
    parties.add(runBy);
  }
}
