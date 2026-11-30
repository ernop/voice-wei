// @ts-check
// Books continuous timeline & MediaPlayer.Source adapter: turns a book's
// author-native units and hidden engine-generated [charStart, charEnd) MP3 spans
// into one seamless per-chapter (or single whole-book) clock with calibrated
// duration estimates, buffered ranges, sentence-snapped on-demand seeking, and
// zero chunk/part leakage to the listener.

/**
 * @typedef {Object} TimelineSpanEntry
 * @property {'span'} kind
 * @property {AudioSpan} span
 * @property {number} charStart
 * @property {number} charEnd
 * @property {number} startSec
 * @property {number} endSec
 * @property {number} durationSec
 */

/**
 * @typedef {Object} TimelineGapEntry
 * @property {'gap'} kind
 * @property {number} charStart
 * @property {number} charEnd
 * @property {number} wordCount
 * @property {number} startSec
 * @property {number} endSec
 * @property {number} durationSec
 */

/** @typedef {TimelineSpanEntry | TimelineGapEntry} TimelineEntry */

/**
 * @typedef {Object} UnitTimeline
 * @property {string} unitId
 * @property {BookUnit} unit
 * @property {number} speed
 * @property {number} wps
 * @property {TimelineEntry[]} entries
 * @property {AudioSpan[]} spans
 * @property {number} totalSec
 * @property {number} generatedSec
 * @property {number} percentReady
 * @property {boolean} hasPlayable
 * @property {boolean} isComplete
 * @property {[number, number][]} bufferedRanges
 * @property {MediaPlayerMarker[]} markers
 */

/**
 * @typedef {Object} NeedAudioRequest
 * @property {string} unitId
 * @property {number} charOffset
 * @property {number} timeSec
 * @property {boolean} autoplay
 */

/**
 * @typedef {Object} PositionSnapshot
 * @property {string} unitId
 * @property {number} charOffset
 * @property {number} timeSec
 * @property {number} durationSec
 * @property {string | null} spanId
 * @property {boolean} paused
 */

