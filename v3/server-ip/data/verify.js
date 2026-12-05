'use strict';

// the callback consumes lastError: when the worker is unreachable (e.g. an
// orphaned content script left behind by an extension reload) the failure
// must not surface as an unhandled promise rejection
chrome.runtime.sendMessage({
  cmd: 'verify'
}, () => chrome.runtime.lastError);
