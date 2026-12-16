// @ts-check
//-----------------------------------------------------------------------
// SHEET PAGE
// Opens one lead sheet (lead-sheet.js format) and lets the singer read,
// hear and sing it: level L1/L2/L3 switching, transposition (fit to the
// singer's range), piano playback of melody, harmony part and
// chords/accompaniment, a two-part harmony practice staff, following the
// YouTube recording a sheet was made from, a live sung-pitch trace on the
// vocal staff, a large group view and a clean print. Drawing lives in sheet-view.js, musical derivations in
// sheet-model.js; this file owns state, controls, the transport and the
// microphone. docs/tools.md, "Sheet"; docs/architecture.md, "The
// lead-sheet document".
//-----------------------------------------------------------------------

import { LEVELS, isLeadSheetError, reduceToLevel, validateLeadSheet } from './lead-sheet.js';
import {
    barTimeline, fitTransposition, playbackEvents, tempoMap, timelineEndTick, transpositionFits, transposeSheet, barAtTick,
    absoluteTick, resumeIndex, writableLevel, practicePart, recordingClock, NO_TRANSPOSITION
} from './sheet-model.js';
import { createSheetView } from './sheet-view.js';

/** @typedef {import('./sheet-model.js').LeadSheet} LeadSheet */
/** @typedef {'L1' | 'L2' | 'L3'} Level */
/** @typedef {'example' | 'file' | 'stored' | 'overlay'} SheetOrigin */
/** @typedef {{ ok: true } | { ok: false, message: string }} OpenResult */
/** @typedef {{ ok: true, commit: () => void } | { ok: false, message: string }} PreparedView */
/** @typedef {import('./sheet-model.js').Transposition} Transposition */
/** @typedef {{ sheet: unknown, transposition: Transposition, name: string }} StoredSheet */
/** @typedef {import('./sheet-model.js').HarmonyDirection} HarmonyDirection */
/** @typedef {import('./sheet-model.js').PracticePart} PracticePart */
/** @typedef {import('./sheet-model.js').TimelineBar} TimelineBar */
/** @typedef {'piano' | 'recording'} PlaySource */
/**
 * The choices that decide what is drawn for an open document.
 * @typedef {{ level: Level, source: PlaySource, harmony: HarmonyDirection, rangeLow: number, rangeHigh: number }} DisplayChoices
 */
/**
 * Everything drawn for the open document: the sheet as shown (transposed,
 * at the level shown), its timeline and the harmony practice part.
 * Derived together so they never disagree, drawn offscreen first, and
 * made current only when the drawing succeeds.
 * @typedef {{ shown: LeadSheet, timeline: TimelineBar[], harmonyPart: PracticePart | null }} Display
 */

const HARMONY_DIRECTIONS = Object.freeze(/** @type {HarmonyDirection[]} */ (['off', 'below', 'above']));

const STORAGE_KEY = StorageKeys.SHEET_SETTINGS;
const SPEED_VALUES = Object.freeze([50, 60, 70, 80, 90, 100, 110, 120, 130, 150]);
const SIZE_VALUES = Object.freeze([70, 85, 100, 120, 140, 170, 200]);
const RANGE_MIN_MIDI = 36;
const RANGE_MAX_MIDI = 84;
const RANGE_VALUES = Object.freeze(Array.from({ length: RANGE_MAX_MIDI - RANGE_MIN_MIDI + 1 }, (_, i) => RANGE_MIN_MIDI + i));
/** Notes are handed to the audio layer this far ahead, plus device latency (see Staff). */
const AUDIO_SCHEDULE_MARGIN_S = 0.09;
const COUNT_IN_ACCENT_MIDI = 96;
const COUNT_IN_BEAT_MIDI = 84;
const COUNT_IN_CLICK_S = 0.08;
const TRACE_SAMPLE_MIN_MS = 25;
const TRACE_SAMPLE_CAP = 20000;
const TRACE_REDRAW_MS = 100;
const LAYOUT_SIDE_ROOM = 2;
/** The page's print width in CSS pixels (A4/Letter portrait at 96 dpi, inside margins). */
const PRINT_WIDTH = 700;

const state = {
    level: /** @type {Level} */ ('L3'),
    rangeLow: 45,
    rangeHigh: 65,
    speedPct: 100,
    /** The practice part (decision 5, 2026-12-14): Below by default, as in Lyrics Overlay. */
    harmony: /** @type {HarmonyDirection} */ ('below'),
    playMelody: true,
    playHarmony: true,
    playPiano: true,
    countIn: true,
    sizePct: 100,
    follow: true
};
const PERSISTED_KEYS = Object.keys(state);

/**
 * The open document. `writable` is the highest level notation can draw
 * (a valid sheet off the rhythm grid opens, but only up to that level).
 * @type {{ sheet: LeadSheet, transposition: Transposition, origin: SheetOrigin, name: string,
 *   writable: { level: Level, problem: string | null } } | null}
 */
let open = null;
/** @type {Awaited<ReturnType<typeof PianoCore.createPiano>> | null} */
let piano = null;
/** @type {Promise<void> | null} */
let pianoLoading = null;

/** The sheet as shown: transposed, at the level shown. Rebuilt on every change. */
/** @type {LeadSheet | null} */
let shown = null;
/**
 * The practice part for the shown sheet: its notes, or why none could be
 * written. Null when harmony is off or the level (L1) has no staves.
 * @type {import('./sheet-model.js').PracticePart | null}
 */
let harmonyPart = null;

/**
 * What Play plays: Sheet's piano, or the recording the open sheet was made
 * from (decision 6, 2026-12-14). Not saved: the YouTube player loads only
 * when the recording is chosen, and opening a sheet returns to the piano.
 * @type {PlaySource}
 */
let playSource = 'piano';
/** The open sheet's YouTube recording mapped to its ticks, or null when it has none. */
/** @type {import('./sheet-model.js').RecordingClock | null} */
let clock = null;
/** @type {import('./sheet-model.js').TimelineBar[]} */
let timeline = [];

// Transport. The clock counts sheet seconds (speed included) from the
// sheet's first tick; a count-in runs it from below zero.
let playing = false;
/**
 * Play waits for the audio context and the piano samples; Stop, Pause or
 * opening another sheet during that wait must cancel it. Each request
 * takes a number, and a start goes ahead only while its number is current.
 */
let startRequest = 0;
let starting = false;
/** Audio may not sound before this transport time: a held note resumes here, never during the count-in. */
let resumeSeconds = 0;
let positionTick = 0;
let clockSeconds = 0;
let lastFrameWall = 0;
/** @type {import('./sheet-model.js').PlaybackEvent[]} */
let events = [];
let firedIndex = 0;
/** @type {Array<{ seconds: number, accent: boolean }>} */
let countInClicks = [];
let countInFired = 0;
/** @type {ReturnType<typeof tempoMap> | null} */
let tempo = null;
/** @type {number | null} */
let animationId = null;

/** @type {Array<{ tick: number, midi: number }>} */
let traceSamples = [];
let lastTracePushWall = 0;
let lastTraceRedraw = 0;
/** @type {{ midi: number, cents: number, note: string } | null} */
let liveSung = null;

const getEl = PracticeControls.getEl;

const view = createSheetView({
    host: /** @type {HTMLElement} */ (getEl('sheetHost')),
    onSeek: tick => seek(tick)
});

//-------------------------------------------------------------------
// Notices (visible errors with a fix)
//-------------------------------------------------------------------

/**
 * @param {string} message
 * @param {Array<{ label: string, action: () => void }>} fixes
 */
function showNotice(message, fixes) {
    fillNote(/** @type {HTMLElement} */ (getEl('sheetNotice')), message, fixes);
}

/**
 * A message with one-tap fixes, in the page notice or a control's own note.
 * @param {HTMLElement} element
 * @param {string} message
 * @param {Array<{ label: string, action: () => void }>} fixes
 */
