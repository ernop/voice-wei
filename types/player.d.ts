/**
 * Music player types — PlayerController is implemented in player.js and
 * extended at runtime by the player-*.js modules' install() calls.
 */

interface PlayerAppSettings {
    readClaudeResponse: boolean;
    claudeModel: string;
    openaiModel: string;
    aiProvider: string;
    llmMigration: string;
    lyricsOnNowPlaying: boolean;
    showSongNotes: boolean;
    playlistTimedOnly: boolean;
    playlistFavoritesOnly: boolean;
    shufflePlayback: boolean;
    songDisplayMode: 'identity' | 'report';
    songReportIntervalSeconds: number;
}

type LyricsWorkspaceView = 'queue' | 'lyrics' | 'tools';

interface LyricsViewSettings {
    fontScale: number;
    widthMode: 'wide' | 'focus';
    align: 'center' | 'left';
    spacing: 'tight' | 'roomy';
    backdrop: 'blackout' | 'dim';
}

interface YouTubeVideoCandidate {
    videoId: string;
    title: string;
    channelTitle: string;
    duration: string;
    durationSeconds?: number;
    /** YouTube auto-generated album track ("Provided to YouTube by" / " - Topic"): the studio recording by construction. */
    isAlbumTrack?: boolean;
}

/**
 * The song primitive. Identity is the YouTube videoId (the key that plays
 * it); everything else is descriptive metadata, always present as typed
 * defaults ('' / 0 / '--:--') so consumers never guess. Built only by
 * PlayerSongs (player-songs.js), never by hand.
 */
interface Song {
    videoId: string;
    name: string;
    artist: string;
    year: string;
    album: string;
    comment: string;
    searchTerm: string;
    title: string;
    channelTitle: string;
    duration: string;
    durationSeconds: number;
}

type PlaylistSourceKind = 'search' | 'favorite' | 'restored' | 'history' | 'share' | 'demo' | 'backfill' | 'youtube';

/** A pasted link the YouTube list card opens (player-youtube-lists.js). */
type YouTubeListLink =
    | { kind: 'channel'; text: string; url: string; section: string }
    | { kind: 'playlist'; text: string; playlistId: string };

/** One video as proxy.php's youtube mode lists it. */
interface YouTubeListVideo {
    videoId: string;
    title: string;
    channelTitle: string;
    duration: string;
    published: string;
}

/** One playlist or release as proxy.php's youtube mode lists it. */
interface YouTubeListPlaylist {
    playlistId: string;
    title: string;
    videoCount: number | null;
}

/** A channel section: an upload playlist (videos, popular, live) or a list of playlists (releases, playlists). */
interface YouTubeListSection {
    key: string;
    title: string;
    playlistId?: string;
}

/** The videos of one playlist in the YouTube list card. */
interface YouTubeVideoList {
    kind: 'videos';
    key: string;
    playlistId: string;
    title: string;
    ownerTitle: string;
    videoCount: number | null;
    /** The release title when opened from Releases; it becomes each song's album. */
    album: string;
    videos: YouTubeListVideo[];
    continuation: string | null;
    picked: Set<string>;
    loaded: boolean;
    loading: boolean;
    loadingAll: boolean;
    stopLoadingAll: boolean;
    note: string;
    error: string;
}

/** A channel's Playlists or Releases in the YouTube list card. */
interface YouTubePlaylistList {
    kind: 'playlists';
    key: string;
    title: string;
    playlists: YouTubeListPlaylist[];
    continuation: string | null;
    loaded: boolean;
    loading: boolean;
    note: string;
    error: string;
}

type YouTubeList = YouTubeVideoList | YouTubePlaylistList;

/** The open YouTube list card: one per pasted link, dropped on Close. */
interface YouTubeListState {
    link: YouTubeListLink;
    channel: { id: string; title: string; handle: string } | null;
    sections: YouTubeListSection[];
    lists: Map<string, YouTubeList>;
    /** The highlighted section, the list on screen, and the list Back returns to ('' when none). */
    sectionKey: string;
    shownKey: string;
    backKey: string;
    /** The card's title filter, normalized. */
    filter: string;
    /** Why the link could not be opened at all. */
    error: string;
}

type PlaylistSortKey = 'artist' | 'year' | 'listened';

/** The Known Songs list's order: most recently seen first, or most listened first. */
type KnownSongsOrder = 'recent' | 'listened';

/** A stretch YouTube has reported PLAYING without a break, on performance.now()'s clock. */
interface ListeningSpan {
    videoId: string;
    startedAtMs: number;
}

/** How long one video played (a whole span or the part of one so far). */
interface ListenedTime {
    videoId: string;
    seconds: number;
}

