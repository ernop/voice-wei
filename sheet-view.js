// @ts-check
//-----------------------------------------------------------------------
// SHEET VIEW
// Draws one lead sheet at one level: L1 as chords over words (HTML
// lines), L2 as the vocal staff with chords above and lyrics below, L3
// adding the piano grand staff. Staves are VexFlow SVG, one per system
// (a line of bars); chord symbols, lyrics and section labels are HTML
// laid over each system so they center, scale and print as text. The
// view also owns the play cursor, the sounding-note highlight and the
// sung-pitch trace drawn on the vocal staff. Everything it draws comes
// from sheet-model.js tokens; it decides no musical content.
//-----------------------------------------------------------------------

import { chordSymbol } from './lead-sheet.js';
import {
    barTimeline, timelineEndTick, notateSheet, drawnBars, chordSpans, sheetLines, packSystems, xAtTick, seekBarStartTick,
    beatFraction
} from './sheet-model.js';

/** VexFlow staff line spacing (px, unscaled) and half of it. */
const LINE_SPACE = 10;
const HALF_SPACE = LINE_SPACE / 2;
/** Staff steps of the treble staff's bottom (E4) and top (F5) lines; bass is two octaves + a third lower. */
const TREBLE_BOTTOM_STEP = 4 * 7 + 2;
const BASS_BOTTOM_STEP = 2 * 7 + 4;
const STAFF_STEPS = 8;
const SYSTEM_SIDE_PAD = 8;
const BRACE_ROOM = 16;
const CHORD_ROW = 22;
const SECTION_ROW = 20;
const LYRIC_ROW = 22;
const PIANO_GAP = 26;
const TUPLET_ROOM = 18;
/** Width of a multi-bar rest (unscaled px, before stretching to the line). */
const MULTI_REST_WIDTH = 90;
/**
 * A multi-bar rest's count gets its own row under the chord names: in the
 * chord row, "Am" next to "13" read as an Am13 chord.
 */
const MULTI_REST_ROOM = 20;
const MULTI_REST_NUMBER_POINT = 30;
/** Trace samples further apart than this many ticks are separate strokes. */
const TRACE_BREAK_TICKS = 18;

/**
 * @typedef {import('./sheet-model.js').LeadSheet} LeadSheet
 * @typedef {import('./sheet-model.js').TimelineBar} TimelineBar
 * @typedef {import('./sheet-model.js').DrawnBar} DrawnBar
 * @typedef {import('./sheet-model.js').NotationToken} NotationToken
 * @typedef {import('./sheet-model.js').TickX} TickX
 * @typedef {{
 *   element: HTMLElement, canvas: HTMLCanvasElement | null, cursor: HTMLElement,
 *   startTick: number, endTick: number, ticks: TickX[],
 *   vocalStepToY: ((step: number) => number) | null, writtenShift: number,
 *   height: number, width: number
 * }} SystemLayout
 * @typedef {{ startTick: number, endTick: number, element: Element }} SoundingMark
 * @typedef {{ tick: number, midi: number }} TraceSample
 */

/**
 * @param {{
 *   host: HTMLElement,
 *   onSeek: (tick: number) => void
 * }} config
 */
