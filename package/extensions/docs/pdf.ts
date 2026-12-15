/**
 * Pure-Node PDF text extractor. No external packages and no Python.
 * Covers the common research-PDF shapes: classic xref or object streams, FlateDecode
 * content, simple fonts (WinAnsi / Differences) and Type0/CID fonts with ToUnicode CMaps.
 * Scanned PDFs (images only) naturally yield empty text; no OCR is attempted.
 */
import { inflateRawSync, inflateSync } from 'node:zlib';

export interface PdfResult {
  page_count: number;
  extracted_pages: number;
  start_page: number;
  text: string;
  truncated: boolean;
  characters: number;
}

interface PdfObject {
  dict: string;
  stream?: Buffer;
}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

const isWs = (code: number) => WS.has(code);
const isDelim = (code: number) => DELIM.has(code);

/** Advance past a literal string `(...)` starting at index i; returns the index after ')'. */
function skipLiteral(s: string, i: number): number {
  let depth = 0;
  let j = i;
  while (j < s.length) {
    const ch = s[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return j + 1;
    }
    j++;
  }
  return s.length;
}

/** End index of the PDF value starting at i (dict, array, string, name, number or reference). */
function skipValue(s: string, i: number): number {
  while (i < s.length && isWs(s.charCodeAt(i))) i++;
  if (i >= s.length) return i;
  const c = s[i];
  if (c === '<' && s[i + 1] === '<') {
    let depth = 0;
    let j = i;
    while (j < s.length) {
      if (s[j] === '<' && s[j + 1] === '<') {
        depth++;
        j += 2;
      } else if (s[j] === '>' && s[j + 1] === '>') {
        depth--;
        j += 2;
        if (!depth) return j;
      } else if (s[j] === '(') j = skipLiteral(s, j);
      else if (s[j] === '<') {
        const k = s.indexOf('>', j);
        j = k < 0 ? s.length : k + 1;
      } else j++;
    }
    return s.length;
  }
  if (c === '[') {
    let j = i + 1;
    while (j < s.length && s[j] !== ']') j = skipValue(s, j);
    return Math.min(s.length, j + 1);
  }
  if (c === '(') return skipLiteral(s, i);
  if (c === '<') {
    const k = s.indexOf('>', i);
    return k < 0 ? s.length : k + 1;
  }
  if (c === '/') {
    let j = i + 1;
    while (j < s.length && !isWs(s.charCodeAt(j)) && !isDelim(s.charCodeAt(j))) j++;
    return j;
  }
  let j = i;
  while (j < s.length && !isWs(s.charCodeAt(j)) && !isDelim(s.charCodeAt(j))) j++;
  const word = s.slice(i, j);
  if (/^[+-]?\d+$/.test(word)) {
    const ref = /^\s+\d+\s+R(?=[\s\/\[\]<>()]|$)/.exec(s.slice(j, j + 24));
    if (ref) return j + ref[0].length;
  }
  return j;
}

/** Raw value text for `/Key` inside a dictionary string, or undefined. */
function getKey(dict: string, key: string): string | undefined {
  const re = new RegExp(`/${key}(?![A-Za-z0-9])`, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(dict))) {
    const before = match.index === 0 ? ' ' : dict[match.index - 1];
    if (!isWs(before.charCodeAt(0)) && before !== '<' && before !== '>' && before !== ']') continue;
    let i = match.index + match[0].length;
    while (i < dict.length && isWs(dict.charCodeAt(i))) i++;
    const end = skipValue(dict, i);
    return dict.slice(i, end).trim();
  }
  return undefined;
}

function refNumber(value: string | undefined): number | null {
  const match = value ? /^(\d+)\s+\d+\s+R$/.exec(value.trim()) : null;
  return match ? Number(match[1]) : null;
}

function hexToBytes(hex: string): number[] {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    out.push(parseInt(clean.slice(i, i + 2).padEnd(2, '0'), 16));
  }
  return out;
}

