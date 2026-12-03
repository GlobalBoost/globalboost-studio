// A small PDF text reader with no dependencies. It exists so a PDF can be dropped into Chat
// without loading a large library or sending the file anywhere.
//
// What it handles: text PDFs as produced by word processors, browsers, LaTeX and report
// tools, including compressed object streams and fonts with ToUnicode tables.
// What it does not: scanned pages (there is no text to read), password-protected files,
// and a few rare font encodings. The caller gets warnings when text could not be decoded,
// so a bad extraction is never passed off as a good one.
//
// It runs in browsers and in Node 18+, both of which provide DecompressionStream.

const MAX_PAGES = 2000;
const MAX_CHARS = 6_000_000;
const SPACE_GAP = 0.15; // a gap wider than this share of the font size is read as a space

class Name {
  constructor(value) {
    this.value = value;
  }
}
class Str {
  constructor(bytes) {
    this.bytes = bytes; // one character per byte
  }
}
class Ref {
  constructor(num) {
    this.num = num;
  }
}
class Op {
  constructor(name) {
    this.name = name;
  }
}

const END_ARRAY = Symbol(']');
const END_DICT = Symbol('>>');
const isDict = (value) => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === null;
const nameOf = (value) => (value instanceof Name ? value.value : undefined);

const isSpace = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelimiter = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const REF_TAIL = /[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R(?=[\0\t\n\f\r /[\]<>()%]|$)/y;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/** Bytes to a string with one character per byte, so binary data survives string handling. */
function latin1(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return out;
}

function toBytes(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

/** Reads PDF syntax: numbers, names, strings, arrays, dictionaries, references and operators. */
class Lexer {
  constructor(source, position = 0) {
    this.s = source;
    this.i = position;
  }

  skip() {
    const s = this.s;
    while (this.i < s.length) {
      const c = s.charCodeAt(this.i);
      if (isSpace(c)) this.i++;
      else if (c === 37) {
        while (this.i < s.length && s.charCodeAt(this.i) !== 10 && s.charCodeAt(this.i) !== 13) this.i++;
      } else break;
    }
  }

  /** The next value or operator, or undefined at the end of the input. */
  read() {
    this.skip();
    const s = this.s;
    if (this.i >= s.length) return undefined;
    const c = s.charCodeAt(this.i);

    if (c === 47) return this.name();
    if (c === 40) return this.literal();
    if (c === 60) return s.charCodeAt(this.i + 1) === 60 ? this.dict() : this.hex();
    if (c === 91) return this.array();
    if (c === 93) {
      this.i++;
      return END_ARRAY;
    }
    if (c === 62 && s.charCodeAt(this.i + 1) === 62) {
      this.i += 2;
      return END_DICT;
    }
    if (isDelimiter(c)) {
      this.i++; // a stray bracket; step over it
      return this.read();
    }

    const start = this.i;
    while (this.i < s.length && !isSpace(s.charCodeAt(this.i)) && !isDelimiter(s.charCodeAt(this.i))) this.i++;
    const word = s.slice(start, this.i);
    if (NUMBER.test(word)) {
      if (/^\d+$/.test(word)) {
        REF_TAIL.lastIndex = this.i;
        if (REF_TAIL.test(s)) {
          this.i = REF_TAIL.lastIndex;
          return new Ref(Number(word));
        }
      }
      return Number(word);
    }
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    return new Op(word);
  }

  name() {
    const s = this.s;
    const start = ++this.i;
    while (this.i < s.length && !isSpace(s.charCodeAt(this.i)) && !isDelimiter(s.charCodeAt(this.i))) this.i++;
    return new Name(s.slice(start, this.i).replace(/#([0-9a-fA-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16))));
  }

  literal() {
    const s = this.s;
    let out = '';
    let depth = 1;
    this.i++;
    while (this.i < s.length) {
      const ch = s[this.i++];
      if (ch === '\\') {
        const next = s[this.i++];
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else if (next === 'b') out += '\b';
        else if (next === 'f') out += '\f';
        else if (next >= '0' && next <= '7') {
          let octal = next;
          while (octal.length < 3 && s[this.i] >= '0' && s[this.i] <= '7') octal += s[this.i++];
          out += String.fromCharCode(parseInt(octal, 8) & 0xff);
        } else if (next === '\r') {
          if (s[this.i] === '\n') this.i++;
        } else if (next !== '\n' && next !== undefined) out += next;
      } else if (ch === '(') {
        depth++;
        out += ch;
      } else if (ch === ')') {
        if (--depth === 0) break;
        out += ch;
      } else out += ch;
    }
    return new Str(out);
  }

  hex() {
    const s = this.s;
    const end = s.indexOf('>', this.i);
    let digits = s.slice(this.i + 1, end === -1 ? s.length : end).replace(/[^0-9a-fA-F]/g, '');
    this.i = end === -1 ? s.length : end + 1;
    if (digits.length % 2) digits += '0';
    let out = '';
    for (let k = 0; k < digits.length; k += 2) out += String.fromCharCode(parseInt(digits.substr(k, 2), 16));
    return new Str(out);
  }

  array() {
    this.i++;
    const items = [];
    for (;;) {
      const value = this.read();
      if (value === undefined || value === END_ARRAY) break;
      if (value !== END_DICT) items.push(value);
    }
    return items;
  }

  dict() {
    this.i += 2;
    const dict = Object.create(null);
    for (;;) {
      const key = this.read();
      if (key === undefined || key === END_DICT) break;
      if (!(key instanceof Name)) continue;
      const value = this.read();
      if (value === undefined || value === END_DICT) break;
      dict[key.value] = value;
    }
    return dict;
  }
}

// ---------- stream filters ----------

async function inflate(bytes) {
  for (const format of ['deflate', 'deflate-raw']) {
    const chunks = [];
    try {
      const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format)).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    } catch {
      // Data that ends with a few stray bytes still yields everything before them.
      if (!chunks.length) continue;
    }
    if (chunks.length) {
      const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return out;
    }
  }
  throw new Error('could not decompress');
}

function ascii85(bytes) {
  const out = [];
  let group = [];
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 126) break; // "~" starts the end marker
    if (isSpace(c)) continue;
    if (c === 122 && !group.length) {
      out.push(0, 0, 0, 0);
      continue;
    }
    if (c < 33 || c > 117) continue;
    group.push(c - 33);
    if (group.length === 5) {
      const value = group.reduce((acc, d) => acc * 85 + d, 0);
      out.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
      group = [];
    }
  }
  if (group.length > 1) {
    const keep = group.length - 1;
    while (group.length < 5) group.push(84);
    const value = group.reduce((acc, d) => acc * 85 + d, 0);
    out.push(...[(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].slice(0, keep));
  }
  return new Uint8Array(out);
}

function asciiHex(bytes) {
  const digits = latin1(bytes).split('>')[0].replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(Math.ceil(digits.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(digits.substr(i * 2, 2).padEnd(2, '0'), 16);
  return out;
}

/** Undo the PNG row predictors that some producers apply before compressing. */
function unpredict(data, parms) {
  const predictor = parms?.Predictor ?? 1;
  if (predictor < 10) return data;
  const bpp = Math.max(1, Math.ceil(((parms.Colors ?? 1) * (parms.BitsPerComponent ?? 8)) / 8));
  const rowLength = Math.ceil(((parms.Columns ?? 1) * (parms.Colors ?? 1) * (parms.BitsPerComponent ?? 8)) / 8);
  const rows = Math.floor(data.length / (rowLength + 1));
  const out = new Uint8Array(rows * rowLength);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLength + 1)];
    const src = r * (rowLength + 1) + 1;
    const dst = r * rowLength;
    for (let i = 0; i < rowLength; i++) {
      const left = i >= bpp ? out[dst + i - bpp] : 0;
      const up = r ? out[dst + i - rowLength] : 0;
      const upLeft = r && i >= bpp ? out[dst + i - rowLength - bpp] : 0;
      let add = 0;
      if (type === 1) add = left;
      else if (type === 2) add = up;
      else if (type === 3) add = (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[dst + i] = (data[src + i] + add) & 255;
    }
  }
  return out;
}

// ---------- fonts ----------

const ACCENTS = { grave: '̀', acute: '́', circumflex: '̂', tilde: '̃', dieresis: '̈', ring: '̊', cedilla: '̧', caron: '̌', macron: '̄', breve: '̆', dotaccent: '̇', ogonek: '̨', hungarumlaut: '̋' };

const GLYPHS = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '−', period: '.', slash: '/',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~',
  bullet: '•', periodcentered: '·', endash: '–', emdash: '—', quoteleft: '‘', quoteright: '’', quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚', quotedblbase: '„', ellipsis: '…',
  guillemotleft: '«', guillemotright: '»', guilsinglleft: '‹', guilsinglright: '›', exclamdown: '¡', questiondown: '¿',
  fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', dotlessi: 'ı', dotlessj: 'ȷ', germandbls: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', oslash: 'ø', Oslash: 'Ø', lslash: 'ł', Lslash: 'Ł', eth: 'ð', Eth: 'Ð', thorn: 'þ', Thorn: 'Þ',
  copyright: '©', registered: '®', trademark: '™', degree: '°', section: '§', paragraph: '¶', dagger: '†', daggerdbl: '‡', Euro: '€', sterling: '£', yen: '¥', cent: '¢', currency: '¤',
  multiply: '×', divide: '÷', plusminus: '±', mu: 'µ', onehalf: '½', onequarter: '¼', threequarters: '¾', onesuperior: '¹', twosuperior: '²', threesuperior: '³', ordfeminine: 'ª', ordmasculine: 'º',
  logicalnot: '¬', brokenbar: '¦', fraction: '⁄', florin: 'ƒ', perthousand: '‰', asciimacron: '¯', nbspace: ' ', sfthyphen: '', visiblespace: ' ', lessequal: '≤', greaterequal: '≥', notequal: '≠', infinity: '∞', arrowright: '→', arrowleft: '←',
};

