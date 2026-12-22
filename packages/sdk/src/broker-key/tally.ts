import type { BrokerKey, LabelledAnswer } from './types';

/**
 * The verdict so far. A key is `resolved` once it has the quorum and no other
 * key, counting every source still out, could reach it too: so a `resolved`
 * key is final, and a tie is never broken by which source answered first.
 */
export function tallyBrokerKey(answers: readonly LabelledAnswer[], quorum: number): BrokerKey {
  const votes = new Map<string, string[]>();
  const unanswered: string[] = [];
  let pending = 0;
  for (const { label, answer } of answers) {
    if (answer.status === 'pending') pending += 1;
    if (answer.status === 'failed') unanswered.push(label);
    if (answer.status === 'named') votes.set(answer.pubkey, [...(votes.get(answer.pubkey) ?? []), label]);
  }
  const ranked = [...votes].sort(([, a], [, b]) => b.length - a.length);
  const [top, runnerUp] = ranked;
  const topVotes = top?.[1].length ?? 0;
  // A copy: the lookup puts later answers into its own array.
  const said = [...answers];
  if (top !== undefined && topVotes >= quorum && (runnerUp?.[1].length ?? 0) + pending < quorum) {
    const against = ranked.slice(1).flatMap(([, labels]) => labels);
    return { status: 'resolved', pubkey: top[0], by: top[1], against, unanswered, answers: said };
  }
  if (pending > 0 && topVotes + pending >= quorum) return { status: 'resolving' };
  if (votes.size > 1) return { status: 'mismatch', sources: ranked.flatMap(([, labels]) => labels), answers: said };
  return { status: 'failed', answers: said };
}
