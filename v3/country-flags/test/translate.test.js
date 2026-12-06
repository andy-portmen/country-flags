// run with: node test/translate.test.js
//
// Covers the custom-command translation of worker.js: the page-supplied
// placeholders ([ip], [host], [url]) must turn into environment-variable
// references, so that no page value is ever spliced into the command string.
//
// The cmd.exe side of the Windows branch cannot be exercised on a
// non-Windows machine; the manual check recipe at the bottom of this file
// must be run once on real Windows.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

// worker.js registers listeners and starts the webRequest observer at the
// top level, so loading it only needs a sandbox of no-op listeners;
// navigator.webdriver=true skips the FAQs & Feedback block
const noop = () => {};
const api = {addListener: noop, removeListener: noop};
const code = fs.readFileSync(path.join(root, 'worker.js'), 'utf8');
const {translate, envRef, PLACEHOLDERS} = vm.runInNewContext(code + '\n;({translate, envRef, PLACEHOLDERS})', {
  console,
  navigator: {webdriver: true},
  chrome: {
    action: {setBadgeBackgroundColor: noop},
    tabs: {onRemoved: api},
    runtime: {
      onStartup: api,
      onInstalled: api,
      getPlatformInfo: noop,
      getManifest: () => ({})
    },
    storage: {
      local: {get: (keys, callback) => callback && callback({})},
      session: {get: (keys, callback) => callback && callback({}), remove: noop, set: (o, cb) => cb && cb()},
      onChanged: api
    },
    webRequest: {onResponseStarted: api},
    webNavigation: {onCommitted: api},
    contextMenus: api
  }
});

let failed = 0;
let total = 0;
const check = (name, got, expected) => {
  total += 1;
  if (got !== expected) {
    failed += 1;
    console.error(`FAIL ${name}\n  got      ${JSON.stringify(got)}\n  expected ${JSON.stringify(expected)}`);
  }
};

// envRef quoting per platform
check('envRef windows', envRef('URL', true), '"%FLAG_URL%"');
check('envRef posix', envRef('URL', false), '${FLAG_URL}');

// placeholder -> variable-name map
check('PLACEHOLDERS.ip', PLACEHOLDERS.ip, 'IP');
check('PLACEHOLDERS.host', PLACEHOLDERS.host, 'HOST');
check('PLACEHOLDERS.url', PLACEHOLDERS.url, 'URL');

// windows: every placeholder ends up inside exactly one quote pair, so
// cmd.exe metacharacters inside the expanded value stay literal
check('win bare placeholder', translate('C:\\tools\\flag.exe [url]', true),
  'C:\\tools\\flag.exe "%FLAG_URL%"');
check('win pre-quoted', translate('C:\\tools\\flag.exe "[url]"', true),
  'C:\\tools\\flag.exe "%FLAG_URL%"');
check('win single quotes normalized', translate("C:\\tools\\flag.exe '[url]'", true),
  'C:\\tools\\flag.exe "%FLAG_URL%"');
check('win all three values', translate('app [ip] [host] [url]', true),
  'app "%FLAG_IP%" "%FLAG_HOST%" "%FLAG_URL%"');
check('win repeated placeholder', translate('app [url] [url]', true),
  'app "%FLAG_URL%" "%FLAG_URL%"');

// posix: unquoted expansion by design; the "IFS=; set -f; " prefix that
// update() prepends disables word splitting and globbing for the values
check('posix bare placeholder', translate('app [url]', false), 'app ${FLAG_URL}');
check('posix pre-quoted', translate('app "[url]"', false), 'app ${FLAG_URL}');
check('posix all three values', translate('app [ip] [host] [url]', false),
  'app ${FLAG_IP} ${FLAG_HOST} ${FLAG_URL}');
check('posix repeated placeholder', translate('app [url] [url]', false),
  'app ${FLAG_URL} ${FLAG_URL}');

// look-alikes must stay untouched
check('other keywords untouched', translate('app [lang] [curl] [enurl] [url]', true),
  'app [lang] [curl] [enurl] "%FLAG_URL%"');
check('uppercase placeholder untouched', translate('app [URL]', true), 'app [URL]');
check('command without placeholders', translate('app --flag', true), 'app --flag');

console.log(`${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);

/* WINDOWS CHECK RECIPE (manual; run once on a real Windows machine)

 exec() reaches cmd.exe as: cmd.exe /d /s /c "<translated command>"
   /d  the registry AutoRun value is skipped, so delayed expansion (and "!"
       as a special character) stays off
   /s  only the outermost quote pair is stripped; every inner quote survives
 cmd.exe expands %FLAG_*% in a single left-to-right pass; the inserted values
 are never re-scanned for further expansion (unlike "call"), so a "%" inside
 the value cannot trigger a second expansion.

 1. Set the "custom command" preference on the options page to

        echo [url] > "%TEMP%\flag-ip-test.txt"

    translate() turns it into: echo "%FLAG_URL%" > "%TEMP%\flag-ip-test.txt"
 2. Browse the URLs below; after each navigation read
    %TEMP%\flag-ip-test.txt and compare with the "expected" column.

    URL to visit                    expected file content
    ----------------------------    ----------------------------
    https://example.com/?a=1&b=2    https://example.com/?a=1&b=2
    https://example.com/?q="x"      https://example.com/?q=%22x%22
    https://example.com/?q=%22a%22  https://example.com/?q=%22a%22
    https://example.com/?q=a^b!c%d  https://example.com/?q=a^b!c%d
    https://例え.jp/テスト             percent-encoded host and path

    The first row is the decisive one: if quoting ever broke, cmd.exe would
    treat "&b=2" as a separate command and the file would only hold the text
    left of the "&". A raw quote can never appear in a URL: the browser's
    WHATWG URL serializer encodes it as %22, so a value cannot terminate the
    "%FLAG_URL%" quoting on its own.
 3. Repeat with [host] and [ip] in the template; the validated hostname and
    IP values cannot contain cmd.exe metacharacters at all.
 4. Sanity: with ComSpec pointed at a non-cmd.exe shell, %FLAG_*% references
    are not expanded at all (Node only adds /d /s /c for cmd.exe). That is a
    functional regression of the environment, not an injection.
*/
