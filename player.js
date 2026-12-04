// @ts-check
// Lyrics page controller. The player-*.js modules install their methods
// onto it (see PlayerController in types/player.d.ts for the full surface).

const PLAYER_STARTUP_BUDGET_MS = 1000;
const MAX_LIVE_LOG_DOM_LINES = 300;
const MAX_LOG_DOM_LINE_CHARS = 4000;

const PlayerStartup = (function () {
    'use strict';

    /** @type {PlayerStartupPhase[]} */
    const phases = [];
    /** @type {PerformanceEntry[]} */
    const longTasks = [];
    const state = {
        budgetMs: PLAYER_STARTUP_BUDGET_MS,
        ready: false,
        report: /** @type {PlayerStartupReport | null} */ (null)
    };
    window.__voiceWeiStartup = state;

    if (typeof PerformanceObserver !== 'undefined'
        && PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        const observer = new PerformanceObserver(list => {
            longTasks.push(...list.getEntries());
        });
        observer.observe({ type: 'longtask', buffered: true });
    }

    /**
     * Phases may nest, so their durations explain individual operations but
     * are not additive. The ready total is the authoritative wall clock.
     * @param {string} name
     * @returns {(detail?: Record<string, string | number | boolean>) => void}
     */
    function begin(name) {
        const startMs = performance.now();
        let ended = false;
        return (detail = {}) => {
            if (ended) throw new Error(`Startup phase ended twice: ${name}`);
            ended = true;
            phases.push({
                name,
                startMs: round(startMs),
                durationMs: round(performance.now() - startMs),
                detail
            });
        };
    }

    /** @param {number} value */
    function round(value) {
        return Math.round(value * 10) / 10;
    }

    /** @param {PerformanceResourceTiming} entry */
    function resourceRecord(entry) {
        const url = new URL(entry.name, location.href);
        return {
            name: url.hostname === location.hostname
                ? url.pathname.split('/').pop() || url.pathname
                : `${url.hostname}${url.pathname}`,
            initiator: entry.initiatorType,
            startMs: round(entry.startTime),
            durationMs: round(entry.duration),
            transferBytes: entry.transferSize,
            decodedBytes: entry.decodedBodySize
        };
    }

    /** @param {number} readyAtMs */
    function navigationRecord(readyAtMs) {
        const navigation = /** @type {PerformanceNavigationTiming | undefined} */ (
            performance.getEntriesByType('navigation')[0]
        );
        if (!navigation) {
            return {
                serverResponseMs: 0,
                documentDownloadMs: 0,
                parseAndBlockingResourcesMs: 0,
                domContentLoadedHandlersMs: 0,
                appAfterDomContentLoadedMs: 0,
                totalReadyMs: round(readyAtMs)
            };
        }
        return {
            serverResponseMs: round(navigation.responseStart),
            documentDownloadMs: round(navigation.responseEnd - navigation.responseStart),
            parseAndBlockingResourcesMs: round(navigation.domInteractive - navigation.responseEnd),
            domContentLoadedHandlersMs: round(
                navigation.domContentLoadedEventEnd - navigation.domContentLoadedEventStart
            ),
            appAfterDomContentLoadedMs: round(
                readyAtMs - navigation.domContentLoadedEventEnd
            ),
            totalReadyMs: round(readyAtMs)
        };
    }

    /** @param {PlayerStartupReport} report */
    function logReport(report) {
        const verdict = report.withinBudget ? 'within' : 'over';
        console.info(
            `[Lyrics startup] ready in ${report.readyAtMs.toFixed(1)} ms `
            + `(${verdict} ${report.budgetMs} ms budget)`
        );
        console.table(report.navigation);
        console.table(report.phases);
        console.table(report.resources);
        if (report.longTasks.length) console.table(report.longTasks);
    }

    async function finish() {
        await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
        const readyAtMs = round(performance.now());
        const resources = performance.getEntriesByType('resource')
            .map(entry => resourceRecord(/** @type {PerformanceResourceTiming} */ (entry)))
            .sort((left, right) => right.durationMs - left.durationMs);
        const report = {
            budgetMs: PLAYER_STARTUP_BUDGET_MS,
            readyAtMs,
            withinBudget: readyAtMs <= PLAYER_STARTUP_BUDGET_MS,
            navigation: navigationRecord(readyAtMs),
            phases: [...phases].sort((left, right) => left.startMs - right.startMs),
            resources,
            longTasks: longTasks.map(entry => ({
                startMs: round(entry.startTime),
                durationMs: round(entry.duration)
            }))
        };
        state.report = report;
        state.ready = true;
        logReport(report);
        window.dispatchEvent(new CustomEvent('voice-wei-player-ready', { detail: report }));
        return report;
    }

    return { begin, finish };
})();

class PlayerController {
    constructor() {
        /** @type {string} ISO time this page session began (splits stored logs into earlier/current) */
        this.sessionStartedAt = new Date().toISOString();
        /** @type {boolean} Earlier-session log lines already replayed into the panel */
        this.historicalLogsLoaded = false;
        /** @type {boolean} Earlier-session log read currently in flight */
        this.historicalLogsLoading = false;
        /** @type {HTMLDivElement[]} Bounded live DOM log nodes shown in #logContent */
        this.liveLogNodes = [];
        // The single authoritative location for all playback state: status,
        // the reused YouTube player handle and its readiness, the active/
        // current item, the playlist cursor, and playback intents all live
        // only here. Other modules read through this.playback and the thin
        // accessors installed by PlayerPlaylist; they never store playback
        // state of their own.
        /** @type {PlaybackState} */
        this.playback = new PlaybackState();
        /** @type {Map<number, { promise: Promise<any>, resolve: Function, settled?: boolean }>} */
        this.playerReadyPromises = new Map();
        /** @type {Map<number, YouTubeVideoCandidate[]>} */
        this.youtubeAlternateResults = new Map();
        /** @type {Set<number>} Items that already got one fresh-alternates search after a load failure */
        this.alternateVideoSearchAttempts = new Set();
        /** @type {AppConfig | null} */
        this.config = null;
        /** @type {PlaylistItem[]} */
        this.playlist = [];
        /** @type {PlayerAppSettings} */
        this.settings = PlayerStorage.loadSettings();
        /** @type {string} Live playlist view filter (normalized; never persisted) */
        this.playlistFilterQuery = '';
        /** @type {string} Live Known Songs search query (normalized; never persisted) */
        this.knownSongsQuery = '';
        /** @type {KnownSongsOrder} Known Songs order (a live view; never persisted) */
        this.knownSongsOrder = 'recent';
        /** @type {Map<string, SongListeningRecord>} Listening by videoId, read with the History panel */
        this.musicHistoryListening = new Map();
        /** @type {ReturnType<typeof setInterval> | null} Saves the sounding song's time while it plays */
        this.listeningCheckpointTimer = null;
        this.normalizeLlmSettings();
        /** @type {ReturnType<typeof setTimeout> | null} Deadline-clock wake-up (see scheduleNextProgressRender) */
        this.progressUpdateTimer = null;
        /** @type {number | null} Media time at the last render; detects buffering stalls */
        this.lastRenderedMediaTime = null;
        /** @type {boolean} */
        this.isDraggingProgress = false;
        /** @type {HTMLElement | null} The seek strip currently being dragged */
        this.activeSeekStrip = null;
        /** @type {Record<string, FavoriteData>} */
        this.favorites = PlayerStorage.loadFavorites();
        /** @type {SongLibraryStore} Hydrated from IndexedDB in init (hydrateSongLibrary) */
        this.songLibrary = { songs: [] };
        /** @type {Map<string, LyricsResult[] | null>} */
        this.lyricsLookupCache = new Map();
        /** @type {LyricsFetchQueueEntry[]} One pending background lyric job per video */
        this.lyricsFetchQueue = [];
        /** @type {Set<string>} Captured video IDs represented in lyricsFetchQueue */
        this.lyricsQueuedVideoIds = new Set();
        /** @type {number} Lyric lookups currently in flight (bounded) */
        this.lyricsFetchActive = 0;
        /** @type {Map<string, Promise<LyricStateRecord>>} One shared resolution flight per videoId */
        this.lyricsLookupsInFlight = new Map();
        this.lyricsViewSettings = PlayerStorage.loadLyricsViewSettings();
        /** @type {boolean} The Lyrics card starts open; Hide folds it for the session */
        this.lyricsPanelVisible = true;
        /** @type {boolean} */
        this.lyricsPanelDismissed = false;
        /** @type {number | null} */
        this.currentLyricsItemId = null;
        /** @type {number} */
        this.currentLyricsLineIndex = -1;
        /** @type {boolean} Whether now-playing currently carries changing listening text */
        this.nowPlayingShowsText = false;
        /** @type {boolean} Media-key handlers registered (once per page life) */
        this.mediaActionHandlersSet = false;
        /** @type {boolean} */
        this.isProcessingRequest = false;
        /** @type {LyricsWorkspaceView} */
        this.workspaceView = 'queue';

        PlayerAi.install(this);
        PlayerPlaylist.install(this);
        PlayerLyrics.install(this);
        PlayerSongReport.install(this);
        PlayerSongLibrary.install(this);
        PlayerHistoryUI.install(this);
        PlayerListening.install(this);
        PlayerYouTubeLists.install(this);
        PlayerLibrarySync.install(this);
        PlayerLifecycle.start(this, text => {
            this.addMessage('claude', 'Playback diagnostic', text);
        });
    }

