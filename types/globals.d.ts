/**
 * Global type declarations for voice-music-control project.
 * Only declare things that aren't defined in our JS files.
 */

interface Window {
    // Legacy AudioContext prefix
    webkitAudioContext: typeof AudioContext;

    // Early frontend error monitor
    __voiceWeiErrors?: Array<{ type: string; message: string; source?: string }>;
    __voiceWeiTelemetryDrained?: number;
    __voiceWeiTelemetryForceSend?: boolean;
    __voiceWeiStartup?: {
        budgetMs: number;
        ready: boolean;
        report: PlayerStartupReport | null;
    };

    // YouTube IFrame API ready callback (invoked by the API once loaded)
    onYouTubeIframeAPIReady?: () => void;

    // Our global instances (defined in JS files, declared here for cross-file access)
    scalesController?: import('../scales.js').ScalesController;
    musicController?: PlayerController;
    booksController?: BooksController;
    VoiceOutput?: any;
    AudioVolume?: {
        PIANO_DB: number;
        SINE_DB: number;
        DRONE_DB: number;
        MEDIA_GAIN: number;
        MEDIA_PERCENT: number;
        SPEECH_GAIN: number;
    };
    PatternPracticeCore?: any;
    PianoCore?: any;
    PitchDetectCore?: any;
    PitchTraceView?: any;
    PracticeControls?: any;
    RateGate?: typeof RateGate;
    ValueDiff?: typeof ValueDiff;
    PitchScore?: typeof PitchScore;
    ScaleFinder?: typeof ScaleFinder;
    SettingsStore?: any;
    StorageKeys?: any;
    CoolnessScore?: any;
    CoolnessCombine?: any;
    FindPuzzle?: FindPuzzleApi;
    LegacyStorageKeys?: any;
    ApiKeysStore?: any;
    PlayerApiKeys?: any;
    AppVersion?: { current: string };
    ScalesPlayback?: { AudioCoordinator: typeof ScalesAudioCoordinator };
    EarTraining?: {
        create: (options: any) => any;
    };
    PlaybackState?: typeof PlaybackState;
    BooksStorage?: typeof BooksStorage;
    BooksParse?: typeof BooksParse;
    BooksTts?: typeof BooksTts;
    BooksTimeline?: typeof BooksTimeline;
    BookChapterSource?: typeof BookChapterSource;
    BooksResearch?: typeof BooksResearch;
    PlayerAi?: typeof PlayerAi;
    PlayerPlaylist?: typeof PlayerPlaylist;
    PlayerLyrics?: typeof PlayerLyrics;
    PlayerSongReport?: typeof PlayerSongReport;
    PlayerSongLibrary?: typeof PlayerSongLibrary;
    PlayerStorage?: any;
    PlayerSongs?: typeof PlayerSongs;
    PlayerHistoryDB?: PlayerHistoryDBApi;
    PlayerHistoryUI?: typeof PlayerHistoryUI;
    PlayerListening?: typeof PlayerListening;
    PlayerYouTubeLists?: typeof PlayerYouTubeLists;
    PlayerLibrarySync?: typeof PlayerLibrarySync;
    PlayerLifecycle?: PlayerLifecycleApi;
    MediaSessionCore?: MediaSessionCoreApi;
    UsageStats?: { engaged: () => boolean };
    Telemetry?: TelemetryApi;
    StageStore?: StageStoreApi;
    StageServices?: StageServicesApi;
    stageController?: StageControllerApi;
    stageDebug?: StageDebugApi;
    PitchTestPanel?: any;
    DiagLog?: any;
    ProgressStore?: any;
    HistoryList?: any;
    NotationSpelling?: {
        vexKeySignature: (root: string, scaleType: string) => string;
        midiToVexKey: (midi: number, accidentalPreference?: '#' | 'b' | null) => string;
        midiToVexKeyForScale: (
            midi: number,
            rootMidi: number,
            scaleType: string,
            accidentalPreference?: '#' | 'b' | null
        ) => string;
        staffStep: (midi: number, rootMidi: number, scaleType: string) => number;
        continuousStaffStep: (midiFloat: number, rootMidi: number, scaleType: string) => number;
        clefForPhrase: (rootMidi: number, midis: number[]) => 'treble' | 'bass';
        staffSystemForPhrase: (rootMidi: number, midis: number[]) => 'treble' | 'bass' | 'grand';
        clefForNote: (midi: number) => 'treble' | 'bass';
        passingAccidental: (
            offset: number,
            dp: number,
            index: number,
            offsets: number[]
        ) => '#' | 'b' | null;
    };
    StaffView?: {
        create: (config: {
            hostId: string;
            key: () => KeyContext;
            notes: () => PhrasePlanNote[];
        }) => { draw: () => void; clear: () => void };
    };
    PianoKeyboard?: typeof PianoKeyboard;
    ScalesPatterns?: typeof ScalesPatterns;
    StaffScrollView?: {
        create: (config: StaffScrollViewConfig) => {
            render: () => void;
            frame: () => void;
            clear: () => void;
            resize: () => void;
            yForMidi: (midi: number) => number;
            geometry: () => {
                headerWidth: number;
                nowScreenX: number;
                scrollOffset: number;
                chunkCount: number;
                notePositions: Array<{ beat: number; midi: number; clef: 'treble' | 'bass'; x: number; y: number }>;
            };
        };
    };

