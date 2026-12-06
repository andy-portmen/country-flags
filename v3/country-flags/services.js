const services = {};

services.urls = {
  'what-is-my-ip': 'https://webbrowsertools.com/ip-address/',
  'what-is-my-ua': 'https://webbrowsertools.com/useragent/',
  'ip': 'https://dnslytics.com/ip/[ip]',
  'host': 'https://webbrowsertools.com/whois-lookup?query=[host]',
  'ssl-checker': 'https://www.sslshopper.com/ssl-checker.html#hostname=[host]',
  // the ipaddressguide tools are IPv4-only server-side and reject IPv6
  // values with "Invalid host."; the hostname is posted instead, so their
  // server resolves an A record itself
  'trace-route': 'post:[["host", "[host]"]]@https://www.ipaddressguide.com/traceroute',
  'ping': 'post:[["host", "[host]"]]@https://www.ipaddressguide.com/ping',
  // TinyURL's legacy unauthenticated endpoint family is officially
  // deprecated (interstitial preview on created links, no fixed EOL);
  // create.php still works in a browser
  // https://tinyurl.com/blog/retiring-our-old-api-endpoint
  'tinyurl': 'https://tinyurl.com/create.php?url=[enurl]',
  'dns-lookup': 'https://mxtoolbox.com/SuperTool.aspx?action=a%3a[host]&run=toolpage',
  'whois-lookup': 'https://webbrowsertools.com/whois-lookup?query=[host]',
  // 'alexa' and 'http-headers' (Stepforth) were removed: alexa.com/siteinfo
  // redirects to Amazon's generic Alexa page since the 2022 shutdown, and
  // Stepforth's server-header-checker-tool page is gone (404)
  'wot': 'https://www.mywot.com/scorecard/[host]',
  'virustotal': 'https://www.virustotal.com/#/domain/[host]',
  'isitdownrightnow': 'https://www.isitdownrightnow.com/[host].html',
  'googletranslate': 'https://translate.google.com/translate?tl=[lang]&u=[enurl]',
  // 'googlecache' was removed: Google shut down cached-page serving and the
  // "cache:" operator (2024); web.archive.org (the 'archive' service) covers it
  'wikipediadomain': 'https://en.wikipedia.org/wiki/Special:Search?search=[host]&go=Go&variant=en-us',
  'intodns': 'https://intodns.com/[host]',
  'netcraft': 'https://sitereport.netcraft.com/?url=[host]',
  'webaim': 'https://wave.webaim.org/report#/[url]',
  'nuvalidator': 'https://validator.w3.org/nu/?doc=[enurl]',
  'css-validator': 'https://jigsaw.w3.org/css-validator/validator?uri=[curl]',
  'w3c-validator': 'https://validator.w3.org/check?uri=[curl]',
  'archive': 'https://web.archive.org/web/*/[curl]',
  'google': 'https://www.google.com/search?q=site:[host]',
  'wolframalpha': 'https://www.wolframalpha.com/input/?i=[host]',
  'copy-ip': '',
  'custom-cmd-1': '',
  'custom-cmd-2': '',
  'custom-cmd-3': '',
  'custom-cmd-4': '',
  'custom-cmd-5': ''
};

services.names = Object.keys(services.urls);
services.menuitems = () => services.names.filter(s => s !== 'ip' && s !== 'host').map(s => s + '-menuitem');

services.dictionary = {
  'what-is-my-ip': 'bgWhatIsMyIP',
  'what-is-my-ua': 'bgWhatIsMyUA',
  'ssl-checker': 'bgSSL',
  'trace-route': 'bgTrace',
  'ping': 'bgPing',
  'tinyurl': 'bgTinyURL',
  'dns-lookup': 'bgDNS',
  'whois-lookup': 'bgWHOIS',
  'copy-ip': 'bgCopy',
  'wot': 'bgWOT',
  'virustotal': 'bgVirustotal',
  'isitdownrightnow': 'bgIsitdownrightnow',
  'googletranslate': 'bgGoogletranslate',
  'wikipediadomain': 'bgWikipediadomain',
  'intodns': 'bgIntodns',
  'netcraft': 'bgNetcraft',
  'webaim': 'bgWebaim',
  'nuvalidator': 'bgNuValidator',
  'css-validator': 'bgCSSValidator',
  'w3c-validator': 'bgW3CValidator',
  'archive': 'bgArchive',
  'google': 'bgGoogle',
  'wolframalpha': 'bgWolframalpha'
};

services.default = s => {
  const list = ['what-is-my-ip-menuitem', 'tinyurl-menuitem', 'wot-menuitem',
    'virustotal-menuitem', 'googletranslate-menuitem'];
  return list.indexOf(s) !== -1;
};