    saveFavorites() {
        PlayerStorage.saveFavorites(this.favorites);
    }

    saveLyricsViewSettings() {
        PlayerStorage.saveLyricsViewSettings(this.lyricsViewSettings);
    }

    async init() {
        const endInitialization = PlayerStartup.begin('application initialization');
        try {
            if (window.PlayerHistoryDB) {
                window.PlayerHistoryDB.setNoticeHandler((message) => {
                    this.addMessage('claude', 'History storage', message);
                });
            }

            let endPhase = PlayerStartup.begin('configuration and API key state');
            await this.loadConfig();
            endPhase();

            endPhase = PlayerStartup.begin('UI wiring');
            this.setupUI();
            endPhase();

            endPhase = PlayerStartup.begin('lyrics view settings');
            this.applyLyricsViewSettings();
            endPhase();

            endPhase = PlayerStartup.begin('YouTube API readiness wiring');
            this.setupYouTubeAPI();
            this.setupListeningHistory();
            endPhase();

            endPhase = PlayerStartup.begin('local song library hydration');
            await this.hydrateSongLibrary();
            endPhase({ songs: this.songLibrary.songs.length });

            // Per-song lyric reconciliation over the favorites library:
            // already-resolved songs settle from the permanent store,
            // unresolved ones get looked up through the bounded queue.
            endPhase = PlayerStartup.begin('favorite lyrics reconciliation scheduling');
            this.reconcileLibraryLyrics();
            endPhase({
                favorites: Object.keys(this.favorites).length,
                queued: this.lyricsFetchQueue.length,
                active: this.lyricsFetchActive
            });

            endPhase = PlayerStartup.begin('saved playlist restoration');
            this.restoreSavedPlaylist();
            endPhase({ songs: this.playlist.length });

            endPhase = PlayerStartup.begin('favorite video identity repair scheduling');
            const favoriteVideoRepairs = this.healSavedFavoriteVideoIdentities();
            endPhase({ candidates: favoriteVideoRepairs });

            endPhase = PlayerStartup.begin('linked song request');
            this.loadLinkedSongIfRequested();
            endPhase();

            // Parsed inside the startup boundary, run after it: the page
            // read, AI request, and searches must not hold readiness.
            endPhase = PlayerStartup.begin('linked page request');
            const linkedPageEntry = this.linkedPageEntryFromLocation();
            endPhase({ requested: linkedPageEntry !== null });
            endInitialization();

            const report = await PlayerStartup.finish();
            const startupMem = /** @type {Performance & { memory?: { usedJSHeapSize: number } }} */ (performance).memory;
            window.Telemetry?.record('player.startup', {
                readyAtMs: report.readyAtMs,
                budgetMs: report.budgetMs,
                withinBudget: report.withinBudget,
                playlistCount: this.playlist.length,
                favoritesCount: Object.keys(this.favorites).length,
                domNodes: document.getElementsByTagName('*').length,
                usedJsHeapMb: startupMem && Number.isFinite(startupMem.usedJSHeapSize)
                    ? Math.round(startupMem.usedJSHeapSize / 104857.6) / 10
                    : null
            });
            const phaseSummary = report.phases
                .filter(phase => phase.name !== 'application initialization')
                .map(phase => `${phase.name} ${phase.durationMs.toFixed(1)}ms`)
                .join('; ');
            const navigation = report.navigation;
            const transferredKb = report.resources
                .reduce((total, resource) => total + resource.transferBytes, 0) / 1024;
            this.addMessage(
                report.withinBudget ? 'claude' : 'error',
                'Startup',
                `Ready in ${report.readyAtMs.toFixed(1)}ms / ${report.budgetMs}ms. `
                + `Server ${navigation.serverResponseMs.toFixed(1)}ms; `
                + `HTML ${navigation.documentDownloadMs.toFixed(1)}ms; `
                + `parse/blocking resources ${navigation.parseAndBlockingResourcesMs.toFixed(1)}ms; `
                + `DOMContentLoaded handlers ${navigation.domContentLoadedHandlersMs.toFixed(1)}ms; `
                + `app/paint ${navigation.appAfterDomContentLoadedMs.toFixed(1)}ms; `
                + `transferred ${transferredKb.toFixed(1)}KB. ${phaseSummary}`
            );
            if (linkedPageEntry) {
                void this.runLinkedPageEntry(linkedPageEntry);
            }
            void this.requestPersistentStorage();
            if (this.syncSettings?.key && this.syncSettings.autoSync) {
                void this.syncLibraryNow({ reason: 'startup', quiet: true });
            }
        } catch (error) {
            this.logError('Initialization error', error);
            throw error;
        }
    }

    setupErrorHandling() {
        // Global error handler
        window.addEventListener('error', (event) => {
            this.logError('JavaScript Error', {
                message: event.message,
                filename: event.filename,
                lineno: event.lineno,
                colno: event.colno,
                error: event.error
            });
        });

        // Unhandled promise rejection handler
        window.addEventListener('unhandledrejection', (event) => {
            this.logError('Unhandled Promise Rejection', {
                reason: event.reason,
                promise: event.promise
            });
        });
    }

    addMessage(type, label, text) {
        const logContent = document.getElementById('logContent');
        if (!logContent) return;

        const timestamp = new Date().toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
        const fullText = String(text);
        const displayText = fullText.length > MAX_LOG_DOM_LINE_CHARS
            ? `${fullText.slice(0, MAX_LOG_DOM_LINE_CHARS)} ... [truncated]`
            : fullText;

        const line = document.createElement('div');
        line.className = `log-line log-${type}`;
        line.textContent = `[${timestamp}] ${label}: ${displayText}`;

        logContent.appendChild(line);
        this.liveLogNodes.push(line);
        while (this.liveLogNodes.length > MAX_LIVE_LOG_DOM_LINES) {
            this.liveLogNodes.shift()?.remove();
        }
        const logContainer = document.getElementById('logContainer');
        if (!document.hidden && logContainer && !logContainer.classList.contains('collapsed')) {
            logContent.scrollTop = logContent.scrollHeight;
        }

        if (window.PlayerHistoryDB) {
            window.PlayerHistoryDB.recordLog({
                type,
                label,
                text: fullText,
                line: `[${timestamp}] ${label}: ${fullText}`
            });
        }
    }

    logUserMessage(text) {
        this.addMessage('user', 'You:', text);
    }

    logClaudeMessage(text) {
        this.addMessage('claude', 'Claude:', text);
    }

    logError(label, error) {
        let errorText = '';
        if (error instanceof Error) {
            errorText = `${error.name}: ${error.message}`;
            if (error.stack) {
                errorText += `\n${error.stack}`;
            }
        } else if (typeof error === 'object') {
            errorText = JSON.stringify(error, null, 2);
        } else {
            errorText = String(error);
        }
        this.addMessage('error', `Error: ${label}`, errorText);
    }

    toggleLogPanel() {
        const container = document.getElementById('logContainer');
        const content = document.getElementById('logContent');
        const toggleBtn = document.getElementById('logToggleBtn');
        const historyBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('loadHistoryLogBtn'));
        const selectBtn = document.getElementById('selectAllLogBtn');
        const copyBtn = document.getElementById('copyAllLogBtn');
        const clearBtn = document.getElementById('clearLogBtn');
        if (!container || !content) return;

