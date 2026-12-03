#!/usr/bin/env node
// Local server for GlobalBoost Studio. Uses only what ships with Node, so there is nothing
// to install. It does three jobs:
//
//   1. Serves the app's own files on your machine.
//   2. Optionally relays requests to a model server that refuses direct calls from a
//      browser (the "CORS" restriction).
//   3. Carries out tools a model asks for, when you have switched them on in the app:
//      web search, reading and writing files in one workspace folder, and, only if this
//      server was started with --allow-shell, running commands in that folder.
//
// The relay and the tools answer only the studio page on this machine.
//
// Usage: node server.mjs [--port 8787] [--host 127.0.0.1] [--workspace <folder>]
//                        [--no-proxy] [--no-search] [--no-files] [--allow-shell]

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SearchError, webSearch } from './server/search.mjs';
import { WorkspaceError, listFiles, readTextFile, runCommand, writeTextFile } from './server/workspace.mjs';
import { VERSION } from './src/core/version.js';

const ROOT = dirname(fileURLToPath(import.meta.url));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// Only the app itself is served. Everything else in the folder stays private.
const PUBLIC = [/^index\.html$/, /^src\/[\w./-]+$/, /^dist\/[\w./-]+$/];

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const FORWARDED_REQUEST_HEADERS = ['content-type', 'authorization', 'accept'];
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'retry-after'];

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

const sendJson = (res, status, value) => send(res, status, JSON.stringify(value), { 'Content-Type': TYPES['.json'] });

/**
 * Is this request coming from the studio page on this same machine? Guards the relay and
 * its token against other websites open in the browser and against DNS rebinding.
 */
function isOwnPage(req) {
  if (!LOOPBACK_ADDRESSES.has(req.socket.remoteAddress)) return false;
  const host = req.headers.host ?? '';
  if (!LOOPBACK_HOST.test(host)) return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return true;
}