/**
 * One song's listening in the permanent store (IndexedDB `songListening`,
 * keyed by the videoId that played). A play is YouTube starting the song
 * after a request that begins it from the top; resuming a pause or the
 * Android background reload is not a play. listenedSeconds is the
 * wall-clock time YouTube reported PLAYING.
 */
interface SongListeningRecord {
    videoId: string;
    playCount: number;
    listenedSeconds: number;
    firstPlayedAt: string;
    lastPlayedAt: string;
}

/** A Song's membership in the working playlist + runtime lyric state. */
interface PlaylistItem extends Song {
    id: number;
    sourceKind: PlaylistSourceKind;
    sourceLabel: string;
    sourceSearchTerm: string;
    lyricsStatus: 'idle' | 'loading' | 'ready' | 'not_found' | 'error';
    lyricsData: LyricsResult | null;
    /** Runtime copy of LyricStateRecord.lyricOffsetSeconds (0 when absent). */
    lyricOffsetSeconds: number;
}

interface LyricsFetchQueueEntry {
    /** Captured identity: remains stable if the representative item is rekeyed. */
    videoId: string;
    item: PlaylistItem;
}

/** What the playlist persists per entry: the Song + membership, no lyric runtime. */
interface PersistedPlaylistEntry extends Song {
    sourceKind: PlaylistSourceKind;
    sourceLabel: string;
    sourceSearchTerm: string;
}

interface FavoriteData extends Song {
    favoritedAt: number;
    updatedAt?: number;
}

interface LibrarySyncSettings {
    key: string;
    autoSync: boolean;
    lastEtag: string;
    lastSyncedAt: number;
}

interface LibrarySnapshot {
    format: 'voice-wei-library';
    version: 1;
    exportedAt: number;
    scope: 'favorites' | 'playlist';
    title: string;
    favorites: Record<string, FavoriteData>;
    removedFavorites: Record<string, number>;
    listening: Record<string, SongListeningRecord>;
    lyricOffsets: Record<string, number>;
    songReports: Record<string, SongReportRecord>;
    songs: Song[];
}

interface LibraryMergeSummary {
    addedFavorites: number;
    removedFavorites: number;
    updatedFavorites: number;
    mergedListening: number;
    mergedOffsets: number;
    mergedReports: number;
}

interface SyncedLyricLine {
    time: number;
    text: string;
}

interface LyricsResult {
    provider: string;
    trackName: string;
    artistName: string;
    albumName: string;
    duration: number;
    instrumental: boolean;
    plainLyrics: string;
    syncedLyrics: string | null;
    syncedLines: SyncedLyricLine[];
}

/**
 * A song's lyric state in the permanent store (IndexedDB `lyricStates`,
 * keyed by videoId - the single source of truth for lyrics). 'found'
 * carries the lyrics; 'none' means a provider search ACTUALLY ANSWERED
 * empty at checkedAt (failures save nothing and stay unresolved). Live
 * playlist items are only ever activated from one of these records,
 * after it is read from or saved to the store.
 */
interface LyricStateRecord {
    videoId: string;
    status: 'found' | 'none';
    checkedAt: number;
    /** LYRICS_SEARCH_VERSION that produced this record. Every older record,
     *  including timed lyrics, gets one identity revalidation. */
    searchVersion?: number;
    lyrics?: LyricsResult;
    /**
     * Per-song lyric timing nudge in seconds (positive = show later
     * lines / correct lyrics that are too slow; negative = show earlier
     * lines / correct lyrics that are too fast). Absent or 0 means the
     * timed file is used as-is.
     */
    lyricOffsetSeconds?: number;
}

/** One report note: anchored to a lyric line's sung time, or general (null). */
interface SongReportEntry {
    time: number | null;
    text: string;
}

interface SongReportRecord {
    videoId: string;
    generatedAt: number;
    provider: 'claude' | 'openai';
    model: string;
    prompt: string;
    reportText: string;
    entries: SongReportEntry[];
    /** Pre-timed-notes records carried display lines; migrated to entries on load. */
    lines?: string[];
}

interface SongReportRequestState {
    phase: 'idle' | 'sending' | 'waiting' | 'received' | 'playing' | 'failed';
    videoId: string | null;
    startedAt: number;
    elapsedMs: number;
    provider: 'claude' | 'openai' | null;
    model: string;
    returnedCharacters: number;
    returnedLines: number;
    error: string;
}

interface SongLibraryNote {
    midi: number;
    startMs: number;
    endMs: number;
    lyric?: string;
    measure?: number;
    beat?: number;
    sourceTrack?: number;
    sourceChannel?: number;
}

interface SongLibraryLyricLine {
    timeMs: number;
    text: string;
}

