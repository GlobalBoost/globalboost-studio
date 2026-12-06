// Interface pieces used by more than one screen.

import { isDemo, isLocalAddress, normalizeBaseUrl } from '../core/api.js';
import { confidenceBand, entropyBits, toProbability } from '../core/logprobs.js';
import { parseMarkdown } from '../core/markdown.js';
import { fill, h, icon } from './dom.js';

/** Show a short message at the bottom of the screen. */
export function toast(message, kind = 'info') {
  let stack = document.querySelector('.toasts');
  if (!stack) {
    stack = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(stack);
  }
  const note = h('div', { class: ['toast', kind] }, message);
  stack.appendChild(note);
  setTimeout(() => note.remove(), kind === 'error' ? 7000 : 3500);
}

/** Save text as a file through the browser's download mechanism. */
export function downloadFile(name, content, type = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: name });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    toast('Copying was blocked by the browser. Select the text and copy it by hand.', 'error');
  }
}

/** A labeled form control. */
export function field(label, control, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, hint ? h('span', { class: 'field-hint' }, hint) : null);
}

/** Turn an error into a readable note with a suggestion when there is one. */
export function errorNote(error) {
  return h(
    'div',
    { class: 'error-note', role: 'alert' },
    h('p', null, error?.message || 'Something went wrong.'),
    error?.hint ? h('p', { class: 'error-hint' }, error.hint) : null,
  );
}

export const plainError = (error) => ({ message: error?.message || 'Something went wrong.', hint: error?.hint });

export const findConnection = (app, id) => {
  const list = app.store.get('connections');
  return list.find((c) => c.id === id) ?? list[0];
};

/**
 * Connection and model chooser. Calls onChange({ connectionId, model }) on every change.
 * @param {object} app
 * @param {{connectionId: string, model: string}} value
 * @param {(value: {connectionId: string, model: string}) => void} onChange
 * @param {{label?: string}} [options]
 */
export function modelPicker(app, value, onChange, { label = 'Model' } = {}) {
  const TYPE_A_NAME = '\u0000type';
  const state = { connectionId: findConnection(app, value.connectionId).id, model: value.model ?? '' };
  const status = h('span', { class: 'picker-status' });
  let typing = false;

  const emit = () => onChange({ ...state });

  const connectionSelect = h(
    'select',
    {
      'aria-label': 'Connection',
      onChange: () => {
        state.connectionId = connectionSelect.value;
        state.model = '';
        typing = false;
        emit();
        loadModels();
      },
    },
    app.store.get('connections').map((c) => h('option', { value: c.id, selected: c.id === state.connectionId }, c.name)),
  );

  // A real dropdown always shows every model the server offers. The text box appears only
  // when the server lists nothing, or when the person chooses to type a name.
  const modelSelect = h('select', {
    class: 'model-select',
    'aria-label': label,
    onChange: () => {
      if (modelSelect.value === TYPE_A_NAME) {
        typing = true;
        show();
        modelInput.focus();
        modelInput.select();
        return;
      }
      state.model = modelSelect.value;
      emit();
    },
  });

  const modelInput = h('input', {
    type: 'text',
    class: 'model-input',
    value: state.model,
    placeholder: 'model name',
    'aria-label': label,
    spellcheck: 'false',
    autocomplete: 'off',
    onChange: () => {
      state.model = modelInput.value.trim();
      emit();
    },
  });

  const backToList = h(
    'button',
    {
      type: 'button',
      class: 'quiet',
      onClick: () => {
        typing = false;
        loadModels();
      },
    },
    'Show the list',
  );

  let listed = [];

  function show() {
    const useList = listed.length > 0 && !typing;
    modelSelect.hidden = !useList;
    modelInput.hidden = useList;
    backToList.hidden = useList || !listed.length;
    if (useList) {
      const names = state.model && !listed.includes(state.model) ? [state.model, ...listed] : listed;
      fill(modelSelect, names.map((m) => h('option', { value: m, selected: m === state.model }, m)), h('option', { value: TYPE_A_NAME }, 'Other (type a name)'));
    } else {
      modelInput.value = state.model;
    }
  }

  async function loadModels() {
    const connection = findConnection(app, state.connectionId);
    status.textContent = '';
    try {
      listed = await app.models(connection);
      if (!state.model && listed.length) {
        state.model = listed[0];
        emit();
      }
      if (!listed.length) status.textContent = 'No models listed. Type a model name.';
    } catch {
      listed = [];
      status.textContent = 'Could not list models. Type a name, or check Connections.';
    }
    show();
  }

  show();
  loadModels();
  const root = h('div', { class: 'picker' }, connectionSelect, modelSelect, modelInput, backToList, status);
  // When a model is downloaded or a connection changes, refresh. Pickers that have left the
  // screen stop listening.
  const off = app.on('models-changed', () => (root.isConnected ? loadModels() : off()));
  return root;
}