function tokenMatches(given, expected) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function serveFile(req, res, pathname) {
  let relative;
  try {
    relative = normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/, '');
  } catch {
    return send(res, 400, 'Bad request');
  }
  if (relative === '' || relative === '.') relative = 'index.html';
  const portable = relative.split(sep).join('/');
  if (portable.includes('..') || !PUBLIC.some((pattern) => pattern.test(portable))) return send(res, 404, 'Not found');

  const file = join(ROOT, relative);
  try {
    const info = await stat(file);
    if (!info.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch {
    send(res, 404, 'Not found');
  }
}

function relay(req, res, rest, search, token) {
  if (!isOwnPage(req) || !tokenMatches(req.headers['x-studio-token'], token)) {
    return sendJson(res, 403, { error: { message: 'The relay only answers the studio page on this machine.' } });
  }
  if (req.method !== 'GET' && req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Method not allowed.' } });

  let target;
  try {
    target = new URL(String(req.headers['x-studio-target']).replace(/\/+$/, '') + rest + search);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('unsupported protocol');
  } catch {
    return sendJson(res, 400, { error: { message: 'The connection address is not a valid http or https address.' } });
  }

  const headers = {};
  for (const name of FORWARDED_REQUEST_HEADERS) if (req.headers[name]) headers[name] = req.headers[name];

  const makeRequest = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const upstream = makeRequest(target, { method: req.method, headers }, (reply) => {
    const out = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    for (const name of FORWARDED_RESPONSE_HEADERS) if (reply.headers[name]) out[name] = reply.headers[name];
    res.writeHead(reply.statusCode ?? 502, out);
    reply.pipe(res);
  });
  upstream.on('error', (error) => {
    if (res.headersSent) return res.destroy();
    sendJson(res, 502, { error: { message: `The relay could not reach ${target.host}: ${error.message}` } });
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new WorkspaceError('The request is too large.'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolveBody(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new WorkspaceError('The request was not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

/** Carry out one tool request from the studio page. */
async function handleTool(req, res, name, config) {
  if (!isOwnPage(req) || !tokenMatches(req.headers['x-studio-token'], config.token)) {
    return sendJson(res, 403, { error: { message: 'Tools only answer the studio page on this machine.' } });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Method not allowed.' } });
  const enabled = { search: config.search, files: config.files, shell: config.shell }[name];
  if (enabled === undefined) return sendJson(res, 404, { error: { message: 'There is no such tool.' } });
  if (!enabled) {
    const how = name === 'shell' ? 'Commands are off. To allow them, restart the server with --allow-shell.' : 'This tool was switched off when the server was started.';
    return sendJson(res, 403, { error: { message: how } });
  }

  try {
    const body = await readJsonBody(req);
    if (name === 'search') {
      return sendJson(res, 200, await webSearch({ query: body.query, engine: body.engine, searxngUrl: body.searxngUrl, count: body.count, userAgent: config.searchUserAgent, fetchImpl: config.fetchImpl }));
    }
    if (name === 'files') {
      if (body.op === 'list') return sendJson(res, 200, await listFiles(config.workspace, body.path));
      if (body.op === 'read') return sendJson(res, 200, await readTextFile(config.workspace, body.path));
      if (body.op === 'write') return sendJson(res, 200, await writeTextFile(config.workspace, body.path, body.content));
      return sendJson(res, 400, { error: { message: 'Unknown file operation.' } });
    }
    const stop = new AbortController();
    res.on('close', () => !res.writableEnded && stop.abort());
    return sendJson(res, 200, await runCommand(config.workspace, body.command, { signal: stop.signal }));
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    const expected = error instanceof WorkspaceError || error instanceof SearchError;
    sendJson(res, expected ? 400 : 500, { error: { message: expected ? error.message : `The tool failed: ${error.message}` } });
  }
}

/**
 * Create the server without starting it.
 * @param {object} [options]
 * @param {boolean} [options.proxy] offer the relay
 * @param {boolean} [options.search] offer web search
 * @param {boolean} [options.files] offer reading and writing files in the workspace
 * @param {boolean} [options.shell] offer running commands in the workspace (off unless asked for)
 * @param {string} [options.workspace] the folder file tools and commands are confined to
 * @param {string} [options.searchUserAgent]
 * @param {typeof fetch} [options.fetchImpl] replace fetch for searches, for tests
 */
export function createStudioServer({ proxy = true, search = true, files = true, shell = false, workspace = join(ROOT, 'workspace'), searchUserAgent, fetchImpl } = {}) {
  const token = randomBytes(24).toString('hex');
  const config = { token, search, files, shell, workspace: resolve(workspace), searchUserAgent, fetchImpl };
  const needsToken = proxy || search || files || shell;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');

    if (url.pathname === '/studio-server.json') {
      if (!isOwnPage(req)) return sendJson(res, 200, { name: 'globalboost-studio', version: VERSION, proxy: false });
      return sendJson(res, 200, {
        name: 'globalboost-studio',
        version: VERSION,
        proxy,
        tools: { search, files, shell },
        workspace: files || shell ? config.workspace : undefined,
        token: needsToken ? token : undefined,
      });
    }
    if (url.pathname === '/proxy' || url.pathname.startsWith('/proxy/')) {
      if (!proxy) return sendJson(res, 404, { error: { message: 'The relay is switched off.' } });
      return relay(req, res, url.pathname.slice('/proxy'.length), url.search, token);
    }
    if (url.pathname.startsWith('/tools/')) return handleTool(req, res, url.pathname.slice('/tools/'.length), config);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    serveFile(req, res, url.pathname);
  });
  return { server, token, workspace: config.workspace };
}

const USAGE = `Usage: node server.mjs [options]

  --port <number>       port to listen on (default 8787)
  --host <address>      address to listen on (default 127.0.0.1, this machine only)
  --workspace <folder>  folder the file tools and commands are confined to (default ./workspace)
  --no-proxy            do not relay requests to model servers
  --no-search           do not offer web search
  --no-files            do not offer file reading and writing
  --allow-shell         let a model run commands in the workspace, each one after your OK
  --search-agent <text> User-Agent sent with DuckDuckGo and SearxNG searches`;

function parseArgs(argv) {
  const options = { port: Number(process.env.PORT) || 8787, host: '127.0.0.1', proxy: true, search: true, files: true, shell: false, help: false };
  const value = (i, name) => {
    if (argv[i] === undefined || argv[i].startsWith('--')) throw new Error(`${name} needs a value.`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') options.port = Number(value(++i, arg));
    else if (arg === '--host') options.host = value(++i, arg);
    else if (arg === '--workspace') options.workspace = value(++i, arg);
    else if (arg === '--search-agent') options.searchUserAgent = value(++i, arg);
    else if (arg === '--no-proxy') options.proxy = false;
    else if (arg === '--no-search') options.search = false;
    else if (arg === '--no-files') options.files = false;
    else if (arg === '--allow-shell') options.shell = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) throw new Error('The port must be a number between 0 and 65535.');
  return options;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  if (options.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const { server, workspace } = createStudioServer(options);
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') console.error(`Port ${options.port} is already in use. Try another one: node server.mjs --port ${options.port + 1}`);
    else console.error(error.message);
    process.exit(1);
  });
  server.listen(options.port, options.host, () => {
    const { port } = server.address();
    const shown = options.host === '127.0.0.1' ? 'localhost' : options.host;
    console.log(`GlobalBoost Studio is running at http://${shown}:${port}`);
    console.log('Press Ctrl+C to stop.');
    if (options.files || options.shell) console.log(`Workspace folder for file tools: ${workspace}`);
    if (options.shell) console.log('Commands are allowed (--allow-shell). A model can ask to run commands in the workspace. The app asks you before each one.');
    if (!LOOPBACK_ADDRESSES.has(options.host) && options.host !== 'localhost') {
      console.log('Note: the studio is reachable from other devices on your network. The relay still only answers this machine.');
    }
  });
}