        const isCollapsed = container.classList.toggle('collapsed');
        content.style.display = isCollapsed ? 'none' : '';
        if (toggleBtn) toggleBtn.textContent = isCollapsed ? 'Show' : 'Hide';
        if (historyBtn) historyBtn.style.display = isCollapsed ? 'none' : '';
        if (selectBtn) selectBtn.style.display = isCollapsed ? 'none' : '';
        if (copyBtn) copyBtn.style.display = isCollapsed ? 'none' : '';
        if (clearBtn) clearBtn.style.display = isCollapsed ? 'none' : '';
    }

    /**
     * Explicitly replay every retained earlier-session line into the top of
     * the panel once. Merely opening Log leaves it current-session only.
     */
    async loadHistoricalLogs() {
        if (this.historicalLogsLoaded || this.historicalLogsLoading || !window.PlayerHistoryDB) return;
        const logContent = document.getElementById('logContent');
        if (!logContent) return;
        const historyBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('loadHistoryLogBtn'));
        this.historicalLogsLoading = true;
        if (historyBtn) {
            historyBtn.disabled = true;
            historyBtn.textContent = 'Loading Old Logs';
        }

        try {
            const records = await window.PlayerHistoryDB.listStoredLogs();
            // Everything recorded before this page opened belongs to earlier
            // sessions; the current session's lines are already in the DOM.
            const earlier = records.filter(record => record.createdAt < this.sessionStartedAt);
            this.historicalLogsLoaded = true;
            if (historyBtn) {
                historyBtn.textContent = earlier.length > 0
                    ? `Old Logs Loaded (${earlier.length})`
                    : 'No Old Logs';
            }
            if (earlier.length === 0) return;

            const fragment = document.createDocumentFragment();
            for (const record of earlier) {
                const line = document.createElement('div');
                line.className = `log-line log-${record.type || 'claude'} log-history`;
                const day = String(record.createdAt || '').slice(0, 10);
                line.textContent = `[${day}] ${record.line || `${record.label}: ${record.text}`}`;
                fragment.appendChild(line);
            }
            const divider = document.createElement('div');
            divider.className = 'log-line log-history-divider';
            divider.textContent = `--- earlier sessions above (${earlier.length} retained lines) / current session below ---`;
            fragment.appendChild(divider);
            logContent.insertBefore(fragment, logContent.firstChild);
        } catch (error) {
            this.logError('Log History Load Error', error);
            if (historyBtn) {
                historyBtn.disabled = false;
                historyBtn.textContent = 'Load Old Logs';
            }
        } finally {
            this.historicalLogsLoading = false;
        }
    }

    clearLog() {
        const logContent = document.getElementById('logContent');
        if (logContent) {
            logContent.innerHTML = '';
        }
        this.liveLogNodes = [];
    }

    selectAllLog() {
        const logContent = document.getElementById('logContent');
        if (logContent) {
            const range = document.createRange();
            range.selectNodeContents(logContent);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        }
    }

    copyAllLog() {
        const logContent = document.getElementById('logContent');
        if (logContent) {
            const text = logContent.innerText;
            navigator.clipboard.writeText(text).then(() => {
                this.updateStatus('Log copied to clipboard');
            }).catch(err => {
                // Fallback: select and use document.execCommand
                this.selectAllLog();
                document.execCommand('copy');
                this.updateStatus('Log copied to clipboard');
            });
        }
    }

    async testProxy() {
        // Test if the server-side proxy is available
        try {
            const response = await fetch('proxy.php?test=1');
            if (response.ok) {
                const data = await response.json();
                if (data.curl_available === true) {
                    this.addMessage('claude', 'Proxy Test', `Server-side proxy is working: ${data.status}`);
                } else {
                    this.addMessage('error', 'Proxy Test', `Unexpected response from proxy: ${JSON.stringify(data)}`);
                }
            } else {
                this.addMessage('error', 'Proxy Test', `Proxy returned HTTP ${response.status}`);
            }
        } catch (error) {
            this.addMessage('error', 'Proxy Test', `Could not reach proxy: ${error.message}`);
        }
    }

    async loadConfig() {
        this.config = PlayerApiKeys.loadConfig();

        if (this.config.claudeApiKey) {
            const keyPreview = this.config.claudeApiKey.substring(0, 10) + '...';
            this.addMessage('claude', 'Claude API Key', `Loaded (${keyPreview})`);
        }
        if (this.config.openaiApiKey) {
            const keyPreview = this.config.openaiApiKey.substring(0, 10) + '...';
            this.addMessage('claude', 'OpenAI API Key', `Loaded (${keyPreview})`);
        }

        const hasAnyKey = this.config.claudeApiKey || this.config.openaiApiKey;

        if (hasAnyKey) {
            this.updateStatus('Ready');
            this.hideApiKeyOverlay();

            if (!this.config.claudeApiKey && this.config.openaiApiKey) {
                this.settings.aiProvider = 'openai';
            }
        } else {
            this.addMessage(
                'claude',
                'API Keys',
                'Optional - music search, shared songs, playback, and lyrics work without one; add a key for Ask AI and Song Reports'
            );
            this.updateStatus('Ready - keyless search');
            this.hideApiKeyOverlay();
        }

        this.updateAllApiKeyUI();
        this.addMessage('claude', 'YouTube Search', `Using server-side proxy (proxy.php) - no API key needed`);
        this.testProxy();
    }

    showApiKeyOverlay() {
        const overlay = document.getElementById('apiKeyOverlay');
        if (overlay) {
            overlay.style.display = 'flex';
        }
    }

    hideApiKeyOverlay() {
        const overlay = document.getElementById('apiKeyOverlay');
        if (overlay) {
            overlay.style.display = 'none';
        }
    }

    updateAllApiKeyUI() {
        // Update Claude API key UI
        this.updateApiKeyUIForProvider('claude', !!this.config?.claudeApiKey);
        // Update OpenAI API key UI
        this.updateApiKeyUIForProvider('openai', !!this.config?.openaiApiKey);
        // Update provider visibility
        this.updateProviderVisibility();
    }

    updateApiKeyUIForProvider(provider, hasKey) {
        const statusEl = document.getElementById(`${provider}ApiKeyStatus`);
        const inputRow = document.getElementById(`${provider}ApiKeyInputRow`);
        const actionsRow = document.getElementById(`${provider}ApiKeyActions`);

        if (!statusEl || !inputRow || !actionsRow) return;

        if (hasKey) {
            const preview = PlayerApiKeys.preview(provider);
            statusEl.textContent = `Configured: ${preview}`;
            statusEl.className = 'api-key-status configured';
            inputRow.style.display = 'none';
            actionsRow.style.display = 'flex';
        } else {
            statusEl.textContent = 'Not configured';
            statusEl.className = 'api-key-status not-configured';
            inputRow.style.display = 'flex';
            actionsRow.style.display = 'none';
        }
    }

    updateProviderVisibility() {
        const provider = this.settings.aiProvider;

        // Settings panel sections
        const claudeSection = document.getElementById('claudeApiSection');
        const openaiSection = document.getElementById('openaiApiSection');
        const claudeModelSection = document.getElementById('claudeModelSection');
        const openaiModelSection = document.getElementById('openaiModelSection');

        if (claudeSection) claudeSection.style.display = provider === 'claude' ? 'block' : 'none';
        if (openaiSection) openaiSection.style.display = provider === 'openai' ? 'block' : 'none';
        if (claudeModelSection) claudeModelSection.style.display = provider === 'claude' ? 'block' : 'none';
        if (openaiModelSection) openaiModelSection.style.display = provider === 'openai' ? 'block' : 'none';
    }

    saveApiKeyForProvider(provider, apiKey) {
        if (!apiKey || apiKey.length < 10) {
            this.updateStatus('Invalid API key');
            return false;
        }

        PlayerApiKeys.set(provider, apiKey);

        if (provider === 'claude') {
            this.config.claudeApiKey = apiKey;
        } else {
            this.config.openaiApiKey = apiKey;
        }

        const keyPreview = apiKey.substring(0, 10) + '...';
        this.addMessage('claude', `${provider === 'claude' ? 'Claude' : 'OpenAI'} API Key`, `Saved (${keyPreview})`);
        this.updateStatus('Ready');
        this.hideApiKeyOverlay();
        this.hideApiKeyProblem();
        this.updateApiKeyUIForProvider(provider, true);

        // Set this provider as active if it wasn't already
        this.settings.aiProvider = provider;
        this.saveSettings();
        this.updateProviderVisibility();

        // Reflect the active provider in the segmented pill control
        PracticeControls.syncSingleSelect('data-ai-provider', provider);

        return true;
    }

    removeApiKeyForProvider(provider) {
        PlayerApiKeys.remove(provider);

        if (provider === 'claude') {
            delete this.config.claudeApiKey;
        } else {
            delete this.config.openaiApiKey;
        }

        this.addMessage('claude', `${provider === 'claude' ? 'Claude' : 'OpenAI'} API Key`, 'Removed');
        this.updateApiKeyUIForProvider(provider, false);

        // Check if we still have at least one key
        const hasAnyKey = this.config?.claudeApiKey || this.config?.openaiApiKey;
        const providerName = provider === 'claude' ? 'Claude' : 'OpenAI';
        if (!hasAnyKey) {
            this.updateStatus(`Removed ${providerName} API key - search and lyrics still work without a key`);
        } else {
            // Switch to the other provider
            this.settings.aiProvider = provider === 'claude' ? 'openai' : 'claude';
            this.saveSettings();
            this.updateProviderVisibility();
            PracticeControls.syncSingleSelect('data-ai-provider', this.settings.aiProvider);
            this.updateStatus(`Removed ${providerName} API key`);
        }
    }

    async requestPersistentStorage() {
        const statusEl = document.getElementById('storagePersistStatus');
        if (!navigator.storage || typeof navigator.storage.persist !== 'function') {
            if (statusEl) statusEl.textContent = 'Browser storage persistence check unavailable';
            return;
        }
        try {
            const already = typeof navigator.storage.persisted === 'function'
                ? await navigator.storage.persisted()
                : false;
            const persisted = already || await navigator.storage.persist();
            if (statusEl) {
                statusEl.textContent = persisted
                    ? 'Persistent browser storage granted (browser will not auto-evict favorites)'
                    : 'Browser-managed storage (export or enable Sync to back up favorites)';
            }
        } catch (_ignored) {
            if (statusEl) statusEl.textContent = 'Browser-managed storage (export or enable Sync to back up favorites)';
        }
    }

    setupApiKeyUI() {
        // Setup for both Claude and OpenAI providers
        this.setupProviderApiKeyUI('claude');
        this.setupProviderApiKeyUI('openai');

        // AI provider and OpenAI model use the canonical segmented pill control
        // (same as the Claude model picker), not raw selects.
        PracticeControls.syncSingleSelect('data-ai-provider', this.settings.aiProvider);
        PracticeControls.wireSingleSelect('data-ai-provider', String, this.settings.aiProvider, value => {
            this.settings.aiProvider = value;
            this.saveSettings();
            this.updateProviderVisibility();
            this.syncQueryModelPills();
        });

        PracticeControls.syncSingleSelect('data-openai-model', this.settings.openaiModel);
        PracticeControls.wireSingleSelect('data-openai-model', String, this.settings.openaiModel, value => {
            this.settings.openaiModel = value;
            this.saveSettings();
            this.syncQueryModelPills();
        });

        // Overlay save buttons
        const claudeOverlayInput = /** @type {HTMLInputElement | null} */ (document.getElementById('claudeApiKeyOverlayInput'));
        const claudeOverlaySaveBtn = document.getElementById('saveClaudeApiKeyOverlayBtn');
        if (claudeOverlaySaveBtn && claudeOverlayInput) {
            claudeOverlaySaveBtn.addEventListener('click', () => {
                this.saveApiKeyForProvider('claude', claudeOverlayInput.value.trim());
                claudeOverlayInput.value = '';
            });
            claudeOverlayInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    this.saveApiKeyForProvider('claude', claudeOverlayInput.value.trim());
                    claudeOverlayInput.value = '';
                }
            });
        }

        // The overlay opens whenever a request needs a key that is not
        // saved; Close lets the reader decline (the request stays failed).
        const closeOverlayBtn = document.getElementById('closeApiKeyOverlayBtn');
        if (closeOverlayBtn) {
            closeOverlayBtn.addEventListener('click', () => this.hideApiKeyOverlay());
        }

        const openaiOverlayInput = /** @type {HTMLInputElement | null} */ (document.getElementById('openaiApiKeyOverlayInput'));
        const openaiOverlaySaveBtn = document.getElementById('saveOpenaiApiKeyOverlayBtn');
        if (openaiOverlaySaveBtn && openaiOverlayInput) {
            openaiOverlaySaveBtn.addEventListener('click', () => {
                this.saveApiKeyForProvider('openai', openaiOverlayInput.value.trim());
                openaiOverlayInput.value = '';
            });
            openaiOverlayInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    this.saveApiKeyForProvider('openai', openaiOverlayInput.value.trim());
                    openaiOverlayInput.value = '';
                }
            });
        }

        // Initialize visibility
        this.updateProviderVisibility();
    }

    setupProviderApiKeyUI(provider) {
        const prefix = provider === 'claude' ? 'Claude' : 'Openai';

        const saveBtn = document.getElementById(`save${prefix}ApiKeyBtn`);
        const showBtn = document.getElementById(`show${prefix}ApiKeyBtn`);
        const changeBtn = document.getElementById(`change${prefix}ApiKeyBtn`);
        const removeBtn = document.getElementById(`remove${prefix}ApiKeyBtn`);
        const inputEl = /** @type {HTMLInputElement | null} */ (document.getElementById(`${provider}ApiKeyInput`));

        if (saveBtn && inputEl) {
            saveBtn.addEventListener('click', () => {
                this.saveApiKeyForProvider(provider, inputEl.value.trim());
                inputEl.value = '';
            });
            inputEl.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    this.saveApiKeyForProvider(provider, inputEl.value.trim());
                    inputEl.value = '';
                }
            });
        }

        if (showBtn) {
            showBtn.addEventListener('click', () => {
                const storedKey = PlayerApiKeys.get(provider);
                if (showBtn.textContent === 'Show') {
                    const statusEl = document.getElementById(`${provider}ApiKeyStatus`);
                    if (statusEl) statusEl.textContent = storedKey;
                    showBtn.textContent = 'Hide';
                } else {
                    this.updateApiKeyUIForProvider(provider, true);
                    showBtn.textContent = 'Show';
                }
            });
        }

        if (changeBtn) {
            changeBtn.addEventListener('click', () => {
                const inputRow = document.getElementById(`${provider}ApiKeyInputRow`);
                const actionsRow = document.getElementById(`${provider}ApiKeyActions`);
                if (inputRow) inputRow.style.display = 'flex';
                if (actionsRow) actionsRow.style.display = 'none';
            });
        }

        if (removeBtn) {
            let confirmArmed = false;
            /** @type {ReturnType<typeof setTimeout> | null} */
            let confirmTimer = null;
            removeBtn.addEventListener('click', () => {
                if (!confirmArmed) {
                    confirmArmed = true;
                    removeBtn.textContent = 'Confirm remove';
                    if (confirmTimer) clearTimeout(confirmTimer);
                    confirmTimer = setTimeout(() => {
                        confirmArmed = false;
                        removeBtn.textContent = 'Remove';
                    }, 5000);
                    return;
                }
                confirmArmed = false;
                if (confirmTimer) clearTimeout(confirmTimer);
                removeBtn.textContent = 'Remove';
                this.removeApiKeyForProvider(provider);
            });
        }
    }

    setupUI() {
        // Setup API key management UI
        this.setupApiKeyUI();
        this.setupLibrarySyncUI();

        // Settings panel
        const settingsBtn = document.getElementById('settingsBtn');
        const settingsPanel = document.getElementById('settingsPanel');
        const closeSettingsBtn = document.getElementById('closeSettingsBtn');

        settingsBtn.addEventListener('click', () => {
            settingsPanel.style.display = settingsPanel.style.display === 'none' ? 'block' : 'none';
        });

        closeSettingsBtn.addEventListener('click', () => {
            settingsPanel.style.display = 'none';
        });

        // Update UI with saved settings
        const readClaudeEl = /** @type {HTMLInputElement | null} */ (document.getElementById('readClaudeResponse'));

        if (readClaudeEl) readClaudeEl.checked = this.settings.readClaudeResponse;
        PracticeControls.syncSingleSelect('data-claude-model', this.settings.claudeModel);

        // Settings change handlers - use 'input' for immediate response as user adjusts
        if (readClaudeEl) readClaudeEl.addEventListener('input', (e) => {
            const target = /** @type {HTMLInputElement} */ (e.target);
            this.settings.readClaudeResponse = target.checked;
            this.saveSettings();
        });

        const lyricsNowPlayingEl = /** @type {HTMLInputElement | null} */ (document.getElementById('lyricsOnNowPlayingToggle'));
        if (lyricsNowPlayingEl) {
            lyricsNowPlayingEl.checked = this.settings.lyricsOnNowPlaying;
            lyricsNowPlayingEl.addEventListener('input', (e) => {
                const target = /** @type {HTMLInputElement} */ (e.target);
                this.settings.lyricsOnNowPlaying = target.checked;
                this.saveSettings();
                this.updateListeningTextPosition(this.currentPlaybackTime());
            });
        }

        PracticeControls.wireSingleSelect('data-claude-model', String, this.settings.claudeModel, value => {
            this.settings.claudeModel = value;
            this.saveSettings();
            this.syncQueryModelPills();
        });

        // Per-query model chooser: the same persisted provider/model
        // settings, reachable at the request box. Both surfaces stay in
        // sync through syncQueryModelPills / the settings-panel pickers.
        this.syncQueryModelPills();
        PracticeControls.wireSingleSelect('data-query-model', String, this.activeQueryModelValue(), value => {
            const [provider, model] = String(value).split('|');
            this.settings.aiProvider = provider;
            if (provider === 'claude') {
                this.settings.claudeModel = model;
            } else {
                this.settings.openaiModel = model;
            }
            this.saveSettings();
            this.updateProviderVisibility();
            PracticeControls.syncSingleSelect('data-ai-provider', provider);
            PracticeControls.syncSingleSelect('data-claude-model', this.settings.claudeModel);
            PracticeControls.syncSingleSelect('data-openai-model', this.settings.openaiModel);
            this.syncQueryModelPills();
        });

        const apiKeyProblemDismissBtn = document.getElementById('apiKeyProblemDismissBtn');
        if (apiKeyProblemDismissBtn) {
            apiKeyProblemDismissBtn.addEventListener('click', () => this.hideApiKeyProblem());
        }

        const typedCommandInput = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('typedCommandInput'));
        const typedCommandSubmitBtn = document.getElementById('typedCommandSubmitBtn');
        if (typedCommandSubmitBtn) {
            typedCommandSubmitBtn.addEventListener('click', () => {
                this.submitRequest();
            });
        }
        const typedCommandAiSubmitBtn = document.getElementById('typedCommandAiSubmitBtn');
        if (typedCommandAiSubmitBtn) {
            typedCommandAiSubmitBtn.addEventListener('click', () => {
                this.submitRequest({ useAi: true });
            });
        }
        if (typedCommandInput) {
            typedCommandInput.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    this.submitRequest();
                }
            });
        }

        // Log toggle: both button and header label
        const logToggleBtn = document.getElementById('logToggleBtn');
        if (logToggleBtn) {
            logToggleBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.toggleLogPanel();
            });
        }
        const logHeader = document.getElementById('logHeader');
        if (logHeader) {
            logHeader.addEventListener('click', () => {
                this.toggleLogPanel();
            });
        }
        const loadHistoryLogBtn = document.getElementById('loadHistoryLogBtn');
        if (loadHistoryLogBtn) {
            loadHistoryLogBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                void this.loadHistoricalLogs();
            });
        }

        const clearLogBtn = document.getElementById('clearLogBtn');
        if (clearLogBtn) {
            clearLogBtn.addEventListener('click', () => {
                this.clearLog();
            });
        }

        const selectAllLogBtn = document.getElementById('selectAllLogBtn');
        if (selectAllLogBtn) {
            selectAllLogBtn.addEventListener('click', () => {
                this.selectAllLog();
            });
        }

        const copyAllLogBtn = document.getElementById('copyAllLogBtn');
        if (copyAllLogBtn) {
            copyAllLogBtn.addEventListener('click', () => {
                this.copyAllLog();
            });
        }

        // Setup global error handlers
        this.setupErrorHandling();

        // Playlist curation: load favorites, favorites-only view, unload
        // unstarred, clear. Order: shuffle and sorts.
        const loadFavoritesBtn = document.getElementById('loadFavoritesBtn');
        if (loadFavoritesBtn) {
            loadFavoritesBtn.addEventListener('click', () => this.loadFavoritesToPlaylist());
        }

        PracticeControls.wireToggle('playlistFavoritesOnlyToggle', this.settings.playlistFavoritesOnly, checked => {
            this.setPlaylistFavoritesOnly(checked);
        });

        const unloadUnstarredBtn = document.getElementById('unloadUnstarredBtn');
        if (unloadUnstarredBtn) {
            unloadUnstarredBtn.addEventListener('click', () => this.unloadUnstarredSongs());
        }

        const clearPlaylistBtn = document.getElementById('clearPlaylistBtn');
        if (clearPlaylistBtn) {
            clearPlaylistBtn.addEventListener('click', () => {
                this.clearPlaylist();
                this.updateStatus('Playlist cleared');
            });
        }

        const shufflePlaylistBtn = document.getElementById('shufflePlaylistBtn');
        if (shufflePlaylistBtn) {
            shufflePlaylistBtn.addEventListener('click', () => {
                this.shufflePlaylist();
            });
        }

        const sortArtistBtn = document.getElementById('sortPlaylistArtistBtn');
        if (sortArtistBtn) {
            sortArtistBtn.addEventListener('click', () => this.sortPlaylist('artist'));
        }

        const sortYearBtn = document.getElementById('sortPlaylistYearBtn');
        if (sortYearBtn) {
            sortYearBtn.addEventListener('click', () => this.sortPlaylist('year'));
        }

        const sortListenedBtn = document.getElementById('sortPlaylistListenedBtn');
        if (sortListenedBtn) {
            sortListenedBtn.addEventListener('click', () => this.sortPlaylist('listened'));
        }

        // Live playlist view filter: filter as you type, cancel to see all
        const playlistFilterInput = /** @type {HTMLInputElement | null} */ (document.getElementById('playlistFilterInput'));
        if (playlistFilterInput) {
            playlistFilterInput.addEventListener('input', () => {
                this.setPlaylistFilter(playlistFilterInput.value);
            });
        }
        const playlistFilterCancelBtn = document.getElementById('playlistFilterCancelBtn');
        if (playlistFilterCancelBtn) {
            playlistFilterCancelBtn.addEventListener('click', () => {
                this.clearPlaylistFilter();
            });
        }

        // Timed-only view: hide rows that do not yet hold synced lyrics
        PracticeControls.wireToggle('playlistTimedOnlyToggle', this.settings.playlistTimedOnly, checked => {
            this.settings.playlistTimedOnly = checked;
            this.saveSettings();
            this.applyPlaylistFilter();
        });

        // Song notes display toggle: instant, CSS-driven
        PracticeControls.wireToggle('playlistNotesToggle', this.settings.showSongNotes, checked => {
            this.settings.showSongNotes = checked;
            this.saveSettings();
            this.applySongNotesVisibility();
        });
        this.applySongNotesVisibility();
        this.updatePlaylistLabel();

        this.setupSongLibraryUI();
        this.setupMusicHistoryUI();
        this.setupYouTubeListUI();

        document.querySelectorAll('#lyricsWorkspaceTabs [data-lyrics-view]').forEach(el => {
            const btn = /** @type {HTMLElement} */ (el);
            btn.addEventListener('click', () => {
                const view = /** @type {LyricsWorkspaceView} */ (btn.dataset.lyricsView || 'queue');
                this.setWorkspaceView(view);
            });
        });
        if (typeof window.matchMedia === 'function') {
            const wideQuery = window.matchMedia('(min-width: 1000px)');
            const syncWideView = () => {
                if (wideQuery.matches && this.workspaceView === 'lyrics') {
                    this.setWorkspaceView('queue');
                }
            };
            if (typeof wideQuery.addEventListener === 'function') {
                wideQuery.addEventListener('change', syncWideView);
            }
        }
        this.setWorkspaceView(this.workspaceView);

        // The now-playing card: star, shuffle, song nav (prev/play/next), within-song
        // seek (±5/±30 + jump-to-first-lyric), and the current-song button.
        for (const id of ['transportShuffleBtn', 'lyricsTransportShuffle']) {
            const btn = document.getElementById(id);
            if (btn) btn.addEventListener('click', () => this.toggleShufflePlayback());
        }
        this.updateShuffleButtons();
        for (const id of ['nowPlayingStarBtn', 'lyricsOverlayStarBtn']) {
            const btn = document.getElementById(id);
            if (btn) btn.addEventListener('click', () => this.toggleNowPlayingFavorite());
        }
        const transportPrevBtn = document.getElementById('transportPrevBtn');
        if (transportPrevBtn) {
            transportPrevBtn.addEventListener('click', () => this.playPrevious());
        }
        const transportPlayPauseBtn = document.getElementById('transportPlayPauseBtn');
        if (transportPlayPauseBtn) {
            transportPlayPauseBtn.addEventListener('click', () => this.togglePlayPause());
        }
        const transportNextBtn = document.getElementById('transportNextBtn');
        if (transportNextBtn) {
            transportNextBtn.addEventListener('click', () => this.playNext());
        }
        /** @type {Array<[string, number]>} */
        const seekBindings = [
            ['transportBack30Btn', -30],
            ['transportBack5Btn', -5],
            ['transportFwd5Btn', 5],
            ['transportFwd30Btn', 30]
        ];
        for (const [id, seconds] of seekBindings) {
            const btn = document.getElementById(id);
            if (btn) btn.addEventListener('click', () => this.seekBy(seconds));
        }
        const transportFirstLyricBtn = document.getElementById('transportFirstLyricBtn');
        if (transportFirstLyricBtn) {
            transportFirstLyricBtn.addEventListener('click', () => this.seekToFirstLyric());
        }
        for (const id of ['lyricsTooFastBtn', 'lyricsOverlayTooFastBtn']) {
            const btn = document.getElementById(id);
            if (btn) btn.addEventListener('click', () => this.lyricsTooFast());
        }
        for (const id of ['lyricsTooSlowBtn', 'lyricsOverlayTooSlowBtn']) {
            const btn = document.getElementById(id);
            if (btn) btn.addEventListener('click', () => this.lyricsTooSlow());
        }
        const transportBarInfo = document.getElementById('transportBarInfo');
        if (transportBarInfo) {
            transportBarInfo.addEventListener('click', () => this.scrollToCurrentSong());
        }

        const requestSongReportBtn = document.getElementById('requestSongReportBtn');
        if (requestSongReportBtn) {
            requestSongReportBtn.addEventListener('click', () => {
                void this.requestSongReport();
            });
        }
        const shareSongBtn = document.getElementById('shareSongBtn');
        if (shareSongBtn) {
            shareSongBtn.addEventListener('click', () => {
                void this.copyCurrentSongShareLink();
            });
        }
        const songReportTextBtn = document.getElementById('songReportTextBtn');
        if (songReportTextBtn) {
            songReportTextBtn.addEventListener('click', () => this.toggleSongReportText());
        }
        const songDisplayIdentityBtn = document.getElementById('songDisplayIdentityBtn');
        if (songDisplayIdentityBtn) {
            songDisplayIdentityBtn.addEventListener('click', () => this.setSongDisplayMode('identity'));
        }
        const songDisplayReportBtn = document.getElementById('songDisplayReportBtn');
        if (songDisplayReportBtn) {
            songDisplayReportBtn.addEventListener('click', () => {
                void this.activateSongReport();
            });
        }
        const songReportIntervalDownBtn = document.getElementById('songReportIntervalDownBtn');
        if (songReportIntervalDownBtn) {
            songReportIntervalDownBtn.addEventListener('click', () => this.stepSongReportInterval(-1));
        }
        const songReportIntervalUpBtn = document.getElementById('songReportIntervalUpBtn');
        if (songReportIntervalUpBtn) {
            songReportIntervalUpBtn.addEventListener('click', () => this.stepSongReportInterval(1));
        }
        this.updateSongReportControls();
        // The card's rows take their presence from the saved second-line mode
        // before any song shows, so the first Play cannot add a row.
        this.resetTransportBarText(null);

        const lyricsPanelToggleBtn = document.getElementById('lyricsPanelToggleBtn');
        if (lyricsPanelToggleBtn) {
            lyricsPanelToggleBtn.addEventListener('click', () => {
                this.toggleLyricsPanel();
            });
        }

        const lyricsOverlayBtn = document.getElementById('lyricsOverlayBtn');
        if (lyricsOverlayBtn) {
            lyricsOverlayBtn.addEventListener('click', () => {
                this.openLyricsOverlay();
            });
        }

        const lyricsOverlayCloseBtn = document.getElementById('lyricsOverlayCloseBtn');
        if (lyricsOverlayCloseBtn) {
            lyricsOverlayCloseBtn.addEventListener('click', () => {
                this.closeLyricsOverlay();
            });
        }
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && document.body.classList.contains('lyrics-overlay-open')) {
                event.preventDefault();
                this.closeLyricsOverlay();
            }
        });

        const lyricsOverlaySettingsBtn = document.getElementById('lyricsOverlaySettingsBtn');
        if (lyricsOverlaySettingsBtn) {
            lyricsOverlaySettingsBtn.addEventListener('click', () => {
                this.toggleLyricsConfig();
            });
        }

        const lyricsOverlayConfig = document.getElementById('lyricsOverlayConfig');
        if (lyricsOverlayConfig) {
            lyricsOverlayConfig.addEventListener('click', (e) => {
                if (e.target === lyricsOverlayConfig) {
                    this.closeLyricsConfig();
                }
            });
        }

        const lyricsFontDownBtn = document.getElementById('lyricsFontDownBtn');
        if (lyricsFontDownBtn) {
            lyricsFontDownBtn.addEventListener('click', () => {
                this.adjustLyricsFontScale(-0.12);
            });
        }

        const lyricsFontUpBtn = document.getElementById('lyricsFontUpBtn');
        if (lyricsFontUpBtn) {
            lyricsFontUpBtn.addEventListener('click', () => {
                this.adjustLyricsFontScale(0.12);
            });
        }

        // Big Lyrics display options: exclusive choices as segment rows.
        PracticeControls.wireSingleSelect('data-lyrics-width', String, this.lyricsViewSettings.widthMode, value => {
            this.lyricsViewSettings.widthMode = value;
            this.applyLyricsViewSettings();
        });
        PracticeControls.wireSingleSelect('data-lyrics-align', String, this.lyricsViewSettings.align, value => {
            this.lyricsViewSettings.align = value;
            this.applyLyricsViewSettings();
        });
        PracticeControls.wireSingleSelect('data-lyrics-spacing', String, this.lyricsViewSettings.spacing, value => {
            this.lyricsViewSettings.spacing = value;
            this.applyLyricsViewSettings();
        });
        PracticeControls.wireSingleSelect('data-lyrics-backdrop', String, this.lyricsViewSettings.backdrop, value => {
            this.lyricsViewSettings.backdrop = value;
            this.applyLyricsViewSettings();
        });

        /** @type {Array<[string, () => void]>} */
        const transportBindings = [
            ['lyricsTransportPrev', () => this.playPrevious()],
            ['lyricsTransportRestart', () => this.restartCurrentTrack()],
            ['lyricsTransportRewind', () => this.rewind()],
            ['lyricsTransportPause', () => this.togglePlayPause()],
            ['lyricsTransportFwd', () => this.fastForward()],
            ['lyricsTransportNext', () => this.playNext()],
        ];
        for (const [id, handler] of transportBindings) {
            const btn = document.getElementById(id);
            if (btn) btn.addEventListener('click', handler);
        }

        // Progress bar interactions
        this.setupProgressBar();
        this.updateLyricsButtonLabels();
    }

    saveSettings() {
        PlayerStorage.saveSettings(this.settings);
    }

    /**
     * Switch the active workspace view (Playlist, Lyrics & Song on phones, or
     * Library & Tools). On wide screens Playlist and Lyrics stay side-by-side,
     * so requesting Lyrics keeps the split view selected and ensures Lyrics is open.
     * @param {LyricsWorkspaceView} view
     */
    setWorkspaceView(view) {
        const normalized = (view === 'lyrics' || view === 'tools') ? view : 'queue';
        const wide = typeof window.matchMedia === 'function'
            && window.matchMedia('(min-width: 1000px)').matches;
        if (wide && normalized === 'lyrics') {
            this.setLyricsPanelVisible(true);
        }
        const effective = wide && normalized === 'lyrics' ? 'queue' : normalized;
        this.workspaceView = effective;
        const workspace = document.getElementById('lyricsWorkspace');
        if (workspace) {
            workspace.dataset.view = effective;
        }
        document.querySelectorAll('#lyricsWorkspaceTabs [data-lyrics-view]').forEach(el => {
            const btn = /** @type {HTMLElement} */ (el);
            const active = btn.dataset.lyricsView === effective;
            btn.classList.toggle('selected', active);
            btn.setAttribute('aria-selected', String(active));
        });
        if (effective === 'tools') {
            void this.refreshMusicHistoryPanel();
        } else {
            this.releaseMusicHistoryPanel?.();
        }
    }

    /** The provider|model pair the next request will use (query pills). */
    activeQueryModelValue() {
        return this.settings.aiProvider === 'openai'
            ? `openai|${this.settings.openaiModel}`
            : `claude|${this.settings.claudeModel}`;
    }

    /** The exact model id the next request will use, for status/log lines. */
    activeModelLabel() {
        return this.settings.aiProvider === 'openai' ? this.settings.openaiModel : this.settings.claudeModel;
    }

    syncQueryModelPills() {
        const value = this.activeQueryModelValue();
        PracticeControls.syncSingleSelect('data-query-model', value);
        const pill = document.querySelector(`[data-query-model="${value}"]`);
        PracticeControls.setValueText('queryModelSummary', pill ? pill.textContent || value : value);
    }

    /**
     * A key-level provider failure (invalid key, spend/rate limit,
     * billing) must be unmissable: the status line scrolls away and log
     * lines are easy to miss, so this shows a persistent banner naming
     * the provider, the exact error, and where to fix it. When the key
     * is simply missing, the fix is to enter one, so the key entry
     * overlay opens right away instead of only naming the problem.
     * @param {Error & { provider?: string, status?: number, missingKey?: boolean }} error
     */
    showApiKeyProblem(error) {
        const banner = document.getElementById('apiKeyProblemBanner');
        const text = document.getElementById('apiKeyProblemText');
        if (!banner || !text) return;
        const provider = error.provider === 'openai' ? 'OpenAI' : 'Claude';
        const consoleUrl = error.provider === 'openai' ? 'platform.openai.com' : 'console.anthropic.com';
        if (error.missingKey) {
            text.textContent = `No ${provider} API key saved - enter one to run this request (keys come from ${consoleUrl})`;
            banner.style.display = 'flex';
            this.showApiKeyOverlay();
            if (this.settings.readClaudeResponse) {
                this.speakText(`No ${provider} API key is saved. Enter one to continue.`);
            }
            return;
        }
        text.textContent = `${provider} API key problem${error.status ? ` (HTTP ${error.status})` : ''}: ${error.message} - check limits/billing at ${consoleUrl}`;
        banner.style.display = 'flex';
        if (this.settings.readClaudeResponse) {
            this.speakText(`Your ${provider} API key hit a problem: ${error.message}`);
        }
    }

    hideApiKeyProblem() {
        const banner = document.getElementById('apiKeyProblemBanner');
        if (banner) banner.style.display = 'none';
    }

    normalizeLlmSettings() {
        const claudeAliases = {
            'claude-opus-4-5-20251101': 'claude-opus-4-8',
            'claude-opus-4-5': 'claude-opus-4-8',
            'claude-sonnet-4-6': 'claude-sonnet-5',
            'claude-haiku-4-5-20250514': 'claude-haiku-4-5',
            'claude-haiku-4-5-20251001': 'claude-haiku-4-5'
        };
        const openaiAliases = {
            'gpt-4o': 'gpt-5.5',
            'gpt-4o-mini': 'gpt-4.1',
            'gpt-5.2': 'gpt-5.4'
        };
        this.settings.claudeModel = claudeAliases[this.settings.claudeModel] || this.settings.claudeModel || 'claude-fable-5';
        this.settings.openaiModel = openaiAliases[this.settings.openaiModel] || this.settings.openaiModel || 'gpt-5.5';
        // Owner-directed target switch (2026-07-25): existing installs move
        // to Claude Fable 5 exactly once. The persisted marker keeps every
        // later manual provider/model choice untouched.
        if (this.settings.llmMigration !== 'fable-5-target') {
            this.settings.llmMigration = 'fable-5-target';
            this.settings.aiProvider = 'claude';
            this.settings.claudeModel = 'claude-fable-5';
            PlayerStorage.saveSettings(this.settings);
        }
    }

    async submitRequest({ useAi = false } = {}) {
        if (this.isProcessingRequest) {
            return;
        }

        const typedCommandInput = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('typedCommandInput'));
        const textToSubmit = typedCommandInput?.value.trim() || '';
        if (!textToSubmit) {
            this.updateStatus('Type a music request first');
            typedCommandInput?.focus();
            return;
        }

        // No refocus after the search returns: grabbing the text box would
        // pop the keyboard / steal focus mid-listen on the results.
        // A lone channel or playlist link opens the YouTube list card from
        // either button: neither a search nor AI page reading can list it.
        const youtubeListLink = PlayerYouTubeLists.parseLink(textToSubmit);
        if (youtubeListLink) {
            await this.openYouTubeListLink(youtubeListLink);
        } else if (useAi) {
            await this.processMusicSearch(textToSubmit);
        } else {
            await this.processDirectMusicSearch(textToSubmit);
        }
    }

    updateStatus(message) {
        const statusEl = document.getElementById('status');
        if (statusEl) {
            statusEl.textContent = message;
        }
    }

    /**
     * The Request card names what the page is working on: a typed search,
     * an Ask AI request, a YouTube list link, or a linked-page build.
     * @param {string} text
     */
    showRequest(text) {
        const card = /** @type {HTMLElement} */ (document.getElementById('requestCard'));
        /** @type {HTMLElement} */ (document.getElementById('requestText')).textContent = text;
        card.hidden = false;
    }

    hideRequest() {
        /** @type {HTMLElement} */ (document.getElementById('requestCard')).hidden = true;
    }

    async processDirectMusicSearch(text) {
        const query = text.trim();
        if (!query) {
            this.updateStatus('Enter search terms first');
            return;
        }

        this.logUserMessage(query);
        this.showRequest(query);
        this.setWorkspaceView('queue');

        this.isProcessingRequest = true;
        this.updateRequestUI(true);
        this.updateStatus(`Searching YouTube for ${this.truncateForStatus(query)}...`);
        const startedAt = performance.now();

        try {
            const result = await this.searchDirectAndAddToPlaylist(query);
            window.Telemetry?.record('player.search.result', {
                mode: 'direct',
                query,
                addedCount: result.addedCount,
                ms: Math.round(performance.now() - startedAt)
            });
            if (result.addedCount === 0) {
                this.updateStatus(`No YouTube matches for: ${this.truncateForStatus(query)}`);
                return;
            }
            if (!this.isPlaying) {
                this.playPlaylist();
            }
            this.updateStatus(`Playing ${result.addedCount} keyless result${result.addedCount === 1 ? '' : 's'}`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            window.Telemetry?.record('player.search.error', {
                mode: 'direct',
                query,
                ms: Math.round(performance.now() - startedAt),
                error: message
            });
            this.logError('Direct Music Search Error', error);
            this.updateStatus(`YouTube search failed: ${message}`);
        } finally {
            this.isProcessingRequest = false;
            this.updateRequestUI(false);
        }
    }

    /** Ask AI with typed or history text. @param {string} text */
    async processMusicSearch(text) {
        const requestText = text.trim();
        if (!requestText) {
            this.updateStatus('Enter a music request first');
            return;
        }
        await this.runMusicSearch(this.musicSearchRequestFromText(requestText));
    }

    /**
     * Build the playlist a direct link asks for (see parseLinkedPageEntry).
     * The link's parameters leave the address bar once the request has run,
     * so a later reload restores the built playlist instead of spending
     * another AI request. A reload mid-run, or after a missing-key stop,
     * runs the link again.
     * @param {LinkedPageEntry} entry
     */
    async runLinkedPageEntry(entry) {
        if (entry.ok === false) {
            this.updateStatus(entry.error);
            this.addMessage('error', 'Linked page link', entry.error);
            this.clearLinkedPageEntryFromLocation();
            return;
        }
        const outcome = await this.runMusicSearch(entry.request);
        if (outcome === 'missing-key') {
            this.updateStatus('No AI key saved - save one, then reload this link to build its playlist');
            return;
        }
        this.clearLinkedPageEntryFromLocation();
    }

    /**
     * One AI music request end to end: interpret it (reading any linked
     * page), record the lookup, replace the working playlist through keyless
     * YouTube search, and start playback when the browser allows it.
     * @param {MusicSearchRequest} request
     * @returns {Promise<MusicSearchOutcome>}
     */
    async runMusicSearch(request) {
        const requestText = request.requestText;
        this.logUserMessage(requestText);
        this.showRequest(requestText);
        this.setWorkspaceView('queue');

        this.isProcessingRequest = true;
        this.updateRequestUI(true);
        this.updateStatus(`Processing with ${this.activeModelLabel()}...`);
        const startedAt = performance.now();

        try {
            const result = await this.interpretMusicRequest(request);
            this.hideApiKeyProblem();

            if (!result || !result.songList || result.songList.length === 0) {
                window.Telemetry?.record('player.search.result', {
                    mode: 'ai',
                    provider: this.settings.aiProvider,
                    outcome: 'no-songs',
                    requestedCount: 0,
                    addedCount: 0,
                    ms: Math.round(performance.now() - startedAt)
                });
                this.updateStatus('No songs found. Try again.');
                if (this.settings.readClaudeResponse) {
                    this.speakText('No songs found. Try again.');
                }
                return 'no-songs';
            }

            if (result.prompt) {
                this.logClaudeMessage(`Prompt sent:\n${result.prompt}`);
            }

            if (window.PlayerHistoryDB) {
                window.PlayerHistoryDB.recordLookup({
                    requestText,
                    request,
                    provider: this.settings.aiProvider,
                    songCount: result.songList.length,
                    songList: result.songList,
                    promptLength: result.prompt ? result.prompt.length : 0
                });
            }

            this.updateStatus(`Found ${result.songList.length} song(s), searching YouTube...`);
            // A search defines the working playlist; explicit loads
            // (favorites, history) append to it instead.
            const playlistResult = await this.searchAndAddToPlaylist(result.songList, { replaceExisting: true });
            const addedCount = playlistResult?.addedCount || 0;
            const skippedCount = playlistResult?.skippedCount || 0;
            const attemptedTerms = playlistResult?.attemptedTerms || result.songList.map(s => s.searchTerm).filter(Boolean);

            if (addedCount === 0) {
                window.Telemetry?.record('player.search.result', {
                    mode: 'ai',
                    provider: this.settings.aiProvider,
                    outcome: 'no-youtube-matches',
                    requestedCount: result.songList.length,
                    addedCount: 0,
                    skippedCount,
                    ms: Math.round(performance.now() - startedAt)
                });
                const termsText = this.formatSearchTermsForDisplay(attemptedTerms);
                this.updateStatus(`No YouTube matches for: ${termsText}`);
                this.addMessage('claude', 'No YouTube matches', `Attempted search terms:\n${attemptedTerms.join('\n')}`);
                return 'no-youtube-matches';
            }

            const skipText = skippedCount > 0 ? `; ${skippedCount} not added` : '';
            if (this.settings.readClaudeResponse) {
                const songNames = result.songList.map(s => s.searchTerm).slice(0, 3).join(', ');
                const announcement = `Added ${addedCount} song${addedCount > 1 ? 's' : ''}${skipText}: ${songNames}`;
                await this.speakText(announcement);
            }

            // Browsers refuse audible playback until the reader has touched
            // the page. A direct link opened from a shortcut has not, and a
            // refused start would sit silent under a "Playing" status, so the
            // built playlist waits for one tap instead.
            if (!this.isPlaying && !navigator.userActivation.hasBeenActive) {
                window.Telemetry?.record('player.search.result', {
                    mode: 'ai',
                    provider: this.settings.aiProvider,
                    outcome: 'ready',
                    requestedCount: result.songList.length,
                    addedCount,
                    skippedCount,
                    ms: Math.round(performance.now() - startedAt)
                });
                this.updateStatus(`Playlist ready: ${addedCount} song${addedCount === 1 ? '' : 's'}${skipText} - tap Play to start`);
                return 'ready';
            }

            // A song already playing keeps playing (the new songs queue up
            // behind it); otherwise start the new playlist.
            if (!this.isPlaying) {
                this.playPlaylist();
            }
            window.Telemetry?.record('player.search.result', {
                mode: 'ai',
                provider: this.settings.aiProvider,
                outcome: 'playing',
                requestedCount: result.songList.length,
                addedCount,
                skippedCount,
                ms: Math.round(performance.now() - startedAt)
            });
            this.updateStatus(skippedCount > 0
                ? `Playing ${addedCount} song${addedCount > 1 ? 's' : ''}; ${skippedCount} not added`
                : 'Playing');
            return 'playing';
        } catch (error) {
            const message = error && error.message ? error.message : 'Music lookup failed';
            window.Telemetry?.record('player.search.error', {
                mode: 'ai',
                provider: this.settings.aiProvider,
                errorName: error?.name || 'Error',
                missingKey: Boolean(error?.missingKey),
                ms: Math.round(performance.now() - startedAt),
                error: message
            });
            if (error && error.name === 'NoSongsFoundError') {
                const requestSummary = this.truncateForStatus(requestText);
                this.updateStatus(`No songs found for: ${requestSummary}`);
                this.addMessage('claude', 'No songs found', `Request that returned no songs:\n${requestText}`);
                if (window.PlayerHistoryDB) {
                    window.PlayerHistoryDB.recordLookup({
                        requestText,
                        request,
                        provider: this.settings.aiProvider,
                        songCount: 0,
                        songList: [],
                        error: 'NoSongsFoundError'
                    });
                }
                if (this.settings.readClaudeResponse) {
                    this.speakText(`No songs found for: ${requestSummary}`);
                }
                return 'no-songs';
            }
            this.logError('Music Lookup Error', error);
            this.updateStatus(`Music lookup failed: ${message}`);
            if (error && error.name === 'ApiKeyError') {
                this.showApiKeyProblem(error);
            } else if (this.settings.readClaudeResponse) {
                this.speakText(`Music lookup failed: ${message}`);
            }
            return error && error.missingKey === true ? 'missing-key' : 'failed';
        } finally {
            this.isProcessingRequest = false;
            this.updateRequestUI(false);
        }
    }

    truncateForStatus(text, maxLength = 120) {
        const normalized = String(text || '').replace(/\s+/g, ' ').trim();
        if (normalized.length <= maxLength) return normalized;
        return `${normalized.slice(0, maxLength - 1)}…`;
    }

    formatSearchTermsForDisplay(terms) {
        const cleanTerms = (terms || []).map(term => String(term || '').trim()).filter(Boolean);
        if (cleanTerms.length === 0) return '(no search terms)';
        return this.truncateForStatus(cleanTerms.join('; '), 160);
    }

    updateRequestUI(busy) {
        const typedCommandInput = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('typedCommandInput'));
        const typedCommandSubmitBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('typedCommandSubmitBtn'));
        const typedCommandAiSubmitBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('typedCommandAiSubmitBtn'));
        if (typedCommandInput) {
            typedCommandInput.disabled = busy;
        }
        if (typedCommandSubmitBtn) {
            typedCommandSubmitBtn.disabled = busy;
            typedCommandSubmitBtn.textContent = busy ? 'Working...' : 'Search';
        }
        if (typedCommandAiSubmitBtn) {
            typedCommandAiSubmitBtn.disabled = busy;
            typedCommandAiSubmitBtn.textContent = busy ? 'Working...' : 'Ask AI';
        }
    }

    /** @param {string} text */
    speakText(text) {
        return VoiceOutput.speak(text);
    }

    toggleFavorite(videoId, songData = null) {
        const now = Date.now();
        if (this.favorites[videoId]) {
            // Already favorited - remove it and record a tombstone so sync
            // propagates explicit unstars across devices.
            const oldFavorite = this.favorites[videoId];
            delete this.favorites[videoId];
            this.saveFavorites();
            if (this.favoriteTombstones) {
                this.favoriteTombstones[videoId] = now;
                PlayerStorage.saveFavoriteTombstones(this.favoriteTombstones);
            }
            if (window.PlayerHistoryDB) {
                window.PlayerHistoryDB.recordFavorite(oldFavorite, false);
            }
            this.markLibraryDirty?.();
            this.updateSyncUI?.();
            window.Telemetry?.record('player.favorite.toggle', {
                videoId,
                starred: false,
                totalFavorites: Object.keys(this.favorites).length
            });
            return false;
        } else if (songData) {
            // Add to favorites: the Song plus when it was favorited
            const favorite = PlayerSongs.createFavorite(songData);
            if (!favorite) return false;
            favorite.updatedAt = now;
            this.favorites[videoId] = favorite;
            this.saveFavorites();
            if (this.favoriteTombstones && videoId in this.favoriteTombstones) {
                delete this.favoriteTombstones[videoId];
                PlayerStorage.saveFavoriteTombstones(this.favoriteTombstones);
            }
            if (window.PlayerHistoryDB) {
                window.PlayerHistoryDB.recordFavorite(favorite, true);
            }
            this.markLibraryDirty?.();
            this.updateSyncUI?.();
            window.Telemetry?.record('player.favorite.toggle', {
                videoId,
                starred: true,
                totalFavorites: Object.keys(this.favorites).length
            });
            return true;
        }
        return false;
    }

    isFavorite(videoId) {
        return !!this.favorites[videoId];
    }

}

document.addEventListener('DOMContentLoaded', () => {
    const endConstruction = PlayerStartup.begin('controller construction and stored settings');
    const controller = new PlayerController();
    endConstruction({
        favorites: Object.keys(controller.favorites).length
    });
    window.musicController = controller;
    void controller.init();
});
