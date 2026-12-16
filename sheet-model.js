// @ts-check
//-----------------------------------------------------------------------
// SHEET MODEL
// Pure functions from a validated lead-sheet document (lead-sheet.js) to
// what the Sheet page draws and plays: the bar timeline, the tempo map,
// transposition, notation tokens (notes, rests, ties, tuplets per bar),
// piano playback events, and the L1 chords-over-words lines. No DOM, no
// VexFlow, no audio: tests/test-sheet-model.js runs it in Node.
// docs/architecture.md, "The lead-sheet document".
//-----------------------------------------------------------------------

import { CHORD_QUALITIES, LEVELS, TICKS_PER_QUARTER, barTimeline as recordingTimeline, reduceToLevel, secondsAtTick, ticksPerBar } from './lead-sheet.js';
import { PART_RESTS_THROUGHOUT, harmonize, isHarmonyError } from './harmony.js';

/**
 * @typedef {{ numerator: number, denominator: number }} SheetMeter
 * @typedef {{ root: number, type: 'major' | 'minor' }} SheetKey
 * @typedef {{ bar: number, tick: number, root: number | null, quality: string, bass: number | null }} SheetChord
 * @typedef {{ bar: number, tick: number, text: string, hyphenToNext: boolean, lineEnd: boolean }} SheetSyllable
 * @typedef {{ id: string, bar: number, tick: number, durationTicks: number, midi: number }} SheetMelodyNote
 * @typedef {{ id: string, bar: number, tick: number, durationTicks: number, hand: 'left' | 'right', midis: number[] }} SheetHandEvent
 * @typedef {{
 *   format: string, version: number, level: 'L1' | 'L2' | 'L3',
 *   song: { title: string | null, artist: string | null },
 *   source: Record<string, any>, provenance: Record<string, any>,
 *   pickupTicks: number,
 *   bars: Array<{ number: number, startSeconds: number | null, endSeconds: number | null }>,
 *   meters: Array<{ bar: number } & SheetMeter>,
 *   keys: Array<{ bar: number } & SheetKey>,
 *   tempos: Array<{ bar: number, quarterNotesPerMinute: number }>,
 *   sections: Array<{ bar: number, label: string }>,
 *   chords: SheetChord[], lyrics: SheetSyllable[],
 *   melody: SheetMelodyNote[], accompaniment: SheetHandEvent[]
 * }} LeadSheet
 *
 * @typedef {{ number: number, startTick: number, ticks: number, meter: SheetMeter, key: SheetKey,
 *   meterChanged: boolean, keyChanged: boolean }} TimelineBar
 */

export const MIDI_MIN = 21;
export const MIDI_MAX = 108;
/** Key shifts reach every key within a tritone, so the piano never leaves its register. */
export const KEY_SHIFT_LIMIT = 6;
/** The sung line may move up to two octaves away from the piano. */
export const MELODY_OCTAVE_LIMIT = 2;

//-------------------------------------------------------------------
// Timeline
//-------------------------------------------------------------------

/**
 * Every bar with its absolute start tick, length, meter and key. Bar 0
 * (the pickup) takes the first meter; a change list's entry applies from
 * its bar on.
 * @param {LeadSheet} sheet
 * @returns {TimelineBar[]}
 */
export function barTimeline(sheet) {
    let cursor = 0;
    let meterIndex = 0;
    let keyIndex = 0;
    /** @type {TimelineBar | null} */
    let previous = null;
    return sheet.bars.map(bar => {
        while (meterIndex + 1 < sheet.meters.length && sheet.meters[meterIndex + 1].bar <= bar.number) meterIndex++;
        while (keyIndex + 1 < sheet.keys.length && sheet.keys[keyIndex + 1].bar <= bar.number) keyIndex++;
        const meterEntry = sheet.meters[meterIndex];
        const keyEntry = sheet.keys[keyIndex];
        const meter = { numerator: meterEntry.numerator, denominator: meterEntry.denominator };
        const key = { root: keyEntry.root, type: keyEntry.type };
        const ticks = bar.number === 0 ? sheet.pickupTicks : ticksPerBar(meter);
        /** @type {TimelineBar} */
        const entry = {
            number: bar.number,
            startTick: cursor,
            ticks,
            meter,
            key,
            meterChanged: previous === null || previous.meter.numerator !== meter.numerator
                || previous.meter.denominator !== meter.denominator,
            keyChanged: previous === null || previous.key.root !== key.root || previous.key.type !== key.type
        };
        cursor += ticks;
        previous = entry;
        return entry;
    });
}

/** @param {TimelineBar[]} timeline */
export function timelineEndTick(timeline) {
    const last = timeline[timeline.length - 1];
    return last.startTick + last.ticks;
}

/**
 * @param {TimelineBar[]} timeline
 * @param {number} barNumber
 */
export function barStartTick(timeline, barNumber) {
    const first = timeline[0].number;
    const bar = timeline[barNumber - first];
    if (!bar || bar.number !== barNumber) throw new Error(`bar ${barNumber} is not on the timeline`);
    return bar.startTick;
}

/**
 * The bar holding an absolute tick (the last bar for the end tick).
 * @param {TimelineBar[]} timeline
 * @param {number} tick
 */
export function barAtTick(timeline, tick) {
    let low = 0;
    let high = timeline.length - 1;
    while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (timeline[mid].startTick <= tick) low = mid;
        else high = mid - 1;
    }
    return timeline[low];
}

/**
 * @param {TimelineBar[]} timeline
 * @param {{ bar: number, tick: number }} position
 */
export function absoluteTick(timeline, position) {
    return barStartTick(timeline, position.bar) + position.tick;
}

//-------------------------------------------------------------------
// Tempo map (nominal timing; bar seconds of a recording are separate)
//-------------------------------------------------------------------

/**
 * Seconds for ticks under the sheet's tempo changes, at a playback speed
 * (1 = as written).
 * @param {LeadSheet} sheet
 * @param {TimelineBar[]} timeline
 * @param {number} speed
 */
