// The demo model is not an AI. It is a small text generator that ships with the studio so
// every screen can be tried before a real model is connected. It never touches the network.
// Its replies are canned and its yes or no answers are effectively coin flips.

import { parseTriggerPrompt } from './triggers.js';
import { markerFor } from './markers.js';
import { hashString, seededRandom, sleep, truncate } from './util.js';

export const DEMO_MODELS = ['demo-brief', 'demo-thorough', 'demo-playful'];

const STOP_WORDS = new Set([
  'that', 'this', 'with', 'from', 'when', 'what', 'your', 'they', 'them', 'then', 'than', 'have', 'will',
  'about', 'into', 'asks', 'says', 'user', 'person', 'model', 'assistant', 'something', 'someone', 'mentions',
]);

const keywords = (text) =>
  (text.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((word) => !STOP_WORDS.has(word));

const lastUserText = (messages) =>
  [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';

const systemText = (messages) =>
  messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');

const REPLIES = {
  'demo-brief': [
    (topic) => `Practice reply to "${topic}". I am the built-in demo, not a real model. Add yours under Connections.`,
    (topic) => `Noted: "${topic}". A connected model would answer here. I only produce sample text.`,
    () => 'Still the demo. Short answers are my whole personality.',
  ],
  'demo-thorough': [
    (topic) =>
      `You wrote: "${topic}".\n\nI am a simulated model that comes with the studio so you can try every screen without installing anything. A real model would give a real answer here.\n\nThings to try with me:\n\n- **Compare**: line me up against the other demo voices and vote without seeing names\n- **Write**: ask for two versions of the next paragraph\n- **Maps**: run a yes or no survey across the world (my answers are random)\n- **Triggers**: describe an event, then mention it in chat and watch it fire\n\nWhen you are ready, open **Connections** and point the studio at Ollama, llama.cpp, LM Studio or any OpenAI-compatible address.`,
    (topic) =>
      `About "${topic}": I can't reason about it, because I am sample text and not a model.\n\nWhat I can show is how replies look here:\n\n1. Text streams in as it is written\n2. Formatting such as **bold**, \`code\` and lists is displayed\n3. With the token view on, each word shows how sure the model was\n\nConnect a model of your own to get answers worth reading.`,
  ],
  'demo-playful': [
    (topic) => `Practice mode! You said "${topic}" and I nodded wisely, which is the only trick I know. Plug in a real model under Connections and I will happily step aside.`,
    (topic) => `Ooh, "${topic}". If I were a real model I would have opinions. I am a rubber duck with a keyboard. Try the Compare room, I do well in blind tests about half the time.`,
    () => 'Beep. That was me thinking. It did not help. Connect a real model for actual thoughts!',
  ],
};

/**
 * Decide whether the demo should ask for a tool. It recognizes a few plain phrasings, such
 * as "search for ..." or "read file ...", so the tool screens can be tried without a model.
 */
function demoToolCall(user, toolNames) {
  const text = user.trim();
  const patterns = [
    ['web_search', /^(?:please\s+)?(?:search(?:\s+the\s+web)?(?:\s+for)?|look\s+up)\s+(.+)/is, (m) => ({ query: m[1].trim().replace(/[.?!]+$/, '') })],
    ['list_files', /^(?:please\s+)?(?:list|show)(?:\s+the|\s+my)?\s+files\b/i, () => ({})],
    ['read_file', /^(?:please\s+)?read(?:\s+the)?\s+file\s+(\S+)/i, (m) => ({ path: m[1].replace(/[.?!,]+$/, '') })],
    ['write_file', /^(?:please\s+)?write(?:\s+the)?\s+file\s+(\S+?):?\s+(?:with\s+)?([\s\S]+)/i, (m) => ({ path: m[1], content: m[2].trim() })],
    ['run_command', /^(?:please\s+)?run(?:\s+the\s+command)?:?\s+(.+)/is, (m) => ({ command: m[1].trim() })],
  ];
  for (const [name, pattern, build] of patterns) {
    const match = toolNames.has(name) ? pattern.exec(text) : null;
    if (match) return { id: `demo_${hashString(text).toString(36)}`, name, arguments: JSON.stringify(build(match)) };
  }
  return null;
}

/**
 * Build the demo's turn for a chat request: text, and possibly a request to use a tool.
 * @param {{model: string, messages: object[], tools?: object[]}} request
 * @returns {{text: string, toolCalls: {id: string, name: string, arguments: string}[]}}
 */
export function demoChatTurn({ model, messages, tools }) {
  const last = messages[messages.length - 1];
  if (last?.role === 'tool') {
    const result = String(last.content ?? '');
    return {
      text: `The ${last.name ?? 'tool'} tool answered. As the demo I cannot reason about it, so here is the start of what came back:\n\n> ${truncate(result, 400)}\n\nA real model would now use this to write its answer.`,
      toolCalls: [],
    };
  }
  const toolNames = new Set((tools ?? []).map((tool) => tool.function?.name).filter(Boolean));
  const call = toolNames.size && last?.role === 'user' ? demoToolCall(String(last.content ?? ''), toolNames) : null;
  if (call) return { text: '', toolCalls: [call] };
  return { text: demoChatText({ model, messages }), toolCalls: [] };
}

/** Build the demo reply text for a chat request. */
export function demoChatText({ model, messages }) {
  const system = systemText(messages);
  const user = lastUserText(messages);
  const seed = hashString(`${model}|${user}|${messages.length}`);

  if (/\byes or no\b/i.test(system)) {
    const roll = hashString(`${model}|${user}`) % 100;
    return roll < 46 ? 'Yes' : roll < 92 ? 'No' : 'It depends.';
  }

  if (user.includes('<documents>')) {
    const question = /Question: ([\s\S]*)$/.exec(user)?.[1]?.trim() ?? '';
    const passages = (user.match(/^\[\d+\] /gm) ?? []).length;
    const first = /<documents>\n\[1\] ([^\n]*)\n([\s\S]{0,220})/.exec(user);
    return `Demo reply about your document. I received ${passages} ${passages === 1 ? 'passage' : 'passages'} and the question "${truncate(question, 80)}". I am sample text and cannot read, but a real model would answer from the material, which begins: "${truncate(first?.[2] ?? '', 160)}" [1]`;
  }

  const variants = REPLIES[model] ?? REPLIES['demo-thorough'];
  // The first reply in a conversation is always the introduction. Later ones vary.
  const turns = messages.filter((m) => m.role === 'user').length;
  const variant = turns <= 1 ? variants[0] : variants[seed % variants.length];
  let text = variant(truncate(user, 70) || 'nothing yet');

  // If the system prompt lists triggers, fire the ones the message seems to be about.
  const userWords = new Set(keywords(user));
  const fired = parseTriggerPrompt(system).filter(
    (trigger) => user.toLowerCase().includes(trigger.slug) || keywords(trigger.when).some((word) => userWords.has(word)),
  );
  if (fired.length) {
    const markers = fired.map((trigger) => markerFor(trigger.slug)).join('');
    const firstStop = text.search(/[.!?](\s|$)/);
    text = firstStop === -1 ? text + ' ' + markers : text.slice(0, firstStop + 1) + markers + text.slice(firstStop + 1);
  }
  return text;
}

const SENTENCES = [
  'The harbor lights came on one by one, as if someone were counting them.',
  'Nobody had asked the question out loud, but it sat at the table all the same.',
  'She folded the letter twice and put it where she would be sure to forget it.',
  'By noon the wind had changed its mind about the whole afternoon.',
  'There was a ledger in the drawer, and every line in it was true.',
  'He had always trusted maps more than the people who drew them.',
  'The machine hummed in the corner, patient as a lighthouse.',
  'It was the kind of plan that only works if nobody explains it.',
  'Outside, the street kept its own slow accounting of who came and went.',
  'They agreed on a price and then, more carefully, on a silence.',
  'What she remembered most was the sound of the key turning.',
  'The first rule was simple, which is how they knew it would be broken.',
  'A signal that weak should not have carried so far, yet here it was.',
  'He wrote the number down, looked at it, and crossed it out again.',
  'Somewhere below, a door closed with the confidence of a final answer.',
  'The story everyone told about that winter left out the only part that mattered.',
];

/** Build a paragraph that continues `prompt`. Different seeds give different paragraphs. */
export function demoCompletionText({ prompt, seed = 0 }) {
  const rng = seededRandom(hashString(prompt.slice(-200)) ^ (seed * 2654435761));
  const count = 2 + Math.floor(rng() * 3);
  const picked = [];
  const pool = SENTENCES.slice();
  for (let i = 0; i < count; i++) picked.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);

  const trimmed = prompt.replace(/[ \t]+$/, '');
  const lead = !trimmed || trimmed.endsWith('\n') ? '' : /[.!?"”]$/.test(trimmed) ? '\n\n' : ' ';
  return lead + picked.join(' ') + '\n\n';
}

/** Split text into word-sized pieces, the way a model emits tokens. */
export function demoTokenize(text) {
  return text.match(/\s*\S+|\s+$/g) ?? [];
}

const DECOYS = [' the', ' a', ' and', ' of', ' to', ' in', ' it', ' is', ' that', ' for', ' on', ' with', ' as', ' was', ' but'];

/** Invent plausible-looking probabilities for a token so the token view has something to show. */
export function demoTokenData(token, index, seed) {
  const rng = seededRandom(hashString(token) ^ (index * 40503) ^ seed);
  const probability = 0.3 + rng() * 0.69;
  const top = [{ token, logprob: Math.log(probability) }];
  let remaining = 1 - probability;
  for (let i = 0; i < 3 && remaining > 0.01; i++) {
    const share = remaining * (0.35 + rng() * 0.4);
    top.push({ token: DECOYS[Math.floor(rng() * DECOYS.length)], logprob: Math.log(share) });
    remaining -= share;
  }
  return { token, logprob: Math.log(probability), top };
}

/**
 * Deliver text piece by piece with short pauses, like a streaming model.
 * @param {string} text
 * @param {object} options
 * @param {(delta: {text: string, tokens?: object[]}) => void} [options.onDelta]
 * @param {boolean} [options.withTokens] include made-up token probabilities
 * @param {number} [options.delayMs] pause between pieces; 0 delivers instantly
 */
export async function demoStream(text, { signal, onDelta, withTokens = false, delayMs = 28 } = {}) {
  const pieces = demoTokenize(text);
  const seed = hashString(text);
  const tokens = [];
  for (let i = 0; i < pieces.length; i++) {
    if (delayMs > 0) await sleep(delayMs, signal);
    else if (signal?.aborted) break;
    const delta = { text: pieces[i] };
    if (withTokens) {
      const data = demoTokenData(pieces[i], i, seed);
      tokens.push(data);
      delta.tokens = [data];
    }
    onDelta?.(delta);
  }
  return { text, tokens: withTokens ? tokens : null };
}
