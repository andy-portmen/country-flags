'use strict';

{
  let jGeoIP;
  let isLoaded = false;
  // set when loading the database failed for good; perform() then answers
  // immediately with an error instead of queueing new requests
  let failed = null;
  // requests that arrived while the database was loading
  const MAX_REQUESTS = 128;
  let requests = [];

  const build = async response => {
    require.file = await response.arrayBuffer();
    const GeoIP = require('jgeoip');
    // Load synchronously MaxMind database in memory
    const geoip = new GeoIP('');
    // validate the database before committing it; every lookup walks the
    // search tree from node 0, so one lookup per address family is enough
    // to surface a database the library cannot parse (e.g. an unsupported
    // record size). throwing here keeps the previously loaded database in
    // place and lets the caller fall back to the bundled one, instead of
    // serving an error on every subsequent lookup
    geoip.getRecord('8.8.8.8');
    geoip.getRecord('2001:4860:4860::8888');
    jGeoIP = geoip;
    isLoaded = true;
    requests.forEach(([data, c]) => self.perform(data, c));
    requests = [];
  };

  const bundled = async () => {
    const response = await fetch('/data/assets/GeoLite2-Country.db');
    if (!response.ok) {
      throw Error('Cannot fetch the bundled database (' + response.status + ')');
    }
    return response;
  };

  // answer every queued request with an error instead of leaving them hanging
  const fail = reason => {
    failed = reason;
    const queued = requests;
    requests = [];
    queued.forEach(([data, c]) => self.perform(data, c));
  };

  caches.open('cache').then(async cache => {
    // get the latest version of GEO Country database if it is not cached
    const m = 'https://cdn.jsdelivr.net/gh/andy-portmen/country-flags@master/v3/country-flags/data/assets/GeoLite2-Country.db';
    try {
      let response = await cache.match(m);
      if (response) {
        try {
          await build(response);
        }
        catch (e) {
          // a corrupt cached database must not poison this session; drop it
          // and fall back to the bundled one; a failing delete itself must
          // not abort the fallback
          console.warn('cached GeoLite2-Country.db is not usable', e);
          await cache.delete(m).catch(() => {});
        }
      }
      if (!isLoaded) {
        await build(await bundled());
      }

      // cache the request
      if (await cache.match(m) === undefined) {
        try {
          await cache.add(m);
          await build(await cache.match(m));
          console.warn('GeoLite2-Country.db updated', m);
        }
        catch (e) {
          // do not keep a fresh but unusable download in the cache; a
          // failing delete must not turn this into a hard failure
          await cache.delete(m).catch(() => {});
          console.warn('database updating is failed', e);
        }
      }
    }
    catch (e) {
      console.warn('GeoIP initialization is failed', e);
      fail('Cannot load the GeoIP database; ' + (e.message || e));
    }
  // the rejection of caches.open itself must not leave queued requests
  // hanging until the 128-cap drops them
  }).catch(e => {
    console.warn('GeoIP initialization is failed', e);
    fail('Cannot load the GeoIP database; ' + (e.message || e));
  });

  self.perform = (data, c) => {
    if (isLoaded) {
      try {
        const obj = jGeoIP.getRecord(data.ip) || {
          error: 'Cannot resolve this IP'
        };
        c(Object.assign(obj, data));
      }
      catch (e) {
        // keep the request data (notably the detected ip) so resolve() can
        // still display it instead of reporting that no IP was detected
        c(Object.assign({
          error: e.message
        }, data));
      }
    }
    else if (failed) {
      c(Object.assign({
        error: failed
      }, data));
    }
    else {
      // cap the queue; answer the oldest request with an error on overflow
      if (requests.length >= MAX_REQUESTS) {
        const [oldest, callback] = requests.shift();
        callback(Object.assign({
          error: 'GeoIP database is not ready yet'
        }, oldest));
      }
      requests.push([data, c]);
    }
  };
}
