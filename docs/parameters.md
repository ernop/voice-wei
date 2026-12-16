# Parameter Definitions

Single source of truth for every user-facing setting on every page: what it
means, its default, and exactly what happens when it changes. No page may
invent a new change behavior; every setting picks one from the vocabulary
below and is listed here. When adding a setting, add its row in the same
change. (What each tool does is in [tools.md](tools.md); how settings
persist is in [architecture.md](architecture.md) "Persistence".)

## Change-behavior vocabulary

| Behavior | Meaning |
|----------|---------|
| `bounds-next` | Constrains only the NEXT generated item. Current content untouched, nothing replays. |
| `reproject` | Current content is kept and re-expressed in the new context (e.g. same degrees, new key). Never starts playback; ongoing playback continues and picks the change up live. |
| `regenerate` | Current content is discarded and regenerated (no auto-play). |
| `replay` | Current content kept; new sound settings apply to whatever plays next. Never starts playback (on Phrases, ongoing playback reads timing live per note). |
| `redraw` | Display refresh only; no audio. |
| `live-restart` | If playing, stop and restart playback with the new settings; if idle, just store. |
| `next-round` | Takes effect when the running loop generates its next item (or the next question/session starts). |
| `immediate` | Applies instantly to the running feature (listening view, output toggles). |

## Playback law

Old-settings audio never overlaps new-settings audio. `piano-core.js` is a
voice engine: every sounding voice is registered with its own gain;
`stopAll()` kills each voice with a 20ms declick fade and `activeVoices()`
reports exactly what is sounding. Stopping is real voice control - never a
master-output mute.

## Shared step presets

The root, note-length, and gap steppers are one control each, with one
preset list each, owned by `practice-controls.js` and identical on every
page that shows them:

| Picker | Presets |
|--------|---------|
| root pitch | semitone steps, C2..B5 (MIDI 36..83) |
| time ladder (`TIME_VALUES_MS`) | 0 then tenths to 2s (0.1, 0.2, ... 1.9), quarters to 4s (2.25, 2.5, ... 4), halves to 5s, wholes to 10s |
| noteLengthMs | the time ladder from 0.1s up (a zero-length note is silence) |
| gapMs | -50%, -10%, -5%, then the full time ladder from 0 |

Every note/timing stepper walks the same shared ladder: note length, gap,
the Phrases section pause (Sect), the Trace guide interval, and the Pitch
page match window all step through the same numbers. A live chart's
rolling width is a viewport size rather than musical timing; Trace's
Window stepper and Pitch's Width slider share its broad presets
(`WINDOW_VALUES_MS`): 2, 5, 10, 15, 20, 30, 45, 60, 90, and 120 seconds.

Negative gap presets are overlap ratios of the note length (-50% starts
the next note halfway through the current one); they display as
percentages. `PracticeControls.effectiveGapMs()` resolves a gap preset to
milliseconds; pages never reinterpret the values themselves. Where a gap
separates patterns rather than notes (intervals), overlap presets resolve
to "no pause". The ears range-center stepper is a different picker (it
chooses a question range, not a root) and keeps its own range.

## Phrases (`phrases-settings`)

