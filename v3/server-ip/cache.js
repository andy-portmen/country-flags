'use strict';

// clear database cache once per 7 days

chrome.alarms.onAlarm.addListener(async a => {
  if (a.name === 'clear-cache') {
    // a rejected caches.open must not surface as an unhandled rejection;
    // the periodic clear is a maintenance task and can simply be skipped
    const cache = await caches.open('cache').catch(() => null);
    if (cache === null) {
      return;
    }
    for (const key of await cache.keys()) {
      cache.delete(key);
    }
  }
});

chrome.runtime.onInstalled.addListener(() => chrome.storage.local.get({
  periodInMinutes: 7 * 24 * 60
}, prefs => chrome.alarms.create('clear-cache', {
  periodInMinutes: prefs.periodInMinutes
})));
