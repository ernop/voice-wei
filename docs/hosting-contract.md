# Hosting contract: voice-wei as a tenant of fuseki.net

Who owns the domain, the server, and the boundary between them. The ship
loop this must never break is in [live-change.md](live-change.md); the
deploy mechanics are in [setup.md](setup.md) and
`.cursor/rules/10-deploy-workflow.mdc`. This doc is the interface between
the two projects, written so agents on either side can check their work
against it.

## The decision (yui, 2026-09-02)

**The fuseki.net project owns the domain and the server. Voice-wei is a
tenant.** Voice-wei does not own nginx config, TLS, response headers, the
PHP runtime, the webroot layout, or anything at the domain root. It owns
exactly one directory (`/voice-wei/` today) and the pipeline that fills
it, and it must stay hostable "here or there" — movable to any host that
meets the short requirements list below, with no code changes.

Rationale: the 2026-08-31 fuseki.net rebuild showed the server config is
actively evolving (strict CSP, `permissions-policy`, `nosniff`, new nginx
layout). Two projects both acting like they own one domain is how tenants
get broken by landlord renovations. One owner, one explicit contract.

## What voice-wei requires from any host

A host is suitable iff all of these hold. This is the complete list; a
requirement not written here does not exist.

1. **Static file serving** for one directory tree, with correct MIME
   types for `.html`, `.js`, `.css`, `.json`, `.svg`. (The host sends
   `x-content-type-options: nosniff`, so a wrong MIME type is a hard
   script-load failure, not a quirk.)
2. **HTTPS.** The Web Speech API refuses the microphone on plain HTTP.
3. **No CSP on voice-wei paths.** The pages load pdf.js/jszip from cdnjs
   and call Anthropic/OpenAI APIs directly from the browser; any
   restrictive `content-security-policy` header breaks them.
4. **No `permissions-policy` that blocks the microphone** on voice-wei
   paths. (fuseki.net's root sends `microphone=()`; the voice-wei
   location must stay exempt.)
5. **PHP execution for `proxy.php`** (one file), with outbound network
   access — keyless music search, YouTube channel and playlist listing, and
   Books/webpage/PDF import go through it. Keyless is part of the product
   contract (`.cursor/rules/12-migration-contract.mdc`). PHP's system temp
   directory (`sys_get_temp_dir()`, `/tmp` on the current host, inside the
   pool's `open_basedir`) must be writable: the YouTube listing keeps its
   shared answer cache and outbound request budget there. Its contents are
   disposable; losing them only costs fresh calls.
6. **Tenant directory integrity.** Host-side deploys (the fuseki.net site
   generator, config pushes) must never delete or rewrite files inside
   the voice-wei directory. On the current host this is structural, not
   an exclude rule: voice-wei has its own document root
   (`/srv/voice-wei/site`) that nginx maps to `/voice-wei/`, fully
   separate from Fuseki's generated site (see the production layout in
   [setup.md](setup.md)). Any future host must preserve this property.