function fillNote(element, message, fixes) {
    element.textContent = '';
    const text = document.createElement('span');
    text.className = 'sheet-notice-text';
    text.textContent = message;
    element.appendChild(text);
    for (const fix of fixes) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'vf-btn sheet-notice-fix';
        button.textContent = fix.label;
        button.addEventListener('click', fix.action);
        element.appendChild(button);
    }
    element.hidden = false;
}

function clearNotice() {
    const notice = /** @type {HTMLElement} */ (getEl('sheetNotice'));
    notice.hidden = true;
    notice.textContent = '';
}

const OPEN_FIXES = () => [
    { label: 'Open a file', action: () => /** @type {HTMLInputElement} */ (getEl('sheetFileInput')).click() },
    { label: 'Load the example', action: () => { void loadExample(); } }
];

//-------------------------------------------------------------------
// Loading
//-------------------------------------------------------------------

/**
 * Validates and opens a document. Errors name the first bad field and
 * leave the page with nothing open, never with a guess.
 * @param {unknown} raw
 * @param {SheetOrigin} origin
 * @param {string} name
 * @param {Transposition | null} transposition null = fit to the singer's range
 * @returns {OpenResult}
 */
function openSheet(raw, origin, name, transposition) {
    if (origin !== 'stored') endImportWait();
    /** @type {LeadSheet} */
    let sheet;
    try {
        sheet = /** @type {LeadSheet} */ (validateLeadSheet(raw));
    } catch (err) {
        if (!isLeadSheetError(err)) throw err;
        const message = err instanceof Error ? err.message : String(err);
        return reportLoadError(origin, 'schema', `${name} is not a lead sheet this page can read: ${message}`);
    }
    const wanted = transposition ?? fitTransposition(sheet, { lowMidi: state.rangeLow, highMidi: state.rangeHigh }) ?? NO_TRANSPOSITION;
    if (!transpositionFits(sheet, wanted)) {
        return reportLoadError(origin, 'schema', `${name} was saved with a transposition that does not fit it (key ${wanted.keySemitones}, melody octave ${wanted.melodyOctaves}).`);
    }
    const writable = writableLevel(sheet);
    const nextOpen = { sheet, transposition: { ...wanted }, origin, name, writable };
    // A sheet always opens on the piano.
    const next = deriveDisplay(nextOpen, displayChoices({ source: 'piano' }));
    const prepared = prepareView(next, layoutWidth(), state.sizePct / 100, {
        origin,
        onShowL1: () => {
            const previousLevel = state.level;
            state.level = 'L1';
            if (openSheet(sheet, origin, name, wanted).ok) {
                saveSettings();
            } else {
                state.level = previousLevel;
                syncControls();
            }
        }
    });
    if (!prepared.ok) return prepared;
    try {
        saveDocumentEntry(nextOpen);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return reportLoadError(origin, 'storage', `${name} could not be saved in browser storage (${detail}), so it was not opened. Free site storage or reload and try again.`);
    }
    stopPlayback();
    leaveRecording();
    clock = recordingClock(sheet);
    open = nextOpen;
    positionTick = 0;
    traceSamples = [];
    clearNotice();
    showDisplay(next, prepared.commit);
    syncControls();
    window.Telemetry?.record('sheet.load', { origin, level: sheet.level, drawable: writable.level, bars: sheet.bars.length, ...open.transposition });
    return { ok: true };
}

/**
 * @param {SheetOrigin} origin
 * @param {'http' | 'json' | 'schema' | 'read' | 'storage'} code
 * @param {string} message
 * @returns {OpenResult}
 */
function reportLoadError(origin, code, message) {
    // A refused document is the user's input, not a page fault: warn, and show the fix.
    console.warn(`Sheet load refused (${origin}, ${code}): ${message}`);
    window.Telemetry?.record('sheet.load.error', { origin, code });
    if (origin === 'overlay') window.Telemetry?.record('sheet.import.error', { code });
    showNotice(message, OPEN_FIXES());
    return { ok: false, message };
}

async function loadExample() {
    endImportWait();
    const button = /** @type {HTMLElement} */ (getEl('exampleBtn'));
    const url = button.dataset.exampleUrl || '';
    let response;
    try {
        response = await fetch(url);
    } catch (err) {
        reportLoadError('example', 'http', `The example could not be fetched (${err instanceof Error ? err.message : String(err)}). Check the connection and try again.`);
        return;
    }
    const body = await response.text();
    if (!response.ok) {
        reportLoadError('example', 'http', `The example could not be fetched: HTTP ${response.status}.`);
        return;
    }
    /** @type {unknown} */
    let raw;
    try {
        raw = JSON.parse(body);
    } catch (err) {
        reportLoadError('example', 'json', `The example is not JSON (${err instanceof Error ? err.message : String(err)}).`);
        return;
    }
    openSheet(raw, 'example', 'The example', null);
}

/** @param {File} file */
async function loadFile(file) {
    endImportWait();
    let body;
    try {
        body = await file.text();
    } catch (err) {
        reportLoadError('file', 'read', `${file.name} could not be read (${err instanceof Error ? err.message : String(err)}).`);
        return;
    }
    /** @type {unknown} */
    let raw;
    try {
        raw = JSON.parse(body);
    } catch (err) {
        reportLoadError('file', 'json', `${file.name} is not JSON (${err instanceof Error ? err.message : String(err)}). A lead sheet is a .json file.`);
        return;
    }
    openSheet(raw, 'file', file.name, null);
}

function restoreStored() {
    /** @type {unknown} */
    const stored = SettingsStore.loadJson(StorageKeys.SHEET_DOCUMENT, null,
        /** @returns {value is StoredSheet} */
        value => Boolean(value && typeof value === 'object' && 'sheet' in value && 'transposition' in value && 'name' in value));
    if (!stored) {
        renderEmpty();
        return;
    }
    const entry = /** @type {StoredSheet} */ (stored);
    if (!openSheet(entry.sheet, 'stored', entry.name, entry.transposition).ok && !open) {
        renderEmpty();
    }
}

function renderEmpty() {
    open = null;
    shown = null;
    harmonyPart = null;
    leaveRecording();
    clock = null;
    const host = /** @type {HTMLElement} */ (getEl('sheetHost'));
    host.textContent = '';
    const empty = document.createElement('p');
    empty.className = 'sheet-empty';
    empty.textContent = 'No sheet open. Open a lead-sheet file (.json), drop one on the page, or load the example.';
    host.appendChild(empty);
    syncControls();
}

//-------------------------------------------------------------------
// Import from Lyrics Overlay (window.postMessage)
//-------------------------------------------------------------------

/**
 * The only windows that may hand this page a sheet: the lyrics-overlay
 * service's own page on loopback (Ernest, 2026-12-10, option B). Both
 * loopback hostnames are accepted because lyrics-overlay opens
 * localhost:8792 while tools or bookmarks may use 127.0.0.1:8792. The
 * protocol is in docs/architecture.md, "Import from Lyrics Overlay".
 */
const OVERLAY_ORIGINS = ['http://localhost:8792', 'http://127.0.0.1:8792'];
const OVERLAY_ORIGINS_TEXT = OVERLAY_ORIGINS.join(' or ');
const IMPORT_PARAM = 'import';
const IMPORT_FROM_OVERLAY = 'lyrics-overlay';
const IMPORT_PROTOCOL = 1;
/** An import-opened page that hears nothing this long says so. */
const IMPORT_WAIT_MS = 8000;
const MESSAGE_READY = 'voice-wei-sheet-ready';
const MESSAGE_SHEET = 'voice-wei-lead-sheet';
const MESSAGE_OPENED = 'voice-wei-sheet-opened';
const MAX_IMPORT_NAME = 120;

/** @type {ReturnType<typeof setTimeout> | null} */
let importWait = null;