function decodeName(token: string): string {
  return token.replace(/#([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

// CP1252 (WinAnsi) for 0x80..0x9F; 0xA0..0xFF match Latin-1.
const CP1252_HIGH: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ',
  0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“',
  0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›',
  0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

function cp1252Char(byte: number): string {
  if (CP1252_HIGH[byte]) return CP1252_HIGH[byte];
  return String.fromCharCode(byte);
}

const GLYPHS: Record<string, string> = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&',
  quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-',
  period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6',
  seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>',
  question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^',
  underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~',
  quoteleft: '‘', quoteright: '’', quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚',
  quotedblbase: '„', endash: '–', emdash: '—', bullet: '•', ellipsis: '…', minus: '−', multiply: '×',
  divide: '÷', degree: '°', plusminus: '±', mu: 'µ', periodcentered: '·', section: '§',
  paragraph: '¶', copyright: '©', registered: '®', trademark: '™', dagger: '†', daggerdbl: '‡',
  guillemotleft: '«', guillemotright: '»', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl',
  florin: 'ƒ', fraction: '⁄', perthousand: '‰', Euro: '€', nbspace: ' ', sfthyphen: '',
};

function glyphChar(name: string): string {
  if (GLYPHS[name] !== undefined) return GLYPHS[name];
  if (name.length === 1) return name;
  const uni = /^uni([0-9A-Fa-f]{4})$/.exec(name);
  if (uni) return String.fromCharCode(parseInt(uni[1], 16));
  return '';
}

interface CMap {
  map: Map<string, string>;
  lengths: number[];
}

function parseToUnicode(text: string): CMap | null {
  const map = new Map<string, string>();
  const lengths = new Set<number>();
  const tokens = text.match(/<[0-9a-fA-F\s]*>|\[|\]|[^\s<>\[\]]+/g) ?? [];
  const hexOf = (token: string) => token.slice(1, -1).replace(/\s+/g, '').toUpperCase();
  const utf16 = (hex: string) => {
    let out = '';
    for (let i = 0; i + 1 < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return out;
  };
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i] === 'beginbfchar') {
      i++;
      while (i < tokens.length && tokens[i] !== 'endbfchar') {
        if (tokens[i].startsWith('<') && tokens[i + 1]?.startsWith('<')) {
          const src = hexOf(tokens[i]);
          const dst = hexOf(tokens[i + 1]);
          map.set(src, utf16(dst));
          lengths.add(src.length / 2);
          i += 2;
        } else i++;
      }
    } else if (tokens[i] === 'beginbfrange') {
      i++;
      while (i < tokens.length && tokens[i] !== 'endbfrange') {
        if (!tokens[i].startsWith('<') || !tokens[i + 1]?.startsWith('<')) {
          i++;
          continue;
        }
        const start = hexOf(tokens[i]);
        const end = hexOf(tokens[i + 1]);
        const byteLength = start.length / 2;
        lengths.add(byteLength);
        if (tokens[i + 2] === '[') {
          let index = i + 3;
          let code = parseInt(start, 16) || 0;
          while (index < tokens.length && tokens[index] !== ']') {
            if (tokens[index].startsWith('<')) {
              map.set(code.toString(16).toUpperCase().padStart(start.length, '0'), utf16(hexOf(tokens[index])));
              code++;
            }
            index++;
          }
          i = index + 1;
        } else if (tokens[i + 2]?.startsWith('<')) {
          const dst = hexOf(tokens[i + 2]);
          const from = parseInt(start, 16) || 0;
          const to = Math.min(parseInt(end, 16) || 0, from + 65535);
          const dstPrefix = dst.slice(0, Math.max(0, dst.length - 4));
          let dstLast = dst.length >= 4 ? parseInt(dst.slice(-4), 16) || 0 : 0;
          for (let code = from; code <= to; code++) {
            const key = code.toString(16).toUpperCase().padStart(start.length, '0');
            const value = dst.length >= 4 ? dstPrefix + (dstLast & 0xffff).toString(16).toUpperCase().padStart(4, '0') : dst;
            map.set(key, utf16(value));
            dstLast++;
          }
          i += 3;
        } else {
          i++;
        }
      }
    } else i++;
  }
  if (!map.size) return null;
  return { map, lengths: [...lengths].sort((a, b) => b - a) };
}

