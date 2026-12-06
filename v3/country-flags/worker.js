/* global importScripts, utils  */

if (typeof importScripts !== 'undefined') {
  importScripts('worker/utils.js');
  importScripts('worker/require.js', 'worker/vendor/jgeoip.js', 'worker/worker.js');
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

chrome.tabs.onRemoved.addListener(tabId => chrome.storage.session.remove('tab-' + tabId));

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

const exec = (cmd, env, callback) => chrome.runtime.sendNativeMessage ? chrome.runtime.sendNativeMessage('com.add0n.node', {
  permissions: ['child_process'],
  args: [cmd, JSON.stringify(env)],
  script: `
    const {exec} = require('child_process');
    exec(args[0], {env: Object.assign({}, process.env, JSON.parse(args[1]))}, (err, stdout, stderr) => {
      push({err, stdout, stderr});
      done();
    });
  `
}, callback) : callback({
  stderr: '"Native Messaging" is not accessible. Make sure the permission is enabled from the options page and use it after a restart.'
});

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

const update = (tabId, reason, tab) => {
  // console.log('update', tabId, reason, tab?.ip);
  if (tab) {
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
    else if (country === 'chrome') {
      path = {
        16: '/data/icons/chrome/16.png',
        32: '/data/icons/chrome/32.png',
        48: '/data/icons/chrome/48.png'
      };
      title += utils.translate('bgMSG1');
      title += '\nHost: ' + tab.hostname;
    }
    else {
      path = {
        16: '/data/icons/flags/16/' + country + '.png',
        32: '/data/icons/flags/32/' + country + '.png',
        48: '/data/icons/flags/48/' + country + '.png'
      };
      title += utils.translate('bgCountry') + ': ' + utils.translate('country_' + country);
      title += '\n' + utils.translate('bgHost') + ': ' + tab.hostname;
    }
    title += '\n' + utils.translate('bgIP') + ': ' + (tab.ip || 'N/A');
    title += '\n' + utils.translate('bgStatusLine') + ': ' + (tab.statusLine || 'N/A');

    title += '\n\n' + utils.translate('bgResolveMethod') + ': ' + reason;

    const connecteds = Object.keys(tab.frames || {});
    if (connecteds.length) {
      title += `\n\n${utils.translate('bgFrames')}:\n`;
      connecteds.forEach((ip, i) => {
        title += tab.frames[ip].country + ' -> ' + tab.frames[ip].hostname + ` (${ip})` + (i !== connecteds.length - 1 ? '\n' : '');
      });
    }
    //
    chrome.storage.local.get({
      'display-delay': 0.2,
      'custom-command': '',
      'show-from-cache': false
    }, prefs => setTimeout(() => {
      chrome.action.setIcon({tabId, path}, () => chrome.runtime.lastError);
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
          exec(cmd, env, o => {
            if (o) {
              if (o.stdout || o.stderr) {
                title += '\n\n' + (o.stdout || o.stderr).trim();
              }
              else if (o.err) {
                title += '\n\n' + JSON.stringify(o.err, undefined, '  ').trim();
              }
              chrome.action.setTitle({title, tabId});
            }
          });
        });
      }
      else {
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

  self.perform({tabId, ip}, async data => {
    const {error, ip} = data;
    const dc = data.country || data.registered_country;
    const country = (dc ? dc.iso_code : (data.continent ? data.continent.code : ''));

    const top = tab.ip === ip;
    const frames = tab.frames;
    if (error && top) {
      tab.error = error;
      await pp.set(tabId, tab);
    }
    else if (error && frames && frames[ip]) {
      frames[ip].error = error;
      await pp.set(tabId, tab);
    }
    if (country) {
      if (top) {
        tab.country = country;
        await pp.set(tabId, tab);
      }
      if (frames && frames[ip]) {
        frames[ip].country = country;
        await pp.set(tabId, tab);
      }
    }

    update(tabId, reason || 'IP', tab);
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

  let tab = await pp.get(tabId);
  // normalize legacy entries that do not have a frames object
  if (tab) {
    tab.frames = tab.frames || {};
  }

  const set = async (obj, doUpdate = false, doResolve) => {
    if (type === 'sub_frame') {
      const fip = obj.ip || ip;
      if (!tab || tab.frames[fip]) {
        return;
      }
      tab.frames[fip] = {
        hostname
      };
      if (obj.country) {
        tab.frames[fip].country = obj.country;
      }
    }
    else {
      Object.assign(tab, obj);
    }
    await pp.set(tabId, tab);
    if (doUpdate) {
      // already know the IP address
      update(tabId, 'database', tab);
    }
    if (doResolve) {
      resolve(tabId, obj.ip || ip, tab, d.reason);
    }
  };

  if (tab) {
    // only refresh the top-level document; a same-IP sub_frame request
    // must not wipe already recorded frames
    if (type === 'main_frame' && url && url.includes(tab.hostname) && tab.country && ip === tab.ip) {
      tab.frames = {};
      tab.timeStamp = timeStamp;
      tab.statusLine = statusLine;

      return set(tab, true, false);
    }
  }

  if (type === 'main_frame') {
    tab = {
      hostname,
      url,
      ip,
      frames: {},
      timeStamp,
      statusLine
    };
    await pp.set(tabId, tab);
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
  const {origin, hostname} = new URL(href);

  if (utils.isPrivate(hostname)) {
    return resolve({
      ip: hostname,
      url: href
    });
  }

  const controller = new AbortController();
  const signal = controller.signal;
  const done = (d, e) => {
    controller.abort();
    clearTimeout(id);
    chrome.webRequest.onResponseStarted.removeListener(init);
    if (e) {
      reject(e);
    }
    else {
      resolve(d);
    }
  };
  const init = d => done(d);
  const id = setTimeout(() => done(null, Error('timeout')), 5000);
  chrome.webRequest.onResponseStarted.addListener(init, {
    urls: [origin + '/*'],
    types: ['xmlhttprequest']
  }, []);

  fetch(href, {
    cache: 'no-cache',
    // https://github.com/andy-portmen/country-flags/issues/79#issuecomment-1186255111
    credentials: 'omit',
    redirect: 'manual',
    signal
  }).then(r => r.text()).catch(e => done(null, e));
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

  const tab = await pp.get(tabId);

  // already resolved with webRequest
  if (tab) {
    if (d.timeStamp - tab.timeStamp < 500) {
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
    const stored = await pp.get(tabId) || {};
    const tab = {
      ...stored,
      url,
      hostname: new URL(url).hostname,
      error: e.message,
      frames: stored.frames || {}
    };

    await pp.set(tabId, tab);
    update(tabId, 'xDNS:navigation:rejected', tab);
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
