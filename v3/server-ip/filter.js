'use strict';

// site filter vocabulary shared by worker.js and the options page;
// context-specific code (chrome.*, DOM) stays out of this file

// each list is a comma-separated set of host patterns; "*.example.com" covers
// the host and all of its subdomains, anything else is matched literally
const hostRe = /^(?:\*\.)?[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?)*$/;
const toPatterns = list => String(list || '').split(/[\s,]+/).map(s => s.toLowerCase())
  .filter(s => s);
const hostMatch = (pattern, hostname) => {
  if (pattern.startsWith('*.')) {
    const base = pattern.slice(2);
    return hostname === base || hostname.endsWith('.' + base);
  }
  return hostname === pattern;
};

// URL.hostname keeps trailing dots ("example.com.") which would never match a
// list entry, so the worker compares hostnames through this helper; `\.+$`
// covers pathological inputs like "example.com.." that URL also preserves
const urlHostname = url => {
  try {
    return (new URL(url)).hostname.toLowerCase().replace(/\.+$/g, '');
  }
  catch (e) {
    return '';
  }
};
