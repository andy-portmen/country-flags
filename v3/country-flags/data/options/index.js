/* global services, Sortable */
'use strict';

const _ = id => chrome.i18n.getMessage(id);
const info = document.getElementById('status');

document.documentElement.lang = chrome.i18n.getUILanguage();

// tabs; the initial state (selected tab and hidden panels) is rendered in the
// HTML and corrected from location.hash before first paint. Inactive panels
// use hidden="until-found", so find-in-page can still reveal them.
const tabs = [...document.querySelectorAll('[role=tab]')];
const panels = [...document.querySelectorAll('[role=tabpanel]')];
const tabOf = panel => document.getElementById(panel.getAttribute('aria-labelledby'));
const panelOf = tab => panels.find(p => p.getAttribute('aria-labelledby') === tab.id);

const select = (tab, focus = false) => {
  tabs.forEach(t => {
    const selected = t === tab;
    t.setAttribute('aria-selected', selected);
    t.tabIndex = selected ? 0 : -1;
    if (selected) {
      panelOf(t).removeAttribute('hidden');
    }
    else {
      panelOf(t).setAttribute('hidden', 'until-found');
    }
  });
  history.replaceState(null, '', '#' + tab.id.replace(/^tab-/, ''));
  if (focus) {
    tab.focus();
  }
  tab.scrollIntoView({
    block: 'nearest',
    inline: 'nearest'
  });
};

const selectFromHash = () => {
  const tab = tabs.find(t => t.id === 'tab-' + location.hash.slice(1));
  if (tab) {
    select(tab);
  }
};
window.addEventListener('hashchange', selectFromHash);
// initial roving tabindex; selectFromHash() may override it below
tabs.forEach(t => t.tabIndex = t.getAttribute('aria-selected') === 'true' ? 0 : -1);
selectFromHash();

const tablist = document.querySelector('[role=tablist]');
tablist.addEventListener('click', e => {
  const tab = e.target.closest('[role=tab]');
  if (tab) {
    select(tab);
  }
});
// roving tabindex; selection follows focus
tablist.addEventListener('keydown', e => {
  const current = tabs.findIndex(t => t.getAttribute('aria-selected') === 'true');
  const step = {
    ArrowRight: 1,
    ArrowDown: 1,
    ArrowLeft: -1,
    ArrowUp: -1
  }[e.key];
  let next = null;
  if (step) {
    next = (current + step + tabs.length) % tabs.length;
  }
  else if (e.key === 'Home') {
    next = 0;
  }
  else if (e.key === 'End') {
    next = tabs.length - 1;
  }
  if (next === null) {
    return;
  }
  e.preventDefault();
  select(tabs[next], true);
});
// find-in-page revealing a hidden panel must bring the tab state back in sync
document.addEventListener('beforematch', e => {
  const panel = e.target.closest('[role=tabpanel]');
  if (panel) {
    select(tabOf(panel));
  }
});

// sortable
const sortable = new Sortable(document.getElementById('entries'), {
  animation: 150,
  handle: '.move'
});

// keyboard alternative to drag-and-drop; like dragging, the new order is
// only stored when the options are saved
document.getElementById('entries').addEventListener('keydown', e => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') {
    return;
  }
  const handle = e.target.closest('.move');
  if (!handle) {
    return;
  }
  const li = handle.closest('li');
  const other = e.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
  if (other) {
    li.parentNode.insertBefore(li, e.key === 'ArrowUp' ? other : other.nextElementSibling);
    handle.focus();
  }
  e.preventDefault();
});

const native = callback => chrome.runtime.sendNativeMessage('com.add0n.node', {
  cmd: 'version'
}, callback);
document.getElementById('dns').addEventListener('change', ({target}) => {
  if (target.checked) {
    chrome.permissions.request({
      permissions: ['nativeMessaging']
    }, granted => {
      if (granted) {
        native(response => {
          if (response) {
            return chrome.storage.local.set({
              dns: true
            });
          }
          target.checked = false;
          chrome.tabs.create({
            url: '/data/helper/index.html'
          });
        });
      }
      else {
        target.checked = false;
      }
    });
  }
  else {
    chrome.storage.local.set({
      dns: false
    });
  }
});

chrome.storage.local.get({
  dns: false
}, prefs => document.getElementById('dns').checked = prefs.dns);