type FontDecoder = (bytes: number[]) => string;

const winAnsiDecoder: FontDecoder = (bytes) => bytes.map(cp1252Char).join('');

function bytesHex(bytes: number[], start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += bytes[start + i].toString(16).toUpperCase().padStart(2, '0');
  return out;
}

function buildFontDecoder(fontDict: string, objects: Map<number, PdfObject>): FontDecoder {
  const toUnicodeRef = refNumber(getKey(fontDict, 'ToUnicode'));
  const toUnicodeObj = toUnicodeRef !== null ? objects.get(toUnicodeRef) : undefined;
  if (toUnicodeObj?.stream) {
    const decoded = decodeStream(toUnicodeObj);
    const cmap = decoded ? parseToUnicode(decoded.toString('latin1')) : null;
    if (cmap) {
      return (bytes) => {
        let out = '';
        let i = 0;
        while (i < bytes.length) {
          let matched = false;
          for (const length of cmap.lengths) {
            if (i + length > bytes.length) continue;
            const hit = cmap.map.get(bytesHex(bytes, i, length));
            if (hit !== undefined) {
              out += hit;
              i += length;
              matched = true;
              break;
            }
          }
          if (!matched) {
            if (cmap.lengths.every((length) => length >= 2) && bytes.length - i >= 2) {
              out += '\uFFFD';
              i += Math.min(...cmap.lengths);
            } else {
              out += cp1252Char(bytes[i]);
              i++;
            }
          }
        }
        return out;
      };
    }
  }
  if (/\/Subtype\s*\/Type0\b/.test(fontDict)) {
    // CID font without ToUnicode: best effort identity decoding (2-byte big-endian).
    return (bytes) => {
      let out = '';
      for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      return out;
    };
  }
  // Simple font: optional /Differences overrides on top of WinAnsi.
  const table: string[] = [];
  for (let i = 0; i < 256; i++) table.push(cp1252Char(i));
  let encoding = getKey(fontDict, 'Encoding');
  if (encoding && encoding.startsWith('<<')) {
    const differences = getKey(encoding, 'Differences');
    if (differences && differences.startsWith('[')) {
      const tokens = differences.slice(1, -1).trim().split(/\s+/);
      let code = 0;
      for (const token of tokens) {
        if (/^\d+$/.test(token)) code = Number(token);
        else if (token.startsWith('/')) table[code++] = glyphChar(decodeName(token.slice(1)));
      }
    }
  } else if (encoding && refNumber(encoding) !== null) {
    encoding = undefined;
  }
  return (bytes) => bytes.map((byte) => table[byte] ?? '').join('');
}

function decodeStream(object: PdfObject | undefined): Buffer | null {
  if (!object?.stream) return null;
  const filters: string[] = [];
  const filter = getKey(object.dict, 'Filter');
  if (!filter) return object.stream;
  if (filter.startsWith('[')) {
    for (const match of filter.matchAll(/\/([A-Za-z0-9]+)/g)) filters.push(match[1]);
  } else if (filter.startsWith('/')) filters.push(filter.slice(1).trim());
  let data = object.stream;
  for (const name of filters) {
    try {
      if (name === 'FlateDecode' || name === 'Fl') {
        data = inflateSync(data);
      } else if (name === 'ASCIIHexDecode' || name === 'AHx') {
        const text = data.toString('latin1').replace(/>.*$/s, '');
        data = Buffer.from(hexToBytes(text));
      } else if (name === 'ASCII85Decode' || name === 'A85') {
        data = Buffer.from(decodeAscii85(data.toString('latin1')));
      } else {
        return null;
      }
    } catch {
      try {
        data = name === 'FlateDecode' || name === 'Fl' ? inflateRawSync(data) : data;
      } catch {
        return null;
      }
    }
  }
  return data;
}

