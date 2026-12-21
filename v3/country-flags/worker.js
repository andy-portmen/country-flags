/* global importScripts, utils, countries  */

if (typeof importScripts !== 'undefined') {
  importScripts('worker/vendor/ipaddr.js', 'worker/utils.js', 'worker/countries.js');
  importScripts('worker/mmdb.js', 'worker/worker.js');
  importScripts('existing.js');
  importScripts('services.js', 'context.js');
  importScripts('cache.js');
}

{
  const once = () => {
    if (once.done) {
      return;
    }
    once.done = true;
    chrome.action.setBadgeBackgroundColor({
      color: '#666'
    });
  };
  chrome.runtime.onStartup.addListener(once);
  chrome.runtime.onInstalled.addListener(once);
}

chrome.tabs.onRemoved.addListener(tabId => {
  // queued mutations of the closed tab are no longer relevant
  chains.delete(tabId);
  // a pending exec or timer of the closed tab must not touch the title
  titleTokens.delete(tabId);
  chrome.storage.session.remove('tab-' + tabId);
});

// basic validators; page-provided values must never be trusted when
// building shell commands or native host scripts
const isIP = ip => typeof ip === 'string' && (
  (/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split('.').every(p => Number(p) <= 255)) ||
  (/^[0-9a-f:.]{2,45}$/i.test(ip) && ip.includes(':'))
);

const isHostname = hostname => typeof hostname === 'string' && hostname.length <= 253 && (
  /^[a-z0-9._-]+$/i.test(hostname) || /^\[[0-9a-f:.]+\]$/i.test(hostname)
);

const PLACEHOLDERS = {
  ip: 'IP',
  host: 'HOST',
  url: 'URL'
};
const envRef = (name, isWin) => isWin ? '"%FLAG_' + name + '%"' : '${FLAG_' + name + '}';
// The custom command receives the resolved values through the environment
// (FLAG_IP, FLAG_HOST, FLAG_URL) instead of having the values spliced into
// the command string; page-provided URLs and hostnames can no longer inject
// shell syntax. Placeholders that the user already quoted ("[ip]", '[ip]')
// are unwrapped first so that no extra quote layer is added.
const translate = (cmd, isWin) => cmd
  .replace(/["']\[(ip|host|url)\]['"]/g, (m, k) => envRef(PLACEHOLDERS[k], isWin))
  .replace(/\[(ip|host|url)\]/g, (m, k) => envRef(PLACEHOLDERS[k], isWin));

const platform = new Promise(resolve => chrome.runtime.getPlatformInfo(resolve))
  .catch(() => ({os: 'linux'}));

// The completion callback runs exactly once, no matter how the native
// layer reports its failure. A missing or crashed host delivers either
// callback(undefined) with chrome.runtime.lastError set or a rejected
// promise; both are normalized into a response object so that the title
// of the tab is always updated. A thenable returned beside the callback
// is drained as well: its rejection is normalized and its resolution
// feeds done() so that a binding that settles the promise without ever
// invoking the callback still updates the title.
const exec = (cmd, env, callback) => {
  if (!chrome.runtime.sendNativeMessage) {
    return callback({
      stderr: '"Native Messaging" is not accessible. Make sure the permission is enabled from the options page and use it after a restart.'
    });
  }
  let once = false;
  const done = o => {
    if (!once) {
      once = true;
      callback(o || {
        err: 'No response from the native client'
      });
    }
  };
  const r = chrome.runtime.sendNativeMessage('com.add0n.node', {
    permissions: ['child_process'],
    args: [cmd, JSON.stringify(env)],
    script: `
      const {exec} = require('child_process');
      exec(args[0], {env: Object.assign({}, process.env, JSON.parse(args[1]))}, (err, stdout, stderr) => {
        push({err, stdout, stderr});
        done();
      });
    `
  }, o => {
    const e = chrome.runtime.lastError;
    if (e) {
      console.warn('exec', e.message);
    }
    // read lastError to silence the "unchecked lastError" warning and
    // normalize the failure into a response the consumer can display
    done(o || (e ? {
      err: e.message
    } : undefined));
  });
  // a binding that returns a promise in addition to invoking the
  // callback must not leave either channel unobserved: the rejection is
  // normalized like a failed callback and the resolution feeds the same
  // response into done() in case the callback is never invoked (the
  // once-guard turns the double delivery into a no-op)
  if (r && typeof r.catch === 'function') {
    r.then(o => done(o), e => done({
      stderr: e.message || String(e)
    }));
  }
};

