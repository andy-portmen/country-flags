'use strict';

// https://github.com/andy-portmen/country-flags/issues/13
// The response of this URL is not trusted; it is validated before it is
// used and before it is stored in the cache. The constant lives at the
// script level so that cache.js revalidates the entry of this very URL
// without duplicating it
const GEOIP_DB = 'https://cdn.jsdelivr.net/gh/andy-portmen/country-flags@master/v3/country-flags/data/assets/GeoLite2-Country.db';

{
  const jGeoIPs = [];
  const GeoIP = self.geoip;
  const m = GEOIP_DB;
  // cool-down before a failed initialization is attempted again
  const RETRY_DELAY = 30 * 1000;

  // Parse the database and resolve two well-known IPs (Google DNS over
  // IPv4 and IPv6) to make sure the file is actually usable before it is
  // assigned to a slot or stored in the cache. Returns a ready instance
  // or throws.
  const validate = buffer => {
    const geo = new GeoIP(buffer);
    const {
      binary_format_major_version,
      node_count,
      searchTreeSection,
      database_type
    } = geo.getMetadata();
    if (binary_format_major_version !== 2 || !node_count ||
      searchTreeSection + 16 >= buffer.byteLength ||
      !String(database_type).startsWith('GeoLite2-Country')) {
      throw Error('unexpected database metadata');
    }
    const probe = geo.getRecord('8.8.8.8');
    if (!probe || !/^[A-Z]{2}$/.test((probe.country || {}).iso_code || '')) {
      throw Error('database returned an invalid record');
    }
    geo.getRecord('2001:4860:4860::8888'); // the IPv6 path must not throw
    return geo;
  };

  // a cache that cannot store anything, when the "caches" API is missing
  // or unusable
  const stub = {
    match() {
      return false;
    },
    put() {},
    delete() {}
  };
  let storable = true;
  // a rejecting Cache API must not abort the initialization; "match" and
  // "delete" are downgraded to their no-cache behavior and the cache is
  // disabled for the rest of this run
  const shield = cache => ({
    match: (...args) => cache.match(...args).catch(e => {
      console.warn('cannot use "caches"', e);
      storable = false;
      return false;
    }),
    delete: (...args) => cache.delete(...args).catch(e => {
      console.warn('cannot use "caches"', e);
      storable = false;
    }),
    put: (...args) => cache.put(...args)
  });

  let isLoaded = false;
  let requests = [];
  let initializing = null; // the in-flight initialization, if any
  let failedAt = 0; // when the last initialization failed
  let loadingOld = null; // the in-flight on-demand load of the fallback database, if any

  // Load the bundled fallback database on demand. The eager load of a run
  // without a current database and the deferred load started by the first
  // lookup that the current database cannot resolve both share this
  // loader, so concurrent lookups trigger a single fetch. The returned
  // promise never rejects; it resolves to the ready instance or to
  // undefined and the memo is dropped once the load settles, so a failed
  // load is retried by the next unresolvable lookup
  const loadOld = () => {
    if (loadingOld) {
      return loadingOld;
    }
    const promise = (async () => {
      try {
        const r = await fetch('/data/assets/GeoLite2-Country-Old.db');
        if (r.ok) {
          jGeoIPs[1] = validate(await r.arrayBuffer());
        }
        else {
          throw Error('response is not ok ' + r.status);
        }
      }
      catch (e) {
        console.warn('old database is rejected', e);
      }
      return jGeoIPs[1];
    })();
    loadingOld = promise;
    promise.then(() => {
      if (loadingOld === promise) {
        loadingOld = null;
      }
    });
    return promise;
  };

  // Fetch and validate the current database and, only when it is not
  // available, the fallback database. The returned promise never
  // rejects; a total failure is reported to the queued requests and a
  // retry is scheduled after the cool-down
  // https://github.com/andy-portmen/country-flags/issues/72
  const init = () => (typeof caches === 'undefined' ? {
    open() {
      return Promise.reject(Error('caches is disabled'));
    }
  } : caches).open('cache').then(shield).catch(e => {
    console.warn('cannot use "caches"', e);
    storable = false;
    return stub;
  }).then(async cache => {
    // slot 0 is filled with the cached copy of the latest database when
    // the entry is usable; otherwise the bundled database is used and a
    // fresh copy is downloaded in the background
    let cached = false;
    const response = await cache.match(m);
    if (response) {
      try {
        jGeoIPs[0] = validate(await response.arrayBuffer());
        cached = true;
      }
      catch (e) {
        console.warn('cached database is rejected', e);
        // evict the unusable entry so that the next run retries
        await cache.delete(m);
      }
    }
    if (!jGeoIPs[0]) {
      try {
        const r = await fetch('/data/assets/GeoLite2-Country.db');
        if (r.ok) {
          jGeoIPs[0] = validate(await r.arrayBuffer());
        }
        else {
          throw Error('response is not ok ' + r.status);
        }
      }
      catch (e) {
        console.warn('bundled database is rejected', e);
      }
    }

    // slot 1 is the bundled old database used as a fallback. It is only
    // loaded eagerly when no current database is available (it becomes
    // the primary); otherwise the first lookup that the current database
    // cannot resolve starts its on-demand load
    if (!jGeoIPs[0]) {
      await loadOld();
    }

    if (jGeoIPs[0] || jGeoIPs[1]) {
      isLoaded = true;
      requests.forEach(([data, c]) => self.perform(data, c));
      requests = [];
      initializing = null;
    }
    else {
      throw Error('no usable GeoIP database');
    }

    // download the latest database in the background; only a validated
    // response gets cached and only a validated instance replaces slot 0
    if (!cached && storable) {
      try {
        const r = await fetch(m);
        if (r.ok) {
          // the stored clone keeps the response headers (ETag,
          // Last-Modified) so that cache.js can revalidate this entry
          // with a conditional request instead of downloading it again
          const clone = r.clone();
          const buffer = await r.arrayBuffer();
          const geo = validate(buffer);
          await cache.put(m, clone);
          console.info('new GeoLite2-Country.db', m);
          jGeoIPs[0] = geo;
        }
        else {
          throw Error('response is not ok ' + r.status);
        }
      }
      catch (e) {
        console.warn('database updating is failed', e);
      }
    }
  }).catch(e => {
    console.warn('GeoIP initialization is failed', e);
    // report the failure to the queued requests; a new attempt starts
    // after the cool-down and answers whatever gets queued in the
    // meantime
    failedAt = Date.now();
    const pending = requests;
    requests = [];
    pending.forEach(([data, c]) => {
      try {
        c(Object.assign({
          error: e.message || 'GeoIP database is not available'
        }, data));
      }
      catch (e) {
        console.warn('cannot report the failure', e);
      }
    });
    initializing = null;
    setTimeout(initialize, RETRY_DELAY);
  });

  // start an initialization unless one is already in flight, the
  // databases are loaded, or the cool-down of the last failure is still
  // running
  const initialize = () => {
    if (initializing || isLoaded || Date.now() - failedAt < RETRY_DELAY) {
      return;
    }
    initializing = init();
  };

  self.perform = (data, c) => {
    if (isLoaded) {
      try {
        const obj = (jGeoIPs[0] && jGeoIPs[0].getRecord(data.ip)) ||
          (jGeoIPs[1] && jGeoIPs[1].getRecord(data.ip));
        if (obj) {
          // the record is the database's cached entry; it must not be
          // polluted with the per-request tabId/ip, hence the copy
          c(Object.assign({}, obj, data));
        }
        else if (jGeoIPs[1]) {
          // both databases are loaded and neither one knows this IP
          c(Object.assign({
            error: 'Cannot resolve this IP'
          }, data));
        }
        else {
          // the current database cannot resolve this IP and the fallback
          // database is not loaded; the shared on-demand load answers
          // every pending lookup once it is ready
          loadOld().then(geo => {
            try {
              c(Object.assign({}, (geo && geo.getRecord(data.ip)) || {
                error: 'Cannot resolve this IP'
              }, data));
            }
            catch (e) {
              c({
                tabId: data.tabId,
                error: e.message
              });
            }
          });
        }
      }
      catch (e) {
        c({
          tabId: data.tabId,
          error: e.message
        });
      }
    }
    else {
      requests.push([data, c]);
      // a failed initialization is retried on demand; the queued lookups
      // are answered by the next attempt
      initialize();
    }
  };

  initialize();
}
