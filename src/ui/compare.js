// Compare: a blind test. Every contender answers the same message, the replies appear under
// neutral letters in a shuffled order, and you pick the one you prefer. The scoreboard stays
// hidden until you ask for it, so the running tally cannot sway your picks.

import { MAX_CONTENDERS, createRound, letterFor, pickByLetter, standings, transcript } from '../core/arena.js';
import { DEMO_CONNECTION_ID } from '../core/store.js';
import { isAbort, uid } from '../core/util.js';
import { fill, h } from './dom.js';
import { downloadFile, errorNote, field, findConnection, markdown, modelPicker, plainError, samplingControls } from './shared.js';

const starterContenders = () => [
  { id: uid(), name: 'Brief', connectionId: DEMO_CONNECTION_ID, model: 'demo-brief', systemPrompt: '', temperature: 0.7 },
  { id: uid(), name: 'Thorough', connectionId: DEMO_CONNECTION_ID, model: 'demo-thorough', systemPrompt: '', temperature: 0.7 },
  { id: uid(), name: 'Playful', connectionId: DEMO_CONNECTION_ID, model: 'demo-playful', systemPrompt: '', temperature: 0.7 },
];

export function mountCompare(app, root) {
  const { store, api } = app;
  let contenders = store.get('contenders');
  if (!contenders.length) {
    contenders = starterContenders();
    store.set('contenders', contenders);
  }
  const arena = store.get('arena');
  /** @type {{round: object, controller: AbortController, status: Record<string, string>}|null} */
  let live = null;
  let frame = 0;

  const saveContenders = () => store.set('contenders', contenders);
  const saveArena = () => {
    if (!store.set('arena', arena)) app.notifyStorageFull();
  };
  const nameOf = (id) => contenders.find((c) => c.id === id)?.name ?? 'Removed contender';
  const openRound = () => arena.rounds.find((round) => !round.winner) ?? null;
  /** Are names and scores on show? Always when not blind, otherwise only after a reveal. */
  const shown = () => !arena.blind || arena.reveal;

  // ----- contenders -----
  const setup = h('div', { class: 'contenders' });

  function renderSetup() {
    const locked = arena.rounds.length > 0;
    fill(
      setup,
      h(
        'fieldset',
        { class: 'shared-settings' },
        h('legend', null, 'Shared by every contender'),
        field(
          'Instructions',
          h('textarea', {
            rows: 2,
            value: arena.systemPrompt,
            placeholder: 'Optional system prompt that every contender receives.',
            onChange: (e) => {
              arena.systemPrompt = e.target.value;
              saveArena();
            },
          }),
        ),
        samplingControls(arena, (change) => {
          Object.assign(arena, change);
          saveArena();
        }),
        h(
          'label',
          { class: 'check' },
          h('input', {
            type: 'checkbox',
            checked: arena.blind,
            onChange: (e) => {
              arena.blind = e.target.checked;
              saveArena();
              renderBoard();
              renderRounds();
            },
          }),
          h('span', null, 'Keep names and scores hidden until I reveal them'),
        ),
        h('p', { class: 'field-hint' }, 'Hidden is the fair way to compare. Untick it to watch a running leaderboard instead.'),
      ),
      locked ? h('p', { class: 'field-hint' }, 'The lineup is locked while a session is running. Start a new session to change it.') : null,
      contenders.map((contender, index) =>
        h(
          'fieldset',
          { class: 'contender', disabled: locked },
          h('legend', null, `Contender ${index + 1}`),
          field(
            'Name',
            h('input', {
              type: 'text',
              value: contender.name,
              onChange: (e) => {
                contender.name = e.target.value.trim() || `Contender ${index + 1}`;
                saveContenders();
              },
            }),
          ),
          h(
            'div',
            { class: 'field' },
            h('span', { class: 'field-label' }, 'Model'),
            modelPicker(app, contender, (value) => {
              Object.assign(contender, value);
              saveContenders();
            }),
          ),
          field(
            'Extra instructions for this contender only',
            h('textarea', {
              rows: 2,
              value: contender.systemPrompt,
              placeholder: 'Optional. Give two contenders the same model and different instructions here to test prompts.',
              onChange: (e) => {
                contender.systemPrompt = e.target.value;
                saveContenders();
              },
            }),
          ),
          contenders.length > 2
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'quiet',
                  onClick: () => {
                    contenders.splice(index, 1);
                    saveContenders();
                    renderSetup();
                  },
                },
                'Remove',
              )
            : null,
        ),
      ),
      !locked && contenders.length < MAX_CONTENDERS
        ? h(
            'button',
            {
              type: 'button',
              onClick: () => {
                const base = contenders[contenders.length - 1];
                contenders.push({ id: uid(), name: `Contender ${contenders.length + 1}`, connectionId: base.connectionId, model: base.model, systemPrompt: '', temperature: 0.7 });
                saveContenders();
                renderSetup();
              },
            },
            'Add a contender',
          )
        : null,
    );
  }

  // ----- rounds -----
  const rounds = h('div', { class: 'rounds', role: 'log', 'aria-label': 'Comparison rounds' });

  function renderTake(round, id, index) {
    const letter = letterFor(index);
    const text = round.replies[id] ?? '';
    const error = round.errors?.[id];
    const state = live?.round === round ? live.status[id] : 'done';
    const decided = Boolean(round.winner);
    const won = round.winner === id;
    const canPick = !decided && state === 'done' && !error && text.trim() && Object.values(live?.status ?? {}).every((s) => s === 'done');

    return h(
      'article',
      { class: ['take', won && 'won', decided && !won && 'lost', state === 'writing' && 'writing'] },
      h('header', null, h('span', { class: 'letter', 'aria-label': `Reply ${letter}` }, letter), shown() && decided ? h('span', { class: 'who' }, nameOf(id)) : null, won ? h('span', { class: 'badge' }, 'Your pick') : null),
      error ? errorNote(error) : text ? markdown(text) : h('p', { class: 'waiting' }, 'Waiting for the first words'),
      canPick ? h('button', { type: 'button', class: 'primary', onClick: () => pick(round, letter) }, `Pick ${letter}`) : null,
    );
  }

  function renderRounds() {
    if (!arena.rounds.length) {
      fill(
        rounds,
        h(
          'div',
          { class: 'blank' },
          h('h2', null, 'Which model do you actually prefer?'),
          h('p', null, 'Send a message. Each contender answers, you see the replies as A, B, C without names, and you pick the best one. The conversation continues from your pick.'),
          h('p', null, 'Three demo voices are set up so you can try it now. Swap in your own models under Lineup.'),
        ),
      );
      return;
    }
    fill(
      rounds,
      arena.rounds.map((round, number) => {
        const decided = Boolean(round.winner);
        const takes = round.order.map((id, index) => renderTake(round, id, index));
        const winnerIndex = round.order.indexOf(round.winner);
        return h(
          'section',
          { class: ['round', decided && 'decided'] },
          h('div', { class: 'message from-user' }, h('div', { class: 'bubble' }, round.prompt)),
          decided
            ? [takes[winnerIndex], h('details', { class: 'others' }, h('summary', null, `Show the ${takes.length - 1} replies you passed over`), h('div', { class: 'takes' }, takes.filter((_, i) => i !== winnerIndex)))]
            : [
                h('div', { class: 'takes', style: { '--count': takes.length } }, takes),
                live?.round === round
                  ? null
                  : h('p', { class: 'field-hint' }, 'Pick a reply to continue, with the buttons or by pressing its letter on the keyboard. ', h('button', { type: 'button', class: 'link', onClick: () => discard(round) }, 'Skip this round')),
              ],
          h('span', { class: 'round-number' }, `Round ${number + 1}`),
        );
      }),
    );
  }

  function scheduleRender() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderRounds();
    });
  }

  async function ask(prompt) {
    const ready = contenders.filter((c) => c.model);
    if (ready.length < 2) return app.toast('At least two contenders need a model.', 'error');

    const history = transcript(arena.rounds);
    const round = createRound(ready.map((c) => c.id), prompt);
    arena.rounds.push(round);
    live = { round, controller: new AbortController(), status: Object.fromEntries(ready.map((c) => [c.id, 'writing'])) };
    setBusy(true);
    renderSetup();
    renderRounds();
    // Bring the new round to the top and leave it there, so the letters stay in view while replies grow.
    rounds.lastElementChild?.scrollIntoView({ block: 'start' });
    const endLive = app.live(`${ready.length} contenders are writing`);

    await Promise.all(
      ready.map(async (contender) => {
        const system = [arena.systemPrompt, contender.systemPrompt].map((text) => (text ?? '').trim()).filter(Boolean).join('\n\n');
        const messages = [...(system ? [{ role: 'system', content: system }] : []), ...history, { role: 'user', content: prompt }];
        round.replies[contender.id] = '';
        try {
          await api.chatStream(
            findConnection(app, contender.connectionId),
            { model: contender.model, messages, temperature: arena.temperature, topP: arena.topP, contextLength: arena.contextLength },
            {
              signal: live.controller.signal,
              onDelta: (delta) => {
                round.replies[contender.id] += delta.text;
                scheduleRender();
              },
            },
          );
        } catch (error) {
          if (!isAbort(error)) round.errors[contender.id] = plainError(error);
        } finally {
          live.status[contender.id] = 'done';
          scheduleRender();
        }
      }),
    );

    endLive();
    live = null;
    setBusy(false);
    saveArena();
    renderRounds();
    renderBoard();
  }

  function pick(round, letter) {
    pickByLetter(round, letter);
    saveArena();
    renderRounds();
    renderBoard();
    input.focus();
  }

  function discard(round) {
    arena.rounds.splice(arena.rounds.indexOf(round), 1);
    saveArena();
    renderSetup();
    renderRounds();
    renderBoard();
  }

  // ----- scoreboard -----
  const board = h('aside', { class: 'board', 'aria-label': 'Scoreboard' });

  function renderBoard() {
    const decided = arena.rounds.filter((r) => r.winner).length;
    const toggle = h(
      'button',
      {
        type: 'button',
        onClick: () => {
          arena.reveal = !arena.reveal;
          saveArena();
          renderBoard();
          renderRounds();
        },
      },
      arena.reveal ? 'Hide the scoreboard' : 'Reveal the scoreboard',
    );

    if (!shown()) {
      fill(
        board,
        h('h2', null, 'Scoreboard'),
        h('p', { class: 'tally' }, h('strong', null, String(decided)), decided === 1 ? ' round decided' : ' rounds decided'),
        h('p', { class: 'field-hint' }, 'Names and scores are hidden so they cannot sway your picks.'),
        decided ? toggle : null,
      );
      return;
    }
    const rows = standings(contenders, arena.rounds);
    fill(
      board,
      h('h2', null, 'Scoreboard'),
      h(
        'table',
        null,
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Contender'), h('th', { scope: 'col', class: 'num' }, 'Picks'), h('th', { scope: 'col', class: 'num' }, 'Rate'), h('th', { scope: 'col', class: 'num' }, 'Likely range'))),
        h(
          'tbody',
          null,
          rows.map((row) =>
            h(
              'tr',
              null,
              h('th', { scope: 'row' }, row.name, h('span', { class: 'sub' }, contenders.find((c) => c.id === row.id)?.model ?? '')),
              h('td', { class: 'num' }, `${row.wins} of ${row.rounds}`),
              h('td', { class: 'num' }, row.rounds ? [h('span', { class: 'rate-bar', style: { '--share': `${Math.round(row.rate * 100)}%` } }), `${Math.round(row.rate * 100)}%`] : ''),
              h('td', { class: 'num' }, row.rounds ? `${Math.round(row.low * 100)} to ${Math.round(row.high * 100)}%` : ''),
            ),
          ),
        ),
      ),
      h('p', { class: 'field-hint' }, 'Likely range is a 95% Wilson interval. With few rounds it is wide, which is the honest answer: keep going before you trust a winner.'),
      arena.blind ? toggle : null,
    );
  }

  // ----- composer and toolbar -----
  const input = h('textarea', {
    rows: 2,
    placeholder: 'Message for every contender. Enter sends.',
    'aria-label': 'Message for every contender',
    onKeydown: (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submit();
      }
    },
  });
  const sendButton = h('button', { type: 'submit', class: 'primary' }, 'Send to all');
  const stopButton = h('button', { type: 'button', hidden: true, onClick: () => live?.controller.abort() }, 'Stop');

  function setBusy(busy) {
    sendButton.hidden = busy;
    stopButton.hidden = !busy;
  }

  function submit() {
    const text = input.value.trim();
    if (!text || live) return;
    if (openRound()) return app.toast('Pick a reply for the current round first, or skip it.', 'error');
    input.value = '';
    ask(text);
  }

  function newSession() {
    if (arena.rounds.length && !confirm('Start a new session? The current rounds and scores will be cleared.')) return;
    live?.controller.abort();
    arena.rounds = [];
    arena.reveal = false;
    saveArena();
    renderSetup();
    renderRounds();
    renderBoard();
  }

  function exportResults() {
    if (!arena.rounds.some((r) => r.winner)) return app.toast('Decide at least one round first.');
    const data = {
      exportedAt: new Date().toISOString(),
      shared: { systemPrompt: arena.systemPrompt, temperature: arena.temperature, topP: arena.topP, contextLength: arena.contextLength },
      contenders: contenders.map(({ id, name, model, systemPrompt }) => ({ id, name, model, extraInstructions: systemPrompt })),
      standings: standings(contenders, arena.rounds),
      rounds: arena.rounds.filter((r) => r.winner).map((r) => ({ prompt: r.prompt, shownOrder: r.order.map(nameOf), winner: nameOf(r.winner), replies: Object.fromEntries(r.order.map((id) => [nameOf(id), r.replies[id] ?? ''])) })),
    };
    downloadFile('comparison-results.json', JSON.stringify(data, null, 2), 'application/json');
  }

  /** Press A, B, C... to pick a reply when a round is ready and you are not typing. */
  function onKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || live) return;
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select')) return;
    const round = openRound();
    const letter = event.key.length === 1 ? event.key.toUpperCase() : '';
    const index = round ? 'ABCDEFGH'.indexOf(letter) : -1;
    if (!letter || index === -1 || index >= round.order.length) return;
    const id = round.order[index];
    if (round.errors?.[id] || !(round.replies[id] ?? '').trim()) return;
    event.preventDefault();
    pick(round, letter);
  }
  document.addEventListener('keydown', onKey);

  fill(
    root,
    h(
      'section',
      { class: 'tool compare' },
      h(
        'div',
        { class: 'stage' },
        h(
          'header',
          { class: 'toolbar' },
          h('h1', null, 'Compare'),
          h('span', { class: 'grow' }),
          h('button', { type: 'button', class: 'quiet', onClick: exportResults }, 'Save results'),
          h('button', { type: 'button', onClick: newSession }, 'New session'),
        ),
        h('details', { class: 'options' }, h('summary', null, 'Lineup'), setup),
        rounds,
        h(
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
        ),
      ),
      board,
    ),
  );

  renderSetup();
  renderRounds();
  renderBoard();
  rounds.scrollTop = rounds.scrollHeight;

  return () => {
    document.removeEventListener('keydown', onKey);
    live?.controller.abort();
    if (frame) cancelAnimationFrame(frame);
  };
}
