'use strict';

// revalidate the cached GeoIP database instead of wiping the cache: an
// unchanged database is confirmed by a conditional request (304, a few
// hundred bytes) instead of being deleted and downloaded again (~9 MB).
// GEOIP_DB is the URL shared with worker/worker.js

const schedule = async () => {
  const {periodInMinutes} = await chrome.storage.local.get({
    periodInMinutes: 7 * 24 * 60
  });
  const alarm = await chrome.alarms.get('clear-cache');
  // the alarm is only (re)created when it went missing or the period
  // changed; recreating it on every startup would keep postponing the
  // next run
  if (!alarm || alarm.periodInMinutes !== periodInMinutes) {
    chrome.alarms.create('clear-cache', {
      periodInMinutes
    });
  }
};

const revalidate = async () => {
  // the Cache API is missing in some environments; this mirrors the
  // guard used in worker/worker.js
  if (typeof caches === 'undefined') {
    return;
  }
  try {
    const cache = await caches.open('cache');
    const keys = await cache.keys();
    const cached = await cache.match(GEOIP_DB);
    // revalidate the stored entry with its own validators
    const headers = {};
    const etag = cached && cached.headers.get('etag');
    const lastModified = cached && cached.headers.get('last-modified');
    if (etag) {
      headers['If-None-Match'] = etag;
    }
    else if (lastModified) {
      headers['If-Modified-Since'] = lastModified;
    }
    try {
      const r = await fetch(GEOIP_DB, {
        headers,
        // the HTTP cache must not answer this request; the stored entry
        // is revalidated against the server
        cache: 'no-store'
      });
      if (r.status === 304) {
        console.info('GeoLite2-Country.db is up to date');
      }
      else if (r.ok) {
        // the raw response keeps the new validators; worker.js validates
        // the body on its next startup and evicts the entry if unusable
        await cache.put(GEOIP_DB, r);
        console.info('new GeoLite2-Country.db', GEOIP_DB);
      }
      else {
        throw Error('response is not ok ' + r.status);
      }
    }
    catch (e) {
      // a failed revalidation keeps the old entry in place; the next run
      // retries
      console.warn('database revalidation is failed', e);
    }
    // drop entries left behind by older versions; the database entry is
    // never deleted here. The deletions are awaited so that the promise
    // returned to the event keeps the service worker alive until they
    // are done
    const stale = keys.filter(key => key.url !== GEOIP_DB);
    await Promise.all(stale.map(key => cache.delete(key)));
  }
  catch (e) {
    console.warn('cannot use "caches"', e);
  }
};

chrome.runtime.onInstalled.addListener(schedule);
chrome.runtime.onStartup.addListener(schedule);

chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'clear-cache') {
    return revalidate();
  }
});