/**
 * @param {'no-opener' | 'timeout' | 'origin' | 'protocol' | 'internal'} code
 * @param {string} message
 */
function reportImportError(code, message) {
    console.warn(`Sheet import refused (${code}): ${message}`);
    try {
        window.Telemetry?.record('sheet.import.error', { code });
        showNotice(message, OPEN_FIXES());
    } catch (err) {
        console.error('Sheet import error display failed:', err);
    }
}

/** Formats an untrusted value for a notice without invoking toString on objects. @param {unknown} value */
function describeValue(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'missing';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
        return String(value).slice(0, 80);
    }
    return typeof value;
}

/** The page no longer waits for an import (a reload restores the saved sheet instead). */
function endImportWait() {
    if (importWait !== null) clearTimeout(importWait);
    importWait = null;
    try {
        const url = new URL(window.location.href);
        if (url.searchParams.has(IMPORT_PARAM)) {
            url.searchParams.delete(IMPORT_PARAM);
            history.replaceState(history.state, '', url);
        }
    } catch (err) {
        console.warn('Sheet import URL cleanup failed:', err);
    }
}

/**
 * Opened by the overlay's "Open in Sheet": tell it this page is ready.
 * The ready message is addressed to the overlay's origin, so the browser
 * drops it for any other opener.
 */
function startImportWait() {
    if (new URL(window.location.href).searchParams.get(IMPORT_PARAM) !== IMPORT_FROM_OVERLAY) return;
    const opener = window.opener;
    if (!opener || opener.closed) {
        endImportWait();
        reportImportError('no-opener', 'This page was opened for a sheet from Lyrics Overlay but has no link back to it (it was opened by hand, in a new tab, or Lyrics Overlay was closed). Press "Open in Sheet" in Lyrics Overlay again, or save the sheet there and open the file here.');
        return;
    }
    try {
        for (const origin of OVERLAY_ORIGINS) {
            opener.postMessage({ type: MESSAGE_READY, protocol: IMPORT_PROTOCOL }, origin);
        }
    } catch (err) {
        endImportWait();
        reportImportError('no-opener', `This page could not reach Lyrics Overlay (${err instanceof Error ? err.message : String(err)}). Press "Open in Sheet" in Lyrics Overlay again, or save the sheet there and open the file here.`);
        return;
    }
    importWait = setTimeout(() => {
        endImportWait();
        reportImportError('timeout', `No sheet arrived from Lyrics Overlay within ${IMPORT_WAIT_MS / 1000} seconds. Check that its page (${OVERLAY_ORIGINS_TEXT}) is still open and press "Open in Sheet" again, or save the sheet there and open the file here.`);
    }, IMPORT_WAIT_MS);
}

/** @param {MessageEvent} event */
function receiveImport(event) {
    const data = event.data;
    // Other messages (embeds, extensions) are not this page's business.
    if (!data || typeof data !== 'object' || data.type !== MESSAGE_SHEET) return;
    if (!OVERLAY_ORIGINS.includes(event.origin)) {
        // Never answered: only the overlay hears from this page.
        endImportWait();
        reportImportError('origin', `A sheet arrived from ${describeValue(event.origin)}, which is not Lyrics Overlay (${OVERLAY_ORIGINS_TEXT}), so it was not opened.`);
        return;
    }
    const targetOrigin = event.origin;
    let answered = false;
    /** @param {OpenResult} result */
    const answer = result => {
        if (answered) return;
        answered = true;
        const source = event.source;
        if (!source || typeof source.postMessage !== 'function') return;
        if ('closed' in source && source.closed) return;
        const reply = 'message' in result
            ? { type: MESSAGE_OPENED, protocol: IMPORT_PROTOCOL, ok: false, error: result.message }
            : { type: MESSAGE_OPENED, protocol: IMPORT_PROTOCOL, ok: true };
        try {
            /** @type {Window} */ (source).postMessage(reply, targetOrigin);
        } catch (err) {
            console.warn('Sheet import reply could not be posted:', err);
        }
    };
    try {
        endImportWait();
        if (data.protocol !== IMPORT_PROTOCOL || typeof data.name !== 'string' || !data.name.trim()) {
            const message = `Lyrics Overlay sent a message this page cannot read (protocol ${describeValue(data.protocol).slice(0, 12)}, expected ${IMPORT_PROTOCOL}, with a song name). Update Lyrics Overlay or voice-wei so both speak the same version, or save the sheet there and open the file here.`;
            answer({ ok: false, message });
            reportImportError('protocol', message);
            return;
        }
        const result = openSheet(data.sheet, 'overlay', data.name.trim().slice(0, MAX_IMPORT_NAME), null);
        answer(result);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const message = `Sheet import failed unexpectedly: ${detail}`;
        console.error('Sheet import failed:', err);
        answer({ ok: false, message });
        reportImportError('internal', message);
    }
}

//-------------------------------------------------------------------
// Derived sheet and drawing
//-------------------------------------------------------------------

/**
 * Effective level for a document: the requested level, capped at the
 * highest level notation can draw for that document.
 * @param {{ writable: { level: Level } }} doc
 * @param {Level} [wantedLevel]
 */
function effectiveLevel(doc, wantedLevel = state.level) {
    const top = LEVELS.indexOf(doc.writable.level);
    return /** @type {Level} */ (LEVELS[Math.min(LEVELS.indexOf(wantedLevel), top)]);
}

/** The level shown: the chosen one, or the highest the open sheet can draw when that is lower. */
function shownLevel() {
    return open ? effectiveLevel(open) : state.level;
}

function layoutWidth() {
    const host = /** @type {HTMLElement} */ (getEl('sheetHost'));
    return Math.max(240, host.clientWidth - LAYOUT_SIDE_ROOM);
}

/**
 * What a document looks like under a set of choices. Pure: nothing is
 * shown until `showDisplay`.
 * @param {{ sheet: LeadSheet, transposition: Transposition, writable: { level: Level } }} doc
 * @param {DisplayChoices} choices
 * @returns {Display}
 */
function deriveDisplay(doc, choices) {
    const sheet = reduceToLevel(transposeSheet(doc.sheet, transpositionFor(doc, choices.source)), effectiveLevel(doc, choices.level));
    return {
        shown: sheet,
        timeline: barTimeline(sheet),
        // L1 has no staves, so no part.
        harmonyPart: sheet.level !== 'L1' && choices.harmony !== 'off'
            ? practicePart(sheet, choices.harmony, { lowMidi: choices.rangeLow, highMidi: choices.rangeHigh })
            : null
    };
}

/**
 * The current choices, with the ones about to change.
 * @param {Partial<DisplayChoices>} [changes]
 * @returns {DisplayChoices}
 */
function displayChoices(changes = {}) {
    return { level: state.level, source: playSource, harmony: state.harmony, rangeLow: state.rangeLow, rangeHigh: state.rangeHigh, ...changes };
}

/** The display now shown. Only called with a sheet open. @returns {Display} */
function currentDisplay() {
    if (!shown) throw new Error('currentDisplay: no sheet is shown');
    return { shown, timeline, harmonyPart };
}

/**
 * The transposition drawn: the saved one, except while the recording
 * plays the sheet, whose key it cannot change (decision 6): then the key
 * is as written and only the melody octave carries over, when it fits on
 * the piano (else the melody is as written too).
 * @param {{ sheet: LeadSheet, transposition: Transposition }} doc
 * @param {PlaySource} source
 * @returns {Transposition}
 */
function transpositionFor(doc, source) {
    if (source !== 'recording') return doc.transposition;
    const asRecorded = { keySemitones: 0, melodyOctaves: doc.transposition.melodyOctaves };
    return transpositionFits(doc.sheet, asRecorded) ? asRecorded : NO_TRANSPOSITION;
}

/** The transposition of the open sheet as drawn now. */
function shownTransposition() {
    return open ? transpositionFor(open, playSource) : NO_TRANSPOSITION;
}

