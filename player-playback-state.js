// @ts-check
//-----------------------------------------------------------------------
// PLAYBACK STATE
// The single authoritative location for music-player playback state:
// the play/pause status, the one reused YouTube player handle and its
// readiness, the active item/video the player holds and whether YouTube
// has started it, the current item, the playlist cursor, the
// transient intents (resume-after-listening, auto-advance suppression,
// the hidden page's one background continuation), and the listening
// span the listening history is measured from.
//
// Nothing outside this object stores playback state. All mutations go
// through the named transitions below so the status, the active player,
// and the current item can never drift out of sync across modules.
//-----------------------------------------------------------------------

/** @typedef {'idle' | 'loading' | 'playing' | 'paused' | 'error'} PlaybackStatus */

class PlaybackState {
    constructor() {
        /** @type {PlaybackStatus} */
        this.status = 'idle';
        /** @type {YT.Player | null} The single reused YouTube player handle */
        this.player = null;
        /** @type {boolean} Player constructed and onReady fired */
        this.ready = false;
        /** @type {number | null} Playlist item id the player currently holds */
        this.activeItemId = null;
        /** @type {string} Video id the player currently holds */
        this.activeVideoId = '';
        /** @type {boolean} YouTube reported buffering or playing for the active video since it was requested */
        this.activeVideoStarted = false;
        /** @type {number} Keep-alive pause count at YouTube's latest buffering/playing report */
        this.keepAlivePausesAtStart = 0;
        /** @type {number} Keep-alive pause count when the current hidden period started */
        this.keepAlivePausesAtHide = 0;
        /** @type {number | null} Item id currently designated as current/playing */
        this.currentPlayingId = null;
        /** @type {number} Cursor into the playlist array (-1 = none) */
        this.currentPlaylistIndex = -1;
        /** @type {number} Ignore ENDED auto-advance until this epoch-ms timestamp */
        this.suppressAutoAdvanceUntil = 0;
        /** @type {boolean} The current hidden period's one background continuation was used */
        this.backgroundContinuationUsed = false;
        /** @type {boolean} That continuation's reload has not settled; until it does, YouTube's time is not the song's position */
        this.continuationReloadPending = false;
        /** @type {string | null} Video a play request waits on: its next PLAYING report is one play */
        this.playRequestVideoId = null;
        /** @type {ListeningSpan | null} The stretch YouTube has reported PLAYING without a break */
        this.listeningSpan = null;
        /** @type {number[]} Item IDs queued for non-repeating shuffle playback */
        this.shuffleQueueIds = [];
        /** @type {number[]} Ordered history of played item IDs while shuffle mode is active */
        this.shuffleHistoryIds = [];
        /** @type {number} Current index in shuffleHistoryIds (-1 = none) */
        this.shuffleHistoryCursor = -1;
    }

    get isPlaying() {
        return this.status === 'playing';
    }

    get isPaused() {
        return this.status === 'paused';
    }

    /** The (single) player is being created/loaded; nothing sounding yet. */
    markLoading() {
        this.status = 'loading';
    }

    /** @param {YT.Player} player The player reported ready via onReady. */
    markPlayerReady(player) {
        this.player = player;
        this.ready = true;
    }

    /**
     * Bind the reused player to a new item + video (used when a real load
     * will follow, so the video id is recorded as what the player holds).
     * @param {number} itemId @param {string} videoId
     */
    setActiveMedia(itemId, videoId) {
        // Loading a different video over a playing one makes YouTube report
        // PAUSED for the replaced video first; until the new video starts,
        // a PAUSED report is not the browser pausing it.
        if (videoId !== this.activeVideoId) {
            this.activeVideoStarted = false;
            this.continuationReloadPending = false;
        }
        this.activeItemId = itemId;
        this.activeVideoId = videoId;
    }

    /**
     * YouTube reported buffering or playing for the active video.
     * @param {number} keepAlivePauses MediaSessionCore's keep-alive pause count now
     */
    markActiveVideoStarted(keepAlivePauses) {
        this.activeVideoStarted = true;
        this.keepAlivePausesAtStart = keepAlivePauses;
        this.keepAlivePausesAtHide = keepAlivePauses;
    }

    /**
     * The page was just hidden; this hidden period has its own continuation
     * and only keep-alive interruptions during this hidden period decline it.
     * @param {number} [keepAlivePauses]
     */
    startHiddenPeriod(keepAlivePauses) {
        this.backgroundContinuationUsed = false;
        if (typeof keepAlivePauses === 'number' && Number.isFinite(keepAlivePauses)) {
            this.keepAlivePausesAtHide = keepAlivePauses;
        }
    }

    /** The active video is being reloaded in place; it has to start again. */
    markBackgroundContinuation() {
        this.backgroundContinuationUsed = true;
        this.activeVideoStarted = false;
        this.continuationReloadPending = true;
    }

    /** YouTube reported playing, paused, or ended: its time is the song's position again. */
    settleContinuationReload() {
        this.continuationReloadPending = false;
    }

    /**
     * Point the reused, already-ready player at a different item without
     * changing the recorded video id, so the next play triggers a load.
     * @param {number} itemId
     */
    setActiveItem(itemId) {
        this.activeItemId = itemId;
    }

