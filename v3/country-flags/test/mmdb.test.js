// run with: node test/mmdb.test.js
//
// Regression tests for the MaxMind DB reader exposed as self.geoip
// (worker/mmdb.js). The previously vendored reader crashed on
// record-size-32 databases and on records holding doubles or floats; the
// hand-built fixture below exercises exactly those paths, without any
// vendor database.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

let failed = 0;
let total = 0;
const check = (name, got, expected) => {
  total += 1;
  if (got !== expected) {
    failed += 1;
    console.error(`FAIL ${name}\n  got      ${JSON.stringify(got)}\n  expected ${JSON.stringify(expected)}`);
  }
};

// -- fixture encoding (just enough of the format for these tests) --

const cat = parts => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
};
const bytes = (...values) => Uint8Array.from(values);
const string = text => Uint8Array.from([...text].map(c => c.charCodeAt(0)));
// control byte: type in the top 3 bits, payload size in the bottom 5
const ctrl = (type, payload) => bytes((type << 5) | payload);
const utf8 = text => cat([ctrl(2, text.length), string(text)]);
const uintBE = value => {
  const out = [];
  for (let v = value; v > 0; v = Math.floor(v / 0x100)) {
    out.unshift(v % 0x100);
  }
  return Uint8Array.from(out);
};
const uint32 = value => {
  const payload = uintBE(value);
  return cat([ctrl(6, payload.length), payload]);
};
const double = value => {
  const out = new Uint8Array(9);
  out[0] = (3 << 5) | 8;
  new DataView(out.buffer, 1, 8).setFloat64(0, value);
  return out;
};
// a float is an extended type: type 0, then 8 (the follow-up byte 8 + 7)
const float = value => {
  const out = new Uint8Array(6);
  out[0] = 4;
  out[1] = 8;
  new DataView(out.buffer, 2, 4).setFloat32(0, value);
  return out;
};
const bigUint = (value, size) => {
  const out = new Uint8Array(size);
  for (let i = size - 1, v = BigInt(value); i >= 0; i--, v >>= 8n) {
    out[i] = Number(v & 0xffn);
  }
  return out;
};
// uint64 is an extended type too: type 0, then 2 (the follow-up byte 2 + 7)
const uint64 = value => cat([bytes(8, 2), bigUint(value, 8)]);
// an array is an extended type: type 0, then 4 (the follow-up byte 4 + 7)
const array = items => {
  let out = bytes(items.length, 4);
  for (const item of items) {
    out = cat([out, utf8(item)]);
  }
  return out;
};
const map = pairs => {
  // fixtures stay below 31 pairs, so the plain payload coding is enough
  let out = ctrl(7, pairs.length);
  for (const [key, value] of pairs) {
    out = cat([out, utf8(key), value]);
  }
  return out;
};
// a size-0 pointer into the data section (targets stay below 2^11 here)
const pointer = target => bytes((1 << 5) | (target >> 8), target & 0xff);

// builds a record-size-32 search tree; every path inserts the 16-byte
// expanded form of its host, and a terminal {block} is patched into a data
// pointer (node count + separator + in-section offset) once the tree is
// complete
const buildTree32 = paths => {
  const nodes = [{left: undefined, right: undefined}];
  for (const {bits, block} of paths) {
    let n = 0;
    for (let depth = 0; depth < bits.length; depth++) {
      const side = bits[depth] === '0' ? 'left' : 'right';
      if (depth === bits.length - 1) {
        if (nodes[n][side] !== undefined) {
          throw Error('fixture paths overlap at node ' + n);
        }
        nodes[n][side] = {block};
      }
      else {
        if (nodes[n][side] === undefined) {
          nodes[n][side] = nodes.length;
          nodes.push({left: undefined, right: undefined});
        }
        n = nodes[n][side];
      }
    }
  }
  const nodeCount = nodes.length;
  const out = new Uint8Array(nodeCount * 8);
  const view = new DataView(out.buffer);
  nodes.forEach((node, n) => {
    ['left', 'right'].forEach((side, i) => {
      const value = node[side];
      view.setUint32(n * 8 + i * 4,
        value === undefined ? 0 :
          value.block === undefined ? value : nodeCount + 16 + value.block);
    });
  });
  return {bytes: out, nodeCount};
};

