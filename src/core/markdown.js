// A small Markdown reader for model replies. It turns text into a plain tree of nodes and
// never produces HTML strings, so nothing a model writes can inject markup into the page.
// Supported: headings, paragraphs, bullet and numbered lists, quotes, code blocks,
// horizontal rules, bold, italic, inline code and links.

/** Only these link types are allowed. Anything else is shown as plain text. */
export function safeHref(url) {
  const trimmed = String(url ?? '').trim();
  return /^(https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : null;
}

const INLINE_PATTERNS = [
  { type: 'code', regex: /`([^`\n]+)`/ },
  { type: 'strong', regex: /\*\*([^\s*](?:[^\n]*?[^\s*])?)\*\*/ },
  { type: 'em', regex: /\*([^\s*](?:[^*\n]*?[^\s*])?)\*/ },
  { type: 'link', regex: /\[([^\]\n]+)\]\(([^)\s]+)\)/ },
  { type: 'autolink', regex: /https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"]/ },
];

/**
 * Parse inline formatting.
 * @returns {Array<{type: string, text?: string, href?: string, children?: object[]}>}
 */
export function parseInline(text) {
  const nodes = [];
  let rest = text;
  while (rest) {
    let best = null;
    for (const pattern of INLINE_PATTERNS) {
      const match = pattern.regex.exec(rest);
      if (match && (!best || match.index < best.match.index)) best = { pattern, match };
    }
    if (!best) {
      pushText(nodes, rest);
      break;
    }
    const { pattern, match } = best;
    if (match.index > 0) pushText(nodes, rest.slice(0, match.index));
    rest = rest.slice(match.index + match[0].length);

    if (pattern.type === 'code') {
      nodes.push({ type: 'code', text: match[1] });
    } else if (pattern.type === 'strong' || pattern.type === 'em') {
      nodes.push({ type: pattern.type, children: parseInline(match[1]) });
    } else if (pattern.type === 'link') {
      const href = safeHref(match[2]);
      if (href) nodes.push({ type: 'link', href, children: parseInline(match[1]) });
      else pushText(nodes, match[0]);
    } else {
      nodes.push({ type: 'link', href: match[0], children: [{ type: 'text', text: match[0] }] });
    }
  }
  return nodes;
}

function pushText(nodes, text) {
  const parts = text.split('\n');
  parts.forEach((part, i) => {
    if (i > 0) nodes.push({ type: 'break' });
    if (!part) return;
    const last = nodes[nodes.length - 1];
    if (last?.type === 'text') last.text += part;
    else nodes.push({ type: 'text', text: part });
  });
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const LIST_ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;

/**
 * Parse a whole reply into blocks.
 * @returns {Array<object>} block nodes: heading, paragraph, code, list, quote, rule
 */
export function parseMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const body = [];
      i++;
      // An unclosed block still renders as code, which is what a half-streamed reply needs.
      while (i < lines.length && !(lines[i].trim().startsWith(marker.repeat(3)) && !lines[i].trim().replace(/[`~]/g, ''))) {
        body.push(lines[i]);
        i++;
      }
      i++;
      blocks.push({ type: 'code', lang: fence[2] || '', text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        body.push(QUOTE.exec(lines[i])[1]);
        i++;
      }
      blocks.push({ type: 'quote', children: parseMarkdown(body.join('\n')) });
      continue;
    }

    const firstItem = LIST_ITEM.exec(line);
    if (firstItem) {
      const ordered = firstItem[3] !== undefined;
      const items = [];
      while (i < lines.length) {
        const item = LIST_ITEM.exec(lines[i]);
        if (item) {
          items.push({ depth: Math.min(3, Math.floor(item[1].replace(/\t/g, '  ').length / 2)), text: item[4] });
          i++;
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
          items[items.length - 1].text += '\n' + lines[i].trim();
          i++;
        } else {
          break;
        }
      }
      blocks.push({
        type: 'list',
        ordered,
        start: ordered ? Number(firstItem[3]) : 1,
        items: items.map((item) => ({ depth: item.depth, children: parseInline(item.text) })),
      });
      continue;
    }

    const body = [];
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) {
      body.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: 'paragraph', children: parseInline(body.join('\n')) });
  }
  return blocks;
}

function startsBlock(line) {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line);
}

/** Split a reply into its hidden reasoning (inside think tags) and the answer itself. */
export function splitReasoning(text) {
  const source = String(text ?? '');
  const match = /^\s*<think>([\s\S]*?)(?:<\/think>|$)/i.exec(source);
  if (!match) return { reasoning: '', answer: source };
  return { reasoning: match[1].trim(), answer: source.slice(match[0].length).replace(/^\s+/, '') };
}
