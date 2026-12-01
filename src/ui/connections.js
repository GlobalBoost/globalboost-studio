// Connections: where your models live. The studio talks only to the addresses listed here.
// Also holds backup, restore and erase, since those are about what is stored on this device.

import { PRESETS, isDemo, isLocalAddress, normalizeBaseUrl } from '../core/api.js';
import { uid } from '../core/util.js';
import { fill, h } from './dom.js';
import { downloadFile, errorNote, field } from './shared.js';

export function mountConnections(app, root) {
  const { store, api } = app;
  const connections = store.get('connections');
  const save = () => {
    store.set('connections', connections);
    app.forgetModels();
  };

  const list = h('div', { class: 'connection-list' });

  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  }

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
    const result = h('div', { class: 'test-result' });
    const notes = h('div');
    const renderNotes = () => fill(notes, privacyNote(connection), mixedContentNote(connection));

    if (isDemo(connection)) {
      return h(
        'fieldset',
        { class: 'connection demo' },
        h('legend', null, connection.name),
        h('p', null, 'A stand-in that ships with the studio so every tool can be tried straight away. It is not an AI model: its text is canned and its yes or no answers are random. Nothing is sent anywhere.'),
      );
    }

    async function test() {
      fill(result, h('p', { class: 'waiting' }, 'Asking the server for its models'));
      try {
        app.forgetModels();
        const models = await api.listModels(connection);
        fill(result, h('p', { class: 'ok' }, models.length ? `Connected. ${models.length} ${models.length === 1 ? 'model' : 'models'} available: ${models.slice(0, 6).join(', ')}${models.length > 6 ? ' and more' : ''}.` : 'Connected, but the server listed no models. You can still type a model name by hand.'));
      } catch (error) {
        fill(result, errorNote(error));
      }
    }

    renderNotes();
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
              },
            }),
            h('span', null, 'Send requests through the local studio server'),
          )
        : null,
      api.canRelay() ? h('p', { class: 'field-hint' }, 'Tick this if the test fails with a note about browser requests. The local server passes your request along, which sidesteps the browser restriction (CORS).') : null,
      notes,
      h(
        'div',
        { class: 'trigger-actions' },
        h('button', { type: 'button', onClick: test }, 'Test the connection'),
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
            },
          },
          'Remove',
        ),
      ),
      result,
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
        h('p', { class: 'lede' }, 'Point the studio at a model server you run, such as Ollama, llama.cpp or LM Studio, or at any service with an OpenAI-compatible address. The studio contacts these addresses and nothing else. There are no accounts, no analytics and no outside scripts.'),
        h('div', { class: 'add-row' }, presetSelect, h('button', { type: 'button', class: 'primary', onClick: add }, 'Add a connection')),
        list,
        h('h2', { class: 'section-title' }, 'Your data'),
        h('p', { class: 'lede' }, 'Chats, drafts, surveys, triggers and connections are kept in this browser on this device. Clearing the browser\'s site data removes them, so make a backup of anything you want to keep.'),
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
  return () => {};
}