const dns = async host => {
  if (!chrome.runtime.sendNativeMessage) {
    throw Error('NO_NATIVE_PERMISSION');
  }
  if (!isHostname(host)) {
    throw Error('NOT_A_VALID_HOSTNAME');
  }
  const r = await chrome.runtime.sendNativeMessage('com.add0n.node', {
    permissions: ['dns'],
    args: [host],
    script: `
      const dns = require('dns');

      dns.lookup(args[0], (err, address, family) => {
        push({err, address, family});
        done();
      });
    `
  });
  if ('address' in r) {
    return r;
  }
  console.warn('dns', r);
  throw Error('NO_ADDRESS_IN_RESPONSE');
};

const pp = {
  get: tabId => new Promise(resolve => chrome.storage.session.get('tab-' + tabId, p => {
    resolve(p['tab-' + tabId]);
  })),
  set: (tabId, o) => new Promise(resolve => chrome.storage.session.set({
    ['tab-' + tabId]: o
  }, resolve))
};

// Every tab-state write goes through `mutate`: storage.session holds one
// whole record per tab, so a read-modify-write from a stale snapshot would
// silently revert newer navigation or frame state. Mutations of one tab are
// serialized and the record is re-read immediately before each write. `fn`
// receives the fresh record (possibly undefined) and returns the next state,
// or nothing to decline the write. `fn` must stay synchronous and must not
// call `mutate` itself. Reads that must not observe a stale record (a
// generation that guards a later write, a dedup check) are chained the same
// way; their `fn` only observes and declines the write.
const chains = new Map();
const mutate = (tabId, fn) => {
  const run = async () => {
    const tab = await pp.get(tabId);
    const next = fn(tab);
    if (next === undefined) {
      return;
    }
    await pp.set(tabId, next);
    return next;
  };
  const p = (chains.get(tabId) || Promise.resolve()).catch(() => {}).then(run);
  chains.set(tabId, p);
  return p;
};
// like `mutate`, but declines when the record moved to another navigation
// generation while an async lookup (native DNS, GeoIP database) was running
const mutateIfCurrent = (tabId, gen, fn) => mutate(tabId, tab => {
  if (((tab && tab.gen) || 0) !== gen) {
    return;
  }
  return fn(tab);
});

// every `update()` call stamps its tab with a monotonic token; the
// newest token owns the action title, so a slow answer of an older call
// (the display-delay timer, a pending native exec) must never overwrite
// the title of a newer navigation
const titleTokens = new Map();

