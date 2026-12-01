// Parser for server-sent events, the format OpenAI-compatible servers use for streaming.

/**
 * Incremental parser. Feed it text chunks in any size; it returns the payload of every
 * complete event seen so far. Handles LF and CRLF line endings and multi-line data.
 */
export class SSEParser {
  constructor() {
    this.buffer = '';
  }

  /** @param {string} chunk @returns {string[]} data payloads of completed events */
  push(chunk) {
    this.buffer += chunk;
    // A lone carriage return at the end may be half of a CRLF pair, so leave it for the next chunk.
    let text = this.buffer;
    let carry = '';
    if (text.endsWith('\r')) {
      carry = '\r';
      text = text.slice(0, -1);
    }
    text = text.replace(/\r\n?/g, '\n');

    const events = [];
    let boundary;
    while ((boundary = text.indexOf('\n\n')) !== -1) {
      const block = text.slice(0, boundary);
      text = text.slice(boundary + 2);
      const data = parseBlock(block);
      if (data !== null) events.push(data);
    }
    this.buffer = text + carry;
    return events;
  }

  /** Call when the stream ends to collect an event that was not followed by a blank line. */
  flush() {
    const rest = this.buffer.replace(/\r\n?/g, '\n').trim();
    this.buffer = '';
    if (!rest) return [];
    const data = parseBlock(rest);
    return data === null ? [] : [data];
  }
}

function parseBlock(block) {
  const lines = [];
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('data:')) {
      lines.push(line.slice(5).replace(/^ /, ''));
    }
  }
  return lines.length ? lines.join('\n') : null;
}

/**
 * Read a fetch Response as a stream of event payloads.
 * @param {Response} response
 * @returns {AsyncGenerator<string>}
 */
export async function* readEvents(response) {
  const parser = new SSEParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const data of parser.push(decoder.decode(value, { stream: true }))) yield data;
    }
    for (const data of parser.push(decoder.decode())) yield data;
    for (const data of parser.flush()) yield data;
  } finally {
    reader.releaseLock?.();
  }
}