export function tempoMap(sheet, timeline, speed) {
    if (!(speed > 0)) throw new Error(`tempoMap needs a positive speed, got ${speed}`);
    /** @type {Array<{ startTick: number, startSeconds: number, secondsPerTick: number }>} */
    const segments = [];
    let seconds = 0;
    sheet.tempos.forEach(tempo => {
        const startTick = barStartTick(timeline, tempo.bar);
        const previous = segments[segments.length - 1];
        if (previous) seconds = previous.startSeconds + (startTick - previous.startTick) * previous.secondsPerTick;
        segments.push({
            startTick,
            startSeconds: seconds,
            secondsPerTick: 60 / (tempo.quarterNotesPerMinute * TICKS_PER_QUARTER * speed)
        });
    });
    /** @param {number} tick */
    function segmentForTick(tick) {
        let found = segments[0];
        for (const segment of segments) {
            if (segment.startTick <= tick) found = segment;
            else break;
        }
        return found;
    }
    /** @param {number} tick */
    function tickToSeconds(tick) {
        const segment = segmentForTick(tick);
        return segment.startSeconds + (tick - segment.startTick) * segment.secondsPerTick;
    }
    /** @param {number} secondsValue */
    function secondsToTick(secondsValue) {
        let found = segments[0];
        for (const segment of segments) {
            if (segment.startSeconds <= secondsValue) found = segment;
            else break;
        }
        return found.startTick + (secondsValue - found.startSeconds) / found.secondsPerTick;
    }
    return {
        tickToSeconds,
        secondsToTick,
        /** Seconds per quarter note at a tick, for the count-in. @param {number} tick */
        secondsPerQuarterAt: tick => segmentForTick(tick).secondsPerTick * TICKS_PER_QUARTER,
        totalSeconds: tickToSeconds(timelineEndTick(timeline))
    };
}

//-------------------------------------------------------------------
// Transposition (a view setting: the document stays concert pitch)
//-------------------------------------------------------------------

/** @param {number} pitchClass @param {number} semitones */
function shiftPitchClass(pitchClass, semitones) {
    return ((pitchClass + semitones) % 12 + 12) % 12;
}

/**
 * How the view moves a song: the key shift moves everything (notes,
 * chords, keys); the melody octave moves only the sung line, so a low
 * voice can sing a high song an octave down while the piano stays put.
 * @typedef {{ keySemitones: number, melodyOctaves: number }} Transposition
 */

/** @type {Transposition} */
export const NO_TRANSPOSITION = Object.freeze({ keySemitones: 0, melodyOctaves: 0 });

/**
 * Whether a transposition is in bounds and keeps every pitch on the
 * piano (MIDI 21-108).
 * @param {LeadSheet} sheet
 * @param {Transposition} t
 */
export function transpositionFits(sheet, t) {
    if (!Number.isInteger(t.keySemitones) || !Number.isInteger(t.melodyOctaves)) return false;
    if (Math.abs(t.keySemitones) > KEY_SHIFT_LIMIT || Math.abs(t.melodyOctaves) > MELODY_OCTAVE_LIMIT) return false;
    const melodyShift = t.keySemitones + 12 * t.melodyOctaves;
    const inRange = (/** @type {number} */ midi) => midi >= MIDI_MIN && midi <= MIDI_MAX;
    return sheet.melody.every(note => inRange(note.midi + melodyShift))
        && sheet.accompaniment.every(event => event.midis.every(midi => inRange(midi + t.keySemitones)));
}

/**
 * The same sheet as the singer sees and hears it.
 * @param {LeadSheet} sheet
 * @param {Transposition} t
 * @returns {LeadSheet}
 */
export function transposeSheet(sheet, t) {
    if (!transpositionFits(sheet, t)) {
        throw new Error(`transposeSheet: key ${t.keySemitones}, melody octave ${t.melodyOctaves} does not fit this sheet`);
    }
    if (t.keySemitones === 0 && t.melodyOctaves === 0) return sheet;
    const key = t.keySemitones;
    const melodyShift = key + 12 * t.melodyOctaves;
    return {
        ...sheet,
        keys: sheet.keys.map(entry => ({ ...entry, root: shiftPitchClass(entry.root, key) })),
        chords: sheet.chords.map(chord => ({
            ...chord,
            root: chord.root === null ? null : shiftPitchClass(chord.root, key),
            bass: chord.bass === null ? null : shiftPitchClass(chord.bass, key)
        })),
        melody: sheet.melody.map(note => ({ ...note, midi: note.midi + melodyShift })),
        accompaniment: sheet.accompaniment.map(event => ({ ...event, midis: event.midis.map(midi => midi + key) }))
    };
}

/**
 * The transposition that puts the melody inside the singer's range: the
 * least overflow, then the smallest key shift (the song keeps its key
 * whenever an octave move alone fits), then the melody nearest the
 * middle of the range, then the smallest octave move. Null when the
 * sheet has no melody to fit.
 * @param {LeadSheet} sheet
 * @param {{ lowMidi: number, highMidi: number }} range
 * @returns {Transposition | null}
 */
export function fitTransposition(sheet, range) {
    if (!sheet.melody.length) return null;
    if (range.lowMidi >= range.highMidi) throw new Error(`fitTransposition needs low < high, got ${range.lowMidi}..${range.highMidi}`);
    const melodyMidis = sheet.melody.map(note => note.midi);
    const low = Math.min(...melodyMidis);
    const high = Math.max(...melodyMidis);
    const rangeCenter = (range.lowMidi + range.highMidi) / 2;
    /** @type {Transposition | null} */
    let best = null;
    /** @type {number[]} */
    let bestScore = [];
    for (let key = -KEY_SHIFT_LIMIT; key <= KEY_SHIFT_LIMIT; key++) {
        for (let octaves = -MELODY_OCTAVE_LIMIT; octaves <= MELODY_OCTAVE_LIMIT; octaves++) {
            const candidate = { keySemitones: key, melodyOctaves: octaves };
            if (!transpositionFits(sheet, candidate)) continue;
            const shift = key + 12 * octaves;
            const score = [
                Math.max(0, range.lowMidi - (low + shift)) + Math.max(0, (high + shift) - range.highMidi),
                Math.abs(key),
                Math.abs((low + high) / 2 + shift - rangeCenter),
                Math.abs(octaves)
            ];
            if (!best || lexicallyLess(score, bestScore)) {
                best = candidate;
                bestScore = score;
            }
        }
    }
    return best;
}

/** @param {number[]} a @param {number[]} b */
function lexicallyLess(a, b) {
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return a[i] < b[i];
    }
    return false;
}

//-------------------------------------------------------------------
// Notation tokens
//-------------------------------------------------------------------

/**
 * @typedef {{ ticks: number, duration: 'w' | 'h' | 'q' | '8' | '16' | '32', dots: number, tuplet: boolean }} NoteValue
 * @typedef {{
 *   kind: 'note' | 'rest' | 'space',
 *   bar: number, startTick: number, ticks: number,
 *   value: NoteValue, fullBar: boolean,
 *   midis: number[], eventId: string | null,
 *   tieToNext: boolean, tieFromPrevious: boolean
 * }} NotationToken
 * @typedef {{ id: string, startTick: number, durationTicks: number, midis: number[] }} LineEvent
 */

