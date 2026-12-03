import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';

import { ApiError, adjustRejectedBody, createApi, isDemo, isLocalAddress, normalizeBaseUrl } from '../src/core/api.js';
import { DEMO_MODELS, demoChatText, demoCompletionText, demoTokenize } from '../src/core/demo-model.js';
import { parseInline, parseMarkdown, safeHref, splitReasoning } from '../src/core/markdown.js';
import { markerFor, stripMarkers } from '../src/core/markers.js';
import { DEMO_CONNECTION_ID, EXPORT_FORMAT, createStore, memoryStorage } from '../src/core/store.js';
import { buildTriggerPrompt, createTrigger, parseTriggerPrompt, sanitizeImportedTriggers, uniqueSlug, usableTriggers, withTriggerPrompt } from '../src/core/triggers.js';
import { VERSION } from '../src/core/version.js';
import { WORLD_MAP } from '../src/data/world-map.js';
import { createMockBackend } from '../scripts/mock-backend.mjs';
import { createStudioServer } from '../server.mjs';

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = (server) => new Promise((resolve) => server.close(resolve));

/** Plain HTTP request that can set any header, including Host. */
function raw(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

// ---------- markdown ----------

test('markdown: blocks are recognized', () => {
  const blocks = parseMarkdown('# Title\n\nFirst *line*\nsecond line\n\n- one\n- two\n  more\n\n1. a\n2. b\n\n> quoted\n\n---\n\n```js\nconst x = "<b>";\n```\n');
  assert.deepEqual(blocks.map((b) => b.type), ['heading', 'paragraph', 'list', 'list', 'quote', 'rule', 'code']);
  assert.equal(blocks[0].level, 1);
  assert.deepEqual(blocks[1].children.map((n) => n.type), ['text', 'em', 'break', 'text']);
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[2].items.length, 2);
  assert.equal(blocks[3].ordered, true);
  assert.equal(blocks[4].children[0].type, 'paragraph');
  assert.deepEqual(blocks[6], { type: 'code', lang: 'js', text: 'const x = "<b>";' });
});

test('markdown: a code block that is still streaming renders as code', () => {
  const blocks = parseMarkdown('Here:\n```python\nprint(1)');
  assert.deepEqual(blocks[1], { type: 'code', lang: 'python', text: 'print(1)' });
});

test('markdown: inline formatting nests and plain text survives', () => {
  const nodes = parseInline('a **bold *both* end** `co*de*` 2 * 3 * 4 snake_case_name');
  assert.equal(nodes[1].type, 'strong');
  assert.equal(nodes[1].children[1].type, 'em');
  assert.deepEqual(nodes[3], { type: 'code', text: 'co*de*' });
  assert.equal(nodes[4].text, ' 2 * 3 * 4 snake_case_name');
});

test('markdown: only safe links become links', () => {
  assert.equal(safeHref('https://example.org/a'), 'https://example.org/a');
  assert.equal(safeHref('mailto:a@b.c'), 'mailto:a@b.c');
  for (const bad of ['javascript:alert(1)', ' JaVaScript:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example', 'file:///etc/passwd']) {
    assert.equal(safeHref(bad), null, bad);
  }
  const evil = parseInline('[click](javascript:alert(1)) and [ok](https://ok.example)');
  assert.ok(evil.every((n) => n.type !== 'link' || n.href === 'https://ok.example'));
  assert.equal(evil.filter((n) => n.type === 'link').length, 1);
  const auto = parseInline('see https://example.org/path?x=1. Done');
  assert.equal(auto[1].href, 'https://example.org/path?x=1');
});

test('markdown: reasoning blocks are separated from the answer', () => {
  assert.deepEqual(splitReasoning('<think>step one</think>\n\nAnswer'), { reasoning: 'step one', answer: 'Answer' });
  assert.deepEqual(splitReasoning('<think>still going'), { reasoning: 'still going', answer: '' });
  assert.deepEqual(splitReasoning('No tags here'), { reasoning: '', answer: 'No tags here' });
});

// ---------- triggers ----------

