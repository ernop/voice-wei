// @ts-check
//-----------------------------------------------------------------------
// SHEET PAGE
// Opens one lead sheet (lead-sheet.js format) and lets the singer read,
// hear and sing it: level L1/L2/L3 switching, transposition (fit to the
// singer's range), piano playback of melody and chords/accompaniment,
// a live sung-pitch trace on the vocal staff, a large group view and a
// clean print. Drawing lives in sheet-view.js, musical derivations in
// sheet-model.js; this file owns state, controls, the transport and the
// microphone. docs/tools.md, "Sheet"; docs/architecture.md, "The
// lead-sheet document".
//-----------------------------------------------------------------------

import { LEVELS, isLeadSheetError, reduceToLevel, validateLeadSheet } from './lead-sheet.js';
import {
    barTimeline, fitTransposition, playbackEvents, tempoMap, timelineEndTick, transpositionFits, transposeSheet, barAtTick,
    absoluteTick, resumeIndex, writableLevel, NO_TRANSPOSITION
} from './sheet-model.js';
import { createSheetView } from './sheet-view.js';

/** @typedef {import('./sheet-model.js').LeadSheet} LeadSheet */
/** @typedef {'L1' | 'L2' | 'L3'} Level */
/** @typedef {'example' | 'file' | 'stored' | 'overlay'} SheetOrigin */
/** @typedef {{ ok: true } | { ok: false, message: string }} OpenResult */
/** @typedef {import('./sheet-model.js').Transposition} Transposition */
/** @typedef {{ sheet: unknown, transposition: Transposition, name: string }} StoredSheet */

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
    playMelody: true,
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
    const notice = /** @type {HTMLElement} */ (getEl('sheetNotice'));
    notice.textContent = '';
    const text = document.createElement('span');
    text.className = 'sheet-notice-text';
    text.textContent = message;
    notice.appendChild(text);
    for (const fix of fixes) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'vf-btn sheet-notice-fix';
        button.textContent = fix.label;
        button.addEventListener('click', fix.action);
        notice.appendChild(button);
    }
    notice.hidden = false;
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
    try {
        saveDocumentEntry(nextOpen);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return reportLoadError(origin, 'storage', `${name} could not be saved in browser storage (${detail}), so it was not opened. Free site storage or reload and try again.`);
    }
    open = nextOpen;
    stopPlayback();
    positionTick = 0;
    traceSamples = [];
    clearNotice();
    window.Telemetry?.record('sheet.load', { origin, level: sheet.level, drawable: writable.level, bars: sheet.bars.length, ...open.transposition });
    const rendered = rebuild();
    if (!rendered.ok) {
        if (origin === 'overlay') window.Telemetry?.record('sheet.import.error', { code: 'render' });
        return rendered;
    }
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
    openSheet(entry.sheet, 'stored', entry.name, entry.transposition);
}

function renderEmpty() {
    open = null;
    shown = null;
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
    window.Telemetry?.record('sheet.import.error', { code });
    showNotice(message, OPEN_FIXES());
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
    const url = new URL(window.location.href);
    if (url.searchParams.has(IMPORT_PARAM)) {
        url.searchParams.delete(IMPORT_PARAM);
        history.replaceState(history.state, '', url);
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
    endImportWait();
    /** @param {OpenResult} result */
    const answer = result => {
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
        if (data.protocol !== IMPORT_PROTOCOL || typeof data.name !== 'string' || !data.name.trim()) {
            const message = `Lyrics Overlay sent a message this page cannot read (protocol ${describeValue(data.protocol).slice(0, 12)}, expected ${IMPORT_PROTOCOL}, with a song name). Update Lyrics Overlay or voice-wei so both speak the same version, or save the sheet there and open the file here.`;
            reportImportError('protocol', message);
            answer({ ok: false, message });
            return;
        }
        const result = openSheet(data.sheet, 'overlay', data.name.trim().slice(0, MAX_IMPORT_NAME), null);
        answer(result);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const message = `Sheet import failed unexpectedly: ${detail}`;
        console.error('Sheet import failed:', err);
        reportImportError('internal', message);
        answer({ ok: false, message });
    }
}

//-------------------------------------------------------------------
// Derived sheet and drawing
//-------------------------------------------------------------------

/** The level shown: the chosen one, or the highest the open sheet can draw when that is lower. */
function shownLevel() {
    if (!open) return state.level;
    const top = LEVELS.indexOf(open.writable.level);
    return /** @type {Level} */ (LEVELS[Math.min(LEVELS.indexOf(state.level), top)]);
}

function layoutWidth() {
    const host = /** @type {HTMLElement} */ (getEl('sheetHost'));
    return Math.max(240, host.clientWidth - LAYOUT_SIDE_ROOM);
}

/**
 * Recomputes the shown sheet and redraws. A change while playing
 * restarts the transport from the same tick so no old-settings note can
 * sound after the change (the playback law).
 * @returns {OpenResult}
 */
function rebuild() {
    if (!open) return { ok: true };
    shown = reduceToLevel(transposeSheet(open.sheet, open.transposition), shownLevel());
    timeline = barTimeline(shown);
    const rendered = renderView(layoutWidth(), state.sizePct / 100);
    if (playing) {
        if (rendered.ok) restartTransport();
        else pausePlayback();
    }
    syncControls();
    return rendered;
}

/** @param {number} width @param {number} scale @returns {OpenResult} */
function renderView(width, scale) {
    if (!shown) return { ok: true };
    try {
        view.render(shown, { width, scale });
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const notice = `This sheet could not be drawn at ${shown.level}: ${message}`;
        console.error('Sheet render failed:', err);
        window.Telemetry?.record('sheet.render.error', { level: shown.level });
        showNotice(notice, [
            ...(shown.level !== 'L1' ? [{ label: 'Show L1 (chords and words)', action: () => setLevel('L1') }] : []),
            ...OPEN_FIXES()
        ]);
        return { ok: false, message: notice };
    }
    view.setTrace(traceSamples);
    view.setPosition(playing || positionTick > 0 ? positionTick : null, { follow: false });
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
        level: shown.level, speedPct: state.speedPct, ...(open ? open.transposition : NO_TRANSPOSITION),
        melody: state.playMelody, piano: state.playPiano, countIn: state.countIn, listening: traceSession.listening
    });
}

