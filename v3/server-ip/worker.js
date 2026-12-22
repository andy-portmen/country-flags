/* global toPatterns, hostMatch, urlHostname*/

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

// the origin that requests issued by this extension itself carry as initiator
// (Chromium) or originUrl/documentUrl (Gecko, which does not expose initiator)
const selfOrigin = new URL(chrome.runtime.getURL('')).origin;

// xDNS jobs currently in flight, keyed by the origin they resolve for
const inflight = new Map();

const xDNSRun = (href, hostname, port) => new Promise((resolve, reject) => {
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
    // a socket-less response (disk cache, a service worker, ...) reports no
    // ip; ignore it and let the timeout or a real response settle the lookup
    if (!d.ip) {
      return;
    }
    // the filter below matches the host on any scheme and port; only the
    // response of this probe's host and port is accepted
    let responseUrl;
    try {
      responseUrl = new URL(d.url);
    }
    catch (e) {
      return;
    }
    if (responseUrl.hostname !== hostname || responseUrl.port !== port) {
      return;
    }
    // only accept requests issued by this extension itself: an XHR from any
    // page carries that page's tab id, and fetches issued by the page's own
    // service worker report tabId -1 as well, so the extension's origin must
    // also be verified. Chromium reports it as the request initiator; Gecko
    // does not support initiator at all, but its own fetches from the event
    // page report the extension's URL as originUrl and documentUrl, while
    // page-driven requests positively identify a web origin in those fields
    const ownOrigin = u => {
      try {
        return new URL(u).origin === selfOrigin;
      }
      catch (e) {
        return false;
      }
    };
    const own = d.tabId === -1 && (
      ownOrigin(d.initiator) || ownOrigin(d.originUrl) || ownOrigin(d.documentUrl)
    );
    if (own) {
      done(d);
    }
  };
  const id = setTimeout(() => done(null, Error('timeout')), 5000);
  // the filter carries neither the scheme nor the port: Firefox match
  // patterns do not support ports ("host:8080" never matches any URL), and
  // the default MV3 CSP of Firefox (upgrade-insecure-requests) turns an
  // http:// request into an https:// request
  chrome.webRequest.onResponseStarted.addListener(init, {
    urls: ['*://' + hostname + '/'],
    types: ['xmlhttprequest']
  }, []);

  fetch(href, {
    cache: 'no-cache',
    // https://github.com/andy-portmen/country-flags/issues/79#issuecomment-1186255111
    // 'omit' keeps the user's cookie jar out of this emulated navigation and
    // 'manual' stops at redirects: a cross-origin redirect would leave this
    // host-scoped listener unanswered and must not be fetched
    credentials: 'omit',
    redirect: 'manual',
    signal
  }).then(r => {
    // the redirect was stopped on purpose; report it instead of timing out
    if (r.type === 'opaqueredirect') {
      return reject(Error('redirected'));
    }
    return r.text();
  }).catch(e => done(null, e));
});

// use in case ip is not resolved by top_frame request
const xDNS = href => new Promise((resolve, reject) => {
  let origin, hostname, port;
  try {
    ({origin, hostname, port} = new URL(href));
  }
  catch (e) {
    return reject(e);
  }
  // concurrent verifies for one origin (e.g. two tabs on the same site)
  // share a single fetch; separate listeners would resolve each other's
  // promises and download the page twice
  if (inflight.has(origin)) {
    return inflight.get(origin).then(resolve, reject);
  }
  const job = xDNSRun(href, hostname, port);
  inflight.set(origin, job);
  // clear the slot once the job settled, rejected or not
  job.catch(() => {}).then(() => inflight.delete(origin));
  job.then(resolve, reject);
});

const cache = {};
chrome.tabs.onRemoved.addListener(tabId => delete cache[tabId]);

