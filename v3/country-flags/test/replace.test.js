// run with: node test/replace.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

// context.js only touches chrome at the top level to register listeners (the
// context-menu build itself is deferred), so a sandbox with no-op listeners
// and a stubbed i18n is enough to extract the replace() function
const noop = () => {};
const code = fs.readFileSync(path.join(root, 'context.js'), 'utf8');
const replace = vm.runInNewContext(code + '\n;replace', {
  console,
  URL,
  Error,
  encodeURIComponent,
  chrome: {
    i18n: {
      getUILanguage: () => 'en-US'
    },
    runtime: {
      onInstalled: {addListener: noop},
      onStartup: {addListener: noop},
      onMessage: {addListener: noop}
    },
    contextMenus: {
      onClicked: {addListener: noop}
    },
    action: {
      onClicked: {addListener: noop}
    }
  },
  utils: {},
  pp: {},
  services: {}
});

const tab = url => ({url});

let failed = 0;
const check = (name, got, expected) => {
  if (got !== expected) {
    failed += 1;
    console.error(`FAIL ${name}\n  got      ${got}\n  expected ${expected}`);
  }
};

const cases = [];
const add = (name, template, url, expected, obj) => cases.push(
  () => check(name, replace(template, tab(url), obj), expected)
);

// a URL carrying replacement-pattern sequences must survive verbatim
// (the samples use readable http(s) tab URLs so the URL-access guard stays
// out of the way)
const dirty = 'https://example.com/a$&b?q=$$x';
add('$& is not expanded', 'https://svc.com/s?u=[url]', dirty,
  'https://svc.com/s?u=' + dirty);
add("$$ stays literal", 'https://svc.com/s?u=[url]', 'https://example.com/a$$b',
  'https://svc.com/s?u=https://example.com/a$$b');
add("$` is not expanded", 'https://svc.com/s?u=[url]', 'https://example.com/pre$`post',
  'https://svc.com/s?u=https://example.com/pre$`post');
add("$' is not expanded", 'https://svc.com/s?u=[url]', "https://example.com/pre$'post",
  "https://svc.com/s?u=https://example.com/pre$'post");

// templates may repeat a placeholder
add('repeated [url]', 'https://svc.com/x?u=[url]&y=[url]', dirty,
  'https://svc.com/x?u=' + dirty + '&y=' + dirty);

// percent-encoded variants behave the same
add('encoded [url]', 'https://svc.com/s?u=%5Burl%5D', dirty,
  'https://svc.com/s?u=' + dirty);
add('repeated encoded [url]', 'https://svc.com/x?u=%5Burl%5D&y=%5Burl%5D', dirty,
  'https://svc.com/x?u=' + dirty + '&y=' + dirty);

// [enurl] is percent-encoded; "$" has no chance to act as a pattern
add('[enurl]', 'https://svc.com/s?u=[enurl]', dirty,
  'https://svc.com/s?u=' + encodeURIComponent(dirty));
add('repeated [enurl]', 'https://svc.com/x?u=[enurl]&y=[enurl]', dirty,
  'https://svc.com/x?u=' + encodeURIComponent(dirty) + '&y=' + encodeURIComponent(dirty));

// [curl] keeps the path only; the path may contain pattern sequences
const curlUrl = 'https://example.com/a$&b?q=1#frag';
add('[curl] with $&', 'https://svc.com/c?u=[curl]', curlUrl,
  'https://svc.com/c?u=https://example.com/a$&b');
add('repeated [curl]', 'https://svc.com/x?u=[curl]&y=[curl]', curlUrl,
  'https://svc.com/x?u=https://example.com/a$&b&y=https://example.com/a$&b');

// [host] and [lang] sanity (hostnames cannot contain "$")
add('[host]', 'https://svc.com/w?h=[host]&h=[host]', 'https://example.com/p?x=1',
  'https://svc.com/w?h=example.com&h=example.com');
add('[lang]', 'https://svc.com/t?l=[lang]', 'https://example.com/',
  'https://svc.com/t?l=en-US');

// [ip] uses the resolved IP and still throws when there is none
add('repeated [ip]', 'https://svc.com/i?ip=[ip]&ip=[ip]', 'https://example.com/',
  'https://svc.com/i?ip=1.2.3.4&ip=1.2.3.4', {ip: '1.2.3.4'});
cases.push(() => {
  try {
    replace('https://svc.com/i?ip=[ip]', tab('https://example.com/'), null);
    failed += 1;
    console.error('FAIL [ip] without obj did not throw');
  }
  catch (e) {
    check('[ip] throw message', e.message, 'cannot find IP address');
  }
});

// pages whose URL the extension cannot read (chrome://, the Web Store, other
// extensions — tab.url arrives as undefined) must produce a friendly error
// instead of interpolating the string "undefined" into the target; only
// templates that actually consume a tab-derived value throw
const inaccessible = [
  ['[url] on an unreadable page', 'https://svc.com/s?u=[url]'],
  ['[enurl] on an unreadable page', 'https://svc.com/s?u=[enurl]'],
  ['[host] on an unreadable page', 'https://svc.com/w?h=[host]'],
  ['[curl] on an unreadable page', 'https://svc.com/c?u=[curl]']
];
cases.push(() => {
  for (const t of [tab(undefined), tab('')]) {
    for (const [name, template] of inaccessible) {
      try {
        replace(template, t, {ip: '1.2.3.4'});
        failed += 1;
        console.error(`FAIL ${name} (url: ${t.url}) did not throw`);
      }
      catch (e) {
        check(`${name} (url: ${t.url})`, e.message, 'cannot access the URL of this page');
      }
    }
  }
  // plain http(s) URLs must keep working through the guard
  check('guard passes https through', replace('https://svc.com/s?u=[url]', tab('https://example.com/'), null), 'https://svc.com/s?u=https://example.com/');
});

