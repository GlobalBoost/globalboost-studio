// Connections: where your models live. The studio talks only to the addresses listed here.
// This screen also finds model servers running on this computer, shows which models are
// installed, downloads more through Ollama, and holds backup, restore and erase.

import { PRESETS, isDemo, isLocalAddress, normalizeBaseUrl, usesOllamaApi } from '../core/api.js';
import { formatBytes, isInstalled } from '../core/ollama.js';
import { isAbort, uid } from '../core/util.js';
import { RECOMMENDED_MODELS } from '../data/recommended-models.js';
import { fill, h } from './dom.js';
import { copyText, downloadFile, errorNote, field } from './shared.js';

const WATCH_INTERVAL_MS = 5000;
const WATCH_FOR_MS = 20 * 60 * 1000;

// Downloads in progress. Kept outside the screen so a large download carries on while you
// use other tools, and is still shown when you come back.
const activeDownloads = new Map();

function startDownload(app, connection, name) {
  const key = `${connection.id}|${name}`;
  if (activeDownloads.has(key)) return activeDownloads.get(key);
  const job = { name, controller: new AbortController(), fraction: 0, label: 'Starting', watchers: new Set(), error: null, done: false };
  activeDownloads.set(key, job);
  const notify = () => job.watchers.forEach((watcher) => watcher(job));
  const endLive = app.live(`Downloading ${name}`);
  app.api.ollama
    .pull(connection, name, {
      signal: job.controller.signal,
      onProgress: (p) => {
        job.fraction = p.fraction;
        job.label = p.total ? `${formatBytes(p.completed) || '0 B'} of ${formatBytes(p.total)}, ${p.status}` : p.status;
        notify();
      },
    })
    .then(() => {
      job.done = true;
      app.toast(`${name} is installed and ready to use.`);
      app.forgetModels();
      app.emit('models-changed');
    })
    .catch((error) => {
      job.error = error;
      if (!isAbort(error) && !job.watchers.size) app.toast(error.message, 'error');
    })
    .finally(() => {
      activeDownloads.delete(key);
      endLive();
      notify();
    });
  return job;
}

