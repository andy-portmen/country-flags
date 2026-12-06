// run with: node test/locales.test.js
//
// Locks locale parity: chrome.i18n silently falls back to the default
// locale (en) for missing keys, so every gap shows English text inside an
// otherwise translated UI. Every locale must therefore provide the full en
// keyset, keep en's $PLACEHOLDER$ tokens intact, and only ship plain
// string messages.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dir = path.join(root, '_locales');

let failed = 0;
let total = 0;
const check = (name, ok, detail) => {
  total += 1;
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}${detail ? '\n  ' + detail : ''}`);
  }
};

const locales = fs.readdirSync(dir)
  .filter(f => fs.statSync(path.join(dir, f)).isDirectory())
  .filter(f => fs.existsSync(path.join(dir, f, 'messages.json')));
const read = loc => JSON.parse(fs.readFileSync(path.join(dir, loc, 'messages.json'), 'utf8'));

// $UPPERCASE$ tokens in a message; en declares them in a "placeholders"
// block whose keys are lowercase, so both sides are normalized for matching
const tokens = message => [...String(message || '').matchAll(/\$([A-Z][A-Z0-9_]*)\$/g)].map(m => m[1]);

const en = read('en');
const enKeys = Object.keys(en);
check('en is not empty', enKeys.length > 0);
for (const key of enKeys) {
  check(`en:${key} has a message string`, typeof (en[key] || {}).message === 'string');
  const declared = Object.keys((en[key] || {}).placeholders || {});
  const used = tokens(en[key] && en[key].message);
  check(`en:${key} placeholders match tokens`,
    declared.every(d => used.includes(d.toUpperCase())) && used.every(u => declared.includes(u.toLowerCase())),
    `declared=${declared.join(', ') || '-'} used=${used.join(', ') || '-'}`);
}

for (const loc of locales.filter(l => l !== 'en')) {
  const msgs = read(loc);
  const keys = new Set(Object.keys(msgs));
  const missing = enKeys.filter(k => !keys.has(k));
  check(`${loc} provides every en key`, missing.length === 0,
    missing.length ? `missing: ${missing.join(', ')}` : '');
  for (const key of enKeys) {
    if (!keys.has(key)) {
      continue;
    }
    check(`${loc}:${key} has a message string`, typeof (msgs[key] || {}).message === 'string');
    // a dropped token silently breaks getMessage substitution
    const need = tokens(en[key] && en[key].message);
    const got = tokens(msgs[key] && msgs[key].message);
    check(`${loc}:${key} keeps $PLACEHOLDER$ tokens`, need.every(p => got.includes(p)),
      `needs ${need.join(', ') || 'none'}, got ${got.join(', ') || 'none'}`);
  }
}

console.log(`${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
