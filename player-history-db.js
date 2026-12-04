// @ts-check
// Durable music-player history and cache storage (IndexedDB).
//
// Persistence principles this module enforces:
// - One owner per concept. IndexedDB owns unbounded/historical data: the log,
//   lookup history, the known-songs catalog, the YouTube-search cache, the
//   append-only favorite-event audit, per-song lyric states, generated
//   song reports, and per-song listening (plays and time heard). The
//   authoritative favorites SET lives in localStorage (PlayerStorage); this
//   module never stores a second copy of it.
// - Time-streams are capped, library entities are not. Event streams (logs,
//   lookups, favorite events) grow with time, so they carry caps and trim
//   loudly. Stores that mirror the LIBRARY (songs, lyric states, reports,
//   listening) are never capped: trimming them would mean partial coverage -
//   some songs with state, some silently without - and the library itself
//   is their natural bound. IndexedDB quota is GB-scale; record counts are
//   not the risk.

const PlayerHistoryDB = (function () {
    'use strict';

    const DB_NAME = 'voice-wei-music';
    // v2 drops the legacy `favorites` store: the authoritative favorites set
    // lives in localStorage, so a second IndexedDB copy violated one-owner.
    // v3 adds `lyricStates`: the single permanent owner of per-song lyric
    // state, keyed by videoId (a found record with the lyrics, or an
    // answered "none" with when it was checked).
    // v4 adds `librarySongs`: imported MIDI/MusicXML songs with their full
    // note arrays - far too bulky for the ~5MB localStorage quota.
    // v5 adds `songReports`: generated listening companions, keyed by the
    // same stable videoId as lyrics so an expensive report survives replay.
    // v6 adds `songListening`: per-song play count and seconds heard, keyed
    // by the videoId that played. Running totals rather than a play log: a
    // log is a time-stream that would need a cap, and trimming it would
    // silently lower every count.
    const DB_VERSION = 6;
    const LEGACY_FAVORITES_STORE = 'favorites';
    const STORES = Object.freeze({
        LOGS: 'logs',
        LOOKUPS: 'lookups',
        SONGS: 'songs',
        YOUTUBE_SEARCHES: 'youtubeSearches',
        FAVORITE_EVENTS: 'favoriteEvents',
        LYRIC_STATES: 'lyricStates',
        LIBRARY_SONGS: 'librarySongs',
        SONG_REPORTS: 'songReports',
        SONG_LISTENING: 'songListening'
    });

    // Caps for TIME-STREAM stores only (they grow with use, forever). When
    // one reaches 90% the user is warned once; past 100% the oldest records
    // are trimmed back to the cap. Library-entity stores (songs, lyric
    // states) and the re-fetchable search cache deliberately have no cap:
    // every song the user has must have its state, with no silent partial
    // coverage. All capped stores are autoIncrement, so "oldest" is simply
    // the lowest primary key.
    const STORE_CAPS = Object.freeze({
        [STORES.LOGS]: 5000,
        [STORES.LOOKUPS]: 2000,
        [STORES.FAVORITE_EVENTS]: 5000
    });
    const CAP_CHECK_INTERVAL = 25;

    /** @type {Promise<IDBDatabase> | null} */
    let dbPromise = null;
    /** @type {((message: string) => void) | null} */
    let noticeHandler = null;
    /** @type {Set<string>} Stores already warned this session */
    const warnedStores = new Set();
    /** @type {Map<string, number>} Writes since the last cap check, per capped store */
    const storeWriteCounts = new Map();

    /** @param {(message: string) => void} handler */
    function setNoticeHandler(handler) {
        noticeHandler = handler;
    }

    /** @param {string} message */
    function notify(message) {
        if (noticeHandler) {
            noticeHandler(message);
        } else {
            console.warn('[voice-wei music history]', message);
        }
    }

    /** @param {unknown} error */
    function isConnectionClosingError(error) {
        if (!error) return false;
        const name = error instanceof Error || typeof error === 'object' ? String(/** @type {any} */ (error).name || '') : '';
        const message = error instanceof Error ? error.message : String(/** @type {any} */ (error).message || error);
        return name === 'InvalidStateError' || /database connection is closing/i.test(message);
    }

    function openDb() {
        if (dbPromise) return dbPromise;
        const promise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;

                if (db.objectStoreNames.contains(LEGACY_FAVORITES_STORE)) {
                    db.deleteObjectStore(LEGACY_FAVORITES_STORE);
                }

                if (!db.objectStoreNames.contains(STORES.LOGS)) {
                    const store = db.createObjectStore(STORES.LOGS, { keyPath: 'id', autoIncrement: true });
                    store.createIndex('createdAt', 'createdAt');
                }
                if (!db.objectStoreNames.contains(STORES.LOOKUPS)) {
                    const store = db.createObjectStore(STORES.LOOKUPS, { keyPath: 'id', autoIncrement: true });
                    store.createIndex('createdAt', 'createdAt');
                    store.createIndex('requestText', 'requestText');
                }
                if (!db.objectStoreNames.contains(STORES.SONGS)) {
                    const store = db.createObjectStore(STORES.SONGS, { keyPath: 'videoId' });
                    store.createIndex('searchTerm', 'searchTerm');
                    store.createIndex('lastSeenAt', 'lastSeenAt');
                    store.createIndex('sourceKind', 'sourceKind');
                }
                if (!db.objectStoreNames.contains(STORES.YOUTUBE_SEARCHES)) {
                    const store = db.createObjectStore(STORES.YOUTUBE_SEARCHES, { keyPath: 'queryKey' });
                    store.createIndex('updatedAt', 'updatedAt');
                    store.createIndex('query', 'query');
                }
                if (!db.objectStoreNames.contains(STORES.FAVORITE_EVENTS)) {
                    const store = db.createObjectStore(STORES.FAVORITE_EVENTS, { keyPath: 'id', autoIncrement: true });
                    store.createIndex('createdAt', 'createdAt');
                    store.createIndex('videoId', 'videoId');
                }
                if (!db.objectStoreNames.contains(STORES.LYRIC_STATES)) {
                    const store = db.createObjectStore(STORES.LYRIC_STATES, { keyPath: 'videoId' });
                    store.createIndex('checkedAt', 'checkedAt');
                }
                if (!db.objectStoreNames.contains(STORES.LIBRARY_SONGS)) {
                    const store = db.createObjectStore(STORES.LIBRARY_SONGS, { keyPath: 'id' });
                    store.createIndex('importedAt', 'importedAt');
                }
                if (!db.objectStoreNames.contains(STORES.SONG_REPORTS)) {
                    const store = db.createObjectStore(STORES.SONG_REPORTS, { keyPath: 'videoId' });
                    store.createIndex('generatedAt', 'generatedAt');
                }
                if (!db.objectStoreNames.contains(STORES.SONG_LISTENING)) {
                    const store = db.createObjectStore(STORES.SONG_LISTENING, { keyPath: 'videoId' });
                    store.createIndex('lastPlayedAt', 'lastPlayedAt');
                }
            };
            request.onsuccess = () => {
                const db = request.result;
                db.onclose = () => {
                    if (dbPromise === promise) dbPromise = null;
                    storeWriteCounts.clear();
                    notify('Music history storage connection closed; reconnecting automatically.');
                };
                db.onversionchange = () => {
                    if (dbPromise === promise) dbPromise = null;
                    storeWriteCounts.clear();
                    db.close();
                };
                resolve(db);
            };
            request.onerror = () => {
                if (dbPromise === promise) dbPromise = null;
                reject(request.error || new Error('Could not open music history database'));
            };
        });
        dbPromise = promise;
        return promise;
    }

    function nowIso() {
        return new Date().toISOString();
    }

    /** @param {string} query */
    function normalizeQuery(query) {
        return String(query || '').trim().replace(/\s+/g, ' ').toLowerCase();
    }

    /**
     * Execute one IndexedDB transaction, reconnecting once if the cached handle
     * is closing, and settle only on tx.oncomplete / tx.onerror / tx.onabort.
     * @template T
     * @param {string | string[]} storeNames
     * @param {'readonly' | 'readwrite'} mode
     * @param {(tx: IDBTransaction, setResult: (value: T) => void) => void} executor
     * @returns {Promise<T>}
     */
    async function runTransaction(storeNames, mode, executor) {
        let db = await openDb();
        /** @type {IDBTransaction} */
        let tx;
        try {
            tx = db.transaction(storeNames, mode);
        } catch (error) {
            if (!isConnectionClosingError(error)) throw error;
            dbPromise = null;
            db = await openDb();
            tx = db.transaction(storeNames, mode);
        }
        return new Promise((resolve, reject) => {
            /** @type {any} */
            let result = undefined;
            let settled = false;
            /** @param {T} value */
            const setResult = value => {
                result = value;
            };
            tx.oncomplete = () => {
                if (settled) return;
                settled = true;
                resolve(result);
            };
            tx.onerror = () => {
                if (settled) return;
                settled = true;
                reject(tx.error || new Error('IndexedDB transaction failed'));
            };
            tx.onabort = () => {
                if (settled) return;
                settled = true;
                reject(tx.error || new Error('IndexedDB transaction aborted'));
            };
            try {
                executor(tx, setResult);
            } catch (error) {
                if (!settled) {
                    settled = true;
                    try { tx.abort(); } catch (_ignore) {}
                    reject(error);
                }
            }
        });
    }

    /** @param {string} storeName */
    function getAll(storeName) {
        return runTransaction(storeName, 'readonly', (tx, setResult) => {
            const req = tx.objectStore(storeName).getAll();
            req.onsuccess = () => setResult(req.result);
        });
    }

    /** @param {string} storeName @param {unknown} value */
    async function put(storeName, value) {
        await runTransaction(storeName, 'readwrite', tx => {
            tx.objectStore(storeName).put(value);
        });
    }

    /** @param {string} storeName @param {unknown} value */
    async function add(storeName, value) {
        await runTransaction(storeName, 'readwrite', tx => {
            tx.objectStore(storeName).add(value);
        });
    }

    /** @param {string} storeName @param {IDBValidKey} key */
    function get(storeName, key) {
        return runTransaction(storeName, 'readonly', (tx, setResult) => {
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => setResult(req.result);
        });
    }

    /**
     * Warn once when a capped store nears its cap, then trim the oldest
     * records back to the cap (lowest primary key; all capped stores are
     * autoIncrement). Uncapped stores return immediately.
     * @param {string} storeName
     */
    async function enforceCap(storeName) {
        const cap = STORE_CAPS[storeName];
        if (!cap) return;

        const writes = (storeWriteCounts.get(storeName) || 0) + 1;
        storeWriteCounts.set(storeName, writes);
        if (writes > 1 && writes % CAP_CHECK_INTERVAL !== 0) return;

        const total = await runTransaction(storeName, 'readonly', (tx, setResult) => {
            const req = tx.objectStore(storeName).count();
            req.onsuccess = () => setResult(/** @type {number} */ (req.result));
        });

        if (total >= Math.floor(cap * 0.9) && !warnedStores.has(storeName)) {
            warnedStores.add(storeName);
            notify(`History store "${storeName}" is near its limit (${total}/${cap}). Oldest records will be trimmed automatically.`);
        }

        if (total <= cap) return;

        let toDelete = total - cap;
        await runTransaction(storeName, 'readwrite', tx => {
            const cursorRequest = tx.objectStore(storeName).openCursor();
            cursorRequest.onsuccess = () => {
                const cursor = cursorRequest.result;
                if (!cursor || toDelete <= 0) return;
                cursor.delete();
                toDelete--;
                cursor.continue();
            };
        });
    }

    /** @param {Promise<any>} promise */
    function capture(promise) {
        promise.catch(error => {
            console.warn('[voice-wei music history]', error);
        });
    }

    /** @param {string} storeName @param {unknown} value */
    function appendCapped(storeName, value) {
        capture(add(storeName, value).then(() => enforceCap(storeName)));
    }

    /** @param {string} storeName @param {unknown} value */
    function putCapped(storeName, value) {
        capture(put(storeName, value).then(() => enforceCap(storeName)));
    }

    /** @param {{ type: string, label: string, text: string, line: string }} entry */
    function recordLog(entry) {
        appendCapped(STORES.LOGS, {
            createdAt: nowIso(),
            ...entry
        });
    }

    /** @param {any} lookup */
    function recordLookup(lookup) {
        appendCapped(STORES.LOOKUPS, {
            createdAt: nowIso(),
            ...lookup
        });
    }

    /** @param {PlaylistItem | FavoriteData | any} song @param {string} sourceKind */
    function recordSong(song, sourceKind) {
        // Store the Song fields plus seen timestamps - never the runtime
        // lyric state or other per-list baggage a raw playlist item carries.
        const record = PlayerSongs.historySongRecord(song, sourceKind, nowIso());
        if (!record) return;
        putCapped(STORES.SONGS, record);
    }

    /** @param {PlaylistItem[] | FavoriteData[] | any[]} songs @param {string} sourceKind */
    function recordSongs(songs, sourceKind) {
        if (!Array.isArray(songs) || songs.length === 0) return;
        const at = nowIso();
        const records = [];
        for (const song of songs) {
            const record = PlayerSongs.historySongRecord(song, sourceKind, at);
            if (record) records.push(record);
        }
        if (records.length === 0) return;
        // Batch into a single readwrite transaction so restoring or loading
        // hundreds of favorites does one disk sync instead of hundreds.
        capture(runTransaction(STORES.SONGS, 'readwrite', tx => {
            const objectStore = tx.objectStore(STORES.SONGS);
            for (const record of records) {
                objectStore.put(record);
            }
        }));
    }

    /** @param {string} query @param {any[]} results @param {Record<string, any>} meta */
    function recordYouTubeSearch(query, results, meta = {}) {
        const normalized = normalizeQuery(query);
        if (!normalized) return;
        putCapped(STORES.YOUTUBE_SEARCHES, {
            queryKey: normalized,
            query,
            results,
            resultCount: Array.isArray(results) ? results.length : 0,
            updatedAt: nowIso(),
            ...meta
        });
    }

    /** @param {string} query @returns {Promise<any | null>} */
    async function getYouTubeSearch(query) {
        const normalized = normalizeQuery(query);
        if (!normalized) return null;
        return (await get(STORES.YOUTUBE_SEARCHES, normalized)) || null;
    }

    /**
     * Every retained log line, oldest first. The store cap is the single
     * owner of the history limit; UI callers must not impose a second limit.
     */
    async function listStoredLogs() {
        return /** @type {any[]} */ (await getAll(STORES.LOGS));
    }

    async function listLookups() {
        const records = /** @type {any[]} */ (await getAll(STORES.LOOKUPS));
        return records.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    }

    async function listSongs() {
        const records = /** @type {any[]} */ (await getAll(STORES.SONGS));
        return records.sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));
    }

    async function listYouTubeSearches() {
        const records = /** @type {any[]} */ (await getAll(STORES.YOUTUBE_SEARCHES));
        return records.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    }

    /**
     * Persist a song's lyric state. This write is AWAITED by callers so the
     * permanent store is updated before the live song object is activated
     * (save first, then activate - the store is the single source of truth).
     * @param {LyricStateRecord} record
     */
    async function putLyricState(record) {
        if (!record || !record.videoId) {
            throw new Error('putLyricState requires a videoId');
        }
        // No cap: lyric states mirror the library, one per song, and every
        // song must keep its state (no silent partial coverage).
        await put(STORES.LYRIC_STATES, record);
    }

    /** @param {string} videoId @returns {Promise<LyricStateRecord | null>} */
    async function getLyricState(videoId) {
        if (!videoId) return null;
        return (await get(STORES.LYRIC_STATES, videoId)) || null;
    }

    /**
     * Persist a generated song report. Reports mirror the song library and
     * have no cap; regeneration deliberately replaces the prior report for
     * that videoId.
     * @param {SongReportRecord} record
     */
    async function putSongReport(record) {
        if (!record || !record.videoId) {
            throw new Error('putSongReport requires a videoId');
        }
        await put(STORES.SONG_REPORTS, record);
    }

    /** @param {string} videoId @returns {Promise<SongReportRecord | null>} */
    async function getSongReport(videoId) {
        if (!videoId) return null;
        return (await get(STORES.SONG_REPORTS, videoId)) || null;
    }

    /**
     * Add to one song's listening: plays started and seconds heard. The read
     * and the write share one transaction, so additions that overlap (a
     * checkpoint and a pause) never lose each other. No cap: one record per
     * song, like lyric states.
     * @param {{ videoId: string, playStarts: number, listenedSeconds: number }} addition
     */
    async function addSongListening(addition) {
        if (!addition || !addition.videoId) {
            throw new Error('addSongListening requires a videoId');
        }
        await runTransaction(STORES.SONG_LISTENING, 'readwrite', tx => {
            const objectStore = tx.objectStore(STORES.SONG_LISTENING);
            const getReq = objectStore.get(addition.videoId);
            getReq.onsuccess = () => {
                const existing = /** @type {SongListeningRecord | undefined} */ (getReq.result);
                const at = nowIso();
                const listenedSeconds = (existing ? existing.listenedSeconds : 0) + addition.listenedSeconds;
                /** @type {SongListeningRecord} */
                const record = {
                    videoId: addition.videoId,
                    playCount: (existing ? existing.playCount : 0) + addition.playStarts,
                    listenedSeconds: Math.round(listenedSeconds * 1000) / 1000,
                    firstPlayedAt: existing ? existing.firstPlayedAt : at,
                    lastPlayedAt: at
                };
                objectStore.put(record);
            };
        });
    }

    /**
     * Stream non-zero per-song lyric offsets across `lyricStates` via a
     * cursor so full lyric blobs are never held in memory together.
     * @returns {Promise<Record<string, number>>}
     */
    async function listLyricOffsets() {
        return runTransaction(STORES.LYRIC_STATES, 'readonly', (tx, setResult) => {
            /** @type {Record<string, number>} */
            const offsets = {};
            setResult(offsets);
            const cursorReq = tx.objectStore(STORES.LYRIC_STATES).openCursor();
            cursorReq.onsuccess = () => {
                const cursor = cursorReq.result;
                if (!cursor) return;
                const record = /** @type {LyricStateRecord | undefined} */ (cursor.value);
                if (record && record.videoId
                    && typeof record.lyricOffsetSeconds === 'number'
                    && Number.isFinite(record.lyricOffsetSeconds)
                    && record.lyricOffsetSeconds !== 0) {
                    offsets[record.videoId] = record.lyricOffsetSeconds;
                }
                cursor.continue();
            };
        });
    }

    /**
     * Merge per-song lyric timing offsets into lyricStates in one readwrite
     * transaction. Songs without a lyricState row receive a placeholder row
     * with checkedAt: 0 so resolveLyricState still fetches lyrics while
     * preserving the imported offset.
     * @param {Record<string, number>} offsets
     * @returns {Promise<number>}
     */
    async function mergeLyricOffsets(offsets) {
        const entries = Object.entries(offsets || {}).filter(
            ([videoId, value]) => Boolean(videoId) && typeof value === 'number' && Number.isFinite(value)
        );
        if (entries.length === 0) return 0;
        return runTransaction(STORES.LYRIC_STATES, 'readwrite', (tx, setResult) => {
            const objectStore = tx.objectStore(STORES.LYRIC_STATES);
            let changed = 0;
            setResult(0);
            for (const [videoId, rawOffset] of entries) {
                const offset = Math.round(rawOffset * 100) / 100;
                const getReq = objectStore.get(videoId);
                getReq.onsuccess = () => {
                    const existing = /** @type {LyricStateRecord | undefined} */ (getReq.result);
                    if (existing && existing.lyricOffsetSeconds === offset) return;
                    /** @type {LyricStateRecord} */
                    const next = existing
                        ? { ...existing, lyricOffsetSeconds: offset }
                        : { videoId, status: 'none', checkedAt: 0, lyricOffsetSeconds: offset };
                    objectStore.put(next);
                    changed++;
                    setResult(changed);
                };
            }
        });
    }

    /** @returns {Promise<SongReportRecord[]>} */
    async function listSongReports() {
        return /** @type {SongReportRecord[]} */ (await getAll(STORES.SONG_REPORTS));
    }

    /**
     * Merge imported/synced song reports, keeping whichever record has the
     * newer generatedAt per videoId.
     * @param {SongReportRecord[]} reports
     * @returns {Promise<number>}
     */
    async function mergeSongReports(reports) {
        const valid = (reports || []).filter(
            record => record && typeof record.videoId === 'string' && record.videoId
                && Array.isArray(record.entries) && record.entries.length > 0
        );
        if (valid.length === 0) return 0;
        return runTransaction(STORES.SONG_REPORTS, 'readwrite', (tx, setResult) => {
            const objectStore = tx.objectStore(STORES.SONG_REPORTS);
            let changed = 0;
            setResult(0);
            for (const incoming of valid) {
                const getReq = objectStore.get(incoming.videoId);
                getReq.onsuccess = () => {
                    const existing = /** @type {SongReportRecord | undefined} */ (getReq.result);
                    const existingAt = existing ? Number(existing.generatedAt) || 0 : 0;
                    const incomingAt = Number(incoming.generatedAt) || 0;
                    if (existing && existingAt >= incomingAt) return;
                    objectStore.put(incoming);
                    changed++;
                    setResult(changed);
                };
            }
        });
    }

    /**
     * Merge imported/synced listening totals monotonically per videoId
     * (max playCount, max listenedSeconds, earliest firstPlayedAt, latest
     * lastPlayedAt) in one readwrite transaction.
     * @param {SongListeningRecord[]} records
     * @returns {Promise<number>}
     */
    async function mergeSongListening(records) {
        const valid = (records || []).filter(
            record => record && typeof record.videoId === 'string' && record.videoId
        );
        if (valid.length === 0) return 0;
        return runTransaction(STORES.SONG_LISTENING, 'readwrite', (tx, setResult) => {
            const objectStore = tx.objectStore(STORES.SONG_LISTENING);
            let changed = 0;
            setResult(0);
            for (const incoming of valid) {
                const getReq = objectStore.get(incoming.videoId);
                getReq.onsuccess = () => {
                    const existing = /** @type {SongListeningRecord | undefined} */ (getReq.result);
                    const playCount = Math.max(
                        existing ? Number(existing.playCount) || 0 : 0,
                        Number(incoming.playCount) || 0
                    );
                    const listenedSeconds = Math.round(Math.max(
                        existing ? Number(existing.listenedSeconds) || 0 : 0,
                        Number(incoming.listenedSeconds) || 0
                    ) * 1000) / 1000;
                    const firstCandidates = [existing?.firstPlayedAt, incoming.firstPlayedAt].filter(Boolean);
                    firstCandidates.sort();
                    const lastCandidates = [existing?.lastPlayedAt, incoming.lastPlayedAt].filter(Boolean);
                    lastCandidates.sort();
                    const firstPlayedAt = firstCandidates[0] || nowIso();
                    const lastPlayedAt = lastCandidates[lastCandidates.length - 1] || firstPlayedAt;
                    if (existing
                        && existing.playCount === playCount
                        && existing.listenedSeconds === listenedSeconds
                        && existing.firstPlayedAt === firstPlayedAt
                        && existing.lastPlayedAt === lastPlayedAt) {
                        return;
                    }
                    /** @type {SongListeningRecord} */
                    const merged = {
                        videoId: incoming.videoId,
                        playCount,
                        listenedSeconds,
                        firstPlayedAt,
                        lastPlayedAt
                    };
                    objectStore.put(merged);
                    changed++;
                    setResult(changed);
                };
            }
        });
    }

    /** @returns {Promise<SongListeningRecord[]>} every song that has played */
    async function listSongListening() {
        return /** @type {SongListeningRecord[]} */ (await getAll(STORES.SONG_LISTENING));
    }

    /**
     * Persist one imported library song (full note array included). No cap:
     * a library entity, naturally bounded by what the user imports.
     * @param {SongLibrarySong} song
     */
    async function putLibrarySong(song) {
        if (!song || !song.id) {
            throw new Error('putLibrarySong requires an id');
        }
        await put(STORES.LIBRARY_SONGS, song);
    }

    /** @returns {Promise<SongLibrarySong[]>} newest import first */
    async function listLibrarySongs() {
        const records = /** @type {SongLibrarySong[]} */ (await getAll(STORES.LIBRARY_SONGS));
        return records.sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0));
    }

    /**
     * Record a favorite toggle as an append-only audit event. The authoritative
     * favorites set lives in localStorage (PlayerStorage); this is history only.
     * @param {FavoriteData | PlaylistItem | any} favorite @param {boolean} active
     */
    function recordFavorite(favorite, active) {
        if (!favorite || !favorite.videoId) return;
        appendCapped(STORES.FAVORITE_EVENTS, {
            createdAt: nowIso(),
            videoId: favorite.videoId,
            active,
            favorite
        });
    }

    return {
        setNoticeHandler,
        recordLog,
        recordLookup,
        recordSong,
        recordSongs,
        recordYouTubeSearch,
        getYouTubeSearch,
        listStoredLogs,
        listLookups,
        listSongs,
        listYouTubeSearches,
        recordFavorite,
        putLyricState,
        getLyricState,
        listLyricOffsets,
        mergeLyricOffsets,
        putSongReport,
        getSongReport,
        listSongReports,
        mergeSongReports,
        addSongListening,
        mergeSongListening,
        listSongListening,
        putLibrarySong,
        listLibrarySongs
    };
})();

window.PlayerHistoryDB = PlayerHistoryDB;