7. **Write access for the tenant pipeline.** Voice-wei's own deploy
   (GitHub Actions rsync, or `./deploy.sh`) keeps direct write access to
   its directory, preserving the push-to-live-in-~15s car loop. The host
   does not mediate or gate voice-wei deploys. That directory's absolute
   path must include a component named `voice-wei`: the pipeline's deploy
   target guard refuses any other target ([setup.md](setup.md), "Deploy
   target guard"). The host provides one of two layouts, and the deploy
   follows whichever it finds ([setup.md](setup.md), "Host layouts and
   atomic releases"):
   - **in-place**: the served path is a directory the deploy rewrites;
   - **releases** (atomic): the served path is a symlink the deploy
     swaps, in a parent directory the deploy account owns (for
     `releases/` and `shared/` beside it), with PHP set to follow the
     swapped symlink (`deploy/voicewei-fpm.conf`). `shared/` holds
     host-owned state outside the served webroot: `deploy-telemetry.json`,
     `telemetry.jsonl` (plus rotated `telemetry.1.jsonl`, written by
     `proxy.php`), and, when the host opts in, `sync-auth.json` +
     `sync-library.bin` for the Lyrics page's client-side encrypted library sync
     slot and authenticated telemetry reading (`GET proxy.php?telemetry=read`).

## What voice-wei promises the host

1. Everything lives under the one allotted directory; nothing is written
   at the domain root or in other paths.
2. All runtime URLs are relative (`proxy.php?...`, `ebook.js?v=N`), so
   the directory can move hosts or prefixes without code edits. Keep it
   that way: new code must not hardcode the domain or the `/voice-wei/`
   prefix. The one exception (owner decision 2026-10-11) is the vendored
   statistics client, which names fuseki.net and `/voice-wei/` so that it
   sends only there; on any other host or prefix it is inert, so a move
   breaks nothing and only stops statistics.
3. No demands on the host beyond the requirements list. Server-side
   wishes (compression, caching headers) are requests to the fuseki.net
   project, not entitlements.

## Where the domain appears in this repo

Apart from the statistics client, the runtime is domain-free. The full
inventory of `fuseki.net` references is:

- `fuseki-stats.js` — the vendored statistics client's own host table: it
  pings `/voice-wei/_event` only from pages under `/voice-wei/` on
  fuseki.net or www.fuseki.net (see "Usage statistics endpoint" below).
- `tests/test-usage-stats.js` — serves the local tree as
  `https://fuseki.net/voice-wei/` through request routing; it refuses every
  other path on the host, so nothing reaches the server.
- `.github/workflows/deploy.yml` — `APP_URL`, the app URL the post-deploy
  verify and smoke checks probe (the smoke check derives the host root
  from it).
- `.github/scripts/generate-deploy-telemetry.js` — default existing
  telemetry URL (env-overridable).
- `config.example.json` — the example `deploy.publicUrl` for `./deploy.sh`.
- `tests/audit-search-live.js` — a comment showing an example
  `PROXY_BASE`.

Rehosting voice-wei means: point the `DEPLOY_*` secrets at the new host (its
path inside a `voice-wei` directory), update those URLs, done. Statistics
resume only once fuseki4_ai's client lists the new place and the copy here is
refreshed.

## Usage statistics endpoint (2026-10-11)

The pages' summary statistics pings ([product-goals.md](product-goals.md),
"Telemetry and usage statistics") are `GET /voice-wei/_event?...` to the page's
own origin, while detailed flat interaction and server logs write through
same-origin `proxy.php?telemetry=1`. The host answers `_event` itself: fuseki.net's nginx returns 204, writes the
request only to a private per-app event log, and rate-limits it per address
(fuseki4_ai `setup/nginx/fuseki_net.conf`, `location = /voice-wei/_event`).
It is the only path under `/voice-wei/` with no voice-wei file behind it, so
voice-wei must never ship a file named `_event`.

It is not a hosting requirement: without it the app works unchanged, and a
ping that reaches the app directory gets an ordinary 404, which the client
ignores. Live on the server since 2026-10-11.

## Known gaps on the current host (fuseki.net side)

Tracked here so tenants' agents do not "fix" them unilaterally; they
belong to the fuseki.net project.

- **No long-lived caching for versioned assets.** `?v=N` files are sent
  without `Cache-Control` or `Expires`, so browsers revalidate them by
  heuristic until a deploy changes the URL. Harmless (each check is a small
  304 over HTTP/2); `Cache-Control: max-age=31536000, immutable` on `?v=`
  URLs would remove the checks. A request to the fuseki.net project only
  if the owner wants it.

Closed: response compression. The 2026-09-02 rebuild served everything
uncompressed; by 2026-10-27 JavaScript, CSS, and HTML arrive gzipped
(`content-encoding: gzip` on `player.js?v=376` and `player.html`).

## Requests to the fuseki.net project (2026-09-27, done 2026-10-12)

Approved by the owner on 2026-09-27. Voice-wei cannot apply them: the host
config lives in the private Fuseki repository, which voice-wei's agents cannot
read, and the change needs root on the server (the `voicewei` account has no
sudo). Both are confined to voice-wei's own URL path and directory; nothing
else on the domain changes. Rehearsed on a replica with nginx 1.24 and PHP
8.3.6 FPM ([setup.md](setup.md), "Host layouts and atomic releases"). The
fuseki.net project applied both on 2026-10-12.

**A. Revalidate voice-wei HTML, `VERSION`, and `release.json` on every load.**
In the http context:

```nginx
map $uri $voice_wei_expires {
    default                    off;
    ~^/voice-wei/[^/]*\.html$  epoch;
    /voice-wei/VERSION         epoch;
    /voice-wei/release.json    epoch;
}
```

and one line inside the existing `location /voice-wei/ { ... }`:

```nginx
    expires $voice_wei_expires;
```

Result: those responses carry `Cache-Control: no-cache` (the directory index
too, via its internal redirect to `index.html`); `?v=`-versioned assets,
`proxy.php`, and every path outside `/voice-wei/` are untouched. `expires`
does not change `add_header` inheritance, so the location's security headers
stay. Verify: `curl -sI https://fuseki.net/voice-wei/ | grep -i cache-control`
shows `no-cache` (same for `scales.html` and `VERSION`),
`curl -sI 'https://fuseki.net/voice-wei/style.css?v=1'` shows none, and the
root's headers are unchanged. Roll back by removing the line and the map.

**Done 2026-10-12.** Live in the `/voice-wei/` location. `/voice-wei/`,
`scales.html`, `VERSION`, and `release.json` send `Cache-Control: no-cache`;
`style.css?v=1`, other assets, and `proxy.php` kept their headers; 51 sampled
main-site URLs kept identical bodies and headers.

**B. Atomic releases.** Run `deploy/host-release-setup.sh` from the voice-wei
repository once, as root, at any time. Nginx is unchanged. The script:
- edits the `voicewei` pool: `open_basedir` becomes `/srv/voice-wei:/tmp`,
  and it adds `php_admin_flag[opcache.revalidate_path] = on`, matching
  `deploy/voicewei-fpm.conf`; then reloads PHP-FPM;
- makes `voicewei` the owner of `/srv/voice-wei`, with `releases/` and
  `shared/` inside it;
- snapshots the live tree as the first release, using hardlinks;
- atomically exchanges `site` with a symlink to that release, keeping the
  old directory as `site.pre-releases`.

The next voice-wei deploy detects the new layout and publishes its first
release. Its `release.json` then shows `"layout": "releases"`, and the
deploy job verifies it. To trigger that deploy immediately, re-run the
latest "Deploy to Production" workflow. A deploy that happened to be
uploading during the exchange reports NOT LIVE and succeeds on re-run.

**Done 2026-10-12.** Converted at 08:28 UTC; the pool file is byte-identical
to `deploy/voicewei-fpm.conf`. The re-run of "Deploy to Production" run
38219552936 published `20261012T083004Z-881187b`, and `release.json` shows
`"layout": "releases"`. The host then deleted `site.pre-releases` and the
`*-initial` snapshot release, after checking that they held only that same
build, under the owner's rule against recovery copies of builds (recovery is a
redeploy from this repository). The same rule forbade `publish-site.sh`
keeping the newest five releases for `--rollback`; since 2026-10-23 each
deploy deletes every release but the live one, and `--rollback` is gone
([setup.md](setup.md), "Host layouts and atomic releases").

