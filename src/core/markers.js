// Triggers work by asking the model to write a short marker such as [[do:lights_on]] at the
// moment an event happens. This filter watches the streamed text, removes the markers before
// anything is shown, and reports each one the instant it is complete.

export const MARKER_OPEN = '[[do:';
export const MARKER_CLOSE = ']]';
const SLUG_CHARS = /^[A-Za-z0-9_]*$/;
const MAX_SLUG = 40;

export const markerFor = (slug) => `${MARKER_OPEN}${slug}${MARKER_CLOSE}`;

/** Could `text` still grow into a complete marker? Used to decide what to hold back. */
function couldBecomeMarker(text) {
  if (text.length <= MARKER_OPEN.length) return MARKER_OPEN.startsWith(text);
  if (!text.startsWith(MARKER_OPEN)) return false;
  const rest = text.slice(MARKER_OPEN.length);
  const close = rest.indexOf(']');
  const slug = close === -1 ? rest : rest.slice(0, close);
  if (slug.length > MAX_SLUG || !SLUG_CHARS.test(slug)) return false;
  if (close === -1) return true;
  const tail = rest.slice(close);
  return slug.length > 0 && (tail === ']' || tail === ']]');
}

export class MarkerFilter {
  /**
   * @param {object} options
   * @param {(slug: string) => void} options.onMarker called once per complete marker
   */
  constructor({ onMarker } = {}) {
    this.onMarker = onMarker ?? (() => {});
    this.held = '';
  }

  /**
   * Feed streamed text in. Returns the part that is safe to show.
   * @param {string} chunk
   * @returns {string}
   */
  push(chunk) {
    const text = this.held + chunk;
    this.held = '';
    let visible = '';
    let i = 0;

    while (i < text.length) {
      const start = text.indexOf('[', i);
      if (start === -1) {
        visible += text.slice(i);
        break;
      }
      visible += text.slice(i, start);

      const rest = text.slice(start);
      const end = rest.indexOf(MARKER_CLOSE);
      const candidate = end === -1 ? null : rest.slice(0, end + MARKER_CLOSE.length);

      if (candidate && couldBecomeMarker(candidate)) {
        this.onMarker(candidate.slice(MARKER_OPEN.length, -MARKER_CLOSE.length).toLowerCase());
        i = start + candidate.length;
        continue;
      }
      if (couldBecomeMarker(rest)) {
        // Incomplete marker at the end of what we have. Wait for more text.
        this.held = rest;
        break;
      }
      visible += '[';
      i = start + 1;
    }
    return visible;
  }

  /** Call when the stream ends. Returns any held text that never became a marker. */
  flush() {
    const rest = this.held;
    this.held = '';
    return rest;
  }
}

/** Remove every marker from finished text. Returns the clean text and the slugs found, in order. */
export function stripMarkers(text) {
  const slugs = [];
  const filter = new MarkerFilter({ onMarker: (slug) => slugs.push(slug) });
  const clean = filter.push(text) + filter.flush();
  return { text: clean, slugs };
}
