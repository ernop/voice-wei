// @ts-check
// Music history/cache panel workflows.

const PlayerHistoryUI = (function () {
    'use strict';

    /** @param {PlayerController} controller */
    function install(controller) {
        Object.assign(controller, /** @type {ThisType<PlayerController>} */ ({
            setupMusicHistoryUI() {
                const toggleBtn = document.getElementById('musicHistoryToggleBtn');
                const reloadBtn = document.getElementById('musicHistoryReloadBtn');
                const loadLookupsBtn = document.getElementById('historyLoadSelectedLookupsBtn');
                const loadSongsBtn = document.getElementById('historyLoadSelectedSongsBtn');
                const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('knownSongsSearchInput'));
                const loadShownBtn = document.getElementById('knownSongsLoadShownBtn');
                const orderRecentBtn = document.getElementById('knownSongsOrderRecentBtn');
                const orderListenedBtn = document.getElementById('knownSongsOrderListenedBtn');

                toggleBtn?.addEventListener('click', () => this.toggleMusicHistoryPanel());
                reloadBtn?.addEventListener('click', () => this.refreshMusicHistoryPanel());
                loadLookupsBtn?.addEventListener('click', () => this.loadSelectedHistoryLookups());
                loadSongsBtn?.addEventListener('click', () => this.loadSelectedKnownSongs());
                searchInput?.addEventListener('input', () => {
                    this.knownSongsQuery = PlayerSongs.normalizeSearchQuery(searchInput.value);
                    this.renderKnownSongsHistory(this.musicHistorySongs || []);
                });
                loadShownBtn?.addEventListener('click', () => this.loadShownKnownSongs());
                orderRecentBtn?.addEventListener('click', () => this.setKnownSongsOrder('recent'));
                orderListenedBtn?.addEventListener('click', () => this.setKnownSongsOrder('listened'));
            },

            setMusicHistoryPanelVisible(visible) {
                const panel = document.getElementById('musicHistoryPanel');
                if (!panel) return;
                panel.style.display = visible ? 'block' : 'none';
                if (visible) {
                    void this.refreshMusicHistoryPanel();
                }
            },

            toggleMusicHistoryPanel() {
                const panel = document.getElementById('musicHistoryPanel');
                if (!panel) return;
                this.setMusicHistoryPanelVisible(panel.style.display === 'none');
            },

            async refreshMusicHistoryPanel() {
                if (!window.PlayerHistoryDB) return;
                const [lookups, songs, searches, listening] = await Promise.all([
                    window.PlayerHistoryDB.listLookups(),
                    window.PlayerHistoryDB.listSongs(),
                    window.PlayerHistoryDB.listYouTubeSearches(),
                    this.loadListening()
                ]);
                this.musicHistoryLookups = lookups;
                this.musicHistorySongs = songs;
                this.musicHistorySearches = searches;
                this.musicHistoryListening = listening;
                this.renderLookupHistory(lookups);
                this.renderKnownSongsHistory(songs);
                this.renderSearchCacheHistory(searches);
            },

            renderLookupHistory(lookups) {
                const host = document.getElementById('musicLookupHistoryList');
                if (!host) return;
                host.innerHTML = '';
                if (!lookups.length) {
                    host.innerHTML = '<div class="music-history-empty">No lookup history yet.</div>';
                    return;
                }
                lookups.forEach(record => {
                    const item = document.createElement('div');
                    item.className = 'music-history-item';
                    item.innerHTML = `
                        <input type="checkbox" data-history-lookup-id="${record.id}" aria-label="Select lookup">
                        <span class="music-history-item-text" title="${escapeHtml(record.requestText || '')}"><span class="music-history-item-title">${escapeHtml(this.truncateForStatus(record.requestText || '(no request)', 90))}</span><span class="music-history-item-meta">${record.songCount || 0} extracted - ${escapeHtml(record.provider || 'unknown')} - ${escapeHtml(record.createdAt || '')}</span></span>
                        <span class="music-history-item-actions">
                            <button class="panel-action-btn" type="button" data-load-lookup-id="${record.id}">Load</button>
                            <button class="panel-action-btn" type="button" data-rerun-lookup-id="${record.id}">Run Again</button>
                        </span>`;
                    host.appendChild(item);
                });
                host.querySelectorAll('[data-load-lookup-id]').forEach(btn => {
                    btn.addEventListener('click', event => this.loadHistoryLookupById(Number(/** @type {HTMLElement} */ (event.currentTarget).dataset.loadLookupId)));
                });
                host.querySelectorAll('[data-rerun-lookup-id]').forEach(btn => {
                    btn.addEventListener('click', event => this.rerunHistoryLookupById(Number(/** @type {HTMLElement} */ (event.currentTarget).dataset.rerunLookupId)));
                });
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
                host.innerHTML = '';
                if (!songs.length) {
                    host.innerHTML = '<div class="music-history-empty">No known songs recorded yet.</div>';
                    return;
                }
                const shown = this.knownSongsInView(songs);
                if (!shown.length) {
                    host.innerHTML = '<div class="music-history-empty">No known songs match that search.</div>';
                    return;
                }
                const listening = this.musicHistoryListening || new Map();
                shown.forEach(record => {
                    const title = record.name || record.title || record.searchTerm || record.videoId;
                    const artist = record.artist || record.channelTitle || '';
                    const played = listening.get(record.videoId);
                    const item = document.createElement('div');
                    item.className = 'music-history-item';
                    item.innerHTML = `
                        <input type="checkbox" data-history-song-id="${escapeHtml(record.videoId)}" aria-label="Select song">
                        <span class="music-history-item-text"><span class="music-history-item-title">${escapeHtml(title)}</span><span class="music-history-item-meta">${escapeHtml(artist)} - ${escapeHtml(record.sourceKind || 'known')} - ${escapeHtml(record.lastSeenAt || '')}</span></span>
                        <span class="music-history-item-listened">${played ? escapeHtml(this.describeListening(played)) : ''}</span>
                        <span class="music-history-item-actions">
                            <button class="panel-action-btn" type="button" data-load-song-id="${escapeHtml(record.videoId)}">Load</button>
                        </span>`;
                    host.appendChild(item);
                });
                host.querySelectorAll('[data-load-song-id]').forEach(btn => {
                    btn.addEventListener('click', event => this.loadKnownSongByVideoId(/** @type {HTMLElement} */ (event.currentTarget).dataset.loadSongId || ''));
                });
            },

            renderSearchCacheHistory(searches) {
                const host = document.getElementById('musicSearchCacheList');
                if (!host) return;
                host.innerHTML = '';
                if (!searches.length) {
                    host.innerHTML = '<div class="music-history-empty">No YouTube search cache yet.</div>';
                    return;
                }
                searches.forEach(record => {
                    const item = document.createElement('div');
                    item.className = 'music-history-item';
                    item.innerHTML = `
                        <span class="music-history-item-text"><span class="music-history-item-title">${escapeHtml(record.query || record.queryKey)}</span><span class="music-history-item-meta">${record.resultCount || 0} results - ${escapeHtml(record.source || 'cache')} - ${escapeHtml(record.updatedAt || '')}</span></span>
                        <span class="music-history-item-actions">
                            <button class="panel-action-btn" type="button" data-use-cache-query="${escapeHtml(record.query || '')}">Use First</button>
                            <button class="panel-action-btn" type="button" data-refresh-cache-query="${escapeHtml(record.query || '')}">Refresh</button>
                        </span>`;
                    host.appendChild(item);
                });
                host.querySelectorAll('[data-use-cache-query]').forEach(btn => {
                    btn.addEventListener('click', event => this.loadCachedSearchFirstResult(/** @type {HTMLElement} */ (event.currentTarget).dataset.useCacheQuery || ''));
                });
                host.querySelectorAll('[data-refresh-cache-query]').forEach(btn => {
                    btn.addEventListener('click', event => this.refreshCachedSearchQuery(/** @type {HTMLElement} */ (event.currentTarget).dataset.refreshCacheQuery || ''));
                });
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
