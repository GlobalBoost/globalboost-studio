// The first-visit welcome. Shown once per device, then remembered in the studio's own
// storage (settings.welcomeSeen). It can be opened again from the keyboard shortcuts list.

import { h } from './dom.js';
import { whatYouCanDo } from './shared.js';

let dialog = null;

/**
 * Show the welcome if it has not been dismissed on this device. Returns true if it opened.
 * @param {object} app the studio app object (store, navigate)
 * @param {{force?: boolean}} [options] force: show it even if it was dismissed before
 */
export function showWelcome(app, { force = false } = {}) {
  const { store } = app;
  if (!force && store.get('settings').welcomeSeen) return false;
  if (!dialog) dialog = build(app);
  if (typeof dialog.showModal !== 'function') return false; // a browser without <dialog>
  if (!dialog.open) dialog.showModal();
  return true;
}

function build(app) {
  const { store } = app;

  // Any way of closing counts as dismissal: a button, Esc, or a click on the dimmed area.
  const dismiss = () => store.update('settings', (settings) => ({ ...settings, welcomeSeen: true }));

  const tips = whatYouCanDo(app, { open: false });
  // A tip that opens a tool also closes the welcome.
  tips.addEventListener('click', (event) => event.target.closest('button.link') && element.close('tip'));

  const element = h(
    'dialog',
    { class: 'welcome', 'aria-labelledby': 'welcome-title' },
    h('div', { class: 'welcome-brand', 'aria-hidden': 'true' }, h('b', null, 'GlobalBoost'), h('span', null, 'Studio')),
    h('h2', { id: 'welcome-title' }, 'Run powerful AI models on your own computer.'),
    h('p', { class: 'welcome-lead' }, 'Private. No accounts. No data leaves your machine.'),
    h('p', null, 'Connect Ollama, LM Studio, or any local model, or try the demo.'),
    h(
      'div',
      { class: 'welcome-actions' },
      h('button', { type: 'button', class: 'primary', onClick: () => element.close('demo') }, 'Try the demo'),
      h(
        'button',
        {
          type: 'button',
          onClick: () => {
            element.close('connect');
            app.navigate('connections');
          },
        },
        'Connect your model',
      ),
    ),
    tips,
    h('p', { class: 'welcome-foot' }, 'The demo model is built in and sends nothing anywhere. It makes up sample text so you can try every screen; a real model gives real answers.'),
    h('button', { type: 'button', class: 'quiet welcome-close', 'aria-label': 'Close the welcome', onClick: () => element.close() }, '×'),
  );
  element.addEventListener('close', dismiss);
  element.addEventListener('cancel', dismiss);
  element.addEventListener('click', (event) => event.target === element && element.close());
  document.body.appendChild(element);
  return element;
}