function decodeAscii85(text: string): number[] {
  const out: number[] = [];
  const clean = text.replace(/\s+/g, '').replace(/^<~/, '').replace(/~>.*$/, '');
  let group: number[] = [];
  const flush = (length: number) => {
    let value = 0;
    for (let i = 0; i < 5; i++) value = value * 85 + (group[i] ?? 84);
    const bytes = [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
    out.push(...bytes.slice(0, length));
    group = [];
  };
  for (const ch of clean) {
    if (ch === 'z' && group.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    const code = ch.charCodeAt(0) - 33;
    if (code < 0 || code > 84) continue;
    group.push(code);
    if (group.length === 5) flush(4);
  }
  if (group.length > 1) flush(group.length - 1);
  return out;
}

function scanObjects(latin1: string): Map<number, PdfObject> {
  const objects = new Map<number, PdfObject>();
  const header = /(\d+)\s+(\d+)\s+obj\b/g;
  let match: RegExpExecArray | null;
  while ((match = header.exec(latin1))) {
    const number = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    const endObj = latin1.indexOf('endobj', bodyStart);
    const limit = endObj < 0 ? latin1.length : endObj;
    const region = latin1.slice(bodyStart, limit);
    const streamMatch = /\bstream(\r\n|\n|\r)/.exec(region);
    if (streamMatch) {
      const dict = region.slice(0, streamMatch.index).trim();
      const dataStart = bodyStart + streamMatch.index + streamMatch[0].length;
      const endStream = latin1.indexOf('endstream', dataStart);
      if (endStream < 0) {
        header.lastIndex = bodyStart;
        continue;
      }
      let dataEnd = endStream;
      if (dataEnd > dataStart && latin1[dataEnd - 1] === '\n') dataEnd--;
      if (dataEnd > dataStart && latin1[dataEnd - 1] === '\r') dataEnd--;
      const stream = Buffer.from(latin1.slice(dataStart, dataEnd), 'latin1');
      const after = endObj < 0 ? endStream + 9 : endObj + 6;
      objects.set(number, { dict, stream });
      header.lastIndex = Math.max(header.lastIndex, after);
    } else {
      objects.set(number, { dict: region.trim() });
      header.lastIndex = Math.max(header.lastIndex, limit + 6);
    }
  }
  return objects;
}

function expandObjectStreams(objects: Map<number, PdfObject>): void {
  for (const object of [...objects.values()]) {
    if (!/\/Type\s*\/ObjStm\b/.test(object.dict)) continue;
    const decoded = decodeStream(object);
    if (!decoded) continue;
    const text = decoded.toString('latin1');
    const count = Number(getKey(object.dict, 'N'));
    const first = Number(getKey(object.dict, 'First'));
    if (!Number.isFinite(count) || !Number.isFinite(first)) continue;
    const headerNumbers = (text.slice(0, first).match(/\d+/g) ?? []).map(Number);
    const pairs: [number, number][] = [];
    for (let i = 0; i + 1 < Math.min(count * 2, headerNumbers.length); i += 2) {
      pairs.push([headerNumbers[i], headerNumbers[i + 1]]);
    }
    pairs.forEach(([objNum, offset], index) => {
      if (objects.has(objNum)) return;
      const start = first + offset;
      const end = index + 1 < pairs.length ? first + pairs[index + 1][1] : text.length;
      objects.set(objNum, { dict: text.slice(start, end).trim() });
    });
  }
}

function collectPages(objects: Map<number, PdfObject>): { pages: PdfObject[]; rootDict: string | undefined } {
  // Find the document catalog: object with /Type /Catalog (latest definition wins).
  let catalog: PdfObject | undefined;
  for (const object of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(object.dict)) catalog = object;
  }
  const pages: PdfObject[] = [];
  if (catalog) {
    const walk = (ref: number | null, depth: number, seen: Set<number>) => {
      if (ref === null || depth > 64 || seen.has(ref)) return;
      seen.add(ref);
      const node = objects.get(ref);
      if (!node) return;
      if (/\/Type\s*\/Page\b/.test(node.dict) && !/\/Type\s*\/Pages\b/.test(node.dict)) {
        pages.push(node);
        return;
      }
      const kids = getKey(node.dict, 'Kids');
      if (kids?.startsWith('[')) {
        for (const match of kids.matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(match[1]), depth + 1, seen);
      }
    };
    walk(refNumber(getKey(catalog.dict, 'Pages')), 0, new Set());
  }
  if (!pages.length) {
    for (const [, object] of [...objects.entries()].sort((a, b) => a[0] - b[0])) {
      if (/\/Type\s*\/Page\b/.test(object.dict) && !/\/Type\s*\/Pages\b/.test(object.dict)) pages.push(object);
    }
  }
  return { pages, rootDict: catalog?.dict };
}

interface FontMap {
  fonts: Map<string, FontDecoder>;
}

function collectFonts(resources: string | undefined, objects: Map<number, PdfObject>): FontMap {
  const fonts = new Map<string, FontDecoder>();
  if (!resources) return { fonts };
  const fontValue = getKey(resources, 'Font');
  let fontDict: string | undefined;
  if (fontValue) {
    const ref = refNumber(fontValue);
    fontDict = ref !== null ? objects.get(ref)?.dict : fontValue;
  }
  if (!fontDict?.startsWith('<<')) return { fonts };
  const inner = fontDict.slice(2, -2);
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && isWs(inner.charCodeAt(i))) i++;
    if (inner[i] !== '/') {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < inner.length && !isWs(inner.charCodeAt(j)) && !isDelim(inner.charCodeAt(j))) j++;
    const name = decodeName(inner.slice(i + 1, j));
    const end = skipValue(inner, j);
    const value = inner.slice(j, end).trim();
    const ref = refNumber(value);
    const dict = ref !== null ? objects.get(ref)?.dict : value;
    if (dict) {
      try {
        fonts.set(name, buildFontDecoder(dict, objects));
      } catch {
        /* skip malformed font */
      }
    }
    i = end;
  }
  return { fonts };
}

