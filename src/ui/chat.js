// Chat: a conversation with one model. Optional extras are triggers, which let the model set
// off actions you prepared, and the token view, which shows how sure the model was of each word.

import { splitReasoning } from '../core/markdown.js';
import { MarkerFilter } from '../core/markers.js';
import { usableTriggers, withTriggerPrompt } from '../core/triggers.js';
import { isAbort, truncate, uid } from '../core/util.js';
import { runAction } from './actions.js';
import { fill, h } from './dom.js';
import { copyText, demoNotice, downloadFile, errorNote, field, findConnection, markdown, modelPicker, plainError, tokenView } from './shared.js';

const MAX_CHATS = 100;

export function mountChat(app, root) {
  const { store, api } = app;
  const chats = store.get('chats');
  let prefs = store.get('chatPrefs');
  let controller = null;
  let frame = 0;
  const tokenModes = new Set();

  const activeChat = () => chats.find((c) => c.id === prefs.activeChatId) ?? null;
  const setPrefs = (change) => {
    prefs = { ...prefs, ...change };
    store.set('chatPrefs', prefs);
  };

  function saveChats() {
    // Token data is large and only useful right after a reply, so it is not kept on disk.
    const slim = chats.slice(0, MAX_CHATS).map((chat) => ({
      ...chat,
      messages: chat.messages.map(({ tokens, pending, ...message }) => message),
    }));
    if (!store.set('chats', slim)) app.notifyStorageFull();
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
              h('button', { type: 'button', class: 'chat-open', onClick: () => openChat(chat.id) }, chat.title || 'New chat'),
              h('button', { type: 'button', class: 'quiet', 'aria-label': `Delete chat: ${chat.title || 'New chat'}`, title: 'Delete chat', onClick: () => deleteChat(chat.id) }, '×'),
            ),
          )
        : h('li', { class: 'empty' }, 'No chats yet.'),
    );
  }

  function openChat(id) {
    stop();
    setPrefs({ activeChatId: id });
    renderList();
    renderTranscript();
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

  // ----- transcript -----
  const transcript = h('div', { class: 'transcript', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });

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
      reasoning ? h('details', { class: 'reasoning' }, h('summary', null, 'Reasoning'), h('div', { class: 'reasoning-body' }, reasoning)) : null,
      showTokens ? tokenView(message.tokens) : markdown(answer),
      message.pending && !answer && !reasoning ? h('p', { class: 'waiting' }, 'Waiting for the first words') : null,
      message.fired?.length ? h('ul', { class: 'fired' }, message.fired.map((name) => h('li', null, 'Triggered: ', name))) : null,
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
          ),
    );
  }

  function renderTranscript({ stick = false } = {}) {
    const chat = activeChat();
    const nearBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 120;
    if (!chat?.messages.length) {
      fill(
        transcript,
        h(
          'div',
          { class: 'blank' },
          h('h2', null, 'Say something to your model'),
          h('p', null, 'Replies appear here as they are written. Everything stays in this browser.'),
          demoNotice(app, prefs.connectionId),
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

  // ----- sending -----
  async function send(text) {
    let chat = activeChat();
    if (!chat) {
      chat = { id: uid(), title: truncate(text, 48), createdAt: Date.now(), messages: [] };
      chats.unshift(chat);
      setPrefs({ activeChatId: chat.id });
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
    if (!prefs.model) {
      app.toast('Choose a model first.', 'error');
      return;
    }
    const connection = findConnection(app, prefs.connectionId);
    const triggers = prefs.useTriggers ? usableTriggers(store.get('triggers'), store.get('triggerPrefs')) : [];
    const system = withTriggerPrompt(prefs.systemPrompt, triggers);
    const history = chat.messages.filter((m) => !m.error || m.content).map(({ role, content }) => ({ role, content }));
    const messages = system ? [{ role: 'system', content: system }, ...history] : history;

    const reply = { id: uid(), role: 'assistant', content: '', reasoning: '', tokens: null, fired: [], model: prefs.model, pending: true };
    chat.messages.push(reply);
    if (prefs.tokenView) tokenModes.add(reply.id);
    renderTranscript({ stick: true });

    const filter = new MarkerFilter({
      onMarker: (slug) => {
        const trigger = triggers.find((t) => t.slug === slug);
        if (!trigger) return;
        reply.fired.push(trigger.name);
        runAction(app, trigger);
      },
    });

    controller = new AbortController();
    setBusy(true);
    const endLive = app.live(`${prefs.model} is writing`);
    try {
      await api.chatStream(
        connection,
        { model: prefs.model, messages, temperature: prefs.temperature, logprobs: prefs.tokenView },
        {
          signal: controller.signal,
          onDelta: (delta) => {
            reply.content += triggers.length ? filter.push(delta.text) : delta.text;
            reply.reasoning += delta.reasoning;
            if (delta.tokens.length) (reply.tokens ??= []).push(...delta.tokens);
            scheduleRender();
          },
        },
      );
    } catch (error) {
      if (isAbort(error)) reply.stopped = true;
      else reply.error = plainError(error);
    } finally {
      reply.content += filter.flush();
      reply.pending = false;
      controller = null;
      endLive();
      setBusy(false);
      saveChats();
      renderTranscript();
    }
  }

  function stop() {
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
    input,
    sendButton,
    stopButton,
  );

  // ----- options -----
  const triggerCount = () => usableTriggers(store.get('triggers'), store.get('triggerPrefs')).length;

  const options = h(
    'details',
    { class: 'options' },
    h('summary', null, 'Options'),
    h(
      'div',
      { class: 'options-body' },
      field(
        'Instructions for the model',
        h('textarea', { rows: 3, value: prefs.systemPrompt, placeholder: 'Optional. For example: Answer briefly and in plain language.', onChange: (e) => setPrefs({ systemPrompt: e.target.value }) }),
        'Sent at the start of every chat as the system prompt.',
      ),
      field(
        'Temperature',
        h('input', { type: 'number', min: '0', max: '2', step: '0.1', value: prefs.temperature, onChange: (e) => setPrefs({ temperature: Number(e.target.value) }) }),
        'Lower is steadier, higher is more varied.',
      ),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', checked: prefs.useTriggers, onChange: (e) => setPrefs({ useTriggers: e.target.checked }) }),
        h('span', null, `Let the model set off my triggers (${triggerCount()} ready)`),
      ),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', checked: prefs.tokenView, onChange: (e) => setPrefs({ tokenView: e.target.checked }) }),
        h('span', null, 'Ask for word-by-word confidence'),
      ),
      h('p', { class: 'field-hint' }, 'Confidence needs a server that reports token probabilities. If yours does not, replies simply arrive without it.'),
    ),
  );

  function exportChat() {
    const chat = activeChat();
    if (!chat?.messages.length) return app.toast('There is nothing to save yet.');
    const body = chat.messages.map((m) => `## ${m.role === 'user' ? 'You' : m.model || 'Model'}\n\n${m.content}\n`).join('\n');
    downloadFile(`${(chat.title || 'chat').replace(/[^\w-]+/g, '-').slice(0, 40)}.md`, `# ${chat.title || 'Chat'}\n\n${body}`, 'text/markdown');
  }

  const picker = modelPicker(app, prefs, (value) => {
    setPrefs(value);
    if (!activeChat()?.messages.length) renderTranscript();
  });

  fill(
    root,
    h(
      'section',
      { class: 'tool chat' },
      h(
        'aside',
        { class: 'side', 'aria-label': 'Chats' },
        h('button', { type: 'button', class: 'wide', onClick: newChat }, 'New chat'),
        list,
      ),
      h(
        'div',
        { class: 'stage' },
        h('header', { class: 'toolbar' }, h('h1', null, 'Chat'), picker, h('button', { type: 'button', class: 'quiet', onClick: exportChat }, 'Save as Markdown')),
        options,
        transcript,
        composer,
      ),
    ),
  );

  renderList();
  renderTranscript({ stick: true });

  return () => {
    stop();
    if (frame) cancelAnimationFrame(frame);
  };
}