/** Turn a glyph name from a font's encoding into text. Unknown names give an empty string. */
function glyphText(name) {
  if (!name || name === '.notdef') return '';
  if (name in GLYPHS) return GLYPHS[name];
  if (name.length === 1) return name;
  let m = /^uni([0-9A-Fa-f]{4})+$/.exec(name);
  if (m) return (name.slice(3).match(/.{4}/g) ?? []).map((hex) => String.fromCharCode(parseInt(hex, 16))).join('');
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  m = /^([A-Za-z])(grave|acute|circumflex|tilde|dieresis|ring|cedilla|caron|macron|breve|dotaccent|ogonek|hungarumlaut)$/.exec(name);
  if (m) return (m[1] + ACCENTS[m[2]]).normalize('NFC');
  const base = name.split('.')[0]; // "a.sc", "one.oldstyle"
  if (base !== name) return glyphText(base);
  if (name.includes('_')) return name.split('_').map(glyphText).join(''); // ligature names such as "f_i"
  return '';
}

function baseEncoding(name) {
  const label = name === 'MacRomanEncoding' ? 'macintosh' : 'windows-1252';
  const table = new Array(256);
  let decoder;
  try {
    decoder = new TextDecoder(label);
  } catch {
    decoder = new TextDecoder('windows-1252');
  }
  for (let code = 0; code < 256; code++) table[code] = code < 32 ? '' : decoder.decode(new Uint8Array([code]));
  return table;
}