/** The practice part's notes, when one is written for the shown sheet. */
function drawnHarmony() {
    return harmonyPart && 'notes' in harmonyPart ? harmonyPart.notes : null;
}

/** Why no practice part is drawn, when harmony is on at L2/L3 and none could be written. */
function harmonyProblem() {
    return harmonyPart && 'reason' in harmonyPart ? harmonyPart : null;
}

/**
 * Renders a candidate display offscreen without touching the open sheet,
 * storage, playback or visible display.
 * @param {Display} display
 * @param {number} width
 * @param {number} scale
 * @param {{ origin?: SheetOrigin, onShowL1?: () => void }} [options]
 * @returns {PreparedView}
 */
function prepareView(display, width, scale, options = {}) {
    const target = display.shown;
    try {
        const part = display.harmonyPart;
        const commit = view.prepare(target, { width, scale, harmony: part && 'notes' in part ? part.notes : null });
        return { ok: true, commit };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const notice = `This sheet could not be drawn at ${target.level}: ${message}`;
        console.error('Sheet render failed:', err);
        window.Telemetry?.record('sheet.render.error', { level: target.level });
        if (options.origin === 'overlay') window.Telemetry?.record('sheet.import.error', { code: 'render' });
        const showL1 = options.onShowL1 || (() => setLevel('L1'));
        showNotice(notice, [
            ...(target.level !== 'L1' ? [{ label: 'Show L1 (chords and words)', action: showL1 }] : []),
            ...OPEN_FIXES()
        ]);
        return { ok: false, message: notice };
    }
}

/**
 * Makes a prepared display the one shown, with the trace and cursor on it.
 * @param {Display} display
 * @param {() => void} commit
 */
function showDisplay(display, commit) {
    shown = display.shown;
    timeline = display.timeline;
    harmonyPart = display.harmonyPart;
    commit();
    view.setTrace(traceSamples);
    view.setPosition(playing || positionTick > 0 ? positionTick : null, { follow: false });
}

/** A redraw while playing: the piano reschedules from the same tick; the recording plays on. */
function replayAfterRedraw() {
    if (playing && playSource === 'piano') restartTransport();
}

/** The same display at another width or scale. @param {number} width @param {number} scale @returns {OpenResult} */
function renderView(width, scale) {
    if (!shown) return { ok: true };
    const display = currentDisplay();
    const prepared = prepareView(display, width, scale);
    if (!prepared.ok) return prepared;
    showDisplay(display, prepared.commit);
    return { ok: true };
}

//-------------------------------------------------------------------
// Transport
//-------------------------------------------------------------------

async function ensurePiano() {
    if (piano) return true;
    if (!pianoLoading) {
        pianoLoading = PianoCore.createPiano().then(engine => { piano = engine; });
    }
    try {
        await pianoLoading;
        return true;
    } catch (err) {
        pianoLoading = null;
        console.error('Piano samples failed to load:', err);
        window.Telemetry?.record('sheet.piano.error');
        showNotice('The piano sounds did not load, so nothing can play. Check the connection, then try again.', [
            { label: 'Try again', action: () => { clearNotice(); void togglePlay(); } }
        ]);
        return false;
    }
}

async function togglePlay() {
    if (!shown) {
        showNotice('Open a sheet first.', OPEN_FIXES());
        return;
    }
    if (playing || starting) {
        pausePlayback();
        return;
    }
    if (playSource === 'recording') {
        await playRecording();
        return;
    }
    const request = ++startRequest;
    starting = true;
    syncTransportButtons();
    await PianoCore.ensureStarted();
    const ready = await ensurePiano();
    if (request !== startRequest) return;
    starting = false;
    syncTransportButtons();
    if (!ready || !shown) return;
    if (positionTick >= timelineEndTick(timeline)) positionTick = 0;
    if (positionTick === 0) traceSamples = [];
    startTransport(state.countIn);
    window.Telemetry?.record('sheet.play.start', {
        source: 'piano', level: shown.level, speedPct: state.speedPct, ...shownTransposition(),
        melody: state.playMelody, harmony: drawnHarmony() ? state.harmony : 'off', playHarmony: state.playHarmony,
        piano: state.playPiano, countIn: state.countIn, listening: traceSession.listening
    });
}

/** @param {boolean} withCountIn */
function startTransport(withCountIn) {
    if (!shown) return;
    tempo = tempoMap(shown, timeline, state.speedPct / 100);
    events = playbackEvents(shown, timeline, {
        melody: state.playMelody,
        harmony: state.playHarmony ? drawnHarmony() || [] : [],
        piano: state.playPiano
    });
    const startSeconds = tempo.tickToSeconds(positionTick);
    countInClicks = [];
    if (withCountIn) {
        const bar = barAtTick(timeline, positionTick);
        const beatSeconds = tempo.secondsPerQuarterAt(positionTick);
        const beats = Math.max(1, Math.round(bar.ticks / 24));
        for (let beat = 0; beat < beats; beat++) {
            countInClicks.push({ seconds: startSeconds - (beats - beat) * beatSeconds, accent: beat === 0 });
        }
    }
    countInFired = 0;
    clockSeconds = countInClicks.length ? countInClicks[0].seconds : startSeconds;
    resumeSeconds = startSeconds;
    firedIndex = resumeIndex(events, positionTick);
    playing = true;
    lastFrameWall = performance.now();
    syncTransportButtons();
    if (animationId === null) animationId = requestAnimationFrame(frameLoop);
}

/** Same position, new settings: kill what sounds, schedule afresh. */
function restartTransport() {
    // Every control that changes what the piano plays is off while the recording plays.
    if (playSource !== 'piano') throw new Error('restartTransport: the piano is not what plays');
    if (piano) piano.stopAll();
    startTransport(false);
}

/** Cancels a Play still waiting for audio, so it can never start later. */
function cancelPendingStart() {
    startRequest++;
    starting = false;
}

function pausePlayback() {
    cancelPendingStart();
    playing = false;
    if (piano) piano.stopAll();
    pauseRecording();
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    syncTransportButtons();
    view.setPosition(positionTick, { follow: false });
}

function stopPlayback() {
    const wasPlaying = playing;
    cancelPendingStart();
    playing = false;
    if (piano) piano.stopAll();
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    positionTick = 0;
    pauseRecording();
    seekRecording(0);
    syncTransportButtons();
    if (shown) view.setPosition(null, { follow: false });
    if (wasPlaying) window.Telemetry?.record('sheet.play.stop', { traceSamples: traceSamples.length });
}

/** @param {number} tick */
function seek(tick) {
    if (!shown) return;
    positionTick = Math.max(0, Math.min(tick, timelineEndTick(timeline)));
    if (playSource === 'recording') {
        seekRecording(positionTick);
        view.setPosition(positionTick, { follow: false });
    } else if (playing) restartTransport();
    else view.setPosition(positionTick, { follow: false });
    syncReadout();
}

