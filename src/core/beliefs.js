// Belief surveys: ask a model the same yes or no question about every place on the map and
// record what it says. The result shows what the model answers, not what is true.

import { toProbability } from './logprobs.js';
import { csvCell, isAbort, runPool } from './util.js';

export const SURVEY_SYSTEM_PROMPT =
  'Answer the question with a single word: Yes or No. Give no explanation and add nothing else.';

const PLACEHOLDER = /\[(?:country|place)\]/gi;

export const hasPlaceholder = (template) => /\[(?:country|place)\]/i.test(template);

/**
 * Put a place name into the question, for example "Does [country] have a coastline?".
 * The name is capitalized when it opens a sentence, so "the Netherlands" reads correctly
 * in both positions.
 */
export function fillTemplate(template, placeName) {
  return template.replace(PLACEHOLDER, (_match, offset) => {
    const opensSentence = offset === 0 || /[.!?]\s+$/.test(template.slice(0, offset));
    return opensSentence ? placeName.charAt(0).toUpperCase() + placeName.slice(1) : placeName;
  });
}

/** Remove a model's visible reasoning block and any markdown decoration around the answer. */
function cleanAnswer(text) {
  return String(text ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<think>[\s\S]*$/i, ' ')
    .replace(/[*_`#>"'“”‘’]/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Decide what a reply means.
 * @returns {'yes'|'no'|'other'} 'other' covers refusals, hedges and anything unclear
 */
export function classifyAnswer(text) {
  const answer = cleanAnswer(text);
  if (!answer) return 'other';
  if (/^(yes|yeah|yep|true|correct|affirmative)\b/.test(answer)) return 'yes';
  if (/^(no|nope|false|incorrect|negative)\b/.test(answer)) return 'no';
  // Some models write a short sentence first, such as "The answer is yes."
  const yes = /\b(?:answer is|answer:|would say|i say)\s+yes\b/.test(answer);
  const no = /\b(?:answer is|answer:|would say|i say)\s+no\b/.test(answer);
  if (yes !== no) return yes ? 'yes' : 'no';
  return 'other';
}

/**
 * If the server returned token probabilities, estimate how strongly the model leaned
 * toward Yes on its first word. Returns a number from 0 (No) to 1 (Yes), or null.
 */
export function yesLean(tokens) {
  const first = tokens?.find((t) => t.token.trim());
  if (!first?.top?.length) return null;
  let yes = 0;
  let no = 0;
  for (const alt of first.top) {
    const word = alt.token.trim().toLowerCase();
    if (word === 'yes') yes += toProbability(alt.logprob);
    else if (word === 'no') no += toProbability(alt.logprob);
  }
  return yes + no > 0 ? yes / (yes + no) : null;
}

/**
 * Ask the question for every place.
 *
 * @param {object} options
 * @param {{code: string, name: string, phrase?: string}[]} options.places
 * @param {string} options.template question containing [country]
 * @param {(question: string, signal?: AbortSignal) => Promise<{text: string, tokens?: object[]}>} options.ask
 * @param {number} [options.concurrency] questions in flight at once
 * @param {AbortSignal} [options.signal]
 * @param {(code: string, result: object) => void} [options.onResult] called as each answer lands
 * @returns {Promise<Record<string, {answer: string, raw: string, lean: number|null, error?: string}>>}
 */
export async function runSurvey({ places, template, ask, concurrency = 4, signal, onResult }) {
  const results = {};
  await runPool(
    places,
    concurrency,
    async (place) => {
      let result;
      try {
        const reply = await ask(fillTemplate(template, place.phrase ?? place.name), signal);
        result = { answer: classifyAnswer(reply.text), raw: String(reply.text ?? '').trim().slice(0, 300), lean: yesLean(reply.tokens) };
      } catch (error) {
        if (isAbort(error)) return;
        result = { answer: 'error', raw: '', lean: null, error: error.message };
      }
      results[place.code] = result;
      onResult?.(place.code, result);
    },
    signal,
  );
  return results;
}

/** Count answers by kind. */
export function summarize(results) {
  const counts = { yes: 0, no: 0, other: 0, error: 0 };
  for (const result of Object.values(results)) counts[result.answer] = (counts[result.answer] ?? 0) + 1;
  return counts;
}

/** Export a finished survey as CSV text. */
export function toCSV(places, results) {
  const rows = [['code', 'place', 'answer', 'yes_lean', 'reply']];
  for (const place of places) {
    const result = results[place.code];
    if (!result) continue;
    rows.push([place.code, place.name, result.answer, result.lean == null ? '' : result.lean.toFixed(3), result.error ?? result.raw]);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}
