// Chat: a conversation with one model. Each chat keeps its own settings (model,
// instructions, temperature, top-p, context length). Optional extras:
//   - documents: drop in a PDF or text file and ask about it
//   - tools: let the model search the web, use files in the workspace, or run commands
//   - triggers: let a reply set off an action you prepared
//   - confidence: see how sure the model was of each word

import { runAgent } from '../core/agent.js';
import { isDemo, usesOllamaApi } from '../core/api.js';
import { CHAT_FORMAT, cleanSettings, exportChat, importChat } from '../core/chatfile.js';
import { buildDocumentPrompt, charsForTokens, estimateTokens, fitHistory, selectContext, splitIntoPassages } from '../core/documents.js';
import { safeHref, splitReasoning } from '../core/markdown.js';
import { MarkerFilter } from '../core/markers.js';
import { extractPdfText } from '../core/pdf.js';
import { activeTools, describeCall, toolSchemas } from '../core/tools.js';
import { usableTriggers, withTriggerPrompt } from '../core/triggers.js';
import { isAbort, truncate, uid } from '../core/util.js';
import { runAction } from './actions.js';
import { fill, h } from './dom.js';
import { copyText, demoNotice, downloadFile, errorNote, field, findConnection, markdown, modelPicker, plainError, privacyBadge, privacyLine, privacyOf, samplingControls, tokenView, whatYouCanDo } from './shared.js';

const MAX_CHATS = 100;
const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_TEXT_CHARS = 4_000_000;
const DEFAULT_WINDOW = 4096; // assumed when the context length is left to the server
const TEXT_FILE = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|log|ya?ml|ini|toml|rst|tex|py|js|ts|css|sql|sh)$/i;

/** Keep what a tool returned small enough to store with the chat. */
function compactDetail(name, detail) {
  if (!detail) return null;
  const clip = (text, limit = 2000) => (typeof text === 'string' && text.length > limit ? text.slice(0, limit) + '\n[cut]' : text);
  if (name === 'web_search') return { results: (detail.results ?? []).slice(0, 8).map((r) => ({ title: r.title, url: r.url, snippet: clip(r.snippet, 300) })) };
  if (name === 'read_file') return { path: detail.path, content: clip(detail.content) };
  if (name === 'list_files') return { files: (detail.files ?? []).slice(0, 80) };
  if (name === 'run_command') return { exitCode: detail.exitCode, timedOut: detail.timedOut, stdout: clip(detail.stdout), stderr: clip(detail.stderr) };
  return { path: detail.path, bytes: detail.bytes };
}

