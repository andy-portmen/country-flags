// run with: node test/geoip.test.js
//
// Guards the lazy loading of the bundled fallback GeoIP database
// (worker/worker.js):
//   1. a cold start with a usable current database never fetches the old
//      database
//   2. the first lookup the current database cannot resolve starts one
//      shared on-demand load that answers every pending lookup
//   3. without a current database the old database is loaded eagerly and
//      serves as the primary
//   4. the on-demand load can run next to the background download of the
//      current database (separate require.files slots)
//   5. without any usable database the queued lookups receive the error
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

let failed = 0;
let total = 0;
const check = (name, got, expected) => {
  total += 1;
  if (got !== expected) {
    failed += 1;
    console.error(`FAIL ${name}\n  got      ${JSON.stringify(got)}\n  expected ${JSON.stringify(expected)}`);
  }
};

const isNew = url => url.endsWith('GeoLite2-Country.db');
const isOld = url => url.includes('GeoLite2-Country-Old.db');

// an extension-package like response; the asset is re-read on every call
// so that the scenarios cannot share state through their buffers
const file = name => {
  const buffer = fs.readFileSync(path.join(root, 'data', 'assets', name));
  return {
    ok: true,
    arrayBuffer: () => Promise.resolve(
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    )
  };
};

// a Response stub; only the background download constructs one
class Response {
  constructor(body) {
    this.body = body;
  }
}

// boot a fresh service-worker-like realm: the three scripts of the
// background page are evaluated in one context (require.js goes first,
// like importScripts does) with stubbed fetch/caches. `serve` answers a
// fetch URL with a response object; an unmatched URL answers with a 404.
// Returns the lookup helper plus the fetches of the old database and the
// scheduled cool-down retries
const boot = serve => {
  const oldFetches = {count: 0};
  const timers = [];
  const infos = [];
  const fetchImpl = url => {
    if (isOld(url)) {
      oldFetches.count += 1;
    }
    return Promise.resolve(serve(url));
  };
  const sandbox = {
    console: {
      warn: () => {},
      info: message => infos.push(message),
      error: console.error
    },
    TextDecoder,
    Response,
    setTimeout: (fn, delay) => {
      timers.push([fn, delay]);
    },
    caches: {
      open: () => Promise.resolve({
        match: () => Promise.resolve(undefined),
        put: () => Promise.resolve(),
        delete: () => Promise.resolve()
      })
    },
    fetch: fetchImpl
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const name of ['worker/require.js', 'worker/vendor/jgeoip.js', 'worker/worker.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), sandbox, {filename: name});
  }
  const lookup = data => new Promise(resolve => sandbox.perform(data, resolve));
  return {oldFetches, timers, infos, lookup};
};

(async () => {
  // 1. a current database is available; the old database is not fetched
  //    until a lookup misses
  {
    const {oldFetches, lookup} = boot(url => {
      if (url.startsWith('https')) {
        // the remote download fails; this scenario keeps it inert
        return {ok: false, status: 404};
      }
      if (isOld(url)) {
        return file('GeoLite2-Country-Old.db');
      }
      return isNew(url) ? file('GeoLite2-Country.db') : {ok: false, status: 404};
    });
    const us = await lookup({tabId: 1, ip: '8.8.8.8'});
    check('current db answers from slot 0', (us.country || {}).iso_code, 'US');
    check('tabId survives the merge', us.tabId, 1);
    check('cold start with a current db fetches no fallback', oldFetches.count, 0);

    // these reserved-range IPs are in neither database; the first miss
    // starts the on-demand load and the concurrent ones share it
    const misses = await Promise.all([
      lookup({tabId: 2, ip: '192.0.2.1'}),
      lookup({tabId: 3, ip: '192.0.2.2'}),
      lookup({tabId: 4, ip: '100.64.0.2'})
    ]);
    check('first miss triggers a single fallback fetch', oldFetches.count, 1);
    check('every pending miss is answered', misses.every(d => d.error === 'Cannot resolve this IP'), true);
    check('tabId survives the async answer', misses.map(d => d.tabId).join(','), '2,3,4');

    // once the fallback is loaded it answers directly, without a refetch
    const again = await lookup({tabId: 5, ip: '192.0.2.3'});
    check('loaded fallback is not re-fetched', oldFetches.count, 1);
    check('post-load miss is answered', again.error, 'Cannot resolve this IP');
  }

  // 2. the bundled current database is missing; the old database is
  //    loaded eagerly and becomes the primary
  {
    const {oldFetches, lookup} = boot(url => isOld(url) ? file('GeoLite2-Country-Old.db') : {
      ok: false,
      status: 404
    });
    const us = await lookup({tabId: 1, ip: '8.8.8.8'});
    check('fallback db becomes the primary', (us.country || {}).iso_code, 'US');
    check('fallback is loaded eagerly without a current db', oldFetches.count, 1);
    const au = await lookup({tabId: 1, ip: '1.0.0.0'});
    check('fallback db answers its own hits', (au.country || {}).iso_code, 'AU');
    check('fallback db is not re-fetched', oldFetches.count, 1);
  }

  // 3. the background download (old content here, so it is telling)
  //    replaces slot 0 while the on-demand load of the fallback runs next
  //    to it; both validations use separate require.files slots
  {
    const {oldFetches, lookup} = boot(url => {
      if (url.startsWith('https')) {
        // the "latest" download ships the old content so that the
        // replacement is observable through the lookups
        return file('GeoLite2-Country-Old.db');
      }
      if (isOld(url)) {
        return file('GeoLite2-Country-Old.db');
      }
      return isNew(url) ? file('GeoLite2-Country.db') : {ok: false, status: 404};
    });
    const bg = await lookup({tabId: 1, ip: '156.146.55.10'});
    check('bundled current db answers', (bg.country || {}).iso_code, 'BG');
    const miss = await lookup({tabId: 1, ip: '192.0.2.1'});
    check('miss triggers the fallback load next to the download', oldFetches.count, 1);
    check('miss is answered once the fallback is ready', miss.error, 'Cannot resolve this IP');
    // the download resolves this IP to US while the bundled copy says BG;
    // poll until the replacement is visible through the lookups
    let after = null;
    for (let i = 0; i < 100; i += 1) {
      after = await lookup({tabId: 1, ip: '156.146.55.10'});
      if ((after.country || {}).iso_code === 'US') {
        break;
      }
      await new Promise(resolve => setImmediate(resolve));
    }
    check('background download replaced slot 0', (after.country || {}).iso_code, 'US');
    // the fallback is still loaded next to the new slot 0: this miss is
    // answered without starting a second fallback load
    const miss2 = await lookup({tabId: 1, ip: '100.64.0.3'});
    check('fallback survives the slot 0 replacement', oldFetches.count, 1);
    check('post-replacement miss is answered', miss2.error, 'Cannot resolve this IP');
  }

  // 4. no usable database at all; the queued lookup receives the error
  //    and a retry is scheduled after the cool-down
  {
    const {timers, lookup} = boot(() => ({ok: false, status: 404}));
    const err = await lookup({tabId: 1, ip: '8.8.8.8'});
    check('a total failure reports to the queued lookup', err.error, 'no usable GeoIP database');
    check('a retry is scheduled after the cool-down', timers.length, 1);
  }

  console.log(`${total - failed}/${total} passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