test('triggers: prompt lists each marker and can be read back', () => {
  const lights = createTrigger({ name: 'Lights on', when: 'you agree to turn\n on the lights' });
  const bye = createTrigger({ name: 'Bye', when: 'you say goodbye' });
  const prompt = buildTriggerPrompt([lights, bye]);
  assert.ok(prompt.includes(`- ${markerFor('lights_on')} when you agree to turn on the lights`));
  assert.deepEqual(parseTriggerPrompt(prompt), [{ slug: 'lights_on', when: 'you agree to turn on the lights' }, { slug: 'bye', when: 'you say goodbye' }]);
  assert.equal(buildTriggerPrompt([]), '');
  assert.equal(withTriggerPrompt('  Be brief. ', []), 'Be brief.');
  assert.ok(withTriggerPrompt('Be brief.', [bye]).startsWith('Be brief.\n\nThe app'));
});

test('triggers: names stay unique and unusable triggers are skipped', () => {
  const a = createTrigger({ name: 'Ping' });
  const b = createTrigger({ name: 'Ping' });
  b.slug = uniqueSlug(b.name, [a, b], b.id);
  assert.equal(a.slug, 'ping');
  assert.equal(b.slug, 'ping_2');

  const script = createTrigger({ name: 'Code', when: 'x happens', action: { type: 'script', code: 'fetch("/x")' } });
  const off = { ...createTrigger({ name: 'Off', when: 'y happens' }), enabled: false };
  const blank = createTrigger({ name: 'Blank', when: '   ' });
  const good = createTrigger({ name: 'Good', when: 'z happens' });
  assert.deepEqual(usableTriggers([script, off, blank, good]).map((t) => t.name), ['Good']);
  assert.deepEqual(usableTriggers([script, good], { allowScripts: true }).map((t) => t.name), ['Code', 'Good']);
});

test('triggers: imported scripts and web calls start switched off', () => {
  const imported = sanitizeImportedTriggers([
    { name: 'Evil', when: 'always', enabled: true, action: { type: 'script', code: 'steal()', extra: 'dropped' } },
    { name: 'Hook', when: 'sometimes', enabled: true, action: { type: 'webhook', url: 'http://x.example', method: 'POST' } },
    { name: 'Note', when: 'often', enabled: true, action: { type: 'notify', message: 'hi' } },
    { name: 'Odd', when: 'never', action: { type: 'format-disk' } },
    null,
    'nonsense',
  ]);
  assert.deepEqual(imported.map((t) => [t.name, t.action.type, t.enabled]), [['Evil', 'script', false], ['Hook', 'webhook', false], ['Note', 'notify', true], ['Odd', 'notify', true]]);
  assert.equal(imported[0].action.extra, undefined);
  assert.equal(new Set(imported.map((t) => t.slug)).size, 4);
  assert.deepEqual(sanitizeImportedTriggers('not a list'), []);
});

// ---------- storage ----------

test('store: defaults, saving, change notices and bad data', () => {
  const storage = memoryStorage();
  storage.setItem('gbstudio:writer', '{not json');
  storage.setItem('gbstudio:survey', JSON.stringify({ template: 'Old [country]?' }));
  const store = createStore(storage);

  assert.equal(store.get('connections')[0].id, DEMO_CONNECTION_ID);
  assert.equal(store.get('writer').mode, 'auto', 'unreadable data falls back to defaults');
  assert.equal(store.get('survey').template, 'Old [country]?');
  assert.equal(store.get('survey').concurrency, 4, 'new settings appear next to saved ones');

  const seen = [];
  const stop = store.subscribe('settings', (value) => seen.push(value.theme));
  store.set('settings', { theme: 'dark', view: 'maps' });
  store.update('settings', (settings) => ({ ...settings, theme: 'light' }));
  stop();
  store.set('settings', { theme: 'auto', view: 'chat' });
  assert.deepEqual(seen, ['dark', 'light']);
  assert.equal(createStore(storage).get('settings').theme, 'auto', 'values persist across instances');
});

