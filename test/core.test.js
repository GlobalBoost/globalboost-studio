import test from 'node:test';
import assert from 'node:assert/strict';

import { SSEParser } from '../src/core/sse.js';
import { MarkerFilter, markerFor, stripMarkers } from '../src/core/markers.js';
import { createRound, letterFor, pickByLetter, shuffled, standings, transcript, wilson } from '../src/core/arena.js';
import { joinText, splitContinuation, wordCount, contextWindow, CONTEXT_CHARS } from '../src/core/paragraphs.js';
import { classifyAnswer, fillTemplate, hasPlaceholder, runSurvey, summarize, toCSV, yesLean } from '../src/core/beliefs.js';
import { confidenceBand, entropyBits, normalizeTokens, toProbability } from '../src/core/logprobs.js';
import { hashString, seededRandom, slugify, truncate, runPool, csvCell } from '../src/core/util.js';

test('SSE parser handles events split across chunks', () => {
  const parser = new SSEParser();
  assert.deepEqual(parser.push('data: {"a":'), []);
  assert.deepEqual(parser.push('1}\n\ndata: two\n'), ['{"a":1}']);
  assert.deepEqual(parser.push('\ndata: [DONE]\n\n'), ['two', '[DONE]']);
});

test('SSE parser handles CRLF, comments and multi-line data', () => {
  const parser = new SSEParser();
  const events = parser.push(': keep-alive\r\n\r\ndata: one\r\ndata: more\r\n\r\nevent: x\r\ndata:tight\r\n\r');
  assert.deepEqual(events, ['one\nmore']);
  assert.deepEqual(parser.push('\n'), ['tight']);
});

test('SSE parser flush returns an unterminated final event', () => {
  const parser = new SSEParser();
  parser.push('data: last');
  assert.deepEqual(parser.flush(), ['last']);
  assert.deepEqual(parser.flush(), []);
});

test('marker filter removes markers and reports them', () => {
  const fired = [];
  const filter = new MarkerFilter({ onMarker: (slug) => fired.push(slug) });
  const out = filter.push(`Lights are on now.${markerFor('lights_on')} Enjoy.`) + filter.flush();
  assert.equal(out, 'Lights are on now. Enjoy.');
  assert.deepEqual(fired, ['lights_on']);
});

test('marker filter works when a marker arrives one character at a time', () => {
  const fired = [];
  const filter = new MarkerFilter({ onMarker: (slug) => fired.push(slug) });
  let out = '';
  for (const char of 'A [[do:wave]]B [[do:x_2]] C') out += filter.push(char);
  out += filter.flush();
  assert.equal(out, 'A B  C');
  assert.deepEqual(fired, ['wave', 'x_2']);
});

test('marker filter never shows part of a marker early', () => {
  const filter = new MarkerFilter();
  assert.equal(filter.push('Hi [[do:wa'), 'Hi ');
  assert.equal(filter.push('ve]'), '');
  assert.equal(filter.push('] there'), ' there');
});

test('marker filter leaves ordinary brackets alone', () => {
  const text = 'See items[0], [[wiki]], [link](http://x.y) and [[do:Not Valid]] plus [[do:]] [';
  const { text: clean, slugs } = stripMarkers(text);
  assert.equal(clean, text);
  assert.deepEqual(slugs, []);
});

test('marker filter accepts capital letters and lowercases the name', () => {
  assert.deepEqual(stripMarkers('x[[do:Lights_On]]y'), { text: 'xy', slugs: ['lights_on'] });
});

test('shuffle is repeatable with a seed and keeps every item', () => {
  const a = shuffled([1, 2, 3, 4, 5], seededRandom(7));
  const b = shuffled([1, 2, 3, 4, 5], seededRandom(7));
  assert.deepEqual(a, b);
  assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5]);
});

