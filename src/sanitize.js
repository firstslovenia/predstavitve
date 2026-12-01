// HTML written by the owner (the e-mail signature), cleaned to what an e-mail needs before it is shown on a page or put
// into an e-mail: formatting tags and tables, links (http, https, mailto, tel) and images (https or embedded data:image).
// Scripts, styles, frames, forms, event attributes (on…), javascript: links and CSS url() / expression() are removed.
// Unclosed tags are closed, so a signature can't break the rest of the e-mail. No dependencies: a small tokenizer.

const TAGS = new Set(('a abbr b big blockquote br caption center cite code col colgroup dd del div dl dt em font h1 h2 h3 h4 h5 h6 ' +
  'hr i img ins kbd li mark ol p pre q s small span strike strong sub sup table tbody td tfoot th thead tr tt u ul').split(' '));
const VOID = new Set(['br', 'hr', 'img', 'col']);
// Removed together with everything inside them
const DROP_CONTENT = new Set(('applet embed frame frameset head iframe math noembed noframes noscript object plaintext script ' +
  'select style svg template textarea title xmp').split(' '));
// Dropped without a note (a whole pasted document: <html><body>…)
const SILENT = new Set(['html', 'body', 'meta', 'o:p']);
const ATTRS = new Set(('align alt bgcolor border cellpadding cellspacing color colspan dir face height href hspace lang rowspan ' +
  'size span src style target title valign vspace width').split(' '));

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', euro: '€',
  hellip: '…', ndash: '–', mdash: '—', bull: '•', middot: '·', laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”',
  scaron: 'š', Scaron: 'Š', ccaron: 'č', Ccaron: 'Č', zcaron: 'ž', Zcaron: 'Ž' };
// Character references a browser would decode in an attribute (enough to see through "jav&#x61;script:"); other named
// references stay as they are and their & is escaped on output, so they can't form anything either
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e) => {
  if (e[0] !== '#') return NAMED[e] ?? NAMED[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
});
const escAttr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escText = s => s.replace(/&(?!(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function safeUrl(v, image) {
  const u = v.replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
  if (/^https?:\/\/./i.test(u)) return true;
  if (image) return /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(u);
  return /^(mailto|tel):./i.test(u);
}
// Declarations that load something or run code are dropped; position is dropped so nothing covers the page
const BAD_CSS = /url\s*\(|expression|javascript|vbscript|behavio(u)?r|binding|@import|\\|position/i;
const declarations = v => v.split(';').map(d => d.trim()).filter(Boolean);

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<![^>]*>?|<\?[^>]*>?|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<|[^<]+/g;
const ATTR = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

// → { html, removed: ['<script>', 'onclick', …] }. Text without any tag is plain text: its lines become <br>.
export function sanitizeHtml(source) {
  const src = String(source ?? '').replace(/\r\n?/g, '\n').trim();
  if (!src) return { html: '', removed: [] };
  if (!/<[a-z!\/?]/i.test(src)) return { html: escText(src).replace(/\n/g, '<br>'), removed: [] };

  const out = [], open = [], removed = new Set();
  const lower = src.toLowerCase();
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(src))) {
    const [tok, close, rawName, rawAttrs] = m;
    if (!rawName) {
      if (tok.startsWith('<!--') || tok.startsWith('<!') || tok.startsWith('<?')) continue;   // comments, doctype
      out.push(tok === '<' ? '&lt;' : escText(tok));
      continue;
    }
    const name = rawName.toLowerCase();
    if (DROP_CONTENT.has(name)) {
      if (close) continue;
      removed.add(`<${name}>`);
      const end = lower.indexOf(`</${name}`, TOKEN.lastIndex);
      if (end < 0) break;
      const gt = src.indexOf('>', end);
      if (gt < 0) break;
      TOKEN.lastIndex = gt + 1;
      continue;
    }
    if (!TAGS.has(name)) { if (!SILENT.has(name) && !close) removed.add(`<${name}>`); continue; }
    if (close) {
      const i = open.lastIndexOf(name);
      if (i >= 0) while (open.length > i) out.push(`</${open.pop()}>`);
      continue;
    }
    const attrs = [];
    ATTR.lastIndex = 0;
    let a;
    while ((a = ATTR.exec(rawAttrs))) {
      const key = a[1].toLowerCase();
      let v = decode(a[2] ?? a[3] ?? a[4] ?? '');
      if (!ATTRS.has(key)) { removed.add(key); continue; }
      if (key === 'href' || key === 'src') {
        if (!safeUrl(v, key === 'src' && name === 'img')) { removed.add(`${key}="${v.slice(0, 40)}${v.length > 40 ? '…' : ''}"`); continue; }
      } else if (key === 'style') {
        const all = declarations(v), kept = all.filter(d => d.includes(':') && !BAD_CSS.test(d));
        for (const d of all) if (!kept.includes(d)) removed.add(`style: ${d.slice(0, 40)}`);
        if (!kept.length) continue;
        v = kept.join('; ');
      } else if (key === 'target') {
        if (v !== '_blank') continue;
      }
      attrs.push(` ${key}="${escAttr(v)}"`);
    }
    if (name === 'img' && !attrs.some(x => x.startsWith(' src='))) continue;
    // a new cell / row / item closes the previous one, as a browser does
    const closes = { td: ['td', 'th'], th: ['td', 'th'], tr: ['td', 'th', 'tr'], li: ['li'] }[name];
    if (closes) while (closes.includes(open.at(-1))) out.push(`</${open.pop()}>`);
    if (name === 'a' && attrs.some(x => x.startsWith(' target='))) attrs.push(' rel="noopener noreferrer"');
    out.push(`<${name}${attrs.join('')}>`);
    if (!VOID.has(name)) open.push(name);
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return { html: out.join('').trim(), removed: [...removed] };
}

// Plain text of (sanitized) HTML, for the text/plain part of an e-mail: lines from <br> / blocks, links as "text <url>"
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
      const url = decode(href), label = inner.replace(/<[^>]*>/g, '').trim();
      const shown = url.replace(/^(mailto|tel):/i, '');
      return !label ? shown : decode(label).includes(shown) ? inner : `${inner} &lt;${escAttr(shown)}&gt;`;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote|pre|dt|dd)>|<(hr|p|div|table|ul|ol)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .split('\n').map(l => decode(l).replace(/[ \t\u00a0]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