interface SongLibrarySong {
    id: string;
    title: string;
    sourceType: 'midi' | 'musicxml';
    sourceName: string;
    importedAt: number;
    favorite: boolean;
    tempoBpm: number;
    durationMs: number;
    noteCount: number;
    lyricsText: string;
    lyricLines: SongLibraryLyricLine[];
    notes: SongLibraryNote[];
}

interface SongLibraryStore {
    songs: SongLibrarySong[];
}

interface PlaylistSearchResult {
    addedCount: number;
    skippedCount: number;
    requestedCount: number;
    attemptedTerms: string[];
    skippedTerms: string[];
}

/**
 * How linked page text bounds an AI music request (docs/product-goals.md).
 * 'request': URLs inside a typed, spoken, or history request - its words
 * decide what to take. 'only-page': the direct link with onlyURL=true -
 * exactly the page's songs, in page order. 'page-plus-related': the direct
 * link with onlyURL=false - the page's songs first, then related picks.
 */
type LinkedPageScope = 'request' | 'only-page' | 'page-plus-related';

/** One AI music request, before any linked page is read. */
interface MusicSearchRequest {
    /** What was asked, as logged, shown, and stored in lookup history. */
    requestText: string;
    pageScope: LinkedPageScope;
    pageUrls: string[];
}

/** proxy.php?readUrl's answer for one readable page. */
interface LinkedPageText {
    url: string;
    requestedUrl: string;
    title: string;
    /** One line per row/item, tab-separated cells, blank line between blocks. */
    text: string;
    charCount: number;
    originalCharCount: number;
    truncated: boolean;
    /** The page's JSON-LD blocks, parsed, in page order. */
    structuredData: unknown[];
}

interface PreparedMusicSearchRequest extends MusicSearchRequest {
    linkedPages: LinkedPageText[];
}

/** A direct playlist link (player.html?url=...&onlyURL=...), parsed. */
type LinkedPageEntry =
    | { ok: true; request: MusicSearchRequest }
    | { ok: false; error: string };

interface MusicSourceChunk {
    text: string;
    label: string;
    meta: string;
    index: number;
    total: number;
}

/** One music item from an AI response, normalized. */
interface AISongItem {
    name: string;
    artist: string;
    year: string;
    album: string;
    comment: string;
    searchTerm: string;
    /** The linked page itself names this song (asserted only in page scopes). */
    fromPage: boolean;
}

/** How one AI music request ended (runMusicSearch). 'ready': built, waiting for a tap to play. */
type MusicSearchOutcome = 'playing' | 'ready' | 'no-songs' | 'no-youtube-matches' | 'missing-key' | 'failed';

interface PlayerHistoryDBApi {
    setNoticeHandler(handler: (message: string) => void): void;
    recordLog(entry: { type: string; label: string; text: string; line: string }): void;
    recordLookup(lookup: any): void;
    recordSong(song: any, sourceKind: string): void;
    recordSongs(songs: any[], sourceKind: string): void;
    recordYouTubeSearch(query: string, results: any[], meta?: Record<string, any>): void;
    getYouTubeSearch(query: string): Promise<any | null>;
    listStoredLogs(): Promise<any[]>;
    listLookups(): Promise<any[]>;
    listSongs(): Promise<any[]>;
    listYouTubeSearches(): Promise<any[]>;
    recordFavorite(favorite: any, active: boolean): void;
    putLyricState(record: LyricStateRecord): Promise<void>;
    getLyricState(videoId: string): Promise<LyricStateRecord | null>;
    listLyricStates(): Promise<LyricStateRecord[]>;
    mergeLyricOffsets(offsets: Record<string, number>): Promise<number>;
    putSongReport(record: SongReportRecord): Promise<void>;
    getSongReport(videoId: string): Promise<SongReportRecord | null>;
    listSongReports(): Promise<SongReportRecord[]>;
    mergeSongReports(reports: SongReportRecord[]): Promise<number>;
    addSongListening(addition: { videoId: string; playStarts: number; listenedSeconds: number }): Promise<void>;
    mergeSongListening(records: SongListeningRecord[]): Promise<number>;
    listSongListening(): Promise<SongListeningRecord[]>;
}

interface AppConfig {
    claudeApiKey?: string;
    openaiApiKey?: string;
}

interface PrebufferProbeSlot {
    item: PlaylistItem;
    slotIndex: number;
    stage: string;
    readyMs: number;
    coldStartMs: number;
    warmStartMs: number;
    bufferedAfterPrewarmSeconds: number;
    bufferedAfterWarmSeconds: number;
    warmRequestedAt: number;
    finished: boolean;
    errorCode: number;
}

interface PlayerStartupPhase {
    name: string;
    startMs: number;
    durationMs: number;
    detail: Record<string, string | number | boolean>;
}

