# Architecture

How the system is built. Product intent lives in
[product-goals.md](product-goals.md); per-setting behavior in
[parameters.md](parameters.md).

## Shape

Static site, no build step. Each tab is an `.html` + `.js` (+ `.css`) trio
loading shared libraries via script tags. Cache busting via `?v=NN`
(see Version System in the README). `proxy.php` is the only server-side piece:
it provides keyless Piped/Invidious music search, fixed-provider LRCLIB
search, keyless YouTube channel and playlist listing, and same-origin
webpage/PDF imports for Books and linked-page requests.

```
index.html               # Home: cards for every tool
scales.html/js/css       # Scale practice
intervals.html/js/css    # Interval drills
phrases.html/js/css      # Phrase practice
staff.html/js/css        # Scrolling grand-staff sight singing
sheet.html/css + sheet-*.js # Lead sheets: read, play, sing (L1/L2/L3); the one ES-module page
trace.html/js/css        # Free pitch trace
pitch-meter.html/js/css  # Pitch: listen-only chart, scale finder, scored exercises
ears.html/js/css         # Redirects to intervals.html?mode=ear
player.html/js/css       # Lyrics: keyless music player (player-*.js modules)
stage.html/css/stage-*.js # Stage: clean-room alternative lyrics/music workspace (`stage-store.js`, `stage-services.js`, `stage-app.js`)
ebook.html/js/css        # Books: ebook to audiobook (ebook-*.js libraries)
wording.html             # Word lab: coolness scorer + word combiner (coolness-*.js)
games.html/js/css        # Games: Find projection puzzle (find-puzzle.js)
deploys.html/js          # Deploy duration telemetry
```

### Lyrics startup contract

The Lyrics page has one readiness boundary: `voice-wei-player-ready`, emitted
after controller construction, UI wiring, IndexedDB song-library hydration,
favorite reconciliation scheduling, saved-playlist restoration, and one
animation frame. `window.__voiceWeiStartup` exposes the same result for
inspection and tests. Its wall-clock budget is 1000ms from navigation start.
The initial status says `Initializing...`; `Ready` (including the no-key
`Ready - keyless search` state) is only authoritative after the readiness
event. Missing keys open the entry surface only at an Ask AI or Song Report
boundary.

Every load writes a `Startup` line to the in-page Log and a detailed report to
the browser console. The report separates costs that overlap and therefore
must not be added together:

| Report section | What it measures |
|----------------|------------------|
| `navigation.serverResponseMs` | navigation start through the first HTML byte |
| `documentDownloadMs` | first through last HTML byte |
| `parseAndBlockingResourcesMs` | HTML parsing plus resources that block `domInteractive` |
| `domContentLoadedHandlersMs` | all DOMContentLoaded callbacks |
| `appAfterDomContentLoadedMs` | remaining application work through the first ready frame |
| `phases` | named controller operations, with item counts for library/favorites/playlist work |
| `resources` | every resource's URL, initiator, start, network duration, transferred bytes, and decoded bytes |
| `longTasks` | main-thread tasks over 50ms reported by the browser |

The named phases are controller construction/stored settings, configuration
and key state, UI wiring, lyrics-view settings, YouTube readiness
wiring, local-library hydration, favorite-lyrics scheduling, playlist
restoration, favorite-video repair scheduling, linked-song setup, and
linked-page request parsing. `application initialization` contains those
phases and is intentionally nested.

External work that does not gate interaction is outside this readiness
boundary. A direct linked-page request (`?url=...&onlyURL=...`) is parsed
inside it and run after it. The YouTube IFrame API starts in parallel and
playback awaits its ready callback. Favorite and restored-playlist lyric fetches run through the
bounded background queue after they are scheduled. Tone.js is not a Lyrics
startup dependency: the page loads it only when Local Song Library playback
is first requested. `tests/test-player-startup.js` enforces the one-second
contract on an empty profile and with a 100-song restored playlist.

### Lyrics background-playback evidence

`player-lifecycle.js` records evidence; it does not infer a cause or change
playback. Every session start, document visibility transition, page
freeze/resume, pagehide/pageshow, online/offline transition, transport intent,
and YouTube ready/state/error callback writes a readable **Playback diagnostic**
line through the durable Music Log.

The same transition synchronously replaces one localStorage breadcrumb. This
single last-event record is deliberate: Android can kill a hidden renderer
without firing `pagehide`, so an asynchronous history write alone may not
finish. On the next load the session-start line includes:

- `document.wasDiscarded` support/value and navigation type;
- the prior event, visibility, orderly-pagehide marker, application transport
  state, YouTube state, video id, and sampled position;
- browser version, network connection, device-memory class, JavaScript
  heap figures (`usedJsHeapMb`, `heapLimitMb`), live DOM node count (`domNodes`),
  and playlist size (`playlistCount`) when exposed; and
- current application, YouTube, Media Session, and silent keep-alive states
  (a paused keep-alive under a playing claim is audio-focus loss).

Every lifecycle transition except `heartbeat` also forwards those memory,
DOM, discard, and playback fields into `Telemetry` (`player.lifecycle.<event>`),
with immediate uploads on `session-start` and `background-continuation`;
`telemetry.js` defers its `visibilitychange -> hidden` beacon flush by one
microtask so synchronous `visibilitychange` lifecycle records ship in the same
beacon.

A 15-second heartbeat refreshes the breadcrumb silently (no Log line) while
a track is playing or paused. After an unannounced renderer kill, the gap
between the last heartbeat and the return visit bounds when playback died,
and the position across consecutive beats shows whether sound survived
hiding. Audible tabs are exempt from background timer throttling, so beats
stay on schedule exactly while sound is actually playing.

This separates the important cases without guessing: a new document with
`wasDiscarded=yes` confirms browser discard; a prior hidden session with no
orderly pagehide is evidence of abrupt teardown on browsers lacking that flag;
a surviving session whose YouTube callback changes from playing to paused
shows iframe/media intervention instead. `tests/test-player-lifecycle.js`
enforces those distinctions, including an ordinary reload with an orderly
pagehide.

### Lyrics background continuation (Android Chrome)

Chrome on Android pauses a playing video that has sound when its page is
hidden, and pauses that same media player again whenever script resumes it
(`WebMediaPlayerImpl::OnPageHidden` clears `allow_background_video_playback_`;
read on the M155 branch, the same since at least M143). Only a tap inside the
video's own frame, or a resume the system authorizes, lifts that. The YouTube
video lives in a cross-origin iframe, so no tap or Media Session action on
this page qualifies. Audio-only media such as the keep-alive keeps playing, and
a media player created while the page is hidden starts out allowed. Measured on
a Pixel 9 Pro XL, Android 17, Chrome 155.0.8059.39 (2026-10-12): after Home,
YouTube's `<video>` fired `pause` 35 ms after `visibilitychange` with no script
call before it, and YouTube reported PAUSED 0.3 s later, while the keep-alive
and Chrome's Android media session kept playing.

The single reused `#active-youtube-player` is mounted in `#youtubePlayerHost` directly
under `<main>` outside `#lyricsWorkspace` so switching mobile tabs (`Playlist`,
`Lyrics & Song`, `Library & Tools`) never puts a `display: none` ancestor around
the YouTube iframe. When YouTube reports PAUSED, `continueAfterBrowserPause()`
(`player-playlist.js`) loads the same video again at the paused position
(`loadVideoById(id, position)`); YouTube gives the `<video>` a new source, which
is a new media player created while hidden. It does so only when all of these hold:

- the app's status is playing, so nobody asked for the pause;
- YouTube reported buffering or playing for the active video since that video
  was requested, because a load over a playing video reports PAUSED for the
  replaced video first;
- the page is hidden;
- the keep-alive is playing and has fired no `pause` since the current hidden
  period started (`PlaybackState.startHiddenPeriod(keepAlivePauseCount)` records
  `keepAlivePausesAtHide`). Only `clearTrack()` pauses it from a page, so a
  pause while hidden means the OS took audio focus (a call, another app
  playing), and that pause stands even when a lyric push re-armed the loop
  afterwards — while an unrelated earlier foreground pause while visible cannot
  falsely block continuation on the next hide;
- this hidden period has not continued yet, so a pause that keeps coming back
  cannot become a reload loop. Each hide costs at most one extra YouTube load.

While `document.visibilityState === 'hidden'`, `scheduleNextProgressRender()`
sleeps up to 5 s or until `nextHiddenListeningDeadline()` (synced line changes,
song-identity intro end, countdown integer ticks, and report deadlines) and
continues pushing `MediaSessionCore` position/lyrics/reports while skipping
seek-bar DOM mutations, now-playing row DOM writes, and forced-layout
`applyActiveLyricsLine` / `scrollBy` calls. Returning to `visible` calls
`resyncProgressClock()` immediately. Every decision writes a Playback diagnostic
line `event=background-continuation` with `outcome=reloaded`, or
`outcome=declined,reason=...` (`keep-alive-paused`, `keep-alive-interrupted`,
`keep-alive-disabled` under `?keepAlive=0`,
`already-continued-this-hidden-period`). `tests/test-player-lifecycle.js` drives
a YouTube stand-in with the measured state orders and time-0 window.

### Server proxy boundary (URL import, lyrics search, YouTube listing)

The URL importer accepts only same-origin GET requests. It resolves and pins
every outbound hostname before connecting, rejects private/reserved addresses
and nonstandard ports, revalidates every redirect, verifies TLS, caps response
sizes, and limits binary passthrough to PDFs. Production nginx rate-limits the
endpoint and executes no other PHP file. A dedicated on-demand PHP-FPM pool
runs as `voicewei`, has no shell/process execution functions, and can access
only the application root and `/tmp`. Lyrics search uses the same outbound
request boundary but accepts only `track_name` and `artist_name`; the server
fixes the destination to LRCLIB, caps JSON at 2 MB, and retains the 12-second
provider timeout. It is not a general URL proxy. Every outbound request sends
`User-Agent: Mozilla/5.0` (`PUBLIC_FETCH_USER_AGENT`), which names no project
or person: the owner does not reveal this project to the sites and providers
it fetches from (owner decision 2026-10-23; until then it sent
`Voice-Wei URL Import/1.0`). YouTube listing sends none.

The importer's `readUrl` answer (`readablePageAnswer`, the tested boundary)
is shared by Books and linked-page music requests, so its text keeps the
page's shape: one line per table row, list item, or `<br>`; a tab between
cells; one blank line between blocks. Source newlines inside HTML text still
render as spaces, and adjacent boundaries merge to the strongest one.
Stripping tags alone fused adjacent cells, which ruined tracklists. The
readable container (Wikipedia's `mw-content-text`, `<article>`, known
post-body classes, `<main>`) is sliced by offsets from bounded start/end
patterns, never captured by one lazy regex: a capture spanning a megabyte
article exhausts PCRE's backtrack limit. Each container names how it ends:
at the first of some markers (the comment section, `</main>`), or, for
post bodies, at the container's own matching `</div>`, found by counting
nested `<div>` tags, because a post's own markup can carry any class name
(LessWrong wraps every post in `commentOnSelection`, which once ended the
post before its first word). `FORUM_MIRRORS` routes the LessWrong-family
forums: LessWrong and Alignment Forum posts are read from the sites
themselves; their other pages, which have no container the reader knows,
and the whole EA Forum, which answers servers with Vercel's JavaScript
security checkpoint, are read from GreaterWrong's server-rendered mirrors. Every extraction pattern goes
through the strict `preg` wrappers, so an engine failure is a 500 naming the
page, not silently degraded text. Plain-text pages keep their own lines. The
answer also carries the page's parsed JSON-LD blocks as `structuredData`
(each client takes what it can use), and text is truncated at a UTF-8
character boundary so `json_encode` cannot fail.

YouTube listing (`proxy.php?youtube=channel|releases|playlist|more`, client
`player-youtube-lists.js`) backs the YouTube list card. The browser names a
channel link, a channel ID, a playlist ID, or a next-page token, each
validated before any cache, budget, or network work; the server always calls
`www.youtube.com/youtubei/v1/` (`browse`, and `navigation/resolve_url` for
handles), the keyless API youtube.com's own pages use, with its public web
client context, no API key, no cookie, and no User-Agent. A channel's
Videos, Popular, and Live are its `UULF`, `UULP`, and `UULV` upload playlists
(the channel ID with `UC` replaced), so every video list pages the same way.
Answers are reduced to what the card shows (about 15 KB per 100 videos) and
kept in a shared cache in the system temp directory (`voice-wei-youtube/`):
six hours for listings, 30 days for a handle's channel ID; a day-old stamp
lets the next write sweep expired entries. Every outbound call spends one
budget shared by all browsers, two fixed windows of 30 calls a minute and 300
an hour behind a file lock. YouTube publishes no limit for this API, so the
budget is a politeness cap. A call past it is refused with 429, `Retry-After`,
and the wait in the message, never queued or retried; the card shows it. In
the browser, each page loads once per open card, and nothing retries. There
is no second provider: an unknown channel or playlist is a 404 naming it, and
an answer whose list no longer parses is a 502 saying YouTube's format
changed, the cue to update the parsers or the client version constant
(`tests/fixtures/youtube/` holds trimmed real answers the parsers are tested
against).

## Change stance: owner direction before continuity

This architecture serves a personal-use product. Do not treat existing
behavior, defaults, settings layout, or current practice habits as public API
unless the docs say they are persisted contracts or yui says to preserve them.
When yui asks for a new focus, the implementation should follow that focus.

Compatibility work is still real where it protects data, secrets, deployed
configuration, or irreversible user effort. For ordinary UX/default/practice
behavior, preserving continuity is a choice that needs a reason. If that reason
would countervail the request, ask yui before using it.

## Shared libraries - one owner per concern

Pages must consume these instead of carrying their own copies; several of
them are enforced by ast-grep lint guards (see `.ast-grep/rules/`).

