// Interface pieces used by more than one screen.

import { isDemo } from '../core/api.js';
import { confidenceBand, entropyBits, toProbability } from '../core/logprobs.js';
import { parseMarkdown } from '../core/markdown.js';
import { fill, h } from './dom.js';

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
  const listId = 'models-' + Math.random().toString(36).slice(2);
  const state = { connectionId: findConnection(app, value.connectionId).id, model: value.model ?? '' };
  const status = h('span', { class: 'picker-status' });
  const datalist = h('datalist', { id: listId });

  const connectionSelect = h(
    'select',
    {
      'aria-label': 'Connection',
      onChange: () => {
        state.connectionId = connectionSelect.value;
        state.model = '';
        modelInput.value = '';
        emit();
        loadModels(true);
      },
    },
    app.store.get('connections').map((c) => h('option', { value: c.id, selected: c.id === state.connectionId }, c.name)),
  );

  const modelInput = h('input', {
    type: 'text',
    list: listId,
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

  function emit() {
    onChange({ ...state });
  }

  async function loadModels(pickFirst) {
    const connection = findConnection(app, state.connectionId);
    status.textContent = '';
    try {
      const models = await app.models(connection);
      fill(datalist, models.map((m) => h('option', { value: m })));
      if (pickFirst && !state.model && models.length) {
        state.model = models[0];
        modelInput.value = models[0];
        emit();
      }
      if (!models.length) status.textContent = 'No models listed. Type a model name.';
    } catch {
      fill(datalist);
      status.textContent = 'Could not list models. Type a name, or check Connections.';
    }
  }

  loadModels(!state.model);
  return h('div', { class: 'picker' }, connectionSelect, modelInput, datalist, status);
}

/** Note shown wherever the demo model is selected, so nobody mistakes it for a real one. */
export function demoNotice(app, connectionId) {
  if (!isDemo(findConnection(app, connectionId))) return null;
  return h(
    'p',
    { class: 'demo-notice' },
    'You are using the demo model. It produces sample text and random answers, not real ones. ',
    h('button', { class: 'link', type: 'button', onClick: () => app.navigate('connections') }, 'Connect your own model'),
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
