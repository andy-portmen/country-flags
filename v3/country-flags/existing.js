/* global onResponseStarted, xDNS, update, pp, mutateIfCurrent */
'use strict';

{
  // at most this many xDNS lookups run at the same time
  const CONCURRENCY = 4;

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
      // discarded tabs are skipped; they resolve through the regular
      // webRequest events as soon as the user reloads them
      const tabs = tbs.filter(tab => tab.url && tab.url.startsWith('http') && !tab.discarded);
      // one lookup per origin; every tab on the same origin shares the answer
      const probes = new Map();

      const probe = async tab => {
        // re-read the record right before the lookup starts; while this tab
        // waits in the queue, another resolution path may have resolved it
        // already. A record with an error is re-probed on purpose: the
        // previous lookup may simply have failed transiently
        const stored = await pp.get(tab.id);
        if (stored && stored.ip && !stored.error) {
          return;
        }
        // remember the record generation before the lookup starts; if a
        // navigation changes the record while xDNS is running, the error
        // belongs to a record that no longer exists
        const gen = stored ? (stored.gen || 0) : 0;

        const {origin, hostname} = new URL(tab.url);
        let flight = probes.get(origin);
        if (!flight) {
          flight = xDNS(tab.url).catch(e => {
            // a failed lookup is not cached; the next tab on this origin
            // starts a fresh one
            probes.delete(origin);
            throw e;
          });
          probes.set(origin, flight);
        }

        try {
          const d = await flight;
          // the shared lookup reports the URL of the tab that started it;
          // every tab writes its own URL into its own record
          onResponseStarted({
            reason: 'xDNS:existing:resolved',
            ip: d.ip,
            tabId: tab.id,
            url: tab.url,
            type: 'main_frame',
            timeStamp: Date.now(),
            statusLine: d.statusLine
          });
        }
        catch (e) {
          const next = await mutateIfCurrent(tab.id, gen, t => ({
            ...(t || {}),
            frames: (t && t.frames) || {},
            url: tab.url,
            hostname,
            error: e.message
          }));

          if (next) {
            update(tab.id, 'xDNS:existing:rejected', next);
          }
          console.warn('Cannot resolve using xDNS', tab.url, e.message);
        }
      };

      // bounded pool; a startup with dozens of open tabs must not turn into
      // a burst of simultaneous fetches and listeners
      let index = 0;
      await Promise.all(Array.from({
        length: Math.min(CONCURRENCY, tabs.length)
      }, async () => {
        while (index < tabs.length) {
          const tab = tabs[index++];
          try {
            await probe(tab);
          }
          catch (e) {
            console.warn('Cannot probe existing tab', tab.url, e);
          }
        }
      }));
    }, 100);
  };

  chrome.runtime.onInstalled.addListener(once);
  chrome.runtime.onStartup.addListener(once);
}

