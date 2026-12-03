// The list of keyboard shortcuts, shown from the rail or by pressing "?".

import { h } from './dom.js';

const key = (label) => h('kbd', null, label);

const GROUPS = [
  ['Everywhere', [[['?'], 'Show this list'], [['Alt', '1 to 6'], 'Switch to Chat, Compare, Write, Maps, Triggers or Connections']]],
  ['Chat', [[['Enter'], 'Send the message'], [['Shift', 'Enter'], 'Start a new line'], [['Esc'], 'Stop the reply']]],
  ['Compare', [[['Enter'], 'Send the message to every contender'], [['A'], 'Pick reply A, and likewise B, C and so on']]],
  ['Write', [[['Ctrl', 'Enter'], 'Suggest the next paragraph (Cmd on a Mac)'], [['←'], 'Use the left suggestion, or press 1'], [['→'], 'Use the right suggestion, or press 2'], [['↓'], 'New suggestions'], [['↑'], 'Undo the last pick'], [['Esc'], 'Back to editing']]],
  ['Maps', [[['Enter'], 'Run the survey, from the question box']]],
];

let dialog = null;

export function openShortcuts() {
  if (!dialog) {
    dialog = h(
      'dialog',
      { class: 'shortcuts', 'aria-label': 'Keyboard shortcuts' },
      h('h2', null, 'Keyboard shortcuts'),
      GROUPS.map(([title, rows]) => [
        h('h3', null, title),
        h('table', null, h('tbody', null, rows.map(([keys, does]) => h('tr', null, h('th', { scope: 'row' }, keys.flatMap((k, i) => (i ? [' + ', key(k)] : [key(k)]))), h('td', null, does))))),
      ]),
      h('form', { method: 'dialog' }, h('button', { type: 'submit', class: 'primary' }, 'Close')),
    );
    // A click on the dimmed area around the box closes it.
    dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
    document.body.appendChild(dialog);
  }
  if (!dialog.open) dialog.showModal();
}