    // Named state inspection for the test suite (staff page)
    /** Sheet page state inspection for tests (sheet-app.js). */
    sheetDebug?: {
        shownLevel: () => string | null;
        transposition: () => { keySemitones: number, melodyOctaves: number } | null;
        keyRoot: () => number | null;
        systemCount: () => number;
        drawnBars: () => Array<{ number: number, barCount: number }>;
        playing: () => boolean;
        pianoLoaded: () => boolean;
        positionTick: () => number;
        events: () => Array<{ startTick: number, durationTicks: number, midis: number[], part: 'melody' | 'harmony' | 'piano' }>;
        harmony: () => { notes: number } | { reason: string } | null;
        source: () => 'piano' | 'recording';
        recordingVideo: () => string | null;
        traceCount: () => number;
        openRaw: (raw: unknown) => boolean;
    };
    staffDebug?: {
        events: () => StaffStreamEvent[];
        timedEvents: () => TimedSequenceEvent[];
        geometry: () => {
            headerWidth: number;
            nowScreenX: number;
            scrollOffset: number;
            chunkCount: number;
            notePositions: Array<{ beat: number; beats: number; midi: number; clef: 'treble' | 'bass'; x: number; y: number }>;
            pitchZoneTop: number;
            pitchZoneHeight: number;
            pitchBandVisible: boolean;
            totalHeight: number;
        };
        yForMidi: (midi: number) => number;
        zoneYForMidi: (midi: number) => number;
        pitchRange: () => { minMidi: number; maxMidi: number };
        clockBeat: () => number;
        setClockBeat: (beat: number) => void;
        passNumber: () => number;
        repeatSpan: () => { startBeat: number; boundary: number } | null;
        firedNoteCount: () => number;
        soundedNoteCount: () => number;
        harmonySoundedCount: () => number;
        piano: () => any;
        audioLeadMs: () => number;
        revealBeforeBeat: () => number | null;
        startRun: () => Promise<void>;
        stopRun: () => void;
        recordTraceSample: (beat: number, midi: number) => void;
        traceSamples: () => StaffTraceSample[];
        sessions: () => any[];
        loadSessionAt: (index: number) => void;
        setMode: (mode: 'page' | 'scroll') => void;
        regenerate: () => void;
        settings: () => any;
        stateText: () => string;
        statusLog: () => string[];
        applySettings: (partial: Record<string, unknown>) => void;
    };