To return to in-place, as root in `/srv/voice-wei` (rehearsed as root on a
scratch copy of this layout, 2026-10-12):

```bash
cp -al "$(readlink -f site)" site.in-place
rm site.in-place/deploy-telemetry.json
ln shared/deploy-telemetry.json site.in-place/deploy-telemetry.json
python3 -c 'import ctypes; libc = ctypes.CDLL(None, use_errno=True); assert libc.renameat2(-100, b"site.in-place", -100, b"site", 2) == 0, ctypes.get_errno()'
rm site.in-place
rm -rf releases shared
```

The hardlinked copy keeps `voicewei` ownership and the telemetry history, and
the exchange leaves no moment without a site. Deploys then detect in-place
again. The pool settings can stay, since they are harmless in place.

## Independent-origin hosting review (2026-09-26)

The owner requested a review of Fuseki hosting for this app, Minesweeper
Friendly now, and Nectaris Remake later. New apps use separate HTTPS origins
and isolated deployment identities; their Fuseki paths become entry links.
Voice-Wei remains at its current origin for this change. Moving it requires
explicit transfer of its known browser storage, microphone permission
regranting, deployment URL updates, and preservation of the Articles tab's
staff-session/CSRF-protected voice-draft integration. Do not add blanket CORS
or shared Domain cookies to make a redirect appear sufficient. Its current
PHP runtime/deployment shared identity also remains a review finding for the
migration; the in-place rsync finding closed with the releases layout
(2026-10-12). The Fuseki project owns this work and its pending
status in the [independent application hosting plan](https://github.com/ernop/fuseki4_ai/blob/master/docs/minesweeper-friendly-hosting-plan.md).

Editor origin move (owner decision 2026-09-26): the Fuseki editor leaves
fuseki.net for its own origin, `https://edit.fuseki.net/<prefix>`, so no
script on fuseki.net (this app included) shares the editor's origin or
cookies. The Articles tab calls the voice-draft API with credentialed CORS;
the editor admits `https://fuseki.net` on those three endpoints only and
keeps its CSRF token check. After the switch, the owner re-enters the editor
URL in the Articles tab once. When Voice-Wei itself moves origin, the editor's
single allowed origin (`VOICE_DRAFT_ORIGIN`) moves with it.

Articles removed (owner direction 2026-10-06): Voice-Wei no longer ships the
Articles tab, so nothing on fuseki.net calls the voice-draft API now. The
editor-side allowance for `https://fuseki.net` was removed on 2026-10-23
(owner decision after a security audit: through it, any script on
fuseki.net could use the owner's editor session). The editor now trusts no
other origin, so restoring the tab's files alone no longer works; a
returning tab needs a new design agreed in the Fuseki repository, such as a
small authoring page on the editor's own origin.
