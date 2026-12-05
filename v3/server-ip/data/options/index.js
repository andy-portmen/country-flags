'use strict';

const toast = document.getElementById('toast');
let tid;
const showToast = (text, color = '', delay = 750) => {
  clearTimeout(tid);
  toast.style.color = color;
  toast.textContent = text;
  tid = window.setTimeout(() => toast.textContent = '', delay);
};

// each list is a comma-separated set of host patterns; "*.example.com" covers
// the host and all of its subdomains, anything else is matched literally
const hostRe = /^(?:\*\.)?[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?)*$/;
const toPatterns = list => list.split(/[\s,]+/).map(s => s.toLowerCase()).filter(s => s);
// non-ASCII (IDN) entries are converted to punycode, the form URL.hostname
// reports so that the worker can match them; port and path are dropped by the
// parser. What cannot be converted stays as-is and is reported as invalid
const toASCII = pattern => {
  if (/^[\x00-\x7f]*$/.test(pattern)) {
    return pattern;
  }
  const wildcard = pattern.startsWith('*.');
  try {
    const host = new URL('http://' + (wildcard ? pattern.slice(2) : pattern)).hostname;
    return (wildcard ? '*.' + host : host);
  }
  catch (e) {
    return pattern;
  }
};
const invalid = (name, patterns) => patterns
  .filter(pattern => hostRe.test(pattern) === false)
  .map(pattern => `${name}: "${pattern}" is not a valid host name`);

chrome.storage.local.get({
  'info': 'https://isc.sans.edu/ipinfo.html?ip=[ip]',
  'char': 7,
  'uppercase': true,
  'ip-css': '',
  'whitelist': '',
  'blacklist': ''
}, prefs => {
  document.getElementById('info').value = prefs.info;
  document.getElementById('char').value = prefs.char;
  document.getElementById('uppercase').checked = prefs.uppercase;
  document.getElementById('ip-css').value = prefs['ip-css'];
  document.getElementById('whitelist').value = prefs.whitelist;
  document.getElementById('blacklist').value = prefs.blacklist;
});

document.getElementById('save').addEventListener('click', () => {
  const whitelist = document.getElementById('whitelist');
  const blacklist = document.getElementById('blacklist');
  const whitePatterns = toPatterns(whitelist.value).map(toASCII);
  const blackPatterns = toPatterns(blacklist.value).map(toASCII);
  const whiteErrors = invalid('Whitelist', whitePatterns);
  const blackErrors = invalid('Blacklist', blackPatterns);

  whitelist.style.borderColor = whiteErrors.length ? 'red' : '';
  blacklist.style.borderColor = blackErrors.length ? 'red' : '';

  if (whiteErrors.length || blackErrors.length) {
    showToast(whiteErrors.concat(blackErrors).join(' | '), 'red', 4000);
    return;
  }

  const white = whitePatterns.join(', ');
  const black = blackPatterns.join(', ');
  // display the stored (punycode) form
  whitelist.value = white;
  blacklist.value = black;
  chrome.storage.local.set({
    'info': document.getElementById('info').value || 'https://isc.sans.edu/ipinfo.html?ip=[ip]',
    'char': Math.max(3, Math.min(20, Number(document.getElementById('char').value))),
    'uppercase': document.getElementById('uppercase').checked,
    'ip-css': document.getElementById('ip-css').value,
    'whitelist': white,
    'blacklist': black
  }, () => showToast('Options Saved!'));
});

// reset
document.getElementById('reset').addEventListener('click', e => {
  if (e.detail === 1) {
    showToast('Double-click to reset!');
  }
  else {
    localStorage.clear();
    chrome.storage.local.clear(() => {
      chrome.runtime.reload();
      window.close();
    });
  }
});
// support
document.getElementById('support').addEventListener('click', () => chrome.tabs.create({
  url: chrome.runtime.getManifest().homepage_url + '&rd=donate'
}));
