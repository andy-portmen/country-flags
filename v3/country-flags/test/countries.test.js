// run with: node test/countries.test.js
//
// Guards the single source of truth behind worker/countries.js:
//   1. the committed generated module matches build/countries.js output
//   2. resolve/flagPath/name behave per the agreed policy
//   3. en messages and the flag assets stay in sync (no code with a flag
//      misses its name, no named code misses an asset without being on the
//      accepted no-flag list)
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const {scan, build, ALIASES, PSEUDO} = require(path.join(root, 'build', 'countries.js'));

let failed = 0;
let total = 0;
const check = (name, got, expected) => {
  total += 1;
  if (got !== expected) {
    failed += 1;
    console.error(`FAIL ${name}\n  got      ${JSON.stringify(got)}\n  expected ${JSON.stringify(expected)}`);
  }
};

// 1. generated module is up to date
{
  total += 1;
  const current = fs.readFileSync(path.join(root, 'worker', 'countries.js'), 'utf8');
  if (current !== build(scan())) {
    failed += 1;
    console.error('FAIL worker/countries.js is out of date; run: node build/countries.js');
  }
}

// 2. runtime behavior (chrome.i18n stubbed with the en messages)
const en = JSON.parse(fs.readFileSync(path.join(root, '_locales', 'en', 'messages.json'), 'utf8'));
const getMessage = id => (en[id] || {}).message || '';
const countries = vm.runInNewContext(
  fs.readFileSync(path.join(root, 'worker', 'countries.js'), 'utf8') + '\n;countries', {chrome: {i18n: {getMessage}}}
);

// normalize
check('normalize plain', countries.normalize(' us '), 'US');
check('normalize continent prefix', countries.normalize('cont-as'), 'cont-AS');
check('normalize pseudo-code', countries.normalize('A1'), 'A1');
check('normalize empty', countries.normalize(''), '_unknown');
check('normalize undefined', countries.normalize(undefined), '_unknown');
check('normalize 3 letters', countries.normalize('USA'), '_unknown');
check('normalize garbage', countries.normalize('x1!'), '_unknown');

// flagPath
check('flagPath real', countries.flagPath('US', 32), '/data/icons/flags/32/US.png');
check('flagPath all sizes', countries.flagPath('DE', 16) + ' ' + countries.flagPath('DE', 48),
  '/data/icons/flags/16/DE.png /data/icons/flags/48/DE.png');
check('flagPath named but flagless territory', countries.flagPath('BV', 32), '/data/icons/flags/32/_unknown.png');
check('flagPath pseudo-code', countries.flagPath('A1', 32), '/data/icons/flags/32/_unknown.png');
check('flagPath unknown code', countries.flagPath('ZZ', 32), '/data/icons/flags/32/_unknown.png');
check('flagPath continent', countries.flagPath('cont-AS', 32), '/data/icons/flags/32/_continent-as.png');
check('flagPath EU keeps supranational flag', countries.flagPath('cont-EU', 32), '/data/icons/flags/32/EU.png');
check('flagPath alias XK', countries.flagPath('XK', 32), '/data/icons/flags/32/_kosovo.png');
check('flagPath non-string', countries.flagPath(null, 32), '/data/icons/flags/32/_unknown.png');

// name
check('name real', countries.name('US'), 'United States');
check('name missing falls back to code', countries.name('ZZ'), 'ZZ');
check('name pseudo-code', countries.name('A1'), 'Anonymous Proxy');
check('name pseudo-code AP', countries.name('AP'), 'Asia/Pacific Region');
check('name pseudo-code O1', countries.name('O1'), 'Other Country');
check('name unknown sentinel', countries.name('_unknown'), 'Unknown');
check('name continent', countries.name('cont-AS'), 'Asia');
check('name EU continent keeps country name', countries.name('cont-EU'), 'European Union');
check('name alias code', countries.name('XK'), 'Kosovo');

// 3. en <-> flags consistency
const flags = scan();
const names = new Set(Object.keys(en).filter(k => k.startsWith('country_')).map(k => k.slice(8)));
const ALLOWED_NO_FLAG = new Set([
  // remote territories gosquared does not ship; they display the _unknown
  // flag with their correct name
  'BV', 'GF', 'GP', 'HM', 'IO', 'PM', 'RE', 'SJ', 'UM', 'BQ', 'SX'
]);
const SPECIAL = new Set(['private']);
// a code is flag-covered when its own asset or its aliased asset exists
const hasFlag = code => flags.has(code) ||
  (ALIASES[code] !== undefined && flags.has(ALIASES[code]));

for (const code of flags) {
  // only codes normalize() can let through must have a name
  if (!/^[A-Z]{2}$/.test(code)) {
    continue;
  }
  total += 1;
  if (!names.has(code)) {
    failed += 1;
    console.error(`FAIL flag ${code}.png has no country_${code} name in en`);
  }
}
for (const code of names) {
  // pseudo-codes are intentionally flagless (no gosquared asset exists)
  if (SPECIAL.has(code) || ALLOWED_NO_FLAG.has(code) || PSEUDO.includes(code)) {
    continue;
  }
  total += 1;
  if (!hasFlag(code)) {
    failed += 1;
    console.error(`FAIL country_${code} has no flag file and is not on the no-flag list`);
  }
}
for (const code of ['AF', 'AN', 'AS', 'NA', 'OC', 'SA']) {
  check(`continent_${code} name`, `continent_${code}` in en, true);
  check(`continent asset ${code}`, flags.has(`_continent-${code.toLowerCase()}`), true);
}
check('bgUnknown exists', 'bgUnknown' in en, true);

console.log(`${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
