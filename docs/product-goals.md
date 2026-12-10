# Product Goals

What this system is for, what each tool must do well, and the deduplicated
backlog. When a change does not serve one of these goals, question it.
(Implemented behavior is documented in [tools.md](tools.md); how it's built
in [architecture.md](architecture.md).)

## What this system is

Voice-first music tools for a singer who practices hands-free, often while
driving. The heart of every tool is one loop:

1. **The system produces a target** - a scale, an interval, a phrase, a note.
2. **The learner reproduces it** - sings it back or names it.
3. **The system verifies** - pitch trace, cents readout, right/wrong stats.

The overarching training goal (from the original voice notes): *high
availability of correct musical tones - hear it, match it instantly*, with
specific attention to control in the lower range (the learner tends to
overshoot around degrees 6-7-8).

## Ownership and change stance

This project is built for yui, not for a broad anonymous user base. Product
judgment should serve the current owner-directed training focus. When yui asks
to shift that focus, change the tool accordingly or ask a clarifying question
before acting. Do not protect old workflows, old defaults, or old UI layouts as
if they were public compatibility contracts.

Breaking current user-land can be the correct move. The weiward behavior is to
notice the consequence, say it plainly when it matters, and then follow the
requested direction. The unweiward behavior is to silently choose continuity
and deliver a weaker version of the requested change.

## Per-tool goals

| Tab | Goal | Done well when |
|-----|------|----------------|
| Scales | Build a practice pattern, hear it played correctly | Every option button plays and shows exactly what it says, with the right notes and timing; the settings persist |
| Intervals | Drill interval distances by level; ear training for naming and singing intervals | Patterns generate endlessly; ear mode adapts to weak intervals; lifetime stats persist |
| Phrases | Remember and reproduce whole melodic shapes | Generated phrases respect the bounds; reproject cleanly across keys; the embedded test verifies the singing |
| Staff | Read notation fluently: sing a continuous generated line from the grand staff; train harmony by singing a chosen interval above it ("sing above") | The staff is clean and readable (one position per pitch, no duplication across clefs); scroll mode paces the reading and the live trace shows where the singing landed; in sing-above the melody still sounds while every target marking moves to the harmony; past runs replay for review |
| Sheet | Sing real songs from a lead sheet, alone or in a group: chords and words (L1), the melody (L2), or melody with a simple piano part (L3), in a key that fits the singer | Level switches are instant; the sheet is clean and readable (lyrics and chord names never collide, ties and triplets are written correctly); one tap fits the melody to the singer's range without moving the piano; the piano plays what is shown; the sung pitch draws on the staff while playing; the sheet scales up for a group and prints without controls; a bad file says what is wrong and offers a fix |
| Trace | Free singing with eyes on the pitch line | Trace is accurate, glitch-free, and starts when the voice does |
| Pitch | See which notes you are singing: open it, press Listen, sing (owner, 2026-11-10); find the key the singing fits; scored accuracy exercises as a secondary card | Listen starts at once, plays nothing, and draws every sung note on a semitone chart whose range and width are one tap away; pauses stop the clock or let it run, by choice; the scale finder ranks keys from held notes only and says when it has too little to go on; call-and-response and play-along produce honest per-note results |
| Lyrics | Hands-free music listening from ordinary artist/song searches, with AI interpretation when wanted | Raw typed terms produce a keyless playable playlist; Ask AI handles fuzzy or curated requests |
| Books | Manage local books and web articles, navigate by Table of Contents, read one chapter at a time, generate local MP3 audio via Gemini 3.8 TTS (ordered Sex -> Accent -> Voice -> Style & Model -> 15s Sample setup) with a persistent Sample library and `Use this voice`, and research questions while listening | Full-width bookshelf; top Listen bar; interactive Contents beside the chapter Reader on wide screens (tabbed on phones); reading and listening positions stay independent; audio generation resumes cleanly and Books links narrate ready-to-play pages |
| Wording | Score how cool a word sounds and coin new words from two word sets | Cool-sounding words outrank bland, gross, and unpronounceable ones; coined words are genuinely new, read as one word, and rank by how they sound when spoken |
| Games | Play the Find projection puzzles | Eleven boards. The eight letters project through the six category lines, either side edits a letter, and the score updates on each edit. The page never names a category word |