export function createSheetView(config) {
    const host = config.host;
    /** @type {SystemLayout[]} */
    let systems = [];
    /** @type {SoundingMark[]} */
    let marks = [];
    /** @type {Element[]} */
    let lit = [];
    /** @type {LeadSheet | null} */
    let sheet = null;
    /** @type {TimelineBar[]} */
    let timeline = [];
    let scale = 1;
    /** @type {{ rootMidi: number, scaleType: string }} */
    let keyFrame = { rootMidi: 60, scaleType: 'major' };
    /** @type {TraceSample[]} */
    let trace = [];
    /** @type {DrawnBar[]} */
    let drawnList = [];

    /**
     * @param {LeadSheet} shown transposed and reduced to the level shown
     * @param {{ scale: number, width: number }} layout
     */
    function render(shown, layout) {
        sheet = shown;
        timeline = barTimeline(shown);
        scale = layout.scale;
        const firstKey = timeline[0].key;
        keyFrame = { rootMidi: 60 + firstKey.root, scaleType: firstKey.type };
        host.textContent = '';
        systems = [];
        marks = [];
        lit = [];
        drawnList = [];
        host.dataset.level = shown.level;
        if (shown.level === 'L1') renderWords(shown);
        else renderStaves(shown, layout.width / scale);
        drawTrace();
    }

    //-------------------------------------------------------------------
    // Spelling
    //-------------------------------------------------------------------

    /** @param {{ root: number, type: string }} key */
    function keyRootName(key) {
        const sharpName = NOTE_NAMES[key.root];
        return preferredScaleRootName(sharpName) || sharpName;
    }

    /** @param {{ root: number, type: string }} key */
    function pitchClassNamer(key) {
        const names = scaleAccidentalPreference(keyRootName(key), key.type) === 'b' ? NOTE_NAMES_FLAT : NOTE_NAMES;
        /** @param {number} pitchClass */
        return pitchClass => names[pitchClass];
    }

    /** @param {import('./sheet-model.js').SheetChord} chord @param {TimelineBar} bar */
    function chordName(chord, bar) {
        return chordSymbol(chord, pitchClassNamer(bar.key));
    }

    //-------------------------------------------------------------------
    // L1: chords over words
    //-------------------------------------------------------------------

    /** @param {LeadSheet} shown */
    function renderWords(shown) {
        const wrap = document.createElement('div');
        wrap.className = 'sheet-words';
        for (const line of sheetLines(shown, timeline)) {
            if (line.section) {
                const label = document.createElement('div');
                label.className = 'sheet-section-label';
                label.textContent = line.section;
                wrap.appendChild(label);
            }
            const row = document.createElement('div');
            row.className = `sheet-line sheet-line-${line.kind}`;
            if (line.kind === 'lyrics') {
                line.items.forEach((item, index) => {
                    const next = line.items[index + 1];
                    const cell = wordCell(item.chords.map(placed => chordName(placed.chord, barAt(placed.tick))).join(' '),
                        item.text + (item.hyphenToNext ? '-' : ''), item.tick);
                    if (item.hyphenToNext) cell.classList.add('sheet-joined');
                    row.appendChild(cell);
                    marks.push({ startTick: item.tick, endTick: next ? next.tick : line.endTick, element: cell });
                });
            } else {
                line.bars.forEach(bar => {
                    const barLine = document.createElement('span');
                    barLine.className = 'sheet-barline';
                    barLine.textContent = '|';
                    row.appendChild(barLine);
                    const names = bar.chords.length
                        ? bar.chords.map(placed => chordName(placed.chord, barAt(placed.tick)))
                        : bar.sounding ? [chordName(bar.sounding, barAt(bar.startTick))] : [];
                    const cell = wordCell(names.join(' '), '', bar.startTick);
                    cell.classList.add('sheet-chord-bar');
                    row.appendChild(cell);
                    const timelineBar = barAt(bar.startTick);
                    marks.push({ startTick: bar.startTick, endTick: timelineBar.startTick + timelineBar.ticks, element: cell });
                });
                const closing = document.createElement('span');
                closing.className = 'sheet-barline';
                closing.textContent = '|';
                row.appendChild(closing);
            }
            wrap.appendChild(row);
        }
        wrap.style.fontSize = `${Math.round(scale * 100)}%`;
        host.appendChild(wrap);
    }

    /** @param {string} chordText @param {string} text @param {number} tick */
    function wordCell(chordText, text, tick) {
        const cell = document.createElement('span');
        cell.className = 'sheet-word';
        cell.dataset.tick = String(tick);
        const chord = document.createElement('span');
        chord.className = 'sheet-word-chord';
        // A non-breaking space keeps the chord row's height on chordless words.
        chord.textContent = chordText || ' ';
        const word = document.createElement('span');
        word.className = 'sheet-word-text';
        word.textContent = text || ' ';
        cell.append(chord, word);
        cell.addEventListener('click', () => config.onSeek(tick));
        return cell;
    }

    /** @param {number} tick */
    function barAt(tick) {
        let found = timeline[0];
        for (const bar of timeline) {
            if (bar.startTick <= tick) found = bar;
            else break;
        }
        return found;
    }

    //-------------------------------------------------------------------
    // L2 / L3: staves
    //-------------------------------------------------------------------

    /**
     * @param {LeadSheet} shown
     * @param {number} lineWidth unscaled
     */
    function renderStaves(shown, lineWidth) {
        const VF = Vex.Flow;
        const piano = shown.level === 'L3';
        const melodyMidis = shown.melody.map(note => note.midi);
        // Low (men's) melodies are written an octave up under a treble-8vb clef.
        const sortedMelody = [...melodyMidis].sort((a, b) => a - b);
        const median = sortedMelody[Math.floor(sortedMelody.length / 2)];
        const vocalShift = median < 60 ? 12 : 0;
        const { vocal, right, left } = notateSheet(shown, timeline);
        const syllables = new Map(shown.lyrics.map(syllable => [startOf(syllable), syllable]));
        const spans = chordSpans(shown, timeline);

        const drawn = drawnBars(shown, timeline, { vocal, right, left });
        drawnList = drawn;
        const barWidths = drawn.map(bar => ({
            number: bar.number,
            minWidth: bar.barCount > 1
                ? multiRestMinWidth(bar, spans, bar.number === timeline[0].number)
                : barMinWidth(bar, vocal, right, left, syllables, spans)
        }));
        const keyWidth = Math.abs(keyAccidentalCount(timeline[0].key)) * 10;
        const opening = 44 + keyWidth + BRACE_ROOM * (piano ? 1 : 0);
        const available = lineWidth - SYSTEM_SIDE_PAD * 2;
        const groups = packSystems(barWidths, available, opening + 30);
        /** @type {Map<string, any>} */
        const tieFrom = new Map();
        /** The syllable still being sung where a system ends (its extender continues on the next). */
        const held = { syllable: /** @type {import('./sheet-model.js').SheetSyllable | null} */ (null) };
        groups.forEach((numbers, index) => {
            const bars = numbers.map(number => /** @type {DrawnBar} */ (drawn.find(bar => bar.number === number)));
            renderSystem({
                VF, bars, first: index === 0, last: index === groups.length - 1, piano, vocal, right, left,
                vocalShift, syllables, spans, lineWidth, available, opening, barWidths, tieFrom, held
            });
        });
    }

    /** @param {{ bar: number, tick: number }} position */
    function startOf(position) {
        return /** @type {TimelineBar} */ (timeline.find(bar => bar.number === position.bar)).startTick + position.tick;
    }

    /** @param {{ root: number, type: string }} key sharps positive, flats negative */
    function keyAccidentalCount(key) {
        const major = key.type === 'minor' ? (key.root + 3) % 12 : key.root;
        // Circle of fifths position of each major key's pitch class.
        return [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5][major];
    }

    /**
     * Minimum width of a multi-bar rest: room for the bar itself, any chord
     * opening it, and any mid-piece key or meter signature drawn inside it.
     * @param {DrawnBar} bar
     * @param {Array<{ chord: import('./sheet-model.js').SheetChord, startTick: number }>} spans
     * @param {boolean} isFirstOfSheet
     */
    function multiRestMinWidth(bar, spans, isFirstOfSheet) {
        const span = spans.find(candidate => candidate.startTick === bar.startTick);
        const chordWidth = span ? measure(chordName(span.chord, bar), 'chord') + 16 : 0;
        const sigWidth = isFirstOfSheet ? 0
            : (bar.keyChanged ? Math.abs(keyAccidentalCount(bar.key)) * 10 + 14 : 0) + (bar.meterChanged ? 28 : 0);
        return Math.max(MULTI_REST_WIDTH, chordWidth) + sigWidth;
    }

    /**
     * Minimum width of a bar, from the same column spacing the drawing
     * uses, with estimated glyph widths (VexFlow measures them only once
     * the notes exist).
     * @param {TimelineBar} bar
     * @param {Map<number, NotationToken[]>} vocal
     * @param {Array<Map<number, NotationToken[]>>} right
     * @param {Array<Map<number, NotationToken[]>>} left
     * @param {Map<number, import('./sheet-model.js').SheetSyllable>} syllables
     * @param {Array<{ chord: import('./sheet-model.js').SheetChord, startTick: number }>} spans
     */
    function barMinWidth(bar, vocal, right, left, syllables, spans) {
        /** @type {Map<number, number>} start tick -> estimated glyph width */
        const glyphs = new Map();
        /** @param {NotationToken[] | undefined} tokens */
        const add = tokens => (tokens || []).forEach(token => {
            if (token.kind === 'space') return;
            const width = 14 + token.value.dots * 6 + (token.kind === 'note' ? 6 : 0);
            glyphs.set(token.startTick, Math.max(glyphs.get(token.startTick) || 0, width));
        });
        add(vocal.get(bar.number));
        right.forEach(layer => add(layer.get(bar.number)));
        left.forEach(layer => add(layer.get(bar.number)));
        const columns = [...glyphs.entries()].sort((a, b) => a[0] - b[0])
            .map(([tick, glyph]) => columnAt(tick, glyph, vocal.get(bar.number) || [], syllables, spans, bar));
        const spacing = spaceColumns(columns, bar.startTick + bar.ticks);
        return spacing.lead + spacing.spaces.reduce((sum, space) => sum + space, 0) + 16;
    }

    /**
     * @typedef {{ tick: number, glyph: number, lyric: number, chord: number }} Column
     */

    /**
     * @param {number} tick @param {number} glyph @param {NotationToken[]} vocalTokens
     * @param {Map<number, import('./sheet-model.js').SheetSyllable>} syllables
     * @param {Array<{ chord: import('./sheet-model.js').SheetChord, startTick: number }>} spans
     * @param {TimelineBar} bar
     * @returns {Column}
     */
    function columnAt(tick, glyph, vocalTokens, syllables, spans, bar) {
        const sung = vocalTokens.some(token => token.kind === 'note' && token.startTick === tick && !token.tieFromPrevious);
        const syllable = sung ? syllables.get(tick) : undefined;
        const span = spans.find(candidate => candidate.startTick === tick);
        return {
            tick,
            glyph,
            lyric: syllable ? measure(lyricText(syllable), 'lyric') : 0,
            chord: span ? measure(chordName(span.chord, bar), 'chord') : 0
        };
    }

    /** @param {import('./sheet-model.js').SheetSyllable} syllable */
    function lyricText(syllable) {
        return syllable.text + (syllable.hyphenToNext ? ' -' : '');
    }

    /**
     * Distances between note columns: a duration-based base width, room
     * for each glyph, and enough room that neighboring lyrics (centered
     * on their notes) and chord names (starting at theirs) never touch.
     * `lead` is room before the first column for a wide first syllable.
     * @param {Column[]} columns sorted by tick
     * @param {number} barEnd
     */
    function spaceColumns(columns, barEnd) {
        const spaces = columns.map((column, index) => {
            const next = index + 1 < columns.length ? columns[index + 1].tick : barEnd;
            return Math.max(12 + 26 * Math.sqrt((next - column.tick) / 24), column.glyph + 8);
        });
        /** @param {number} from @param {number} to @param {number} need columns from..to-1 (to = bar end) */
        const require = (from, to, need) => {
            let sum = 0;
            for (let i = from; i < to; i++) sum += spaces[i];
            if (sum >= need || to <= from) return;
            const extra = (need - sum) / (to - from);
            for (let i = from; i < to; i++) spaces[i] += extra;
        };
        /** @param {'lyric' | 'chord'} kind @param {(width: number) => number} before @param {(a: number, b: number) => number} between @param {(width: number) => number} after */
        const separate = (kind, before, between, after) => {
            const marked = columns.map((column, index) => ({ index, width: column[kind] })).filter(entry => entry.width > 0);
            marked.forEach((entry, k) => {
                const next = marked[k + 1];
                if (next) require(entry.index, next.index, between(entry.width, next.width));
                else require(entry.index, columns.length, after(entry.width));
            });
            return marked.length ? before(marked[0].width) : 0;
        };
        const lyricLead = separate('lyric', width => Math.max(0, width / 2 - 10), (a, b) => a / 2 + b / 2 + 10, width => width / 2 + 6);
        separate('chord', () => 0, a => a + 12, width => width + 8);
        return { lead: lyricLead, spaces };
    }

    /** @type {CanvasRenderingContext2D | null} */
    let measureContext = null;

    /**
     * Unscaled text width in the font the text layer uses.
     * @param {string} text @param {'lyric' | 'chord'} kind
     */
    function measure(text, kind) {
        if (!measureContext) {
            measureContext = document.createElement('canvas').getContext('2d');
            if (!measureContext) throw new Error('No 2D canvas context for measuring text');
        }
        const family = getComputedStyle(host).fontFamily;
        measureContext.font = kind === 'chord' ? `700 ${16.1}px ${family}` : `${14.7}px ${family}`;
        return measureContext.measureText(text).width;
    }

    /**
     * @param {{
     *   VF: any, bars: DrawnBar[], first: boolean, last: boolean, piano: boolean,
     *   vocal: Map<number, NotationToken[]>, right: Array<Map<number, NotationToken[]>>, left: Array<Map<number, NotationToken[]>>,
     *   vocalShift: number, syllables: Map<number, import('./sheet-model.js').SheetSyllable>,
     *   spans: Array<{ chord: import('./sheet-model.js').SheetChord, startTick: number, endTick: number }>,
     *   lineWidth: number, available: number, opening: number,
     *   barWidths: Array<{ number: number, minWidth: number }>, tieFrom: Map<string, any>,
     *   held: { syllable: import('./sheet-model.js').SheetSyllable | null }
     * }} args
     */
    function renderSystem(args) {
        const { VF, bars, piano, vocalShift } = args;
        const systemStart = bars[0].startTick;
        const lastBar = bars[bars.length - 1];
        const systemEnd = lastBar.startTick + lastBar.ticks;
        const keyFrameRoot = 60 + bars[0].key.root;
        const scaleType = bars[0].key.type;

        // Vertical room from the notes this system actually holds.
        const vocalSteps = collectSteps(args.vocal, bars, vocalShift, keyFrameRoot, scaleType);
        const rightSteps = args.right.flatMap(layer => collectSteps(layer, bars, 0, keyFrameRoot, scaleType));
        const leftSteps = args.left.flatMap(layer => collectSteps(layer, bars, 0, keyFrameRoot, scaleType));
        const hasSection = sheet !== null && sheet.sections.some(section => bars.some(bar => bar.number === section.bar));
        let y = hasSection ? SECTION_ROW : 4;
        const chordBaseline = y + CHORD_ROW - 6;
        y += CHORD_ROW;
        // Tuplet brackets sit above the stems, between the staff and the chord row.
        const hasTuplets = bars.some(bar => (args.vocal.get(bar.number) || []).some(token => token.value.tuplet));
        const hasMultiRest = bars.some(bar => bar.barCount > 1);
        // Tuplet brackets and multi-bar rest counts share the band above the staff.
        const band = Math.max(hasTuplets ? TUPLET_ROOM : 0, hasMultiRest ? MULTI_REST_ROOM : 0);
        const vocalTop = y + above(vocalSteps, TREBLE_BOTTOM_STEP + STAFF_STEPS, 6) + band;
        const vocalBottom = vocalTop + 4 * LINE_SPACE;
        const lyricTop = vocalBottom + below(vocalSteps, TREBLE_BOTTOM_STEP, 10);
        y = lyricTop + LYRIC_ROW;
        let trebleTop = 0;
        let bassTop = 0;
        if (piano) {
            trebleTop = y + PIANO_GAP / 2 + above(rightSteps, TREBLE_BOTTOM_STEP + STAFF_STEPS, 0) + (hasMultiRest ? MULTI_REST_ROOM : 0);
            const trebleBottom = trebleTop + 4 * LINE_SPACE;
            bassTop = trebleBottom + Math.max(PIANO_GAP, below(rightSteps, TREBLE_BOTTOM_STEP, 0) + above(leftSteps, BASS_BOTTOM_STEP + STAFF_STEPS, 0));
            y = bassTop + 4 * LINE_SPACE + below(leftSteps, BASS_BOTTOM_STEP, 10);
        }
        const height = Math.ceil(y + 6);

        const element = document.createElement('div');
        element.className = 'sheet-system';
        element.style.height = `${Math.ceil(height * scale)}px`;
        const svgHost = document.createElement('div');
        svgHost.className = 'sheet-system-svg';
        element.appendChild(svgHost);
        host.appendChild(element);

        const renderer = new VF.Renderer(svgHost, VF.Renderer.Backends.SVG);
        renderer.resize(Math.ceil(args.lineWidth * scale), Math.ceil(height * scale));
        const context = renderer.getContext();
        context.scale(scale, scale);

        // Bar widths: opening on the first bar, the rest stretched to the line.
        const mins = bars.map(bar => /** @type {{ minWidth: number }} */ (args.barWidths.find(entry => entry.number === bar.number)).minWidth);
        const total = mins.reduce((sum, width) => sum + width, 0);
        const room = args.available - args.opening;
        const stretch = args.last && total < room * 0.6 ? 1 : room / total;
        let x = SYSTEM_SIDE_PAD + (piano ? BRACE_ROOM : 0);
        /** @type {TickX[]} */
        const ticks = [];
        /** @type {Array<{ startTick: number, endTick: number, element: Element | null, kind: string }>} */
        const pendingMarks = [];
        /** @type {any[]} */
        const lyricsToPlace = [];
        /** @type {Array<{ token: NotationToken, x: number }>} */
        const sung = [];

        bars.forEach((bar, barIndex) => {
            const opening = barIndex === 0;
            const width = mins[barIndex] * stretch + (opening ? args.opening - (piano ? BRACE_ROOM : 0) : 0);
            const keySpec = NotationSpelling.vexKeySignature(keyRootName(bar.key), bar.key.type);
            const showTime = bar.meterChanged;
            const showKey = opening || bar.keyChanged;
            /** @param {number} top @param {string} clef @param {string | undefined} annotation */
            const makeStave = (top, clef, annotation) => {
                const stave = new VF.Stave(x, top - 4 * LINE_SPACE, width, { space_above_staff_ln: 4 });
                if (opening) stave.addClef(clef, 'default', annotation);
                if (showKey) stave.addKeySignature(keySpec);
                if (showTime) stave.addTimeSignature(`${bar.meter.numerator}/${bar.meter.denominator}`);
                return stave;
            };
            const vocalStave = makeStave(vocalTop, 'treble', vocalShift ? '8vb' : undefined);
            const trebleStave = piano ? makeStave(trebleTop, 'treble', undefined) : null;
            const bassStave = piano ? makeStave(bassTop, 'bass', undefined) : null;
            if (opening) vocalStave.setMeasure(bar.number);
            const staves = [vocalStave, trebleStave, bassStave].filter(Boolean);
            const noteStart = Math.max(...staves.map(stave => stave.getNoteStartX()));
            staves.forEach(stave => stave.setNoteStartX(noteStart));
            staves.forEach(stave => stave.setContext(context).draw());
            if (opening && piano) {
                new VF.StaveConnector(trebleStave, bassStave).setType(VF.StaveConnector.type.BRACE).setContext(context).draw();
                new VF.StaveConnector(trebleStave, bassStave).setType(VF.StaveConnector.type.SINGLE_LEFT).setContext(context).draw();
            }
            if (piano) new VF.StaveConnector(trebleStave, bassStave).setType(VF.StaveConnector.type.SINGLE_RIGHT).setContext(context).draw();
            if (bar.barCount > 1) {
                staves.forEach(stave => new VF.MultiMeasureRest(bar.barCount, {
                    number_of_measures: bar.barCount,
                    number_glyph_point: MULTI_REST_NUMBER_POINT,
                    show_number: stave !== bassStave
                }).setStave(stave).setContext(context).draw());
                // Record the collapsed vocal rest so lyric extenders close before it.
                for (const token of args.vocal.get(bar.number) || []) {
                    sung.push({ token, x: noteStart });
                }
                ticks.push({ tick: bar.startTick, x: noteStart - 4 });
                ticks.push({ tick: bar.startTick + bar.ticks, x: vocalStave.getX() + vocalStave.getWidth() - 4 });
                x += width;
                return;
            }

            /** @type {Array<{ stave: any, clef: string, shift: number, layers: Array<NotationToken[]>, kind: string }>} */
            const parts = [{ stave: vocalStave, clef: 'treble', shift: vocalShift, layers: [args.vocal.get(bar.number) || []], kind: 'vocal' }];
            if (piano) {
                parts.push({ stave: trebleStave, clef: 'treble', shift: 0, layers: args.right.map(layer => layer.get(bar.number) || []), kind: 'piano' });
                parts.push({ stave: bassStave, clef: 'bass', shift: 0, layers: args.left.map(layer => layer.get(bar.number) || []), kind: 'piano' });
            }
            const formatter = new VF.Formatter();
            /** @type {any[]} */
            const allVoices = [];
            /** @type {Array<{ voice: any, stave: any, beams: any[], tuplets: any[], notes: Array<{ note: any, token: NotationToken }>, kind: string }>} */
            const drawn = [];
            for (const part of parts) {
                const partVoices = [];
                part.layers.forEach((tokens, layerIndex) => {
                    const notes = tokens.map(token => ({ note: makeTickable(VF, token, part.clef, part.shift, keyFrameRoot, scaleType, part.layers.length > 1 ? layerIndex : -1), token }));
                    // Every voice of the bar declares the same length, which is all the
                    // formatter compares; SOFT mode leaves the exact sum to sheet-model.
                    const voice = new VF.Voice({ num_beats: bar.ticks / 3, beat_value: 32 });
                    voice.setMode(VF.Voice.Mode.SOFT);
                    voice.addTickables(notes.map(entry => entry.note));
                    const tuplets = makeTuplets(VF, notes);
                    const beams = VF.Beam.generateBeams(notes.filter(entry => entry.token.kind === 'note').map(entry => entry.note),
                        { groups: beamGroups(VF, bar.meter), maintain_stem_directions: part.layers.length > 1 });
                    partVoices.push(voice);
                    drawn.push({ voice, stave: part.stave, beams, tuplets, notes, kind: part.kind });
                });
                VF.Accidental.applyAccidentals(partVoices, keySpec);
                formatter.joinVoices(partVoices);
                allVoices.push(...partVoices);
            }
            const formatWidth = Math.max(10, vocalStave.getNoteEndX() - noteStart - 12);
            formatter.format(allVoices, formatWidth);
            placeColumns(drawn, bar, args.syllables, args.spans, formatWidth);
            for (const entry of drawn) {
                entry.voice.draw(context, entry.stave);
                entry.beams.forEach(beam => {
                    context.openGroup('beam');
                    beam.setContext(context).draw();
                    context.closeGroup();
                });
                entry.tuplets.forEach(tuplet => tuplet.setContext(context).draw());
                for (const { note, token } of entry.notes) {
                    if (token.kind !== 'note') continue;
                    const key = `${entry.kind}:${token.eventId}`;
                    if (token.tieFromPrevious) {
                        const previous = args.tieFrom.get(key);
                        const indices = token.midis.map((_, i) => i);
                        if (previous && previous.system === element) {
                            new VF.StaveTie({ first_note: previous.note, last_note: note, first_indices: indices, last_indices: indices }).setContext(context).draw();
                        } else if (previous) {
                            new VF.StaveTie({ first_note: null, last_note: note, first_indices: indices, last_indices: indices }).setContext(context).draw();
                            previous.drawOpen();
                        }
                    }
                    if (token.tieToNext) {
                        const indices = token.midis.map((_, i) => i);
                        args.tieFrom.set(key, {
                            note, system: element,
                            drawOpen: () => new VF.StaveTie({ first_note: note, last_note: null, first_indices: indices, last_indices: indices }).setContext(context).draw()
                        });
                    }
                    const group = note.getAttribute('el');
                    if (group) {
                        pendingMarks.push({ startTick: token.startTick, endTick: token.startTick + token.ticks, element: group, kind: entry.kind });
                    }
                    if (entry.kind === 'vocal') ticks.push({ tick: token.startTick, x: noteCenterX(note) });
                }
                if (entry.kind === 'vocal') {
                    for (const { note, token } of entry.notes) {
                        if (token.kind === 'rest') ticks.push({ tick: token.startTick, x: noteCenterX(note) });
                        sung.push({ token, x: noteCenterX(note) });
                        const syllable = token.kind === 'note' && !token.tieFromPrevious ? args.syllables.get(token.startTick) : undefined;
                        if (syllable) lyricsToPlace.push({ syllable, x: noteCenterX(note) });
                    }
                }
            }
            ticks.push({ tick: bar.startTick, x: noteStart - 4 });
            ticks.push({ tick: bar.startTick + bar.ticks, x: vocalStave.getX() + vocalStave.getWidth() - 4 });
            x += width;
        });
        ticks.sort((a, b) => a.tick - b.tick || a.x - b.x);
        const dedup = ticks.filter((entry, index) => index === 0 || entry.tick !== ticks[index - 1].tick);
        const tickToX = (/** @type {number} */ tick) => xAtTick(dedup, tick);

        // Text layers: sections, chords, lyrics.
        const textLayer = document.createElement('div');
        textLayer.className = 'sheet-system-text';
        textLayer.style.fontSize = `${Math.round(scale * 100)}%`;
        if (sheet) {
            for (const section of sheet.sections) {
                const bar = bars.find(candidate => candidate.number === section.bar);
                if (!bar) continue;
                placeText(textLayer, 'sheet-section-label', section.label, tickToX(bar.startTick), SECTION_ROW - 5, 'left');
            }
        }
        for (const span of args.spans) {
            if (span.startTick < systemStart || span.startTick >= systemEnd) continue;
            const label = placeText(textLayer, 'sheet-chord', chordName(span.chord, barAt(span.startTick)), tickToX(span.startTick), chordBaseline, 'left');
            label.dataset.tick = String(span.startTick);
            pendingMarks.push({ startTick: span.startTick, endTick: span.endTick, element: label, kind: 'chord' });
        }
        lyricsToPlace.forEach(entry => {
            placeText(textLayer, 'sheet-lyric', lyricText(entry.syllable), entry.x, lyricTop + LYRIC_ROW - 6, 'center');
        });
        for (const extender of extenderLines(sung, args.syllables, args.held)) {
            const line = document.createElement('span');
            line.className = 'sheet-extender';
            line.style.left = `${extender.fromX * scale}px`;
            line.style.top = `${(lyricTop + LYRIC_ROW - 7) * scale}px`;
            line.style.width = `${(extender.toX - extender.fromX) * scale}px`;
            textLayer.appendChild(line);
        }
        element.appendChild(textLayer);

        const canvas = document.createElement('canvas');
        canvas.className = 'sheet-trace';
        canvas.width = Math.ceil(args.lineWidth * scale * devicePixelRatio);
        canvas.height = Math.ceil(height * scale * devicePixelRatio);
        canvas.style.width = `${Math.ceil(args.lineWidth * scale)}px`;
        canvas.style.height = `${Math.ceil(height * scale)}px`;
        element.appendChild(canvas);

        const cursor = document.createElement('div');
        cursor.className = 'sheet-cursor';
        cursor.hidden = true;
        cursor.style.height = `${Math.ceil(height * scale)}px`;
        element.appendChild(cursor);

        element.addEventListener('click', event => {
            const rect = element.getBoundingClientRect();
            const unscaledX = (event.clientX - rect.left) / scale;
            config.onSeek(seekBarStartTick(timeline, dedup, systemEnd, unscaledX));
        });

        const vocalBottomLine = vocalBottom;
        systems.push({
            element, canvas, cursor,
            startTick: systemStart, endTick: systemEnd, ticks: dedup,
            vocalStepToY: step => vocalBottomLine - (step - TREBLE_BOTTOM_STEP) * HALF_SPACE,
            writtenShift: vocalShift,
            height, width: args.lineWidth
        });
        pendingMarks.forEach(mark => { if (mark.element) marks.push({ startTick: mark.startTick, endTick: mark.endTick, element: mark.element }); });
    }

    /**
     * Replaces the formatter's spacing with spaceColumns: VexFlow spaces
     * by glyphs and durations only, so lyrics and chord names collided.
     * @param {Array<{ notes: Array<{ note: any, token: NotationToken }>, kind: string }>} drawn
     * @param {TimelineBar} bar
     * @param {Map<number, import('./sheet-model.js').SheetSyllable>} syllables
     * @param {Array<{ chord: import('./sheet-model.js').SheetChord, startTick: number }>} spans
     * @param {number} width
     */
    function placeColumns(drawn, bar, syllables, spans, width) {
        /** @type {Map<any, number>} tick context -> start tick */
        const contexts = new Map();
        for (const entry of drawn) {
            for (const { note, token } of entry.notes) {
                const context = note.getTickContext();
                const known = contexts.get(context);
                if (known === undefined || token.startTick < known) contexts.set(context, token.startTick);
            }
        }
        const vocalTokens = drawn.filter(entry => entry.kind === 'vocal').flatMap(entry => entry.notes.map(item => item.token));
        const ordered = [...contexts.entries()].sort((a, b) => a[1] - b[1]);
        const columns = ordered.map(([context, tick]) => columnAt(tick, context.getWidth(), vocalTokens, syllables, spans, bar));
        const spacing = spaceColumns(columns, bar.startTick + bar.ticks);
        const total = spacing.lead + spacing.spaces.reduce((sum, space) => sum + space, 0);
        const factor = width / total;
        let at = spacing.lead * factor;
        ordered.forEach(([context], index) => {
            context.setX(at);
            at += spacing.spaces[index] * factor;
        });
    }

    /**
     * Extender lines: a word-final syllable sung over more than one note
     * (a melisma, or a note tied on) gets a line from the end of the word
     * to the last of its notes. A syllable still held at the end of a
     * system continues on the next one (`held` carries it).
     * @param {Array<{ token: NotationToken, x: number }>} sung vocal tokens in order
     * @param {Map<number, import('./sheet-model.js').SheetSyllable>} syllables
     * @param {{ syllable: import('./sheet-model.js').SheetSyllable | null }} held
     */
    function extenderLines(sung, syllables, held) {
        /** @type {Array<{ fromX: number, toX: number }>} */
        const lines = [];
        /** @type {{ fromX: number, toX: number, notes: number, continued: boolean, syllable: import('./sheet-model.js').SheetSyllable } | null} */
        let open = null;
        let current = held.syllable;
        const close = () => {
            if (open && (open.notes > 1 || open.continued) && !open.syllable.hyphenToNext && open.toX - open.fromX > 4) {
                lines.push({ fromX: open.fromX, toX: open.toX });
            }
            open = null;
        };
        for (const { token, x } of sung) {
            if (token.kind !== 'note') {
                close();
                current = null;
                continue;
            }
            const syllable = token.tieFromPrevious ? undefined : syllables.get(token.startTick);
            if (syllable) {
                close();
                current = syllable;
                open = { fromX: x + measure(lyricText(syllable), 'lyric') / 2 + 3, toX: x, notes: 1, continued: false, syllable };
                continue;
            }
            if (!current) continue;
            if (!open) open = { fromX: x - 10, toX: x, notes: 0, continued: true, syllable: current };
            open.toX = x + 6;
            open.notes++;
        }
        // A note tied over the system's end keeps its syllable sounding past the edge.
        const last = sung[sung.length - 1];
        if (open && last && last.token.kind === 'note' && last.token.tieToNext) {
            open.continued = true;
            open.toX = Math.max(open.toX, last.x + 14);
        }
        close();
        held.syllable = current;
        return lines;
    }

    /**
     * @param {HTMLElement} layer @param {string} className @param {string} text
     * @param {number} x @param {number} baseline @param {'left' | 'center'} align
     */
    function placeText(layer, className, text, x, baseline, align) {
        const label = document.createElement('span');
        label.className = `${className} sheet-text-${align}`;
        label.textContent = text;
        label.style.left = `${x * scale}px`;
        label.style.top = `${baseline * scale}px`;
        layer.appendChild(label);
        return label;
    }

    /**
     * @param {Map<number, NotationToken[]>} line
     * @param {TimelineBar[]} bars
     * @param {number} shift
     * @param {number} rootMidi
     * @param {string} scaleType
     */
    function collectSteps(line, bars, shift, rootMidi, scaleType) {
        /** @type {number[]} */
        const steps = [];
        for (const bar of bars) {
            for (const token of line.get(bar.number) || []) {
                for (const midi of token.midis) steps.push(NotationSpelling.staffStep(midi + shift, rootMidi, scaleType));
            }
        }
        return steps;
    }

    /** Room above a staff's top line for its highest note (and its stem). @param {number[]} steps @param {number} topStep @param {number} min */
    function above(steps, topStep, min) {
        if (!steps.length) return min;
        return Math.max(min, (Math.max(...steps) - topStep) * HALF_SPACE + 14);
    }

    /** Room below a staff's bottom line for its lowest note. @param {number[]} steps @param {number} bottomStep @param {number} min */
    function below(steps, bottomStep, min) {
        if (!steps.length) return min;
        return Math.max(min, (bottomStep - Math.min(...steps)) * HALF_SPACE + 14);
    }

    /**
     * @param {any} VF @param {NotationToken} token @param {string} clef @param {number} shift
     * @param {number} rootMidi @param {string} scaleType @param {number} layer -1 for a single-voice staff
     */
    function makeTickable(VF, token, clef, shift, rootMidi, scaleType, layer) {
        const duration = token.value.duration + 'd'.repeat(token.value.dots);
        if (token.kind === 'space') return new VF.GhostNote({ duration });
        if (token.kind === 'rest') {
            const rest = new VF.StaveNote({
                keys: [clef === 'bass' ? 'd/3' : 'b/4'],
                duration: token.fullBar ? 'wr' : `${duration}r`,
                clef,
                align_center: token.fullBar
            });
            // A whole rest fills any bar; its ticks follow the bar so spacing does too.
            if (token.fullBar) rest.setIntrinsicTicks(token.ticks / 3 * (VF.RESOLUTION / 32));
            else for (let i = 0; i < token.value.dots; i++) rest.addDotToAll();
            return rest;
        }
        const keys = token.midis.map(midi => NotationSpelling.midiToVexKeyForScale(midi + shift, rootMidi, scaleType));
        /** @type {Record<string, any>} */
        const struct = { keys, duration, clef, auto_stem: layer < 0 };
        if (layer >= 0) struct.stem_direction = layer === 0 ? 1 : -1;
        const note = new VF.StaveNote(struct);
        for (let i = 0; i < token.value.dots; i++) note.addDotToAll();
        return note;
    }

    /**
     * Consecutive triplet tokens grouped three at a time (or what is left).
     * @param {any} VF @param {Array<{ note: any, token: NotationToken }>} notes
     */
    function makeTuplets(VF, notes) {
        /** @type {any[]} */
        const tuplets = [];
        /** @type {any[]} */
        let run = [];
        let runTicks = 0;
        const flush = () => {
            if (run.length) tuplets.push(new VF.Tuplet(run, { num_notes: 3, notes_occupied: 2, bracketed: true }));
            run = [];
            runTicks = 0;
        };
        for (const { note, token } of notes) {
            if (!token.value.tuplet) { flush(); continue; }
            run.push(note);
            runTicks += token.ticks;
            // Three triplet eighths fill one quarter: close the group there.
            if (runTicks % 24 === 0 && run.length >= 3) flush();
        }
        flush();
        return tuplets;
    }

    /** Beam by beat from sheet-model, so beams and notation never disagree. @param {any} VF @param {{ numerator: number, denominator: number }} meter */
    function beamGroups(VF, meter) {
        const beat = beatFraction(meter);
        return [new VF.Fraction(beat.numerator, beat.denominator)];
    }

    /** @param {any} note */
    function noteCenterX(note) {
        return note.getAbsoluteX() + (note.getGlyphWidth ? note.getGlyphWidth() / 2 : 5);
    }


    //-------------------------------------------------------------------
    // Cursor, highlight, trace
    //-------------------------------------------------------------------

    /**
     * Moves the cursor and the sounding highlight to a tick; null hides them.
     * @param {number | null} tick
     * @param {{ follow: boolean }} options
     */
    function setPosition(tick, options) {
        lit.forEach(element => element.classList.remove('sheet-sounding'));
        lit = [];
        systems.forEach(system => { system.cursor.hidden = true; });
        if (tick === null) return;
        for (const mark of marks) {
            if (mark.startTick <= tick && tick < mark.endTick) {
                mark.element.classList.add('sheet-sounding');
                lit.push(mark.element);
            }
        }
        const system = systemAt(tick);
        if (system) {
            system.cursor.hidden = false;
            system.cursor.style.left = `${xAtTick(system.ticks, tick) * scale}px`;
            if (options.follow) followElement(system.element);
        } else if (options.follow && lit.length) {
            followElement(/** @type {HTMLElement} */ (lit[0]));
        }
    }

    /** @param {HTMLElement} element */
    function followElement(element) {
        const rect = element.getBoundingClientRect();
        const margin = window.innerHeight * 0.2;
        if (rect.top < margin || rect.bottom > window.innerHeight - margin) {
            element.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
    }

    /** @param {number} tick */
    function systemAt(tick) {
        return systems.find(system => system.startTick <= tick && tick < system.endTick)
            || (systems.length && tick >= systems[systems.length - 1].endTick ? systems[systems.length - 1] : null);
    }

    /** @param {TraceSample[]} samples */
    function setTrace(samples) {
        trace = samples;
        drawTrace();
    }

    function drawTrace() {
        for (const system of systems) {
            if (!system.canvas || !system.vocalStepToY) continue;
            const ctx = system.canvas.getContext('2d');
            if (!ctx) continue;
            const ratio = scale * devicePixelRatio;
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, system.canvas.width, system.canvas.height);
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            ctx.strokeStyle = '#1d4ed8';
            ctx.lineWidth = 2.5;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.beginPath();
            /** @type {TraceSample | null} */
            let previous = null;
            for (const sample of trace) {
                if (sample.tick < system.startTick || sample.tick >= system.endTick) { previous = null; continue; }
                const x = xAtTick(system.ticks, sample.tick);
                const step = NotationSpelling.continuousStaffStep(sample.midi + system.writtenShift, keyFrame.rootMidi, keyFrame.scaleType);
                const y = system.vocalStepToY(step);
                if (previous && sample.tick - previous.tick <= TRACE_BREAK_TICKS) ctx.lineTo(x, y);
                else ctx.moveTo(x, y);
                previous = sample;
            }
            ctx.stroke();
        }
    }

    return {
        render,
        setPosition,
        setTrace,
        /** Systems drawn (for tests and diagnostics). */
        systemCount: () => systems.length,
        /** Bars drawn at L2/L3, a multi-bar rest counting as one (for tests and diagnostics). */
        drawnBars: () => drawnList.map(bar => ({ number: bar.number, barCount: bar.barCount })),
        endTick: () => (timeline.length ? timelineEndTick(timeline) : 0)
    };
}
