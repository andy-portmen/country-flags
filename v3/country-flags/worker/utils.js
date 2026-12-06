const utils = {};
utils.isPrivate = ip => {
  if (typeof ip !== 'string') {
    return false;
  }
  // URL hostnames arrive bracketed; strip the brackets before parsing
  const s = ip.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (/^localhost$/i.test(s) || s.toLowerCase().endsWith('.localhost')) {
    return true;
  }
  try {
    let addr = ipaddr.parse(s);
    // normalize IPv4-mapped IPv6 to plain IPv4 before classifying
    if (addr.kind() === 'ipv6' && addr.range() === 'ipv4Mapped') {
      addr = addr.toIPv4Address();
    }
    return utils.isPrivate.NON_PUBLIC.includes(addr.range());
  }
  catch (e) {
    return false; // hostnames and malformed input are not private IPs
  }
};
// ipaddr.js range names that must never be treated as public; everything
// else (unicast, teredo, 6to4, ...) goes through the geo lookup
utils.isPrivate.NON_PUBLIC = [
  'unspecified',
  'broadcast',
  'multicast',
  'linkLocal',
  'loopback',
  'private',
  'reserved',
  'carrierGradeNat',
  'uniqueLocal',
  'deprecatedSiteLocal'
];

utils.notify = e => chrome.notifications.create({
  type: 'basic',
  iconUrl: '/data/icons/48.png',
  title: 'Country Flags & IP Whois',
  message: e.message || e
}, id => setTimeout(chrome.notifications.clear, 3000, id));

utils.translate = id => chrome.i18n.getMessage(id) || id;