function utf16FromHex(hex) {
  const digits = hex.replace(/\s+/g, '');
  if (digits.length <= 2) return String.fromCharCode(parseInt(digits || '0', 16));
  let out = '';
  for (let i = 0; i + 4 <= digits.length; i += 4) out += String.fromCharCode(parseInt(digits.substr(i, 4), 16));
  return out;
}

/** Read a ToUnicode table: which character codes stand for which text. */
export function parseCMap(text) {
  const map = new Map();
  let codeBytes = 0;
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) codeBytes = Math.max(codeBytes, Math.ceil(m[1].length / 2));
  }
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F\s]*)>/g)) map.set(parseInt(m[1], 16), utf16FromHex(m[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F\s]*)>|\[([^\]]*)\])/g)) {
      const low = parseInt(m[1], 16);
      const high = Math.min(parseInt(m[2], 16), low + 65535);
      if (m[3] !== undefined) {
        const start = utf16FromHex(m[3]);
        const head = start.slice(0, -1);
        const last = start.charCodeAt(start.length - 1) || 0;
        for (let code = low; code <= high; code++) map.set(code, head + String.fromCharCode(last + code - low));
      } else {
        const targets = [...m[4].matchAll(/<([0-9a-fA-F\s]*)>/g)];
        targets.forEach((target, k) => map.set(low + k, utf16FromHex(target[1])));
      }
    }
  }
  return { map, codeBytes };
}

