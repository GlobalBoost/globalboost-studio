// Token confidence helpers. Some servers return, for every token they write, how likely that
// token was and which other tokens were close runners-up. These functions turn the raw
// numbers into something a person can read.

/** Convert a log probability into a probability between 0 and 1. */
export const toProbability = (logprob) => (Number.isFinite(logprob) ? Math.min(1, Math.exp(logprob)) : 0);

/**
 * Normalize token data from a chat or completion response chunk into one shape.
 * @returns {{token: string, logprob: number, top: {token: string, logprob: number}[]}[]}
 */
export function normalizeTokens(logprobs) {
  if (!logprobs) return [];
  // Chat format: { content: [{ token, logprob, top_logprobs: [{ token, logprob }] }] }
  if (Array.isArray(logprobs.content)) {
    return logprobs.content.map((entry) => ({
      token: String(entry.token ?? ''),
      logprob: Number(entry.logprob),
      top: (entry.top_logprobs ?? []).map((alt) => ({ token: String(alt.token ?? ''), logprob: Number(alt.logprob) })),
    }));
  }
  // Legacy completion format: { tokens: [], token_logprobs: [], top_logprobs: [{ token: logprob }] }
  if (Array.isArray(logprobs.tokens)) {
    return logprobs.tokens.map((token, i) => ({
      token: String(token),
      logprob: Number(logprobs.token_logprobs?.[i]),
      top: Object.entries(logprobs.top_logprobs?.[i] ?? {})
        .map(([alt, logprob]) => ({ token: alt, logprob: Number(logprob) }))
        .sort((a, b) => b.logprob - a.logprob),
    }));
  }
  return [];
}

/** Bucket a probability into five bands, 0 for a near coin flip up to 4 for near certain. */
export function confidenceBand(probability) {
  if (probability >= 0.9) return 4;
  if (probability >= 0.7) return 3;
  if (probability >= 0.45) return 2;
  if (probability >= 0.2) return 1;
  return 0;
}

/**
 * Entropy in bits over the listed alternatives. Because servers only return the top few
 * tokens, this is a lower bound on the true figure. Zero means the model saw one option.
 */
export function entropyBits(top) {
  const probabilities = top.map((alt) => toProbability(alt.logprob)).filter((p) => p > 0);
  const total = probabilities.reduce((sum, p) => sum + p, 0);
  if (!total) return 0;
  return Math.max(0, -probabilities.reduce((sum, p) => sum + (p / total) * Math.log2(p / total), 0));
}

/** Average probability across a list of tokens, or null if there are none. */
export function meanProbability(tokens) {
  if (!tokens?.length) return null;
  return tokens.reduce((sum, t) => sum + toProbability(t.logprob), 0) / tokens.length;
}
