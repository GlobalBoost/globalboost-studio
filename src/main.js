// Entry point: builds the frame of the app and switches between the tools.

import { createApi } from './core/api.js';
import { createStore, memoryStorage } from './core/store.js';
import { VERSION } from './core/version.js';
import { mountChat } from './ui/chat.js';
import { mountCompare } from './ui/compare.js';
import { mountConnections } from './ui/connections.js';
import { fill, h, icon } from './ui/dom.js';
import { mountMaps } from './ui/maps.js';
import { mountRooms } from './ui/rooms.js';
import { toast } from './ui/shared.js';
import { openShortcuts } from './ui/shortcuts.js';
import { mountTriggers } from './ui/triggers.js';
import { showWelcome } from './ui/welcome.js';
import { mountWrite } from './ui/write.js';


const VIEWS = [
  { id: 'chat', label: 'Chat', mount: mountChat },
  { id: 'compare', label: 'Compare', mount: mountCompare },
  { id: 'write', label: 'Write', mount: mountWrite },
  { id: 'maps', label: 'Maps', mount: mountMaps },
  { id: 'triggers', label: 'Triggers', mount: mountTriggers },
  { id: 'rooms', label: 'Rooms', mount: mountRooms },
  { id: 'connections', label: 'Connections', mount: mountConnections, last: true },
];
const THEMES = ['auto', 'light', 'dark'];
const MODEL_LIST_TTL_MS = 20000;
const THEME_LABELS = { auto: 'Auto', light: 'Light', dark: 'Dark' };

function browserStorage() {
  try {
    const storage = window.localStorage;
    storage.setItem('gbstudio:probe', '1');
    storage.removeItem('gbstudio:probe');
    return storage;
  } catch {
    return null;
  }
}