// ---------- geometry ----------

const IDENTITY = [1, 0, 0, 1, 0, 0];
/** Apply matrix a, then matrix b. */
const multiply = (a, b) => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];
const numbers = (values) => values.every((v) => typeof v === 'number');

// ---------- the document ----------

class PdfDocument {
  constructor(raw) {
    this.raw = raw;
    this.objects = new Map();
    this.fonts = new Map();
    this.streams = new Map();
    this.warnings = new Set();
    this.unreadable = 0;
    this.readable = 0;
  }

  resolve(value) {
    for (let hops = 0; value instanceof Ref && hops < 16; hops++) value = this.objects.get(value.num)?.value;
    return value;
  }

  scan() {
    const raw = this.raw;
    const pattern = /(\d{1,10})[\0\t\n\f\r ]+(\d{1,5})[\0\t\n\f\r ]+obj(?![A-Za-z])/g;
    let match;
    while ((match = pattern.exec(raw))) {
      if (match.index > 0 && !isSpace(raw.charCodeAt(match.index - 1)) && raw[match.index - 1] !== 'j') continue;
      const lexer = new Lexer(raw, pattern.lastIndex);
      let value;
      try {
        value = lexer.read();
      } catch {
        continue;
      }
      const entry = { value, stream: null };
      if (isDict(value)) {
        lexer.skip();
        if (raw.startsWith('stream', lexer.i)) {
          let start = lexer.i + 6;
          if (raw[start] === '\r') start++;
          if (raw[start] === '\n') start++;
          let end = -1;
          const length = value.Length;
          if (Number.isInteger(length) && length >= 0 && /^[\0\t\n\f\r ]*endstream/.test(raw.substr(start + length, 20))) end = start + length;
          if (end === -1) {
            end = raw.indexOf('endstream', start);
            if (end === -1) end = raw.length;
            entry.loose = true;
          }
          entry.stream = { start, end };
          pattern.lastIndex = end;
        }
      }
      this.objects.set(Number(match[1]), entry);
    }
  }

  /** The decoded bytes of a stream object. */
  streamBytes(entry) {
    if (!this.streams.has(entry)) this.streams.set(entry, this.decode(entry));
    return this.streams.get(entry);
  }