// preferences
const saveButton = document.getElementById('save');
// it stays disabled until restore completed; a click before the async storage
// reads finished would store the blank form over the real values
function save() {
  const delay = Number(document.getElementById('display-delay').value);
  const prefs = services.names.reduce((p, c) => {
    p[c] = document.getElementById(c).value;
    return p;
  }, {});

  chrome.storage.local.set(Object.assign(prefs, {
    'sorting': sortable.toArray(),
    'custom-cmd-1-title': document.getElementById('custom-cmd-1-title').value,
    'custom-cmd-2-title': document.getElementById('custom-cmd-2-title').value,
    'custom-cmd-3-title': document.getElementById('custom-cmd-3-title').value,
    'custom-cmd-4-title': document.getElementById('custom-cmd-4-title').value,
    'custom-cmd-5-title': document.getElementById('custom-cmd-5-title').value,
    'custom-command': document.getElementById('custom-command').value,
    'display-delay': Math.min(600, Math.max(0, delay || 0)),
    'page-action-type': document.getElementById('page-action-type').value,
    'observer-types': document.getElementById('subframes').checked ? ['main_frame', 'sub_frame'] : ['main_frame']
  }), () => {
    if (document.getElementById('dns').checked) {
      native(response => {
        if (!response) {
          chrome.tabs.create({
            url: '/data/helper/index.html'
          });
          document.getElementById('custom-command').value = '';
          chrome.storage.local.set({
            'custom-command': ''
          });
        }
      });
    }

    const prefs = services.menuitems().reduce((p, c) => {
      p[c] = document.getElementById(c).checked;
      return p;
    }, {});
    chrome.storage.local.set(Object.assign(prefs, {
      'open-in-background': document.getElementById('open-in-background').checked,
      'open-adjacent': document.getElementById('open-adjacent').checked,
      'faqs': document.getElementById('faqs').checked,
      'show-from-cache': document.getElementById('show-from-cache').checked,
      'other-services': document.getElementById('other-services').checked
    }), () => {
      chrome.contextMenus.removeAll(() => {
        chrome.runtime.sendMessage({
          method: 'contexts'
        });
        info.textContent = _('optionsMSG');
        setTimeout(() => info.textContent = '', 750);
      });
    });
  });
}

// each of the four restore reads runs its own async storage callback; the
// button must stay disabled until all of them completed, otherwise a click
// after the first one would store the still-blank form over the real values
let restoring = 4;
const restored = () => {
  if (--restoring === 0) {
    saveButton.disabled = false;
  }
};

function restore() {
  chrome.storage.local.get(Object.assign({
    'custom-cmd-1-title': '',
    'custom-cmd-2-title': '',
    'custom-cmd-3-title': '',
    'custom-cmd-4-title': '',
    'custom-cmd-5-title': '',
    'custom-command': '',
    'display-delay': 0.2,
    'page-action-type': 'host'
  }, services.urls), prefs => {
    Object.entries(prefs).forEach(([key, value]) => document.getElementById(key).value = value);
    restored();
  });

  const prefs = services.menuitems().reduce((p, c) => {
    p[c] = services.default(c);
    return p;
  }, {});
  chrome.storage.local.get(Object.assign(prefs, {
    'open-in-background': false,
    'open-adjacent': true,
    'faqs': true,
    'show-from-cache': false,
    'other-services': true
  }), prefs => {
    Object.entries(prefs).forEach(([key, value]) => document.getElementById(key).checked = value);
    restored();
  });
  chrome.storage.local.get({
    'observer-types': ['main_frame']
  }, prefs => {
    document.getElementById('subframes').checked = prefs['observer-types'].indexOf('sub_frame') !== -1;
    restored();
  });

  chrome.storage.local.get({
    sorting: []
  }, prefs => {
    sortable.sort(prefs.sorting);
    restored();
  });
}
document.addEventListener('DOMContentLoaded', restore);
saveButton.addEventListener('click', save);
// reset
document.getElementById('reset').addEventListener('click', e => {
  if (e.detail === 1) {
    info.textContent = _('optionsResetHint');
    window.setTimeout(() => info.textContent = '', 750);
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
  url: chrome.runtime.getManifest().homepage_url + '?rd=donate'
}));
// localization
[...document.querySelectorAll('[data-i18n]')].forEach(e => {
  const value = e.dataset.value;
  const message = chrome.i18n.getMessage(e.dataset.i18n);
  if (value) {
    // data-value may name multiple attributes ("placeholder,aria-label")
    value.split(',').forEach(v => e.setAttribute(v.trim(), message));
  }
  else {
    e.textContent = message;
  }
});
document.getElementById('export').addEventListener('click', async () => {
  const prefs = await chrome.storage.local.get(null);
  const text = JSON.stringify(prefs, null, '  ');
  const blob = new Blob([text], {type: 'application/json'});
  const objectURL = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), {
    href: objectURL,
    type: 'application/json',
    download: 'country-flags-preferences.json'
  }).dispatchEvent(new MouseEvent('click'));
  setTimeout(() => URL.revokeObjectURL(objectURL));
});
// import preferences; files from untrusted sources must not be able to inject
// arbitrary storage keys, so everything is checked against this allow-list.
// Unknown keys are dropped; a known key with an unexpected type or an
// out-of-range value aborts the whole import (nothing gets written)
const IMPORT_SIZE = 1e6; // storage.local quota is about 10MB; a real export is a few KB
const IMPORT_SCHEMA = Object.assign(Object.create(null),
  Object.fromEntries(Object.entries(services.urls).map(([key]) => [key, {
    type: 'string',
    max: 2048
  }])),
  Object.fromEntries(services.menuitems().map(key => [key, {type: 'boolean'}])), {
    'custom-cmd-1-title': {type: 'string', max: 128},
    'custom-cmd-2-title': {type: 'string', max: 128},
    'custom-cmd-3-title': {type: 'string', max: 128},
    'custom-cmd-4-title': {type: 'string', max: 128},
    'custom-cmd-5-title': {type: 'string', max: 128},
    // security-sensitive; both require an explicit confirmation on import
    'custom-command': {type: 'string', max: 2048},
    'dns': {type: 'boolean'},
    'display-delay': {type: 'number', min: 0, max: 600},
    'page-action-type': {
      type: 'enum',
      values: ['ip-host', 'host', 'options-page', 'display-tooltip', 'copy-tooltip']
    },
    'observer-types': {type: 'array', min: 1, values: ['main_frame', 'sub_frame']},
    'sorting': {type: 'array', values: services.names},
    'open-in-background': {type: 'boolean'},
    'open-adjacent': {type: 'boolean'},
    'faqs': {type: 'boolean'},
    'show-from-cache': {type: 'boolean'},
    'other-services': {type: 'boolean'},
    'periodInMinutes': {type: 'number', min: 0.5, max: 10080},
    'last-update': {type: 'number', min: 0},
    'width': {type: 'number', min: 1, max: 8000},
    'height': {type: 'number', min: 1, max: 8000},
    'left': {type: 'number', min: -100000, max: 100000},
    'top': {type: 'number', min: -100000, max: 100000},
    'window.width': {type: 'number', min: 1, max: 8000},
    'window.height': {type: 'number', min: 1, max: 8000},
    'window.left': {type: 'number', min: -100000, max: 100000},
    'window.top': {type: 'number', min: -100000, max: 100000}
  });

