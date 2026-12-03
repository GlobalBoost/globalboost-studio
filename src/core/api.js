// Client for model servers. Two dialects are spoken:
//
//   1. The OpenAI-compatible HTTP API, offered by most local runners (Ollama, llama.cpp,
//      LM Studio, vLLM, KoboldCpp and others) and by hosted services.
//   2. Ollama's own API, used when a connection is marked kind: 'ollama'. It adds what the
//      first dialect cannot do on Ollama: a context length per request and token
//      probabilities. It is also used to list and download models.
//
// The studio only ever contacts the addresses listed under Connections, plus its own
// local server when that is running.

import { DEMO_MODELS, demoChatTurn, demoCompletionText, demoStream } from './demo-model.js';
import { normalizeTokens } from './logprobs.js';
import { readJsonLines } from './ndjson.js';
import { createPullProgress, ollamaChatBody, ollamaRoot, readInstalledModels, readOllamaChunk } from './ollama.js';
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
export const usesOllamaApi = (connection) => connection?.kind === 'ollama' && !isDemo(connection);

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

/** Does this address point at the same machine the browser runs on, or its own network? */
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
  if (body.tools && /\btools?\b/.test(text)) {
    const { tools: _tools, ...rest } = body;
    return rest;
  }
  if (body.logprobs && text.includes('logprobs')) {
    const { logprobs: _a, top_logprobs: _b, ...rest } = body;
    return rest;
  }
  if ('temperature' in body && text.includes('temperature')) {
    const { temperature: _t, ...rest } = body;
    return rest;
  }
  if ('top_p' in body && text.includes('top_p')) {
    const { top_p: _p, ...rest } = body;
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

const messageOf = (error) => (typeof error === 'string' ? error : (error?.message ?? ''));

/** Combine a caller's stop signal with a time limit. */
function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Gather tool calls that arrive in pieces over a stream. OpenAI-style servers send the
 * name once and the arguments as fragments of JSON text, keyed by position.
 */
export function createToolCallCollector() {
  const calls = [];
  return {
    add(parts) {
      (parts ?? []).forEach((part, k) => {
        let index = Number.isInteger(part.index) ? part.index : k;
        // A server that sends whole calls one at a time, without positions, must not have them merged.
        if (!Number.isInteger(part.index) && part.id && calls[index]?.id && calls[index].id !== part.id) index = calls.length;
        const call = (calls[index] ??= { id: '', name: '', arguments: '' });
        if (part.id) call.id = part.id;
        if (part.function?.name && !call.name) call.name = part.function.name;
        const args = part.function?.arguments;
        if (typeof args === 'string') call.arguments += args;
        else if (args && typeof args === 'object') call.arguments = JSON.stringify(args);
      });
    },
    list() {
      return calls.filter((call) => call?.name).map((call, i) => ({ id: call.id || `call_${i}`, name: call.name, arguments: call.arguments || '{}' }));
    },
  };
}

/**
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl] replace fetch, mainly for tests
 * @param {number} [options.demoDelayMs] typing speed of the demo model
 */
export function createApi({ fetchImpl, demoDelayMs = 28 } = {}) {
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  let server = null;

  /** Tell the client that the bundled local server is present, and what it offers. */
  function setServerInfo(info) {
    server = info?.token ? info : null;
  }

  const canRelay = () => Boolean(server?.proxy);

  /** What the local server can do for tools, or null when it is not running. */
  const serverTools = () => (server?.tools ? { ...server.tools, workspace: server.workspace ?? '' } : null);

  /**
   * Work out where a request goes.
   * @param {boolean} root address the server root instead of its /v1 path (Ollama's own API)
   */
  function endpoint(connection, path, root = false) {
    const base = root ? ollamaRoot(normalizeBaseUrl(connection.baseUrl)) : normalizeBaseUrl(connection.baseUrl);
    if (!base) throw new ApiError('This connection has no address yet.', { hint: 'Open Connections and enter where your model server runs.' });
    if (connection.viaProxy && canRelay()) {
      return { url: '/proxy' + path, headers: { 'x-studio-target': base, 'x-studio-token': server.token } };
    }
    return { url: base + path, headers: {} };
  }

  async function send(connection, path, { method = 'GET', body, signal, root = false } = {}) {
    const { url, headers } = endpoint(connection, path, root);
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

  /**
   * POST with one safety net: if the server rejects an optional setting, drop that setting
   * and try again. The names of dropped settings are added to `dropped`.
   */
  async function post(connection, path, body, signal, { root = false, dropped = [] } = {}) {
    let attempt = body;
    for (let tries = 0; ; tries++) {
      try {
        return await send(connection, path, { method: 'POST', body: attempt, signal, root });
      } catch (error) {
        const corrected = tries < 4 && error instanceof ApiError && error.status === 400 ? adjustRejectedBody(attempt, error.detail) : null;
        if (!corrected) throw error;
        dropped.push(...Object.keys(attempt).filter((key) => !(key in corrected)));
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

  async function demoChat(request, { signal, onDelta }) {
    const turn = demoChatTurn(request);
    const result = await demoStream(turn.text, {
      signal,
      withTokens: Boolean(request.logprobs),
      delayMs: demoDelayMs,
      onDelta: (delta) => onDelta?.({ text: delta.text, reasoning: '', tokens: delta.tokens ?? [] }),
    });
    return { text: result.text, reasoning: '', tokens: result.tokens, toolCalls: turn.toolCalls, finishReason: turn.toolCalls.length ? 'tool_calls' : 'stop', usage: null, dropped: [] };
  }

  async function openAiChat(connection, request, { signal, onDelta }) {
    const dropped = [];
    const body = dropUnset({
      model: request.model,
      messages: request.messages,
      stream: true,
      temperature: request.temperature,
      top_p: request.topP,
      max_tokens: request.maxTokens,
      stop: request.stop,
      tools: request.tools?.length ? request.tools : undefined,
      logprobs: request.logprobs ? true : undefined,
      top_logprobs: request.logprobs ? 5 : undefined,
    });
    const response = await post(connection, '/chat/completions', body, signal, { dropped });
    const total = { text: '', reasoning: '', tokens: [], finishReason: null, usage: null };
    const calls = createToolCallCollector();

    const take = (json) => {
      if (json.usage && Number.isFinite(json.usage.completion_tokens)) total.usage = { promptTokens: json.usage.prompt_tokens ?? null, completionTokens: json.usage.completion_tokens };
      const choice = json.choices?.[0];
      if (!choice) return;
      const part = choice.delta ?? choice.message ?? {};
      const delta = {
        text: readText(part.content),
        reasoning: readText(part.reasoning_content ?? part.reasoning),
        tokens: normalizeTokens(choice.logprobs),
      };
      calls.add(part.tool_calls);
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
      take(json);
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
        take(json);
      }
    }
    return { ...total, tokens: total.tokens.length ? total.tokens : null, toolCalls: calls.list(), dropped };
  }

  async function ollamaChat(connection, request, { signal, onDelta }) {
    const dropped = [];
    const response = await post(connection, '/api/chat', ollamaChatBody(request), signal, { root: true, dropped });
    const total = { text: '', reasoning: '', tokens: [], finishReason: null, usage: null };
    const toolCalls = [];
    for await (const json of readJsonLines(response)) {
      if (json.error) throw new ApiError(`${connection.name || 'The server'} answered with an error: ${messageOf(json.error)}`, { detail: messageOf(json.error) });
      const chunk = readOllamaChunk(json);
      const tokens = normalizeTokens(chunk.logprobs);
      total.text += chunk.text;
      total.reasoning += chunk.reasoning;
      total.tokens.push(...tokens);
      for (const call of chunk.toolCalls) toolCalls.push({ id: `call_${toolCalls.length}`, ...call });
      if (chunk.finishReason) total.finishReason = chunk.finishReason;
      if (chunk.usage) total.usage = chunk.usage;
      if (chunk.text || chunk.reasoning || tokens.length) onDelta?.({ text: chunk.text, reasoning: chunk.reasoning, tokens });
    }
    return { ...total, tokens: total.tokens.length ? total.tokens : null, toolCalls, dropped };
  }

  /**
   * Send a chat request and receive the reply as it is written.
   *
   * @param {object} connection
   * @param {object} request
   * @param {string} request.model
   * @param {object[]} request.messages OpenAI-shaped, including tool calls and tool results
   * @param {number} [request.temperature]
   * @param {number} [request.topP]
   * @param {number} [request.maxTokens]
   * @param {number} [request.contextLength] sent to the server only through Ollama's own API
   * @param {boolean} [request.logprobs] ask for token probabilities
   * @param {object[]} [request.tools] tool definitions the model may call
   * @param {{signal?: AbortSignal, onDelta?: (delta: {text: string, reasoning: string, tokens: object[]}) => void}} [options]
   * @returns {Promise<{text: string, reasoning: string, tokens: object[]|null, toolCalls: {id: string, name: string, arguments: string}[], finishReason: string|null, usage: {promptTokens: number|null, completionTokens: number}|null, dropped: string[]}>}
   *   `dropped` names any optional settings the server refused, such as "tools" or "logprobs".
   */
  async function chatStream(connection, request, options = {}) {
    if (isDemo(connection)) return demoChat(request, options);
    if (usesOllamaApi(connection)) return ollamaChat(connection, request, options);
    return openAiChat(connection, request, options);
  }

  /** Send a chat request and wait for the whole reply. Used for short answers such as surveys. */
  async function chatOnce(connection, request, { signal } = {}) {
    if (isDemo(connection)) {
      const turn = demoChatTurn(request);
      const result = await demoStream(turn.text, { signal, withTokens: Boolean(request.logprobs), delayMs: 0 });
      // A short pause so a demo survey visibly fills in rather than finishing in one frame.
      if (demoDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, demoDelayMs));
      return { text: turn.text, reasoning: '', tokens: result.tokens, toolCalls: turn.toolCalls, finishReason: 'stop', usage: null, dropped: [] };
    }
    return chatStream(connection, request, { signal });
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

  // ----- Ollama: version, installed models, downloads -----

  const ollama = {
    /** The Ollama version behind a connection, or null if it is not Ollama. */
    async version(connection, { signal } = {}) {
      if (isDemo(connection)) return null;
      try {
        const response = await send(connection, '/api/version', { signal: withTimeout(signal, 2500), root: true });
        const json = await response.json();
        return typeof json?.version === 'string' ? json.version : null;
      } catch (error) {
        if (isAbort(error) && signal?.aborted) throw error;
        return null;
      }
    },

    /** Installed models with their sizes. */
    async installed(connection, { signal } = {}) {
      const response = await send(connection, '/api/tags', { signal, root: true });
      return readInstalledModels(await response.json());
    },

    /**
     * Download a model. Resolves when Ollama reports success.
     * @param {(progress: {status: string, total: number, completed: number, fraction: number, done: boolean}) => void} [options.onProgress]
     */
    async pull(connection, name, { signal, onProgress } = {}) {
      const response = await send(connection, '/api/pull', { method: 'POST', body: { model: name, name, stream: true }, signal, root: true });
      const progress = createPullProgress();
      let state = null;
      for await (const line of readJsonLines(response)) {
        if (line.error) throw new ApiError(`The download of ${name} failed: ${messageOf(line.error)}`, { detail: messageOf(line.error) });
        state = progress.update(line);
        onProgress?.(state);
      }
      if (!state?.done) throw new ApiError(`The download of ${name} stopped before it finished.`, { hint: 'Check your internet connection and free disk space, then try again. Ollama resumes where it left off.' });
      return state;
    },
  };

  /**
   * Look for a model server at an address. Tries a direct call first, then the relay.
   * @returns {Promise<{baseUrl: string, models: string[], viaProxy: boolean, ollamaVersion: string|null}|null>}
   */
  async function probe(baseUrl, { signal } = {}) {
    for (const viaProxy of canRelay() ? [false, true] : [false]) {
      const connection = { name: baseUrl, baseUrl, apiKey: '', viaProxy };
      try {
        const models = await listModels(connection, { signal: withTimeout(signal, 1800) });
        return { baseUrl: normalizeBaseUrl(baseUrl), models, viaProxy, ollamaVersion: await ollama.version(connection, { signal }) };
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    return null;
  }

  // ----- tools carried out by the local server -----

  async function callServer(path, body, signal) {
    if (!server) throw new ApiError('Tools need the local studio server.', { hint: 'Start the studio with "node server.mjs" and open the address it prints.' });
    let response;
    try {
      response = await doFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-studio-token': server.token }, body: JSON.stringify(body), signal });
    } catch (error) {
      if (isAbort(error)) throw error;
      throw new ApiError('Could not reach the local studio server.', { detail: error.message, hint: 'Check that the terminal window running "node server.mjs" is still open.' });
    }
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.error) throw new ApiError(messageOf(json.error) || `The local server answered with error ${response.status}.`, { status: response.status });
    return json;
  }

  const tools = {
    /** @param {{engine?: 'duckduckgo'|'searxng', searxngUrl?: string, count?: number}} [options] */
    search: (query, options = {}, signal) => callServer('/tools/search', { query, ...options }, signal),
    listFiles: (path = '', signal) => callServer('/tools/files', { op: 'list', path }, signal),
    readFile: (path, signal) => callServer('/tools/files', { op: 'read', path }, signal),
    writeFile: (path, content, signal) => callServer('/tools/files', { op: 'write', path, content }, signal),
    runCommand: (command, signal) => callServer('/tools/shell', { command }, signal),
  };

  return { setServerInfo, canRelay, serverTools, listModels, chatStream, chatOnce, completionStream, ollama, probe, tools };
}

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