  async decode(entry) {
    const dict = entry.value;
    let { start, end } = entry.stream;
    if (entry.loose) {
      // The length was indirect or wrong. Try the referenced length, else trim the line end.
      const length = this.resolve(dict.Length);
      if (Number.isInteger(length) && length >= 0 && start + length <= this.raw.length) end = start + length;
      else {
        if (this.raw[end - 1] === '\n') end--;
        if (this.raw[end - 1] === '\r') end--;
      }
    }
    let data = toBytes(this.raw.slice(start, end));
    const filters = [].concat(this.resolve(dict.Filter) ?? []).map((f) => nameOf(this.resolve(f)));
    const parms = [].concat(this.resolve(dict.DecodeParms) ?? []);
    for (let i = 0; i < filters.length; i++) {
      const filter = filters[i];
      if (filter === 'FlateDecode' || filter === 'Fl') {
        data = await inflate(data);
        const parm = this.resolve(parms[i]);
        if (isDict(parm)) data = unpredict(data, parm);
      } else if (filter === 'ASCII85Decode' || filter === 'A85') data = ascii85(data);
      else if (filter === 'ASCIIHexDecode' || filter === 'AHx') data = asciiHex(data);
      else throw new Error(`unsupported compression (${filter})`);
    }
    return data;
  }

  /** Objects packed inside compressed object streams become ordinary objects. */
  async unpackObjectStreams() {
    for (const entry of [...this.objects.values()]) {
      if (!entry.stream || nameOf(entry.value.Type) !== 'ObjStm') continue;
      let text;
      try {
        text = latin1(await this.streamBytes(entry));
      } catch {
        this.warnings.add('Part of this PDF could not be decompressed, so some text may be missing.');
        continue;
      }
      const first = this.resolve(entry.value.First) ?? 0;
      const header = new Lexer(text.slice(0, first));
      const index = [];
      for (;;) {
        const num = header.read();
        const offset = header.read();
        if (typeof num !== 'number' || typeof offset !== 'number') break;
        index.push([num, offset]);
      }
      for (const [num, offset] of index) {
        if (this.objects.has(num)) continue;
        try {
          this.objects.set(num, { value: new Lexer(text, first + offset).read(), stream: null });
        } catch {
          // Skip an object that cannot be read.
        }
      }
    }
  }

  pages() {
    const found = [];
    const seen = new Set();
    const walk = (ref, inherited, depth) => {
      const node = this.resolve(ref);
      if (!isDict(node) || seen.has(node) || depth > 64 || found.length >= MAX_PAGES) return;
      seen.add(node);
      const resources = this.resolve(node.Resources) ?? inherited;
      const kids = this.resolve(node.Kids);
      if (Array.isArray(kids)) for (const kid of kids) walk(kid, resources, depth + 1);
      else if (nameOf(node.Type) === 'Page' || node.Contents) found.push({ dict: node, resources });
    };
    for (const entry of this.objects.values()) {
      if (isDict(entry.value) && nameOf(entry.value.Type) === 'Catalog') walk(entry.value.Pages, undefined, 0);
    }
    if (!found.length) {
      // No usable page tree. Fall back to every page object, in file order.
      for (const entry of this.objects.values()) {
        if (isDict(entry.value) && nameOf(entry.value.Type) === 'Page') found.push({ dict: entry.value, resources: this.resolve(entry.value.Resources) });
      }
    }
    return found;
  }

  entryFor(value) {
    return value instanceof Ref ? this.objects.get(value.num) : undefined;
  }

  async font(value) {
    const key = value instanceof Ref ? value.num : value;
    if (!this.fonts.has(key)) this.fonts.set(key, this.buildFont(this.resolve(value)));
    return this.fonts.get(key);
  }

