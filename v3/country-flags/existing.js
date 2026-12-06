/* global onResponseStarted, xDNS, update, pp, mutateIfCurrent */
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
          // remember the record generation before the lookup starts; if a
          // navigation changes the record while xDNS is running, the error
          // belongs to a record that no longer exists
          const stored = await pp.get(tab.id);
          const gen = stored ? (stored.gen || 0) : 0;

          xDNS(tab.url).then(d => onResponseStarted({
            reason: 'xDNS:existing:resolved',
            ip: d.ip,
            tabId: tab.id,
            url: d.url,
            type: 'main_frame',
            timeStamp: Date.now(),
            statusLine: d.statusLine
          })).catch(async e => {
            const next = await mutateIfCurrent(tab.id, gen, t => ({
              ...(t || {}),
              frames: (t && t.frames) || {},
              url: tab.url,
              hostname: new URL(tab.url).hostname,
              error: e.message
            }));

            if (next) {
              update(tab.id, 'xDNS:existing:rejected', next);
            }
            console.warn('Cannot resolve using xDNS', tab.url, e.message);
          });
        }
      }
    }, 100);
  };

  chrome.runtime.onInstalled.addListener(once);
  chrome.runtime.onStartup.addListener(once);
}