    // Named state inspection for the test suite (phrases take plan)
    phrasesDebug?: {
        takePlan: () => PhrasePlanNote[];
        tonePlaybackPlan: () => SequenceNote[];
        testTargets: () => TargetSpan[];
        breakdownPasses: () => number[][];
        breakdownPassIndex: () => number;
        mediaPlay: () => void;
        mediaNext: () => void;
        mediaPrevious: () => void;
        settings: () => {
            breakdownEnabled: boolean;
            autoStep: boolean;
            playOnStep: boolean;
            playOnNext: boolean;
            loopCurrent: boolean;
            hearTones: boolean;
            hearSpeech: boolean;
            singNumbers: boolean;
            showNumbers: boolean;
            showNoteNames: boolean;
            showPlayRow: boolean;
            showStaff: boolean;
            lessonLockedKeys: string[];
        };
        panel: any;
    };
    intervalsDebug?: { panel: any; generate: () => any; readonly ear: any };
    traceDebug?: {
        pianoReady: () => boolean;
        patternEntries: () => Array<{ interval: number; label: string }>;
        guideTargets: () => TargetSpan[];
        rails: () => ScaleDegreeNote[];
        verticalBounds: () => { minMidi: number; maxMidi: number };
        windowMs: () => number;
    };
    pitchDebug?: {
        settings: () => {
            bottomMidi: number;
            topMidi: number;
            windowMs: number;
            timePassesInSilence: boolean;
            showScaleFinder: boolean;
            rootNote: string;
            octave: number;
            scaleType: string;
            mode: string;
            responseTime: number;
            instrument: string;
        };
        rails: () => Array<{ midi: number; label: string; emphasized: boolean; context: boolean; labelPriority: number }>;
        verticalBounds: () => { minMidi: number; maxMidi: number };
        silenceAllowanceMs: () => number;
        history: () => Array<{ time: number; freq: number; midi: number; cents: number; note: string }>;
        clockMs: () => number;
        listening: () => boolean;
        finder: () => ReturnType<typeof ScaleFinder.rank>;
        pianoReady: () => boolean;
        exerciseRunning: () => boolean;
        /** Feed one accepted sample through the session (test seam) */
        recordSample: (midi: number, timeMs: number) => void;
    };

    lamejs?: {
        Mp3Encoder: new (channels: number, samplerate: number, kbps: number) => {
            encodeBuffer(left: Int16Array, right?: Int16Array): Int8Array;
            flush(): Int8Array;
        };
    };
}

interface TelemetryEventRecord {
    event: string;
    ts: string;
    page: string;
    data: Record<string, unknown>;
}

interface TelemetryRecordOptions {
    immediate?: boolean;
}

interface TelemetryFlushOptions {
    useBeacon?: boolean;
}

interface TelemetryApi {
    record: (event: string, data?: Record<string, unknown>, options?: TelemetryRecordOptions) => void;
    flush: (options?: TelemetryFlushOptions) => Promise<boolean>;
    recent: () => TelemetryEventRecord[];
    pendingCount: () => number;
}

interface FindPuzzleBoard {
    readonly id: string;
    readonly slotCount: number;
    readonly constraints: ReadonlyArray<{
        readonly category: string;
        readonly color: string;
        readonly slots: readonly number[];
    }>;
}

interface FindPuzzleApi {
    readonly LEXICON: Readonly<Record<string, readonly string[]>>;
    readonly PUZZLES: readonly FindPuzzleBoard[];
    readonly PUZZLE: FindPuzzleBoard;
    project: (letters: readonly string[], slots: readonly number[]) => string[];
    scoreProjection: (category: string, projected: readonly string[]) => { score: number; words: string[] };
    letterMarks: (projected: readonly string[], words: readonly string[]) => Array<'empty' | 'match' | 'miss'>;
    scoreBoard: (letters: readonly string[], puzzle?: FindPuzzleBoard) => {
        total: number;
        rows: Array<{
            category: string;
            color: string;
            slots: readonly number[];
            projected: string[];
            score: number;
            words: string[];
        }>;
    };
}

