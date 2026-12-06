/* global onResponseStarted, xDNS, update, pp */
'use strict';

{
  const once = () => {
    if (once.done) {
      return;
    }
    once.done = true;

    clearTimeout(once.id);
    once.id = setTimeout(async () => {
      const tbs = await chrome.tabs.query({
        url: '*://*/*'
      });
      for (const tab of tbs) {
        if (tab.url && tab.url.startsWith('http')) {
          xDNS(tab.url).then(d => onResponseStarted({
            reason: 'xDNS:existing:resolved',
            ip: d.ip,
            tabId: tab.id,
            url: d.url,
            type: 'main_frame',
            timeStamp: Date.now(),
            statusLine: d.statusLine
          })).catch(async e => {
            const o = await pp.get(tab.id) || {};
            const stored = {
              ...o,
              url: tab.url,
              hostname: new URL(tab.url).hostname,
              error: e.message,
              frames: o.frames || {}
            };

            await pp.set(tab.id, stored);
            update(tab.id, 'xDNS:existing:rejected', stored);
            console.warn('Cannot resolve using xDNS', tab.url, e.message);
          });
        }
      }
    }, 100);
  };

  chrome.runtime.onInstalled.addListener(once);
  chrome.runtime.onStartup.addListener(once);
}

