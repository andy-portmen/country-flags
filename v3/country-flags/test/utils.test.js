// run with: node test/utils.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const ipaddr = require(path.join(root, 'worker', 'vendor', 'ipaddr.js'));

// utils.js only touches chrome inside function bodies, so evaluating it in a
// sandbox that provides the vendored ipaddr.js is enough
const code = fs.readFileSync(path.join(root, 'worker', 'utils.js'), 'utf8');
const utils = vm.runInNewContext(code + '\n;utils', {ipaddr});

const isPrivate = [
  // RFC 1918
  '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255',
  '192.168.0.1', '192.168.255.255',
  // loopback and this-network
  '127.0.0.1', '127.255.255.254', '0.0.0.0', '0.1.2.3',
  // link-local
  '169.254.1.1',
  // CGNAT
  '100.64.0.1', '100.100.100.100', '100.127.255.255',
  // TEST-NETs, benchmarking, multicast, reserved, broadcast
  '192.0.2.1', '198.51.100.7', '203.0.113.1',
  '198.18.0.1', '198.19.255.255',
  '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
  // IPv6 loopback and unspecified (canonical and expanded forms)
  '::1', '::', '0:0:0:0:0:0:0:1',
  '0000:0000:0000:0000:0000:0000:0000:0001',
  // ULA fc00::/7
  'fc00::1', 'fd00::1', 'fd12:3456::1',
  // link-local fe80::/10
  'fe80::1', 'fe90::1', 'febf::1',
  // deprecated site-local
  'fec0::1',
  // documentation
  '2001:db8::1',
  // mapped IPv6 carrying a private IPv4 (dotted and hex forms)
  '::ffff:10.0.0.1', '::ffff:0a00:1', '::ffff:172.16.0.1', '::ffff:192.168.0.1',
  // zone index and bracketed URL hostnames
  'fe80::1%eth0', '[::1]', '[fe80::1]', ' [::1] ',
  // names that resolve to loopback (RFC 6761)
  'localhost', 'LOCALHOST', 'foo.localhost'
];

const notPrivate = [
  // public unicast
  '8.8.8.8', '1.1.1.1', '9.9.9.9',
  // CGNAT boundaries
  '100.63.255.255', '100.128.0.1',
  // 172.16/12 boundaries
  '172.15.255.255', '172.32.0.0',
  // public IPv6
  '2606:4700::1', '2001:4860:4860::8888', '2600::1',
  // mapped IPv6 carrying a public IPv4
  '::ffff:8.8.8.8', '::ffff:0808:0808',
  // regular global unicast; was hardcoded as private before
  'd0::11',
  // hostnames and malformed input must not count as private
  'example.com', '10.1.2.3.example.com',
  '10.1.2.999', '10.1.2.3.4',
  // octal/hex IPv4 notations must not resolve to private ranges
  '010.1.2.3', '0010.0xa5.1.1',
  '', '   ',
  undefined, null, 123, true
];

let failed = 0;
const check = (ip, expected) => {
  const got = utils.isPrivate(ip);
  if (got !== expected) {
    failed += 1;
    console.error(`FAIL isPrivate(${JSON.stringify(ip)}) = ${got}, expected ${expected}`);
  }
};
notPrivate.forEach(ip => check(ip, false));
isPrivate.forEach(ip => check(ip, true));

const total = notPrivate.length + isPrivate.length;
console.log(`${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
