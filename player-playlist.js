// @ts-check
// Playlist DOM, YouTube search/playback, and transport controls.

const SEEK_JUMP_SECONDS = 5;
/** The now-playing card's within-song position buttons (1st lyric has its own rule). */
const SEEK_BUTTON_IDS = Object.freeze(['transportBack30Btn', 'transportBack5Btn', 'transportFwd5Btn', 'transportFwd30Btn']);
/** Seek-scale notch intervals, smallest first; a song gets at most SEEK_SCALE_MAX_STEPS. */
const SEEK_SCALE_STEPS_SECONDS = Object.freeze([10, 15, 30, 60, 120, 300, 600, 900, 1800]);
const SEEK_SCALE_MAX_STEPS = 6;
/** A notch label within this fraction of a step before the end label would collide with it. */
const SEEK_SCALE_END_LABEL_CLEARANCE = 0.6;
/** Seconds before the first timed lyric line that "1st" jumps to. */
const FIRST_LYRIC_LEAD_SECONDS = 1;
const DOM_SETTLE_DELAY_MS = 50;
const YOUTUBE_API_TIMEOUT_MS = 10000;
const PLAYER_READY_TIMEOUT_MS = 8000;
const YOUTUBE_SEARCH_CONCURRENCY = 4;
const DIRECT_SEARCH_RESULT_LIMIT = 10;
/** While hidden, wake only for lyric deadlines or once every 5s to verify clock/position sync. */
const HIDDEN_PROGRESS_MAX_SLEEP_SECONDS = 5;