const BooksTimeline = (function () {
    'use strict';

    const BASE_WPS = 155 / 60;

    /**
     * Compute calibrated speaking words/sec from verified decoded MP3 spans
     * across the book, falling back to the 155 wpm * speed baseline until enough
     * verified audio has been measured.
     * @param {AudioSpan[]} allSpans
     * @param {number} defaultSpeed
     */
    function computeCalibratedWps(allSpans, defaultSpeed) {
        let verifiedWords = 0;
        let verifiedSec = 0;
        for (const span of allSpans) {
            if (!span.durationVerified || span.durationSec <= 1 || span.wordCount < 10) continue;
            verifiedWords += span.wordCount;
            verifiedSec += span.durationSec;
        }
        if (verifiedSec >= 3 && verifiedWords >= 15) {
            return Math.max(1.2, Math.min(7.0, verifiedWords / verifiedSec));
        }
        return BASE_WPS * Math.max(0.25, defaultSpeed || 1);
    }

    /**
     * @param {string} text
     * @param {number} charStart
     * @param {number} charEnd
     * @param {number} wps
     */
    function estimateGapDuration(text, charStart, charEnd, wps) {
        const slice = text.slice(charStart, charEnd);
        const words = BooksParse.countWords(slice);
        if (words === 0) return { wordCount: 0, durationSec: 0 };
        return {
            wordCount: words,
            durationSec: Math.max(0.5, words / Math.max(0.5, wps))
        };
    }

    /**
     * Build one continuous `[0, totalSec]` timeline for `unit` by interleaving
     * non-overlapping generated AudioSpans and ungenerated text gaps.
     * @param {BookUnit} unit
     * @param {AudioSpan[]} unitSpans
     * @param {{ speed: number, calibratedWps: number }} options
     * @returns {UnitTimeline}
     */
    function buildUnitTimeline(unit, unitSpans, { speed, calibratedWps }) {
        const textLen = unit.text.length;
        const wps = Math.max(0.5, calibratedWps || BASE_WPS * Math.max(0.25, speed || 1));
        const sorted = unitSpans
            .filter(span => span.blob && span.charEnd > span.charStart)
            .slice()
            .sort((a, b) => (a.charStart - b.charStart) || b.generatedAt.localeCompare(a.generatedAt));

        /** @type {TimelineEntry[]} */
        const entries = [];
        /** @type {AudioSpan[]} */
        const activeSpans = [];
        let charCursor = 0;
        let timeCursor = 0;
        let generatedSec = 0;
        let hasGap = false;

        for (const span of sorted) {
            const clampedStart = Math.max(0, Math.min(textLen, span.charStart));
            const clampedEnd = Math.max(0, Math.min(textLen, span.charEnd));
            if (clampedEnd <= charCursor) continue;

            if (clampedStart > charCursor) {
                const gapEst = estimateGapDuration(unit.text, charCursor, clampedStart, wps);
                if (gapEst.wordCount > 0 && gapEst.durationSec > 0) {
                    hasGap = true;
                    entries.push({
                        kind: 'gap',
                        charStart: charCursor,
                        charEnd: clampedStart,
                        wordCount: gapEst.wordCount,
                        startSec: timeCursor,
                        endSec: timeCursor + gapEst.durationSec,
                        durationSec: gapEst.durationSec
                    });
                    timeCursor += gapEst.durationSec;
                }
            }

            const overlapTrimmed = clampedStart < charCursor;
            const spanCharStart = Math.max(charCursor, clampedStart);
            const fullChars = Math.max(1, clampedEnd - clampedStart);
            const keptRatio = (clampedEnd - spanCharStart) / fullChars;
            const rawDuration = span.durationSec > 0
                ? span.durationSec
                : Math.max(0.5, (span.wordCount || BooksParse.countWords(unit.text.slice(spanCharStart, clampedEnd))) / wps);
            const durationSec = Math.max(0.1, rawDuration * (overlapTrimmed ? keptRatio : 1));

            entries.push({
                kind: 'span',
                span,
                charStart: spanCharStart,
                charEnd: clampedEnd,
                startSec: timeCursor,
                endSec: timeCursor + durationSec,
                durationSec
            });
            activeSpans.push(span);
            generatedSec += durationSec;
            timeCursor += durationSec;
            charCursor = clampedEnd;
        }

        if (charCursor < textLen) {
            const tailEst = estimateGapDuration(unit.text, charCursor, textLen, wps);
            if (tailEst.wordCount > 0 && tailEst.durationSec > 0) {
                hasGap = true;
                entries.push({
                    kind: 'gap',
                    charStart: charCursor,
                    charEnd: textLen,
                    wordCount: tailEst.wordCount,
                    startSec: timeCursor,
                    endSec: timeCursor + tailEst.durationSec,
                    durationSec: tailEst.durationSec
                });
                timeCursor += tailEst.durationSec;
            }
        }

        const totalSec = timeCursor;
        const percentReady = totalSec <= 0
            ? 0
            : (!hasGap ? 100 : Math.min(99, Math.round(generatedSec / totalSec * 100)));

        /** @type {[number, number][]} */
        const bufferedRanges = [];
        for (const entry of entries) {
            if (entry.kind !== 'span') continue;
            const last = bufferedRanges[bufferedRanges.length - 1];
            if (last && Math.abs(last[1] - entry.startSec) < 0.01) {
                last[1] = entry.endSec;
            } else {
                bufferedRanges.push([entry.startSec, entry.endSec]);
            }
        }

        const markers = (unit.markers || []).map(m => ({
            t: charToTimeFromEntries(entries, textLen, totalSec, m.charOffset),
            label: m.label,
            kind: ''
        }));

        return {
            unitId: unit.id,
            unit,
            speed,
            wps,
            entries,
            spans: activeSpans,
            totalSec,
            generatedSec,
            percentReady,
            hasPlayable: activeSpans.length > 0,
            isComplete: !hasGap && activeSpans.length > 0,
            bufferedRanges,
            markers
        };
    }

    /**
     * @param {TimelineEntry[]} entries
     * @param {number} textLen
     * @param {number} totalSec
     * @param {number} charOffset
     */
    function charToTimeFromEntries(entries, textLen, totalSec, charOffset) {
        if (entries.length === 0 || totalSec <= 0) return 0;
        const clamped = Math.max(0, Math.min(textLen, charOffset));
        for (const entry of entries) {
            if (clamped <= entry.charEnd || entry === entries[entries.length - 1]) {
                const spanChars = Math.max(1, entry.charEnd - entry.charStart);
                const ratio = Math.max(0, Math.min(1, (clamped - entry.charStart) / spanChars));
                return entry.startSec + entry.durationSec * ratio;
            }
        }
        return totalSec;
    }

    /** @param {UnitTimeline} timeline @param {number} charOffset */
    function charToTime(timeline, charOffset) {
        return charToTimeFromEntries(timeline.entries, timeline.unit.text.length, timeline.totalSec, charOffset);
    }

    /** @param {UnitTimeline} timeline @param {number} rawTimeSec */
    function timeToLocation(timeline, rawTimeSec) {
        if (timeline.entries.length === 0 || timeline.totalSec <= 0) {
            return { entry: null, entryIndex: -1, timeSec: 0, localOffsetSec: 0, charOffset: 0 };
        }
        const t = Math.max(0, Math.min(timeline.totalSec, Number.isFinite(rawTimeSec) ? rawTimeSec : 0));
        for (let i = 0; i < timeline.entries.length; i++) {
            const entry = timeline.entries[i];
            if (t < entry.endSec - 1e-4 || i === timeline.entries.length - 1) {
                const localOffsetSec = Math.max(0, Math.min(entry.durationSec, t - entry.startSec));
                const ratio = entry.durationSec > 0 ? localOffsetSec / entry.durationSec : 0;
                const charOffset = Math.min(
                    entry.charEnd,
                    Math.max(entry.charStart, Math.round(entry.charStart + (entry.charEnd - entry.charStart) * ratio))
                );
                return { entry, entryIndex: i, timeSec: t, localOffsetSec, charOffset };
            }
        }
        const last = timeline.entries[timeline.entries.length - 1];
        return {
            entry: last,
            entryIndex: timeline.entries.length - 1,
            timeSec: timeline.totalSec,
            localOffsetSec: last.durationSec,
            charOffset: last.charEnd
        };
    }

    /**
     * Snap a requested seek character offset inside `gap` back to the nearest
     * sentence start that still falls inside `[gap.charStart, gap.charEnd)`.
     * @param {UnitTimeline} timeline
     * @param {TimelineGapEntry} gap
     * @param {number} charOffset
     */
    function snapGapSeekChar(timeline, gap, charOffset) {
        const snapped = BooksParse.snapToSentenceStart(timeline.unit.text, charOffset);
        return Math.max(gap.charStart, Math.min(gap.charEnd - 1, snapped));
    }

    /**
     * Plan the next contiguous TTS request slice inside a gap at or after
     * `fromCharOffset`, strictly bounded below `endCharLimit` and the end of that
     * gap so synthesized spans never overlap.
     * @param {UnitTimeline} timeline
     * @param {number} fromCharOffset
     * @param {number} endCharLimit
     * @param {{ targetChars: number, maxChars: number, maxTokens: number }} budget
     */
    function planNextGapSlice(timeline, fromCharOffset, endCharLimit, budget) {
        const text = timeline.unit.text;
        const limit = Math.max(0, Math.min(text.length, endCharLimit));
        const from = Math.max(0, fromCharOffset);
        const gap = timeline.entries.find(entry =>
            entry.kind === 'gap' && entry.charEnd > from && entry.charStart < limit
        );
        if (!gap || gap.kind !== 'gap') return null;

        let startChar = Math.max(gap.charStart, from);
        if (startChar > gap.charStart) {
            startChar = Math.max(gap.charStart, BooksParse.snapToSentenceStart(text, startChar));
        }
        const gapLimit = Math.min(gap.charEnd, limit);
        const slice = BooksParse.extractSpanSlice(text, startChar, gapLimit, budget);
        if (!slice) return null;
        return {
            unitId: timeline.unitId,
            charStart: slice.charStart,
            charEnd: slice.charEnd,
            text: slice.text,
            wordCount: slice.wordCount,
            estimatedDurationSec: Math.max(1, slice.wordCount / Math.max(0.5, timeline.wps))
        };
    }

    /**
     * Compute aggregate unit timelines plus exact book totals (`totalSec`,
     * `generatedSec`, `playedSec` for `"Played 43m of 7h 00m"` readouts).
     * @param {BookUnit[]} units
     * @param {AudioSpan[]} allSpans
     * @param {{ speed: number, listeningUnitId?: string, listeningCharOffset?: number }} options
     */
    function computeBookTotals(units, allSpans, { speed, listeningUnitId = '', listeningCharOffset = 0 }) {
        const calibratedWps = computeCalibratedWps(allSpans, speed);
        /** @type {Map<string, AudioSpan[]>} */
        const byUnit = new Map();
        for (const span of allSpans) {
            const list = byUnit.get(span.unitId) || [];
            list.push(span);
            byUnit.set(span.unitId, list);
        }
        /** @type {Map<string, UnitTimeline>} */
        const unitTimelines = new Map();
        let totalSec = 0;
        let generatedSec = 0;
        let playedSec = 0;
        let foundListening = false;

        for (const unit of units) {
            const tl = buildUnitTimeline(unit, byUnit.get(unit.id) || [], { speed, calibratedWps });
            unitTimelines.set(unit.id, tl);
            totalSec += tl.totalSec;
            generatedSec += tl.generatedSec;
            if (!foundListening) {
                if (unit.id === listeningUnitId || (!listeningUnitId && unit.orderIndex === 0)) {
                    playedSec += charToTime(tl, listeningCharOffset);
                    foundListening = true;
                } else {
                    playedSec += tl.totalSec;
                }
            }
        }
        const allComplete = units.length > 0 && units.every(u => unitTimelines.get(u.id)?.isComplete);
        const percentReady = totalSec <= 0
            ? 0
            : (allComplete ? 100 : Math.min(99, Math.round(generatedSec / totalSec * 100)));
        return { calibratedWps, unitTimelines, totalSec, generatedSec, playedSec, percentReady };
    }

    return {
        computeCalibratedWps,
        buildUnitTimeline,
        charToTime,
        timeToLocation,
        snapGapSeekChar,
        planNextGapSlice,
        computeBookTotals
    };
})();