interface PlayerStartupReport {
    budgetMs: number;
    readyAtMs: number;
    withinBudget: boolean;
    navigation: {
        serverResponseMs: number;
        documentDownloadMs: number;
        parseAndBlockingResourcesMs: number;
        domContentLoadedHandlersMs: number;
        appAfterDomContentLoadedMs: number;
        totalReadyMs: number;
    };
    phases: PlayerStartupPhase[];
    resources: Array<{
        name: string;
        initiator: string;
        startMs: number;
        durationMs: number;
        transferBytes: number;
        decodedBytes: number;
    }>;
    longTasks: Array<{ startMs: number; durationMs: number }>;
}

interface PlayerPlaybackDiagnosticSnapshot {
    appStatus: 'idle' | 'loading' | 'playing' | 'paused' | 'error' | 'unavailable';
    videoId: string;
    positionSeconds: number | null;
    youtubeState: number | null;
    mediaSessionState: MediaSessionPlaybackState | 'unavailable';
    keepAlive: 'absent' | 'playing' | 'paused' | 'disabled';
}

interface PlayerLifecycleMemorySnapshot {
    deviceMemoryGb: number | null;
    usedJsHeapMb: number | null;
    heapLimitMb: number | null;
}

interface PlayerLifecycleBreadcrumb {
    sessionId: string;
    sequence: number;
    event: string;
    recordedAt: string;
    visibility: DocumentVisibilityState;
    hidden: boolean;
    network: string;
    navigationType: string;
    discarded: 'yes' | 'no' | 'unsupported';
    orderlyExit: boolean;
    memory: PlayerLifecycleMemorySnapshot;
    playback: PlayerPlaybackDiagnosticSnapshot;
    detail: Record<string, string | number | boolean | null>;
}

interface PlayerLifecycleApi {
    start(controller: PlayerController, reporter: (text: string) => void): void;
    recordIntent(intent: string): void;
    recordHeartbeat(): void;
    recordYouTubeReady(): void;
    recordYouTubeState(state: number): void;
    recordYouTubeError(code: number | string): void;
    recordBackgroundContinuation(outcome: 'reloaded' | 'declined', detail: Record<string, string | number | boolean | null>): void;
    getPreviousBreadcrumb(): PlayerLifecycleBreadcrumb | null;
}

interface PlayerController {
    // Authoritative playback state plus the thin accessors PlayerPlaylist
    // installs over it. These read/write through this.playback so playback
    // state has exactly one storage location.
    playback: PlaybackState;
    readonly isPlaying: boolean;
    readonly isPaused: boolean;
    readonly currentPlayingId: number | null;
    currentPlaylistIndex: number;
    progressDiff: ValueDiff;
    activeSeekStrip: HTMLElement | null;
    youtubeApiReadyPromise: Promise<void> | null;
    resolveYouTubeApiReady: (() => void) | null;
    interpretMusicRequest(request: MusicSearchRequest): Promise<any>;
    interpretMusicRequestWithClaude(request: MusicSearchRequest): Promise<any>;
    interpretMusicRequestWithOpenAI(request: MusicSearchRequest): Promise<any>;
    buildOpenAIRequest(prompt: string): { url: string; body: any };
    extractOpenAIResponseText(data: any): string;
    extractUrlsFromRequest(text: string): string[];
    inferKnownPageUrls(text: string): string[];
    musicSearchRequestFromText(requestText: string): MusicSearchRequest;
    parseLinkedPageEntry(params: URLSearchParams): LinkedPageEntry | null;
    linkedPageEntryFromLocation(): LinkedPageEntry | null;
    clearLinkedPageEntryFromLocation(): void;
    prepareMusicSearchRequest(request: MusicSearchRequest): Promise<PreparedMusicSearchRequest>;
    fetchLinkedPageText(url: string): Promise<LinkedPageText>;
    getMusicSearchPrompt(prepared: PreparedMusicSearchRequest): string;
    getMusicSearchPrompts(prepared: PreparedMusicSearchRequest): string[];
    getLinkedPagePrompts(prepared: PreparedMusicSearchRequest): string[];
    buildMusicSourceChunks(prepared: PreparedMusicSearchRequest): MusicSourceChunk[];
    linkedPageSourceText(page: LinkedPageText): string;
    musicStructuredData(blocks: unknown[]): unknown[];
    chunkMusicSource(text: string, label: string, meta: string): MusicSourceChunk[];
    buildMusicSearchPrompt(requestText: string, sourceContext: string): string;
    buildLinkedPagePrompt(options: { pageScope: LinkedPageScope; chunk: MusicSourceChunk; relatedPicksMax: number }): string;
    parseAIResponse(responseText: string, prompt: string, options?: { allowEmpty?: boolean; truncated?: boolean }): { songList: AISongItem[]; prompt: string };
    salvageJsonArrayItems(text: string): any[] | null;
    mergeAIResponseBatches(songLists: AISongItem[][], prompts: string[], pageScope: LinkedPageScope): { songList: AISongItem[]; prompt: string };
    extractAIJson(responseText: string): string;
    normalizeAISongList(parsed: any): AISongItem[];
    normalizeAISongItem(item: any): AISongItem | null;
    missingApiKeyError(provider: 'claude' | 'openai'): Error & { provider?: string; missingKey?: boolean };
    classifyProviderError(provider: 'claude' | 'openai', status: number, errorBody: any): Error & { provider?: string; status?: number };
    requestSongReportResearch(prompt: string): Promise<{ text: string; provider: 'claude' | 'openai'; model: string }>;