/** The bundled local server announces itself so the app can offer to relay requests through it. */
async function findLocalServer(api) {
  if (!/^https?:$/.test(location.protocol) || !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;
  try {
    const response = await fetch('studio-server.json', { signal: AbortSignal.timeout(1200) });
    if (response.ok) api.setServerInfo(await response.json());
  } catch {
    // Served by something else. Direct connections still work.
  }
}

async function start() {
  const storage = browserStorage();
  const store = createStore(storage ?? memoryStorage());
  const api = createApi();
  const modelLists = new Map();
  const listeners = new Map();
  let liveCount = 0;
  let warnedFull = false;
  let dispose = null;
  let currentView = null;

  const signalLabel = h('span');
  const signal = h('div', { class: 'signal', role: 'status', hidden: true }, signalLabel);
  const view = h('div', { class: 'view' });
  const navButtons = new Map();

  const app = {
    version: VERSION,
    store,
    api,
    activity: [],
    toast,
    navigate,
    /** Show the signal strip while a model writes. Returns a function to call when it stops. */
    live(label) {
      liveCount++;
      signalLabel.textContent = label;
      signal.hidden = false;
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        if (--liveCount <= 0) {
          liveCount = 0;
          signal.hidden = true;
        }
      };
    },
    /**
     * Model names offered by a connection. Remembered briefly, so several pickers on one
     * screen share a request, yet a model installed a moment ago still shows up.
     */
    models(connection) {
      const key = `${connection.id}|${connection.baseUrl}|${connection.viaProxy}`;
      const cached = modelLists.get(key);
      if (cached && Date.now() - cached.at < MODEL_LIST_TTL_MS) return cached.request;
      const request = api.listModels(connection);
      modelLists.set(key, { request, at: Date.now() });
      request.catch(() => modelLists.delete(key));
      return request;
    },
    forgetModels: () => modelLists.clear(),
    /** Listen for an app-wide event. Returns a function that stops listening. */
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
      return () => listeners.get(name).delete(listener);
    },
    emit(name) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener();
    },
    notifyStorageFull() {
      if (warnedFull) return;
      warnedFull = true;
      toast('This browser has no room left for the studio, so recent work may not be kept. Delete old chats or surveys, or save a backup and erase.', 'error');
    },
  };

  function applyTheme() {
    const theme = store.get('settings').theme;
    if (theme === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    themeButton.lastChild.textContent = THEME_LABELS[theme] ?? THEME_LABELS.auto;
  }

  function navigate(id) {
    const target = VIEWS.find((v) => v.id === id) ?? VIEWS[0];
    if (target.id === currentView) return;
    dispose?.();
    currentView = target.id;
    for (const [viewId, button] of navButtons) {
      if (viewId === target.id) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    store.update('settings', (settings) => ({ ...settings, view: target.id }));
    // Keep a query on the address, such as the join code in an invite link (#/rooms?join=CODE).
    if (!location.hash.startsWith(`#/${target.id}`)) history.replaceState(null, '', `#/${target.id}`);
    document.title = `${target.label} | GlobalBoost Studio`;
    fill(view);
    dispose = target.mount(app, view) ?? null;
  }

  const themeButton = h(
    'button',
    {
      type: 'button',
      class: 'theme-switch',
      title: 'Appearance: follow the system, light or dark',
      onClick: () => {
        const settings = store.get('settings');
        store.set('settings', { ...settings, theme: THEMES[(THEMES.indexOf(settings.theme) + 1) % THEMES.length] });
        applyTheme();
      },
    },
    icon('theme'),
    h('span', null, ''),
  );

  const rail = h(
    'nav',
    { class: 'rail', 'aria-label': 'Tools' },
    h('div', { class: 'brand' }, h('b', null, 'GlobalBoost'), h('span', null, 'Studio')),
    VIEWS.map((v) => {
      const button = h('button', { type: 'button', onClick: () => navigate(v.id) }, icon(v.id), h('span', null, v.label));
      navButtons.set(v.id, button);
      return v.last ? [h('div', { class: 'spacer' }), button] : button;
    }),
    h('button', { type: 'button', class: 'shortcuts-button', title: 'Keyboard shortcuts (press ?)', onClick: () => openShortcuts(app) }, icon('keys'), h('span', null, 'Shortcuts')),
    themeButton,
    // Plain links to the rest of GlobalBoost. They open in a new tab and load nothing into the studio.
    h(
      'div',
      { class: 'rail-links' },
      h('a', { href: 'https://globalboost.ai', target: '_blank', rel: 'noopener noreferrer', title: 'GlobalBoost: the chain, Boostr, Connect and the events' }, 'GlobalBoost.ai'),
      h('a', { href: 'https://github.com/GlobalBoost/globalboost-studio', target: '_blank', rel: 'noopener noreferrer', title: 'Source code, MIT license' }, 'Source'),
    ),
  );

  document.addEventListener('keydown', (event) => {
    const typing = event.target instanceof HTMLElement && event.target.closest('input, textarea, select');
    if (event.key === '?' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      openShortcuts(app);
    } else if (event.altKey && !event.ctrlKey && !event.metaKey && /^Digit[1-7]$/.test(event.code)) {
      event.preventDefault();
      navigate(VIEWS[Number(event.code.slice(5)) - 1].id);
    }
  });

  fill(document.getElementById('app'), h('div', { class: 'app' }, rail, h('main', { class: 'main' }, signal, view)));
  applyTheme();

  await findLocalServer(api);

  // The tool id is the part before any query, so #/rooms?join=CODE opens Rooms.
  const fromHash = () => location.hash.replace(/^#\/?/, '').split('?')[0];
  window.addEventListener('hashchange', () => navigate(fromHash()));
  navigate(fromHash() || store.get('settings').view);

  // First visit on this device: a short welcome, shown once. An invite link skips it so the room opens first.
  if (!fromHash().startsWith('rooms')) showWelcome(app);

  if (!storage) toast('This browser is blocking storage for this page, so nothing will be remembered after you close it.', 'error');
}

start();