window.BooksTimeline = BooksTimeline;

/**
 * Virtual MediaPlayer.Source presenting a multi-span chapter (or whole
 * unsubdivided book) as one continuous `<audio>` timeline to `MediaPlayer` and
 * the system lock-screen / car Media Session.
 */
class BookChapterSource extends MediaPlayer.Source {
    /**
     * @param {{
     *   audioElement: HTMLAudioElement,
     *   onNeedAudioAt: (request: NeedAudioRequest) => void,
     *   onSpanDurationDecoded: (span: AudioSpan, actualDurationSec: number) => void,
     *   onPositionChanged: (snapshot: PositionSnapshot) => void,
     *   onPlaybackError: (message: string, recoverable: boolean) => void
     * }} config
     */
    constructor(config) {
        if (!config?.audioElement) throw new Error('BookChapterSource requires audioElement');
        if (typeof config.onNeedAudioAt !== 'function') throw new Error('BookChapterSource requires onNeedAudioAt');
        if (typeof config.onSpanDurationDecoded !== 'function') throw new Error('BookChapterSource requires onSpanDurationDecoded');
        if (typeof config.onPositionChanged !== 'function') throw new Error('BookChapterSource requires onPositionChanged');
        if (typeof config.onPlaybackError !== 'function') throw new Error('BookChapterSource requires onPlaybackError');
        super();

        this.audioElement = config.audioElement;
        this.onNeedAudioAt = config.onNeedAudioAt;
        this.onSpanDurationDecoded = config.onSpanDurationDecoded;
        this.onPositionChanged = config.onPositionChanged;
        this.onPlaybackError = config.onPlaybackError;

        /** @type {UnitTimeline | null} */
        this.timeline = null;
        this._virtualTime = 0;
        this._paused = true;
        this._ended = false;
        this._seeking = false;
        this._playbackRate = 1;
        this._defaultPlaybackRate = 1;
        this._suppressInnerEvents = false;

        /** @type {string | null} */
        this.activeSpanId = null;
        /** @type {number | null} */
        this.pendingLocalSeekSec = null;
        /** @type {number | null} */
        this.waitingForCharOffset = null;

        /** @type {string | null} */
        this.currentBlobUrl = null;
        /** @type {string | null} */
        this.preloadSpanId = null;
        /** @type {string | null} */
        this.preloadBlobUrl = null;
        /** @type {HTMLAudioElement | null} */
        this.preloadAudio = null;

        this.bindInnerAudio();
    }