/** Written values, longest first; tuplets are triplets (three in the time of two). */
export const NOTE_VALUES = Object.freeze(/** @type {NoteValue[]} */ ([
    { ticks: 144, duration: 'w', dots: 1, tuplet: false },
    { ticks: 96, duration: 'w', dots: 0, tuplet: false },
    { ticks: 72, duration: 'h', dots: 1, tuplet: false },
    { ticks: 48, duration: 'h', dots: 0, tuplet: false },
    { ticks: 36, duration: 'q', dots: 1, tuplet: false },
    { ticks: 24, duration: 'q', dots: 0, tuplet: false },
    { ticks: 18, duration: '8', dots: 1, tuplet: false },
    { ticks: 16, duration: 'q', dots: 0, tuplet: true },
    { ticks: 12, duration: '8', dots: 0, tuplet: false },
    { ticks: 9, duration: '16', dots: 1, tuplet: false },
    { ticks: 8, duration: '8', dots: 0, tuplet: true },
    { ticks: 6, duration: '16', dots: 0, tuplet: false },
    { ticks: 4, duration: '16', dots: 0, tuplet: true },
    { ticks: 3, duration: '32', dots: 0, tuplet: false }
]));

/** @type {Map<number, NoteValue[] | null>} */
const splitCache = new Map([[0, []]]);

/**
 * A valid sheet whose rhythm the notation cannot write (a length of 1, 2
 * or 5 ticks somewhere: off the 32nd/triplet grid). It decides which
 * levels can be drawn (`writableLevel`), so it is a distinct type.
 */
export class NotationError extends Error {}

/** @param {number} ticks */
function unwritable(ticks) {
    return `${ticks}/24 of a beat cannot be written with notes down to 32nds and triplets`;
}

/**
 * Written values that add up to a length: fewest pieces, then fewest
 * tuplets, then the longest first piece. Throws NotationError for a
 * length no written value sum reaches (1, 2 and 5 ticks).
 * @param {number} ticks
 * @returns {NoteValue[]}
 */
export function splitTicks(ticks) {
    const pieces = splitOrNull(ticks);
    if (!pieces) throw new NotationError(unwritable(ticks));
    return pieces;
}

/** @param {number} ticks @returns {NoteValue[] | null} */
function splitOrNull(ticks) {
    const cached = splitCache.get(ticks);
    if (cached !== undefined) return cached;
    // Fill the table bottom-up so long lengths never recurse deeply.
    for (let n = 1; n <= ticks; n++) {
        if (splitCache.has(n)) continue;
        /** @type {NoteValue[] | null} */
        let best = null;
        for (const value of NOTE_VALUES) {
            if (value.ticks > n) continue;
            const rest = splitCache.get(n - value.ticks);
            if (!rest) continue;
            const candidate = [value, ...rest];
            if (!best || better(candidate, best)) best = candidate;
        }
        splitCache.set(n, best);
    }
    return splitCache.get(ticks) ?? null;
}

/** @param {NoteValue[]} a @param {NoteValue[]} b */
function better(a, b) {
    if (a.length !== b.length) return a.length < b.length;
    const tupletsA = a.filter(value => value.tuplet).length;
    const tupletsB = b.filter(value => value.tuplet).length;
    if (tupletsA !== tupletsB) return tupletsA < tupletsB;
    return a[0].ticks > b[0].ticks;
}

/**
 * One voice's notation, bar by bar: events become notes (split at
 * barlines and into written values, joined by ties), and the time between
 * them becomes rests (`gap: 'rest'`) or invisible spacers (`gap: 'space'`,
 * for a second voice on the same staff). Events must not overlap.
 * @param {LineEvent[]} events sorted by startTick
 * @param {TimelineBar[]} timeline
 * @param {'rest' | 'space'} gap
 * @param {string} part names the line in a NotationError ("melody", "left hand")
 * @returns {Map<number, NotationToken[]>} bar number -> tokens
 */
export function notateLine(events, timeline, gap, part) {
    /** @type {Map<number, NotationToken[]>} */
    const byBar = new Map();
    let eventIndex = 0;
    for (let i = 1; i < events.length; i++) {
        if (events[i].startTick < events[i - 1].startTick + events[i - 1].durationTicks) {
            throw new Error(`notateLine: event ${events[i].id} overlaps ${events[i - 1].id}`);
        }
    }
    for (const bar of timeline) {
        const barEnd = bar.startTick + bar.ticks;
        /** @type {NotationToken[]} */
        const tokens = [];
        let cursor = bar.startTick;
        /** @param {number} from @param {number} to */
        const pushGap = (from, to) => {
            if (to <= from) return;
            if (from === bar.startTick && to === barEnd && gap === 'rest' && bar.number !== 0) {
                tokens.push(makeToken('rest', bar.number, from, bar.ticks,
                    { ticks: bar.ticks, duration: 'w', dots: 0, tuplet: false }, true, [], null, false, false));
                return;
            }
            const pieces = gap === 'rest' ? restPieces(bar, from, to, part) : piecesBetween(bar, from, to, `${part} gap`);
            for (const piece of pieces) {
                tokens.push(makeToken(gap, bar.number, piece.at, piece.value.ticks, piece.value, false, [], null, false, false));
            }
        };
        while (eventIndex < events.length && events[eventIndex].startTick + events[eventIndex].durationTicks <= bar.startTick) {
            eventIndex++;
        }
        for (let i = eventIndex; i < events.length && events[i].startTick < barEnd; i++) {
            const event = events[i];
            const eventEnd = event.startTick + event.durationTicks;
            const from = Math.max(event.startTick, bar.startTick);
            const to = Math.min(eventEnd, barEnd);
            pushGap(cursor, from);
            const pieces = notePieces(bar, from, to, part);
            pieces.forEach((piece, index) => {
                const last = index === pieces.length - 1;
                tokens.push(makeToken('note', bar.number, piece.at, piece.value.ticks, piece.value, false, event.midis, event.id,
                    !last || eventEnd > barEnd,
                    index > 0 || event.startTick < bar.startTick));
            });
            cursor = to;
        }
        pushGap(cursor, barEnd);
        byBar.set(bar.number, tokens);
    }
    return byBar;
}

//-------------------------------------------------------------------
// Metric rules: written values that show the beat
//-------------------------------------------------------------------

/**
 * The beat a meter is felt in: the denominator's note in simple meters,
 * a dotted note in compound ones (6/8, 9/8, 12/8, 6/16 ...).
 * @param {SheetMeter} meter
 */
export function beatTicks(meter) {
    const unit = 96 / meter.denominator;
    return isCompound(meter) ? unit * 3 : unit;
}

/**
 * Engraving beam-group width in ticks, separate from `beatTicks` (counting
 * beats for rest and compound-note splitting). `/8` and `/16` meters whose
 * numerator is a multiple of 3 (including `3/8` and `3/16`) beam in threes;
 * other `/8` and `/16` meters beam in pairs (or the whole 1-unit bar);
 * `/4` and `/2` meters beam by the beat.
 * @param {SheetMeter} meter
 */
