// Blind comparison logic. Several contenders answer the same message, the replies are shown
// in a shuffled order under neutral letters, and the person's pick is recorded as a vote.

import { uid } from './util.js';

const LETTERS = 'ABCDEFGH';
export const MAX_CONTENDERS = LETTERS.length;
export const letterFor = (index) => LETTERS[index] ?? '?';

/** Fisher-Yates shuffle that leaves the input untouched. Pass a seeded rng for repeatable tests. */
export function shuffled(items, rng = Math.random) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Start a round: every contender replies to `prompt`, shown in a fresh random order. */
export function createRound(contenderIds, prompt, rng = Math.random) {
  return {
    id: uid(),
    prompt,
    order: shuffled(contenderIds, rng),
    replies: {},
    errors: {},
    winner: null,
  };
}

/** Record the pick for a round by the letter shown on screen. Returns the winning contender id. */
export function pickByLetter(round, letter) {
  const index = LETTERS.indexOf(letter);
  const id = round.order[index];
  if (!id) throw new Error(`No reply is labeled ${letter} in this round.`);
  round.winner = id;
  return id;
}

/**
 * Wilson score interval for a win rate. More honest than a bare percentage when
 * only a handful of rounds have been played.
 * @returns {{low: number, high: number}} bounds between 0 and 1
 */
export function wilson(wins, total, z = 1.96) {
  if (!total) return { low: 0, high: 1 };
  const p = wins / total;
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator;
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

/**
 * Tally decided rounds into a scoreboard, best first.
 * A round counts for a contender only if that contender took part in it.
 */
export function standings(contenders, rounds) {
  const rows = contenders.map((contender) => {
    const played = rounds.filter((round) => round.winner && round.order.includes(contender.id));
    const wins = played.filter((round) => round.winner === contender.id).length;
    const { low, high } = wilson(wins, played.length);
    return {
      id: contender.id,
      name: contender.name,
      wins,
      rounds: played.length,
      rate: played.length ? wins / played.length : 0,
      low,
      high,
    };
  });
  return rows.sort((a, b) => b.wins - a.wins || b.rate - a.rate || a.name.localeCompare(b.name));
}

/** The shared conversation so far: each decided round adds the prompt and the winning reply. */
export function transcript(rounds) {
  const messages = [];
  for (const round of rounds) {
    if (!round.winner) continue;
    messages.push({ role: 'user', content: round.prompt });
    messages.push({ role: 'assistant', content: round.replies[round.winner] ?? '' });
  }
  return messages;
}
