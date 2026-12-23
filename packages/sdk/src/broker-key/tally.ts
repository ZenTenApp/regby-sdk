import type { BrokerKey, LabelledAnswer } from './types';

/**
 * The verdict so far. A key is `resolved` once it has the quorum and no other
 * key, counting every source still out, could reach it too: so a `resolved`
 * key is final, and a tie is never broken by which source answered first.
 */
export function tallyBrokerKey(answers: readonly LabelledAnswer[], quorum: number): BrokerKey {
  // Each key named so far, as 64 lowercase hex, with the labels of the sources
  // that named it: { '44ec…' => ['regby@nostr.box', 'regby Guardian'] }.
  const votes = new Map<string, string[]>();
  // Labels of the sources that gave no usable key: down, past their deadline,
  // or an answer that could not be read.
  const unanswered: string[] = [];
  // How many sources have not answered yet, and could still vote.
  let pending = 0;
  // One pass over the sources, in the order they were given.
  for (const { label, answer } of answers) {
    // Still out: counts only as a vote that may yet come.
    if (answer.status === 'pending') pending += 1;
    // Gave nothing usable: no vote, but listed in a resolved verdict's `unanswered`.
    if (answer.status === 'failed') unanswered.push(label);
    // Named a key: this is where sources are compared. The Map matches keys by
    // exact string, so a source that names the same hex as an earlier one
    // joins its list (they agree), and any other key starts a list of its own.
    if (answer.status === 'named') votes.set(answer.pubkey, [...(votes.get(answer.pubkey) ?? []), label]);
  }
  // The keys as [key, labels] pairs, most votes first. The sort is stable, so
  // keys with as many votes keep the sources' order, which only affects how
  // they are listed, never which one wins.
  const ranked = [...votes].sort(([, a], [, b]) => b.length - a.length);
  // The key with the most votes, and the one after it, if any.
  const [top, runnerUp] = ranked;
  // How many sources named the top key; 0 when none named any.
  const topVotes = top?.[1].length ?? 0;
  // A copy: the lookup puts later answers into its own array.
  const said = [...answers];
  // Resolved: the top key has the quorum, and the next key could not reach it
  // even if every source still out named it. So this key is final.
  if (top !== undefined && topVotes >= quorum && (runnerUp?.[1].length ?? 0) + pending < quorum) {
    // Every source that named some other key: outvoted, worth a warning.
    const against = ranked.slice(1).flatMap(([, labels]) => labels);
    // The key to use, who named it, who named another, and who did not answer.
    return { status: 'resolved', pubkey: top[0], by: top[1], against, unanswered, answers: said };
  }
  // Not final yet: the sources still out could bring the top key to the
  // quorum, or a rival up to tie it: wait.
  if (pending > 0 && topVotes + pending >= quorum) return { status: 'resolving' };
  // No key can win: none can still reach the quorum, or two tie at it, and the
  // sources named different keys. They contradict each other, and picking one
  // would trust a possibly wrong source.
  if (votes.size > 1) return { status: 'mismatch', sources: ranked.flatMap(([, labels]) => labels), answers: said };
  // No key can reach the quorum, and at most one key was named: too few answers.
  return { status: 'failed', answers: said };
}
