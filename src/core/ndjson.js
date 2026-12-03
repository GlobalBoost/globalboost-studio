// Reader for newline-delimited JSON, the streaming format of Ollama's own API.

/** Incremental line splitter. Feed it text in any chunk size; it returns complete lines. */
export class LineParser {
  constructor() {
    this.buffer = '';
  }

  /** @param {string} chunk @returns {string[]} complete, non-empty lines */
  push(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop();
    return lines.map((line) => line.trim()).filter(Boolean);
  }

  /** Call when the stream ends to collect a final line that had no newline after it. */
  flush() {
    const rest = this.buffer.trim();
    this.buffer = '';
    return rest ? [rest] : [];
  }
}

/**
 * Read a fetch Response as a stream of parsed JSON objects, one per line.
 * Lines that are not valid JSON are skipped.
 * @param {Response} response
 * @returns {AsyncGenerator<object>}
 */
export async function* readJsonLines(response) {
  const parser = new LineParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  const parse = function* (lines) {
    for (const line of lines) {
      try {
        yield JSON.parse(line);
      } catch {
        // Not JSON. Skip it.
      }
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      yield* parse(parser.push(decoder.decode(value, { stream: true })));
    }
    yield* parse(parser.push(decoder.decode()));
    yield* parse(parser.flush());
  } finally {
    reader.releaseLock?.();
  }
}