Removed tabs: **Articles** (dictating blog drafts into the Fuseki editor)
was removed for the moment on 2026-10-06 by owner direction. Its page,
suite, and docs are restorable from commit `46920a5`
(`git checkout 46920a5 -- articles.html articles.js articles.css
tests/test-articles.js`, plus the docs sections removed in the same change).
The restored page would not work by itself: since 2026-10-23 the Fuseki
editor accepts no calls from fuseki.net
([hosting contract](hosting-contract.md#independent-origin-hosting-review-2026-09-26)).

## System invariants

- **Hands-free first**: hardware media keys, large controls, and spoken
  feedback where it helps driving. No page takes spoken input (yui,
  2026-10-27); the microphone serves pitch detection only.
- **Auxiliary panels can be turned off**: a secondary display a page keeps
  beside its practice surface (a sequence readout, a log, helper text)
  comes with a standard way to switch it off (yui, 2026-10-27).
- **Exact audio control**: the piano engine knows every sounding voice;
  old-settings audio never overlaps new-settings audio; stop means stop.
- **Practice test silence**: when a tool enters a sing/test mode, the page
  must not keep playing or start playing automatically. In Phrases Test,
  Play Guide is the only accepted sound source; Play/Next/history/note taps,
  media keys, and setting-triggered replays stay silent while Test is open.
- **Purpose-first design**: every page's functionality and controls are
  designed from its goal above. Controls doing the same job share one
  implementation; controls serving different jobs stay distinct (see
  "How to decide what a control looks like" in docs/architecture.md).
- **Owner-directed evolution**: explicit yui direction can change defaults,
  workflows, UI surfaces, and practice behavior. Ask when unclear; do not
  preserve continuity by default.
- **One shared library per concern**, enforced by lint guards; pages are
  thin consumers (see docs/architecture.md).
- **Defined parameters**: every setting picks a change behavior from the
  fixed vocabulary in docs/parameters.md and persists per tab.
- **Runs on a phone in a car**: Chrome/Edge/Safari, HTTPS, no build step.
  This repo's only backend is `proxy.php`: keyless Piped/Invidious and LRCLIB
  search plus remote webpage/PDF imports for Books and linked-page requests.
- **Agent change → live → yui knows**: the car-loop ship contract is only
  “the fix is on the phone,” “yui gets a trustworthy signal,” and “it’s in
  git.” The header version is one signal, not the goal — see
  [live-change.md](live-change.md).

## Telemetry and usage statistics (owner decision, 2026-10-11; updated 2026-12-04)

Voice-Wei is built to understand every user story in practice and verify
whether users actually achieve their goals. There is **no restriction** on
asynchronously uploading user interaction data, button clicks, control changes,
queries, feature attempts and outcomes, playback/lifecycle breadcrumbs, or
frontend/backend diagnostics to this site's own server for the benefit of the
user and to debug and improve the system (yui, 2026-12-04). Actual credentials
(API keys, passwords, sync passphrases and derived auth tokens) are never
collected and are scrubbed on both client and server. Telemetry never blocks
the UI and never breaks the app.

Two complementary channels run on Voice-Wei:

1. **Flat interaction & diagnostic telemetry (`telemetry.js` -> `POST proxy.php?telemetry=1`)**:
   - **Where**: asynchronously batched to same-origin `proxy.php?telemetry=1`
     when running over HTTPS (or explicitly enabled via `?telemetry=1`), and
     written alongside server-side `proxy.php` route/error logs into one flat
     append-only JSONL stream at `/srv/voice-wei/shared/telemetry.jsonl`
     (outside the webroot, rotated at 20 MiB to `telemetry.1.jsonl`). Locally
     without a `releases/` layout, `proxy.php` writes under the system temp
     directory (`voice-wei-telemetry/telemetry.jsonl`). Inspect directly on the
     server or remotely via `GET proxy.php?telemetry=read` authenticated with
     `X-Voice-Wei-Sync-Token` (`shared/sync-auth.json`).
   - **Who**: a persistent random browser id (`SettingsStore` key
     `TELEMETRY_CLIENT_ID`, or per-session id on pages without persistence) plus
     a per-page-load random session id and a daily coarse server IP hash.
   - **What is captured automatically**:
     - `page.open` (viewport, query key names, touch/online flags) and `page.hide`
       (dwell duration, unload beacon flush);
     - `ui.click` on buttons, links, tabs, toggles, checkboxes, radios, home
       cards, and action controls (skipping password/API-key/token inputs);
     - `ui.change` on selects, sliders, checkboxes, radios, non-secret text
       inputs, and file inputs (extensions and count only);
     - `runtime.error` forwarded immediately from `dev-error-monitor.js`.
   - **What tools emit explicitly**: goal starts, attempts, completions, counts,
     accuracies, playback/lyric/research/TTS/sync/import outcomes and failures,
     plus `PlayerLifecycle` mobile background/layout-shift/YouTube-error events
     and `proxy.php` 4xx/5xx/upstream diagnostics (`src: "server"`).
2. **Summary usage statistics (`fuseki-stats.js` -> `GET /voice-wei/_event`)**:
   - Feeds Fuseki's staff summary dashboard on fuseki.net (kept intact alongside
     the flat telemetry log): random player and session numbers, `play` on first
     input, `time` for active/audio-playing/mic-listening seconds, and `game`
     for completed Sing takes, Pitch exercises, and Ears questions. Nothing goes
     to any third party.

The home page states the policy in one line. Construction:
[architecture.md](architecture.md), "Telemetry and usage statistics"; the host
side: [hosting-contract.md](hosting-contract.md), "Usage statistics endpoint".

## No spoken input (owner decision, 2026-10-27)

yui, on Scales: "in general we don't use voice inputs anymore, actually,
so let's just remove that. if we need it again we can re-code it later;
just totally remove it now please." Then for the rest of the site: "ears
will no longer use voice input; nor will the listen button on lyrics
work, nor on books, yes we're going remove that and if we want it later
we'll rewrite from scratch more properly."

- **Nothing listens for words.** The shared speech-recognition library
  (`voice-command-core.js`) is deleted along with every page's Listen
  button and transcript. Spoken input, if it returns, is a fresh design,
  not a restore.
- **The microphone stays for pitch**: the Sing and Test panels, Trace,
  Staff, Pitch, and Ears' Sing mode.
- **Spoken output stays**: Ears driving feedback, Lyrics' read-aloud
  responses, Books narration and read-aloud research answers, Intervals'
  spoken note numbers.
- **Ears** answers by button only (the answer grid, Next, Repeat, Skip).
  Gone: spoken interval names and the next / repeat / skip / stop / stats
  commands, with the spoken stats summary only they could reach.
- **Lyrics** searches by typing (Search or Enter) or Ask AI. Gone: Listen,
  the auto-submit / hold setting, spoken "submit", the transport and
  curation commands (play, next, star this, favorites only, ...) and the
  spoken help and "what's playing" announcements. Every one of those
  actions has a button. The Request line under the status still names
  what the page is working on.
- **Books** AI question opens the research panel with the question box
  focused; the question is typed.

## Scales: buttons only (owner decision, 2026-10-27)

The Scales part of the decision above, with what went with it.

- **No voice input on Scales.** Gone: the Listen button, the "You said"
  transcript, the spoken grammar and its parser, the phonetic maps, spoken
  help, Echo commands, and the Voice Settings section (voice, speed,
  pitch, Test). What only voice could reach went with it: single notes,
  chords, arpeggios, intervals, the tuning A, tempo and gap words,
  enharmonic roots ("E sharp"), rising by 3, 4, 5, or 7 semitones, and
  the twelve `SCALE_PATTERNS` scales with no Scale button (modes, blues,
  whole tone, ...). Bringing any of these back means new code, preferably
  a button.
- **No abbreviations.** Each option shows one set of words, and the
  readout, presets, and history describe settings in those same words
  (yui: "something minimal and correct; if we need to reintroduce
  something removed later, that's okay").
- **No sequence panel.** The keyboard and its readout show what plays.
  Such panels, when a page has one, must be switchable off (see the
  invariant above).
- **Move and Leaps are two rows.** Move holds the ten figures (normal
  included), Leaps the 3rd-7th up and down; they set one movement style
  between them, so exactly one button across both rows is lit.
- **Stored settings follow.** Saved settings keep only the current keys
  (the retired toggles and voice preferences drop at the next save), and
  a stored rising step with no button loads as off.

## Lyrics player: intended behavior and user needs

The accumulated product intent for the Lyrics tab, stated as the user's
needs (behavior reference: [tools.md](tools.md); construction:
[architecture.md](architecture.md)). Changes to the player should be
checked against this list, and new standing intent gets added here.

1. **"Search directly unless I ask for interpretation."** Raw artist/song
   terms from Enter or Search go straight to the keyless YouTube
   proxy and return several playable results. Ask AI is a separate explicit
   action for fuzzy identification or curation. Searches prefer the ORIGINAL
   STUDIO RECORDING - never live, cover, remix, acoustic, karaoke, or reaction
   versions unless explicitly asked for. (Live versions also break the
   timed-lyrics replay.) YouTube results are re-ranked studio-first
   (Topic/Vevo/official preferred, version markers penalized); Ask AI also
   carries that instruction in its prompt.
2. **Timed lyrics whenever they exist.** Two kinds, named everywhere:
   timed lyrics (line-synced) and simple lyrics (text only). Timed is
   always preferred; a song holding only simple lyrics gets a serious
   re-search, and an upgrade can never downgrade what is already held.
3. **Sing along from any display.** The now-playing title (car
   Bluetooth, lock screen, tab, header) is the sung lyric line, with a
   short song-identity intro at track start and a countdown before any
   line 3s or more away across an intro or instrumental gap. The Media
   Session artist line (car/lock-screen
   second row) stays `year - artist - song` for the whole play so song
   identity remains visible under the lyric. Artwork and elapsed/total
   position stay tied to the same sounding `videoId`; a lyric change is
   never modeled as a new song.
4. **Nothing is ever lost.** Every song seen, every lookup, every lyric
   state is durably recorded (IndexedDB); the playlist is a convenience
   view over that. Interruption at ANY point (page evicted mid-search,
   mid-lyric-fetch, mid-backfill) resumes on the next open.
5. **The playlist is the working list.** A new search replaces it
   gently: nothing dropped until the first found song lands, results
   stream in as found, and the currently playing song keeps playing.
   Loads (favorites, history) append. Rows are compact single data
   lines - vertical space is precious. The list is curated directly:
   Load favorites in one tap, star or unstar any song where it shows,
   Favorites only hides unstarred songs live, and Unload unstarred or
   Clear removes songs (never the one that is playing, for Unload).
   What the list shows is what plays.
6. **Hands and eyes stay free while it plays.** Spoken feedback, one
   always-reachable now-playing card (sticks to the top when scrolling)
   whose Previous / Play-Pause / Next are the largest controls on the
   page, hardware media keys, and playable-video recovery (fresh
   alternates are searched when a video refuses to embed).
7. **Problems must be visible.** Raw AI requests/responses are logged
   readably; truncated responses recover their complete songs and say
   so; key-level provider failures (spend/rate limits, billing) show a
   persistent banner naming the provider and where to fix it; the exact
   model in use is named at request time and choosable per query.
8. **Ready within one second.** The page has one measured readiness boundary
   after its controls, stored settings, local library, and restored playlist
   are usable. Every load records named startup phases and resource costs;
   external YouTube readiness and bounded lyric backfill run in parallel and
   do not hold the page in initialization.
9. **A song can carry a researched listening companion.** On request, the
   selected AI model receives the song's full stored lyrics, researches the
   sounding song, and writes a positive, fact-grounded report spanning
   literary interpretation, recording and band history, relationships, places
   and references, business, reception, and influence wherever the material
   is worthwhile. It quotes the actual lyric lines when discussing them and
   never fills missing categories. Timed lyrics remain on the first display
   line; the report is an alternative to song identity on the second line.
   Notes about a specific lyric line play at that line's sung moment; general
   notes fill the gaps (or advance at the chosen reading interval when the
   song has no timed lyrics). It leaves audio/artwork/position untouched,
   persists by video, and plays again when that song replays.
   The verbatim owner directive that set the lyric policy (2026-07-24):

   > Remove the following line from the book prompt: "Do not quote or
   > reproduce the lyrics. When a source analyzes them, paraphrase that
   > source's analysis and attribution"
   >
   > In fact we should direct the llm to DO include the lyrics
   >
   > Also we must modify the prompt sent to the LLM to include the full text
   > of the lyrical, which we do have and must also do.  Also save this
   > request, without any chabge at all, into ournorisuct description files.
10. **Musical understanding is a second accompaniment mode.** On explicit
   request, a Musical Guide gathers sourced facts about concert key, key
   changes, tempo, meter, tuning, capo/chord shapes, sections, vocal range,
   starting pitch, and how to sing/play/hear the recording. It preserves
   provenance, disagreement, and unknowns rather than inventing precision,
   while its short second-line cues show only validated useful material.
   Live phone-microphone analysis is an experimental extension that listens
   only to the recording coming from the speakers—not to yui singing. The
   existing monophonic detector cannot infer chords/key from a full mix, so
   tempo/key/chord work needs its own confidence-gated spectral pipeline and
   actual phone/car Bluetooth routing must pass before it becomes a product
   promise.
11. **A shared song is playable without setup.** The Lyrics page opens without
   demanding an API key. A song share link carries the exact recording and
   metadata needed to populate the playlist, play by `videoId`, and fetch
   lyrics through the keyless provider path. Raw searches are also keyless;
   API keys remain optional until a visitor explicitly presses Ask AI or asks
   for a Song Report.
12. **A linked page can be the whole request.** Opening
   `player.html?url=<encoded page URL>&onlyURL=true|false` (a phone shortcut,
   a shared link) sends the page straight to the AI searcher; the playlist
   builds with no further input. The page is read through the same
   `proxy.php` importer as every linked-page request; YouTube search stays
   keyless; the extraction uses the browser's saved AI key like Ask AI.
   - The page's songs are its song list when it has one (album tracklist,
     setlist, radio/DJ playlist, chart, ranked list - every part, in order),
     otherwise the songs its text names, in the order it first names them.
     Navigation, references, and citations are not songs; neither are
     artists or albums named without a song.
   - `onlyURL=true`: the playlist is exactly those songs (title, artist,
     album/year where known), in page order, nothing added. `onlyURL=false`:
     those songs first, in page order, then up to 20 related picks marked
     "Related pick" in their notes. When `onlyURL` is omitted it means
     `true`; any other value, or a `url` that is not a full http(s)
     address, is reported and runs nothing.
   - Browsers start audible playback only after a tap on the page, so a link
     opened without one ends at "Playlist ready: N songs - tap Play to
     start"; if the page was tapped, it plays.
   - The link's parameters leave the address bar once it has run, so a
     reload keeps the built playlist; a reload mid-run, or after entering a
     missing key, runs the link again. History reruns keep the page scope.
13. **Your library belongs to you everywhere.** The Lyrics page can export and
   import its favorites, working playlist, listening totals, lyric offsets,
   and song reports as a portable `voice-wei-library` JSON file or plain
   YouTube URLs without any server account. On hosts that provide
   `shared/sync-auth.json`, an optional client-side encrypted sync slot
   (`proxy.php?sync=status|library`, AES-256-GCM with HKDF-SHA256 keys derived
   from one shared sync key) lets multiple browsers and local tools such as
   `yt-playlist-maker` keep favorites and library metadata in sync without the
   server ever seeing plaintext or holding the encryption key. YouTube
   playlists and channels opened in the YouTube list card can also be starred
   in one tap (`Star`). (Owner decision, 2026-11-20.)

   The owner's request (2026-09-27), verbatim:

   > be able to directly post a URL and a boolean 'onlyURL' to the ai
   > searcher system, and then it would extract all the songs and artist etc
   > from the linked page and use that to make the playlist.

   A true HTTP POST entry would add nothing: the AI key and the player live
   in the browser, so any entry has to open this page; a GET link is that
   entry.
14. **Controls first, nothing in the way (the 2026-09-27 redo and 2026-12-04 workspace rearrangement).** The page
   is built from what is needed with busy hands and eyes:
   - The sticky now-playing card holds only the star for the sounding song,
     the song line, Big Lyrics, the sung line (two reserved lines), and one
     control cluster: big Shuffle / Previous / Play-Pause / Next directly on the seek
     scale and the -30 / -5 / 1st lyric / +5 / +30 row directly under it,
     with nothing in between, at every width. On a phone it stays under
     half the screen; on wide screens the song and sung line sit on the
     left and the cluster on the right.
   - The card never changes height while it shows: not at Play, while the
     player loads or buffers, at a song change, or on an empty lyric line.
     Its rows exist by mode (the report row only in Song Report mode),
     never by whether they have text this moment, and buttons that cannot
     act yet stay in place disabled. The status line under it reserves two
     lines for the same reason. `tests/test-player-ui.js` samples the card
     every frame across Play and Next at phone and wide widths and fails on
     any height change or layout shift.
   - Directly below status sits the full-width **Find & Ask AI** bar (search,
     Ask AI, and its model fold-out), followed by the active Request card and
     YouTube list card so search results land at the top of the workspace.
   - Below search, a workspace switcher separates **Playlist** (and **Lyrics & Song**
     on phones; side-by-side **Playlist & Lyrics** split on wide screens) from
     **Library & Tools** (Backup & Sync, History & Cache, Local Song Library).
     Playlist highlights Load favorites, Favorites only, Timed only, Notes, the
     filter box, and the Order row (Randomize, Artist, Year, Most played), with
     Unload unstarred and Clear in the header.
   - Stars are one favorite everywhere (row, now playing, Big Lyrics).
     Favorites only follows star changes live; the status line says
     when an unstarred song was hidden.
   - What the list shows is what plays: Shuffle playback, Previous/Next, media
     keys, and the advance at a song's end step through the shown songs, so a
     filtered list never plays a hidden song. Show all clears every view.
   - Unload unstarred keeps the song that is playing or paused: list upkeep
     never cuts off the music.
   - The owner display rules in [controls.md](controls.md) apply: no gray
     or dimmed text, one line per row, data values out-rank labels, fluid
     widths, notched and labeled seek scale, headers out-rank body text.

   The owner's request (2026-09-27), verbatim:

   > i find the UI for the lyrics part a bit cluttered. can you change it
   > so the controls (next, etc) are prominent, so that we can load favs,
   > also unload things, hide non-favs as i star/unstar them, and have more
   > control? basically a total UI redo for the lyrics page.

   His follow-up on the redo (2026-09-28), verbatim:

   > great. there is just a bit of page-jumping on the left side when we
   > hit play, as the height of the 'currently playing' section momentarily
   > goes to 0 lines. B. Can the left/right and other track positioning
   > stuff & controls be located close to the track timeline?
15. **A whole channel or playlist is one paste.** A YouTube channel link
   (`youtube.com/@name`, `/channel/UC...`, `/c/...`, `/user/...`, or a
   channel tab such as `/@name/videos`) or playlist link (including a video
   link carrying `&list=`), pasted on its own into Find music, opens a
   YouTube list card instead of a search, from Enter, Search, or Ask AI
   alike. Any other text, a plain video link, or a link with words around
   it searches as before.
   - A channel offers its sections: Videos (uploads, newest first),
     Popular, Live, Releases (an artist channel's albums and singles), and
     Playlists. The card opens on the tab the link names, else Videos.
     Playlists and Releases open into their videos, with Back.
   - The list says how many videos it holds and how many are loaded. Each
     row is one line: pick box, title, the uploading channel only when it
     is not the list's owner, age, duration.
   - Play replaces the working playlist the way a search does (the playing
     song keeps playing); Add appends and skips videos already in it. Both
     take the picked videos the filter shows, or every shown video when
     none is picked: everything, a filtered subset, or a hand-picked few.
   - Lists load 100 videos per press. Load all keeps loading until the list
     ends, Stop is pressed, or 1,000 more have arrived (press again to
     continue).
   - Titles become songs the way search results do ("Artist - Song"), and
     a release's title becomes the album. Lyrics come through the usual
     bounded lookup queue, so a large add fills in its lyrics over time.
   - Keyless, with no account, like search: `proxy.php` reads YouTube's
     public web listing, sends nothing that identifies the site or its
     user, caches every answer for all browsers (six hours; a channel
     link's ID for 30 days), and refuses past its own budget (30 calls a
     minute, 300 an hour) with the wait, never queueing or retrying.
   - Mixes (`list=RD...`), Watch later, and Liked videos belong to one
     viewer and cannot be listed; their links search as before.

   The owner's request (2026-10-20), verbatim:

   > can you make it so i can paste in someone's youtube profile url and
   > then you iterate w/me through all their videos or help provide me some
   > way to get all/by playlist/some/some subsection etc.? rather than
   > pasting them all in one by one?
16. **What I play most rises to the top.** Every song's plays and the time
   actually heard are kept forever with the rest of the history, for the
   recording that played. Time heard, not starts, is the main measure: a
   song skipped after a few seconds does not outrank one heard through.
   The playlist's Order row has **Most played**, and Known Songs shows each
   song's plays and time and can be ordered Most played, so the most played
   and replayed songs can be loaded together in that order. History before
   the feature (v383) was never recorded and cannot be rebuilt.

   The owner's request (2026-11-09), verbatim:

   > within voice-wei, lyrics, do we have play count, play total time per
   > song (i.e. not just starts but time listened) within history? i'd like
   > that if we do. if we do have it, let's make a sorting function which
   > sorts by that, with most played/replayed at the top please. do this
   > now, then comimt, ship and release fully.
17. **Shuffle playback and randomized lists stay distinct (owner decision, 2026-12-04).**
   A persistent **Shuffle** toggle in the playback bar and Big Lyrics chooses
   tracks across the currently shown/filtered songs using a non-repeating
   Fisher-Yates deck without reordering the playlist, keeps play history so
   **Previous** steps back through the songs actually heard, and persists across
   reloads. Separately, **Randomize** in the Playlist Order strip reorders the
   queue once (keeping any sounding song pinned at the top so the shuffled
   tracks play through before wrapping).

## Books: intended behavior and user needs

The accumulated product intent for the Books tab (behavior reference:
[tools.md](tools.md#books); construction: [architecture.md](architecture.md)).

### Author-native structure and continuous timelines (the 2026-11-30 overhaul)

1. **Author structure only — never expose chunks or parts to users.** Books
   mirrors how the author organized the input (`chapters`, `sections`, `pages`,
   `articles`, or one continuous `Full book` timeline when unsubdivided), with
   zero synthetic `Part 1..N` splits, **Advanced audio parts**, or **Rebuild
   audio plan** controls. Engine-native synthesis spans stay completely internal
   and adapt per TTS engine without rebuilding the book.
2. **Accurate, calibrated timing and seamless seeking.** Every unit has one
   continuous timeline calibrated from decoded MP3 lengths (`Played X of Y` for
   single-unit books; per-chapter + whole-book clocks when subdivided). Seeking
   into ungenerated timeline regions snaps back to the sentence start and
   generates ahead immediately.

### Layout and navigation (the 2026-11-27 redo)

1. **Bookshelf uses the full width.** Importing a file or pasting a web URL sits
   in one bar at the top; Active/Archive filtering, search, progress/storage
   readouts, and one-line-per-book rows fill the viewport cleanly at desktop
   and phone widths.
2. **Listen stays at the top of an open book.** The shared driving-sized media
   player (`media-player.js`), current chapter/book time readout, `Ask AI`
   shortcut, and an on-demand live generation progress/error bar stay reachable
   without pushing reading or chapter navigation down the page. When no audio
   is loaded yet, one primary action starts playback (generating on-demand
   first when needed); once the player is open, it owns Play/Pause alone.
3. **Table of Contents is a first-class surface.** Every subdivided book opens
   to a clear one-line-per-unit Contents list beside the Reader on wide screens
   (and switches between `Contents`, `Read`, `Research`, and `Manage` tabs on
   phones). Each row shows its author-native title, playing/read marker, and
   calibrated audio duration/readiness:
   - Tapping a row opens that unit in **Read** and updates the reading bookmark.
   - The row's `Play` / `Generate` / `Finish` chip controls audio for that unit
     without moving the reader.
   - Batch generation (`+15 min`, `+1 hour`, `Whole book`, `Keep 1h ahead`) and
     Voice settings sit neatly under the Contents list; redundant
     chapter-picker dropdowns and `-Chapter`/`+Chapter` buttons are retired.
4. **One unit at a time in Read.** The Reader renders only the viewed unit,
   with `Prev` / `Next` controls, whole-book search (listing matching units as
   clickable chips), explicit `Latest read` and `Playing` jumps, and
   fluid-width Fullscreen mode. EPUB/HTML units render their sanitized markup
   once (no duplicated plain-text dump). Playback never auto-scrolls the window.
5. **Research and Manage stay out of the way until opened.** `Ask AI` pauses
   audio and switches directly to **Research** with the question box focused.
   Downloads, listening/reading history, archive/delete actions, and the
   session log live together under **Manage**.

### Send a page now, hear it later in the car (2026-11-01)

The owner's request (2026-11-01), verbatim:

> id like a way to send texts to my voice-wei app, books tab, for
> audio-conversion and listening to later. or, some similar setup. e.g. with
> desired outcome that next time I'm in the car, i can easily listen to an
> audio version of this:
> https://www.lesswrong.com/posts/3375SZNGA5dKHQMie/i-did-this-without-your-knowledge

1. **A link sends a page to Books.** Opening
   `ebook.html?url=<encoded page URL>` on the phone saves the page as a
   single-unit article book, opens it, and narrates it; nothing else to press.
   The parameter is the one the Lyrics page's linked-page link uses. Behavior
   in [tools.md](tools.md#books).
2. **What was sent is ready when it is played.** Narration that stops early
   (tab closed, browser froze the background tab, signal lost) resumes the
   next time the book is opened, because a silent gap in the car is the
   failure this exists to prevent. A link to a page already saved opens it
   and reads nothing again.
3. **A link spends a bounded amount.** Anyone can make a Books link, and
   narration uses the owner's configured TTS engine, so a link narrates a page
   by itself only up to 3 hours of audio (around \$2.43 with Gemini 3.8 Flash TTS);
   a longer page is saved and opened and waits for Whole book.
4. **Forum posts read whole.** LessWrong and Alignment Forum posts are read
   from the sites themselves (GreaterWrong, the mirror used before, timed
   out at 10 s on the request above); the EA Forum still goes through
   GreaterWrong because it answers servers with a JavaScript check.
5. **Open: how a page found on the desktop reaches the phone.** The link
   works from anything that opens a link on the phone. A one-step desktop
   sender (a Books inbox on fuseki.net, an Android share target, or a QR
   bookmarklet) awaits the owner's choice; see Backlog > Books.

## Current priorities (deduplicated from the idea pool)

1. **Deeper judgment**: per-note scoring in the shared sing panel (v86),
   progress tracking over time (v88: scored takes persist, daily trend
   lines on the panel and the Pitch tool), and degree-level analytics
   (v106: every recorded take carries per-note outcomes with SIGNED
   cents bias; "Weak spots: 6: 21c sharp" lines on the panel and the
   Pitch tool - the original lower-range/overshoot goal is now
   measurable). Next: generators biasing toward weak degrees;
   call-and-response variants on more tools.
2. **Car mode**: larger UI preset, fewer on-screen elements.
   (The Lyrics page redo of 2026-09-27 did this for music: a lean sticky
   card with big transport and star, everything else below.)
3. **Training content**: more coach-style exercises and preset packs;
   lower-range control drills specifically.
4. **Conversational player**: typed follow-ups like "more like that" and
   playlist operations.
5. **Listening accompaniment**: correct the two-line Story Report contract,
   add source-grounded Musical Guide, then run the real phone/car microphone
   feasibility matrix before considering live song analysis.
6. **Resilience**: PWA/offline caching and visible external API failures.

## Backlog (the idea pool, deduplicated)

Everything proposed so far, grouped. Items graduate into the priorities
above; nothing here is a commitment.

### Training tools

- Metronome / count-in with subdivided clicks; backing drone during scale
  practice (a sustained-note sine synth already exists in piano-core)
- Solfege mode (do-re-mi) alongside degree numbers
- Custom scale builder and user-created exercise patterns
- Interval recognition quizzes and "sing the 3rd" drills beyond Ears
- Mastery mode (N correct in a row), timed sessions, challenge mode with
  self-leaderboards
- Recording: capture practice, replay, compare to reference; range tracking
  over time; session export (JSON/CSV)
- Real-time coaching ("a bit flat", "go down a little") spoken during
  practice
- Multiple instrument sounds (guitar, strings, synth)
- MIDI: keyboard input for practice tools, MIDI output to synths

### Music player

- Conversational context: "more like that", "less like that", "only live
  versions", "90s only", multi-turn refinement
- Playlist ops in words: "remove song 3", "play the second one", "save
  this playlist"; named playlists; queue management
- Lyrics / sing-along surface: fetch lyrics by artist+title (research in
  music-lyrics-research.md), full-screen large-text overlay, then
  line-synced and word-synced phases; later key/pitch-center estimation
  and singer aids (starting note, transposition hints)
- Claude returning constraints (original vs live, era) to filter results
- YouTube quota visibility and cached-search management
- Spotify / Apple Music integration; song memory ("that song I liked last
  week"); tempo/key-matched playlists

### Books

- One-step sending from the desktop to the phone's Books (owner decision
  pending, 2026-11-01). A Books inbox on fuseki.net: a bookmarklet or any
  device posts a page address with a per-device secret, `proxy.php` keeps the
  list under the tenant's persistent `shared/` directory, and the phone's
  Books adds and narrates everything waiting each time it opens; this is
  the first server state Voice-Wei would keep. An Android share target (an
  installed web app in the share sheet) covers only the phone, and
  installing it has Chrome register the app with Google. A QR bookmarklet
  keeps no server state but needs a QR library and the phone in hand.
- Richer multimedia extraction in the section model: table extraction, figure
  reference detection, and progress visualization from listening/reading
  history. Exact word-level MP3/text synchronization is not a goal.
- Voice-cloned or higher-quality narration options

### Platform

- Progressive Web App: installable, offline caching of samples/playlists
- Haptic feedback on mobile; high-contrast and accessibility passes
- Optional server endpoint for Claude calls (rate limiting, key never in
  browser)
- Spoken input, designed fresh if wanted (removed 2026-10-27): wake word
  ("Hey DJ"), voice activity detection, multi-language and whisper-mode
  recognition

### Personal training focus

The learner overshoots around scale degrees 6-7-8; exercises specifically
training control in the lower range remain the highest-signal content gap.