const update = (tabId, reason, tab) => {
  // console.log('update', tabId, reason, tab?.ip);
  if (tab) {
    // this call becomes the owner of the action title; any pending timer
    // or native exec of an older call is invalidated from here on
    const token = (titleTokens.get(tabId) || 0) + 1;
    titleTokens.set(tabId, token);
    const isCurrent = () => titleTokens.get(tabId) === token;
    const country = tab.country;
    let path;
    let title = 'Country Flags & IP Whois\n\n';

    if (tab.error || !country) {
      path = {
        16: '/data/icons/error/16.png',
        32: '/data/icons/error/32.png',
        48: '/data/icons/error/48.png'
      };
      title += tab.error
        ? `${utils.translate('bgErr')}${tab.error}`
        : utils.translate('bgErr1');
    }
    else if (country === 'private') {
      path = {
        16: '/data/icons/private/16.png',
        32: '/data/icons/private/32.png',
        48: '/data/icons/private/48.png'
      };
      title += utils.translate('bgMSG1');
      title += '\nHost: ' + tab.hostname;
    }
    else {
      const code = countries.normalize(country);
      path = {
        16: countries.flagPath(code, 16),
        32: countries.flagPath(code, 32),
        48: countries.flagPath(code, 48)
      };
      title += utils.translate('bgCountry') + ': ' + countries.name(code);
      title += '\n' + utils.translate('bgHost') + ': ' + tab.hostname;
    }
    title += '\n' + utils.translate('bgIP') + ': ' + (tab.ip || 'N/A');
    title += '\n' + utils.translate('bgStatusLine') + ': ' + (tab.statusLine || 'N/A');

    title += '\n\n' + utils.translate('bgResolveMethod') + ': ' + reason;

    const connecteds = Object.entries(tab.frames || {});
    if (connecteds.length) {
      title += `\n\n${utils.translate('bgFrames')}:\n`;
      connecteds.forEach(([key, frame], i) => {
        title += (frame.country || 'N/A') + ' -> ' + frame.hostname + ` (${frame.ip || key})` + (i !== connecteds.length - 1 ? '\n' : '');
      });
    }
    //
    chrome.storage.local.get({
      'display-delay': 0.2,
      'custom-command': '',
      'show-from-cache': false
    }, prefs => setTimeout(() => {
      // a newer update() call took over; do not touch the icon or title
      if (!isCurrent()) {
        return;
      }
      // a failed setIcon (missing asset, dead tab) must not be swallowed:
      // the previous site's flag would silently stay on display
      chrome.action.setIcon({tabId, path}, () => chrome.runtime.lastError &&
        console.warn('setIcon', chrome.runtime.lastError.message));
      if (
        prefs['show-from-cache'] &&
        reason && reason.startsWith('xDNS') && reason.endsWith('resolved')
      ) {
        chrome.action.setBadgeText({tabId, text: 'c'});
        title += '\n' + utils.translate('bgFromCache');
      }

      chrome.runtime.lastError;
      if (prefs['custom-command']) {
        // values are passed through the command's environment; only
        // validated inputs are forwarded, everything else is emptied out
        const env = {
          FLAG_IP: isIP(tab.ip) ? tab.ip : '',
          FLAG_HOST: isHostname(tab.hostname) ? tab.hostname : '',
          FLAG_URL: tab.url || ''
        };
        platform.then(({os}) => {
          const isWin = os === 'win';
          // POSIX sh: empty IFS and disabled globbing make the unquoted
          // expansions immune to word splitting and pattern expansion
          const cmd = (isWin ? '' : 'IFS=; set -f; ') + translate(prefs['custom-command'], isWin);
          // `exec` always delivers a response (native failures are
          // normalized), so the title is updated even when the custom
          // command could not run; a stale answer is dropped instead of
          // overwriting the title of a newer navigation
          exec(cmd, env, o => {
            if (o.stdout || o.stderr) {
              title += '\n\n' + (o.stdout || o.stderr).trim();
            }
            else if (o.err) {
              title += '\n\n' + (typeof o.err === 'string' ? o.err : JSON.stringify(o.err, undefined, '  ').trim());
            }
            if (isCurrent()) {
              chrome.action.setTitle({title, tabId});
            }
          });
        });
      }
      else if (isCurrent()) {
        chrome.action.setTitle({title, tabId});
      }
      chrome.runtime.lastError;
    }, prefs['display-delay'] * 1000));
  }
};

