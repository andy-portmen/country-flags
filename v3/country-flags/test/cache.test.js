// run with: node test/cache.test.js
//
// Guards the weekly revalidation of the cached GeoIP database (cache.js):
//   1. a 304 keeps the cached ~9 MB entry; nothing is stored or deleted
//   2. a 200 replaces the entry and keeps the new validators (ETag) so
//      that the next run can revalidate again
//   3. a first run without a cached entry makes a plain request and
//      stores the response with its headers
//   4. entries left behind by older versions are deleted, and the
//      deletions are awaited before the alarm handler settles
//   5. a missing Cache API and a rejecting "open" are no-ops
//   6. a network failure or a bad status keeps the old entry in place
//   7. the alarm is (re)created when it went missing or the period
//      changed, and is left running otherwise; both onInstalled and
//      onStartup re-assert it
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const DB = 'https://cdn.jsdelivr.net/gh/andy-portmen/country-flags@master/v3/country-flags/data/assets/GeoLite2-Country.db';

let failed = 0;
let total = 0;
const check = (name, got, expected) => {
  total += 1;
  if (got !== expected) {
    failed += 1;
    console.error(`FAIL ${name}\n  got      ${JSON.stringify(got)}\n  expected ${JSON.stringify(expected)}`);
  }
};

// rejections that escape cache.js would show up here instead of crashing
// the run; the verdict asserts that there are none
const unhandled = [];
process.on('unhandledRejection', e => unhandled.push(e));

// a response-like object; only what cache.js touches (status, ok and the
// validators read back through headers.get)
const resp = (status, headers) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: {
    get: name => (headers || {})[name] || null
  }
});

// an in-memory CacheStorage stub; delete() settles on the next tick so
// that un-awaited deletions stay observable as pending ones
const makeCaches = seed => {
  const entries = new Map(Object.entries(seed || {}));
  const ops = {
    puts: [],
    deletes: [],
    pendingDeletes: 0
  };
  // the real API accepts both a URL string and a Request; cache.js hands
  // the Request objects of keys() to delete()
  const keyOf = r => typeof r === 'string' ? r : r.url;
  const cache = {
    ops,
    entries,
    keys: () => Promise.resolve([...entries.keys()].map(url => ({url}))),
    match: r => Promise.resolve(entries.get(keyOf(r))),
    put: (r, response) => {
      const url = keyOf(r);
      ops.puts.push(url);
      entries.set(url, response);
      return Promise.resolve();
    },
    delete: r => {
      const url = keyOf(r);
      ops.deletes.push(url);
      ops.pendingDeletes += 1;
      return new Promise(resolve => setImmediate(() => {
        ops.pendingDeletes -= 1;
        entries.delete(url);
        resolve(true);
      }));
    }
  };
  return {
    cache,
    impl: {
      open: () => Promise.resolve(cache)
    }
  };
};

// boot a fresh realm with cache.js evaluated. `caches` is omitted for the
// missing-API scenario; `failOpen` makes caches.open reject; `fetchImpl`
// answers the revalidation request; `prefs` seeds storage.local; `alarm`
// seeds the alarm manager. Returns the registered listeners, the created
// alarms and helpers that drive them
const boot = ({caches, failOpen, fetchImpl, prefs = {}, alarm = null} = {}) => {
  const listeners = {
    onAlarm: [],
    onInstalled: [],
    onStartup: []
  };
  const created = [];
  let current = alarm && {...alarm};
  const store = {...prefs};
  const sandbox = {
    console: {
      warn: () => {},
      info: () => {},
      error: console.error
    },
    chrome: {
      alarms: {
        onAlarm: {addListener: fn => listeners.onAlarm.push(fn)},
        get: () => Promise.resolve(current && {...current}),
        create: (name, opts) => {
          created.push({name, periodInMinutes: opts.periodInMinutes});
          current = {name, periodInMinutes: opts.periodInMinutes};
        }
      },
      runtime: {
        onInstalled: {addListener: fn => listeners.onInstalled.push(fn)},
        onStartup: {addListener: fn => listeners.onStartup.push(fn)}
      },
      storage: {
        local: {
          get: defaults => Promise.resolve(Object.assign({}, defaults, store))
        }
      }
    },
    fetch: fetchImpl
  };
  if (caches || failOpen) {
    sandbox.caches = failOpen ? {
      open: () => Promise.reject(Error('caches is broken'))
    } : caches.impl;
  }
  vm.createContext(sandbox);
  // the shared database URL is defined at the script level of
  // worker/worker.js in production
  vm.runInContext(`const GEOIP_DB = ${JSON.stringify(DB)};`, sandbox, {filename: 'worker/worker.js'});
  vm.runInContext(fs.readFileSync(path.join(root, 'cache.js'), 'utf8'), sandbox, {filename: 'cache.js'});
  return {
    listeners,
    created,
    cache: caches && caches.cache,
    fireAlarm: () => Promise.resolve(listeners.onAlarm[0]({name: 'clear-cache'})),
    runInstalled: () => Promise.all(listeners.onInstalled.map(fn => fn())),
    runStartup: () => Promise.all(listeners.onStartup.map(fn => fn()))
  };
};