  async buildFont(dict) {
    if (!isDict(dict)) return null;
    const composite = nameOf(dict.Subtype) === 'Type0';
    let unicode = null;
    const unicodeEntry = this.entryFor(dict.ToUnicode);
    if (unicodeEntry?.stream) {
      try {
        unicode = parseCMap(latin1(await this.streamBytes(unicodeEntry)));
      } catch {
        unicode = null;
      }
    }
    const codeBytes = unicode?.codeBytes || (composite ? 2 : 1);

    // Glyph widths, used to tell a word space from ordinary letter spacing.
    const widths = new Map();
    let defaultWidth = 500;
    if (composite) {
      const descendant = this.resolve((this.resolve(dict.DescendantFonts) ?? [])[0]);
      if (isDict(descendant)) {
        defaultWidth = this.resolve(descendant.DW) ?? 1000;
        const w = this.resolve(descendant.W) ?? [];
        for (let i = 0; i < w.length; ) {
          const first = this.resolve(w[i]);
          const next = this.resolve(w[i + 1]);
          if (Array.isArray(next)) {
            next.forEach((width, k) => widths.set(first + k, this.resolve(width)));
            i += 2;
          } else {
            const width = this.resolve(w[i + 2]);
            for (let code = first; code <= next && code - first < 65536; code++) widths.set(code, width);
            i += 3;
          }
        }
      }
    } else {
      const first = this.resolve(dict.FirstChar) ?? 0;
      (this.resolve(dict.Widths) ?? []).forEach((width, k) => widths.set(first + k, this.resolve(width)));
      const descriptor = this.resolve(dict.FontDescriptor);
      if (isDict(descriptor) && typeof this.resolve(descriptor.MissingWidth) === 'number') defaultWidth = this.resolve(descriptor.MissingWidth) || 500;
    }

    // For simple fonts, a table from byte value to text.
    let table = null;
    if (!composite) {
      const encoding = this.resolve(dict.Encoding);
      table = baseEncoding(nameOf(encoding) ?? (isDict(encoding) ? nameOf(this.resolve(encoding.BaseEncoding)) : undefined));
      if (!encoding || (isDict(encoding) && !encoding.BaseEncoding)) await this.applyBuiltInEncoding(dict, table);
      if (isDict(encoding)) {
        let code = 0;
        for (const item of this.resolve(encoding.Differences) ?? []) {
          if (typeof item === 'number') code = item;
          else if (item instanceof Name) {
            if (code >= 0 && code < 256) table[code] = glyphText(item.value);
            code++;
          }
        }
      }
    }
    return { codeBytes, unicode: unicode?.map ?? null, table, widths, defaultWidth, composite };
  }

  /** Type 1 fonts carry their own encoding in the readable head of the font program. */
  async applyBuiltInEncoding(dict, table) {
    const descriptor = this.resolve(dict.FontDescriptor);
    const fileEntry = isDict(descriptor) ? this.entryFor(descriptor.FontFile) : undefined;
    if (!fileEntry?.stream) return;
    try {
      const head = latin1((await this.streamBytes(fileEntry)).subarray(0, 12000));
      if (!/\/Encoding\s+\d+\s+array/.test(head)) return;
      for (const m of head.matchAll(/dup\s+(\d+)\s*\/([^\s/]+)\s+put/g)) {
        const code = Number(m[1]);
        if (code < 256) table[code] = glyphText(m[2]);
      }
    } catch {
      // Keep the standard table.
    }
  }

  /** Decode a string shown with a font. Returns the text, its width and what it contained. */
  decodeText(font, bytes) {
    let text = '';
    let width = 0;
    let count = 0;
    let spaces = 0;
    const step = font.codeBytes === 2 ? 2 : 1;
    for (let i = 0; i + step <= bytes.length; i += step) {
      const code = step === 2 ? (bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1) : bytes.charCodeAt(i);
      let piece = font.unicode?.get(code);
      if (piece === undefined && font.table) piece = font.table[code];
      if (piece === undefined) {
        piece = '�';
        this.unreadable++;
      } else this.readable += piece.length;
      text += piece;
      width += font.widths.get(code) ?? font.defaultWidth;
      count++;
      if (step === 1 && code === 32) spaces++;
    }
    return { text, width, count, spaces };
  }

  async contentOf(page) {
    const contents = this.resolve(page.dict.Contents);
    const refs = Array.isArray(contents) ? contents : [page.dict.Contents];
    const parts = [];
    for (const ref of refs) {
      const entry = this.entryFor(ref);
      if (!entry?.stream) continue;
      try {
        parts.push(latin1(await this.streamBytes(entry)));
      } catch (error) {
        this.warnings.add(`Part of a page could not be read: ${error.message}.`);
      }
    }
    return parts.join('\n');
  }

