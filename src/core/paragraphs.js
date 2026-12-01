// Helpers for the writing tool, which asks a model for the next paragraph and nothing more.

const MAX_PARAGRAPH = 1600;

/**
 * Split raw continuation text into how it joins the document and the paragraph itself.
 *
 * @param {string} raw text streamed so far
 * @returns {{lead: ''|' '|'\n\n', body: string, done: boolean}}
 *   lead: what the model put before the paragraph (nothing, a space, or a paragraph break)
 *   body: the paragraph text so far
 *   done: true once the paragraph has clearly ended, so the stream can be stopped
 */
export function splitContinuation(raw) {
  const leading = raw.match(/^\s*/)[0];
  const lead = leading.includes('\n') ? '\n\n' : leading ? ' ' : '';
  const rest = raw.slice(leading.length);

  const lineEnd = rest.search(/\r?\n/);
  if (lineEnd !== -1) return { lead, body: rest.slice(0, lineEnd).trimEnd(), done: true };

  if (rest.length > MAX_PARAGRAPH) {
    // Runaway paragraph. Cut at the last sentence end we can find.
    const window = rest.slice(0, MAX_PARAGRAPH);
    const lastStop = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '));
    return { lead, body: lastStop > 200 ? window.slice(0, lastStop + 1) : window, done: true };
  }
  return { lead, body: rest, done: false };
}

/**
 * Work out the text to insert so the chosen paragraph joins the document cleanly.
 * @param {string} before document text up to the cursor
 * @param {{lead: string, body: string}} option
 * @param {{forceNewParagraph?: boolean}} [settings] chat models always return a fresh paragraph
 */
export function joinText(before, option, { forceNewParagraph = false } = {}) {
  if (!option.body) return '';
  if (!before || /\n\s*$/.test(before)) return option.body;
  if (forceNewParagraph || option.lead === '\n\n') return '\n\n' + option.body;
  if (/\s$/.test(before)) return option.body;
  // No whitespace on either side: the model was either finishing a word or forgot the space.
  if (option.lead === ' ') return ' ' + option.body;
  return /[.!?:;,"”’)\]]$/.test(before) ? ' ' + option.body : option.body;
}

/** Count words the way a writer expects: runs of non-space characters. */
export function wordCount(text) {
  const words = text.trim().match(/\S+/g);
  return words ? words.length : 0;
}

/** How much of the document is sent to the model as context, counted in characters from the end. */
export const CONTEXT_CHARS = 12000;

/** The tail of the document that is sent as context. Cuts at a line start when it can. */
export function contextWindow(before) {
  if (before.length <= CONTEXT_CHARS) return before;
  const tail = before.slice(-CONTEXT_CHARS);
  const lineStart = tail.indexOf('\n');
  return lineStart !== -1 && lineStart < 2000 ? tail.slice(lineStart + 1) : tail;
}

/**
 * Chat models expect instructions rather than a raw text to continue. These messages ask
 * a chat model for the next paragraph and nothing else.
 */
export function continuationMessages(before) {
  const text = contextWindow(before).trim();
  return [
    {
      role: 'system',
      content:
        'You are a writing partner. You are given a text in progress. Reply with the single paragraph that should come next, matching its voice, tense and point of view. Reply with that paragraph only: no title, no notes, no quotation marks around it.',
    },
    { role: 'user', content: text || 'The page is empty. Write an opening paragraph for a short story.' },
  ];
}