| Setting | Default | Values | Behavior |
|---------|---------|--------|----------|
| root | D# | C..B chromatic | reproject |
| octave | 3 | via root stepper (shared C2-B5) | reproject |
| scaleType | major | major, minor, chromatic, pentatonic, h minor, m minor | reproject |
| phraseStyle | free | free, staff, sight, barbershop, genre | bounds-next |
| phraseLesson | free_open | style-specific lesson buttons | bounds-next |
| phraseAlgo | arch | balanced, random, stepwise, leapy, arch, motif | bounds-next |
| startAtOne | true | start at 1 / random start | bounds-next |
| rangeLow | 0 (degree 1) | Range Low stepper, one degree per step | bounds-next |
| rangeHigh | 7 (degree 8) | Range High stepper, one degree per step | bounds-next |
| chromaticRuns | false | toggle - sometimes pass through the chromatic note between whole-step degrees (4 #4 5 up, 6 b6 5 down); only where such a note exists | bounds-next |
| minLength | 5 | 2..12, 14, 16 list | bounds-next |
| maxLength | 8 | 3..12, 14, 16, then smaller long-phrase steps to 50 | bounds-next |
| returnToInitial | true | return to 1 / no return | regenerate |
| returnToRoot | false | (not in UI) | regenerate |
| hearTones | true | toggle | redraw |
| hearSpeech | false | toggle | redraw |
| singNumbers | false | toggle | redraw |
| showStaff | true | toggle | redraw |
| breakdownEnabled | false | toggle | immediate (mask only) |
| powersetEnabled | false | toggle - exclusive with breakdown | immediate (mask only) |
| reverseAfterSection | false | toggle - after each powerset combo plays, the same notes replay in reverse order within the same section | immediate (preference) |
| autoStep | false | toggle | immediate (preference) |
| playOnStep | false | toggle | immediate (preference) |
| playOnNext | true | toggle - when off, Next generates and shows the phrase silently (work it out first, then press Play) | immediate (preference) |
| noteLengthMs | 300 | shared note-length list | replay |
| gapMs | 0 | shared gap list | replay |
| sectionPauseMs | 1000 | shared time ladder; pause between repeat loops / breakdown passes / powerset combos | live (read each cycle) |
| showNoteNames | true | toggle | redraw |
| fillMode | none | off / full fill / 1358 fill | redraw |
| loopCurrent | false | Repeat button | immediate (preference only; does not start/stop audio) |
| seriesText | '' | last successfully loaded Series input text | convenience only (restores the input on reload) |
| lessonLockedKeys | [] | setting-key array | UI marker only |

Range endpoints: the two steppers move the lower and upper ends of the
degree palette phrases are built from, one scale degree per step, stored
as scale offsets (0 = degree 1, degrees-per-octave = degree 8). Default
1..8 (the octave). The low endpoint descends below unison (down to the 1
an octave below, shown with the down-arrow degree labels, e.g. "6↓");
the high endpoint climbs past the octave (up to two octaves, "2↑"
style) or drops below 8 to shrink the palette (high 7 = degrees 1-7
only, excluding the octave). The endpoints can never cross. One owner
resolves and clamps them: `rangeBounds` / `phraseRangeLimits` in
pattern-practice-core.js. The endpoints are the degree WORKSPACE, and
every surface reads the same two state values: the generator draws notes
from them and the test chart draws its rails across them (the take can
only widen the rails - a replayed or reflected phrase may hold notes
from outside the current palette, and notes on screen always sit on
rails).

Phrase style chooses the pedagogy: "free" uses the older motion algorithms;
"staff" focuses on beginner staff-reading shapes (steps, skips, landmarks);
"sight" focuses on progressive vocal sight-singing degree sets; "barbershop"
focuses on chord-tone functions; "genre" applies broader melodic studies such
as folk/hymn, pop hook, theatre, jazz, gospel, classical sequence,
fingerpicked folk, Beatles-style compact hooks, Simon/Garfunkel-style folk
contours, modal folk, calypso, norteño, cantopop, klezmer, and modal/minor
color. Algorithm modes still choose the interior melodic behavior in "free":
"arch" gives a phrase-level contour and midpoint
climax; "balanced" is the original clustered random walk; "random" samples
freely; "stepwise" emphasizes conjunct motion; "leapy" emphasizes disjunct
motion with contrary-step compensation; "motif" repeats and varies a short
contour cell. Random starts can use the entire selected degree range. Fixed melodic templates
fit that range by transposition or degree-distance compression. No generator emits the same note twice in a row - immediate
repetition reads as a stutter; repeats only come from deliberate anchors.

The tonic anchors outrank lesson palettes at the phrase edges: with
"start at 1" on, degree-set lessons seed on degree 1 even when the
palette excludes it (e.g. barbershop dominant/sevenths), and "return to
1" appends degree 1 at the end the same way. The palette governs
everything between the anchors. Both anchors exist to make the phrase
easier to pitch, so they always mean literal degree 1.

Selecting a style or lesson applies its preset defaults and records those
setting names in `lessonLockedKeys`. The lock is soft: it marks which controls
the lesson currently owns, but clicking one of those controls removes that key
from the lock list and keeps the user's override. Choosing any high-level
style or lesson again reapplies that preset and resets the relevant locks.
Fill modes are intentionally outside lesson presets: styles never turn on or
lock `full fill` / `1358 fill`, because those are playback modifiers rather
than genre or pedagogy choices.

Actions (not persisted): Reflect (reproject of the current phrase around the
octave), per-note on/off mask, add note (advance breakdown pass), and Series
Set (parse the typed degree series - `parseDegreeSeries` in
pattern-practice-core.js - and load it as the current phrase; honors
playOnNext, joins history; parse errors show under the input and change
nothing). The mask is
`immediate` for display; tone and sing playback read it live. Spoken output
reads the mask once when a play cycle starts. Repeat is a preference only:
toggling it does not start or stop audio. Play on step controls whether add
note (or auto step after a cycle) triggers playback. Fill notes are audible
only between adjacent enabled phrase notes, never across breakdown gaps.

Phrase Test coexists with playback (owner-directed reversal of the
earlier exclusive-mode rule): while Test is open and listening, Play,
Next, history replay, per-note play buttons, and hardware/media keys all
work normally, so the user can hear notes and sing against them in one
take. Entering Test still stops the transport (a take starts from
silence), the panel itself never auto-plays, and Stop stops sound
without closing the panel. Generating or switching phrases while the
panel is open restarts the take for the new phrase (same targets on
screen and under the score). Note the physics: the microphone hears the
speakers, so played piano appears in the trace - the chart shows what
reaches the mic.

## Staff (`staff-settings`)

Continuous grand-staff sight singing. Generation shape settings are
bounds-next in the continuous sense: they govern the NEXT generated
content - the next press of Next, or the next stretch the scroll
generates ahead of the now-line - never the sheet already drawn.

| Setting | Default | Values | Behavior |
|---------|---------|--------|----------|
| root | C | C..B chromatic | reproject |
| octave | 3 | via root stepper (shared C2-B5) | reproject |
| scaleType | major | major, minor, chromatic, pentatonic, h minor, m minor | reproject |
| phraseStyle | free | free, staff, sight, barbershop, genre | bounds-next |
| phraseLesson | free_open | style-specific lesson buttons | bounds-next |
| phraseAlgo | arch | balanced, random, stepwise, leapy, arch, motif, alto gaps, rearrange | bounds-next |
| startAtOne | true | start at 1 / random start | bounds-next |
| returnToInitial | true | return to 1 / no return | bounds-next |
| rangeLow | 0 (degree 1) | one degree per step (shared endpoint rules with Phrases); on Staff the range GOVERNS lesson palettes (contiguous palettes fill it, gapped palettes tile their pitch classes across it) | bounds-next |
| rangeHigh | 11 (degree 5 above) | one degree per step | bounds-next |
| accidentalRate | 0 | 0..35% list | bounds-next |
| minLength | 5 | 2..16 list | bounds-next |
| maxLength | 8 | 3..32 list | bounds-next |
| durationBeats | quarter + half | multi-select of eighth, quarter, half, whole; at least one stays on | bounds-next |
| restBeats | 2 | none, half, 1, 2, 3, 4 - the guaranteed rest after each phrase | bounds-next |
| restToBarline | false | "then to end of bar" pill: after the guaranteed rest, keep resting to the next barline so every phrase starts on beat 1. With Rest 0 a phrase ending on the barline gets no rest at all; set Rest > 0 to always breathe | bounds-next |
| phraseRepeats | 1 ("Repeat") | x1..x4 stepper: how many times each phrase plays in scroll mode. The phrase is written ONCE; on reaching the next phrase's start the staff jumps back and replays it (each pass includes the configured rest). Stored `phraseTwice: true` migrates to x2 | immediate (transport-level; anchors on the phrase in progress) |
| repeatHearTones | true | toggle ("repeat pass" stage row, visible while Repeat is x2+): piano tones during repeat passes - off means hear it once, then the repeats are yours. Stored `secondPassOnYourOwn: true` migrates to off | immediate |
| repeatShowPitchGuides | true | toggle (repeat pass row): note guides during repeat passes | redraw (applies while a repeat pass is in progress) |
| repeatShowDegrees | true | toggle (repeat pass row): scale-degree numbers during repeat passes | redraw (applies while a repeat pass is in progress) |
| revealAfterPhrase | false | "reveal when done" pill (stage row): note guides and the sung line stay hidden until each phrase's time is fully over, then appear - sing blind, check as you go. Idle/loaded review always shows in full. Enabling it once nudges Now to at least 50% for look-back room | redraw |
| measures | 16 | 4..128 list; page-mode sheet length and scroll's initial buffer | bounds-next |
| bpm | 60 | 20..200 list | immediate (scroll speed and note firing read it live) |
| audioOffsetMs | 0 ("Audio Lead") | -300..+500ms list; manual audible-onset trim on top of the reported device latency - + sounds notes earlier against the now-line, - later (for devices that under-report output latency, e.g. some Bluetooth) | immediate |
| pxPerBeat | 26 | 14..48 px list | redraw |
| nowFraction | 10% | 5..75% of the visible staff (a small floor keeps a little look-back room; high values leave room to review revealed phrases behind the line) | redraw |
| staffWidthPct | 100 | 55, 70, 85, 100% of the page; the staff stays left-aligned | redraw |
| hearTones | true | toggle (stage row under the band) - piano plays each note as it crosses the now-line. With Repeat x2+ this governs first passes only; repeat passes read repeatHearTones | immediate |
| showDegrees | true | toggle (stage row) - each note's scale degree (1-8, with #/b and octave marks) under the staff. First passes only when phrases repeat | redraw |
| showPitchGuides | true | toggle (stage row) - gray per-note pitch guides in the sung-pitch band. First passes only when phrases repeat | redraw |
| sungLinePlacement | band | "sung line" segment (stage row): off / staff / band - where the recorded blue sung line draws: nowhere, on the notation itself (the noteheads' own diatonic grid, clipped to the staff area), or in the pitch band (the page-mode live dot stays either way, moving onto the staff grid when the band is hidden) | redraw |
| showPitchReadout | true | toggle (stage row, "pitch info") - the live sung-pitch readout (note, Hz, cents) | immediate |
| singAbove | off | "sing above" segment (stage row): off / 3rd / 4th / 5th / 6th / 8ve (stored `third`, `fourth`, `fifth`, `sixth`, `octave`; `PatternPracticeCore.HARMONY_INTERVALS`). The piano keeps the written melody; note guides, the pitch band frame and label, and green ghost noteheads on the staff move to the harmony. 3rd/6th in key (seven-note scales; others use the major interval), 4th/5th/8ve exact. Saved with each Past Run; unknown values reset to off | reproject (targets recompute, the sheet stays) |
| hearHarmony | false | toggle (stage row, shown only while singAbove is on) - the piano also plays the harmony note on first passes; repeat passes never play it | immediate |
| mode | page | page / scroll | immediate (switching pauses a running scroll) |

Every display-affecting toggle sits in the stage row directly under the
staff, next to what it changes; while Repeat is x2+ a second "repeat
pass" row appears beneath it with the repeat passes' own note guides /
hear tones / show numbers toggles. The sung-pitch band under the staff
only exists while something is configured to draw in it: guides on for
any pass, or the sung line placed there - otherwise the view ends at
the staff (per-pass guide flips never collapse and re-open the lane
mid-run).

Actions (not persisted): Start/Pause (the moving staff), Stop (ends the
run, saves it as a Past Run when at least a bar was traversed, and
rewinds to the lead-in), Next (new sequence), Listen (microphone on/off),
full screen (stage row; Fullscreen API toggle - also enters the compact
landscape layout that drops the site header and shrinks the transport),
Copy Text (bottom of the control area, above Past Runs; clipboard: every
setting, the generated sequence as degree.duration tokens and note
names, plus this session's timestamped status-log lines and any frontend
errors, for pasting to an agent).
Past Runs persist under `staff-sessions`: newest first, capped at 20,
with sung traces kept on the 8 most recent. Load reopens a run's sheet
and trace in page mode; Start after a load re-runs the same sheet.

## Sheet (`sheet-settings`; the open sheet in `sheet-document`)

| Setting | Default | Values | Behavior |
|---------|---------|--------|----------|
| level | L3 | L1, L2, L3; capped at the open sheet's own level | live-restart (redraw; if playing, the transport restarts at the same tick) |
| rangeLow | 45 (A2) | MIDI 36..84, below rangeHigh | used by fit my range and when a sheet opens; bounds the harmony part (redraw, and live-restart if playing) |
| rangeHigh | 65 (F4) | MIDI 36..84, above rangeLow | used by fit my range and when a sheet opens; bounds the harmony part (redraw, and live-restart if playing) |
| harmony | below | off, below, above; drawn on L2 and L3 only | live-restart (the part is written again and redrawn) |
| speedPct | 100 | 50, 60, 70, 80, 90, 100, 110, 120, 130, 150 | live-restart |
| playMelody | true | toggle; disabled at L1 (no melody shown) | live-restart |
| playHarmony | true | toggle; disabled when no harmony part is drawn | live-restart |
| playPiano | true | toggle: chords on L1/L2, the piano part on L3 | live-restart |
| countIn | true | toggle: one bar of clicks before playing | next Play |
| sizePct | 100 | 70, 85, 100, 120, 140, 170, 200 | redraw |
| follow | true | toggle: scroll the sounding line into view | immediate |

Play: piano / recording (not saved; every sheet opens on piano) is offered
only for a sheet made from a YouTube video. Choosing it stops what plays
and redraws in the written key; while it is chosen Key, Speed, fit my
range and the melody / harmony / piano / count-in switches are disabled,
and Melody (octave) still applies when the written key keeps every note on
the piano.

Per open sheet (`sheet-document`, saved with the document):

| Setting | Default | Values | Behavior |
|---------|---------|--------|----------|
| keySemitones ("Key") | from fit my range | -6..+6, only values that keep every note on the piano | live-restart |
| melodyOctaves ("Melody") | from fit my range | -2..+2 octaves, same limit | live-restart |

## Trace (`trace-settings`)

Changing any key/guide setting also resets the trace (the chart is only
meaningful for one configuration).

| Setting | Default | Values | Behavior |
|---------|---------|--------|----------|
| root / octave | D#3 | root pitch stepper (shared C2-B5) | redraw + trace reset |
| scaleType | major | six scales | redraw + trace reset |
| guideIntervalMs | 1000 | shared time ladder from 0.1s | redraw + trace reset |
| guideSound | piano | piano / beep | immediate (next guide tone) |
| patternText | empty | degree string | redraw |
| playGuidesOnReset | false | toggle | immediate |
| pauseOnSilence | true | toggle | immediate + trace reset |
| rangeLowMidi / rangeHighMidi | Bb2 / Ab4 for the default key | semitone note steppers, C1..B7; endpoints cannot cross | redraw (sets the absolute vertical frame; sung notes outside it remain recorded but off-screen) |
| rangeFollowsKey | true | toggle | redraw (on recomputes the bounds from the selected key/scale; stepping either bound turns it off) |
| windowMs | 20000 | 2, 5, 10, 15, 20, 30, 45, 60, 90, 120 seconds | redraw |
| fixedWindow | false | toggle | redraw (selected rolling width; off = content-sized scroll width; never grows with clock) |

## Scales (`scales-settings`)

All settings except `keyNames` are `live-restart`, and Play always plays
the settings. Reset returns every setting below to its default.

| Setting | Default | Behavior |
|---------|---------|----------|
| root + octave | C4 (root pitch stepper, shared C2-B5) | live-restart |
| scaleType | major (12 buttons incl. microtonal quarter_tone/rast/bayati/sikah/slendro/just_major; a stored `SCALE_PATTERNS` key without a button still plays) | live-restart |
| direction | ascending | live-restart |
| noteLengthMs | 300 (shared note-length list) | live-restart |
| gapMs | 0 (shared gap list; negative = overlap ratio) | live-restart |
| repeatCount | 1 (Infinity = forever) | live-restart |
| repeatGapMs | 1000 | live-restart |
| risingSemitones | 0 (off / 1 half / 2 whole; forces forever when > 0) | live-restart |
| shiftingSteps | 0 (forces forever when > 0; excludes rising) | live-restart |
| chopHead | 0 (excludes rising/shifting/exercise/movement/ladder; each pass drops the leading note) | live-restart |
| ladder | off (on / reverse; excludes chop head/shifting/exercise/movement; overlapping rungs shifting one degree per rung; reverse leads each rung with the new note; terminal ends play out by clipping, turnarounds reflect, forever-no-gap up+down reflects at the loop seam) | live-restart |
| ladderSize | 3 (2-8 notes per rung, clamped to the section) | live-restart |
| ladderGapMs | 500 (shared time ladder 0-10s; pause between rungs, 0 plays straight through) | live-restart |
| movementStyle | normal (the Move row's figures and the Leaps row's 3rd-7th up/down share this one setting) | live-restart |
| sectionLength | 1o (1o+3 / 1o+5 / 2o) | live-restart |
| exercise | none | live-restart |
| keyNames | off (Note Names row: off shows degrees only on the keys; on adds each key's pitch name and the C keys' octave. Owner, 2026-11-03: letters on the keys are never the default) | display only: redraws the board, never restarts playback |

The key holds exactly these settings. Presets have their own key
(`scales-presets-v1`) and store every setting, forever repeats included;
applying a preset or history row leaves `keyNames` as it is, since it is a
display preference rather than part of the scale.

## Intervals (`intervals-settings`)

The play loop reads key, scale, and note length when it generates each pattern.
That snapshot owns playback and the Sing panel until the next generated pattern;
Repeat retains it. Stop and Next invalidate the old playback loop immediately.

| Setting | Default | Behavior |
|---------|---------|----------|
| exerciseType | A | next-round |
| selectedLevel | a1 | next-round |
| root + octave | C4 (root pitch stepper, shared C2-B5) | next-round |
| scale | major | next-round |
| lengthMs | 600 (shared note-length list) | next-round |
| gapMs | 2000 (shared gap list; gap between patterns) | next-round |
| expandRange | false | next-round |
| reverse | false | next-round |
| repeat | false | immediate (keeps or rolls the pattern) |
| speakNumbers | true | immediate |
| playNotes | true | immediate |
| showNoteNames | true | immediate |

## Pitch Meter (`pitch-meter-settings`)

Nothing here restarts listening or clears the take; a running exercise
keeps the notes it started with.

| Setting | Default | Values | Behavior |
|---------|---------|--------|----------|
| bottomMidi / topMidi | C3 / C5 | semitone steppers, C2..E5, Bottom below Top; Fit to singing sets both from held notes (+/- a semitone) | redraw (rails and frame) |
| windowMs | 20000 | Width slider over the shared window presets, 2-120 seconds | redraw |
| timePassesInSilence | false | toggle | immediate, from that moment on (off: the clock runs 0.4s into each pause then stops; on: it runs through pauses; silence already counted stays) |
| showScaleFinder | true | toggle | immediate (shows/hides the finder card) |
| rootNote + octave | C4 | root pitch stepper (shared C2-B5) | immediate (chart spelling and key rails, finder colors before it has a candidate, exercise notes) |
| scaleType | major | major, minor, h minor, m minor, dorian, phrygian, lydian, mixolydian, pentatonic, minor pent, blues, chromatic | immediate (as root) |
| mode | call-response | call-response / play-along segment row; a stored retired `free` loads as call-response | next exercise |
| responseTime | 2s | shared time ladder from 0.5s (stored in seconds) | next note (a running exercise picks it up) |
| instrument | voice | voice / violin / bass segment row | immediate (sets the octave: voice 4, violin 4, bass 2) |

The scale finder's Use button sets rootNote and scaleType (octave kept).

## Ears (`ears-settings`, lifetime stats in `ears-stats`)

| Setting | Default | Behavior |
|---------|---------|----------|
| mode | identify | next-round |
| direction | ascending | next-round |
| enabledIntervals | all 12 | next-round |
| adaptiveMode | true | next-round |
| drivingMode | false | immediate (TTS feedback) |
| autoAdvance | false | immediate |
| rootRangeMid | 60 (C4, range-center stepper C2-C5) | next-round; both notes fit the displayed two-octave range, shifted inside D2-D5 for Sing/Both |

Drone test: note stepper (C3-C5) applies on Start.

## Music player (`PLAYER_SETTINGS`, lyrics view in `PLAYER_LYRICS_VIEW`)

All player settings are `immediate`: they apply to the next request,
playback update, or lyric render without replaying anything.

| Setting | Default | Values | Behavior |
|---------|---------|--------|----------|
| aiProvider | claude | claude / openai segment row | immediate (next request; shows that provider's model row and key panel) |
| claudeModel | claude-fable-5 | claude-fable-5, claude-opus-4-8, claude-sonnet-5, claude-haiku-4-5 | immediate (next request); retired ids alias forward on load (sonnet-4-6 to sonnet-5, opus-4-5 to opus-4-8) |
| llmMigration | fable-5-target | internal marker, not a control | one-time owner-directed switch: installs without the marker move to Claude Fable 5 on load, then every later provider/model choice is untouched |
| openaiModel | gpt-5.5 | gpt-5.5, gpt-5.4, gpt-4.1 | immediate (next request); retired ids alias forward on load (gpt-5.2 to gpt-5.4) |
| readClaudeResponse | false | toggle | immediate (TTS reads AI responses) |
| lyricsOnNowPlaying | true | toggle | immediate (relay timed lyrics on the first line and the selected identity/report value on the second) |
| showSongNotes | false | Notes toggle in the playlist card's favorites &amp; view row | immediate (CSS class flip shows/hides every song's note on its own row line, no re-render) |
| playlistTimedOnly | false | Timed only toggle in the playlist card's favorites &amp; view row | immediate (hides rows without timed lyrics; Previous/Next step through the shown rows) |
| playlistFavoritesOnly | false | Favorites only toggle in the playlist card | immediate (hides unstarred rows and re-applies on every star change; Previous/Next step through the shown rows) |
| shufflePlayback | false | Shuffle button in the sticky playback bar and Big Lyrics | immediate (resets the non-repeating shuffle deck; Previous/Next and track end pick randomly across shown songs without altering list order) |
| songDisplayMode | identity | identity / report | immediate (switches the second display line; Song Report is available whenever a song is selected and requests one when none is saved) |
| songReportIntervalSeconds | 8 | 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30 seconds | immediate (spaces untimed notes and wrapped note segments; lyric-anchored notes keep their absolute sung moments; audio never restarts) |

The per-query Model pills under the request box set the same settings
(provider + that provider's model) in one tap; the settings panel
pickers and the query pills always mirror each other.

The playlist filter box and the Known Songs search box are live view
filters, not settings: they are never persisted and reset to "show all"
on reload. The Known Songs **Order** (Recent / Most played) is the same kind
of live view: it starts at Recent on every load. Both use the one matcher in `player-songs.js`
(`songMatchesQuery`: punctuation/apostrophe and diacritic differences are
normalized, then every query word must appear in the visible name, artist,
year, or album). Hidden notes, search terms, and raw YouTube metadata do not
match. The playlist views (filter text, Timed only, Favorites only) only hide
rows - the playlist array and its order are untouched - but Previous/Next and
the advance at a song's end step through the shown rows only. An active view
always shows a status line ("Filtering for favorites only + "x" - 3 of 12
shown") with a Show all button that clears the text and both toggles. When
Timed only is active, that line also counts text-matching rows still waiting
for lyric resolution; the three views combine as AND constraints.

Lyrics overlay view preferences (`PLAYER_LYRICS_VIEW`), all `immediate`
(re-render of the open overlay):

| Setting | Default | Values |
|---------|---------|--------|
| fontScale | 1 | 0.72..1.9 in 0.12 steps (Size stepper, shown as a percentage) |
| widthMode | wide | wide (96% of the screen) / focus (74%) |
| align | center | center / left |
| spacing | roomy | roomy / tight |
| backdrop | dim | dim (solid near-black green) / blackout (pure black); both opaque |

API keys are plain strings via `api-keys-store.js` (`API_CLAUDE`,
`API_OPENAI`). The working playlist + current index persist in
`PLAYER_PLAYLIST` as Songs + membership (never lyric runtime); favorites
in `PLAYER_FAVORITES`, with unstar tombstones (`videoId -> timestamp`) in
`PLAYER_FAVORITES_TOMBSTONES` so cross-device sync propagates explicit
unstars without resurrecting deleted stars. Optional encrypted sync settings
(`{ syncKey, autoSync, lastSyncedAt, lastEtag }`) live in `PLAYER_SYNC`. On
load, the Lyrics page requests `navigator.storage.persist()` when available
and displays the storage status in Settings. Per-song lyric state lives in the
`voice-wei-music` IndexedDB (`lyricStates`, keyed by videoId), alongside
the unbounded history (see "The Song primitive" and "Music player
durable history" in [architecture.md](architecture.md)). Optional field
`lyricOffsetSeconds` on a `lyricStates` record is the permanent lyric
timing nudge for that video (absent = 0). **Lyrics too fast** subtracts
0.5 seconds per tap; **Lyrics too slow** adds 0.5 seconds per tap.
Generated reports live in the same database's `songReports` store, keyed by
`videoId`; each record holds the prompt, model/provider, full report, and
display lines. **Request Song Report** replaces that song's saved report and
activates Report mode when the save completes. It is an explicit action, not a
background request. Report playback starts at line one immediately on return
and at the beginning of every later replay. Each played video's plays and
seconds heard live in the `songListening` store, keyed by `videoId`; they
are records, not settings, and no control changes them.

## Books (`ebookSettings`, API keys, cached voices, library and sample library in IndexedDB)

Books persists Gemini TTS preferences (`voice-wei:ebook-settings`), cached
Google Voice Library / Voice Design voices (`voice-wei:ebook-voices`), and API
keys (`voice-wei:api-key:gemini` for narration plus `openai` for AI Research)
in browser localStorage.
Large book data is stored in IndexedDB (`voice-wei-books` v8) with original upload
files (`bookFiles`), generated chapter MP3s (`spanAudio`), and saved 15s voice
samples (`voiceSampleAudio`) separated into write-once stores so frequent
read/listen progress, decoded-duration saves, and sample metadata reads write/read
only lightweight Blob-free metadata (`books`, `units`, `audioSpans`, `voiceSamples`).
Upgrading from v7 to v8 adds the sample library stores non-destructively without
removing saved books or chapter audio. Author-native unit records (`chapter`,
`section`, `page`, `article`, or single unsubdivided `book`, including sanitized
EPUB/HTML reader markup and subheading / `Page N` markers), coalesced local history
events (capped at 2,000 rows), and complete AI Research records persist in the same
database. EPUB imports use the official `nav`/NCX table of contents including
`#fragment` anchors; PDF imports use outline entries (`Front matter` + chapters
with `Page N` markers) or `Page 1..N` pages; HTML splits on `<h1>`/`<h2>` headings
(or stays one `article`); TXT splits only on genuine author headings (`CHAPTER`,
Markdown `#`, sequential Roman numerals), keeping unheaded text as one `Full book`
unit. The visible Log panel is page-session state and is cleared on reload. Books
requests persistent browser storage automatically where supported and shows an
inline warning when retention stays best-effort or browser storage nears quota.

| Setting | Default | Values | Behavior |
|---------|---------|--------|----------|
| provider | gemini | gemini | always `gemini`; any legacy non-Gemini saved configs migrate cleanly to `gemini` on load |
| model | gemini-3.8-flash-tts | `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts` | immediate for the next 15s sample or generation batch; UI displays current Gemini reference pricing |
| voice | Kore | 30 studio Gemini voices filtered by UI Sex (`Male`/`Female`) plus Google Voice Library (`GET /v1beta/voices`) and Gemini Voice Design (`POST /v1beta/voices`) voices | immediate for the next sample or conversion request |
| accent | default | default, American English, British English, Scottish English, Irish English, Welsh English, Australian English, New Zealand English, Canadian English, Indian English, Singaporean English, New York English, Southern US English, French-accented English, German-accented English, South African English | composed into Gemini `speech_metadata.style` (`POST /v1beta/interactions`) and paired with its BCP-47 `language_code` when loading Google library voices or designing custom voices |
| style | audiobook | audiobook narrator, neutral, dramatic suspense, warm storyteller, documentary, calm bedtime, whisper | composed into Gemini `speech_metadata.style` |
| instructions | empty | text | appended to accent/style instructions in `speech_metadata.style` (Gemini 3.8 exposes no numeric speaking-rate parameter) |
| speakAiAnswers | false | true / false | evaluated when each AI Research response returns (not snapshotted at send time); when enabled, the answer is read through browser-native speech synthesis; the answer's local Play/Stop button remains available either way |

Displayed reference pricing (and browser format path):

- `gemini-3.8-flash-tts`: ~$0.81/hr ($0.50/1M text input + $9/1M audio tokens,
  free tier in AI Studio); returns WAV, converted in-browser to MP3 via `lamejs`.
- `gemini-3.8-flash-lite-tts`: ~$0.54/hr ($0.50/1M input + $6/1M audio tokens);
  WAV converted in-browser to MP3.

The **Gemini voice setup** disclosure (reachable from Bookshelf `Voice`,
Settings `Voice & accents`, the Listen bar `Voice`, and Contents `Voice`) walks
through **1. Sex** -> **2. Accent** -> **3. Voice** (**Load Google library** and
collapsed **Design custom Gemini voice**) -> **4. Style & Model** -> **5. Sample
(~15s)** over either the open book's ~15-second excerpt (default when a book is
open) or the fixed ~15s passage: "It was a dark and stormy night. The
datacenter sat quietly on the wet plains of Torrenthia, its glass towers humming
through the rain while someone with a brass lantern climbed the narrow iron
stairwell beneath the turbine hall." Every generated sample is stored persistently
in the always-accessible **Sample library** (`#voiceSampleLibraryDetails`) with
**Play**/**Pause**, **Use this voice** (restoring all saved settings into active
narration state), **MP3**, and **Delete**. Changing narration settings on a book
with already-generated audio raises the inline mismatch banner with
**Regenerate 15 min** / **Regenerate chapter** / **Regenerate all generated**
(plus per-unit **Regen** buttons in Contents).

Actions: import creates a saved book plus author-native `BookUnit` records with
zero pre-cut audio chunks. Each row in the **Contents** table of contents opens
that unit in **Read** (updating the reading bookmark) and offers **Play** /
**Generate** / **Finish** on the right without moving the reader. Batch
actions (**+15 min**, **+1 hour**, **Whole book**, and **Keep 1h ahead**)
extend contiguously from the active generation frontier using engine-native
`AudioSpan` budgets (e.g. small ~320–440 char spans for Kokoro, ~1.4k–4.2k char
spans for Gemini) so different engines mix cleanly without gaps, overlaps, or
any manual rebuild step. Seeking into an ungenerated timeline region snaps back
to the nearest sentence start and synthesizes immediately ahead of background
work (`priority: true`). Each span persists and updates calibrated speaking
rate as its MP3 duration decodes; **Cancel** in the live generation bar
preserves completed work. User-facing chunk dots and **Rebuild audio plan** are
removed.

**Ask AI** pauses playback and opens the **Research** view with the typed
question box focused (no spoken input). The view discloses the complete
Responses API request body with only the separately disclosed multi-paragraph
context window (`extractResearchWindow`, up to 6,000 chars around the active
reading/listening position) replaced by a size-labeled placeholder. Requests use
`gpt-5.6` (GPT-5.6 Sol), reasoning `high`, `web_search` with high context,
required tool use, text + image search, up to six image results, and a
12,000-token budget. Incomplete provider responses report as failures. Answers
render clickable citations, source links, and public-HTTPS images, persist per
book in IndexedDB under **Saved research**, and support 7-button
sentence/paragraph/page navigation plus local browser speech playback.

**Read** displays one unit at a time with `Prev` / `Next` controls (or
`Full book` on single-unit books), whole-book search (listing matching units as
clickable chips), **Latest read** and **Playing** explicit jumps,
**Fullscreen**, and a bottom unit audio button. Plain-text/PDF/web units
render `<p>` paragraphs with tap-to-bookmark and live read-along highlighting.
The reader never automatically scrolls the whole browser window during playback,
and reading/listening positions persist independently. **Manage** owns
**Original file**, **Current chapter audio**, and **Full generated audio**
downloads (merged seamlessly across spans), **Move to archive** / **Restore to
main list**, **Delete all audio** (preserves original/research), two-click
**Delete book** (removes all 7 stores for that book), listening/reading
history, and the session log.

Listening speed and volume belong to the shared media player (architecture.md),
not to `ebookSettings`. They are remembered in this browser under the player's
own keys, `media-player:speed:audio` and `media-player:volume`.

| Player setting | Default | Values | Behavior |
|----------------|---------|--------|----------|
| playback speed | 1x | 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3 | immediate; - and + or `[` and `]`; changes playback only, unlike the narration `speed` above, which is baked into generated MP3s |
| volume | the site level, `AudioVolume.MEDIA_GAIN` (50%) | 0..100%, 5% steps by key | immediate; until the listener changes it Books plays at the site level, and unmuting from 0 returns there |
| repeat | off | on, off | R or the repeat button; the active unit replays from its start when its timeline ends instead of advancing to the next unit; not remembered, so each visit starts with it off |

The listening position stays Books' own (per book, in IndexedDB), so the
player's remembered positions are off on this page.

## Pitch test panel (shared component)

Per page key (`phrases-test-panel`, `scales-sing-panel`,
`intervals-sing-panel`; the Staff page's `staff-sing` panel is retired).

| Option | Default | Behavior |
|--------|---------|----------|
| showTargets | true | redraw |
| pauseOnSilence | true | immediate + trace reset |
| fixedWindow | false | redraw (20s scroll width; off = content-sized; width never grows with clock) |
| expandRange | false | redraw |

The panel NEVER auto-plays: the test exists for the user to sing, so
opening or restarting it only resets the trace and starts listening.
"Play Guide" is an explicit button (top action row, next to Restart)
that plays the enabled targets in the current key. The action row sits
at the very top of the panel, above the titles.

## Games (`voice-wei:games-find`, games.html)

The Find boards have no settings. Each puzzle's eight letters persist
per device, and so does which puzzle is open.

| Option | Default | Behavior |
|--------|---------|----------|
| puzzle (1-11) | 1 | the number row switches boards; reload reopens that puzzle |
| boards (11 columns of 8 cells, one a-z or empty) | empty | recompute every row and the total of the open puzzle immediately; each puzzle keeps its own letters |

The left cells edit the open puzzle's eight letters. Clear letters
empties that puzzle and saves the empty column. A save from before the
number row, which stored only `letters`, loads as puzzle 1. The
category lists are not a setting and are never shown.

## Wording (`voice-wei:coolness-lab`, wording.html)

| Option | Default | Behavior |
|--------|---------|----------|
| formula (dropdown) | balanced | applies that formula's weights to all sliders + re-rank (persona formulas also swap the anchor vocabulary) |
| weights (7 sliders, 0-3, step 0.5, notched at whole numbers) | from `coolness-config.json` | recompute totals, tier order, and ranks immediately; switches formula to Custom |
| words (typed words) | empty | each scored word joins the leaderboard (tier "yours") until Clear my words; a hyphen marks a compound joint (`vibe-code`) |
| combine set A / set B (text) | empty | Combine + score joins every cross pair compound-first (plus light seam/clip trims and -ing forms); existing English words are dropped so only NEW words are rated |
| combine expand (0-50) | 20 | related words added per set via keyless Datamuse before combining |
| best per pair | on | one best variant represents each A+B pair (others fold into a count); off shows every variant |

Reset weights restores the config defaults (the Balanced formula).
Sliders re-weight the stored per-metric values client-side; the metric
values themselves only change when `coolness-config.json` changes and
the report is regenerated (see "Word lab" in [tools.md](tools.md)).
Config-only model knobs (no UI): `legalityFloor` (0.4, the gate's
minimum), `sonorityExceptions` (s+stop onsets, coronal coda appendix),
and `sampleTiers` (the ranked leaderboard words the tier-order
calibration measures).