    /** @param {number} itemId The item now playing. */
    markPlaying(itemId) {
        this.status = 'playing';
        this.currentPlayingId = itemId;
    }

    markPaused() {
        if (this.currentPlayingId != null) {
            this.status = 'paused';
        }
    }

    markStopped() {
        this.status = 'idle';
    }

    /** @param {number} ms */
    suppressAutoAdvanceFor(ms) {
        this.suppressAutoAdvanceUntil = Date.now() + ms;
    }

    shouldSuppressAutoAdvance() {
        return Date.now() < this.suppressAutoAdvanceUntil;
    }

    /**
     * A request that starts the song from its beginning (a load, or play on
     * a cued or ended video): YouTube's next PLAYING report for it is one
     * play. Resuming a paused song is not a request.
     * @param {string} videoId
     */
    requestPlay(videoId) {
        this.playRequestVideoId = videoId;
    }

    /**
     * YouTube reported PLAYING for the active video: a listening span opens
     * unless one is already open for it. A span never covers two videos, so
     * an open span of another video ends here (YouTube normally reports a
     * break between them first).
     * @param {number} nowMs performance.now()
     * @returns {{ playStarted: boolean, endedSpan: ListenedTime | null }}
     */
    startListening(nowMs) {
        const videoId = this.activeVideoId;
        const endedSpan = this.listeningSpan && this.listeningSpan.videoId !== videoId
            ? this.stopListening(nowMs)
            : null;
        if (!this.listeningSpan) this.listeningSpan = { videoId, startedAtMs: nowMs };
        const playStarted = this.playRequestVideoId === videoId;
        if (playStarted) this.playRequestVideoId = null;
        return { playStarted, endedSpan };
    }

    /**
     * YouTube left PLAYING (or the player is going away): the open span ends.
     * @param {number} nowMs performance.now()
     * @returns {ListenedTime | null} the video and how long it played
     */
    stopListening(nowMs) {
        const span = this.listeningSpan;
        if (!span) return null;
        this.listeningSpan = null;
        return { videoId: span.videoId, seconds: Math.max(0, nowMs - span.startedAtMs) / 1000 };
    }

    /**
     * The open span's time so far; the span goes on from now.
     * @param {number} nowMs performance.now()
     * @returns {ListenedTime | null}
     */
    takeListenedSoFar(nowMs) {
        const listened = this.stopListening(nowMs);
        if (listened) this.listeningSpan = { videoId: listened.videoId, startedAtMs: nowMs };
        return listened;
    }

    /** Clear the active shuffle deck and play history. */
    resetShuffleSession() {
        this.shuffleQueueIds = [];
        this.shuffleHistoryIds = [];
        this.shuffleHistoryCursor = -1;
    }

    /**
     * Record a newly played item in the shuffle session so Previous walks
     * back through the real play order and the song is removed from the
     * remaining cycle deck.
     * @param {number} itemId
     */
    recordShufflePlayed(itemId) {
        this.shuffleQueueIds = this.shuffleQueueIds.filter(id => id !== itemId);
        if (this.shuffleHistoryCursor >= 0
            && this.shuffleHistoryIds[this.shuffleHistoryCursor] === itemId) {
            return;
        }
        if (this.shuffleHistoryCursor < this.shuffleHistoryIds.length - 1) {
            this.shuffleHistoryIds = this.shuffleHistoryIds.slice(0, this.shuffleHistoryCursor + 1);
        }
        this.shuffleHistoryIds.push(itemId);
        if (this.shuffleHistoryIds.length > 500) {
            this.shuffleHistoryIds.shift();
        }
        this.shuffleHistoryCursor = this.shuffleHistoryIds.length - 1;
    }

    /**
     * Remove playlist item IDs that are no longer in the playlist while
     * keeping the shuffle history cursor aligned.
     * @param {Set<number>} validItemIds
     */
    pruneShuffleState(validItemIds) {
        this.shuffleQueueIds = this.shuffleQueueIds.filter(id => validItemIds.has(id));
        const nextHistory = [];
        let nextCursor = -1;
        for (let i = 0; i < this.shuffleHistoryIds.length; i++) {
            const id = this.shuffleHistoryIds[i];
            if (validItemIds.has(id)) {
                nextHistory.push(id);
                if (i <= this.shuffleHistoryCursor) {
                    nextCursor = nextHistory.length - 1;
                }
            }
        }
        this.shuffleHistoryIds = nextHistory;
        this.shuffleHistoryCursor = nextHistory.length === 0 ? -1 : Math.max(0, nextCursor);
    }

    /** Return to the empty/idle baseline (playlist cleared). */
    reset() {
        this.status = 'idle';
        this.player = null;
        this.ready = false;
        this.activeItemId = null;
        this.activeVideoId = '';
        this.activeVideoStarted = false;
        this.keepAlivePausesAtStart = 0;
        this.keepAlivePausesAtHide = 0;
        this.currentPlayingId = null;
        this.currentPlaylistIndex = -1;
        this.suppressAutoAdvanceUntil = 0;
        this.backgroundContinuationUsed = false;
        this.continuationReloadPending = false;
        this.playRequestVideoId = null;
        this.listeningSpan = null;
        this.resetShuffleSession();
    }
}

window.PlaybackState = PlaybackState;