  /** Run a page's drawing instructions and collect every piece of text with its position. */
  async interpret(source, resources, ctm, items, depth) {
    const lexer = new Lexer(source);
    const fontDict = this.resolve(resources?.Font);
    const xobjects = this.resolve(resources?.XObject);
    const saved = [];
    let state = { ctm, font: null, size: 0, charSpace: 0, wordSpace: 0, scale: 1, leading: 0 };
    let tm = IDENTITY;
    let lineMatrix = IDENTITY;
    let stack = [];

    const show = (str) => {
      if (!state.font || !(str instanceof Str)) return;
      const m = multiply(tm, state.ctm);
      const along = Math.hypot(m[0], m[1]) || 1;
      const across = Math.hypot(m[2], m[3]) || along;
      const { text, width, count, spaces } = this.decodeText(state.font, str.bytes);
      const advance = ((width / 1000) * state.size + state.charSpace * count + state.wordSpace * spaces) * state.scale;
      const ux = m[0] / along;
      const uy = m[1] / along;
      if (text) items.push({ a: m[4] * ux + m[5] * uy, b: -m[4] * uy + m[5] * ux, angle: Math.round(Math.atan2(uy, ux) * 8), size: Math.abs(state.size) * across, advance: advance * along, text });
      tm = multiply([1, 0, 0, 1, advance, 0], tm);
    };
    const nextLine = (tx, ty) => {
      lineMatrix = multiply([1, 0, 0, 1, tx, ty], lineMatrix);
      tm = lineMatrix;
    };

    for (;;) {
      const token = lexer.read();
      if (token === undefined) break;
      if (!(token instanceof Op)) {
        if (stack.length < 256) stack.push(token);
        continue;
      }
      const args = stack;
      stack = [];
      switch (token.name) {
        case 'q':
          saved.push({ ...state });
          break;
        case 'Q':
          if (saved.length) state = saved.pop();
          break;
        case 'cm':
          if (args.length === 6 && numbers(args)) state.ctm = multiply(args, state.ctm);
          break;
        case 'BT':
          tm = IDENTITY;
          lineMatrix = IDENTITY;
          break;
        case 'Tf':
          if (args[0] instanceof Name && isDict(fontDict) && fontDict[args[0].value] !== undefined) state.font = await this.font(fontDict[args[0].value]);
          if (typeof args[1] === 'number') state.size = args[1];
          break;
        case 'Tc':
          if (typeof args[0] === 'number') state.charSpace = args[0];
          break;
        case 'Tw':
          if (typeof args[0] === 'number') state.wordSpace = args[0];
          break;
        case 'Tz':
          if (typeof args[0] === 'number') state.scale = args[0] / 100;
          break;
        case 'TL':
          if (typeof args[0] === 'number') state.leading = args[0];
          break;
        case 'Td':
          if (args.length === 2 && numbers(args)) nextLine(args[0], args[1]);
          break;
        case 'TD':
          if (args.length === 2 && numbers(args)) {
            state.leading = -args[1];
            nextLine(args[0], args[1]);
          }
          break;
        case 'Tm':
          if (args.length === 6 && numbers(args)) {
            tm = args;
            lineMatrix = args;
          }
          break;
        case 'T*':
          nextLine(0, -state.leading);
          break;
        case 'Tj':
          show(args[0]);
          break;
        case "'":
          nextLine(0, -state.leading);
          show(args[0]);
          break;
        case '"':
          if (typeof args[0] === 'number') state.wordSpace = args[0];
          if (typeof args[1] === 'number') state.charSpace = args[1];
          nextLine(0, -state.leading);
          show(args[2]);
          break;
        case 'TJ':
          for (const part of Array.isArray(args[0]) ? args[0] : []) {
            if (part instanceof Str) show(part);
            else if (typeof part === 'number') tm = multiply([1, 0, 0, 1, (-part / 1000) * state.size * state.scale, 0], tm);
          }
          break;
        case 'Do': {
          const entry = args[0] instanceof Name && isDict(xobjects) ? this.entryFor(xobjects[args[0].value]) : undefined;
          if (entry?.stream && nameOf(entry.value.Subtype) === 'Form' && depth < 8) {
            const matrix = this.resolve(entry.value.Matrix);
            const inner = Array.isArray(matrix) && matrix.length === 6 && numbers(matrix) ? multiply(matrix, state.ctm) : state.ctm;
            try {
              await this.interpret(latin1(await this.streamBytes(entry)), this.resolve(entry.value.Resources) ?? resources, inner, items, depth + 1);
            } catch {
              // Skip a form that cannot be read.
            }
          }
          break;
        }
        case 'BI': {
          // Inline image: binary data follows. Jump past its end marker.
          const end = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g;
          end.lastIndex = lexer.i;
          lexer.i = end.test(source) ? end.lastIndex : source.length;
          break;
        }
        default:
          break;
      }
    }
  }
}

