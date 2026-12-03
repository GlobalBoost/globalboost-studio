// Web search for the studio's local server. Two engines:
//
//   DuckDuckGo  works with no setup. There is no official search API, so this reads the
//               plain HTML results page. DuckDuckGo may refuse automated requests at times.
//   SearxNG     a search engine you host yourself. The dependable choice, and the most
//               private one, since queries go to your own server.
//
// Search queries leave the machine. Nothing else does: no cookies, no account, no history.

const TIMEOUT_MS = 12000;
const DEFAULT_AGENT = 'GlobalBoostStudio/0.2 (local web search tool)';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…' };

/** Turn HTML entities back into characters. */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

/** The visible text of an HTML fragment. */
export function textOf(html) {
  return decodeEntities(String(html ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** DuckDuckGo wraps result links in a redirect. Recover the real address. */
export function unwrapDuckDuckGoLink(href) {
  let link = decodeEntities(String(href ?? '').trim());
  if (link.startsWith('//')) link = 'https:' + link;
  else if (link.startsWith('/')) link = 'https://duckduckgo.com' + link;
  try {
    const url = new URL(link);
    if (/(^|\.)duckduckgo\.com$/.test(url.hostname)) {
      const target = url.searchParams.get('uddg');
      if (target) return /^https?:\/\//i.test(target) ? target : null;
      return null; // an internal or advertising link
    }
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Read results out of DuckDuckGo's HTML results page.
 * @returns {{title: string, url: string, snippet: string}[]}
 */
export function parseDuckDuckGo(html, limit = 6) {
  const results = [];
  const seen = new Set();
  const anchors = [...String(html ?? '').matchAll(/<a\b([^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi)];
  anchors.forEach((anchor, i) => {
    if (results.length >= limit) return;
    const href = /\bhref="([^"]*)"/i.exec(anchor[1])?.[1];
    const url = unwrapDuckDuckGoLink(href);
    const title = textOf(anchor[2]);
    if (!url || !title || seen.has(url)) return;
    // The excerpt sits between this result's link and the next one.
    const from = anchor.index + anchor[0].length;
    const to = anchors[i + 1]?.index ?? Math.min(html.length, from + 6000);
    const snippet = /class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i.exec(html.slice(from, to))?.[1];
    seen.add(url);
    results.push({ title, url, snippet: textOf(snippet).slice(0, 500) });
  });
  return results;
}

/** Read results out of a SearxNG JSON answer. */
export function parseSearxng(json, limit = 6) {
  const results = [];
  for (const item of json?.results ?? []) {
    if (results.length >= limit) break;
    if (typeof item?.url !== 'string' || !/^https?:\/\//i.test(item.url)) continue;
    results.push({ title: String(item.title ?? item.url).trim(), url: item.url, snippet: String(item.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) });
  }
  return results;
}

class SearchError extends Error {}

/**
 * Run a search.
 * @param {object} options
 * @param {string} options.query
 * @param {'duckduckgo'|'searxng'} [options.engine]
 * @param {string} [options.searxngUrl] address of your SearxNG, for example http://localhost:8888
 * @param {number} [options.count] how many results to return, 1 to 10
 * @param {string} [options.userAgent]
 * @param {typeof fetch} [options.fetchImpl]
 */
export async function webSearch({ query, engine = 'duckduckgo', searxngUrl = '', count = 6, userAgent = DEFAULT_AGENT, fetchImpl = fetch }) {
  const terms = String(query ?? '').trim().slice(0, 400);
  if (!terms) throw new SearchError('The search needs some words to look for.');
  const limit = Math.min(10, Math.max(1, Math.floor(count) || 6));
  const headers = { 'User-Agent': userAgent, 'Accept-Language': 'en' };
  const signal = AbortSignal.timeout(TIMEOUT_MS);

  if (engine === 'searxng') {
    let base;
    try {
      base = new URL(searxngUrl);
      if (!/^https?:$/.test(base.protocol)) throw new Error('not http');
    } catch {
      throw new SearchError('The SearxNG address is missing or not valid. Set it under Triggers, in the tools section.');
    }
    const url = new URL('search', base.href.endsWith('/') ? base.href : base.href + '/');
    url.searchParams.set('q', terms);
    url.searchParams.set('format', 'json');
    let response;
    try {
      response = await fetchImpl(url, { headers: { ...headers, Accept: 'application/json' }, signal });
    } catch (error) {
      throw new SearchError(`Could not reach SearxNG at ${base.host}: ${error.message}`);
    }
    if (response.status === 403) throw new SearchError('SearxNG refused the request. Its settings must allow the "json" format (search.formats in settings.yml).');
    if (!response.ok) throw new SearchError(`SearxNG answered with error ${response.status}.`);
    return { engine, query: terms, results: parseSearxng(await response.json().catch(() => ({})), limit) };
  }

  let response;
  try {
    response = await fetchImpl(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(terms)}`, { headers: { ...headers, Accept: 'text/html' }, signal });
  } catch (error) {
    throw new SearchError(`Could not reach DuckDuckGo: ${error.message}`);
  }
  const html = await response.text().catch(() => '');
  const results = parseDuckDuckGo(html, limit);
  if (!results.length && (response.status !== 200 || /anomaly|unusual traffic|challenge-form/i.test(html))) {
    throw new SearchError('DuckDuckGo did not return results. It sometimes turns away automated searches. Try again later, or use SearxNG for dependable searching.');
  }
  return { engine: 'duckduckgo', query: terms, results };
}

export { SearchError };