function frameLoop() {
    animationId = null;
    if (playSource === 'recording') {
        recordingFrame();
        return;
    }
    if (!playing || !tempo || !piano) return;
    const now = performance.now();
    clockSeconds += (now - lastFrameWall) / 1000;
    lastFrameWall = now;
    const lead = AUDIO_SCHEDULE_MARGIN_S + piano.audibleLatencySeconds();
    while (countInFired < countInClicks.length && countInClicks[countInFired].seconds <= clockSeconds + lead) {
        const click = countInClicks[countInFired++];
        if (click.seconds + COUNT_IN_CLICK_S < clockSeconds) continue;
        piano.playMidiAudibleIn(click.accent ? COUNT_IN_ACCENT_MIDI : COUNT_IN_BEAT_MIDI, COUNT_IN_CLICK_S,
            Math.max(0, click.seconds - clockSeconds));
    }
    while (firedIndex < events.length) {
        const event = events[firedIndex];
        const start = Math.max(tempo.tickToSeconds(event.startTick), resumeSeconds);
        if (start > clockSeconds + lead) break;
        firedIndex++;
        const end = tempo.tickToSeconds(event.startTick + event.durationTicks);
        // A stalled frame (hidden tab) still fires every passed note, but a
        // note sounds only if it would still be ringing now.
        if (end <= clockSeconds) continue;
        const inSeconds = Math.max(0, start - clockSeconds);
        const seconds = end - Math.max(start, clockSeconds);
        piano.playMidiChordAudibleIn(event.midis, seconds, inSeconds);
    }
    if (clockSeconds >= 0 || !countInClicks.length) {
        positionTick = Math.max(positionTick, Math.min(tempo.secondsToTick(Math.max(0, clockSeconds)), timelineEndTick(timeline)));
    }
    if (clockSeconds >= tempo.totalSeconds) {
        stopPlayback();
        syncReadout();
        return;
    }
    view.setPosition(positionTick, { follow: state.follow });
    if (now - lastTraceRedraw >= TRACE_REDRAW_MS) {
        lastTraceRedraw = now;
        view.setTrace(traceSamples);
    }
    syncReadout();
    animationId = requestAnimationFrame(frameLoop);
}

//-------------------------------------------------------------------
// Following the recording (decision 6, 2026-12-14)
//-------------------------------------------------------------------

/** The recording player's size; CSS scales it to its box. */
const RECORDING_WIDTH = 240;
const RECORDING_HEIGHT = 135;
/**
 * The API reports the playing time a few times a second; between reports
 * the clock runs on, but never further than this past the last report.
 */
const MEDIA_EXTRAPOLATE_MAX_S = 0.5;

/**
 * The YouTube player, made the first time the recording is chosen and kept
 * (hidden) when the piano is chosen again.
 * @type {{ player: YT.Player, videoId: string, ready: Promise<YT.Player>, isReady: boolean } | null}
 */
let recorder = null;
/** The last playing time the player reported, and when. */
let media = { seconds: 0, wall: 0 };
/** True only while the player is actually advancing (not buffering). */
let mediaRunning = false;
/** The recording is inside the sheet's bars (not its intro or outro): sung samples belong to a tick. */
let recordingInBars = false;

/**
 * Plays the recording instead of the piano, or the piano again. Whatever
 * sounds stops first (the playback law), the play position carries over,
 * and the sheet redraws in the key the recording is in.
 * @param {PlaySource} source
 */
function setSource(source) {
    if (source === playSource || !open) return;
    if (source === 'recording' && !clock) throw new Error('setSource: the open sheet has no recording');
    const next = deriveDisplay(open, displayChoices({ source }));
    const prepared = prepareView(next, layoutWidth(), state.sizePct / 100);
    if (!prepared.ok) return;
    pausePlayback();
    playSource = source;
    showDisplay(next, prepared.commit);
    syncControls();
    window.Telemetry?.record('sheet.source', { source });
    if (source === 'recording') {
        void openRecorder().then(() => seekRecording(positionTick), reportRecordingLoadError);
    }
}

/** Back to the piano without a redraw (a sheet is opening or closing). */
function leaveRecording() {
    pauseRecording();
    playSource = 'piano';
    mediaRunning = false;
    recordingInBars = false;
}

/**
 * The player for the open sheet's video, created or switched to it.
 * Rejects when the YouTube API cannot load.
 */
async function openRecorder() {
    if (!clock) throw new Error('openRecorder: the open sheet has no recording');
    const videoId = clock.videoId;
    if (recorder) {
        const player = await recorder.ready;
        if (recorder.videoId !== videoId) {
            recorder.videoId = videoId;
            player.cueVideoById(videoId);
        }
        return player;
    }
    const api = await YouTubeIframeApi.load();
    /** @type {(player: YT.Player) => void} */
    let markReady = () => {};
    const ready = /** @type {Promise<YT.Player>} */ (new Promise(resolve => { markReady = resolve; }));
    const player = new api.Player('recordingMount', {
        width: String(RECORDING_WIDTH),
        height: String(RECORDING_HEIGHT),
        videoId,
        playerVars: { playsinline: 1, rel: 0, origin: window.location.origin },
        events: {
            onReady: () => {
                player.setVolume(AudioVolume.MEDIA_PERCENT);
                if (recorder) recorder.isReady = true;
                markReady(player);
            },
            onStateChange: event => recordingStateChanged(event.data),
            onError: event => reportRecordingError(Number(event.data))
        }
    });
    recorder = { player, videoId, ready, isReady: false };
    return ready;
}

/** @param {number} state a YT.PlayerState */
function recordingStateChanged(state) {
    if (playSource !== 'recording') return;
    const advancing = state === YT.PlayerState.PLAYING;
    const holding = state === YT.PlayerState.BUFFERING;
    if (advancing && recorder) media = { seconds: recorder.player.getCurrentTime(), wall: performance.now() };
    mediaRunning = advancing;
    const wasPlaying = playing;
    // Played or paused from the player's own controls too: the sheet follows.
    playing = advancing || (holding && playing);
    if (playing && !wasPlaying) {
        lastFrameWall = performance.now();
        if (animationId === null) animationId = requestAnimationFrame(frameLoop);
    } else if (!playing && wasPlaying) {
        if (animationId !== null) cancelAnimationFrame(animationId);
        animationId = null;
        view.setPosition(positionTick, { follow: false });
    }
    syncTransportButtons();
}

async function playRecording() {
    if (!clock || !shown) return;
    const request = ++startRequest;
    starting = true;
    syncTransportButtons();
    /** @type {YT.Player} */
    let player;
    try {
        player = await openRecorder();
    } catch (err) {
        if (request !== startRequest) return;
        starting = false;
        syncTransportButtons();
        reportRecordingLoadError(err);
        return;
    }
    if (request !== startRequest) return;
    starting = false;
    syncTransportButtons();
    if (positionTick >= timelineEndTick(timeline)) {
        positionTick = 0;
        seekRecording(0);
    }
    if (positionTick === 0) traceSamples = [];
    player.playVideo();
    window.Telemetry?.record('sheet.play.start', {
        source: 'recording', level: shown.level, ...shownTransposition(),
        harmony: drawnHarmony() ? state.harmony : 'off', listening: traceSession.listening
    });
}

function pauseRecording() {
    mediaRunning = false;
    if (recorder && recorder.isReady) recorder.player.pauseVideo();
}

/** Moves the recording to a tick of the sheet (once the player exists). @param {number} tick */
function seekRecording(tick) {
    if (!recorder || !clock || playSource !== 'recording') return;
    const seconds = clock.secondsAtTick(tick);
    media = { seconds, wall: performance.now() };
    void recorder.ready.then(player => player.seekTo(seconds, true));
}

/** The recording's playing time now, run on from the last report while it advances. @param {number} now */
function mediaSeconds(now) {
    if (!recorder) return media.seconds;
    const reported = recorder.player.getCurrentTime();
    if (reported !== media.seconds) media = { seconds: reported, wall: now };
    if (!mediaRunning) return media.seconds;
    return media.seconds + Math.min(MEDIA_EXTRAPOLATE_MAX_S, (now - media.wall) / 1000 * recorder.player.getPlaybackRate());
}

/** One frame while the recording plays: the cursor goes where the recording is. */
function recordingFrame() {
    if (!playing || !clock) return;
    const now = performance.now();
    const seconds = mediaSeconds(now);
    recordingInBars = seconds >= clock.startSeconds && seconds < clock.endSeconds;
    positionTick = Math.min(clock.tickAtSeconds(seconds), timelineEndTick(timeline));
    view.setPosition(positionTick, { follow: state.follow });
    if (now - lastTraceRedraw >= TRACE_REDRAW_MS) {
        lastTraceRedraw = now;
        view.setTrace(traceSamples);
    }
    syncReadout();
    animationId = requestAnimationFrame(frameLoop);
}

