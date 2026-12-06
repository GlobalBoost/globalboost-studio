// Tiny helpers for building the interface with plain DOM calls. Text always goes in through
// text nodes, never through HTML strings, so content from a model cannot inject markup.

const SVG_NS = 'http://www.w3.org/2000/svg';
const PROPERTIES = new Set(['value', 'checked', 'disabled', 'selected', 'readOnly', 'hidden', 'open', 'indeterminate', 'htmlFor', 'tabIndex']);

function apply(element, props) {
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) {
      if (PROPERTIES.has(key)) element[key] = false;
      continue;
    }
    if (key === 'class') element.setAttribute('class', Array.isArray(value) ? value.filter(Boolean).join(' ') : value);
    else if (key === 'style' && typeof value === 'object') {
      for (const [name, v] of Object.entries(value)) {
        if (name.startsWith('--')) element.style.setProperty(name, v);
        else element.style[name] = v;
      }
    } else if (key === 'dataset') Object.assign(element.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2).toLowerCase(), value);
    else if (PROPERTIES.has(key) && key in element) element[key] = value;
    else element.setAttribute(key, value === true ? '' : String(value));
  }
}

function append(parent, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false || child === true) continue;
    if (Array.isArray(child)) append(parent, child);
    else if (child instanceof Node) parent.appendChild(child);
    else parent.appendChild(document.createTextNode(String(child)));
  }
}

/** Create an HTML element: h('button', { class: 'primary', onClick: save }, 'Save'). */
export function h(tag, props, ...children) {
  const element = document.createElement(tag);
  apply(element, props);
  append(element, children);
  return element;
}

/** Create an SVG element. */
export function svg(tag, props, ...children) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2).toLowerCase(), value);
    else element.setAttribute(key, String(value));
  }
  append(element, children);
  return element;
}

/** Replace everything inside an element. */
export function fill(element, ...children) {
  element.replaceChildren();
  append(element, children);
  return element;
}

const ICONS = {
  chat: 'M4 5h16v11H10l-5 4v-4H4z',
  compare: 'M4 4h6v16H4zM14 4h6v16h-6z',
  write: 'M4 20h16M6 16.5 16.5 6l2.5 2.5L8.5 19H6z',
  maps: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3.2 3.2 3.2 14.8 0 18M12 3c-3.2 3.2-3.2 14.8 0 18',
  triggers: 'M13 2 5 14h6l-1 8 8-12h-6z',
  connections: 'M7 8h10v3a5 5 0 0 1-10 0zM9.5 3v5M14.5 3v5M12 16v5',
  keys: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8',
  rooms: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0M16 11.5a3 3 0 1 0-.5-6M15.5 20h5.5a5.5 5.5 0 0 0-4.5-5.4',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  theme: 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
};

/** A small line icon by name. Decorative, so hidden from screen readers. */
export function icon(name, size = 20) {
  return svg(
    'svg',
    { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'icon' },
    svg('path', { d: ICONS[name] ?? '' }),
  );
}