export function mountConnections(app, root) {
  const { store, api } = app;
  const connections = store.get('connections');
  const timers = new Set();
  const detach = new Set(); // functions that stop this screen from listening to downloads
  let scan = null;

  const save = () => {
    store.set('connections', connections);
    app.forgetModels();
    app.emit('models-changed');
  };
  const hostOf = (url) => {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  };
  const known = (baseUrl) => connections.some((c) => normalizeBaseUrl(c.baseUrl) === normalizeBaseUrl(baseUrl));

  // ----- servers found on this computer -----
  const found = h('div', { class: 'found' });

  async function lookForServers() {
    scan?.abort();
    scan = new AbortController();
    const { signal } = scan;
    fill(found, h('p', { class: 'waiting' }, 'Looking for model servers on this computer'));
    const local = PRESETS.filter((preset) => preset.local && preset.baseUrl);
    let hits;
    try {
      hits = (await Promise.all(local.map(async (preset) => ({ preset, result: await api.probe(preset.baseUrl, { signal }).catch(() => null) })))).filter((hit) => hit.result);
    } catch {
      return;
    }
    if (signal.aborted) return;
    const fresh = hits.filter((hit) => !known(hit.result.baseUrl));
    fill(
      found,
      fresh.length
        ? fresh.map(({ preset, result }) =>
            h(
              'div',
              { class: 'found-row' },
              h('p', null, h('strong', null, result.ollamaVersion ? 'Ollama' : preset.name), ` is running at ${result.baseUrl} with ${result.models.length} ${result.models.length === 1 ? 'model' : 'models'}.`),
              h(
                'button',
                {
                  type: 'button',
                  class: 'primary',
                  onClick: () => {
                    connections.push({ id: uid(), name: result.ollamaVersion ? 'Ollama' : preset.name, baseUrl: result.baseUrl, apiKey: '', viaProxy: result.viaProxy, ...(result.ollamaVersion ? { kind: 'ollama' } : {}) });
                    save();
                    render();
                    lookForServers();
                  },
                },
                'Add it',
              ),
            ),
          )
        : h('p', { class: 'field-hint' }, hits.length ? 'Every model server found on this computer is already listed below. ' : 'No model server was found on this computer at the usual addresses. Start one, or add an address by hand. ', h('button', { type: 'button', class: 'link', onClick: lookForServers }, 'Look again')),
    );
  }

  // ----- one connection -----
  const list = h('div', { class: 'connection-list' });

  function privacyNote(connection) {
    const url = normalizeBaseUrl(connection.baseUrl);
    if (!url) return null;
    if (isLocalAddress(url)) return h('p', { class: 'privacy local' }, 'On this device or your own network. Messages stay with you.');
    return h('p', { class: 'privacy remote' }, `Messages sent through this connection leave your device and go to ${hostOf(url) || 'that server'}.`);
  }

  function mixedContentNote(connection) {
    const url = normalizeBaseUrl(connection.baseUrl);
    const blocked = location.protocol === 'https:' && /^http:/i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url);
    return blocked ? h('p', { class: 'error-hint' }, 'This page is open over https, and browsers block it from calling an http address on another machine. Run the studio from the local server instead (see the README).') : null;
  }

  function renderCard(connection, index) {
    if (isDemo(connection)) {
      return h(
        'fieldset',
        { class: 'connection demo' },
        h('legend', null, connection.name),
        h('p', null, 'A stand-in that ships with the studio so every tool can be tried straight away. It is not an AI model: its text is canned and its yes or no answers are random. Nothing is sent anywhere.'),
      );
    }

    const result = h('div', { class: 'test-result' });
    const notes = h('div');
    const models = h('div', { class: 'installed' });
    const more = h('div', { class: 'more-models' });
    const renderNotes = () => fill(notes, privacyNote(connection), mixedContentNote(connection));
    let installed = [];
    let isOllama = false;

    /** Ask the server what it has, and show it. Quiet on failure unless asked by the person. */
    async function refresh({ loud = false } = {}) {
      if (!normalizeBaseUrl(connection.baseUrl)) return;
      if (loud) fill(result, h('p', { class: 'waiting' }, 'Asking the server for its models'));
      try {
        app.forgetModels();
        const names = await api.listModels(connection);
        isOllama = Boolean(await api.ollama.version(connection));
        installed = isOllama ? await api.ollama.installed(connection).catch(() => []) : [];
        if (!installed.length) installed = names.map((name) => ({ name, bytes: null, parameters: '' }));
        if (loud) fill(result, h('p', { class: 'ok' }, names.length ? `Connected. ${names.length} ${names.length === 1 ? 'model' : 'models'} available.` : 'Connected, but the server listed no models. You can still type a model name by hand.'));
        renderModels();
        renderMore();
        return true;
      } catch (error) {
        if (loud) fill(result, errorNote(error));
        return false;
      }
    }

    function renderModels() {
      fill(
        models,
        installed.length
          ? [
              h('p', { class: 'field-label' }, isOllama ? 'Installed models' : 'Models on this server'),
              h('ul', { class: 'model-chips' }, installed.map((model) => h('li', null, h('strong', null, model.name), [model.parameters, formatBytes(model.bytes)].filter(Boolean).length ? h('span', { class: 'field-hint' }, ` ${[model.parameters, formatBytes(model.bytes)].filter(Boolean).join(', ')}`) : null))),
            ]
          : null,
      );
    }

    /** After a "copy the command" click, watch for the model to appear so lists refresh by themselves. */
    function watchFor(name) {
      const until = Date.now() + WATCH_FOR_MS;
      const timer = setInterval(async () => {
        if (Date.now() > until || !list.isConnected) {
          clearInterval(timer);
          timers.delete(timer);
          return;
        }
        const now = await api.ollama.installed(connection).catch(() => null);
        if (now && isInstalled(name, now)) {
          clearInterval(timer);
          timers.delete(timer);
          app.toast(`${name} is installed and ready to use.`);
          app.forgetModels();
          app.emit('models-changed');
          refresh();
        }
      }, WATCH_INTERVAL_MS);
      timers.add(timer);
    }

    /** Show a download in `slot` and follow it until it ends. */
    function follow(job, slot) {
      const bar = h('progress', { max: 1, value: job.fraction, 'aria-label': `Download of ${job.name}` });
      const label = h('span', { class: 'field-hint' }, job.label);
      fill(slot, bar, label, h('button', { type: 'button', class: 'quiet', onClick: () => job.controller.abort() }, 'Stop'));
      const watcher = () => {
        if (job.done) {
          stopWatching();
          refresh();
        } else if (job.error) {
          stopWatching();
          fill(slot, isAbort(job.error) ? h('p', { class: 'field-hint' }, 'Download stopped. Ollama keeps what it has, so starting again continues from there.') : errorNote(job.error));
        } else {
          bar.value = job.fraction;
          label.textContent = job.label;
        }
      };
      const stopWatching = () => {
        job.watchers.delete(watcher);
        detach.delete(stopWatching);
      };
      job.watchers.add(watcher);
      detach.add(stopWatching);
    }

    const download = (name, slot) => follow(startDownload(app, connection, name), slot);

    function renderMore() {
      if (!isOllama) return fill(more);
      const other = h('input', { type: 'text', placeholder: 'another model name, for example mistral', spellcheck: 'false', 'aria-label': 'Another model name' });
      const otherSlot = h('div', { class: 'download-slot' });
      fill(
        more,
        h(
          'details',
          { class: 'options', open: installed.length === 0 },
          h('summary', null, 'Get more models'),
          h('p', { class: 'field-hint' }, 'Suggestions for a first model, smallest first. Downloading uses your internet connection and disk space. Sizes are approximate.'),
          h(
            'ul',
            { class: 'recommended' },
            RECOMMENDED_MODELS.map((model) => {
              const slot = h('div', { class: 'download-slot' });
              const have = isInstalled(model.name, installed);
              const command = `ollama pull ${model.name}`;
              const running = activeDownloads.get(`${connection.id}|${model.name}`);
              if (running) follow(running, slot);
              return h(
                'li',
                null,
                h('div', null, h('strong', null, model.name), h('span', { class: 'field-hint' }, ` ${model.size}, needs ${model.memory}`), h('p', null, model.note)),
                have
                  ? h('span', { class: 'ok' }, 'Installed')
                  : h(
                      'div',
                      { class: 'trigger-actions' },
                      h('button', { type: 'button', class: 'primary', onClick: () => download(model.name, slot) }, 'Download'),
                      h(
                        'button',
                        {
                          type: 'button',
                          title: command,
                          onClick: () => {
                            copyText(command);
                            watchFor(model.name);
                          },
                        },
                        'Copy the command',
                      ),
                    ),
                slot,
              );
            }),
          ),
          h(
            'form',
            {
              class: 'add-row',
              onSubmit: (event) => {
                event.preventDefault();
                const name = other.value.trim();
                if (name) download(name, otherSlot);
              },
            },
            other,
            h('button', { type: 'submit' }, 'Download'),
          ),
          otherSlot,
          h('p', { class: 'field-hint' }, 'The full list is in the Ollama library at ollama.com/library.'),
        ),
      );
    }

    renderNotes();
    refresh();
    return h(
      'fieldset',
      { class: 'connection' },
      h('legend', null, connection.name || 'Connection'),
      h(
        'div',
        { class: 'connection-grid' },
        field(
          'Name',
          h('input', {
            type: 'text',
            value: connection.name,
            onChange: (e) => {
              connection.name = e.target.value.trim() || 'Connection';
              save();
            },
          }),
        ),
        field(
          'Address',
          h('input', {
            type: 'url',
            value: connection.baseUrl,
            placeholder: 'http://localhost:11434/v1',
            spellcheck: 'false',
            onChange: (e) => {
              connection.baseUrl = normalizeBaseUrl(e.target.value);
              e.target.value = connection.baseUrl;
              save();
              renderNotes();
              refresh();
            },
          }),
          'The OpenAI-compatible base address, usually ending in /v1.',
        ),
        field(
          'API key',
          h('input', {
            type: 'password',
            value: connection.apiKey,
            autocomplete: 'off',
            placeholder: 'Leave empty for most local servers',
            onChange: (e) => {
              connection.apiKey = e.target.value.trim();
              save();
            },
          }),
          'Stored in this browser only, and left out of backups unless you ask for it.',
        ),
      ),
      api.canRelay()
        ? h(
            'label',
            { class: 'check' },
            h('input', {
              type: 'checkbox',
              checked: connection.viaProxy,
              onChange: (e) => {
                connection.viaProxy = e.target.checked;
                save();
                refresh();
              },
            }),
            h('span', null, 'Send requests through the local studio server', h('span', { class: 'field-hint' }, ' Tick this if the test fails with a note about browser requests (CORS).')),
          )
        : null,
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: usesOllamaApi(connection),
          onChange: (e) => {
            if (e.target.checked) connection.kind = 'ollama';
            else delete connection.kind;
            save();
          },
        }),
        h('span', null, "Use Ollama's own API for chat", h('span', { class: 'field-hint' }, ' Only for Ollama. Needed for the context length setting and for word-by-word confidence.')),
      ),
      notes,
      h(
        'div',
        { class: 'trigger-actions' },
        h('button', { type: 'button', onClick: () => refresh({ loud: true }) }, 'Test the connection'),
        h(
          'button',
          {
            type: 'button',
            class: 'quiet',
            onClick: () => {
              if (!confirm(`Remove the connection "${connection.name}"?`)) return;
              connections.splice(index, 1);
              save();
              render();
              lookForServers();
            },
          },
          'Remove',
        ),
      ),
      result,
      models,
      more,
    );
  }

  function render() {
    fill(list, connections.map(renderCard));
  }

  const presetSelect = h('select', { 'aria-label': 'Kind of server' }, PRESETS.map((preset, i) => h('option', { value: i }, preset.baseUrl ? `${preset.name} (${preset.baseUrl})` : preset.name)));

  function add() {
    const preset = PRESETS[Number(presetSelect.value)] ?? PRESETS[0];
    connections.push({ id: uid(), name: preset.baseUrl ? preset.name : 'My server', baseUrl: preset.baseUrl, apiKey: '', viaProxy: false });
    save();
    render();
    list.lastElementChild?.querySelector('input')?.focus();
  }

  // ----- backup -----
  const includeKeys = h('input', { type: 'checkbox' });
  const fileInput = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    hidden: true,
    onChange: async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      try {
        const restored = store.importAll(JSON.parse(await file.text()));
        app.toast(`Restored ${restored.length} sections. Reloading.`);
        setTimeout(() => location.reload(), 900);
      } catch (error) {
        app.toast(error instanceof SyntaxError ? 'That file could not be read as a backup.' : error.message, 'error');
      }
    },
  });

  function backup() {
    const data = store.exportAll({ includeKeys: includeKeys.checked });
    downloadFile(`globalboost-studio-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
  }

  function erase() {
    if (!confirm('Erase every chat, draft, survey, trigger and connection stored by the studio in this browser? This cannot be undone.')) return;
    store.eraseAll();
    location.reload();
  }

  fill(
    root,
    h(
      'section',
      { class: 'tool connections' },
      h(
        'div',
        { class: 'stage' },
        h('header', { class: 'toolbar' }, h('h1', null, 'Connections')),
        h('p', { class: 'lede' }, 'Point the studio at a model server you run, such as Ollama, llama.cpp or LM Studio, or at any service with an OpenAI-compatible address. The studio contacts these addresses and nothing else, unless you switch on web search for a chat. There are no accounts, no analytics and no outside scripts.'),
        found,
        h('div', { class: 'add-row' }, presetSelect, h('button', { type: 'button', onClick: add }, 'Add a connection by hand')),
        list,
        h('h2', { class: 'section-title' }, 'Your data'),
        h('p', { class: 'lede' }, "Chats, drafts, surveys, triggers and connections are kept in this browser on this device. Clearing the browser's site data removes them, so make a backup of anything you want to keep."),
        h(
          'div',
          { class: 'data-actions' },
          h('button', { type: 'button', onClick: backup }, 'Save a backup file'),
          h('label', { class: 'check' }, includeKeys, h('span', null, 'Include API keys in the backup')),
          h('button', { type: 'button', onClick: () => fileInput.click() }, 'Restore from a backup'),
          fileInput,
          h('button', { type: 'button', class: 'danger', onClick: erase }, 'Erase everything'),
        ),
        h('p', { class: 'about' }, `GlobalBoost Studio ${app.version}. Free software under the MIT license.`),
      ),
    ),
  );

  render();
  lookForServers();

  return () => {
    scan?.abort();
    for (const timer of timers) clearInterval(timer);
    for (const stopWatching of [...detach]) stopWatching();
  };
}