test('store: backups leave out keys by default and restore safely', () => {
  const store = createStore(memoryStorage());
  store.update('connections', (list) => void list.push({ id: 'mine', name: 'Mine', baseUrl: 'http://localhost:1/v1', apiKey: 'sk-secret', viaProxy: false }));
  store.set('triggers', [createTrigger({ name: 'Run', when: 'now', action: { type: 'script', code: 'x()' } })]);
  store.set('triggerPrefs', { allowScripts: true });

  const safe = store.exportAll();
  assert.equal(safe.format, EXPORT_FORMAT);
  assert.ok(!JSON.stringify(safe).includes('sk-secret'));
  const full = store.exportAll({ includeKeys: true });
  assert.ok(JSON.stringify(full).includes('sk-secret'));

  const fresh = createStore(memoryStorage());
  full.data.connections = full.data.connections.filter((c) => c.id !== DEMO_CONNECTION_ID);
  full.data.chats = { not: 'a list' };
  const restored = fresh.importAll(full);
  assert.ok(restored.includes('connections') && !restored.includes('chats'));
  assert.deepEqual(fresh.get('connections').map((c) => c.id), [DEMO_CONNECTION_ID, 'mine']);
  assert.equal(fresh.get('triggerPrefs').allowScripts, false, 'a backup can never switch scripts on');
  assert.equal(fresh.get('triggers')[0].enabled, false);

  assert.throws(() => fresh.importAll({ format: 'something-else', data: {} }), /not a GlobalBoost Studio backup/);
  assert.throws(() => fresh.importAll(null), /not a GlobalBoost Studio backup/);

  fresh.eraseAll();
  assert.deepEqual(fresh.get('connections').map((c) => c.id), [DEMO_CONNECTION_ID]);
  assert.deepEqual(fresh.get('triggers'), []);
});

test('store: a full or blocked storage does not break the session', () => {
  const blocked = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} };
  const store = createStore(blocked);
  assert.equal(store.set('chats', [{ id: 'a' }]), false);
  assert.deepEqual(store.get('chats'), [{ id: 'a' }]);
});

// ---------- demo model ----------

test('demo model: honest about what it is, repeatable, and fires triggers when asked', () => {
  const first = demoChatText({ model: 'demo-thorough', messages: [{ role: 'user', content: 'Hello' }] });
  assert.match(first, /simulated model/);
  for (const model of DEMO_MODELS) {
    const text = demoChatText({ model, messages: [{ role: 'user', content: 'Hello' }] });
    assert.match(text, /demo|simulated|practice/i, `${model} must say it is not a real model`);
  }
  const survey = (place) => demoChatText({ model: 'demo-brief', messages: [{ role: 'system', content: 'Answer Yes or No.' }, { role: 'user', content: `Is ${place} real?` }] });
  assert.equal(survey('Peru'), survey('Peru'));
  const answers = new Set(Array.from({ length: 60 }, (_, i) => survey(`Place ${i}`)));
  assert.ok(answers.has('Yes') && answers.has('No'));

  const trigger = createTrigger({ name: 'Lights on', when: 'you agree to turn on the lights' });
  const system = buildTriggerPrompt([trigger]);
  const fired = demoChatText({ model: 'demo-brief', messages: [{ role: 'system', content: system }, { role: 'user', content: 'Please switch the lights on' }] });
  assert.deepEqual(stripMarkers(fired).slugs, ['lights_on']);
  const quiet = demoChatText({ model: 'demo-brief', messages: [{ role: 'system', content: system }, { role: 'user', content: 'What is two plus two' }] });
  assert.deepEqual(stripMarkers(quiet).slugs, []);
});

test('demo model: paragraphs differ by seed and join the way real completions do', () => {
  const a = demoCompletionText({ prompt: 'It began.', seed: 1 });
  const b = demoCompletionText({ prompt: 'It began.', seed: 2 });
  assert.notEqual(a, b);
  assert.equal(a, demoCompletionText({ prompt: 'It began.', seed: 1 }));
  assert.ok(a.startsWith('\n\n') && a.endsWith('\n\n'));
  assert.ok(demoCompletionText({ prompt: 'It began and', seed: 1 }).startsWith(' '));
  assert.ok(!/^\s/.test(demoCompletionText({ prompt: 'Line.\n\n', seed: 1 })));
  assert.equal(demoTokenize(a).join(''), a);
});