const PlayerPlaylist = (function () {
    'use strict';

    /** @template T @param {T[]} list @returns {T[]} */
    function shuffleArrayInPlace(list) {
        for (let i = list.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [list[i], list[j]] = [list[j], list[i]];
        }
        return list;
    }

    /** @type {HTMLElement | null} */
    let playlistRowEventBody = null;
    /** @type {EventListener | null} */
    let playlistRowEventHandler = null;
    /** @type {object | null} */
    let playlistRowEventOwner = null;

    /** @param {PlayerController} controller */
    function install(controller) {
        // All playback state lives in controller.playback (one authoritative
        // location). The constructor creates it; create one here too so test
        // harnesses that install this module in isolation still have it.
        if (!controller.playback) {
            controller.playback = new PlaybackState();
        }

        // Thin read/write views so other modules and existing call sites can
        // keep using this.isPlaying / this.currentPlaylistIndex etc., while the
        // single storage location stays controller.playback. Status fields are
        // read-only here: they only change through playback transitions.
        Object.defineProperties(controller, {
            isPlaying: { configurable: true, get() { return this.playback.isPlaying; } },
            isPaused: { configurable: true, get() { return this.playback.isPaused; } },
            currentPlayingId: { configurable: true, get() { return this.playback.currentPlayingId; } },
            currentPlaylistIndex: {
                configurable: true,
                get() { return this.playback.currentPlaylistIndex; },
                set(value) { this.playback.currentPlaylistIndex = value; }
            }
        });

        Object.assign(controller, /** @type {ThisType<PlayerController>} */ ({
            /**
             * The now-playing card shows exactly while the working playlist
             * has songs; the playlist card itself is always on the page so
             * Load favorites stays reachable from an empty list.
             */
            syncPlaylistSurfaces() {
                const bar = document.getElementById('playlistTransportBar');
                if (bar) bar.hidden = this.playlist.length === 0;
            },

            /**
             * The one way a song enters the working playlist: append at the
             * end, render its row, and queue its lyric resolution. The
             * bounded queue (player-lyrics.js) keeps big adds polite, and
             * because restore-at-load takes this same path, lyric work
             * interrupted by closing the page resumes on the next open -
             * songs resolved in the permanent store settle from one
             * IndexedDB read, and only the unresolved ones hit the provider.
             */
            appendPlaylistItem(item) {
                this.appendPlaylistItems([item]);
            },

            /** Add songs as one state and DOM transaction; single adds use this same path. */
            appendPlaylistItems(items) {
                if (items.length === 0) return;
                this.playlist.push(...items);
                this.addPlaylistItemsToDOM(items);
                if (this.isPlaylistViewFiltered()) this.applyPlaylistFilter();
                for (const item of items) {
                    this.queueLyricsLookup(item);
                }
            },

            /** @returns {number} favorites added */
            loadFavoritesToPlaylist() {
                const favoritesList = Object.values(this.favorites);
                if (favoritesList.length === 0) {
                    this.updateStatus('No favorites saved - star songs to collect them');
                    return 0;
                }

                const existingVideoIds = new Set(this.playlist.map(item => item.videoId));
                const addedItems = [];
                for (const favData of favoritesList) {
                    if (existingVideoIds.has(favData.videoId)) continue;

                    const playlistItem = PlayerSongs.createPlaylistItem(favData, {
                        sourceKind: 'favorite',
                        sourceLabel: 'Loaded favorites'
                    });
                    if (!playlistItem) continue;
                    existingVideoIds.add(playlistItem.videoId);
                    addedItems.push(playlistItem);
                }
                if (addedItems.length > 0 && window.PlayerHistoryDB) {
                    window.PlayerHistoryDB.recordSongs(addedItems, 'favorite-load');
                }
                this.appendPlaylistItems(addedItems);

                this.updatePlaylistLabel();
                const addedCount = addedItems.length;
                window.Telemetry?.record('player.favorites.load', {
                    addedCount,
                    totalFavorites: favoritesList.length
                });
                this.updateStatus(addedCount > 0
                    ? `Loaded ${addedCount} favorite${addedCount !== 1 ? 's' : ''}`
                    : `All ${favoritesList.length} favorites are already in the playlist`);
                this.addMessage('user', 'Favorites', `Loaded ${addedCount} favorite songs`);
                this.persistPlaylist();
                return addedCount;
            },

            /**
             * Drop every unstarred song from the working playlist in one
             * step (the songs stay in Known Songs history). The song that is
             * playing or paused is kept even when unstarred: list upkeep
             * never cuts off the music.
             * @returns {number} songs removed
             */
            unloadUnstarredSongs() {
                const current = this.playlist.find(entry => entry.id === this.currentPlayingId);
                const keep = current && (this.isPlaying || this.isPaused) ? current : null;
                const removed = this.playlist.filter(item => item !== keep && !this.isFavorite(item.videoId));
                if (removed.length === 0) {
                    this.updateStatus('No unstarred songs to unload');
                    return 0;
                }
                if (removed.length === this.playlist.length) {
                    this.clearPlaylist();
                    this.updateStatus(`Unloaded all ${removed.length} songs - none were starred`);
                    this.addMessage('user', 'Unload unstarred', `Removed ${removed.length} unstarred songs; playlist is now empty`);
                    return removed.length;
                }

                const removedIds = new Set(removed.map(item => item.id));
                const selected = this.currentPlaylistItem();
                const playlistBody = document.getElementById('playlistBody');
                /** @type {Map<string, HTMLElement>} */
                const rowsByItemId = new Map();
                if (playlistBody) {
                    for (const child of Array.from(playlistBody.children)) {
                        const id = child.getAttribute('data-item-id');
                        if (id) rowsByItemId.set(id, /** @type {HTMLElement} */ (child));
                    }
                }
                for (const item of removed) {
                    this.youtubeAlternateResults.delete(item.id);
                    const row = rowsByItemId.get(String(item.id))
                        || document.querySelector(`.playlist-row[data-item-id="${item.id}"]`);
                    row?.remove();
                }
                this.playlist = this.playlist.filter(item => !removedIds.has(item.id));
                this.playback.pruneShuffleState(new Set(this.playlist.map(item => item.id)));
                if (selected && !removedIds.has(selected.id)) {
                    this.currentPlaylistIndex = this.playlist.indexOf(selected);
                } else if (selected) {
                    this.currentPlaylistIndex = -1;
                    this.updateNowPlaying(null);
                }
                if (this.currentLyricsItemId !== null && removedIds.has(this.currentLyricsItemId)) {
                    const playing = this.playlist.find(entry => entry.id === this.currentPlayingId) || null;
                    this.currentLyricsItemId = playing ? playing.id : null;
                    this.renderLyricsStateForItem(playing);
                }

                this.updatePlaylistLabel();
                this.applyPlaylistFilter();
                this.persistPlaylist();
                const keptUnstarred = !!keep && !this.isFavorite(keep.videoId);
                this.updateStatus(`Unloaded ${removed.length} unstarred song${removed.length === 1 ? '' : 's'}`
                    + (keptUnstarred ? '; the playing song stays until you skip it' : ''));
                this.addMessage('user', 'Unload unstarred', `Removed ${removed.length} unstarred songs; ${this.playlist.length} remain`);
                return removed.length;
            },

            /** Re-draw every playlist row from the array, preserving the playing highlight. */
            rerenderPlaylistDom() {
                const playlistBody = document.getElementById('playlistBody');
                playlistBody.innerHTML = '';
                this.addPlaylistItemsToDOM(this.playlist);
                if (this.isPlaylistViewFiltered()) this.applyPlaylistFilter();

                // Rebind current index to the currently playing item after reorder
                if (this.currentPlayingId != null) {
                    this.currentPlaylistIndex = this.playlist.findIndex(item => item.id === this.currentPlayingId);
                    const currentItem = this.playlist[this.currentPlaylistIndex];
                    if (currentItem) {
                        this.updateNowPlaying(currentItem);
                        const row = document.querySelector(`[data-item-id="${currentItem.id}"]`);
                        if (row) row.classList.add('playing');
                    }
                } else if (this.playlist.length > 0) {
                    if (this.currentPlaylistIndex < 0 || this.currentPlaylistIndex >= this.playlist.length) {
                        this.currentPlaylistIndex = 0;
                    }
                    const currentItem = this.playlist[this.currentPlaylistIndex] || null;
                    if (currentItem) {
                        this.updateNowPlaying(currentItem);
                        const row = document.querySelector(`[data-item-id="${currentItem.id}"]`);
                        if (row) row.classList.add('playing');
                        this.currentLyricsItemId = currentItem.id;
                        this.renderLyricsStateForItem?.(currentItem);
                    }
                }
                this.persistPlaylist();
            },

            updateShuffleButtons() {
                const on = !!this.settings?.shufflePlayback;
                const label = on ? 'Shuffle on - turn off' : 'Shuffle off - turn on';
                for (const id of ['transportShuffleBtn', 'lyricsTransportShuffle']) {
                    const btn = document.getElementById(id);
                    if (!btn) continue;
                    PracticeControls.syncPressed(btn, on);
                    btn.setAttribute('aria-label', label);
                    btn.setAttribute('title', label);
                }
            },

            /** @param {boolean} enabled */
            setShufflePlayback(enabled) {
                const on = !!enabled;
                this.settings.shufflePlayback = on;
                this.saveSettings();
                this.playback.resetShuffleSession();
                if (on && this.currentPlayingId != null) {
                    this.playback.recordShufflePlayed(this.currentPlayingId);
                }
                this.updateShuffleButtons();
                window.Telemetry?.record('player.shuffle.toggle', {
                    enabled: on,
                    playlistCount: this.playlist.length
                });
                if (on && this.playlist.length > 0) {
                    const shownCount = this.playlist.filter(item => this.itemPassesPlaylistView(item)).length;
                    this.updateStatus(`Shuffle on (${shownCount} shown song${shownCount === 1 ? '' : 's'})`);
                } else {
                    this.updateStatus(on ? 'Shuffle on' : 'Shuffle off');
                }
            },

            toggleShufflePlayback() {
                this.setShufflePlayback(!this.settings.shufflePlayback);
            },

            shufflePlaylist() {
                if (this.playlist.length === 0) {
                    this.updateStatus('Playlist is empty');
                    return;
                }

                const playingIndex = this.currentPlayingId != null
                    ? this.playlist.findIndex(item => item.id === this.currentPlayingId)
                    : -1;
                if (playingIndex >= 0) {
                    // Keep the sounding song pinned at index 0 so the remaining
                    // randomized queue plays through before wrapping back.
                    const current = this.playlist[playingIndex];
                    const rest = this.playlist.filter((_, idx) => idx !== playingIndex);
                    shuffleArrayInPlace(rest);
                    this.playlist = [current, ...rest];
                } else {
                    shuffleArrayInPlace(this.playlist);
                    const firstShown = this.playlistIndexInView(-1, 1);
                    this.currentPlaylistIndex = firstShown >= 0 ? firstShown : 0;
                }

                this.playback.resetShuffleSession();
                if (this.currentPlayingId != null) {
                    this.playback.recordShufflePlayed(this.currentPlayingId);
                }
                this.rerenderPlaylistDom();
                window.Telemetry?.record('player.playlist.randomize', {
                    playlistCount: this.playlist.length
                });
                this.updateStatus(`Shuffled ${this.playlist.length} song${this.playlist.length === 1 ? '' : 's'}`);
            },

            /** @param {PlaylistSortKey} key */
            async sortPlaylist(key) {
                if (this.playlist.length < 2) return;

                const selectedId = this.currentPlayingId ?? this.currentPlaylistItem()?.id ?? null;
                const text = (/** @type {string} */ value) => String(value || '').toLowerCase();
                /** @param {PlaylistItem} a @param {PlaylistItem} b */
                const byArtistThenName = (a, b) => text(a.artist).localeCompare(text(b.artist))
                    || text(a.name).localeCompare(text(b.name));

                if (key === 'listened') {
                    // Time heard first, then plays; songs never played keep
                    // the artist order at the end.
                    const listening = await this.loadListening();
                    const mostListened = PlayerListening.compareMostListened(listening);
                    this.playlist.sort((a, b) => mostListened(a, b) || byArtistThenName(a, b));
                    if (this.currentPlayingId == null && selectedId != null) {
                        const nextIndex = this.playlist.findIndex(item => item.id === selectedId);
                        if (nextIndex >= 0) this.currentPlaylistIndex = nextIndex;
                    }
                    this.rerenderPlaylistDom();
                    const played = this.playlist.filter(item => listening.has(item.videoId)).length;
                    this.updateStatus(`Most played first: ${played} of ${this.playlist.length} songs have been played`);
                    return;
                }

                this.playlist.sort((a, b) => {
                    if (key === 'year') {
                        // Unknown years sort last; ties fall through to artist
                        const yearA = Number(a.year) || Infinity;
                        const yearB = Number(b.year) || Infinity;
                        if (yearA !== yearB) return yearA - yearB;
                    }
                    return byArtistThenName(a, b);
                });

                if (this.currentPlayingId == null && selectedId != null) {
                    const nextIndex = this.playlist.findIndex(item => item.id === selectedId);
                    if (nextIndex >= 0) this.currentPlaylistIndex = nextIndex;
                }
                this.rerenderPlaylistDom();
                this.updateStatus(key === 'year' ? 'Sorted by year' : 'Sorted by artist');
            },

            async searchAndAddToPlaylist(songList, options = {}) {
                // A new AI search defines a fresh working playlist, but
                // nothing is discarded until the FIRST found song is actually
                // added - a search that finds nothing on YouTube leaves the
                // current playlist untouched. If a song is playing (or paused
                // mid-song) it is carried over as the first entry and keeps
                // playing; when it ends, playback advances into the new
                // songs. Replaced songs stay reloadable from history.
                let replacePending = options.replaceExisting === true && this.playlist.length > 0 && songList.length > 0;

                this.addMessage('claude', 'Processing', `Searching ${songList.length} songs (${YOUTUBE_SEARCH_CONCURRENCY} at a time)...`);

                const validSongs = songList
                    .map((song, i) => ({ song, index: i }))
                    .filter(({ song, index }) => {
                        if (!song.searchTerm) {
                            this.addMessage('claude', 'Skipped search item', `Song ${index + 1} had no search term: ${JSON.stringify(song).substring(0, 100)}`);
                            return false;
                        }
                        return true;
                    });

                let addedCount = 0;
                const attemptedTerms = validSongs.map(({ song }) => song.searchTerm);
                const skippedTerms = [];
                let skippedCount = songList.length - validSongs.length;

                // Songs are added one by one as their searches settle, but in
                // list order: a found song waits only for the searches ahead
                // of it, so the playlist keeps the AI's (or the linked page's)
                // order instead of the order the network happened to answer.
                const handleSearchResult = ({ song, index, videoData, error }) => {
                    if (error) {
                        skippedCount++;
                        skippedTerms.push(song.searchTerm);
                        this.addMessage('claude', `Song ${index + 1} not added`, `${song.searchTerm}: ${error.message}`);
                        return;
                    }
                    if (!videoData) {
                        skippedCount++;
                        skippedTerms.push(song.searchTerm);
                        this.addMessage('claude', `Song ${index + 1} not added`, `No YouTube results for: ${song.searchTerm}`);
                        return;
                    }

                    this.addMessage('claude', `Song ${index + 1}`, `Found: ${videoData.title}`);

                    const alternateVideos = videoData.alternateVideos || [];
                    const primaryVideoData = { ...videoData };
                    delete primaryVideoData.alternateVideos;
                    const playlistItem = PlayerSongs.createPlaylistItem({
                        name: song.name || '',
                        artist: song.artist || '',
                        year: song.year || '',
                        album: song.album || '',
                        comment: song.comment || '',
                        searchTerm: song.searchTerm,
                        ...primaryVideoData
                    }, {
                        sourceKind: 'search',
                        sourceLabel: `Search: ${song.searchTerm}`,
                        sourceSearchTerm: song.searchTerm
                    });
                    if (!playlistItem) {
                        skippedCount++;
                        skippedTerms.push(song.searchTerm);
                        return;
                    }

                    if (replacePending) {
                        replacePending = false;
                        const previousCount = this.playlist.length;
                        const keptCurrent = this.replacePlaylistItemsKeepingCurrent();
                        const droppedCount = previousCount - (keptCurrent ? 1 : 0);
                        this.addMessage('claude', 'New search', `Replaced the working playlist (${droppedCount} song${droppedCount === 1 ? '' : 's'} stay in Known Songs history${keptCurrent ? '; current song keeps playing' : ''})`);
                    }

                    if (alternateVideos.length > 0) {
                        this.youtubeAlternateResults.set(playlistItem.id, alternateVideos);
                    }
                    if (window.PlayerHistoryDB) {
                        window.PlayerHistoryDB.recordSong(playlistItem, 'search');
                    }
                    this.appendPlaylistItem(playlistItem);
                    addedCount++;
                    this.updatePlaylistLabel();
                    this.persistPlaylist();
                };

                /** @type {Map<number, any>} settled results waiting on an earlier song, by list index */
                const settledAhead = new Map();
                let releaseCursor = 0;
                const releaseInListOrder = result => {
                    settledAhead.set(result.index, result);
                    while (releaseCursor < validSongs.length && settledAhead.has(validSongs[releaseCursor].index)) {
                        const next = settledAhead.get(validSongs[releaseCursor].index);
                        settledAhead.delete(validSongs[releaseCursor].index);
                        releaseCursor++;
                        handleSearchResult(next);
                    }
                };

                await this.searchSongsWithConcurrency(validSongs, { onResult: releaseInListOrder });

                this.updatePlaylistLabel();
                this.addMessage('claude', 'Complete', `Added ${addedCount} of ${songList.length} songs`);

                this.persistPlaylist();
                return { addedCount, skippedCount, requestedCount: songList.length, attemptedTerms, skippedTerms };
            },

            /**
             * Primary keyless search: one raw term goes to the YouTube proxy,
             * and the provider's top candidates become playable playlist rows.
             * No AI interpretation or API key participates.
             * @param {string} query
             */
            async searchDirectAndAddToPlaylist(query) {
                const candidates = (await this.searchYouTubeCandidates(query))
                    .slice(0, DIRECT_SEARCH_RESULT_LIMIT);
                if (candidates.length === 0) {
                    return { addedCount: 0, resultCount: 0 };
                }

                const current = this.playlist.find(entry => entry.id === this.currentPlayingId);
                const keepVideoId = current && (this.isPlaying || this.isPaused)
                    ? current.videoId
                    : '';
                const seenVideoIds = new Set(keepVideoId ? [keepVideoId] : []);
                const items = [];
                for (const candidate of candidates) {
                    if (seenVideoIds.has(candidate.videoId)) continue;
                    const song = PlayerSongs.songFromYouTubeCandidate(candidate, query);
                    if (!song) continue;
                    const item = PlayerSongs.createPlaylistItem(song, {
                        sourceKind: 'search',
                        sourceLabel: `Direct search: ${query}`,
                        sourceSearchTerm: query
                    });
                    if (!item) continue;
                    seenVideoIds.add(item.videoId);
                    items.push(item);
                }
                if (items.length === 0) {
                    return { addedCount: 0, resultCount: candidates.length };
                }

                const previousCount = this.playlist.length;
                const keptCurrent = this.replacePlaylistItemsKeepingCurrent();
                const droppedCount = previousCount - (keptCurrent ? 1 : 0);
                if (previousCount > 0) {
                    this.addMessage(
                        'claude',
                        'New direct search',
                        `Replaced the working playlist (${droppedCount} song${droppedCount === 1 ? '' : 's'} stay in Known Songs history${keptCurrent ? '; current song keeps playing' : ''})`
                    );
                }
                this.appendPlaylistItems(items);
                for (const item of items) {
                    if (window.PlayerHistoryDB) {
                        window.PlayerHistoryDB.recordSong(item, 'direct-search');
                    }
                }
                this.updatePlaylistLabel();
                this.persistPlaylist();
                this.addMessage('claude', 'Direct search', `Added ${items.length} keyless result${items.length === 1 ? '' : 's'} for: ${query}`);
                return { addedCount: items.length, resultCount: candidates.length };
            },

            /**
             * Replace the working playlist while a song is bound to the
             * player: every entry EXCEPT the current one is dropped (they
             * stay in the durable history) and the current song keeps
             * playing as entry 0, so the new songs queue up behind it.
             * With no current song this is a plain clear.
             * @returns {boolean} whether the current song was carried over
             */
            replacePlaylistItemsKeepingCurrent() {
                const current = this.playlist.find(entry => entry.id === this.currentPlayingId);
                const keep = current && (this.isPlaying || this.isPaused) ? current : null;
                if (!keep) {
                    this.clearPlaylistItems();
                    return false;
                }

                for (const item of this.playlist) {
                    if (item !== keep) this.youtubeAlternateResults.delete(item.id);
                }
                this.playlist = [keep];
                this.playback.resetShuffleSession();
                this.playback.recordShufflePlayed(keep.id);
                document.querySelectorAll('#playlistBody .playlist-row').forEach(row => {
                    if (/** @type {HTMLElement} */ (row).dataset.itemId !== String(keep.id)) row.remove();
                });
                this.currentPlaylistIndex = 0;
                this.currentLyricsItemId = keep.id;
                // Queued lyric lookups for dropped rows skip at dequeue
                // (they are no longer in the playlist).
                this.updatePlaylistLabel();
                this.persistPlaylist();
                return true;
            },

            async searchSongsWithConcurrency(validSongs, { onResult = null, concurrency = YOUTUBE_SEARCH_CONCURRENCY } = {}) {
                const results = new Array(validSongs.length);
                let nextIndex = 0;
                let completed = 0;

                const workerCount = Math.min(concurrency, validSongs.length);
                const workers = Array.from({ length: workerCount }, async () => {
                    while (nextIndex < validSongs.length) {
                        const queueIndex = nextIndex++;
                        const { song, index } = validSongs[queueIndex];
                        this.addMessage('claude', `Song ${index + 1}`, `Searching: ${song.searchTerm}`);
                        try {
                            const videoData = await this.searchYouTube(song.searchTerm, { artist: song.artist || '', name: song.name || '' });
                            results[queueIndex] = { song, index, videoData, error: null };
                        } catch (error) {
                            results[queueIndex] = { song, index, videoData: null, error };
                        }
                        completed++;
                        this.updateStatus(`Searched ${completed}/${validSongs.length} YouTube term${validSongs.length === 1 ? '' : 's'}...`);
                        if (onResult) {
                            onResult(results[queueIndex]);
                        }
                    }
                });

                await Promise.all(workers);
                return results;
            },

            /**
             * The list changed (songs added, removed, starred): refresh the
             * header counts, the Load favorites count, the empty state, and
             * whether the now-playing card shows.
             */
            updatePlaylistLabel() {
                const count = this.playlist.length;
                const starred = this.playlist.filter(item => this.isFavorite(item.videoId)).length;
                const loadedVideoIds = new Set(this.playlist.map(item => item.videoId));
                const unloadedFavorites = Object.keys(this.favorites)
                    .filter(videoId => !loadedVideoIds.has(videoId)).length;
                PracticeControls.setValueText('playlistSongCount', String(count));
                PracticeControls.setValueText('playlistSongUnit', count === 1 ? 'song' : 'songs');
                PracticeControls.setValueText('playlistStarCount', String(starred));
                PracticeControls.setValueText('loadFavoritesCount', `+${unloadedFavorites}`);
                const empty = document.getElementById('playlistEmpty');
                if (empty) empty.hidden = count > 0;
                this.syncPlaylistSurfaces();
                this.updateNowPlayingStar();
            },

            /**
             * Live view over the working playlist: the text query, Timed
             * only, and Favorites only combine (all must pass). What the
             * list shows is also what plays: Previous/Next and auto-advance
             * step through the shown songs only (see playlistIndexInView).
             * The status line names the active constraints and counts so a
             * filtered view is never mistaken for the whole playlist.
             * @param {string} value raw input text
             */
            setPlaylistFilter(value) {
                this.playlistFilterQuery = PlayerSongs.normalizeSearchQuery(value);
                this.applyPlaylistFilter();
            },

            /** @param {boolean} favoritesOnly */
            setPlaylistFavoritesOnly(favoritesOnly) {
                this.settings.playlistFavoritesOnly = favoritesOnly;
                this.saveSettings();
                PracticeControls.syncToggle('playlistFavoritesOnlyToggle', favoritesOnly);
                this.applyPlaylistFilter();
            },

            /** Show all: clears the text query, Timed only, and Favorites only. */
            clearPlaylistFilter() {
                const input = /** @type {HTMLInputElement | null} */ (document.getElementById('playlistFilterInput'));
                if (input) input.value = '';
                this.playlistFilterQuery = '';
                if (this.settings.playlistTimedOnly || this.settings.playlistFavoritesOnly) {
                    this.settings.playlistTimedOnly = false;
                    this.settings.playlistFavoritesOnly = false;
                    this.saveSettings();
                    PracticeControls.syncToggle('playlistTimedOnlyToggle', false);
                    PracticeControls.syncToggle('playlistFavoritesOnlyToggle', false);
                }
                this.applyPlaylistFilter();
            },

            isPlaylistViewFiltered() {
                return !!(this.playlistFilterQuery
                    || this.settings.playlistTimedOnly
                    || this.settings.playlistFavoritesOnly);
            },

            /**
             * The one definition of "this row is shown": the filter view and
             * Previous/Next both read it.
             * @param {PlaylistItem} item
             */
            itemPassesPlaylistView(item) {
                return PlayerSongs.songMatchesQuery(item, this.playlistFilterQuery || '')
                    && (!this.settings.playlistTimedOnly || this.itemHasTimedLyrics(item))
                    && (!this.settings.playlistFavoritesOnly || this.isFavorite(item.videoId));
            },

            /**
             * The playlist index reached by stepping `direction` (+1 next,
             * -1 previous) from `fromIndex` through the shown songs, wrapping
             * at either end. From no selection (-1), next starts at the top
             * and previous at the bottom. Returns -1 when nothing is shown.
             * @param {number} fromIndex
             * @param {1 | -1} direction
             */
            playlistIndexInView(fromIndex, direction) {
                const length = this.playlist.length;
                if (length === 0) return -1;
                const start = fromIndex >= 0 && fromIndex < length
                    ? fromIndex
                    : (direction > 0 ? -1 : length);
                for (let step = 1; step <= length; step++) {
                    const index = (((start + direction * step) % length) + length) % length;
                    if (this.itemPassesPlaylistView(this.playlist[index])) return index;
                }
                return -1;
            },

            /** @param {PlaylistItem} item */
            itemHasTimedLyrics(item) {
                return !!item
                    && item.lyricsStatus === 'ready'
                    && (item.lyricsKind === 'timed'
                        || (!!item.lyricsData
                            && Array.isArray(item.lyricsData.syncedLines)
                            && item.lyricsData.syncedLines.length > 0));
            },

            /** Re-apply the current filter to every row and refresh the status line. */
            applyPlaylistFilter() {
                const query = this.playlistFilterQuery || '';
                const timedOnly = !!this.settings.playlistTimedOnly;
                const favoritesOnly = !!this.settings.playlistFavoritesOnly;
                const playlistBody = document.getElementById('playlistBody');
                // Index rows once so filtering hundreds of songs is O(N) instead
                // of N full-document selector scans on every keystroke or lyric update.
                /** @type {Map<string, HTMLElement>} */
                const rowsByItemId = new Map();
                if (playlistBody) {
                    for (const child of Array.from(playlistBody.children)) {
                        const id = child.getAttribute('data-item-id');
                        if (id) rowsByItemId.set(id, /** @type {HTMLElement} */ (child));
                    }
                }
                let shownCount = 0;
                let waitingForLyricsCount = 0;
                for (const item of this.playlist) {
                    const row = rowsByItemId.get(String(item.id))
                        || /** @type {HTMLElement | null} */ (document.querySelector(`.playlist-row[data-item-id="${item.id}"]`));
                    if (!row) continue;
                    if (timedOnly && PlayerSongs.songMatchesQuery(item, query)
                        && (item.lyricsStatus === 'idle' || item.lyricsStatus === 'loading')) {
                        waitingForLyricsCount++;
                    }
                    const matches = this.itemPassesPlaylistView(item);
                    row.hidden = !matches;
                    if (matches) shownCount++;
                }

                const status = document.getElementById('playlistFilterStatus');
                const statusText = document.getElementById('playlistFilterStatusText');
                const filtering = this.isPlaylistViewFiltered();
                if (status) status.style.display = filtering ? 'flex' : 'none';
                if (statusText && filtering) {
                    const parts = [];
                    if (favoritesOnly) parts.push('favorites only');
                    if (timedOnly) parts.push('timed lyrics only');
                    if (query) parts.push(`"${query}"`);
                    const waiting = waitingForLyricsCount > 0
                        ? `; ${waitingForLyricsCount} text-matching ${waitingForLyricsCount === 1 ? 'row is' : 'rows are'} still waiting for lyric resolution`
                        : '';
                    statusText.textContent = `Filtering for ${parts.join(' + ')} - ${shownCount} of ${this.playlist.length} shown${waiting}`;
                }
            },

            /**
             * Song notes (the per-song comments) are a display option:
             * one class on the container, CSS does the rest - toggling is
             * instant, no re-render.
             */
            applySongNotesVisibility() {
                const container = document.getElementById('playlistContainer');
                if (container) {
                    container.classList.toggle('playlist-notes-on', !!this.settings.showSongNotes);
                }
            },

            /**
             * Version markers that make a video the WRONG recording for a
             * normal request (the lyrics replay is timed against the studio
             * track). A marker is only penalized when the search itself did
             * not ask for it ("shins live kexp" keeps live versions).
             */
            unwantedVersionMarkers() {
                return [
                    /\blive\b|\bconcert\b|\bunplugged\b/i,
                    /\bcover(s|ed)?\b|\btribute\b/i,
                    /\bremix(es|ed)?\b|\bmashup\b/i,
                    /\bkaraoke\b|\binstrumental\b/i,
                    /\breacts?\b|\breaction\b/i,
                    /\bsped.?up\b|\bslowed\b|\bnightcore\b|\b8d\b/i,
                    /\bacoustic\b/i,
                    /\bdemo\b|\brehearsal\b/i,
                    /\bsessions?\b/i,
                    /\bmedley\b/i,
                    /\bfull (album|concert|set|show|performance)\b/i
                ];
            },

            /** Lowercased, punctuation-free, whitespace-collapsed text for title/channel comparison. @param {string} value */
            simplifyVideoText(value) {
                return String(value || '').toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
            },

            /**
             * Ranking chooses among recordings only after identity is known.
             * A named-song result must identify that song in its YouTube title;
             * artist-only/free-form searches have no song name to enforce.
             * @param {YouTubeVideoCandidate} video
             * @param {{ name?: string }} context
             */
            videoMatchesRequestedSong(video, context) {
                const songName = this.simplifyVideoText(context.name || '');
                if (!songName) return true;
                const videoTitle = this.simplifyVideoText(video.title || '');
                return ` ${videoTitle} `.includes(` ${songName} `);
            },

            /**
             * A corrupt shared video key is not evidence that two rows intend
             * the same song. Favorite repair requires the named metadata to
             * agree before moving a row to the repaired key.
             * @param {Song} song
             * @param {Song} intendedSong
             */
            songMatchesIntendedIdentity(song, intendedSong) {
                const intendedName = this.simplifyVideoText(intendedSong.name || '');
                const intendedArtist = this.simplifyVideoText(intendedSong.artist || '');
                if (!intendedName
                    || this.simplifyVideoText(song.name || '') !== intendedName) {
                    return false;
                }
                return !intendedArtist
                    || this.simplifyVideoText(song.artist || '') === intendedArtist;
            },

            /** A favorite with contradictory video metadata must repair before lyrics use that video key. */
            itemAwaitsFavoriteVideoIdentityRepair(item) {
                const favorite = this.favorites?.[item.videoId];
                return !!favorite
                    && this.favoriteNeedsVideoIdentityRepair(favorite)
                    && this.songMatchesIntendedIdentity(item, favorite);
            },

            /**
             * Title words that describe the upload format rather than the
             * recording: a plain studio track's title is the song name plus
             * (at most) the artist and these words. Anything else left over
             * is a version signal - a live date, a venue, a festival, a
             * "(Solstice Version)" - even when no explicit live/cover
             * marker appears.
             */
            neutralTitleWords() {
                return new Set([
                    'official', 'video', 'audio', 'music', 'lyric', 'lyrics',
                    'visualizer', 'visualiser', 'hd', '4k', 'hq',
                    'remaster', 'remastered', 'stereo', 'mono', 'album',
                    // Connective filler carries no version information.
                    'a', 'an', 'the', 'at', 'in', 'on', 'of', 'and', 'from', 'with', 'by'
                ]);
            },

            /**
             * How many title words remain after removing the song name, the
             * artist, what the search itself asked for, and neutral format
             * words. 0 for "White Winter Hymnal" or "Artist - Song (OFFICIAL
             * VIDEO)"; positive for date-stamped concert uploads and renamed
             * re-recordings.
             * @param {string} simplifiedTitle @param {string} songName
             * @param {string} artist @param {string} requested
             */
            countExtraneousTitleWords(simplifiedTitle, songName, artist, requested) {
                const known = new Set([
                    ...songName.split(' '),
                    ...artist.split(' '),
                    ...requested.split(' '),
                    ...this.neutralTitleWords()
                ]);
                return simplifiedTitle.split(' ').filter(word => word && !known.has(word)).length;
            },

            /**
             * How much this search result looks like the original studio
             * recording of the requested song. Signals, not guesses:
             * the video must actually BE the requested song (its title
             * contains the song name - the dominant term, so an artist's
             * official upload of a DIFFERENT song can never outrank the
             * right track), auto-generated album tracks ("Provided to
             * YouTube by" / " - Topic") are the studio version by
             * construction, Vevo/official uploads are next best,
             * live/cover/remix/reaction markers are strong negatives unless
             * the request asked for them, leftover title words (dates,
             * venues, version names) score down, and a result that names
             * neither the artist in its channel nor its title is likely
             * someone else's recording of the song.
             * @param {YouTubeVideoCandidate} video
             * @param {{ searchTerm?: string, artist?: string, name?: string }} context
             */
            scoreVideoCandidate(video, context) {
                const title = String(video.title || '');
                const channel = String(video.channelTitle || '');
                const simplify = (/** @type {string} */ value) => this.simplifyVideoText(value);

                // Marker words inside the song's own name ("Cover Me Up",
                // "Live and Let Die") are not version requests: strip the
                // name before reading what the search itself asked for.
                const songName = simplify(context.name || '');
                const requested = songName
                    ? simplify(context.searchTerm || '').replace(songName, ' ')
                    : simplify(context.searchTerm || '');
                let score = 0;

                for (const marker of this.unwantedVersionMarkers()) {
                    if (!marker.test(title)) continue;
                    // An explicitly requested version dominates: "shins live
                    // kexp" must rank live recordings above the studio track
                    // channel signals would otherwise prefer.
                    score += marker.test(requested) ? 1.2 : -0.6;
                }

                // The strongest studio signal in the data: YouTube's own
                // auto-generated album track (detected by the proxy).
                if (video.isAlbumTrack) score += 0.6;
                if (/- topic$/i.test(channel.trim())) score += 0.5;
                if (/vevo/i.test(channel)) score += 0.35;
                if (/official audio/i.test(title)) score += 0.3;
                else if (/official (music )?video/i.test(title)) score += 0.2;

                const artist = simplify(context.artist || '');
                if (artist) {
                    if (simplify(channel).includes(artist)) score += 0.2;
                    else if (!simplify(title).includes(artist)) score -= 0.3;
                }

                if (songName) {
                    const simplifiedTitle = simplify(title);
                    if (simplifiedTitle.includes(songName)) {
                        score += 0.5;
                        const extraneous = this.countExtraneousTitleWords(simplifiedTitle, songName, artist, requested);
                        score -= Math.min(extraneous * 0.15, 0.45);
                    } else {
                        // Not the requested song. Outweighs every positive
                        // channel/format signal a wrong-song upload can earn.
                        score -= 1.0;
                    }
                }

                // A known song is a few minutes long: a 12-minute-plus hit
                // for it is a full set, album, or compilation, not the track.
                if (songName && Number(video.durationSeconds) > 720) score -= 0.4;
                return score;
            },

            /**
             * Reject results that do not identify a requested named song,
             * then order eligible recordings studio-version-first (stable:
             * the proxy's relevance order breaks ties).
             * @param {YouTubeVideoCandidate[]} videos
             * @param {{ searchTerm?: string, artist?: string, name?: string }} context
             */
            rankYouTubeResults(videos, context) {
                return videos
                    .filter(video => this.videoMatchesRequestedSong(video, context))
                    .map((video, index) => ({ video, index, score: this.scoreVideoCandidate(video, context) }))
                    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
                    .map(entry => entry.video);
            },

            async searchYouTubeCandidates(query, context = {}) {
                // Use server-side proxy (proxy.php) which calls Piped/Invidious directly
                // Server-side avoids CORS issues and doesn't need third-party CORS proxies
                const proxyUrl = `proxy.php?q=${encodeURIComponent(query)}`;

                this.addMessage('claude', 'Search', `Searching for: ${query}`);

                let data;
                try {
                    const response = await fetch(proxyUrl);

                    if (!response.ok) {
                        const errorData = await response.json().catch(() => ({}));
                        const errorMsg = errorData.error || `HTTP ${response.status}`;
                        this.addMessage('error', 'Search Failed', errorMsg);
                        throw new Error(`Search failed: ${errorMsg}`);
                    }

                    data = await response.json();
                } catch (error) {
                    const cached = window.PlayerHistoryDB ? await window.PlayerHistoryDB.getYouTubeSearch(query) : null;
                    if (cached && Array.isArray(cached.results)) {
                        this.addMessage('claude', 'Search Cache', `Using cached YouTube results for: ${query}`);
                        data = { results: cached.results, source: cached.source || 'cache', instance: cached.instance || 'indexeddb-cache' };
                    } else {
                        throw error;
                    }
                }

                // Check for error response
                if (data.error) {
                    this.addMessage('error', 'Search Error', data.error);
                    throw new Error(data.error);
                }

                // Get results from our standardized proxy response
                const results = data.results || [];
                if (window.PlayerHistoryDB && results.length > 0) {
                    window.PlayerHistoryDB.recordYouTubeSearch(query, results, {
                        source: data.source || '',
                        instance: data.instance || ''
                    });
                }

                const searchContext = { searchTerm: query, ...context };
                const videos = this.rankYouTubeResults(
                    results
                        .filter(result => result.videoId)
                        .map(result => this.formatYouTubeResult(result)),
                    searchContext
                );
                if (videos.length === 0) {
                    this.addMessage('claude', 'No Results', `No videos found for: ${query}`);
                }
                return videos;
            },

            async searchYouTube(query, context = {}) {
                const searchContext = { searchTerm: query, ...context };
                const videos = await this.searchYouTubeCandidates(query, context);
                if (videos.length === 0) return null;
                // Every candidate already passed song identity. Ranking
                // chooses the preferred recording; the retry chain then
                // excludes unrequested versions and other poor matches.
                const [firstVideo, ...rankedRest] = videos;
                const alternateVideos = rankedRest.filter(video =>
                    this.scoreVideoCandidate(video, searchContext) >= 0);
                this.addMessage('claude', 'Found', firstVideo.title);
                return {
                    ...firstVideo,
                    alternateVideos
                };
            },

            formatYouTubeResult(video) {
                return {
                    videoId: video.videoId,
                    title: video.title || 'Unknown',
                    channelTitle: video.channelTitle || 'Unknown Artist',
                    duration: this.formatSeconds(video.duration),
                    durationSeconds: Number(video.duration) || 0,
                    isAlbumTrack: !!video.isAlbumTrack
                };
            },

            formatSeconds(totalSeconds) {
                if (!totalSeconds || isNaN(totalSeconds)) return '--:--';
                const hours = Math.floor(totalSeconds / 3600);
                const minutes = Math.floor((totalSeconds % 3600) / 60);
                const seconds = totalSeconds % 60;

                if (hours > 0) {
                    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
                }
                return `${minutes}:${seconds.toString().padStart(2, '0')}`;
            },

            // One data line per song - every datum in a fixed slot on the
            // SAME line, including the AI note when Notes is on:
            //   [star][lyric marker] Name  Artist - Year - Album - note  3:59 [x]
            // Star + lyric marker sit in a padded leading gutter so a near
            // miss on the star favorites instead of starting the song.
            playlistItemRowHtml(item) {
                const isFav = this.isFavorite(item.videoId);
                const marker = this.lyricsRowMarker(item);
                const videoId = escapeHtml(item.videoId);
                const markerAria = escapeHtml(marker.aria);
                const name = escapeHtml(item.name);
                return `<div class="playlist-row" data-item-id="${item.id}" data-video-id="${videoId}">`
                    + `<div class="playlist-row-leading">`
                    + `<button class="favorite-btn ${isFav ? 'favorited' : ''}" type="button" data-video-id="${videoId}" aria-pressed="${isFav}" aria-label="${isFav ? 'Unstar' : 'Star'} ${name}">${isFav ? '\u2605' : '\u2606'}</button>`
                    + `<button class="lyrics-row-btn ${marker.className}" type="button" data-item-id="${item.id}" aria-label="${markerAria}" title="${markerAria}">${marker.label}</button>`
                    + `</div>`
                    + `<span class="playlist-song-name">${name}</span>`
                    + `<span class="playlist-row-meta"><span class="playlist-song-artist">${escapeHtml(item.artist)}</span>${item.year ? `<span class="playlist-song-year">${escapeHtml(item.year)}</span>` : ''}${item.album ? `<span class="playlist-song-album">${escapeHtml(item.album)}</span>` : ''}${item.comment ? `<span class="playlist-song-comment" title="${escapeHtml(item.comment)}">${escapeHtml(item.comment)}</span>` : ''}</span>`
                    + `<span class="playlist-song-duration">${escapeHtml(item.duration || '--:--')}</span>`
                    + `<button class="playlist-remove-btn" type="button" aria-label="Remove ${name} from playlist">\u2715</button>`
                    + `</div>`;
            },

            bindPlaylistRowEvents(playlistBody) {
                if (playlistRowEventBody === playlistBody && playlistRowEventOwner === this) return;
                if (playlistRowEventBody && playlistRowEventHandler) {
                    playlistRowEventBody.removeEventListener('click', playlistRowEventHandler);
                }

                playlistRowEventBody = playlistBody;
                playlistRowEventOwner = this;
                playlistRowEventHandler = (event) => {
                    const target = /** @type {HTMLElement} */ (event.target);
                    const row = /** @type {HTMLElement | null} */ (target.closest('.playlist-row'));
                    if (!row || !playlistBody.contains(row)) return;
                    const itemId = Number(row.dataset.itemId);
                    const item = this.playlist.find(entry => entry.id === itemId);
                    if (!item) return;

                    if (target.closest('.favorite-btn')) {
                        event.stopPropagation();
                        this.toggleSongFavorite(item);
                        return;
                    }
                    if (target.closest('.lyrics-row-btn')) {
                        event.stopPropagation();
                        void this.showLyricsForItem(item);
                        return;
                    }
                    if (target.closest('.playlist-remove-btn')) {
                        event.stopPropagation();
                        this.removePlaylistItem(item.id);
                        return;
                    }
                    if (target.closest('button, .playlist-row-leading')) {
                        event.stopPropagation();
                        return;
                    }
                    void this.playVideo(item);
                };
                playlistBody.addEventListener('click', playlistRowEventHandler);
            },

            addPlaylistItemsToDOM(items) {
                if (items.length === 0) return;
                const playlistBody = document.getElementById('playlistBody');
                const markup = items.map(item => this.playlistItemRowHtml(item)).join('');
                this.bindPlaylistRowEvents(playlistBody);
                playlistBody.insertAdjacentHTML('beforeend', markup);

                // YouTube iframes are created on first play. Creating one for
                // every playlist row up front is expensive on mobile and can
                // leave hidden players stuck before onReady fires.
            },

            removePlaylistItem(itemId) {
                const index = this.playlist.findIndex(entry => entry.id === itemId);
                if (index < 0) return;

                const item = this.playlist[index];
                const wasCurrent = this.currentPlayingId === itemId;
                const wasActivelyPlaying = wasCurrent && this.isPlaying && !this.isPaused;
                if (wasCurrent) {
                    this.stopPlayback();
                }

                this.playlist.splice(index, 1);
                this.playback.pruneShuffleState(new Set(this.playlist.map(entry => entry.id)));
                const row = document.querySelector(`.playlist-row[data-item-id="${itemId}"]`);
                if (row) row.remove();
                this.youtubeAlternateResults.delete(itemId);
                if (this.currentLyricsItemId === itemId) {
                    this.currentLyricsItemId = null;
                    this.renderLyricsStateForItem(null);
                }

                if (this.playlist.length === 0) {
                    this.clearPlaylist();
                    this.updateStatus('Removed last song; playlist cleared');
                    return;
                }

                if (index < this.currentPlaylistIndex) {
                    this.currentPlaylistIndex--;
                } else if (index === this.currentPlaylistIndex) {
                    // The cursor slides onto the song that took this slot;
                    // playback continues with the next song the list shows.
                    this.currentPlaylistIndex = Math.min(index, this.playlist.length - 1);
                    const nextShown = this.playlistIndexInView(index - 1, 1);
                    if (wasActivelyPlaying && nextShown >= 0) {
                        this.currentPlaylistIndex = nextShown;
                        void this.playVideo(this.playlist[nextShown]);
                    } else if (wasCurrent) {
                        this.updateNowPlaying(null);
                    }
                }

                this.updatePlaylistLabel();
                if (this.isPlaylistViewFiltered()) this.applyPlaylistFilter();
                this.persistPlaylist();
                this.updateStatus(`Removed: ${this.truncateForStatus(this.describePlaylistItem(item), 80)}`);
            },

            createPlaylistPlayer(item) {
                if (this.playback.ready && this.playback.player) {
                    this.playback.setActiveItem(item.id);
                    return;
                }

                // Mount the single reused player outside the tabbed workspace
                // panes so switching mobile tabs never hides its ancestor.
                const playerHost = document.getElementById('youtubePlayerHost');
                if (!playerHost) {
                    throw new Error('youtubePlayerHost element is missing');
                }
                let playerDiv = document.getElementById('active-youtube-player');
                if (!playerDiv) {
                    playerDiv = document.createElement('div');
                    playerDiv.id = 'active-youtube-player';
                    playerDiv.className = 'youtube-player';
                    playerDiv.style.display = 'none';
                    playerHost.appendChild(playerDiv);
                }

                // Create readiness promise before player construction
                const playerId = 'active-youtube-player';
                let readyResolve;
                const readyPromise = new Promise(resolve => { readyResolve = resolve; });
                this.playerReadyPromises.clear();
                this.playerReadyPromises.set(item.id, { promise: readyPromise, resolve: readyResolve });
                this.playback.setActiveMedia(item.id, item.videoId);
                const settleReady = (result) => {
                    const entry = this.playerReadyPromises.get(item.id);
                    if (!entry || entry.settled) return;
                    entry.settled = true;
                    entry.resolve(result);
                };

                const createPlayer = () => {
                    if (typeof YT === 'undefined' || typeof YT.Player === 'undefined') {
                        console.error('YouTube API not loaded yet');
                        settleReady({ ok: false, error: 'YouTube API not loaded' });
                        return;
                    }

                    const playerElement = document.getElementById(playerId);
                    if (!playerElement) {
                        console.error('Player element not found:', playerId);
                        settleReady({ ok: false, error: `Player element not found: ${playerId}` });
                        return;
                    }

                    try {
                        const player = new YT.Player(playerId, /** @type {YT.PlayerOptions} */ ({
                            height: '200',
                            width: '100%',
                            videoId: item.videoId,
                            playerVars: {
                                autoplay: 0,
                                controls: 1,
                                enablejsapi: 1,
                                modestbranding: 1,
                                origin: window.location.origin,
                                playsinline: 1,
                                widget_referrer: window.location.origin,
                                rel: 0
                            },
                            events: {
                                onReady: (event) => {
                                    // Every tab defaults to the same output level.
                                    event.target.setVolume(AudioVolume.MEDIA_PERCENT);
                                    this.playback.markPlayerReady(event.target);
                                    PlayerLifecycle.recordYouTubeReady();
                                    settleReady({ ok: true, player: event.target });
                                },
                                onStateChange: (event) => {
                                    PlayerLifecycle.recordYouTubeState(event.data);
                                    this.noteListeningState(event.data);
                                    if (event.data === YT.PlayerState.PLAYING || event.data === YT.PlayerState.PAUSED
                                        || event.data === YT.PlayerState.ENDED) {
                                        this.playback.settleContinuationReload();
                                    }
                                    if (event.data === YT.PlayerState.BUFFERING || event.data === YT.PlayerState.PLAYING) {
                                        this.playback.markActiveVideoStarted(MediaSessionCore.getKeepAlivePauseCount());
                                    } else if (event.data === YT.PlayerState.PAUSED) {
                                        this.continueAfterBrowserPause();
                                    } else if (event.data === YT.PlayerState.ENDED) {
                                        // Auto-advance to next when video ends
                                        if (this.playback.shouldSuppressAutoAdvance()) {
                                            return;
                                        }
                                        this.playNext();
                                    }
                                },
                                onError: (event) => {
                                    console.error('Player error:', event.data);
                                    PlayerLifecycle.recordYouTubeError(event.data);
                                    const detail = this.describeYouTubePlayerError(event.data);
                                    const activeItem = this.playlist.find(candidate => candidate.id === this.playback.activeItemId) || item;
                                    const entry = this.playerReadyPromises.get(activeItem.id);
                                    const reportNow = !entry || entry.settled;
                                    settleReady({ ok: false, error: detail, errorCode: event.data });
                                    if (reportNow) {
                                        void this.reportPlayerLoadFailure(activeItem, { error: detail, errorCode: event.data });
                                    }
                                }
                            }
                        }));

                        // Hold the handle, but leave playback.ready false until
                        // onReady confirms it can be used (playVideo gates on it).
                        this.playback.player = player;
                    } catch (error) {
                        console.error('Error creating YouTube player:', error);
                        settleReady({ ok: false, error: error.message || String(error) });
                    }
                };

                // Wait a tick for the DOM to settle, then create the player on a
                // single deterministic readiness path: await the one shared
                // YouTube-API-ready promise, bounded by a timeout. No polling
                // loop and no parallel callback queue - exactly one mechanism
                // decides when the player is built.
                setTimeout(() => {
                    if (!document.getElementById(playerId)) {
                        return; // playlist cleared before we could create
                    }
                    const apiTimeout = new Promise(resolve => setTimeout(() => resolve('timeout'), YOUTUBE_API_TIMEOUT_MS));
                    Promise.race([this.ensureYouTubeApi(), apiTimeout]).then(() => {
                        if (!document.getElementById(playerId)) {
                            return; // playlist cleared while waiting
                        }
                        if (typeof YT === 'undefined' || typeof YT.Player === 'undefined') {
                            settleReady({ ok: false, error: `YouTube API did not load within ${YOUTUBE_API_TIMEOUT_MS / 1000}s` });
                            return;
                        }
                        createPlayer();
                    });
                }, DOM_SETTLE_DELAY_MS);
            },

            ensurePlaylistPlayer(item) {
                if (this.playback.ready && this.playback.player) {
                    this.playback.setActiveItem(item.id);
                    return;
                }

                if (this.playerReadyPromises.has(item.id)) {
                    return;
                }
                this.createPlaylistPlayer(item);
            },

            recreatePlaylistPlayer(item) {
                // The single player handle is reused; just repoint it at the new
                // item so the next play loads its (changed) video id.
                this.playback.setActiveItem(item.id);
            },

            /**
             * The sole owner of a YouTube identity change. Every live row
             * using the old video moves in one transaction; a favorite follows
             * the named-song intent with its original favoritedAt. Lyrics and
             * reports never cross the boundary: the new video resolves only
             * against its own persistent keys.
             * @param {string} oldVideoId
             * @param {YouTubeVideoCandidate} videoData
             * @param {{ relation: 'equivalent-recording' } | { relation: 'favorite-repair', intendedSong: Song }} transition
             * @returns {PlaylistItem[]}
             */
            transitionVideoIdentity(oldVideoId, videoData, transition) {
                if (!oldVideoId || !videoData?.videoId) {
                    throw new Error('transitionVideoIdentity requires old and new video IDs');
                }
                if (transition.relation !== 'equivalent-recording'
                    && transition.relation !== 'favorite-repair') {
                    throw new Error('transitionVideoIdentity requires an explicit identity relation');
                }
                if (transition.relation === 'favorite-repair' && !transition.intendedSong) {
                    throw new Error('Favorite repair requires an intended song');
                }
                // Equivalent-recording retries with the same key are no-ops.
                // Favorite repair may intentionally return the same video:
                // its stored raw metadata was stale, so refresh and unblock
                // lyric reconciliation even though the media key is unchanged.
                if (oldVideoId === videoData.videoId
                    && transition.relation === 'equivalent-recording') return [];

                const sharedIdentityItems = this.playlist.filter(item => item.videoId === oldVideoId);
                const affectedItems = sharedIdentityItems.filter(item =>
                    transition.relation === 'equivalent-recording'
                    || this.songMatchesIntendedIdentity(item, transition.intendedSong));

                const oldFavorite = this.favorites?.[oldVideoId];
                let replacement = null;
                if (oldFavorite) {
                    const existingTarget = replacement === null && videoData.videoId !== oldVideoId
                        ? this.favorites?.[videoData.videoId]
                        : null;
                    replacement = PlayerSongs.createFavorite({
                        ...(existingTarget || {}),
                        ...oldFavorite,
                        videoId: videoData.videoId,
                        title: videoData.title,
                        channelTitle: videoData.channelTitle,
                        duration: videoData.duration,
                        durationSeconds: videoData.durationSeconds
                    });
                    if (!replacement) {
                        throw new Error('Could not construct replacement favorite');
                    }
                    const earliestTimes = [
                        Number(oldFavorite.favoritedAt) || 0,
                        Number(existingTarget?.favoritedAt) || 0
                    ].filter(t => t > 0);
                    replacement.favoritedAt = earliestTimes.length > 0 ? Math.min(...earliestTimes) : oldFavorite.favoritedAt;
                    replacement.updatedAt = Date.now();
                    delete this.favorites[oldVideoId];
                    this.favorites[replacement.videoId] = replacement;
                    this.saveFavorites();
                    if (this.favoriteTombstones && oldVideoId !== replacement.videoId) {
                        this.favoriteTombstones[oldVideoId] = replacement.updatedAt;
                        delete this.favoriteTombstones[replacement.videoId];
                        PlayerStorage.saveFavoriteTombstones(this.favoriteTombstones);
                    }
                    this.markLibraryDirty?.();
                }

                for (const item of affectedItems) {
                    item.videoId = videoData.videoId;
                    item.title = videoData.title;
                    item.channelTitle = videoData.channelTitle;
                    item.duration = videoData.duration;
                    item.durationSeconds = Number(videoData.durationSeconds) || 0;
                    item.lyricsStatus = 'idle';
                    item.lyricsKind = 'none';
                    item.lyricsData = null;
                    item.lyricOffsetSeconds = 0;
                    this.refreshPlaylistRowVideo(item);
                    this.queueLyricsLookup(item);
                }
                if (oldFavorite) {
                    const affectedIds = new Set(affectedItems.map(item => item.id));
                    for (const item of sharedIdentityItems) {
                        if (!affectedIds.has(item.id)) this.refreshPlaylistRowFavorite(item);
                    }
                }

                const historySong = replacement || affectedItems[0];
                if (historySong && window.PlayerHistoryDB) {
                    window.PlayerHistoryDB.recordSong(historySong, `identity-${transition.relation}`);
                }

                if (this.songReportAnchorVideoId === oldVideoId) {
                    this.clearSongReportPlayback();
                }
                if (affectedItems.some(item => item.id === this.currentLyricsItemId)) {
                    const current = affectedItems.find(item => item.id === this.currentLyricsItemId) || null;
                    this.currentLyricsLineIndex = -1;
                    this.renderLyricsStateForItem(current);
                }
                this.persistPlaylist();
                return affectedItems;
            },

            refreshPlaylistRowFavorite(item) {
                const row = /** @type {HTMLElement | null} */ (document.querySelector(`[data-item-id="${item.id}"]`));
                if (!row) return;
                const favBtn = /** @type {HTMLElement | null} */ (row.querySelector('.favorite-btn'));
                if (!favBtn) return;
                favBtn.dataset.videoId = item.videoId;
                const favorited = this.isFavorite(item.videoId);
                favBtn.classList.toggle('favorited', favorited);
                favBtn.textContent = favorited ? '\u2605' : '\u2606';
                favBtn.setAttribute('aria-pressed', String(favorited));
                favBtn.setAttribute('aria-label', `${favorited ? 'Unstar' : 'Star'} ${item.name}`);
            },

            /**
             * Star or unstar one song. Every star control (row stars, the
             * now-playing star, Big Lyrics, voice) goes through here, so all
             * views of that song and the Favorites only view update together.
             * @param {Song} song
             * @returns {boolean} whether the song is starred now
             */
            toggleSongFavorite(song) {
                const starred = this.toggleFavorite(song.videoId, song);
                this.refreshFavoriteViews(song.videoId);
                const name = this.truncateForStatus(song.name || song.title || 'song', 80);
                const hidden = !starred && this.settings.playlistFavoritesOnly;
                this.updateStatus(starred
                    ? `Starred: ${name}`
                    : `Unstarred: ${name}${hidden ? ' - hidden by Favorites only' : ''}`);
                return starred;
            },

            /** The song the now-playing controls act on: the sounding one, else the selected one. */
            nowPlayingItem() {
                return this.playlist.find(entry => entry.id === this.currentPlayingId)
                    || this.currentPlaylistItem();
            },

            toggleNowPlayingFavorite() {
                const item = this.nowPlayingItem();
                if (!item) {
                    this.updateStatus('Play or select a song to star it');
                    return;
                }
                this.toggleSongFavorite(item);
            },

            /** @param {string} videoId */
            refreshFavoriteViews(videoId) {
                for (const item of this.playlist) {
                    if (item.videoId === videoId) this.refreshPlaylistRowFavorite(item);
                }
                this.updatePlaylistLabel();
                if (this.settings.playlistFavoritesOnly) this.applyPlaylistFilter();
            },

            updateNowPlayingStar() {
                const item = this.nowPlayingItem();
                const starred = !!item && this.isFavorite(item.videoId);
                for (const id of ['nowPlayingStarBtn', 'lyricsOverlayStarBtn']) {
                    const button = document.getElementById(id);
                    if (!(button instanceof HTMLButtonElement)) continue;
                    button.disabled = !item;
                    button.classList.toggle('favorited', starred);
                    button.textContent = starred ? '\u2605' : '\u2606';
                    button.setAttribute('aria-pressed', String(starred));
                    button.setAttribute('aria-label', starred ? 'Unstar this song' : 'Star this song');
                }
            },

            refreshPlaylistRowVideo(item) {
                const row = /** @type {HTMLElement | null} */ (document.querySelector(`[data-item-id="${item.id}"]`));
                if (!row) return;

                row.dataset.videoId = item.videoId;
                this.refreshPlaylistRowFavorite(item);

                // The new video starts unresolved; its chip shows that state.
                const lyricsBtn = row.querySelector('.lyrics-row-btn');
                if (lyricsBtn) {
                    const marker = this.lyricsRowMarker(item);
                    lyricsBtn.className = `lyrics-row-btn ${marker.className}`.trim();
                    lyricsBtn.textContent = marker.label;
                    lyricsBtn.setAttribute('aria-label', marker.aria);
                    lyricsBtn.setAttribute('title', marker.aria);
                }

                const durationEl = row.querySelector('.playlist-song-duration');
                if (durationEl) {
                    durationEl.textContent = item.duration || '--:--';
                }
            },

            describeYouTubePlayerError(code) {
                const numericCode = Number(code);
                switch (numericCode) {
                    case 2:
                        return 'YouTube player error 2: invalid video ID or player parameter';
                    case 5:
                        return 'YouTube player error 5: this video cannot be played in the HTML5 player';
                    case 100:
                        return 'YouTube player error 100: video removed, private, or not found';
                    case 101:
                    case 150:
                        return `YouTube player error ${numericCode}: owner disabled embedded playback`;
                    case 153:
                        return 'YouTube player error 153: missing referrer or client identity for the embed request';
                    default:
                        return `YouTube player error ${numericCode || code}`;
                }
            },

            playerLoadFailureInfo(failure) {
                if (typeof failure === 'object' && failure !== null) {
                    return {
                        detail: failure.error || failure.message || 'Unknown player load failure',
                        errorCode: Number(failure.errorCode) || null
                    };
                }

                const detail = failure || 'Unknown player load failure';
                const match = String(detail).match(/YouTube player error\s+(\d+)/i);
                const errorCode = match ? Number(match[1]) : null;
                return {
                    detail: errorCode ? this.describeYouTubePlayerError(errorCode) : detail,
                    errorCode
                };
            },

            shouldRetryWithAlternateVideo(errorCode) {
                return [5, 100, 101, 150].includes(Number(errorCode));
            },

            tryNextVideoResult(item, failure) {
                const { detail, errorCode } = this.playerLoadFailureInfo(failure);
                if (!this.shouldRetryWithAlternateVideo(errorCode)) {
                    return false;
                }

                const alternates = this.youtubeAlternateResults.get(item.id) || [];
                const nextVideo = alternates.shift();
                if (!nextVideo) {
                    return false;
                }
                if (alternates.length === 0) {
                    this.youtubeAlternateResults.delete(item.id);
                }

                const previousVideoId = item.videoId;
                const identityEquivalent = !!this.simplifyVideoText(item.name || '')
                    && this.videoMatchesRequestedSong(nextVideo, { name: item.name });
                if (!identityEquivalent) {
                    this.youtubeAlternateResults.delete(item.id);
                    return false;
                }
                this.addMessage('claude', 'Retrying video result',
                    `Track: ${this.describePlaylistItem(item)}\nSearch term: ${item.searchTerm || '(none)'}\nPrevious video ID: ${previousVideoId}\nReason: ${detail}\nNext video ID: ${nextVideo.videoId}\nNext title: ${nextVideo.title}`);
                const affectedItems = this.transitionVideoIdentity(previousVideoId, nextVideo, {
                    relation: 'equivalent-recording'
                });
                for (const affectedItem of affectedItems) {
                    this.recreatePlaylistPlayer(affectedItem);
                }
                return true;
            },

            describePlaylistItem(item) {
                const title = item.name || item.title || item.searchTerm || 'Unknown track';
                const artist = item.artist || item.channelTitle || '';
                return artist ? `${title} by ${artist}` : title;
            },

            waitForPlayerReady(item, timeoutMs = PLAYER_READY_TIMEOUT_MS) {
                const entry = this.playerReadyPromises.get(item.id);
                if (!entry) {
                    return Promise.resolve({ ok: false, error: 'No player readiness entry exists' });
                }

                const timeout = new Promise(resolve => {
                    setTimeout(() => {
                        resolve({ ok: false, error: `Player did not become ready within ${timeoutMs / 1000}s` });
                    }, timeoutMs);
                });

                return Promise.race([entry.promise, timeout]);
            },

            /**
             * Alternate video candidates only live in session memory, so a
             * playlist restored after a reload has none. When a video turns
             * out unplayable (embed disabled, removed), re-run the YouTube
             * search for the song's search term once and stock fresh
             * alternates, excluding the video that just failed.
             * @param {PlaylistItem} item
             * @returns {Promise<boolean>} whether alternates were stocked
             */
            async refreshAlternatesFromSearch(item) {
                if (!item.searchTerm) return false;
                if (this.alternateVideoSearchAttempts.has(item.id)) return false;
                this.alternateVideoSearchAttempts.add(item.id);
                const searchVideoId = item.videoId;
                try {
                    const videoData = await this.searchYouTube(item.searchTerm, { artist: item.artist || '', name: item.name || '' });
                    if (item.videoId !== searchVideoId) return false;
                    if (!videoData) return false;
                    const candidates = [videoData, ...(videoData.alternateVideos || [])]
                        .filter(video => video.videoId && video.videoId !== searchVideoId)
                        .map(video => {
                            const candidate = { ...video };
                            delete candidate.alternateVideos;
                            return candidate;
                        });
                    if (!candidates.length) return false;
                    this.youtubeAlternateResults.set(item.id, candidates);
                    this.addMessage('claude', 'Fresh video candidates', `${candidates.length} alternate video${candidates.length === 1 ? '' : 's'} for: ${this.describePlaylistItem(item)}`);
                    return true;
                } catch (error) {
                    // External search failure; the load-failure report stands.
                    return false;
                }
            },

            async reportPlayerLoadFailure(item, failure) {
                const description = this.describePlaylistItem(item);
                const { detail, errorCode } = this.playerLoadFailureInfo(failure);
                const failedVideoId = item.videoId;
                let retrying = this.tryNextVideoResult(item, failure);
                if (!retrying && this.shouldRetryWithAlternateVideo(errorCode)) {
                    this.updateStatus(`Finding an alternate video for: ${this.truncateForStatus(description, 80)}`);
                    if (await this.refreshAlternatesFromSearch(item)) {
                        if (item.videoId !== failedVideoId) return;
                        retrying = this.tryNextVideoResult(item, failure);
                    }
                }
                window.Telemetry?.record('player.play.failure', {
                    videoId: failedVideoId,
                    errorCode: errorCode ?? null,
                    retrying,
                    detail
                });
                if (retrying) {
                    this.updateStatus(`Retrying another video for: ${this.truncateForStatus(description, 80)}`);
                    void this.playVideo(item);
                    return;
                }

                this.addMessage('error', 'Player load failed', `Track: ${description}\nVideo ID: ${item.videoId}\nSearch term: ${item.searchTerm || '(none)'}\nReason: ${detail}`);
                this.updateStatus(`Player load failed: ${this.truncateForStatus(description, 80)}. Try next.`);
                if (this.settings.readClaudeResponse) {
                    this.speakText(`Player load failed for ${description}. Try next.`);
                }
            },

            async playVideo(item, options = {}) {
                this.ensurePlaylistPlayer(item);
                PlayerLifecycle.recordIntent('play-track');

                // Never pause the sounding video first: loading the next one
                // replaces it, and an explicit pause is what makes Chrome stop
                // the page's audio stream and report "paused" over Bluetooth.
                if (this.currentPlayingId && this.currentPlayingId !== item.id) {
                    document.querySelectorAll('#playlistBody .playlist-row').forEach(el => {
                        el.classList.remove('playing');
                    });
                }

                // Play new video. The player is only exposed once ready; until
                // then we fall through to the loading branch below.
                const player = this.playback.ready ? this.playback.player : null;
                if (player && typeof player.playVideo === 'function') {
                    try {
                        if (this.playback.activeVideoId !== item.videoId && typeof player.loadVideoById === 'function') {
                            this.playback.setActiveMedia(item.id, item.videoId);
                            this.playback.requestPlay(item.videoId);
                            player.loadVideoById(item.videoId);
                        } else {
                            this.playback.setActiveMedia(item.id, item.videoId);
                            // Starts the song over only from a stop; on a paused
                            // or sounding song it resumes, which is not a play.
                            const youtubeState = player.getPlayerState();
                            if (youtubeState === YT.PlayerState.UNSTARTED || youtubeState === YT.PlayerState.CUED
                                || youtubeState === YT.PlayerState.ENDED) {
                                this.playback.requestPlay(item.videoId);
                            }
                            player.playVideo();
                        }
                        this.playback.markPlaying(item.id);
                        if (!options.fromShuffleHistory) {
                            this.playback.recordShufflePlayed(item.id);
                        }

                        // Update playlist index
                        this.playback.currentPlaylistIndex = this.playlist.findIndex(song => song.id === item.id);

                        this.updateNowPlaying(item);
                        this.updateMediaSessionForItem(item);
                        this.resetSongReportForPlay(item);

                        this.currentLyricsItemId = item.id;
                        this.currentLyricsLineIndex = -1;
                        this.pruneRetainedLyricsData?.();
                        if (!this.lyricsPanelDismissed) {
                            this.setLyricsPanelVisible(true);
                        } else {
                            this.renderLyricsStateForItem(item);
                        }
                        void this.ensureLyricsForItem(item);

                        // Update UI to show which is playing in playlist
                        const itemEl = document.querySelector(`[data-item-id="${item.id}"]`);
                        if (itemEl) {
                            itemEl.classList.add('playing');
                        }

                        // Update play/pause button
                        this.updatePlayPauseButton();

                        // Start progress bar updates
                        this.startProgressUpdates();

                        // Log the play action; the status line gets fresh
                        // truth on every track so stale "Player loading"
                        // text can never outlive the load it described.
                        const songTitle = item.name || item.title || 'Unknown';
                        window.Telemetry?.record('player.play.start', {
                            videoId: item.videoId,
                            sourceKind: item.sourceKind || '',
                            title: songTitle
                        });
                        this.addMessage('user', 'Now Playing', `${songTitle}`);
                        this.updateStatus(`Playing: ${this.truncateForStatus(this.describePlaylistItem(item), 100)}`);
                        this.persistPlaylist();
                    } catch (e) {
                        console.error('Error playing video:', e);
                        window.Telemetry?.record('player.play.error', {
                            videoId: item.videoId,
                            error: e instanceof Error ? e.message : String(e)
                        });
                        this.logError('Playback Error', e);
                        this.updateStatus('Error playing video. Try again.');
                    }
                } else {
                    this.playback.markLoading();
                    const description = this.describePlaylistItem(item);
                    this.updateStatus(`Player loading: ${this.truncateForStatus(description, 100)}`);
                    this.addMessage('claude', 'Player loading', `Waiting for player: ${description}\nVideo ID: ${item.videoId}\nSearch term: ${item.searchTerm || '(none)'}`);
                    const loadingVideoId = item.videoId;
                    const ready = await this.waitForPlayerReady(item);
                    if (item.videoId !== loadingVideoId) {
                        return;
                    }
                    if (ready.ok) {
                        const readyPlayer = ready.player || this.playback.player;
                        if (readyPlayer) {
                            this.playback.markPlayerReady(readyPlayer);
                        }
                        return this.playVideo(item, options);
                    }
                    void this.reportPlayerLoadFailure(item, ready.error);
                }
            },

            favoriteNeedsVideoIdentityRepair(favorite) {
                return !!this.simplifyVideoText(favorite?.name || '')
                    && !this.videoMatchesRequestedSong(favorite, { name: favorite.name });
            },

            /**
             * Repair only favorites whose stored YouTube title contradicts
             * their named song. Valid favorites perform no YouTube request.
             * Work is bounded by the normal keyless-search worker pool and is
             * intentionally not awaited by startup.
             * @returns {number} repair candidates scheduled
             */
            healSavedFavoriteVideoIdentities() {
                const repairs = Object.entries(this.favorites)
                    .filter(([, favorite]) => this.favoriteNeedsVideoIdentityRepair(favorite))
                    .map(([videoId, favorite], index) => ({
                        index,
                        videoId,
                        favorite,
                        song: {
                            ...favorite,
                            searchTerm: favorite.searchTerm
                                || [favorite.artist, favorite.name].filter(Boolean).join(' ')
                        }
                    }))
                    .filter(entry => !!entry.song.searchTerm);
                if (repairs.length === 0) return 0;

                const validSongs = repairs.map(entry => ({ song: entry.song, index: entry.index }));
                void this.searchSongsWithConcurrency(validSongs, {
                    onResult: ({ index, videoData, error }) => {
                        const repair = repairs.find(entry => entry.index === index);
                        if (!repair || error || !videoData) return;
                        if (this.favorites[repair.videoId] !== repair.favorite) return;
                        if (!this.videoMatchesRequestedSong(videoData, { name: repair.favorite.name })) return;

                        const affectedItems = this.transitionVideoIdentity(repair.videoId, videoData, {
                            relation: 'favorite-repair',
                            intendedSong: repair.favorite
                        });
                        if (affectedItems.length === 0) {
                            const backfill = PlayerSongs.createPlaylistItem(this.favorites[videoData.videoId], {
                                sourceKind: 'backfill',
                                sourceLabel: 'Favorite identity repair'
                            });
                            if (backfill) this.queueLyricsLookup(backfill);
                        }
                    }
                });
                return repairs.length;
            },

            /**
             * The now-playing card's song line, star, and seek scale follow
             * the sounding (or selected) song. `null` means nothing selected.
             * @param {PlaylistItem | null} item
             */
            updateNowPlaying(item) {
                const identity = document.getElementById('transportBarInfo');
                const shareSongBtn = /** @type {HTMLButtonElement | null} */ (
                    document.getElementById('shareSongBtn')
                );

                if (identity) {
                    if (item) {
                        const name = document.createElement('span');
                        name.className = 'now-playing-name';
                        name.textContent = item.name || item.title || 'Unknown song';
                        const detail = document.createElement('span');
                        detail.className = 'now-playing-detail';
                        detail.textContent = [item.artist || item.channelTitle, item.year]
                            .map(part => String(part || '').trim())
                            .filter(Boolean)
                            .join(' \u00b7 ');
                        identity.replaceChildren(name, detail);
                    } else {
                        identity.textContent = 'Press Play to start';
                    }
                }
                if (shareSongBtn) shareSongBtn.disabled = !item;
                // A different song starts its scale at 0 from its catalog
                // duration; the player's own clock refines it on the next render.
                const videoId = item ? item.videoId : '';
                if (videoId !== this.seekScaleVideoId) {
                    this.seekScaleVideoId = videoId;
                    this.renderSeekPosition(0, item ? item.durationSeconds : 0);
                }
                // Song change or clear: the bar lyric belongs to the previous
                // song until this song's synced position writes its own. A
                // re-render of the same row (shuffle, sort) keeps its rows.
                const rowId = item ? item.id : null;
                if (rowId !== this.nowPlayingRowId) {
                    this.nowPlayingRowId = rowId;
                    this.resetTransportBarText(item);
                }
                this.updateBigLyricsAvailability();
                this.updateFirstLyricButton();
                this.updateSongReportControls();
                this.updateNowPlayingStar();
            },

            /** Bring the current song's row into view (the bar's song line). */
            scrollToCurrentSong() {
                const item = this.playlist.find(entry => entry.id === this.currentPlayingId)
                    || this.currentPlaylistItem();
                if (!item) return;
                this.setWorkspaceView?.('queue');
                const row = document.querySelector(`.playlist-row[data-item-id="${item.id}"]`);
                if (!row) return;
                row.scrollIntoView({ behavior: 'smooth', block: 'center' });
            },

            updateMediaSessionForItem(item) {
                if (!item) return;

                // Stable song identity is a separate channel from the lyric
                // title. A changed videoId is a real media boundary; lyric
                // lines within it are not.
                this.nowPlayingShowsText = false;
                // Every play intent must wait for a fresh YouTube sample.
                // This also covers a one-song playlist looping the same id.
                MediaSessionCore.clearPosition();
                MediaSessionCore.setTrackIdentity({
                    id: item.videoId,
                    title: item.name || item.title || 'Unknown song',
                    artist: this.describeNowPlayingArtist(item),
                    album: item.album || '',
                    artwork: [{
                        src: `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`,
                        sizes: '480x360',
                        type: 'image/jpeg'
                    }]
                });
                // A new play intent starts at song identity, even when the
                // same videoId is replayed after its previous final lyric.
                MediaSessionCore.clearDisplayLine();
                MediaSessionCore.clearSecondaryDisplayLine();
                MediaSessionCore.setPlaybackState('playing');
                if (!this.mediaActionHandlersSet) {
                    this.mediaActionHandlersSet = true;
                    MediaSessionCore.setActionHandlers([
                        ['play', () => this.playPlaylist()],
                        ['pause', () => this.pausePlayback()],
                        ['previoustrack', () => this.playPrevious()],
                        ['nexttrack', () => this.playNext()],
                        ['seekbackward', details => this.seekBy(-(details.seekOffset || 10))],
                        ['seekforward', details => this.seekBy(details.seekOffset || 10)],
                        ['seekto', details => {
                            if (typeof details.seekTime === 'number') {
                                this.seekToTime(details.seekTime);
                            }
                        }]
                    ]);
                }
            },

            stopPlayback() {
                if (!this.currentPlayingId) return;
                PlayerLifecycle.recordIntent('stop');
                const player = this.playback.player;
                if (player && typeof player.stopVideo === 'function') {
                    try {
                        this.playback.suppressAutoAdvanceFor(1500);
                        player.stopVideo();
                    } catch (e) {
                        console.error('Error stopping video:', e);
                    }
                }
                this.playback.markStopped();
                this.nowPlayingShowsText = false;
                MediaSessionCore.clearTrack();
                this.updatePlayPauseButton();
                this.stopProgressUpdates();
                this.updateProgressBar(0, this.seekScaleDuration || 0);
            },

            playPlaylist() {
                if (this.playlist.length === 0) {
                    this.updateStatus('Playlist is empty');
                    return;
                }

                if (this.isPaused && this.currentPlayingId) {
                    // Resume current
                    const player = this.playback.player;
                    if (player && typeof player.playVideo === 'function') {
                        const currentItem = this.playlist.find(item => item.id === this.currentPlayingId) || null;
                        PlayerLifecycle.recordIntent('resume');
                        player.playVideo();
                        this.playback.markPlaying(this.playback.currentPlayingId);
                        MediaSessionCore.setPlaybackState('playing');
                        this.updatePlayPauseButton();
                        this.startProgressUpdates();
                        this.updateListeningTextPosition(this.currentPlaybackTime());
                        if (currentItem) {
                            this.currentPlaylistIndex = this.playlist.findIndex(item => item.id === currentItem.id);
                            this.currentLyricsItemId = currentItem.id;
                            this.renderLyricsStateForItem(currentItem);
                            void this.ensureLyricsForItem(currentItem);
                        }
                    }
                } else {
                    // Continue from the selected song when the list shows
                    // it; otherwise start at a random shown song when Shuffle
                    // is on, or the next shown song linearly.
                    const selected = this.currentPlaylistItem();
                    const selectedShown = !!selected && this.itemPassesPlaylistView(selected);
                    if (!selectedShown && this.settings?.shufflePlayback) {
                        this.stepPlaylist(1);
                        return;
                    }
                    const startIndex = selectedShown
                        ? this.currentPlaylistIndex
                        : this.playlistIndexInView(this.currentPlaylistIndex, 1);
                    if (startIndex < 0) {
                        this.updateStatus('No songs shown - press Show all to play the rest');
                        return;
                    }
                    this.currentPlaylistIndex = startIndex;
                    this.playVideo(this.playlist[startIndex]);
                }
            },

            pausePlayback() {
                if (this.currentPlayingId) {
                    const player = this.playback.player;
                    if (player && typeof player.pauseVideo === 'function') {
                        PlayerLifecycle.recordIntent('pause');
                        player.pauseVideo();
                        // Freeze the receiver at the real YouTube position
                        // before stopping the deadline clock.
                        this.renderPlaybackPosition();
                        this.playback.markPaused();
                        MediaSessionCore.setPlaybackState('paused');
                        this.updatePlayPauseButton();
                        this.stopProgressUpdates();
                    }
                }
            },

            /**
             * Chrome on Android pauses a playing video when its page is
             * hidden, and pauses that same media player again whenever
             * script resumes it; only a tap inside the video's own frame
             * (the cross-origin YouTube iframe, out of this page's reach)
             * exempts it. A media player created while the page is hidden
             * is exempt, so loading the same video again at the paused
             * position continues the song in the background after about
             * two seconds of silence. Once per hidden period, so a pause
             * that keeps coming back cannot turn into a reload loop. Chrome
             * leaves audio-only media playing, so a keep-alive paused since
             * the video started means the OS took audio focus (a call,
             * another app playing), and that pause stands.
             */
            continueAfterBrowserPause() {
                const playback = this.playback;
                if (!playback.isPlaying || !playback.activeVideoStarted
                    || document.visibilityState !== 'hidden') return;
                const keepAlive = MediaSessionCore.getKeepAliveState();
                if (keepAlive !== 'playing') {
                    PlayerLifecycle.recordBackgroundContinuation('declined', { reason: `keep-alive-${keepAlive}` });
                    return;
                }
                if (MediaSessionCore.getKeepAlivePauseCount() !== playback.keepAlivePausesAtHide) {
                    PlayerLifecycle.recordBackgroundContinuation('declined', { reason: 'keep-alive-interrupted' });
                    return;
                }
                if (playback.backgroundContinuationUsed) {
                    PlayerLifecycle.recordBackgroundContinuation('declined', { reason: 'already-continued-this-hidden-period' });
                    return;
                }
                const player = playback.player;
                const position = player.getCurrentTime();
                playback.markBackgroundContinuation();
                PlayerLifecycle.recordBackgroundContinuation('reloaded', {});
                player.loadVideoById(playback.activeVideoId, position);
            },

            togglePlayPause() {
                if (this.isPlaying && !this.isPaused) {
                    this.pausePlayback();
                } else {
                    this.playPlaylist();
                }
            },

            // Next/Previous (buttons, media keys, voice, and auto-advance at a
            // song's end) move through the songs the list shows, wrapping at
            // either end.
            playNext() {
                return this.stepPlaylist(1);
            },

            playPrevious() {
                return this.stepPlaylist(-1);
            },

            /**
             * @param {1 | -1} direction
             * @returns {boolean} whether a song started
             */
            stepPlaylist(direction) {
                if (this.playlist.length === 0) return false;
                if (!this.settings?.shufflePlayback) {
                    const index = this.playlistIndexInView(this.currentPlaylistIndex, direction);
                    if (index < 0) {
                        this.updateStatus('No songs shown - press Show all to play the rest');
                        return false;
                    }
                    this.currentPlaylistIndex = index;
                    this.playVideo(this.playlist[index]);
                    return true;
                }

                const shownItems = this.playlist.filter(item => this.itemPassesPlaylistView(item));
                if (shownItems.length === 0) {
                    this.updateStatus('No songs shown - press Show all to play the rest');
                    return false;
                }
                if (shownItems.length === 1) {
                    const target = shownItems[0];
                    this.currentPlaylistIndex = this.playlist.indexOf(target);
                    this.playVideo(target);
                    return true;
                }

                this.playback.pruneShuffleState(new Set(this.playlist.map(item => item.id)));
                const shownById = new Map(shownItems.map(item => [item.id, item]));
                const currentId = this.currentPlayingId ?? this.currentPlaylistItem()?.id ?? null;
                if (this.playback.shuffleHistoryIds.length === 0 && currentId !== null && shownById.has(currentId)) {
                    this.playback.recordShufflePlayed(currentId);
                }

                /** @param {boolean} fromBack */
                const drawFromDeck = (fromBack) => {
                    this.playback.shuffleQueueIds = this.playback.shuffleQueueIds.filter(
                        id => shownById.has(id) && id !== currentId
                    );
                    if (this.playback.shuffleQueueIds.length === 0) {
                        this.playback.shuffleQueueIds = shuffleArrayInPlace(
                            shownItems.map(item => item.id).filter(id => id !== currentId)
                        );
                    }
                    return fromBack
                        ? this.playback.shuffleQueueIds.pop()
                        : this.playback.shuffleQueueIds.shift();
                };

                if (direction === 1) {
                    const history = this.playback.shuffleHistoryIds;
                    for (let i = this.playback.shuffleHistoryCursor + 1; i < history.length; i++) {
                        const candidateId = history[i];
                        const target = candidateId !== currentId ? shownById.get(candidateId) : undefined;
                        if (target) {
                            this.playback.shuffleHistoryCursor = i;
                            this.currentPlaylistIndex = this.playlist.indexOf(target);
                            this.playVideo(target, { fromShuffleHistory: true });
                            return true;
                        }
                    }
                    const nextId = drawFromDeck(false);
                    const target = nextId !== undefined ? shownById.get(nextId) : undefined;
                    if (!target) return false;
                    this.currentPlaylistIndex = this.playlist.indexOf(target);
                    this.playVideo(target);
                    return true;
                }

                const history = this.playback.shuffleHistoryIds;
                for (let i = this.playback.shuffleHistoryCursor - 1; i >= 0; i--) {
                    const candidateId = history[i];
                    const target = candidateId !== currentId ? shownById.get(candidateId) : undefined;
                    if (target) {
                        this.playback.shuffleHistoryCursor = i;
                        this.currentPlaylistIndex = this.playlist.indexOf(target);
                        this.playVideo(target, { fromShuffleHistory: true });
                        return true;
                    }
                }
                const prevId = drawFromDeck(true);
                const target = prevId !== undefined ? shownById.get(prevId) : undefined;
                if (!target) return false;
                this.playback.shuffleHistoryIds.unshift(target.id);
                if (this.playback.shuffleHistoryIds.length > 500) {
                    this.playback.shuffleHistoryIds.pop();
                }
                this.playback.shuffleHistoryCursor = 0;
                this.currentPlaylistIndex = this.playlist.indexOf(target);
                this.playVideo(target, { fromShuffleHistory: true });
                return true;
            },

            /** @param {number} seconds positive = forward, negative = back */
            seekBy(seconds) {
                if (!this.currentPlayingId) return;
                const player = this.playback.player;
                if (player && typeof player.getCurrentTime === 'function' && typeof player.seekTo === 'function') {
                    try {
                        const currentTime = player.getCurrentTime();
                        player.seekTo(Math.max(0, currentTime + seconds), true);
                        this.resyncProgressClock();
                    } catch (e) {
                        console.error('Error seeking:', e);
                    }
                }
            },

            /**
             * Jump to just before the first timed lyric line of the
             * current song. No-op when the playing item has no synced lines.
             */
            seekToFirstLyric() {
                if (!this.currentPlayingId) return;
                const item = this.currentPlaylistItem();
                if (!item || !this.itemHasTimedLyrics(item) || !item.lyricsData) return;
                const firstLine = item.lyricsData.syncedLines.find(line => String(line.text || '').trim());
                if (!firstLine) return;
                // First sung moment is the file timestamp shifted by the
                // per-song lyric offset (positive offset = lyrics delayed).
                const seekAt = firstLine.time - this.lyricOffsetForItem(item) - FIRST_LYRIC_LEAD_SECONDS;
                const player = this.playback.player;
                if (player && typeof player.seekTo === 'function') {
                    try {
                        player.seekTo(Math.max(0, seekAt), true);
                        this.resyncProgressClock();
                    } catch (e) {
                        console.error('Error seeking to first lyric:', e);
                    }
                }
            },

            /**
             * "1st lyric" acts only while the playing track has timed lyrics;
             * otherwise it stays in place, disabled, so the row never reflows.
             */
            updateFirstLyricButton() {
                const item = this.currentPlaylistItem();
                const usable = !!this.currentPlayingId && !!item && this.itemHasTimedLyrics(item)
                    && item.id === this.currentPlayingId;
                const btn = /** @type {HTMLButtonElement | null} */ (document.getElementById('transportFirstLyricBtn'));
                if (btn) btn.disabled = !usable;
            },

            fastForward() {
                this.seekBy(SEEK_JUMP_SECONDS);
            },

            rewind() {
                this.seekBy(-SEEK_JUMP_SECONDS);
            },

            updateTransportPauseLabel() {
                this.updatePlayPauseButton();
            },

            restartCurrentTrack() {
                if (this.currentPlayingId) {
                    const player = this.playback.player;
                    if (player && typeof player.seekTo === 'function') {
                        player.seekTo(0, true);
                        const item = this.playingPlaylistItem();
                        if (item) this.resetSongReportForPlay(item);
                        this.resyncProgressClock();
                    }
                }
            },

            /**
             * Both play/pause buttons (now-playing card, Big Lyrics) carry both
             * icons; CSS shows one. The position buttons act on a loaded song
             * only, so they are disabled (in place) until one is.
             */
            updatePlayPauseButton() {
                const playing = this.isPlaying && !this.isPaused;
                for (const id of ['transportPlayPauseBtn', 'lyricsTransportPause']) {
                    const button = document.getElementById(id);
                    if (!button) continue;
                    button.classList.toggle('is-playing', playing);
                    button.setAttribute('aria-label', playing ? 'Pause' : 'Play');
                }
                for (const id of SEEK_BUTTON_IDS) {
                    const button = /** @type {HTMLButtonElement | null} */ (document.getElementById(id));
                    if (button) button.disabled = !this.currentPlayingId;
                }
            },

            /**
             * Empty the working playlist and its playback machinery (rows,
             * the reused YouTube player, lyric state) WITHOUT hiding the
             * player surfaces - the piece a replace-on-new-search reuses.
             */
            clearPlaylistItems() {
                // The player is destroyed below without reporting a last state.
                this.endListeningSpan();
                // Stop any playing video
                if (this.currentPlayingId) {
                    const player = this.playback.player;
                    if (player && typeof player.stopVideo === 'function') {
                        try {
                            this.playback.suppressAutoAdvanceFor(1500);
                            player.stopVideo();
                        } catch (e) {
                            // Ignore
                        }
                    }
                }

                this.stopProgressUpdates();
                this.playlist = [];
                document.getElementById('playlistBody').innerHTML = '';
                this.clearPlaylistFilter();

                // Remove any player divs from the dedicated host
                const playerHost = document.getElementById('youtubePlayerHost');
                if (playerHost) {
                    playerHost.querySelectorAll('.youtube-player').forEach(div => div.remove());
                }

                if (this.playback.player) {
                    try {
                        this.playback.player.destroy();
                    } catch (e) {
                        // Ignore errors
                    }
                }
                this.playerReadyPromises.clear();
                this.youtubeAlternateResults.clear();
                this.alternateVideoSearchAttempts.clear();
                // Drop queued lookups for the discarded rows; detached
                // backfill items are not playlist-bound and keep going.
                this.dropPlaylistLyricsQueueEntries();
                this.playback.reset();
                this.nowPlayingShowsText = false;
                this.clearSongReportPlayback();
                MediaSessionCore.clearTrack();
                this.updatePlayPauseButton();
                this.updateNowPlaying(null);
                this.updatePlaylistLabel();
                this.currentLyricsItemId = null;
                this.currentLyricsLineIndex = -1;
                this.renderLyricsStateForItem(null);
                this.persistPlaylist();
            },

            clearPlaylist() {
                this.clearPlaylistItems();

                this.closeLyricsOverlay();
                this.hideRequest();
            },

            persistPlaylist() {
                // Persist the Songs + membership only, never the lyric
                // runtime: full lyrics per item is what exceeded the
                // localStorage quota. Lyrics re-hydrate from their one
                // owner (the lyrics cache) at load.
                const entries = this.playlist.map(item => PlayerSongs.persistedPlaylistEntry(item));
                PlayerStorage.savePlaylist(entries, this.currentPlaylistIndex);
            },

            restoreSavedPlaylist() {
                const saved = PlayerStorage.loadPlaylist();
                if (!saved.items.length) {
                    return;
                }


                const restoredItems = [];
                for (const entry of saved.items) {
                    const item = PlayerSongs.createPlaylistItem(entry, {
                        sourceKind: 'restored',
                        sourceLabel: 'Known at load'
                    });
                    if (!item) continue;
                    restoredItems.push(item);
                }
                this.appendPlaylistItems(restoredItems);
                if (window.PlayerHistoryDB) {
                    window.PlayerHistoryDB.recordSongs(this.playlist, 'restored-at-load');
                }
                this.currentPlaylistIndex = Math.min(saved.currentPlaylistIndex, this.playlist.length - 1);
                this.updatePlaylistLabel();

                if (this.currentPlaylistIndex >= 0) {
                    const current = this.playlist[this.currentPlaylistIndex];
                    this.updateNowPlaying(current);
                    // The open Lyrics card shows the selection at rest, so Play
                    // changes only the highlighted line.
                    this.currentLyricsItemId = current.id;
                    this.renderLyricsStateForItem(current);
                    const row = document.querySelector(`[data-item-id="${current.id}"]`);
                    if (row) row.classList.add('playing');
                }
            },

            currentPlaylistItem() {
                if (this.currentPlaylistIndex < 0 || this.currentPlaylistIndex >= this.playlist.length) {
                    return null;
                }
                return this.playlist[this.currentPlaylistIndex];
            },

            /** The selected exact recording encoded into a self-contained player URL. */
            shareLinkForItem(item) {
                const url = new URL(window.location.href);
                url.hash = '';
                url.search = '';
                url.searchParams.set('song', PlayerSongs.shareParameter(item));
                return url.toString();
            },

            async copyCurrentSongShareLink() {
                const item = this.playingPlaylistItem()
                    || this.currentLyricsItem()
                    || this.currentPlaylistItem();
                if (!item) {
                    this.updateStatus('Select a song to share');
                    return;
                }
                const link = this.shareLinkForItem(item);
                try {
                    await navigator.clipboard.writeText(link);
                    this.updateStatus(`Share link copied for ${item.artist} - ${item.name}`);
                    this.addMessage('user', 'Share Song', link);
                } catch (error) {
                    this.updateStatus('Could not copy the share link');
                    this.logError('Share Link Copy Error', error);
                }
            },

            // The seek scale: click or drag anywhere on the track to jump
            // (seekToPercentage); arrow keys step 5 seconds, Home restarts.
            setupProgressBar() {
                const strip = document.getElementById('transportProgressTrack');
                if (!strip) return;

                /** @param {HTMLElement} target @param {number} clientX */
                const seekAt = (target, clientX) => {
                    const rect = target.getBoundingClientRect();
                    const percentage = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                    this.seekToPercentage(percentage);
                };

                strip.addEventListener('keydown', (event) => {
                    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
                        event.preventDefault();
                        this.seekBy(-SEEK_JUMP_SECONDS);
                    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
                        event.preventDefault();
                        this.seekBy(SEEK_JUMP_SECONDS);
                    } else if (event.key === 'Home') {
                        event.preventDefault();
                        this.seekToTime(0);
                    }
                });

                strip.addEventListener('mousedown', (e) => {
                    this.isDraggingProgress = true;
                    this.activeSeekStrip = strip;
                    strip.classList.add('dragging');
                    seekAt(strip, e.clientX);
                });

                strip.addEventListener('touchstart', (e) => {
                    this.isDraggingProgress = true;
                    this.activeSeekStrip = strip;
                    strip.classList.add('dragging');
                    seekAt(strip, e.touches[0]?.clientX || 0);
                });

                strip.addEventListener('touchmove', (e) => {
                    if (this.isDraggingProgress && this.activeSeekStrip === strip) {
                        e.preventDefault();
                        seekAt(strip, e.touches[0]?.clientX || 0);
                    }
                });

                strip.addEventListener('touchend', () => {
                    this.isDraggingProgress = false;
                    this.activeSeekStrip = null;
                    strip.classList.remove('dragging');
                });

                strip.addEventListener('click', (e) => seekAt(strip, e.clientX));

                document.addEventListener('mousemove', (e) => {
                    if (this.isDraggingProgress && this.activeSeekStrip) {
                        seekAt(this.activeSeekStrip, e.clientX);
                    }
                });

                document.addEventListener('mouseup', () => {
                    if (this.isDraggingProgress) {
                        this.isDraggingProgress = false;
                        this.activeSeekStrip?.classList.remove('dragging');
                        this.activeSeekStrip = null;
                    }
                });
            },

            seekToPercentage(percentage) {
                if (!this.currentPlayingId) return;

                const player = this.playback.player;
                if (player && typeof player.getDuration === 'function' && typeof player.seekTo === 'function') {
                    const duration = player.getDuration();
                    if (duration && duration > 0) {
                        const seekTime = duration * percentage;
                        player.seekTo(seekTime, true);
                        this.updateProgressBar(seekTime, duration);
                        this.resyncProgressClock();
                    }
                }
            },

            /** @param {number} seconds */
            seekToTime(seconds) {
                if (!this.currentPlayingId) return;
                const player = this.playback.player;
                if (!player || typeof player.getDuration !== 'function'
                    || typeof player.seekTo !== 'function') return;
                const duration = Number(player.getDuration());
                if (!Number.isFinite(duration) || duration <= 0) return;
                player.seekTo(Math.min(Math.max(Number(seconds) || 0, 0), duration), true);
                this.resyncProgressClock();
            },

            // Deadline scheduling, not polling: everything these surfaces
            // show changes at KNOWN media times - the next synced lyric
            // moment (line time, and line time minus the title lead) and
            // the next whole second of the mm:ss display. So render once
            // from the player's actual time, then sleep until the
            // earliest upcoming deadline. Every wake re-reads the real
            // time and renders idempotently, so early timers, buffering
            // stalls, and drift self-correct instead of accumulating.
            startProgressUpdates() {
                this.scheduleNextProgressRender();
            },

            stopProgressUpdates() {
                if (this.progressUpdateTimer !== null) {
                    clearTimeout(this.progressUpdateTimer);
                    this.progressUpdateTimer = null;
                }
            },

            /** Re-derive the surfaces and the wake-up from truth, now. */
            resyncProgressClock() {
                if (this.isPlaying) {
                    this.scheduleNextProgressRender();
                } else {
                    this.renderPlaybackPosition();
                }
            },

            scheduleNextProgressRender() {
                this.stopProgressUpdates();
                const currentTime = this.renderPlaybackPosition();
                if (!this.isPlaying) return; // pause/stop freeze the surfaces; transitions re-arm
                let delaySec;
                if (currentTime === null || this.isDraggingProgress) {
                    delaySec = 0.25; // player not readable yet / drag in progress
                } else if (currentTime === this.lastRenderedMediaTime) {
                    delaySec = 0.5; // stalled (buffering): check back, don't spin
                } else if (document.visibilityState === 'hidden') {
                    const deadline = Math.min(
                        currentTime + HIDDEN_PROGRESS_MAX_SLEEP_SECONDS,
                        this.nextHiddenListeningDeadline(currentTime)
                    );
                    delaySec = Math.max(deadline - currentTime, 0.025);
                } else {
                    const nextSecond = Math.floor(currentTime) + 1;
                    const deadline = Math.min(nextSecond, this.nextListeningTextDeadline(currentTime));
                    delaySec = Math.max(deadline - currentTime, 0.025);
                }
                this.lastRenderedMediaTime = currentTime;
                this.progressUpdateTimer = setTimeout(() => this.scheduleNextProgressRender(), delaySec * 1000);
            },

            /**
             * The one idempotent render of playback position: progress
             * bar, time text, lyric highlight, and the now-playing title
             * relay all re-derive from the player's actual current time.
             * @returns {number | null} that time, if readable
             */
            renderPlaybackPosition() {
                if (!this.currentPlayingId || this.isDraggingProgress) return null;
                // YouTube reads 0 for part of a background continuation's
                // reload; the surfaces keep the position they last showed.
                if (this.playback.continuationReloadPending) return null;

                const player = this.playback.player;
                if (player && typeof player.getCurrentTime === 'function' && typeof player.getDuration === 'function') {
                    const currentTime = player.getCurrentTime();
                    const duration = player.getDuration();
                    if (duration && duration > 0) {
                        const playbackRate = (typeof player.getPlaybackRate === 'function')
                            ? Number(player.getPlaybackRate()) || 1
                            : 1;
                        MediaSessionCore.setPosition({ duration, playbackRate, position: currentTime });
                        if (document.visibilityState !== 'hidden') {
                            this.updateProgressBar(currentTime, duration);
                        } else {
                            this.updateListeningTextPosition(currentTime);
                        }
                        return currentTime;
                    }
                }
                return null;
            },

            updateProgressBar(currentTime, duration) {
                this.renderSeekPosition(currentTime, duration);
                this.updateListeningTextPosition(currentTime);
            },

            /**
             * Draw the seek scale at a position: fill, thumb, the elapsed
             * time (the current value), the time left, and - when the
             * duration changed - the notched scale.
             * @param {number} currentTime @param {number} duration seconds
             */
            renderSeekPosition(currentTime, duration) {
                if (!this.progressDiff) this.progressDiff = new ValueDiff();
                const total = duration > 0 ? duration : 0;
                const position = Math.min(Math.max(currentTime || 0, 0), total);
                const percentage = `${total > 0 ? (position / total) * 100 : 0}%`;
                this.progressDiff.style('seekFill', document.getElementById('transportProgressFill'), 'width', percentage);
                this.progressDiff.style('seekThumb', document.getElementById('transportProgressThumb'), 'transform', `translateX(${percentage})`);
                this.progressDiff.text('seekElapsed', document.getElementById('transportBarTimeCurrent'), this.formatTime(position));
                // Rounded up so it complements the floored elapsed readout: both add up to the duration.
                this.progressDiff.text('seekRemaining', document.getElementById('transportBarTimeTotal'), `-${this.formatTime(Math.ceil(total - position))}`);
                const track = document.getElementById('transportProgressTrack');
                const wholeSeconds = Math.floor(position);
                if (track && this.progressDiff.changed('seekAria', `${wholeSeconds}/${Math.round(total)}`)) {
                    track.setAttribute('aria-valuemax', String(Math.round(total)));
                    track.setAttribute('aria-valuenow', String(wholeSeconds));
                    track.setAttribute('aria-valuetext', `${this.formatTime(position)} of ${this.formatTime(total)}`);
                }
                if (Math.round(total) !== this.seekScaleDuration) {
                    this.renderSeekScale(Math.round(total));
                }
            },

            /**
             * Notches along the seek track at a round interval (every 10s up
             * to every 30 minutes, chosen so a song gets at most six steps),
             * each labeled with its time; both endpoints are always labeled.
             * A notch too close to the end keeps its mark but not its label
             * so labels never collide.
             * @param {number} totalSeconds whole seconds; 0 clears the scale
             */
            renderSeekScale(totalSeconds) {
                this.seekScaleDuration = totalSeconds;
                const host = document.getElementById('transportProgressTicks');
                if (!host) return;
                host.replaceChildren();
                if (totalSeconds <= 0) return;
                const step = SEEK_SCALE_STEPS_SECONDS.find(seconds => totalSeconds / seconds <= SEEK_SCALE_MAX_STEPS)
                    || SEEK_SCALE_STEPS_SECONDS[SEEK_SCALE_STEPS_SECONDS.length - 1];
                /** @type {number[]} */
                const marks = [];
                for (let at = 0; at < totalSeconds; at += step) marks.push(at);
                marks.push(totalSeconds);
                for (const at of marks) {
                    const left = `${(at / totalSeconds) * 100}%`;
                    const tick = document.createElement('span');
                    tick.className = 'seek-tick';
                    tick.style.left = left;
                    host.appendChild(tick);
                    const isEnd = at === totalSeconds;
                    if (!isEnd && at > 0 && totalSeconds - at < step * SEEK_SCALE_END_LABEL_CLEARANCE) continue;
                    const label = document.createElement('span');
                    label.className = `seek-tick-label${at === 0 ? ' is-start' : ''}${isEnd ? ' is-end' : ''}`;
                    label.style.left = left;
                    label.textContent = this.formatTime(at);
                    host.appendChild(label);
                }
            },

            formatTime(seconds) {
                if (!seconds || isNaN(seconds)) return '0:00';
                const mins = Math.floor(seconds / 60);
                const secs = Math.floor(seconds % 60);
                return `${mins}:${secs.toString().padStart(2, '0')}`;
            },

            // One shared promise is the single source of "the YouTube IFrame
            // API is ready". ensureYouTubeApi() resolves immediately if the API
            // is already present, otherwise it resolves when the global ready
            // callback fires. Player creation awaits this - no polling, no queue.
            ensureYouTubeApi() {
                if (typeof YT !== 'undefined' && typeof YT.Player !== 'undefined') {
                    return Promise.resolve();
                }
                if (!this.youtubeApiReadyPromise) {
                    this.youtubeApiReadyPromise = new Promise(resolve => {
                        this.resolveYouTubeApiReady = resolve;
                    });
                }
                return this.youtubeApiReadyPromise;
            },

            setupYouTubeAPI() {
                document.addEventListener('visibilitychange', () => {
                    if (document.visibilityState === 'hidden') {
                        this.playback.startHiddenPeriod(MediaSessionCore.getKeepAlivePauseCount());
                    } else if (document.visibilityState === 'visible') {
                        this.resyncProgressClock();
                    }
                });
                if (typeof YT !== 'undefined' && typeof YT.Player !== 'undefined') {
                    this.playerReady();
                    return;
                }
                // The IFrame API calls this global once it finishes loading.
                window.onYouTubeIframeAPIReady = () => {
                    this.playerReady();
                };
            },

            playerReady() {
                if (this.resolveYouTubeApiReady) {
                    this.resolveYouTubeApiReady();
                    this.resolveYouTubeApiReady = null;
                }
            },

            loadLinkedSongIfRequested() {
                const params = new URLSearchParams(window.location.search);
                const sharedParameter = params.get('song');
                if (sharedParameter !== null) {
                    const sharedSong = PlayerSongs.songFromShareParameter(sharedParameter);
                    if (!sharedSong) {
                        this.updateStatus('This song share link is invalid');
                        this.addMessage('error', 'Shared song', 'The link did not contain a valid song');
                        return;
                    }

                    let sharedIndex = this.playlist.findIndex(item => item.videoId === sharedSong.videoId);
                    let sharedItem = this.playlist[sharedIndex] || null;
                    if (!sharedItem) {
                        sharedItem = PlayerSongs.createPlaylistItem(sharedSong, {
                            sourceKind: 'share',
                            sourceLabel: 'Shared song'
                        });
                        if (!sharedItem) return;
                        this.appendPlaylistItem(sharedItem);
                        sharedIndex = this.playlist.length - 1;
                        this.persistPlaylist();
                        if (window.PlayerHistoryDB) {
                            window.PlayerHistoryDB.recordSong(sharedItem, 'share-link');
                        }
                    }

                    this.currentPlaylistIndex = sharedIndex;
                    this.currentLyricsItemId = sharedItem.id;
                    this.updateNowPlaying(sharedItem);
                    this.updatePlaylistLabel();
                    this.setLyricsPanelVisible(true);
                    this.renderLyricsStateForItem(sharedItem);
                    void this.ensureLyricsForItem(sharedItem);
                    this.updateStatus('Shared song ready - tap the song or Play to start');
                    return;
                }

                if (params.get('demoLyrics') !== '1' || this.playlist.length > 0) {
                    return;
                }

                const demoItem = PlayerSongs.createPlaylistItem({
                    videoId: 'dQw4w9WgXcQ',
                    name: 'Never Gonna Give You Up',
                    artist: 'Rick Astley',
                    year: '1987',
                    album: 'Whenever You Need Somebody',
                    title: 'Rick Astley - Never Gonna Give You Up',
                    channelTitle: 'Rick Astley',
                    duration: '3:34',
                    durationSeconds: 214,
                    comment: 'Demo lyrics item',
                    searchTerm: 'Rick Astley Never Gonna Give You Up'
                }, {
                    sourceKind: 'demo',
                    sourceLabel: 'Demo song'
                });
                if (!demoItem) return;

                this.appendPlaylistItem(demoItem);
                this.currentPlaylistIndex = 0;
                this.currentLyricsItemId = demoItem.id;
                this.updateNowPlaying(demoItem);
                this.updatePlaylistLabel();
                this.setLyricsPanelVisible(true);
                this.renderLyricsStateForItem(demoItem);
                this.updateStatus('Demo lyrics song loaded');
            },

            parseDurationToSeconds(value) {
                return PlayerSongs.parseDurationToSeconds(value);
            }
        }));
    }

    return { install };
})();

window.PlayerPlaylist = PlayerPlaylist;