export function beamGroupTicks(meter) {
    const unit = 96 / meter.denominator;
    if (meter.denominator >= 8 && meter.numerator % 3 === 0) return unit * 3;
    if (meter.denominator >= 8) return Math.min(meter.numerator, 2) * unit;
    return unit;
}

/** @param {NotationToken} token */
function isBeamableToken(token) {
    return token.kind === 'note'
        && (token.value.duration === '8' || token.value.duration === '16' || token.value.duration === '32');
}

/**
 * Metric beam groups for one bar's tokens (arrays of token indices). Uses
 * each token's true position in the bar (honoring rests, spacers and pickup
 * offsets) and `beamGroupTicks(bar.meter)`.
 * @param {TimelineBar} bar
 * @param {NotationToken[]} tokens
 * @returns {number[][]}
 */
export function beamRuns(bar, tokens) {
    const groupTicks = beamGroupTicks(bar.meter);
    /** @type {number[][]} */
    const runs = [];
    /** @type {number[]} */
    let current = [];
    let currentGroup = -1;
    let tupletTicks = 0;
    const flush = () => {
        if (current.length > 1) runs.push(current);
        current = [];
        currentGroup = -1;
        tupletTicks = 0;
    };
    tokens.forEach((token, index) => {
        if (!isBeamableToken(token)) {
            flush();
            return;
        }
        const startPos = positionInBar(bar, token.startTick);
        const endPos = startPos + token.ticks;
        const startGroup = Math.floor(startPos / groupTicks);
        const endGroup = Math.floor((endPos - 1) / groupTicks);
        if (token.value.tuplet) {
            // Keep a consecutive triplet beamed on its own (never merged with
            // non-tuplet notes, so the tuplet numeral always matches its beam).
            if (tupletTicks === 0 && current.length > 0) flush();
            current.push(index);
            tupletTicks += token.ticks;
            const tupletSpan = token.value.duration === '16' ? 12 : 24;
            if (tupletTicks % tupletSpan === 0 && current.length >= 3) flush();
            return;
        }
        if (tupletTicks > 0) flush();
        if (endGroup !== startGroup) {
            // A non-tuplet note crossing a beam-group boundary stays unbeamed
            // so the beam never hides the beat.
            flush();
            return;
        }
        if (startGroup !== currentGroup) {
            flush();
            currentGroup = startGroup;
        }
        current.push(index);
    });
    flush();
    return runs;
}

/** @param {SheetMeter} meter */
function isCompound(meter) {
    return meter.denominator >= 8 && meter.numerator % 3 === 0 && meter.numerator > 3;
}

/**
 * Metric splitting refines readability and must never turn a writable
 * span into an unwritable fragment (1, 2 or 5 ticks). Drops only the
 * boundary next to an unwritable piece; if the whole span itself is
 * unwritable, one span remains for piecesBetween to reject loudly.
 * @param {Array<[number, number]>} spans contiguous non-empty spans
 * @returns {Array<[number, number]>}
 */
function keepWritableSpans(spans) {
    if (spans.length <= 1) return spans;
    /** @type {Array<[number, number]>} */
    const out = spans.map(([start, end]) => [start, end]);
    let i = 0;
    while (i < out.length && out.length > 1) {
        if (splitOrNull(out[i][1] - out[i][0])) { i++; continue; }
        if (i + 1 < out.length) {
            out[i][1] = out[i + 1][1];
            out.splice(i + 1, 1);
        } else {
            out[i - 1][1] = out[i][1];
            out.splice(i, 1);
            i--;
        }
    }
    return out;
}

/**
 * Where a tick sits within a full bar of the bar's meter. A pickup is the
 * end of a bar, so its beats count back from the barline after it.
 * @param {TimelineBar} bar
 * @param {number} tick
 */
function positionInBar(bar, tick) {
    return ticksPerBar(bar.meter) - bar.ticks + (tick - bar.startTick);
}

/** @param {TimelineBar} bar */
function isCommonTime(bar) {
    return bar.meter.numerator === 4 && bar.meter.denominator === 4;
}

/**
 * @param {TimelineBar} bar @param {number} from @param {number} to
 * @param {string} what names the span in a NotationError
 * @returns {Array<{ at: number, value: NoteValue }>}
 */
function piecesBetween(bar, from, to, what) {
    const values = splitOrNull(to - from);
    if (!values) {
        const beat = (from - bar.startTick) / TICKS_PER_QUARTER;
        const before = Math.floor(beat) + 1;
        const where = Number.isInteger(beat) ? `on beat ${before}`
            : before + 1 > bar.ticks / TICKS_PER_QUARTER ? `after beat ${before}` : `between beats ${before} and ${before + 1}`;
        throw new NotationError(`bar ${bar.number}, ${where}: a ${what} ${to - from}/24 of a beat long cannot be written with notes down to 32nds and triplets`);
    }
    /** @type {Array<{ at: number, value: NoteValue }>} */
    const pieces = [];
    let at = from;
    for (const value of values) {
        pieces.push({ at, value });
        at += value.ticks;
    }
    return pieces;
}

/**
 * Rests show every beat: a rest never spans a beat boundary, except that
 * in 4/4 the two beats of either half of the bar take one half rest (so
 * three beats from beat 1 are a half and a quarter, never a dotted half,
 * and beats 2-3 are two quarters, never a half).
 * @param {TimelineBar} bar @param {number} from @param {number} to @param {string} part
 */
function restPieces(bar, from, to, part) {
    const beat = beatTicks(bar.meter);
    /** @type {Array<[number, number]>} */
    const spans = [];
    let at = from;
    while (at < to) {
        const position = positionInBar(bar, at);
        const halfBarRest = isCommonTime(bar) && position % 48 === 0 && at + 48 <= to;
        const next = halfBarRest ? at + 48 : Math.min(to, at + beat - (position % beat));
        spans.push([at, next]);
        at = next;
    }
    return keepWritableSpans(spans).flatMap(([start, end]) => piecesBetween(bar, start, end, `${part} rest`));
}

/**
 * Notes keep their length where it reads clearly; in 4/4 a note that
 * starts off the beat and crosses the middle of the bar is tied there,
 * so the half bar stays visible. Compound meters: compoundNoteSpans.
 * @param {TimelineBar} bar @param {number} from @param {number} to @param {string} part
 */
function notePieces(bar, from, to, part) {
    if (isCompound(bar.meter)) {
        return compoundNoteSpans(bar, from, to).flatMap(([start, end]) => piecesBetween(bar, start, end, `${part} note`));
    }
    if (isCommonTime(bar)) {
        const start = positionInBar(bar, from);
        const middle = from + (48 - start);
        if (start % 24 !== 0 && start < 48 && middle < to) {
            return keepWritableSpans([[from, middle], [middle, to]])
                .flatMap(([s, e]) => piecesBetween(bar, s, e, `${part} note`));
        }
    }
    return piecesBetween(bar, from, to, `${part} note`);
}