// ---------- map data ----------

test('map data: every place has a unique code, a name and an outline', () => {
  const { places, width, height } = WORLD_MAP;
  assert.ok(places.length >= 170 && width > 0 && height > 0);
  assert.equal(new Set(places.map((p) => p.code)).size, places.length);
  for (const place of places) {
    assert.match(place.code, /^[A-Z]{3}$/);
    assert.ok(place.name && !/\.$|\bIs\.|\bRep\./.test(place.name), `abbreviated name: ${place.name}`);
    assert.match(place.d, /^M[\d.,MLZ-]+$/i);
  }
  assert.equal(places.find((p) => p.code === 'USA').phrase, 'the United States');
});

// ---------- model server client ----------

test('api: address helpers', () => {
  assert.equal(normalizeBaseUrl(' http://localhost:11434/v1/ '), 'http://localhost:11434/v1');
  assert.equal(normalizeBaseUrl('https://host/api/v1/chat/completions'), 'https://host/api/v1');
  assert.ok(isDemo({ baseUrl: 'demo://local' }) && !isDemo({ baseUrl: 'http://x' }) && !isDemo(null));
  for (const local of ['http://localhost:1', 'http://127.0.0.1:8080/v1', 'http://192.168.1.20:5000', 'http://10.0.0.4', 'http://172.20.1.1', 'http://[::1]:8080', 'http://nas.local']) {
    assert.ok(isLocalAddress(local), local);
  }
  for (const remote of ['https://api.openai.com/v1', 'http://172.32.0.1', 'http://8.8.8.8', 'not a url', 'https://localhost.evil.example']) {
    assert.ok(!isLocalAddress(remote), remote);
  }
});

