// @ts-check
//-----------------------------------------------------------------------
// STAGE APP CONTROLLER
// Clean-room UI, playback orchestration, teleprompter, shuffle/queue
// management, Android Chrome background continuation, and Media Session
// integration for stage.html.
//-----------------------------------------------------------------------

(function () {
    'use strict';

    /** @type {StagePrefs} */
    let prefs = StageStore.loadPrefs();

    /** @type {Map<string, StageTrackRecord>} */
    const tracksById = new Map();
    /** @type {string[]} */
    let queueIds = [];
    let currentVideoId = '';

    const playback = {
        isPlaying: false,
        wantsPlay: false,
        userPaused: false,
        currentTimeSec: 0,
        durationSec: 0,
        ytState: -1,
        lastTickWallMs: 0,
        unflushedListenSec: 0,
        newPlayRecordedForId: '',
        /** @type {Set<string>} */
        triedAlternates: new Set()
    };

    const bgState = {
        hidden: typeof document !== 'undefined' ? document.hidden : false,
        bgResumedThisHide: false,
        bgResumeCount: 0
    };

    /** @type {StageShuffleSession} */
    let shuffle = { id: 'shuffleDeck', enabled: false, bag: [], history: [], updatedAt: 0 };

    const queueFilter = {
        text: '',
        favOnly: false,
        timedOnly: false,
        sortBy: /** @type {'manual' | 'most-played' | 'title' | 'artist'} */ ('manual')
    };

    const vaultFilter = {
        text: '',
        filterBy: /** @type {'all' | 'starred' | 'timed' | 'story'} */ ('all'),
        sortBy: /** @type {'most-played' | 'recent' | 'title'} */ ('most-played')
    };

    /** @type {{
     *   mode: 'empty' | 'candidates' | 'ai' | 'yt-playlists' | 'yt-videos' | 'page',
     *   query: string,
     *   candidates: StageSearchCandidate[],
     *   aiCommentary: string,
     *   aiItems: Array<any>,
     *   channel: { id: string, title: string, handle: string } | null,
     *   sections: Array<{ key: string, title: string, playlistId?: string }>,
     *   activeSection: string,
     *   channelPlaylists: StageYouTubeBrowsePlaylist[],
     *   playlists: StageYouTubeBrowsePlaylist[],
     *   playlistMeta: { id: string, title: string, ownerTitle: string, videoCount: number | null } | null,
     *   videos: StageYouTubeBrowseVideo[],
     *   continuation: string | null,
     *   selectedIds: Set<string>,
     *   browseFilter: string,
     *   loadingAll: boolean,
     *   stopRequested: boolean,
     *   backStack: Array<() => Promise<void>>,
     *   pageInfo: { url: string, title: string, commentary: string } | null
     * }} */
    const browse = {
        mode: 'empty',
        query: '',
        candidates: [],
        aiCommentary: '',
        aiItems: [],
        channel: null,
        sections: [],
        activeSection: 'videos',
        channelPlaylists: [],
        playlists: [],
        playlistMeta: null,
        videos: [],
        continuation: null,
        selectedIds: new Set(),
        browseFilter: '',
        loadingAll: false,
        stopRequested: false,
        backStack: [],
        pageInfo: null
    };

    /** @type {YT.Player | null} */
    let ytPlayer = null;
    let ytPlayerReady = false;
    /** @type {{ videoId: string, startSeconds: number } | null} */
    let pendingYtLoad = null;

    let clockTimerId = 0;
    let sessionSaveTimerId = 0;
    let activeLyricsRenderCount = 0;
    let lastRenderKey = '';
    let lastCarKey = '';
    let lastCarTitle = '';
    let lastCarArtist = '';
    let lastCarAlbum = '';
    let isReady = false;
    let fullStoryOpen = false;
    let overlayOpen = false;

    /** @type {string[]} */
    const sessionLogs = [];
    /** @type {string[]} */
    const lyricsQueue = [];
    const lyricsAttempted = new Set();
    let lyricsInFlight = 0;
    /** @type {AbortController | null} */
    let activeAiAbort = null;

    // ---------------- DOM Helpers ----------------

    /** @param {string} id @returns {HTMLElement | null} */
    function $(id) {
        return document.getElementById(id);
    }

    /** @param {string} category @param {string} message @param {Record<string, unknown>} [telemetryData] */
    function logEvent(category, message, telemetryData) {
        const stamp = new Date().toISOString().slice(11, 19);
        const line = `[${stamp}] ${category}: ${message}`;
        sessionLogs.push(line);
        if (sessionLogs.length > 200) sessionLogs.shift();
        const pre = $('sessionLogPre');
        if (pre) pre.textContent = sessionLogs.slice().reverse().join('\n');
        if (typeof Telemetry !== 'undefined' && Telemetry.record) {
            Telemetry.record(`stage.${category.toLowerCase()}`, telemetryData || { message });
        }
    }

    /**
     * @param {string} message
     * @param {'info' | 'error'} [tone]
     * @param {Array<{ label: string, onClick: () => void }>} [actions]
     */
    function showBanner(message, tone = 'info', actions = []) {
        const banner = $('statusBanner');
        const msgEl = $('statusMessage');
        const actEl = $('statusActions');
        if (!banner || !msgEl || !actEl) return;
        banner.dataset.tone = tone;
        msgEl.textContent = message;
        actEl.innerHTML = '';
        actions.forEach(action => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-small btn-outline';
            btn.textContent = action.label;
            btn.addEventListener('click', action.onClick);
            actEl.appendChild(btn);
        });
        banner.hidden = false;
    }

    function hideBanner() {
        const banner = $('statusBanner');
        if (banner) banner.hidden = true;
    }

    // ---------------- Theme, Preferences, and Mobile Navigation ----------------

    function applyTheme(theme) {
        const next = theme === 'night' ? 'night' : 'paper';
        prefs.theme = next;
        document.documentElement.dataset.theme = next;
        document.body.dataset.theme = next;
        const label = next === 'night' ? 'Paper Mode' : 'Night Stage';
        const btn = $('themeToggleBtn');
        if (btn) {
            btn.textContent = label;
            btn.setAttribute('aria-pressed', String(next === 'night'));
        }
        const overlayBtn = $('overlayThemeBtn');
        if (overlayBtn) overlayBtn.textContent = label;
    }

    function applyMonitorVisibility() {
        const wrap = $('ytMonitorWrap');
        const btn = $('toggleVideoBtn');
        if (wrap) {
            wrap.classList.toggle('minimized', !prefs.showVideoMonitor);
        }
        if (btn) {
            btn.setAttribute('aria-pressed', String(prefs.showVideoMonitor));
            btn.textContent = prefs.showVideoMonitor ? 'Video On' : 'Video Off';
        }
    }

    function applyCarLine2Label() {
        const text = prefs.carLine2 === 'report' ? 'Car Line 2: Story Note' : 'Car Line 2: Song Info';
        const btn1 = $('carLine2ToggleBtn');
        const btn2 = $('toolsCarLine2Btn');
        if (btn1) btn1.textContent = text;
        if (btn2) btn2.textContent = text;
    }

    function applyVoiceFeedbackLabel() {
        const btn = $('toolsVoiceFeedbackBtn');
        if (btn) {
            btn.setAttribute('aria-pressed', String(prefs.voiceFeedback));
            btn.textContent = `Read-Aloud Feedback: ${prefs.voiceFeedback ? 'On' : 'Off'}`;
        }
    }

    function applyModelControls() {
        const badge = $('activeModelBadge');
        if (badge) {
            const pLabel = prefs.aiProvider === 'openai' ? 'OpenAI' : (prefs.aiProvider === 'gemini' ? 'Gemini' : 'Claude');
            badge.textContent = `${pLabel}: ${prefs.aiModel}`;
        }
        document.querySelectorAll('#aiProviderPills .chip-btn').forEach(el => {
            const p = /** @type {HTMLElement} */ (el).dataset.provider;
            el.classList.toggle('active', p === prefs.aiProvider);
        });
        const modelRow = $('aiModelPills');
        if (modelRow) {
            const models = StageServices.AI_MODELS[prefs.aiProvider] || [];
            if (!models.includes(prefs.aiModel) && models.length) {
                prefs.aiModel = models[0];
                StageStore.savePrefs({ aiModel: prefs.aiModel });
            }
            modelRow.innerHTML = models.map(m =>
                `<button class="chip-btn${m === prefs.aiModel ? ' active' : ''}" type="button" data-ai-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`
            ).join('');
            modelRow.querySelectorAll('[data-ai-model]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const m = /** @type {HTMLElement} */ (btn).dataset.aiModel || '';
                    if (!m) return;
                    prefs = StageStore.savePrefs({ aiModel: m });
                    applyModelControls();
                });
            });
        }
    }

    /** @param {'stage' | 'queue' | 'vault' | 'browse'} pane */
    function switchWorkspaceView(pane) {
        const stagePane = $('stagePane');
        const deskPane = $('deskPane');
        document.querySelectorAll('#mobileDeskSwitcher .switch-tab').forEach(btn => {
            btn.classList.toggle('active', /** @type {HTMLElement} */ (btn).dataset.mobilePane === pane);
        });
        if (stagePane && deskPane) {
            if (pane === 'stage') {
                stagePane.classList.add('active-mobile');
                deskPane.classList.remove('active-mobile');
            } else {
                stagePane.classList.remove('active-mobile');
                deskPane.classList.add('active-mobile');
            }
        }
        if (pane === 'queue' || pane === 'vault' || pane === 'browse') {
            selectDeskTab(pane);
        }
    }

    /** @param {'queue' | 'vault' | 'browse'} tab */
    function selectDeskTab(tab) {
        document.querySelectorAll('.desk-tab').forEach(btn => {
            btn.classList.toggle('active', /** @type {HTMLElement} */ (btn).dataset.deskTab === tab);
        });
        const queueView = $('queueView');
        const vaultView = $('vaultView');
        const browseView = $('browseView');
        if (queueView) queueView.hidden = tab !== 'queue';
        if (vaultView) vaultView.hidden = tab !== 'vault';
        if (browseView) browseView.hidden = tab !== 'browse';
    }

    // ---------------- Queue, Vault, and Shuffle Helpers ----------------

    /** @returns {StageTrackRecord | null} */
    function currentTrack() {
        return currentVideoId ? (tracksById.get(currentVideoId) || null) : null;
    }

    /** @returns {string[]} */
    function getFilteredQueueIds() {
        const q = queueFilter.text.trim().toLowerCase();
        /** @type {StageTrackRecord[]} */
        const rows = [];
        for (const id of queueIds) {
            const track = tracksById.get(id);
            if (!track) continue;
            if (queueFilter.favOnly && !track.starred) continue;
            if (queueFilter.timedOnly && !(track.lyrics && track.lyrics.kind === 'synced')) continue;
            if (q) {
                const hay = `${track.title} ${track.artist} ${track.album}`.toLowerCase();
                if (!hay.includes(q)) continue;
            }
            rows.push(track);
        }
        if (queueFilter.sortBy === 'most-played') {
            rows.sort((a, b) => (b.listenedSeconds - a.listenedSeconds) || (b.playCount - a.playCount));
        } else if (queueFilter.sortBy === 'title') {
            rows.sort((a, b) => a.title.localeCompare(b.title));
        } else if (queueFilter.sortBy === 'artist') {
            rows.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
        }
        return rows.map(r => r.videoId);
    }

    /** @returns {StageTrackRecord[]} */
    function getFilteredVaultTracks() {
        const q = vaultFilter.text.trim().toLowerCase();
        const list = Array.from(tracksById.values()).filter(track => {
            if (vaultFilter.filterBy === 'starred' && !track.starred) return false;
            if (vaultFilter.filterBy === 'timed' && !(track.lyrics && track.lyrics.kind === 'synced')) return false;
            if (vaultFilter.filterBy === 'story' && !track.report) return false;
            if (q) {
                const hay = `${track.title} ${track.artist} ${track.album} ${track.searchQuery}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
        if (vaultFilter.sortBy === 'most-played') {
            list.sort((a, b) => (b.listenedSeconds - a.listenedSeconds) || (b.playCount - a.playCount) || (b.lastPlayedAt - a.lastPlayedAt));
        } else if (vaultFilter.sortBy === 'recent') {
            list.sort((a, b) => Math.max(b.lastPlayedAt, b.addedAt) - Math.max(a.lastPlayedAt, a.addedAt));
        } else {
            list.sort((a, b) => a.title.localeCompare(b.title));
        }
        return list;
    }

    function scheduleSessionPersist() {
        if (sessionSaveTimerId) window.clearTimeout(sessionSaveTimerId);
        sessionSaveTimerId = window.setTimeout(() => {
            sessionSaveTimerId = 0;
            void flushSessionNow();
        }, 300);
    }

    async function flushSessionNow() {
        if (playback.unflushedListenSec > 0 && currentVideoId) {
            const delta = playback.unflushedListenSec;
            playback.unflushedListenSec = 0;
            const isNewPlay = playback.newPlayRecordedForId !== currentVideoId;
            if (isNewPlay) playback.newPlayRecordedForId = currentVideoId;
            const updated = await StageStore.recordListening(currentVideoId, delta, isNewPlay);
            if (updated) tracksById.set(updated.videoId, updated);
        }
        await StageStore.saveQueueSession({
            items: queueIds,
            currentVideoId,
            currentTimeSec: playback.currentTimeSec
        });
        await StageStore.saveShuffleSession(shuffle);
    }

    /** @param {string[]} pool */
    function buildFisherYatesBag(pool) {
        const copy = [...pool];
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        return copy;
    }

    function pickNextVideoId() {
        const visible = getFilteredQueueIds();
        if (!visible.length) return '';

        if (!shuffle.enabled) {
            const idx = visible.indexOf(currentVideoId);
            if (idx === -1) return visible[0];
            return visible[(idx + 1) % visible.length];
        }

        const visibleSet = new Set(visible);
        shuffle.bag = shuffle.bag.filter(id => visibleSet.has(id) && id !== currentVideoId);
        if (!shuffle.bag.length) {
            const candidates = visible.length > 1 ? visible.filter(id => id !== currentVideoId) : visible;
            shuffle.bag = buildFisherYatesBag(candidates);
        }
        const picked = shuffle.bag.shift() || visible[0];
        if (currentVideoId) {
            shuffle.history.push(currentVideoId);
            if (shuffle.history.length > 100) shuffle.history.shift();
        }
        void StageStore.saveShuffleSession(shuffle);
        return picked;
    }

    function pickPrevVideoId() {
        if (playback.currentTimeSec > 4 && currentVideoId) {
            return currentVideoId;
        }
        if (shuffle.enabled && shuffle.history.length) {
            while (shuffle.history.length) {
                const candidate = shuffle.history.pop() || '';
                if (candidate && tracksById.has(candidate)) {
                    void StageStore.saveShuffleSession(shuffle);
                    return candidate;
                }
            }
        }
        const visible = getFilteredQueueIds();
        if (!visible.length) return '';
        const idx = visible.indexOf(currentVideoId);
        if (idx <= 0) return visible[visible.length - 1];
        return visible[idx - 1];
    }

    function updateShuffleButtons() {
        ['shuffleBtn', 'overlayShuffleBtn'].forEach(id => {
            const btn = $(id);
            if (!btn) return;
            btn.setAttribute('aria-pressed', String(shuffle.enabled));
            btn.textContent = shuffle.enabled ? 'Shuffle On' : 'Shuffle';
        });
    }

    // ---------------- Track Persistence + Queue Mutations ----------------

    /**
     * @param {Array<Partial<StageTrackRecord> & { videoId: string }>} partials
     * @param {{ mode: 'replace' | 'append', preservePlaying?: boolean, autoPlay?: boolean }} opts
     */
    async function commitQueueTracks(partials, opts) {
        const saved = await StageStore.upsertTracks(partials);
        saved.forEach(track => {
            tracksById.set(track.videoId, track);
            enqueueLyricsLookup(track.videoId);
        });
        const newIds = saved.map(t => t.videoId);

        if (opts.mode === 'replace') {
            if (opts.preservePlaying && currentVideoId && (playback.isPlaying || playback.wantsPlay)
                && tracksById.has(currentVideoId) && !newIds.includes(currentVideoId)) {
                queueIds = [currentVideoId, ...newIds];
            } else {
                queueIds = Array.from(new Set(newIds));
            }
        } else {
            const existing = new Set(queueIds);
            for (const id of newIds) {
                if (!existing.has(id)) {
                    existing.add(id);
                    queueIds.push(id);
                }
            }
        }

        renderAllLists();
        scheduleSessionPersist();

        if (opts.autoPlay && queueIds.length) {
            const startId = (opts.preservePlaying && currentVideoId && (playback.isPlaying || playback.wantsPlay))
                ? currentVideoId
                : newIds[0] || queueIds[0];
            if (startId && startId !== currentVideoId) {
                await playTrack(startId);
            } else if (startId && !playback.isPlaying) {
                await playTrack(startId);
            }
        } else if (!currentVideoId && queueIds.length) {
            selectTrackWithoutAutoplay(queueIds[0]);
        }
    }

    /** @param {string} videoId */
    function selectTrackWithoutAutoplay(videoId) {
        const track = tracksById.get(videoId);
        if (!track) return;
        currentVideoId = track.videoId;
        playback.currentTimeSec = 0;
        playback.durationSec = track.durationSec || 0;
        updateTrackMasthead();
        renderAllLists();
        renderLyricsAndMediaSession(true);
        enqueueLyricsLookup(track.videoId);
        scheduleSessionPersist();
    }

    // ---------------- YouTube Player + Playback Loop ----------------

    function ensureYouTubeApiLoaded() {
        if (window.YT && window.YT.Player) {
            initYouTubePlayer();
            return;
        }
        window.onYouTubeIframeAPIReady = () => {
            initYouTubePlayer();
        };
        if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
            const tag = document.createElement('script');
            tag.src = 'https://www.youtube.com/iframe_api';
            tag.async = true;
            document.head.appendChild(tag);
        }
    }

    function initYouTubePlayer() {
        if (ytPlayer || !window.YT || typeof window.YT.Player !== 'function') return;
        const mount = $('ytPlayerMount');
        if (!mount) return;

        ytPlayer = new window.YT.Player('ytPlayerMount', {
            width: '240',
            height: '135',
            playerVars: {
                playsinline: 1,
                enablejsapi: 1,
                rel: 0,
                modestbranding: 1,
                origin: window.location.origin
            },
            events: {
                onReady: () => {
                    ytPlayerReady = true;
                    if (ytPlayer && typeof ytPlayer.setVolume === 'function') {
                        ytPlayer.setVolume(AudioVolume.MEDIA_PERCENT);
                    }
                    if (pendingYtLoad && ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
                        const target = pendingYtLoad;
                        pendingYtLoad = null;
                        ytPlayer.loadVideoById({ videoId: target.videoId, startSeconds: target.startSeconds });
                    }
                },
                onStateChange: event => handleYtStateChange(event.data),
                onError: event => { void handleYtError(Number(event.data)); }
            }
        });
    }

    /** @param {number} state */
    function handleYtStateChange(state) {
        playback.ytState = state;
        // YT.PlayerState: ENDED=0, PLAYING=1, PAUSED=2, BUFFERING=3, CUED=5
        if (state === 1) {
            playback.isPlaying = true;
            playback.wantsPlay = true;
            playback.userPaused = false;
            playback.lastTickWallMs = Date.now();
            if (ytPlayer && typeof ytPlayer.getDuration === 'function') {
                const dur = Number(ytPlayer.getDuration()) || 0;
                if (dur > 0) playback.durationSec = dur;
            }
            if (ytPlayer && typeof ytPlayer.setVolume === 'function') {
                ytPlayer.setVolume(AudioVolume.MEDIA_PERCENT);
            }
            MediaSessionCore.ensurePlayingSession();
            MediaSessionCore.setPlaybackState('playing');
            updatePlayButtons();
            renderLyricsAndMediaSession(true);
            renderAllLists();
            return;
        }

        if (state === 2) {
            playback.isPlaying = false;
            updatePlayButtons();
            if (bgState.hidden && playback.wantsPlay && !playback.userPaused) {
                if (!bgState.bgResumedThisHide && currentVideoId) {
                    bgState.bgResumedThisHide = true;
                    bgState.bgResumeCount++;
                    logEvent('BG_RESUME', `Reloading ${currentVideoId} at ${Math.floor(playback.currentTimeSec)}s after hidden pause`, {
                        videoId: currentVideoId,
                        atSec: Math.floor(playback.currentTimeSec),
                        resumeCount: bgState.bgResumeCount
                    });
                    MediaSessionCore.ensurePlayingSession();
                    if (ytPlayer && ytPlayerReady && typeof ytPlayer.loadVideoById === 'function') {
                        ytPlayer.loadVideoById({
                            videoId: currentVideoId,
                            startSeconds: Math.floor(playback.currentTimeSec)
                        });
                    }
                    return;
                }
            }
            MediaSessionCore.setPlaybackState('paused');
            void flushSessionNow();
            return;
        }

        if (state === 0) {
            playback.isPlaying = false;
            updatePlayButtons();
            void flushSessionNow();
            const nextId = pickNextVideoId();
            if (nextId) {
                void playTrack(nextId);
            } else {
                MediaSessionCore.setPlaybackState('paused');
            }
        }
    }

    /** @param {number} code */
    async function handleYtError(code) {
        const track = currentTrack();
        const failingId = currentVideoId;
        logEvent('YT_ERROR', `YouTube player error ${code} on ${failingId || 'none'}`, { code, videoId: failingId });
        if (!track) {
            showBanner(`Playback error (code ${code})`, 'error');
            return;
        }
        playback.triedAlternates.add(failingId);
        const query = [track.artist, track.title].filter(Boolean).join(' ') || track.searchQuery || track.title;
        try {
            const results = await StageServices.searchYouTube(query);
            const alt = results.find(c => !playback.triedAlternates.has(c.videoId));
            if (alt) {
                const updated = await StageStore.upsertTrack({
                    videoId: alt.videoId,
                    title: track.title || alt.title,
                    artist: track.artist || alt.artist,
                    year: track.year || alt.year,
                    channelTitle: alt.channelTitle,
                    durationSec: alt.durationSec,
                    durationText: alt.durationText,
                    isAlbumTrack: alt.isAlbumTrack,
                    starred: track.starred,
                    starredAt: track.starredAt,
                    lyrics: track.lyrics,
                    report: track.report,
                    sourceKind: 'alternate'
                });
                tracksById.set(updated.videoId, updated);
                queueIds = queueIds.map(id => id === failingId ? updated.videoId : id);
                showBanner(`Unavailable embed (code ${code}) — switched to alternate recording "${updated.title}"`);
                await playTrack(updated.videoId, { keepTried: true });
                return;
            }
        } catch (err) {
            logEvent('ALT_FAIL', err instanceof Error ? err.message : String(err));
        }
        showBanner(`Recording could not be embedded (YouTube code ${code}) and no alternate worked.`, 'error', [
            { label: 'Try Next', onClick: () => { const n = pickNextVideoId(); if (n && n !== failingId) void playTrack(n); } }
        ]);
    }

    /**
     * @param {string} videoId
     * @param {{ startSeconds?: number, keepTried?: boolean }} [options]
     */
    async function playTrack(videoId, options = {}) {
        const track = tracksById.get(videoId) || await StageStore.getTrack(videoId);
        if (!track) return;
        tracksById.set(track.videoId, track);

        if (currentVideoId && currentVideoId !== track.videoId && !options.keepTried) {
            playback.triedAlternates.clear();
        }
        if (currentVideoId && currentVideoId !== track.videoId && playback.unflushedListenSec > 0) {
            const prevId = currentVideoId;
            const prevDelta = playback.unflushedListenSec;
            const prevIsNewPlay = playback.newPlayRecordedForId !== prevId;
            playback.unflushedListenSec = 0;
            void StageStore.recordListening(prevId, prevDelta, prevIsNewPlay).then(updated => {
                if (updated) tracksById.set(updated.videoId, updated);
            });
        }

        currentVideoId = track.videoId;
        playback.wantsPlay = true;
        playback.userPaused = false;
        playback.newPlayRecordedForId = '';
        playback.currentTimeSec = Math.max(0, Number(options.startSeconds) || 0);
        playback.durationSec = track.durationSec || 0;
        playback.lastTickWallMs = Date.now();

        lastCarAlbum = track.album || '';
        MediaSessionCore.setTrackIdentity({
            id: track.videoId,
            title: track.title,
            artist: track.artist || track.channelTitle || 'Voice-Wei Stage',
            album: track.album || '',
            artwork: [{
                src: `https://i.ytimg.com/vi/${track.videoId}/hqdefault.jpg`,
                sizes: '480x360',
                type: 'image/jpeg'
            }]
        });
        MediaSessionCore.ensurePlayingSession();
        MediaSessionCore.setPlaybackState('playing');

        updateTrackMasthead();
        updatePlayButtons();
        renderAllLists();
        renderLyricsAndMediaSession(true);
        enqueueLyricsLookup(track.videoId);
        scheduleSessionPersist();

        if (prefs.voiceFeedback && typeof VoiceOutput !== 'undefined' && VoiceOutput.speak) {
            void VoiceOutput.speak(`${track.title}${track.artist ? ` by ${track.artist}` : ''}`);
        }

        if (ytPlayer && ytPlayerReady && typeof ytPlayer.loadVideoById === 'function') {
            ytPlayer.setVolume(AudioVolume.MEDIA_PERCENT);
            ytPlayer.loadVideoById({ videoId: track.videoId, startSeconds: playback.currentTimeSec });
        } else {
            pendingYtLoad = { videoId: track.videoId, startSeconds: playback.currentTimeSec };
        }
    }

    function togglePlayPause() {
        if (!currentVideoId) {
            const first = queueIds[0];
            if (first) void playTrack(first);
            return;
        }
        if (playback.isPlaying) {
            playback.wantsPlay = false;
            playback.userPaused = true;
            playback.isPlaying = false;
            if (ytPlayer && ytPlayerReady && typeof ytPlayer.pauseVideo === 'function') {
                ytPlayer.pauseVideo();
            }
            MediaSessionCore.setPlaybackState('paused');
            updatePlayButtons();
            void flushSessionNow();
        } else {
            playback.wantsPlay = true;
            playback.userPaused = false;
            MediaSessionCore.ensurePlayingSession();
            if (ytPlayer && ytPlayerReady && typeof ytPlayer.playVideo === 'function') {
                ytPlayer.playVideo();
            } else {
                void playTrack(currentVideoId, { startSeconds: playback.currentTimeSec });
            }
            playback.isPlaying = true;
            MediaSessionCore.setPlaybackState('playing');
            updatePlayButtons();
        }
    }

    /** @param {number} targetSec */
    function seekToSeconds(targetSec) {
        if (!currentVideoId) return;
        const max = playback.durationSec > 0 ? playback.durationSec : 36000;
        const clamped = Math.max(0, Math.min(max, targetSec));
        playback.currentTimeSec = clamped;
        playback.lastTickWallMs = Date.now();
        if (ytPlayer && ytPlayerReady && typeof ytPlayer.seekTo === 'function') {
            ytPlayer.seekTo(clamped, true);
        }
        if (playback.durationSec > 0) {
            MediaSessionCore.setPosition({ duration: playback.durationSec, position: clamped, playbackRate: 1 });
        }
        updateTransportScrubber();
        renderLyricsAndMediaSession(true);
    }

    function jumpToFirstLyric() {
        const track = currentTrack();
        if (!track || !track.lyrics || !track.lyrics.lines.length) return;
        const firstSec = Math.max(0, track.lyrics.lines[0].timeSec - (track.lyrics.offsetSec || 0));
        seekToSeconds(firstSec);
    }

    function startPlaybackLoop() {
        if (clockTimerId) window.clearInterval(clockTimerId);
        clockTimerId = window.setInterval(() => {
            if (!currentVideoId) return;
            const now = Date.now();
            const dt = playback.lastTickWallMs ? (now - playback.lastTickWallMs) / 1000 : 0;
            playback.lastTickWallMs = now;

            if (ytPlayer && ytPlayerReady && typeof ytPlayer.getCurrentTime === 'function' && playback.ytState === 1) {
                const liveTime = Number(ytPlayer.getCurrentTime());
                const liveDur = Number(ytPlayer.getDuration());
                if (Number.isFinite(liveTime) && liveTime >= 0) playback.currentTimeSec = liveTime;
                if (Number.isFinite(liveDur) && liveDur > 0) playback.durationSec = liveDur;
            } else if (playback.isPlaying && dt > 0 && dt <= 5) {
                playback.currentTimeSec = Math.min(
                    playback.durationSec > 0 ? playback.durationSec : 36000,
                    playback.currentTimeSec + dt
                );
            }

            if (playback.isPlaying && dt > 0 && dt <= 5) {
                playback.unflushedListenSec += dt;
                if (playback.unflushedListenSec >= 5) {
                    void flushSessionNow();
                }
            }

            if (playback.durationSec > 0 && playback.isPlaying) {
                MediaSessionCore.setPosition({
                    duration: playback.durationSec,
                    position: playback.currentTimeSec,
                    playbackRate: 1
                });
            }

            if (!bgState.hidden) {
                updateTransportScrubber();
            }
            renderLyricsAndMediaSession(false);
        }, 250);
    }

    // ---------------- Lyrics Prompter, Sheet, Story & Media Session ----------------

    /** @param {string} videoId */
    function enqueueLyricsLookup(videoId) {
        const track = tracksById.get(videoId);
        if (!track || (track.lyrics && track.lyrics.kind === 'synced')) return;
        if (lyricsAttempted.has(videoId) || lyricsQueue.includes(videoId)) return;
        lyricsQueue.push(videoId);
        pumpLyricsQueue();
    }

    function pumpLyricsQueue() {
        while (lyricsInFlight < 2 && lyricsQueue.length > 0) {
            const id = lyricsQueue.shift();
            if (!id) break;
            lyricsAttempted.add(id);
            lyricsInFlight++;
            const track = tracksById.get(id);
            if (!track) {
                lyricsInFlight--;
                continue;
            }
            StageServices.fetchLyrics(track)
                .then(async lyrics => {
                    const updated = await StageStore.saveLyrics(id, lyrics);
                    if (updated) {
                        tracksById.set(updated.videoId, updated);
                        if (updated.videoId === currentVideoId) {
                            renderLyricsAndMediaSession(true);
                        }
                        renderAllLists();
                    }
                })
                .catch(err => {
                    logEvent('LYRICS_ERR', `${track.title}: ${err instanceof Error ? err.message : String(err)}`);
                })
                .finally(() => {
                    lyricsInFlight--;
                    pumpLyricsQueue();
                });
        }
    }

    /** @param {boolean} forceDom */
    function renderLyricsAndMediaSession(forceDom) {
        const track = currentTrack();
        if (!track) {
            MediaSessionCore.clearTrack();
            return;
        }
        const frame = StageServices.computeLyricFrame(track.lyrics, playback.currentTimeSec, track, track.report);
        const carLine2 = prefs.carLine2 === 'report' ? frame.carLine2Story : frame.carLine2Identity;
        const carKey = `${track.videoId}|${frame.carLine1}|${carLine2}`;
        if (carKey !== lastCarKey) {
            lastCarKey = carKey;
            lastCarTitle = frame.carLine1;
            lastCarArtist = carLine2;
            MediaSessionCore.setDisplayLines(frame.carLine1, carLine2);
        }

        // Memory/battery saver on hidden Android tabs: update Media Session only,
        // skip prompter/DOM repaints while document.hidden unless forced on wake.
        if (bgState.hidden && !forceDom) {
            return;
        }

        const renderKey = [
            track.videoId,
            frame.phase,
            frame.activeIndex,
            frame.countdownSec ?? '',
            prefs.lyricsViewMode,
            track.lyrics?.offsetSec ?? 0,
            track.report ? 'r1' : 'r0',
            overlayOpen ? 'ov1' : 'ov0'
        ].join('|');

        if (!forceDom && renderKey === lastRenderKey) return;
        lastRenderKey = renderKey;
        activeLyricsRenderCount++;

        const sourceBadge = $('lyricsSourceBadge');
        if (sourceBadge) {
            if (!track.lyrics || track.lyrics.kind === 'none') sourceBadge.textContent = 'No Lyrics';
            else if (track.lyrics.kind === 'plain') sourceBadge.textContent = 'Plain Text';
            else sourceBadge.textContent = `Timed (${track.lyrics.lines.length})`;
        }

        const offsetBadge = $('offsetBadge');
        if (offsetBadge) {
            const off = track.lyrics ? track.lyrics.offsetSec : 0;
            offsetBadge.textContent = `${off >= 0 ? '+' : ''}${off.toFixed(1)}s`;
        }

        const jumpFirst = /** @type {HTMLButtonElement | null} */ ($('jumpFirstLyricBtn'));
        const ovFirst = /** @type {HTMLButtonElement | null} */ ($('overlayFirstLyricBtn'));
        const hasSynced = Boolean(track.lyrics && track.lyrics.kind === 'synced' && track.lyrics.lines.length);
        if (jumpFirst) jumpFirst.disabled = !hasSynced;
        if (ovFirst) ovFirst.disabled = !hasSynced;

        const prompterView = $('lyricPrompterView');
        const sheetView = $('lyricSheetView');
        if (prompterView && sheetView) {
            prompterView.hidden = prefs.lyricsViewMode !== 'prompter';
            sheetView.hidden = prefs.lyricsViewMode !== 'sheet';
        }

        const cdEl = $('prompterCountdown');
        const prevEl = $('prompterPrev');
        const curEl = $('prompterCurrent');
        const next1El = $('prompterNext1');
        const next2El = $('prompterNext2');

        let curText = frame.currentLine ? frame.currentLine.text : track.title;
        if (frame.phase === 'intro') {
            curText = frame.carLine2Identity || track.title;
        } else if (frame.phase === 'plain') {
            curText = 'Plain-text lyrics available in Full Sheet.';
        } else if (frame.phase === 'none') {
            curText = 'No lyrics found yet for this recording.';
        }

        if (cdEl) {
            if (frame.countdownSec !== null) {
                cdEl.textContent = `Next lyric in ${frame.countdownSec}s`;
                cdEl.hidden = false;
            } else {
                cdEl.hidden = true;
            }
        }
        if (prevEl) prevEl.textContent = frame.prevLine ? frame.prevLine.text : '';
        if (curEl) curEl.textContent = curText;
        if (next1El) next1El.textContent = frame.nextLines[0] ? frame.nextLines[0].text : '';
        if (next2El) next2El.textContent = frame.nextLines[1] ? frame.nextLines[1].text : '';

        if (sheetView && prefs.lyricsViewMode === 'sheet') {
            if (track.lyrics && track.lyrics.kind === 'synced' && track.lyrics.lines.length) {
                sheetView.innerHTML = track.lyrics.lines.map((line, idx) =>
                    `<button class="sheet-line-btn${idx === frame.activeIndex ? ' active' : ''}" type="button" data-seek-line="${idx}">
                        <span class="mono-clock">${StageServices.formatDuration(line.timeSec)}</span>
                        <span>${escapeHtml(line.text)}</span>
                    </button>`
                ).join('');
                sheetView.querySelectorAll('[data-seek-line]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const i = Number(/** @type {HTMLElement} */ (btn).dataset.seekLine);
                        const line = track.lyrics?.lines[i];
                        if (line) seekToSeconds(Math.max(0, line.timeSec - (track.lyrics?.offsetSec || 0)));
                    });
                });
            } else if (track.lyrics && track.lyrics.plainText) {
                sheetView.innerHTML = `<div class="sheet-plain">${escapeHtml(track.lyrics.plainText)}</div>`;
            } else {
                sheetView.innerHTML = '<div class="empty-note">No lyrics available for this song yet.</div>';
            }
        }

        const ticker = $('storyTickerText');
        if (ticker) {
            ticker.textContent = frame.activeAnchorNote
                || (track.report ? track.report.summary : 'Generate a Song Story report for line-anchored facts and car notes.');
        }

        if (overlayOpen) {
            const ovTitle = $('overlaySongTitle');
            const ovSub = $('overlaySongSub');
            const ovCd = $('overlayCountdown');
            const ovPrev = $('overlayPrev');
            const ovCur = $('overlayCurrent');
            const ovNext = $('overlayNext');
            const ovStory = $('overlayStoryBar');
            if (ovTitle) ovTitle.textContent = track.title;
            if (ovSub) ovSub.textContent = frame.carLine2Identity;
            if (ovCd) {
                ovCd.textContent = frame.countdownSec !== null ? `In ${frame.countdownSec}s` : '';
                ovCd.hidden = frame.countdownSec === null;
            }
            if (ovPrev) ovPrev.textContent = frame.prevLine ? frame.prevLine.text : '';
            if (ovCur) ovCur.textContent = curText;
            if (ovNext) ovNext.textContent = frame.nextLines[0] ? frame.nextLines[0].text : '';
            if (ovStory) {
                ovStory.textContent = frame.activeAnchorNote;
                ovStory.hidden = !frame.activeAnchorNote;
            }
        }
    }

    function updateTrackMasthead() {
        const track = currentTrack();
        const heading = $('trackHeading');
        const meta = $('trackMetaLine');
        const srcTag = $('trackSourceTag');
        const deckTitle = $('deckTitle');
        const deckSub = $('deckSubtitle');
        const shareBtn = /** @type {HTMLButtonElement | null} */ ($('shareLinkBtn'));
        const storyBtn = /** @type {HTMLButtonElement | null} */ ($('researchStoryBtn'));
        const refetchBtn = /** @type {HTMLButtonElement | null} */ ($('refetchLyricsBtn'));
        const fullStoryBtn = /** @type {HTMLButtonElement | null} */ ($('toggleFullStoryBtn'));

        if (!track) {
            if (heading) heading.textContent = 'Stage Ready';
            if (meta) meta.textContent = 'Select a track or search above';
            if (srcTag) srcTag.textContent = 'Ready';
            if (deckTitle) deckTitle.textContent = 'Nothing queued';
            if (deckSub) deckSub.textContent = 'Voice-Wei Stage';
            if (shareBtn) shareBtn.disabled = true;
            if (storyBtn) storyBtn.disabled = true;
            if (refetchBtn) refetchBtn.disabled = true;
            if (fullStoryBtn) fullStoryBtn.disabled = true;
            syncStarButtons(false, false);
            updateTransportScrubber();
            return;
        }

        if (heading) heading.textContent = track.title;
        if (meta) {
            meta.textContent = [track.artist || track.channelTitle, track.album, track.year].filter(Boolean).join(' · ')
                || track.videoId;
        }
        if (srcTag) srcTag.textContent = track.isAlbumTrack ? 'Studio Track' : (track.sourceKind || 'Track');
        if (deckTitle) deckTitle.textContent = track.title;
        if (deckSub) deckSub.textContent = [track.artist, track.year].filter(Boolean).join(' · ') || 'Voice-Wei Stage';
        if (shareBtn) shareBtn.disabled = false;
        if (storyBtn) storyBtn.disabled = false;
        if (refetchBtn) refetchBtn.disabled = false;
        if (fullStoryBtn) fullStoryBtn.disabled = !track.report;
        renderFullStorySheet(track);
        syncStarButtons(true, track.starred);
        updateTransportScrubber();
    }

    /** @param {StageTrackRecord} track */
    function renderFullStorySheet(track) {
        const sheet = $('fullStorySheet');
        if (!sheet) return;
        if (!track.report || !fullStoryOpen) {
            sheet.hidden = true;
            return;
        }
        const rep = track.report;
        const anchorsHtml = rep.anchors.map(a =>
            `<li><strong>Line ${a.lineIndex + 1}:</strong> ${escapeHtml(a.note)}</li>`
        ).join('');
        const notesHtml = rep.generalNotes.map(n => `<li>${escapeHtml(n)}</li>`).join('');
        const sourcesHtml = rep.sources.map(s =>
            `<li><a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title)}</a></li>`
        ).join('');
        sheet.innerHTML = [
            `<p><strong>Overview:</strong> ${escapeHtml(rep.summary)}</p>`,
            anchorsHtml ? `<div><strong>Line Notes</strong><ul>${anchorsHtml}</ul></div>` : '',
            notesHtml ? `<div><strong>Gap / General Notes</strong><ul>${notesHtml}</ul></div>` : '',
            sourcesHtml ? `<div><strong>Sources</strong><ul>${sourcesHtml}</ul></div>` : ''
        ].filter(Boolean).join('');
        sheet.hidden = false;
    }

    function syncStarButtons(enabled, starred) {
        ['stageStarBtn', 'deckStarBtn', 'overlayStarBtn'].forEach(id => {
            const btn = /** @type {HTMLButtonElement | null} */ ($(id));
            if (!btn) return;
            btn.disabled = !enabled;
            btn.setAttribute('aria-pressed', String(Boolean(starred)));
            btn.textContent = starred ? '\u2605' : '\u2606';
        });
    }

    function updatePlayButtons() {
        const label = playback.isPlaying ? 'Pause' : 'Play';
        ['playPauseBtn', 'overlayPlayBtn'].forEach(id => {
            const btn = $(id);
            if (btn) btn.textContent = label;
        });
    }

    function updateTransportScrubber() {
        const curEl = $('timeElapsedLabel');
        const totEl = $('timeTotalLabel');
        const fill = $('seekFill');
        const bar = $('seekBar');
        const mark = $('seekFirstLyricMark');

        const cur = Math.max(0, playback.currentTimeSec);
        const dur = Math.max(0, playback.durationSec);
        if (curEl) curEl.textContent = StageServices.formatDuration(cur);
        if (totEl) totEl.textContent = dur > 0 ? StageServices.formatDuration(dur) : '0:00';
        const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
        if (fill) fill.style.width = `${pct.toFixed(2)}%`;
        if (bar) bar.setAttribute('aria-valuenow', String(Math.round(pct)));

        const track = currentTrack();
        const firstLineSec = track?.lyrics?.kind === 'synced' && track.lyrics.lines.length
            ? Math.max(0, track.lyrics.lines[0].timeSec - (track.lyrics.offsetSec || 0))
            : null;
        if (mark) {
            if (firstLineSec !== null && dur > 0 && firstLineSec < dur) {
                mark.style.left = `${((firstLineSec / dur) * 100).toFixed(2)}%`;
                mark.hidden = false;
            } else {
                mark.hidden = true;
            }
        }
    }

    // ---------------- Queue, Vault, and Browse Renderers ----------------

    function renderAllLists() {
        renderQueueList();
        renderVaultList();
        renderBrowseView();
    }

    function renderQueueList() {
        const container = $('queueList');
        const label = $('queueCountLabel');
        if (label) label.textContent = String(queueIds.length);
        if (!container) return;

        const visible = getFilteredQueueIds();
        if (!visible.length) {
            container.innerHTML = `<div class="empty-note">${queueIds.length ? 'No queued tracks match the active filters.' : 'Queue is empty. Search or load from Vault.'}</div>`;
            return;
        }

        container.innerHTML = visible.map((id, idx) => {
            const t = tracksById.get(id);
            if (!t) return '';
            const active = id === currentVideoId;
            const flags = [
                t.lyrics?.kind === 'synced' ? 'Timed' : '',
                t.report ? 'Story' : '',
                t.playCount > 0 ? `${t.playCount}p` : ''
            ].filter(Boolean).join(' · ');
            return `
                <div class="track-row${active ? ' playing' : ''}" role="listitem" data-video-id="${escapeHtml(t.videoId)}">
                    <span class="mono-pill">${idx + 1}</span>
                    <button class="btn btn-tiny btn-star" type="button" data-q-action="star" aria-pressed="${t.starred}" aria-label="Star ${escapeHtml(t.title)}">${t.starred ? '\u2605' : '\u2606'}</button>
                    <button class="row-main" type="button" data-q-action="play">${escapeHtml(t.title)}${t.artist ? ` — ${escapeHtml(t.artist)}` : ''}</button>
                    <span class="row-badges">${escapeHtml(flags)}</span>
                    <span class="mono-clock">${escapeHtml(t.durationText)}</span>
                    <button class="btn btn-tiny btn-outline" type="button" data-q-action="remove" aria-label="Remove ${escapeHtml(t.title)}">&times;</button>
                </div>
            `;
        }).join('');

        container.querySelectorAll('[data-q-action]').forEach(btn => {
            btn.addEventListener('click', async event => {
                const row = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.currentTarget).closest('[data-video-id]'));
                const id = row?.dataset.videoId || '';
                const action = /** @type {HTMLElement} */ (event.currentTarget).dataset.qAction;
                if (!id) return;
                if (action === 'play') await playTrack(id);
                if (action === 'star') await toggleTrackStar(id);
                if (action === 'remove') removeQueueItem(id);
            });
        });
    }

    function renderVaultList() {
        const container = $('vaultList');
        const label = $('vaultCountLabel');
        const list = getFilteredVaultTracks();
        if (label) label.textContent = String(tracksById.size);
        if (!container) return;

        if (!list.length) {
            container.innerHTML = `<div class="empty-note">${tracksById.size ? 'No Vault tracks match this filter.' : 'Vault has no saved tracks yet.'}</div>`;
            return;
        }

        container.innerHTML = list.map(t => {
            const listenedMin = Math.round(t.listenedSeconds);
            const stats = `${t.playCount}p / ${listenedMin}s`;
            return `
                <div class="track-row${t.videoId === currentVideoId ? ' playing' : ''}" role="listitem" data-video-id="${escapeHtml(t.videoId)}">
                    <button class="btn btn-tiny btn-star" type="button" data-v-action="star" aria-pressed="${t.starred}" aria-label="Star ${escapeHtml(t.title)}">${t.starred ? '\u2605' : '\u2606'}</button>
                    <button class="row-main" type="button" data-v-action="play">${escapeHtml(t.title)}${t.artist ? ` — ${escapeHtml(t.artist)}` : ''}</button>
                    <span class="mono-clock">${escapeHtml(stats)}</span>
                    <button class="btn btn-tiny btn-outline" type="button" data-v-action="add">+Queue</button>
                </div>
            `;
        }).join('');

        container.querySelectorAll('[data-v-action]').forEach(btn => {
            btn.addEventListener('click', async event => {
                const row = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.currentTarget).closest('[data-video-id]'));
                const id = row?.dataset.videoId || '';
                const action = /** @type {HTMLElement} */ (event.currentTarget).dataset.vAction;
                const track = tracksById.get(id);
                if (!track) return;
                if (action === 'star') await toggleTrackStar(id);
                if (action === 'add') await commitQueueTracks([track], { mode: 'append', autoPlay: false });
                if (action === 'play') {
                    await commitQueueTracks([track], { mode: 'append', autoPlay: false });
                    await playTrack(id);
                }
            });
        });
    }

    function renderBrowseView() {
        const host = $('browseContent');
        if (!host) return;

        if (browse.mode === 'candidates') {
            if (!browse.candidates.length) {
                host.innerHTML = `<div class="empty-note">No alternate recordings for "${escapeHtml(browse.query)}".</div>`;
                return;
            }
            host.innerHTML = `
                <div class="browse-card">
                    <strong>Search Results for "${escapeHtml(browse.query)}" (${browse.candidates.length})</strong>
                    ${browse.candidates.map(c => `
                        <div class="track-row" data-cand-id="${escapeHtml(c.videoId)}">
                            <span class="badge badge-outline">${c.isAlbumTrack ? 'Studio' : escapeHtml(c.source)}</span>
                            <button class="row-main" type="button" data-cand-play="${escapeHtml(c.videoId)}">${escapeHtml(c.title)}${c.artist ? ` — ${escapeHtml(c.artist)}` : ''}</button>
                            <span class="mono-clock">${escapeHtml(c.durationText)}</span>
                            <button class="btn btn-tiny btn-outline" type="button" data-cand-add="${escapeHtml(c.videoId)}">+Queue</button>
                        </div>
                    `).join('')}
                </div>
            `;
            host.querySelectorAll('[data-cand-play], [data-cand-add]').forEach(btn => {
                btn.addEventListener('click', async event => {
                    const el = /** @type {HTMLElement} */ (event.currentTarget);
                    const id = el.dataset.candPlay || el.dataset.candAdd || '';
                    const cand = browse.candidates.find(c => c.videoId === id);
                    if (!cand) return;
                    const record = {
                        videoId: cand.videoId,
                        title: cand.title,
                        artist: cand.artist,
                        year: cand.year,
                        channelTitle: cand.channelTitle,
                        durationSec: cand.durationSec,
                        durationText: cand.durationText,
                        isAlbumTrack: cand.isAlbumTrack,
                        sourceKind: 'search',
                        searchQuery: browse.query
                    };
                    await commitQueueTracks([record], { mode: 'append', autoPlay: Boolean(el.dataset.candPlay) });
                    if (el.dataset.candPlay) await playTrack(cand.videoId);
                });
            });
            return;
        }

        if (browse.mode === 'ai' || browse.mode === 'page') {
            const heading = browse.mode === 'page'
                ? `Linked Page: ${browse.pageInfo?.title || browse.pageInfo?.url || ''}`
                : `AI Playlist (${browse.aiItems.length})`;
            const note = browse.mode === 'page' ? browse.pageInfo?.commentary : browse.aiCommentary;
            host.innerHTML = `
                <div class="browse-card">
                    <strong>${escapeHtml(heading)}</strong>
                    ${note ? `<p>${escapeHtml(note)}</p>` : ''}
                </div>
            `;
            return;
        }

        if (browse.mode === 'yt-playlists' || browse.mode === 'yt-videos') {
            renderYouTubeBrowseCard(host);
            return;
        }

        host.innerHTML = '<div class="empty-note">Paste a YouTube channel or playlist link, search a song to pick alternate videos, or Ask AI to populate this panel.</div>';
    }

    /** @param {HTMLElement} host */
    function renderYouTubeBrowseCard(host) {
        const ownerName = browse.channel?.title || browse.playlistMeta?.ownerTitle || '';
        const filterText = browse.browseFilter.trim().toLowerCase();
        const isPlaylistsSection = browse.mode === 'yt-playlists';

        if (isPlaylistsSection) {
            const shown = browse.playlists.filter(pl => !filterText || pl.title.toLowerCase().includes(filterText));
            host.innerHTML = `
                <div class="browse-card">
                    <div class="chip-row">
                        <strong>${escapeHtml(browse.channel?.title || 'Channel')}</strong>
                        ${browse.sections.map(s => `<button class="chip-btn${s.key === browse.activeSection ? ' active' : ''}" type="button" data-yt-sec="${escapeHtml(s.key)}">${escapeHtml(s.title)}</button>`).join('')}
                    </div>
                    <input id="ytBrowseFilterInput" class="desk-search" type="search" value="${escapeHtml(browse.browseFilter)}" placeholder="Filter playlists...">
                    <div class="track-list">
                        ${shown.map(pl => `
                            <div class="track-row">
                                <button class="row-main" type="button" data-open-pl="${escapeHtml(pl.playlistId)}">${escapeHtml(pl.title)}</button>
                                <span class="mono-clock">${pl.videoCount !== null ? `${pl.videoCount} tracks` : ''}</span>
                            </div>
                        `).join('') || '<div class="empty-note">No playlists found in this tab.</div>'}
                    </div>
                </div>
            `;
        } else {
            const shown = browse.videos.filter(v => !filterText || `${v.title} ${v.channelTitle}`.toLowerCase().includes(filterText));
            const totalKnown = browse.playlistMeta?.videoCount !== null && browse.playlistMeta?.videoCount !== undefined
                ? ` / ${browse.playlistMeta.videoCount} total`
                : '';
            const countSummary = `Showing ${shown.length} of ${browse.videos.length} loaded${totalKnown}`;

            host.innerHTML = `
                <div class="browse-card">
                    <div class="chip-row">
                        ${browse.backStack.length ? '<button id="ytBackBtn" class="btn btn-tiny btn-outline" type="button">&larr; Back</button>' : ''}
                        <strong>${escapeHtml(browse.playlistMeta?.title || browse.channel?.title || 'YouTube List')}</strong>
                        <span>${escapeHtml(countSummary)}</span>
                    </div>
                    ${browse.sections.length ? `
                        <div class="chip-row">
                            ${browse.sections.map(s => `<button class="chip-btn${s.key === browse.activeSection ? ' active' : ''}" type="button" data-yt-sec="${escapeHtml(s.key)}">${escapeHtml(s.title)}</button>`).join('')}
                        </div>
                    ` : ''}
                    <input id="ytBrowseFilterInput" class="desk-search" type="search" value="${escapeHtml(browse.browseFilter)}" placeholder="Filter loaded videos...">
                    <div class="chip-row">
                        <button id="ytSelectShownBtn" class="btn btn-tiny btn-outline" type="button">Select Shown</button>
                        <button id="ytClearSelBtn" class="btn btn-tiny btn-outline" type="button">Clear Sel</button>
                        <button id="ytPlayPickedBtn" class="btn btn-tiny btn-primary" type="button">Play (${browse.selectedIds.size || shown.length})</button>
                        <button id="ytAddPickedBtn" class="btn btn-tiny btn-outline" type="button">Add (${browse.selectedIds.size || shown.length})</button>
                        ${browse.continuation ? `
                            <button id="ytLoadMoreBtn" class="btn btn-tiny btn-outline" type="button">Load +100</button>
                            <button id="ytLoadAllBtn" class="btn btn-tiny btn-cobalt" type="button">${browse.loadingAll ? 'Stop' : 'Load All'}</button>
                        ` : ''}
                    </div>
                    <div class="track-list">
                        ${shown.map(v => {
                            const uploaderNote = v.channelTitle && v.channelTitle !== ownerName ? v.channelTitle : '';
                            const tail = [uploaderNote, v.published, v.durationText].filter(Boolean).join(' · ');
                            return `
                                <div class="track-row" data-yt-vid="${escapeHtml(v.videoId)}">
                                    <input type="checkbox" ${browse.selectedIds.has(v.videoId) ? 'checked' : ''} data-yt-pick="${escapeHtml(v.videoId)}" aria-label="Select ${escapeHtml(v.title)}">
                                    <span class="row-main">${escapeHtml(v.title)}</span>
                                    <span class="mono-clock">${escapeHtml(tail)}</span>
                                    <button class="btn btn-tiny btn-star" type="button" data-yt-star="${escapeHtml(v.videoId)}">${tracksById.get(v.videoId)?.starred ? '\u2605' : '\u2606'}</button>
                                </div>
                            `;
                        }).join('') || '<div class="empty-note">No matching videos.</div>'}
                    </div>
                </div>
            `;
        }

        const filterInput = /** @type {HTMLInputElement | null} */ ($('ytBrowseFilterInput'));
        if (filterInput) {
            filterInput.addEventListener('input', () => {
                browse.browseFilter = filterInput.value;
                renderBrowseView();
            });
        }
        host.querySelectorAll('[data-yt-sec]').forEach(btn => {
            btn.addEventListener('click', () => {
                const secKey = /** @type {HTMLElement} */ (btn).dataset.ytSec || '';
                void switchChannelSection(secKey);
            });
        });
        host.querySelectorAll('[data-open-pl]').forEach(btn => {
            btn.addEventListener('click', () => {
                const plId = /** @type {HTMLElement} */ (btn).dataset.openPl || '';
                if (!plId) return;
                const prevSection = browse.activeSection;
                browse.backStack.push(async () => {
                    await switchChannelSection(prevSection);
                });
                void openYouTubePlaylist(plId, true);
            });
        });
        const backBtn = $('ytBackBtn');
        if (backBtn) {
            backBtn.addEventListener('click', async () => {
                const fn = browse.backStack.pop();
                if (fn) await fn();
            });
        }
        host.querySelectorAll('[data-yt-pick]').forEach(cb => {
            cb.addEventListener('change', () => {
                const box = /** @type {HTMLInputElement} */ (cb);
                const id = box.dataset.ytPick || '';
                if (box.checked) browse.selectedIds.add(id);
                else browse.selectedIds.delete(id);
                renderBrowseView();
            });
        });
        host.querySelectorAll('[data-yt-star]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = /** @type {HTMLElement} */ (btn).dataset.ytStar || '';
                const v = browse.videos.find(item => item.videoId === id);
                if (!v) return;
                const parsed = StageServices.parseTrackTitle(v.title, v.channelTitle);
                await StageStore.upsertTrack({
                    videoId: v.videoId,
                    title: parsed.title,
                    artist: parsed.artist,
                    year: parsed.year,
                    channelTitle: v.channelTitle,
                    durationSec: v.duration,
                    durationText: v.durationText,
                    sourceKind: 'youtube-list'
                });
                await toggleTrackStar(id);
                renderBrowseView();
            });
        });
        const selShownBtn = $('ytSelectShownBtn');
        if (selShownBtn) {
            selShownBtn.addEventListener('click', () => {
                const shown = browse.videos.filter(v => !filterText || `${v.title} ${v.channelTitle}`.toLowerCase().includes(filterText));
                shown.forEach(v => browse.selectedIds.add(v.videoId));
                renderBrowseView();
            });
        }
        const clearSelBtn = $('ytClearSelBtn');
        if (clearSelBtn) {
            clearSelBtn.addEventListener('click', () => {
                browse.selectedIds.clear();
                renderBrowseView();
            });
        }
        const playPickedBtn = $('ytPlayPickedBtn');
        if (playPickedBtn) {
            playPickedBtn.addEventListener('click', () => { void applyBrowseSelection('replace'); });
        }
        const addPickedBtn = $('ytAddPickedBtn');
        if (addPickedBtn) {
            addPickedBtn.addEventListener('click', () => { void applyBrowseSelection('append'); });
        }
        const loadMoreBtn = $('ytLoadMoreBtn');
        if (loadMoreBtn) {
            loadMoreBtn.addEventListener('click', () => { void loadMoreYouTubeItems(); });
        }
        const loadAllBtn = $('ytLoadAllBtn');
        if (loadAllBtn) {
            loadAllBtn.addEventListener('click', () => {
                if (browse.loadingAll) {
                    browse.stopRequested = true;
                } else {
                    void loadAllYouTubeItems();
                }
            });
        }
    }

    /** @param {'replace' | 'append'} mode */
    async function applyBrowseSelection(mode) {
        const filterText = browse.browseFilter.trim().toLowerCase();
        const shown = browse.videos.filter(v => !filterText || `${v.title} ${v.channelTitle}`.toLowerCase().includes(filterText));
        const chosen = browse.selectedIds.size
            ? shown.filter(v => browse.selectedIds.has(v.videoId))
            : shown;
        if (!chosen.length) return;
        const partials = chosen.map(v => {
            const parsed = StageServices.parseTrackTitle(v.title, v.channelTitle);
            return {
                videoId: v.videoId,
                title: parsed.title,
                artist: parsed.artist,
                year: parsed.year,
                channelTitle: v.channelTitle,
                durationSec: v.duration,
                durationText: v.durationText,
                sourceKind: 'youtube-list'
            };
        });
        await commitQueueTracks(partials, {
            mode,
            preservePlaying: mode === 'replace',
            autoPlay: mode === 'replace' && !(playback.isPlaying || playback.wantsPlay)
        });
        showBanner(mode === 'replace'
            ? `Loaded ${partials.length} tracks into Queue`
            : `Appended ${partials.length} tracks to Queue`);
    }

    // ---------------- Actions: Omni Input, AI, Channel Explorer, Curate ----------------

    async function handleOmniSubmit() {
        const input = /** @type {HTMLInputElement | null} */ ($('omniInput'));
        const text = (input?.value || '').trim();
        if (!text) return;

        const kind = StageServices.classifyInput(text);
        if (kind.kind === 'yt-channel') {
            await openYouTubeChannel(kind.channelUrl || text, kind.channelTab || 'videos');
            return;
        }
        if (kind.kind === 'yt-playlist' && kind.playlistId) {
            browse.backStack = [];
            browse.sections = [];
            browse.channel = null;
            await openYouTubePlaylist(kind.playlistId, false);
            return;
        }
        if (kind.kind === 'yt-video' && kind.videoId) {
            await commitQueueTracks([{ videoId: kind.videoId, title: kind.videoId, sourceKind: 'direct-url' }], {
                mode: 'append',
                autoPlay: false
            });
            await playTrack(kind.videoId);
            return;
        }
        if (kind.kind === 'url') {
            await handleLinkedPageUrl(kind.text, false);
            return;
        }
        if (kind.kind === 'yt-personal') {
            showBanner('Personal Mix / Watch Later / Liked lists belong to one YouTube account; searching directly instead.');
        }

        await runDirectSearch(text);
    }

    /** @param {string} query */
    async function runDirectSearch(query) {
        try {
            showBanner(`Searching YouTube for "${query}"...`);
            const candidates = await StageServices.searchYouTube(query);
            if (!candidates.length) {
                showBanner(`No YouTube results for "${query}"`, 'error');
                return;
            }
            browse.mode = 'candidates';
            browse.query = query;
            browse.candidates = candidates;
            const top = candidates[0];
            await commitQueueTracks([{
                videoId: top.videoId,
                title: top.title,
                artist: top.artist,
                year: top.year,
                channelTitle: top.channelTitle,
                durationSec: top.durationSec,
                durationText: top.durationText,
                isAlbumTrack: top.isAlbumTrack,
                sourceKind: 'search',
                searchQuery: query
            }], { mode: 'append', autoPlay: false });
            renderBrowseView();
            hideBanner();
            await playTrack(top.videoId);
            logEvent('SEARCH', `Played top result "${top.title}" for "${query}"`, { query, count: candidates.length });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            logEvent('SEARCH_ERR', msg);
            showBanner(`Search failed: ${msg}`, 'error', [
                { label: 'Retry', onClick: () => { void runDirectSearch(query); } }
            ]);
        }
    }

    async function handleAskAi() {
        const input = /** @type {HTMLInputElement | null} */ ($('omniInput'));
        const prompt = (input?.value || '').trim();
        if (!prompt) {
            showBanner('Enter a prompt or theme first to Ask AI.');
            return;
        }
        const key = ApiKeysStore.get(prefs.aiProvider);
        if (!key) {
            showBanner(`No ${prefs.aiProvider} API key saved yet.`, 'error', [
                { label: 'Open Tools', onClick: () => toggleToolsDrawer(true) }
            ]);
            return;
        }
        if (activeAiAbort) activeAiAbort.abort();
        activeAiAbort = new AbortController();
        try {
            showBanner(`Asking ${prefs.aiProvider} (${prefs.aiModel})...`);
            const res = await StageServices.askAiPlaylist({
                prompt,
                provider: prefs.aiProvider,
                model: prefs.aiModel,
                apiKey: key,
                signal: activeAiAbort.signal
            });
            browse.mode = 'ai';
            browse.aiCommentary = res.commentary;
            browse.aiItems = res.songs;

            /** @type {Array<Partial<StageTrackRecord> & { videoId: string }>} */
            const resolved = [];
            for (const s of res.songs) {
                const cands = await StageServices.searchYouTube(s.searchQuery || `${s.artist} ${s.title}`);
                if (cands[0]) {
                    resolved.push({
                        videoId: cands[0].videoId,
                        title: s.title || cands[0].title,
                        artist: s.artist || cands[0].artist,
                        year: s.year || cands[0].year,
                        album: s.album,
                        channelTitle: cands[0].channelTitle,
                        durationSec: cands[0].durationSec,
                        durationText: cands[0].durationText,
                        isAlbumTrack: cands[0].isAlbumTrack,
                        comment: s.reason,
                        sourceKind: 'ai',
                        searchQuery: s.searchQuery
                    });
                }
            }
            if (!resolved.length) {
                showBanner('AI recommended songs, but none resolved on YouTube.', 'error');
                return;
            }
            await commitQueueTracks(resolved, {
                mode: 'replace',
                preservePlaying: playback.isPlaying || playback.wantsPlay,
                autoPlay: !(playback.isPlaying || playback.wantsPlay)
            });
            selectDeskTab('queue');
            showBanner(`AI built a ${resolved.length}-song queue`);
            logEvent('AI_PLAYLIST', `Built ${resolved.length} songs via ${prefs.aiProvider}`, { provider: prefs.aiProvider, count: resolved.length });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            logEvent('AI_ERR', msg);
            showBanner(`Ask AI failed: ${msg}`, 'error', [
                { label: 'Open Tools', onClick: () => toggleToolsDrawer(true) }
            ]);
        }
    }

    /** @param {string} channelUrl @param {string} tab */
    async function openYouTubeChannel(channelUrl, tab) {
        try {
            showBanner('Loading YouTube channel...');
            const data = await StageServices.fetchYouTubeChannel({ url: channelUrl });
            browse.mode = 'yt-playlists';
            browse.channel = data.channel;
            browse.sections = data.sections || [];
            browse.channelPlaylists = data.playlists || [];
            browse.playlists = data.playlists || [];
            browse.videos = [];
            browse.selectedIds.clear();
            browse.browseFilter = '';
            browse.backStack = [];
            const wanted = browse.sections.find(s => s.key === tab) ? tab : (browse.sections[0]?.key || 'videos');
            await switchChannelSection(wanted);
            selectDeskTab('browse');
            switchWorkspaceView('browse');
            hideBanner();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            showBanner(`YouTube channel error: ${msg}`, 'error');
        }
    }

    /** @param {string} secKey */
    async function switchChannelSection(secKey) {
        browse.activeSection = secKey;
        browse.selectedIds.clear();
        browse.browseFilter = '';
        if (secKey === 'releases' && browse.channel) {
            const rel = await StageServices.fetchYouTubeReleases(browse.channel.id);
            browse.playlists = rel.playlists || [];
            browse.continuation = rel.continuation || null;
            browse.mode = 'yt-playlists';
            renderBrowseView();
            return;
        }
        const section = browse.sections.find(s => s.key === secKey);
        if (section?.playlistId) {
            await openYouTubePlaylist(section.playlistId, true);
        } else {
            browse.playlists = browse.channelPlaylists;
            browse.mode = 'yt-playlists';
            renderBrowseView();
        }
    }

    /** @param {string} playlistId @param {boolean} keepChannel */
    async function openYouTubePlaylist(playlistId, keepChannel) {
        try {
            showBanner('Loading YouTube playlist...');
            const data = await StageServices.fetchYouTubePlaylist(playlistId);
            if (!keepChannel) {
                browse.channel = null;
                browse.sections = [];
            }
            browse.mode = 'yt-videos';
            browse.playlistMeta = {
                id: playlistId,
                title: data.playlist?.title || 'Playlist',
                ownerTitle: data.playlist?.ownerTitle || '',
                videoCount: data.playlist?.videoCount ?? null
            };
            browse.videos = (data.videos || []).map(v => ({
                ...v,
                durationText: StageServices.formatDuration(v.duration)
            }));
            browse.continuation = data.continuation || null;
            browse.selectedIds.clear();
            selectDeskTab('browse');
            switchWorkspaceView('browse');
            renderBrowseView();
            hideBanner();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            showBanner(`Playlist error: ${msg}`, 'error');
        }
    }

    async function loadMoreYouTubeItems() {
        if (!browse.continuation) return;
        const data = await StageServices.fetchYouTubeMore(browse.continuation);
        const existing = new Set(browse.videos.map(v => v.videoId));
        for (const v of data.videos || []) {
            if (!existing.has(v.videoId)) {
                existing.add(v.videoId);
                browse.videos.push({ ...v, durationText: StageServices.formatDuration(v.duration) });
            }
        }
        browse.continuation = data.continuation || null;
        renderBrowseView();
    }

    async function loadAllYouTubeItems() {
        browse.loadingAll = true;
        browse.stopRequested = false;
        const startCount = browse.videos.length;
        renderBrowseView();
        try {
            while (browse.continuation && !browse.stopRequested && (browse.videos.length - startCount) < 1000) {
                await loadMoreYouTubeItems();
            }
        } catch (err) {
            showBanner(`Load stopped: ${err instanceof Error ? err.message : String(err)}`, 'error');
        } finally {
            browse.loadingAll = false;
            renderBrowseView();
        }
    }

    /** @param {string} url @param {boolean} onlyUrl */
    async function handleLinkedPageUrl(url, onlyUrl) {
        try {
            showBanner(`Reading linked page ${url}...`);
            const pageData = await StageServices.readWebPage(url);
            const directIds = Array.from(new Set(
                pageData.links.map(l => StageServices.extractVideoId(l.url)).filter(Boolean)
            ));

            if (onlyUrl || !ApiKeysStore.get(prefs.aiProvider)) {
                if (!directIds.length) {
                    showBanner('No YouTube video links found on that page; add an AI key to extract song names from text.', 'error');
                    return;
                }
                const partials = directIds.map(id => ({ videoId: id, title: id, sourceKind: 'linked-page' }));
                await commitQueueTracks(partials, { mode: 'replace', preservePlaying: false, autoPlay: true });
                return;
            }

            const key = ApiKeysStore.get(prefs.aiProvider);
            const extracted = await StageServices.extractSongsFromPage({
                pageData,
                provider: prefs.aiProvider,
                model: prefs.aiModel,
                apiKey: key
            });
            browse.mode = 'page';
            browse.pageInfo = { url: pageData.url, title: pageData.title, commentary: extracted.commentary };
            /** @type {Array<Partial<StageTrackRecord> & { videoId: string }>} */
            const resolved = [];
            for (const s of extracted.songs) {
                if (s.videoId) {
                    resolved.push({ videoId: s.videoId, title: s.title || s.videoId, artist: s.artist, year: s.year, sourceKind: 'linked-page' });
                } else {
                    const cands = await StageServices.searchYouTube(s.searchQuery || `${s.artist} ${s.title}`);
                    if (cands[0]) {
                        resolved.push({
                            videoId: cands[0].videoId,
                            title: s.title || cands[0].title,
                            artist: s.artist || cands[0].artist,
                            year: s.year || cands[0].year,
                            durationSec: cands[0].durationSec,
                            durationText: cands[0].durationText,
                            isAlbumTrack: cands[0].isAlbumTrack,
                            sourceKind: 'linked-page'
                        });
                    }
                }
            }
            if (!resolved.length) {
                showBanner('No songs found on linked page.', 'error');
                return;
            }
            await commitQueueTracks(resolved, { mode: 'replace', preservePlaying: false, autoPlay: true });
            renderBrowseView();
            showBanner(`Loaded ${resolved.length} songs from linked page`);
        } catch (err) {
            showBanner(`Page import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
        }
    }

    async function handleResearchStory() {
        const track = currentTrack();
        if (!track) return;
        const key = ApiKeysStore.get(prefs.aiProvider);
        if (!key) {
            showBanner(`Add an API key in Tools to research Song Stories.`, 'error', [
                { label: 'Open Tools', onClick: () => toggleToolsDrawer(true) }
            ]);
            return;
        }
        try {
            showBanner(`Researching story for "${track.title}"...`);
            const report = await StageServices.researchSongStory({
                track,
                provider: prefs.aiProvider,
                model: prefs.aiModel,
                apiKey: key
            });
            const updated = await StageStore.saveReport(track.videoId, report);
            if (updated) tracksById.set(updated.videoId, updated);
            fullStoryOpen = true;
            updateTrackMasthead();
            renderLyricsAndMediaSession(true);
            renderAllLists();
            hideBanner();
            logEvent('STORY_OK', `Generated Song Story for ${track.title}`, { videoId: track.videoId, anchors: report.anchors.length });
        } catch (err) {
            showBanner(`Song Story failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
        }
    }

    /** @param {string} videoId */
    async function toggleTrackStar(videoId) {
        const existing = tracksById.get(videoId);
        if (!existing) return;
        const updated = await StageStore.setStarred(videoId, !existing.starred);
        if (updated) {
            tracksById.set(updated.videoId, updated);
            if (updated.videoId === currentVideoId) syncStarButtons(true, updated.starred);
            renderAllLists();
            logEvent('STAR', `${updated.starred ? 'Starred' : 'Unstarred'} ${updated.title}`, { videoId: updated.videoId, starred: updated.starred });
        }
    }

    /** @param {string} videoId */
    function removeQueueItem(videoId) {
        queueIds = queueIds.filter(id => id !== videoId);
        renderQueueList();
        scheduleSessionPersist();
    }

    function toggleToolsDrawer(open) {
        const drawer = $('toolsDrawer');
        if (!drawer) return;
        drawer.hidden = !open;
        if (open) {
            const c = /** @type {HTMLInputElement | null} */ ($('claudeKeyInput'));
            const o = /** @type {HTMLInputElement | null} */ ($('openaiKeyInput'));
            const g = /** @type {HTMLInputElement | null} */ ($('geminiKeyInput'));
            if (c) c.value = ApiKeysStore.get('claude');
            if (o) o.value = ApiKeysStore.get('openai');
            if (g) g.value = ApiKeysStore.get('gemini');
        }
    }

    // ---------------- Event Binding & Hardware Media Keys ----------------

    function bindUi() {
        const omniForm = $('omniForm');
        if (omniForm) {
            omniForm.addEventListener('submit', event => {
                event.preventDefault();
                void handleOmniSubmit();
            });
        }
        $('omniAskAiBtn')?.addEventListener('click', () => { void handleAskAi(); });
        $('statusDismissBtn')?.addEventListener('click', hideBanner);

        const toggleTheme = () => {
            const next = prefs.theme === 'night' ? 'paper' : 'night';
            prefs = StageStore.savePrefs({ theme: next });
            applyTheme(next);
        };
        $('themeToggleBtn')?.addEventListener('click', toggleTheme);
        $('overlayThemeBtn')?.addEventListener('click', toggleTheme);

        $('stageOverlayBtn')?.addEventListener('click', () => {
            overlayOpen = true;
            const ov = $('stageOverlay');
            if (ov) ov.hidden = false;
            renderLyricsAndMediaSession(true);
        });
        $('overlayCloseBtn')?.addEventListener('click', () => {
            overlayOpen = false;
            const ov = $('stageOverlay');
            if (ov) ov.hidden = true;
        });

        $('toolsOpenBtn')?.addEventListener('click', () => toggleToolsDrawer(true));
        $('settingsBtn')?.addEventListener('click', () => toggleToolsDrawer(true));
        $('toolsCloseBtn')?.addEventListener('click', () => toggleToolsDrawer(false));

        $('stageStarBtn')?.addEventListener('click', () => { if (currentVideoId) void toggleTrackStar(currentVideoId); });
        $('deckStarBtn')?.addEventListener('click', () => { if (currentVideoId) void toggleTrackStar(currentVideoId); });
        $('overlayStarBtn')?.addEventListener('click', () => { if (currentVideoId) void toggleTrackStar(currentVideoId); });

        $('shareLinkBtn')?.addEventListener('click', async () => {
            const track = currentTrack();
            if (!track) return;
            const payload = {
                v: 1,
                id: track.videoId,
                n: track.title,
                a: track.artist,
                y: track.year,
                b: track.album,
                d: track.durationSec
            };
            const url = new URL(location.href);
            url.search = '';
            url.searchParams.set('song', JSON.stringify(payload));
            try {
                await navigator.clipboard.writeText(url.href);
                showBanner('Copied share link for this recording.');
            } catch (_err) {
                showBanner(`Share link: ${url.href}`);
            }
        });

        $('toggleVideoBtn')?.addEventListener('click', () => {
            prefs = StageStore.savePrefs({ showVideoMonitor: !prefs.showVideoMonitor });
            applyMonitorVisibility();
        });
        $('researchStoryBtn')?.addEventListener('click', () => { void handleResearchStory(); });
        $('toggleFullStoryBtn')?.addEventListener('click', () => {
            fullStoryOpen = !fullStoryOpen;
            const track = currentTrack();
            if (track) renderFullStorySheet(track);
        });

        const toggleCarLine2 = () => {
            prefs = StageStore.savePrefs({ carLine2: prefs.carLine2 === 'report' ? 'identity' : 'report' });
            applyCarLine2Label();
            renderLyricsAndMediaSession(true);
        };
        $('carLine2ToggleBtn')?.addEventListener('click', toggleCarLine2);
        $('toolsCarLine2Btn')?.addEventListener('click', toggleCarLine2);

        $('toolsVoiceFeedbackBtn')?.addEventListener('click', () => {
            prefs = StageStore.savePrefs({ voiceFeedback: !prefs.voiceFeedback });
            applyVoiceFeedbackLabel();
        });

        $('modePrompterBtn')?.addEventListener('click', () => {
            prefs = StageStore.savePrefs({ lyricsViewMode: 'prompter' });
            $('modePrompterBtn')?.classList.add('active');
            $('modeSheetBtn')?.classList.remove('active');
            renderLyricsAndMediaSession(true);
        });
        $('modeSheetBtn')?.addEventListener('click', () => {
            prefs = StageStore.savePrefs({ lyricsViewMode: 'sheet' });
            $('modeSheetBtn')?.classList.add('active');
            $('modePrompterBtn')?.classList.remove('active');
            renderLyricsAndMediaSession(true);
        });

        document.querySelectorAll('[data-offset-delta]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const track = currentTrack();
                if (!track) return;
                const delta = Number(/** @type {HTMLElement} */ (btn).dataset.offsetDelta) || 0;
                const currentOff = track.lyrics ? track.lyrics.offsetSec : 0;
                const updated = await StageStore.saveOffset(track.videoId, currentOff + delta);
                if (updated) {
                    tracksById.set(updated.videoId, updated);
                    renderLyricsAndMediaSession(true);
                }
            });
        });
        $('offsetResetBtn')?.addEventListener('click', async () => {
            const track = currentTrack();
            if (!track) return;
            const updated = await StageStore.saveOffset(track.videoId, 0);
            if (updated) {
                tracksById.set(updated.videoId, updated);
                renderLyricsAndMediaSession(true);
            }
        });
        $('refetchLyricsBtn')?.addEventListener('click', async () => {
            const track = currentTrack();
            if (!track) return;
            lyricsAttempted.delete(track.videoId);
            const lyrics = await StageServices.fetchLyrics(track);
            const updated = await StageStore.saveLyrics(track.videoId, lyrics);
            if (updated) {
                tracksById.set(updated.videoId, updated);
                renderLyricsAndMediaSession(true);
                renderAllLists();
            }
        });

        // Mobile & Desk tabs
        document.querySelectorAll('#mobileDeskSwitcher .switch-tab').forEach(btn => {
            btn.addEventListener('click', () => {
                const p = /** @type {'stage' | 'queue' | 'vault' | 'browse'} */ (/** @type {HTMLElement} */ (btn).dataset.mobilePane || 'stage');
                switchWorkspaceView(p);
            });
        });
        document.querySelectorAll('.desk-tab').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = /** @type {'queue' | 'vault' | 'browse'} */ (/** @type {HTMLElement} */ (btn).dataset.deskTab || 'queue');
                selectDeskTab(t);
            });
        });

        // Transport
        $('playPauseBtn')?.addEventListener('click', togglePlayPause);
        $('overlayPlayBtn')?.addEventListener('click', togglePlayPause);
        $('nextBtn')?.addEventListener('click', () => { const n = pickNextVideoId(); if (n) void playTrack(n); });
        $('overlayNextBtn')?.addEventListener('click', () => { const n = pickNextVideoId(); if (n) void playTrack(n); });
        $('prevBtn')?.addEventListener('click', () => { const p = pickPrevVideoId(); if (p) void playTrack(p); });
        $('overlayPrevBtn')?.addEventListener('click', () => { const p = pickPrevVideoId(); if (p) void playTrack(p); });
        $('jumpFirstLyricBtn')?.addEventListener('click', jumpToFirstLyric);
        $('overlayFirstLyricBtn')?.addEventListener('click', jumpToFirstLyric);

        const onToggleShuffle = () => {
            shuffle.enabled = !shuffle.enabled;
            shuffle.bag = [];
            updateShuffleButtons();
            void StageStore.saveShuffleSession(shuffle);
        };
        $('shuffleBtn')?.addEventListener('click', onToggleShuffle);
        $('overlayShuffleBtn')?.addEventListener('click', onToggleShuffle);

        document.querySelectorAll('[data-seek-delta]').forEach(btn => {
            btn.addEventListener('click', () => {
                const d = Number(/** @type {HTMLElement} */ (btn).dataset.seekDelta) || 0;
                seekToSeconds(playback.currentTimeSec + d);
            });
        });

        $('seekBar')?.addEventListener('click', event => {
            const bar = /** @type {HTMLElement} */ (event.currentTarget);
            const rect = bar.getBoundingClientRect();
            const frac = rect.width > 0 ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0;
            if (playback.durationSec > 0) seekToSeconds(playback.durationSec * frac);
        });

        // Queue filters & sort
        const qFilter = /** @type {HTMLInputElement | null} */ ($('queueFilterInput'));
        qFilter?.addEventListener('input', () => {
            queueFilter.text = qFilter.value;
            renderQueueList();
        });
        $('queueFavFilterBtn')?.addEventListener('click', event => {
            queueFilter.favOnly = !queueFilter.favOnly;
            /** @type {HTMLElement} */ (event.currentTarget).setAttribute('aria-pressed', String(queueFilter.favOnly));
            renderQueueList();
        });
        $('queueTimedFilterBtn')?.addEventListener('click', event => {
            queueFilter.timedOnly = !queueFilter.timedOnly;
            /** @type {HTMLElement} */ (event.currentTarget).setAttribute('aria-pressed', String(queueFilter.timedOnly));
            renderQueueList();
        });
        document.querySelectorAll('[data-queue-sort]').forEach(btn => {
            btn.addEventListener('click', event => {
                const target = /** @type {HTMLElement} */ (event.currentTarget);
                queueFilter.sortBy = /** @type {any} */ (target.dataset.queueSort || 'manual');
                document.querySelectorAll('[data-queue-sort]').forEach(b => b.classList.toggle('active', b === target));
                renderQueueList();
            });
        });

        $('randomizeQueueBtn')?.addEventListener('click', () => {
            if (queueIds.length <= 1) return;
            const playing = currentVideoId && queueIds.includes(currentVideoId) ? currentVideoId : '';
            const rest = playing ? queueIds.filter(id => id !== playing) : [...queueIds];
            const shuffled = buildFisherYatesBag(rest);
            queueIds = playing ? [playing, ...shuffled] : shuffled;
            queueFilter.sortBy = 'manual';
            document.querySelectorAll('[data-queue-sort]').forEach(b => b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.queueSort === 'manual'));
            renderQueueList();
            scheduleSessionPersist();
        });

        $('dropUnstarredBtn')?.addEventListener('click', () => {
            queueIds = queueIds.filter(id => id === currentVideoId || Boolean(tracksById.get(id)?.starred));
            renderQueueList();
            scheduleSessionPersist();
        });
        $('clearQueueBtn')?.addEventListener('click', () => {
            queueIds = [];
            renderQueueList();
            scheduleSessionPersist();
        });

        // Vault filters & actions
        const vFilter = /** @type {HTMLInputElement | null} */ ($('vaultFilterInput'));
        vFilter?.addEventListener('input', () => {
            vaultFilter.text = vFilter.value;
            renderVaultList();
        });
        document.querySelectorAll('[data-vault-filter]').forEach(btn => {
            btn.addEventListener('click', event => {
                const target = /** @type {HTMLElement} */ (event.currentTarget);
                vaultFilter.filterBy = /** @type {any} */ (target.dataset.vaultFilter || 'all');
                document.querySelectorAll('[data-vault-filter]').forEach(b => b.classList.toggle('active', b === target));
                renderVaultList();
            });
        });
        document.querySelectorAll('[data-vault-sort]').forEach(btn => {
            btn.addEventListener('click', event => {
                const target = /** @type {HTMLElement} */ (event.currentTarget);
                vaultFilter.sortBy = /** @type {any} */ (target.dataset.vaultSort || 'most-played');
                document.querySelectorAll('[data-vault-sort]').forEach(b => b.classList.toggle('active', b === target));
                renderVaultList();
            });
        });
        $('vaultPlayFilteredBtn')?.addEventListener('click', async () => {
            const list = getFilteredVaultTracks();
            if (!list.length) return;
            await commitQueueTracks(list, { mode: 'replace', preservePlaying: false, autoPlay: true });
        });
        $('vaultAddFilteredBtn')?.addEventListener('click', async () => {
            const list = getFilteredVaultTracks();
            if (!list.length) return;
            await commitQueueTracks(list, { mode: 'append', autoPlay: false });
        });
        $('vaultLoadFavsBtn')?.addEventListener('click', async () => {
            const favs = Array.from(tracksById.values()).filter(t => t.starred);
            if (!favs.length) { showBanner('No starred tracks in Vault yet.'); return; }
            await commitQueueTracks(favs, { mode: 'replace', preservePlaying: true, autoPlay: !currentVideoId });
        });

        // Tools drawer: providers, keys, export, import, sync
        document.querySelectorAll('#aiProviderPills [data-provider]').forEach(btn => {
            btn.addEventListener('click', event => {
                const p = /** @type {'claude' | 'openai' | 'gemini'} */ (/** @type {HTMLElement} */ (event.currentTarget).dataset.provider || 'claude');
                const models = StageServices.AI_MODELS[p] || [];
                prefs = StageStore.savePrefs({ aiProvider: p, aiModel: models[0] || '' });
                applyModelControls();
            });
        });

        $('saveApiKeysBtn')?.addEventListener('click', () => {
            const c = /** @type {HTMLInputElement | null} */ ($('claudeKeyInput'))?.value || '';
            const o = /** @type {HTMLInputElement | null} */ ($('openaiKeyInput'))?.value || '';
            const g = /** @type {HTMLInputElement | null} */ ($('geminiKeyInput'))?.value || '';
            if (c.trim()) ApiKeysStore.set('claude', c);
            else ApiKeysStore.remove('claude');
            if (o.trim()) ApiKeysStore.set('openai', o);
            else ApiKeysStore.remove('openai');
            if (g.trim()) ApiKeysStore.set('gemini', g);
            else ApiKeysStore.remove('gemini');
            showBanner('Saved API keys locally.');
        });

        const downloadSnapshot = async (/** @type {'favorites' | 'all'} */ scope) => {
            const json = await StageStore.exportLibraryJson(scope);
            const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = scope === 'all' ? 'voice-wei-stage-full.json' : 'voice-wei-stage-favorites.json';
            a.click();
            URL.revokeObjectURL(url);
        };
        $('exportFavsBtn')?.addEventListener('click', () => { void downloadSnapshot('favorites'); });
        $('exportAllBtn')?.addEventListener('click', () => { void downloadSnapshot('all'); });

        const runClassicImport = async () => {
            const res = await StageStore.importFromClassicLyrics();
            (await StageStore.getAllTracks()).forEach(t => tracksById.set(t.videoId, t));
            renderAllLists();
            showBanner(`Imported from Classic Lyrics: ${res.added} added, ${res.starred} starred.`);
        };
        $('importClassicBtn')?.addEventListener('click', () => { void runClassicImport(); });
        $('vaultImportClassicBtn')?.addEventListener('click', () => { void runClassicImport(); });

        $('importPayloadBtn')?.addEventListener('click', async () => {
            const ta = /** @type {HTMLTextAreaElement | null} */ ($('importPayloadInput'));
            const text = (ta?.value || '').trim();
            if (!text) return;
            try {
                const res = await StageStore.importLibraryPayload(text);
                (await StageStore.getAllTracks()).forEach(t => tracksById.set(t.videoId, t));
                renderAllLists();
                showBanner(`Imported ${res.added} tracks (${res.starred} starred, ${res.invalid} skipped).`);
            } catch (err) {
                showBanner(`Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
            }
        });
        $('importFileBtn')?.addEventListener('click', () => $('importFileInput')?.click());
        $('importFileInput')?.addEventListener('change', async event => {
            const input = /** @type {HTMLInputElement} */ (event.currentTarget);
            const file = input.files?.[0];
            if (!file) return;
            const text = await file.text();
            input.value = '';
            try {
                const res = await StageStore.importLibraryPayload(text);
                (await StageStore.getAllTracks()).forEach(t => tracksById.set(t.videoId, t));
                renderAllLists();
                showBanner(`Imported ${file.name}: ${res.added} added, ${res.starred} starred.`);
            } catch (err) {
                showBanner(`File import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
            }
        });

        $('syncStatusBtn')?.addEventListener('click', async () => {
            const key = /** @type {HTMLInputElement | null} */ ($('syncKeyInput'))?.value || '';
            const statusEl = $('syncStatusText');
            try {
                const st = await StageStore.syncStatus(key);
                if (statusEl) statusEl.textContent = st.hasBlob ? `Remote library: ${st.bytes} bytes (ETag ${st.etag.slice(0, 8)})` : 'Server ready, no library uploaded yet.';
            } catch (err) {
                if (statusEl) statusEl.textContent = err instanceof Error ? err.message : String(err);
            }
        });
        $('syncPullBtn')?.addEventListener('click', async () => {
            const key = /** @type {HTMLInputElement | null} */ ($('syncKeyInput'))?.value || '';
            const statusEl = $('syncStatusText');
            try {
                const res = await StageStore.syncPullMerge(key);
                (await StageStore.getAllTracks()).forEach(t => tracksById.set(t.videoId, t));
                renderAllLists();
                if (statusEl) statusEl.textContent = `Merged ${res.mergedTracks} remote tracks (${res.starred} starred).`;
            } catch (err) {
                if (statusEl) statusEl.textContent = err instanceof Error ? err.message : String(err);
            }
        });
        $('syncPushBtn')?.addEventListener('click', async () => {
            const key = /** @type {HTMLInputElement | null} */ ($('syncKeyInput'))?.value || '';
            const statusEl = $('syncStatusText');
            try {
                const res = await StageStore.syncPush(key);
                if (statusEl) statusEl.textContent = `Uploaded ${res.bytes} bytes encrypted (ETag ${res.etag.slice(0, 8)}).`;
            } catch (err) {
                if (statusEl) statusEl.textContent = err instanceof Error ? err.message : String(err);
            }
        });

        $('clearLogBtn')?.addEventListener('click', () => {
            sessionLogs.length = 0;
            const pre = $('sessionLogPre');
            if (pre) pre.textContent = '';
        });

        // Visibility tracking for Android Chrome background continuation
        document.addEventListener('visibilitychange', () => onVisibilityChanged(document.hidden));

        // Hardware Media Session keys
        MediaSessionCore.setActionHandlers([
            ['play', () => { if (!playback.isPlaying) togglePlayPause(); }],
            ['pause', () => { if (playback.isPlaying) togglePlayPause(); }],
            ['previoustrack', () => { const p = pickPrevVideoId(); if (p) void playTrack(p); }],
            ['nexttrack', () => { const n = pickNextVideoId(); if (n) void playTrack(n); }],
            ['seekbackward', details => seekToSeconds(playback.currentTimeSec - (details?.seekOffset || 10))],
            ['seekforward', details => seekToSeconds(playback.currentTimeSec + (details?.seekOffset || 10))],
            ['seekto', details => { if (typeof details?.seekTime === 'number') seekToSeconds(details.seekTime); }]
        ]);
    }

    /** @param {boolean} hidden */
    function onVisibilityChanged(hidden) {
        bgState.hidden = hidden;
        if (!hidden) {
            bgState.bgResumedThisHide = false;
            renderLyricsAndMediaSession(true);
            updateTransportScrubber();
        } else if (playback.wantsPlay && !playback.userPaused) {
            MediaSessionCore.ensurePlayingSession();
            void flushSessionNow();
        }
    }

    // ---------------- URL Params & Boot ----------------

    async function handleInitialQueryParams() {
        const params = new URLSearchParams(location.search);
        const songParam = params.get('song');
        if (songParam) {
            try {
                if (songParam.trim().startsWith('{')) {
                    const parsed = JSON.parse(songParam);
                    const id = StageServices.extractVideoId(parsed.id || parsed.videoId);
                    if (id) {
                        await commitQueueTracks([{
                            videoId: id,
                            title: String(parsed.n || parsed.name || id),
                            artist: String(parsed.a || parsed.artist || ''),
                            year: String(parsed.y || parsed.year || ''),
                            album: String(parsed.b || parsed.album || ''),
                            durationSec: Number(parsed.d || parsed.durationSeconds) || 0,
                            sourceKind: 'share'
                        }], { mode: 'append', autoPlay: false });
                        selectTrackWithoutAutoplay(id);
                    }
                } else {
                    const id = StageServices.extractVideoId(songParam);
                    if (id) {
                        await commitQueueTracks([{ videoId: id, title: id, sourceKind: 'share' }], { mode: 'append', autoPlay: false });
                        selectTrackWithoutAutoplay(id);
                    }
                }
            } catch (err) {
                logEvent('SHARE_ERR', err instanceof Error ? err.message : String(err));
            }
        }
        const urlParam = params.get('url');
        if (urlParam) {
            const onlyUrl = params.get('onlyURL') === 'true';
            void handleLinkedPageUrl(urlParam, onlyUrl);
        }
    }

    async function boot() {
        applyTheme(prefs.theme);
        applyMonitorVisibility();
        applyCarLine2Label();
        applyVoiceFeedbackLabel();
        applyModelControls();

        if (prefs.lyricsViewMode === 'sheet') {
            $('modeSheetBtn')?.classList.add('active');
            $('modePrompterBtn')?.classList.remove('active');
        }

        bindUi();
        ensureYouTubeApiLoaded();

        try {
            await StageStore.openDb();
            void StageStore.ensurePersistentStorage();
            const allTracks = await StageStore.getAllTracks();
            allTracks.forEach(t => tracksById.set(t.videoId, t));
            const session = await StageStore.loadQueueSession();
            queueIds = session.items.filter(id => tracksById.has(id));
            currentVideoId = session.currentVideoId && tracksById.has(session.currentVideoId) ? session.currentVideoId : (queueIds[0] || '');
            shuffle = await StageStore.loadShuffleSession();
            updateShuffleButtons();
            if (currentVideoId) {
                selectTrackWithoutAutoplay(currentVideoId);
            } else {
                renderAllLists();
            }
            await handleInitialQueryParams();
            startPlaybackLoop();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            logEvent('BOOT_ERR', msg);
            showBanner(`Stage storage error: ${msg}`, 'error');
        }

        isReady = true;
        window.stageController.ready = true;
        logEvent('BOOT', `Stage ready with ${tracksById.size} tracks and ${queueIds.length} queued`, {
            tracks: tracksById.size,
            queued: queueIds.length
        });
    }

    window.stageController = {
        get ready() { return isReady; },
        set ready(v) { isReady = Boolean(v); }
    };

    window.stageDebug = {
        ready: () => isReady,
        state: () => ({
            queueIds: [...queueIds],
            visibleQueueIds: getFilteredQueueIds(),
            currentVideoId,
            isPlaying: playback.isPlaying,
            currentTimeSec: playback.currentTimeSec,
            durationSec: playback.durationSec,
            shuffleEnabled: shuffle.enabled,
            shuffleBag: [...shuffle.bag],
            shuffleHistory: [...shuffle.history],
            theme: prefs.theme,
            carLine2: prefs.carLine2,
            bgResumedThisHide: bgState.bgResumedThisHide,
            bgResumeCount: bgState.bgResumeCount,
            hidden: bgState.hidden,
            lyricsRenderCount: activeLyricsRenderCount
        }),
        tracks: () => Array.from(tracksById.values()),
        simulatePlayback: opts => {
            const mockYt = /** @type {any} */ (window);
            if (typeof opts.durationSec === 'number') {
                playback.durationSec = opts.durationSec;
                if ('__ytDuration' in mockYt) mockYt.__ytDuration = opts.durationSec;
            }
            if (typeof opts.currentTimeSec === 'number') {
                playback.currentTimeSec = opts.currentTimeSec;
                if ('__ytCurrentTime' in mockYt) mockYt.__ytCurrentTime = opts.currentTimeSec;
            }
            if (typeof opts.ytState === 'number') handleYtStateChange(opts.ytState);
            updateTransportScrubber();
            renderLyricsAndMediaSession(false);
        },
        simulateVisibility: hidden => onVisibilityChanged(Boolean(hidden)),
        triggerYtState: ytState => handleYtStateChange(ytState),
        triggerYtError: code => handleYtError(code),
        getMediaSessionSnapshot: () => ({
            state: MediaSessionCore.getReportedPlaybackState(),
            title: lastCarTitle,
            artist: lastCarArtist,
            album: lastCarAlbum,
            keepAliveState: MediaSessionCore.getKeepAliveState()
        }),
        logs: () => [...sessionLogs],
        flushPersistence: () => flushSessionNow()
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { void boot(); });
    } else {
        void boot();
    }
})();
