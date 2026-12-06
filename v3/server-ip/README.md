# Server IP

Browser extension that displays the server IP address of the sites you visit,
with a country flag, resolved locally through a bundled MaxMind
GeoLite2-Country database (no network lookups).

## Flags

Flag icons live in [`data/ip/flags`](data/ip/flags) and are looked up by the
2-letter code the GeoIP database reports, falling back like this
(see [`worker.js`](worker.js)):

```
country.iso_code || registered_country.iso_code  ->  flags/<CODE>.png
(neither)                                        ->  error.png (no flag shown)
```

### Sources

| Set | Files | License |
| --- | --- | --- |
| [GoSquared flags](https://downloads.gosquared.com/pixels/flags.zip) (`flags-iso/flat/32` tier) | the 260 original files | MIT (c) 2013 Go Squared Ltd. |
| [flagcdn.com](https://flagcdn.com) (renders of [hampusborgos/country-flags](https://github.com/hampusborgos/country-flags)) | `BQ, BV, GF, GP, HM, IO, PM, RE, SJ, SX, UM` — taken from the `w40` tier, resized to a 32px width and centered on a transparent 32x32 canvas | flags are in the public domain (not copyrightable) |

### Missing-code notes

The GoSquared pack dates from 2013-03-08, so a handful of codes the GeoLite2
database actually emits had no icon. Current coverage:

- **Territories added to the pack:** the 11 codes above were harvested from
  flagcdn.com, resized to a 32px width and centered on a transparent 32x32
  canvas to match the bundled format.
- **`XK` (Kosovo):** the pack ships the Kosovo flag as the non-ISO entry
  `_kosovo.png`; it is copied to `XK.png` since the database uses the
  user-assigned code `XK`.
- **`OC` (Oceania):** no per-continent flag exists in any pack, so
  continent-only lookups (records without a country field) intentionally
  show the error icon instead. The code path must not emit a flag URL for
  them.
- **Future-proofing:** if the CDN-updated database ever produces a code with
  no bundled icon, the flag `<img>` in [`data/ip/ip.js`](data/ip/ip.js)
  falls back to `error.png` via an `onerror` handler instead of rendering a
  broken image.

## Toolbar icon

An off-by-default toggle on the options page ("Toolbar Icon") makes the
toolbar button of each tab take the flag of the country the server IP
resolves to — the same 2-letter code lookup the panel uses, set per tab by
[`worker.js`](worker.js)'s `resolve()` so every resolution path (main-frame
request, xDNS fallback, verify retry) updates it.

The default logo is restored on every processed document that shows no flag:
the toggle is off, the IP or its country is unknown, or the site is excluded
by the whitelist/blacklist. A flag code the bundled set has no image for
leaves the default logo in place as well (the panel keeps falling back to
`error.png` there). Tooltip and click action are unchanged.

## GeoIP lookup

The database is parsed by a vendored copy of
[jgeoip](https://github.com/jclo/jgeoip) 0.3.5
([`worker/vendor/jgeoip.js`](worker/vendor/jgeoip.js), MIT), kept byte-identical
to upstream: it ships as a classic script, which is what the service worker
needs for `importScripts` — the project has no build step. 0.3.5 is the latest
published release and the npm tarball and the GitHub `master` branch carry the
same file, so the vendored copy is already current; re-vendoring means
replacing it with `lib/jgeoip.js` of the new release unchanged.

jgeoip expects a Node `Buffer`, so [`worker/require.js`](worker/require.js)
shims the surface it uses — indexed access plus `readUInt8`, `readUInt32BE`,
`readDoubleBE`, `readFloatBE` and `toString` — on top of `Uint8Array` and
`DataView`. One upstream bug is known but is unreachable with databases as
MaxMind ships them: the `record_size: 32` branch of `_returnNodePointer`
dereferences a local variable that is never assigned
(`worker/vendor/jgeoip.js:642`). MaxMind's writer only emits 24-bit records,
so the branch stays dead. To keep a future database the library cannot parse
from failing silently on every lookup, [`worker/worker.js`](worker/worker.js)
probes each freshly built instance with one lookup per address family and
rejects the database on a throw: the cached copy is dropped and the bundled
one is used instead.

The extension updates the database from
`cdn.jsdelivr.net/gh/andy-portmen/country-flags@master/v3/country-flags/data/assets/GeoLite2-Country.db`
(see [`worker/worker.js`](worker/worker.js)); the bundled copy is the
bootstrap fallback.