interface Operand {
  type: 'string' | 'name' | 'number' | 'array' | 'other';
  text?: string;
  bytes?: number[];
  value?: number;
  items?: Operand[];
}

function extractContentText(content: string, fontMap: Map<string, FontDecoder>): string {
  let out = '';
  let currentFont: FontDecoder = winAnsiDecoder;
  let fontSize = 12;
  let pendingBreak = false;
  let lastX: number | null = null;
  let lastY: number | null = null;

  const ensureBreak = () => {
    if (out && !out.endsWith('\n')) out += '\n';
  };
  const append = (text: string) => {
    if (!text) return;
    if (pendingBreak) {
      ensureBreak();
      pendingBreak = false;
    }
    out += text;
  };
  const appendSpace = () => {
    if (out && !out.endsWith(' ') && !out.endsWith('\n')) out += ' ';
  };

  let i = 0;
  const stack: Operand[] = [];
  const operands: Operand[] = [];
  const push = (operand: Operand) => {
    if (stack.length) stack[stack.length - 1].items!.push(operand);
    else operands.push(operand);
  };
  const n = content.length;
  while (i < n) {
    const code = content.charCodeAt(i);
    if (isWs(code)) {
      i++;
      continue;
    }
    const ch = content[i];
    if (ch === '%') {
      while (i < n && content[i] !== '\n' && content[i] !== '\r') i++;
      continue;
    }
    if (ch === '(') {
      const bytes: number[] = [];
      let depth = 0;
      let j = i;
      while (j < n) {
        const c = content[j];
        if (c === '\\') {
          const next = content[j + 1];
          if (next === 'n') { bytes.push(10); j += 2; }
          else if (next === 'r') { bytes.push(13); j += 2; }
          else if (next === 't') { bytes.push(9); j += 2; }
          else if (next === 'b') { bytes.push(8); j += 2; }
          else if (next === 'f') { bytes.push(12); j += 2; }
          else if (next === '\r' || next === '\n') { j += 2; if (next === '\r' && content[j] === '\n') j++; }
          else if (next >= '0' && next <= '7') {
            let oct = '';
            let k = j + 1;
            while (k < n && oct.length < 3 && content[k] >= '0' && content[k] <= '7') oct += content[k++];
            bytes.push(parseInt(oct, 8) & 255);
            j = k;
          } else {
            bytes.push(content.charCodeAt(j + 1));
            j += 2;
          }
          continue;
        }
        if (c === '(') { depth++; if (depth > 1) bytes.push(40); j++; continue; }
        if (c === ')') { depth--; if (depth === 0) { j++; break; } bytes.push(41); j++; continue; }
        bytes.push(content.charCodeAt(j) & 255);
        j++;
      }
      i = j;
      push({ type: 'string', bytes });
      continue;
    }
    if (ch === '<' && content[i + 1] === '<') {
      const end = skipValue(content, i);
      i = end;
      push({ type: 'other' });
      continue;
    }
    if (ch === '<') {
      const close = content.indexOf('>', i);
      const hex = content.slice(i + 1, close < 0 ? n : close);
      push({ type: 'string', bytes: hexToBytes(hex) });
      i = close < 0 ? n : close + 1;
      continue;
    }
    if (ch === '[') {
      const operand: Operand = { type: 'array', items: [] };
      push(operand);
      stack.push(operand);
      i++;
      continue;
    }
    if (ch === ']') {
      stack.pop();
      i++;
      continue;
    }
    if (ch === '/') {
      let j = i + 1;
      while (j < n && !isWs(content.charCodeAt(j)) && !isDelim(content.charCodeAt(j))) j++;
      push({ type: 'name', text: decodeName(content.slice(i + 1, j)) });
      i = j;
      continue;
    }
    if (ch === '"' || ch === "'") {
      // These are operators but may appear as delimiters; handled as word below.
    }
    if (ch === ']' || ch === '>' || ch === ')' || ch === '{' || ch === '}') {
      i++;
      continue;
    }
    // Word: number or operator.
    let j = i;
    while (j < n && !isWs(content.charCodeAt(j)) && !DELIM.has(content.charCodeAt(j)) && content[j] !== '"' && content[j] !== "'") j++;
    if (j === i) {
      // quote operators
      const op = content[i];
      i++;
      if (op === "'") {
        pendingBreak = true;
        const value = operands.pop();
        if (value?.type === 'string') append(currentFont(value.bytes!));
      } else if (op === '"') {
        pendingBreak = true;
        const value = operands.pop();
        if (value?.type === 'string') append(currentFont(value.bytes!));
      }
      operands.length = 0;
      continue;
    }
    const word = content.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      push({ type: 'number', value: Number(word) });
      continue;
    }
    // Operator
    switch (word) {
      case 'Tf': {
        const size = operands.pop();
        const name = operands.pop();
        if (name?.type === 'name') currentFont = fontMap.get(name.text ?? '') ?? winAnsiDecoder;
        if (size?.type === 'number') fontSize = size.value ?? fontSize;
        break;
      }
      case 'Tj': {
        const value = operands.pop();
        if (value?.type === 'string') append(currentFont(value.bytes!));
        break;
      }
      case 'TJ': {
        const array = operands.pop();
        if (array?.type === 'array') {
          for (const item of array.items ?? []) {
            if (item.type === 'string') append(currentFont(item.bytes!));
            else if (item.type === 'number' && (item.value ?? 0) < -120) appendSpace();
          }
        }
        break;
      }
      case "'":
      case '"': {
        pendingBreak = true;
        const value = operands.pop();
        if (value?.type === 'string') append(currentFont(value.bytes!));
        break;
      }
      case 'Td':
      case 'TD': {
        const ty = operands.pop();
        const tx = operands.pop();
        if (ty?.type === 'number' && Math.abs(ty.value ?? 0) > 0.01) pendingBreak = true;
        else if (tx?.type === 'number' && (tx.value ?? 0) > 0.5) appendSpace();
        break;
      }
      case 'Tm': {
        const f = operands[5];
        const e = operands[4];
        if (f?.type === 'number' && e?.type === 'number') {
          const ny = f.value ?? 0;
          const nx = e.value ?? 0;
          if (lastY !== null && Math.abs(ny - lastY) > 0.5) pendingBreak = true;
          else if (lastX !== null && lastY !== null && Math.abs(ny - lastY) <= 0.5 && nx - lastX > fontSize * 0.3) appendSpace();
          lastX = nx;
          lastY = ny;
        }
        break;
      }
      case 'T*':
        pendingBreak = true;
        break;
      case 'BT':
        lastX = null;
        lastY = null;
        pendingBreak = false;
        break;
      case 'ET':
        break;
      default:
        break;
    }
    operands.length = 0;
  }
  return out;
}

