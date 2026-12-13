// @ts-check
//-----------------------------------------------------------------------
// SCALES PLAYBACK
// Sequence playback coordinator for the Scales page (token-cancelled loops).
// Requires piano-core.js.
//-----------------------------------------------------------------------

/**
 * @typedef {Object} PlayRenderedSequenceOptions
 * @property {() => NoteTiming} getDuration
 * @property {(midi: number) => void} onNote - as each note starts
 * @property {(nextRepeatIndex: number) => void} onRepeatEnd - before the gap that precedes the next repeat
 * @property {number} repeatCount
 * @property {number} repeatGapMs
 * @property {(repeatIndex: number) => number[]} getNotesForRepeat
 */

class ScalesAudioCoordinator {
    /**
     * @param {(playing: boolean) => void} onPlayingChange - as sequence
     *   playback starts and as it ends, so the page can report its transport
     */
    constructor(onPlayingChange) {
        this.onPlayingChange = onPlayingChange;
        /** @type {Awaited<ReturnType<typeof PianoCore.createPiano>> | null} */
        this.piano = null;
        this.playing = false;
        /** @type {number} */
        this.playbackId = 0;
    }

    /** Whether a sequence is playing. */
    get isPlaying() {
        return this.playing;
    }

    set isPlaying(playing) {
        if (playing === this.playing) return;
        this.playing = playing;
        this.onPlayingChange(playing);
    }

    async init() {
        this.piano = await PianoCore.createPiano();
    }

    async ensureStarted() {
        await PianoCore.ensureStarted();
    }

    /** @param {number} midi @param {ToneDuration} [duration] */
    playNote(midi, duration = '8n') {
        this.piano.playMidi(midi, duration);
    }

    /** @param {number[]} midiNotes @param {ToneDuration} [duration] */
    playChord(midiNotes, duration = '2n') {
        this.piano.playMidiChord(midiNotes, duration);
    }

    requestSequencePlayback() {
        this.silence();
        this.isPlaying = true;
        return this.playbackId;
    }

    /** @param {number} id */
    isPlaybackValid(id) {
        return this.isPlaying && id === this.playbackId;
    }

    /**
     * @param {PlayRenderedSequenceOptions} options
     * @returns {Promise<boolean>} whether it ran to its end (not stopped or replaced)
     */
    async playRenderedSequence(options) {
        const { getDuration, onNote, onRepeatEnd, repeatCount, repeatGapMs, getNotesForRepeat } = options;

        const playId = this.requestSequencePlayback();
        const isInfinite = repeatCount === Infinity;
        const playTimes = repeatCount === 0 ? 1 : (isInfinite ? Infinity : repeatCount);
        let r = 0;

        try {
            while (this.isPlaybackValid(playId) && (isInfinite || r < playTimes)) {
                for (const midi of getNotesForRepeat(r)) {
                    if (!this.isPlaybackValid(playId)) break;
                    const duration = getDuration();
                    this.piano.playMidi(midi, duration.tone);
                    this.showWhenAudible(playId, () => onNote(midi));
                    await this.sleep(duration.ms + duration.gap);
                }

                r++;

                const hasMore = isInfinite || r < playTimes;
                if (hasMore && this.isPlaybackValid(playId)) {
                    const nextRepeat = r;
                    this.showWhenAudible(playId, () => onRepeatEnd(nextRepeat));
                    if (repeatGapMs > 0) await this.sleep(repeatGapMs);
                }
            }
            // The last note's display is still pending; let it land before the caller resets the board.
            if (this.isPlaybackValid(playId)) await this.sleep(this.audibleDelayMs() + Math.max(0, -getDuration().gap));
        } finally {
            if (this.playbackId === playId) {
                this.isPlaying = false;
            }
        }
        return this.playbackId === playId;
    }

    /**
     * Milliseconds from scheduling a note to hearing it: Tone's scheduling
     * lookAhead plus the device's output latency (large on Bluetooth).
     * Drawing at the call instead puts the picture one note ahead of the
     * sound whenever this approaches the note length.
     */
    audibleDelayMs() {
        const lookAheadSeconds = Tone.now() - Tone.context.currentTime;
        return (lookAheadSeconds + this.piano.audibleLatencySeconds()) * 1000;
    }

    /**
     * Run a display update when the note just scheduled becomes audible,
     * unless playback was stopped or replaced meanwhile.
     * @param {number} playId
     * @param {() => void} update
     */
    showWhenAudible(playId, update) {
        setTimeout(() => {
            if (this.isPlaybackValid(playId)) update();
        }, this.audibleDelayMs());
    }

    stop() {
        this.silence();
        this.isPlaying = false;
    }

    /** Cut what is sounding and end the loop that played it. */
    silence() {
        this.playbackId++;
        if (this.piano) this.piano.stopAll();
    }

    /** @param {number} ms */
    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

window.ScalesPlayback = { AudioCoordinator: ScalesAudioCoordinator };
