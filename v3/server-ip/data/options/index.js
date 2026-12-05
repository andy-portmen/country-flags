'use strict';

const toast = document.getElementById('toast');
let tid;
const showToast = (text, color = '', delay = 750) => {
  clearTimeout(tid);
  toast.style.color = color;
  toast.textContent = text;
  tid = window.setTimeout(() => toast.textContent = '', delay);
};

// non-ASCII (IDN) entries are converted to punycode, the form URL.hostname
// reports so that the worker can match them; port and path are dropped by the
// parser. What cannot be converted stays as-is and is reported as invalid.
// URL.hostname preserves trailing dots ("example.com.") which the worker's
// filter could never match, so they are stripped on both branches
const toASCII = pattern => {
  const trim = s => s.replace(/\.+$/g, '');
  if (/^[\x00-\x7f]*$/.test(pattern)) {
    return trim(pattern);
  }
  const wildcard = pattern.startsWith('*.');
  try {
    const host = new URL('http://' + (wildcard ? pattern.slice(2) : pattern)).hostname;
    return trim(wildcard ? '*.' + host : host);
  }
  catch (e) {
    return pattern;
  }
};
const invalid = (name, patterns) => {
  const bad = [...new Set(patterns.filter(pattern => hostRe.test(pattern) === false))];
  return bad.length === 0 ? [] : [`${name}: ${bad.map(pattern => `"${pattern}"`).join(', ')} ${bad.length === 1 ? 'is not a valid host name' : 'are not valid host names'}`];
};

chrome.storage.local.get({
  'info': 'https://webbrowsertools.com/whois-lookup/?query=[url]',
  'uppercase': true,
  'ip-css': '',
  'whitelist': '',
  'blacklist': ''
}, prefs => {
  document.getElementById('info').value = prefs.info;
  document.getElementById('uppercase').checked = prefs.uppercase;
  document.getElementById('ip-css').value = prefs['ip-css'];
  document.getElementById('whitelist').value = prefs.whitelist;
  document.getElementById('blacklist').value = prefs.blacklist;
});

// the lists are comma-separated so they must not contain new lines; typed
// Enters are blocked and pasted line breaks are collapsed to spaces
for (const id of ['whitelist', 'blacklist']) {
  const box = document.getElementById(id);
  box.addEventListener('keydown', e => e.key === 'Enter' && e.preventDefault());
  box.addEventListener('input', () => {
    if (/[\r\n]/.test(box.value)) {
      box.value = box.value.replace(/[\r\n]+/g, ' ');
    }
  });
}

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
    'info': document.getElementById('info').value || 'https://webbrowsertools.com/whois-lookup/?query=[url]',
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