// the whitelist only restricts once it has at least one pattern; the blacklist
// always excludes and wins when a host matches both lists
const isAllowed = (whitelist, blacklist, url) => {
  const hostname = urlHostname(url);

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

// only http(s) documents have a server to resolve; local pages (chrome://,
// about:, file://, ...) are skipped outright: they have no IP and fetch()
// cannot even load their URLs
const isHTTP = url => {
  try {
    const {protocol} = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  }
  catch (e) {
    return false;
  }
};

// per-tab toolbar icon: the flag of the resolved country (the same
// <CODE>.png lookup the panel uses) or the manifest logo; the default is
// restored wherever no flag is shown so a tab never carries the flag of a
// previous document into the next one
const defaultIcon = {
  '16': 'data/icons/16.png',
  '32': 'data/icons/32.png'
};
const setIcon = (tabId, flag) => {
  if (!flag) {
    chrome.action.setIcon({tabId, path: defaultIcon}, () => chrome.runtime.lastError);
    return;
  }
  chrome.action.setIcon({tabId, path: 'data/ip/flags/' + flag + '.png'}, () => {
    // a flag code the local bundle has no image for (territories the pack
    // predates, codes added to newer GeoIP databases) must not leave the
    // previous document's flag in place; the default logo shows instead,
    // while the panel keeps using its error.png onerror fallback
    if (chrome.runtime.lastError) {
      setIcon(tabId);
    }
  });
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
    // a freshly processed document clears an error badge left behind by a
    // failed toolbar click on the previous document
    chrome.action.setBadgeText({tabId, text: ''});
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
      'blacklist': '',
      'flag-icon': false
    }, prefs => {
      if (!isAllowed(prefs.whitelist, prefs.blacklist, current)) {
        // use the toolbar tooltip to explain why nothing is displayed on this site
        const blocked = toPatterns(prefs.blacklist).some(pattern =>
          hostMatch(pattern, urlHostname(current)));
        chrome.action.setTitle({
          tabId,
          title: blocked ? 'Server IP is disabled on this site (blacklist match)' :
            'Server IP only displays on whitelisted sites and this site is not in the list'
        });
        // nothing is displayed on this site, so the button must not keep a
        // flag resolved for an earlier document of this tab either
        setIcon(tabId);
        return;
      }
      if (!ip) {
        chrome.action.setTitle({tabId, title: 'Server IP: no IP address detected for this site'});
        setIcon(tabId);
        return;
      }
      chrome.action.setTitle({tabId, title: 'Server IP'});
      setIcon(tabId, prefs['flag-icon'] ? flag : '');
      if (prefs['uppercase']) {
        ip = ip.toUpperCase();
      }
      const args = new URLSearchParams();
      args.set('ip', ip);
      args.set('flag', flag);
      args.set('url', current);
      // omit the param entirely when there is nothing to report; setting it
      // unconditionally coerces undefined into the literal string "undefined",
      // which ip.html then displays as the link tooltip
      if (error) {
        args.set('error', error);
      }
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
          // mark nodes with a data attribute instead of a plain class: the
          // generic class name could collide with elements the page itself
          // owns (they must neither be styled nor removed by this extension)
          const span = document.createElement('span');
          span.dataset.serverIp = '';
          span.title = 'Drag the flag and move to change the position';
          const iframe = document.createElement('iframe');
          iframe.setAttribute('src', dest);
          iframe.dataset.serverIp = '';
          // the host carries the panel into the top layer (Popover API): a
          // top-layer element paints above the whole document regardless of
          // any z-index the page uses, while in-document overlays (cookie
          // banners with z-index 2147483647, appended after the panel) would
          // otherwise win the DOM-order tie and paint on top. 'manual' keeps
          // the panel from light-dismissing on outside clicks or the Esc key
          const host = document.createElement('div');
          host.dataset.serverIp = '';
          host.setAttribute('popover', 'manual');
          host.append(iframe, span);
          // keep the panel inside the viewport: the stored position can be
          // stale (the window was resized) or off-screen (parked there by an
          // older build that only clamped at 0); the iframe is 24px tall
          // (data/ip.css) and `width` px wide
          const clamp = () => {
            const doc = document.documentElement;
            x = Math.max(0, Math.min(x, doc.clientWidth - width));
            y = Math.max(0, Math.min(y, doc.clientHeight - 24));
          };
          clamp();
          iframe.style.bottom = y + 'px';
          iframe.style.left = x + 'px';
          iframe.style.width = width + 'px';
          if (isFF) {
            span.style.left = iframe.style.left;
            span.style.bottom = iframe.style.bottom;
          }

          const move = ev => {
            x += ev.movementX;
            y -= ev.movementY;
            clamp();
            iframe.style.left = x + 'px';
            iframe.style.bottom = y + 'px';
            if (isFF) {
              span.style.left = iframe.style.left;
              span.style.bottom = iframe.style.bottom;
            }
          };
          let dragging = false;
          const expire = () => {
            document.removeEventListener('mousemove', move);
            span.classList.remove('expanded');
            // persist the settled position once per drag; a write per
            // mousemove is useless until the drag ends. The callback
            // consumes lastError so a failed write (e.g. an invalidated
            // context) does not surface as an unhandled rejection
            if (dragging) {
              dragging = false;
              chrome.storage.local.set({
                left: x,
                bottom: y
              }, () => chrome.runtime.lastError);
            }
          };
          span.addEventListener('mouseleave', expire);
          document.addEventListener('mouseup', expire);
          span.addEventListener('mousedown', () => {
            dragging = true;
            span.classList.add('expanded');
            document.removeEventListener('mousemove', move);
            document.addEventListener('mousemove', move);
          });
          if (document.body) {
            document.body.append(host);
            // top layer only accepts one placement request; a rejection (e.g.
            // an engine without Popover API support) just leaves the panel in
            // the document, where its z-index rules still apply
            host.showPopover?.();
          }
          else {
            document.addEventListener('DOMContentLoaded', () => {
              document.body.append(host);
              host.showPopover?.();
            });
          }
        },
        args: [expected, prefs.left, prefs.bottom, prefs.padding + self.fsize(ip), dest, navigator.userAgent.includes('Firefox')]
      }, () => {
        // injection is blocked on pages the browser protects (Web Store, PDF
        // viewer, ...); explain on the toolbar instead of a silent no-op that
        // leaves the stale 'Server IP' title in place
        if (chrome.runtime.lastError) {
          chrome.action.setTitle({
            tabId,
            title: 'Server IP cannot run on this page (restricted by the browser)'
          });
        }
      });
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