/**
 * In compound meters the dotted beat is what a reader counts, and a note
 * that hides it reads as the wrong rhythm. Unlike simple meters, where a
 * syncopation across the beat is normal, a note is tied at the first beat
 * it crosses from off the beat; its whole beats are dotted values (from
 * NOTE_VALUES, covering /8 and /16 runs up to a dotted whole); what is
 * left after its last beat is tied on. A boundary is skipped when it would
 * cut an unwritable fragment (1, 2 or 5 ticks) off a writable note.
 * @param {TimelineBar} bar @param {number} from @param {number} to
 * @returns {Array<[number, number]>}
 */
function compoundNoteSpans(bar, from, to) {
    const beat = beatTicks(bar.meter);
    /** @type {Array<[number, number]>} */
    const spans = [];
    let at = from;
    const offset = positionInBar(bar, at) % beat;
    if (offset !== 0) {
        const firstBeat = at + beat - offset;
        if (firstBeat >= to) return [[from, to]];
        if (splitOrNull(firstBeat - at)) {
            spans.push([at, firstBeat]);
            at = firstBeat;
        } else if (firstBeat + beat < to) {
            spans.push([at, firstBeat + beat]);
            at = firstBeat + beat;
        } else {
            return [[from, to]];
        }
    }
    let lastBeat = at + Math.floor((to - at) / beat) * beat;
    if (lastBeat < to && !splitOrNull(to - lastBeat) && lastBeat > at) {
        lastBeat -= beat;
    }
    while (at < lastBeat) {
        const runValue = NOTE_VALUES.find(value => !value.tuplet && value.ticks % beat === 0 && at + value.ticks <= lastBeat);
        const step = runValue ? runValue.ticks : beat;
        spans.push([at, at + step]);
        at += step;
    }
    if (at < to) spans.push([at, to]);
    return keepWritableSpans(spans);
}

/**
 * @param {NotationToken['kind']} kind @param {number} bar @param {number} startTick @param {number} ticks
 * @param {NoteValue} value @param {boolean} fullBar @param {number[]} midis @param {string | null} eventId
 * @param {boolean} tieToNext @param {boolean} tieFromPrevious
 * @returns {NotationToken}
 */
function makeToken(kind, bar, startTick, ticks, value, fullBar, midis, eventId, tieToNext, tieFromPrevious) {
    return { kind, bar, startTick, ticks, value, fullBar, midis, eventId, tieToNext, tieFromPrevious };
}

/**
 * The melody as one notated line.
 * @param {LeadSheet} sheet
 * @param {TimelineBar[]} timeline
 */
export function melodyEvents(sheet, timeline) {
    return sheet.melody.map(note => ({
        id: note.id,
        startTick: absoluteTick(timeline, note),
        durationTicks: note.durationTicks,
        midis: [note.midi]
    }));
}

/**
 * One hand's accompaniment as non-overlapping layers (each a staff
 * voice). Events with the same start and length merge into one chord;
 * an event that overlaps every existing layer opens a new one.
 * @param {LeadSheet} sheet
 * @param {TimelineBar[]} timeline
 * @param {'left' | 'right'} hand
 * @returns {LineEvent[][]}
 */
export function handLayers(sheet, timeline, hand) {
    /** @type {LineEvent[]} */
    const merged = [];
    for (const event of sheet.accompaniment) {
        if (event.hand !== hand) continue;
        const startTick = absoluteTick(timeline, event);
        const same = merged.find(other => other.startTick === startTick && other.durationTicks === event.durationTicks);
        if (same) {
            // The chord keeps its first event's id: ids are unique sheet-wide
            // (the validator), so it cannot collide with any other event's.
            same.midis = [...new Set([...same.midis, ...event.midis])].sort((a, b) => a - b);
        } else {
            merged.push({ id: event.id, startTick, durationTicks: event.durationTicks, midis: [...event.midis] });
        }
    }
    merged.sort((a, b) => a.startTick - b.startTick);
    /** @type {LineEvent[][]} */
    const layers = [];
    for (const event of merged) {
        const layer = layers.find(candidate => {
            const last = candidate[candidate.length - 1];
            return last.startTick + last.durationTicks <= event.startTick;
        });
        if (layer) layer.push(event);
        else layers.push([event]);
    }
    return layers;
}

/**
 * @typedef {{ vocal: Map<number, NotationToken[]>, right: Array<Map<number, NotationToken[]>>, left: Array<Map<number, NotationToken[]>> }} SheetNotation
 */

/**
 * Every staff line a level draws: the vocal line (L2 and up) and each
 * hand's layers (L3; an empty hand is one line of rests). The view draws
 * exactly this, and `writableLevel` asks it whether a level can be drawn.
 * @param {LeadSheet} sheet reduced to L2 or L3
 * @param {TimelineBar[]} timeline
 * @returns {SheetNotation}
 */
export function notateSheet(sheet, timeline) {
    if (sheet.level === 'L1') throw new Error('notateSheet: L1 has no staves');
    const vocal = notateLine(melodyEvents(sheet, timeline), timeline, 'rest', 'melody');
    /** @param {'left' | 'right'} hand */
    const handLines = hand => {
        if (sheet.level !== 'L3') return [];
        const layers = handLayers(sheet, timeline, hand);
        if (!layers.length) return [notateLine([], timeline, 'rest', `${hand} hand`)];
        return layers.map((layer, index) => notateLine(layer, timeline, index === 0 ? 'rest' : 'space', `${hand} hand`));
    };
    return { vocal, right: handLines('right'), left: handLines('left') };
}

/**
 * @typedef {TimelineBar & { barCount: number }} DrawnBar
 */

/**
 * The bars as drawn: each timeline bar, except that a run of two or more
 * bars that are empty in every staff line becomes one multi-bar rest (real
 * songs are about a third instrumental bars at L2). A run never hides
 * anything a reader needs: it breaks before a bar that starts a chord, a
 * section, or a key or meter change, so each of those still opens a drawn
 * bar, and a bar with a mid-bar chord change (tick > 0) stays unmerged so
 * its chord timing remains readable and spaced. A merged bar spans its
 * bars' ticks, so ticks map to x linearly across it.
 * @param {LeadSheet} sheet the sheet shown (chords and sections)
 * @param {TimelineBar[]} timeline
 * @param {SheetNotation} notation
 * @returns {DrawnBar[]}
 */
