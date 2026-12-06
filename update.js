'use strict';

// Refreshes the bundled GeoLite2-Country database of the v3 extensions.
//
// The database is downloaded from the public mirror used by the
// "geolite2-redist" package
// (https://github.com/GitSquared/node-geolite2-redist), which republishes
// MaxMind's GeoLite2 files without requiring a license key. The archive
// ships with a sha384 checksum file and the extracted database must match
// it. As a final gate the file is validated with the extension's own
// MaxMind DB reader (v3/country-flags/worker/mmdb.js) using the same
// checks as the service worker's validate(), so a broken download can
// never replace the bundled databases.
//
// The script only uses Node's built-in modules, so there is nothing to
// install or clean up afterwards: node update.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const crypto = require('crypto');

const MIRROR = 'https://raw.githubusercontent.com/GitSquared/node-geolite2-redist/master/redist/';
const DB_NAME = 'GeoLite2-Country';
// the reader bundled with the country-flags extension; validating with it
// guarantees that the extensions themselves can use the file
const PARSER = path.join(__dirname, 'v3/country-flags/worker/mmdb.js');
const TARGETS = [
  'v3/country-flags/data/assets/GeoLite2-Country.db',
  'v3/server-ip/data/assets/GeoLite2-Country.db'
].map(p => path.join(__dirname, p));
// a country database is nowhere near this small; a tiny file means that
// the download or the extraction went wrong
const MIN_SIZE = 2 * 1024 * 1024;

// The archive holds a single dated directory with the .mmdb file plus
// license texts. Tar layout: 512-byte header blocks with the name at 0,
// the size in octal at 124 and the typeflag at 156 ('0' or NUL marks a
// regular file), followed by the data padded to a 512-byte boundary
const extractMmdb = tar => {
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      break; // the end-of-archive padding
    }
    const size = parseInt(header.subarray(124, 136).toString().replace(/[^0-7]/g, ''), 8) || 0;
    const name = header.subarray(0, 100).toString().split('\0')[0];
    const typeflag = String.fromCharCode(header[156] || 0x30);
    offset += 512;
    const data = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if ((typeflag === '0' || typeflag === '\0') && name.endsWith('.mmdb')) {
      return data;
    }
  }
  throw Error('no .mmdb entry in the archive');
};

// Loads the bundled reader in a bare-bones window-like context; the
// script only needs the TextDecoder global
const loadParser = () => {
  const sandbox = {TextDecoder};
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(PARSER, 'utf8'), sandbox, {filename: PARSER});
  return sandbox.self.geoip;
};

// The same validation the country-flags service worker applies before it
// accepts a database: metadata sanity plus one IPv4 and one IPv6 probe
const validate = (GeoIP, buffer) => {
  const geo = new GeoIP(buffer);
  const {
    binary_format_major_version,
    node_count,
    searchTreeSection,
    database_type
  } = geo.getMetadata();
  if (binary_format_major_version !== 2 || !node_count ||
    searchTreeSection + 16 >= buffer.byteLength ||
    !String(database_type).startsWith(DB_NAME)) {
    throw Error('unexpected database metadata');
  }
  const probe = geo.getRecord('8.8.8.8');
  if (!probe || !/^[A-Z]{2}$/.test((probe.country || {}).iso_code || '')) {
    throw Error('database returned an invalid record');
  }
  geo.getRecord('2001:4860:4860::8888'); // the IPv6 path must not throw
  return geo;
};

const main = async () => {
  console.info('Updating GeoLite2-Country.db');

  const [archive, checksum] = await Promise.all([
    fetch(`${MIRROR}${DB_NAME}.tar.gz`).then(r => {
      if (!r.ok) {
        throw Error(`download failed: ${r.status}`);
      }
      return r.arrayBuffer();
    }),
    fetch(`${MIRROR}${DB_NAME}.mmdb.sha384`).then(r => {
      if (!r.ok) {
        throw Error(`checksum download failed: ${r.status}`);
      }
      return r.text();
    })
  ]);

  const mmdb = extractMmdb(zlib.gunzipSync(Buffer.from(archive)));
  const digest = crypto.createHash('sha384').update(mmdb).digest('hex');
  if (digest !== checksum.trim().toLowerCase()) {
    throw Error(`checksum mismatch: expected ${checksum.trim()}, got ${digest}`);
  }
  if (mmdb.byteLength <= MIN_SIZE) {
    throw Error(`FILE_TOO_SMALL ${mmdb.byteLength}`);
  }

  const geo = validate(loadParser(), mmdb);
  const built = new Date(Number(geo.getMetadata().build_epoch) * 1000).toISOString().slice(0, 10);
  console.info(`validated ${DB_NAME}.mmdb: ${mmdb.byteLength} bytes, built ${built}`);

  for (const target of TARGETS) {
    // write next to the target and rename, so that an interrupted write
    // can never leave a truncated database behind
    const temporary = `${target}.tmp`;
    await fs.promises.writeFile(temporary, mmdb);
    await fs.promises.rename(temporary, target);
    console.info(`updated ${path.relative(__dirname, target)}`);
  }
};

main().catch(error => {
  console.error(error.message || error);
  process.exitCode = 1;
});
