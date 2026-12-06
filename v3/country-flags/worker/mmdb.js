'use strict';

// MaxMind DB (.mmdb) reader, exposed as the self.geoip global. It replaces
// the previously vendored jgeoip reader, which crashed on record-size-32
// databases (it dereferenced an unassigned variable) and on records holding
// doubles or floats.
//
// https://maxmind.github.io/MaxMind-DB/Spec.html
{
  // NULL bytes between the search tree and the data section
  const DATA_SECTION_SEPARATOR_SIZE = 16;
  // real databases nest far below this; the cap only guards malformed input
  const MAX_DEPTH = 512;
  // '\xab\xcd\xefMaxMind.com' marks the start of the metadata section
  const METADATA_START_MARKER = Uint8Array.from(
    'abcdef4d61784d696e642e636f6d'.match(/../g).map(h => parseInt(h, 16))
  );

  // -- private --

  const findMetadataStart = db => {
    let match = 0;
    let pointer = db.length - 1;
    // the metadata is the last section, so it is scanned for from the back
    while (pointer >= 0) {
      match = db[pointer] === METADATA_START_MARKER[METADATA_START_MARKER.length - 1 - match] ?
        match + 1 : 0;
      if (match === METADATA_START_MARKER.length) {
        // the metadata map starts right behind the marker
        return pointer + METADATA_START_MARKER.length;
      }
      pointer -= 1;
    }
    throw Error('The MaxMind DB metadata marker was not found; is this a MaxMind database file?');
  };

  const uintBE = (db, offset, size) => {
    let value = 0;
    for (let i = 0; i < size; i++) {
      value = value * 0x100 + db[offset++];
    }
    return value;
  };

  const bigUintBE = (db, offset, size) => {
    let value = 0n;
    for (let i = 0; i < size; i++) {
      value = (value << 8n) | BigInt(db[offset++]);
    }
    return value;
  };

  const float64 = (db, offset) =>
    new DataView(db.buffer, db.byteOffset + offset, 8).getFloat64(0);

  const float32 = (db, offset) =>
    new DataView(db.buffer, db.byteOffset + offset, 4).getFloat32(0);

  // decodes the value at offset; `base` is the start of the data section,
  // which in-section pointers count from. Returns {value, offset} where
  // offset points behind the value.
  const decode = (db, base, offset, depth) => {
    // the negated form also catches a NaN offset from corrupt input
    if (!(offset < db.length)) {
      throw Error('MaxMind DB data is truncated');
    }
    if (depth > MAX_DEPTH) {
      throw Error('MaxMind DB nesting is too deep');
    }

    const ctrl = db[offset++];
    let type = ctrl >> 5;
    // pointer: 001SSVVV; SS is the size, VVV the top bits of the value
    if (type === 1) {
      const size = (ctrl >> 3) & 3;
      let value = 0;
      if (size === 0) {
        value = ((ctrl & 7) << 8) | db[offset++];
      }
      else if (size === 1) {
        value = (((ctrl & 7) << 16) | (db[offset++] << 8) | db[offset++]) + 2048;
      }
      else if (size === 2) {
        value = (((ctrl & 7) << 24) | (db[offset++] << 16) |
          (db[offset++] << 8) | db[offset++]) + 526336;
      }
      else {
        value = uintBE(db, offset, 4);
        offset += 4;
      }
      // pointers never point at another pointer
      if (db[base + value] >> 5 === 1) {
        throw Error('MaxMind DB pointer to pointer');
      }
      return {value: decode(db, base, base + value, depth + 1).value, offset};
    }
    // extended type: the follow-up byte carries the types 8-15
    if (type === 0) {
      type = db[offset++] + 7;
      if (type < 8) {
        throw Error('Invalid MaxMind DB extended type ' + type);
      }
    }

    // payload size: the five LSBs, with 29/30/31 extended through the bytes
    // that follow the type-specifying ones
    let size = ctrl & 0x1f;
    if (size === 29) {
      size = 29 + db[offset++];
    }
    else if (size === 30) {
      size = 285 + ((db[offset++] << 8) | db[offset++]);
    }
    else if (size === 31) {
      size = 65821 + ((db[offset++] << 16) | (db[offset++] << 8) | db[offset++]);
    }

    switch (type) {
      // utf8_string
      case 2:
        return {
          value: new TextDecoder('utf8').decode(db.subarray(offset, offset + size)),
          offset: offset + size
        };
      // double
      case 3:
        return {value: float64(db, offset), offset: offset + size};
      // bytes
      case 4:
        return {value: db.slice(offset, offset + size), offset: offset + size};
      // uint16 and uint32
      case 5:
      case 6:
        if (size > 4) {
          throw Error('Invalid MaxMind DB unsigned integer size ' + size);
        }
        return {value: size === 0 ? 0 : uintBE(db, offset, size), offset: offset + size};
      // map: `size` key/value pairs
      case 7: {
        const map = {};
        for (let i = 0; i < size; i++) {
          const key = decode(db, base, offset, depth + 1);
          const item = decode(db, base, key.offset, depth + 1);
          map[key.value] = item.value;
          offset = item.offset;
        }
        return {value: map, offset};
      }
      // int32
      case 8:
        if (size > 4) {
          throw Error('Invalid MaxMind DB integer size ' + size);
        }
        return {
          value: size === 0 ? 0 : size === 4 ? uintBE(db, offset, 4) | 0 : uintBE(db, offset, size),
          offset: offset + size
        };
      // uint64 and uint128
      case 9:
      case 10:
        if (size > 16) {
          throw Error('Invalid MaxMind DB big integer size ' + size);
        }
        return {value: bigUintBE(db, offset, size), offset: offset + size};
      // array: `size` items
      case 11: {
        const array = [];
        for (let i = 0; i < size; i++) {
          const item = decode(db, base, offset, depth + 1);
          array.push(item.value);
          offset = item.offset;
        }
        return {value: array, offset};
      }
      // boolean: the value lives in the payload size bits
      case 14:
        return {value: size !== 0, offset};
      // float
      case 15:
        return {value: float32(db, offset), offset: offset + size};
      default:
        throw Error('Unknown MaxMind DB type ' + type);
    }
  };

  // expands a host into the bytes the tree walk consumes: 4 for an IPv4
  // address and 16 for an IPv6 address. A '::ffff:' mapped host is treated
  // as plain IPv4, like the previous reader did.
  const expandIP = ip => {
    const s = String(ip).trim().replace(/^\[/, '').replace(/\]$/, '').split('%')[0];
    if (/^(?:::ffff:)?(?:\d{1,3}\.){3}\d{1,3}$/i.test(s)) {
      const bytes = s.replace(/^::ffff:/i, '').split('.').map(Number);
      if (bytes.some(b => b > 255)) {
        throw Error('not a valid IPv4 address: ' + ip);
      }
      return bytes;
    }
    return expandIPv6(s, ip);
  };

  const expandIPv6 = (s, ip) => {
    // an embedded IPv4 tail (64:ff9b::1.2.3.4) becomes two hex groups
    const text = s.replace(/(?:\d{1,3}\.){3}\d{1,3}$/, v4 => {
      const bytes = v4.split('.').map(Number);
      if (bytes.some(b => b > 255)) {
        throw Error('not a valid IPv6 address: ' + ip);
      }
      const hex = b => b.toString(16).padStart(2, '0');
      return hex(bytes[0]) + hex(bytes[1]) + ':' + hex(bytes[2]) + hex(bytes[3]);
    });
    const halves = text.split('::');
    if (halves.length > 2) {
      throw Error('not a valid IPv6 address: ' + ip);
    }
    const left = halves[0] === '' ? [] : halves[0].split(':');
    const right = halves.length === 2 ?
      (halves[1] === '' ? [] : halves[1].split(':')) : null;
    if (right === null && left.length !== 8 ||
      right !== null && left.length + right.length > 7) {
      throw Error('not a valid IPv6 address: ' + ip);
    }
    const zeros = 8 - left.length - (right ? right.length : 0);
    const groups = left.concat(Array(zeros).fill('0'), right || []);
    for (const g of groups) {
      if (g === '' || g.length > 4 || /[^0-9a-f]/i.test(g)) {
        throw Error('not a valid IPv6 address: ' + ip);
      }
    }
    const bytes = [];
    for (const g of groups) {
      const value = parseInt(g, 16);
      bytes.push(value >> 8, value & 0xff);
    }
    return bytes;
  };

  // returns the record `i` (0 left, 1 right) of the node at `offset`,
  // laid out per the record size
  const nodeRecord = (db, recordSize, offset, i) => {
    switch (recordSize) {
      // 24 bits (3 bytes) per record
      case 24:
        return (db[offset + i * 3] << 16) |
          (db[offset + i * 3 + 1] << 8) | db[offset + i * 3 + 2];
      // 28 bits per record: the middle byte carries the top nibble of each
      case 28:
        return i === 0 ?
          ((db[offset + 3] & 0xf0) << 20) | (db[offset] << 16) |
            (db[offset + 1] << 8) | db[offset + 2] :
          ((db[offset + 3] & 0x0f) << 24) | (db[offset + 4] << 16) |
            (db[offset + 5] << 8) | db[offset + 6];
      // 32 bits (4 bytes) per record
      case 32:
        return new DataView(db.buffer, db.byteOffset + offset + i * 4, 4).getUint32(0);
      default:
        throw Error('unsupported MaxMind DB record size ' + recordSize);
    }
  };

  // -- public --

  const GeoIP2 = function(buffer) {
    if (!buffer) {
      throw Error('no GeoIP database provided');
    }

    this.db = new Uint8Array(buffer);
    this.cache = new Map();

    // the metadata holds no pointers, so it decodes with a zero base
    const meta = decode(this.db, 0, findMetadataStart(this.db), 0).value;
    if (!meta || [24, 28, 32].indexOf(meta.record_size) === -1) {
      throw Error('unsupported MaxMind DB record size ' + (meta && meta.record_size));
    }
    // derived details; worker.js validates its database against these
    meta.nodeByteSize = meta.record_size / 4;
    meta.searchTreeSection = meta.nodeByteSize * meta.node_count;
    meta.pointerBase = meta.searchTreeSection + DATA_SECTION_SEPARATOR_SIZE;
    this.metadata = meta;

    // the root of the ::/96 subtree, where IPv4 addresses live in an IPv6
    // database; walking there on every lookup would be waste
    this.ipv4Start = 0;
    if (meta.ip_version !== 4) {
      for (let node = 0, i = 0; i < 96 && node < meta.node_count; i++) {
        node = nodeRecord(this.db, meta.record_size, node * meta.nodeByteSize, 0);
        this.ipv4Start = node;
      }
    }
  };

  GeoIP2.prototype = {
    getMetadata() {
      return this.metadata;
    },

    getRecord(ip) {
      if (ip === undefined || ip === null) {
        return null;
      }

      const meta = this.metadata;
      const bytes = expandIP(ip);
      // each step consumes one bit; the walk stops at an empty subtree (0),
      // at a "no data" record (node_count) or on a data pointer
      let nodeNumber = bytes.length === 4 ? this.ipv4Start : 0;
      for (let i = 0; i < bytes.length * 8 && nodeNumber < meta.node_count; i++) {
        const bit = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
        nodeNumber = nodeRecord(this.db, meta.record_size, nodeNumber * meta.nodeByteSize, bit);
      }
      if (nodeNumber <= meta.node_count) {
        return null;
      }

      // a data pointer counts from the end of the search tree; the counted
      // offset includes the 16 separator bytes
      const pointer = nodeNumber - meta.node_count + meta.searchTreeSection;
      const cached = this.cache.get(pointer);
      if (cached) {
        return cached;
      }

      const {value} = decode(this.db, meta.pointerBase, pointer, 0);
      // a small FIFO cache keeps hot IPs from being decoded twice
      if (this.cache.size > 999) {
        this.cache.delete(this.cache.keys().next().value);
      }
      this.cache.set(pointer, value);
      return value;
    }
  };

  self.geoip = GeoIP2;
}