| Library | Owns | Enforced |
|---------|------|----------|
| `audio-volume.js` | Every default output level (one loudness across tabs; volume literals live nowhere else) | yes (test-syntax invariant) |
| `piano-core.js` | The piano voice engine + sine synth | yes (Salamander URL) |
| `pitch-detect-core.js` | Mic capture, autocorrelation detector, glitch filter, voice-gated clock | yes (getUserMedia) |
| `voice-output.js` | All TTS (always resolves; engine errors never crash callers) | yes (SpeechSynthesisUtterance) |
| `pitch-trace-view.js` | Pitch-trace canvas rendering (rails/targets/trace/playhead) | - |
| `pitch-test-panel.js` | The embeddable listen panel (renders markup, owns mic session + options) | - |
| `practice-controls.js` | Steppers, segmented option groups, checkbox toggles, pressed-button toggles (`syncPressed`: selected look, `aria-pressed`, optional on/off label) | - |
| `settings-store.js` | Versioned persistence (typed merge, legacy migration) | - |
| `storage-keys.js` | Namespaced localStorage key registry | - |
| `api-keys-store.js` | Multi-provider API key read/write/remove (`openai`, `claude`, `gemini`) + OpenAI CORS-stripped POST error diagnosis via `/v1/models` | - |
| `html-escape.js` | `escapeHtml`, the one escape for text placed into markup; quotes included, so it is safe in quoted attributes (Books, Lyrics, Deploys) | - |
| `app-version.js` | Runtime release version label | - |
| `scales-playback.js` | Scales sequence playback coordinator (token-cancelled loops; its playing flag is the page's transport state) | - |
| `scales-patterns.js` | The note patterns Scales plays, as pure functions: a section walked by direction, ladder rungs, movement figures, exercises, rising repeats | - |
| `piano-keyboard.js` + `piano-keyboard.css` | The Scales keyboard: which keys a pass needs, degrees, key-aware spelling, microtone markers, exact highlight | - |
| `progress-store.js` | Scored-take history + daily trend lines (`practice-progress`) | - |
| `media-session-core.js` | The whole now-playing surface: car/lock-screen metadata, document title, header heading, playback state, media keys, silent-WAV session keep-alive | yes (navigator.mediaSession, document.title writes) |
| `pattern-practice-core.js` | Scale-degree offset and phrase math, including the phrase-range stepper and length-bound rules Phrases and Staff share | - |
| `music-constants.js` | Note math, scale patterns, frequency conversion, key-aware spelling (`scaleAccidentalPreference`, shared by the Scales keyboard and Pitch) | - |
| `scale-finder.js` | Which keys fit a list of held notes: pitch-class shares, tuning offset, ranked scale candidates (pure; no audio or DOM) | - |
| `history-list.js` | Capped newest-first history lists (pages provide renderItem) | - |
| `notation-spelling.js` | Key signatures, VexFlow spellings, clef/staff-system choice, staff steps for sung traces (`staffStep`, `continuousStaffStep`) | - |
| `staff-view.js` | The Phrases snapshot staff (one phrase, formatter-spaced) | - |
| `staff-scroll-view.js` | The Staff page's scrolling grand staff: continuous diatonic geometry, fixed clef/key header, now-line, dedicated sung-pitch band | - |
| `shared-header.js` | Site header, nav, version label | - |
| `media-player.js` + `media-player.css` | The Books listening player: transport, notched seek scale, keys, speed, volume, and the Media Session on Books | yes (tests/test-media-player.js) |
| `lead-sheet.js` | The lead-sheet document (format `lead-sheet` v1, levels L1/L2/L3): validator, `reduceToLevel`, `chordSymbol`, tick math; an ES module copied unedited from lyrics-overlay | yes (tests/test-lead-sheet.js) |
| `fuseki-stats.js` | The usage-statistics client (vendored from fuseki4_ai, never edited here): player and session numbers, active time, pings to the page's own server | yes (tests/test-usage-stats.js; FusekiStats calls only inside try) |
| `usage-stats.js` | The client's one "in use without input" check, composed from the sound and microphone owners | - |
| `telemetry.js` | Flat asynchronous client telemetry: auto-captures page open/hide, delegated UI clicks/changes, `dev-error-monitor.js` runtime errors, and per-tool goal/failure outcomes; batches to `proxy.php?telemetry=1` | yes (never blocks/throws; scrubs secrets; lazy `SettingsStore` client id; HTTPS or opt-in send only) |
| `stage-store.js` | Exclusive IndexedDB database (`voice-wei-stage`), Stage prefs, portable library JSON/Classic import, and `VWS1` sync client for `stage.html` | yes (indexedDB.open guard; `tests/test-syntax.js`) |
| `stage-services.js` | Keyless YouTube search/ranking, YouTube channel/playlist listing, LRCLIB synced-lyrics parser/countdown frame builder, webpage extraction, and multi-provider AI calls for `stage.html` | yes (llm-fetch guard) |
| `youtube-iframe-api.js` | Loading YouTube's IFrame Player API once per page: resolves with `YT`, rejects (retryable) when the script fails or never reports ready. Sheet uses it; Stage (`stage-app.js`) and Player (`player.html`) still load the API their own way | - |

### The shared media player

Books' Listen card is the media player library, which lives in its own
repository and is the same player wherever it is used, so keys and controls
never differ between sites. This repo keeps a copy of it and loads nothing from
another checkout (owner, 2026-10-11: no dependency on a checkout sitting next
to this one). Deploys ship only top-level files, so the copy is
`media-player.js` and `media-player.css` at the root, with
`media-player.sha256`, their checksums (excluded from deploys), and is never
edited in this repo. `tests/test-media-player.js` fails when the copy differs
from those checksums and when any page loads both the player and
`media-session-core.js`. To take a library change: run the library's
`copy-into.sh .` from this repo (it rewrites the checksums), run `npm test`,
then `./bump-version.sh` so browsers fetch the new files. TypeScript sees the player through
`types/media-player.d.ts`; the copy itself is excluded from the typecheck.
Books themes it only through its `--mp-*` variables (ebook.css).

### The lead-sheet document

A lead sheet (chords and lyrics, plus the sung melody, plus a simple piano
part) has one representation shared with the lyrics-overlay repository,
which produces sheets from recordings: format `lead-sheet` version 1,
defined and validated by lyrics-overlay's `shared/lead-sheet.js` and
described in its `docs/lead-sheet-schema.md`
(github.com/ernop/lyrics-overlay). That doc owns the fields and rules; this
section owns how voice-wei holds and consumes it.

- **One document, three levels.** An L3 sheet carries every layer; L2 and L1
  are `reduceToLevel(sheet, level)` of it, so level switching is a local,
  instant drop of layers, never a new request.
- **The copy.** `lead-sheet.js` at the root is lyrics-overlay's file
  unedited, with `lead-sheet.sha256` (excluded from deploys, like every
  `*.sha256`). To take a change: from this repo run
  `<lyrics-overlay>/scripts/copy-lead-sheet-into.sh .`, then `npm test`.
  `tests/test-lead-sheet.js` fails on an edited copy. Unlike the media
  player, the copy is plain JSDoc that passes this repo's typecheck as is,
  so it is typechecked directly: no exclusion and no `types/*.d.ts` mirror
  (a second description of the same types could drift).
- **The harmony copy.** `harmony.js` is lyrics-overlay's
  `shared/harmony.js` unedited (`harmonize`: parts for a sheet's melody),
  with `harmony.sha256`, checked by the same test. It imports
  `./lead-sheet.js`, so take both copies from the same lyrics-overlay
  commit: `cp <lyrics-overlay>/shared/harmony.js . && sha256sum harmony.js
  > harmony.sha256`, then `npm test`. Like `lead-sheet.js` it is an ES
  module and is typechecked directly.
- **It is an ES module.** It uses `export` (the same bytes run in GJS and
  Node), so a page imports it from a module; a classic `<script src>`
  would throw. `tests/test-lead-sheet.js` fails if any page loads it as a
  classic script.
- **Fixtures.** `tests/fixtures/lead-sheet/lantern-road-l3.json` is a
  made-up four-bar L3 sheet (pickup, slash chord, a note tied over a
  barline, both hands). `sheet-example.json` (served; the page's "load
  example") is an original sixteen-bar song with an intro, an interlude
  bar, dotted rhythms, a triplet, melismas and a simple L3 piano part.
  Tests use these rather than inventing shapes.

#### The Sheet page (`sheet.html`)

The page that reads, plays and sings a lead sheet. It is the repo's only
module page: classic shared libraries load first (piano-core,
pitch-detect-core, music-constants, notation-spelling, practice-controls,
settings-store, youtube-iframe-api), then `sheet-app.js` as
`<script type="module">`, which imports three modules (and through them
the `lead-sheet.js` and `harmony.js` copies):

| Module | Owns |
|--------|------|
| `sheet-model.js` | Pure derivations: timeline, tempo map, transposition, notation tokens, playback events, L1 lines, line breaking, the harmony practice part, the recording clock |
| `sheet-view.js` | Drawing: VexFlow staves, text layer, cursor, highlight, sung trace |
| `sheet-app.js` | State, controls, file loading, transport, microphone, print |

- **Import map.** `bump-version.sh` rewrites `?v=` only in HTML, so every
  module import (`'./lead-sheet.js'` and the rest) is mapped in
  `sheet.html`'s import map to a `?v=N` URL. `tests/test-sheet-page.js`
  fails when a module import has no versioned entry.
- **Notation tokens.** `notateLine` turns one non-overlapping voice into
  per-bar tokens (note, rest, or invisible spacer for a second voice),
  splitting at barlines and into written values (whole to 32nd, dotted,
  triplet; fewest pieces, then fewest triplets) joined by ties. Metric
  rules keep the beat visible:
  - Rests never span a beat boundary (`beatTicks`: the denominator's note,
    or a dotted note in compound meters), except that in 4/4 either half
    of the bar takes one half rest.
  - In 4/4, a note that starts off the beat and crosses the middle of the
    bar is tied there. Other syncopations across a simple beat stay one
    note, as written music does.
  - In compound meters (6/8, 9/8, 12/8; lyrics-overlay writes triplet-feel
    songs in them since 2026-12-10), a note never hides the dotted beat
    (`compoundNoteSpans`). It is tied at the first beat it crosses from off
    the beat. Its whole beats are dotted values, and anything left after
    its last beat is tied on. So four eighths from beat 1 are a dotted
    quarter tied to an eighth, and a full 9/8 bar is a dotted half tied to
    a dotted quarter, never a whole tied to an eighth.

  Every bar's tokens sum exactly to the bar (tested on
  both sheets). `notateSheet` produces every staff line a level draws
  (vocal line, each hand's layers); the view draws exactly that. Beaming
  also comes from the model (`beamGroupTicks` / `beamRuns`): counting beats
  (`beatTicks`, for rests and compound-note splitting) and engraving beam
  groups are separate policies (so `3/8` counts by eighths while beaming
  its three eighths together), and `beamRuns` groups notes by their true
  position in the bar (`positionInBar`), honoring rests, spacers and pickup
  offsets. A length
  no written value reaches (1, 2 or 5 ticks) throws `NotationError` naming
  the bar, beat and part: the sheet is off the notation grid, and nothing
  rounds it. `writableLevel(sheet)` runs `notateSheet` per level once when
  a sheet opens, so such a sheet opens only up to the highest level it can
  draw, with the reason beside the level buttons (L1 is words and chord
  names, always drawable). Every action that changes what is drawn
  (opening, level, key, melody octave, harmony, range, play source, size)
  derives the shown sheet, its timeline and its harmony part together
  (`deriveDisplay`), and the draw stages offscreen (`view.prepare`)
  before committing browser storage, page state or the visible DOM, so a
  render failure leaves the previous sheet intact and offers an "L1"
  recovery fix. Accompaniment hands split into layers: events with the
  same start and length merge into one chord; an event overlapping every
  layer opens a new one (a held bass under moving chords).
- **Spacing.** VexFlow spaces by glyphs and durations only, so lyrics and
  chord names collided. `sheet-view.js` keeps VexFlow's formatter for
  modifiers and then sets every tick context's x itself
  (`spaceColumns`): a duration-based base width, room for each glyph,
  centered lyrics that never touch, and left-anchored chord names that
  never touch. Text widths are measured in the text layer's font. Line
  breaking packs bars by the same widths.
- **Multi-bar rests.** `drawnBars` merges a run of two or more bars that
  are empty in every staff line into one drawn bar (VexFlow
  `MultiMeasureRest`, its count in a row of its own under the chord
  names, since "Am" beside "13" read as Am13, and above the treble staff
  on L3). A run breaks before any bar that starts a chord, a section, or a
  key or meter change, and leaves bars with mid-bar chord changes
  (`tick > 0`) unmerged so every chord keeps its beat and spacing. Collapsed
  rests still record in the vocal token stream so lyric extenders close
  before them. The merged bar spans its bars' ticks; `xAtTick` /
  `seekBarStartTick` map ticks linearly across it and clamp clicks to the
  clicked system's bars, so the cursor and trace cross evenly and a click
  seeks to the bar under it. Lyrics-overlay's produced sheets of 60 real
  songs are 36% empty vocal bars at L2; merging takes 11% of L2 systems
  away (L3 rarely merges: the produced left hand plays each bar).
- **Text over staves.** Chord symbols, lyrics and section labels are HTML
  spans laid over each system's SVG, so they center exactly, scale with
  Size and print as text. A word-final syllable sung over more than one note (a
  melisma or a tie) gets an extender line to its last note, continued
  across a system break. Low melodies (median below C4) are written an
  octave up under a treble clef with an 8 below. Tuplet numbers sit
  above sung staves, in a band reserved there, because the lyrics sit
  right under the melody; on the piano they go on the stem side.
- **Transposition = key shift + melody octave.** The document stays
  concert pitch (it refuses unknown fields). The view's key shift
  (-6..+6) moves notes, chord roots and basses and the key; the melody
  octave (-2..+2) moves only the sung line, so a low voice sings a high
  song an octave down while the piano part keeps its register.
  `fitTransposition` picks the least overflow from the singer's range,
  then the smallest key shift (the key stays whenever an octave move
  alone fits), then the melody nearest mid-range.
- **Timing.** Positions are bar + tick (`TICKS_PER_QUARTER = 24`);
  `tempoMap` converts ticks to seconds under the tempo changes at a speed.
  A recording's bar seconds are a second clock, used only while following
  the recording (below).
- **Playback.** `playbackEvents` plays the shown (transposed, reduced)
  sheet: the melody, the harmony part when one is drawn, and the piano
  part on L3 or each chord on L1/L2
  (`chordVoicing`: bass 36-47, chord 55-66, struck again at each barline).
  The transport works like Staff's: a frame loop hands notes over ahead
  by a margin plus the device latency through
  `PianoCore.playMidiChordAudibleIn` (one onset and latency for a whole
  chord). Any change while playing (level, key, melody octave, parts,
  speed, seek) kills the sounding voices and reschedules from the same
  tick: old-settings notes never sound after a change (the playback law).
  It resumes with the notes still held at that tick (`resumeIndex`),
  struck again for their remainder, so a change mid-note is heard at once;
  nothing sounds before the resume point, so a count-in stays clicks only.
  Play waits for the audio context and the samples; each Play takes a
  request number that Stop, Pause and opening a sheet advance, so a Play
  still waiting can never start after them (the button reads "Starting"
  meanwhile, and pressing it again cancels).
- **Harmony practice part** (Ernest, decision 5, 2026-12-14: the same
  two-part practice as Lyrics Overlay). `practicePart(shown, direction,
  range)` writes one part for the shown sheet with the harmony copy's
  `harmonize`, below or above the melody: never more than an octave from
  it, never crossing it, and inside the singer's range (My low / My
  high). The part is regenerated on every redraw (level, key, melody
  octave, range) and never saved or edited. Fewer than 7 semitones of room
  between that window and the range, or a part that would rest
  throughout, is `no-room`; any other refusal from `harmonize` is
  `refused` with its message; both show beside the Harmony buttons with
  one-tap fixes (the other direction, Off) while the sheet still draws.
  The part sings on the melody's rhythm, so it is notated like the melody
  (`notateLine`, the same clef rule) and drawn on its own staff under the
  lyrics, sharing the melody's columns, beams, tuplet band and multi-bar
  rests (no count on its staff). L1 has no staves, so no part. The
  readout and sung trace stay on the melody.
- **Following the recording** (Ernest, decision 6, 2026-12-14, option B).
  A sheet whose source is a YouTube video (`recordingClock`: null for
  any other source) offers Play: piano / recording. Choosing the recording
  loads the player API (`youtube-iframe-api.js`) and a 240x135 player in
  the stage, at `AudioVolume.MEDIA_PERCENT`. The recording's playing time,
  run on between the API's reports, maps to a tick through the bars'
  start and end seconds (linear inside a bar; before the first bar is
  tick 0; a gap between bars waits at the next bar's start), which moves
  the cursor, highlight and sung trace (samples count only inside the
  bars). Play, Pause, Stop and a click on the score drive the video
  (`seekTo` the bar's seconds); the video's own controls drive the sheet.
  The recording cannot change pitch or speed, so while it is chosen the
  sheet shows the written key (the saved key shift stays for the piano),
  and Key, Speed, fit my range and the piano's part switches are disabled.
  Sheet's piano never sounds meanwhile (`restartTransport` throws if
  called). Player errors (2, 5, 100, 101, 150) and a failed API load show a
  notice with fixes (play the piano, open on YouTube, try again). The
  choice is not saved: opening a sheet starts on the piano.
- **Sung trace.** `NotationSpelling.continuousStaffStep` (shared with the
  Staff page's scroll view, which used to hold its own copy) maps a
  continuous sung MIDI value to the key-spelled staff step; the trace
  draws on a canvas over each system's vocal staff while playing.
- **Printing.** `beforeprint` redraws at paper width (700 px, scale 1);
  print CSS hides every control, the cursor and the trace, keeps each
  system on one page, and undoes the site shell's screen clipping (body
  and `.container` fit the viewport and `main` scrolls; on paper that cut
  the sheet to one page). Lines that must print are borders, not
  backgrounds (browsers drop backgrounds). `afterprint` restores the
  screen layout. Checked by rendering the example to PDF in Chromium
  (L3: three Letter pages, no system split).

#### Import from Lyrics Overlay (`window.postMessage`, protocol 1)

Ernest chose this hand-off on 2026-12-10 (option B). The page is served
from https://fuseki.net. Lyrics-overlay's service runs on loopback only,
sends no CORS headers, and takes page requests only from its own origin.
So the two pages talk window to window instead: no request crosses into the
loopback service, and the Sheet page never needs to know whether that
service is running. Sheet owns this protocol; lyrics-overlay implements the
sender.

1. The overlay's own page (origin `http://localhost:8792` or `http://127.0.0.1:8792`) opens
   `https://fuseki.net/voice-wei/sheet.html?import=lyrics-overlay` with
   `window.open(url, 'voice-wei-sheet')`. The named window reuses one
   Sheet tab. The call must keep the opener: no `noopener`.
2. Sheet posts `{type: 'voice-wei-sheet-ready', protocol: 1}` to
   `window.opener` for each allowed loopback origin (`http://localhost:8792`
   and `http://127.0.0.1:8792`), so the browser delivers only the matching
   one and drops it for any other opener.
3. The overlay checks that the ready message's `event.origin` is
   `https://fuseki.net` (or the local dev server it opened), then replies to
   `event.source` with that origin as the target:
   `{type: 'voice-wei-lead-sheet', protocol: 1, name: <song name, non-empty>, sheet: <format v1 document>}`.
   Send the full L3 document (lyrics-overlay's
   `GET /api/lead-sheet?videoId=<id>&level=L3`). Sheet builds L1 and L2
   from it with `reduceToLevel`, and a reduced sheet cannot be raised, so
   an L2 document opens with its L3 button off.
4. Sheet ignores messages of other types. It refuses `voice-wei-lead-sheet`
   messages from any origin other than `http://localhost:8792` or
   `http://127.0.0.1:8792` with a notice and no reply. Otherwise it opens
   the document through the same `openSheet` path as a file: validation,
   transposition fit, saving. It then answers the validated `event.origin`
   with `{type: 'voice-wei-sheet-opened', protocol: 1, ok: true}` or
   `{..., ok: false, error: <the notice text>}`, so the overlay can show
   the outcome too. A sheet sent later to the same window opens the same
   way.
5. Failures the reader sees, each with the open-file fixes:
   - opened for an import with no live opener (by hand, in a new tab, or closed);
   - no sheet within 8 seconds (`IMPORT_WAIT_MS`);
   - a sender from the wrong origin;
   - a protocol mismatch (formatted safely without invoking `toString` on untrusted objects);
   - a document the format refuses;
   - browser storage quota failure (leaves the previous open sheet and display intact);
   - a rendering failure or unexpected import error (candidate renders offscreen before committing storage, state or display, so a render failure rolls back cleanly and still answers `{ok: false, error}` when the sender window is live; URL cleanup and error-notice rendering are isolated so neither can prevent the reply).

   Each refusal or import failure logs a warning/error and records telemetry
   `sheet.import.error` with a code (`no-opener`, `timeout`, `origin`,
   `protocol`, `schema`, `storage`, `render`, or `internal`). After the
   import, a failure (including wrong origin), or any manual file/example
   open, the page clears the wait timer and drops `?import` from its
   address, so a reload restores the saved sheet and a stale timer cannot
   overwrite manual recovery.

`tests/test-sheet-page.js` plays the overlay with a routed page at
`http://127.0.0.1:8792` (and `http://localhost:8792`). It checks the handshake,
schema refusal and its reply, wrong-origin rejection and URL cleanup, no-opener
and closed-opener notices, timeout, protocol rejection (including
`{toString: null}`), null `event.source`, storage quota failure, render failure
with full rollback and L1 recovery, exception-safe acknowledgement when
`history.replaceState` / telemetry / notice rendering throw, re-import while
starting, manual recovery during an outstanding import wait, and VexFlow
beaming in `3/8`, `6/16`, `6/8` rest-led bars, and `6/8` pickups.

How the other modules line up with the document (audit 2026-12-09):

- `piano-core.js`: the document's pitch range (MIDI 21-108) is exactly the
  sampler's A0-C8 (`tests/test-lead-sheet.js` checks both ends).
- `pitch-detect-core.js`: `PitchSample.midi` is continuous MIDI, the same
  unit as melody `midi`; the readout compares them directly.
- Keys: the document stores `{root: pitch class, type: 'major' | 'minor'}`;
  both types are `SCALE_PATTERNS` ids (`minor` is natural minor), so
  `NotationSpelling` spells signatures and notes from them unchanged.
- Chord names: `chordSymbol(chord, pitchClassName)` takes the namer, so
  the view passes key-aware spelling (`scaleAccidentalPreference`); the
  document never holds a symbol string.
- `staff-scroll-view.js` cannot draw a lead sheet: it fixes 4/4, knows
  only eighth to whole durations, takes scale-degree offsets rather than
  MIDI, and has no ties, dots, triplets, lyrics or chord symbols. Bending
  it would make it worse at the Staff page's job, so the Sheet page has
  its own engraving.
- `stage-app.js` / `stage-store.js`: Stage keys tracks by an 11-character
  YouTube `videoId`, the same identity as a `{kind: 'youtube', videoId}`
  source, and bar seconds would let a sheet follow the playing video. The
  document's own `videoId` check is looser (6-20 characters), so a lookup
  by `videoId` must use Stage's rule.

CSS: `style.css` (global shell) -> `practice-controls.css` (shared
primitives: vf-btn chips, step fields, segment rows, display toggles,
transport buttons, history lists, pitch-test panel) -> one page stylesheet.
Page CSS may override primitives; never the reverse. The full button/control
class inventory per page, with its unification plan, is
[controls.md](controls.md).

- `style.css` makes the `hidden` attribute always hide (`display: none
  !important`), so code shows and hides elements with `element.hidden`
  and no component needs its own `[hidden]` rule (2026-10-27).
- The `vf-` prefix on our control classes (`vf-btn`, `vf-row`,
  `vf-options`, `vf-label`, `vf-compact`) is historical. VexFlow's SVG
  classes share it (`vf-stavenote`, `vf-notehead`); those are VexFlow's,
  never styled as controls.
- Settings cards are `.settings-card`; the sticky transport row on the
  practice pages is `.transport-row`.

## The playback law

Old-settings audio never overlaps new-settings audio, and stop means stop.

`piano-core.js` is a voice engine, not a wrapper around Tone.Sampler:
every note is a registered voice (its own buffer source + gain node) with
an authoritative end time. `stopAll()` kills each voice with a 20ms declick
ramp - the master output is never muted, so nothing can "come back". The
kill is scheduled at the raw audio clock (`Tone.context.currentTime`), not
`Tone.now()`: that is ~100ms of lookAhead later, and `playMidiAudibleIn`
may start a new voice 5ms out, so a lookAhead kill let old and new voices
sound together (tests/test-playback-engine.js reads the audio times).
`activeVoices()` reports exactly what is sounding. Notes get a 0.25s damper
fade at their musical end. Playback loops are cancelled via monotonic
tokens (`playToken` / `playbackId`); a superseded loop checks its token and
exits.

Timing has two dialects. `playMidi()` starts at Tone's safety lookAhead
(~100ms after the call) - fine for sleep-driven loops where nothing
visual races the sound. A transport with a visual clock (the Staff
scroll's now-line) must instead hand notes over early and schedule the
exact audible onset with `playMidiAudibleIn()`, which subtracts the
reported device latency (`audibleLatencySeconds()`: baseLatency +
outputLatency - the latter is large on Bluetooth). Firing at the visual
moment itself puts every attack audibly late against the display.

## Pitch pipeline

The singing listen-and-draw system, end to end:

```
Microphone (getUserMedia)
 v  pitch-detect-core.js - capture + detection + recording
AnalyserNode (fft 2048) -> autocorrelation detector -> glitch holdback
 -> voice-gated clock -> history: PitchSample[] {time, freq, midi, cents, note}
 v
pitch-trace-view.js - canvas renderer (rails, targets, sung line, playhead)
 ^ data via provider callbacks              ^ verdict colors
pitch-test-panel.js - embeddable panel (owns session, canvas, guide, options)
 v  per-note windows
pitch-score.js - the one definition of "did you hit the note"
 v                                      (held notes, Pitch only)
progress-store.js - takes, trend lines   scale-finder.js - which keys fit
```

**Capture and detection** (`pitch-detect-core.js`, the only file allowed
to call getUserMedia - ast-grep enforced). `createMicCapture` owns the
AudioContext, a 2048-sample analyser, and reusable buffers. `readPitch()`
runs the McLeod Pitch Method (MPM: NSDF key-maxima with a clarity
threshold and parabolic interpolation - the standard tuner algorithm,
designed against octave/harmonic locks) on a half-rate copy of the
buffer, evaluating ONLY the periods a voice in the singable band can
produce (~280 lags; a frame costs ~0.3ms whether voiced or not, and
nothing outside the band ever costs a multiply). A subharmonic check
steps a pick down to a 1.5x/2x/3x-period peak only when that peak is
clearly more periodic (a dominant harmonic masquerading as the note),
and never below the band. "Clearly" depends on where the pick is: a pick
above the band cannot be the singer and walks down on a 0.015 gain; a
pick inside the band needs 0.05. A voice whose alternate cycles differ a
little in loudness or length correlates better at twice its period while
still sounding at its own pitch, and the single 0.015 margin read such
voices an octave low (2026-11-03: a sung Bb4 drew on the Bb3 rail). It returns nothing when the signal is too
quiet (RMS < 0.01), unclear (NSDF clarity < 0.8), or outside the
singable band (VOICE_MIN_MIDI D2 to VOICE_MAX_MIDI D5 - below a
barbershop bass line's low notes up to a whole step above the default
Scales key's top C5; out-of-band detections are the room and the gear,
not the singer, and read as silence). The top must clear every note a
default exercise asks for: the walk-down treats any pick above the band
as a harmonic, so a note really sung above the band does not read as
silence - it draws an octave low. With a Bb4 top, the default scale's
B4 and C5 drew as B3 and C4 or nothing (2026-11-08). Raising the top
further trades for octave-high reads of low voices with a strong 2nd
harmonic (G5 top: 5% of such frames; C6: 11%). Otherwise it returns
fractional MIDI plus cents deviation. `tests/test-pitch-detect.js` holds
the octave contract in Node against synthetic sung notes (glottal pulses
with jitter and shimmer through vowel formants, with and without a
phone's low cut): ordinary voices read on their note across D2-Bb4 with
no octave errors; B4-D5 read on their note with a few octave-low frames
("ee" and "oo" put the first formant near half the sung pitch there);
voices with alternating cycles stay on their note; a dominant 2nd
harmonic still reads as the note; and out-of-band tones and noise read
as no pitch. The band is
deliberately the OWNER's instrument, not the exercise's: it never moves
with the selected key, range, or targets, so it cannot re-introduce
target-coupled filtering.

**Recording** (`createTraceSession`, same file). A requestAnimationFrame
loop reads a pitch every frame and appends accepted samples to `history`.
Three mechanisms sit between detection and history:

- *Glitch holdback*: a jump > 5.5 midi arriving within 220ms of the
  previous sample is held back until 3 consecutive samples agree at the
  new level (within 1.2 midi, inside 260ms), then all held samples are
  flushed together - a real leap loses nothing. Voices cannot leap that
  far and settle within a frame or two; brief detector scrapes (octave
  errors, harmonic locks, breath transients) can, and never reach the
  trace. This is the ONLY rejection in the pipeline.
- *Voice-gated clock*: with pause-on-silence on (the default), time only
  advances while voice is detected, so a take does not scroll away while
  the singer breathes. Off means wall-clock from the last reset.
  `setMaxSilenceMs` grants each pause an allowance: the clock keeps
  running for up to that long into every silence, then stops (default
  0). Pitch uses 400ms, so a pause leaves a visible gap wider than the
  250ms line break, or no limit when its "Time passes in silence"
  switch is on. A change applies from that moment on: silence already
  counted stays counted, so switching mid-pause never jumps the chart
  (`tests/test-trace-session.js`).
- *External take clock*: a page whose exercise runs on its own transport
  (Staff's moving sheet) supplies `takeClockMs`; while it returns a
  number, that IS the take clock - samples are stamped with it and the
  chart, targets, playhead, and scoring all share it, so the take can
  never drift from the transport. Voice gating does not apply then.

**The instrument law: the chart draws what was actually sung.** The
voice line derives only from the sung history. There is no
rails/target-based discarding. The frame is equally stable chart
furniture: for the shared test panels it spans the rails AND targets
(plus a small pad) and the sung history never resizes it - a momentary
low or high note used to rescale the whole chart mid-take, crushing the
lanes and disorienting the singer. Out-of-frame singing stays recorded
at its true pitch (and still scores) but is clipped off-screen. Trace
and Pitch supply an absolute user-selected vertical frame with the same
clipping. Pitch's "Fit to singing" sets that frame from the held notes
on request; the frame never follows the voice on its own (the old
voice-following frame grew with every stray note and could not shrink
until a reset). In every mode the frame never clamps, moves, or
recolors the voice line.

**Rendering** (`pitch-trace-view.js`). A pure canvas renderer that pulls
everything through provider callbacks: `rails()`, `targets()`,
`history()`, `clockMs()`, windowing options, and an optional absolute
`verticalBounds()` frame. Rails come in three tiers:
emphasized (the core scale, solid green), context (neighbor notes in
their own sky-blue color - Trace uses this for the 3 scale notes below
the root and the 3 above the octave), and dimmed (dashed faint green,
e.g. expanded-range octaves). Label gutters are measured from the actual
rail labels each draw, and `railLabelsBothSides` (Trace, Pitch) mirrors the
labels on the right edge with a matching gutter. When rails sit closer
than a label is tall (Pitch's semitone rails on a phone), labels thin
out by `labelPriority` - Pitch ranks root, fifth, third, the other key
notes, then out-of-key notes - and a rail whose label is skipped still
draws. Chart text is opaque white or sky blue (owner display rules);
only the lines are translucent. The sung line breaks
across silences > 250ms and across unconfirmed fast jumps. Target bands
are bare outlines of the hit zone (`BAND_CENTS`, matching scoring's OK
tolerance by convention) - scoring verdicts never recolor them;
judgment lives in readouts and progress, not in the chart. The view
does not load `pitch-score.js`.

**Time axis is stable.** Window WIDTH comes from the page (content
duration, or the 2-120s rolling width that Trace's Window stepper and
Pitch's Width slider pick from `PracticeControls.WINDOW_VALUES_MS`)
and does not grow with the clock. Growing it used to continuously squeeze the whole chart
- the classic Trace twitch. The playhead always scrolls inside that
fixed width.

**Drawing is never throttled.** A scrolling chart stepped at uneven
intervals reads as twitching (a 50ms gate polled from a 60Hz frame loop
alternates 3- and 4-frame steps), so live surfaces redraw every
animation frame - the draw itself is cheap and bounded (decimated trace,
a dozen rails and bands). `RateGate` throttles apply only to ANALYSIS
(scoring, ~100ms) and TEXT readouts (~50ms), never to the pixels.

**The embeddable panel** (`pitch-test-panel.js`). Phrases (Test), Scales
(Sing), and Intervals (Sing) embed the same component; a page supplies a
typed `PitchTestPanelConfig` (key, rails, targets, content duration,
`playNote`). The panel renders its own markup, owns the trace session,
and sequences guide playback from the same target spans it draws - guide
and notation cannot disagree. See "Typed contracts" below for the
exclusivity and never-auto-play rules.

**Scoring and progress**: `pitch-score.js` grades each target's window
(see "Pitch correctness" below); completed takes are recorded through
`progress-store.js` with per-note verdicts and signed cents bias, feeding
the trend line and weak-spot line.

**Live-loop budget: never re-chew the take.** Per-sample work happens
once, when the sample arrives; per-tick (50ms) work is bounded by the
number of held notes and targets, never by take length. Concretely: the
panel segments incrementally (`PitchScore.createSegmenter`, pulled from
`session.history` as it grows) and each tick only re-runs the alignment
(`alignSegments`); the phrases take plan is memoized on its input key
(targets, rails, and duration all read it every tick); the view finds a
fixed window's visible slice by scanning back from the end of the
time-ordered history; the stable rails/targets frame and the fixed
vertical bounds of Trace and Pitch require no history scan; Pitch's
scale finder segments incrementally the same way and re-ranks at most
twice a second over held notes (work bounded by notes, not samples);
Trace rebuilds its
rails/targets/window model only when a setting or the pattern text
changes and the frame loop just reads it back (no per-frame pattern
parsing or scale spelling); and the detector stops scanning at the
deepest singable period, which caps the cost of pitchless frames
(breath noise used to trigger a full scan). Measured on a simulated
10-minute take: the old per-tick scoring re-chewed 36k samples in ~15ms
per tick (plus allocation/GC pressure, the felt "grinding"); the
incremental path is ~1.4ms.

Consumers: the Trace page uses session + view directly; Phrases, Scales,
Intervals, and Staff go through `pitch-test-panel.js`; Pitch uses session +
view directly for its unscored listening chart, feeds held notes
(`PitchScore.createSegmenter`) to `scale-finder.js`, and runs its
call-and-response/play-along exercises on the same session (scored
through the same `pitch-score.js`); ears uses low-level `createMicCapture` for
its hold-detection loops. User-facing behavior per page is in
[tools.md](tools.md); per-setting behavior in [parameters.md](parameters.md).

Media keys and the now-playing surface: phrases, scales, intervals, ears,
and the player register hardware play/pause/next handlers through
`media-session-core.js`, which is the ONLY writer of
`navigator.mediaSession` and `document.title` (ast-grep enforced). The one
exception is Books, which never loads `media-session-core.js`: its shared media
player owns the Media Session there (title "Book · Chapter" or "Book" when
unsubdivided, continuous timeline position, play/pause/seek, previous/next
author-native chapter/page via `MediaPlayer.attach` and `BookChapterSource`) and
does not write
`document.title`; `tests/test-media-player.js` fails if a page loads both. The core
composes stable track identity/artwork, changing primary and secondary display
lines, true media position, and playback state without letting one concern
overwrite another. It fans the primary line out to car/lock-screen title
metadata, the tab title, and
the site-header heading. Reporting `setPlaybackState('playing')` automatically
secures session ownership via the silent-WAV loop (without it, Chrome routes
the car display to whichever frame is audibly playing; with a YouTube iframe
that means youtube.com's metadata, not ours). The core self-primes on the
first user gesture; pages never wire activation.
Trace and pitch-meter deliberately do not register - they are
watch-the-screen tools where hardware keys add nothing.

The Lyrics player intentionally changes both presented text lines within one
continuing song: timed lyrics own the primary/title line, while identity or a
generated report owns the secondary/artist line. Track identity, both display
lines, YouTube position, artwork, and silent-audio session ownership remain
separate concepts; see
[media-session-lyrics-design.md](media-session-lyrics-design.md).

**Deadline scheduling, not polling.** Timeline-driven UI (the player's
progress bar, time text, lyric highlight, and now-playing listening text)
never runs on a fixed-interval timer. The moments at which those
surfaces change are computable in advance (the next synced-lyric or song-report moment,
the next whole display second), so the renderer draws once from the
player's ACTUAL current time and sleeps until the earliest upcoming
deadline (`scheduleNextProgressRender` in player-playlist.js). Every
wake re-reads real time and renders idempotently, so early timers,
buffering stalls, and drift self-correct; pause freezes the clock, and
seeks / lyric arrival / resume call `resyncProgressClock()`. Polling is
acceptable only where the data source is genuinely eventless and
continuous: mic frames (requestAnimationFrame in pitch-detect-core) and
the deploys dashboard's remote refresh.

## Pitch correctness (one owner)

`pitch-score.js` is the single definition of "did the singer hit this note,
and how accurately?". The embedded sing/test panel and the Pitch tool's
call-and-response and play-along exercises all go through it; no tool
carries its own thresholds (they had previously drifted - a 1.5
vs 1.5-but-`<` match window, 3 vs 5 minimum samples, 10/25 vs 15/30 bands).

**Takes are scored as sequences, not clock windows**
(`PitchScore.scoreSequence`): the sung history is segmented into held
notes (split on time gaps and sustained pitch moves; fragments below
`MIN_VOICED` are transition glides, dropped) and aligned in order to the
target notes by minimal-cost dynamic alignment (tolerates false starts,
skipped notes, and one hold serving repeated equal targets). Each
aligned pair is graded by `scoreWindow`. The take clock never decides a
verdict - holding a note twice its slot, or breathing between notes,
scores identically. This is forced by the voice-gated clock: breaths are
zero-width in voice time and note durations are the singer's own, so
fixed windows misassign samples by construction. Fixed windows remain
only where a window is physically real: the Pitch tool's timed
call-and-response periods.

The alignment is a PREFIX of the targets: only notes the singer has
reached can carry a verdict. Inside the prefix, a matched note verdicts
the moment the singer moves on and a skipped-over note is missed; every
target beyond the prefix stays pending - the future never changes color
while singing continues. An unreached target resolves to missed only
once the voice has gone quiet AND the take clock is past its slot.

The model, from one consistent idea of correct:

1. **Attempt** - at least `MIN_VOICED` voiced samples in the note's window,
   else it is "didn't sing it", not "wrong".
2. **Identity** - the pitch actually sustained is the **median** of the voiced
   samples (robust to onset slide, release, and octave glitches, which a mean
   is not). It must sit within `IDENTITY_CENTS` (140c) of the target, and a
   majority of samples must be within that band, so wobble around the target
   is not credited as a hold.
3. **Accuracy** - graded from the median absolute sample error: good <= 30c,
   ok <= 60c, otherwise missed (reached but too loose for a clean rep).
   (Bands doubled 2026-07-08, owner-directed: the tight bands read as
   punishing in real takes.)

`biasCents` is the signed median pitch error (+ sharp, - flat), while
`avgCents` is the median absolute sample error. Opposite wrong pitches cannot
cancel into a good verdict. Identity requires a strict majority in its band.
Pitch call-and-response and play-along both have real per-note turns: each
turn owns its sample slice and uses `scoreWindow`; a partial play-along turn
is scored on Stop if it contains singing. Their accuracy average includes
misses. A response starts only after `piano.whenSilent()` has waited for the
registered voice ends and output latency, not a guessed note duration.

## Scales engine rules (movement styles, exercises)

The scales feature plays musical patterns built from:

1. **Section length** - the semitone range ('1o', '1o+3', '1o+5', '2o')
2. **Scale** - which notes within that range (patterns in
   `music-constants.js`)
3. **Root, direction, repeat, rising/shifting, movement style**

`scales-patterns.js` builds every pattern as a pure function of these
(MIDI in, MIDI out); `scales.js` reads the settings, plays, and shows.
`tests/test-scales-patterns.js` holds each movement style to its example
in [scales-patterns.md](scales-patterns.md) and checks the first two rules
below for every style and direction.

Vital rules that have caused bugs before:

- **Section notes are sacred**: every section note must be played AS a
  section note; movement styles only add extras around them and never
  change which notes are section notes.
- **Determine section notes first** (with turn-point deduplication:
  up+down plays ...B-C-B..., never ...B-C-C-B...), **then** apply movement.
- **Extras may exceed the section range** (degree 9, 10...) but the final
  note of a round trip gets no extras - the ear expects clean resolution.
- **No movement style may add extra gaps**; the 1s section divider exists
  only between repeats when looping forever. The ladder's rung gap is the
  one configurable exception: it is an explicit setting (`ladderGapMs`,
  0 = straight through), never a hard-coded pause.
- Movement groups are explicit objects `{ notes, sectionIndex, isChord }` -
  playback and display read these properties, never special-case by name.
- `scaleNotesFrom` walks the scale's pitch classes with a true modulo, not
  array extension, so any number of steps continues into the next octave
  (a seventh down in a five-note scale wraps more than once).
- **Rising** transposes the whole scale by semitones each repeat;
  **shifting** moves the start within the same scale; **chop head** drops
  one more leading note each pass (12345678, 2345678, ...). Mutually
  exclusive; rising and shifting imply repeat-forever, while chop head
  plays one shrinking cycle per repeat.
- **Ladder** replaces section-note traversal with overlapping fixed-size
  rungs shifting one degree per rung (123, 234, ...); **reverse** plays
  each rung against the travel so its first note is always new (321,
  432, ...). The ladder owns sequence generation, so it excludes chop
  head, exercises, and movement styles (both directions), but composes
  with rising. Boundary law: rung starts always walk the full range -
  terminal ends play out by clipping (678, 78, 8), mid-cycle turnarounds
  reflect over the peak (678, 787, 876), and a forever-no-gap up+down or
  down+up cycle is one seamless triangle whose loop seam reflects too
  (the seam gets the rung gap, not a cycle divider).
- **The settings are what plays.** `playScale()` takes no arguments and
  plays exactly `this.settings`, which only the option buttons, steppers,
  Reset, and Random change; a preset or history row is a settings
  snapshot replayed through `applyConfig`. The buttons, keyboard,
  readout, and history row therefore cannot disagree with the sound.
- **Practice defaults live once**, in `defaultSettings`: `settings` starts
  as a copy, saving and loading take their keys from it (so a retired
  setting leaves storage at the next save), snapshots take their keys
  from it, and `applyConfig` fills any key an older config lacks from it.
  `applyConfig` applies every mode from the snapshot, off included, so a
  mode left on beforehand never survives a replay.
- **Stored values are repaired on load.** Saved settings and presets pass
  through `scalesRepairStored`: a root, scale type, section width,
  direction, move, exercise, or rising step that names no current option
  loads as its default, so retiring an option (the early 'centered' width,
  the voice-only rising steps) never leaves an old value playing
  something its words cannot describe. A scale type stays valid while
  `SCALE_PATTERNS` holds it, so a preset saved with a voice-only scale
  (dorian, blues) still plays it with no Scale button lit.

Interval-pattern instances retain an explicit `KeyContext` and `lengthMs`
with their notes; labels, rails, and playback read the same snapshot. Scale
membership comparisons use `PITCH_EPSILON` for decimal tuning, and exact
just-major ratios are converted to semitones only once in the scale registry.
`ScalesPatterns.buildSingTimeline` preserves group timing and ladder rests;
chords become their section note for the monophonic singing target.

Exercise patterns are degree-offset templates with `'O'` as the
octave placeholder (`five_note`, `octave_jump`, `arpeggio_return`,
`thirds`), so they work for any scale size.

**The keyboard** (`piano-keyboard.js`) is a pure model plus a renderer.
`buildModel({ root, octave, scaleType, notes, whiteKeys })` decides every
musical fact: the labeled keys (the pass's span plus `CONTEXT_DEGREES` = 3
scale notes each way, widened to white edges), each key's degree and
key-aware spelling, microtone markers placed proportionally between their
keys (comparing pitches with a 1e-6 tolerance because decimal microtones
do not sum exactly), and plain piano beyond the labeled keys up to
`whiteKeys`: no degrees, only C keys named, added a white key at a time
on alternate sides and stopping at A0 and C8. `create().show(spec)`
measures the board and asks for as many white keys as fit at
`NATURAL_WHITE_PX` (48px), so keys keep a piano's proportions: a wide
screen shows more piano around the scale, a phone just the labeled keys.
A resize refits on the next frame (refitting inside the observer would
resize what it observes). The view draws in percent of the board width
and owns only the sounding set; an identical model is a no-op, so the
page shows every pass. Lookup is exact by pitch, so a highlight can never
land on a neighbor or another octave. The page decides only which notes
a pass plays (`settingsPass()`, `patternNotes()`), and the readout above
the board is its status surface. Whether the keys print their pitch names
is a view choice, not a musical fact: the model always carries each
label, and `setNamesShown(boolean)` toggles the `kb-names-shown` host
class that CSS requires before any `.kb-name` shows (Scales' `keyNames`
setting, off by default).

## Persistence

All user-facing browser state goes through `settings-store.js` and the
key names in `storage-keys.js`. Do not call `localStorage` directly from
page code except inside those modules (and `api-keys-store.js` for API
keys, which remain plain strings).

A page's saved settings are listed once, as its defaults object (Scales
`defaultSettings`, Lyrics `PLAYER_SETTINGS_DEFAULTS` in
`player-storage.js`, Books `BOOKS_SETTINGS_DEFAULTS` in `ebook-tts.js`). Loading and saving take their keys from it, so a
retired setting leaves storage at the next save with no migration code.

### Envelope format

Every persisted blob uses:

```json
{ "v": "<app version from app-version.js>", "data": { ... } }
```

`app-version.js` is the runtime source; `bump-version.sh` updates it
together with `VERSION`, `shared-header.js`, and all `?v=` cache busters.

### Load policy

| Situation | Behavior |
|-----------|----------|
| Missing key | Keep defaults |
| Legacy flat JSON (no envelope) | Typed merge, then re-save in envelope form |
| Older version envelope | Best-effort typed merge; log partial restore |
| Same version, parse/structure failure | **Serious visible error banner** (likely a bug) |

Failures always log to the console as `[voice-wei persistence] ...`.

### Key registry (`storage-keys.js`)

| Key constant | Purpose |
|--------------|---------|
| `SCALES_SETTINGS` | Scales practice settings (the keys of `defaultSettings`) |
| `SCALES_PRESETS` | Saved scale configs |
| `INTERVALS_SETTINGS` | Intervals patterns + ear-training mode settings |
| `INTERVALS_EAR_STATS` | Lifetime per-interval identification stats |
| `PHRASES_SETTINGS` | Phrases page settings |
| `TRACE_SETTINGS` | Trace page settings |
| `PITCH_METER_SETTINGS` | Pitch tool settings |
| `PLAYER_SETTINGS` | Music player settings (AI provider/model, read-aloud, display) |
| `PLAYER_PLAYLIST` | Working playlist (Songs + membership, no lyric runtime) + current index |
| `PLAYER_FAVORITES` | Favorited tracks |
| `PLAYER_LYRICS_CACHE` | Retired (lyrics moved to IndexedDB `lyricStates`); name stays reserved |
| `PLAYER_LYRICS_VIEW` | Lyrics overlay preferences |
| `EBOOK_SETTINGS` | Books TTS settings |
| `EBOOK_VOICES` | Cached API catalog and Gemini Voice Design voices for Books |
| `ARTICLES_SETTINGS` | Retired with the Articles tab (2026-10-06); name stays reserved |
| `PRACTICE_PROGRESS` | Scored take history (cap 1000) |
| `API_*` | API keys (`API_CLAUDE`, `API_OPENAI`, `API_GEMINI`, `API_ELEVENLABS`, `API_INWORLD`, `API_DEEPGRAM`, `API_CARTESIA` via `api-keys-store.js`) |
| `PANEL_*` | Pitch test panel options per page |
| `TELEMETRY_CLIENT_ID` | Persistent random 16-hex browser identifier for telemetry correlation |

Legacy unprefixed keys are listed in `LegacyStorageKeys` and migrated on
first read.

### Other storage

Books large files: IndexedDB (`voice-wei-books`), not localStorage. The Books
Log is DOM-only. The shared media player keeps its own `media-player:` keys
(`volume`, `speed:audio`) outside `storage-keys.js`, because the library owns
them on every site that uses it; Books turns off its remembered positions.
The statistics client keeps its random player number under
`fuseki-stats-player`, outside `storage-keys.js` for the same reason (see
Telemetry and usage statistics). `telemetry.js` uses `StorageKeys.TELEMETRY_CLIENT_ID`
lazily through `SettingsStore` when loaded (falling back to session id on pages
without `SettingsStore`). The Music Log is persisted in its dedicated IndexedDB as
described under Music player durable history.

Scored practice persists via `progress-store.js` → `PRACTICE_PROGRESS`.

Books keeps large user files in browser IndexedDB (`voice-wei-books`), not
localStorage. Schema v7 (replacing pre-v7 chunk stores cleanly in
`onupgradeneeded`) uses seven object stores so frequently updated records never
carry or rewrite binary `Blob` payloads (`assertMetadataHasNoBlobs` blocks any
`Blob` write to metadata stores):

- `books`: title/author/format metadata, sizes, `unitCount` / dominant
  `unitKind`, calibrated estimated/generated/played durations, read/listen unit
  and character cursors (metadata only — no Blobs).
- `bookFiles`: write-once original upload `rawFile` keyed by `bookId`.
- `units`: author-native text divisions (`chapter`, `section`, `page`,
  `article`, or `book`) with source `[charStart, charEnd)`, word counts,
  estimated duration, and subheading / `Page N` markers; EPUB/HTML units also
  keep sanitized reader markup, with EPUB package images embedded as data URLs
  where possible.
- `audioSpans`: internal engine-native `[charStart, charEnd)` span records
  generated on-demand or in batches, carrying exact/estimated `durationSec`,
  `durationVerified`, audio byte size, and captured voice settings snapshot
  (metadata only — no Blobs).
- `spanAudio`: write-once generated MP3 `blob` records keyed by span key and
  indexed by `bookId`.
- `history`: local read/listen events (play/pause, unit transitions, seeks,
  30s listening samples coalesced in place per unit/day and flushed on
  pause/end/hide, capped at 2,000 oldest-trimmed rows).
- `research`: complete per-book AI Research request/results: multi-paragraph
  context window, unit/offset, question, answer, citations, images,
  model/configuration, elapsed time, and whether speech was enabled at return.

Every IndexedDB owner (`BooksStorage`, `PlayerHistoryDB`, and
`coolness-combine.js`) settles write transactions only on `tx.oncomplete` and
handles `onversionchange` so cross-tab upgrades or `deleteDatabase` calls close
cleanly without blocking. Long-lived connections (`BooksStorage`,
`PlayerHistoryDB`) also clear stale cached handles on `onclose` and `InvalidStateError`
closing errors; `PlayerHistoryDB` reconnects automatically, while Books checks
whether the open book survived and, if Chrome cleared the store mid-session,
halts generation, warns not to reload, and lets the user restore the open book
(copying `bookFiles` and `spanAudio` blobs cleanly via `arrayBuffer()` per item
alongside `books`, `units`, and `audioSpans`) or download its audio/original.

`dev-error-monitor.js` keeps `First (#1)` alongside `Latest (#N)` (and collapses
identical repeats as `repeated Nx`) so repeating follow-on errors cannot erase
the root cause from the overlay.

Books code: `ebook.js` is the page controller (state, views, generation worker,
and UI). Five libraries hold everything that does not need page state, each
loaded before it:

| Module | Owns |
|--------|------|
| `ebook-storage.js` | `BooksStorage`, the only IndexedDB access for Books (lint-enforced), schema v8 stores (non-destructive v7 -> v8 addition of `voiceSamples` + `voiceSampleAudio`), atomic `deleteAudioSpans` partial span cleanup, Blob-free metadata enforcement, and stored record shapes |
| `ebook-parse.js` | `BooksParse`: author-native `BookUnit` builders (`buildBookUnits`, EPUB `#fragment` TOC splitting, PDF outline + `Page N` markers vs `Page 1..N`, HTML `<h1>`/`<h2>` vs `article`, TXT/Markdown/Roman vs single `book`), `snapToSentenceStart`, `extractSpanSlice`, `extractResearchWindow`, `splitParagraphsWithOffsets`, `inferChapterLabels`, `unitDisplayTerms`; pdf.js and JSZip |
| `ebook-tts.js` | `BooksTts`: Gemini 3.8 TTS (30 gender-labeled studio voices, 16 accents with BCP-47 locales, filtered `GET /v1beta/voices` catalog and `POST /v1beta/voices` Voice Design with sample capture), `spanBudgetFor` budgets, in-browser WAV-to-MP3 conversion (`lamejs`), `mergeMp3Blobs`, ~15s excerpts (`extractFifteenSecondExcerpt`), saved settings normalization, and cost estimates |
| `ebook-timeline.js` | `BooksTimeline` (calibrated speaking-rate calculation, non-overlapping `[0, totalSec]` unit timeline composition, buffered range mapping, `snapGapSeekChar`, `planNextGapSlice`, `computeBookTotals`) and `BookChapterSource extends MediaPlayer.Source` (continuous virtual playback over `<audio id="audioPlayer">` + next-span preload for `MediaPlayer.attach`) |
| `ebook-research.js` | `BooksResearch`: the Ask AI request (OpenAI Responses API), reading its result, and rendering answer, sources and images |

Only `ebook-tts.js` calls the Gemini TTS and Voices APIs, only `ebook-research.js` calls OpenAI Responses for Books, and retired OpenAI `/v1/audio/speech` calls are blocked across non-test code (all lint-enforced via ast-grep).

The open-book workspace keeps a persistent top Listen bar (with an on-demand
live generation progress/error bar right beneath it) above a four-view switcher
(`Contents`, `Read`, `Research`, `Manage`). At `>= 980px`, `Contents` and `Read`
render side-by-side in `.workspace-split` (sticky TOC beside the single-unit
reader); below `980px`, they switch cleanly one pane at a time. `Read` renders
only the viewed unit (`viewedUnitId`) — EPUB/HTML units render their sanitized
HTML once with no duplicate plain-text dump, while plain-text/PDF/web units
render `<p class="reader-paragraph">` blocks — and whole-book search scans all
`units` and exposes clickable unit match chips.

Reading and listening positions stay cleanly separated with no ambiguous third
cursor:

- **Saved reading bookmark** (`book.readingUnitId`, `book.readingCharOffset`):
  updated only by explicit reading navigation (tapping a TOC row, stepping
  Prev/Next, or tapping a paragraph inside Read).
- **Viewed unit** (`viewedUnitId`): what the Reader pane currently shows.
  Explicit jumps (**Playing**, whole-book search chips) move `viewedUnitId`
  without overwriting `book.readingUnitId`, so **Latest read** always returns
  to the saved bookmark.
- **Listening position** (`audio.dataset.spanId` / `audio.dataset.unitId` while
  attached; `book.listeningUnitId`, `book.listeningCharOffset`,
  `book.listeningTimeSec` persisted): updated only by `BookChapterSource`
  playback/seeks and explicit audio actions (TOC **Play**, Listen bar,
  MediaPlayer chapter/page navigation). Playback never calls `scrollIntoView`.

This makes Books a browser-local reader/player/generator with a continuous
unit-level clock: `BookChapterSource` presents spans and ungenerated gaps inside
each unit as one `[0, totalSec]` media timeline to `MediaPlayer.attach`,
seamlessly handing off across internal span seams without emitting `ended` (and
ignoring `ended` when paused). Seeking into an ungenerated gap snaps back to
`snapToSentenceStart`, displays an inline notice, enqueues a `priority: true`
target ahead of active batch work, and auto-plays as soon as that span arrives.
`runGenerationWorker` snapshots active TTS settings per span, calibrates
remaining gap durations via `computeCalibratedWps` as MP3 lengths decode, and
extends repeated **+15 min** / **+1 hour** presses in place without gaps or
duplicates. Single hard-wrapped newlines are never sentence boundaries; TXT
heading detection keeps the final occurrence of duplicated TOC headings and
leaves unheaded text as one `'book'` unit.

A Books link (`ebook.html?url=<page>`, `addLinkedPage`) runs once storage is
open: it finds a book by `sourceUrl` or reads the page and saves it through
`saveWebBook`, the same record builder web import uses, with no linked pages.
The book's `narrateWhenOpen` flag is what keeps it narrated: `openBook` (and
saving a key) queues remaining ungenerated text (`generateAllRemaining`) when the
flag is set, so narration interrupted by a closed or frozen tab resumes at the
next opening rather than leaving a silent gap in the car. The link sets the flag
when the page's estimated duration is at most `LINKED_PAGE_NARRATION_MAX_SECONDS`
(3 hours), the most a link anyone can craft may spend on the owner's key;
deleting the book's audio clears it. Like every tool page, Books records
interaction, import, TTS batch, playback, AI research, and storage-error
events asynchronously through `telemetry.js`, while summary usage statistics
count Books active time cleanly via `!media.paused` on `<audio id="audioPlayer">`
(see Telemetry and usage statistics). Provider API keys, cached catalog voices, and TTS settings use
`api-keys-store.js`, `StorageKeys.EBOOK_VOICES`, and
`StorageKeys.EBOOK_SETTINGS`. The visible Log panel is DOM state only and is
lost on refresh/navigation.

Books AI Research takes a typed question and uses `voice-output.js` for
optional spoken replies. The request snapshot captures the listening/reading
unit ID, character offset, timeline position, and a clean multi-paragraph
window (`extractResearchWindow`, up to 6,000 chars); playback time never narrows
by fixed TTS chunk cuts. When an OpenAI API key is saved, the browser sends a
direct OpenAI Responses request (`gpt-5.6`) with required web/image search
(independent of whichever TTS provider narrates the book). One request builder
owns both the actual body and its UI preview; the preview replaces only the
separately shown source text with a size-labeled placeholder, preventing
prompt/configuration drift. Response annotations become clickable
citations/source links and image results become source-linked cards. The whole
record is committed to the `research` store before optional speech starts.
`VoiceOutput` exposes native boundary events so Books can highlight the current
answer sentence without generating audio; sentence/paragraph/page buttons move
the same explicit answer cursor.

Reading and listening ownership is described above; all visibility toggling on
Books uses the `hidden` attribute (`style.css` owns `[hidden]`).

localStorage is intentionally not used for EPUB/PDF/MP3 data: it is
string-only and commonly capped around 5-10 MB. IndexedDB quota is
browser/device dependent; Books displays `navigator.storage.estimate()` and
requests persistent storage by default where supported.

### The Song primitive (music player)

`player-songs.js` (`PlayerSongs`) is the single owner of the player's data
vocabulary. A **Song** is: the YouTube `videoId` (identity - the key that
plays it) plus always-present descriptive metadata (name, artist, year,
album, comment, searchTerm, raw YouTube title/channel, duration). Every
shape the player uses derives from it, and each derived shape has exactly
one constructor in that module:

| Shape | Constructor | Adds to Song |
|-------|-------------|--------------|
| `PlaylistItem` (working playlist) | `createPlaylistItem` | monotonic runtime list id, source kind/label, runtime lyric state |
| Persisted playlist entry | `persistedPlaylistEntry` | source, **no runtime id or lyric runtime** |
| `FavoriteData` | `createFavorite` | `favoritedAt` |
| Known-song history record (IndexedDB) | `historySongRecord` | `firstSeenAt`/`lastSeenAt`, sourceKind |
| Versioned share parameter | `shareParameter` / `songFromShareParameter` | format version around one complete Song |

No player code hand-builds song-shaped objects. Direct YouTube candidates
become Songs through `songFromYouTubeCandidate`, which locally splits common
`Artist - Track` titles and otherwise uses channel/title. Songs enter the
playlist only through `appendPlaylistItem` / `appendPlaylistItems` (append,
render, lyric lookup). A new direct search (`searchDirectAndAddToPlaylist`) or
AI search (`searchAndAddToPlaylist` with `replaceExisting`) **replaces** the
working playlist, while explicit loads (favorites, history lookups, known
songs) append. Replacement loses
nothing: every song is recorded to the known-songs catalog when it is
added, so the working playlist is a matter of convenience over durable
data. Runtime row ids come from one monotonic allocator in `PlayerSongs`;
reload regenerates them, including for older saved entries that still carry
the retired `id` field.

Song fields are plain text from end to end. Search providers (Piped,
Invidious, youtubei) and the AI models answer in JSON, so titles, names, and
comments are stored exactly as received and escaped only where they are
rendered (`escapeHtml`). Nothing parses them as HTML: the retired
`decodeHtml`, a leftover from the keyed YouTube Data API, which HTML-encoded
titles, decoded them through `div.innerHTML`, and a title or model answer
holding `<img onerror>` ran script on the origin that stores the API keys
(security audit, 2026-10-23). The `no-html-parse-for-text` lint rule forbids
that pattern, and `tests/test-player-search.js` proves markup in a search
title or AI field stays literal text and never runs.

The default request boundary is keyless: Enter and Search pass
one raw term to `searchYouTubeCandidates`, then turn up to ten ranked proxy
results directly into playlist rows. `searchYouTube` is the one-result wrapper
used when an AI-selected named song or identity repair needs a single recording
plus same-song alternates. Ask AI alone calls `processMusicSearch`; missing
provider keys therefore cannot block or alter ordinary search.

AI requests are explicit `MusicSearchRequest` records: the logged
`requestText`, a `pageScope`, and the `pageUrls` to read. Typed, spoken, and
history text becomes scope `request` (URLs in the words, or a known page they
name, are read, and the words decide what to take). A direct link,
`player.html?url=<page>&onlyURL=true|false`, becomes `only-page` or
`page-plus-related` through `parseLinkedPageEntry`, which rejects anything
but an http(s) `url` and a `true`/`false` flag (omitted means `true`).
`runMusicSearch` is the one runner for every entry. Page scopes get their own
extraction prompt, one per batch; each returned item states `fromPage`, and
`mergeAIResponseBatches` puts the page's own songs first in batch/page order,
then related picks (commented "Related pick:"), and for `only-page` keeps
nothing without `fromPage`. The page's schema.org music JSON-LD (Music* types,
pruned to identity fields) leads the extraction text, and batches split on
line breaks so no row is cut. Lookups record the whole request, so a History
rerun repeats the same scope. The link's parameters leave the address bar
once its request has run (a mid-run reload or a missing-key stop keeps them),
and a run with no user activation on the page ends at "Playlist ready ... tap
Play" rather than calling play, because audible playback would be refused.

`searchAndAddToPlaylist` delivers found songs one by one but in list order: a
settled search waits only for the searches ahead of it, so a playlist keeps
the AI's (or the page's) order however the network answers.

A song share URL embeds that versioned Song directly in its `song` query
parameter. Opening it never searches for the recording: the exact `videoId`
enters through `createPlaylistItem` with source kind `share`, while lyrics use
the ordinary keyless LRCLIB path. Invalid or unknown-version payloads create
no partial song. A shared song appends when the receiving browser already has
a playlist and becomes the selected item without forcing autoplay.

`PlayerSongs.songFieldsMatchQuery` owns text-search semantics across the
playlist, Known Songs, and Local Song Library: each whitespace-separated query
word must occur somewhere in the fields that surface exposes. Text is
Unicode-normalized and case/diacritic-insensitive; apostrophe variants are
ignored and other punctuation becomes canonical word boundaries. Playlist and
Known Songs expose name, artist, year, and album to search; provenance fields
(`comment`, `searchTerm`, raw YouTube title/channel) cannot create invisible
matches. The local library supplies its visible title, source filename/type,
and imported lyric text; it does not duplicate the matching algorithm.

**Video identity changes have one owner.** `transitionVideoIdentity` is the
only operation allowed to replace a Song's `videoId`. It updates every live
playlist row on an equivalent recording; favorite repair updates only rows
whose normalized name and artist match that favorite's intended song. The
transition rekeys the favorite before refreshing its rows, preserves
`favoritedAt`, resets video-bound runtime state, persists playlist and
favorites, and records the replacement key in Known Songs. A retry candidate
must identify the requested named song before it can cross this boundary.
Lyrics and reports are not copied to the new key; each resolves from its own
`videoId` record.

Every video-bound asynchronous operation captures the `videoId` at flight
start. Its result may write or populate only that captured key and may update a
live item only while the item still has that identity. In-flight maps are also
cleaned by the captured key, so an identity transition cannot leak a flight or
apply an old lyric/report to the replacement video.

Saved favorites receive a targeted repair pass after playlist restoration. A
favorite whose stored YouTube title does not identify its non-empty named song
is searched again through the existing keyless path; valid favorites perform
no YouTube request. A successful repair uses the same identity transition, so
a restored playlist and favorite move together. Mismatched favorites skip
lyric reconciliation until repair, preventing wrong-video lyric state from
being created. When search confirms the existing video key, the transition
still refreshes stale raw title/channel metadata and schedules that now-valid
key for lyrics.

**Lyric state has one permanent owner: IndexedDB `lyricStates`, keyed by
videoId.** Each record is either `found` (carrying the LyricsResult) or
`none` with `checkedAt` - and `none` may ONLY be written by a provider
search that actually answered empty; failures (rate limit, network,
timeout) save nothing, so the song stays unresolved and the next
interaction retries. An optional `lyricOffsetSeconds` on the same record
is the user's permanent timing nudge for that video (positive = show
later lines / correct lyrics that are too slow; negative = show earlier
lines / correct lyrics that are too fast; absent or 0 = use the timed file
as-is). Re-searches preserve an existing offset. The write discipline is
save-then-activate: the store write is awaited first, then the live
playlist item is updated from that same record
(`resolveLyricState` -> `applyLyricStateToItem`). A live item is
therefore only ever 'ready' with data that came from or through the
store - there is no second source that can disagree with it. (An earlier
design kept a fuzzy artist/title-keyed cache in localStorage with alias
and miss maps; keying by videoId in IndexedDB replaced it, and the
`PLAYER_LYRICS_CACHE` localStorage key is retired.)

**Lyrics are never persisted per playlist item, and runtime memory is bounded.**
The persisted playlist carries Songs only; `lyricsData`/`lyricsKind`/`lyricsStatus`
are runtime state re-derived from `lyricStates`. (Persisting full lyrics per
item is what exceeded the localStorage quota at ~100 songs.) In RAM, playlist
rows retain only lightweight status metadata (`lyricsStatus`, `lyricsKind`:
`'none' | 'simple' | 'timed'`, `lyricOffsetSeconds`), while full parsed
`lyricsData` (`plainLyrics`, `syncedLyrics`, `syncedLines`) is retained in an LRU
window of at most 12 recent non-pinned videos (`MAX_RETAINED_LYRICS_VIDEOS`)
plus the currently playing and currently viewed tracks; evicted items re-hydrate
from IndexedDB on demand without provider traffic. Similarly,
`lyricsLookupCache` (30 entries) and in-memory `songReports` (8 entries) are LRU
bounded, `PlayerHistoryDB.listLyricOffsets()` streams only non-zero offsets via
an IndexedDB cursor for library snapshots/sync, History & Cache lists in
`Library & Tools` render via delegated listeners in batches of 100 and release
DOM/arrays when switching away from `tools`, `.now-playing` uses a solid `#05100a`
background (no continuous sticky `backdrop-filter`), `.playlist-row` uses
`content-visibility: auto`, and `#logContent` bounds live DOM lines (`300`) and
displayed line length (`4000` chars) while `PlayerHistoryDB` retains the full
text and batches `enforceCap` checks every 25 writes.

**Every interaction verifies against the store.** Adding a song (search,
favorites, history, restore-at-load) queues its resolution; playing a
song or tapping its row chip resolves it immediately. Resolution runs as
one queued/in-flight job per videoId - duplicate rows, background
reconciliation, and direct play share that job. Store success or retryable
failure broadcasts to every current playlist row with the captured videoId;
an identity transition cannot receive the old completion. Every provider fetch
is bounded by a 12s timeout, so a lookup interrupted by a page suspension
always settles and can never wedge a song in 'loading'. Background resolution
keeps provider concurrency at two videos. LRCLIB requests use the keyless
same-origin `proxy.php` boundary; each video's alternate identity candidates
run serially so the two-video queue is also the real network/PHP-worker bound.
Tapping the chip on a stored `none` forces a fresh provider recheck; a stored
`none` also expires after 7 days.

**Library reconciliation is per song, on every load.**
`reconcileLibraryLyrics` queues every favorite for resolution before the
playlist restore; songs already resolved in the store settle from one
IndexedDB read with zero network, so the pass is idempotent and an
interrupted or failed recheck resumes on the next open by construction.
When identity rules advance, an older timed record that already passes the
new local title/artist gates is promoted to the current `searchVersion` by an
awaited store write, also with zero provider traffic. Older valid simple
records still make their one timed-upgrade request; the resulting current
simple record then obeys the seven-day TTL. Invalid old records and old `none`
records recheck through the provider.

**Timed lyrics first.** The two lyric kinds are named in every
user-facing surface: timed (line-synced) and simple (text only). The
LRCLIB record selection prefers a timed record over a simple-only one
only after title identity and, when known, artist identity pass independent
minimums; duration can rank matching records but cannot compensate for a
different song or artist. Provider lookup uses artist + title without album,
because edition and compilation album metadata must not hide a valid lyric
record. Candidate identities are searched serially to preserve the real
two-request network bound. Search stops early only when one complete provider
answer contains timed lyrics with exact normalized title/artist identity and a
combined identity/duration score of at least 0.98; otherwise every candidate is
searched, preserving recall. Every stored result carries the `searchVersion`.
A valid stored result survives an empty revalidation, while an invalid stale
result cannot become final under the new version.

### Music player durable history (`voice-wei-music`)

The music player keeps unbounded/historical data in its own IndexedDB
(`voice-wei-music`), owned solely by `player-history-db.js`. Page/engine code
never touches this DB directly. Stores:

- `logs`: every in-app log line (append-only).
- `lookups`: each natural-language music request and its resulting song list.
- `songs`: the known-songs catalog, keyed by `videoId` (upsert on re-seeing);
  records are `historySongRecord` shapes (Song + timestamps), never raw
  playlist items with lyric blobs.
- `youtubeSearches`: the search-term -> results cache, keyed by normalized
  query; consulted when live Piped/Invidious search fails.
- `favoriteEvents`: an append-only audit of favorite toggles.
- `lyricStates`: per-song lyric state keyed by videoId - the single
  permanent owner of lyrics and of any per-song `lyricOffsetSeconds`
  timing nudge (see "Lyric state has one permanent owner" above).
- `songReports`: the latest researched listening companion per `videoId`,
  including the exact prompt, provider/model, full prose, and <=50-character
  display lines. Regeneration replaces that song's prior report; replay reads
  the saved report without another API call.
- `librarySongs`: imported MIDI/MusicXML songs with their full note
  arrays, keyed by id (migrated out of localStorage, which their bulk
  was on course to exhaust).
- `songListening` (database version 6): per-song running totals keyed by
  the `videoId` that played - `playCount`, `listenedSeconds`,
  `firstPlayedAt`, `lastPlayedAt` (`SongListeningRecord`). Totals rather
  than a play log, because a log is a time-stream that P3 would cap, and
  trimming it would silently lower every count. `addSongListening` reads
  and writes in one transaction, so overlapping additions never lose each
  other. Like lyrics and reports, listening does not follow an identity
  transition: it belongs to the recording that was heard.

The listening measure comes from the main player's own YouTube state
reports, through `player-listening.js` (`PlayerListening`), with the span
itself held in `PlaybackState`. Every PLAYING report opens a listening span
(on `performance.now()`'s clock) unless one is open for that video; every
other report (paused, buffering, ended, cued, unstarted) closes it and adds
its seconds. A play is counted at the first PLAYING after `requestPlay`,
which `playVideo` calls for a load or for play on an unstarted, cued, or
ended video, never for resuming a paused or sounding one; the background
continuation's reload does not go through `playVideo`, so it is not a play.
Clearing the playlist destroys the player without a last report, so it
closes the span itself. The open span's time so far is written every 30
seconds while it lasts and whenever the page is hidden or unloaded
(`visibilitychange`, `pagehide`), since Android can discard a hidden page
with no further event; every reader (`loadListening`) takes that checkpoint
first, so the sounding song's time is always included.
`PlayerListening.compareMostListened` is the one Most played order (seconds
heard, then plays) for both the playlist sort and Known Songs; each caller
keeps its own order among songs that tie.

Store-by-bulk is the dividing law (persistence principle P1):
**localStorage** (a shared ~5MB quota) may hold only KB-scale state whose
size does not grow with the library - settings, lyrics-view prefs, API
keys, the live playlist + index, and the **authoritative favorites set**
(`PLAYER_FAVORITES`, Song-sized records). Its one real benefit is
synchronous availability at boot; nothing bulky may buy that
convenience. **IndexedDB** (GB-scale quota) owns everything that grows
with the library or with time: the stores above, per-song lyric states,
per-song reports, and imported library songs. No concept is authoritative in two stores
(P2): favorites live in localStorage; `favoriteEvents` is history only,
never read back as the source of truth. (An earlier schema also mirrored
favorites into a `favorites` object store; database version 2 deletes it
on upgrade. Lyrics and imported songs also began in localStorage; v3/v4
moved them out after quota blowouts.)

Caps apply to time-streams only, never to library entities (P3). The
append-only event streams grow with use forever, so they carry caps and
trim loudly (`logs`/`favoriteEvents` 5000, `lookups` 2000): on nearing 90%
the player posts a one-time "History storage" notice via the log panel;
past the cap the oldest records (lowest primary key) are trimmed. Stores
that mirror the library - `songs`, `lyricStates`, `songReports`,
`songListening` - and the re-fetchable
`youtubeSearches` cache have NO cap: trimming a library store would mean
silent partial coverage (some songs with state, some without), and the
library itself is their natural bound. IndexedDB quota is GB-scale;
record counts are not the risk.

The Music Log DOM is a current-session projection, not an automatic replay of
the store. Opening the panel performs no database read. **Load Old Logs**
explicitly reads the whole capped `logs` store, filters out records from the
current page session, and prepends the remaining records once. This keeps the
ordinary diagnostic view relevant while preserving access to all retained
history.

**Library export, import, and encrypted sync** live in `player-library-sync.js`
and `proxy.php?sync=status|library`. A portable `voice-wei-library` (v1)
snapshot carries favorites, unstar tombstones (`PLAYER_FAVORITES_TOMBSTONES`),
listening totals, lyric timing offsets, song reports, and ordered songs.
Manual imports merge additively without applying tombstones. Encrypted sync
derives two independent 32-byte keys from the user's sync key with HKDF-SHA256
(`salt = "voice-wei-sync-v1"`): `info = "auth"` produces a 64-hex token sent in
`X-Voice-Wei-Sync-Token` (compared against `SHA-256(token)` in
`shared/sync-auth.json` beside `releases/`), while `info = "encrypt"` stays on
the client to encrypt the UTF-8 JSON snapshot as
`VWS1 || iv(12B) || AES-256-GCM(json, aad="VWS1")`. `proxy.php` enforces
`If-None-Match` (`304`), `If-Match` (`409` optimistic concurrency), a 5 MiB
blob cap, and exclusive `flock` atomic renames on `shared/sync-library.bin`.
`PlayerHistoryDB.recordSongs` batches bulk catalog writes into a single
IndexedDB transaction, and playlist filtering / unloading index DOM rows once
in O(N).

Song-report generation has one provider-independent boundary:
`requestSongReportResearch(prompt)` returns `{ text, provider, model }`.
Provider-specific response envelopes are logged in full and normalized at that
boundary. The prompt assigns reporting, not authorship: claims and
interpretations must be traceable to researched material, sourced
ideas appear in display notes without attribution, and the model is forbidden
to supply its own analysis, motives, connections, embellishment, or stylistic
filler. Display notes also exclude raw URLs, song and album titles, release
dates and years, record labels, publication names, and critic names. Source
attribution is isolated in a final `attributions` list that is retained only
in the raw research response. Distinctive lyric words, phrases, places, terms,
people, objects, events, and ideas may launch separate sourced research even
when the source does not analyze the song. The prompt reproduces George
Orwell's six writing rules verbatim and applies them to every note. A separate
plain-language rule forbids music, critical, journalistic, and insider slang
or an affected persona. The request resolves the song's lyrics through
`ensureLyricsForItem` first, numbers timed lyric lines in the prompt, and
requires JSON output: `lyricNotes` keyed to those line numbers plus
`generalNotes`, followed by `attributions`, quoting lyric words only from the
provided lyrics (no quoting is permitted when none were provided).
`parseSongReportResponse` converts that JSON into
`SongReportEntry` records - a note keyed to a valid line number carries that
line's sung time; everything else is untimed. Before an entry exists,
`sanitizeSongReportNote` enforces the no-citation display contract at the
parse boundary: markdown links keep only their visible words, bare URLs,
domains, and numeric citation markers are stripped, and a note left under
twenty characters by that cleaning is dropped from display (the stored raw
response retains the full material). `songReportSchedule` owns
playback timing: anchored notes at their absolute sung moments, untimed notes
at the midpoints of the largest remaining gaps (or interval-advanced from the
anchor when nothing is anchored), with over-budget notes wrapped by
`segmentSongReport` into consecutive interval-spaced segments. Consecutive
notes are separated by a 0.2-second blank on the in-page second line only;
the Media Session relay never carries the blank. Records saved before timed
notes migrate to untimed entries on load. The raw response and parsed entries
are saved together before Report mode activates. A missing report is
therefore not a disabled state: selecting Song Report checks IndexedDB,
requests only if absent, and displays the send/wait/result lifecycle with
elapsed time. Every transition is written through the durable Music Log path.

## External resilience vs. internal fallbacks

The anti-fallback rule (`.cursor/rules/00-absolute-rules.mdc`) forbids
downstream alternatives for things we control: no "try multiple mechanisms and
hope", no parallel code paths for one job, no retry loops where one
deterministic path belongs. That rule is about systems we own.

It does **not** forbid resilience against genuinely external, flaky services we
do not control. The server tries independent Piped instances, then independent
Invidious instances; `searchYouTube` consults the IndexedDB search cache if all
external providers fail. This recovery uses our own recorded data and is
surfaced explicitly in the log ("Search Cache"), not swallowed.

Internal cascades are still banned and have been removed. YouTube player
creation now waits on exactly one shared API-ready promise (`ensureYouTubeApi`)
bounded by a timeout - the previous "two strategies for robustness" (a callback
queue plus a polling interval, which could both fire and build two players) is
gone. The dividing test: if the alternative exists because an outside service
might fail, it is resilience; if it exists because we were unsure our own code
would work, it is a fallback and must be collapsed to one correct path.

The one deliberate silent catch boundary is statistics and telemetry (Telemetry
and usage statistics, next).

## Telemetry and usage statistics

What is collected, when, and why is the owner's decision in
[product-goals.md](product-goals.md), "Telemetry and usage statistics"; the host
side is in [hosting-contract.md](hosting-contract.md). This section is how both
channels are built.

### Summary channel (`fuseki-stats.js` + `usage-stats.js`)

**The client.** `fuseki-stats.js` is fuseki4_ai's
`setup/apps/fuseki-stats.js`, copied byte for byte; its header is the API
reference. `fuseki-stats.sha256` (excluded from deploys) holds its checksum,
and `tests/test-usage-stats.js` fails on any edit. To take a new version: copy
it unchanged, run `sha256sum fuseki-stats.js > fuseki-stats.sha256`, run
`npm test`, bump. Every page except the `ears.html` redirect loads it right
after `dev-error-monitor.js`, followed by `usage-stats.js`. The typecheck
excludes the copy; `types/fuseki-stats.d.ts` declares `window.FusekiStats`.
Off fuseki.net/voice-wei/ the client sends nothing.

**Engaged time.** The client takes one "in use without input" check per page
and samples it every 5 seconds. `usage-stats.js` composes it from the owners,
read at call time because each page loads a different subset:

| In use while | Owner query |
|--------------|-------------|
| Piano or sine synth sounds, or sounded in the last 5 s (silences between drill notes and patterns) | `PianoCore.soundEndsAtMs()` |
| A microphone capture is open | `PitchDetectCore.isListening()` |
| Speech plays | `VoiceOutput.isSpeaking()` |
| The page reported its transport playing (Lyrics, Phrases, Staff) | `MediaSessionCore.getReportedPlaybackState()` |
| An `<audio>`/`<video>` element plays (Books) | the DOM, skipping `data-media-session-keep-alive` |

The media-session keep-alive starts on a page's first tap and loops while the
session is claimed, so `navigator.mediaSession.playbackState` and "any media
element playing" both read as playing on pages that never play; the reported
state and the marker attribute exclude it. Nothing in the app calls
`usage-stats.js`: the dependency points from statistics to the owners, so a
statistics script that fails to load costs only statistics.

**Rounds.** Three owners send one `game` when a scored round settles:

- `pitch-test-panel.js` `maybeRecordTake()`, once per recorded take (the
  Scales, Intervals, and Phrases sing tests). Each consumer names its mode
  token through the required `statsMode` config; Intervals uses the sung
  pattern's own `levelId`, so a level change mid-take cannot mislabel it.
- `pitch-meter.js` `recordProgress()`, once per scored exercise (listening
  alone is unscored and sends nothing).
- `ear-training.js` `reportQuestion()`, once per settled question: the answer,
  or a Skip of an unanswered question, in Identify and Both; the sing result
  in Sing. Skip after an answer only moves on.

**The silent catch.** Every `FusekiStats` call is written
`try { if (window.FusekiStats) window.FusekiStats.<method>(...); } catch (error) {}`:
owner direction 2026-10-11, statistics must never break or slow the app. It is
the one exception to the anti-fallback rule, and the
`fuseki-stats-calls-in-try` lint rule requires the try.

`tests/test-usage-stats.js` checks the copy and the page wiring, then serves
the tree as https://fuseki.net/voice-wei/ through request routing (pings
answered locally, every other path on the host refused) and checks the play
ping, exactly one round with its fields per sing take, ear question, and Pitch
exercise, the engaged sources (microphone and piano yes, keep-alive no), and
the player number across pages.

### Flat asynchronous interaction & diagnostic telemetry (`telemetry.js` + `proxy.php`)

- **Client loading & identity.** Every non-redirect HTML page loads
  `telemetry.js` immediately after `app-version.js`. `telemetry.js` has no hard
  dependencies: when `SettingsStore` and `StorageKeys.TELEMETRY_CLIENT_ID` are
  loaded on the page, it reads/creates a persistent 16-hex `cid` through
  `SettingsStore` (never calling `localStorage` directly, respecting
  `localstorage-only-in-storage-owners`); on shell pages (`index.html`,
  `deploys.html`) `cid` falls back to the per-load `sid`.
- **Automatic capture.** On load, `telemetry.js` drains any early entries in
  `window.__voiceWeiErrors` as `runtime.error`, and `dev-error-monitor.js`
  forwards live `error`, `unhandledrejection`, and resource-load failures
  immediately (`{ immediate: true }`). Capture-phase document listeners record
  `ui.click` (buttons, links, tabs, checkboxes, radios, summaries, home cards,
  playlist rows, `[data-action]`), `ui.change` (selects, checkboxes, radios,
  sliders, numbers, non-secret text inputs, and file extensions/counts),
  `page.open`, and `page.hide` (with `sendBeacon` / `keepalive` flush).
- **Explicit domain instrumentation.** Every tool emits compact structured
  events at workflow boundaries (Scales playback/history, Intervals pattern
  loops, Ears question/sing/drone, Phrases generation/playback, shared Sing panel
  open/close/mic error/takes, Staff runs/mic errors, Trace listening/guides,
  Pitch listen/exercises, Lyrics `PlayerLifecycle` + startup/AI/lyrics/reports/
  shuffle/favorites/sync/YouTube lists/local imports, Books imports/TTS
  batches/playback/research/storage errors, Wording score/combine/export,
  Games board selection and debounced board progress).
- **Delivery gating & async batching.** Events always enter the in-memory ring
  buffer (`Telemetry.recent()`, cap 200) and queue (cap 200). Network `POST`
  uploads to relative `proxy.php?telemetry=1` (10s interval, 20-event batch,
  immediate on `runtime.error` / `page.hide`, max 50 per request) run only when
  `location.protocol === 'https:'`, `?telemetry=1` is in the query string, or
  `window.__voiceWeiTelemetryForceSend === true`, so plain `http://localhost:8000`
  static test servers never receive 501 `POST` errors. Failed uploads fail
  silently without console errors.
- **Secret scrubbing (client + server).** Elements matching `type="password"`,
  `[data-telemetry-ignore]`, or API-key/passphrase/token/secret identifiers are
  redacted without reading `.value`; both `telemetry.js` and `proxy.php`
  sanitize nested objects and scrub API key/token keys and bearer/provider
  prefixes (`sk-`, `sk-ant-`, `AIza`, `Bearer ...`).
- **Server storage, error logging & authenticated read.** `proxy.php?telemetry=1`
  appends validated client batches alongside server-side `proxy.php`
  4xx/5xx/upstream diagnostics (`src: "server"`, mirrored to PHP `error_log` when
  `PHP_SAPI !== 'cli'`) into `shared/telemetry.jsonl` (atomic `LOCK_EX`, `0600`,
  rotated at 20 MiB to `telemetry.1.jsonl`, falling back to
  `sys_get_temp_dir()/voice-wei-telemetry` outside `releases/`).
  `GET proxy.php?telemetry=read` requires `X-Voice-Wei-Sync-Token` matching
  `shared/sync-auth.json` (`503` when unconfigured, `401` when unauthorized).
  `tests/test-telemetry.js` covers page wiring, PHP ingest/read auth/rotation/
  scrubbing, server 4xx logging, and browser capture/redaction/delivery.

## Data representation law

One representation per concept, conversions in one place:

- **Pitch is MIDI internally** (fractional for microtonal tuning). All math,
  state, and module boundaries (piano engine, pitch detection, targets, rails) use MIDI.
  Note names ("D#", "Bb") and pitch strings ("D#3") exist only at the
  edges: persisted settings and display. Every conversion goes
  through `music-constants.js` (`noteNameToMidi`, `midiToPitchString`,
  `midiToNoteName`, scale-aware spelling helpers, `normalizePitchClassName`,
  `midiToFreq`/`freqToMidi`). Stored roots may be canonicalized to sharp
  pitch classes for simple equality and stepping, but scale/key displays
  use conventional musical spelling (`D#` major is shown as `Eb` major).
  An ast-grep guard forbids `Tone.Frequency` outside piano-core so no
  parallel conversion path can reappear.
- **Scales are `SCALE_PATTERNS` ids** ('major', 'harmonic_minor'...),
  one frozen registry in music-constants.js; degree/offset math lives in
  `pattern-practice-core.js` (offset 0 = degree 1).
- **Scale degrees are explicit objects at UI boundaries.** Scale rails,
  previews, pitch-meter targets, and interval-pattern rails consume
  `ScaleDegreeNote` objects from `scaleDegreeNotesInRange()` rather than
  recomputing labels from pitch classes. The object carries interval,
  degree number, octave shift, MIDI, and the correctly spelled pitch
  name. That prevents octave notes from wrapping back to degree 1 and
  prevents key signatures from disagreeing with note labels.
- **A sequence of notes is a list of note objects** (`SequenceNote[]`,
  zipped once by `buildSequenceNotes`), never parallel arrays indexed by
  position. Every consumer-side re-zip is a chance to misalign - the
  masked-test scoring bug was exactly that. `Phrase` and the intervals
  instances carry `notes`; the phrases page's authoritative take state
  is an explicit `TakeNote[]` (offset + enabled), and `buildTakePlan` is
  the single derivation everything reads.
- **Time is milliseconds**, and names carry the unit (`noteLengthMs`,
  `gapMs`, `durationSec`). The piano boundary takes `ToneDuration`
  (seconds number or Tone notation string); scales' per-note triple is
  `NoteTiming`.

## Typed contracts (static guarantees first)

The shared musical vocabulary lives in `types/music.d.ts` as global
ambient types: `KeyContext`, `ScaleDegreeNote`, `TargetSpan`, `RailLine`,
`PitchTestPanelConfig`. Rules:

1. **Data the component cannot work without is required in its config
   type.** A pitch test cannot exist without `key()` and `playNote()` -
   omitting them is a tsc error at the call site, before anything runs.
   `stopNotes()` is also required: cancelling, replacing, or closing a guide
   must release its actual voices as well as invalidate queued work.
2. **`create()` validates required fields and throws.** A bad consumer
   dies at page load (caught by the pages-load suite and by anyone
   opening the page in dev), never mid-interaction in front of the user.
3. **Derived behavior is owned by the component, from the typed data.**
   The panel sequences its own guide from the active `TargetSpan`s, so
   the guide is by construction the same notes/key/timing as the drawn
   notation - a consumer cannot supply a guide that disagrees. Consumers
   only provide `playNote(midi, durationSec)`. The guide is an explicit
   button - the panel never auto-plays into a take.
   Open Test/Sing mode COEXISTS with page playback (owner-directed):
   Play, Next, single-note taps, and media keys keep working while the
   panel listens, so the user can hear notes and sing against them.
   Opening the test still stops the transport (a take starts from
   silence), Stop never closes the panel, and generating a new phrase
   while the panel is open restarts the take for the new targets.
4. **One timeline, explicitly named.** Phrases derives a single take
   plan (`PhrasePlanNote[]`: index, midi, degree, spoken, enabled,
   startMs/endMs) and display, playback, and the test panel all read
   it. Disabled notes own no time; the timeline starts at 0 with the
   first ENABLED note - never "assume the first item is zero".
5. **Shared state is reified, not implicit.** The key is data the panel
   holds and displays ("Key: Eb3 major" in the readout), not something
   smeared across closures.

New shared components follow the same pattern: a named `...Config` type
in `types/`, required fields for required data, a throwing constructor.

### Player module typing

The music player is one controller (`PlayerController` in `player.js`)
composed from feature modules that mix their methods onto it via
`Object.assign(controller, ...)` (ai, playlist, lyrics, song-report,
song-library, history-ui, listening, youtube-lists). All of these are `@ts-check`, not `@ts-nocheck`: each install
wraps its method object in `/** @type {ThisType<PlayerController>} */` so
`this` is the controller type inside every method, and the controller's full
surface is declared in `types/player.d.ts` (merged with the `class`). Playback
state is the one piece that is a real owned object, not a mixin: `PlaybackState`
(`player-playback-state.js`) holds all playback status and is reached through
`controller.playback` plus thin installed accessors. Adding a method to a player
module means adding it to the `PlayerController` interface; the typecheck
gate enforces this.

## Wording subsystem (coolness engines)

The Wording tab (`wording.html`) scores how cool words sound and coins
new ones. Its design is shaped by the deploy pipeline: rsync excludes
`*.py` but serves `.json`, so Python is the canonical engine and JSON is
the interchange.

- **One model, two engines.** All tunable data - metric weights, cluster
  inventories, phonesthemes, anchor vocabularies, formulas, themes,
  inflection suffixes, the reference lexicon - lives in
  `coolness-config.json`. `coolness.py` (canonical) and
  `coolness-score.js` (browser mirror) implement the same algorithm over
  it; any algorithm change must land in both. `tests/test-coolness.js`
  enforces lockstep by replaying `coolness-report.json` (generated by
  `python3 coolness.py --report`, carrying a sha256 digest of the config
  it came from) through the JS engine, and by exact-comparing the two
  combiners' cross products. A stale report fails the gate.
- **Calibrated, not asserted.** The config's `sampleTiers` rank words
  cool/coined (1), bland (2), gross (3), junk (4); the report stores the
  pairwise tier-order accuracy per formula, the page shows it live, and
  the gate holds Balanced at >= 85%. Engine changes are judged by that
  number on words outside the anchor lists, not by single examples.
  Anchors are leave-one-out so listed words cannot self-match.
- **Score = gate x mean.** Pronounceability gates the weighted mean
  (`legalityFloor`) instead of averaging into it; one shared
  `totalFromMetrics` in each engine applies it, so slider re-weighting
  and the report agree.
- **Words have parts.** A hyphen is a compound joint; each part keeps
  its own spelling rules. The combiners emit `[strategy, parts]` and
  score `parts.join('-')`, so a coinage is rated as two morphemes said
  together.
- **Combiner twins.** `coolness-combine.py` and `coolness-combine.js`
  share set construction (seeds + inflections + Datamuse expansion),
  compound-first join strategies, and the real-word filter
  (`coolness-wordlist.json`). New-words-only is an invariant, tested.
- **Append-only logs.** CLI batches append to `coolness-log.jsonl`
  (committed); browser batches append to the `voice-wei-coolness`
  IndexedDB database, owned by `coolness-combine.js` (registered in the
  indexeddb lint rule), exportable as .jsonl. Nothing ever rewrites a
  logged batch.

User-facing behavior: "Wording" in [tools.md](tools.md); settings in
[parameters.md](parameters.md).

## Games (Find)

The Games tab (`games.html`) plays eleven projection puzzles.
`find-puzzle.js` owns the wirings, the category lexicon, and the score.
`games.js` draws the open board and writes its eight letters.

- **Puzzle 1 is the source puzzle.** Dana Moshkovitz's first projection
  puzzle: eight letters, six rows (animal, verb, transportation, food,
  furniture, verb). Each row reads three letters. Letter order is the
  top-to-bottom order of those targets on the right column, taken from
  the connectors on slide 3 of her `play.pptx` (the filled solution is
  c s c a r o t y, spelling cat, say, car, soy, cot, cry).
- **Ten further puzzles, same lexicon.** Yui asked for more only if a
  careful construction existed. Each added puzzle keeps those six
  categories in that order, uses eight letters, puts every letter on at
  least two lines, and connects the eight letters into one figure. A
  search against the frozen lexicon found exactly one column that scores
  18, with a different category word on every line. A wiring with no
  such column, or with two, was rejected. None is a relabeling of
  another. The lexicon did not grow: adding a word would change which
  partials pay on puzzle 1. The perfect columns are locked in
  `tests/test-find-puzzle.js` and are not stored in the page script.
- **Score is positional overlap.** A row scores the best number of
  in-place matches against its category lexicon. Empty cells match
  nothing. The total is the sum, recomputed on every edit.
- **No suggestions.** The lexicon never reaches the page. No word list,
  no "closest spelling," no right/wrong color on a letter. The left
  cells and the right column are two editors of the same eight letters.
  The number row switches puzzles. Each puzzle keeps its own letters.
  An older save that stored only `letters` is puzzle 1.

User-facing behavior: "Games" in [tools.md](tools.md); the saved letters
in [parameters.md](parameters.md).

## Testing

`npm test` is the whole gate: every suite, every product, one command,
about 13 seconds wall. There are no fast/full profiles. The runner
(`tests/run-all.js`) executes the startup-timing suite alone first (its
wall-clock budget must not share CPUs), then drains the rest through a
bounded worker pool (`TEST_WORKERS`, default 6), longest suites first, and
prints per-suite times plus the slowest three.

Suites are product-scoped, extracted from the retired tab-functions
monolith: `test-scales-trace`, `test-phrases`, `test-intervals-pitch`,
`test-player-live`, `test-player-search`, `test-player-playlist`,
`test-player-report`, `test-player-ui` (Lyrics page layout, curation, and
the owner display rules), `test-stage` (Stage clean-room layout, search,
lyrics, AI, curation, channel explorer, background continuation, and
mobile display), plus the standing `test-books`, `test-controls`,
`test-playback-engine`, `test-staff-view`, `test-staff-page`, `test-pages-load`,
`test-player-startup`, `test-player-lifecycle`, `test-proxy`, `test-deploy`,
`test-coolness`, `test-find-puzzle`, `test-media-player`, `test-lead-sheet` (the lead-sheet copy, fixture at every level, pitch range, module loading), `test-sheet-model` (sheet-model.js in Node: notation fills every bar, transposition and range fitting, tempo, playback events, L1 lines), `test-sheet-page` (the Sheet page: levels, transposition, playback and the playback law, microphone, bad-file notices, print, phone width, import map), `test-usage-stats`, `test-telemetry`, `test-syntax`,
`test-css-ownership`, `test-scales-keyboard` (the Scales keyboard model,
view, and page round trips), `test-scales-patterns` (Scales note patterns
in Node, against the documented examples), `test-pitch-detect` (the
detector's octave contract in Node, against synthetic sung notes),
`test-trace-session` (the voice clock's silence allowance in Node, on a
fake clock and microphone), `test-scale-finder` (the scale finder's
rankings in Node, against known melodies, drones, and chromatic runs),
`test-pitch-page` (the Pitch page: listening, scale finder, range,
Width, and persistence), and
`test-display-rules` (every
stylesheet: no gray, tinted near-white or near-black, translucent, or
opacity-dimmed text, by the same color test the rendered scan in
`tests/helpers.js` applies). Use
`node tests/run-all.js --suite <file>` for one suite while iterating.

Three disciplines keep the gate fast and honest:

- **No fixed sleeps where state is observable.** Tests wait on explicit
  signals - `window.__voiceWeiStartup.ready`, page debug handles
  (`phrasesDebug`, `traceDebug`, `intervalsDebug`, `pitchDebug`),
  `window.__voiceStarts` / `window.__trace` voice instrumentation,
  Media Session transport state, DOM text/classes, and store contents
  (`PRACTICE_PROGRESS`, settings keys) - never wall-clock pads. Where a
  test configures note/gap durations and its assertions are structural
  (counts, ordering, persistence), it configures short durations.
- **No external network.** `tests/helpers.js` transparently serves every
  Salamander piano-sample request as a locally generated silent WAV on all
  pages and contexts, so the gate cannot flake on CDN availability. The
  cdnjs libraries (Tone.js, VexFlow, pdf.js, JSZip) come from
  `tests/.cdn-cache` (`tests/cdn-libraries.js`): `run-all.js` downloads
  each pinned URL written in a root page or script once, and CI keeps the
  directory in a cache keyed by that URL list. Before this, one run fetched
  them 146 times, and a cdnjs stall timed out six suites (2026-10-28).
- **An evaluate is a tap.** Playwright runs `evaluate` and `waitFor*`
  polling as user gestures, which give the page sticky user activation
  (`navigator.userActivation.hasBeenActive`). A test of behavior without a
  tap - the linked-page link opened from a shortcut - instruments the page
  with an init script, reports through `exposeBinding`, and evaluates
  nothing until the run has settled.

One suite is deliberately outside every profile:
`node tests/audit-search-live.js` runs real songs through the REAL search
pipeline - `proxy.php` against live Piped/Invidious, the studio-version
ranking, and the LRCLIB lyric matcher - and prints the pick, runner-up,
surviving alternates, and matched lyric record per song (Fleet Foxes'
first two albums by default; pass `"Artist - Song"` arguments or
`PROXY_BASE=` for other cases). It needs the local PHP server
(`php -S 127.0.0.1:8000`) and the network, so it never runs in CI; use it
when investigating wrong-version or wrong-lyrics reports. `npm run lint` (ast-grep, including the ownership guards),
`npm run typecheck` (checkJs), and `npm test` must stay clean - **zero errors,
no tolerated baseline**. Agents run them before pushing; the deploy workflow
re-runs them in its parallel `validate` job after the site is already live,
so a failure there means fix forward (see Deploy below).

## Deploy

Push to master (when not paths-ignored for docs/rules-only) → GitHub Actions
publishes the committed tree to production immediately (~15s to live,
verified against the shipped `VERSION` and commit); a parallel `validate` job re-runs typecheck, lint,
and the full test gate after the site is live, and a red run means fix
forward now. Agents run the local gate before pushing. For user-facing
ships, run `./bump-version.sh` once in the same push so reload shows a new
header/`?v=` build. Skip bumps for docs/tests-only commits; never push
bump-only commits. Full rules: `.cursor/rules/10-deploy-workflow.mdc`.
Manual deploy: `./deploy.sh`. The deploy target guard, the one publish
filter, host layouts and atomic releases, and the post-deploy verify/smoke
checks are in [setup.md](setup.md).

## How to decide what a control looks like

Design order, never reversed:

1. **Start from the page's purpose** (docs/product-goals.md). What is the
   user trying to accomplish here, with what hands/eyes/attention budget?
   Functionality and usage flow from that - not from what other pages do.
2. **If the resulting control does the same job as one that already
   exists** (pick a pitch, step a duration, choose one of N modes), it
   must be the shared control. No derivative look-alikes. Ties between
   versions go to the most recent reviewed page (currently phrases).
3. **If the purpose genuinely calls for a different interaction**, build
   it as its own named component and list it under "Deliberately distinct
   surfaces" below with its reasoning.

Convergence is the outcome of rule 2, not a goal in itself. A page must
never get worse at its job to look like another page.

## Canonical pickers

One picker kind per value kind, everywhere:

- **Single pitch** (root, drone note, range center): the root-pitch stepper
  (step field showing e.g. "D#3", +/- moves by semitone). No chip grids,
  octave rows, sliders, or selects for pitches.
- **Ordered numeric value** (durations, gaps, lengths, TTS rate/pitch):
  step field over a fixed value list. The one practice-page exception is
  Pitch's chart Width (owner-requested slider, 2026-11-10): a range input
  over `WINDOW_VALUES_MS` with a notch and a label at every value, both
  ends included, and its value shown beside it (owner display rule 5).
- **Shared presets**: the root, note-length, and gap pickers use the
  single preset lists owned by `practice-controls.js`
  (`ROOT_PITCH_MIN/MAX_MIDI`, `NOTE_LENGTH_VALUES`, `GAP_VALUES`) - the
  same values on every page, resolved and labeled by the same helpers
  (`effectiveGapMs`, `formatGapLabel`). Pages never carry their own
  copies of these lists (see docs/parameters.md "Shared step presets").
- **Exclusive option set** (mode, direction, type, repeat, output,
  scale...): segment-row of vf-btn pills, regardless of set size.
- **On/off**: display-toggle chip checkbox.
- **Multi-select** (Ears interval grid): vf multi-select chips - the only
  multi-value picker, and deliberately distinct.

The practice pages have no `<select>`. Books is a deliberately distinct
non-practice tool and keeps its own selects for TTS provider, model, accent,
style, and voice choices.

### Grouping rule (visual separability)

Controls must be identifiable as groups at a glance:

1. **Every option group is visually bounded.** Either it sits in a
   segment shell (the bordered pill container) or it lives in a labeled
   `vf-row` where the left label marks the boundary (the practice
   pages). Bare chip runs where one group bleeds into the next are
   forbidden.
2. **Numeric steppers cluster together.** All of a page's step fields
   share one row/card (each step field is its own bounded pill), never
   scattered between option groups.
3. **Shells are tight.** Group containers use minimal padding; the
   boundary comes from the border, not from whitespace. Don't spend
   vertical or horizontal space to imply grouping.
4. **Labels live inside the shell of the control they explain.** A
   stepper or labeled segment row carries a `step-label` as its first
   child, inside the border, so the label can never wrap away from its
   control. External `vf-label`s remain only for rows that introduce a
   free-standing control (text inputs, toggle clusters) and reserve no
   column width. Every page is converted; the external-label stepper
   dialect (`step-field-bare`) is retired and test-blocked.
5. **Controls size to their content at every viewport width.** No fixed
   column widths inside steppers, no reserved label columns, no
   per-breakpoint stretch-to-fill rules. Rows are flex-wrap containers
   with a uniform gap; a narrow screen wraps units, it never reshapes
   them.
6. **Corner radii come from the three-token scale** in style.css
   (`--radius-control` 4px for chips/buttons/values/toggles,
   `--radius-group` 6px for bounded shells and inputs, `--radius-card`
   10px for cards/panels/docks). No pill (999px) corners and no per-
   control radius choices.

## Canonical control surfaces

Beyond pickers, the rest of the control vocabulary is also fixed:

- **Settings rows**: `vf-row` (labeled row) + `vf-label` (small-caps left
  label) + `vf-options` (wrapping option container, 5px gap). Standalone
  `vf-options` is the label-less chip row (phrases output/scale rows).
- **Transport buttons**: `stop-button` (red), `play-button` (teal;
  `.listening` goes amber), `next-button` (orange), `repeat-button`
  (indigo; `.selected` goes green for latching repeat). Same classes in
  the sticky transport row and inside panels (trace). The Pitch page's
  microphone button is its own large `pitch-listen-button` ("Listen" /
  "Stop"; `.listening` goes amber).
  `pitch-test-launch-button` is the blue Sing/Test variant of play.
- **Panel action chips**: `panel-action-btn` for small corner/inline
  actions (Copy All, Clear, Save, Apply, Delete, Reset, Random, Test,
  Show, Select All). Add `.danger` for destructive actions (red hover).
- **Secondary buttons**: `secondary-btn` for mid-size neutral actions
  (trace Reset, Pitch Reset/Fit to singing/Preview scale, ears sing
  controls). Also takes `.danger`.
- **Primary buttons**: `primary-btn` for mid-size green "do the thing"
  actions (Books import/generate/play-from-progress, Pitch Start
  exercise).
- **Text fields**: `text-input` base look; pages may size (width,
  font-size, resize), never re-skin.
- **Selected state**: `.selected`, everywhere. No `.active` dialects.
- **Compact density**: `vf-compact` on a settings container switches the
  shared controls inside to the 16px pill density (phrases, scales).

Page stylesheets may add layout (placement, sizing) on top of these but
must not redefine their look. `tests/test-css-ownership.js` fails the
suite if a page stylesheet (including ebook.css) redefines a selector
owned by practice-controls.css. The concrete class-by-class inventory
(with the player dialects still awaiting convergence) is
[controls.md](controls.md).

## Canonical settings order

Settings appear in the same order on every practice page, following the
most recent reviewed page (phrases):

1. **Timing** - note length, then gap (Key may sit on this same stepper
   row when the page clusters numeric choosers, as Phrases and Scales do)
2. **Key** - the root-pitch stepper (own row only when not clustered above;
   user-facing label is always "Key", never mixed with "Root")
3. **Shape** - the page's own pattern settings. On Scales, section width
   comes first (define the range), then direction/movement/repeat/exercise.
4. **Output/display options** - output mode chips, display toggles
5. **Scale type** - the scale chip row
6. **Actions** - reset/random rows close the block

A page may omit groups it doesn't have, but never reorders the ones it
shares. Page-unique surfaces that are not settings (scales' piano, the
phrase stage) sit outside this order.

**Pitch Test / Sing** is not transport. It is a fixed bottom dock
(`.pitch-test-dock`) that opens and closes independently of Play/Stop/Next.
Transport rows hold playback only.

## Deliberately distinct surfaces

Gameplay surfaces that are not settings controls and intentionally keep
their own look: ears' answer grid and interval multi-select, scales'
piano keyboard, the Lyrics page's media transport (the `media-btn`
family in its now-playing card and Big Lyrics) and the lyrics overlay,
and the ebook reader surface (page text, TOC, and its dynamic
voice/model selects - Books' buttons use the shared vocabulary). Books'
Listen player is the shared media player (see "The shared media player"),
with its own button and slider classes (`mp-*`), themed only through its
`--mp-*` variables; its notched volume slider is the one range input on Books.

## Known deliberate gaps

- New gaps must be listed here with their reasoning, or fixed.
- **Scales "wide", "very wide", and "narrow"** are recognized and ignored.
  They once set an extra-notes count that no code ever played; the
  keyboard now always shows three scale notes of context, and the section
  width commands set the played range. The words stay accepted so a
  sentence containing them still plays, until the owner gives them a
  meaning.