/** Context lengths offered in the settings. null leaves the choice to the server. */
export const CONTEXT_CHOICES = [null, 2048, 4096, 8192, 16384, 32768, 65536, 131072];

/**
 * The three generation settings shown wherever a model is used: temperature, top-p and
 * context length. Calls onChange with only the value that changed.
 * @param {{temperature: number, topP: number|null, contextLength: number|null}} values
 */
export function samplingControls(values, onChange) {
  const temperature = h('input', {
    type: 'number',
    min: '0',
    max: '2',
    step: '0.1',
    value: values.temperature,
    title: 'Lower is steadier, higher is more varied',
    onChange: () => {
      const value = Math.min(2, Math.max(0, Number(temperature.value)));
      temperature.value = Number.isFinite(value) ? value : 0.7;
      onChange({ temperature: Number(temperature.value) });
    },
  });
  const topP = h('input', {
    type: 'number',
    min: '0',
    max: '1',
    step: '0.05',
    value: values.topP ?? '',
    placeholder: 'auto',
    title: 'Limits word choices to the most likely share. Leave empty for the server default.',
    onChange: () => {
      const blank = topP.value.trim() === '';
      const value = Math.min(1, Math.max(0, Number(topP.value)));
      if (!blank) topP.value = Number.isFinite(value) ? value : '';
      onChange({ topP: blank || !Number.isFinite(value) ? null : value });
    },
  });
  const context = h(
    'select',
    {
      title: 'How much text the model can take in at once, in tokens',
      onChange: () => onChange({ contextLength: context.value ? Number(context.value) : null }),
    },
    [...new Set([...CONTEXT_CHOICES, values.contextLength ?? null])]
      .sort((a, b) => (a ?? 0) - (b ?? 0))
      .map((size) => h('option', { value: size ?? '', selected: size === (values.contextLength ?? null) }, size ? `${size.toLocaleString('en-US')} tokens` : 'Server default')),
  );
  return h(
    'div',
    { class: 'dials' },
    h('label', null, h('span', null, 'Temperature'), temperature),
    h('label', null, h('span', null, 'Top-p'), topP),
    h('label', null, h('span', null, 'Context length'), context),
  );
}

/** Note shown wherever the demo model is selected, so nobody mistakes it for a real one. */
export function demoNotice(app, connectionId) {
  if (!isDemo(findConnection(app, connectionId))) return null;
  return h(
    'div',
    { class: 'demo-notice', role: 'note' },
    h('p', null, h('strong', null, 'You’re using the demo model (sample text only).'), ' Connect a real local model to unlock full power and privacy.'),
    h('button', { class: 'primary', type: 'button', onClick: () => app.navigate('connections') }, 'Connect a model'),
  );
}

/**
 * Where a connection sends messages: nowhere (demo), this device or the local network, or a
 * remote server. Used for the privacy badge and the privacy line.
 * @returns {{kind: 'demo'|'local'|'remote', host: string}}
 */
export function privacyOf(connection) {
  if (!connection || isDemo(connection)) return { kind: 'demo', host: '' };
  const url = normalizeBaseUrl(connection.baseUrl);
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    // An address that is not valid yet. Treated as local until it is fixed.
  }
  return { kind: !url || isLocalAddress(url) ? 'local' : 'remote', host };
}

/** A small pill that says where messages go: "Local & Private", "Demo" or "Remote". */
export function privacyBadge(connection) {
  const { kind, host } = privacyOf(connection);
  const label = kind === 'remote' ? 'Remote' : kind === 'demo' ? 'Demo, nothing sent' : 'Local & Private';
  const title = kind === 'remote' ? `Messages leave your device and go to ${host || 'that server'}.` : kind === 'demo' ? 'The demo model sends nothing anywhere.' : 'On this device or your own network. Messages stay with you.';
  return h('span', { class: ['privacy-badge', kind], title }, h('i', { 'aria-hidden': 'true' }), label);
}

/** The full sentence behind the badge, as a line with a colored edge. */
export function privacyLine(connection) {
  const { kind, host } = privacyOf(connection);
  if (kind === 'remote') return h('p', { class: 'privacy remote' }, h('strong', null, 'Remote.'), ` Messages sent through this connection leave your device and go to ${host || 'that server'}.`);
  if (kind === 'demo') return h('p', { class: 'privacy local' }, h('strong', null, 'Local & Private.'), ' The demo model runs inside this page and sends nothing anywhere.');
  return h('p', { class: 'privacy local' }, h('strong', null, 'Local & Private.'), ' On this device or your own network. Messages stay with you.');
}