export function drawnBars(sheet, timeline, notation) {
    const opensBar = new Set([...sheet.chords.map(chord => chord.bar), ...sheet.sections.map(section => section.bar)]);
    const midBarChord = new Set(sheet.chords.filter(chord => chord.tick > 0).map(chord => chord.bar));
    /** @param {number} number */
    const silent = number => {
        const restOnly = (/** @type {Map<number, NotationToken[]>} */ line) => {
            const tokens = line.get(number) || [];
            return tokens.length === 1 && tokens[0].fullBar;
        };
        const spaceOnly = (/** @type {Map<number, NotationToken[]>} */ line) => (line.get(number) || []).every(token => token.kind === 'space');
        const hand = (/** @type {Array<Map<number, NotationToken[]>>} */ layers) => layers.every((line, index) => index === 0 ? restOnly(line) : spaceOnly(line));
        return restOnly(notation.vocal) && hand(notation.right) && hand(notation.left);
    };
    /** @type {DrawnBar[]} */
    const drawn = [];
    for (const bar of timeline) {
        const run = drawn[drawn.length - 1];
        const joins = run && silent(bar.number) && silent(run.number)
            && !midBarChord.has(run.number)
            && !bar.meterChanged && !bar.keyChanged && !opensBar.has(bar.number);
        if (joins) {
            run.ticks += bar.ticks;
            run.barCount += 1;
        } else {
            drawn.push({ ...bar, barCount: 1 });
        }
    }
    return drawn;
}

/**
 * The highest level of a valid sheet that notation can write, and why
 * the next level up cannot (null when the sheet's own level can be
 * drawn). L1 is words and chord names, so it always can. Transposition
 * moves pitches only, so this holds for every key and octave.
 * @param {LeadSheet} sheet
 * @returns {{ level: 'L1' | 'L2' | 'L3', problem: string | null }}
 */
export function writableLevel(sheet) {
    /** @type {string | null} */
    let problem = null;
    for (let index = LEVELS.indexOf(sheet.level); index > 0; index--) {
        const level = /** @type {'L2' | 'L3'} */ (LEVELS[index]);
        const reduced = /** @type {LeadSheet} */ (reduceToLevel(sheet, level));
        try {
            notateSheet(reduced, barTimeline(reduced));
            return { level, problem };
        } catch (err) {
            if (!(err instanceof NotationError)) throw err;
            problem = `${level} cannot be drawn: ${err.message}`;
        }
    }
    return { level: 'L1', problem };
}

//-------------------------------------------------------------------
// Chords
//-------------------------------------------------------------------

/**
 * A close piano voicing: the bass (or slash bass) in MIDI 36-47, the
 * chord tones in 55-66. Null for no-chord.
 * @param {SheetChord} chord
 * @returns {number[] | null}
 */
export function chordVoicing(chord) {
    if (chord.quality === 'no-chord' || chord.root === null) return null;
    const quality = /** @type {Record<string, { intervals: readonly number[] }>} */ (CHORD_QUALITIES)[chord.quality];
    if (!quality) throw new Error(`chordVoicing: unknown quality ${chord.quality}`);
    const root = chord.root;
    const bass = 36 + (chord.bass ?? root);
    const upper = quality.intervals.map(interval => 55 + shiftPitchClass(root + interval, -7));
    return [bass, ...[...new Set(upper)].sort((a, b) => a - b)];
}

/**
 * Chords with absolute ticks and where each one stops sounding.
 * @param {LeadSheet} sheet
 * @param {TimelineBar[]} timeline
 */
export function chordSpans(sheet, timeline) {
    const end = timelineEndTick(timeline);
    const starts = sheet.chords.map(chord => absoluteTick(timeline, chord));
    return sheet.chords.map((chord, index) => ({
        chord,
        startTick: starts[index],
        endTick: index + 1 < starts.length ? starts[index + 1] : end
    }));
}

//-------------------------------------------------------------------
// Playback
//-------------------------------------------------------------------

/**
 * @typedef {{ startTick: number, durationTicks: number, midis: number[], part: 'melody' | 'harmony' | 'piano' }} PlaybackEvent
 */

/**
 * What the piano plays, in start order. The melody part plays the sung
 * line; the harmony part plays the notes given (the practice part, or
 * none); the piano part plays the accompaniment when the sheet (at its
 * shown level) has one, and otherwise each chord, struck again at every
 * barline it lasts across.
 * @param {LeadSheet} sheet transposed and reduced to the shown level
 * @param {TimelineBar[]} timeline
 * @param {{ melody: boolean, harmony: HarmonyNote[], piano: boolean }} parts
 * @returns {PlaybackEvent[]}
 */
export function playbackEvents(sheet, timeline, parts) {
    /** @type {PlaybackEvent[]} */
    const events = [];
    if (parts.melody) {
        for (const note of sheet.melody) {
            events.push({ startTick: absoluteTick(timeline, note), durationTicks: note.durationTicks, midis: [note.midi], part: 'melody' });
        }
    }
    for (const note of parts.harmony) {
        events.push({ startTick: absoluteTick(timeline, note), durationTicks: note.durationTicks, midis: [note.midi], part: 'harmony' });
    }
    if (parts.piano && sheet.accompaniment.length) {
        for (const event of sheet.accompaniment) {
            events.push({ startTick: absoluteTick(timeline, event), durationTicks: event.durationTicks, midis: event.midis, part: 'piano' });
        }
    } else if (parts.piano) {
        for (const span of chordSpans(sheet, timeline)) {
            const voicing = chordVoicing(span.chord);
            if (!voicing) continue;
            let at = span.startTick;
            while (at < span.endTick) {
                const bar = barAtTick(timeline, at);
                const strikeEnd = Math.min(span.endTick, bar.startTick + bar.ticks);
                events.push({ startTick: at, durationTicks: strikeEnd - at, midis: voicing, part: 'piano' });
                at = strikeEnd;
            }
        }
    }
    events.sort((a, b) => a.startTick - b.startTick);
    return events;
}

/**
 * Where playback resumes at `tick`: the first event still sounding there
 * or starting later. A note held across the resume point is struck again
 * for its remainder, so a key or speed change mid-note never leaves it
 * silent.
 * @param {PlaybackEvent[]} events sorted by startTick
 * @param {number} tick
 */
export function resumeIndex(events, tick) {
    const index = events.findIndex(event => event.startTick + event.durationTicks > tick);
    return index < 0 ? events.length : index;
}

//-------------------------------------------------------------------
// L1: chords over words
//-------------------------------------------------------------------

/**
 * @typedef {{ tick: number, chord: SheetChord }} PlacedChord
 * @typedef {{ tick: number, text: string, hyphenToNext: boolean, chords: PlacedChord[] }} LyricItem
 * @typedef {{ bar: number, startTick: number, chords: PlacedChord[], sounding: SheetChord | null }} ChordBar
 * @typedef {{ kind: 'lyrics', section: string | null, startTick: number, endTick: number, items: LyricItem[] }
 *   | { kind: 'chords', section: string | null, startTick: number, endTick: number, bars: ChordBar[] }} SheetLine
 */

const CHORD_LINE_BARS = 4;

