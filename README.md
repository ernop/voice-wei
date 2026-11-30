# Voice-Wei

Voice-first music tools for singers, musicians, and readers - built for
hands-free practice, often while driving.

**Live:** https://fuseki.net/voice-wei/scales.html

Every practice tool runs one loop: **the system produces a target → you
reproduce it → the system verifies** (pitch trace, cents, stats).

![Scales trainer interface](screenshot-scales.png)

## Owner-directed change stance

This is a personal-use project with one owner and one primary user. When yui
asks for a change in direction, implement that direction directly or ask a
clear clarifying question before proceeding. Do not silently preserve old
behavior, old defaults, current practice habits, or the existing UI surface
because of an invented compatibility concern.

Breaking current user-land is allowed when it serves an explicit owner request.
Think through the consequence and mention it; if the break is risky or the
direction is ambiguous, ask. What is not allowed is countervailing the request
by choosing continuity as an unspoken constraint.

## Tools

| Tab | What it does |
|-----|--------------|
| [Scales](https://fuseki.net/voice-wei/scales.html) | Build a practice pattern from option buttons (scale, direction, movement, repeat), hear it on a real piano |
| [Intervals](https://fuseki.net/voice-wei/intervals.html) | Level-based interval drills: degree sequences and relative jumps |
| [Phrases](https://fuseki.net/voice-wei/phrases.html) | Generate and reproduce melodic phrases; reproject across keys; embedded sing test |
| [Trace](https://fuseki.net/voice-wei/trace.html) | Free singing against key-aware pitch rails with typed guide patterns |
| [Pitch](https://fuseki.net/voice-wei/pitch-meter.html) | Press Listen and sing to see your notes on a chart (nothing plays); scale finder; scored call-and-response and play-along exercises |
| [Ears](https://fuseki.net/voice-wei/ears.html) | Interval ear training: identify them, sing them, drone matching |
| [Lyrics](https://fuseki.net/voice-wei/player.html) | Music player with timed lyrics: typed artist/song terms become a keyless playlist; Ask AI (optional key) interprets fuzzy requests |
| [Books](https://fuseki.net/voice-wei/ebook.html) | Ebook to audiobook via 6 phone-ready TTS engines (Gemini 3.8 Flash TTS, ElevenLabs v4, Inworld TTS-2, Deepgram Aura-2, Cartesia Sonic 3.6, or local on-phone Kokoro-82M), author-native chapters/pages/whole-book timelines, and 1-minute audition compare; optional OpenAI key for AI Research |

Full usage details per tool: [docs/tools.md](docs/tools.md).

## Documentation map

[AGENTS.md](AGENTS.md) is the root of the documentation tree and holds the
complete index. The most-used docs:

| Doc | Contents |
|-----|----------|
| [docs/product-goals.md](docs/product-goals.md) | What this is for, per-tool goals, invariants, priorities, backlog |
| [docs/tools.md](docs/tools.md) | Per-tab usage reference |
| [docs/scales-patterns.md](docs/scales-patterns.md) | What each Scales option plays |
| [docs/parameters.md](docs/parameters.md) | Every setting: values, defaults, change behavior |
| [docs/architecture.md](docs/architecture.md) | Shared libraries, playback law, engine rules, testing, deploy |
| [docs/controls.md](docs/controls.md) | Button/control inventory and unification plan |
| [docs/setup.md](docs/setup.md) | Environment setup and deploy pipeline |
| [AGENTS.md](AGENTS.md) | Entry point for AI agents working on this repo |

## Quick start

```bash
./setup-cloud-agent.sh   # Cursor/cloud agent or fresh Linux VM
php -S 127.0.0.1:8000    # static pages + music search + Books URL import
# Visit http://127.0.0.1:8000/scales.html
```

`python3 -m http.server 8000` is static-only — fine for practice tools.
Music search and Books webpage/PDF URL import need the PHP server.
HTTPS is required for microphone access when deployed.

## Testing

```bash
./setup-cloud-agent.sh   # once per fresh cloud VM; installs npm deps, Playwright Chromium, PHP/pip tooling
npm test      # the whole gate: every product suite in parallel, ~13s
npm run test:startup  # isolated Lyrics startup budget + timing contract
npm run verify:startup  # startup test, then parallel typecheck + lint
node tests/run-all.js --suite <file>  # one suite while iterating
```

The runner starts its own static server on port 8000 (or reuses one already
running) and drains suites through a bounded worker pool (`TEST_WORKERS`,
default 6), printing per-suite times. It uses Playwright's installed Chromium
by default; set `CHROME_PATH` only when targeting a specific Chrome/Chromium
binary. Mic tests use Chrome's fake audio device, and piano-sample requests
are served locally so no test depends on an external CDN. Use
`npm run test:startup` for Lyrics loading/readiness work; it runs alone so
other browser processes cannot contaminate wall-clock timings. The deploy
workflow publishes first and re-runs typecheck, lint, and `npm test` in a
parallel validate job, so run them locally before pushing. Also:
`npm run lint` (ast-grep, including the shared-library ownership guards),
`npm run typecheck`, and `php -l proxy.php` when touching the PHP proxy.

## Version system

All pages share one version number (header label + `?v=` cache busters). After
a deploy, reload the live page and check the header to confirm you have that
build.

```bash
cat VERSION              # Current version
./bump-version.sh        # Increment; updates header label + all ?v= cache busters
```

When shipping a change that reaches the server, bump once and include the
version files in the **same** push as the change. Do not bump for
docs/tests-only commits, and do not push bump-only commits.

Books' player is the shared media player library, kept in its own repository.
`media-player.js` and `media-player.css` at the root are this repo's copy of
it, with `media-player.sha256`, their checksums; never edit them here. To take
a library change, run the library's `copy-into.sh .` from this repo, run
`npm test` (`tests/test-media-player.js` fails on a copy that differs from the
checksums), then bump.
See [docs/architecture.md](docs/architecture.md), "The shared media player".
`fuseki-stats.js`, the usage-statistics client, is likewise a byte-for-byte copy
of fuseki4_ai's `setup/apps/fuseki-stats.js`, checked against
`fuseki-stats.sha256`; never edit it here
([docs/architecture.md](docs/architecture.md), "Usage statistics").

## Deployment

Push to `master` triggers the GitHub Actions deploy: `deploy/publish-site.sh`
publishes the committed tree through `deploy/rsync-filter` (docs, tests, and
tooling excluded) behind the `deploy/check-target.sh` target guard, in place
or as an atomic release swap when the host provides that layout. Manual:
`./deploy.sh [--dry-run]`. Details:
[docs/setup.md](docs/setup.md).

## Browser support

Chrome, Edge, and Safari. Firefox lacks the Web Speech API used for voice
features.

## License

Personal use project.