    bindInnerAudio() {
        const audio = this.audioElement;
        audio.addEventListener('loadedmetadata', () => this.handleInnerMetadata());
        audio.addEventListener('timeupdate', () => this.handleInnerTimeUpdate());
        audio.addEventListener('play', () => {
            if (this._suppressInnerEvents) return;
            this._paused = false;
            this._ended = false;
            this.emit('play');
        });
        audio.addEventListener('playing', () => {
            if (this._suppressInnerEvents) return;
            this.emit('playing');
        });
        audio.addEventListener('pause', () => {
            if (this._suppressInnerEvents) return;
            if (this.waitingForCharOffset !== null || audio.ended) return;
            this._paused = true;
            this.emit('pause');
            this.emitPosition();
        });
        audio.addEventListener('ended', () => {
            if (this._suppressInnerEvents) return;
            this.handleInnerEnded();
        });
        audio.addEventListener('ratechange', () => {
            this._playbackRate = audio.playbackRate || 1;
            this._defaultPlaybackRate = audio.defaultPlaybackRate || 1;
            this.emit('ratechange');
        });
        audio.addEventListener('volumechange', () => {
            this.emit('volumechange');
        });
        audio.addEventListener('error', () => {
            if (this._suppressInnerEvents || !audio.getAttribute('src')) return;
            const code = audio.error?.code;
            /** @type {Record<number, string>} */
            const reasons = {
                1: 'Audio loading was aborted',
                2: 'Network error while loading audio',
                3: 'Browser could not decode this audio file',
                4: 'Unsupported or corrupted audio file'
            };
            const message = (code && reasons[code]) || audio.error?.message || 'Audio playback failed';
            this.onPlaybackError(message, code === 3 || code === 4);
            this.emit('error');
        });
    }

