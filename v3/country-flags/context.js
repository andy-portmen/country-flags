/* global utils, pp, services */
'use strict';

// context menu
const contexts = (() => {
  // serialize rebuilds: overlapping removeAll/create pairs could otherwise
  // wipe a freshly built menu mid-flight
  let chain = Promise.resolve();
  const get = keys => new Promise(resolve => chrome.storage.local.get(keys, resolve));
  const build = async () => {
    const prefs = await get({
      ...services.urls,
      ...services.menuitems().reduce((p, c) => {
        p[c] = services.default(c);
        return p;
      }, {}),
      'custom-cmd-1': '',
      'custom-cmd-2': '',
      'custom-cmd-3': '',
      'custom-cmd-4': '',
      'custom-cmd-5': '',
      'custom-cmd-1-title': '',
      'custom-cmd-2-title': '',
      'custom-cmd-3-title': '',
      'custom-cmd-4-title': '',
      'custom-cmd-5-title': '',
      'other-services': true,
      'sorting': []
    });
    const dictionary = id => {
      if (id.startsWith('custom-cmd-')) {
        const n = id.slice(-1);
        return prefs[`custom-cmd-${n}-title`] || utils.translate('bgCustom' + n);
      }
      else {
        return utils.translate(services.dictionary[id]);
      }
    };

    const names = services.names
      .filter(id => id !== 'ip' && id !== 'host')
      // do not display custom commands when the URL is not set
      .filter(id => id.startsWith('custom-cmd-') ? prefs[id] : true);


    names.sort((a, b) => {
      return prefs.sorting.indexOf(a) - prefs.sorting.indexOf(b);
    });

    // menus persist across browser restarts, so leftovers from a previous
    // session make every create() below fail with a duplicate-ID error
    // (which the create callbacks swallow); wipe them before rebuilding
    await new Promise(resolve => chrome.contextMenus.removeAll(resolve));

    const items = names.filter(key => prefs[key + '-menuitem']).slice(0, 5);
    for (const id of items) {
      chrome.contextMenus.create({
        contexts: ['action'],
        id,
        title: await dictionary(id)
      }, () => chrome.runtime.lastError && console.warn(chrome.runtime.lastError.message));
    }

    // other services
    if (prefs['other-services']) {
      chrome.contextMenus.create({
        id: 'other-services',
        contexts: ['action'],
        title: utils.translate('bgOtherServices')
      }, () => chrome.runtime.lastError && console.warn(chrome.runtime.lastError.message));
      // change order (everything checked above 5 is located on top of the others menu)
      for (const id of [
        ...names.filter(id => items.indexOf(id) === -1).filter(key => prefs[key + '-menuitem'] === true),
        ...names.filter(id => items.indexOf(id) === -1).filter(key => prefs[key + '-menuitem'] === false)
      ]) {
        chrome.contextMenus.create({
          contexts: ['action'],
          id,
          title: await dictionary(id),
          parentId: 'other-services'
        }, () => chrome.runtime.lastError && console.warn(chrome.runtime.lastError.message));
      }
    }
  };
  return () => {
    chain = chain.catch(() => {}).then(build).catch(e => console.warn(e));
    return chain;
  };
})();
{
  const once = () => {
    if (once.done) {
      return;
    }
    once.done = true;
    contexts();
  };
  chrome.runtime.onInstalled.addListener(once);
  chrome.runtime.onStartup.addListener(once);
}

chrome.runtime.onMessage.addListener(request => {
  if (request.method === 'contexts') {
    contexts();
  }
});

const replace = (url, tab, obj) => {
  if (url.startsWith('post:')) {
    const [data, s] = url.replace('post:', '').split('@');
    url = 'data/post/index.html?href=' + encodeURIComponent(s) + '&data=' + encodeURIComponent(data);
  }

  // replacer functions keep page-supplied values with "$&", "$'", "$`", "$$"
  // from being treated as replacement patterns; replaceAll covers templates
  // that repeat a placeholder
  url = url
    .replaceAll('[lang]', () => chrome.i18n.getUILanguage())
    .replaceAll('%5Blang%5D', () => chrome.i18n.getUILanguage())
    .replaceAll('[url]', () => tab.url)
    .replaceAll('%5Burl%5D', () => tab.url)
    .replaceAll('[enurl]', () => encodeURIComponent(tab.url))
    .replaceAll('%5Benurl%5D', () => encodeURIComponent(tab.url));

  if (url.indexOf('[host]') !== -1 || url.indexOf('%5Bhost%5D') !== -1) {
    const hostname = (new URL(tab.url)).hostname;
    url = url.replaceAll('[host]', () => hostname);
    url = url.replaceAll('%5Bhost%5D', () => hostname);
  }
  if (url.indexOf('[curl]') !== -1 || url.indexOf('%5Bcurl%5D') !== -1) {
    const curl = tab.url.split('?')[0].split('#')[0];
    url = url.replaceAll('[curl]', () => curl);
    url = url.replaceAll('%5Bcurl%5D', () => curl);
  }
  if (url.indexOf('[ip]') !== -1 || url.indexOf('%5Bip%5D') !== -1) {
    if (obj && obj.ip) {
      url = url.replaceAll('[ip]', () => obj.ip);
      url = url.replaceAll('%5Bip%5D', () => obj.ip);
    }
    else {
      throw Error('cannot find IP address');
    }
  }

  return url;
};

