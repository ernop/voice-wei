# Grok's View

A first-pass map of Voice-Wei from a new model reading the repo. Product
intent lives in [docs/product-goals.md](docs/product-goals.md); behavior in
[docs/tools.md](docs/tools.md); construction in
[docs/architecture.md](docs/architecture.md). This file is orientation, not
the source of truth.

Live site: https://fuseki.net/voice-wei/ · Repo: https://github.com/ernop/voice-wei · Version at writing: v263

---

## 1. User stories and experience

### Who and why

One owner, one primary user: a singer who practices hands-free, often while
driving. The product is not a general consumer app; owner direction can
change defaults, workflows, and UI without treating current habits as a
public compatibility contract.

The training heart of every practice tool is one loop:

1. The system produces a target (scale, interval, phrase, note).
2. The learner reproduces it (sings or names it).
3. The system verifies (pitch trace, cents, right/wrong, weak-spot stats).

Overarching goal: high availability of correct musical tones — hear it,
match it instantly — with special attention to lower-range control
(overshoot around degrees 6–7–8).

### The product surface

Home (`index.html`) is a card grid into tools. Shared chrome: site header,
nav tabs, version label. Practice tools share a compact, glanceable control
language (chips, steppers, transport buttons) aimed at phone-in-car use.

| Tool | User story in one line |
|------|------------------------|
| **Scales** | Build a practice pattern from option buttons, hear real piano, optionally Sing against a pitch trace. |
| **Intervals** | Drill degree sequences or relative jumps by level; Sing the pattern; or switch to Ear training (identify / sing / both). |
| **Phrases** | Generate or type a melodic shape, internalize it (Play / Repeat / Next / Breakdown), Test by singing it back. |
| **Trace** | Free sing in a key while watching the pitch line against rails and optional typed guide patterns. |
| **Pitch** | Press Listen and sing: the chart shows which notes you sing, nothing plays; a scale finder ranks keys that fit; call-and-response and play-along exercises score accuracy. |
| **Ears** | Same Intervals page in ear mode (`ears.html` redirects); adaptive weighting toward weak intervals. |
| **Music** | Type artist/song terms for a keyless playlist, or Ask AI for a fuzzy request; YouTube plays; timed lyrics and car media keys keep hands free. |
| **Books** | Local bookshelf → top Listen bar + interactive Table of Contents + one-chapter-at-a-time reader + OpenAI TTS audio + AI research. |
| **Games** | Fill the eight letters of the Find projection puzzle from either side; the score updates as you type, and no category word is named. |

### Experience principles (what it feels like)

- **Hands-free first.** Spoken feedback, hardware media keys, large
  sticky controls, car Bluetooth / lock-screen now-playing. No page takes
  spoken input (removed 2026-10-27); the microphone hears singing only.
- **Buttons are the settings on Scales.** Each option button shows and
  sets one setting, so the buttons, keyboard, and readout always agree.
- **Exact stop.** Stop kills sounding voices; old settings never overlap
  new settings in the audio.
- **Sing modes stay honest.** Opening Test/Sing stops transport so a take
  starts from silence; the chart draws what was actually sung (not clamped
  to exercise rails); scoring has one definition across tools.
- **Music: studio recording by default**, timed lyrics preferred, playlist
  as a working list over durable history, problems visible in the Log and
  provider banners.
- **Nothing important is lost.** Practice settings persist per tab; scored
  takes and weak spots accumulate; Music and Books keep large history in
  IndexedDB so clears/reloads do not erase the library.

### Typical journeys

**Car practice (Scales / Phrases / Intervals)**  
Open the tab → Play → hear piano → optionally Sing → glance at cents / weak-spot line → media keys for play/stop/next without looking.

**Ear training**  
Intervals → Ear mode → Identify or Sing → adaptive presets lean into
weak intervals → lifetime stats persist.

**Driving music**  
Music → type "that Beatles song with the submarine" → Ask AI → playlist
streams in → timed lyric line on the car display → next/pause by
steering-wheel keys.

**Long-form reading**  
Books → import EPUB/PDF/URL list → navigate by Table of Contents → read one chapter at a time and/or generate MP3 audio → progress, research, and completed audio survive across sessions.

### Current product focus (not a full backlog)

Priorities in product-goals: deeper judgment (weak-degree bias in
generators, more call-and-response), car mode (larger UI, wake word),
training content for lower-range control, conversational Music follow-ups,
and resilience (PWA / proxy health). Full idea pool stays in
[docs/product-goals.md](docs/product-goals.md).

---

## 2. Technical design

### Shape

Static multi-page site, **no build step**. Each tool is an `.html` + `.js`
(+ `.css`) trio loading shared libraries via script tags. Cache busting is
a single `VERSION` / `?v=NN` / `app-version.js` number, bumped once per
user-facing ship in the same push as the change. That integer is only a
**glanceable “it’s live” signal** for the car loop (reload → number went
up); see [docs/live-change.md](docs/live-change.md). Cache-busting is a
side effect so the reload actually loads new JS/CSS.

The only server-side piece in the product path is `proxy.php` (keyless
Piped/Invidious and LRCLIB search plus remote webpage/PDF import for Books and
linked-page requests). Claude and OpenAI calls go from the browser with keys in
localStorage (`api-keys-store.js`). Deploy: push `master` (user-facing paths) → GitHub
Actions rsync → live, with typecheck, lint, and tests validating in parallel;
reload and check the header version. Docs/rules-only pushes are skipped by Actions.

Browser target: Chrome / Edge / Safari (Web Speech API). HTTPS required
for mic.

```
Voice / click / media keys
        |
   page controller (thin)
        |
   shared libraries (one owner per concern)
        |
   Web Audio / Speech / YouTube iframe / IndexedDB / localStorage
        |
   proxy.php  (keyless music/lyrics search + remote webpage/PDF import)
```

