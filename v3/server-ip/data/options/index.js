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
const toPatterns = list => list.split(',').map(s => s.trim().toLowerCase()).filter(s => s);
const invalid = (name, list) => toPatterns(list)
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
  const whiteErrors = invalid('Whitelist', whitelist.value);
  const blackErrors = invalid('Blacklist', blacklist.value);

  whitelist.style.borderColor = whiteErrors.length ? 'red' : '';
  blacklist.style.borderColor = blackErrors.length ? 'red' : '';

  if (whiteErrors.length || blackErrors.length) {
    showToast(whiteErrors.concat(blackErrors).join(' | '), 'red', 4000);
    return;
  }

  chrome.storage.local.set({
    'info': document.getElementById('info').value || 'https://isc.sans.edu/ipinfo.html?ip=[ip]',
    'char': Math.max(3, Math.min(20, Number(document.getElementById('char').value))),
    'uppercase': document.getElementById('uppercase').checked,
    'ip-css': document.getElementById('ip-css').value,
    'whitelist': whitelist.value,
    'blacklist': blacklist.value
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
