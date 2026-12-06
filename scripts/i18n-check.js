// Lists texts used with T('…') / P(n, '…') that are missing from the English dictionaries, and entries no code uses.
// node scripts/i18n-check.js  (npm run i18n:check). Only literal single-quoted keys are found.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter(f => f.endsWith('.js')).map(f => path.join(dir, f));
const KEY = /\b(?:T\(\s*|P\([^,()]+(?:\([^()]*\))?,\s*)'((?:[^'\\]|\\.)*)'/g;
const unescape = s => JSON.parse('"' + s.replace(/\\'/g, "'").replace(/"/g, '\\"') + '"');

let missing = 0;
for (const [label, dirs, dict, extra] of [
  ['public', ['public/js'], 'public/js/i18n-en.js', ['index.html']],
  ['server', ['src', 'server.js'], 'src/i18n-en.js', []],
]) {
  const EN = (await import(path.join(ROOT, dict))).default;
  const used = new Map();
  for (const f of dirs.flatMap(d => (d.endsWith('.js') ? [d] : files(d)))) {
    if (f.endsWith('i18n-en.js')) continue;
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of src.matchAll(KEY)) if (!used.has(unescape(m[1]))) used.set(unescape(m[1]), f);
  }
  for (const f of extra) {   // index.html: elements marked data-t
    const src = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    for (const m of src.matchAll(/<[^>]*\bdata-t\b[^>]*>([^<]*)</g)) used.set(m[1], 'public/' + f);
  }
  const miss = [...used].filter(([k]) => !(k in EN));
  missing += miss.length;
  console.log(`${label}: ${used.size} texts, ${miss.length} missing in ${dict}`);
  for (const [k, f] of miss) console.log(`  ${f}: ${JSON.stringify(k)}`);
  const unused = Object.keys(EN).filter(k => !used.has(k));
  if (unused.length) console.log(`  not found in code (may be data, e.g. status texts): ${unused.length}\n` + unused.map(k => `    ${JSON.stringify(k)}`).join('\n'));
}
process.exit(missing ? 1 : 0);