    workspaceView: LyricsWorkspaceView;
    setWorkspaceView(view: LyricsWorkspaceView): void;
    loadFavoritesToPlaylist(): number;
    unloadUnstarredSongs(): number;
    shufflePlaylist(): void;
    toggleShufflePlayback(): void;
    setShufflePlayback(enabled: boolean): void;
    updateShuffleButtons(): void;
    sortPlaylist(key: PlaylistSortKey): Promise<void>;
    playlistFilterQuery: string;
    setPlaylistFilter(value: string): void;
    setPlaylistFavoritesOnly(favoritesOnly: boolean): void;
    clearPlaylistFilter(): void;
    isPlaylistViewFiltered(): boolean;
    itemPassesPlaylistView(item: PlaylistItem): boolean;
    playlistIndexInView(fromIndex: number, direction: 1 | -1): number;
    stepPlaylist(direction: 1 | -1): boolean;
    applyPlaylistFilter(): void;
    itemHasTimedLyrics(item: PlaylistItem | null | undefined): boolean;
    applySongNotesVisibility(): void;
    rerenderPlaylistDom(): void;
    removePlaylistItem(itemId: number): void;
    appendPlaylistItem(item: PlaylistItem): void;
    appendPlaylistItems(items: PlaylistItem[]): void;
    syncPlaylistSurfaces(): void;
    clearPlaylistItems(): void;
    updatePlaylistLabel(): void;
    formatSeconds(totalSeconds: number): string;
    formatYouTubeResult(video: any): YouTubeVideoCandidate;
    searchYouTubeCandidates(query: string, context?: { artist?: string; name?: string }): Promise<YouTubeVideoCandidate[]>;
    searchYouTube(query: string, context?: { artist?: string; name?: string }): Promise<any>;
    unwantedVersionMarkers(): RegExp[];
    simplifyVideoText(value: string): string;
    videoMatchesRequestedSong(video: YouTubeVideoCandidate, context: { name?: string }): boolean;
    songMatchesIntendedIdentity(song: Song, intendedSong: Song): boolean;
    itemAwaitsFavoriteVideoIdentityRepair(item: PlaylistItem): boolean;
    neutralTitleWords(): Set<string>;
    countExtraneousTitleWords(simplifiedTitle: string, songName: string, artist: string, requested: string): number;
    scoreVideoCandidate(video: YouTubeVideoCandidate, context: { searchTerm?: string; artist?: string; name?: string }): number;
    rankYouTubeResults(videos: YouTubeVideoCandidate[], context: { searchTerm?: string; artist?: string; name?: string }): YouTubeVideoCandidate[];
    searchSongsWithConcurrency(
        validSongs: any[],
        options?: { onResult?: (result: any) => void; concurrency?: number }
    ): Promise<any[]>;
    replacePlaylistItemsKeepingCurrent(): boolean;
    createPlaylistPlayer(item: PlaylistItem): void;
    ensurePlaylistPlayer(item: PlaylistItem): void;
    recreatePlaylistPlayer(item: PlaylistItem): void;
    ensureYouTubeApi(): Promise<void>;
    prebufferProbeEnabled: boolean;
    prebufferProbeRunId: number;
    prebufferProbePlayers: YT.Player[];
    prebufferProbeTimers: ReturnType<typeof setTimeout>[];
    prebufferProbeSlots: PrebufferProbeSlot[];
    prebufferProbeCandidates(currentItem: PlaylistItem): PlaylistItem[];
    cleanupPrebufferProbe(): void;
    schedulePrebufferProbe(runId: number, callback: () => void, delayMs: number): void;
    startPrebufferProbeFor(currentItem: PlaylistItem): Promise<void>;
    handlePrebufferProbeState(runId: number, slot: PrebufferProbeSlot, player: YT.Player, state: number, runStartedAt: number): void;
    finishPrebufferProbeSlot(runId: number, slot: PrebufferProbeSlot, player: YT.Player): void;
    transitionVideoIdentity(
        oldVideoId: string,
        videoData: YouTubeVideoCandidate,
        transition:
            | { relation: 'equivalent-recording' }
            | { relation: 'favorite-repair'; intendedSong: Song }
    ): PlaylistItem[];
    refreshPlaylistRowFavorite(item: PlaylistItem): void;
    toggleSongFavorite(song: Song): boolean;
    setSongFavorite(song: Song, starred: boolean): void;
    nowPlayingItem(): PlaylistItem | null;
    toggleNowPlayingFavorite(): void;
    refreshFavoriteViews(videoId: string): void;
    updateNowPlayingStar(): void;
    refreshPlaylistRowVideo(item: PlaylistItem): void;
    describeYouTubePlayerError(code: number | string): string;
    playerLoadFailureInfo(failure: any): { detail: string; errorCode: number | null };
    shouldRetryWithAlternateVideo(errorCode: number | string): boolean;
    tryNextVideoResult(item: PlaylistItem, failure: any): boolean;
    describePlaylistItem(item: PlaylistItem): string;
    waitForPlayerReady(item: PlaylistItem, timeoutMs?: number): Promise<any>;
    reportPlayerLoadFailure(item: PlaylistItem, failure: any): Promise<void>;
    refreshAlternatesFromSearch(item: PlaylistItem): Promise<boolean>;
    favoriteNeedsVideoIdentityRepair(favorite: FavoriteData): boolean;
    healSavedFavoriteVideoIdentities(): number;
    alternateVideoSearchAttempts: Set<number>;
    playVideo(item: PlaylistItem, options?: { fromShuffleHistory?: boolean }): Promise<void>;
    updateMediaSessionForItem(item: PlaylistItem): void;
    playlistItemRowHtml(item: PlaylistItem): string;
    bindPlaylistRowEvents(playlistBody: HTMLElement): void;
    addPlaylistItemsToDOM(items: PlaylistItem[]): void;
    addPlaylistItemToDOM(item: PlaylistItem): void;
    updateNowPlaying(item: PlaylistItem | null): void;
    nowPlayingRowId: number | null;
    scrollToCurrentSong(): void;
    updateTransportBarLyric(text: string): void;
    updateTransportBarSecondary(text: string): void;
    writeNowPlayingRow(id: string, text: string, present: boolean): void;
    resetTransportBarText(item: PlaylistItem | null): void;
    armLyricScrollGuard(container: HTMLElement): void;
    stopPlayback(): void;
    playPlaylist(): void;
    pausePlayback(): void;
    continueAfterBrowserPause(): void;
    togglePlayPause(): void;
    playNext(): boolean;
    playPrevious(): boolean;
    fastForward(): void;
    rewind(): void;
    seekBy(seconds: number): void;
    seekToFirstLyric(): void;
    updateFirstLyricButton(): void;
    lyricsRowMarker(item: PlaylistItem): { label: string; className: string; aria: string };
    updateTransportPauseLabel(): void;
    restartCurrentTrack(): void;
    updatePlayPauseButton(): void;
    clearPlaylist(): void;
    persistPlaylist(): void;
    restoreSavedPlaylist(): void;
    currentPlaylistItem(): PlaylistItem | null;
    shareLinkForItem(item: PlaylistItem): string;
    copyCurrentSongShareLink(): Promise<void>;
    setupProgressBar(): void;
    seekToPercentage(percentage: number): void;
    seekToTime(seconds: number): void;
    startProgressUpdates(): void;
    stopProgressUpdates(): void;
    resyncProgressClock(): void;
    scheduleNextProgressRender(): void;
    renderPlaybackPosition(): number | null;
    nextListeningTextDeadline(currentTime: number): number;
    updateProgressBar(currentTime: number, duration: number): void;
    renderSeekPosition(currentTime: number, duration: number): void;
    renderSeekScale(totalSeconds: number): void;
    seekScaleDuration: number;
    seekScaleVideoId: string;
    formatTime(seconds: number): string;
    setupYouTubeAPI(): void;
    playerReady(): void;
    loadLinkedSongIfRequested(): void;
    parseDurationToSeconds(value: string): number;
    searchAndAddToPlaylist(songList: any[], options?: { replaceExisting?: boolean }): Promise<PlaylistSearchResult>;
    searchDirectAndAddToPlaylist(query: string): Promise<{ addedCount: number; resultCount: number }>;
    musicHistoryLookups: any[];
    musicHistorySongs: any[];
    musicHistorySearches: any[];
    musicHistoryListening: Map<string, SongListeningRecord>;
    setMusicHistoryPanelVisible(visible: boolean): void;
    toggleMusicHistoryPanel(): void;
    toggleSongLibraryPanel(): void;
    setupMusicHistoryUI(): void;
    refreshMusicHistoryPanel(): Promise<void>;
    renderLookupHistory(lookups: any[]): void;
    renderKnownSongsHistory(songs: any[]): void;
    renderSearchCacheHistory(searches: any[]): void;
    knownSongsQuery: string;
    knownSongsOrder: KnownSongsOrder;
    setKnownSongsOrder(order: KnownSongsOrder): void;
    updateKnownSongsOrderButtons(): void;
    knownSongsInView(songs: any[]): any[];
    shownKnownSongs(): any[];
    loadShownKnownSongs(): Promise<void>;
    selectedLookupIds(): number[];
    selectedSongIds(): string[];
    loadSelectedHistoryLookups(): Promise<void>;
    loadHistoryLookupById(id: number): Promise<void>;
    loadHistoryLookups(ids: number[]): Promise<void>;
    rerunHistoryLookupById(id: number): Promise<void>;
    loadSelectedKnownSongs(): Promise<void>;
    loadKnownSongByVideoId(videoId: string): Promise<void>;
    loadKnownSongs(videoIds: string[]): Promise<void>;
    addKnownSongsToPlaylist(songs: any[]): void;
    loadCachedSearchFirstResult(query: string): Promise<void>;
    refreshCachedSearchQuery(query: string): Promise<void>;