// services without a tab-derived placeholder must keep working on pages
// whose URL the extension cannot read ("What is my IP" regression guard)
cases.push(() => {
  for (const t of [tab(undefined), tab(''), tab('chrome://settings/'), tab('file:///tmp/x')]) {
    check('placeholder-free on an unreadable page',
      replace('https://webbrowsertools.com/ip-address/', t, null),
      'https://webbrowsertools.com/ip-address/');
  }
  // [ip] comes from the session record, not from tab.url
  check('[ip] on an unreadable page',
    replace('https://svc.com/i?ip=[ip]', tab(undefined), {ip: '1.2.3.4'}),
    'https://svc.com/i?ip=1.2.3.4');
});

// a readable non-http(s) URL (file:// with granted file access, the
// extension's own pages) interpolates as-is; [host] yields an empty hostname.
// There is deliberately no scheme check: the guard answers "is the URL
// readable", not "is it http(s)"
cases.push(() => {
  check('[url] on a file:// tab',
    replace('https://svc.com/s?u=[url]', tab('file:///home/u/a b.txt'), null),
    'https://svc.com/s?u=file:///home/u/a b.txt');
  check('[enurl] on a file:// tab',
    replace('https://svc.com/s?u=[enurl]', tab('file:///home/u/a b.txt'), null),
    'https://svc.com/s?u=' + encodeURIComponent('file:///home/u/a b.txt'));
  check('[curl] on a file:// tab',
    replace('https://svc.com/s?u=[curl]', tab('file:///home/u/a b.txt?q=1'), null),
    'https://svc.com/s?u=file:///home/u/a b.txt');
  check('[host] on a file:// tab',
    replace('https://svc.com/w?h=[host]', tab('file:///home/u/a.txt'), null),
    'https://svc.com/w?h=');
  check('[url] on a readable non-http(s) URL',
    replace('https://svc.com/s?u=[url]', tab('about:blank'), null),
    'https://svc.com/s?u=about:blank');
});

// "post:" templates are rewritten into the internal form poster; the
// placeholders inside the data still run through the regular substitution
const poster = (href, data) => 'data/post/index.html?href=' +
  encodeURIComponent(href) + '&data=' + encodeURIComponent(data);

add('post: bundled template', 'post:[["host", "[host]"]]@https://www.ipaddressguide.com/traceroute',
  'https://example.com/p?x=1',
  poster('https://www.ipaddressguide.com/traceroute', '[["host", "example.com"]]'));
add('post: [enurl] inside data', 'post:[["url", "[enurl]"]]@https://svc.com/h', 'https://example.com/a b',
  poster('https://svc.com/h', '[["url", "https://example.com/a b"]]'));
add('post: repeated [ip] in data', 'post:[["host", "[ip]"], ["x", "[ip]"]]@https://svc.com/p', 'https://example.com/',
  poster('https://svc.com/p', '[["host", "9.9.9.9"], ["x", "9.9.9.9"]]'), {ip: '9.9.9.9'});

// "@" characters in the data or the href must not truncate either part
add('post: literal @ in data', 'post:[["a", "b@c"]]@https://svc.com/p', 'https://example.com/',
  poster('https://svc.com/p', '[["a", "b@c"]]'));
add('post: @ in userinfo', 'post:[["a", "b"]]@https://u:p@svc.com/p', 'https://example.com/',
  poster('https://u:p@svc.com/p', '[["a", "b"]]'));

const rejects = [
  ['post: without separator', 'post:[["a", "b"]]', 'malformed post template'],
  ['post: non-http href', 'post:[["a", "b"]]@javascript:alert(1)', 'malformed post template'],
  ['post: missing href', 'post:[["a", "b"]]@', 'malformed post template'],
  ['post: malformed JSON', 'post:not-json@https://svc.com/', 'malformed post data'],
  ['post: flat array', 'post:[1, 2]@https://svc.com/', 'malformed post data'],
  ['post: triple field', 'post:[["a", "b", "c"]]@https://svc.com/', 'malformed post data']
];
cases.push(() => {
  for (const [name, template, message] of rejects) {
    try {
      replace(template, tab('https://example.com/'), {ip: '1.2.3.4'});
      failed += 1;
      console.error(`FAIL ${name} did not throw`);
    }
    catch (e) {
      check(name, e.message, message);
    }
  }
});

// a missing [ip] value is still detected through the post: data
cases.push(() => {
  try {
    replace('post:[["host", "[ip]"]]@https://svc.com/p', tab('https://example.com/'), null);
    failed += 1;
    console.error('FAIL post: [ip] without obj did not throw');
  }
  catch (e) {
    check('post: [ip] throw message', e.message, 'cannot find IP address');
  }
});

cases.forEach(run => run());
console.log(`${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