/**
 * The L1 layout: one line per lyric line (its chords placed over the
 * syllable sounding when each changes), and chord-only lines, four bars
 * each, for the stretches without words (intro, interludes, an
 * instrumental). A chord less than a bar before a lyric line starts is
 * that line's opening chord rather than a one-bar interlude.
 * @param {LeadSheet} sheet
 * @param {TimelineBar[]} timeline
 * @returns {SheetLine[]}
 */
export function sheetLines(sheet, timeline) {
    const end = timelineEndTick(timeline);
    const chords = chordSpans(sheet, timeline);
    /** @type {Array<{ startTick: number, syllables: Array<SheetSyllable & { at: number }> }>} */
    const lyricGroups = [];
    /** @type {Array<SheetSyllable & { at: number }>} */
    let current = [];
    for (const syllable of sheet.lyrics) {
        current.push({ ...syllable, at: absoluteTick(timeline, syllable) });
        if (syllable.lineEnd) {
            lyricGroups.push({ startTick: current[0].at, syllables: current });
            current = [];
        }
    }
    if (current.length) lyricGroups.push({ startTick: current[0].at, syllables: current });

    const sectionStarts = sheet.sections.map(section => ({ label: section.label, tick: barStartTick(timeline, section.bar) }));
    const sectionTicks = new Set(sectionStarts.map(section => section.tick));

    /** @type {Array<{ kind: 'lyrics', startTick: number, endTick: number, syllables: Array<SheetSyllable & { at: number }> }
     *   | { kind: 'chords', startTick: number, endTick: number }>} */
    const ranges = [];
    let cursor = 0;
    lyricGroups.forEach((group, index) => {
        const lastSyllable = group.syllables[group.syllables.length - 1].at;
        const nextStart = index + 1 < lyricGroups.length ? lyricGroups[index + 1].startTick : end;
        const lastBar = barAtTick(timeline, lastSyllable);
        let lineEnd = Math.min(nextStart, lastBar.startTick + lastBar.ticks);
        // A lead-in chord just before the line belongs to it unless it spans a full bar
        // (by either bar's meter) or crosses into a later section.
        const groupBarTicks = barAtTick(timeline, group.startTick).ticks;
        const leadIn = chords.filter(span => span.startTick >= cursor && span.startTick < group.startTick
            && group.startTick - span.startTick < Math.min(barAtTick(timeline, span.startTick).ticks, groupBarTicks)
            && !sectionStarts.some(sec => sec.tick > span.startTick && sec.tick <= group.startTick));
        const lineStart = leadIn.length ? leadIn[0].startTick : group.startTick;
        if (lineStart > cursor) ranges.push({ kind: 'chords', startTick: cursor, endTick: lineStart });
        if (index + 1 === lyricGroups.length
            && !chords.some(span => span.startTick >= lineEnd)
            && !sectionStarts.some(sec => sec.tick >= lineEnd)) {
            lineEnd = end;
        }
        ranges.push({ kind: 'lyrics', startTick: lineStart, endTick: lineEnd, syllables: group.syllables });
        cursor = lineEnd;
    });
    if (cursor < end) ranges.push({ kind: 'chords', startTick: cursor, endTick: end });

    let sectionIndex = 0;
    // A section label heads the first line that reaches its bar; when
    // two start within one line, the later one names it.
    /** @param {number} endTick */
    const takeSection = endTick => {
        /** @type {string | null} */
        let label = null;
        while (sectionIndex < sectionStarts.length && sectionStarts[sectionIndex].tick < endTick) {
            label = sectionStarts[sectionIndex].label;
            sectionIndex++;
        }
        return label;
    };

    /** @type {SheetLine[]} */
    const lines = [];
    for (const range of ranges) {
        const inRange = chords.filter(span => span.startTick >= range.startTick && span.startTick < range.endTick);
        if (range.kind === 'lyrics') {
            const items = range.syllables.map(syllable => ({
                tick: syllable.at, text: syllable.text, hyphenToNext: syllable.hyphenToNext,
                chords: /** @type {PlacedChord[]} */ ([])
            }));
            for (const span of inRange) {
                let target = items[0];
                for (const item of items) {
                    if (item.tick <= span.startTick) target = item;
                    else break;
                }
                target.chords.push({ tick: span.startTick, chord: span.chord });
            }
            lines.push({ kind: 'lyrics', section: takeSection(range.endTick),
                startTick: range.startTick, endTick: range.endTick, items });
            continue;
        }
        const bars = timeline.filter(bar => bar.startTick + bar.ticks > range.startTick && bar.startTick < range.endTick);
        /** @type {TimelineBar[][]} */
        const chunks = [];
        for (const bar of bars) {
            const curChunk = chunks[chunks.length - 1];
            if (!curChunk || curChunk.length >= CHORD_LINE_BARS || sectionTicks.has(bar.startTick)) {
                chunks.push([bar]);
            } else {
                curChunk.push(bar);
            }
        }
        for (const chunk of chunks) {
            const chunkStart = Math.max(range.startTick, chunk[0].startTick);
            const last = chunk[chunk.length - 1];
            const chunkEnd = Math.min(range.endTick, last.startTick + last.ticks);
            const chordBars = chunk.map(bar => {
                const from = Math.max(bar.startTick, range.startTick);
                const to = Math.min(bar.startTick + bar.ticks, range.endTick);
                const sounding = chords.filter(span => span.startTick <= from && span.endTick > from);
                return {
                    bar: bar.number,
                    startTick: from,
                    chords: chords.filter(span => span.startTick >= from && span.startTick < to)
                        .map(span => ({ tick: span.startTick, chord: span.chord })),
                    sounding: sounding.length ? sounding[0].chord : null
                };
            });
            if (!chordBars.some(bar => bar.chords.length || bar.sounding)) continue;
            lines.push({ kind: 'chords', section: takeSection(chunkEnd),
                startTick: chunkStart, endTick: chunkEnd, bars: chordBars });
        }
    }
    return lines;
}

//-------------------------------------------------------------------
// Systems (bars per staff line)
//-------------------------------------------------------------------

/**
 * @typedef {{ tick: number, x: number }} TickX
 */

/**
 * x of a tick on a drawn system: linear between the system's known points
 * (notes, rests, barlines), so a multi-bar rest maps its ticks evenly
 * across its width.
 * @param {TickX[]} points sorted by tick, ticks distinct
 * @param {number} tick
 */
export function xAtTick(points, tick) {
    if (!points.length) return 0;
    if (tick <= points[0].tick) return points[0].x;
    for (let i = 1; i < points.length; i++) {
        if (points[i].tick >= tick) {
            const a = points[i - 1];
            const b = points[i];
            return a.x + (b.x - a.x) * (tick - a.tick) / (b.tick - a.tick);
        }
    }
    return points[points.length - 1].x;
}

/**
 * The inverse of xAtTick: the tick under an x. A click seeks to the start
 * of the timeline bar holding it, which inside a multi-bar rest is the bar
 * under the click, not the first of the run.
 * @param {TickX[]} points sorted by tick, x ascending
 * @param {number} x
 */
