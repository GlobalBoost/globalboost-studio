// Helpers for Ollama's own API (the /api/... addresses), which offers things its
// OpenAI-compatible side does not: setting the context length per request, token
// probabilities, listing installed models with their sizes, and downloading models.
//
// Inside the studio, messages are always kept in the OpenAI shape. The functions here
// translate to and from Ollama's shape at the edge.

/** The server root for a connection address, without the /v1 suffix. */
export function ollamaRoot(baseUrl) {
  return String(baseUrl ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '');
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Convert studio (OpenAI-shaped) messages into the shape /api/chat expects. */
export function toOllamaMessages(messages) {
  return messages.map((message) => {
    if (message.role === 'tool') {
      return { role: 'tool', content: String(message.content ?? ''), tool_name: message.name };
    }
    const out = { role: message.role, content: String(message.content ?? '') };
    if (message.tool_calls?.length) {
      out.tool_calls = message.tool_calls.map((call) => ({
        function: { name: call.function?.name, arguments: parseArguments(call.function?.arguments) },
      }));
    }
    return out;
  });
}

/** Build the request body for /api/chat from a studio chat request. */
export function ollamaChatBody(request) {
  const options = {};
  if (Number.isFinite(request.temperature)) options.temperature = request.temperature;
  if (Number.isFinite(request.topP)) options.top_p = request.topP;
  if (Number.isFinite(request.contextLength)) options.num_ctx = request.contextLength;
  if (Number.isFinite(request.maxTokens)) options.num_predict = request.maxTokens;
  if (request.stop?.length) options.stop = request.stop;

  const body = { model: request.model, messages: toOllamaMessages(request.messages), stream: true };
  if (Object.keys(options).length) body.options = options;
  if (request.tools?.length) body.tools = request.tools;
  if (request.logprobs) {
    body.logprobs = true;
    body.top_logprobs = 5;
  }
  return body;
}

/**
 * Read one streamed line from /api/chat.
 * @returns {{text: string, reasoning: string, logprobs: object|null, toolCalls: {name: string, arguments: string}[], done: boolean, finishReason: string|null, usage: object|null}}
 */
export function readOllamaChunk(json) {
  const message = json.message ?? {};
  const toolCalls = (message.tool_calls ?? [])
    .filter((call) => call?.function?.name)
    .map((call) => ({
      name: call.function.name,
      arguments: typeof call.function.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function.arguments ?? {}),
    }));
  return {
    text: typeof message.content === 'string' ? message.content : '',
    reasoning: typeof message.thinking === 'string' ? message.thinking : '',
    logprobs: Array.isArray(json.logprobs) && json.logprobs.length ? { content: json.logprobs } : null,
    toolCalls,
    done: Boolean(json.done),
    finishReason: json.done ? (json.done_reason ?? 'stop') : null,
    usage: json.done && Number.isFinite(json.eval_count) ? { promptTokens: json.prompt_eval_count ?? null, completionTokens: json.eval_count } : null,
  };
}

/** Tidy the model list from /api/tags. */
export function readInstalledModels(json) {
  return (json?.models ?? [])
    .map((model) => ({
      name: model.name ?? model.model,
      bytes: Number.isFinite(model.size) ? model.size : null,
      parameters: model.details?.parameter_size ?? '',
      quantization: model.details?.quantization_level ?? '',
    }))
    .filter((model) => model.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Track a download. Ollama reports each layer separately, so the overall figure is the
 * sum across the layers seen so far.
 */
export function createPullProgress() {
  const layers = new Map();
  let status = 'starting';
  let shown = 0;
  return {
    /** Feed one streamed line. Returns the overall state. */
    update(line) {
      if (typeof line.status === 'string') status = line.status;
      if (line.digest && Number.isFinite(line.total)) {
        layers.set(line.digest, { total: line.total, completed: Math.min(line.completed ?? 0, line.total) });
      }
      let total = 0;
      let completed = 0;
      for (const layer of layers.values()) {
        total += layer.total;
        completed += layer.completed;
      }
      // New layers appear as the download goes on, which would make a plain ratio jump
      // backwards. The fraction shown only ever grows, and reaches 1 on success.
      const done = status === 'success';
      shown = done ? 1 : Math.min(0.99, Math.max(shown, total ? completed / total : 0));
      return { status, total, completed, fraction: shown, done };
    },
  };
}

/** Is `name` among the installed models? "llama3.2" matches "llama3.2:latest". */
export function isInstalled(name, installed) {
  const wanted = name.includes(':') ? name : `${name}:latest`;
  return installed.some((model) => model.name === name || model.name === wanted);
}

/** Show a byte count the way download pages do. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3));
  const value = bytes / 1000 ** power;
  return `${value >= 100 || power === 0 ? Math.round(value) : value.toFixed(1)} ${units[power]}`;
}