    listeningCheckpointTimer: ReturnType<typeof setInterval> | null;
    setupListeningHistory(): void;
    noteListeningState(state: number): void;
    endListeningSpan(): void;
    checkpointListening(): Promise<void>;
    saveListening(videoId: string, playStarts: number, listenedSeconds: number): Promise<void>;
    loadListening(): Promise<Map<string, SongListeningRecord>>;
    describeListening(record: SongListeningRecord): string;

    youtubeList: YouTubeListState | null;
    setupYouTubeListUI(): void;
    openYouTubeListLink(link: YouTubeListLink): Promise<void>;
    closeYouTubeList(): void;

    currentLyricsItem(): PlaylistItem | null;
    playingPlaylistItem(): PlaylistItem | null;
    toggleLyricsPanel(): void;
    setLyricsPanelVisible(visible: boolean): void;
    openLyricsOverlay(): void;
    closeLyricsOverlay(): void;
    toggleLyricsConfig(): void;
    closeLyricsConfig(): void;
    updateLyricsButtonLabels(): void;
    updateBigLyricsAvailability(): void;
    adjustLyricsFontScale(delta: number): void;
    applyLyricsViewSettings(): void;
    updateLyricsStatus(item: PlaylistItem, message: string, isError?: boolean): void;
    updateLyricsTitles(item: PlaylistItem): void;
    renderLyricsStateForItem(item: PlaylistItem): void;
    getRenderableLyricsLines(lyricsData: LyricsResult): string[];
    renderLyricsLines(lines: string[]): void;
    buildLyricsLookupCandidates(item: PlaylistItem): Array<{ artist: string; title: string }>;
    lyricsRecordMatchesIdentity(record: LyricsResult, artist: string, title: string): boolean;
    isExactStrongTimedLyricsMatch(record: LyricsResult, artist: string, title: string, expectedDuration: number): boolean;
    lyricsMatchItemIdentity(lyrics: LyricsResult, item: PlaylistItem): boolean;
    addLyricsCandidate(candidates: Array<{ artist: string; title: string }>, artist: string, title: string): void;
    extractArtistTitleFromVideoTitle(title: string): { artist: string; title: string };
    cleanSongTitle(text: string): string;
    cleanArtistName(text: string): string;
    normalizeWhitespace(text: string): string;
    normalizeComparisonText(value: string): string;
    tokenSimilarity(a: string, b: string): number;
    scoreLyricsCandidate(record: LyricsResult, artist: string, title: string, expectedDuration: number): number;
    parseSyncedLyrics(syncedLyrics: string): SyncedLyricLine[];
    currentPlaybackTime(): number;
    updateListeningTextPosition(currentTime: number): void;
    lyricOffsetForItem(item: PlaylistItem | null | undefined): number;
    formatLyricOffset(offsetSeconds: number): string;
    updateLyricOffsetControls(): void;
    nudgeLyricOffset(deltaSeconds: number): Promise<void>;
    lyricsTooFast(): Promise<void>;
    lyricsTooSlow(): Promise<void>;
    syncedLyricLineIndexAt(syncedLines: SyncedLyricLine[], time: number): number;
    lyricTitleLineIndexAt(lines: SyncedLyricLine[], index: number): number;
    describeSongIdentity(item: PlaylistItem): string;
    describeNowPlayingArtist(item: PlaylistItem): string;
    lyricDisplayTextAt(item: PlaylistItem, lines: SyncedLyricLine[], index: number, currentTime: number): string;
    applyActiveLyricsLine(activeIndex: number, force?: boolean): void;
    relayListeningTextToNowPlaying(primaryText: string, secondaryText: string): void;
    nowPlayingShowsText: boolean;
    mediaActionHandlersSet: boolean;
    ensureLyricsForItem(item: PlaylistItem, options?: { forceLookup?: boolean }): Promise<LyricsResult | null>;
    resolveLyricState(item: PlaylistItem, forceLookup: boolean): Promise<LyricStateRecord>;
    applyLyricStateToItem(item: PlaylistItem, state: LyricStateRecord): void;
    showLyricsForItem(item: PlaylistItem): Promise<void>;
    lookupLyrics(item: PlaylistItem): Promise<LyricsResult | null>;
    searchLyricsProvider(title: string, artist: string): Promise<LyricsResult[]>;
    lyricsFetchQueue: LyricsFetchQueueEntry[];
    lyricsQueuedVideoIds: Set<string>;
    lyricsFetchActive: number;
    lyricsLookupsInFlight: Map<string, Promise<LyricStateRecord>>;
    queueLyricsLookup(item: PlaylistItem): void;
    pumpLyricsQueue(): void;
    dropPlaylistLyricsQueueEntries(): void;
    reconcileLibraryLyrics(): void;
    lyricItemsForVideo(videoId: string, detachedItem: PlaylistItem): PlaylistItem[];
    refreshActivatedLyricsItem(item: PlaylistItem): void;
    refreshLyricsRowButton(item: PlaylistItem): void;