/** @param {boolean} withCountIn */
function startTransport(withCountIn) {
    if (!shown) return;
    tempo = tempoMap(shown, timeline, state.speedPct / 100);
    events = playbackEvents(shown, timeline, { melody: state.playMelody, piano: state.playPiano });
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
    syncTransportButtons();
    if (shown) view.setPosition(null, { follow: false });
    if (wasPlaying) window.Telemetry?.record('sheet.play.stop', { traceSamples: traceSamples.length });
}

/** @param {number} tick */
function seek(tick) {
    if (!shown) return;
    positionTick = Math.max(0, Math.min(tick, timelineEndTick(timeline)));
    if (playing) restartTransport();
    else view.setPosition(positionTick, { follow: false });
    syncReadout();
}

function frameLoop() {
    animationId = null;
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
// Microphone
//-------------------------------------------------------------------

const traceSession = PitchDetectCore.createTraceSession({
    pauseOnSilence: () => false,
    onAccepted: sample => {
        liveSung = { midi: sample.midi, cents: sample.cents, note: sample.note };
        const now = performance.now();
        if (playing && clockSeconds >= 0 && now - lastTracePushWall >= TRACE_SAMPLE_MIN_MS && traceSamples.length < TRACE_SAMPLE_CAP) {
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
    PracticeControls.setValueText('keyShiftValue', open ? formatSigned(open.transposition.keySemitones) : '--');
    PracticeControls.setValueText('melodyOctaveValue', open ? formatOctaves(open.transposition.melodyOctaves) : '--');
    PracticeControls.setValueText('rangeLowValue', pitchLabel(state.rangeLow));
    PracticeControls.setValueText('rangeHighValue', pitchLabel(state.rangeHigh));
    PracticeControls.setValueText('speedPctValue', `${state.speedPct}%`);
    PracticeControls.setValueText('sizePctValue', `${state.sizePct}%`);
    PracticeControls.syncToggle('playMelodyToggle', state.playMelody);
    PracticeControls.syncToggle('playPianoToggle', state.playPiano);
    PracticeControls.syncToggle('countInToggle', state.countIn);
    PracticeControls.syncToggle('followToggle', state.follow);
    const melodyToggle = /** @type {HTMLInputElement | null} */ (getEl('playMelodyToggle'));
    if (melodyToggle) melodyToggle.disabled = !shown || !shown.melody.length;
    const fit = /** @type {HTMLButtonElement | null} */ (getEl('fitRangeBtn'));
    if (fit) fit.disabled = !open || !open.sheet.melody.length;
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
            return !open || !transpositionFits(open.sheet, { ...open.transposition, keySemitones: open.transposition.keySemitones + delta });
        case 'melodyOctave':
            return !open || !transpositionFits(open.sheet, { ...open.transposition, melodyOctaves: open.transposition.melodyOctaves + delta });
        case 'rangeLow': return PracticeControls.stepDisabled(RANGE_VALUES.filter(value => value < state.rangeHigh), state.rangeLow, delta);
        case 'rangeHigh': return PracticeControls.stepDisabled(RANGE_VALUES.filter(value => value > state.rangeLow), state.rangeHigh, delta);
        case 'speedPct': return PracticeControls.stepDisabled(SPEED_VALUES, state.speedPct, delta);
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
            state.rangeLow = /** @type {number} */ (PracticeControls.stepValue(RANGE_VALUES.filter(value => value < state.rangeHigh), state.rangeLow, delta));
            break;
        case 'rangeHigh':
            state.rangeHigh = /** @type {number} */ (PracticeControls.stepValue(RANGE_VALUES.filter(value => value > state.rangeLow), state.rangeHigh, delta));
            break;
        case 'speedPct':
            state.speedPct = /** @type {number} */ (PracticeControls.stepValue(SPEED_VALUES, state.speedPct, delta));
            saveSettings();
            if (playing) restartTransport();
            syncControls();
            return;
        case 'sizePct':
            state.sizePct = /** @type {number} */ (PracticeControls.stepValue(SIZE_VALUES, state.sizePct, delta));
            saveSettings();
            rebuild();
            return;
        default: throw new Error(`Unknown stepper ${key}`);
    }
    saveSettings();
    syncControls();
}

/** @param {Transposition} transposition */
function setTransposition(transposition) {
    if (!open) return;
    const next = { ...open, transposition };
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
    rebuild();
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
    state.level = level;
    saveSettings();
    rebuild();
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
        view.render(shown, { width: PRINT_WIDTH, scale: 1 });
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
    PracticeControls.wireSteppers(step);
    PracticeControls.wireToggle('playMelodyToggle', state.playMelody, on => { state.playMelody = on; saveSettings(); if (playing) restartTransport(); });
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
        traceCount: () => traceSamples.length,
        openRaw: (/** @type {unknown} */ raw) => openSheet(raw, 'file', 'test sheet', null).ok
    };
    document.dispatchEvent(new CustomEvent('voice-wei-sheet-ready'));
}

init();
