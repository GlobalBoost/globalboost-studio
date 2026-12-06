// Everything the studio remembers lives in the browser's own storage on this device.
// Nothing is sent anywhere. This module wraps that storage with defaults, change
// notifications, and export and import.

import { cleanSettings, defaultChatSettings } from './chatfile.js';
import { sanitizeImportedRooms, withStarterRooms } from './rooms.js';
import { sanitizeImportedTriggers } from './triggers.js';

export const DEMO_CONNECTION_ID = 'demo';
export const EXPORT_FORMAT = 'globalboost-studio/1';

/** Keys the studio stores, with the value each one starts from. */
export function defaults() {
  return {
    connections: [
      { id: DEMO_CONNECTION_ID, name: 'Demo model (simulated)', baseUrl: 'demo://local', apiKey: '', viaProxy: false },
    ],
    // welcomeSeen: the first-visit welcome has been dismissed on this device.
    settings: { theme: 'auto', view: 'chat', welcomeSeen: false },
    chats: [],
    // Settings a new chat starts from, and which chat is open. Each chat keeps its own copy.
    chatPrefs: { activeChatId: null, defaults: defaultChatSettings() },
    contenders: [],
    arena: { rounds: [], reveal: false, blind: true, systemPrompt: '', temperature: 0.7, topP: null, contextLength: null },
    // How tools behave everywhere. Which tools a chat may use is part of that chat's settings.
    toolPrefs: { engine: 'duckduckgo', searxngUrl: '', askBeforeSearch: false, askBeforeWrite: true },
    writer: { text: '', connectionId: DEMO_CONNECTION_ID, model: 'demo-thorough', mode: 'auto', temperature: 0.9, keepGoing: true },
    triggers: [],
    triggerPrefs: { allowScripts: false },
    survey: { template: 'Does [country] have a coastline?', connectionId: DEMO_CONNECTION_ID, model: 'demo-brief', concurrency: 4, recordLean: false },
    surveyRuns: [],
    // Boostr rooms (preview): public and private rooms, kept on this device. See core/rooms.js.
    rooms: withStarterRooms([]),
  };
}

const KEYS = Object.keys(defaults());

/**
 * @param {Storage} storage localStorage, or anything with getItem, setItem and removeItem
 * @param {string} [prefix] namespace for the stored keys
 */
export function createStore(storage, prefix = 'gbstudio:') {
  const cache = new Map();
  const listeners = new Map();
  const base = defaults();

  function get(key) {
    if (cache.has(key)) return cache.get(key);
    let value = structuredClone(base[key]);
    try {
      const raw = storage.getItem(prefix + key);
      if (raw != null) {
        const parsed = JSON.parse(raw);
        // Merge plain objects with defaults so new settings appear after an upgrade.
        value = isPlainObject(value) && isPlainObject(parsed) ? { ...value, ...parsed } : parsed;
      }
    } catch {
      // Unreadable data falls back to the default rather than breaking the app.
    }
    cache.set(key, value);
    return value;
  }

  function set(key, value) {
    cache.set(key, value);
    let saved = true;
    try {
      storage.setItem(prefix + key, JSON.stringify(value));
    } catch {
      saved = false; // Storage is full or blocked. The value still works for this session.
    }
    for (const listener of listeners.get(key) ?? []) listener(value);
    return saved;
  }

  /** Change a value in place with a function, then save it. */
  function update(key, change) {
    const value = get(key);
    const result = change(value);
    return set(key, result === undefined ? value : result);
  }

  function subscribe(key, listener) {
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(listener);
    return () => listeners.get(key).delete(listener);
  }

  /** Bundle everything into one object for a backup file. API keys are left out unless asked for. */
  function exportAll({ includeKeys = false } = {}) {
    const data = {};
    for (const key of KEYS) data[key] = structuredClone(get(key));
    if (!includeKeys) data.connections = data.connections.map((c) => ({ ...c, apiKey: '' }));
    return { format: EXPORT_FORMAT, exportedAt: new Date().toISOString(), includesKeys: includeKeys, data };
  }

  /** Load a backup file. Returns the list of keys that were restored. */
  function importAll(file) {
    if (file?.format !== EXPORT_FORMAT || !isPlainObject(file.data)) {
      throw new Error('This file is not a GlobalBoost Studio backup.');
    }
    const restored = [];
    for (const key of KEYS) {
      if (!(key in file.data)) continue;
      let value = file.data[key];
      if (Array.isArray(base[key]) !== Array.isArray(value)) continue;
      if (key === 'triggers') value = sanitizeImportedTriggers(value);
      if (key === 'triggerPrefs') value = { ...value, allowScripts: false };
      if (key === 'chatPrefs') value = { activeChatId: null, defaults: withToolsOff(cleanSettings(value?.defaults)) };
      if (key === 'chats') value = value.filter((chat) => chat && Array.isArray(chat.messages)).map((chat) => ({ ...chat, settings: withToolsOff(cleanSettings(chat.settings)) }));
      if (key === 'toolPrefs') value = { ...base.toolPrefs, engine: value?.engine === 'searxng' ? 'searxng' : 'duckduckgo', searxngUrl: typeof value?.searxngUrl === 'string' ? value.searxngUrl : '', askBeforeSearch: Boolean(value?.askBeforeSearch), askBeforeWrite: true };
      if (key === 'connections') value = keepDemoConnection(value);
      if (key === 'rooms') value = sanitizeImportedRooms(value);
      set(key, value);
      restored.push(key);
    }
    return restored;
  }

  /** Delete everything the studio has stored on this device. */
  function eraseAll() {
    for (const key of KEYS) {
      try {
        storage.removeItem(prefix + key);
      } catch {
        // Nothing to do if storage is unavailable.
      }
      cache.delete(key);
      for (const listener of listeners.get(key) ?? []) listener(get(key));
    }
  }

  return { get, set, update, subscribe, exportAll, importAll, eraseAll };
}

/** A restored backup never arrives with tools already switched on. */
const withToolsOff = (settings) => ({ ...settings, tools: { search: false, files: false, shell: false } });

function keepDemoConnection(connections) {
  const valid = connections.filter((c) => c && typeof c.id === 'string' && typeof c.baseUrl === 'string');
  if (valid.some((c) => c.id === DEMO_CONNECTION_ID)) return valid;
  return [...defaults().connections, ...valid];
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** In-memory stand-in for localStorage, for tests and for browsers that block storage. */
export function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  };
}
