// Small shared helpers. No DOM access in this file so it runs in Node too.

/** Random id that works in browsers and Node. */
export function uid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/** FNV-1a hash of a string, returned as an unsigned 32-bit integer. */
export function hashString(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Deterministic random number generator (mulberry32). Returns a function giving floats in [0, 1). */
export function seededRandom(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Wait for a number of milliseconds. Rejects with an AbortError if the signal fires first. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError() {
  const error = new Error('The request was stopped.');
  error.name = 'AbortError';
  return error;
}

export const isAbort = (error) => error?.name === 'AbortError';

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Turn free text into a short identifier made of a-z, 0-9 and underscores. */
export function slugify(text, maxLength = 32) {
  const slug = String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength)
    .replace(/_+$/g, '');
  return slug || 'trigger';
}

/** Shorten text to a maximum length, ending with an ellipsis when cut. */
export function truncate(text, maxLength) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= maxLength ? clean : clean.slice(0, maxLength - 1).trimEnd() + '…';
}

/** Run an async worker over items with a fixed number running at once. */
export async function runPool(items, limit, worker, signal) {
  let index = 0;
  const size = clamp(Math.floor(limit) || 1, 1, 16);
  async function lane() {
    while (index < items.length && !signal?.aborted) {
      const current = index++;
      await worker(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, lane));
}

/**
 * Escape a value for a CSV cell. Text that a spreadsheet would treat as a formula gets a
 * leading apostrophe, so a model's reply can never run as one when the file is opened.
 */
export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
