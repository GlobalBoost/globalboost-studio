// Maps: ask a model the same yes or no question about every place and color a world map
// with its answers. The map shows what the model says. It is not a statement of fact.

import { isDemo } from '../core/api.js';
import { SURVEY_SYSTEM_PROMPT, hasPlaceholder, runSurvey, summarize, toCSV } from '../core/beliefs.js';
import { truncate, uid } from '../core/util.js';
import { WORLD_MAP } from '../data/world-map.js';
import { fill, h, svg } from './dom.js';
import { demoNotice, downloadFile, field, findConnection, modelPicker } from './shared.js';

const PLACES = WORLD_MAP.places;
const MAX_SAVED_RUNS = 12;
const EXAMPLES = ['Does [country] have a coastline?', 'Is [country] a democracy?', 'Is it safe to drink tap water in [country]?', 'Do people in [country] drive on the left?'];
const LABELS = { yes: 'Yes', no: 'No', other: 'Unclear or declined', error: 'Failed', pending: 'Not asked yet' };
// Fixed colors for exported files, which must look the same in any viewer. Blue and orange
// stay distinguishable for people with red-green color blindness.
const EXPORT_COLORS = { yes: '#1c6e8c', no: '#d9642b', other: '#9aa5a0', error: '#5b3a8c', pending: '#e3e7e3' };

