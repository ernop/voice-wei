// @ts-check
// Music history/cache panel workflows.

const HISTORY_RENDER_BATCH = 100;

const PlayerHistoryUI = (function () {
    'use strict';

    /** @type {WeakMap<HTMLElement, EventListener>} */
    const delegatedHostHandlers = new WeakMap();

    /**
     * @param {HTMLElement | null} host
     * @param {EventListener} handler
     */
    function bindDelegatedClick(host, handler) {
        if (!host) return;
        const previous = delegatedHostHandlers.get(host);
        if (previous) host.removeEventListener('click', previous);
        delegatedHostHandlers.set(host, handler);
        host.addEventListener('click', handler);
    }

    /** @param {PlayerController} controller */
    function install(controller) {
        controller.historyVisibleLimits = {
            lookups: HISTORY_RENDER_BATCH,
            songs: HISTORY_RENDER_BATCH,
            searches: HISTORY_RENDER_BATCH
        };

        Object.assign(controller, /** @type {ThisType<PlayerController>} */ ({
            setupMusicHistoryUI() {
                const reloadBtn = document.getElementById('musicHistoryReloadBtn');
                const loadLookupsBtn = document.getElementById('historyLoadSelectedLookupsBtn');
                const loadSongsBtn = document.getElementById('historyLoadSelectedSongsBtn');
                const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('knownSongsSearchInput'));
                const loadShownBtn = document.getElementById('knownSongsLoadShownBtn');
                const orderRecentBtn = document.getElementById('knownSongsOrderRecentBtn');
                const orderListenedBtn = document.getElementById('knownSongsOrderListenedBtn');

                reloadBtn?.addEventListener('click', () => this.refreshMusicHistoryPanel());
                loadLookupsBtn?.addEventListener('click', () => this.loadSelectedHistoryLookups());
                loadSongsBtn?.addEventListener('click', () => this.loadSelectedKnownSongs());
                searchInput?.addEventListener('input', () => {
                    this.knownSongsQuery = PlayerSongs.normalizeSearchQuery(searchInput.value);
                    this.historyVisibleLimits.songs = HISTORY_RENDER_BATCH;
                    this.renderKnownSongsHistory(this.musicHistorySongs || []);
                });
                loadShownBtn?.addEventListener('click', () => this.loadShownKnownSongs());
                orderRecentBtn?.addEventListener('click', () => this.setKnownSongsOrder('recent'));
                orderListenedBtn?.addEventListener('click', () => this.setKnownSongsOrder('listened'));

                bindDelegatedClick(document.getElementById('musicLookupHistoryList'), event => {
                    const target = /** @type {HTMLElement} */ (event.target);
                    const moreBtn = target.closest('[data-history-show-more="lookups"]');
                    if (moreBtn) {
                        this.historyVisibleLimits.lookups += HISTORY_RENDER_BATCH;
                        this.renderLookupHistory(this.musicHistoryLookups || []);
                        return;
                    }
                    const loadBtn = /** @type {HTMLElement | null} */ (target.closest('[data-load-lookup-id]'));
                    if (loadBtn) {
                        void this.loadHistoryLookupById(Number(loadBtn.dataset.loadLookupId));
                        return;
                    }
                    const rerunBtn = /** @type {HTMLElement | null} */ (target.closest('[data-rerun-lookup-id]'));
                    if (rerunBtn) {
                        void this.rerunHistoryLookupById(Number(rerunBtn.dataset.rerunLookupId));
                    }
                });

                bindDelegatedClick(document.getElementById('musicKnownSongsList'), event => {
                    const target = /** @type {HTMLElement} */ (event.target);
                    const moreBtn = target.closest('[data-history-show-more="songs"]');
                    if (moreBtn) {
                        this.historyVisibleLimits.songs += HISTORY_RENDER_BATCH;
                        this.renderKnownSongsHistory(this.musicHistorySongs || []);
                        return;
                    }
                    const loadBtn = /** @type {HTMLElement | null} */ (target.closest('[data-load-song-id]'));
                    if (loadBtn) {
                        void this.loadKnownSongByVideoId(loadBtn.dataset.loadSongId || '');
                    }
                });

                bindDelegatedClick(document.getElementById('musicSearchCacheList'), event => {
                    const target = /** @type {HTMLElement} */ (event.target);
                    const moreBtn = target.closest('[data-history-show-more="searches"]');
                    if (moreBtn) {
                        this.historyVisibleLimits.searches += HISTORY_RENDER_BATCH;
                        this.renderSearchCacheHistory(this.musicHistorySearches || []);
                        return;
                    }
                    const useBtn = /** @type {HTMLElement | null} */ (target.closest('[data-use-cache-query]'));
                    if (useBtn) {
                        void this.loadCachedSearchFirstResult(useBtn.dataset.useCacheQuery || '');
                        return;
                    }
                    const refreshBtn = /** @type {HTMLElement | null} */ (target.closest('[data-refresh-cache-query]'));
                    if (refreshBtn) {
                        void this.refreshCachedSearchQuery(refreshBtn.dataset.refreshCacheQuery || '');
                    }
                });
            },

            async refreshMusicHistoryPanel() {
                if (!window.PlayerHistoryDB) return;
                this.historyVisibleLimits = {
                    lookups: HISTORY_RENDER_BATCH,
                    songs: HISTORY_RENDER_BATCH,
                    searches: HISTORY_RENDER_BATCH
                };
                const [lookups, songs, searches, listening] = await Promise.all([
                    window.PlayerHistoryDB.listLookups(),
                    window.PlayerHistoryDB.listSongs(),
                    window.PlayerHistoryDB.listYouTubeSearches(),
                    this.loadListening()
                ]);
                if (this.workspaceView && this.workspaceView !== 'tools') return;
                this.musicHistoryLookups = lookups;
                this.musicHistorySongs = songs;
                this.musicHistorySearches = searches;
                this.musicHistoryListening = listening;
                this.renderLookupHistory(lookups);
                this.renderKnownSongsHistory(songs);
                this.renderSearchCacheHistory(searches);
            },

            /** Drop transient Tools history arrays and DOM nodes when another view is active. */
            releaseMusicHistoryPanel() {
                this.musicHistoryLookups = [];
                this.musicHistorySongs = [];
                this.musicHistorySearches = [];
                this.musicHistoryListening = new Map();
                for (const id of ['musicLookupHistoryList', 'musicKnownSongsList', 'musicSearchCacheList']) {
                    const host = document.getElementById(id);
                    if (host) host.innerHTML = '';
                }
            },

            renderLookupHistory(lookups) {
                const host = document.getElementById('musicLookupHistoryList');
                if (!host) return;
                if (!lookups.length) {
                    host.innerHTML = '<div class="music-history-empty">No lookup history yet.</div>';
                    return;
                }
                const limit = this.historyVisibleLimits?.lookups || HISTORY_RENDER_BATCH;
                const shown = lookups.slice(0, limit);
                const rowsHtml = shown.map(record =>
                    `<div class="music-history-item">`
                    + `<input type="checkbox" data-history-lookup-id="${record.id}" aria-label="Select lookup">`
                    + `<span class="music-history-item-text" title="${escapeHtml(record.requestText || '')}"><span class="music-history-item-title">${escapeHtml(this.truncateForStatus(record.requestText || '(no request)', 90))}</span><span class="music-history-item-meta">${record.songCount || 0} extracted - ${escapeHtml(record.provider || 'unknown')} - ${escapeHtml(record.createdAt || '')}</span></span>`
                    + `<span class="music-history-item-actions"><button class="panel-action-btn" type="button" data-load-lookup-id="${record.id}">Load</button><button class="panel-action-btn" type="button" data-rerun-lookup-id="${record.id}">Run Again</button></span>`
                    + `</div>`
                ).join('');
                const moreHtml = lookups.length > shown.length
                    ? `<div class="music-history-show-more"><button class="panel-action-btn" type="button" data-history-show-more="lookups">Show more (${shown.length} of ${lookups.length})</button></div>`
                    : '';
                host.innerHTML = `${rowsHtml}${moreHtml}`;
            },

            /**
             * Known Songs as shown: the playlist filter's live search, in the
             * chosen order. The store lists them most recently seen first, so
             * under Most played the songs never played keep that order.
             */
            knownSongsInView(songs) {
                const query = this.knownSongsQuery || '';
                const shown = songs.filter(song => PlayerSongs.songMatchesQuery(song, query));
                if (this.knownSongsOrder !== 'listened') return shown;
                return shown.sort(PlayerListening.compareMostListened(this.musicHistoryListening || new Map()));
            },

            /** The Known Songs rows currently shown, in their order. */
            shownKnownSongs() {
                return this.knownSongsInView(this.musicHistorySongs || []);
            },

            setKnownSongsOrder(order) {
                this.knownSongsOrder = order;
                if (this.historyVisibleLimits) {
                    this.historyVisibleLimits.songs = HISTORY_RENDER_BATCH;
                }
                this.updateKnownSongsOrderButtons();
                this.renderKnownSongsHistory(this.musicHistorySongs || []);
            },

            updateKnownSongsOrderButtons() {
                for (const [id, order] of [['knownSongsOrderRecentBtn', 'recent'], ['knownSongsOrderListenedBtn', 'listened']]) {
                    const button = document.getElementById(id);
                    if (!button) continue;
                    const selected = this.knownSongsOrder === order;
                    button.classList.toggle('selected', selected);
                    button.setAttribute('aria-pressed', String(selected));
                }
            },

            renderKnownSongsHistory(songs) {
                const host = document.getElementById('musicKnownSongsList');
                if (!host) return;
                if (!songs.length) {
                    host.innerHTML = '<div class="music-history-empty">No known songs recorded yet.</div>';
                    return;
                }
                const allShown = this.knownSongsInView(songs);
                if (!allShown.length) {
                    host.innerHTML = '<div class="music-history-empty">No known songs match that search.</div>';
                    return;
                }
                const limit = this.historyVisibleLimits?.songs || HISTORY_RENDER_BATCH;
                const shown = allShown.slice(0, limit);
                const listening = this.musicHistoryListening || new Map();
                const rowsHtml = shown.map(record => {
                    const title = record.name || record.title || record.searchTerm || record.videoId;
                    const artist = record.artist || record.channelTitle || '';
                    const played = listening.get(record.videoId);
                    const videoId = escapeHtml(record.videoId);
                    return `<div class="music-history-item">`
                        + `<input type="checkbox" data-history-song-id="${videoId}" aria-label="Select song">`
                        + `<span class="music-history-item-text"><span class="music-history-item-title">${escapeHtml(title)}</span><span class="music-history-item-meta">${escapeHtml(artist)} - ${escapeHtml(record.sourceKind || 'known')} - ${escapeHtml(record.lastSeenAt || '')}</span></span>`
                        + `<span class="music-history-item-listened">${played ? escapeHtml(this.describeListening(played)) : ''}</span>`
                        + `<span class="music-history-item-actions"><button class="panel-action-btn" type="button" data-load-song-id="${videoId}">Load</button></span>`
                        + `</div>`;
                }).join('');
                const moreHtml = allShown.length > shown.length
                    ? `<div class="music-history-show-more"><button class="panel-action-btn" type="button" data-history-show-more="songs">Show more (${shown.length} of ${allShown.length})</button></div>`
                    : '';
                host.innerHTML = `${rowsHtml}${moreHtml}`;
            },

            renderSearchCacheHistory(searches) {
                const host = document.getElementById('musicSearchCacheList');
                if (!host) return;
                if (!searches.length) {
                    host.innerHTML = '<div class="music-history-empty">No YouTube search cache yet.</div>';
                    return;
                }
                const limit = this.historyVisibleLimits?.searches || HISTORY_RENDER_BATCH;
                const shown = searches.slice(0, limit);
                const rowsHtml = shown.map(record => {
                    const query = escapeHtml(record.query || '');
                    return `<div class="music-history-item">`
                        + `<span class="music-history-item-text"><span class="music-history-item-title">${escapeHtml(record.query || record.queryKey)}</span><span class="music-history-item-meta">${record.resultCount || 0} results - ${escapeHtml(record.source || 'cache')} - ${escapeHtml(record.updatedAt || '')}</span></span>`
                        + `<span class="music-history-item-actions"><button class="panel-action-btn" type="button" data-use-cache-query="${query}">Use First</button><button class="panel-action-btn" type="button" data-refresh-cache-query="${query}">Refresh</button></span>`
                        + `</div>`;
                }).join('');
                const moreHtml = searches.length > shown.length
                    ? `<div class="music-history-show-more"><button class="panel-action-btn" type="button" data-history-show-more="searches">Show more (${shown.length} of ${searches.length})</button></div>`
                    : '';
                host.innerHTML = `${rowsHtml}${moreHtml}`;
            },

            selectedLookupIds() {
                return Array.from(document.querySelectorAll('[data-history-lookup-id]:checked'))
                    .map(input => Number(/** @type {HTMLInputElement} */ (input).dataset.historyLookupId))
                    .filter(Number.isFinite);
            },

            selectedSongIds() {
                return Array.from(document.querySelectorAll('[data-history-song-id]:checked'))
                    .map(input => /** @type {HTMLInputElement} */ (input).dataset.historySongId || '')
                    .filter(Boolean);
            },

            async loadSelectedHistoryLookups() {
                const ids = this.selectedLookupIds();
                await this.loadHistoryLookups(ids);
            },

            async loadHistoryLookupById(id) {
                await this.loadHistoryLookups([id]);
            },

            async loadHistoryLookups(ids) {
                const records = (this.musicHistoryLookups || []).filter(record => ids.includes(record.id));
                const songList = records.flatMap(record => Array.isArray(record.songList) ? record.songList : []);
                if (!songList.length) {
                    this.updateStatus('No songs in selected lookup history');
                    return;
                }
                this.addMessage('user', 'History', `Loading ${songList.length} extracted search item(s) from ${records.length} lookup(s)`);
                await this.searchAndAddToPlaylist(songList);
                await this.refreshMusicHistoryPanel();
            },

            async rerunHistoryLookupById(id) {
                const record = (this.musicHistoryLookups || []).find(item => item.id === id);
                if (!record?.requestText) return;
                this.addMessage('user', 'History override', `Running lookup again:\n${record.requestText}`);
                // Lookups recorded with their whole request (page scope and
                // URLs) rerun it exactly; older records hold only the text.
                if (record.request) {
                    await this.runMusicSearch(record.request);
                } else {
                    await this.processMusicSearch(record.requestText);
                }
                await this.refreshMusicHistoryPanel();
            },

            async loadSelectedKnownSongs() {
                const ids = this.selectedSongIds();
                await this.loadKnownSongs(ids);
            },

            /** Load every Known Songs row the current search shows into the playlist. */
            async loadShownKnownSongs() {
                const shown = this.shownKnownSongs();
                if (!shown.length) {
                    this.updateStatus('No known songs to load for this search');
                    return;
                }
                await this.loadKnownSongs(shown.map(song => song.videoId));
            },

            async loadKnownSongByVideoId(videoId) {
                await this.loadKnownSongs([videoId]);
            },

            /** Loads in the order given, which is the order the list shows. */
            async loadKnownSongs(videoIds) {
                const byVideoId = new Map((this.musicHistorySongs || []).map(song => [song.videoId, song]));
                const songs = videoIds.map(videoId => byVideoId.get(videoId)).filter(Boolean);
                if (!songs.length) {
                    this.updateStatus('No known songs selected');
                    return;
                }
                this.addKnownSongsToPlaylist(songs);
                await this.refreshMusicHistoryPanel();
            },

            addKnownSongsToPlaylist(songs) {
                const existingVideoIds = new Set(this.playlist.map(item => item.videoId));
                const addedItems = [];
                for (const song of songs) {
                    if (existingVideoIds.has(song.videoId)) continue;
                    const item = PlayerSongs.createPlaylistItem(song, {
                        sourceKind: 'history',
                        sourceLabel: 'Known songs'
                    });
                    if (!item) continue;
                    existingVideoIds.add(item.videoId);
                    addedItems.push(item);
                }
                this.appendPlaylistItems(addedItems);
                this.updatePlaylistLabel();
                this.persistPlaylist();
                const addedCount = addedItems.length;
                const skippedCount = songs.length - addedCount;
                this.updateStatus(addedCount > 0
                    ? `Loaded ${addedCount} known song${addedCount === 1 ? '' : 's'}${skippedCount > 0 ? ` (${skippedCount} already in the playlist)` : ''}`
                    : `All ${songs.length} known song${songs.length === 1 ? '' : 's'} are already in the playlist`);
            },

            async loadCachedSearchFirstResult(query) {
                if (!window.PlayerHistoryDB || !query) return;
                const cached = await window.PlayerHistoryDB.getYouTubeSearch(query);
                const first = cached?.results?.[0];
                if (!first) {
                    this.updateStatus(`No cached result for: ${query}`);
                    return;
                }
                const video = this.formatYouTubeResult(first);
                this.addKnownSongsToPlaylist([{
                    ...video,
                    name: video.title,
                    artist: video.channelTitle,
                    year: '',
                    album: '',
                    comment: 'Loaded from YouTube search cache',
                    searchTerm: query
                }]);
            },

            async refreshCachedSearchQuery(query) {
                if (!query) return;
                const proxyUrl = `proxy.php?q=${encodeURIComponent(query)}`;
                this.updateStatus(`Refreshing cache for: ${this.truncateForStatus(query, 80)}`);
                const response = await fetch(proxyUrl);
                if (!response.ok) {
                    const errorData = await response.json().catch(() => ({}));
                    throw new Error(errorData.error || `HTTP ${response.status}`);
                }
                const data = await response.json();
                const results = data.results || [];
                if (window.PlayerHistoryDB) {
                    window.PlayerHistoryDB.recordYouTubeSearch(query, results, {
                        source: data.source || '',
                        instance: data.instance || '',
                        refreshedByUser: true
                    });
                }
                this.addMessage('claude', 'Search Cache Refresh', `${query}: ${results.length} fresh result(s)`);
                await new Promise(resolve => setTimeout(resolve, 120));
                await this.refreshMusicHistoryPanel();
            }
        }));
    }

    return { install };
})();

window.PlayerHistoryUI = PlayerHistoryUI;