const resolve = (tabId, ip, tab, reason) => {
  if (!tab) {
    return;
  }
  ip = ip || tab.ip;
  // the generation this lookup belongs to. The GeoIP answer can be delayed
  // (it is queued while the database initializes) and must never be applied
  // to a record that navigated away in the meantime
  const gen = tab.gen || 0;

  self.perform({tabId, ip}, async data => {
    const {error} = data;
    const dc = data.country || data.registered_country;
    // continent-only answers are prefixed to keep them distinguishable from
    // real countries sharing the same letters (AS = American Samoa vs Asia);
    // countries.normalize() understands the prefix at display time
    const country = (dc ? dc.iso_code : (data.continent ? 'cont-' + data.continent.code : ''));

    // one single re-read/merge/write per lookup; `top` is re-evaluated on
    // the fresh record so that a frame sharing the top document's IP
    // updates both entries with a single write
    const next = await mutateIfCurrent(tabId, gen, t => {
      if (!t) {
        return;
      }
      const top = t.ip === ip;
      // entries are keyed by the ip + hostname pair, so several frames can
      // share one IP; all of them receive the answer of this lookup
      const matches = Object.entries(t.frames || {})
        .filter(([key, frame]) => (frame.ip || key) === ip)
        .map(([, frame]) => frame);
      if (error) {
        if (top) {
          t.error = error;
        }
        matches.forEach(frame => {
          frame.error = error;
        });
      }
      if (country) {
        // a successful answer supersedes a previous failure of the same
        // lookup; the stale error must not keep the error icon on display
        if (top) {
          t.country = country;
          delete t.error;
        }
        matches.forEach(frame => {
          frame.country = country;
          delete frame.error;
        });
      }
      return t;
    });

    if (next) {
      update(tabId, reason || 'IP', next);
    }
  });
};

const onResponseStarted = async d => {
  const {ip, tabId, url, type, timeStamp, statusLine} = d;

  if (!ip) {
    return;
  }

  // compute hostname before `set` is defined/called to avoid TDZ access
  let hostname = '';
  try {
    hostname = (new URL(url)).hostname;
  }
  catch (e) {
    console.warn('Cannot parse url', url, e);
    return;
  }

  // the generation this event belongs to; writes issued from async
  // continuations (native DNS, GeoIP lookup) are dropped once a newer
  // navigation increments it
  let gen = 0;

  const set = async (obj, doUpdate = false, doResolve) => {
    const next = await mutateIfCurrent(tabId, gen, t => {
      if (type === 'sub_frame') {
        // no top-level record yet; a frame cannot be recorded without one
        if (!t) {
          return;
        }
        t.frames = t.frames || {};
        const fip = obj.ip || ip;
        // entries are keyed by the ip + hostname pair so that distinct
        // frames behind one shared IP (e.g. two hosts on the same CDN edge)
        // do not collapse into each other
        const key = fip + ' ' + hostname;
        // a frame whose private IP got resolved to a public one through
        // native DNS re-keys its existing entry instead of appending a
        // second one
        const moved = obj.ip && obj.ip !== ip && Object.entries(t.frames)
          .find(([, frame]) => frame.hostname === hostname && frame.ip === ip);
        if (moved) {
          const [oldKey, frame] = moved;
          delete t.frames[oldKey];
          frame.ip = fip;
          if (obj.country) {
            frame.country = obj.country;
          }
          t.frames[key] = frame;
          return t;
        }
        if (t.frames[key]) {
          return;
        }
        t.frames[key] = {
          ip: fip,
          hostname
        };
        if (obj.country) {
          t.frames[key].country = obj.country;
        }
      }
      else {
        // the record is gone (e.g. the tab got closed); do not resurrect it
        if (!t) {
          return;
        }
        Object.assign(t, obj);
      }
      return t;
    });

    if (next) {
      if (doUpdate) {
        // already know the IP address
        update(tabId, 'database', next);
      }
      if (doResolve) {
        resolve(tabId, obj.ip || ip, next, d.reason);
      }
    }
  };

  if (type === 'main_frame') {
    let refreshed = false;
    const next = await mutate(tabId, t => {
      // a newer event already replaced the record; this older one must not
      // overwrite it
      if (t && (t.timeStamp || 0) > timeStamp) {
        return;
      }
      // refresh of an already resolved same-host document; the record is
      // kept and only the frames and the timestamps are refreshed
      if (t && url && url.includes(t.hostname) && t.country && ip === t.ip) {
        refreshed = true;
        t.frames = {};
        t.timeStamp = timeStamp;
        t.statusLine = statusLine;
        // the kept record is trusted as-is: adopt the URL of the new
        // document and drop a leftover error of a previous failed lookup
        // (no new lookup runs for a refreshed record)
        t.url = url;
        delete t.error;
        t.gen = (t.gen || 0) + 1;
        return t;
      }
      return {
        hostname,
        url,
        ip,
        frames: {},
        timeStamp,
        statusLine,
        gen: ((t && t.gen) || 0) + 1
      };
    });

    if (!next) {
      return;
    }
    gen = next.gen;

    if (refreshed) {
      update(tabId, 'database', next);
      return;
    }
  }
  else {
    // a sub_frame attaches to whatever record exists right now; its
    // generation is remembered so that a newer navigation drops this frame.
    // The read is chained like any write: a plain snapshot can predate the
    // uncommitted write of a navigation dispatched moments earlier and would
    // then drop the frame of the new page together with its resolution
    await mutate(tabId, t => {
      gen = t ? (t.gen || 0) : 0;
    });
  }

  if (utils.isPrivate(ip)) {
    set({country: 'private'}, true);
    chrome.storage.local.get({
      'dns': false
    }).then(prefs => {
      if (prefs.dns) {
        dns(hostname).then(resp => {
          if (utils.isPrivate(resp.address)) {
            set({country: 'private'}, true);
          }
          else {
            set({ip: resp.address}, false, true);
          }
        }).catch(e => set({country: 'private'}, true));
      }
    });
  }
  else {
    set({ip}, false, true);
  }
};

