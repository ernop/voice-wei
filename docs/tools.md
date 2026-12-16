# Tool Reference

What each tab does and how to use it. Setting-change behavior for every
control is defined in [parameters.md](parameters.md). What each Scales
option plays is in [scales-patterns.md](scales-patterns.md).

## Scales

Scale trainer with realistic piano (Salamander samples), driven by its
option buttons: each one both shows and sets its setting, so the buttons,
keyboard, readout, and history always say what plays. No page takes
spoken input (removed 2026-10-27); on Scales the microphone serves only
the Sing test.

The transport row is Play (primary, stretches wide), then Stop. **Play
always plays the settings.** Clicked settings persist per tab and restart
playback live when something is playing. **Reset** restores every practice
setting.

Features: direction / repeat / rising / shifting / chop head / ladder
(overlapping rungs with rung-size and rung-gap steppers, plus a reverse
variant that leads each rung with the new note) / movement figures (the
Move row) and leaps (the Leaps row, which shares Move's one setting) /
exercises / section width controls; note length and gap steppers (gap goes
negative for overlap); the keyboard (below); presets; history (each row
stores the settings it played, so replaying it plays the same notes and
puts them back on the buttons); hardware media keys (play/pause, with an
honest playing/paused state so a car's single toggle starts and stops);
**Sing** is a bottom-dock toggle that opens the pitch-trace sheet seeded
with the current scale.

### Keyboard and readout

`piano-keyboard.js` draws the board; its model decides every musical fact
and the page only says which notes a pass plays.

- **Span plus context**: the labeled board covers exactly what the
  pattern plays (a two-octave section, a ladder's climb, a movement
  style's extra notes) plus three scale notes beyond each end - the same
  three Trace draws - so the notes just below and above stay in view. It
  starts and ends on a white key.
- **A piano's proportions at any width**: the board fills the page width,
  but white keys stay about 48px wide wherever there is room; a wider
  screen shows more plain piano on both sides (no degrees, only C keys
  named, stopping at A0 and C8) instead of stretching the keys. A phone
  shows just the labeled board, with keys as wide as that allows.
  Resizing refits it.
- **Marking**: scale notes are green, the tonic deeper; keys outside the
  played span are muted so the span reads first, and a green bar above the
  keys marks it. Each scale note carries its degree (context degrees count
  in the scale: 5 6 7 below a major scale, 2 3 4 above).
- **Pitch names are opt-in**: by default no key carries a letter (owner,
  2026-11-03); the readout above the board still names what sounds. The
  Note Names row turns them on: each scale note shows its name and C keys
  carry the octave so the board reads as a place. It is a display
  preference, so it never restarts a running scale.
- **Spelling follows the key** (with Note Names on): notes outside the
  scale use its accidentals (C# in C major, Gb in Eb major); an off-scale
  black key shows its name only while it sounds. A scale with no letter pattern (chromatic, the
  maqams, slendro) spells with its root's accidentals, so Bb chromatic
  reads Bb B C Db and its root matches the Key stepper.
- **Every pitch where it is**: whole notes are keys; microtonal degrees
  (rast's neutral third, quarter tones, just intonation) are markers between
  their keys, with bare ticks when they sit too close to label.
- **Exact highlight**: a sounding note lights its own key or marker, never
  a neighbor or the same letter in another octave. Tapping a key plays it.
- **Narrow boards** (two octaves on a phone) drop black keys' pitch names
  and keep their degrees; the readout names whatever sounds.
- **Readout**: the one-line status above the board. At rest it names what
  Play plays in the option buttons' own words ("C4 major · up · 2
  octaves"); while playing, the sounding notes show large with their
  degrees ("3 E4"). A piano load failure shows there in red. The line is
  always as tall as those large notes and the status sits on their
  baseline, so notes coming and going never move the status text or the
  board. Every playback path delays highlights to the audible onset, including
  movements, chords and exercises; an overlap setting does not end the last
  note's highlight early.
- **What the board shows**: at rest, the first pass of the settings; while
  a scale runs, each pass as it starts (rising and shifting move it).

## Intervals

Level-based interval drills, button-first. Two exercise types:

- **Type A - degree sequences**: absolute scale degrees to visit
  ("1-x-8 up", "8-x-1 down", random ascending paths).
- **Type B - movement clusters**: relative jumps from the previous note
  ("+k, -j").

Pick a level, press Go: the loop shows the degrees (and optionally note
names), optionally speaks the numbers, plays the notes, then generates the
next pattern after the gap. Repeat holds the current pattern; Next advances
immediately; Stop is immediate. Media keys map to Go / Stop / Next.

**Sing** is a bottom-dock toggle that opens the shared pitch-trace sheet
seeded with the current pattern
(targets at the pattern's note timing, rails around its range with the
pattern notes highlighted). Turn Repeat on to hold one pattern while
drilling it; takes are scored and recorded like Phrases and Scales.

Degree sequences begin at the exact selected Key octave. Movement-cluster
numbers name degrees in that key, even when the starting note moves; the
relative jumps remain in the pattern description. Octave degree buttons use
the selected scale's size (6 for pentatonic, 13 for chromatic). A generated
pattern retains its key and note length for playback, rails and singing;
next-round settings cannot relabel an existing pattern. Stop/Next cancel the
old loop before another one plays.

## Phrases

Melodic phrase memory and reproduction practice. Generates scale-degree
phrases with selectable note-picking algorithms, shows the full degree
sequence, and replays it until the shape is internalized.

**Defaults**: D#3, major, arch algorithm, 5-8 note phrases, 0.3s notes, no
gap, play tones, return to degree 1.

- **Play** plays the current phrase (creating one if needed), **Repeat**
  loops it, **Next** generates a new one, **Stop** stops everything.
- **Series** input loads a typed degree series as the current phrase -
  the manual twin of Next, for exact material like a song voice line.
  Tokens are degree digits with optional marks, the same octave grammar
  as the Trace pattern input: `v`/`d`/`↓` per octave lower, `^`/`u`/`↑`
  per octave higher (stackable), 9+ keeps climbing, plus `#`/`b` for
  the chromatic note above/below that degree (`5v 1 1 7bv 7v 2# 2`).
  Separators are spaces, commas, or `|` barlines. Bad tokens list under
  the input and nothing changes until the whole series parses. A loaded
  series joins Phrase History, so several voice lines can be re-played
  from there.
- **Reflect** flips the current phrase around the octave (up-from-1
  becomes down-from-8). A view/playback transform, not a regeneration.
- **Style + Lesson** selects the generator family: **free** keeps the older
  motion algorithms, **staff read** drills beginner staff-reading shapes,
  **sight sing** drills progressive scale-degree sets, and **barbershop**
  drills chord-tone functions. **Genre** adds broader melodic studies such
  as folk/hymn, pop hook, theatre, jazz, gospel, classical, fingerpicked
  folk, Beatles-style compact hooks, Simon/Garfunkel-style folk contours,
  modal folk, calypso, norteño, cantopop, klezmer, and modal/minor color.
  The named song-adjacent lessons use abstract contour/arpeggio tendencies,
  not copied melodies.
- Choosing a style or lesson applies its preset defaults and marks the
  affected controls as lesson-owned. Clicking one of those marked controls
  unlocks just that control and keeps the new combination; choosing a style
  or lesson again reapplies the preset. Fill modes stay independent and are
  never turned on by a style.
- **Per-note on/off markers** under the degrees isolate phrase sections by
  click or drag without losing the phrase.
- **Breakdown** starts from first/last plus one random interior note, then
  adds one note from the largest remaining gap between automatic replays.
  Turn **auto-advance** off to repeat the current subset until **add note**
  advances to the next subset.
- **Accidental rate** optionally chooses conventional chromatic passing
  tones instead of normal scale-degree targets at a low controlled rate.
- **Fill modes** add invisible tone-only notes during playback: **full
  fill** walks the scale between displayed notes, and **1358 fill** adds
  only root/third/fifth/octave path notes when they lie between them.
- **Alto gaps** is a phrase style centered on 3/4 and 7/8 movement,
  including direct and neighbor approaches around those pairs.
- **Output modes**: display only, say numbers, play tones, say + tones,
  sing numbers (speech pitch shaped toward each note), none.
- **Test** is a fixed bottom-dock toggle (not in the transport row). It
  opens the pitch-trace sheet for the current phrase (see "Pitch test
  panel" below). Playback still works while it listens: Play, Next, and
  single-note taps all sound during a take; a new phrase restarts the
  take. (The mic hears the speakers, so played piano appears in the
  trace.)
- **Range Low / Range High** steppers move the endpoints of the degree
  palette phrases are built from, one degree per step. Default 1..8 (the
  octave); low descends below unison (down to the 1 an octave below,
  labeled "6↓" style), high climbs to two octaves ("2↑" style) or drops
  below 8 to shrink the palette (7 = degrees 1-7 only).
- Hardware media keys: play/pause replay the phrase, next/seek generate
  the next one. (Chrome only routes media keys to pages with real media,
  so the page keeps a silent audio element active after the first tap.)

Setting behaviors (the key design): root/scale changes **reproject** the
current degree sequence into the new context; algorithm, min/max length,
start, and range endpoints apply to the **next** generated phrase;
return-to-1 regenerates; playback settings replay; show-names redraws.

Algorithm choices separate musical behavior from range: **arch** is the
default rise/fall contour with a midpoint climax, **balanced** is the original
clustered random walk, **random** samples freely, **stepwise** emphasizes
conjunct motion, **leapy** emphasizes disjunct motion with contrary-step
compensation, and **motif** repeats and varies a short contour cell.

Random starts use the whole selected range, including ranges wholly below
or above the home octave. Fixed-shape lessons transpose their contour into
the range, compressing degree distances when the range is narrower, and omit
adjacent duplicates. Start-at-1 and return-to-1 remain explicit tonic anchors.
Alto-gap studies use the same range projection and cannot stall on a narrow
range. A key or timing change releases the old sound before the next note;
fill playback projects its remaining offsets into the current key too.

## Staff

Continuous grand-staff sight singing: one long generated line rendered on
a treble+bass system. Unlike Phrases (one phrase at a time, sung from
memory), Staff produces an ongoing metered stream to be READ.

The staff is always a grand staff with a fixed left header (brace, clefs,
key signature, 4/4 meter). Notes split at middle C - below C4 on the bass
staff, C4 and up on the treble - so a pitch is never drawn twice. The two
staves are placed so diatonic spacing is continuous through the gap:
middle C has one shared position, and the sung trace crosses between
staves without a jump.

Two modes:

- **page**: the whole sheet is drawn on a still staff (horizontal scroll
  to browse); read and sing at your own pace. With Listen on, a live dot
  at the left edge shows the pitch currently being sung - in the pitch
  band when it is up, on the staff's own grid when the band is hidden.
- **scroll**: the staff moves right-to-left past a fixed red **now-line**;
  sing each note as it reaches the line. The sequence keeps generating
  ahead of the now-line, so a run continues until Stop. With **hear
  tones** on, each note also sounds on the piano as it crosses: notes
  are handed to the audio layer slightly early with an exact scheduled
  onset (compensating the reported device latency), so the AUDIBLE
  attack lands on the crossing rather than trailing it. If a device
  under-reports its latency (some Bluetooth), the **Audio Lead** stepper
  trims further: + sounds notes earlier, - later. Hiding
  the tab pauses the run (no animation frames = no honest clock), and a
  stalled clock never dumps missed notes as a burst - a passed note only
  sounds if it would still be ringing.

Under the staff sits the dedicated **pitch band**: the sung trace draws
there, on the same beat timeline but at its own taller pitch scale, with
a gray reference segment marking each sheet note's pitch and span - so
singing detail is readable without anything drawing over the notation.
Two controls sit directly under the band: **note guides** hides the
gray right-answer segments (sing blind, then toggle back on to
compare), and **sung line** chooses where your recorded blue line
draws - **band** (the pitch band's taller scale), **staff** (right on
the notation, against the noteheads it should match, clipped to the
staff area), or **off** (sing without watching yourself, then reveal
to review). Both persist; the page-mode live dot stays either way.
The band only exists while something is configured to draw in it
(guides on, or the sung line placed there); with guides off and the
sung line on the staff or off, the view ends at the staff and the page
gets the height back.
**reveal when done** holds guides and the sung line back until each
phrase's time is fully over, then shows them - sing blind, check
yourself during the rest (enabling it nudges the now-line to 50% so a
whole revealed phrase fits behind it; idle and loaded takes always
show in full). **hear 1** plays the key's root as a reminder anytime.
The band's frame is the working range (plus the sheet's notes) and stays
fixed for the run; out-of-range pitch is clipped, never rescales it.

**sing above** (stage row: off / 3rd / 4th / 5th / 6th / 8ve) turns the
staff into harmony practice (owner request, 2026-10-28). The sheet and
the piano keep the written melody; what moves is everything that marks
where YOU should sing: the gray note guides sit at the harmony pitch,
the pitch band's frame becomes the harmony line's span (its label reads
"sing 3rd above"), and hollow green ghost noteheads sit on the staff at
the harmony pitch beside each written note (ghost heads, not dashes -
on a staff a dash reads as a ledger line). The choices follow how
harmony is actually sung: **3rd** and **6th** stay in the key, so they
alternate major and minor as the scale gives them (parallel thirds are
the everyday close harmony; the sixth is the third below, an octave
up); **4th**, **5th**, and **8ve** are exact parallel intervals, as in
organum, even where that leaves the key (a 4th above 4 in major is the
flat 7). Counting scale steps only means "third" in a seven-note scale,
so pentatonic and chromatic use the major 3rd/6th. A chromatic passing
tone moves in parallel with its lower neighbor's harmony. **hear
harmony** (shown while sing above is on) also sounds the harmony note
on first passes; repeat passes never play it, so Repeat x2 is "hear it
modeled, then sing it alone". The choice persists, is saved with each
Past Run (loading the run restores it, so the guides match the take),
and appears in Copy Text with the harmony's spelled note names.

Generation reuses the Phrases engine: the same style/lesson families
(free, staff read, sight sing, barbershop, genre), algorithm modes,
start/return anchors, range endpoints, min/max phrase length, and
passing-note rate - applied continuously, phrase after phrase, with a
configurable rest span between phrases: a guaranteed beat count, plus an
optional **then to end of bar** fill that keeps resting to the next
barline so every phrase starts on a downbeat ("rest at least 2 beats,
then to the bar"). **Repeat** (x1..x4) plays each phrase that many
times: the phrase is written once, and on reaching the next phrase's
start the staff jumps back and replays it (rest included). While Repeat
is x2+, a **repeat pass** row under the stage toggles carries the repeat
passes' own note guides / hear tones / show numbers - the main toggles
govern the first pass - so the classic drill is tones+guides on the
first pass and a bare, silent repeat that is yours alone. Rests
render as standard glyphs
(whole/half/quarter/eighth) on the staff the melodic line last used, and
never cross a barline.

- **Notes** chips choose which duration values the generator may use
  (eighth, quarter, half, whole); quarters are weighted most likely. At
  least one value stays enabled.
- **Tempo** sets beats per minute - the rate notes pass the now-line and
  the scroll speed. **Spacing** sets pixels per beat (horizontal zoom),
  **Now** places the now-line across the staff, **Width** sets the
  staff's share of the page.
- While a run moves, the now-playing title (car Bluetooth display, lock
  screen, page header) is the current phrase's degree-number sequence,
  with the key on the second line. During each rest - and the lead-in -
  it flips ahead to the UPCOMING phrase's numbers, so they are readable
  as the phrase starts. Stop restores the page title.
- **Listen** starts the shared microphone pipeline (same detector, band,
  and glitch rules as Trace/Phrases); the live note/cents readout sits
  under the staff.
- **show numbers** draws each note's scale degree (1-8, with #/b and
  octave marks) in a row under the staff - training wheels for reading
  that scroll with the notes. Same shared token and label vocabulary as
  the Phrases degree row (`.degree-token` + PatternPracticeCore labels).
- Every real scroll run (a few beats or more) is saved on Stop as a
  **Past Run**: the generated sheet plus the sung trace. Load reopens it
  in page mode for review - the staff with your sung line in the pitch
  band beneath it - and Start re-runs the same sheet as a fresh take.
  Recent runs keep their traces; older ones keep just the sheet.
  (The former Sing bottom dock is retired: the sung line, guides, and
  Past Runs on the staff itself replaced it.)
- Practicing happens sideways on a phone, so vertical space is the
  scarce resource. In landscape-short viewports - and whenever
  fullscreen is active - the page enters a **compact layout**
  (`body.staff-compact`): the site header gives way and the sticky
  transport becomes a slim solid bar, so the staff gets the height.
  **full screen** (stage row) additionally removes the browser bars via
  the Fullscreen API - the only route to true fullscreen on mobile
  Firefox and Chrome, neither of which has a menu item for it. The
  button hides on browsers without element fullscreen (iOS Safari).
- **Copy Text** (by the readout) copies the complete state as plain
  text - every setting plus the generated sequence as degree.duration
  tokens with barlines and the spelled note names - ready to paste into
  a conversation with an agent.
- Hardware media keys: play/pause control the moving staff, next
  generates a new sequence.
- A **palette line** under the style/lesson chips names, live, the exact
  degrees the generator may draw from and its motion character (e.g.
  "1 2 3 4 5 6 7 8 - steps and small skips (range sets the span)"). It
  reads the same core resolution the generator uses
  (`PatternPracticeCore.lessonPalette`), so it cannot disagree with the
  music. Only the selected style's lesson row is shown.
- On Staff, the RANGE ENDPOINTS govern the span (owner rule, 2026-07-29:
  a visible Range control must not be silently overridden). Lessons
  contribute their CHARACTER, re-scoped to the range: contiguous drill
  palettes (staff steps, pentachord, do-re) become every degree in the
  range with the lesson's motion (steps stay steps), and gapped palettes
  (triads, landmarks, barbershop functions) keep exactly their pitch
  classes, tiled across every octave the range covers. Note that a pure
  step walk still LINGERS low by nature; free arch/balanced/leapy or
  chord lessons cover the range faster. (Phrases is unchanged: its
  lessons own their preset range through the lock system.)

Setting behaviors: root/scale **reproject** the current sheet; tempo and
hear-tones apply **live**; spacing/now/width **redraw**; the generation
shape settings (style, lesson, algorithm, anchors, range, lengths, note
values, rest span) apply from the next generated content - the next
press of Next, or the next stretch the scroll generates.

## Sheet

Read, hear and sing one lead sheet (`sheet.html`). A lead sheet is a
`.json` file in the shared lead-sheet format (produced by the
lyrics-overlay tools; [architecture](architecture.md), "The lead-sheet
document"). Open one with **open file**, by dropping it on the page, or
with **load example** (an original sixteen-bar song), or press **Open in
Sheet** in Lyrics Overlay's page on the same computer: the sheet arrives
in this page's tab directly. The open sheet and its key are remembered for
the next visit.

- **Levels.** **L1 chords + words** shows each lyric line with its chords
  above the syllable where each changes, and chord-only lines (bars
  between barlines) for the intro and instrumental stretches. L1 writes
  chords plain, as beginners play them: C7 as C, Am7 as Am, D/F# as D
  (the shared lead-sheet module's L1 rule); L2 and L3 keep them as
  written. **L2
  melody** shows the sung melody on a staff with chord names above and
  the words under their notes (a line after a word held over several
  notes). Several empty bars under one chord show as one bar with their
  count above it. **L3 piano** adds the piano part on a
  grand staff. A sheet that holds less than L3 disables the higher
  buttons and says so; so does a sheet whose rhythm cannot be written in
  notes (a length off the 32nd/triplet grid), naming the bar and beat.
- **Key and range.** **My low** / **My high** set the singer's comfortable
  range; **fit my range** (also applied when a sheet opens) picks the
  transposition. **Key** moves the whole song, piano included, by
  semitones; **Melody** moves only the sung line by octaves ("-1 oct" for a
  low voice singing a high melody), leaving the piano where it is. A low
  melody is written with an "8" under the treble clef (sung an octave
  lower than written).
- **Harmony.** On L2 and L3 a second part is drawn on its own staff under
  the melody, the words between the two, for practicing two-part
  singing. **Harmony** chooses **below** (the default), **above** or
  **off**. The part stays within an octave of the melody and inside My
  low / My high, and is written afresh for each key, octave and range.
  When no part fits, a line beside the buttons says why, with **Try
  above** (or below) and **Harmony off**.
- **Play.** Play sounds the piano: **melody** plays the sung line,
  **harmony** plays the harmony part, **piano** plays the chords (L1, L2)
  or the piano part (L3).
  **count-in** gives one bar of clicks first. **Speed** slows or speeds
  the written tempo. A red cursor and orange noteheads (yellow words on
  L1) follow what is sounding; **follow** scrolls to keep it in view.
  Click a bar (or a word on L1) to play from there. Stop goes back to the
  start; Pause stays. While the piano sounds load, Play reads
  **Starting**; Stop or another press cancels it. A change while playing
  is heard at once: held notes sound again in the new key or speed.
- **Following the recording.** A sheet made from a YouTube video (sent
  from Lyrics Overlay) shows **Play: piano / recording**. **recording**
  plays the video in a small player above the sheet, and the cursor and
  the sung line follow it bar by bar; Play, Pause, Stop and clicking a bar
  move the video, and its own controls move the sheet. The recording sets
  the key and speed, so the sheet shows the key as written and **Key**,
  **Speed**, **fit my range** and the play switches are off until
  **piano** is chosen again. A video YouTube will not play here (removed,
  private, or not allowed on other sites) or a player that does not load
  shows a notice with **Play the piano instead**, **Open it on YouTube**
  or **Try again**.
- **Listen.** With the microphone on, the readout shows the sung note,
  the melody note at the cursor, and how far off the singing is (cents
  within a semitone, whole semitones beyond, so a wrong octave reads
  "-12 st");
  while playing, the sung pitch draws as a blue line on the vocal staff.
- **Group singing and print.** **Size** draws the whole sheet larger for
  reading at a distance; **full screen** gives it the screen. **print**
  prints the sheet as shown (level and key) without any control.
- **Errors.** A file that is not JSON, or not a valid lead sheet, shows a
  red notice naming the problem (for a bad sheet, the first wrong field)
  with **Open a file** and **Load the example**; the sheet that was open
  stays open.

## Trace

Free singing inside a selected key while watching the pitch line. Separate
from Phrases so you can practice scale motion and intonation without
generating anything first.

Layout: the primary controls - Start/Stop, Reset, the key stepper, and
the scale-type row - are docked directly onto the top of the chart (one
visual unit, no gap), so the glance-and-tap set is always next to the
display. The live pitch/status readout docks onto the chart's bottom
edge. The Low/High note steppers and Follow key toggle sit with the
chart controls. Secondary options (guide interval, guide sound, and
rolling-window width) sit below that; the pattern input stays above.

- Start begins listening; Reset clears the trace (and optionally plays the
  typed pattern as guides - off by default).
- Key/octave/scale draw the scale-degree rails. Rail labels are the bare
  degree number, mirrored on the left AND right edges of the chart.
- With Follow key on, the Low/High frame follows the selected key and
  scale and includes six context rails in their own color (sky blue
  against the scale's green): the 3 scale notes just below the root and
  the 3 just above the octave.
- Low and High are absolute note bounds. Stepping either one turns
  Follow key off, allowing the whole chart to zoom into even a
  two-semitone span. The bounds never react to singing; out-of-range
  voice remains recorded but is drawn off-screen. Turning Follow key
  back on restores the key-relative frame.
- Type degree patterns like `1 2 3 5 3 1` to draw blue target bands; the
  guide interval stepper sets their horizontal spacing. Octave suffixes
  reach outside the home octave: `5d` (or `5v`/`5↓`) is the 5 an octave
  below the root, `2u` (or `2↑`) the 2 an octave above, stackable as
  `5dd`; numbers past the octave keep climbing (`9` = the 2 above).
  Targets outside the selected vertical frame stay off-screen.
- Guide sound: piano (default) or sine beep. Both sustain for the drawn
  target's duration (82% of Guide interval); Reset, Stop, and guide-setting
  changes cancel queued notes and release the sounding voice.
- Pause on silence (default on): the clock only advances while you sing.
- Window width steps through 2, 5, 10, 15, 20, 30, 45, 60, 90, and 120
  seconds; the window toggle enables that scrolling viewport (default is a
  content-sized scrolling viewport). The width never grows with the
  clock, which used to squeeze the chart every frame.
- Guide bands are bare outlines of the hit zone; they do not recolor
  from scoring (Trace has no scoring). Filtering is voice-physics only, never
  exercise-based: detections outside the singable band (D2-D5:
  barbershop bass low up to a step above the default scale's top) read as silence,
  and a large instant jump must sustain for a few frames to count as
  voice (brief detector scrapes never reach the chart; real leaps are
  recorded whole).

## Pitch

See which notes you are singing (owner, 2026-11-10): open the page, press
Listen, sing. Listening plays nothing and scores nothing; it only draws.
Scored exercises with the piano sit below as a secondary card.

- **Listen / Stop**: the large green button starts the microphone at once
  (it never waits for the piano to load) and turns amber while listening.
- **Reset**: clears the chart, the scale finder, the readout, and any
  exercise results (abandoning a running exercise unscored); keeps
  listening if it was.
- **Chart**: one rail per semitone between Bottom and Top, labeled with
  note names (spelled for the selected key) on both edges. The key's notes
  are solid, the others faint, the key's root in sky blue. When labels
  would collide (a phone, a wide range) they thin out: root first, then
  the fifth, the third, the other key notes, then out-of-key notes.
- **Time passes in silence** (off by default): off, the chart stops
  moving while you are silent, after leaving a short visible gap (0.4s)
  so separate phrases stay apart; on, the chart keeps scrolling through
  pauses like a clock. Switching mid-pause never makes the chart jump.
- **Bottom / Top**: semitone steppers for the chart's range (C2-E5,
  Bottom always below Top). **Fit to singing** sets them to
  the notes you have held, plus a semitone of room; it waits until
  there is something to fit.
- **Width**: a slider choosing how much time the chart shows, from 2 to
  120 seconds, every value notched and labeled.
- **Scale finder** (switch, on by default): a bar per pitch class shows
  how long you have held each one (the leading candidate's tonic in sky
  blue, notes outside it in amber), and a ranked list gives up to five
  keys that fit, with a likelihood and the sung notes outside each.
  It ranks once at least four held notes on three different pitch classes
  exist; it prefers common keys (major, then natural minor) when the
  notes fit several, and reports a tuning offset when you sing
  consistently sharp or flat. **Use** sets that key on the page. It
  reads held notes only, so slides and scrapes do not count.
- **Key**: root stepper and scale row (also the spelling and rails of
  the chart, and the exercises' key).
- **Exercises** (secondary card, piano required; buttons enable once it
  loads):
  - **Call & response**: piano plays each scale note, you match it during
    the response window ("Per note"), after the reference and its release
    have finished; every note gets scored (match %, cents off).
  - **Play along**: sing with the piano as it walks the scale, one note
    sustained for each "Per note" span. Each turn is scored against its
    own target, so singing the right pitches in the wrong order earns no credit.
  - An exercise starts a fresh take, widens the chart's range to cover
    its notes if needed (never narrows it), and turns the microphone off
    again at the end if it turned it on. Instrument presets (voice/violin
    /bass) set the octave. Preview scale plays the scale once. The
    results panel shows overall accuracy, average deviation, notes hit,
    the progress trend, weak spots, and a per-note breakdown. Average
    accuracy includes misses; one correct note out of eight cannot read 100%.

The old free-practice mode (sing, stop, get scored against the scale) is
gone: Listen covers watching, exercises cover scoring. A stored free mode
opens as call & response.

## Ears (within Intervals tab)

Ear training lives on the **Intervals** page under **Ear training** mode
(`intervals.html?mode=ear`). The old `ears.html` URL redirects there.

- **Identify**: hear an interval (ascending, descending, or harmonic),
  name it with the answer buttons.
- **Sing**: hear a reference note, sing the prompted interval; pitch
  detection confirms a continuous 1.5-second hold within 50 cents,
  independent of display frame rate. Only the reference is played; the
  answer is not played first. Scoring starts after that reference ends.
- **Both**: identify first, then sing it. The identification is the recorded
  result; the sing step is unrecorded practice (decided 2026-10-11).

Both notes fit the displayed two-octave range. Sing/Both move that range
inside the detector's D2-D5 band before choosing either endpoint. Identify
keeps pitch names hidden until the answer; feedback then spells the pair for
the interval and shows its actual playback order, including descending pairs.
The tritone has one answer button (enharmonic augmented fourth/diminished
fifth); its displayed spelling uses the augmented fourth. The vocabulary is
simple intervals through the octave; compound-interval questions are not a
separate mode. Questions are isolated intervals, without a tonal cadence.

Adaptive mode weights practice toward your weakest intervals. Presets
filter the interval set (perfect / 3rds+6ths / 2nds+7ths / weakest).
Driving mode speaks feedback. Lifetime per-interval stats persist. The
Drone Test plays a sustained reference tone and shows live cents while you
match it.

Skip (in Sing mode) counts an unanswered question as missed; after an
answer it only moves on. Hardware media keys: play/pause repeat the
current interval, next plays a new one.

A mode change applies to the next question; the current question retains its
mode for prompts, singing and statistics. Replay during the initial cue
replaces that audio without losing the question's answer phase.

What a settled question queues (auto-advance, Skip's move on, Both's sing
step) waits one at a time, and Next drops it: pressing Next always gives
exactly one new question, never a second one landing on it moments later.

## Music

Keyless music player: **type artist/song terms, get a playlist.**

- "The Beatles" - up to ten direct YouTube results, no API key
- "Miles Davis Kind of Blue" - direct artist/title search, no API key
- "That Beatles song with the submarine" - use **Ask AI** for interpretation

The normal Search button and Enter key send the words directly
to the same-origin PHP endpoint, which queries Piped/Invidious without a YouTube
API key. Its top ten video results become playlist rows; common
`Artist - Track` titles are split locally for lyric identity, with channel/title
used when that shape is absent. **Ask AI** is the explicit alternative for a
fuzzy or curated request: Claude or OpenAI interprets it into named songs before
the same keyless YouTube search runs. Ask AI and Song Reports need one provider
key stored in localStorage; invoking either action
without its selected provider's key opens the optional key entry overlay on
the spot (with a Close button to decline) alongside the persistent problem
banner. Settings cover keys, model selection, spoken responses, and the
car / lock-screen listening text.
The page records `Startup: Ready in ...` in its Log after controls, stored
settings, the local song library, and the restored playlist are usable. The
browser console carries the full named phase, navigation, resource, and
long-task tables when a slow load needs diagnosis.

The full-width **Find &amp; Ask AI** bar right below the status line holds the
search box with **Search** and **Ask AI**, plus the **Ask AI model** fold-out.
The typed box defaults to **Search**. **Ask AI** beside it uses the model
named in the **Ask AI model** fold-out under the box; opening it shows the model
pills. The active Request summary and YouTube list card open directly below it,
and below those a workspace tab bar switches between **Playlist** (**Playlist &amp;
Lyrics** side-by-side on wide screens), **Lyrics &amp; Song** (on phones), and
**Library &amp; Tools**.

The playlist is the **working list for the current search**: a new direct or AI
request replaces it (the previous songs stay reloadable from History),
while explicit loads - favorites, past lookups, known songs - append to
it. The replacement is gentle: a search that finds nothing leaves the list
untouched, and a song that is already playing carries over as entry 1 and keeps
playing with the new songs queued behind it. Direct results arrive as one
ordered set; AI-selected songs appear one by one in the AI's order - each
waits only for the YouTube searches ahead of it, so a slow search never
reorders the list. The raw AI request and response JSON are logged for every
Ask AI batch.

**Share Song** copies a self-contained Lyrics URL for the selected or sounding
song. The URL carries the exact YouTube `videoId` and song metadata, so a new
visitor receives a ready playlist row and can play it directly without an API
key or an AI/YouTube lookup. LRCLIB lyrics then resolve through the normal
keyless proxy. A shared song appends to an existing browser playlist rather
than deleting it.

**Playlist from a linked page.** Open the Lyrics page with the page's address
in `url` (URL-encoded) and a mode in `onlyURL`:

```
player.html?url=<encoded page URL>&onlyURL=true
https://fuseki.net/voice-wei/player.html?url=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FRumours_(album)&onlyURL=true
```

The page is read through the proxy, the selected AI model extracts its songs
(the saved key is used exactly as for Ask AI; a missing key opens key entry),
and the keyless YouTube search builds the playlist in page order.
`onlyURL=true` - also the meaning when `onlyURL` is omitted - takes exactly
the songs the page names: its tracklist, setlist, playlist, or ranked list
when it has one, otherwise the songs its text mentions; nothing is added.
`onlyURL=false` puts those songs first and follows them with up to 20 related
picks, whose notes start with "Related pick". Any other `onlyURL` value, or a
`url` that is not a full http(s) address, shows an error and runs nothing.
Pages that answer the proxy with a bot check (last.fm always, setlist.fm after
a few requests) or render their song list only in the browser yield no songs
and say so; Spotify playlists, Apple Music albums (from their embedded
schema.org data), Bandcamp albums, and Wikipedia album pages read well. A link opened from a shortcut ends at "Playlist ready: N
songs - tap Play to start", because browsers start audible playback only
after a tap on the page; a page tapped while the request runs starts playing.
Once the link has run, `url` and `onlyURL` leave the address bar, so a reload
keeps the built playlist; a reload mid-run (or after saving a missing key)
runs the link again. The lookup is recorded in History and reruns with the
same page and mode. Typed requests that contain a URL still work as
before: their words decide what to take from the page. A YouTube channel or
playlist link on its own is the exception (next).

**A YouTube channel or playlist.** Paste a channel link
(`https://www.youtube.com/@kexp`, `/channel/UC...`, `/c/...`, `/user/...`, or a
channel tab such as `/@kexp/videos`) or a playlist link (`/playlist?list=...`,
or a video link carrying `&list=...`) on its own and press Enter, Search, or
Ask AI: the **YouTube list** card opens under Find music instead of a search.
A channel offers **Videos** (uploads, newest first), **Popular**, **Live**,
**Releases** (an artist channel's albums and singles), and **Playlists**, and
opens on the tab the link names, else Videos. Playlists and Releases list one
per line with their video counts; tapping one opens it, and **Back** returns.
The status line says how many videos the list holds and how many are loaded.
Each video row is one line: a pick box, the title (without a leading
"<channel> - " the list already says), the uploading channel when it is not
the list's owner, the age, and the duration. **Filter titles** narrows the
rows; **Pick shown** and **Pick none** set the picks. **Play N** replaces the
working playlist the way a search does (a song already playing keeps playing)
and **Add N** appends, skipping videos already in the playlist; both take the
picked videos the filter shows, or every shown video when none is picked.
**Load 100 more** fetches the next page; **Load all** keeps fetching until the
list ends, **Stop loading** is pressed, or 1,000 more videos have arrived
(press it again to continue). Titles split into artist and song the way search
results do, a release's title becomes the album, and the songs' source reads
`YouTube: KEXP · Videos`. Lyrics come through the usual lookup queue, so a
large add fills in its lyrics over the following minutes. Mixes (`list=RD...`),
Watch later, and Liked videos belong to one viewer and cannot be listed; their
links search as before. Listing needs no key or account; the server caches
every answer for six hours and, past its request budget, says how long to
wait ([architecture.md](architecture.md), "Server proxy boundary").

Searches prefer the original studio recording unless the raw terms or Ask AI
request specify otherwise. Direct results preserve proxy relevance order after
studio/format signals re-rank them. Ask AI is told never to add "live" to
search terms. For each AI-selected song, a result whose title does not
contain the requested song's name is treated as the wrong song outright
(an artist's official upload of a different track can never win);
YouTube's auto-generated album tracks ("Provided to YouTube by" /
" - Topic", flagged by the proxy) and Vevo/official uploads score up;
live / cover / remix / karaoke / reaction / sped-up markers score down
unless your request contained that word; and leftover title words beyond
artist + song + format labels (concert dates, venues, "(Solstice
Version)"-style renames) score down too. The remembered alternates used
when a video refuses to embed keep only candidates that pass the same
same-recording bar, so a retry never silently swaps in a live take or a
different song. The **Ask AI model** pills under
the request box (a fold-out whose closed line names the current model) pick the exact provider/model for the next Ask AI
request, and the status line names it ("Processing with
claude-opus-4-8..."). Key-level provider failures - invalid key, spend
or rate limits, billing - show a persistent red banner naming the
provider and where to fix it, on top of the raw error in the Log.

Each playlist row is one data line with fixed slots: favorite star and
lyric marker in a padded leading gutter (so a near-miss on the star
favorites instead of starting the song), then song name, artist - year -
album, duration, and a remove button (the star and remove are 40px finger
targets). The lyric marker is a small chip: **✓** = timed/line-synced
(best, green), **~** = non-timed/simple text only (amber), – = none found
(tap it to view or retry). With **Notes** on, the AI's note joins the same
line after the album (italic, cut off with an ellipsis; the full note is the
row's tooltip) - rows never grow a second line. Tap the row body (not the
leading gutter) to play it. The playing row carries a green edge and fill.

The **Playlist** card is always on the page (in the **Playlist** / **Playlist
&amp; Lyrics** workspace view), even empty (then it says so and points at search
and Load favorites). Its heading line counts the songs and the starred songs
alongside **Unload unstarred** and **Clear**. Below it sits the favorites &amp;
view bar: **Load favorites** (its **+N** is how many favorites are not in the
list yet), **Favorites only**, **Timed only**, and **Notes**; then the live
filter box paired with the **Order** row: **Randomize**, **Artist**, **Year**,
and **Most played**. **Randomize** keeps any playing or paused song pinned at
the top and updates the at-rest selection when idle; **Most played** puts the
songs heard longest first, then those with more plays; songs never played
follow in artist order, and the status line says how many have been played.
Behind the working list, every song ever seen is recorded durably in the
known-songs catalog (IndexedDB), so clearing or replacing the playlist
never loses song information. When a video refuses to play (embed
disabled, removed), the player retries its remembered alternates and,
when none are left - e.g. after a reload - re-runs the YouTube search
once for fresh candidates before giving up.

Lyrics come in two kinds, named everywhere in the UI: **timed lyrics**
(line-synced; the ✓ marker, the highlight, and the title relay) and
**simple lyrics** (text only; the ~ marker). The search prefers timed
lyrics only among LRCLIB records that independently match the requested title
and known artist; a matching duration cannot make a different song or artist
eligible. Lookup uses title and artist without requiring the album, so album
editions and compilation metadata do not hide valid lyrics. When these
identity rules change, older stored results (including timed lyrics) are
revalidated once; a still-valid stored lyric is not discarded when that
recheck finds nothing better.
LRCLIB lookup renders in the panel and overlay, and (on by default, in
settings) the current timed lyric line is relayed into the now-playing
title that Bluetooth/car displays, lock screens, and the tab show. The
title spots follow one sequence per song: for the first 2 seconds the
song's identity (artist - name - year - album, so you know who and what
it is), then the sung lyric line. Whenever the title is waiting on an
upcoming line -- the song's intro, or an instrumental gap opened by a
blank lyric line -- and that line is 3 seconds or more into the wait,
the line carries a per-second countdown prefix until it is sung, so the
singer knows when to come in; shorter waits show the bare upcoming
line. The Media Session artist field (car/lock-screen second
row) is always `year - artist - song` while playing, so identity stays
under the lyric after the intro ends. Car / lock-screen / tab / header
titles lead the sung line by 0.75s so Bluetooth metadata redraw lands
near the moment the line starts; the on-screen highlight stays on the
exact timed time. Big Lyrics closes with Escape. If playback advances to
another song while Big Lyrics remains open, the new lyrics begin at the top
instead of retaining the prior song's scroll position.

**Song Report** is the alternative second-line accompaniment. Press **Song
Report** for the selected or sounding song. If that song has a saved report,
it starts immediately; if not, the same button requests one from the selected
AI provider/model. **Request Song Report** remains the explicit refresh action.
**Report Text** (enabled when a report is saved) opens the whole report as
readable text under the controls: every note in playback order with anchored
notes keeping their sung time, then the attributions appendix from the raw
response. Pressing it again closes the panel; it follows the current song and
closes if that song has no saved report.
While research is in flight, both buttons show the sending/waiting phase and
the elapsed wait. On return, the Song Report button and adjacent status name
the returned character/line counts, provider/model, elapsed time, and active
playback interval.

The request carries the song's full stored lyrics, resolved through the
normal lyric store path before the prompt is built: timed lyrics are numbered
one line per row, plain lyrics go in as text. The model acts as a reporter,
not a stylist: every claim or interpretation must come from researched
material, and the model may not add its own analysis, motives, connective
details, embellishment, or generic praise. Display notes state sourced ideas
without source names or attribution phrases. They never contain raw URLs,
song or album titles, release dates or years, record labels, publication
names, or critic names. Source attribution follows the display-note fields in
a separate `attributions` list retained in the research response and never
shown as a note. The parse boundary enforces this beyond the prompt: markdown
links collapse to their visible words, bare URLs, domains, and numeric
citation markers are stripped from every note before display, and a note that
was mostly citation never displays at all (the raw response keeps everything).
Distinctive words, phrases, places, terms, people, objects,
events, or ideas in the lyrics may seed separate research; useful sourced
context does not need a source that already connects it to the song. Every
note follows George Orwell's six writing rules, which the research prompt
includes verbatim. Notes use ordinary, literal English rather than music,
critical, journalistic, or insider slang: for example, `recorded live`, not
`cut live`. The model returns short notes (at most 80 characters each) as
JSON: `lyricNotes` tied to numbered lyric lines and `generalNotes` for
everything else, quoting lyric words only from the provided lyrics. When no
lyrics are available the prompt requires general notes only and forbids
quoting.

Playback anchors each lyric note to its line's sung time, so a note appears
exactly when that part of the song arrives. General notes fill the largest
gaps between anchored notes (or, for songs without timed lyrics, advance at
the **Every** stepper's 0.5–30 seconds per line). A note longer than the
50-character display budget wraps into consecutive interval-spaced segments.
Between consecutive notes the in-page second line goes blank for 0.2 seconds
so a new note is visibly a new note; the car/lock-screen relay carries the
note itself without the blank. **Identity / Song Report** chooses the second
line: Identity keeps `year - artist - song`, while Song Report plays the
saved notes. Timed lyrics continue independently on the first line. Artwork
and YouTube position remain the same. A replay reuses the saved notes without
another AI call, and reports saved before timed notes still play as untimed
lines. The Log records the request body, waiting lifecycle, complete provider
response, parsed notes, save, and playback start or failure.

The Media Session also carries the selected video's stable YouTube thumbnail
and the true YouTube elapsed/total position. Lyric/report changes mutate the
installed track metadata's text fields in place; they do not replace the
metadata object, clear position, or rewrite position state. This prevents a
line transition from blanking and resetting the receiver's time-remaining
display. Pause freezes that complete state; stop or playlist clear removes it.
Car seek-back, seek-forward, and seek-to actions seek the YouTube player.
Writes are pushed into the OS media session exactly when the text changes
(line boundaries / countdown seconds); the car pulls its redraw from that. On
this page the header shows the brand and version with the nav tabs and the
settings gear beneath; the header's mirror of the sung line is hidden (the
Media Session core still writes it and the tab title) because the
now-playing card shows the same line larger.

**Background play on Android**: Chrome pauses the YouTube video as soon as
the page is hidden (Home, another app in front, screen off) and does not let
the page resume that same video. The player answers that pause by loading the
same video again at the paused position, so the song goes on after 2 to 3 s
of silence; meanwhile the lock screen and car keep the last position and line.
It does this once per hide, never for a pause you asked for, and never when the
phone took the audio (a call, another app playing): that pause stands. The Log
records each decision as `event=background-continuation` with
`outcome=reloaded`, or `outcome=declined` and the reason. Design and evidence:
[architecture.md](architecture.md#lyrics-background-continuation-android-chrome).

The always-reachable surface is the **now-playing card** under the header:
it scrolls with the page until it reaches the top, then sticks there, and it
shows whenever the playlist has songs. Its height never changes while it
shows: Play, the player loading and buffering, a song change, and a moment
with no lyric only swap text (a sticky card that grew or shrank would shove
the whole page under the reader). It holds only what is needed with busy
hands and eyes, top to bottom:

- a **star** for the sounding (or selected) song, the song line (name, then
  artist and year; tap it to scroll the playlist to that row), and **Big
  lyrics**, a fixed-width button whose label names the lyric state
  (`Big · timed`, `Big · simple`, `Finding…`, or `No lyrics`);
- the sung line, large, in two reserved lines (a long line drops to a
  smaller size). At rest and at each song boundary it names the song
  (artist - song - year - album), as the first seconds of playback do; a
  moment with nothing to show is a blank line, never a missing row. In Song
  Report mode the report line sits under it; that row follows the mode
  alone, so it comes and goes only when Song Report is switched on or off;
- one control cluster with nothing between its parts: **Shuffle** (a persistent
  non-repeating playback mode that cycles all shown/filtered songs and keeps
  play history so **Previous** steps back through heard tracks) plus big
  **Previous / Play-Pause / Next** (Play is the widest; 64px tall on a phone)
  directly on the **seek scale**, and the within-song row **-30 / -5 / 1st
  lyric / +5 / +30** (50px tall) directly under it. The seek scale shows elapsed
  time (the current value) and time left as the large numbers at either end, and
  under the track a notch at every round interval (10s up to 30 minutes, at
  most six steps per song) labeled with its time, both endpoints always
  labeled (`0:00` and the song length). Click or drag anywhere on the track
  to jump; arrow keys step 5 seconds. The position buttons stay in place,
  disabled until a song is loaded; **1st lyric** (just before the first sung
  line) is disabled on tracks without timed lyrics.

On wide screens the card splits into two columns: the song line and sung
line on the left, the control cluster on the right.

The status line under the card always holds two lines of space (a longer
message is cut after its second line), so Play's loading and playing
messages never move the cards below it.

The **Lyrics** card (in the **Lyrics &amp; Song** tab on phones, or beside the
playlist on wide screens; tapping a row's lyric chip switches straight to it,
and tapping the now-playing song line returns to the playlist) shows the whole
lyric for the song with the current line highlighted, in a fixed-height
scrolling view; its header names the song and folds or opens the card
(**Hide** / **Show**). It starts open and shows the
selected song at rest, so Play only moves the highlight; once folded it
stays folded for the session. Timed tracks show **Lyrics too fast** /
**Lyrics too slow** in the card (on other tracks the row keeps its space,
empty), with the current signed lyric offset between them. Each tap corrects
the named problem by 0.5 seconds. The same controls and live offset appear inside Big
Lyrics. Each song's timing nudge is stored forever on that video's lyric
state (absent means no offset); the next play reapplies it automatically.

The **This song** card holds **Share song** and the Song Report controls:
the **Second line** choice (Identity / Song Report), the **Every** stepper,
**Request Song Report**, **Report Text**, and the report status.

**Big Lyrics** is the full-screen lyric view. Its bottom row carries the
star and **Shuffle** toggle plus Previous, Restart, -5, Play/Pause, +5, and
Next; the gear opens
display options as segment rows (**Width** Wide/Focus, **Align**,
**Spacing**, **Backdrop** Dim/Black - both opaque, so the page never shows
through) and a **Size** stepper that shows the current size
as a percentage. On timed lyrics the sung line is marked by a green fill and
a larger scale, the next line by a white edge; other lines stay full white
(never dimmed).

Other surfaces on the page:

- **Playlist views**: type in the filter box to live-filter the loaded
  songs by visible name, artist, year, or album; Unicode punctuation and
  diacritic differences do not matter, and every entered word is required.
  **Timed only** hides rows that do not yet hold timed (synced) lyrics.
  **Favorites only** hides unstarred rows and follows the stars live:
  unstarring a row hides it at once (the status line says so), starring it
  shows it again. The three combine. An active view shows a status line
  ("Filtering for favorites only + timed lyrics only + \"sunset\" - 3 of 12
  shown") with a **Show all** button that clears all three. While Timed only
  is active, the status also counts text matches still waiting for lyric
  resolution. What the list shows is what plays: with **Shuffle** off,
  Previous/Next (buttons and media keys) and the advance at a song's end step
  linearly through the shown songs only, wrapping at either end; with
  **Shuffle** on, tracks draw from a non-repeating deck of the shown songs
  (excluding hidden rows) and **Previous** steps back through the heard
  history. Play starts the selected song when it is shown, otherwise the next
  shown one (or a random shown song when Shuffle is on). The playlist order
  itself changes only when **Randomize** or a sort button is pressed.
- **Notes toggle** (favorites &amp; view row): shows or hides every song's note
  instantly, on the same line as the song. Off by default.
- **Keep-alive necessity experiment**: append `?keepAlive=0` to the Music URL
  to run the complete Media Session surface (lyric titles, artwork, position,
  media keys) without the silent ownership audio. Play a song, background the
  page, and check the lock screen / car display: page-controlled lyric lines
  mean the silent loop is unnecessary on that browser; YouTube's own metadata
  means ownership still requires it. `Playback diagnostic` lines label the
  session `keepAlive=disabled` so evidence from experiment runs is
  distinguishable. Background play on Android is off under the flag
  (`reason=keep-alive-disabled`): without the silent loop, the phone taking
  the audio looks the same as Chrome's hidden-page pause.
- **Stars**: a row star, the now-playing star, and the Big Lyrics star
  all change the same favorite; every
  view of that song, the starred count, the Load favorites count, and
  Favorites only update together.
- **Load favorites** appends every not-already-loaded favorite in one list
  update (the status says how many, or that all of them are already in the
  list). A favorite whose saved video contradicts its named song waits for
  video identity repair before lyrics are resolved.
- **Unload unstarred** removes every unstarred song from the working
  playlist in one step (they stay in Known Songs history). The song that is
  playing or paused stays even when unstarred - list upkeep never cuts off
  the music - and the status says so. **Clear** empties the whole list.
- **Export, import, and sync**: the **Backup &amp; Sync** card inside the
  **Library &amp; Tools** view exports all starred favorites (**Export favorites**) or
  the currently shown playlist rows (**Export shown**) as a `voice-wei-library`
  JSON file, copies plain YouTube watch URLs for those songs (**Copy links**),
  imports a `voice-wei-library` JSON file or plain YouTube URLs/IDs additively
  into favorites (**Import**), and triggers **Sync** when encrypted sync is
  configured in Settings.
- **YouTube list Star**: when viewing a YouTube playlist or channel in the
  YouTube list card, **Star** stars all picked videos (or all shown videos
  when none are picked) in one tap.
- **Encrypted Library Sync** (in Settings): optional sync key stored only in
  this browser (`PLAYER_SYNC`). Clicking **Save key &amp; sync** or **Sync now**
  merges favorites (with unstar tombstones), listening totals, lyric timing
  offsets, and song reports against `proxy.php?sync=library` using client-side
  AES-256-GCM encryption. With **Auto-sync library** enabled, edits sync after
  a short quiet debounce and new opens pull updates quietly. Settings also
  reports whether the browser granted persistent storage (`navigator.storage.persist()`).
  Removing an AI API key uses an inline two-click confirmation and keeps the
  page in keyless mode without reopening the API-key dialog.
- **History / Cache** (in the **Library &amp; Tools** view) shows Known Songs (full width
  at the top on wide screens), past lookups, and the YouTube search cache (all
  from the `voice-wei-music` IndexedDB); selected lookups or songs can be loaded
  back into the playlist. Every record is one line (title, counts or
  artist, source, time, then its buttons). The Known Songs card has the same
  punctuation/diacritic-insensitive live identity search as the playlist
  filter (name, artist, year, album), with per-row Load buttons and a "Load
  All Shown" button that loads every matching song into the working playlist,
  in the order shown. A song that has played shows its plays and the time
  heard before its Load button (`3 plays · 12:40`). **Order** chooses
  **Recent** (most recently seen first) or **Most played** (time heard, then
  plays; songs never played keep the Recent order after them).
- **Listening history**: every song's plays and time heard are kept forever
  in the `voice-wei-music` IndexedDB, for the exact YouTube video that
  played. A play is the song starting after Play, Next, a row tap, or the
  advance at a song's end, including the same song again after it ended;
  resuming a pause and the Android background reload (above) are not plays,
  and a tap on the row that is already sounding is not either. Time heard is
  the time YouTube was actually playing it: pauses, buffering, and loading
  do not count, and listening again to a part after a seek back does. The
  time of the song playing now is saved every 30 seconds and whenever the
  page is hidden. Counting began with v383; earlier listening was not
  recorded.
- **Log** opens with only lines from the current page session, and **Copy
  All** copies only those visible session lines. **Load Old Logs** explicitly
  prepends every earlier-session line still retained by the 5,000-line
  IndexedDB log store; after that explicit load, **Copy All** includes them.
  **Playback diagnostic** lines record visibility/page lifecycle, browser
  discard evidence, network and memory context, application transport intent,
  and every YouTube player state. After an Android background stop, the next
  session-start line includes the last synchronously saved state even when the
  old page was killed without an exit event. Layout shifts not caused by user
  input are logged with the elements that moved (`event=layout-shift;
  moved=...`), so "the page moved on its own" reports name their culprit; a
  felt jump with no shift line points at a scripted scroll instead.
- **Local Song Library** (in the **Library &amp; Tools** view) imports
  `.mid`/`.midi`/`.musicxml`/`.xml` melody files, keeps them in this
  browser, and plays their melodies on the shared piano. Each song is one
  line: star, title, format, note count, length, tempo, file, and the first
  lyric words, then Play. Its search requires
  every typed word to match somewhere across title, source filename/type, or
  imported lyric text, so words may occur in different fields. Public-domain
  corpora to import are listed in
  [public-domain-song-sources.md](public-domain-song-sources.md).

## Stage

Clean-room alternative lyrics and music workspace (`stage.html`) built from
the general music/lyrics goals with a Swiss Broadsheet visual style (daylight
Paper default + 1-tap Night Stage mode), split Stage + Desk layout, pinned
bottom transport console, and its own IndexedDB store (`voice-wei-stage`).
Supports keyless YouTube search with studio ranking, Ask AI playlisting,
YouTube channel/playlist exploration (`proxy.php?youtube=...`), synced lyrics
prompter & click-to-seek sheet with countdowns and per-song timing offset,
researched Song Stories, Vault (`Most played` by actual `listenedSeconds`),
distinct Randomize queue reordering vs persistent Fisher-Yates Shuffle with
Previous history, fullscreen Stage View, portable `voice-wei-library` JSON +
Classic Lyrics one-tap import, `VWS1` encrypted sync, and single-reload
Android Chrome background continuation (`tests/test-stage.js`).

## Books

Local ebook library, interactive Table of Contents, one-chapter-at-a-time
reader, Gemini 3.8 audiobook generator, MP3 player, persistent 15s Sample
library, and AI research companion. Your Gemini API key (`voice-wei:api-key:gemini`,
free tier in Google AI Studio or PAYG) and optional OpenAI key for AI Research
(`voice-wei:api-key:openai`) are entered in Settings or the dismissible key
overlay and stored in this browser's localStorage. Requests go straight from
the browser to Google Gemini, and WAV output is converted in-browser to MP3
(`lamejs`). When no Gemini key is saved, an open book shows an inline warning
banner with an **Add key** button, and saving a key from the overlay
automatically resumes the action that requested it.

### Bookshelf and importing

- **Fluid shelf**: full-width import bar at the top, live title/author/filename
  search, **Active (N)** / **Archive (M)** segmented switch, overall progress
  and browser storage quota readout, and one-line-per-book rows showing title,
  author, read %, audio %, duration, ready time, and dual progress bars.
- **File formats**: TXT, EPUB, PDF, HTML. Books preserves the author's own
  structure (`chapters`, `sections`, `pages`, `articles`, or one continuous
  `Full book` timeline for unheaded plain text) instead of cutting synthetic
  chunks. Originals, parsed units, hidden engine-native audio spans, generated
  MP3s, saved 15s voice samples, progress, history, and saved research stay on
  this device in IndexedDB (`voice-wei-books` v8). Books requests persistent
  browser storage automatically where supported, warns with a **Retry persistence**
  chip when the browser grants only best-effort storage or nears quota, and
  displays an in-session rescue banner (do not reload, **Restore open book**,
  **Download audio**, **Download original**) if the browser clears storage
  while a book is open.
- **Web import**: paste a page URL and press **Import URL** (or Enter).
  Voice-Wei reads the page through `proxy.php?readUrl=`, then opens an overlay
  listing outbound links (checked by default) with live filter, **Select all**,
  **Select none**, **Invert**, and a live selected count on **Submit and
  build**. One Submit downloads selected links with bounded concurrency (5) and
  opens the built metabook directly: the first unit holds the root page plus an
  index of included/failed links, and each downloaded link becomes its own
  article unit. Linked PDFs download as bytes through `proxy.php?assetUrl=` and
  parse with PDF.js. LessWrong and Alignment Forum posts read directly; their
  other pages and the EA Forum read via GreaterWrong; GitHub `/blob/.../*.pdf`
  links resolve to raw PDFs.
- **Books link (`ebook.html?url=<encoded page URL>`)**:

  ```
  ebook.html?url=<encoded page URL>
  https://fuseki.net/voice-wei/ebook.html?url=https%3A%2F%2Fwww.lesswrong.com%2Fposts%2F3375SZNGA5dKHQMie%2Fi-did-this-without-your-knowledge
  ```

  Reads the page via `proxy.php?readUrl=`, saves it as a single-unit article
  book (no outbound links), opens it, and narrates it automatically if
  estimated duration is at most 3 hours (otherwise saves/opens and waits for
  **Whole book**). A link to an already-saved URL opens that book without
  re-fetching. A book added by a Books link resumes narrating any ungenerated
  text each time it opens (or when an API key is saved) until complete or until
  **Delete all audio** is pressed. Unreadable URLs report why and stay in the
  URL input for retry; non-http(s) values read nothing. Once run, `url` leaves
  the address bar.

### Open book workspace

Opening a book hides the bookshelf and shows a compact header (`< Bookshelf`,
title, author, `Full book` or unit count, `Played X of Y`, generated audio,
and read %) above four parts:

1. **Listen bar (always at top)**:
   - Displays the continuous listening position (`Chapter 1 · 6m / 20m · Book 6m / 7h 00m`,
     or `Played 43m of 7h 00m` for single-unit books) and the active voice
     summary, calibrated continuously as real MP3 span durations are decoded.
   - Hosts the shared driving-sized media player (`media-player.js` attached to
     a continuous timeline source, 58px buttons: previous/next chapter or page
     when subdivided, play/pause, `-30` / `+30` s, **Half back** / **Half fwd**,
     speed, mute + notched volume slider, notched seek scale with subheading or
     `Page N` markers + buffered readiness ranges, repeat, and `?` shortcut help).
     Car and lock-screen controls show `Book · Chapter` (or `Book` when unsubdivided).
   - When no audio is ready yet, the player stays hidden and one primary
     button (**Generate & play**, or **Play from progress** when audio exists)
     starts playback, auto-generating the first span and playing immediately.
     Once loaded, the player owns Play/Pause alone.
   - **On-demand seeking**: scrubbing or skipping into an ungenerated region
     snaps cleanly back to the start of that sentence, displays a status notice,
     synthesizes that sentence-aligned span ahead of background work, and starts
     playing as soon as it arrives. Internal span transitions advance seamlessly
     across the continuous chapter clock without resetting position.
   - **Ask AI** pauses playback and jumps straight to the **Research** view
     with the question input focused.
   - Keys anywhere outside a text field: `Space` / `K` play/pause, `Left`/`Right`
     5 s (`Shift` 1 s, `Ctrl` 1 min), `J`/`L` 10 s, `Shift+J`/`Shift+L` half
     jumps, `0`–`9` tenths, `PageUp`/`PageDown` subheading or page markers,
     `Backspace` undo jump, `Shift+P`/`Shift+N` previous/next chapter or page,
     `[`/`]` speed, `M` mute, `R` repeat.
2. **Live generation bar (on-demand)**:
   - Appears directly under the Listen bar only while audio is generating,
     queued, just completed, or stopped with an error; takes zero space when
     idle.
   - Shows live time progress (`done / total (%) · Book X / Y ready`),
     **Cancel** while active (preserving finished MP3s), and **Dismiss** once
     settled.
   - Any synthesis failure shows red/amber styling and the provider's exact
     HTTP/network error banner (plus non-JSON HTML error safety), with an
     inline **Update &lt;Provider&gt; key** button for auth errors.
3. **View switcher (`Contents` | `Read` | `Research` | `Manage`)**:
   - On wide screens (`>= 980px`), selecting **Contents** or **Read** shows the
     **Table of Contents** beside the **Reader** in a two-column split (TOC
     sticky on the left, unit text on the right). On phones (`< 980px`),
     each view occupies the full width one at a time (multi-unit books open
     to **Contents**; single-unit books/articles open straight to **Read**).
   - **Research** and **Manage** use the full workspace width on all screens.

### Contents (Table of Contents and audio generation)

- **Interactive unit list**: one line per author-native unit (chapter, section,
  page, or `Full book` extracted from EPUB `nav`/NCX TOC with `#fragment`
  anchor splitting, PDF outline + `Page N` markers, HTML `<h1>`/`<h2>` headings,
  or TXT `CHAPTER`/Markdown/Roman headings with front-matter inference),
  showing `Playing` / `Read` badge, generated vs total duration, and a bottom
  progress bar. Books with more than 6 units also show a live filter.
- **Independent reading and listening**: tapping a row opens that unit in
  **Read** and updates the saved reading bookmark; the row's right-hand
  **Play**, **Generate**, **Finish**, or **Regen** (when that unit has audio
  from a different voice/setting) chip controls audio without moving the reader.
- **Span sizing**: Gemini 3.8 generates contiguous sentence-aligned MP3 spans
  (~1.4k chars on startup for fast first playback, then ~4.2k chars steady);
  models and voices can be changed mid-book with zero manual rebuild step.
- **Batch generation**: **+15 min**, **+1 hour** (extending contiguously from
  the active frontier on repeated presses without duplicating or gapping),
  **Whole book**, and the **Keep 1h ahead** toggle, plus estimated conversion
  cost so far. Auth, quota, rate-limit, model, network, or 3 consecutive
  failures pause remaining gaps cleanly for retry.
- **Gemini voice setup** (collapsible disclosure showing current summary,
  opened from Bookshelf **Voice**, Settings **Voice & accents**, the Listen bar
  **Voice**, or **Contents** **Voice** across all tabs and screen widths):
  ordered 5-step configuration:
  1. **Sex** (`Male` / `Female`): filters studio and loaded Google library voices.
  2. **Accent**: sets both the accent prompt cue sent in `speech_metadata.style`
     on studio voices and the BCP-47 locale filter used in Step 3.
  3. **Voice**: filtered voice dropdown (`30` built-in studio voices, plus
     **Load Google library** calling `GET /v1beta/voices` with your active Sex
     and Accent, and collapsed **Design custom Gemini voice** calling `POST
     /v1beta/voices` inheriting Sex and Accent).
  4. **Style & Model**: delivery style preset (`audiobook`, `neutral`,
     `dramatic`, `warm`, `documentary`, `bedtime`, `whisper`), Gemini model
     (`gemini-3.8-flash-tts` or `gemini-3.8-flash-lite-tts` with pricing), and
     **Extra instructions** for pacing or expression cues (Gemini 3.8 has no
     numeric speaking-rate API parameter; use the player speed control for
     exact playback speed).
  5. **Sample (~15s)**: **Book excerpt (~15s)** (default when a book is open)
     or **Built-in (~15s)** source toggle plus **Make 15s sample** and **Stop
     sample**. Generating a sample saves it automatically to **Sample library**
     and plays it without overlapping book playback.
- **Voice mismatch recovery**: whenever the active Gemini voice settings differ
  from already-generated audio on an open book, an inline banner offers
  one-click **Regenerate 15 min** (replaces only the next ~15 minutes of
  mismatched spans from the current listening point), **Regenerate chapter**
  (clears that unit's mismatched spans and starts fresh with the new voice), or
  **Regenerate all generated** (replaces only already-generated mismatched
  spans without generating untouched units), alongside per-row **Regen**
  buttons in **Contents**.
- **Sample library** (`#openShelfSamplesBtn` on the shelf and always visible
  below voice setup across Bookshelf and Open Book): persistent IndexedDB
  library of every generated ~15s MP3 clip (and any sample audio returned by
  Voice Design) showing voice name, source/duration/size/timestamp, exact
  configuration summary, instructions cue, excerpt text, **Play**/**Pause**,
  **Use this voice** (applies that sample's voice/accent/style/model/cues to
  active settings and immediately flags mismatched spans for regeneration),
  **MP3** download, and **Delete**.

### Read (one unit at a time)

- Displays one unit cleanly at a time with `Prev` / `Next` controls (or
  `Full book` on unsubdivided text), a `Contents` button on narrow screens,
  **Latest read** and **Playing** explicit jump buttons, and **Fullscreen**
  (`Escape` exits).
- **Whole-book search**: typing in **Search whole book** matches across every
  unit, renders a summary (`N matches in M chapters/pages/sections`) with
  clickable unit chips, and highlights matches (`<mark>`) inside the open unit
  without overwriting your saved **Latest read** bookmark.
- **EPUB/HTML single render**: EPUB and HTML units render their sanitized
  HTML markup (including embedded EPUB images) once, without duplicating plain
  text underneath. Plain-text/PDF/web units render flowing `<p>` paragraphs with
  live read-along progress shading (`--read-progress`) on the active paragraph;
  tapping a paragraph updates reading progress (`readingCharOffset`) without
  interrupting audio.
- **Bottom audio shortcut**: **Play chapter** / **Play book** (or **Generate &
  play ...** when ungenerated) starts audio for the viewed unit. Playback
  never auto-scrolls the browser window.

### Research (AI Research)

- Sends a clean multi-paragraph context window (`extractResearchWindow`, up to
  6,000 characters centered around the current listening/reading offset) with
  the OpenAI Responses API (`gpt-5.6` / GPT-5.6 Sol, reasoning `high`, required
  high-context `web_search` with text + up to 6 image results, 12,000 max
  output tokens), using the optional OpenAI API key (`voice-wei:api-key:openai`)
  independently of the active audiobook TTS provider.
- Instructs plain spoken-ready prose in ordinary literal English under George
  Orwell's six rules verbatim, treating book claims critically rather than as
  canonical truth.
- Discloses the exact request body (with only the separately disclosed book
  text replaced by a size-labeled placeholder) before sending, shows live
  elapsed time while in flight, and evaluates **Read answer aloud when it
  returns** live at response time (synced with Settings).
- Renders clickable citations, source links, and public-HTTPS research image
  cards, with 7 answer navigation buttons (`Page −`, `Para −`, `Sent −`,
  `Play`, `Sent +`, `Para +`, `Page +`) highlighting the spoken sentence via
  browser speech boundary events.
- Persists every completed result per book in IndexedDB under **Saved
  research** (one-line clickable rows surviving reload).

### Manage

- **Downloads**: **Original file**, **Current chapter audio** (or unit audio),
  and **Full generated audio** (merged seamlessly via `BooksTts.mergeMp3Blobs`,
  stripping internal ID3v2 headers).
- **Book actions**: **Move to archive** / **Restore to main list**, **Delete
  all audio** (keeps original book and saved research, clears auto-narration
  flag), and two-click confirmed **Delete book** (removes the book, original,
  units, audio spans/MP3s, history, and research from this device).
- **Listening & reading history**: browser-local per-day totals (time listened,
  time read, rough wpm, event counts) and one-line event log (play/pause,
  seeks, unit switches, reader position changes, AI questions).
- **Session log**: page-local diagnostic log with **Clear** (cleared on reload).
- Like every page, Books asynchronously records interaction, workflow, and
  diagnostic telemetry (excluding API keys and secrets) to this site's server
  to help diagnose issues and improve the tools (see
  [product-goals.md](product-goals.md)).

## Pitch test panel (shared)

Cancelling, replacing, or closing a guide releases its sounding voices;
invalidating its queued notes alone is insufficient.

The embedded "listen" component used by Phrases (Test), Scales (Sing),
and Intervals (Sing). Each page launches it from a fixed **bottom dock**
(independent of the transport row): scale-degree rails, target-band
outlines, your sung pitch as a yellow trace, and a voice-gated timeline
(time starts when singing is detected).

**The chart draws what you sing.** Rails and targets are for comparison
only; they never gate what is recorded or drawn, and scoring verdicts
never recolor the chart (judgment lives in the readout and progress
line). The vertical frame is stable for the whole take: it spans the
rails and targets (movement extras above the octave sit inside the frame too) and singing never resizes it, so a
momentary low or high note cannot rescale the chart mid-take. Off-frame
singing stays recorded at its true pitch and still scores, but draws
off-screen; use Expand range for more room. Rejection is
voice-physics only: detections outside the singable band (D2-D5:
barbershop bass low up to a step above the default scale's top) are the room, not the
singer, and read as silence; and a large instant jump must sustain for a
few frames to be voice (brief detector scrapes never reach the trace,
confirmed jumps are recorded whole). Target bands are bare outlines of
the hit zone (about 60 cents either way), so singing inside the outline
is what scoring credits. (Architecture details: "Pitch pipeline" in
[architecture.md](architecture.md).)

**Per-note scoring** (owned by `pitch-score.js`, one definition
everywhere): the take is scored as a *sequence* - your held notes,
aligned in order to the target notes - so timing is yours: hold a note
twice its slot, breathe whenever, and nothing shifts onto the wrong
target. Verdicts update the score readout as you move through the
phrase; the chart itself stays an instrument. For each aligned note the
sustained pitch is the *median* of its samples and must sit within 140
cents of the target with a majority of samples inside that band;
accuracy is then graded good (within 30 cents), ok (within 60), or
missed (too far off, held too loosely, sung as a different note, or
skipped). The readout keeps a running score ("Score: 6/8 on pitch (avg 12c)"). Restart
clears the scores with the trace.

**Progress over time**: each completed take (all notes scored) is recorded,
and the panel shows a per-day trend line - "Progress: Today 62% (5 takes)
· Jun 9 48% (3)". The Pitch tool records its exercises the same way and
shows its trend in the results panel.

**Weak spots**: every recorded note keeps its verdict and its SIGNED cents
bias (sharp vs flat). Aggregated over recent takes, the panel and the
Pitch tool show a weak-spot line - "Weak spots: 6: missed 40%, 18c sharp" -
naming the degrees that need work and which way you lean on them. Labels
appear once they have at least 3 attempts and a real problem (missed 30%+
or leaning 15c+).

Options per page: targets on/off, pause on silence, 20s window, expand
range. The guide never auto-plays; "Play Guide" is an explicit button in
the pinned action row.

## Wording (word lab)

Scores how cool a word *sounds* - real or invented - from English
phonotactics (which sound sequences the language permits) plus sound
symbolism. Lives on its own tab, `wording.html`. Type a word (or
several, comma-separated) and it joins the leaderboard, highlighted
(tier "yours"), with a per-metric breakdown of the first word typed in
the card at the top (parts, sound tokens, syllables, legality gate).
Seven metrics, each 0-1, combine as a weighted mean; the mean is then
multiplied by a **legality gate** and scaled to 0-100:

    total = 100 x gate x weighted mean,  gate = 0.4 + 0.6 x pronounceability

The gate exists because a weighted mean let unpronounceable strings
(fnorpt, zzkrt) ride on energy and novelty into the middle of the
board; with the gate a word English cannot say is capped at 40% of its
mean. The floor (`legalityFloor`, 0.4) lives in the config.

- **Pronounceability**: every syllable onset/coda is a legal English cluster
- **Flow**: sonority rises into each vowel and falls after it, with the
  two standard English exceptions exempt: s before a stop in an onset
  (spark, stop) and a coronal appendix in a coda (flux, texts)
- **Energy**: bright, punchy sounds (v, z, k, front vowels) over mushy ones
- **Phonesthemes**: sound-symbolic prefixes/endings (gl- light, sn- nose, -ibe vibe)
- **Novelty**: sound pairs in the fresh zone between boring-common and unpronounceably rare
- **Anchors**: n-gram similarity to a cool-word list minus an uncool-word
  list. Leave-one-out: a word on an anchor list is compared only to the
  *other* list words, so listing a word never scores it by matching itself
- **Brevity**: one or two syllables land hardest

Spelling rules the engines share: y after the first sound is a vowel
(gym, skyline); a w closing a vowel is part of the vowel (glow, crowd),
not a consonant coda. A **hyphen marks a compound joint**: `vibe-code`
is read as vibe + code (2 syllables, the silent e of vibe stays silent)
instead of one run-together spelling. The combiner scores every coinage
this way, from its parts, so "vibecode" is rated as it is said.

**Calibration.** The leaderboard is the config's `sampleTiers`: cool
real words (rank 1), coined words (rank 1), bland (2), gross (3), and
unpronounceable junk (4). The status line under the weights reports
**tier order**: the share of cross-tier word pairs the current formula
puts in the right order (ties count as misses). Balanced scores 86.8%;
`python3 coolness.py --report` prints it for every formula, and the gate
requires Balanced to stay at or above 85% with tier means in rank order.
The leaderboard's Tier column shows each word's tier; the table scrolls
inside a bounded box with a sticky header (metric columns hide below
700px wide).

The canonical engine is `coolness.py` (CLI: `python3 coolness.py vibe
zorvane`, breakdowns per word); the page runs its exact browser mirror
(`coolness-score.js`) live. All model data - weights, cluster inventories,
phonestheme table, anchor lists, the reference lexicon behind the bigram
model, sample words - lives in `coolness-config.json`. After editing the
config, run `python3 coolness.py --report` to regenerate
`coolness-report.json` (the shipped leaderboard and the parity fixture)
and commit both together; `tests/test-coolness.js` fails if the report is
stale or the engines disagree. Weight sliders on the page persist per
device (see [parameters.md](parameters.md)).

**Formulas** are eleven independent scoring systems over the same seven
measured traits, defined in the config and selectable both on the page
(dropdown; moving any slider switches to Custom) and in the CLI
(`--formula`, list with `--formulas`). Six follow strands of the
naming/phonology literature: Balanced (house default), Brandable
(processing fluency - Alter & Oppenheimer 2006 - plus brand sound
symbolism - Klink 2000), Wordlike (phonotactic probability - Vitevitch
& Luce 2004; Coleman & Pierrehumbert 1997), Euphonic (phonaesthetics -
Crystal 1995), Edge (improbable-nonword surprise - Westbury et al.
2016), and Psychologist (optimal distinctiveness: fluency plus novelty).
Five are register personas that carry their **own anchor vocabularies**
(not just different weights): Zeitgeist (current-era association), Poet
(phonestheme tradition, lyrical anchors), Gen alpha (kid slang: rizz,
skibidi, drip...), Boomer (mid-century slang: groovy, snazzy, mellow...),
and Streetwise (hip-hop/skate register: dope, fresh, steez...). The same
unlisted word flips ranks across personas - "rizzler" beats "groovester"
for Gen alpha and loses to it for Boomer (tested). These are homages to the findings and
registers, not implementations of papers or dialect surveys.

**Word combiner** makes NEW words only, compound-first: every candidate
is a single coined word that does not already exist in English. Each A x
B pair is joined three ways, straight joins before trims: compound
(glow+code -> glowcode), seam - a shared letter absorbed at the joint
(stack+kernel -> stackernel), or A's final silent e dropped (vibe+byte
-> vibyte; only for A of three or more letters, and a letter left
doubled by the drop goes too), and clip - A cut to its first syllable,
then compounded (drift+code -> dricode; only when A keeps its onset and
actually shortens). Every coinage keeps its parts and is scored across
the joint (see hyphen rule above); the combine table's "Made from"
cell reads "a + b (strategy)". Input sets
also grow by inflected forms (config `inflections`, default -ing: run
also tries running, which is how vibe+code yields "vibecoding"). Any
result found in `coolness-wordlist.json` (30k frequency-ranked English
words - the google-10000-english and high-frequency-vocabulary lists -
merged with the config vocabulary) or in the input sets is dropped
before rating. Phrases of existing words are never generated; the
status line reports how many real-word collisions were dropped.

Every ranked word - leaderboard or coined - is tappable: tapping shows
its full metric breakdown in the card at the top. The combine table
shows the best variant per A+B pair by default (the rest fold into a
"+N variants" note; the "Best per pair" checkbox reveals them all, and
the log always keeps everything).

It runs in two places. On the Wording tab, the "Combine two word sets"
panel below the Word lab does the whole flow in the browser:
type two sets, pick how many related words to add per set (keyless
Datamuse), press Combine + score, and the new-word cross product ranks
under whatever formula and weights are selected above (changing them
re-ranks the same candidates live). Every run and every formula re-rank
is appended to a per-device IndexedDB log (`voice-wei-coolness`, owned
by `coolness-combine.js`) and exportable as .jsonl with "Export device
log". The CLI (`python3 coolness-combine.py`) has two feeds:

- **Config themes** (music, tech, nature, light, motion, space, water,
  energy, animals, mood): random batches; pick two different themes.
- **Your own two word sets**: `--words-a "glow,neon,pulse" --words-b
  "code,pixel,byte"` runs the exhaustive cross product, ranked by
  score, top slice printed (`--top N`, 0 = all).

Either feed expands with `--expand N`: up to N related words per set from
the keyless Datamuse API (embeddings + thesaurus + co-occurrence
blended), which is how two ten-word seeds become thousands of scored
coinages. Between batches adjust live: `formula <id>`,
`weight <metric> <value>`, `themes <a> <b>`, `count <n>`, `top <n|all>`.
One-shot flags for scripting: `--once [--json] [--seed N]`. Every
generated batch - including all candidates beyond the printed top slice
and the expansion lists - is appended to **`coolness-log.jsonl`**, the
append-only session log (one JSON object per line; the tool only ever
opens it in append mode, and the test suite proves consecutive runs
accumulate lines), so no output is ever lost.

## Games (Find)

Eleven projection puzzles, on their own tab, `games.html`. The number
row picks which one is open. Eight letters. Each colored row reads
three of them, top line first, and every letter sits on at least two
rows. Type a letter on the right or in the left cell its line touches;
both edit that same letter.

The score is the sum of the rows and it updates on every edit. A row
scores one point per letter of a category word, and one point per
matching letter of a partial spelling. Empty cells score nothing.
The page shows the numbers only. It never names a category word, and
it never marks a letter right or wrong.

Each puzzle keeps its own eight letters on the device
(`voice-wei:games-find`). Clear letters empties the open puzzle.
Puzzle 1 is the original. The other ten use the same categories and
the same word lists, with a different wiring, and each has one perfect
score. The wiring and the lists live in `find-puzzle.js`. The lists
are how the score is computed. They are not a hint surface.