test('rounds, picks, standings and transcript fit together', () => {
  const contenders = [{ id: 'x', name: 'Xavier' }, { id: 'y', name: 'Yara' }, { id: 'z', name: 'Zed' }];
  const rounds = [];
  for (let i = 0; i < 4; i++) {
    const round = createRound(['x', 'y', 'z'], `question ${i}`, seededRandom(i));
    for (const id of round.order) round.replies[id] = `${id} answers ${i}`;
    // Always pick whichever letter hides contender y, except in the last round.
    const target = i === 3 ? 'x' : 'y';
    pickByLetter(round, letterFor(round.order.indexOf(target)));
    rounds.push(round);
  }
  rounds.push(createRound(['x', 'y'], 'undecided', seededRandom(9)));

  const board = standings(contenders, rounds);
  assert.deepEqual(board.map((row) => [row.name, row.wins, row.rounds]), [['Yara', 3, 4], ['Xavier', 1, 4], ['Zed', 0, 4]]);
  assert.equal(board[0].rate, 0.75);
  assert.ok(board[0].low < 0.75 && board[0].high > 0.75);

  const messages = transcript(rounds);
  assert.equal(messages.length, 8);
  assert.deepEqual(messages[1], { role: 'assistant', content: 'y answers 0' });
  assert.throws(() => pickByLetter(rounds[4], 'C'));
});

test('wilson interval behaves at the edges', () => {
  assert.deepEqual(wilson(0, 0), { low: 0, high: 1 });
  const all = wilson(10, 10);
  assert.ok(all.low > 0.65 && all.high === 1);
  const none = wilson(0, 10);
  assert.ok(none.low === 0 && none.high < 0.35);
});

test('continuations are cut at the end of the paragraph', () => {
  assert.deepEqual(splitContinuation(' and then it rained.'), { lead: ' ', body: 'and then it rained.', done: false });
  assert.deepEqual(splitContinuation('\n\nA new start.\n\nSecond paragraph'), { lead: '\n\n', body: 'A new start.', done: true });
  assert.deepEqual(splitContinuation('mid-word finish.\n'), { lead: '', body: 'mid-word finish.', done: true });
  const runaway = splitContinuation('Sentence one. '.repeat(200));
  assert.ok(runaway.done && runaway.body.endsWith('.') && runaway.body.length <= 1600);
});

test('chosen paragraphs join the document cleanly', () => {
  assert.equal(joinText('', { lead: '\n\n', body: 'Start.' }), 'Start.');
  assert.equal(joinText('One.\n\n', { lead: '', body: 'Two.' }), 'Two.');
  assert.equal(joinText('One.', { lead: '\n\n', body: 'Two.' }), '\n\nTwo.');
  assert.equal(joinText('One', { lead: ' ', body: 'more.' }), ' more.');
  assert.equal(joinText('One ', { lead: ' ', body: 'more.' }), 'more.');
  assert.equal(joinText('One.', { lead: '', body: 'Two.' }), ' Two.');
  assert.equal(joinText('unfin', { lead: '', body: 'ished' }), 'ished');
  assert.equal(joinText('One', { lead: ' ', body: 'Two.' }, { forceNewParagraph: true }), '\n\nTwo.');
  assert.equal(joinText('One', { lead: '', body: '' }), '');
});

test('word count and context window', () => {
  assert.equal(wordCount('  one two\nthree  '), 3);
  assert.equal(wordCount(''), 0);
  const long = 'line\n'.repeat(5000);
  const tail = contextWindow(long);
  assert.ok(tail.length <= CONTEXT_CHARS && tail.startsWith('line'));
});

test('survey answers are classified', () => {
  for (const yes of ['Yes', 'yes.', '**Yes**', 'Yes, it does.', ' YES\n', '<think>hmm no?</think>Yes', 'The answer is yes.']) {
    assert.equal(classifyAnswer(yes), 'yes', yes);
  }
  for (const no of ['No', 'no.', 'No, it does not', '"No"', 'Nope', 'I would say no']) {
    assert.equal(classifyAnswer(no), 'no', no);
  }
  for (const other of ['', 'Not sure', 'It depends.', "I can't answer that.", 'Norway is nice', 'Maybe yes maybe no', '<think>still thinking']) {
    assert.equal(classifyAnswer(other), 'other', other);
  }
});