    songReports: Map<string, SongReportRecord>;
    songReportLoadsInFlight: Map<string, Promise<SongReportRecord | null>>;
    songReportRequestInFlight: boolean;
    songReportRequestState: SongReportRequestState;
    songReportRequestTimer: number | null;
    songReportAnchorVideoId: string | null;
    songReportAnchorTime: number;
    songReportForItem(item: PlaylistItem | null | undefined): SongReportRecord | null;
    songReportLyricsText(item: PlaylistItem): string;
    buildSongReportPrompt(item: PlaylistItem): string;
    sanitizeSongReportNote(noteText: string | null | undefined): string;
    parseSongReportResponse(responseText: string, item: PlaylistItem): SongReportEntry[];
    songReportSchedule(item: PlaylistItem): Array<{ at: number; text: string }>;
    songReportDisplayAt(item: PlaylistItem | null | undefined, currentTime: number): { text: string; blank: boolean };
    segmentSongReport(reportText: string, maxChars?: number): string[];
    songReportAsText(record: SongReportRecord): string;
    toggleSongReportText(): void;
    loadSongReportForItem(item: PlaylistItem): Promise<SongReportRecord | null>;
    requestSongReport(): Promise<void>;
    activateSongReport(): Promise<void>;
    formatSongReportElapsed(elapsedMs: number): string;
    setSongDisplayMode(mode: 'identity' | 'report'): void;
    stepSongReportInterval(direction: -1 | 1): void;
    resetSongReportForPlay(item: PlaylistItem): void;
    clearSongReportPlayback(): void;
    songReportLineIndexAt(item: PlaylistItem, currentTime: number): number;
    nextSongReportDeadline(currentTime: number): number;
    updateSongReportControls(): void;

