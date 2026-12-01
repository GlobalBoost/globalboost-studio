// Client for model servers that speak the OpenAI-compatible HTTP API. That covers most
// local runners (Ollama, llama.cpp, LM Studio, vLLM, KoboldCpp and others) as well as hosted
// services. The studio only ever contacts the addresses listed under Connections.

import { DEMO_MODELS, demoChatText, demoCompletionText, demoStream } from './demo-model.js';
import { normalizeTokens } from './logprobs.js';
import { readEvents } from './sse.js';
import { isAbort } from './util.js';

export class ApiError extends Error {
  /**
   * @param {string} message what went wrong, in plain words
   * @param {{status?: number, detail?: string, hint?: string}} [info]
   */
  constructor(message, { status, detail, hint } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.hint = hint;
  }
}

export const isDemo = (connection) => /^demo:/i.test(connection?.baseUrl ?? '');

/** Tidy an address typed by a person: trim it and drop a pasted endpoint path. */
export function normalizeBaseUrl(url) {
  return String(url ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(chat\/completions|completions|models)$/i, '')
    .replace(/\/+$/, '');
}

/** Well-known local and hosted servers, offered as starting points when adding a connection. */
export const PRESETS = [
  { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', local: true },
  { name: 'llama.cpp server', baseUrl: 'http://localhost:8080/v1', local: true },
  { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', local: true },
  { name: 'vLLM', baseUrl: 'http://localhost:8000/v1', local: true },
  { name: 'KoboldCpp', baseUrl: 'http://localhost:5001/v1', local: true },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', local: false },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', local: false },
  { name: 'Other address', baseUrl: '', local: true },
];

/** Does this address point at the same machine the browser runs on? */
export function isLocalAddress(url) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '::1' ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

/**
 * Some servers reject options that others accept. Given the rejected request and the
 * server's complaint, return a corrected request to try again, or null if none applies.
 */
export function adjustRejectedBody(body, complaint) {
  const text = String(complaint ?? '').toLowerCase();
  if ('max_tokens' in body && text.includes('max_completion_tokens')) {
    const { max_tokens: limit, ...rest } = body;
    return { ...rest, max_completion_tokens: limit };
  }
  if (body.logprobs && text.includes('logprobs')) {
    const { logprobs: _a, top_logprobs: _b, ...rest } = body;
    return rest;
  }
  if ('temperature' in body && text.includes('temperature')) {
    const { temperature: _t, ...rest } = body;
    return rest;
  }
  return null;
}

const readText = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('')
      : '';

const dropUnset = (object) =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== ''));

/**
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl] replace fetch, mainly for tests
 * @param {number} [options.demoDelayMs] typing speed of the demo model
 */
