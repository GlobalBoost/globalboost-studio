// Triggers: describe an event in plain words and attach an action. When triggers are switched
// on in Chat, the model is told about the events and marks the moment one happens. The studio
// then runs your action. The model picks the moment and nothing else.

import { markerFor } from '../core/markers.js';
import { ACTION_TYPES, buildTriggerPrompt, createTrigger, uniqueSlug, usableTriggers } from '../core/triggers.js';
import { runAction, setRoomTint } from './actions.js';
import { fill, h } from './dom.js';
import { field } from './shared.js';

const STARTERS = [
  { name: 'Good news', when: 'you share good news or congratulate the person', action: { type: 'tint', color: '#2e9e6b' } },
  { name: 'Goodbye', when: 'the conversation is clearly ending and you say goodbye', action: { type: 'sound' } },
  { name: 'Needs a human', when: 'the person asks for something you cannot help with', action: { type: 'notify', message: 'The model flagged this one for a person.' } },
];

export function mountTriggers(app, root) {
  const { store, api } = app;
  const triggers = store.get('triggers');
  let prefs = store.get('triggerPrefs');
  const save = () => store.set('triggers', triggers);

  const list = h('div', { class: 'trigger-list' });
  const preview = h('pre', { class: 'prompt-preview' });
  const log = h('ul', { class: 'activity' });

  function renderPreview() {
    const ready = usableTriggers(triggers, prefs);
    preview.textContent = ready.length ? buildTriggerPrompt(ready) : 'Nothing is added to the system prompt until at least one trigger is switched on and has an event description.';
  }

  function renderLog() {
    fill(
      log,
      app.activity.length
        ? app.activity.slice(0, 12).map((entry) => h('li', null, h('time', null, new Date(entry.time).toLocaleTimeString()), ' ', entry.name, entry.test ? ' (test)' : ''))
        : h('li', { class: 'empty' }, 'Nothing has fired in this visit.'),
    );
  }

  function actionFields(trigger) {
    const spec = ACTION_TYPES[trigger.action.type] ?? ACTION_TYPES.notify;
    return spec.fields.map((f) => {
      const current = trigger.action[f.key] ?? f.fallback ?? '';
      const onChange = (e) => {
        trigger.action[f.key] = e.target.value;
        save();
      };
      let control;
      if (f.type === 'select') control = h('select', { onChange }, f.options.map((o) => h('option', { value: o, selected: o === current }, o)));
      else if (f.type === 'color') control = h('input', { type: 'color', value: current, onChange });
      else if (f.type === 'code') control = h('textarea', { rows: 4, class: 'code', spellcheck: 'false', value: current, placeholder: f.placeholder, onChange });
      else control = h('input', { type: 'text', value: current, placeholder: f.placeholder, onChange });
      if (trigger.action[f.key] === undefined && f.fallback) trigger.action[f.key] = f.fallback;
      return field(f.label, control, f.type === 'code' ? 'Runs in an isolated frame that cannot read your chats, settings or keys. It can make network requests. The variable event holds the trigger name and time.' : null);
    });
  }

  function renderList() {
    fill(
      list,
      triggers.length
        ? triggers.map((trigger, index) => {
            const blocked = trigger.action.type === 'script' && !prefs.allowScripts;
            return h(
              'fieldset',
              { class: ['trigger', !trigger.enabled && 'off'] },
              h('legend', null, trigger.name || 'Trigger'),
              h(
                'div',
                { class: 'trigger-grid' },
                field(
                  'Name',
                  h('input', {
                    type: 'text',
                    value: trigger.name,
                    onChange: (e) => {
                      trigger.name = e.target.value.trim() || 'Trigger';
                      trigger.slug = uniqueSlug(trigger.name, triggers, trigger.id);
                      save();
                      renderAll();
                    },
                  }),
                  `Marker the model writes: ${markerFor(trigger.slug)}`,
                ),
                field(
                  'Fire when',
                  h('textarea', {
                    rows: 2,
                    value: trigger.when,
                    placeholder: 'you agree to turn on the lights',
                    onChange: (e) => {
                      trigger.when = e.target.value;
                      save();
                      renderPreview();
                    },
                  }),
                  'Describe the event from the model\'s point of view, as in "you agree to..." or "the person mentions...".',
                ),
                field(
                  'Then',
                  h(
                    'select',
                    {
                      onChange: (e) => {
                        trigger.action = { type: e.target.value };
                        save();
                        renderAll();
                      },
                    },
                    Object.entries(ACTION_TYPES).map(([type, spec]) => h('option', { value: type, selected: type === trigger.action.type }, spec.label)),
                  ),
                ),
                actionFields(trigger),
              ),
              blocked ? h('p', { class: 'error-hint' }, 'This trigger will not run until "Allow my own scripts" is switched on below.') : null,
              h(
                'div',
                { class: 'trigger-actions' },
                h(
                  'label',
                  { class: 'check' },
                  h('input', {
                    type: 'checkbox',
                    checked: trigger.enabled,
                    onChange: (e) => {
                      trigger.enabled = e.target.checked;
                      save();
                      renderAll();
                    },
                  }),
                  h('span', null, 'Switched on'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => {
                      runAction(app, trigger, { test: true });
                      renderLog();
                    },
                  },
                  'Test the action',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'quiet',
                    onClick: () => {
                      if (!confirm(`Delete the trigger "${trigger.name}"?`)) return;
                      triggers.splice(index, 1);
                      save();
                      renderAll();
                    },
                  },
                  'Delete',
                ),
              ),
            );
          })
        : h(
            'div',
            { class: 'blank' },
            h('h2', null, 'Let a reply do something'),
            h('p', null, 'A trigger pairs an event with an action. For example: when the model agrees to turn on the lights, call the address of your smart plug.'),
            h('p', null, 'Add your own, or start from an example and change it.'),
          ),
    );
  }

  /** Settings for the tools a model can call. Which chats may use them is set in Chat. */
  function toolsPanel() {
    const offered = api.serverTools();
    let toolPrefs = store.get('toolPrefs');
    const setPrefs = (change) => {
      toolPrefs = { ...toolPrefs, ...change };
      store.set('toolPrefs', toolPrefs);
    };
    const state = (on, offText) => h('span', { class: on ? 'ok' : 'field-hint' }, on ? 'Available' : offText);
    const noServer = 'Needs the local studio server';
    const searxng = h('input', { type: 'url', value: toolPrefs.searxngUrl, placeholder: 'http://localhost:8888', spellcheck: 'false', onChange: (e) => setPrefs({ searxngUrl: e.target.value.trim() }) });
    return h(
      'section',
      { class: 'tools-panel' },
      h('h2', { class: 'section-title' }, 'Tools'),
      h('p', { class: 'lede' }, 'Tools let a model that supports tool calling do something in the middle of a chat and carry on with the result. Switch them on for a chat under "Instructions, tools and more" in Chat. The local studio server does the work, so tools are not available in the single-file version.'),
      h(
        'fieldset',
        { class: 'trigger' },
        h('legend', null, 'Search the web'),
        h('p', null, state(offered?.search, offered ? 'Switched off when the server was started' : noServer)),
        h(
          'div',
          { class: 'trigger-grid' },
          field(
            'Search engine',
            h('select', { onChange: (e) => setPrefs({ engine: e.target.value }) }, h('option', { value: 'duckduckgo', selected: toolPrefs.engine !== 'searxng' }, 'DuckDuckGo'), h('option', { value: 'searxng', selected: toolPrefs.engine === 'searxng' }, 'SearxNG (your own server)')),
            'DuckDuckGo needs no setup but may turn away automated searches now and then. SearxNG is a search engine you host yourself: dependable, and your search words stay on your own server.',
          ),
          field('SearxNG address', searxng, 'Only used with SearxNG. Its settings must allow the "json" format.'),
        ),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: toolPrefs.askBeforeSearch, onChange: (e) => setPrefs({ askBeforeSearch: e.target.checked }) }), h('span', null, 'Ask me before each search')),
        h('p', { class: 'field-hint' }, 'Search words leave your computer and go to the search engine. Nothing else is sent. Ask first if you chat about private documents, since a model could put their content into a search.'),
      ),
      h(
        'fieldset',
        { class: 'trigger' },
        h('legend', null, 'Files in the workspace folder'),
        h('p', null, state(offered?.files, offered ? 'Switched off when the server was started' : noServer), offered?.workspace ? h('span', { class: 'field-hint' }, ` Folder: ${offered.workspace}`) : null),
        h('p', { class: 'field-hint' }, 'The model can list, read and write text files inside this one folder and nowhere else. Choose another folder by starting the server with --workspace followed by the folder.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: toolPrefs.askBeforeWrite, onChange: (e) => setPrefs({ askBeforeWrite: e.target.checked }) }), h('span', null, 'Ask me before a file is written')),
      ),
      h(
        'fieldset',
        { class: 'trigger' },
        h('legend', null, 'Commands'),
        h('p', null, state(offered?.shell, offered ? 'Off. Start the server with --allow-shell to allow it' : noServer)),
        h('p', { class: 'field-hint' }, 'When allowed, the model can ask to run a command in the workspace folder. Every command is shown to you first and runs only after you allow it. That check cannot be switched off. A command can do anything you could do in a terminal, so allow only what you understand.'),
      ),
    );
  }

  function add(partial) {
    const trigger = createTrigger(partial);
    trigger.slug = uniqueSlug(trigger.name, triggers, trigger.id);
    triggers.push(trigger);
    save();
    renderAll();
  }

  function renderAll() {
    renderList();
    renderPreview();
    renderLog();
  }

  fill(
    root,
    h(
      'section',
      { class: 'tool triggers' },
      h(
        'div',
        { class: 'stage' },
        h('header', { class: 'toolbar' }, h('h1', null, 'Triggers'), h('span', { class: 'grow' }), h('button', { type: 'button', class: 'primary', onClick: () => add({ name: `Trigger ${triggers.length + 1}` }) }, 'Add a trigger')),
        h('p', { class: 'lede' }, 'Triggers run in Chat once you tick "Let the model set off my triggers" under Options there. The model can only choose among the triggers on this page. It cannot write its own actions.'),
        h('p', { class: 'examples' }, 'Start from an example: ', STARTERS.map((starter) => h('button', { type: 'button', class: 'chip', onClick: () => add(structuredClone(starter)) }, starter.name))),
        list,
        toolsPanel(),
        h(
          'details',
          { class: 'options' },
          h('summary', null, 'Scripts and safety'),
          h(
            'div',
            { class: 'options-body' },
            h(
              'label',
              { class: 'check' },
              h('input', {
                type: 'checkbox',
                checked: prefs.allowScripts,
                onChange: (e) => {
                  prefs = { ...prefs, allowScripts: e.target.checked };
                  store.set('triggerPrefs', prefs);
                  renderAll();
                },
              }),
              h('span', null, 'Allow my own scripts'),
            ),
            h('p', { class: 'field-hint' }, 'Only switch this on for scripts you wrote or have read. Scripts run in an isolated frame without access to your chats or keys, but they can send requests to any address. Scripts and web calls that arrive in an imported backup start switched off.'),
            h('button', { type: 'button', onClick: () => setRoomTint(null) }, 'Reset the room color'),
          ),
        ),
        h('details', { class: 'options' }, h('summary', null, 'What the model is told'), h('p', { class: 'field-hint' }, 'This text is added to the system prompt in Chat when triggers are on.'), preview),
        h('h2', { class: 'section-title' }, 'Recent activity'),
        log,
      ),
    ),
  );

  renderAll();
  const timer = setInterval(renderLog, 2000);
  return () => clearInterval(timer);
}
