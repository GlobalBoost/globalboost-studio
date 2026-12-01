#!/usr/bin/env node
// A pretend model server that speaks the OpenAI-compatible API. It answers with the same
// canned text as the in-app demo model. Useful for trying the studio's network path without
// a real model, and used by the automated tests.
//
// Usage: node scripts/mock-backend.mjs [--port 8799] [--no-cors] [--no-completions]

import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { DEMO_MODELS, demoChatText, demoCompletionText, demoTokenData, demoTokenize } from '../src/core/demo-model.js';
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
 * @param {{cors?: boolean, completions?: boolean, delayMs?: number, apiKey?: string}} [options]
 */
export function createMockBackend({ cors = true, completions = true, delayMs = 15, apiKey = '' } = {}) {
  const seen = [];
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
      return json(res, 200, { object: 'list', data: DEMO_MODELS.map((id) => ({ id, object: 'model' })) });
    }

    let body;
    try {
      body = await readJson(req);
    } catch {
      return json(res, 400, { error: { message: 'The request body is not valid JSON.' } });
    }
    seen.push({ path, body });

    if (req.method === 'POST' && path === '/v1/chat/completions') {
      const text = demoChatText({ model: body.model, messages: body.messages ?? [] });
      const pieces = demoTokenize(text);
      const seed = hashString(text);
      const tokenInfo = (piece, i) => (body.logprobs ? { content: [toWire(demoTokenData(piece, i, seed))] } : null);
      if (!body.stream) {
        return json(res, 200, {
          choices: [{ index: 0, message: { role: 'assistant', content: text }, logprobs: body.logprobs ? { content: pieces.map((p, i) => toWire(demoTokenData(p, i, seed))) } : null, finish_reason: 'stop' }],
        });
      }
      return stream(res, pieces, (piece, i, last) => ({
        choices: [{ index: 0, delta: last ? {} : { content: piece }, logprobs: last ? null : tokenInfo(piece, i), finish_reason: last ? 'stop' : null }],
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
  const { server } = createMockBackend({ cors: !args.includes('--no-cors'), completions: !args.includes('--no-completions') });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Pretend model server at http://localhost:${port}/v1`);
    console.log('Add that address under Connections in the studio. It returns sample text, not real answers.');
  });
}