const expand16 = groups => {
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });
  return out;
};
const toBits = raw => {
  let bits = '';
  for (const byte of raw) {
    for (let i = 7; i >= 0; i--) {
      bits += (byte >> i) & 1;
    }
  }
  return bits;
};
// '8.8.8.8' lives at ::/96, the form every GeoLite2 IPv6 database uses
const usPath = toBits(expand16([0, 0, 0, 0, 0, 0, 8 * 256 + 8, 8 * 256 + 8]));
const auPath = toBits(expand16([0x2001, 0x4860, 0x4860, 0, 0, 0, 0, 0x8888]));

const usBlock = map([
  ['country', map([['iso_code', utf8('US')]])],
  ['some_double', double(12.5)],
  ['some_float', float(0.25)],
  ['epoch', uint64(1600000000)]
]);
const auBlock = map([['country', map([['iso_code', utf8('AU')]])]]);
// a real writer never references data offset 0 (the record would read as
// "no data"), so the section starts with a padding byte
const data = cat([bytes(0), usBlock, auBlock, pointer(1 + usBlock.length)]);

const {bytes: tree, nodeCount} = buildTree32([
  {bits: usPath, block: 1},
  {bits: auPath, block: 1 + usBlock.length + auBlock.length}
]);

const metadata = map([
  ['binary_format_major_version', uint32(2)],
  ['binary_format_minor_version', uint32(0)],
  ['build_epoch', uint64(1700000000)],
  ['database_type', utf8('GeoLite2-Country')],
  ['ip_version', uint32(6)],
  ['languages', array(['en'])],
  ['node_count', uint32(nodeCount)],
  ['record_size', uint32(32)]
]);
const db = cat([
  tree,
  new Uint8Array(16), // the data section separator
  data,
  cat([bytes(0xab, 0xcd, 0xef), string('MaxMind.com')]),
  metadata
]);

// boot a worker-like realm with the reader, like importScripts does, and
// hand the fixture buffer to it
const boot = () => {
  const sandbox = {console, TextDecoder};
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    fs.readFileSync(path.join(root, 'worker/mmdb.js'), 'utf8'),
    sandbox, {filename: 'worker/mmdb.js'}
  );
  return vm.runInContext('self.geoip', sandbox, {filename: 'geoip'});
};

// -- the reader on a record-size-32 database --

const geo = new (boot())(db.buffer.slice(db.byteOffset, db.byteOffset + db.byteLength));

// the metadata contract worker.js validates against
check('record size is exposed', geo.getMetadata().record_size, 32);
check('node count is exposed', geo.getMetadata().node_count, nodeCount);
check('search tree size is derived', geo.getMetadata().searchTreeSection, nodeCount * 8);
check('data section base is derived', geo.getMetadata().pointerBase, nodeCount * 8 + 16);
check('binary format is exposed', geo.getMetadata().binary_format_major_version, 2);
check('database type is exposed', geo.getMetadata().database_type, 'GeoLite2-Country');

// the record-size-32 path the vendored reader crashed on
const us = geo.getRecord('8.8.8.8');
check('record size 32 resolves IPv4', (us.country || {}).iso_code, 'US');
check('double is decoded', us.some_double, 12.5);
check('float is decoded', us.some_float, 0.25);
check('uint64 is decoded', String(us.epoch), '1600000000');

// the mapped form resolves like the plain IPv4 host, as before
check('mapped IPv4 resolves like plain IPv4',
  (geo.getRecord('::ffff:8.8.8.8').country || {}).iso_code, 'US');
// the IPv6 record is reached through an in-section pointer
check('IPv6 resolves through a shared pointer',
  (geo.getRecord('2001:4860:4860::8888').country || {}).iso_code, 'AU');
check('repeated lookups hit the record cache', geo.getRecord('8.8.8.8') === us, true);
check('unknown IPv4 is not found', geo.getRecord('192.0.2.1'), null);
check('unknown IPv6 is not found', geo.getRecord('2001:db8::1'), null);
check('a missing IP answers null', geo.getRecord(null), null);

let threw = '';
try {
  geo.getRecord('not-an-ip');
}
catch (e) {
  threw = e.message;
}
check('a malformed IP throws', threw.length > 0, true);

console.log(`${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
