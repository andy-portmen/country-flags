'use strict';

const toast = document.getElementById('toast');
let tid;
const showToast = (text, color = '', delay = 750) => {
  clearTimeout(tid);
  toast.style.color = color;
  toast.textContent = text;
  tid = window.setTimeout(() => toast.textContent = '', delay);
};

// both branches run the same URL parse so ASCII and IDN input behave alike;
// a pasted scheme is stripped first, otherwise "http://münchen.de" would
// parse as host "http" and silently replace the intended entry. The parser
// converts non-ASCII (IDN) entries to punycode, the form URL.hostname
// reports so that the worker can match them; port, path and userinfo are
// dropped. What cannot be converted stays as-is and is reported as invalid.
// URL.hostname preserves trailing dots ("example.com.") which the worker's
// filter could never match, so they are stripped on both branches
const toASCII = pattern => {
  const trim = s => s.replace(/\.+$/g, '');
  const bare = pattern.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const wildcard = bare.startsWith('*.');
  try {
    // an empty authority (e.g. "http://:8080") is a parse failure for the
    // special http scheme, so hostname is always non-empty here
    const host = new URL('http://' + (wildcard ? bare.slice(2) : bare)).hostname;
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
  'blacklist': '',
  'click': 'info',
  'flag-icon': false
}, prefs => {
  document.getElementById('info').value = prefs.info;
  document.getElementById('uppercase').checked = prefs.uppercase;
  document.getElementById('ip-css').value = prefs['ip-css'];
  document.getElementById('whitelist').value = prefs.whitelist;
  document.getElementById('blacklist').value = prefs.blacklist;
  document.getElementById('click').value = prefs.click;
  document.getElementById('flag-icon').checked = prefs['flag-icon'];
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

  // the scalar prefs are independent of the lists and stay saved even when a
  // list entry is invalid; only the lists themselves are held back
  chrome.storage.local.set({
    'info': document.getElementById('info').value || 'https://webbrowsertools.com/whois-lookup/?query=[url]',
    'uppercase': document.getElementById('uppercase').checked,
    'ip-css': document.getElementById('ip-css').value,
    'click': document.getElementById('click').value,
    'flag-icon': document.getElementById('flag-icon').checked
  }, () => {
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
      'whitelist': white,
      'blacklist': black
    }, () => showToast('Options Saved!'));
  });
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