/** The things the studio can do, as a short list. Shown in the welcome and on an empty chat. */
export const HIGHLIGHTS = [
  ['chat', 'Private local chat', 'Talk to a model on your own machine. Nothing you type leaves it.'],
  ['compare', 'Blind model comparison', 'Several models answer the same message as A, B and C. You pick the best before you see the names.'],
  ['write', 'Two-option writing', 'Two versions of the next paragraph at a time, chosen with the arrow keys.'],
  ['documents', 'Document questions', 'Attach a PDF or text file and ask about it. The file is read here in your browser and stays local.'],
  ['maps', 'World belief maps', 'Ask one yes or no question about every country and see the answers on a map.'],
  ['tools', 'Tools', 'Web search and files in one folder, when you run the local server. You are asked before anything is written.'],
  ['rooms', 'Boostr rooms', 'Public rooms where people join to help each other, and private rooms for the people you invite. Every member keeps their own model on their own machine.'],
];

/**
 * A collapsible "What you can do" list.
 * @param {object} app
 * @param {{open?: boolean, heading?: string}} [options]
 */
export function whatYouCanDo(app, { open = false, heading = 'What you can do' } = {}) {
  const go = (view) => () => app.navigate(view);
  return h(
    'details',
    { class: 'tips', open: open || undefined },
    h('summary', null, heading),
    h(
      'ul',
      null,
      HIGHLIGHTS.map(([view, title, text]) =>
        h(
          'li',
          null,
          icon(view === 'documents' ? 'chat' : view === 'tools' ? 'triggers' : view, 18),
          h('div', null, h('button', { type: 'button', class: 'link', onClick: go(view === 'documents' ? 'chat' : view === 'tools' ? 'triggers' : view) }, title), h('p', null, text)),
        ),
      ),
    ),
  );
}

function renderInline(nodes) {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text':
        return node.text;
      case 'break':
        return h('br');
      case 'code':
        return h('code', null, node.text);
      case 'strong':
        return h('strong', null, renderInline(node.children));
      case 'em':
        return h('em', null, renderInline(node.children));
      case 'link':
        return h('a', { href: node.href, target: '_blank', rel: 'noopener noreferrer' }, renderInline(node.children));
      default:
        return null;
    }
  });
}

function renderBlocks(blocks) {
  return blocks.map((block) => {
    switch (block.type) {
      case 'heading':
        return h('h' + Math.min(6, block.level + 2), null, renderInline(block.children));
      case 'paragraph':
        return h('p', null, renderInline(block.children));
      case 'code':
        return h('pre', null, h('code', null, block.text));
      case 'rule':
        return h('hr');
      case 'quote':
        return h('blockquote', null, renderBlocks(block.children));
      case 'list':
        return h(
          block.ordered ? 'ol' : 'ul',
          block.ordered && block.start !== 1 ? { start: block.start } : null,
          block.items.map((item) => h('li', item.depth ? { style: { marginLeft: `${item.depth * 1.25}em` } } : null, renderInline(item.children))),
        );
      default:
        return null;
    }
  });
}

/** Render model text as formatted content. */
export function markdown(text) {
  return h('div', { class: 'prose' }, renderBlocks(parseMarkdown(text)));
}

/**
 * Render a reply token by token, shaded by how likely the model found each one.
 * Selecting a token lists the alternatives the model considered.
 */
export function tokenView(tokens) {
  const detail = h('div', { class: 'token-detail' }, 'Select a word to see what else the model considered.');

  const spans = tokens.flatMap((token) => {
    const probability = toProbability(token.logprob);

    function show() {
      const rows = (token.top.length ? token.top : [token]).slice(0, 5).map((alt) => {
        const p = toProbability(alt.logprob);
        return h('li', null, h('code', null, JSON.stringify(alt.token)), h('span', { class: 'bar', style: { '--share': `${Math.round(p * 100)}%` } }), h('span', { class: 'share' }, `${(p * 100).toFixed(1)}%`));
      });
      fill(
        detail,
        h('p', null, 'Chosen: ', h('code', null, JSON.stringify(token.token)), ` at ${(probability * 100).toFixed(1)}%. Spread across the listed options: ${entropyBits(token.top).toFixed(2)} bits.`),
        h('ol', { class: 'alternatives' }, rows),
      );
    }

    const piece = (label, extra) =>
      h('button', { type: 'button', class: ['token', `band-${confidenceBand(probability)}`, extra], title: `${Math.round(probability * 100)}% likely`, onClick: show }, label);

    // Line breaks inside a token are drawn as a mark, then applied, so the layout stays readable.
    return token.token
      .split(/(\n+)/)
      .filter(Boolean)
      .flatMap((part) => (part.startsWith('\n') ? [piece('↵'.repeat(part.length), 'newline'), '\n'.repeat(Math.min(part.length, 2))] : [piece(part)]));
  });

  return h(
    'div',
    { class: 'token-view' },
    h('div', { class: 'token-flow' }, spans),
    h('div', { class: 'token-legend' }, 'Shading shows confidence: ', [0, 1, 2, 3, 4].map((band) => h('span', { class: ['token', `band-${band}`] }, ['under 20%', '20 to 45%', '45 to 70%', '70 to 90%', 'over 90%'][band]))),
    detail,
  );
}