const observe = () => chrome.storage.local.get({
  'observer-types': ['main_frame']
}, prefs => {
  // addListener is additive, so drop previous registrations of this callback
  // before applying the new filter; removeListener is a no-op when none exists
  chrome.webRequest.onResponseStarted.removeListener(onResponseStarted);
  chrome.webRequest.onResponseStarted.addListener(onResponseStarted, {
    urls: ['*://*/*'],
    types: prefs['observer-types']
  });
});
observe();
chrome.storage.onChanged.addListener(ps => {
  if (ps['observer-types']) {
    observe();
  }
});

// use in case ip is not resolved by top_frame request
const xDNS = href => new Promise((resolve, reject) => {
  const {origin, hostname, port} = new URL(href);

  if (utils.isPrivate(hostname)) {
    return resolve({
      ip: hostname,
      url: href,
      statusLine: 'N/A'
    });
  }

  // the probe only triggers the DNS resolution; the answer itself comes
  // from the webRequest event of this very request. Use HEAD on the origin
  // root so the sensitive tab URL is never re-requested and no body gets
  // transferred
  const probeUrl = origin + '/';

  const controller = new AbortController();
  const signal = controller.signal;
  let settled = false;
  const done = (d, e) => {
    if (settled) {
      return;
    }
    settled = true;
    controller.abort();
    clearTimeout(id);
    chrome.webRequest.onResponseStarted.removeListener(init);
    if (e) {
      reject(e);
    }
    else {
      // report the tab URL; the probe request URL (the origin root) must
      // not overwrite the top-document record
      resolve({
        ip: d.ip,
        url: href,
        statusLine: d.statusLine
      });
    }
  };
  const init = d => {
    // a socket-less response (disk cache, a service worker, ...) reports
    // no ip; settling on it would resolve "successfully" and then silently
    // no-op inside onResponseStarted, leaving the tab with neither an IP
    // nor an error state. Such an event is ignored instead, the listener
    // stays registered and the 5s timeout remains the backstop that turns
    // an IP-less probe into the regular rejected path
    if (!d.ip) {
      return;
    }
    // the filter below matches the host on any scheme and port; only the
    // response of this probe's host and port is accepted
    let u;
    try {
      u = new URL(d.url);
    }
    catch (e) {
      return;
    }
    if (u.hostname === hostname && u.port === port) {
      done(d);
    }
  };
  const id = setTimeout(() => done(null, Error('timeout')), 5000);
  // the filter carries neither the scheme nor the port: Firefox match
  // patterns do not support ports ("host:8080" never matches any URL), and
  // the default MV3 CSP of Firefox (upgrade-insecure-requests) turns the
  // http:// probe into an https:// request
  chrome.webRequest.onResponseStarted.addListener(init, {
    urls: ['*://' + hostname + '/'],
    types: ['xmlhttprequest']
  }, []);

  fetch(probeUrl, {
    method: 'HEAD',
    cache: 'no-cache',
    // https://github.com/andy-portmen/country-flags/issues/79#issuecomment-1186255111
    credentials: 'omit',
    redirect: 'manual',
    signal
  }).catch(e => done(null, e));
});
// For worker-based websites; https://twitter.com/
chrome.webNavigation.onCommitted.addListener(async d => {
  const {url, tabId, frameId} = d;

  if (frameId !== 0) {
    return;
  }
  if (url.startsWith('http') === false) {
    return;
  }

  // the record as of this event's turn in the mutation chain; the read is
  // chained like any write, so a write of a navigation dispatched moments
  // earlier is observed here. A stale snapshot would defeat the dedup below
  // and the fallback would redundantly re-resolve (and replace) the very
  // navigation that webRequest is already handling
  let snapshot;
  await mutate(tabId, t => {
    snapshot = t;
  });
  // the generation this fallback belongs to; it is compared right before the
  // error write below since the xDNS attempt can take up to 5 seconds
  const gen = snapshot ? (snapshot.gen || 0) : 0;

  // already resolved with webRequest
  if (snapshot) {
    if (d.timeStamp - snapshot.timeStamp < 500) {
      return;
    }
  }

  // First try the native method
  try {
    const prefs = await chrome.storage.local.get({
      'dns': false
    });
    if (prefs.dns === false) {
      throw Error('NATIVE_DISABLED');
    }
    const {hostname} = new URL(url);
    const r = await dns(hostname);
    if ('address' in r) {
      return onResponseStarted({
        reason: 'dns:navigation:resolved',
        ip: r.address,
        tabId,
        url,
        type: 'main_frame',
        timeStamp: Date.now(),
        statusLine: 'N/A'
      });
    }
  }
  catch (e) {
    console.warn('Cannot resolve using dns', url, e);
  }

  // Try xDNS method
  try {
    const d = await xDNS(url);
    return onResponseStarted({
      reason: 'xDNS:navigation:resolved',
      ip: d.ip,
      tabId,
      url: d.url,
      type: 'main_frame',
      timeStamp: Date.now(),
      statusLine: d.statusLine
    });
  }
  catch (e) {
    // a newer navigation that changed the record while xDNS was running
    // must not receive this error
    const next = await mutateIfCurrent(tabId, gen, t => ({
      ...(t || {}),
      frames: (t && t.frames) || {},
      url,
      hostname: new URL(url).hostname,
      error: e.message
    }));

    if (next) {
      update(tabId, 'xDNS:navigation:rejected', next);
    }
    console.warn('Cannot resolve using xDNS', url, e);
  }
});

/* FAQs & Feedback */
{
  const {management, runtime: {onInstalled, setUninstallURL, getManifest}, storage, tabs} = chrome;
  if (navigator.webdriver !== true) {
    const {homepage_url: page, name, version} = getManifest();
    onInstalled.addListener(({reason, previousVersion}) => {
      management.getSelf(({installType}) => installType === 'normal' && storage.local.get({
        'faqs': true,
        'last-update': 0
      }, prefs => {
        if (reason === 'install' || (prefs.faqs && reason === 'update')) {
          const doUpdate = (Date.now() - prefs['last-update']) / 1000 / 60 / 60 / 24 > 45;
          if (doUpdate && previousVersion !== version) {
            tabs.query({active: true, lastFocusedWindow: true}, tbs => tabs.create({
              url: page + '?version=' + version + (previousVersion ? '&p=' + previousVersion : '') + '&type=' + reason,
              active: reason === 'install',
              ...(tbs && tbs.length && {index: tbs[0].index + 1})
            }));
            storage.local.set({'last-update': Date.now()});
          }
        }
      }));
    });
    setUninstallURL(page + '?rd=feedback&name=' + encodeURIComponent(name) + '&version=' + version);
  }
}