    get duration() {
        return this.timeline?.totalSec || 0;
    }

    get currentTime() {
        return this._virtualTime;
    }

    set currentTime(value) {
        if (!this.timeline) {
            this._virtualTime = 0;
            return;
        }
        const target = Math.max(0, Math.min(this.timeline.totalSec, Number.isFinite(value) ? value : 0));
        this._virtualTime = target;
        this._ended = false;
        this._seeking = true;
        this.emit('seeking');

        const loc = BooksTimeline.timeToLocation(this.timeline, target);
        if (loc.entry?.kind === 'span') {
            this.waitingForCharOffset = null;
            this.attachSpan(loc.entry.span, loc.localOffsetSec, !this._paused);
            this._seeking = false;
            this.emit('seeked');
            this.emit('timeupdate');
            this.emitPosition();
            return;
        }

        if (loc.entry?.kind === 'gap') {
            const snappedChar = BooksTimeline.snapGapSeekChar(this.timeline, loc.entry, loc.charOffset);
            this._virtualTime = BooksTimeline.charToTime(this.timeline, snappedChar);
            this.pauseInnerQuietly();
            this.clearLoadedSpan();
            this._paused = false;
            this.waitingForCharOffset = snappedChar;
            this._seeking = false;
            this.emit('play');
            this.emit('waiting');
            this.emit('seeked');
            this.emit('timeupdate');
            this.emitPosition();
            this.onNeedAudioAt({
                unitId: this.timeline.unitId,
                charOffset: snappedChar,
                timeSec: this._virtualTime,
                autoplay: true
            });
            return;
        }

        this._seeking = false;
        this.emit('seeked');
        this.emit('timeupdate');
        this.emitPosition();
    }

    get paused() {
        return this._paused;
    }

    get ended() {
        return this._ended;
    }

    get seeking() {
        return this._seeking;
    }

    get playbackRate() {
        return this._playbackRate;
    }

    set playbackRate(rate) {
        const clean = Number.isFinite(rate) && rate > 0 ? rate : 1;
        this._playbackRate = clean;
        this.audioElement.playbackRate = clean;
        this.emit('ratechange');
    }

    get defaultPlaybackRate() {
        return this._defaultPlaybackRate;
    }

    set defaultPlaybackRate(rate) {
        const clean = Number.isFinite(rate) && rate > 0 ? rate : 1;
        this._defaultPlaybackRate = clean;
        this.audioElement.defaultPlaybackRate = clean;
    }

    get volume() {
        return this.audioElement.volume;
    }

