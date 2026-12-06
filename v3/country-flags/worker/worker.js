'use strict';

{
  const jGeoIPs = [];
  const GeoIP = require('jgeoip');
  // https://github.com/andy-portmen/country-flags/issues/13
  // The response of this URL is not trusted; it is validated before it is
  // used and before it is stored in the cache
  const m = 'https://cdn.jsdelivr.net/gh/andy-portmen/country-flags@master/v3/country-flags/data/assets/GeoLite2-Country.db';

  // Parse the database and resolve two well-known IPs (Google DNS over
  // IPv4 and IPv6) to make sure the file is actually usable before it is
  // assigned to a slot or stored in the cache. Returns a ready instance
  // or throws.
  const validate = (index, buffer) => {
    require.files[index] = buffer;
    try {
      const geo = new GeoIP(index);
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
    }
    finally {
      delete require.files[index];
    }
  };

  // a cache that cannot store anything, when the "caches" API is missing
  let storable = true;
  // https://github.com/andy-portmen/country-flags/issues/72
  (typeof caches === 'undefined' ? {
    open() {
      return Promise.reject(Error('caches is disabled'));
    }
  } : caches).open('cache').catch(e => {
    console.warn('cannot use "caches"', e);
    storable = false;
    return {
      match() {
        return false;
      },
      put() {},
      delete() {}
    };
  }).then(async cache => {
    // slot 0 is filled with the cached copy of the latest database when
    // the entry is usable; otherwise the bundled database is used and a
    // fresh copy is downloaded in the background
    let cached = false;
    const response = await cache.match(m);
    if (response) {
      try {
        jGeoIPs[0] = validate(0, await response.arrayBuffer());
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
          jGeoIPs[0] = validate(0, await r.arrayBuffer());
        }
        else {
          throw Error('response is not ok ' + r.status);
        }
      }
      catch (e) {
        console.warn('bundled database is rejected', e);
      }
    }

    // slot 1 is the bundled old database used as a fallback
    try {
      const r = await fetch('/data/assets/GeoLite2-Country-Old.db');
      if (r.ok) {
        jGeoIPs[1] = validate(1, await r.arrayBuffer());
      }
      else {
        throw Error('response is not ok ' + r.status);
      }
    }
    catch (e) {
      console.warn('old database is rejected', e);
    }

    require.files = [];
    if (jGeoIPs[0] || jGeoIPs[1]) {
      isLoaded = true;
      requests.forEach(([data, c]) => self.perform(data, c));
      requests = [];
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
          const buffer = await r.arrayBuffer();
          const geo = validate(0, buffer);
          await cache.put(m, new Response(buffer));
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
    // stop queueing and report the failure to the queued requests
    isLoaded = true;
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
  });

  let isLoaded = false;
  let requests = [];

  self.perform = (data, c) => {
    if (isLoaded) {
      try {
        const obj = (jGeoIPs[0] && jGeoIPs[0].getRecord(data.ip)) ||
          (jGeoIPs[1] && jGeoIPs[1].getRecord(data.ip)) || {
          error: 'Cannot resolve this IP'
        };
        c(Object.assign(obj, data));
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
    }
  };
}
