// Saving a conversation to a file and loading it back, complete with the model name and
// every setting, so a chat can be archived, moved to another browser or shared.

import { uid } from './util.js';
import { VERSION } from './version.js';

export const CHAT_FORMAT = 'globalboost-studio-chat/1';

/** Settings a chat starts from. */
export function defaultChatSettings() {
  return {
    connectionId: 'demo',
    model: 'demo-thorough',
    systemPrompt: '',
    temperature: 0.7,
    topP: null, // null leaves it to the server
    contextLength: null, // null leaves it to the server
    tools: { search: false, files: false, shell: false },
    useTriggers: false,
    tokenView: false,
  };
}

const text = (value, limit = 2_000_000) => (typeof value === 'string' ? value.slice(0, limit) : '');
const number = (value, min, max) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : null);

/** Bring settings from any source into a known, safe shape. */
export function cleanSettings(raw, fallback = defaultChatSettings()) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    connectionId: typeof source.connectionId === 'string' ? source.connectionId : fallback.connectionId,
    model: typeof source.model === 'string' ? source.model.slice(0, 200) : fallback.model,
    systemPrompt: text(source.systemPrompt ?? fallback.systemPrompt, 100_000),
    temperature: number(source.temperature, 0, 2) ?? fallback.temperature,
    topP: number(source.topP, 0, 1),
    contextLength: number(source.contextLength, 256, 2_000_000),
    tools: { search: Boolean(source.tools?.search), files: Boolean(source.tools?.files), shell: Boolean(source.tools?.shell) },
    useTriggers: Boolean(source.useTriggers),
    tokenView: Boolean(source.tokenView),
  };
}

/**
 * Build the file contents for one chat.
 * @param {object} chat
 * @param {string} connectionName shown to whoever opens the file; addresses and keys are never included
 */
export function exportChat(chat, connectionName = '') {
  const { connectionId: _id, ...settings } = cleanSettings(chat.settings);
  return {
    format: CHAT_FORMAT,
    app: `GlobalBoost Studio ${VERSION}`,
    exportedAt: new Date().toISOString(),
    title: chat.title ?? '',
    createdAt: chat.createdAt ?? null,
    connectionName,
    settings,
    messages: chat.messages.map((m) => ({
      role: m.role,
      content: m.content ?? '',
      ...(m.model ? { model: m.model } : {}),
      ...(m.reasoning ? { reasoning: m.reasoning } : {}),
      ...(m.steps?.length ? { steps: m.steps.map(({ name, args, title, status, summary }) => ({ name, args, title, status, summary })) } : {}),
      ...(m.sources?.length ? { sources: m.sources } : {}),
      ...(m.stats ? { stats: m.stats } : {}),
      ...(m.fired?.length ? { fired: m.fired } : {}),
    })),
    documents: (chat.docs ?? []).filter((doc) => doc.pages).map((doc) => ({ name: doc.name, pages: doc.pages })),
  };
}

/**
 * Turn a file back into a chat. Everything is checked, because the file may come from
 * someone else. Tools arrive switched off: the person turns them on again if they want them.
 * @param {object} file parsed JSON
 * @param {{id: string, name: string}[]} connections to match the saved connection by name
 * @param {string} fallbackConnectionId used when no connection has that name
 */
export function importChat(file, connections = [], fallbackConnectionId = 'demo') {
  if (file?.format !== CHAT_FORMAT || !Array.isArray(file.messages)) {
    throw new Error('This file is not a GlobalBoost Studio conversation.');
  }
  const match = connections.find((c) => c.name === file.connectionName);
  const settings = cleanSettings({ ...file.settings, connectionId: match?.id ?? fallbackConnectionId });
  settings.tools = { search: false, files: false, shell: false };
  settings.useTriggers = false;

  const messages = file.messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({
      id: uid(),
      role: m.role,
      content: text(m.content),
      ...(m.role === 'assistant' ? { model: text(m.model, 200), reasoning: text(m.reasoning), fired: [] } : {}),
      ...(Array.isArray(m.steps) ? { steps: m.steps.slice(0, 50).map((s) => ({ name: text(s?.name, 60), args: {}, title: text(s?.title, 400), status: text(s?.status, 20) || 'done', summary: text(s?.summary, 400), detail: null })) } : {}),
      ...(Array.isArray(m.sources) ? { sources: m.sources.slice(0, 100).map((s) => ({ number: Number(s?.number) || 0, name: text(s?.name, 300), page: Number(s?.page) || 1, pages: Number(s?.pages) || 1, text: text(s?.text, 4000) })) } : {}),
      ...(m.stats && typeof m.stats === 'object' ? { stats: { ms: Number(m.stats.ms) || 0, tokens: Number(m.stats.tokens) || 0, exact: Boolean(m.stats.exact) } } : {}),
    }));

  const docs = (Array.isArray(file.documents) ? file.documents : [])
    .filter((doc) => doc && Array.isArray(doc.pages))
    .slice(0, 20)
    .map((doc) => {
      const pages = doc.pages.map((page) => text(page));
      return { id: uid(), name: text(doc.name, 300) || 'document', pageCount: pages.length, chars: pages.reduce((sum, page) => sum + page.length, 0), pages };
    });

  return { id: uid(), title: text(file.title, 200) || 'Imported chat', createdAt: Number(file.createdAt) || Date.now(), settings, messages, docs };
}
