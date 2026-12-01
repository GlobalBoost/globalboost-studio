// Write: a page plus a model that offers two versions of the next paragraph. You pick one,
// ask for new ones, or step back. Works best with raw text completion, and falls back to
// chat-style models automatically.

import { ApiError } from '../core/api.js';
import { splitReasoning } from '../core/markdown.js';
import { contextWindow, continuationMessages, joinText, splitContinuation, wordCount } from '../core/paragraphs.js';
import { isAbort } from '../core/util.js';
import { fill, h } from './dom.js';
import { copyText, demoNotice, downloadFile, errorNote, field, findConnection, modelPicker, plainError } from './shared.js';

const SIDES = ['Left', 'Right'];
const NO_COMPLETIONS = new Set([400, 404, 405, 422, 501]);

export function mountWrite(app, root) {
  const { store, api } = app;
  let prefs = store.get('writer');
  const chatOnly = new Set(); // connections found not to offer raw completion, remembered for this visit
  const undoStack = [];
  /** @type {{before: string, after: string, options: object[], controllers: AbortController[], usedChat: boolean}|null} */
  let session = null;
  let frame = 0;
  let saveTimer = 0;
  let lastCursor = null; // where the cursor was when the page last had focus

  const setPrefs = (change) => {
    prefs = { ...prefs, ...change };
    store.set('writer', prefs);
  };

  const page = h('textarea', {
    class: 'page',
    value: prefs.text,
    spellcheck: 'true',
    placeholder: 'Start writing here, or leave the page empty and ask for an opening.',
    'aria-label': 'Your text',
    onInput: () => {
      updateCount();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => setPrefs({ text: page.value }), 400);
    },
    onKeydown: (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        suggest();
      }
    },
    onBlur: () => {
      lastCursor = page.selectionStart;
    },
  });

  const count = h('span', { class: 'count' });
  const updateCount = () => {
    const words = wordCount(page.value);
    count.textContent = `${words} ${words === 1 ? 'word' : 'words'}`;
  };

  // ----- the two takes -----
  const panel = h('div', { class: 'takes-panel', hidden: true, tabIndex: -1, 'aria-label': 'Suggestions for the next paragraph' });

  function renderPanel() {
    if (!session) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    fill(
      panel,
      h(
        'div',
        { class: 'takes', style: { '--count': 2 } },
        session.options.map((option, index) =>
          h(
            'article',
            { class: ['take', 'draft', option.state === 'writing' && 'writing'] },
            h('header', null, h('span', { class: 'letter' }, SIDES[index])),
            option.error ? errorNote(option.error) : option.body ? h('p', { class: 'draft-text' }, option.body) : h('p', { class: 'waiting' }, 'Waiting for the first words'),
            h('button', { type: 'button', class: 'primary', disabled: !option.body || Boolean(option.error), onClick: () => choose(index) }, `Use ${SIDES[index].toLowerCase()}`),
          ),
        ),
      ),
      h(
        'div',
        { class: 'take-controls' },
        h('button', { type: 'button', onClick: suggest }, 'New suggestions'),
        h('button', { type: 'button', disabled: !undoStack.length, onClick: stepBack }, 'Undo last pick'),
        h('button', { type: 'button', class: 'quiet', onClick: close }, 'Back to editing'),
        h('p', { class: 'keys' }, key('←'), ' use left ', key('→'), ' use right ', key('↓'), ' new suggestions ', key('↑'), ' undo last pick ', key('Esc'), ' back to editing'),
      ),
    );
  }

  const key = (label) => h('kbd', null, label);

  function scheduleRender() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderPanel();
    });
  }

  function abortAll() {
    session?.controllers.forEach((c) => c.abort());
  }

  async function writeOption(option, index, connection) {
    const controller = session.controllers[index];
    const mine = session;
    const onText = (raw, forceNew) => {
      const part = splitContinuation(raw);
      option.lead = forceNew ? '\n\n' : part.lead;
      option.body = part.body;
      if (part.done) controller.abort();
      if (session === mine) scheduleRender();
    };

    const viaChat = async () => {
      mine.usedChat = true;
      let raw = '';
      await api.chatStream(
        connection,
        { model: prefs.model, messages: continuationMessages(mine.before), temperature: prefs.temperature, maxTokens: 600 },
        { signal: controller.signal, onDelta: (delta) => onText(splitReasoning((raw += delta.text)).answer, true) },
      );
    };

    const viaCompletion = async () => {
      let raw = '';
      await api.completionStream(
        connection,
        { model: prefs.model, prompt: contextWindow(mine.before), temperature: prefs.temperature, maxTokens: 400, seed: Math.floor(Math.random() * 2 ** 31) },
        { signal: controller.signal, onDelta: (delta) => onText((raw += delta.text), false) },
      );
    };

    try {
      if (prefs.mode === 'chat' || (prefs.mode === 'auto' && chatOnly.has(connection.id))) {
        await viaChat();
      } else {
        try {
          await viaCompletion();
        } catch (error) {
          const unsupported = error instanceof ApiError && NO_COMPLETIONS.has(error.status);
          if (prefs.mode !== 'auto' || !unsupported) throw error;
          chatOnly.add(connection.id);
          await viaChat();
        }
      }
    } catch (error) {
      if (!isAbort(error)) option.error = plainError(error);
    } finally {
      option.state = 'done';
      if (session === mine) scheduleRender();
    }
  }

  /** Ask for two versions of the paragraph that follows the cursor. */
  async function suggest() {
    if (!prefs.model) return app.toast('Choose a model first.', 'error');
    abortAll();
    const cursor = session ? session.before.length : document.activeElement === page ? page.selectionStart : Math.min(lastCursor ?? page.value.length, page.value.length);
    const text = page.value;
    session = {
      before: text.slice(0, cursor),
      after: text.slice(cursor),
      usedChat: false,
      controllers: [new AbortController(), new AbortController()],
      options: [0, 1].map(() => ({ lead: '', body: '', state: 'writing', error: null })),
    };
    page.readOnly = true;
    renderPanel();
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'nearest' });

    const mine = session;
    const connection = findConnection(app, prefs.connectionId);
    const endLive = app.live(`${prefs.model} is drafting two versions`);
    await Promise.all(mine.options.map((option, index) => writeOption(option, index, connection)));
    endLive();
  }

  function choose(index) {
    const option = session?.options[index];
    if (!option?.body || option.error) return;
    abortAll();
    const insertion = joinText(session.before, option, { forceNewParagraph: session.usedChat });
    const before = session.before + insertion;
    undoStack.push({ start: session.before.length, text: insertion });
    page.value = before + session.after;
    setPrefs({ text: page.value });
    updateCount();
    session = { ...session, before };
    page.scrollTop = page.scrollHeight;
    if (prefs.keepGoing) suggest();
    else close();
  }

  function stepBack() {
    const last = undoStack.pop();
    if (!last) return;
    abortAll();
    const text = page.value;
    if (text.slice(last.start, last.start + last.text.length) === last.text) {
      page.value = text.slice(0, last.start) + text.slice(last.start + last.text.length);
      setPrefs({ text: page.value });
      updateCount();
      if (session) session = { ...session, before: page.value.slice(0, last.start), after: page.value.slice(last.start) };
    }
    if (session) suggest();
  }

  function close() {
    abortAll();
    const cursor = session?.before.length ?? page.value.length;
    session = null;
    page.readOnly = false;
    renderPanel();
    page.focus();
    page.setSelectionRange(cursor, cursor);
  }

  function onKey(event) {
    if (!session || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea:not(.page)')) return;
    const actions = { ArrowLeft: () => choose(0), ArrowRight: () => choose(1), ArrowDown: suggest, ArrowUp: stepBack, Escape: close, 1: () => choose(0), 2: () => choose(1) };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }
  document.addEventListener('keydown', onKey);

  const modeSelect = h(
    'select',
    { 'aria-label': 'How to ask the model', onChange: (e) => setPrefs({ mode: e.target.value }) },
    [
      ['auto', 'Automatic'],
      ['completion', 'Raw continuation'],
      ['chat', 'Chat instructions'],
    ].map(([value, label]) => h('option', { value, selected: prefs.mode === value }, label)),
  );

  const notice = h('div');
  const renderNotice = () => fill(notice, demoNotice(app, prefs.connectionId));

  fill(
    root,
    h(
      'section',
      { class: 'tool write' },
      h(
        'div',
        { class: 'stage' },
        h(
          'header',
          { class: 'toolbar' },
          h('h1', null, 'Write'),
          modelPicker(app, prefs, (value) => {
            setPrefs(value);
            renderNotice();
          }),
          count,
          h('button', { type: 'button', class: 'quiet', onClick: () => copyText(page.value) }, 'Copy'),
          h('button', { type: 'button', class: 'quiet', onClick: () => downloadFile('draft.txt', page.value) }, 'Save as text'),
        ),
        h(
          'details',
          { class: 'options' },
          h('summary', null, 'Options'),
          h(
            'div',
            { class: 'options-body' },
            field('How to ask the model', modeSelect, 'Raw continuation suits base and local models and keeps your voice best. Chat instructions suit hosted assistants. Automatic tries the first and falls back to the second.'),
            field('Temperature', h('input', { type: 'number', min: '0', max: '2', step: '0.1', value: prefs.temperature, onChange: (e) => setPrefs({ temperature: Number(e.target.value) }) }), 'Higher values make the two versions differ more.'),
            h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: prefs.keepGoing, onChange: (e) => setPrefs({ keepGoing: e.target.checked }) }), h('span', null, 'After each pick, suggest the next paragraph straight away')),
          ),
        ),
        notice,
        page,
        h(
          'div',
          { class: 'write-actions' },
          h('button', { type: 'button', class: 'primary', onClick: suggest }, 'Suggest the next paragraph'),
          h('span', { class: 'field-hint' }, 'or press ', key('Ctrl'), ' + ', key('Enter'), ' while writing. The paragraph continues from your cursor.'),
        ),
        panel,
      ),
    ),
  );

  updateCount();
  renderNotice();

  return () => {
    document.removeEventListener('keydown', onKey);
    abortAll();
    clearTimeout(saveTimer);
    if (page.value !== prefs.text) setPrefs({ text: page.value });
    if (frame) cancelAnimationFrame(frame);
  };
}