function pageContentBytes(page: PdfObject, objects: Map<number, PdfObject>): Buffer[] {
  const value = getKey(page.dict, 'Contents');
  if (!value) return [];
  const refs: number[] = [];
  const direct = refNumber(value);
  if (direct !== null) refs.push(direct);
  else if (value.startsWith('[')) for (const match of value.matchAll(/(\d+)\s+\d+\s+R/g)) refs.push(Number(match[1]));
  const chunks: Buffer[] = [];
  for (const ref of refs) {
    const decoded = decodeStream(objects.get(ref));
    if (decoded) chunks.push(decoded);
  }
  return chunks;
}

export interface PdfOptions {
  startPage?: number;
  maxPages?: number;
  limit: number;
  signal?: AbortSignal;
}

export function extractPdfText(data: Buffer, options: PdfOptions): PdfResult {
  const latin1 = data.toString('latin1');
  const head = latin1.slice(0, 1024);
  if (!head.includes('%PDF-')) throw new Error('不是有效的 PDF 文件（缺少 %PDF- 文件头）');
  if (/\/Encrypt\s+(?:\d+\s+\d+\s+R|<<)/.test(latin1)) {
    throw new Error('PDF 已加密，无法在无密码模式下读取');
  }
  const startPage = Math.max(1, Math.floor(options.startPage ?? 1));
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? 20));

  const objects = scanObjects(latin1);
  expandObjectStreams(objects);
  const { pages } = collectPages(objects);
  const total = pages.length;
  const first = Math.min(startPage, total + 1) - 1;
  const last = Math.min(total, first + maxPages);

  const chunks: string[] = [];
  for (let index = first; index < last; index++) {
    if (options.signal?.aborted) throw new Error('PDF 文本提取已取消');
    const page = pages[index];
    const resourcesValue = getKey(page.dict, 'Resources');
    const resourcesRef = refNumber(resourcesValue);
    const resources = resourcesRef !== null ? objects.get(resourcesRef)?.dict : resourcesValue;
    const { fonts } = collectFonts(resources, objects);
    const fontMap = new Map<string, FontDecoder>();
    for (const [name, decoder] of fonts) fontMap.set(name, decoder);
    let text = '';
    for (const chunk of pageContentBytes(page, objects)) {
      const piece = extractContentText(chunk.toString('latin1'), fontMap);
      if (piece) text += (text && !text.endsWith('\n') ? '\n' : '') + piece;
    }
    chunks.push(text.trim());
  }
  const text = chunks.join('\n\n').trim();
  const extracted = Math.max(0, last - first);
  return {
    page_count: total,
    extracted_pages: extracted,
    start_page: first + 1,
    text: text.length > options.limit ? text.slice(0, options.limit) : text,
    truncated: text.length > options.limit || last < total,
    characters: text.length,
  };
}