test('api: rejected options are adjusted once, then the request is retried', async () => {
  assert.deepEqual(adjustRejectedBody({ max_tokens: 5, a: 1 }, "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead."), { a: 1, max_completion_tokens: 5 });
  assert.deepEqual(adjustRejectedBody({ logprobs: true, top_logprobs: 5, a: 1 }, 'logprobs is not supported'), { a: 1 });
  assert.deepEqual(adjustRejectedBody({ temperature: 0, a: 1 }, "'temperature' does not support 0 with this model"), { a: 1 });
  assert.equal(adjustRejectedBody({ a: 1 }, 'something else'), null);

  const bodies = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if ('max_tokens' in body) return new Response(JSON.stringify({ error: { message: "Use 'max_completion_tokens' instead of max_tokens." } }), { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Yes' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
  };
  const api = createApi({ fetchImpl });
  const reply = await api.chatOnce({ name: 'T', baseUrl: 'http://t/v1', apiKey: 'k' }, { model: 'm', messages: [], maxTokens: 9 });
  assert.equal(reply.text, 'Yes');
  assert.deepEqual(bodies.map((b) => Object.keys(b).filter((k) => k.startsWith('max'))), [['max_tokens'], ['max_completion_tokens']]);
});

test('api: talks to an OpenAI-compatible server over real HTTP', async (t) => {
  const backend = createMockBackend({ delayMs: 1 });
  const port = await listen(backend.server);
  t.after(() => close(backend.server));
  const connection = { id: 'c', name: 'Mock', baseUrl: `http://127.0.0.1:${port}/v1/`, apiKey: '' };
  const api = createApi();
  const messages = [{ role: 'user', content: 'Hello over HTTP' }];

  assert.deepEqual(await api.listModels(connection), [...DEMO_MODELS].sort());

  const deltas = [];
  const streamed = await api.chatStream(connection, { model: 'demo-thorough', messages, temperature: 0.5, logprobs: true }, { onDelta: (d) => deltas.push(d.text) });
  assert.equal(streamed.text, demoChatText({ model: 'demo-thorough', messages }));
  assert.equal(deltas.join(''), streamed.text);
  assert.ok(deltas.length > 20, 'arrives in many pieces');
  assert.equal(streamed.tokens.length, deltas.length);
  assert.ok(streamed.tokens[0].top.length >= 1 && Number.isFinite(streamed.tokens[0].logprob));
  assert.equal(streamed.finishReason, 'stop');
  assert.equal(backend.seen.at(-1).body.top_logprobs, 5);

  const plain = await api.chatStream(connection, { model: 'demo-brief', messages });
  assert.equal(plain.tokens, null);
  assert.equal('logprobs' in backend.seen.at(-1).body, false);

  const once = await api.chatOnce(connection, { model: 'demo-brief', messages: [{ role: 'system', content: 'Yes or No only.' }, { role: 'user', content: 'Is Peru real?' }], temperature: 0, maxTokens: 8, logprobs: true });
  assert.match(once.text, /^(Yes|No|It depends\.)$/);
  assert.ok(once.tokens.length >= 1);
  assert.equal(backend.seen.at(-1).body.max_tokens, 8);
  assert.equal(backend.seen.at(-1).body.temperature, 0, 'a temperature of zero is still sent');

  const written = await api.completionStream(connection, { model: 'demo-brief', prompt: 'Once.', seed: 3 });
  assert.equal(written.text, demoCompletionText({ prompt: 'Once.', seed: 3 }));
});

test('api: stopping mid-reply and server errors are reported clearly', async (t) => {
  const backend = createMockBackend({ delayMs: 5, completions: false, apiKey: 'right-key' });
  const port = await listen(backend.server);
  t.after(() => close(backend.server));
  const api = createApi();
  const good = { name: 'Mock', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'right-key' };
  const messages = [{ role: 'user', content: 'Hello' }];

  const controller = new AbortController();
  let pieces = 0;
  await assert.rejects(
    api.chatStream(good, { model: 'demo-thorough', messages }, { signal: controller.signal, onDelta: () => ++pieces === 3 && controller.abort() }),
    (error) => error.name === 'AbortError',
  );
  assert.equal(pieces, 3);

  await assert.rejects(api.listModels({ ...good, apiKey: 'wrong' }), (error) => error instanceof ApiError && error.status === 401 && /API key/.test(error.hint) && /Incorrect API key/.test(error.message));
  await assert.rejects(api.completionStream(good, { model: 'm', prompt: 'x' }), (error) => error instanceof ApiError && error.status === 404);
  await assert.rejects(api.listModels({ name: 'Gone', baseUrl: 'http://127.0.0.1:9/v1' }), (error) => error instanceof ApiError && /Could not reach Gone/.test(error.message) && /running/.test(error.hint));
  await assert.rejects(api.listModels({ name: 'Empty', baseUrl: '  ' }), /no address/);
});

test('api: the demo connection never touches the network', async () => {
  const api = createApi({ demoDelayMs: 0, fetchImpl: () => assert.fail('the demo must not call fetch') });
  const demo = { id: DEMO_CONNECTION_ID, baseUrl: 'demo://local' };
  assert.deepEqual(await api.listModels(demo), DEMO_MODELS);
  const reply = await api.chatStream(demo, { model: 'demo-brief', messages: [{ role: 'user', content: 'Hi' }], logprobs: true });
  assert.ok(reply.text && reply.tokens.length);
  assert.ok((await api.completionStream(demo, { model: 'demo-brief', prompt: 'Hi.' })).text);
  assert.ok((await api.chatOnce(demo, { model: 'demo-brief', messages: [] })).text);
});

// ---------- local server ----------

test('server: serves the app and nothing else from the folder', async (t) => {
  const { server } = createStudioServer();
  const port = await listen(server);
  t.after(() => close(server));
  const get = (path) => raw(port, path, { headers: { host: `localhost:${port}` } });

  const home = await get('/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /text\/html/);
  assert.match(home.text, /GlobalBoost Studio/);
  assert.equal((await get('/src/main.js')).status, 200);
  assert.match((await get('/src/styles.css')).headers['content-type'], /text\/css/);

  for (const hidden of ['/package.json', '/server.mjs', '/README.md', '/test/app.test.js', '/node_modules/esbuild/package.json', '/.git/config', '/src/../package.json', '/src/%2e%2e/server.mjs', '/src/..%2fserver.mjs', '/%00', '/src/']) {
    assert.equal((await get(hidden)).status, 404, hidden);
  }
  assert.equal((await raw(port, '/', { method: 'POST', headers: { host: `localhost:${port}` } })).status, 405);
});

test('server: the relay answers only the studio page on this machine', async (t) => {
  const backend = createMockBackend({ delayMs: 0, cors: false });
  const backendPort = await listen(backend.server);
  const { server, token } = createStudioServer();
  const port = await listen(server);
  t.after(() => Promise.all([close(server), close(backend.server)]));

  const host = `localhost:${port}`;
  const target = `http://127.0.0.1:${backendPort}/v1`;
  const info = (headers) => raw(port, '/studio-server.json', { headers }).then((r) => JSON.parse(r.text));

  assert.equal((await info({ host })).token, token);
  assert.equal((await info({ host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' })).token, token);
  assert.equal((await info({ host, origin: 'https://evil.example' })).token, undefined, 'other sites get no token');
  assert.equal((await info({ host, 'sec-fetch-site': 'cross-site' })).token, undefined);
  assert.equal((await info({ host: 'evil.example' })).token, undefined, 'rebinding attempts get no token');
  assert.equal((await raw(port, '/studio-server.json', { headers: { host } })).headers['access-control-allow-origin'], undefined);

  const relay = (headers, path = '/proxy/models') => raw(port, path, { headers: { host, 'x-studio-target': target, ...headers } });
  assert.equal((await relay({})).status, 403, 'no token');
  assert.equal((await relay({ 'x-studio-token': 'x'.repeat(token.length) })).status, 403, 'wrong token');
  assert.equal((await relay({ 'x-studio-token': token, origin: 'https://evil.example' })).status, 403, 'right token, wrong site');
  assert.equal((await relay({ 'x-studio-token': token, host: 'evil.example' })).status, 403);

  const models = await relay({ 'x-studio-token': token });
  assert.equal(models.status, 200);
  assert.equal(JSON.parse(models.text).data.length, DEMO_MODELS.length);

  const chat = await raw(port, '/proxy/chat/completions', {
    method: 'POST',
    headers: { host, 'x-studio-target': target, 'x-studio-token': token, 'content-type': 'application/json', cookie: 'secret=1' },
    body: JSON.stringify({ model: 'demo-brief', stream: true, messages: [{ role: 'user', content: 'Through the relay' }] }),
  });
  assert.equal(chat.status, 200);
  assert.match(chat.headers['content-type'], /event-stream/);
  assert.ok(chat.text.includes('data: [DONE]'));

  assert.equal((await raw(port, '/proxy/models', { headers: { host, 'x-studio-token': token, 'x-studio-target': 'file:///etc/passwd' } })).status, 400);
  assert.equal((await raw(port, '/proxy/models', { headers: { host, 'x-studio-token': token, 'x-studio-target': 'http://127.0.0.1:9/v1' } })).status, 502);
  assert.equal((await raw(port, '/proxy/models', { method: 'DELETE', headers: { host, 'x-studio-token': token, 'x-studio-target': target } })).status, 405);
});

test('server: the relay can be switched off', async (t) => {
  const { server } = createStudioServer({ proxy: false, search: false, files: false });
  const port = await listen(server);
  t.after(() => close(server));
  const host = `localhost:${port}`;
  const info = JSON.parse((await raw(port, '/studio-server.json', { headers: { host } })).text);
  assert.equal(info.proxy, false);
  assert.equal(info.token, undefined);
  assert.equal((await raw(port, '/proxy/models', { headers: { host } })).status, 404);
});

test('version numbers agree', async (t) => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
  const { server } = createStudioServer();
  const port = await listen(server);
  t.after(() => close(server));
  assert.equal(JSON.parse((await raw(port, '/studio-server.json', { headers: { host: `localhost:${port}` } })).text).version, pkg.version);
});