export function createApi({ fetchImpl, demoDelayMs = 28 } = {}) {
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  let server = null;

  /** Tell the client that the bundled local server is present and can relay requests. */
  function setServerInfo(info) {
    server = info?.proxy && info.token ? info : null;
  }

  const canRelay = () => Boolean(server);

  function endpoint(connection, path) {
    const base = normalizeBaseUrl(connection.baseUrl);
    if (!base) throw new ApiError('This connection has no address yet.', { hint: 'Open Connections and enter where your model server runs.' });
    if (connection.viaProxy && server) {
      return { url: '/proxy' + path, headers: { 'x-studio-target': base, 'x-studio-token': server.token } };
    }
    return { url: base + path, headers: {} };
  }

  async function send(connection, path, { method = 'GET', body, signal } = {}) {
    const { url, headers } = endpoint(connection, path);
    if (body) headers['Content-Type'] = 'application/json';
    if (connection.apiKey) headers.Authorization = `Bearer ${connection.apiKey}`;

    let response;
    try {
      response = await doFetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal });
    } catch (error) {
      if (isAbort(error)) throw error;
      throw new ApiError(`Could not reach ${connection.name || 'the server'}.`, {
        detail: error.message,
        hint: 'Check that the model server is running and the address is right. If both are fine, the server may be refusing requests from a browser. See the README section on connection trouble.',
      });
    }
    if (!response.ok) throw await errorFrom(response, connection);
    return response;
  }

  async function post(connection, path, body, signal) {
    let attempt = body;
    for (let tries = 0; ; tries++) {
      try {
        return await send(connection, path, { method: 'POST', body: attempt, signal });
      } catch (error) {
        const corrected = tries < 3 && error instanceof ApiError && error.status === 400 ? adjustRejectedBody(attempt, error.detail) : null;
        if (!corrected) throw error;
        attempt = corrected;
      }
    }
  }

  /** List the models a connection offers. */
  async function listModels(connection, { signal } = {}) {
    if (isDemo(connection)) return DEMO_MODELS.slice();
    const response = await send(connection, '/models', { signal });
    const json = await response.json().catch(() => ({}));
    const list = Array.isArray(json) ? json : (json.data ?? json.models ?? []);
    return list
      .map((entry) => (typeof entry === 'string' ? entry : (entry?.id ?? entry?.name)))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }

  function chatBody(request, stream) {
    return dropUnset({
      model: request.model,
      messages: request.messages,
      stream,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      stop: request.stop,
      logprobs: request.logprobs ? true : undefined,
      top_logprobs: request.logprobs ? 5 : undefined,
    });
  }

  /**
   * Send a chat request and receive the reply as it is written.
   *
   * @param {object} connection
   * @param {{model: string, messages: object[], temperature?: number, maxTokens?: number, logprobs?: boolean, stop?: string[]}} request
   * @param {{signal?: AbortSignal, onDelta?: (delta: {text: string, reasoning: string, tokens: object[]}) => void}} [options]
   * @returns {Promise<{text: string, reasoning: string, tokens: object[]|null, finishReason: string|null}>}
   */
  async function chatStream(connection, request, { signal, onDelta } = {}) {
    if (isDemo(connection)) {
      const text = demoChatText(request);
      const result = await demoStream(text, {
        signal,
        withTokens: Boolean(request.logprobs),
        delayMs: demoDelayMs,
        onDelta: (delta) => onDelta?.({ text: delta.text, reasoning: '', tokens: delta.tokens ?? [] }),
      });
      return { text: result.text, reasoning: '', tokens: result.tokens, finishReason: 'stop' };
    }

    const response = await post(connection, '/chat/completions', chatBody(request, true), signal);
    const total = { text: '', reasoning: '', tokens: [], finishReason: null };

    const take = (choice) => {
      if (!choice) return;
      const part = choice.delta ?? choice.message ?? {};
      const delta = {
        text: readText(part.content),
        reasoning: readText(part.reasoning_content ?? part.reasoning),
        tokens: normalizeTokens(choice.logprobs),
      };
      total.text += delta.text;
      total.reasoning += delta.reasoning;
      total.tokens.push(...delta.tokens);
      if (choice.finish_reason) total.finishReason = choice.finish_reason;
      if (delta.text || delta.reasoning || delta.tokens.length) onDelta?.(delta);
    };

    if ((response.headers.get('content-type') ?? '').includes('application/json')) {
      // The server ignored the streaming request and answered in one piece.
      const json = await response.json();
      if (json.error) throw new ApiError(messageOf(json.error) || 'The server reported an error.');
      take(json.choices?.[0]);
    } else {
      for await (const data of readEvents(response)) {
        if (data === '[DONE]') break;
        let json;
        try {
          json = JSON.parse(data);
        } catch {
          continue;
        }
        if (json.error) throw new ApiError(messageOf(json.error) || 'The server reported an error.');
        take(json.choices?.[0]);
      }
    }
    return { ...total, tokens: total.tokens.length ? total.tokens : null };
  }

  /** Send a chat request and wait for the whole reply. Used for short answers such as surveys. */
  async function chatOnce(connection, request, { signal } = {}) {
    if (isDemo(connection)) {
      const text = demoChatText(request);
      const result = await demoStream(text, { signal, withTokens: Boolean(request.logprobs), delayMs: 0 });
      // A short pause so a demo survey visibly fills in rather than finishing in one frame.
      if (demoDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, demoDelayMs));
      return { text, reasoning: '', tokens: result.tokens, finishReason: 'stop' };
    }
    const response = await post(connection, '/chat/completions', chatBody(request, false), signal);
    const json = await response.json();
    if (json.error) throw new ApiError(messageOf(json.error) || 'The server reported an error.');
    const choice = json.choices?.[0] ?? {};
    const tokens = normalizeTokens(choice.logprobs);
    return {
      text: readText(choice.message?.content),
      reasoning: readText(choice.message?.reasoning_content ?? choice.message?.reasoning),
      tokens: tokens.length ? tokens : null,
      finishReason: choice.finish_reason ?? null,
    };
  }

  /**
   * Ask for a raw continuation of `prompt` and receive it as it is written.
   * @param {object} connection
   * @param {{model: string, prompt: string, temperature?: number, maxTokens?: number, stop?: string[], seed?: number}} request
   */
  async function completionStream(connection, request, { signal, onDelta } = {}) {
    if (isDemo(connection)) {
      const text = demoCompletionText(request);
      await demoStream(text, { signal, delayMs: demoDelayMs, onDelta: (delta) => onDelta?.({ text: delta.text }) });
      return { text, finishReason: 'stop' };
    }
    const body = dropUnset({
      model: request.model,
      prompt: request.prompt,
      stream: true,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      stop: request.stop,
      seed: request.seed,
    });
    const response = await post(connection, '/completions', body, signal);
    const total = { text: '', finishReason: null };
    const take = (choice) => {
      if (!choice) return;
      const text = typeof choice.text === 'string' ? choice.text : '';
      total.text += text;
      if (choice.finish_reason) total.finishReason = choice.finish_reason;
      if (text) onDelta?.({ text });
    };
    if ((response.headers.get('content-type') ?? '').includes('application/json')) {
      take((await response.json()).choices?.[0]);
    } else {
      for await (const data of readEvents(response)) {
        if (data === '[DONE]') break;
        try {
          take(JSON.parse(data).choices?.[0]);
        } catch {
          continue;
        }
      }
    }
    return total;
  }

  return { setServerInfo, canRelay, listModels, chatStream, chatOnce, completionStream };
}

const messageOf = (error) => (typeof error === 'string' ? error : (error?.message ?? ''));

async function errorFrom(response, connection) {
  const raw = await response.text().catch(() => '');
  let detail = raw.slice(0, 500);
  try {
    const json = JSON.parse(raw);
    detail = messageOf(json.error) || json.message || json.detail || detail;
  } catch {
    // Not JSON. Keep the raw text.
  }
  const name = connection.name || 'The server';
  const hints = {
    401: 'Check the API key for this connection.',
    403: 'The server refused the request. Check the API key, or whether the server allows requests from this page.',
    404: 'The address may be missing /v1 at the end, the model name may be wrong, or this server may not offer this feature.',
    429: 'The server is limiting how fast you can send requests. Wait a moment or lower the number of questions sent at once.',
  };
  const summary = detail ? `${name} answered with an error: ${String(detail).trim()}` : `${name} answered with error ${response.status}.`;
  return new ApiError(summary, { status: response.status, detail: String(detail), hint: hints[response.status] });
}
