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

The extension updates the database from
`cdn.jsdelivr.net/gh/andy-portmen/country-flags@master/v3/country-flags/data/assets/GeoLite2-Country.db`
(see [`worker/worker.js`](worker/worker.js)); the bundled copy is the
bootstrap fallback.
