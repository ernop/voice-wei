// @ts-check
//-----------------------------------------------------------------------
// STAFF
// Continuous grand-staff sight singing: a long generated line of metered
// notes on one treble+bass system. Page mode shows the whole sheet to
// sing at your own pace; scroll mode moves the staff right-to-left past
// a fixed now-line while the microphone trace shows where you sang.
// Consumes pattern-practice-core, staff-scroll-view, piano-core,
// pitch-detect-core, practice-controls, settings-store,
// media-session-core.
//
// Practicing happens sideways on a phone, so vertical space is the
// scarce resource: in landscape (and in fullscreen) the page drops the
// site header and shrinks the transport row (body.staff-compact), and
// the scroll view hides the pitch band whenever nothing draws in it.
//-----------------------------------------------------------------------

(function () {
    'use strict';

    const LEAD_IN_BEATS = 4;
    const EXTEND_AHEAD_BEATS = 24;
    const EXTEND_CHUNK_BEATS = 32;
    const SESSION_CAP = 20;
    const SESSIONS_WITH_TRACE = 8;
    const TRACE_SAMPLE_MIN_MS = 50;
    const TRACE_SAMPLE_CAP = 6000;
    // A run shorter than this is a false start, not a reviewable session.
    const SESSION_MIN_BEATS = 4;

    const state = {
        root: 'C',
        octave: 3,
        scaleType: 'major',
        phraseStyle: 'free',
        phraseLesson: 'free_open',
        phraseAlgo: 'arch',
        startAtOne: true,
        rangeLow: 0,
        rangeHigh: 11,
        accidentalRate: 0,
        minLength: 5,
        maxLength: 8,
        returnToInitial: true,
        returnToRoot: false,
        bpm: 60,
        restBeats: 2,
        // Extend each phrase's rest to the next barline AFTER the
        // guaranteed restBeats, so every phrase starts on a downbeat.
        restToBarline: false,
        // How many times each phrase plays in scroll mode. With 2+, the
        // staff jumps back to the phrase start after its span (notes +
        // rest) and plays it again - the phrase is written once.
        phraseRepeats: 1,
        // Repeat passes (2..N) keep their own sound/display choices, so
        // the first pass can teach (tones + guides + numbers) while the
        // repeats are the singer's own.
        repeatHearTones: true,
        repeatShowPitchGuides: true,
        repeatShowDegrees: true,
        measures: 16,
        durationBeats: [1, 2],
        // Manual audible-onset trim on top of the reported device latency:
        // positive sounds notes earlier against the now-line (for devices
        // that under-report their output latency, e.g. some Bluetooth).
        audioOffsetMs: 0,
        pxPerBeat: 26,
        nowFraction: 0.1,
        staffWidthPct: 100,
        hearTones: true,
        showDegrees: true,
        showPitchGuides: true,
        // Where the recorded blue sung line draws: 'off' (nowhere),
        // 'staff' (on the notation itself), or 'band' (the pitch band).
        sungLinePlacement: 'band',
        // Hold guides and the sung line back until each phrase's time is
        // fully over, then reveal - sing blind, check as you go.
        revealAfterPhrase: false,
        showPitchReadout: true,
        // Harmony practice: 'off' or a HARMONY_INTERVALS name. The piano
        // keeps playing the written melody; the guides, the pitch band's
        // frame, and the staff ghost notes move to the harmony line.
        singAbove: 'off',
        // Also sound the harmony note on first passes (never on repeats).
        hearHarmony: false,
        mode: 'page'
    };

    const STORAGE_KEY = StorageKeys.STAFF_SETTINGS;
    const PERSISTED_KEYS = [
        'root', 'octave', 'scaleType', 'phraseStyle', 'phraseLesson', 'phraseAlgo',
        'startAtOne', 'rangeLow', 'rangeHigh', 'accidentalRate', 'minLength', 'maxLength',
        'returnToInitial', 'bpm', 'restBeats', 'restToBarline',
        'phraseRepeats', 'repeatHearTones', 'repeatShowPitchGuides', 'repeatShowDegrees',
        'measures', 'durationBeats', 'audioOffsetMs',
        'pxPerBeat', 'nowFraction', 'staffWidthPct', 'hearTones', 'showDegrees',
        'showPitchGuides', 'sungLinePlacement', 'revealAfterPhrase', 'showPitchReadout',
        'singAbove', 'hearHarmony', 'mode'
    ];

    const SUNG_LINE_PLACEMENTS = ['off', 'staff', 'band'];
    const SING_ABOVE_CHOICES = ['off', ...Object.keys(PatternPracticeCore.HARMONY_INTERVALS)];

    const ADJUSTER_VALUES = {
        bpm: [20, 24, 30, 36, 42, 48, 54, 60, 66, 72, 80, 90, 100, 110, 120, 132, 144, 160, 180, 200],
        restBeats: [0, 0.5, 1, 2, 3, 4],
        measures: [4, 8, 12, 16, 24, 32, 48, 64, 96, 128],
        accidentalRate: [0, 0.05, 0.1, 0.15, 0.25, 0.35],
        audioOffsetMs: [-300, -250, -200, -150, -100, -75, -50, -25, 0, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500],
        minLength: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16],
        maxLength: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32],
        pxPerBeat: [14, 18, 22, 26, 32, 40, 48],
        // Up to 75%: reveal-when-done needs look-back room behind the
        // now-line for a whole revealed phrase.
        nowFraction: [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.75],
        staffWidthPct: [55, 70, 85, 100],
        phraseRepeats: [1, 2, 3, 4]
    };
    const DEFAULT_LESSON_BY_STYLE = Object.freeze({
        free: 'free_open',
        staff: 'staff_steps',
        sight: 'sight_pentachord',
        barbershop: 'barber_tonic',
        genre: 'genre_folk_hymn'
    });

    const getEl = PracticeControls.getEl;

    /** @type {Awaited<ReturnType<typeof PianoCore.createPiano>> | null} */
    let piano = null;
    /** @type {ReturnType<typeof PatternPracticeCore.createContinuousSequence> | null} */
    let sequence = null;
    /** @type {TimedSequenceEvent[]} */
    let timedEvents = [];
    /** @type {StaffTraceSample[]} */
    let traceSamples = [];
    /** Trace loaded from a saved session for review (page mode). */
    let reviewingSession = false;

    let running = false;
    let clockBeat = -LEAD_IN_BEATS;
    let lastFrameWall = 0;
    let firedIndex = 0;
    let firedNoteCount = 0;
    let soundedNoteCount = 0;
    let harmonySoundedCount = 0;
    // Phrase repeat transport: which pass of the current phrase the
    // clock is in (1-based), and the phrase's span - startBeat to the
    // next phrase's start (boundary). Both live on the transport, not
    // the sheet: the phrase is written once and the clock jumps back.
    let passNumber = 1;
    /** @type {{ startBeat: number, boundary: number } | null} */
    let repeatSpan = null;
    /** @type {number | null} */
    let animationId = null;
    let lastTracePushWall = 0;
    /** @type {{ midi: number, wall: number } | null} */
    let lastAcceptedLive = null;

    const readoutGate = new RateGate(60);
    const textDiff = new ValueDiff();

    function saveSettings() {
        SettingsStore.save(STORAGE_KEY, state, PERSISTED_KEYS);
    }

    function rootMidi() { return noteNameToMidi(state.root, state.octave); }

    function msPerBeat() { return 60000 / state.bpm; }

    function keyContext() {
        return {
            rootMidi: rootMidi() ?? 60,
            rootLabel: scaleRootPitchString(state.root, state.octave),
            scaleType: state.scaleType
        };
    }

    function generationOptions() {
        return {
            scaleType: state.scaleType,
            phraseStyle: state.phraseStyle,
            phraseLesson: state.phraseLesson,
            phraseAlgo: state.phraseAlgo,
            startAtOne: state.startAtOne,
            rangeLow: state.rangeLow,
            rangeHigh: state.rangeHigh,
            minLength: state.minLength,
            maxLength: state.maxLength,
            returnToInitial: state.returnToInitial,
            returnToRoot: state.returnToRoot,
            accidentalRate: state.accidentalRate,
            // Staff authority rule: the Range endpoints govern the span;
            // lessons contribute motion character and (for chord-style
            // palettes) their pitch classes tiled across the range.
            rangeGovernsLessons: true,
            durationBeats: state.durationBeats.slice(),
            restBeats: state.restBeats,
            restToBarline: state.restToBarline
        };
    }

    /**
     * The one derivation: timed events zipped with their key projection.
     * Memoized because the frame loop reads it continuously.
     * @type {StaffStreamEvent[]}
     */
    let streamCache = [];
    let streamCacheKey = '';

    /** @returns {keyof typeof PatternPracticeCore.HARMONY_INTERVALS | null} */
    function harmonyInterval() {
        return state.singAbove === 'off'
            ? null
            : /** @type {keyof typeof PatternPracticeCore.HARMONY_INTERVALS} */ (state.singAbove);
    }

    /** "sing 3rd above", or '' when singing the written line. */
    function harmonyText() {
        const interval = harmonyInterval();
        return interval ? `sing ${PatternPracticeCore.HARMONY_INTERVALS[interval].label} above` : '';
    }

    /** The pitch the singer aims for at a scale offset: melody or harmony. @param {number} root @param {number} offset */
    function targetMidiAt(root, offset) {
        const interval = harmonyInterval();
        return interval
            ? PatternPracticeCore.harmonyMidiAbove(root, state.scaleType, offset, interval)
            : PatternPracticeCore.scaleOffsetToMidi(root, state.scaleType, offset);
    }

    function streamEvents() {
        const cacheKey = `${state.root}|${state.octave}|${state.scaleType}|${state.singAbove}|${timedEvents.length}`;
        if (cacheKey !== streamCacheKey) {
            streamCacheKey = cacheKey;
            streamCache = computeStreamEvents();
        }
        return streamCache;
    }

    /** @returns {StaffStreamEvent[]} */
    function computeStreamEvents() {
        const root = rootMidi();
        if (root === null || !timedEvents.length) return [];
        const noteEvents = timedEvents.filter(event => event.type === 'note');
        const notes = PatternPracticeCore.buildSequenceNotes(
            noteEvents.map(event => /** @type {number} */(event.offset)), root, state.scaleType);
        let noteIndex = 0;
        return timedEvents.map(event => {
            if (event.type !== 'note') return { ...event };
            const note = notes[noteIndex++];
            return {
                ...event,
                midi: note.midi,
                targetMidi: targetMidiAt(root, note.offset),
                degree: note.degree,
                noteName: note.noteName
            };
        });
    }

    function totalBeats() {
        if (!timedEvents.length) return 0;
        const last = timedEvents[timedEvents.length - 1];
        return last.startBeat + last.beats;
    }

    /**
     * Contiguous note runs (the generated phrases) with their degree
     * tokens, derived from the same projected stream the staff draws.
     * @type {Array<{ startBeat: number, endBeat: number, degrees: string[] }>}
     */
    let phraseRunsCache = [];
    /** @type {StaffStreamEvent[] | null} Projected array this cache was built from */
    let phraseRunsSource = null;

    function phraseRuns() {
        const events = streamEvents();
        if (events !== phraseRunsSource) {
            phraseRunsSource = events;
            phraseRunsCache = [];
            /** @type {{ startBeat: number, endBeat: number, degrees: string[] } | null} */
            let current = null;
            for (const event of events) {
                if (event.type !== 'note') {
                    current = null;
                    continue;
                }
                if (!current) {
                    current = { startBeat: event.startBeat, endBeat: 0, degrees: [] };
                    phraseRunsCache.push(current);
                }
                current.degrees.push(String(event.degree ?? ''));
                current.endBeat = event.startBeat + event.beats;
            }
        }
        return phraseRunsCache;
    }

    //-------------------------------------------------------------------
    // Phrase repeat: with Repeat x2+ the clock, on reaching the next
    // phrase's start, jumps back to replay the current phrase - the
    // sheet itself never changes. Each pass carries its own sound and
    // display choices (repeat passes use the repeat set).
    //-------------------------------------------------------------------

    /** True while the clock is inside a repeat (2nd+) pass. */
    function inRepeatPass() {
        return passNumber > 1;
    }

    function resetRepeatCycle() {
        passNumber = 1;
        repeatSpan = null;
    }

    /**
     * Span of the phrase the clock currently sits in (or approaches,
     * during the lead-in): its start and the next phrase's start. null
     * until the following phrase exists (scroll generates ahead, so it
     * appears well before the boundary matters).
     */
    function currentPhraseSpan() {
        const runs = phraseRuns();
        if (!runs.length) return null;
        let index = 0;
        while (index < runs.length - 1 && runs[index + 1].startBeat <= clockBeat) index++;
        if (index >= runs.length - 1) return null;
        return { startBeat: runs[index].startBeat, boundary: runs[index + 1].startBeat };
    }

    /** Runs every frame, after the clock advances and before notes fire. */
    function applyPhraseRepeat() {
        if (state.phraseRepeats < 2) {
            resetRepeatCycle();
            return;
        }
        if (!repeatSpan) repeatSpan = currentPhraseSpan();
        if (!repeatSpan || clockBeat < repeatSpan.boundary) return;
        if (passNumber < state.phraseRepeats) {
            passNumber++;
            // Land one audio-lead window before the phrase so its first
            // tone gets the same exact-onset scheduling as any note.
            const leadBeats = audioLeadMs() / msPerBeat();
            clockBeat = repeatSpan.startBeat - leadBeats + (clockBeat - repeatSpan.boundary);
            syncFiredIndex();
            // Re-present the repeating phrase's numbers on the car display.
            presentedPhraseIndex = -1;
        } else {
            passNumber = 1;
            repeatSpan = currentPhraseSpan();
        }
    }

    // The car display (and the page header) lead the sheet: during each
    // rest - and the lead-in - the now-playing title becomes the UPCOMING
    // phrase's number sequence, and it stays up while that phrase plays,
    // so the numbers are readable as the phrase starts. The title is the
    // display's first line (same surface the Lyrics player uses for the
    // current lyric line); the key sits on the second line.
    let presentedPhraseIndex = -1;

    function syncPhraseMediaTitle() {
        if (!running) return;
        const runs = phraseRuns();
        if (!runs.length) return;
        let index = Math.max(presentedPhraseIndex, 0);
        while (index < runs.length - 1 && runs[index].endBeat <= clockBeat) index++;
        if (index === presentedPhraseIndex) return;
        presentedPhraseIndex = index;
        const harmony = harmonyText();
        MediaSessionCore.setNowPlayingTitle(runs[index].degrees.join(','), {
            artist: `${scaleRootPitchString(state.root, state.octave)} ${state.scaleType.replace(/_/g, ' ')}`
                + (harmony ? ` - ${harmony}` : '')
        });
    }

    /** Stop/reset hands the now-playing surface back to the page default. */
    function resetPhraseMediaTitle() {
        if (presentedPhraseIndex === -1) return;
        presentedPhraseIndex = -1;
        MediaSessionCore.clearNowPlayingTitle();
        MediaSessionCore.updateMetadata('Staff');
    }

    /**
     * Reveal-when-done boundary for the view: guides and the sung line
     * draw only for phrases that have fully finished. null = no deferral
     * (mode off, or no run in progress - loaded takes review in full).
     */
    function revealBeforeBeat() {
        if (!state.revealAfterPhrase) return null;
        if (!running && clockBeat <= -LEAD_IN_BEATS) return null;
        for (const run of phraseRuns()) {
            if (run.endBeat > clockBeat) return run.startBeat;
        }
        return Infinity;
    }

    const traceSession = PitchDetectCore.createTraceSession({
        pauseOnSilence: () => false,
        onAccepted: sample => {
            lastAcceptedLive = { midi: sample.midi, wall: performance.now() };
            updatePitchReadout(sample.note, sample.cents, sample.freq);
            if (running) {
                const now = performance.now();
                if (now - lastTracePushWall >= TRACE_SAMPLE_MIN_MS && traceSamples.length < TRACE_SAMPLE_CAP) {
                    lastTracePushWall = now;
                    traceSamples.push({
                        beat: Math.round(clockBeat * 1000) / 1000,
                        midi: Math.round(sample.midi * 100) / 100
                    });
                }
            }
        },
        onSilence: () => {
            if (lastAcceptedLive && performance.now() - lastAcceptedLive.wall > 400) {
                lastAcceptedLive = null;
                clearPitchReadout();
            }
        },
        onFrame: () => {
            // Page-mode listening has no scroll loop; drive the overlay here.
            if (!running) view.frame();
        },
        frameCallbackIntervalMs: 40
    });

    /**
     * The pitch band's frame: the working range endpoints plus whatever
     * the current sheet actually holds (a loaded session may exceed the
     * live range settings). Extensions generate inside the range, so the
     * frame is stable for a whole run - singing never rescales it.
     * With sing-above on, the frame is the harmony line's span: the
     * band is where the singer listens for their own voice.
     */
    function tracePitchRange() {
        const root = rootMidi() ?? 60;
        let min = targetMidiAt(root, state.rangeLow);
        let max = targetMidiAt(root, state.rangeHigh);
        for (const event of streamEvents()) {
            if (event.type !== 'note' || typeof event.targetMidi !== 'number') continue;
            if (event.targetMidi < min) min = event.targetMidi;
            if (event.targetMidi > max) max = event.targetMidi;
        }
        return { minMidi: Math.floor(min) - 2, maxMidi: Math.ceil(max) + 2 };
    }

    const view = StaffScrollView.create({
        hostId: 'staffHost',
        key: keyContext,
        events: streamEvents,
        pxPerBeat: () => state.pxPerBeat,
        nowFraction: () => state.nowFraction,
        mode: () => /** @type {'page' | 'scroll'} */ (state.mode),
        clockBeat: () => clockBeat,
        trace: () => traceSamples,
        traceGapBeats: () => 320 / msPerBeat(),
        showDegrees: () => (inRepeatPass() ? state.repeatShowDegrees : state.showDegrees),
        showPitchGuides: () => (inRepeatPass() ? state.repeatShowPitchGuides : state.showPitchGuides),
        // The band lane itself never flips with the pass - only what
        // draws inside it does - so the layout stays put across a run.
        showPitchBand: () => state.showPitchGuides
            || (state.phraseRepeats > 1 && state.repeatShowPitchGuides)
            || state.sungLinePlacement === 'band',
        sungLinePlacement: () => /** @type {'off' | 'staff' | 'band'} */ (state.sungLinePlacement),
        bandLabel: () => harmonyText() || 'sung pitch',
        revealBeforeBeat,
        pitchRange: tracePitchRange,
        liveMidi: () => {
            if (!lastAcceptedLive) return null;
            if (performance.now() - lastAcceptedLive.wall > 350) return null;
            return lastAcceptedLive.midi;
        }
    });

    /** @param {string} note @param {number} cents @param {number} freq */
    function updatePitchReadout(note, cents, freq) {
        if (!readoutGate.ready()) return;
        textDiff.text('pitchReadout', getEl('pitchReadout'), `Pitch: ${note} ${freq.toFixed(1)} Hz ${formatCents(cents)}c`);
    }

    function clearPitchReadout() {
        textDiff.text('pitchReadout', getEl('pitchReadout'), 'Pitch: --');
    }

    // Every status line the page shows is also kept for Copy Text, so a
    // pasted state includes what actually happened this session.
    const STATUS_LOG_CAP = 200;
    /** @type {string[]} */
    const statusLog = [];

    /** @param {string} message */
    function setStatus(message) {
        textDiff.text('statusReadout', getEl('statusReadout'), message);
        if (!message) return;
        const timestamp = new Date().toLocaleTimeString('en-US', {
            hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit'
        });
        statusLog.push(`[${timestamp}] ${message}`);
        if (statusLog.length > STATUS_LOG_CAP) statusLog.shift();
    }

    //-------------------------------------------------------------------
    // State-as-text: everything an agent needs to reproduce this moment
    //-------------------------------------------------------------------

    const DURATION_TEXT = { 0.5: '8', 1: 'q', 2: 'h', 4: 'w' };

    function buildStateText() {
        const version = (typeof AppVersion !== 'undefined' && AppVersion.current) ? AppVersion.current : '?';
        const lines = [];
        lines.push(`Voice-Wei Staff state (v${version}) ${new Date().toISOString()}`);
        lines.push(`key: ${scaleRootPitchString(state.root, state.octave)} ${state.scaleType.replace(/_/g, ' ')}`);
        lines.push(`style: ${state.phraseStyle} / lesson ${state.phraseLesson}`
            + (state.phraseStyle === 'free' ? ` / algo ${state.phraseAlgo}` : ''));
        lines.push(`anchors: ${state.startAtOne ? 'start at 1' : 'random start'}, ${state.returnToInitial ? 'return to 1' : 'no return'}`);
        lines.push(`range: ${rangeEndpointLabel(state.rangeLow)}..${rangeEndpointLabel(state.rangeHigh)}`
            + ` | phrase length ${state.minLength}-${state.maxLength}`
            + ` | passing ${Math.round(state.accidentalRate * 100)}%`);
        lines.push(`note values: ${state.durationBeats.map(beats => DURATION_TEXT[beats] || beats).join(' ')}`
            + ` | rest between phrases: ${state.restBeats} beats${state.restToBarline ? ', then to end of bar' : ''}`
            + ` | bars: ${state.measures}`
            + (state.phraseRepeats > 1
                ? ` | repeat x${state.phraseRepeats} (repeat pass: tones ${state.repeatHearTones ? 'on' : 'off'},`
                + ` guides ${state.repeatShowPitchGuides ? 'on' : 'off'}, numbers ${state.repeatShowDegrees ? 'on' : 'off'})`
                : '')
            + (state.revealAfterPhrase ? ' | reveal when done' : '')
            + (harmonyInterval() ? ` | ${harmonyText()}${state.hearHarmony ? ' (hear harmony)' : ''}` : ''));
        lines.push(`tempo: ${state.bpm} bpm | mode: ${state.mode}`
            + ` | spacing ${state.pxPerBeat}px | now ${Math.round(state.nowFraction * 100)}%`
            + ` | width ${state.staffWidthPct}%`
            + ` | hear tones ${state.hearTones ? 'on' : 'off'} | numbers ${state.showDegrees ? 'on' : 'off'}`
            + (state.audioOffsetMs !== 0 ? ` | audio lead ${formatSignedMs(state.audioOffsetMs)}` : ''));
        const events = streamEvents();
        const notes = events.filter(event => event.type === 'note');
        lines.push(`sequence: ${Math.ceil(totalBeats() / 4)} bars, ${notes.length} notes`
            + ' (degree.duration, r = rest; q quarter, h half, w whole, 8 eighth; | = barline)');
        const tokens = [];
        let bar = 0;
        for (const event of events) {
            const barIndex = Math.floor(event.startBeat / 4);
            while (bar < barIndex) { tokens.push('|'); bar++; }
            const duration = DURATION_TEXT[event.beats] || String(event.beats);
            tokens.push(event.type === 'rest' ? `r.${duration}` : `${event.degree}.${duration}`);
        }
        lines.push(tokens.join(' '));
        lines.push(`note names: ${notes.map(note => note.noteName).join(' ')}`);
        if (harmonyInterval()) {
            lines.push(`harmony (${harmonyText()}): ${notes.map(note => scaleMidiToPitchString(
                state.root, state.octave, state.scaleType, /** @type {number} */ (note.targetMidi))).join(' ')}`);
        }
        const pageErrors = window.__voiceWeiErrors || [];
        lines.push(`log (${statusLog.length} lines, ${pageErrors.length} frontend errors):`);
        for (const entry of statusLog) lines.push(entry);
        for (const error of pageErrors) {
            lines.push(`[error] ${error.type}: ${error.message}${error.source ? ` (${error.source})` : ''}`);
        }
        return lines.join('\n');
    }

    async function copyStateText() {
        const text = buildStateText();
        try {
            await navigator.clipboard.writeText(text);
            setStatus('Settings + sequence + log copied as text');
        } catch (err) {
            setStatus(`Copy failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    //-------------------------------------------------------------------
    // Generation
    //-------------------------------------------------------------------

    function regenerate() {
        stopRun({ save: false });
        reviewingSession = false;
        traceSamples = [];
        sequence = PatternPracticeCore.createContinuousSequence(generationOptions());
        timedEvents = sequence.nextEvents(state.measures * 4);
        streamCacheKey = '';
        view.render();
        setStatus(`${timedEvents.filter(event => event.type === 'note').length} notes over ${Math.ceil(totalBeats() / 4)} bars`);
    }

    /** Scroll mode keeps generating ahead of the now-line. */
    function extendIfNeeded() {
        if (state.mode !== 'scroll') return;
        if (clockBeat < totalBeats() - EXTEND_AHEAD_BEATS) return;
        if (!sequence) {
            // Continuing past a loaded session: resume at the next barline.
            const resumeBeat = Math.ceil(totalBeats() / 4) * 4;
            sequence = PatternPracticeCore.createContinuousSequence(
                { ...generationOptions(), startBeat: resumeBeat });
        }
        timedEvents = timedEvents.concat(sequence.nextEvents(EXTEND_CHUNK_BEATS));
        streamCacheKey = '';
        view.render();
    }

    //-------------------------------------------------------------------
    // Scroll transport
    //-------------------------------------------------------------------

    function frameLoop() {
        animationId = null;
        if (running) {
            const now = performance.now();
            clockBeat += (now - lastFrameWall) / msPerBeat();
            lastFrameWall = now;
            applyPhraseRepeat();
            fireDueNotes();
            extendIfNeeded();
            syncPhraseMediaTitle();
        }
        view.frame();
        if (running) {
            animationId = requestAnimationFrame(frameLoop);
        }
    }

    // Notes are handed to the audio layer slightly BEFORE their beat, with
    // an exact audible-onset time, so the sound lands when the notehead
    // crosses the now-line. Calling playMidi at the crossing itself made
    // every note audibly late: Tone's scheduling lookAhead (~100ms) plus
    // the device's output latency all landed after the visual moment,
    // while the sung trace stayed on the beat clock - the sheet looked
    // early against what the ear heard.
    const AUDIO_SCHEDULE_MARGIN_MS = 90; // > frame spacing + scheduling jitter

    function audioLeadMs() {
        return AUDIO_SCHEDULE_MARGIN_MS
            + (piano ? piano.audibleLatencySeconds() * 1000 : 0)
            // A positive manual trim widens the hand-over window; a
            // negative one only delays the onset, never shrinks the window.
            + Math.max(0, state.audioOffsetMs);
    }

    // A stalled frame clock (hidden tab, long GC pause) jumps forward on
    // the next frame. Every passed note is still FIRED (bookkeeping stays
    // exact) but a note only SOUNDS if it would still be ringing now -
    // resuming a stalled run must never dump every missed note in one
    // burst.
    function fireDueNotes() {
        const events = streamEvents();
        const leadBeats = audioLeadMs() / msPerBeat();
        // While more passes of the current phrase remain, the lead window
        // must not pre-fire the NEXT phrase - those notes belong after
        // the jump back. On the final pass the window runs free again.
        const fireLimit = (repeatSpan && passNumber < state.phraseRepeats)
            ? repeatSpan.boundary : Infinity;
        while (firedIndex < events.length && events[firedIndex].startBeat <= clockBeat + leadBeats) {
            const event = events[firedIndex];
            if (event.startBeat >= fireLimit) break;
            firedIndex++;
            if (event.type !== 'note' || typeof event.midi !== 'number') continue;
            firedNoteCount++;
            if (clockBeat >= event.startBeat + event.beats) continue;
            soundedNoteCount++;
            // A note past the boundary during the final pass is the NEXT
            // phrase's first pass; everything before it belongs to the
            // pass the clock is in.
            const repeatPassNote = inRepeatPass()
                && (!repeatSpan || event.startBeat < repeatSpan.boundary);
            const audible = repeatPassNote ? state.repeatHearTones : state.hearTones;
            const harmonyAudible = !repeatPassNote && state.hearHarmony && harmonyInterval() !== null
                && typeof event.targetMidi === 'number';
            if ((audible || harmonyAudible) && piano) {
                const inSeconds = Math.max(0,
                    ((event.startBeat - clockBeat) * msPerBeat() - state.audioOffsetMs) / 1000);
                const seconds = (event.beats * msPerBeat() / 1000) * 0.92;
                if (audible) piano.playMidiAudibleIn(event.midi, seconds, inSeconds);
                if (harmonyAudible) {
                    piano.playMidiAudibleIn(/** @type {number} */ (event.targetMidi), seconds, inSeconds);
                    harmonySoundedCount++;
                }
            }
        }
    }

    function syncFiredIndex() {
        const events = streamEvents();
        firedIndex = 0;
        while (firedIndex < events.length && events[firedIndex].startBeat <= clockBeat) firedIndex++;
    }

    async function startRun() {
        if (running) {
            pauseRun();
            return;
        }
        if (!timedEvents.length) regenerate();
        if (state.mode !== 'scroll') setMode('scroll');
        try {
            await PianoCore.ensureStarted();
        } catch (_err) {
            // Tones stay silent; the moving staff still runs.
        }
        if (reviewingSession) {
            // Re-running a loaded sheet: the old trace makes way for a new take.
            traceSamples = [];
            reviewingSession = false;
        }
        running = true;
        lastFrameWall = performance.now();
        syncFiredIndex();
        syncTransportButtons();
        MediaSessionCore.setPlaybackState('playing');
        setStatus('Scrolling');
        window.Telemetry?.record('staff.run.start', {
            mode: state.mode,
            bpm: state.bpm,
            singAbove: state.singAbove,
            micListening: traceSession.listening
        });
        if (animationId === null) animationId = requestAnimationFrame(frameLoop);
    }

    function pauseRun() {
        running = false;
        if (piano) piano.stopAll();
        syncTransportButtons();
        MediaSessionCore.setPlaybackState('paused');
        setStatus('Paused');
        view.frame();
    }

    /** @param {{ save: boolean }} options */
    function stopRun(options) {
        const wasRunning = running;
        const traversed = clockBeat;
        running = false;
        if (animationId !== null) {
            cancelAnimationFrame(animationId);
            animationId = null;
        }
        if (piano) piano.stopAll();
        const saved = Boolean(options.save && traversed >= SESSION_MIN_BEATS);
        if (saved) {
            saveSession(traversed);
        }
        if (wasRunning || traversed > 0) {
            window.Telemetry?.record('staff.run.stop', {
                saved,
                traversedBeats: Math.round(traversed * 10) / 10,
                traceSamples: traceSamples.length,
                micListening: traceSession.listening
            });
        }
        clockBeat = -LEAD_IN_BEATS;
        firedIndex = 0;
        resetRepeatCycle();
        resetPhraseMediaTitle();
        syncTransportButtons();
        MediaSessionCore.setPlaybackState('paused');
        view.frame();
    }

    function syncTransportButtons() {
        const startBtn = getEl('startBtn');
        if (startBtn) {
            const text = startBtn.querySelector('.button-text');
            if (text) text.textContent = running ? 'Pause' : 'Start';
        }
    }

    //-------------------------------------------------------------------
    // Sessions: every real run is kept for later review
    //-------------------------------------------------------------------

    /** @returns {any[]} */
    function loadSessions() {
        return SettingsStore.loadJson(StorageKeys.STAFF_SESSIONS, [], Array.isArray);
    }

    /** @param {any[]} sessions */
    function persistSessions(sessions) {
        SettingsStore.saveJson(StorageKeys.STAFF_SESSIONS, sessions);
    }

    /** @param {number} traversedBeat */
    function saveSession(traversedBeat) {
        const endBeat = traversedBeat + 8;
        const session = {
            id: `run-${Date.now()}`,
            createdAt: new Date().toISOString(),
            root: state.root,
            octave: state.octave,
            scaleType: state.scaleType,
            bpm: state.bpm,
            phraseStyle: state.phraseStyle,
            phraseLesson: state.phraseLesson,
            phraseAlgo: state.phraseAlgo,
            singAbove: state.singAbove,
            events: timedEvents.filter(event => event.startBeat < endBeat),
            trace: traceSamples.slice()
        };
        const sessions = [session, ...loadSessions()].slice(0, SESSION_CAP);
        // Old traces are the bulky part; keep them only on recent runs.
        sessions.forEach((entry, index) => {
            if (index >= SESSIONS_WITH_TRACE) entry.trace = [];
        });
        persistSessions(sessions);
        renderSessionList();
        setStatus(`Run saved (${Math.floor(traversedBeat / 4)} bars sung)`);
    }

    /** @param {any} session */
    function loadSession(session) {
        stopRun({ save: false });
        state.root = session.root;
        state.octave = session.octave;
        state.scaleType = session.scaleType;
        state.bpm = session.bpm;
        // Runs saved before sing-above existed were sung on the melody.
        state.singAbove = SING_ABOVE_CHOICES.includes(session.singAbove) ? session.singAbove : 'off';
        setMode('page');
        timedEvents = Array.isArray(session.events) ? session.events : [];
        traceSamples = Array.isArray(session.trace) ? session.trace : [];
        reviewingSession = true;
        sequence = null;
        streamCacheKey = '';
        saveSettings();
        syncAllControls();
        view.render();
        const when = new Date(session.createdAt).toLocaleString();
        setStatus(`Reviewing run from ${when}${traceSamples.length ? ' (sung trace shown)' : ''}`);
    }

    function renderSessionList() {
        const list = getEl('sessionList');
        if (!list) return;
        const sessions = loadSessions();
        list.textContent = '';
        if (!sessions.length) {
            const empty = document.createElement('p');
            empty.className = 'history-empty';
            empty.textContent = 'No saved runs yet';
            list.appendChild(empty);
            return;
        }
        sessions.forEach(session => {
            const item = document.createElement('div');
            item.className = 'history-item';
            const line = document.createElement('div');
            line.className = 'staff-session-line';
            const title = document.createElement('span');
            title.className = 'staff-session-title';
            const key = scaleRootPitchString(session.root, session.octave);
            const bars = session.events && session.events.length
                ? Math.ceil((session.events[session.events.length - 1].startBeat
                    + session.events[session.events.length - 1].beats) / 4)
                : 0;
            const harmony = PatternPracticeCore.HARMONY_INTERVALS[session.singAbove];
            title.textContent = `${key} ${String(session.scaleType).replace(/_/g, ' ')} - ${session.phraseStyle}`
                + (harmony ? ` - ${harmony.label} above` : '')
                + ` - ${bars} bars @ ${session.bpm}bpm`;
            const detail = document.createElement('span');
            detail.className = 'staff-session-detail';
            const when = new Date(session.createdAt);
            detail.textContent = `${when.toLocaleDateString()} ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${session.trace && session.trace.length ? ' · sung' : ''}`;
            const loadBtn = document.createElement('button');
            loadBtn.type = 'button';
            loadBtn.className = 'vf-btn';
            loadBtn.textContent = 'Load';
            loadBtn.addEventListener('click', () => loadSession(session));
            line.appendChild(title);
            line.appendChild(detail);
            line.appendChild(loadBtn);
            item.appendChild(line);
            list.appendChild(item);
        });
    }

    //-------------------------------------------------------------------
    // Listening
    //-------------------------------------------------------------------

    async function toggleListening() {
        if (traceSession.listening) {
            traceSession.stop();
            lastAcceptedLive = null;
            clearPitchReadout();
            syncListenButton();
            view.frame();
            return;
        }
        traceSession.reset();
        const ok = await traceSession.start();
        if (!ok) {
            setStatus('Microphone unavailable or denied');
            window.Telemetry?.record('staff.mic.error');
            return;
        }
        setStatus('Listening');
        syncListenButton();
        window.Telemetry?.record('staff.mic.start');
    }

    function syncListenButton() {
        const btn = getEl('listenBtn');
        if (!btn) return;
        btn.classList.toggle('listening', traceSession.listening);
        btn.setAttribute('aria-pressed', String(traceSession.listening));
    }

    //-------------------------------------------------------------------
    // Controls
    //-------------------------------------------------------------------

    /** @param {'page' | 'scroll'} mode */
    function setMode(mode) {
        if (state.mode === mode) return;
        if (running) pauseRun();
        state.mode = mode;
        PracticeControls.syncSingleSelect('data-staff-mode', mode);
        saveSettings();
        view.render();
    }

    /** @param {number} offset */
    function rangeEndpointLabel(offset) {
        return PatternPracticeCore.offsetToDegree(
            offset, PatternPracticeCore.degreesPerOctave(state.scaleType));
    }

    /** @param {number} beats */
    function formatRestBeats(beats) {
        if (beats === 0) return 'none';
        if (beats === 0.5) return '\u00bd beat';
        return `${beats} beat${beats === 1 ? '' : 's'}`;
    }

    /** @param {number} ms */
    function formatSignedMs(ms) {
        return `${ms > 0 ? '+' : ''}${ms}ms`;
    }

    function syncAdjusterControls() {
        PracticeControls.setValueText('rootPitchValue', scaleRootPitchString(state.root, state.octave));
        PracticeControls.setValueText('bpmValue', String(state.bpm));
        PracticeControls.setValueText('audioOffsetMsValue', formatSignedMs(state.audioOffsetMs));
        PracticeControls.setValueText('restBeatsValue', formatRestBeats(state.restBeats));
        PracticeControls.setValueText('measuresValue', String(state.measures));
        PracticeControls.setValueText('minLengthValue', String(state.minLength));
        PracticeControls.setValueText('maxLengthValue', String(state.maxLength));
        PracticeControls.setValueText('accidentalRateValue', `${Math.round(state.accidentalRate * 100)}%`);
        PracticeControls.setValueText('pxPerBeatValue', `${state.pxPerBeat}px`);
        PracticeControls.setValueText('nowFractionValue', `${Math.round(state.nowFraction * 100)}%`);
        PracticeControls.setValueText('staffWidthPctValue', `${state.staffWidthPct}%`);
        PracticeControls.setValueText('rangeLowValue', rangeEndpointLabel(state.rangeLow));
        PracticeControls.setValueText('rangeHighValue', rangeEndpointLabel(state.rangeHigh));
        PracticeControls.setValueText('phraseRepeatsValue', `x${state.phraseRepeats}`);
        syncRepeatPassRow();

        PracticeControls.syncStepperDisabled((key, delta) => {
            if (key === 'rootPitch') {
                return PracticeControls.rootStepDisabled(rootMidi(), delta);
            }
            if (key === 'rangeLow' || key === 'rangeHigh') {
                return PatternPracticeCore.stepPhraseRange(state, /** @type {'rangeLow' | 'rangeHigh'} */(key), delta) === null;
            }
            return PracticeControls.stepDisabled(ADJUSTER_VALUES[key] || [], state[key], delta);
        });
    }

    function applyStaffWidth() {
        const host = getEl('staffHost');
        if (host) host.style.setProperty('--staff-width', `${state.staffWidthPct}%`);
    }

    function applyPitchReadoutVisibility() {
        const readout = getEl('pitchReadout');
        if (readout) readout.hidden = !state.showPitchReadout;
    }

    function syncSingAboveControls() {
        PracticeControls.syncSingleSelect('data-sing-above', state.singAbove);
        PracticeControls.syncToggle('hearHarmonyToggle', state.hearHarmony);
        const hearHarmonyLabel = getEl('hearHarmonyLabel');
        if (hearHarmonyLabel) hearHarmonyLabel.hidden = state.singAbove === 'off';
    }

    /** The repeat-pass toggle row only exists while phrases repeat. */
    function syncRepeatPassRow() {
        const row = getEl('repeatPassRow');
        if (row) row.hidden = state.phraseRepeats < 2;
    }

    //-------------------------------------------------------------------
    // Compact layout and fullscreen: singing happens sideways on a
    // phone, where height is the scarce resource. body.staff-compact
    // (landscape-short viewports, and any fullscreen) drops the site
    // header and shrinks the transport row; the fullscreen button
    // additionally removes the browser bars (the only route to true
    // fullscreen on mobile Firefox/Chrome - neither has a menu item).
    //-------------------------------------------------------------------

    const compactMedia = window.matchMedia('(orientation: landscape) and (max-height: 520px)');

    function syncCompactLayout() {
        document.body.classList.toggle('staff-compact',
            compactMedia.matches || Boolean(document.fullscreenElement));
        view.resize();
    }

    function syncFullscreenButton() {
        PracticeControls.syncPressed('fullscreenBtn', Boolean(document.fullscreenElement),
            { on: 'exit full screen', off: 'full screen' });
    }

    function initFullscreen() {
        const btn = getEl('fullscreenBtn');
        if (btn) {
            // iOS Safari has no element fullscreen; the button only
            // shows where the API exists (Android browsers, desktop).
            btn.hidden = !document.fullscreenEnabled;
            btn.addEventListener('click', () => {
                if (document.fullscreenElement) void document.exitFullscreen();
                else void document.documentElement.requestFullscreen();
            });
        }
        document.addEventListener('fullscreenchange', () => {
            syncFullscreenButton();
            syncCompactLayout();
        });
        compactMedia.addEventListener('change', () => syncCompactLayout());
        syncCompactLayout();
    }

    // Setting-change vocabulary (docs/parameters.md): generation shape
    // settings are bounds-next (they apply from the next Next / the next
    // generated extension); key settings reproject the current sheet;
    // display settings redraw immediately; bpm applies live.
    const REPROJECT_KEYS = new Set(['root', 'octave', 'scaleType', 'singAbove']);
    const REDRAW_KEYS = new Set([
        'pxPerBeat', 'nowFraction', 'staffWidthPct', 'showDegrees', 'showPitchGuides',
        'sungLinePlacement', 'revealAfterPhrase',
        // Repeat display settings and the repeat count change what draws
        // (and whether the pitch band lane exists) without touching the
        // generated sheet.
        'phraseRepeats', 'repeatShowPitchGuides', 'repeatShowDegrees'
    ]);
    const GENERATION_KEYS = new Set([
        'phraseStyle', 'phraseLesson', 'phraseAlgo', 'startAtOne', 'rangeLow', 'rangeHigh',
        'accidentalRate', 'minLength', 'maxLength', 'returnToInitial', 'durationBeats',
        'restBeats', 'restToBarline'
    ]);

    /** @param {string} key */
    function onSettingChanged(key) {
        saveSettings();
        syncPaletteLine();
        if (REPROJECT_KEYS.has(key)) {
            streamCacheKey = '';
            if (key === 'scaleType') syncAdjusterControls();
            view.render();
        } else if (REDRAW_KEYS.has(key)) {
            applyStaffWidth();
            view.render();
            view.resize();
        } else if (GENERATION_KEYS.has(key)) {
            // The running generator holds its creation options; a fresh
            // one continues from the same beat cursor with the new shape.
            if (sequence) {
                sequence = PatternPracticeCore.createContinuousSequence(
                    { ...generationOptions(), startBeat: Math.ceil(totalBeats() / 4) * 4 });
            }
        }
    }

    function setAdjusterValue(key, value) {
        state[key] = value;
        PatternPracticeCore.orderLengthBounds(state, key);
        syncAdjusterControls();
        onSettingChanged(key);
    }

    /** @param {number} midi */
    function setRootPitchFromMidi(midi) {
        const bounded = PracticeControls.clampRootMidi(midi);
        const info = midiToNoteName(bounded);
        state.root = info.name;
        state.octave = info.octave;
        syncAdjusterControls();
        onSettingChanged('root');
    }

    function stepAdjusterValue(key, delta) {
        if (key === 'rootPitch') {
            const midi = rootMidi();
            if (midi !== null) setRootPitchFromMidi(midi + delta);
            return;
        }
        if (key === 'rangeLow' || key === 'rangeHigh') {
            const next = PatternPracticeCore.stepPhraseRange(state, /** @type {'rangeLow' | 'rangeHigh'} */(key), delta);
            if (next !== null) setAdjusterValue(key, next);
            return;
        }
        const next = PracticeControls.stepValue(ADJUSTER_VALUES[key] || [], state[key], delta);
        if (next !== null) setAdjusterValue(key, next);
    }

    /** @param {number} beats */
    function toggleDuration(beats) {
        const selected = state.durationBeats.includes(beats);
        if (selected && state.durationBeats.length === 1) return; // at least one value
        state.durationBeats = selected
            ? state.durationBeats.filter(value => value !== beats)
            : [...state.durationBeats, beats].sort((a, b) => a - b);
        syncDurationChips();
        onSettingChanged('durationBeats');
    }

    function syncDurationChips() {
        PracticeControls.syncMultiSelect('.staff-duration-row .vf-btn', 'data-duration-beats',
            value => state.durationBeats.includes(Number(value)));
    }

    function syncLessonControls() {
        PracticeControls.syncSingleSelect('data-phrase-style', state.phraseStyle);
        PracticeControls.syncSingleSelect('data-phrase-lesson', state.phraseLesson);
        document.querySelectorAll('[data-lesson-family]').forEach(el => {
            const row = /** @type {HTMLElement} */ (el);
            row.hidden = row.dataset.lessonFamily !== state.phraseStyle;
        });
        syncPaletteLine();
    }

    const MOTION_TEXT = Object.freeze({
        step: 'single-step motion',
        skip: 'skip (third) motion',
        mixed: 'steps and small skips',
        chord: 'leaps between chord tones'
    });

    /**
     * Name the palette in force - the exact degrees the generator may
     * draw from and how it moves. Reads the same core resolution the
     * generator uses, so this line can never disagree with the music.
     */
    function paletteLineText() {
        if (state.phraseStyle === 'free') {
            return `every degree ${rangeEndpointLabel(state.rangeLow)}..${rangeEndpointLabel(state.rangeHigh)} (your range) - ${state.phraseAlgo.replace(/_/g, ' ')} contour`;
        }
        const palette = PatternPracticeCore.lessonPalette(generationOptions());
        if (!palette) return '';
        if (palette.pattern) {
            return 'fixed melodic shapes anchored on 1 - the range clamps their reach';
        }
        const labels = palette.degrees
            .map(offset => PatternPracticeCore.offsetToDegree(offset, palette.dp))
            .join(' ');
        return `${labels} - ${MOTION_TEXT[palette.motion] || palette.motion} (range sets the span)`;
    }

    function syncPaletteLine() {
        const line = getEl('paletteLine');
        if (!line) return;
        line.textContent = '';
        const label = document.createElement('span');
        label.className = 'staff-palette-label';
        label.textContent = 'palette';
        line.appendChild(label);
        line.appendChild(document.createTextNode(paletteLineText()));
    }

    /** @param {string} style */
    function setPhraseStyle(style) {
        state.phraseStyle = style;
        state.phraseLesson = DEFAULT_LESSON_BY_STYLE[style] || 'free_open';
        syncLessonControls();
        onSettingChanged('phraseStyle');
    }

    /** @param {string} lesson */
    function setPhraseLesson(lesson) {
        state.phraseLesson = lesson;
        syncLessonControls();
        onSettingChanged('phraseLesson');
    }

    function syncAllControls() {
        PracticeControls.syncSingleSelect('data-scale', state.scaleType);
        PracticeControls.syncSingleSelect('data-phrase-algo', state.phraseAlgo);
        PracticeControls.syncSingleSelect('data-staff-mode', state.mode);
        PracticeControls.syncPressed('startAnchorBtn', state.startAtOne, { on: 'start at 1', off: 'random start' });
        PracticeControls.syncPressed('returnAnchorBtn', state.returnToInitial, { on: 'return to 1', off: 'no return' });
        PracticeControls.syncPressed('restToBarlineBtn', state.restToBarline, { on: 'then to end of bar', off: 'fixed rest' });
        PracticeControls.syncPressed('revealBtn', state.revealAfterPhrase, { on: 'reveal when done', off: 'reveal live' });
        PracticeControls.syncToggle('hearTonesToggle', state.hearTones);
        PracticeControls.syncToggle('showDegreesToggle', state.showDegrees);
        PracticeControls.syncToggle('pitchGuidesToggle', state.showPitchGuides);
        PracticeControls.syncToggle('repeatHearTonesToggle', state.repeatHearTones);
        PracticeControls.syncToggle('repeatDegreesToggle', state.repeatShowDegrees);
        PracticeControls.syncToggle('repeatGuidesToggle', state.repeatShowPitchGuides);
        PracticeControls.syncSingleSelect('data-sung-line', state.sungLinePlacement);
        PracticeControls.syncToggle('pitchReadoutToggle', state.showPitchReadout);
        syncSingAboveControls();
        syncDurationChips();
        syncLessonControls();
        syncAdjusterControls();
        applyStaffWidth();
        applyPitchReadoutVisibility();
    }

    function wireSetting(attr, stateKey, parse) {
        PracticeControls.wireSingleSelect(attr, parse, state[stateKey], value => {
            state[stateKey] = value;
            onSettingChanged(stateKey);
        });
    }

    function initUI() {
        wireSetting('data-scale', 'scaleType', String);
        wireSetting('data-phrase-algo', 'phraseAlgo', String);
        PracticeControls.wireSingleSelect('data-phrase-style', String, state.phraseStyle, setPhraseStyle);
        PracticeControls.wireSingleSelect('data-phrase-lesson', String, state.phraseLesson, setPhraseLesson);
        PracticeControls.wireSingleSelect('data-staff-mode', String, state.mode,
            mode => setMode(/** @type {'page' | 'scroll'} */(mode)));
        PracticeControls.wireMultiSelect('.staff-duration-row .vf-btn', 'data-duration-beats',
            value => toggleDuration(Number(value)));
        PracticeControls.wireSteppers(stepAdjusterValue);
        PracticeControls.wireToggle('hearTonesToggle', state.hearTones, checked => {
            state.hearTones = checked;
            onSettingChanged('hearTones');
        });
        PracticeControls.wireToggle('showDegreesToggle', state.showDegrees, checked => {
            state.showDegrees = checked;
            onSettingChanged('showDegrees');
        });
        PracticeControls.wireToggle('pitchGuidesToggle', state.showPitchGuides, checked => {
            state.showPitchGuides = checked;
            onSettingChanged('showPitchGuides');
        });
        PracticeControls.wireToggle('repeatHearTonesToggle', state.repeatHearTones, checked => {
            state.repeatHearTones = checked;
            onSettingChanged('repeatHearTones');
        });
        PracticeControls.wireToggle('repeatDegreesToggle', state.repeatShowDegrees, checked => {
            state.repeatShowDegrees = checked;
            onSettingChanged('repeatShowDegrees');
        });
        PracticeControls.wireToggle('repeatGuidesToggle', state.repeatShowPitchGuides, checked => {
            state.repeatShowPitchGuides = checked;
            onSettingChanged('repeatShowPitchGuides');
        });
        PracticeControls.wireSingleSelect('data-sung-line', String, state.sungLinePlacement, value => {
            state.sungLinePlacement = value;
            onSettingChanged('sungLinePlacement');
        });
        PracticeControls.wireSingleSelect('data-sing-above', String, state.singAbove, value => {
            state.singAbove = value;
            syncSingAboveControls();
            onSettingChanged('singAbove');
            setStatus(harmonyText() ? `Harmony: ${harmonyText()} the written line` : 'Singing the written line');
        });
        PracticeControls.wireToggle('hearHarmonyToggle', state.hearHarmony, checked => {
            state.hearHarmony = checked;
            onSettingChanged('hearHarmony');
        });
        PracticeControls.wireToggle('pitchReadoutToggle', state.showPitchReadout, checked => {
            state.showPitchReadout = checked;
            applyPitchReadoutVisibility();
            onSettingChanged('showPitchReadout');
        });
        getEl('startAnchorBtn')?.addEventListener('click', () => {
            state.startAtOne = !state.startAtOne;
            PracticeControls.syncPressed('startAnchorBtn', state.startAtOne, { on: 'start at 1', off: 'random start' });
            onSettingChanged('startAtOne');
        });
        getEl('returnAnchorBtn')?.addEventListener('click', () => {
            state.returnToInitial = !state.returnToInitial;
            PracticeControls.syncPressed('returnAnchorBtn', state.returnToInitial, { on: 'return to 1', off: 'no return' });
            onSettingChanged('returnToInitial');
        });
        getEl('restToBarlineBtn')?.addEventListener('click', () => {
            state.restToBarline = !state.restToBarline;
            PracticeControls.syncPressed('restToBarlineBtn', state.restToBarline, { on: 'then to end of bar', off: 'fixed rest' });
            onSettingChanged('restToBarline');
        });
        getEl('revealBtn')?.addEventListener('click', () => {
            state.revealAfterPhrase = !state.revealAfterPhrase;
            // Reveal needs look-back room behind the now-line for the
            // whole revealed phrase; nudge once, then it is the user's.
            if (state.revealAfterPhrase && state.nowFraction < 0.5) {
                state.nowFraction = 0.5;
                syncAdjusterControls();
            }
            PracticeControls.syncPressed('revealBtn', state.revealAfterPhrase, { on: 'reveal when done', off: 'reveal live' });
            onSettingChanged('revealAfterPhrase');
        });
        getEl('hearRootBtn')?.addEventListener('click', async () => {
            try {
                await PianoCore.ensureStarted();
            } catch (_err) {
                return; // No audio context - the button just does nothing.
            }
            const midi = rootMidi();
            if (midi !== null && piano) piano.playMidi(midi, 1.2);
        });
        getEl('startBtn')?.addEventListener('click', () => { startRun(); });
        getEl('stopBtn')?.addEventListener('click', () => { stopRun({ save: true }); });
        getEl('nextBtn')?.addEventListener('click', () => { regenerate(); });
        getEl('listenBtn')?.addEventListener('click', () => { toggleListening(); });
        getEl('copyStateBtn')?.addEventListener('click', () => { copyStateText(); });
        getEl('clearSessionsBtn')?.addEventListener('click', () => {
            persistSessions([]);
            renderSessionList();
        });
        window.addEventListener('resize', () => view.resize());
        // A hidden tab gets no animation frames, so the run cannot
        // advance honestly; pause instead of letting the clock pile up.
        document.addEventListener('visibilitychange', () => {
            if (document.hidden && running) {
                pauseRun();
                setStatus('Paused (tab hidden)');
            }
        });

        initFullscreen();

        syncAllControls();
        syncTransportButtons();
        renderSessionList();
        MediaSessionCore.register('Staff', [
            ['play', () => { startRun(); }],
            ['pause', () => { if (running) pauseRun(); }],
            ['nexttrack', () => { regenerate(); }]
        ]);
        MediaSessionCore.setPlaybackState('paused');
    }

    async function boot() {
        SettingsStore.load(STORAGE_KEY, state, PERSISTED_KEYS);
        if (!Array.isArray(state.durationBeats) || !state.durationBeats.length) {
            state.durationBeats = [1, 2];
        }
        if (state.mode !== 'page' && state.mode !== 'scroll') state.mode = 'page';
        // Migrate the retired 'measure' sentinel (type-guarded merge skips
        // it, so read the raw stored data): it meant "no guaranteed rest,
        // fill to the barline".
        const storedStaff = /** @type {Record<string, any>} */ (SettingsStore.peekData(STORAGE_KEY) || {});
        if (storedStaff.restBeats === 'measure') {
            state.restBeats = 0;
            state.restToBarline = true;
        }
        if (!ADJUSTER_VALUES.restBeats.includes(state.restBeats)) state.restBeats = 2;
        // Migrate the retired phrase-twice pair: the written-out repeat
        // became the jump-back Repeat transport, and "2nd pass on your
        // own" became the repeat pass's own hear-tones toggle.
        if (storedStaff.phraseTwice === true && storedStaff.phraseRepeats === undefined) {
            state.phraseRepeats = 2;
        }
        if (storedStaff.secondPassOnYourOwn === true && storedStaff.repeatHearTones === undefined) {
            state.repeatHearTones = false;
        }
        if (!ADJUSTER_VALUES.phraseRepeats.includes(state.phraseRepeats)) state.phraseRepeats = 1;
        if (!SING_ABOVE_CHOICES.includes(state.singAbove)) state.singAbove = 'off';
        if (!SUNG_LINE_PLACEMENTS.includes(state.sungLinePlacement)) {
            // Migrate the retired boolean: off stays off, on means band.
            const stored = /** @type {Record<string, any>} */ (SettingsStore.peekData(STORAGE_KEY) || {});
            state.sungLinePlacement = stored.showSungLine === false ? 'off' : 'band';
        }
        initUI();
        regenerate();
        try {
            piano = await PianoCore.createPiano();
        } catch (err) {
            console.error('Error loading piano samples:', err);
        }

        // Named state inspection for the test suite.
        window.staffDebug = {
            events: streamEvents,
            timedEvents: () => timedEvents.slice(),
            geometry: () => view.geometry(),
            yForMidi: (midi) => view.yForMidi(midi),
            clockBeat: () => clockBeat,
            setClockBeat: (beat) => {
                clockBeat = beat;
                applyPhraseRepeat();
                fireDueNotes();
                extendIfNeeded();
                syncPhraseMediaTitle();
                view.frame();
            },
            passNumber: () => passNumber,
            repeatSpan: () => (repeatSpan ? { ...repeatSpan } : null),
            firedNoteCount: () => firedNoteCount,
            soundedNoteCount: () => soundedNoteCount,
            harmonySoundedCount: () => harmonySoundedCount,
            piano: () => piano,
            audioLeadMs,
            revealBeforeBeat,
            zoneYForMidi: (midi) => view.zoneYForMidi(midi),
            pitchRange: tracePitchRange,
            startRun,
            stopRun: () => stopRun({ save: true }),
            recordTraceSample: (beat, midi) => {
                traceSamples.push({ beat, midi });
                view.frame();
            },
            traceSamples: () => traceSamples.slice(),
            sessions: loadSessions,
            loadSessionAt: (index) => {
                const sessions = loadSessions();
                if (sessions[index]) loadSession(sessions[index]);
            },
            setMode,
            regenerate,
            settings: () => ({ ...state, durationBeats: state.durationBeats.slice() }),
            stateText: buildStateText,
            statusLog: () => statusLog.slice(),
            applySettings: (partial) => {
                Object.assign(state, partial);
                syncAllControls();
            }
        };
    }

    boot();
})();