interface MediaSessionTrackIdentity {
    id: string;
    title: string;
    artist: string;
    album: string;
    artwork: MediaImage[];
}

interface MediaSessionPosition {
    duration: number;
    position: number;
    playbackRate: number;
}

interface MediaSessionCoreApi {
    activate(): Promise<void>;
    ensurePlayingSession(): void;
    register(title: string, handlers: Array<[MediaSessionAction, MediaSessionActionHandler]>): void;
    setActionHandlers(handlers: Array<[MediaSessionAction, MediaSessionActionHandler]>): void;
    updateMetadata(title: string, options?: { artist?: string }): void;
    setNowPlayingTitle(title: string, options?: { artist?: string }): void;
    clearNowPlayingTitle(): void;
    setTrackIdentity(identity: MediaSessionTrackIdentity): void;
    setDisplayLine(title: string): void;
    setDisplayLines(primaryText: string, secondaryText: string): void;
    clearDisplayLine(): void;
    setSecondaryDisplayLine(text: string): void;
    clearSecondaryDisplayLine(): void;
    setPosition(state: MediaSessionPosition): void;
    clearPosition(force?: boolean): void;
    clearTrack(): void;
    setPlaybackState(state: MediaSessionPlaybackState): void;
    getPlaybackState(): MediaSessionPlaybackState | 'unavailable';
    getReportedPlaybackState(): MediaSessionPlaybackState | null;
    getKeepAliveState(): 'absent' | 'playing' | 'paused' | 'disabled';
    getKeepAlivePauseCount(): number;
}

// -----------------------------------------------------------------------
// Tone.js - Audio synthesis library (loaded from CDN)
// -----------------------------------------------------------------------

declare const Tone: typeof import('tone');
declare const Vex: { Flow: any };

// -----------------------------------------------------------------------
// Ebook page CDN libraries (pdf.js, JSZip)
// -----------------------------------------------------------------------

declare const pdfjsLib: any;
declare const JSZip: any;

// -----------------------------------------------------------------------
// YouTube IFrame API - YT namespace is declared by @types/youtube
// -----------------------------------------------------------------------

interface StageLyricLine {
    timeSec: number;
    text: string;
}

interface StageLyricsRecord {
    kind: 'synced' | 'plain' | 'none';
    source: string;
    trackName: string;
    artistName: string;
    durationSec: number;
    lines: StageLyricLine[];
    plainText: string;
    offsetSec: number;
    fetchedAt: number;
}

interface StageReportAnchor {
    lineIndex: number;
    lyricText: string;
    note: string;
}

interface StageReportRecord {
    summary: string;
    anchors: StageReportAnchor[];
    generalNotes: string[];
    sources: Array<{ title: string; url: string }>;
    model: string;
    provider: string;
    generatedAt: number;
}

interface StageTrackRecord {
    videoId: string;
    title: string;
    artist: string;
    album: string;
    year: string;
    channelTitle: string;
    durationText: string;
    durationSec: number;
    isAlbumTrack: boolean;
    sourceKind: string;
    searchQuery: string;
    comment: string;
    starred: boolean;
    starredAt: number;
    unstarredAt: number;
    playCount: number;
    listenedSeconds: number;
    lastPlayedAt: number;
    addedAt: number;
    lyrics: StageLyricsRecord | null;
    report: StageReportRecord | null;
}

interface StageQueueSession {
    id: string;
    items: string[];
    currentVideoId: string;
    currentTimeSec: number;
    updatedAt: number;
}

interface StageShuffleSession {
    id: string;
    enabled: boolean;
    bag: string[];
    history: string[];
    updatedAt: number;
}

interface StagePrefs {
    theme: 'paper' | 'night';
    aiProvider: 'claude' | 'openai' | 'gemini';
    aiModel: string;
    carLine2: 'identity' | 'report';
    voiceFeedback: boolean;
    showVideoMonitor: boolean;
    lyricsViewMode: 'prompter' | 'sheet';
    stageFontScale: number;
}