    set volume(v) {
        this.audioElement.volume = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1));
    }

    get muted() {
        return this.audioElement.muted;
    }

    set muted(flag) {
        this.audioElement.muted = Boolean(flag);
    }

    get readyState() {
        return this.timeline && this.timeline.totalSec > 0 ? 4 : 0;
    }

    get buffered() {
        const ranges = this.timeline?.bufferedRanges || [];
        return {
            length: ranges.length,
            /** @param {number} i */
            start(i) {
                if (i < 0 || i >= ranges.length) throw new DOMException('Index out of bounds', 'IndexSizeError');
                return ranges[i][0];
            },
            /** @param {number} i */
            end(i) {
                if (i < 0 || i >= ranges.length) throw new DOMException('Index out of bounds', 'IndexSizeError');
                return ranges[i][1];
            }
        };
    }

    get error() {
        return this.audioElement.error;
    }

    /**
     * Load a unit timeline positioned at `charOffset` (default 0) and optionally
     * start playing immediately (synthesizing on-demand if at a gap).
     * @param {UnitTimeline} timeline
     * @param {{ charOffset?: number, autoplay?: boolean }} [options]
     */
    loadUnit(timeline, options = {}) {
        const targetChar = Math.max(0, Math.min(timeline.unit.text.length, options.charOffset || 0));
        const autoplay = Boolean(options.autoplay);
        const unitChanged = this.timeline?.unitId !== timeline.unitId;
        if (unitChanged) {
            this.pauseInnerQuietly();
            this.clearLoadedSpan();
            this.clearPreload();
        }
        this.timeline = timeline;
        this.waitingForCharOffset = null;
        this._ended = false;
        this._virtualTime = BooksTimeline.charToTime(timeline, targetChar);
        if (!autoplay) this._paused = true;

        const loc = BooksTimeline.timeToLocation(timeline, this._virtualTime);
        if (loc.entry?.kind === 'span') {
            this.attachSpan(loc.entry.span, loc.localOffsetSec, autoplay);
        } else {
            this.clearLoadedSpan();
            if (autoplay && loc.entry?.kind === 'gap') {
                const snappedChar = BooksTimeline.snapGapSeekChar(timeline, loc.entry, targetChar);
                this._virtualTime = BooksTimeline.charToTime(timeline, snappedChar);
                this._paused = false;
                this.waitingForCharOffset = snappedChar;
                this.emit('play');
                this.emit('waiting');
                this.onNeedAudioAt({
                    unitId: timeline.unitId,
                    charOffset: snappedChar,
                    timeSec: this._virtualTime,
                    autoplay: true
                });
            }
        }
        this.emit('loadedmetadata');
        this.emit('durationchange');
        this.emit('progress');
        this.emit('timeupdate');
        this.emitPosition();
    }

    /**
     * Refresh the active unit's timeline after new spans finish or span durations
     * decode, preserving current character offset and automatically resuming if
     * a waiting gap is now ready.
     * @param {UnitTimeline} timeline
     */
    updateTimeline(timeline) {
        if (!this.timeline || this.timeline.unitId !== timeline.unitId) return;
        const currentLoc = this.waitingForCharOffset !== null
            ? { charOffset: this.waitingForCharOffset }
            : BooksTimeline.timeToLocation(this.timeline, this._virtualTime);
        this.timeline = timeline;

        const waitChar = this.waitingForCharOffset;
        if (waitChar !== null && !this._paused) {
            const targetTime = BooksTimeline.charToTime(timeline, waitChar);
            const loc = BooksTimeline.timeToLocation(timeline, targetTime);
            if (loc.entry?.kind === 'span') {
                this.waitingForCharOffset = null;
                this._virtualTime = loc.timeSec;
                this.attachSpan(loc.entry.span, loc.localOffsetSec, true);
            }
        } else {
            this._virtualTime = BooksTimeline.charToTime(timeline, currentLoc.charOffset);
            const activeEntry = timeline.entries.find(e => e.kind === 'span' && e.span.id === this.activeSpanId);
            if (activeEntry && activeEntry.kind === 'span' && !this.audioElement.paused) {
                this._virtualTime = activeEntry.startSec + (this.audioElement.currentTime || 0);
            }
        }
        this.preloadNextSpan();
        this.emit('durationchange');
        this.emit('progress');
        this.emit('timeupdate');
        this.emitPosition();
    }

    /**
     * Cancel waiting state cleanly when synthesis at a waiting gap fails.
     * @param {string} [errorMessage]
     */
    cancelWaitingOnFailure(errorMessage) {
        if (this.waitingForCharOffset === null) return;
        this.waitingForCharOffset = null;
        this._paused = true;
        this.emit('pause');
        if (errorMessage) this.onPlaybackError(errorMessage, false);
        this.emitPosition();
    }

    play() {
        if (!this.timeline) return Promise.resolve();
        if (this._ended) {
            this._ended = false;
            this._virtualTime = 0;
        }
        this._paused = false;
        const loc = BooksTimeline.timeToLocation(this.timeline, this._virtualTime);
        if (loc.entry?.kind === 'span') {
            this.waitingForCharOffset = null;
            this.attachSpan(loc.entry.span, loc.localOffsetSec, true);
            this.emit('play');
            return Promise.resolve();
        }
        if (loc.entry?.kind === 'gap') {
            const snappedChar = BooksTimeline.snapGapSeekChar(this.timeline, loc.entry, loc.charOffset);
            this._virtualTime = BooksTimeline.charToTime(this.timeline, snappedChar);
            this.waitingForCharOffset = snappedChar;
            this.emit('play');
            this.emit('waiting');
            this.onNeedAudioAt({
                unitId: this.timeline.unitId,
                charOffset: snappedChar,
                timeSec: this._virtualTime,
                autoplay: true
            });
        }
        return Promise.resolve();
    }

    pause() {
        this._paused = true;
        this.waitingForCharOffset = null;
        this.pauseInnerQuietly();
        this.emit('pause');
        this.emitPosition();
    }

    /** @param {AudioSpan} span @param {number} localOffsetSec @param {boolean} autoplay */
    attachSpan(span, localOffsetSec, autoplay) {
        if (!span.blob) return;
        const audio = this.audioElement;
        const clampedOffset = Math.max(0, Number.isFinite(localOffsetSec) ? localOffsetSec : 0);

        if (this.activeSpanId === span.id && audio.getAttribute('src')) {
            if (Math.abs((audio.currentTime || 0) - clampedOffset) > 0.25) {
                try {
                    if (audio.readyState >= 1) audio.currentTime = clampedOffset;
                    else this.pendingLocalSeekSec = clampedOffset;
                } catch (_ignore) {
                    this.pendingLocalSeekSec = clampedOffset;
                }
            }
            if (autoplay && audio.paused) this.startInnerPlay();
            this.preloadNextSpan();
            return;
        }

        this._suppressInnerEvents = true;
        try {
            if (!audio.paused) audio.pause();
            if (this.currentBlobUrl) URL.revokeObjectURL(this.currentBlobUrl);
            this.currentBlobUrl = this.takePreloadUrl(span.id) || URL.createObjectURL(span.blob);
            this.activeSpanId = span.id;
            this.pendingLocalSeekSec = clampedOffset > 0.15 ? clampedOffset : null;
            audio.dataset.spanId = span.id;
            audio.dataset.unitId = span.unitId;
            audio.src = this.currentBlobUrl;
            audio.defaultPlaybackRate = this._defaultPlaybackRate;
            audio.playbackRate = this._playbackRate;
            audio.load();
        } finally {
            this._suppressInnerEvents = false;
        }

        this.preloadNextSpan();
        if (autoplay) this.startInnerPlay();
    }

    startInnerPlay() {
        const audio = this.audioElement;
        const playResult = audio.play();
        if (playResult && typeof playResult.then === 'function') {
            playResult.catch(error => {
                const name = error instanceof Error ? error.name : '';
                const message = error instanceof Error ? error.message : String(error);
                if (name === 'AbortError') return;
                this._paused = true;
                this.emit('pause');
                this.onPlaybackError(
                    name === 'NotAllowedError'
                        ? 'Audio ready — tap Play above to start.'
                        : `Playback error: ${message}`,
                    false
                );
            });
        }
    }

    pauseInnerQuietly() {
        const audio = this.audioElement;
        this._suppressInnerEvents = true;
        try {
            if (!audio.paused) audio.pause();
        } finally {
            this._suppressInnerEvents = false;
        }
    }

    clearLoadedSpan() {
        const audio = this.audioElement;
        this._suppressInnerEvents = true;
        try {
            if (!audio.paused) audio.pause();
            audio.removeAttribute('src');
            audio.removeAttribute('data-span-id');
            audio.removeAttribute('data-unit-id');
            if (typeof audio.load === 'function') audio.load();
        } finally {
            this._suppressInnerEvents = false;
        }
        if (this.currentBlobUrl) URL.revokeObjectURL(this.currentBlobUrl);
        this.currentBlobUrl = null;
        this.activeSpanId = null;
        this.pendingLocalSeekSec = null;
    }

    preloadNextSpan() {
        if (!this.timeline || !this.activeSpanId) return;
        const idx = this.timeline.entries.findIndex(e => e.kind === 'span' && e.span.id === this.activeSpanId);
        const nextEntry = idx !== -1 ? this.timeline.entries[idx + 1] : null;
        if (!nextEntry || nextEntry.kind !== 'span' || !nextEntry.span.blob) return;
        if (nextEntry.span.id === this.preloadSpanId) return;
        this.clearPreload();
        this.preloadBlobUrl = URL.createObjectURL(nextEntry.span.blob);
        this.preloadSpanId = nextEntry.span.id;
        this.preloadAudio = new Audio(this.preloadBlobUrl);
        this.preloadAudio.preload = 'auto';
    }

    /** @param {string} spanId */
    takePreloadUrl(spanId) {
        if (this.preloadSpanId !== spanId || !this.preloadBlobUrl) return null;
        const url = this.preloadBlobUrl;
        this.preloadBlobUrl = null;
        this.preloadSpanId = null;
        this.preloadAudio = null;
        return url;
    }

    clearPreload() {
        if (this.preloadBlobUrl) URL.revokeObjectURL(this.preloadBlobUrl);
        this.preloadBlobUrl = null;
        this.preloadSpanId = null;
        this.preloadAudio = null;
    }

    handleInnerMetadata() {
        const audio = this.audioElement;
        if (this.pendingLocalSeekSec !== null && Number.isFinite(audio.duration) && audio.duration > 0) {
            const target = Math.max(0, Math.min(Math.max(0, audio.duration - 0.1), this.pendingLocalSeekSec));
            this.pendingLocalSeekSec = null;
            if (target > 0) audio.currentTime = target;
        }
        if (!this.timeline || !this.activeSpanId) return;
        if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
        const span = this.timeline.spans.find(s => s.id === this.activeSpanId);
        if (!span) return;
        if (!span.durationVerified || Math.abs((span.durationSec || 0) - audio.duration) >= 0.05) {
            this.onSpanDurationDecoded(span, Math.round(audio.duration * 1000) / 1000);
        }
    }

    handleInnerTimeUpdate() {
        if (this._suppressInnerEvents || !this.timeline || !this.activeSpanId) return;
        const entry = this.timeline.entries.find(e => e.kind === 'span' && e.span.id === this.activeSpanId);
        if (!entry || entry.kind !== 'span') return;
        const local = Math.max(0, Math.min(entry.durationSec, this.audioElement.currentTime || 0));
        this._virtualTime = entry.startSec + local;
        this.emit('timeupdate');
        this.emitPosition();
    }

    handleInnerEnded() {
        if (this._suppressInnerEvents || !this.timeline || this._paused) return;
        const currentIdx = this.activeSpanId
            ? this.timeline.entries.findIndex(e => e.kind === 'span' && e.span.id === this.activeSpanId)
            : -1;
        const nextEntry = currentIdx !== -1 ? this.timeline.entries[currentIdx + 1] : null;
        if (nextEntry?.kind === 'span') {
            this._virtualTime = nextEntry.startSec;
            this.attachSpan(nextEntry.span, 0, true);
            this.emit('timeupdate');
            this.emitPosition();
            return;
        }
        if (nextEntry?.kind === 'gap') {
            this._virtualTime = nextEntry.startSec;
            this.waitingForCharOffset = nextEntry.charStart;
            this.clearLoadedSpan();
            this._paused = false;
            this.emit('waiting');
            this.emit('timeupdate');
            this.emitPosition();
            this.onNeedAudioAt({
                unitId: this.timeline.unitId,
                charOffset: nextEntry.charStart,
                timeSec: nextEntry.startSec,
                autoplay: true
            });
            return;
        }
        this._ended = true;
        this._paused = true;
        this._virtualTime = this.timeline.totalSec;
        this.emit('ended');
        this.emitPosition();
    }

    emitPosition() {
        if (!this.timeline) return;
        const charOffset = this.waitingForCharOffset !== null
            ? this.waitingForCharOffset
            : BooksTimeline.timeToLocation(this.timeline, this._virtualTime).charOffset;
        this.onPositionChanged({
            unitId: this.timeline.unitId,
            charOffset,
            timeSec: this._virtualTime,
            durationSec: this.timeline.totalSec,
            spanId: this.activeSpanId,
            paused: this._paused
        });
    }

    reset() {
        this._paused = true;
        this._ended = false;
        this._seeking = false;
        this._virtualTime = 0;
        this.waitingForCharOffset = null;
        this.pauseInnerQuietly();
        this.clearLoadedSpan();
        this.clearPreload();
        this.timeline = null;
    }
}

window.BookChapterSource = BookChapterSource;