const RECORDING_ERRORS = Object.freeze(/** @type {Record<number, string>} */ ({
    2: 'YouTube refused the video id',
    5: 'the browser could not play this video',
    100: 'the video was removed or made private',
    101: 'the video\'s owner does not allow it to play on other sites',
    150: 'the video\'s owner does not allow it to play on other sites'
}));

/** @param {number} code a YouTube player error code */
function reportRecordingError(code) {
    if (!clock) return;
    const videoId = clock.videoId;
    const why = RECORDING_ERRORS[code] || `YouTube player error ${code}`;
    console.warn(`Sheet recording error (${code}): ${why}`);
    window.Telemetry?.record('sheet.recording.error', { code });
    playing = false;
    mediaRunning = false;
    syncTransportButtons();
    showNotice(`The recording cannot play here: ${why}.`, [
        { label: 'Play the piano instead', action: () => { clearNotice(); setSource('piano'); } },
        { label: 'Open it on YouTube', action: () => { window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, '_blank', 'noopener'); } }
    ]);
}

/** @param {unknown} err */
function reportRecordingLoadError(err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.warn(`Sheet recording player did not load: ${detail}`);
    window.Telemetry?.record('sheet.recording.error', { code: 'load' });
    showNotice(`The YouTube player did not load (${detail}). Check the connection or any content blocker, then try again.`, [
        { label: 'Try again', action: () => { clearNotice(); void openRecorder().then(() => seekRecording(positionTick), reportRecordingLoadError); } },
        { label: 'Play the piano instead', action: () => { clearNotice(); setSource('piano'); } }
    ]);
}

//-------------------------------------------------------------------
// Microphone
//-------------------------------------------------------------------

const traceSession = PitchDetectCore.createTraceSession({
    pauseOnSilence: () => false,
    onAccepted: sample => {
        liveSung = { midi: sample.midi, cents: sample.cents, note: sample.note };
        const now = performance.now();
        const inMusic = playSource === 'recording' ? recordingInBars : clockSeconds >= 0;
        if (playing && inMusic && now - lastTracePushWall >= TRACE_SAMPLE_MIN_MS && traceSamples.length < TRACE_SAMPLE_CAP) {
            lastTracePushWall = now;
            traceSamples.push({ tick: Math.round(positionTick * 10) / 10, midi: Math.round(sample.midi * 100) / 100 });
        }
        syncReadout();
    },
    onSilence: () => {
        liveSung = null;
        syncReadout();
    },
    frameCallbackIntervalMs: 40
});

async function toggleListening() {
    if (traceSession.listening) {
        traceSession.stop();
        liveSung = null;
        syncListenButton();
        syncReadout();
        return;
    }
    traceSession.reset();
    const ok = await traceSession.start();
    if (!ok) {
        window.Telemetry?.record('sheet.mic.error');
        showNotice('The microphone is unavailable or was refused. Allow microphone access for this site in the browser, then press Listen again.', [
            { label: 'Listen again', action: () => { clearNotice(); void toggleListening(); } }
        ]);
        return;
    }
    window.Telemetry?.record('sheet.mic.start');
    syncListenButton();
}

function syncListenButton() {
    PracticeControls.syncPressed('listenBtn', traceSession.listening);
    getEl('listenBtn')?.classList.toggle('listening', traceSession.listening);
}

//-------------------------------------------------------------------
// Readouts and controls
//-------------------------------------------------------------------

/** The melody note sounding at the play position (transposed), or null. */
function targetMidi() {
    if (!shown || !shown.melody.length) return null;
    for (const note of shown.melody) {
        const start = absoluteTick(timeline, note);
        if (start <= positionTick && positionTick < start + note.durationTicks) return note.midi;
        if (start > positionTick) break;
    }
    return null;
}

function syncReadout() {
    const sung = getEl('sungValue');
    const target = getEl('targetValue');
    const off = getEl('offValue');
    if (!sung || !target || !off) return;
    sung.textContent = liveSung ? `${liveSung.note} ${formatCents(liveSung.cents)}c` : '--';
    const midi = targetMidi();
    target.textContent = midi === null ? '--' : midiToPitchString(midi);
    off.textContent = midi !== null && liveSung ? formatOffBy((liveSung.midi - midi) * 100) : '--';
}

/** Cents within a semitone, whole semitones beyond (a wrong octave reads "-12 st"). @param {number} cents */
function formatOffBy(cents) {
    if (Math.abs(cents) < 100) return `${formatCents(cents)}c`;
    const semitones = Math.round(cents / 100);
    return `${semitones > 0 ? '+' : ''}${semitones} st`;
}

/** @param {number} midi */
function pitchLabel(midi) {
    return midiToPitchString(midi);
}

/** @param {{ root: number, type: string }} key */
function keyLabel(key) {
    const name = NOTE_NAMES[key.root];
    const spelled = preferredScaleRootName(name) || name;
    return `${spelled}${key.type === 'minor' ? ' minor' : ' major'}`;
}

function syncControls() {
    const has = Boolean(open && shown);
    const top = open ? LEVELS.indexOf(open.writable.level) : LEVELS.length - 1;
    document.querySelectorAll('[data-sheet-level]').forEach(el => {
        const button = /** @type {HTMLButtonElement} */ (el);
        const level = /** @type {Level} */ (button.dataset.sheetLevel);
        button.disabled = LEVELS.indexOf(level) > top;
        button.classList.toggle('selected', level === shownLevel());
    });
    const levelNote = getEl('levelNote');
    if (levelNote) {
        levelNote.textContent = !open || top === LEVELS.length - 1 ? ''
            : open.writable.problem ? `Shown up to ${LEVELS[top]}: ${open.writable.problem}`
                : `This sheet goes up to ${LEVELS[top]}${top === 0 ? ' (no melody)' : ' (no piano part)'}`;
        levelNote.hidden = !levelNote.textContent;
    }
    const title = getEl('songTitle');
    const artist = getEl('songArtist');
    if (title) title.textContent = open ? (open.sheet.song.title || open.name) : 'No sheet open';
    if (artist) artist.textContent = open && open.sheet.song.artist ? open.sheet.song.artist : '';
    const keyValue = getEl('keyValue');
    if (keyValue) keyValue.textContent = shown ? keyLabel(timeline[0].key) : '--';
    PracticeControls.setValueText('keyShiftValue', open ? formatSigned(shownTransposition().keySemitones) : '--');
    PracticeControls.setValueText('melodyOctaveValue', open ? formatOctaves(shownTransposition().melodyOctaves) : '--');
    PracticeControls.setValueText('rangeLowValue', pitchLabel(state.rangeLow));
    PracticeControls.setValueText('rangeHighValue', pitchLabel(state.rangeHigh));
    PracticeControls.setValueText('speedPctValue', `${state.speedPct}%`);
    PracticeControls.setValueText('sizePctValue', `${state.sizePct}%`);
    PracticeControls.syncToggle('playMelodyToggle', state.playMelody);
    PracticeControls.syncToggle('playHarmonyToggle', state.playHarmony);
    PracticeControls.syncToggle('playPianoToggle', state.playPiano);
    PracticeControls.syncToggle('countInToggle', state.countIn);
    PracticeControls.syncToggle('followToggle', state.follow);
    const recording = playSource === 'recording';
    /** @param {string} id @param {boolean} disabled */
    const setDisabled = (id, disabled) => {
        const control = /** @type {HTMLInputElement | HTMLButtonElement | null} */ (getEl(id));
        if (control) control.disabled = disabled;
    };
    // While the recording plays, Sheet's piano is silent: its switches are off.
    setDisabled('playMelodyToggle', recording || !shown || !shown.melody.length);
    setDisabled('playHarmonyToggle', recording || !drawnHarmony());
    setDisabled('playPianoToggle', recording);
    setDisabled('countInToggle', recording);
    setDisabled('fitRangeBtn', recording || !open || !open.sheet.melody.length);
    syncHarmonyControls();
    syncSourceControls();
    PracticeControls.syncStepperDisabled((key, delta) => stepDisabled(key, delta));
    ['playBtn', 'stopBtn', 'printBtn'].forEach(id => {
        const button = /** @type {HTMLButtonElement | null} */ (getEl(id));
        if (button) button.disabled = !has;
    });
    syncTransportButtons();
    syncReadout();
}