/* clicking the toolbar button opens the info link of the current tab or the
   options page; the IP comes from the per-tab cache the webRequest listener
   fills, and only keywords the link actually uses are required: a URL-only
   lookup opens even when no IP was detected for the tab, anything missing is
   reported on the toolbar badge instead of opening a broken lookup */
chrome.action.onClicked.addListener(tab => chrome.storage.local.get({
  'click': 'info',
  'info': 'https://webbrowsertools.com/whois-lookup/?query=[url]',
  'uppercase': true
}, prefs => {
  if (prefs.click === 'options') {
    chrome.runtime.openOptionsPage();
    return;
  }
  const ip = (cache[tab.id] || {}).ip;
  const problems = [];
  if (prefs.info.includes('[ip]') && !ip) {
    problems.push('no IP address detected for this site');
  }
  if (prefs.info.includes('[url]') && !tab.url) {
    problems.push('cannot access the URL of this tab');
  }
  if (problems.length !== 0) {
    // per-tab badge and tooltip; resolve() clears the badge when the next
    // document of this tab is processed
    chrome.action.setBadgeText({tabId: tab.id, text: 'E'});
    chrome.action.setBadgeBackgroundColor({tabId: tab.id, color: '#c75c5c'});
    chrome.action.setTitle({tabId: tab.id, title: 'Server IP: ' + problems.join(', ')});
    return;
  }
  // the replacements mirror data/ip/ip.js so both entry points to the same
  // link produce identical URLs; also wipe an error badge left behind by an
  // earlier failed click on this tab
  let value = ip || '';
  if (prefs.uppercase) {
    value = value.toUpperCase();
  }
  chrome.action.setBadgeText({tabId: tab.id, text: ''});
  chrome.tabs.create({
    url: prefs.info
      .replace(/\[ip\]/g, value)
      .replace(/\[url\]/g, encodeURIComponent(tab.url)),
    index: tab.index + 1
  });
}));

chrome.runtime.onMessage.addListener((request, sender) => {
  // messages originate from the verify content script and the ip.html iframe,
  // both of which live in a tab; anything else is not for this handler
  const tab = sender.tab;
  if (!tab) {
    return;
  }
  const tabId = tab.id;
  if (request.cmd === 'close-me') {
    chrome.scripting.executeScript({
      target: {
        tabId
      },
      func: () => {
        try {
          // only remove nodes this extension created (see the data attribute
          // in resolve()); the page might use the class name for its own UI
          document.querySelectorAll('[data-server-ip]').forEach(e => e.remove());
        }
        catch (e) {}
      }
    });
  }
  else if (request.cmd === 'verify') {
    // there is no tabs permission; sender.tab.url is only populated while
    // this extension has host permission for the tab, so it can be absent
    const url = tab.url;
    const entry = cache[tabId];
    if (entry && entry.ip && url && stripHash(entry.url) === stripHash(url)) {
      // re-attempt injection with the cached IP; every resolve is URL-checked
      // and idempotent, so this only heals documents that missed their
      // delayed injection (e.g. slow commits) and cannot double-inject
      self.perform({
        ip: entry.ip
      }, data => resolve(data, entry.url, tabId));
    }
    else if (url && isHTTP(url)) {
      // no usable cache entry; or the main-frame event had no IP (e.g. the
      // page came from a service worker or cache)
      chrome.storage.local.get({
        'whitelist': '',
        'blacklist': ''
      }, prefs => {
        // resolve() checks the lists only after the IP is known; the xDNS
        // fetch itself must not run on sites the user opted out of since it
        // re-downloads the full page
        if (isAllowed(prefs.whitelist, prefs.blacklist, url)) {
          xDNS(url).then(d => {
            // remember the fallback IP so the toolbar click sees the same
            // value the panel displays; skip the write when the tab has
            // moved on since the verify: the new document's own main_frame
            // event owns the cache now
            if (d.ip && (!cache[tabId] || stripHash(cache[tabId].url) === stripHash(url))) {
              cache[tabId] = {
                url,
                ip: d.ip
              };
            }
            return self.perform({
              ip: d.ip
            }, data => resolve(data, url, tabId));
          }).catch(e => console.warn('xDNS failed to get IP address', e));
        }
      });
    }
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