export function mountChat(app, root) {
  const { store, api } = app;
  const chats = store.get('chats');
  let prefs = loadPrefs();
  let draft = structuredClone(prefs.defaults); // settings for a chat that has not started yet
  let draftDocs = [];
  let controller = null;
  let frame = 0;
  let status = null; // what the model is doing right now, for the status line
  let statusTimer = 0;
  let approval = null; // a step waiting for the person's OK
  const tokenModes = new Set();
  const passages = new Map();

  /** Version 0.1 kept one set of chat settings for every chat. Carry those over as the defaults. */
  function loadPrefs() {
    const stored = store.get('chatPrefs');
    const old = 'systemPrompt' in stored || 'model' in stored;
    const loaded = { activeChatId: stored.activeChatId ?? null, defaults: cleanSettings(old ? stored : stored.defaults) };
    if (old) store.set('chatPrefs', loaded);
    return loaded;
  }

  const savePrefs = () => store.set('chatPrefs', prefs);
  const activeChat = () => chats.find((c) => c.id === prefs.activeChatId) ?? null;
  const settings = () => activeChat()?.settings ?? draft;
  const docs = () => activeChat()?.docs ?? draftDocs;

  function prepare(chat) {
    chat.settings = cleanSettings(chat.settings, prefs.defaults);
    chat.docs ??= [];
    return chat;
  }
  chats.forEach(prepare);

  function saveChats() {
    // Token data and live state are not kept. Tool output is trimmed.
    const slim = (keepDocs) =>
      chats.slice(0, MAX_CHATS).map((chat) => ({
        ...chat,
        docs: chat.docs.map((doc) => (keepDocs ? doc : { ...doc, pages: null })),
        messages: chat.messages.map(({ tokens, pending, steps, sources, ...message }) => ({
          ...message,
          ...(steps?.length ? { steps: steps.map((s) => ({ ...s, detail: compactDetail(s.name, s.detail) })) } : {}),
          ...(sources?.length ? { sources: sources.map((s) => ({ ...s, text: truncate(s.text, 400) })) } : {}),
        })),
      }));
    if (store.set('chats', slim(true))) return;
    // Out of room: documents are the bulk, so keep the conversations and let the text go.
    if (store.set('chats', slim(false))) app.toast('This browser ran out of room, so document text is kept only until you close the tab. Add the file again next time.', 'error');
    else app.notifyStorageFull();
  }

  function changeSettings(change) {
    Object.assign(settings(), change);
    if (activeChat()) saveChats();
  }

  // ----- chat list -----
  const list = h('ul', { class: 'chat-list' });

  function renderList() {
    fill(
      list,
      chats.length
        ? chats.map((chat) =>
            h(
              'li',
              { class: chat.id === prefs.activeChatId ? 'current' : null },
              h('button', { type: 'button', class: 'chat-open', title: chat.title, onClick: () => openChat(chat.id) }, chat.title || 'New chat'),
              h('button', { type: 'button', class: 'quiet', 'aria-label': `Delete chat: ${chat.title || 'New chat'}`, title: 'Delete chat', onClick: () => deleteChat(chat.id) }, '×'),
            ),
          )
        : h('li', { class: 'empty' }, 'No chats yet.'),
    );
  }

  function openChat(id) {
    stop();
    prefs.activeChatId = id;
    savePrefs();
    if (!id) {
      draft = structuredClone(prefs.defaults);
      draftDocs = [];
    }
    renderList();
    renderControls();
    renderDocs();
    renderTranscript({ stick: true });
  }

  function newChat() {
    openChat(null);
    input.focus();
  }

  function deleteChat(id) {
    const index = chats.findIndex((c) => c.id === id);
    if (index === -1 || !confirm('Delete this chat? This cannot be undone.')) return;
    chats.splice(index, 1);
    saveChats();
    if (prefs.activeChatId === id) openChat(null);
    else renderList();
  }

  // ----- settings shown above the conversation -----
  const pickerSlot = h('div', { class: 'picker-slot' });
  // Where messages go (Local & Private, Demo, Remote) next to the picker, and the full line plus the demo note under the toolbar.
  const badgeSlot = h('span', { class: 'badge-slot' });
  const noticeSlot = h('div', { class: 'chat-notices' });
  const controls = h('div', { class: 'chat-controls' });

  function toolSwitches() {
    const offered = api.serverTools();
    const current = settings();
    const toolPrefs = store.get('toolPrefs');
    const item = (group, label, note) => {
      const available = Boolean(offered?.[group]);
      return h(
        'label',
        { class: ['check', !available && 'unavailable'] },
        h('input', {
          type: 'checkbox',
          checked: available && current.tools[group],
          disabled: !available,
          onChange: (e) => changeSettings({ tools: { ...current.tools, [group]: e.target.checked } }),
        }),
        h('span', null, label, h('span', { class: 'field-hint' }, ` ${available ? note : !offered ? 'Needs the local studio server.' : group === 'shell' ? 'Off. Start the server with --allow-shell to allow it.' : 'Switched off when the server was started.'}`)),
      );
    };
    return h(
      'fieldset',
      { class: 'tool-switches' },
      h('legend', null, 'Tools this chat may use'),
      item('search', 'Search the web', `Search words are sent to ${toolPrefs.engine === 'searxng' ? 'your SearxNG server' : 'DuckDuckGo'}.`),
      item('files', 'Read and write files in the workspace folder', offered?.workspace ? `Only inside ${offered.workspace}.` : ''),
      item('shell', 'Run commands in the workspace folder', 'You are asked before every command.'),
      h('p', { class: 'field-hint' }, 'Tools need a model that supports tool calling. Set the search engine and when to ask first under ', h('button', { type: 'button', class: 'link', onClick: () => app.navigate('triggers') }, 'Triggers'), '.'),
    );
  }

  function renderControls() {
    const current = settings();
    fill(
      pickerSlot,
      modelPicker(app, current, (value) => {
        changeSettings(value);
        if (!activeChat()?.messages.length) renderTranscript();
      }),
    );
    const connection = findConnection(app, current.connectionId);
    fill(badgeSlot, privacyBadge(connection));
    // One line under the toolbar: the demo note when the demo is active, otherwise where messages go.
    fill(noticeSlot, privacyOf(connection).kind === 'demo' ? demoNotice(app, current.connectionId) : privacyLine(connection));
    const triggerCount = usableTriggers(store.get('triggers'), store.get('triggerPrefs')).length;
    const more = h(
      'details',
      { class: 'options' },
      h('summary', null, 'Instructions, tools and more', current.systemPrompt.trim() ? h('span', { class: 'pill' }, 'instructions set') : null, Object.values(current.tools).some(Boolean) ? h('span', { class: 'pill' }, 'tools on') : null),
      h(
        'div',
        { class: 'options-body' },
        field(
          'Instructions for the model',
          h('textarea', { rows: 3, value: current.systemPrompt, placeholder: 'Optional. For example: Answer briefly and in plain language.', onChange: (e) => changeSettings({ systemPrompt: e.target.value }) }),
          'Kept with this chat and sent at the start of every request as the system prompt.',
        ),
        toolSwitches(),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: current.useTriggers, onChange: (e) => changeSettings({ useTriggers: e.target.checked }) }), h('span', null, `Let the model set off my triggers (${triggerCount} ready)`)),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: current.tokenView, onChange: (e) => changeSettings({ tokenView: e.target.checked }) }), h('span', null, 'Ask for word-by-word confidence')),
        h('p', { class: 'field-hint' }, 'Confidence needs a server that reports token probabilities. With Ollama, that means turning on "Use Ollama\'s own API" for the connection.'),
        h('p', { class: 'field-hint' }, 'Context length tells the studio how much history and document text fits. With Ollama it also sets the size the model is loaded with, again through Ollama\'s own API.'),
        h(
          'button',
          {
            type: 'button',
            onClick: () => {
              prefs.defaults = cleanSettings(settings());
              savePrefs();
              app.toast('New chats will start with these settings.');
            },
          },
          'Use these settings for new chats',
        ),
      ),
    );
    fill(controls, samplingControls(current, changeSettings), more);
  }

  // ----- documents -----
  const docsBar = h('div', { class: 'docs-bar' });
  const fileInput = h('input', {
    type: 'file',
    multiple: true,
    hidden: true,
    accept: '.pdf,.txt,.md,.markdown,.csv,.tsv,.json,.html,.htm,.log,.xml,.yml,.yaml,text/*,application/pdf',
    onChange: () => {
      addDocuments([...fileInput.files]);
      fileInput.value = '';
    },
  });

  function passagesFor(doc) {
    if (!passages.has(doc.id)) passages.set(doc.id, splitIntoPassages(doc.pages ?? []));
    return passages.get(doc.id);
  }

  function renderDocs() {
    const attached = docs();
    docsBar.hidden = !attached.length;
    fill(
      docsBar,
      attached.map((doc) =>
        h(
          'span',
          { class: ['doc-chip', !doc.pages && 'missing'], title: doc.warnings?.join(' ') ?? '' },
          h('strong', null, doc.name),
          doc.pages ? ` ${doc.pageCount > 1 ? `${doc.pageCount} pages, ` : ''}about ${Math.ceil(doc.chars / 3.6).toLocaleString('en-US')} tokens` : ' text not kept, add the file again',
          doc.warnings?.length ? h('span', { class: 'warn' }, ' (read with problems)') : null,
          h(
            'button',
            {
              type: 'button',
              class: 'quiet',
              'aria-label': `Remove ${doc.name}`,
              title: 'Remove this document',
              onClick: () => {
                const all = docs();
                all.splice(all.indexOf(doc), 1);
                if (activeChat()) saveChats();
                renderDocs();
              },
            },
            '×',
          ),
        ),
      ),
    );
  }

  async function readDocument(file) {
    if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 30 MB.`);
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (isPdf) {
      const { pages, warnings } = await extractPdfText(new Uint8Array(await file.arrayBuffer()));
      return { pages, warnings };
    }
    if (!file.type.startsWith('text/') && !TEXT_FILE.test(file.name) && file.type !== 'application/json') {
      throw new Error(`${file.name} is not a PDF or a text file. Word and other formats are not supported yet: save it as PDF or text first.`);
    }
    const text = (await file.text()).slice(0, MAX_TEXT_CHARS);
    if (text.includes('\u0000')) throw new Error(`${file.name} does not look like a text file.`);
    return { pages: [text], warnings: [] };
  }

  async function addDocuments(files) {
    for (const file of files) {
      if (!controller) setStatus({ phase: 'reading', label: file.name, since: Date.now() });
      try {
        const { pages, warnings } = await readDocument(file);
        const chars = pages.reduce((sum, page) => sum + page.length, 0);
        if (!chars) {
          app.toast(warnings[0] ?? `No text was found in ${file.name}.`, 'error');
          continue;
        }
        docs().push({ id: uid(), name: file.name, pageCount: pages.length, chars, pages, warnings });
        if (warnings.length) app.toast(`${file.name}: ${warnings[0]}`, 'error');
      } catch (error) {
        app.toast(error.message, 'error');
      }
    }
    if (!controller) setStatus(null);
    if (activeChat()) saveChats();
    renderDocs();
    renderTranscript();
  }

  // ----- transcript -----
  const transcript = h('div', { class: 'transcript', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });

  function stepDetail(step) {
    const d = step.detail;
    if (step.status === 'waiting' && approval?.step.id === step.id) {
      return h(
        'div',
        { class: 'approval' },
        step.name === 'run_command' ? h('pre', null, step.args.command) : null,
        step.name === 'write_file' ? h('pre', null, truncate(step.args.content ?? '', 1200) || '(an empty file)') : null,
        h('p', null, step.name === 'run_command' ? 'The model wants to run this command on your computer, in the workspace folder. Allow it only if you understand what it does.' : step.name === 'web_search' ? 'The model wants to send these words to the search engine.' : 'The model wants to save this file in the workspace folder.'),
        h('button', { type: 'button', class: 'primary', onClick: () => answerApproval(true) }, 'Allow once'),
        h('button', { type: 'button', onClick: () => answerApproval(false) }, 'Do not allow'),
      );
    }
    if (!d) return null;
    if (step.name === 'web_search') {
      return h(
        'ul',
        { class: 'results' },
        (d.results ?? []).map((r) => {
          const href = safeHref(r.url);
          return h('li', null, href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, r.title) : r.title, h('span', { class: 'field-hint' }, ` ${r.url}`), r.snippet ? h('p', null, r.snippet) : null);
        }),
      );
    }
    if (step.name === 'read_file') return h('pre', null, truncate(d.content ?? '', 1500));
    if (step.name === 'list_files') return h('pre', null, (d.files ?? []).map((f) => (f.kind === 'folder' ? `${f.path}/` : f.path)).join('\n') || '(empty)');
    if (step.name === 'run_command') return h('pre', null, [d.stdout, d.stderr].filter(Boolean).join('\n') || '(no output)');
    return null;
  }

  function renderSteps(message) {
    if (!message.steps?.length) return null;
    const count = message.steps.length;
    const waiting = message.steps.some((s) => s.status === 'waiting');
    const marks = { running: 'Working', waiting: 'Needs your OK', done: 'Done', failed: 'Failed', declined: 'Not allowed' };
    return h(
      'details',
      { class: 'steps', open: message.pending || waiting },
      h('summary', null, `${count === 1 ? 'One step' : `${count} steps`} with tools`),
      h(
        'ol',
        null,
        message.steps.map((step) =>
          h('li', { class: `step ${step.status}` }, h('span', { class: 'step-mark' }, marks[step.status] ?? step.status), ' ', h('strong', null, step.title || step.name), step.summary ? h('span', { class: 'field-hint' }, ` ${step.summary}`) : null, stepDetail(step)),
        ),
      ),
    );
  }

  function renderSources(message) {
    if (!message.sources?.length) return null;
    const names = [...new Set(message.sources.map((s) => s.name))];
    const whole = message.sourceMode === 'full';
    return h(
      'details',
      { class: 'sources' },
      h('summary', null, whole ? `Read all of ${names.join(', ')}` : `Read ${message.sources.length} ${message.sources.length === 1 ? 'passage' : 'passages'} from ${names.join(', ')}`),
      h('ol', null, message.sources.map((s) => h('li', { value: s.number }, h('strong', null, `${s.name}${s.pages > 1 ? `, page ${s.page}` : ''}`), h('p', null, truncate(s.text, 320))))),
    );
  }

  function statsLine(message) {
    const s = message.stats;
    if (!s?.tokens || !s.ms) return null;
    const seconds = s.ms / 1000;
    return h('span', { class: 'stats' }, `${s.exact ? '' : 'About '}${s.tokens.toLocaleString('en-US')} tokens in ${seconds.toFixed(1)} s, ${Math.round(s.tokens / seconds)} per second`);
  }

  function renderMessage(message, chat) {
    if (message.role === 'user') {
      return h('article', { class: 'message from-user', dataset: { id: message.id } }, h('div', { class: 'bubble' }, message.content));
    }
    const { reasoning: inlineReasoning, answer } = splitReasoning(message.content);
    const reasoning = [message.reasoning, inlineReasoning].filter(Boolean).join('\n\n');
    const showTokens = tokenModes.has(message.id) && message.tokens?.length;
    const isLast = chat.messages[chat.messages.length - 1] === message;

    return h(
      'article',
      { class: ['message', 'from-model', message.pending && 'pending'], dataset: { id: message.id } },
      h('header', { class: 'byline' }, message.model || 'model', message.stopped ? ' (stopped)' : ''),
      renderSources(message),
      reasoning ? h('details', { class: 'reasoning' }, h('summary', null, 'Reasoning'), h('div', { class: 'reasoning-body' }, reasoning)) : null,
      renderSteps(message),
      showTokens ? tokenView(message.tokens) : answer ? markdown(answer) : null,
      message.fired?.length ? h('ul', { class: 'fired' }, message.fired.map((name) => h('li', null, 'Triggered: ', name))) : null,
      message.notes?.length ? h('ul', { class: 'notes' }, message.notes.map((note) => h('li', null, note))) : null,
      message.error ? errorNote(message.error) : null,
      message.pending
        ? null
        : h(
            'footer',
            { class: 'message-actions' },
            h('button', { type: 'button', class: 'quiet', onClick: () => copyText(answer) }, 'Copy'),
            isLast ? h('button', { type: 'button', class: 'quiet', onClick: regenerate }, 'Try again') : null,
            message.tokens?.length
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'quiet',
                    onClick: () => {
                      if (!tokenModes.delete(message.id)) tokenModes.add(message.id);
                      renderTranscript();
                    },
                  },
                  showTokens ? 'Show as text' : 'Show confidence',
                )
              : null,
            statsLine(message),
          ),
    );
  }

  function renderTranscript({ stick = false } = {}) {
    const chat = activeChat();
    const nearBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 120;
    if (!chat?.messages.length) {
      const hasDocs = docs().length > 0;
      fill(
        transcript,
        h(
          'div',
          { class: 'blank' },
          h('h2', null, hasDocs ? 'Ask about your document' : 'Say something to your model'),
          h('p', null, hasDocs ? 'Your questions are answered from the attached text. Nothing is uploaded: the file is read here in your browser.' : 'Replies appear here as they are written. Drop a PDF or text file anywhere on this screen to ask questions about it.'),
          // First-run tips: open until the first chat exists on this device, collapsed after that.
          whatYouCanDo(app, { open: store.get('chats').length === 0 }),
        ),
      );
      return;
    }
    fill(transcript, chat.messages.map((message) => renderMessage(message, chat)));
    if (stick || nearBottom) transcript.scrollTop = transcript.scrollHeight;
  }

  function scheduleRender() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderTranscript();
    });
  }

  // ----- status line -----
  const statusLine = h('div', { class: 'status-line', role: 'status', hidden: true });

  function paintStatus() {
    statusLine.hidden = !status;
    if (!status) return;
    const seconds = Math.max(0, Math.round((Date.now() - status.since) / 1000));
    const model = settings().model || 'the model';
    const rate = status.tokens && Date.now() > status.firstTokenAt ? Math.round(status.tokens / Math.max(0.2, (Date.now() - status.firstTokenAt) / 1000)) : 0;
    const texts = {
      reading: `Reading ${status.label}`,
      waiting: `Waiting for ${model} to start, ${seconds} s`,
      thinking: `${model} is thinking, ${seconds} s`,
      writing: `${model} is writing. About ${status.tokens} tokens so far${rate ? `, ${rate} per second` : ''}.`,
      tool: `${status.label}`,
      approval: 'Waiting for your OK on the step above.',
    };
    fill(statusLine, h('span', { class: 'pulse', 'aria-hidden': 'true' }), h('span', null, texts[status.phase] ?? ''), controller ? h('span', { class: 'field-hint' }, ' Press Esc to stop.') : null);
  }

  function setStatus(next) {
    status = next ? { since: status?.since ?? Date.now(), tokens: status?.tokens ?? 0, firstTokenAt: status?.firstTokenAt ?? 0, ...next } : null;
    clearInterval(statusTimer);
    if (status) statusTimer = setInterval(paintStatus, 500);
    paintStatus();
  }

  function answerApproval(allowed) {
    const waiting = approval;
    approval = null;
    waiting?.resolve(allowed);
  }

  // ----- sending -----
  async function send(text) {
    let chat = activeChat();
    if (!chat) {
      chat = { id: uid(), title: truncate(text, 48), createdAt: Date.now(), messages: [], settings: draft, docs: draftDocs };
      chats.unshift(chat);
      prefs.activeChatId = chat.id;
      savePrefs();
      draft = structuredClone(prefs.defaults);
      draftDocs = [];
    }
    chat.messages.push({ id: uid(), role: 'user', content: text });
    renderList();
    await generate(chat);
  }

  async function regenerate() {
    const chat = activeChat();
    if (!chat || controller) return;
    while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'assistant') chat.messages.pop();
    if (chat.messages.length) await generate(chat);
  }

  async function generate(chat) {
    const current = chat.settings;
    if (!current.model) return app.toast('Choose a model first.', 'error');
    const connection = findConnection(app, current.connectionId);
    const toolPrefs = store.get('toolPrefs');
    const toolNames = activeTools(current.tools, api.serverTools());
    const triggers = current.useTriggers ? usableTriggers(store.get('triggers'), store.get('triggerPrefs')) : [];
    const system = withTriggerPrompt(current.systemPrompt, triggers);

    // What fits: the window, minus room for the answer.
    const windowTokens = current.contextLength ?? DEFAULT_WINDOW;
    const usable = Math.max(512, windowTokens - Math.min(1024, Math.floor(windowTokens / 4)));
    const history = chat.messages.filter((m) => m.role === 'user' || m.content).map(({ role, content }) => ({ role, content }));

    const reply = { id: uid(), role: 'assistant', content: '', reasoning: '', tokens: null, fired: [], notes: [], steps: [], sources: [], model: current.model, pending: true };

    // Attach document text to the newest question only. Earlier turns keep their plain wording.
    const readable = chat.docs.filter((doc) => doc.pages);
    if (readable.length) {
      const question = history[history.length - 1];
      const budget = charsForTokens(Math.floor((usable - estimateTokens(system)) * 0.65));
      const context = selectContext(readable.map((doc) => ({ name: doc.name, pageCount: doc.pageCount, passages: passagesFor(doc) })), question.content, Math.max(600, budget));
      history[history.length - 1] = { role: 'user', content: buildDocumentPrompt(question.content, context) };
      reply.sources = context.parts;
      reply.sourceMode = context.mode;
    }
    const messages = fitHistory(system ? [{ role: 'system', content: system }, ...history] : history, usable);

    chat.messages.push(reply);
    if (current.tokenView) tokenModes.add(reply.id);
    renderTranscript({ stick: true });

    controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setStatus({ phase: 'waiting', since: Date.now(), tokens: 0, firstTokenAt: 0 });
    const endLive = app.live(`${current.model} is writing`);
    const started = Date.now();
    let exactTokens = 0;
    let sawUsage = false;

    const callModel = async (working, names) => {
      const filter = new MarkerFilter({
        onMarker: (slug) => {
          const trigger = triggers.find((t) => t.slug === slug);
          if (!trigger) return;
          reply.fired.push(trigger.name);
          runAction(app, trigger);
        },
      });
      if (reply.content && !reply.content.endsWith('\n')) reply.content += '\n\n';
      setStatus({ phase: 'waiting' });
      const result = await api.chatStream(
        connection,
        { model: current.model, messages: working, temperature: current.temperature, topP: current.topP, contextLength: current.contextLength, logprobs: current.tokenView, tools: toolSchemas(names) },
        {
          signal,
          onDelta: (delta) => {
            reply.content += triggers.length ? filter.push(delta.text) : delta.text;
            reply.reasoning += delta.reasoning;
            if (delta.tokens.length) (reply.tokens ??= []).push(...delta.tokens);
            if (status && delta.text) {
              status.tokens += 1;
              status.firstTokenAt ||= Date.now();
              if (status.phase !== 'writing') setStatus({ phase: 'writing' });
            } else if (status && delta.reasoning && status.phase !== 'thinking') setStatus({ phase: 'thinking' });
            scheduleRender();
          },
        },
      );
      reply.content += filter.flush();
      if (result.usage) {
        sawUsage = true;
        exactTokens += result.usage.completionTokens;
      }
      if (result.dropped.includes('tools') && !reply.notes.some((n) => n.includes('tools'))) reply.notes.push('This model does not support tools, so it answered without them.');
      if (current.tokenView && !result.tokens && !result.toolCalls.length && result.text) reply.notes.push(usesOllamaApi(connection) || isDemo(connection) ? 'The server did not report confidence for this reply.' : 'The server did not report confidence. With Ollama, turn on "Use Ollama\'s own API" for this connection.');
      return { text: result.text, toolCalls: result.toolCalls };
    };

    const executeTool = (name, args) => {
      setStatus({ phase: 'tool', label: describeCall(name, args) });
      if (name === 'web_search') return api.tools.search(args.query, { engine: toolPrefs.engine, searxngUrl: toolPrefs.searxngUrl, count: 6 }, signal);
      if (name === 'list_files') return api.tools.listFiles(args.path ?? '', signal);
      if (name === 'read_file') return api.tools.readFile(args.path, signal);
      if (name === 'write_file') return api.tools.writeFile(args.path, args.content, signal);
      if (name === 'run_command') return api.tools.runCommand(args.command, signal);
      throw new Error(`There is no tool named "${name}".`);
    };

    try {
      const outcome = await runAgent({
        messages,
        toolNames,
        prefs: toolPrefs,
        callModel,
        executeTool,
        approve: (step) =>
          new Promise((resolve) => {
            approval = { step, resolve };
            setStatus({ phase: 'approval' });
            renderTranscript({ stick: true });
          }),
        onStep: (step) => {
          const index = reply.steps.findIndex((s) => s.id === step.id);
          if (index === -1) reply.steps.push(step);
          else reply.steps[index] = step;
          scheduleRender();
        },
      });
      if (outcome.hitLimit) reply.notes.push('The model kept asking for tools, so the studio stopped it after six rounds.');
    } catch (error) {
      if (isAbort(error)) reply.stopped = true;
      else reply.error = plainError(error);
    } finally {
      approval = null;
      for (const step of reply.steps) if (step.status === 'running' || step.status === 'waiting') step.status = 'failed';
      reply.pending = false;
      reply.stats = { ms: Date.now() - started, tokens: sawUsage ? exactTokens : (status?.tokens ?? 0), exact: sawUsage };
      controller = null;
      endLive();
      setBusy(false);
      setStatus(null);
      saveChats();
      renderTranscript();
    }
  }

  function stop() {
    answerApproval(false);
    controller?.abort();
  }

  // ----- composer -----
  const input = h('textarea', {
    rows: 2,
    placeholder: 'Write a message. Enter sends, Shift+Enter adds a line.',
    'aria-label': 'Message',
    onKeydown: (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submit();
      }
    },
  });
  const sendButton = h('button', { type: 'submit', class: 'primary' }, 'Send');
  const stopButton = h('button', { type: 'button', hidden: true, onClick: stop }, 'Stop');

  function setBusy(busy) {
    sendButton.hidden = busy;
    stopButton.hidden = !busy;
  }

  function submit() {
    const text = input.value.trim();
    if (!text || controller) return;
    input.value = '';
    // Fold the settings away so the conversation has the room.
    controls.querySelector('details')?.removeAttribute('open');
    send(text);
  }

  const composer = h(
    'form',
    {
      class: 'composer',
      onSubmit: (event) => {
        event.preventDefault();
        submit();
      },
    },
    h('button', { type: 'button', title: 'Attach a PDF or text file to ask about', onClick: () => fileInput.click() }, 'Add a document'),
    fileInput,
    input,
    sendButton,
    stopButton,
  );

  // ----- saving and loading conversations -----
  function saveMarkdown() {
    const chat = activeChat();
    if (!chat?.messages.length) return app.toast('There is nothing to save yet.');
    const body = chat.messages.map((m) => `## ${m.role === 'user' ? 'You' : m.model || 'Model'}\n\n${m.content}\n`).join('\n');
    downloadFile(`${fileStem(chat)}.md`, `# ${chat.title || 'Chat'}\n\n${body}`, 'text/markdown');
  }

  function saveChatFile() {
    const chat = activeChat();
    if (!chat?.messages.length) return app.toast('There is nothing to save yet.');
    downloadFile(`${fileStem(chat)}.chat.json`, JSON.stringify(exportChat(chat, findConnection(app, chat.settings.connectionId).name), null, 2), 'application/json');
  }

  const fileStem = (chat) => (chat.title || 'chat').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'chat';

  const importInput = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    hidden: true,
    onChange: async () => {
      const file = importInput.files?.[0];
      importInput.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const chat = prepare(importChat(parsed, store.get('connections'), prefs.defaults.connectionId));
        chats.unshift(chat);
        saveChats();
        openChat(chat.id);
        app.toast('Conversation loaded. Tools arrive switched off.');
      } catch (error) {
        app.toast(error instanceof SyntaxError ? `That file could not be read. A conversation file starts with "format": "${CHAT_FORMAT}".` : error.message, 'error');
      }
    },
  });

  // ----- drag and drop, keyboard -----
  const stage = h(
    'div',
    {
      class: 'stage',
      onDragover: (event) => {
        if (![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
        event.preventDefault();
        stage.classList.add('dropping');
      },
      onDragleave: (event) => {
        if (!stage.contains(event.relatedTarget)) stage.classList.remove('dropping');
      },
      onDrop: (event) => {
        if (!event.dataTransfer?.files?.length) return;
        event.preventDefault();
        stage.classList.remove('dropping');
        addDocuments([...event.dataTransfer.files]);
      },
    },
    h('header', { class: 'toolbar' }, h('h1', null, 'Chat'), pickerSlot, badgeSlot, h('span', { class: 'grow' }), h('button', { type: 'button', class: 'quiet', onClick: saveMarkdown }, 'Save as Markdown'), h('button', { type: 'button', class: 'quiet', onClick: saveChatFile, title: 'A file with every message, the model name and all settings' }, 'Save chat file')),
    noticeSlot,
    controls,
    transcript,
    docsBar,
    statusLine,
    composer,
  );

  function onKey(event) {
    if (event.key === 'Escape' && controller) {
      event.preventDefault();
      stop();
    }
  }
  document.addEventListener('keydown', onKey);

  fill(
    root,
    h(
      'section',
      { class: 'tool chat' },
      h('aside', { class: 'side', 'aria-label': 'Chats' }, h('button', { type: 'button', class: 'wide', onClick: newChat }, 'New chat'), list, h('button', { type: 'button', class: 'quiet wide', onClick: () => importInput.click() }, 'Load a chat file'), importInput),
      stage,
    ),
  );

  renderList();
  renderControls();
  renderDocs();
  renderTranscript({ stick: true });

  return () => {
    document.removeEventListener('keydown', onKey);
    stop();
    clearInterval(statusTimer);
    if (frame) cancelAnimationFrame(frame);
  };
}