/** @param {number} value */
function formatSigned(value) {
    return value === 0 ? '0' : `${value > 0 ? '+' : ''}${value}`;
}

/** @param {number} octaves */
function formatOctaves(octaves) {
    return octaves === 0 ? 'as written' : `${formatSigned(octaves)} oct`;
}

function syncTransportButtons() {
    const play = getEl('playBtn');
    if (!play) return;
    const label = play.querySelector('.button-text');
    if (label) label.textContent = playing ? 'Pause' : starting ? 'Starting' : 'Play';
    play.setAttribute('aria-label', playing ? 'Pause' : starting ? 'Starting: press again to cancel' : 'Play the sheet');
}

/** @param {string} key @param {number} delta */
function stepDisabled(key, delta) {
    switch (key) {
        case 'keyShift':
            // The recording cannot change key (decision 6).
            return !open || playSource === 'recording'
                || !transpositionFits(open.sheet, { ...open.transposition, keySemitones: open.transposition.keySemitones + delta });
        case 'melodyOctave': {
            if (!open) return true;
            const melodyOctaves = open.transposition.melodyOctaves + delta;
            return !transpositionFits(open.sheet, { ...open.transposition, melodyOctaves })
                || (playSource === 'recording' && !transpositionFits(open.sheet, { keySemitones: 0, melodyOctaves }));
        }
        case 'rangeLow': return PracticeControls.stepDisabled(RANGE_VALUES.filter(value => value < state.rangeHigh), state.rangeLow, delta);
        case 'rangeHigh': return PracticeControls.stepDisabled(RANGE_VALUES.filter(value => value > state.rangeLow), state.rangeHigh, delta);
        // The recording plays at its own speed.
        case 'speedPct': return playSource === 'recording' || PracticeControls.stepDisabled(SPEED_VALUES, state.speedPct, delta);
        case 'sizePct': return PracticeControls.stepDisabled(SIZE_VALUES, state.sizePct, delta);
        default: throw new Error(`Unknown stepper ${key}`);
    }
}

/** @param {string} key @param {number} delta */
function step(key, delta) {
    if (stepDisabled(key, delta)) return;
    switch (key) {
        case 'keyShift':
            if (!open) return;
            setTransposition({ ...open.transposition, keySemitones: open.transposition.keySemitones + delta });
            return;
        case 'melodyOctave':
            if (!open) return;
            setTransposition({ ...open.transposition, melodyOctaves: open.transposition.melodyOctaves + delta });
            return;
        case 'rangeLow':
            setRange(/** @type {number} */ (PracticeControls.stepValue(RANGE_VALUES.filter(value => value < state.rangeHigh), state.rangeLow, delta)), state.rangeHigh);
            return;
        case 'rangeHigh':
            setRange(state.rangeLow, /** @type {number} */ (PracticeControls.stepValue(RANGE_VALUES.filter(value => value > state.rangeLow), state.rangeHigh, delta)));
            return;
        case 'speedPct':
            state.speedPct = /** @type {number} */ (PracticeControls.stepValue(SPEED_VALUES, state.speedPct, delta));
            saveSettings();
            if (playing) restartTransport();
            syncControls();
            return;
        case 'sizePct': {
            const nextSize = /** @type {number} */ (PracticeControls.stepValue(SIZE_VALUES, state.sizePct, delta));
            if (shown) {
                const display = currentDisplay();
                const prepared = prepareView(display, layoutWidth(), nextSize / 100);
                if (!prepared.ok) return;
                state.sizePct = nextSize;
                saveSettings();
                showDisplay(display, prepared.commit);
                syncControls();
                return;
            }
            state.sizePct = nextSize;
            saveSettings();
            syncControls();
            return;
        }
        default: throw new Error(`Unknown stepper ${key}`);
    }
    saveSettings();
    syncControls();
}

/** @param {Transposition} transposition */
function setTransposition(transposition) {
    if (!open) return;
    const next = { ...open, transposition };
    const display = deriveDisplay(next, displayChoices());
    const prepared = prepareView(display, layoutWidth(), state.sizePct / 100);
    if (!prepared.ok) return;
    try {
        saveDocumentEntry(next);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        console.warn(`Sheet save failed (storage): ${detail}`);
        window.Telemetry?.record('sheet.load.error', { origin: open.origin, code: 'storage' });
        showNotice(`The transposition could not be saved in browser storage (${detail}).`, OPEN_FIXES());
        return;
    }
    open = next;
    showDisplay(display, prepared.commit);
    replayAfterRedraw();
    syncControls();
}

/** @param {{ sheet: LeadSheet, transposition: Transposition, name: string }} doc */
function saveDocumentEntry(doc) {
    /** @type {StoredSheet} */
    const entry = { sheet: doc.sheet, transposition: doc.transposition, name: doc.name };
    SettingsStore.saveJson(StorageKeys.SHEET_DOCUMENT, entry);
}

function fitToRange() {
    if (!open) return;
    const fitted = fitTransposition(open.sheet, { lowMidi: state.rangeLow, highMidi: state.rangeHigh });
    if (fitted === null) return;
    setTransposition(fitted);
}

/** @param {Level} level */
function setLevel(level) {
    if (!open) {
        state.level = level;
        saveSettings();
        syncControls();
        return;
    }
    const display = deriveDisplay(open, displayChoices({ level }));
    const prepared = prepareView(display, layoutWidth(), state.sizePct / 100);
    if (!prepared.ok) return;
    state.level = level;
    saveSettings();
    clearNotice();
    showDisplay(display, prepared.commit);
    replayAfterRedraw();
    syncControls();
}

/** @param {HarmonyDirection} direction */
function setHarmony(direction) {
    if (!open) {
        state.harmony = direction;
        saveSettings();
        syncControls();
        return;
    }
    const display = deriveDisplay(open, displayChoices({ harmony: direction }));
    const prepared = prepareView(display, layoutWidth(), state.sizePct / 100);
    if (!prepared.ok) return;
    state.harmony = direction;
    saveSettings();
    showDisplay(display, prepared.commit);
    replayAfterRedraw();
    syncControls();
    window.Telemetry?.record('sheet.harmony', {
        direction, written: direction === 'off' ? null : Boolean(drawnHarmony()),
        reason: harmonyProblem()?.reason ?? null
    });
}

/**
 * The singer's range. With a sheet open only the harmony part reads it,
 * so the part is written again inside the new range.
 * @param {number} rangeLow
 * @param {number} rangeHigh
 */
function setRange(rangeLow, rangeHigh) {
    if (open && harmonyPart) {
        const display = deriveDisplay(open, displayChoices({ rangeLow, rangeHigh }));
        const prepared = prepareView(display, layoutWidth(), state.sizePct / 100);
        if (!prepared.ok) return;
        state.rangeLow = rangeLow;
        state.rangeHigh = rangeHigh;
        saveSettings();
        showDisplay(display, prepared.commit);
        replayAfterRedraw();
        syncControls();
        return;
    }
    state.rangeLow = rangeLow;
    state.rangeHigh = rangeHigh;
    saveSettings();
    syncControls();
}