    songLibrary: SongLibraryStore;
    hydrateSongLibrary(): Promise<void>;
    setupSongLibraryUI(): void;
    importSongLibraryFiles(files: FileList | File[]): Promise<void>;
    renderSongLibrary(): void;
    playLibrarySong(songId: string): Promise<void>;
    stopLibrarySong(): void;
    toggleLibrarySongFavorite(songId: string): void;

    favoriteTombstones: Record<string, number>;
    syncSettings: LibrarySyncSettings;
    syncInFlight: boolean;
    syncDirtyLocal: boolean;
    syncLocalRevision: number;
    syncSyncedRevision: number;
    syncAutoTimer: ReturnType<typeof setTimeout> | null;
    syncLastError: string;
    setupLibrarySyncUI(): void;
    updateSyncUI(): void;
    markLibraryDirty(): void;
    scheduleAutoSync(): void;
    buildLibrarySnapshot(scope?: 'favorites' | 'playlist'): Promise<LibrarySnapshot>;
    exportLibraryFile(scope: 'favorites' | 'playlist'): Promise<void>;
    copyShownOrFavoriteLinks(): Promise<void>;
    importLibraryFromText(rawText: string, sourceLabel?: string): Promise<LibraryMergeSummary>;
    importLibraryFile(file: File): Promise<void>;
    applyMergedLibrarySnapshot(merged: LibrarySnapshot, options?: { sourceKind?: string }): Promise<void>;
    saveSyncKey(rawKey: string): Promise<boolean>;
    removeSyncKey(): void;
    copySyncServerAuthJson(): Promise<void>;
    syncLibraryNow(options?: { reason?: string; quiet?: boolean }): Promise<boolean>;
}
