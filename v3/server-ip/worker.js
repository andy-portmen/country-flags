/* global toPatterns, hostMatch*/

if (typeof importScripts !== 'undefined') {
  self.importScripts('worker/require.js', 'worker/vendor/jgeoip.js', 'worker/worker.js');
  self.importScripts('cache.js', 'filter.js');
}

{
  const offscreenCanvas = new OffscreenCanvas(10, 10); // Width and height can be arbitrary
  const context = offscreenCanvas.getContext('2d');
  context.font = '13px arial, sans-serif'; // must be equal to the iframe used for displaying ip address
  self.fsize = text => {
    return context.measureText(text).width;
  };
}

// use in case ip is not resolved by top_frame request
const xDNS = href => new Promise((resolve, reject) => {
  const {origin} = new URL(href);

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
  const init = d => {
    // only accept requests issued by this extension itself (they carry no
    // tab id); an XHR from any page always carries that page's tab id, so
    // requests from other tabs must not resolve this promise
    if (d.tabId === -1) {
      done(d);
    }
  };
  const id = setTimeout(() => done(null, Error('timeout')), 5000);
  chrome.webRequest.onResponseStarted.addListener(init, {
    urls: [origin + '/*'],
    types: ['xmlhttprequest']
  }, []);

  fetch(href, {
    cache: 'no-cache',
    signal
  }).then(r => r.text()).catch(e => done(null, e));
});

const cache = {};
chrome.tabs.onRemoved.addListener(tabId => delete cache[tabId]);

// the whitelist only restricts once it has at least one pattern; the blacklist
// always excludes and wins when a host matches both lists
const isAllowed = (whitelist, blacklist, url) => {
  let hostname = '';
  try {
    hostname = (new URL(url)).hostname.toLowerCase();
  }
  catch (e) {}

  if (toPatterns(blacklist).some(pattern => hostMatch(pattern, hostname))) {
    return false;
  }
  const patterns = toPatterns(whitelist);
  return patterns.length === 0 || patterns.some(pattern => hostMatch(pattern, hostname));
};

// URLs equal ignoring the fragment (webRequest URLs carry no fragment while
// tab URLs may)
const stripHash = u => {
  try {
    const {origin, pathname, search} = new URL(u);
    return origin + pathname + search;
  }
  catch (e) {
    return u;
  }
};

const resolve = (data, url, tabId) => {
  // a slow resolution must not leak into the next document of this tab;
  // revalidate the tab's current URL before touching anything
  chrome.tabs.get(tabId, tab => {
    if (chrome.runtime.lastError || !tab) {
      return; // the tab is gone
    }
    // pendingUrl covers the response-started → commit window so a resolve
    // for a document that is still loading is not dropped
    const current = tab.pendingUrl || tab.url;
    if (!current || stripHash(current) !== stripHash(url)) {
      return; // stale resolve: the tab has moved on
    }
    const expected = stripHash(current);
    const {error} = data;
    let {ip} = data;
    const dc = data.country || data.registered_country;
    // no flag for continent-only lookups: there is no per-continent flag
    // image (e.g. OC for Oceania) in the flag bundle, and an empty flag
    // makes ip.html show the error icon instead of a broken image
    const flag = dc ? dc.iso_code : '';
    chrome.storage.local.get({
      'padding': 73, // 5 + 16 + 5 + [ip] + 5 + 16 + 5 + 16 + 5
      'uppercase': true,
      'bottom': 20,
      'left': 30,
      'whitelist': '',
      'blacklist': ''
    }, prefs => {
      if (!isAllowed(prefs.whitelist, prefs.blacklist, current)) {
        // use the toolbar tooltip to explain why nothing is displayed on this site
        let hostname = '';
        try {
          hostname = (new URL(current)).hostname.toLowerCase();
        }
        catch (e) {}
        const blocked = toPatterns(prefs.blacklist).some(pattern => hostMatch(pattern, hostname));
        chrome.action.setTitle({
          tabId,
          title: blocked ? 'Server IP is disabled on this site (blacklist match)' :
            'Server IP only displays on whitelisted sites and this site is not in the list'
        });
        return;
      }
      if (!ip) {
        chrome.action.setTitle({tabId, title: 'Server IP: no IP address detected for this site'});
        return;
      }
      chrome.action.setTitle({tabId, title: 'Server IP'});
      if (prefs['uppercase']) {
        ip = ip.toUpperCase();
      }
      const args = new URLSearchParams();
      args.set('ip', ip);
      args.set('flag', flag);
      args.set('url', current);
      args.set('error', error);
      const dest = chrome.runtime.getURL('/data/ip/ip.html?' + args.toString());

      chrome.scripting.executeScript({
        injectImmediately: true,
        target: {
          tabId
        },
        func: (expected, x, y, width, dest, isFF) => {
          // final revalidation inside the page: a navigation may have
          // committed between the worker-side check and this injection
          const e = new URL(expected);
          if (location.origin + location.pathname + location.search !==
            e.origin + e.pathname + e.search) {
            return;
          }
          // synchronous single-injection marker; document.querySelector would
          // miss nodes that are only appended on DOMContentLoaded
          if (window.__serverIpInjected) {
            return;
          }
          window.__serverIpInjected = true;
          const span = document.createElement('span');
          span.classList.add('server-ip');
          span.title = 'Drag the flag and move to change the position';
          const iframe = document.createElement('iframe');
          iframe.setAttribute('src', dest);
          iframe.classList.add('server-ip');
          iframe.style.bottom = y + 'px';
          iframe.style.left = x + 'px';
          iframe.style.width = width + 'px';
          if (isFF) {
            span.style.left = iframe.style.left;
            span.style.bottom = iframe.style.bottom;
          }

          const move = ev => {
            x = Math.max(0, x + ev.movementX);
            y = Math.max(0, y - ev.movementY);
            iframe.style.left = x + 'px';
            iframe.style.bottom = y + 'px';
            if (isFF) {
              span.style.left = iframe.style.left;
              span.style.bottom = iframe.style.bottom;
            }
            chrome.storage.local.set({
              left: x,
              bottom: y
            });
          };
          const expire = () => {
            document.removeEventListener('mousemove', move);
            span.classList.remove('expanded');
          };
          span.addEventListener('mouseleave', expire);
          document.addEventListener('mouseup', expire);
          span.addEventListener('mousedown', () => {
            span.classList.add('expanded');
            document.removeEventListener('mousemove', move);
            document.addEventListener('mousemove', move);
          });
          if (document.body) {
            document.body.append(iframe, span);
          }
          else {
            document.addEventListener('DOMContentLoaded', () => {
              document.body.append(iframe, span);
            });
          }
        },
        args: [expected, prefs.left, prefs.bottom, prefs.padding + self.fsize(ip), dest, navigator.userAgent.includes('Firefox')]
      }, () => chrome.runtime.lastError);
    });
  });
};