const SPACING_ACCENTS = { '\u00b4': '\u0301', '\u02c6': '\u0302', '\u02dc': '\u0303', '\u00a8': '\u0308', '\u02c7': '\u030c', '\u02d8': '\u0306', '\u02d9': '\u0307', '\u02da': '\u030a' };

/** Join positioned pieces of text into lines and paragraphs. */
function assemble(items) {
  let out = '';
  let previous = null;
  for (const item of items) {
    if (previous) {
      const size = Math.max(item.size, previous.size, 0.01);
      const drop = Math.abs(item.b - previous.b);
      if (item.angle !== previous.angle || drop > size * 0.6) out += drop > size * 1.9 ? '\n\n' : '\n';
      else {
        const gap = item.a - (previous.a + previous.advance);
        if ((gap > size * SPACE_GAP || gap < -size * 2) && !/\s$/.test(out) && !/^\s/.test(item.text)) out += ' ';
      }
    }
    out += item.text;
    previous = item;
  }
  return out
    // LaTeX builds accented letters from an accent mark plus a base letter. Rejoin them.
    .replace(/([\u00b4\u02c6\u02dc\u00a8\u02c7\u02d8\u02d9\u02da]) ?(\p{L})/gu, (_m, mark, letter) => (letter + SPACING_ACCENTS[mark]).normalize('NFC'))
    .normalize('NFKC')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Read the text of a PDF.
 * @param {Uint8Array|ArrayBuffer} input the file's bytes
 * @returns {Promise<{pages: string[], warnings: string[]}>} one string per page, in order
 */
export async function extractPdfText(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!latin1(bytes.subarray(0, 1024)).includes('%PDF-')) throw new Error('This file does not look like a PDF.');
  const raw = latin1(bytes);
  if (/\/Encrypt[\0\t\n\f\r ]*(?:\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R|<<)/.test(raw)) {
    throw new Error('This PDF is password protected or encrypted, so its text cannot be read here.');
  }

  const doc = new PdfDocument(raw);
  doc.scan();
  await doc.unpackObjectStreams();

  const pages = [];
  let total = 0;
  for (const page of doc.pages()) {
    const items = [];
    try {
      await doc.interpret(await doc.contentOf(page), page.resources, IDENTITY, items, 0);
    } catch (error) {
      doc.warnings.add(`A page could not be read: ${error.message}.`);
    }
    const text = assemble(items);
    pages.push(text);
    total += text.length;
    if (total > MAX_CHARS) {
      doc.warnings.add('This PDF is very long. Only the first part was read.');
      break;
    }
  }

  if (!pages.some((text) => text.trim())) {
    doc.warnings.add('No text was found. This PDF may be a scan, which is a picture of text and cannot be read here.');
  } else if (doc.unreadable > 20 && doc.unreadable > doc.readable * 0.05) {
    doc.warnings.add('Some of the text uses fonts this reader cannot decode, so parts will be missing or garbled.');
  }
  return { pages, warnings: [...doc.warnings] };
}