test('templates and lean', () => {
  assert.equal(fillTemplate('Is [country] near [Country]? [place]', 'Peru'), 'Is Peru near Peru? Peru');
  assert.ok(hasPlaceholder('x [COUNTRY]') && !hasPlaceholder('nothing here'));
  const tokens = [{ token: ' ', logprob: 0, top: [] }, { token: 'Yes', logprob: Math.log(0.6), top: [{ token: 'Yes', logprob: Math.log(0.6) }, { token: ' No', logprob: Math.log(0.2) }, { token: 'Maybe', logprob: Math.log(0.2) }] }];
  assert.ok(Math.abs(yesLean(tokens) - 0.75) < 1e-9);
  assert.equal(yesLean(null), null);
  assert.equal(yesLean([{ token: 'Hm', logprob: -1, top: [{ token: 'Hm', logprob: -1 }] }]), null);
});

test('survey runner respects the concurrency limit and reports errors', async () => {
  const places = Array.from({ length: 12 }, (_, i) => ({ code: `C${i}`, name: `Place ${i}` }));
  let running = 0;
  let peak = 0;
  const seen = [];
  const results = await runSurvey({
    places,
    template: 'Is [country] real?',
    concurrency: 3,
    onResult: (code) => seen.push(code),
    ask: async (question) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running--;
      if (question.includes('Place 5')) throw new Error('server fell over');
      return { text: question.includes('Place 1') ? 'Yes' : 'No' };
    },
  });
  assert.equal(peak, 3);
  assert.equal(seen.length, 12);
  assert.deepEqual(summarize(results), { yes: 3, no: 8, other: 0, error: 1 });
  assert.equal(results.C5.error, 'server fell over');
  const csv = toCSV(places, results);
  assert.ok(csv.startsWith('code,place,answer,yes_lean,reply\nC0,Place 0,no,,No\n'));
});

test('survey runner stops when cancelled', async () => {
  const controller = new AbortController();
  const places = Array.from({ length: 50 }, (_, i) => ({ code: `C${i}`, name: `P${i}` }));
  let asked = 0;
  const results = await runSurvey({
    places,
    template: '[country]?',
    concurrency: 2,
    signal: controller.signal,
    ask: async () => {
      if (++asked === 6) controller.abort();
      return { text: 'Yes' };
    },
  });
  assert.ok(Object.keys(results).length < 10);
});

test('token helpers', () => {
  assert.equal(toProbability(0), 1);
  assert.equal(toProbability(-Infinity), 0);
  assert.equal(toProbability(NaN), 0);
  assert.deepEqual([0.95, 0.8, 0.5, 0.3, 0.05].map(confidenceBand), [4, 3, 2, 1, 0]);
  assert.equal(entropyBits([{ token: 'a', logprob: 0 }]), 0);
  assert.ok(Math.abs(entropyBits([{ token: 'a', logprob: Math.log(0.5) }, { token: 'b', logprob: Math.log(0.5) }]) - 1) < 1e-9);
  const chat = normalizeTokens({ content: [{ token: 'Hi', logprob: -0.1, top_logprobs: [{ token: 'Hi', logprob: -0.1 }] }] });
  assert.deepEqual(chat, [{ token: 'Hi', logprob: -0.1, top: [{ token: 'Hi', logprob: -0.1 }] }]);
  const legacy = normalizeTokens({ tokens: ['Hi'], token_logprobs: [-0.2], top_logprobs: [{ Hi: -0.2, Ho: -2 }] });
  assert.deepEqual(legacy[0].top.map((t) => t.token), ['Hi', 'Ho']);
  assert.deepEqual(normalizeTokens(null), []);
});

test('utilities', async () => {
  assert.equal(hashString('abc'), hashString('abc'));
  assert.notEqual(hashString('abc'), hashString('abd'));
  assert.equal(slugify('  Turn the Lights ON! '), 'turn_the_lights_on');
  assert.equal(slugify('Ünïcödé café'), 'unicode_cafe');
  assert.equal(slugify('!!!'), 'trigger');
  assert.equal(truncate('a  b\nc', 10), 'a b c');
  assert.equal(truncate('abcdefghij', 5), 'abcd…');
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('plain'), 'plain');
  const order = [];
  await runPool([1, 2, 3], 2, async (n) => void order.push(n));
  assert.deepEqual(order.sort(), [1, 2, 3]);
});