/** The Harmony row: the direction chosen, and why no part is drawn when none is. */
function syncHarmonyControls() {
    const staves = Boolean(shown && shown.level !== 'L1');
    document.querySelectorAll('[data-sheet-harmony]').forEach(el => {
        const button = /** @type {HTMLButtonElement} */ (el);
        button.disabled = !staves;
        button.classList.toggle('selected', button.dataset.sheetHarmony === state.harmony);
    });
    const note = /** @type {HTMLElement} */ (getEl('harmonyNote'));
    if (!shown || state.harmony === 'off') {
        note.hidden = true;
        note.textContent = '';
        return;
    }
    if (!staves) {
        fillNote(note, 'The harmony part is drawn at L2 and L3.', []);
        return;
    }
    const problem = harmonyProblem();
    if (!problem) {
        note.hidden = true;
        note.textContent = '';
        return;
    }
    const other = state.harmony === 'below' ? 'above' : 'below';
    const why = 'message' in problem
        ? `The harmony part could not be written: ${problem.message}`
        : `No part fits ${state.harmony} this melody inside your range (${pitchLabel(state.rangeLow)} to ${pitchLabel(state.rangeHigh)}).`;
    fillNote(note, why, [
        { label: `Try ${other}`, action: () => setHarmony(other) },
        { label: 'Harmony off', action: () => setHarmony('off') }
    ]);
}

/** The Play row: offered only for a sheet made from a YouTube recording. */
function syncSourceControls() {
    const row = /** @type {HTMLElement} */ (getEl('sourceRow'));
    row.hidden = !clock;
    document.querySelectorAll('[data-sheet-source]').forEach(el => {
        const button = /** @type {HTMLButtonElement} */ (el);
        button.classList.toggle('selected', button.dataset.sheetSource === playSource);
    });
    const recording = playSource === 'recording';
    /** @type {HTMLElement} */ (getEl('recordingBox')).hidden = !recording;
    const note = /** @type {HTMLElement} */ (getEl('sourceNote'));
    if (recording) fillNote(note, 'The recording plays and the score follows it. Sheet\'s piano is silent, and the key and speed are the recording\'s.', []);
    else {
        note.hidden = true;
        note.textContent = '';
    }
}

function saveSettings() {
    SettingsStore.save(STORAGE_KEY, state, PERSISTED_KEYS);
}

//-------------------------------------------------------------------
// Group view and print
//-------------------------------------------------------------------

async function toggleFullscreen() {
    if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
    }
    const stage = /** @type {HTMLElement} */ (getEl('sheetStage'));
    try {
        await stage.requestFullscreen();
    } catch (err) {
        showNotice(`Full screen was refused by the browser (${err instanceof Error ? err.message : String(err)}). Use the Size control for a larger sheet.`, []);
    }
}

function syncFullscreenButton() {
    PracticeControls.syncPressed('fullscreenBtn', Boolean(document.fullscreenElement));
}

// Printing draws the sheet at paper width; the screen layout comes back after.
window.addEventListener('beforeprint', () => {
    if (shown) {
        view.setPosition(null, { follow: false });
        view.render(shown, { width: PRINT_WIDTH, scale: 1, harmony: drawnHarmony() });
    }
});
window.addEventListener('afterprint', () => {
    if (shown) renderView(layoutWidth(), state.sizePct / 100);
});

//-------------------------------------------------------------------
// Wiring
//-------------------------------------------------------------------

function wire() {
    getEl('playBtn')?.addEventListener('click', () => { void togglePlay(); });
    getEl('stopBtn')?.addEventListener('click', () => { stopPlayback(); syncReadout(); });
    getEl('listenBtn')?.addEventListener('click', () => { void toggleListening(); });
    getEl('exampleBtn')?.addEventListener('click', () => { void loadExample(); });
    getEl('openBtn')?.addEventListener('click', () => /** @type {HTMLInputElement} */ (getEl('sheetFileInput')).click());
    const input = /** @type {HTMLInputElement} */ (getEl('sheetFileInput'));
    input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        input.value = '';
        if (file) void loadFile(file);
    });
    document.addEventListener('dragover', event => { event.preventDefault(); });
    document.addEventListener('drop', event => {
        event.preventDefault();
        const file = event.dataTransfer && event.dataTransfer.files[0];
        if (file) void loadFile(file);
    });
    getEl('fitRangeBtn')?.addEventListener('click', fitToRange);
    getEl('printBtn')?.addEventListener('click', () => window.print());
    getEl('fullscreenBtn')?.addEventListener('click', () => { void toggleFullscreen(); });
    document.addEventListener('fullscreenchange', syncFullscreenButton);
    document.querySelectorAll('[data-sheet-level]').forEach(el => {
        el.addEventListener('click', () => setLevel(/** @type {Level} */ (/** @type {HTMLElement} */ (el).dataset.sheetLevel)));
    });
    document.querySelectorAll('[data-sheet-harmony]').forEach(el => {
        el.addEventListener('click', () => setHarmony(/** @type {HarmonyDirection} */ (/** @type {HTMLElement} */ (el).dataset.sheetHarmony)));
    });
    document.querySelectorAll('[data-sheet-source]').forEach(el => {
        el.addEventListener('click', () => setSource(/** @type {PlaySource} */ (/** @type {HTMLElement} */ (el).dataset.sheetSource)));
    });
    PracticeControls.wireSteppers(step);
    PracticeControls.wireToggle('playMelodyToggle', state.playMelody, on => { state.playMelody = on; saveSettings(); if (playing) restartTransport(); });
    PracticeControls.wireToggle('playHarmonyToggle', state.playHarmony, on => { state.playHarmony = on; saveSettings(); if (playing) restartTransport(); });
    PracticeControls.wireToggle('playPianoToggle', state.playPiano, on => { state.playPiano = on; saveSettings(); if (playing) restartTransport(); });
    PracticeControls.wireToggle('countInToggle', state.countIn, on => { state.countIn = on; saveSettings(); });
    PracticeControls.wireToggle('followToggle', state.follow, on => { state.follow = on; saveSettings(); });
    let lastWidth = layoutWidth();
    /** @type {number | null} */
    let resizeFrame = null;
    // Redrawing changes the host's height (and can bring a scrollbar), so
    // it runs in the next frame, outside the observer's delivery loop.
    new ResizeObserver(() => {
        if (resizeFrame !== null) return;
        resizeFrame = requestAnimationFrame(() => {
            resizeFrame = null;
            const width = layoutWidth();
            if (width === lastWidth) return;
            lastWidth = width;
            if (shown && !window.matchMedia('print').matches) renderView(width, state.sizePct / 100);
        });
    }).observe(/** @type {HTMLElement} */ (getEl('sheetHost')));
}

function init() {
    SettingsStore.load(STORAGE_KEY, state, PERSISTED_KEYS);
    if (!LEVELS.includes(state.level)) state.level = 'L3';
    if (!HARMONY_DIRECTIONS.includes(state.harmony)) state.harmony = 'below';
    wire();
    window.addEventListener('message', receiveImport);
    restoreStored();
    startImportWait();
    syncControls();
    // Named state inspection for the test suite.
    window.sheetDebug = {
        shownLevel: () => (shown ? shown.level : null),
        transposition: () => (open ? { ...open.transposition } : null),
        keyRoot: () => (shown ? timeline[0].key.root : null),
        systemCount: () => view.systemCount(),
        drawnBars: () => view.drawnBars(),
        playing: () => playing,
        pianoLoaded: () => piano !== null,
        positionTick: () => positionTick,
        events: () => events.map(event => ({ ...event })),
        harmony: () => {
            const notes = drawnHarmony();
            const problem = harmonyProblem();
            return notes ? { notes: notes.length } : problem ? { reason: problem.reason } : null;
        },
        source: () => playSource,
        recordingVideo: () => (clock ? clock.videoId : null),
        traceCount: () => traceSamples.length,
        openRaw: (/** @type {unknown} */ raw) => openSheet(raw, 'file', 'test sheet', null).ok
    };
    document.dispatchEvent(new CustomEvent('voice-wei-sheet-ready'));
}

init();