interface StageLyricFrame {
    phase: 'none' | 'plain' | 'intro' | 'gap' | 'active' | 'outro';
    activeIndex: number;
    prevLine: StageLyricLine | null;
    currentLine: StageLyricLine | null;
    nextLines: StageLyricLine[];
    countdownSec: number | null;
    firstLyricSec: number | null;
    carLine1: string;
    carLine2Identity: string;
    carLine2Story: string;
    activeAnchorNote: string;
}

interface StageSearchCandidate {
    videoId: string;
    rawTitle: string;
    title: string;
    artist: string;
    year: string;
    channelTitle: string;
    durationSec: number;
    durationText: string;
    isAlbumTrack: boolean;
    source: string;
    score: number;
}

interface StageYouTubeBrowseVideo {
    videoId: string;
    title: string;
    channelTitle: string;
    duration: number;
    durationText: string;
    published: string;
}

interface StageYouTubeBrowsePlaylist {
    playlistId: string;
    title: string;
    videoCount: number | null;
}

interface StageStoreApi {
    loadPrefs(): StagePrefs;
    savePrefs(partial: Partial<StagePrefs>): StagePrefs;
    openDb(): Promise<IDBDatabase>;
    ensurePersistentStorage(): Promise<boolean>;
    getTrack(videoId: string): Promise<StageTrackRecord | null>;
    getAllTracks(): Promise<StageTrackRecord[]>;
    upsertTrack(partial: Partial<StageTrackRecord> & { videoId: string }): Promise<StageTrackRecord>;
    upsertTracks(partials: Array<Partial<StageTrackRecord> & { videoId: string }>): Promise<StageTrackRecord[]>;
    setStarred(videoId: string, starred: boolean): Promise<StageTrackRecord | null>;
    recordListening(videoId: string, deltaSec: number, isNewPlay?: boolean): Promise<StageTrackRecord | null>;
    saveLyrics(videoId: string, lyrics: StageLyricsRecord): Promise<StageTrackRecord | null>;
    saveOffset(videoId: string, offsetSec: number): Promise<StageTrackRecord | null>;
    saveReport(videoId: string, report: StageReportRecord): Promise<StageTrackRecord | null>;
    loadQueueSession(): Promise<StageQueueSession>;
    saveQueueSession(session: Partial<StageQueueSession>): Promise<StageQueueSession>;
    loadShuffleSession(): Promise<StageShuffleSession>;
    saveShuffleSession(session: Partial<StageShuffleSession>): Promise<StageShuffleSession>;
    loadMeta(key: string): Promise<unknown>;
    saveMeta(key: string, value: unknown): Promise<void>;
    exportLibraryJson(scope?: 'all' | 'favorites'): Promise<Record<string, unknown>>;
    importLibraryPayload(rawText: string): Promise<{ added: number; starred: number; invalid: number; skippedPersonalLinks: number }>;
    importFromClassicLyrics(): Promise<{ added: number; starred: number; updated: number }>;
    syncStatus(rawSyncKey: string): Promise<{ configured: boolean; hasBlob: boolean; etag: string; bytes: number; updatedAt: number | null }>;
    syncPullMerge(rawSyncKey: string): Promise<{ mergedTracks: number; starred: number; etag: string }>;
    syncPush(rawSyncKey: string): Promise<{ ok: boolean; etag: string; bytes: number }>;
}