(async () => {
  // 1. a 304 keeps the cached entry; nothing is re-downloaded or removed
  {
    const caches = makeCaches({
      [DB]: resp(200, {etag: 'W/"old"'})
    });
    const requests = [];
    const {cache, listeners, fireAlarm} = boot({
      caches,
      fetchImpl: (url, opts) => {
        requests.push({url, opts});
        return Promise.resolve(resp(304));
      }
    });
    check('the alarm handler is registered', listeners.onAlarm.length, 1);
    await fireAlarm();
    check('the revalidation is a single request', requests.length, 1);
    check('the request hits the database URL', requests[0].url, DB);
    check('the request revalidates with the stored etag', requests[0].opts.headers['If-None-Match'], 'W/"old"');
    check('the request bypasses the HTTP cache', requests[0].opts.cache, 'no-store');
    check('a 304 stores nothing', cache.ops.puts.length, 0);
    check('a 304 deletes nothing', cache.ops.deletes.length, 0);
    check('the cached entry is kept', cache.entries.has(DB), true);
  }

  // 2. a 200 replaces the entry and keeps the new validators
  {
    const caches = makeCaches({
      [DB]: resp(200, {etag: 'W/"old"'})
    });
    const {cache, fireAlarm} = boot({
      caches,
      fetchImpl: () => Promise.resolve(resp(200, {etag: 'W/"new"'}))
    });
    await fireAlarm();
    check('a 200 replaces the entry', cache.ops.puts.join('|'), DB);
    check('the new etag is readable back', cache.entries.get(DB).headers.get('etag'), 'W/"new"');
    check('a 200 deletes nothing', cache.ops.deletes.length, 0);
  }

  // 3. a first run without a cached entry makes a plain request
  {
    const caches = makeCaches();
    const requests = [];
    const {cache, fireAlarm} = boot({
      caches,
      fetchImpl: (url, opts) => {
        requests.push(opts);
        return Promise.resolve(resp(200, {etag: 'W/"first"'}));
      }
    });
    await fireAlarm();
    check('no validators are sent without a cached entry', requests[0].headers['If-None-Match'], undefined);
    check('the response is stored with its validator', cache.entries.get(DB).headers.get('etag'), 'W/"first"');
  }

  // 4. legacy entries are deleted; the deletions are awaited
  {
    const legacy1 = 'https://example.com/GeoLite2-Country.db';
    const legacy2 = 'https://old.example/db';
    const caches = makeCaches({
      [DB]: resp(200, {etag: 'W/"old"'}),
      [legacy1]: resp(200, {}),
      [legacy2]: resp(200, {})
    });
    const {cache, fireAlarm} = boot({
      caches,
      fetchImpl: () => Promise.resolve(resp(304))
    });
    await fireAlarm();
    check('the legacy entries are deleted', cache.ops.deletes.slice().sort().join('|'), [legacy1, legacy2].sort().join('|'));
    check('the database entry survives the cleanup', cache.entries.has(DB), true);
    // delete() settles on the next tick; a zero count right after the
    // handler settled proves the deletions were awaited
    check('the deletions are awaited', cache.ops.pendingDeletes, 0);
  }

  // 5. a missing Cache API and a rejecting "open" are no-ops
  {
    const requests = [];
    const {fireAlarm} = boot({
      fetchImpl: url => {
        requests.push(url);
        return Promise.resolve(resp(200));
      }
    });
    await fireAlarm();
    check('a missing Cache API is a no-op', requests.length, 0);
  }
  {
    const requests = [];
    const {fireAlarm} = boot({
      failOpen: true,
      fetchImpl: url => {
        requests.push(url);
        return Promise.resolve(resp(200));
      }
    });
    await fireAlarm();
    check('a rejecting "open" is a no-op', requests.length, 0);
  }

  // 6. failures keep the old entry in place
  {
    const caches = makeCaches({
      [DB]: resp(200, {etag: 'W/"old"'})
    });
    const {cache, fireAlarm} = boot({
      caches,
      fetchImpl: () => Promise.reject(Error('offline'))
    });
    await fireAlarm();
    check('a network failure keeps the old entry', cache.entries.has(DB), true);
    check('a network failure stores nothing', cache.ops.puts.length, 0);
  }
  {
    const caches = makeCaches({
      [DB]: resp(200, {etag: 'W/"old"'})
    });
    const {cache, fireAlarm} = boot({
      caches,
      fetchImpl: () => Promise.resolve(resp(500))
    });
    await fireAlarm();
    check('a bad status keeps the old entry', cache.entries.has(DB), true);
    check('a bad status stores nothing', cache.ops.puts.length, 0);
  }

  // 7. the alarm schedule is re-asserted, not reset
  {
    const {created, runInstalled} = boot({
      fetchImpl: () => Promise.resolve(resp(304))
    });
    await runInstalled();
    check('a missing alarm is created on install', created.length, 1);
    check('the alarm name is kept', created[0].name, 'clear-cache');
    check('the default period is a week', created[0].periodInMinutes, 7 * 24 * 60);
  }
  {
    const {created, runInstalled, runStartup} = boot({
      alarm: {name: 'clear-cache', periodInMinutes: 7 * 24 * 60},
      fetchImpl: () => Promise.resolve(resp(304))
    });
    await runInstalled();
    await runStartup();
    check('an up-to-date alarm is left running', created.length, 0);
  }
  {
    const {created, runInstalled, runStartup} = boot({
      alarm: {name: 'clear-cache', periodInMinutes: 7 * 24 * 60},
      prefs: {periodInMinutes: 60},
      fetchImpl: () => Promise.resolve(resp(304))
    });
    await runInstalled();
    await runStartup();
    check('a changed period recreates the alarm once', created.length, 1);
    check('the new period is used', created[0].periodInMinutes, 60);
  }
  {
    const {created, runStartup} = boot({
      fetchImpl: () => Promise.resolve(resp(304))
    });
    await runStartup();
    check('a missing alarm is re-asserted on startup', created.length, 1);
  }

  // give the next-tick delete() stubs a chance to surface unhandled
  // rejections before the verdict
  await new Promise(resolve => setImmediate(resolve));
  check('no unhandled rejections', unhandled.length, 0);

  console.log(`${total - failed}/${total} passed`);
  process.exit(failed || unhandled.length ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