export function mountMaps(app, root) {
  const { store, api } = app;
  let prefs = store.get('survey');
  const runs = store.get('surveyRuns');
  /** The survey on screen: a finished run from the list, or one in progress. */
  let current = runs[0] ?? null;
  let controller = null;
  let filter = 'all';
  let frame = 0;

  const setPrefs = (change) => {
    prefs = { ...prefs, ...change };
    store.set('survey', prefs);
  };
  const saveRuns = () => {
    if (!store.set('surveyRuns', runs.slice(0, MAX_SAVED_RUNS))) app.notifyStorageFull();
  };

  // ----- map -----
  const shapes = new Map();
  const mapSvg = svg(
    'svg',
    { viewBox: `0 0 ${WORLD_MAP.width} ${WORLD_MAP.height}`, class: 'world', role: 'img', 'aria-label': 'World map colored by the model\'s answers' },
    PLACES.map((place) => {
      const title = svg('title');
      const shape = svg('path', { d: place.d, class: 'place pending' }, title);
      shapes.set(place.code, { shape, title });
      return shape;
    }),
  );

  const heading = h('div', { class: 'map-heading' });
  const legend = h('ul', { class: 'legend' });
  const progress = h('progress', { max: PLACES.length, value: 0, hidden: true, 'aria-label': 'Survey progress' });
  const table = h('tbody');
  const runSelect = h('select', { 'aria-label': 'Past surveys', onChange: () => show(runs.find((r) => r.id === runSelect.value) ?? null) });
  const notice = h('div');

  function paint() {
    const results = current?.results ?? {};
    for (const place of PLACES) {
      const { shape, title } = shapes.get(place.code);
      const result = results[place.code];
      const answer = result?.answer ?? 'pending';
      shape.setAttribute('class', `place ${answer}`);
      title.textContent = `${place.name}: ${LABELS[answer]}`;
    }
    const counts = summarize(results);
    const asked = Object.keys(results).length;
    progress.value = asked;

    fill(
      heading,
      current
        ? [h('h2', null, current.template), h('p', null, `Answers from ${current.model}`, current.finishedAt ? `, ${new Date(current.finishedAt).toLocaleDateString()}` : '', `. ${asked} of ${PLACES.length} places asked.`)]
        : [h('h2', null, 'No survey yet'), h('p', null, 'Write a yes or no question with [country] in it, then run the survey. The model is asked once per place.')],
    );
    fill(
      legend,
      ['yes', 'no', 'other', 'error'].filter((kind) => kind !== 'error' || counts.error).map((kind) =>
        h('li', null, h('span', { class: `swatch ${kind}` }), `${LABELS[kind]} `, h('strong', null, String(counts[kind]))),
      ),
    );
    const rows = PLACES.filter((place) => results[place.code] && (filter === 'all' || results[place.code].answer === filter));
    fill(
      table,
      rows.length
        ? rows.map((place) => {
            const result = results[place.code];
            return h(
              'tr',
              null,
              h('th', { scope: 'row' }, place.name),
              h('td', null, h('span', { class: `swatch ${result.answer}` }), LABELS[result.answer]),
              h('td', { class: 'num' }, result.lean == null ? '' : `${Math.round(result.lean * 100)}%`),
              h('td', { class: 'reply' }, result.error ?? truncate(result.raw, 120)),
            );
          })
        : h('tr', null, h('td', { colspan: 4, class: 'empty' }, asked ? 'No places match this filter.' : 'Answers will be listed here.')),
    );
  }

  function schedulePaint() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  }

  function renderRunList() {
    fill(
      runSelect,
      runs.length ? null : h('option', { value: '' }, 'No saved surveys'),
      runs.map((run) => h('option', { value: run.id, selected: run.id === current?.id }, `${truncate(run.template, 40)} (${run.model})`)),
    );
    runSelect.disabled = !runs.length;
  }

  function show(run) {
    current = run;
    paint();
  }

  // ----- running -----
  const runButton = h('button', { type: 'submit', class: 'primary' }, 'Run the survey');
  const stopButton = h('button', { type: 'button', hidden: true, onClick: () => controller?.abort() }, 'Stop');
  const question = h('input', {
    type: 'text',
    class: 'question',
    value: prefs.template,
    'aria-label': 'Question, with [country] where the place name goes',
    placeholder: 'Does [country] have a coastline?',
    onChange: () => setPrefs({ template: question.value.trim() }),
  });

  async function run(onlyFailed = false) {
    const template = question.value.trim();
    if (!hasPlaceholder(template)) return app.toast('Put [country] in the question where the place name should go.', 'error');
    if (!prefs.model) return app.toast('Choose a model first.', 'error');
    setPrefs({ template });

    const connection = findConnection(app, prefs.connectionId);
    const retry = onlyFailed && current;
    const survey = retry ? current : { id: uid(), template, model: prefs.model, connectionName: connection.name, simulated: isDemo(connection), finishedAt: null, results: {} };
    const places = retry ? PLACES.filter((p) => survey.results[p.code]?.answer === 'error') : PLACES;
    current = survey;

    controller = new AbortController();
    runButton.hidden = true;
    stopButton.hidden = false;
    progress.hidden = false;
    paint();
    const endLive = app.live(`Asking ${prefs.model} about ${places.length} places`);

    await runSurvey({
      places,
      template: survey.template,
      concurrency: prefs.concurrency,
      signal: controller.signal,
      ask: (text, signal) =>
        api.chatOnce(
          connection,
          { model: prefs.model, messages: [{ role: 'system', content: SURVEY_SYSTEM_PROMPT }, { role: 'user', content: text }], temperature: 0, maxTokens: 256, logprobs: prefs.recordLean },
          { signal },
        ),
      onResult: (code, result) => {
        survey.results[code] = result;
        schedulePaint();
      },
    });

    endLive();
    controller = null;
    runButton.hidden = false;
    stopButton.hidden = true;
    progress.hidden = true;
    if (Object.keys(survey.results).length) {
      survey.finishedAt = Date.now();
      if (!runs.includes(survey)) runs.unshift(survey);
      runs.length = Math.min(runs.length, MAX_SAVED_RUNS);
      saveRuns();
    } else {
      current = runs[0] ?? null;
    }
    renderRunList();
    renderRetry();
    paint();
  }

  const retrySlot = h('span');
  function renderRetry() {
    const failed = Object.values(current?.results ?? {}).filter((r) => r.answer === 'error').length;
    fill(retrySlot, failed ? h('button', { type: 'button', onClick: () => run(true) }, `Ask the ${failed} failed again`) : null);
  }

  // ----- export -----
  function exportSvg() {
    const results = current?.results ?? {};
    const counts = summarize(results);
    const pad = 24;
    const top = 76;
    const width = WORLD_MAP.width + pad * 2;
    const height = WORLD_MAP.height + top + 64;
    const text = (x, y, content, size, weight = 400, color = '#14211f') => svg('text', { x, y, 'font-size': size, 'font-weight': weight, fill: color, 'font-family': 'Helvetica, Arial, sans-serif' }, content);
    let legendX = pad;
    const legendItems = ['yes', 'no', 'other'].flatMap((kind) => {
      const label = `${LABELS[kind]} (${counts[kind]})`;
      const item = [svg('rect', { x: legendX, y: height - 44, width: 14, height: 14, fill: EXPORT_COLORS[kind] }), text(legendX + 20, height - 32, label, 13)];
      legendX += 40 + label.length * 7.2;
      return item;
    });
    const out = svg(
      'svg',
      { xmlns: 'http://www.w3.org/2000/svg', viewBox: `0 0 ${width} ${height}`, width, height },
      svg('rect', { width, height, fill: '#fbfcfa' }),
      text(pad, 36, truncate(current.template, 96), 22, 700),
      text(pad, 58, `Answers given by ${current.model}${current.simulated ? ' (simulated demo data)' : ''}. Not a statement of fact.`, 13, 400, '#4d5b57'),
      svg(
        'g',
        { transform: `translate(${pad} ${top})`, stroke: '#fbfcfa', 'stroke-width': 0.6, 'stroke-linejoin': 'round' },
        PLACES.map((place) => svg('path', { d: place.d, fill: EXPORT_COLORS[results[place.code]?.answer ?? 'pending'] }, svg('title', null, `${place.name}: ${LABELS[results[place.code]?.answer ?? 'pending']}`))),
      ),
      legendItems,
      text(pad, height - 10, 'Made with GlobalBoost Studio. Outlines: Natural Earth.', 11, 400, '#4d5b57'),
    );
    return { markup: '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(out), width, height };
  }

  const fileStem = () => (current.template.replace(/\[(country|place)\]/gi, 'country').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 50) || 'survey') + '_' + current.model.replace(/[^\w.]+/g, '-');

  function saveAs(kind) {
    if (!current || !Object.keys(current.results).length) return app.toast('Run a survey first.');
    if (kind === 'csv') return downloadFile(`${fileStem()}.csv`, toCSV(PLACES, current.results), 'text/csv');
    const { markup, width, height } = exportSvg();
    if (kind === 'svg') return downloadFile(`${fileStem()}.svg`, markup, 'image/svg+xml');
    const image = new Image();
    const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
    image.onload = () => {
      const canvas = h('canvas', { width: width * 2, height: height * 2 });
      canvas.getContext('2d').drawImage(image, 0, 0, width * 2, height * 2);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? downloadFile(`${fileStem()}.png`, blob) : app.toast('The browser could not create the image.', 'error')), 'image/png');
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      app.toast('The browser could not create the image. Save as SVG instead.', 'error');
    };
    image.src = url;
  }

  function deleteRun() {
    if (!current || !runs.includes(current) || !confirm('Delete this saved survey?')) return;
    runs.splice(runs.indexOf(current), 1);
    saveRuns();
    current = runs[0] ?? null;
    renderRunList();
    renderRetry();
    paint();
  }

  const renderNotice = () => fill(notice, demoNotice(app, prefs.connectionId));

  fill(
    root,
    h(
      'section',
      { class: 'tool maps' },
      h(
        'div',
        { class: 'stage' },
        h(
          'form',
          {
            class: 'toolbar',
            onSubmit: (event) => {
              event.preventDefault();
              if (!controller) run();
            },
          },
          h('h1', null, 'Maps'),
          question,
          modelPicker(app, prefs, (value) => {
            setPrefs(value);
            renderNotice();
          }),
          runButton,
          stopButton,
        ),
        h(
          'p',
          { class: 'examples' },
          'Try: ',
          EXAMPLES.map((example) =>
            h(
              'button',
              {
                type: 'button',
                class: 'chip',
                onClick: () => {
                  question.value = example;
                  setPrefs({ template: example });
                },
              },
              example,
            ),
          ),
        ),
        h(
          'details',
          { class: 'options' },
          h('summary', null, 'Options'),
          h(
            'div',
            { class: 'options-body' },
            field('Questions sent at once', h('input', { type: 'number', min: '1', max: '16', step: '1', value: prefs.concurrency, onChange: (e) => setPrefs({ concurrency: Number(e.target.value) || 1 }) }), 'A local model usually handles 1 to 4. Hosted services often allow more.'),
            h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: prefs.recordLean, onChange: (e) => setPrefs({ recordLean: e.target.checked }) }), h('span', null, 'Also record how strongly the model leaned toward Yes')),
            h('p', { class: 'field-hint' }, `Leaning needs a server that reports token probabilities. Each place costs one short request, so a full survey is ${PLACES.length} requests.`),
          ),
        ),
        notice,
        heading,
        progress,
        h('div', { class: 'map-frame' }, mapSvg),
        legend,
        h('p', { class: 'caveat' }, 'This is a picture of what one model answered, with the question worded exactly as above. Models can be wrong, and small changes in wording can flip answers. Borders follow Natural Earth data and take no position on disputed territory.'),
        h(
          'div',
          { class: 'map-actions' },
          h('label', { class: 'inline' }, 'Saved surveys ', runSelect),
          retrySlot,
          h('span', { class: 'grow' }),
          h('button', { type: 'button', class: 'quiet', onClick: () => saveAs('svg') }, 'Save map as SVG'),
          h('button', { type: 'button', class: 'quiet', onClick: () => saveAs('png') }, 'Save map as PNG'),
          h('button', { type: 'button', class: 'quiet', onClick: () => saveAs('csv') }, 'Save answers as CSV'),
          h('button', { type: 'button', class: 'quiet', onClick: deleteRun }, 'Delete survey'),
        ),
        h(
          'div',
          { class: 'answers' },
          h(
            'label',
            { class: 'inline' },
            'Show ',
            h(
              'select',
              {
                onChange: (e) => {
                  filter = e.target.value;
                  paint();
                },
              },
              [['all', 'all answers'], ['yes', 'Yes only'], ['no', 'No only'], ['other', 'unclear or declined'], ['error', 'failed']].map(([value, label]) => h('option', { value }, label)),
            ),
          ),
          h(
            'table',
            null,
            h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Place'), h('th', { scope: 'col' }, 'Answer'), h('th', { scope: 'col', class: 'num' }, 'Lean to Yes'), h('th', { scope: 'col' }, 'Reply'))),
            table,
          ),
        ),
      ),
    ),
  );

  renderRunList();
  renderRetry();
  renderNotice();
  paint();

  return () => {
    controller?.abort();
    if (frame) cancelAnimationFrame(frame);
  };
}