export function tickAtX(points, x) {
    if (!points.length) return 0;
    if (x <= points[0].x) return points[0].tick;
    for (let i = 1; i < points.length; i++) {
        if (points[i].x >= x) {
            const a = points[i - 1];
            const b = points[i];
            return b.x === a.x ? a.tick : a.tick + (b.tick - a.tick) * (x - a.x) / (b.x - a.x);
        }
    }
    return points[points.length - 1].tick;
}

/**
 * The timeline bar start under a click on a system. Clamps inside the
 * system's half-open tick range so clicking at or past its right edge stays
 * on that system's last bar rather than jumping to the next system.
 * @param {TimelineBar[]} timeline
 * @param {TickX[]} points sorted by tick, x ascending
 * @param {number} systemEnd exclusive end tick of the clicked system
 * @param {number} x
 */
export function seekBarStartTick(timeline, points, systemEnd, x) {
    return barAtTick(timeline, Math.min(tickAtX(points, x), systemEnd - 1)).startTick;
}

/**
 * Greedy line breaking: each system takes bars while their minimum widths
 * (plus the opening clef/key width) fit; a bar wider than the line gets a
 * system to itself.
 * @param {Array<{ number: number, minWidth: number }>} bars
 * @param {number} lineWidth
 * @param {number} openingWidth
 * @returns {number[][]} bar numbers per system
 */
export function packSystems(bars, lineWidth, openingWidth) {
    /** @type {number[][]} */
    const systems = [];
    /** @type {number[]} */
    let current = [];
    let used = openingWidth;
    for (const bar of bars) {
        if (current.length && used + bar.minWidth > lineWidth) {
            systems.push(current);
            current = [];
            used = openingWidth;
        }
        current.push(bar.number);
        used += bar.minWidth;
    }
    if (current.length) systems.push(current);
    return systems;
}

//-------------------------------------------------------------------
// Harmony practice part (decision 5, 2026-12-14)
//-------------------------------------------------------------------

/**
 * @typedef {'off' | 'below' | 'above'} HarmonyDirection
 * @typedef {{ id: string, melodyId: string, bar: number, tick: number, durationTicks: number, midi: number }} HarmonyNote
 * @typedef {{ ok: true, notes: HarmonyNote[] }
 *   | { ok: false, reason: 'no-room', low: number, high: number }
 *   | { ok: false, reason: 'refused', message: string }} PracticePart
 */

/** harmony.js refuses a part range narrower than a fifth. */
const PART_MIN_RANGE = 7;

/**
 * The practice part Lyrics Overlay also draws (lyrics-overlay
 * docs/product.md, "Harmony is for practice"; its engraver's
 * `harmonyPart`): one part on the melody's rhythm, below or above it,
 * kept within an octave of the melody's range on its side and inside the
 * singer's range, written by harmony.js. A part that cannot be written is
 * a result, not an error: the sheet is drawn without it and says why.
 * @param {LeadSheet} sheet transposed and reduced to L2 or L3
 * @param {'below' | 'above'} direction
 * @param {{ lowMidi: number, highMidi: number }} range the singer's
 * @returns {PracticePart}
 */
export function practicePart(sheet, direction, range) {
    if (!sheet.melody.length) throw new Error('practicePart: the sheet has no melody (an L1 sheet)');
    const pitches = sheet.melody.map(note => note.midi);
    const low = Math.min(...pitches);
    const high = Math.max(...pitches);
    const near = direction === 'below'
        ? { low: Math.max(MIDI_MIN, low - 12), high: high - 1 }
        : { low: low + 1, high: Math.min(MIDI_MAX, high + 12) };
    const allowed = { low: Math.max(near.low, range.lowMidi), high: Math.min(near.high, range.highMidi) };
    /** @type {PracticePart} */
    const noRoom = { ok: false, reason: 'no-room', low: allowed.low, high: allowed.high };
    if (allowed.high - allowed.low < PART_MIN_RANGE) return noRoom;
    const part = { name: 'Harmony', low: allowed.low, high: allowed.high };
    const melody = { name: 'Melody', melody: /** @type {true} */ (true) };
    const voices = direction === 'below' ? [melody, part] : [part, melody];
    try {
        return { ok: true, notes: harmonize(sheet, { voices }).parts[0].notes };
    } catch (err) {
        if (!isHarmonyError(err)) throw err;
        if (/** @type {{ code: unknown }} */ (err).code === PART_RESTS_THROUGHOUT) return noRoom;
        return { ok: false, reason: 'refused', message: err instanceof Error ? err.message : String(err) };
    }
}

//-------------------------------------------------------------------
// Following the recording (decision 6, 2026-12-14)
//-------------------------------------------------------------------

/**
 * @typedef {{
 *   videoId: string,
 *   tickAtSeconds: (seconds: number) => number,
 *   secondsAtTick: (tick: number) => number,
 *   startSeconds: number, endSeconds: number
 * }} RecordingClock
 */

/**
 * Maps the YouTube recording a sheet was made from to its ticks through
 * each bar's recording seconds (linear inside a bar), or null when the
 * sheet has no YouTube source. The validator requires seconds on every
 * bar of an audio-timed sheet, so a YouTube sheet always has them.
 * Before the first bar the clock reads the sheet's first tick; between
 * two bars (a gap the producer left), the next bar's first tick; after
 * the last bar, the end.
 * @param {LeadSheet} sheet
 * @returns {RecordingClock | null}
 */
export function recordingClock(sheet) {
    if (sheet.source.kind !== 'youtube') return null;
    const bars = recordingTimeline(sheet);
    const first = bars[0];
    const last = bars[bars.length - 1];
    const endTick = last.startTick + last.ticks;
    return {
        videoId: String(sheet.source.videoId),
        startSeconds: /** @type {number} */ (first.startSeconds),
        endSeconds: /** @type {number} */ (last.endSeconds),
        secondsAtTick: tick => secondsAtTick(bars, Math.max(0, Math.min(tick, endTick))),
        tickAtSeconds: seconds => {
            // The last bar starting at or before `seconds` (bars are in time order).
            let low = 0;
            let high = bars.length - 1;
            if (seconds < /** @type {number} */ (first.startSeconds)) return 0;
            while (low < high) {
                const mid = (low + high + 1) >> 1;
                if (/** @type {number} */ (bars[mid].startSeconds) <= seconds) low = mid;
                else high = mid - 1;
            }
            const bar = bars[low];
            const start = /** @type {number} */ (bar.startSeconds);
            const end = /** @type {number} */ (bar.endSeconds);
            if (seconds >= end) return bar.startTick + bar.ticks;
            return bar.startTick + bar.ticks * (seconds - start) / (end - start);
        }
    };
}