const copy = async str => {
  try {
    await navigator.clipboard.writeText(str);
  }
  catch (e) {
    const win = await chrome.windows.getCurrent();
    const prefs = await chrome.storage.local.get({
      width: 400,
      height: 300,
      left: win.left + Math.round((win.width - 400) / 2),
      top: win.top + Math.round((win.height - 300) / 2)
    });
    chrome.windows.create({
      url: '/data/copy/index.html?content=' + encodeURIComponent(str),
      width: prefs.width,
      height: prefs.height,
      left: prefs.left,
      top: prefs.top,
      type: 'popup'
    });
  }
};

const open = async (url, tab) => {
  const prefs = await chrome.storage.local.get({
    'open-in-background': false,
    'open-adjacent': true
  });
  const prop = {
    url,
    active: !prefs['open-in-background']
  };
  if (prefs['open-adjacent']) {
    prop.index = tab.index + 1;
  }
  chrome.tabs.create(prop);
};

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const obj = await pp.get(tab.id);

  if (info.menuItemId === 'copy-ip') {
    if (obj && obj.ip) {
      const str = obj.ip;
      copy(str);
    }
    else {
      utils.notify(utils.translate('bgErr4'));
    }
    return;
  }
  const prefs = await chrome.storage.local.get({
    [info.menuItemId]: services.urls[info.menuItemId]
  });
  try {
    const url = replace(prefs[info.menuItemId], tab, obj);
    open(url, tab);
  }
  catch (e) {
    console.warn(e);
    utils.notify(utils.translate('bgErr4'));
  }
});

/* left click */
chrome.action.onClicked.addListener(async tab => {
  const prefs = await chrome.storage.local.get({
    'page-action-type': 'host',
    'ip': 'http://www.tcpiputils.com/browse/ip-address/[ip]',
    'host': 'https://webbrowsertools.com/whois-lookup?query=[host]'
  });
  try {
    if (prefs['page-action-type'] === 'ip-host') {
      const obj = await pp.get(tab.id);
      if (!obj) {
        utils.notify(utils.translate('bgErr2'));
        return;
      }

      // IP has priority; the host service is the fallback
      const url = replace(obj.ip ? prefs.ip : prefs.host, tab, obj);
      open(url, tab);
    }
    else if (prefs['page-action-type'] === 'host') {
      const url = replace(prefs.host, tab, await pp.get(tab.id));
      open(url, tab);
    }
    else if (prefs['page-action-type'] === 'options-page') {
      chrome.runtime.openOptionsPage();
    }
    else {
      chrome.action.getTitle({
        tabId: tab.id
      }, async s => {
        s = `Link: ${tab.url}
  Title: ${tab.title}


  ` + (s || 'empty').replace(chrome.runtime.getManifest().name, '').trim();


        if (prefs['page-action-type'] === 'copy-tooltip') {
          copy(s);
        }
        else {
          const win = await chrome.windows.getCurrent();

          const prefs = await chrome.storage.local.get({
            'window.width': 300,
            'window.height': 400,
            'window.left': win.left + Math.round((win.width - 300) / 2),
            'window.top': win.top + Math.round((win.height - 400) / 2)
          });
          chrome.windows.create({
            url: 'data/alert/index.html?msg=' + encodeURIComponent(s),
            width: prefs['window.width'],
            height: prefs['window.height'],
            left: prefs['window.left'],
            top: prefs['window.top'],
            type: 'popup'
          });
        }
      });
    }
  }
  catch (e) {
    console.error(e);
    utils.notify(e);
  }
});
