#!/usr/bin/env node
// A pretend model server. It speaks the OpenAI-compatible API and, like Ollama, a second
// API under /api (chat, installed models, downloads). It answers with the same canned text
// as the in-app demo model. Useful for trying the studio's network path without a real
// model, and used by the automated tests.
//
// Usage: node scripts/mock-backend.mjs [--port 8799] [--no-cors] [--no-completions] [--no-tools]

import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { DEMO_MODELS, demoChatTurn, demoCompletionText, demoTokenData, demoTokenize } from '../src/core/demo-model.js';
import { hashString } from '../src/core/util.js';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {{cors?: boolean, completions?: boolean, tools?: boolean, delayMs?: number, apiKey?: string}} [options]
 */
export function createMockBackend({ cors = true, completions = true, tools = true, delayMs = 15, apiKey = '' } = {}) {
  const seen = [];
  const installed = DEMO_MODELS.map((name, i) => ({ name: `${name}:latest`, size: (i + 1) * 1_900_000_000, details: { parameter_size: `${i + 3}B`, quantization_level: 'Q4_K_M' } }));
  const base = cors ? CORS : {};
  const json = (res, status, value) => {
    res.writeHead(status, { ...base, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, delayMs));

  async function stream(res, pieces, makeChunk) {
    res.writeHead(200, { ...base, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    for (let i = 0; i < pieces.length; i++) {
      if (res.destroyed) return;
      if (delayMs) await pause();
      res.write(`data: ${JSON.stringify(makeChunk(pieces[i], i, false))}\n\n`);
    }
    res.write(`data: ${JSON.stringify(makeChunk('', pieces.length, true))}\n\n`);
    res.end('data: [DONE]\n\n');
  }

  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://local').pathname;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, base);
      return res.end();
    }
    if (apiKey && req.headers.authorization !== `Bearer ${apiKey}`) {
      return json(res, 401, { error: { message: 'Incorrect API key provided.' } });
    }
    if (req.method === 'GET' && path === '/v1/models') {
      // Like Ollama, the list includes anything downloaded since the server started.
      const extra = installed.slice(DEMO_MODELS.length).map((model) => model.name);
      return json(res, 200, { object: 'list', data: [...DEMO_MODELS, ...extra].map((id) => ({ id, object: 'model' })) });
    }
    if (req.method === 'GET' && path === '/api/version') return json(res, 200, { version: '0.0.0-mock' });
    if (req.method === 'GET' && path === '/api/tags') return json(res, 200, { models: installed });

    let body;
    try {
      body = await readJson(req);
    } catch {
      return json(res, 400, { error: { message: 'The request body is not valid JSON.' } });
    }
    seen.push({ path, body });

    const ndjson = async (lines) => {
      res.writeHead(200, { ...base, 'Content-Type': 'application/x-ndjson' });
      for (const line of lines) {
        if (res.destroyed) return;
        if (delayMs) await pause();
        res.write(JSON.stringify(line) + '\n');
      }
      res.end();
    };

    if (req.method === 'POST' && path === '/api/pull') {
      const name = body.model ?? body.name ?? '';
      if (!name || /missing|nope/.test(name)) return ndjson([{ status: 'pulling manifest' }, { error: 'pull model manifest: file does not exist' }]);
      const layers = [['sha256:aaa', 4_000_000], ['sha256:bbb', 1_000_000]];
      const lines = [{ status: 'pulling manifest' }];
      for (const [digest, total] of layers) for (const part of [0.25, 0.5, 1]) lines.push({ status: `pulling ${digest.slice(7)}`, digest, total, completed: total * part });
      lines.push({ status: 'verifying sha256 digest' }, { status: 'writing manifest' }, { status: 'success' });
      if (!installed.some((model) => model.name === name || model.name === `${name}:latest`)) {
        installed.push({ name: name.includes(':') ? name : `${name}:latest`, size: 5_000_000, details: { parameter_size: '1B', quantization_level: 'Q4_K_M' } });
      }
      return ndjson(lines);
    }

    if (req.method === 'POST' && path === '/api/chat') {
      if (body.tools?.length && !tools) return json(res, 400, { error: `${body.model} does not support tools` });
      // Ollama's own message shape differs from OpenAI's: translate so the demo can read it.
      const messages = (body.messages ?? []).map((m) => (m.role === 'tool' ? { role: 'tool', name: m.tool_name, content: m.content } : m));
      const turn = demoChatTurn({ model: body.model, messages, tools: body.tools });
      const pieces = demoTokenize(turn.text);
      const seed = hashString(turn.text);
      const lines = pieces.map((piece, i) => ({
        model: body.model,
        message: { role: 'assistant', content: piece },
        ...(body.logprobs ? { logprobs: [toWire(demoTokenData(piece, i, seed))] } : {}),
        done: false,
      }));
      if (turn.toolCalls.length) {
        lines.push({ model: body.model, message: { role: 'assistant', content: '', tool_calls: turn.toolCalls.map((call) => ({ function: { name: call.name, arguments: JSON.parse(call.arguments) } })) }, done: false });
      }
      lines.push({ model: body.model, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 11, eval_count: pieces.length });
      return ndjson(lines);
    }

    if (req.method === 'POST' && path === '/v1/chat/completions') {
      if (body.tools?.length && !tools) return json(res, 400, { error: { message: `registry.ollama.ai/library/${body.model} does not support tools` } });
      const turn = demoChatTurn({ model: body.model, messages: body.messages ?? [], tools: body.tools });
      const text = turn.text;
      const pieces = demoTokenize(text);
      const seed = hashString(text);
      const tokenInfo = (piece, i) => (body.logprobs ? { content: [toWire(demoTokenData(piece, i, seed))] } : null);
      const wireCalls = turn.toolCalls.map((call, index) => ({ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } }));
      if (!body.stream) {
        return json(res, 200, {
          choices: [{ index: 0, message: { role: 'assistant', content: text, ...(wireCalls.length ? { tool_calls: wireCalls } : {}) }, logprobs: body.logprobs ? { content: pieces.map((p, i) => toWire(demoTokenData(p, i, seed))) } : null, finish_reason: wireCalls.length ? 'tool_calls' : 'stop' }],
        });
      }
      // Tool calls arrive the way real servers send them: the name first, then the
      // arguments as fragments of JSON text.
      const fragments = wireCalls.flatMap((call) => {
        const half = Math.ceil(call.function.arguments.length / 2);
        return [
          { tool_calls: [{ index: call.index, id: call.id, type: 'function', function: { name: call.function.name, arguments: '' } }] },
          { tool_calls: [{ index: call.index, function: { arguments: call.function.arguments.slice(0, half) } }] },
          { tool_calls: [{ index: call.index, function: { arguments: call.function.arguments.slice(half) } }] },
        ];
      });
      const parts = [...pieces.map((piece) => ({ content: piece })), ...fragments];
      return stream(res, parts, (part, i, last) => ({
        choices: [{ index: 0, delta: last ? {} : part, logprobs: last || !part.content ? null : tokenInfo(part.content, i), finish_reason: last ? (wireCalls.length ? 'tool_calls' : 'stop') : null }],
      }));
    }

    if (req.method === 'POST' && path === '/v1/completions') {
      if (!completions) return json(res, 404, { error: { message: 'This server only offers chat completions.' } });
      const text = demoCompletionText({ prompt: String(body.prompt ?? ''), seed: body.seed ?? 0 });
      const pieces = demoTokenize(text);
      if (!body.stream) return json(res, 200, { choices: [{ index: 0, text, finish_reason: 'stop' }] });
      return stream(res, pieces, (piece, _i, last) => ({ choices: [{ index: 0, text: piece, finish_reason: last ? 'stop' : null }] }));
    }

    json(res, 404, { error: { message: `Unknown endpoint: ${path}` } });
  });

  return { server, seen };
}

const toWire = (token) => ({ token: token.token, logprob: token.logprob, top_logprobs: token.top });

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = process.argv.slice(2);
  const portIndex = args.indexOf('--port');
  const port = portIndex === -1 ? 8799 : Number(args[portIndex + 1]);
  const { server } = createMockBackend({ cors: !args.includes('--no-cors'), completions: !args.includes('--no-completions'), tools: !args.includes('--no-tools') });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Pretend model server at http://localhost:${port}/v1`);
    console.log('Add that address under Connections in the studio. It returns sample text, not real answers.');
  });
}
