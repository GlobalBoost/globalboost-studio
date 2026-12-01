// Triggers let a model set off actions the person has prepared in advance. The model never
// supplies code or addresses. It can only choose, by writing a marker, among the triggers
// that already exist. This file builds the instructions and describes the available actions.

import { markerFor } from './markers.js';
import { slugify, uid } from './util.js';

/** The kinds of action a trigger can run, with the fields each one needs. */
export const ACTION_TYPES = {
  notify: {
    label: 'Show a notice',
    fields: [{ key: 'message', label: 'Notice text', placeholder: 'The model raised a flag.' }],
  },
  tint: {
    label: 'Change the room color',
    fields: [{ key: 'color', label: 'Color', type: 'color', fallback: '#f2a531' }],
  },
  sound: {
    label: 'Play a chime',
    fields: [],
  },
  speak: {
    label: 'Say something aloud',
    fields: [{ key: 'message', label: 'Words to speak', placeholder: 'Heads up.' }],
  },
  webhook: {
    label: 'Call a web address',
    fields: [
      { key: 'url', label: 'Address', placeholder: 'http://192.168.1.20:5000/on' },
      { key: 'method', label: 'Method', type: 'select', options: ['GET', 'POST'], fallback: 'GET' },
    ],
  },
  script: {
    label: 'Run my own script',
    fields: [{ key: 'code', label: 'JavaScript', type: 'code', placeholder: "fetch('http://192.168.1.20:5000/on', { mode: 'no-cors' });" }],
  },
};

export function createTrigger(partial = {}) {
  const name = partial.name ?? 'New trigger';
  return {
    id: uid(),
    name,
    slug: slugify(partial.slug ?? name),
    when: partial.when ?? '',
    action: { type: 'notify', message: '', ...partial.action },
    enabled: partial.enabled ?? true,
  };
}

/** Make sure every trigger has a marker name no other trigger uses. */
export function uniqueSlug(base, triggers, selfId) {
  const taken = new Set(triggers.filter((t) => t.id !== selfId).map((t) => t.slug));
  const root = slugify(base);
  if (!taken.has(root)) return root;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${root.slice(0, 28)}_${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${root.slice(0, 20)}_${uid().slice(0, 6)}`;
}

/** Triggers that are switched on and complete enough to use. */
export function usableTriggers(triggers, { allowScripts = false } = {}) {
  return triggers.filter(
    (t) => t.enabled && t.when.trim() && t.slug && (t.action.type !== 'script' || allowScripts),
  );
}

/**
 * Write the instructions that are added to the system prompt.
 * Returns an empty string when there is nothing to announce.
 */
export function buildTriggerPrompt(triggers) {
  if (!triggers.length) return '';
  const lines = triggers.map((t) => `- ${markerFor(t.slug)} when ${t.when.trim().replace(/\s+/g, ' ')}`);
  return [
    'The app this conversation runs in can react to events in your replies.',
    'Each event below has a marker. When an event takes place in what you are writing, put its marker in the text at that exact spot.',
    'Rules for markers: write them exactly as shown, use one only when its event really happens, never explain or mention them, and do not invent new ones. The person never sees them.',
    '',
    'Events:',
    ...lines,
  ].join('\n');
}

/** Combine the person's own system prompt with the trigger instructions. */
export function withTriggerPrompt(systemPrompt, triggers) {
  const extra = buildTriggerPrompt(triggers);
  return [systemPrompt?.trim(), extra].filter(Boolean).join('\n\n');
}

/**
 * Read the trigger list back out of a system prompt. Only the demo model uses this,
 * so it can show triggers firing without a real model behind it.
 */
export function parseTriggerPrompt(systemPrompt) {
  const found = [];
  const pattern = /^- \[\[do:([a-z0-9_]+)\]\] when (.+)$/gim;
  let match;
  while ((match = pattern.exec(systemPrompt ?? ''))) found.push({ slug: match[1].toLowerCase(), when: match[2] });
  return found;
}

/** Remove anything from imported triggers that should not run without a fresh look. */
export function sanitizeImportedTriggers(list) {
  if (!Array.isArray(list)) return [];
  const result = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const type = Object.hasOwn(ACTION_TYPES, raw.action?.type) ? raw.action.type : 'notify';
    const action = { type };
    for (const field of ACTION_TYPES[type].fields) {
      if (typeof raw.action?.[field.key] === 'string') action[field.key] = raw.action[field.key];
    }
    const trigger = createTrigger({ name: String(raw.name ?? 'Imported trigger'), when: String(raw.when ?? ''), action });
    trigger.slug = uniqueSlug(raw.slug ?? trigger.name, result);
    // Imported scripts and web calls start switched off so the person can read them first.
    trigger.enabled = type === 'script' || type === 'webhook' ? false : raw.enabled !== false;
    result.push(trigger);
  }
  return result;
}