chrome.webRequest.onResponseStarted.addListener(({tabId, ip, url}) => {
  if (tabId < 0) {
    return;
  }
  // keep the IP alongside the URL so the verify handler can tell apart an
  // unresolved main-frame load from an already-resolved one
  cache[tabId] = {
    url,
    ip
  };
  if (ip) {
    setTimeout(() => self.perform({
      ip
    }, data => resolve(data, url, tabId)), 500);
  }
  else {
    // no IP on this request; resolve() reports it on the toolbar tooltip
    resolve({}, url, tabId);
  }
}, {
  urls: ['*://*/*'],
  types: ['main_frame']
}, [
  'responseHeaders' // to prevent "No tab with id" error
]);

/* clicking the toolbar button opens the options page to adjust the lists */
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((request, sender) => {
  const tabId = sender.tab.id;
  if (request.cmd === 'close-me') {
    chrome.scripting.executeScript({
      target: {
        tabId
      },
      func: () => {
        try {
          document.querySelectorAll('.server-ip').forEach(e => e.remove());
        }
        catch (e) {}
      }
    });
  }
  else if (request.cmd === 'verify') {
    const tabId = sender.tab.id;
    const entry = cache[tabId];
    if (entry && entry.ip && stripHash(entry.url) === stripHash(sender.tab.url)) {
      // re-attempt injection with the cached IP; every resolve is URL-checked
      // and idempotent, so this only heals documents that missed their
      // delayed injection (e.g. slow commits) and cannot double-inject
      self.perform({
        ip: entry.ip
      }, data => resolve(data, entry.url, tabId));
    }
    else {
      // no usable cache entry; or the main-frame event had no IP (e.g. the
      // page came from a service worker or cache)
      xDNS(sender.tab.url).then(d => self.perform({
        ip: d.ip
      }, data => resolve(data, sender.tab.url, sender.tab.id))).catch(e => console.warn('xDNS failed to get IP address', e));
    }
  }
  else if (request.cmd === 'open') {
    chrome.tabs.create({
      url: request.url,
      index: sender.tab.index + 1
    });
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
              url: page + '&version=' + version + (previousVersion ? '&p=' + previousVersion : '') + '&type=' + reason,
              active: reason === 'install',
              ...(tbs && tbs.length && {index: tbs[0].index + 1})
            }));
            storage.local.set({'last-update': Date.now()});
          }
        }
      }));
    });
    setUninstallURL(page + '&rd=feedback&name=' + encodeURIComponent(name) + '&version=' + version);
  }
}