### Tool map (code)

| Surface | Entry | Notes |
|---------|-------|-------|
| Home | `index.html` | Card grid |
| Scales | `scales.html` + `scales.js` | Largest practice page; what each option plays in `docs/scales-patterns.md` |
| Intervals + Ears | `intervals.html` + `intervals.js` (+ `ear-training.js`) | `ears.html` redirects with `?mode=ear` |
| Phrases | `phrases.html` + `phrases.js` | Generators, take plan, Test panel |
| Trace | `trace.html` + `trace.js` | Session + view directly (no embed panel) |
| Pitch | `pitch-meter.html` + `pitch-meter.js` | Listen chart, `scale-finder.js`, C&R / play-along |
| Music | `player.html` + `player.js` + `player-*.js` | `PlayerController` composed from mixins |
| Books | `ebook.html` + `ebook.js` (`ebook-storage`, `-parse`, `-tts`, `-research` libraries) | Local library in IndexedDB `voice-wei-books` |
| Games | `games.html` + `games.js` | Eleven Find puzzles; wiring and lexicon in `find-puzzle.js` |
| Deploys | `deploys.html` | Ops chart, not a practice tool |

### Shared libraries (the real architecture)

Pages are thin consumers. Ast-grep lint guards enforce single ownership for
several hotspots (sampler URL, `getUserMedia`, TTS utterance, speech
recognition, `mediaSession` / `document.title`, `Tone.Frequency`).

| Concern | Owner |
|---------|-------|
| Piano / sine voices | `piano-core.js` |
| Mic + MPM pitch detect + glitch holdback + voice-gated clock | `pitch-detect-core.js` |
| Pitch-trace canvas | `pitch-trace-view.js` |
| Embeddable Sing/Test panel | `pitch-test-panel.js` |
| "Did you hit the note?" | `pitch-score.js` |
| "What key does this singing fit?" | `scale-finder.js` |
| Scored-take history / trends / weak spots | `progress-store.js` |
| Note math, scale patterns | `music-constants.js` |
| Degree / phrase math | `pattern-practice-core.js` |
| TTS | `voice-output.js` |
| Now-playing + media keys | `media-session-core.js` |
| Settings persistence | `settings-store.js` + `storage-keys.js` |
| Shared control wiring / CSS primitives | `practice-controls.js` / `.css` |
| Site header | `shared-header.js` |

CSS layering: `style.css` (shell) → `practice-controls.css` (shared
primitives) → one page stylesheet. Page sheets must not redefine owned
selectors (enforced in tests).

### Two big subsystems

**A. Practice / pitch pipeline**

```
Mic → pitch-detect-core (MPM, singable band D2–D5, glitch holdback,
      voice-gated clock) → history samples
   → pitch-trace-view (rails, targets, sung line)
   → pitch-score (sequence alignment + cents bands)
   → progress-store (takes, trends, "Weak spots: 6: 21c sharp")
```

Embed path: Phrases / Scales / Intervals Sing use `pitch-test-panel.js`
with a typed `PitchTestPanelConfig`. Trace and Pitch wire session/view
(and Pitch's scale finder and exercises) themselves. Playback law: every sounding note is a
registered voice; `stopAll()` declicks each voice; loops use monotonic
tokens so superseded playback exits.

**B. Music player**

```
Voice/typed request → Claude (or OpenAI) → song list
   → proxy.php → Piped/Invidious search (no YouTube key)
   → playlist (working list) + IndexedDB catalog (durable)
   → YouTube IFrame playback
   → proxy.php → LRCLIB lyrics (timed preferred, no key) → overlay + car title relay
```

`player-songs.js` owns the Song vocabulary; playlist items, favorites, and
history records are constructed there, not hand-built. Lyrics live in
IndexedDB `lyricStates` keyed by `videoId` (not on playlist rows).
External resilience (multi-instance proxy, search-cache on outage) is
allowed; internal "try two strategies" fallbacks are not.

### Persistence sketch

- **localStorage** (via settings-store): KB-scale per-tab settings,
  playlist + index, favorites, API keys, panel options.
- **IndexedDB `voice-wei-music`**: logs, lookups, known songs, YouTube
  search cache, lyric states, imported MIDI/MusicXML library songs.
- **IndexedDB `voice-wei-books`**: books, sections, TTS segments (MP3
  blobs), read/listen history.
- **Envelope format** for settings: `{ v, data }` with typed merge and
  legacy migration.

### Design laws that shape the code

- **One owner per concern, one representation per concept** (pitch is MIDI
  internally; conversions only in `music-constants.js`).
- **Anti-fallback for things we control** — fix the primary path; fail
  visibly.
- **Typed contracts** in `types/` — required config fields, throwing
  constructors, checkJs gated in deploy.
- **Purpose-first controls** — same job → shared control; different job →
  named distinct surface (see architecture + controls docs).
- **Deadline scheduling** for Music UI clocks (lyric/title/progress), not
  fixed-interval polling; mic frames stay on rAF.

### Quality gates

- `npm test` — complete gate: every product suite in parallel (syntax, CSS
  ownership, display rules, controls, playback, mic, Lyrics, Books, proxy,
  deploy).
- `npm run lint` (ast-grep), `npm run typecheck` (tsc checkJs) — zero
  errors, deploy-blocking.
- Docs tree rooted at [AGENTS.md](AGENTS.md); behavior/design/control
  changes update the matching doc.

### What this overview deliberately skips

Full voice grammars, every setting's change behavior, class-by-class
control inventory, lyrics provider research, and the idea-pool backlog —
those live in the linked docs when mei need them.
