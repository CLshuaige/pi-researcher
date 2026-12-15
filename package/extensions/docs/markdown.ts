/** Pure-Node Markdown→HTML and HTML→text helpers. No third-party packages. */

const HTML_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', bull: '•',
  laquo: '«', raquo: '»', times: '×', divide: '÷', deg: '°', plusmn: '±',
  sup2: '²', sup3: '³', euro: '€', pound: '£', yen: '¥', cent: '¢',
  sect: '§', para: '¶', frac12: '½', frac14: '¼', frac34: '¾', micro: 'µ',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    const named = HTML_ENTITIES[body.toLowerCase()];
    return named ?? whole;
  });
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function renderInline(source: string): string {
  const codes: string[] = [];
  let text = source.replace(/`([^`]+)`/g, (_match, code: string) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = escapeHtml(text);
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, '<img alt="$1" src="$2">');
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, '<a href="$2">$1</a>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_]+)__/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  text = text.replace(/(^|[^_\w])_([^_\n]+)_/g, '$1<em>$2</em>');
  text = text.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => `<code>${escapeHtml(codes[Number(index)])}</code>`);
  return text;
}

const isTableSeparator = (line: string) =>
  /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line) || /^\s*\|?\s*:?-{3,}:?\s*\|?\s*$/.test(line);

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function renderList(lines: string[], start: number, indent: number): { html: string; next: number } {
  const first = LIST_ITEM.exec(lines[start])!;
  const ordered = /\d/.test(first[2]);
  const tag = ordered ? 'ol' : 'ul';
  const items: string[] = [];
  let index = start;
  while (index < lines.length) {
    const match = LIST_ITEM.exec(lines[index]);
    if (!match) break;
    if (match[1].length < indent) break;
    if (match[1].length > indent + 1) {
      // Continuation of the previous item: nested list or paragraph.
      break;
    }
    const body = [match[3]];
    index++;
    while (index < lines.length) {
      const next = lines[index];
      if (!next.trim()) break;
      const nextItem = LIST_ITEM.exec(next);
      if (nextItem && nextItem[1].length <= indent + 1) break;
      if (nextItem && nextItem[1].length > indent + 1) break;
      if (/^\s{2,}/.test(next)) {
        body.push(next.trim());
        index++;
        continue;
      }
      body.push(next);
      index++;
    }
    let inner = renderInline(body.join('\n')).replace(/\n/g, '<br>');
    // Nested list directly after the item text.
    if (index < lines.length) {
      const nested = LIST_ITEM.exec(lines[index]);
      if (nested && nested[1].length > indent + 1) {
        const child = renderList(lines, index, nested[1].length);
        inner += child.html;
        index = child.next;
      }
    }
    items.push(`<li>${inner}</li>`);
  }
  return { html: `<${tag}>${items.join('')}</${tag}>`, next: index };
}

function renderBlocks(lines: string[]): string {
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }
    const fence = /^\s*```(\S*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      index++;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) body.push(lines[index++]);
      index++;
      const lang = fence[1] ? ` class="language-${escapeHtml(fence[1])}"` : '';
      out.push(`<pre><code${lang}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(\s{0,3})(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[2].length;
      out.push(`<h${level}>${renderInline(heading[3])}</h${level}>`);
      index++;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push('<hr>');
      index++;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = [];
      while (index < lines.length && /^\s{0,3}>/.test(lines[index])) {
        body.push(lines[index].replace(/^\s{0,3}>\s?/, ''));
        index++;
      }
      out.push(`<blockquote>${renderBlocks(body)}</blockquote>`);
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const indent = LIST_ITEM.exec(line)![1].length;
      const list = renderList(lines, index, indent);
      out.push(list.html);
      index = list.next;
      continue;
    }
    // Tables: header row with pipes followed by a separator row.
    if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      const header = splitTableRow(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
        rows.push(splitTableRow(lines[index]));
        index++;
      }
      const head = header.map((cell) => `<th>${renderInline(cell)}</th>`).join('');
      const body = rows
        .map((row) => `<tr>${row.map((cell) => `<td>${renderInline(cell)}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
      continue;
    }
    // Paragraph: consecutive plain lines until a blank line or another block.
    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim()) {
      const current = lines[index];
      if (
        /^\s*```/.test(current) ||
        /^\s{0,3}#{1,6}\s/.test(current) ||
        /^\s{0,3}>/.test(current) ||
        LIST_ITEM.test(current) ||
        (current.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1]))
      ) {
        break;
      }
      paragraph.push(current.trim());
      index++;
    }
    if (paragraph.length) out.push(`<p>${renderInline(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`);
  }
  return out.join('\n');
}

/** Render Markdown to an HTML fragment (tables, fenced code, lists, quotes, inline styles). */
export function markdownToHtml(source: string): string {
  const normalized = source.replace(/\r\n?/g, '\n');
  return renderBlocks(normalized.split('\n')).trim();
}

const stripTags = (html: string) => html.replace(/<[^>]+>/g, ' ');

export interface HtmlTextResult {
  text: string;
  truncated: boolean;
  title: string | null;
  links: { text: string; href: string }[];
  characters: number;
}

function extractHref(attributes: string): string | null {
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
  return match ? decodeEntities((match[1] ?? match[2] ?? match[3] ?? '').trim()) : null;
}

/** Strip scripts/styles from HTML and return readable text, title and the first links. */
export function htmlToText(html: string, limit: number): HtmlTextResult {
  const withoutCode = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(withoutCode);
  const title = titleMatch ? decodeEntities(stripTags(titleMatch[1])).replace(/\s+/g, ' ').trim() || null : null;

  const links: { text: string; href: string }[] = [];
  for (const match of withoutCode.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = extractHref(match[1]);
    if (!href) continue;
    const text = decodeEntities(stripTags(match[2])).replace(/\s+/g, ' ').trim();
    links.push({ text, href });
    if (links.length >= 50) break;
  }

  const withBreaks = withoutCode
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer|blockquote|pre|table|ul|ol)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(withBreaks)
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    text: text.length > limit ? text.slice(0, limit) : text,
    truncated: text.length > limit,
    title,
    links,
    characters: text.length,
  };
}