const check = (rule, value) => {
  switch (rule.type) {
    case 'string':
      return typeof value === 'string' && (rule.max === undefined || value.length <= rule.max);
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) &&
        (rule.min === undefined || value >= rule.min) &&
        (rule.max === undefined || value <= rule.max);
    case 'enum':
      return rule.values.indexOf(value) !== -1;
    case 'array':
      return Array.isArray(value) && value.length >= (rule.min || 0) &&
        value.every(v => rule.values.indexOf(v) !== -1);
  }
};

const validate = json => {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw Error(_('optionsImportInvalid'));
  }
  const clean = {};
  const dropped = [];
  for (const [key, value] of Object.entries(json)) {
    if (Object.hasOwn(IMPORT_SCHEMA, key) === false) {
      dropped.push(key);
    }
    else if (check(IMPORT_SCHEMA[key], value) === false) {
      throw Error(chrome.i18n.getMessage('optionsImportKey', key));
    }
    else {
      clean[key] = value;
    }
  }
  return {clean, dropped};
};

const flash = (message, period = 3000) => {
  info.textContent = message;
  setTimeout(() => info.textContent = '', period);
};

document.getElementById('import').addEventListener('click', () => {
  const input = document.createElement('input');
  input.style.display = 'none';
  input.type = 'file';
  input.accept = '.json';
  input.acceptCharset = 'utf-8';
  document.body.appendChild(input);
  input.initialValue = input.value;
  input.onchange = () => {
    const file = input.value !== input.initialValue ? input.files[0] : null;
    input.remove();
    if (!file) {
      return;
    }
    if (file.size > IMPORT_SIZE) {
      return flash(_('optionsImportSize'));
    }
    const reader = new FileReader();
    reader.onloadend = async () => {
      try {
        if (reader.error) {
          throw Error(_('optionsImportInvalid'));
        }
        let json;
        try {
          json = JSON.parse(reader.result);
        }
        catch (e) {
          throw Error(_('optionsImportInvalid'));
        }
        const {clean, dropped} = validate(json);
        if (dropped.length) {
          console.warn('skipped unknown keys', dropped);
        }
        // native DNS and the custom command are consent-gated in the UI;
        // never apply them silently from an imported file
        const armed = [];
        if (clean.dns === true) {
          armed.push(_('optionsNative'));
        }
        if (clean['custom-command']) {
          armed.push(clean['custom-command']);
        }
        if (armed.length) {
          const granted = confirm(chrome.i18n.getMessage('optionsImportSensitive', armed.join('\n')));
          if (!granted) {
            if (clean.dns === true) {
              delete clean.dns;
            }
            if (clean['custom-command']) {
              delete clean['custom-command'];
            }
          }
        }
        if (Object.keys(clean).length === 0) {
          return flash(_('optionsImportEmpty'));
        }
        await chrome.storage.local.set(clean);
        flash(_('optionsMSG'), 750);
        chrome.runtime.reload();
      }
      catch (e) {
        console.warn('import', e);
        flash(e.message || _('optionsImportInvalid'));
      }
    };
    reader.readAsText(file, 'utf-8');
  };
  input.click();
});
