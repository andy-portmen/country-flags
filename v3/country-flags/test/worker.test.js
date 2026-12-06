// run with: node test/worker.test.js
//
// Guards the tab-record state machine of worker.js against stale error
// state:
//   1. a successful lookup for the recorded IP clears an error of a
//      previous failed lookup, on the top record and on matching frames
//   2. a successful lookup for another IP must not clear the error of the
//      top record (it describes a different address)
//   3. a same-host refresh adopts the URL of the new document and drops a
//      leftover error; the kept record is trusted without a new lookup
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

// a promise-form binding that rejects while worker.js ignores the
// returned thenable must surface here; the fixed exec drains it
const unhandled = [];
process.on('unhandledRejection', e => unhandled.push(e));

// boot a fresh service-worker-like realm: utils.js and countries.js are
// evaluated before worker.js (like importScripts does) with a stubbed
// chrome namespace. `answer(data)` produces the response of every GeoIP
// lookup; the calls themselves are recorded
const boot = () => {
  const session = new Map();
  const localStore = new Map();
  const icons = [];
  const titles = [];
  const performCalls = [];
  let answer = () => ({country: {iso_code: 'US'}});
  // chrome.runtime.sendNativeMessage stub; every call is recorded and its
  // completion callback is queued, so tests decide when (and with which
  // delivery mode) the native layer answers. `returnValue` emulates a
  // promise-form binding.
  const native = {
    calls: [],
    pending: [],
    returnValue: undefined
  };

  const area = store => ({
    get: (query, callback) => {
      const out = {};
      if (typeof query === 'string') {
        if (store.has(query)) {
          out[query] = store.get(query);
        }
      }
      else {
        for (const key of Object.keys(query)) {
          out[key] = store.has(key) ? store.get(key) : query[key];
        }
      }
      const r = Promise.resolve(out);
      if (callback) {
        callback(out);
      }
      return r;
    },
    set: (obj, callback) => {
      Object.entries(obj).forEach(([key, value]) => store.set(key, value));
      if (callback) {
        callback();
      }
      return Promise.resolve();
    },
    remove: (keys, callback) => {
      [].concat(keys).forEach(key => store.delete(key));
      if (callback) {
        callback();
      }
      return Promise.resolve();
    }
  });

  const events = {
    listeners: [],
    addListener(fn) {
      this.listeners.push(fn);
    },
    removeListener(fn) {
      const index = this.listeners.indexOf(fn);
      if (index !== -1) {
        this.listeners.splice(index, 1);
      }
    }
  };

  const sandbox = {
    console: {
      warn: () => {},
      info: () => {},
      error: console.error
    },
    // the display-delay timer fires immediately so that the icon and the
    // title of a record change are observable right after the event
    setTimeout: fn => fn(),
    clearTimeout: () => {},
    navigator: {webdriver: true},
    // worker.js parses the URL of every event; vm contexts ship no URL
    URL,
    // the test IPs are public; isPrivate only needs a non-matching range
    ipaddr: {
      parse: () => ({
        kind: () => 'ipv4',
        range: () => 'unicast'
      })
    },
    chrome: {
      i18n: {getMessage: () => ''},
      action: {
        setBadgeBackgroundColor: () => {},
        setIcon: (o, callback) => {
          icons.push(o);
          if (callback) {
            callback();
          }
        },
        setBadgeText: () => {},
        setTitle: o => titles.push(o)
      },
      runtime: {
        lastError: undefined,
        getPlatformInfo: callback => callback({os: 'linux'}),
        onStartup: {addListener: () => {}},
        onInstalled: {addListener: () => {}},
        sendNativeMessage: (id, msg, callback) => {
          native.calls.push({id, msg});
          native.pending.push(callback);
          return native.returnValue;
        }
      },
      tabs: {onRemoved: {addListener: () => {}}},
      webRequest: {onResponseStarted: events},
      webNavigation: {onCommitted: {addListener: () => {}}},
      storage: {
        session: area(session),
        local: area(localStore),
        onChanged: {addListener: () => {}}
      },
      management: {getSelf: () => {}}
    }
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const name of ['worker/utils.js', 'worker/countries.js', 'worker.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), sandbox, {filename: name});
  }
  sandbox.perform = (data, c) => {
    performCalls.push(data);
    c(answer(data));
  };
  // one setImmediate drains every microtask the event set in motion
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const fire = async d => {
    events.listeners[0](d);
    await settle();
  };
  const record = tabId => session.get('tab-' + tabId);
  // answer the oldest queued native call; `lastError` emulates the
  // callback-form failure delivery
  native.reply = (o, lastError) => {
    sandbox.chrome.runtime.lastError = lastError;
    const callback = native.pending.shift();
    if (callback) {
      callback(o);
    }
    sandbox.chrome.runtime.lastError = undefined;
  };
  return {fire, record, icons, titles, performCalls, local: localStore, native, set answer(o) {
    answer = o;
  }};
};

const MAIN = {
  ip: '1.2.3.4',
  tabId: 1,
  url: 'https://example.com/',
  type: 'main_frame',
  statusLine: '200'
};

(async () => {
  // 1. a failed lookup records the error; a later successful lookup for
  //    the same IP (a frame sharing the top address re-resolves it)
  //    replaces it
  {
    const env = boot();
    env.answer = () => ({error: 'GeoIP database is not available'});
    await env.fire({...MAIN, timeStamp: 1000});
    let tab = env.record(1);
    check('a failed lookup records the error', tab.error, 'GeoIP database is not available');
    check('a failed lookup shows the error icon', env.icons.at(-1).path[16].includes('/error/'), true);

    env.answer = () => ({country: {iso_code: 'US'}});
    await env.fire({
      ip: '1.2.3.4',
      tabId: 1,
      url: 'https://example.com/x.js',
      type: 'sub_frame',
      timeStamp: 2000,
      statusLine: '200'
    });
    tab = env.record(1);
    check('a successful lookup clears the top error', tab.error, undefined);
    check('a successful lookup records the country', tab.country, 'US');
    const frame = Object.values(tab.frames)[0];
    check('a successful lookup clears the frame error', frame.error, undefined);
    check('a successful lookup records the frame country', frame.country, 'US');
    check('a successful lookup shows the flag icon', env.icons.at(-1).path[16].includes('/error/'), false);
  }

  // 2. a successful lookup for another IP must not clear the error of the
  //    top record; that error describes a different address
  {
    const env = boot();
    env.answer = data => data.ip === '1.2.3.4' ? {
      error: 'Cannot resolve this IP'
    } : {country: {iso_code: 'US'}};
    await env.fire({...MAIN, timeStamp: 1000});
    await env.fire({
      ip: '5.6.7.8',
      tabId: 1,
      url: 'https://example.com/b.js',
      type: 'sub_frame',
      timeStamp: 2000,
      statusLine: '200'
    });
    const tab = env.record(1);
    check('the top error survives an unrelated success', tab.error, 'Cannot resolve this IP');
    const frame = Object.values(tab.frames)[0];
    check('the frame of the unrelated IP resolved', frame.country, 'US');
    check('the icon still reports the top error', env.icons.at(-1).path[16].includes('/error/'), true);
  }

  // 3. a same-host refresh keeps the resolved record: it adopts the URL of
  //    the new document, drops a leftover error and starts no new lookup
  {
    const env = boot();
    let mode = 'ok';
    env.answer = () => mode === 'ok' ? {country: {iso_code: 'US'}} : {
      error: 'Cannot resolve this IP'
    };
    await env.fire({...MAIN, timeStamp: 1000});
    // a failed frame lookup stains the record with an error
    mode = 'fail';
    await env.fire({
      ip: '1.2.3.4',
      tabId: 1,
      url: 'https://example.com/a.js',
      type: 'sub_frame',
      timeStamp: 2000,
      statusLine: '200'
    });
    let tab = env.record(1);
    check('the failed frame lookup stains the record', tab.error, 'Cannot resolve this IP');

    const before = env.performCalls.length;
    mode = 'ok';
    await env.fire({...MAIN, url: 'https://example.com/other', timeStamp: 3000, statusLine: '206'});
    tab = env.record(1);
    check('the refresh drops the leftover error', tab.error, undefined);
    check('the refresh adopts the url of the new document', tab.url, 'https://example.com/other');
    check('the refresh keeps the resolved country', tab.country, 'US');
    check('the refresh resets the frames', Object.keys(tab.frames).length, 0);
    check('the refresh starts no new lookup', env.performCalls.length, before);
    check('the refresh shows the flag icon', env.icons.at(-1).path[16].includes('/error/'), false);
  }

  // 4. a custom command must never block the title update: a native
  //    failure (no response, lastError, rejected promise) still updates
  //    the title, and a slow exec of an older navigation cannot overwrite
  //    the title of a newer one
  {
    // 4a. callback-form failure: callback(undefined) + lastError set
    const env = boot();
    env.local.set('custom-command', 'echo [ip]');
    await env.fire({...MAIN, timeStamp: 1000});
    env.native.reply(undefined, {message: 'Native host has exited'});
    check('a failed native exec still updates the title', env.titles.length, 1);
    check('the failed exec reports the error in the title', env.titles[0].title.includes('Native host has exited'), true);

    // 4b. successful exec: the output is appended and the title is set
    const env2 = boot();
    env2.local.set('custom-command', 'echo [ip]');
    await env2.fire({...MAIN, timeStamp: 1000});
    env2.native.reply({stdout: 'CMD-OUTPUT'});
    check('a successful exec updates the title', env2.titles.length, 1);
    check('the exec output is appended to the title', env2.titles[0].title.includes('CMD-OUTPUT'), true);

    // 4c. promise-form failure: no callback, only a rejected thenable;
    //     the rejection must be drained (no unhandled-rejection noise)
    const env3 = boot();
    env3.local.set('custom-command', 'echo [ip]');
    env3.native.returnValue = Promise.reject(new Error('Specified native messaging host not found'));
    await env3.fire({...MAIN, timeStamp: 1000});
    await new Promise(resolve => setImmediate(resolve));
    check('a rejected native promise still updates the title', env3.titles.length, 1);
    check('the rejection is reported in the title', env3.titles[0].title.includes('Specified native messaging host not found'), true);

    // 4d. both delivery modes fire for one call: the title is set once
    const env4 = boot();
    env4.local.set('custom-command', 'echo [ip]');
    env4.native.returnValue = Promise.reject(new Error('Native host has exited'));
    await env4.fire({...MAIN, timeStamp: 1000});
    env4.native.reply(undefined, {message: 'Native host has exited'});
    check('a double native failure sets the title once', env4.titles.length, 1);

    // 4e. a slow exec of an older navigation must not overwrite the title
    //     of a newer navigation
    const env5 = boot();
    env5.local.set('custom-command', 'echo [ip]');
    await env5.fire({
      ip: '1.2.3.4',
      tabId: 1,
      url: 'https://a.com/',
      type: 'main_frame',
      timeStamp: 1000,
      statusLine: '200'
    });
    // the exec of the first navigation is still pending; the custom
    // command is disabled and a newer navigation updates the title
    // directly
    env5.local.delete('custom-command');
    await env5.fire({
      ip: '5.6.7.8',
      tabId: 1,
      url: 'https://b.com/',
      type: 'main_frame',
      timeStamp: 2000,
      statusLine: '200'
    });
    check('the newer navigation owns the title', env5.titles.length, 1);
    check('the newer title shows the new host', env5.titles[0].title.includes('b.com'), true);
    // the stale exec answers now; its title must be dropped
    env5.native.reply({stdout: 'OLD-OUTPUT'});
    check('the stale exec does not overwrite the title', env5.titles.length, 1);
    check('the stale exec output is not applied', env5.titles[0].title.includes('OLD-OUTPUT'), false);
  }

  console.log(`${total - failed}/${total} passed`);
  check('no unhandled rejection is produced anywhere', unhandled.length, 0);
  process.exit(failed ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