interface StageServicesApi {
    readonly AI_MODELS: Readonly<Record<'claude' | 'openai' | 'gemini', readonly string[]>>;
    extractVideoId(raw: unknown): string;
    classifyInput(rawText: string): {
        kind: 'empty' | 'yt-channel' | 'yt-playlist' | 'yt-video' | 'yt-personal' | 'url' | 'query';
        text: string;
        videoId?: string;
        playlistId?: string;
        channelUrl?: string;
        channelTab?: string;
    };
    parseTrackTitle(rawTitle: string, channelTitle?: string): { title: string; artist: string; year: string };
    formatDuration(seconds: number): string;
    scoreSearchCandidate(item: any, query: string): number;
    searchYouTube(query: string, signal?: AbortSignal | null): Promise<StageSearchCandidate[]>;
    fetchLyrics(track: Pick<StageTrackRecord, 'title' | 'artist' | 'durationSec'>, signal?: AbortSignal | null): Promise<StageLyricsRecord>;
    parseLrc(lrcText: string): StageLyricLine[];
    computeLyricFrame(
        lyrics: StageLyricsRecord | null,
        timeSec: number,
        track: Pick<StageTrackRecord, 'title' | 'artist' | 'year' | 'durationSec'> | null,
        report: StageReportRecord | null
    ): StageLyricFrame;
    fetchYouTubeChannel(params: { url?: string; id?: string }): Promise<{
        channel: { id: string; title: string; handle: string };
        sections: Array<{ key: string; title: string; playlistId?: string }>;
        playlists: StageYouTubeBrowsePlaylist[];
        continuation: string | null;
    }>;
    fetchYouTubeReleases(channelId: string): Promise<{ playlists: StageYouTubeBrowsePlaylist[]; continuation: string | null }>;
    fetchYouTubePlaylist(playlistId: string): Promise<{
        playlist: { title: string; ownerTitle: string; videoCount: number | null };
        videos: StageYouTubeBrowseVideo[];
        continuation: string | null;
    }>;
    fetchYouTubeMore(token: string): Promise<{
        videos: StageYouTubeBrowseVideo[];
        playlists: StageYouTubeBrowsePlaylist[];
        continuation: string | null;
    }>;
    readWebPage(url: string): Promise<{ url: string; title: string; text: string; links: Array<{ url: string; text: string }> }>;
    askAiPlaylist(options: {
        prompt: string;
        provider: 'claude' | 'openai' | 'gemini';
        model: string;
        apiKey: string;
        signal?: AbortSignal | null;
    }): Promise<{
        commentary: string;
        songs: Array<{ title: string; artist: string; year: string; album: string; reason: string; searchQuery: string }>;
    }>;
    researchSongStory(options: {
        track: StageTrackRecord;
        provider: 'claude' | 'openai' | 'gemini';
        model: string;
        apiKey: string;
        signal?: AbortSignal | null;
    }): Promise<StageReportRecord>;
    extractSongsFromPage(options: {
        pageData: { url: string; title: string; text: string; links: Array<{ url: string; text: string }> };
        provider: 'claude' | 'openai' | 'gemini';
        model: string;
        apiKey: string;
        signal?: AbortSignal | null;
    }): Promise<{ commentary: string; songs: Array<{ title: string; artist: string; year: string; videoId: string; searchQuery: string }> }>;
}

interface StageControllerApi {
    ready: boolean;
}

interface StageDebugApi {
    ready(): boolean;
    state(): {
        queueIds: string[];
        visibleQueueIds: string[];
        currentVideoId: string;
        isPlaying: boolean;
        currentTimeSec: number;
        durationSec: number;
        shuffleEnabled: boolean;
        shuffleBag: string[];
        shuffleHistory: string[];
        theme: 'paper' | 'night';
        carLine2: 'identity' | 'report';
        bgResumedThisHide: boolean;
        bgResumeCount: number;
        hidden: boolean;
        lyricsRenderCount: number;
    };
    tracks(): StageTrackRecord[];
    simulatePlayback(opts: { currentTimeSec?: number; durationSec?: number; ytState?: number }): void;
    simulateVisibility(hidden: boolean): void;
    triggerYtState(ytState: number): void;
    triggerYtError(code: number): Promise<void>;
    getMediaSessionSnapshot(): {
        state: MediaSessionPlaybackState | null;
        title: string;
        artist: string;
        album: string;
        keepAliveState: string;
    };
    logs(): string[];
    flushPersistence(): Promise<void>;
}


