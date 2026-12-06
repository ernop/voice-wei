// @ts-check
//-----------------------------------------------------------------------
// STAGE STORE
// Exclusive clean-room IndexedDB, preferences, portable library I/O, and
// encrypted sync owner for the Stage page (stage.html).
//-----------------------------------------------------------------------

const StageStore = (function () {
    'use strict';

    const DB_NAME = 'voice-wei-stage';
    const DB_VERSION = 1;
    const STORE_TRACKS = 'tracks';
    const STORE_SESSIONS = 'sessions';
    const STORE_META = 'meta';

    const LIBRARY_FORMAT = 'voice-wei-library';
    const LIBRARY_SCHEMA_VERSION = 1;
    const BLOB_MAGIC_TEXT = 'VWS1';
    const HKDF_SALT_TEXT = 'voice-wei-sync-v1';
    const HKDF_INFO_AUTH_TEXT = 'auth';
    const HKDF_INFO_ENCRYPT_TEXT = 'encrypt';
    const MIN_SYNC_KEY_LENGTH = 16;
    const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

    const textEncoder = new TextEncoder();
    const textDecoder = new TextDecoder();
    const BLOB_MAGIC = textEncoder.encode(BLOB_MAGIC_TEXT);
    const HKDF_SALT = textEncoder.encode(HKDF_SALT_TEXT);
    const HKDF_INFO_AUTH = textEncoder.encode(HKDF_INFO_AUTH_TEXT);
    const HKDF_INFO_ENCRYPT = textEncoder.encode(HKDF_INFO_ENCRYPT_TEXT);

    /** @type {StagePrefs} */
    const DEFAULT_PREFS = Object.freeze({
        theme: 'paper',
        aiProvider: 'claude',
        aiModel: 'claude-sonnet-4-6',
        carLine2: 'identity',
        voiceFeedback: false,
        showVideoMonitor: true,
        lyricsViewMode: 'prompter',
        stageFontScale: 1
    });

    /** @type {IDBDatabase | null} */
    let dbInstance = null;
    /** @type {Promise<IDBDatabase> | null} */
    let openingPromise = null;
    /** @type {Set<(videoId: string, kind: string) => void>} */
    const listeners = new Set();

    /** @param {string} videoId @param {string} kind */
    function notifyChange(videoId, kind) {
        listeners.forEach(fn => {
            try {
                fn(videoId, kind);
            } catch (_ignored) {
                // Listeners must not break storage writes.
            }
        });
    }

    /** @param {unknown} raw @returns {string} */
    function extractVideoId(raw) {
        const text = String(raw || '').trim();
        if (!text) return '';
        if (VIDEO_ID_PATTERN.test(text)) return text;
        try {
            const url = new URL(text);
            const host = url.hostname.replace(/^www\./, '').toLowerCase();
            if (host === 'youtu.be') {
                const seg = url.pathname.split('/').filter(Boolean)[0] || '';
                return VIDEO_ID_PATTERN.test(seg) ? seg : '';
            }
            if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
                const v = url.searchParams.get('v') || '';
                if (VIDEO_ID_PATTERN.test(v)) return v;
                const segs = url.pathname.split('/').filter(Boolean);
                if (segs.length >= 2 && (segs[0] === 'shorts' || segs[0] === 'embed' || segs[0] === 'live')) {
                    return VIDEO_ID_PATTERN.test(segs[1]) ? segs[1] : '';
                }
            }
        } catch (_ignored) {
            // Fall through to inline regex.
        }
        const match = text.match(/(?:youtube\.com\/watch\?[^#\s]*\bv=|youtu\.be\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})\b/);
        return match ? match[1] : '';
    }

    /** @param {number} seconds */
    function formatDurationText(seconds) {
        const whole = Math.max(0, Math.round(Number(seconds) || 0));
        if (!whole) return '';
        const h = Math.floor(whole / 3600);
        const m = Math.floor((whole % 3600) / 60);
        const s = whole % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        return `${m}:${String(s).padStart(2, '0')}`;
    }

    /** @param {unknown} raw @returns {StageLyricsRecord | null} */
    function normalizeLyrics(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const src = /** @type {Record<string, any>} */ (raw);
        const rawKind = src.kind === 'synced' || src.kind === 'plain' ? src.kind : 'none';
        const lines = Array.isArray(src.lines)
            ? src.lines
                .filter(line => line && Number.isFinite(Number(line.timeSec)) && typeof line.text === 'string')
                .map(line => ({ timeSec: Math.max(0, Number(line.timeSec)), text: line.text.trim() }))
                .filter(line => line.text.length > 0)
                .sort((a, b) => a.timeSec - b.timeSec)
            : [];
        const kind = rawKind === 'synced' && lines.length === 0
            ? (src.plainText ? 'plain' : 'none')
            : rawKind;
        return {
            kind,
            source: String(src.source || ''),
            trackName: String(src.trackName || ''),
            artistName: String(src.artistName || ''),
            durationSec: Number(src.durationSec) > 0 ? Number(src.durationSec) : 0,
            lines,
            plainText: String(src.plainText || ''),
            offsetSec: Number.isFinite(Number(src.offsetSec)) ? Number(src.offsetSec) : 0,
            fetchedAt: Number(src.fetchedAt) > 0 ? Number(src.fetchedAt) : Date.now()
        };
    }

    /** @param {unknown} raw @returns {StageReportRecord | null} */
    function normalizeReport(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const src = /** @type {Record<string, any>} */ (raw);
        const summary = String(src.summary || '').trim();
        const anchors = Array.isArray(src.anchors)
            ? src.anchors
                .filter(a => a && typeof a === 'object' && typeof a.note === 'string' && a.note.trim())
                .map(a => ({
                    lineIndex: Number.isInteger(Number(a.lineIndex)) ? Number(a.lineIndex) : 0,
                    lyricText: String(a.lyricText || '').trim(),
                    note: String(a.note || '').trim()
                }))
            : [];
        const generalNotes = Array.isArray(src.generalNotes)
            ? src.generalNotes.map(n => String(n || '').trim()).filter(Boolean)
            : [];
        const sources = Array.isArray(src.sources)
            ? src.sources
                .filter(s => s && typeof s === 'object' && typeof s.url === 'string' && s.url.trim())
                .map(s => ({ title: String(s.title || s.url).trim(), url: String(s.url).trim() }))
            : [];
        if (!summary && !anchors.length && !generalNotes.length) return null;
        return {
            summary,
            anchors,
            generalNotes,
            sources,
            model: String(src.model || ''),
            provider: String(src.provider || ''),
            generatedAt: Number(src.generatedAt) > 0 ? Number(src.generatedAt) : Date.now()
        };
    }

    /**
     * @param {Partial<StageTrackRecord> & { videoId: string }} input
     * @param {StageTrackRecord | null} [existing]
     * @returns {StageTrackRecord}
     */
    function normalizeTrack(input, existing = null) {
        const videoId = extractVideoId(input.videoId || (existing ? existing.videoId : ''));
        if (!videoId) {
            throw new Error(`StageStore requires a valid 11-character YouTube videoId, got "${String(input.videoId || '')}"`);
        }
        const now = Date.now();
        const durationSec = Math.max(
            0,
            Number(input.durationSec) > 0 ? Number(input.durationSec) : (existing ? existing.durationSec : 0)
        );
        const durationText = String(input.durationText || (existing ? existing.durationText : '') || formatDurationText(durationSec) || '--:--');
        const starred = typeof input.starred === 'boolean' ? input.starred : (existing ? existing.starred : false);
        const starredAt = Number(input.starredAt) > 0
            ? Math.floor(Number(input.starredAt))
            : (existing ? existing.starredAt : (starred ? now : 0));
        const unstarredAt = Number(input.unstarredAt) > 0
            ? Math.floor(Number(input.unstarredAt))
            : (existing ? existing.unstarredAt : 0);

        return {
            videoId,
            title: String(input.title || (existing ? existing.title : '') || videoId).trim(),
            artist: String(input.artist !== undefined ? input.artist : (existing ? existing.artist : '')).trim(),
            album: String(input.album !== undefined ? input.album : (existing ? existing.album : '')).trim(),
            year: String(input.year !== undefined ? input.year : (existing ? existing.year : '')).trim(),
            channelTitle: String(input.channelTitle !== undefined ? input.channelTitle : (existing ? existing.channelTitle : '')).trim(),
            durationText,
            durationSec,
            isAlbumTrack: typeof input.isAlbumTrack === 'boolean' ? input.isAlbumTrack : (existing ? existing.isAlbumTrack : false),
            sourceKind: String(input.sourceKind || (existing ? existing.sourceKind : '') || 'search'),
            searchQuery: String(input.searchQuery !== undefined ? input.searchQuery : (existing ? existing.searchQuery : '')).trim(),
            comment: String(input.comment !== undefined ? input.comment : (existing ? existing.comment : '')).trim(),
            starred,
            starredAt,
            unstarredAt,
            playCount: Math.max(0, Math.floor(Number(input.playCount ?? (existing ? existing.playCount : 0)) || 0)),
            listenedSeconds: Math.max(0, Number(input.listenedSeconds ?? (existing ? existing.listenedSeconds : 0)) || 0),
            lastPlayedAt: Math.max(0, Math.floor(Number(input.lastPlayedAt ?? (existing ? existing.lastPlayedAt : 0)) || 0)),
            addedAt: Math.max(1, Math.floor(Number(input.addedAt ?? (existing ? existing.addedAt : now)) || now)),
            lyrics: input.lyrics !== undefined ? normalizeLyrics(input.lyrics) : (existing ? existing.lyrics : null),
            report: input.report !== undefined ? normalizeReport(input.report) : (existing ? existing.report : null)
        };
    }

    /** @returns {StagePrefs} */
    function loadPrefs() {
        const prefs = { ...DEFAULT_PREFS };
        SettingsStore.load(
            StorageKeys.STAGE_SETTINGS,
            prefs,
            ['theme', 'aiProvider', 'aiModel', 'carLine2', 'voiceFeedback', 'showVideoMonitor', 'lyricsViewMode', 'stageFontScale']
        );
        if (prefs.theme !== 'paper' && prefs.theme !== 'night') prefs.theme = 'paper';
        if (prefs.aiProvider !== 'claude' && prefs.aiProvider !== 'openai' && prefs.aiProvider !== 'gemini') {
            prefs.aiProvider = 'claude';
        }
        if (prefs.carLine2 !== 'identity' && prefs.carLine2 !== 'report') prefs.carLine2 = 'identity';
        if (prefs.lyricsViewMode !== 'prompter' && prefs.lyricsViewMode !== 'sheet') prefs.lyricsViewMode = 'prompter';
        prefs.stageFontScale = Math.min(1.6, Math.max(0.85, Number(prefs.stageFontScale) || 1));
        return prefs;
    }

    /** @param {Partial<StagePrefs>} partial @returns {StagePrefs} */
    function savePrefs(partial) {
        const next = { ...loadPrefs(), ...partial };
        SettingsStore.save(
            StorageKeys.STAGE_SETTINGS,
            next,
            ['theme', 'aiProvider', 'aiModel', 'carLine2', 'voiceFeedback', 'showVideoMonitor', 'lyricsViewMode', 'stageFontScale']
        );
        return next;
    }

    /** @returns {Promise<IDBDatabase>} */
    function openDb() {
        if (dbInstance) return Promise.resolve(dbInstance);
        if (openingPromise) return openingPromise;

        openingPromise = new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') {
                openingPromise = null;
                reject(new Error('IndexedDB is unavailable in this browser'));
                return;
            }
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_TRACKS)) {
                    db.createObjectStore(STORE_TRACKS, { keyPath: 'videoId' });
                }
                if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
                    db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains(STORE_META)) {
                    db.createObjectStore(STORE_META, { keyPath: 'key' });
                }
            };
            req.onsuccess = () => {
                const db = req.result;
                db.onversionchange = () => {
                    db.close();
                    if (dbInstance === db) dbInstance = null;
                };
                db.onclose = () => {
                    if (dbInstance === db) dbInstance = null;
                };
                dbInstance = db;
                openingPromise = null;
                resolve(db);
            };
            req.onerror = () => {
                openingPromise = null;
                reject(req.error || new Error('Failed to open Stage IndexedDB'));
            };
            req.onblocked = () => {
                openingPromise = null;
                reject(new Error('Stage IndexedDB open blocked by another tab'));
            };
        });
        return openingPromise;
    }

    /** @returns {Promise<boolean>} */
    async function ensurePersistentStorage() {
        if (!navigator.storage || typeof navigator.storage.persist !== 'function') {
            return false;
        }
        try {
            const already = typeof navigator.storage.persisted === 'function'
                ? await navigator.storage.persisted()
                : false;
            if (already) return true;
            return await navigator.storage.persist();
        } catch (_err) {
            return false;
        }
    }

    /**
     * @template T
     * @param {string} storeName
     * @param {'readonly' | 'readwrite'} mode
     * @param {(store: IDBObjectStore) => IDBRequest<T>} run
     * @returns {Promise<T>}
     */
    async function idbRequest(storeName, mode, run) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            const req = run(store);
            /** @type {T} */
            let value;
            req.onsuccess = () => { value = req.result; };
            tx.oncomplete = () => resolve(value);
            tx.onerror = () => reject(tx.error || req.error || new Error(`IndexedDB transaction failed on ${storeName}`));
            tx.onabort = () => reject(tx.error || new Error(`IndexedDB transaction aborted on ${storeName}`));
        });
    }

    /** @param {string} videoId @returns {Promise<StageTrackRecord | null>} */
    async function getTrack(videoId) {
        const id = extractVideoId(videoId);
        if (!id) return null;
        const row = await idbRequest(STORE_TRACKS, 'readonly', store => store.get(id));
        return row ? normalizeTrack(row) : null;
    }

    /** @returns {Promise<StageTrackRecord[]>} */
    async function getAllTracks() {
        const rows = await idbRequest(STORE_TRACKS, 'readonly', store => store.getAll());
        if (!Array.isArray(rows)) return [];
        /** @type {StageTrackRecord[]} */
        const tracks = [];
        for (const row of rows) {
            if (row && extractVideoId(row.videoId)) {
                tracks.push(normalizeTrack(row));
            }
        }
        return tracks;
    }

    /**
     * Merge non-destructive fields onto an existing track (preserving user's
     * star/play counts/listening time/offset/report unless explicitly provided).
     * @param {Partial<StageTrackRecord> & { videoId: string }} partial
     * @returns {Promise<StageTrackRecord>}
     */
    async function upsertTrack(partial) {
        const db = await openDb();
        /** @type {StageTrackRecord} */
        const saved = await new Promise((resolve, reject) => {
            const id = extractVideoId(partial.videoId);
            if (!id) {
                reject(new Error('upsertTrack requires a valid videoId'));
                return;
            }
            const tx = db.transaction(STORE_TRACKS, 'readwrite');
            const store = tx.objectStore(STORE_TRACKS);
            const getReq = store.get(id);
            /** @type {StageTrackRecord | null} */
            let nextRecord = null;
            getReq.onsuccess = () => {
                const existing = getReq.result ? normalizeTrack(getReq.result) : null;
                nextRecord = normalizeTrack(partial, existing);
                store.put(nextRecord);
            };
            tx.oncomplete = () => {
                if (nextRecord) resolve(nextRecord);
                else reject(new Error('upsertTrack failed to produce record'));
            };
            tx.onerror = () => reject(tx.error || new Error('upsertTrack failed'));
        });
        notifyChange(saved.videoId, 'track');
        return saved;
    }

    /**
     * Batch upsert tracks in a single transaction for speed.
     * @param {Array<Partial<StageTrackRecord> & { videoId: string }>} partials
     * @returns {Promise<StageTrackRecord[]>}
     */
    async function upsertTracks(partials) {
        if (!partials.length) return [];
        const db = await openDb();
        /** @type {StageTrackRecord[]} */
        const saved = [];
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_TRACKS, 'readwrite');
            const store = tx.objectStore(STORE_TRACKS);
            for (const partial of partials) {
                const id = extractVideoId(partial.videoId);
                if (!id) continue;
                const req = store.get(id);
                req.onsuccess = () => {
                    const existing = req.result ? normalizeTrack(req.result) : null;
                    const record = normalizeTrack(partial, existing);
                    saved.push(record);
                    store.put(record);
                };
            }
            tx.oncomplete = () => resolve(undefined);
            tx.onerror = () => reject(tx.error || new Error('upsertTracks failed'));
        });
        if (saved.length) notifyChange('*', 'batch');
        return saved;
    }

    /** @param {string} videoId @param {boolean} starred @returns {Promise<StageTrackRecord | null>} */
    async function setStarred(videoId, starred) {
        const existing = await getTrack(videoId);
        if (!existing) return null;
        const now = Date.now();
        return upsertTrack({
            videoId: existing.videoId,
            starred: Boolean(starred),
            starredAt: starred ? now : existing.starredAt,
            unstarredAt: starred ? existing.unstarredAt : now
        });
    }

    /**
     * @param {string} videoId
     * @param {number} deltaSec
     * @param {boolean} [isNewPlay]
     * @returns {Promise<StageTrackRecord | null>}
     */
    async function recordListening(videoId, deltaSec, isNewPlay = false) {
        const id = extractVideoId(videoId);
        if (!id) return null;
        const existing = await getTrack(id);
        if (!existing) return null;
        const safeDelta = Number.isFinite(deltaSec) && deltaSec > 0 ? Math.min(deltaSec, 30) : 0;
        const nextPlayCount = isNewPlay ? existing.playCount + 1 : existing.playCount;
        const nextListened = Number((existing.listenedSeconds + safeDelta).toFixed(2));
        return upsertTrack({
            videoId: id,
            playCount: nextPlayCount,
            listenedSeconds: nextListened,
            lastPlayedAt: Date.now()
        });
    }

    /** @param {string} videoId @param {StageLyricsRecord} lyrics @returns {Promise<StageTrackRecord | null>} */
    async function saveLyrics(videoId, lyrics) {
        const existing = await getTrack(videoId);
        if (!existing) return null;
        const prevOffset = existing.lyrics && Number.isFinite(existing.lyrics.offsetSec) ? existing.lyrics.offsetSec : 0;
        const merged = normalizeLyrics({
            ...lyrics,
            offsetSec: lyrics.offsetSec !== undefined ? lyrics.offsetSec : prevOffset
        });
        return upsertTrack({ videoId: existing.videoId, lyrics: merged });
    }

    /** @param {string} videoId @param {number} offsetSec @returns {Promise<StageTrackRecord | null>} */
    async function saveOffset(videoId, offsetSec) {
        const existing = await getTrack(videoId);
        if (!existing) return null;
        const baseLyrics = existing.lyrics || {
            kind: 'none',
            source: '',
            trackName: existing.title,
            artistName: existing.artist,
            durationSec: existing.durationSec,
            lines: [],
            plainText: '',
            offsetSec: 0,
            fetchedAt: Date.now()
        };
        const rounded = Math.round(Number(offsetSec) * 10) / 10;
        return upsertTrack({
            videoId: existing.videoId,
            lyrics: normalizeLyrics({ ...baseLyrics, offsetSec: rounded })
        });
    }

    /** @param {string} videoId @param {StageReportRecord} report @returns {Promise<StageTrackRecord | null>} */
    async function saveReport(videoId, report) {
        const existing = await getTrack(videoId);
        if (!existing) return null;
        return upsertTrack({ videoId: existing.videoId, report: normalizeReport(report) });
    }

    /** @returns {Promise<StageQueueSession>} */
    async function loadQueueSession() {
        const row = await idbRequest(STORE_SESSIONS, 'readonly', store => store.get('activeQueue'));
        if (!row || typeof row !== 'object') {
            return { id: 'activeQueue', items: [], currentVideoId: '', currentTimeSec: 0, updatedAt: 0 };
        }
        return {
            id: 'activeQueue',
            items: Array.isArray(row.items) ? row.items.filter(id => VIDEO_ID_PATTERN.test(id)) : [],
            currentVideoId: extractVideoId(row.currentVideoId),
            currentTimeSec: Math.max(0, Number(row.currentTimeSec) || 0),
            updatedAt: Number(row.updatedAt) || 0
        };
    }

    /** @param {Partial<StageQueueSession>} session @returns {Promise<StageQueueSession>} */
    async function saveQueueSession(session) {
        const current = await loadQueueSession();
        const next = {
            id: 'activeQueue',
            items: Array.isArray(session.items) ? session.items.filter(id => VIDEO_ID_PATTERN.test(id)) : current.items,
            currentVideoId: session.currentVideoId !== undefined ? extractVideoId(session.currentVideoId) : current.currentVideoId,
            currentTimeSec: session.currentTimeSec !== undefined ? Math.max(0, Number(session.currentTimeSec) || 0) : current.currentTimeSec,
            updatedAt: Date.now()
        };
        await idbRequest(STORE_SESSIONS, 'readwrite', store => store.put(next));
        return next;
    }

    /** @returns {Promise<StageShuffleSession>} */
    async function loadShuffleSession() {
        const row = await idbRequest(STORE_SESSIONS, 'readonly', store => store.get('shuffleDeck'));
        if (!row || typeof row !== 'object') {
            return { id: 'shuffleDeck', enabled: false, bag: [], history: [], updatedAt: 0 };
        }
        return {
            id: 'shuffleDeck',
            enabled: Boolean(row.enabled),
            bag: Array.isArray(row.bag) ? row.bag.filter(id => VIDEO_ID_PATTERN.test(id)) : [],
            history: Array.isArray(row.history) ? row.history.filter(id => VIDEO_ID_PATTERN.test(id)) : [],
            updatedAt: Number(row.updatedAt) || 0
        };
    }

    /** @param {Partial<StageShuffleSession>} session @returns {Promise<StageShuffleSession>} */
    async function saveShuffleSession(session) {
        const current = await loadShuffleSession();
        const next = {
            id: 'shuffleDeck',
            enabled: session.enabled !== undefined ? Boolean(session.enabled) : current.enabled,
            bag: Array.isArray(session.bag) ? session.bag.filter(id => VIDEO_ID_PATTERN.test(id)) : current.bag,
            history: Array.isArray(session.history) ? session.history.filter(id => VIDEO_ID_PATTERN.test(id)).slice(-100) : current.history,
            updatedAt: Date.now()
        };
        await idbRequest(STORE_SESSIONS, 'readwrite', store => store.put(next));
        return next;
    }

    /** @param {string} key */
    async function loadMeta(key) {
        const row = await idbRequest(STORE_META, 'readonly', store => store.get(key));
        return row && typeof row === 'object' && 'value' in row ? row.value : null;
    }

    /** @param {string} key @param {unknown} value */
    async function saveMeta(key, value) {
        await idbRequest(STORE_META, 'readwrite', store => store.put({ key, value }));
    }

    /**
     * Build a canonical portable `voice-wei-library` v1 snapshot from Stage tracks.
     * @param {'all' | 'favorites'} [scope]
     */
    async function exportLibraryJson(scope = 'favorites') {
        const tracks = await getAllTracks();
        /** @type {Record<string, any>} */
        const favorites = {};
        /** @type {Record<string, number>} */
        const removedFavorites = {};
        /** @type {Array<Record<string, any>>} */
        const listening = [];
        /** @type {Record<string, number>} */
        const lyricOffsets = {};
        /** @type {Record<string, any>} */
        const songReports = {};
        /** @type {Array<Record<string, any>>} */
        const songs = [];

        for (const track of tracks) {
            if (track.starred) {
                favorites[track.videoId] = {
                    videoId: track.videoId,
                    name: track.title,
                    artist: track.artist,
                    year: track.year,
                    album: track.album,
                    comment: track.comment,
                    searchTerm: track.searchQuery,
                    title: track.artist ? `${track.artist} - ${track.title}` : track.title,
                    channelTitle: track.channelTitle || track.artist,
                    duration: track.durationText,
                    durationSeconds: track.durationSec,
                    favoritedAt: track.starredAt || track.addedAt,
                    updatedAt: Math.max(track.starredAt || 0, track.unstarredAt || 0, track.addedAt)
                };
            } else if (track.unstarredAt > track.starredAt && track.unstarredAt > 0) {
                removedFavorites[track.videoId] = track.unstarredAt;
            }
            if (track.playCount > 0 || track.listenedSeconds > 0) {
                listening.push({
                    videoId: track.videoId,
                    name: track.title,
                    artist: track.artist,
                    title: track.artist ? `${track.artist} - ${track.title}` : track.title,
                    playCount: track.playCount,
                    listenedSeconds: Math.round(track.listenedSeconds),
                    lastPlayedAt: track.lastPlayedAt
                });
            }
            if (track.lyrics && track.lyrics.offsetSec) {
                lyricOffsets[track.videoId] = track.lyrics.offsetSec;
            }
            if (track.report) {
                songReports[track.videoId] = {
                    videoId: track.videoId,
                    ...track.report
                };
            }
            if (scope === 'all' || track.starred) {
                songs.push({
                    videoId: track.videoId,
                    name: track.title,
                    artist: track.artist,
                    year: track.year,
                    album: track.album,
                    title: track.artist ? `${track.artist} - ${track.title}` : track.title,
                    channelTitle: track.channelTitle,
                    duration: track.durationText,
                    durationSeconds: track.durationSec,
                    searchTerm: track.searchQuery
                });
            }
        }

        return {
            format: LIBRARY_FORMAT,
            version: LIBRARY_SCHEMA_VERSION,
            scope,
            title: scope === 'all' ? 'Stage Full Library' : 'Stage Favorites',
            exportedAt: Date.now(),
            favorites,
            removedFavorites,
            listening,
            lyricOffsets,
            songReports,
            songs
        };
    }

    /**
     * Merge an imported `voice-wei-library` JSON snapshot (or plain YouTube URL list)
     * into Stage's IndexedDB store using Last-Writer-Wins for star vs unstar timestamps.
     * @param {Record<string, any>} snapshot
     */
    async function mergeSnapshotObject(snapshot) {
        const existingList = await getAllTracks();
        /** @type {Map<string, StageTrackRecord>} */
        const byId = new Map(existingList.map(t => [t.videoId, t]));
        let added = 0;
        let starred = 0;

        /** @param {string} id @returns {StageTrackRecord | null} */
        const existingOrNull = id => byId.get(id) || null;
        /** @type {Array<Partial<StageTrackRecord> & { videoId: string }>} */
        const pending = [];

        const favEntries = snapshot.favorites && typeof snapshot.favorites === 'object'
            ? (Array.isArray(snapshot.favorites)
                ? snapshot.favorites.map(f => [extractVideoId(f && (f.videoId || f.url)), f])
                : Object.entries(snapshot.favorites))
            : [];
        const tombstones = snapshot.removedFavorites && typeof snapshot.removedFavorites === 'object'
            ? snapshot.removedFavorites
            : {};

        for (const [rawId, rawFav] of favEntries) {
            const videoId = extractVideoId(rawId || (rawFav && (rawFav.videoId || rawFav.url)));
            if (!videoId || !rawFav || typeof rawFav !== 'object') continue;
            const prev = existingOrNull(videoId);
            const remoteFavTs = Number(rawFav.updatedAt) || Number(rawFav.favoritedAt) || Date.now();
            const remoteUnstarTs = Number(tombstones[videoId]) || 0;
            const localLatest = prev ? Math.max(prev.starredAt || 0, prev.unstarredAt || 0) : 0;
            let nextStar = prev ? prev.starred : false;
            let nextStarTs = prev ? prev.starredAt : 0;
            let nextUnstarTs = prev ? prev.unstarredAt : 0;

            if (Math.max(remoteFavTs, remoteUnstarTs) >= localLatest) {
                if (remoteUnstarTs > remoteFavTs) {
                    nextStar = false;
                    nextUnstarTs = remoteUnstarTs;
                } else {
                    nextStar = true;
                    nextStarTs = remoteFavTs;
                }
            }
            if (!prev) added++;
            if (nextStar) starred++;
            pending.push({
                videoId,
                title: String(rawFav.name || rawFav.title || (prev ? prev.title : '') || videoId),
                artist: String(rawFav.artist || rawFav.channelTitle || (prev ? prev.artist : '')),
                album: String(rawFav.album || (prev ? prev.album : '')),
                year: String(rawFav.year || (prev ? prev.year : '')),
                channelTitle: String(rawFav.channelTitle || rawFav.artist || (prev ? prev.channelTitle : '')),
                durationText: String(rawFav.duration || (prev ? prev.durationText : '') || '--:--'),
                durationSec: Number(rawFav.durationSeconds) || (prev ? prev.durationSec : 0),
                searchQuery: String(rawFav.searchTerm || (prev ? prev.searchQuery : '')),
                comment: String(rawFav.comment || (prev ? prev.comment : '')),
                starred: nextStar,
                starredAt: nextStarTs,
                unstarredAt: nextUnstarTs
            });
        }

        // Apply standalone tombstones when remote unstar is newer than local star.
        for (const [rawId, rawTs] of Object.entries(tombstones)) {
            const videoId = extractVideoId(rawId);
            const ts = Number(rawTs) || 0;
            if (!videoId || !ts) continue;
            const prev = existingOrNull(videoId);
            if (prev && ts > Math.max(prev.starredAt || 0, prev.unstarredAt || 0)) {
                pending.push({ videoId, starred: false, unstarredAt: ts });
            }
        }

        if (Array.isArray(snapshot.songs)) {
            for (const rawSong of snapshot.songs) {
                if (!rawSong || typeof rawSong !== 'object') continue;
                const videoId = extractVideoId(rawSong.videoId || rawSong.url);
                if (!videoId) continue;
                const prev = existingOrNull(videoId);
                if (!prev && !pending.some(p => p.videoId === videoId)) added++;
                pending.push({
                    videoId,
                    title: String(rawSong.name || rawSong.title || videoId),
                    artist: String(rawSong.artist || rawSong.channelTitle || ''),
                    album: String(rawSong.album || ''),
                    year: String(rawSong.year || ''),
                    channelTitle: String(rawSong.channelTitle || rawSong.artist || ''),
                    durationText: String(rawSong.duration || '--:--'),
                    durationSec: Number(rawSong.durationSeconds) || 0,
                    searchQuery: String(rawSong.searchTerm || '')
                });
            }
        }

        const listeningList = Array.isArray(snapshot.listening)
            ? snapshot.listening
            : (snapshot.listening && typeof snapshot.listening === 'object' ? Object.values(snapshot.listening) : []);
        for (const rec of listeningList) {
            if (!rec || typeof rec !== 'object') continue;
            const videoId = extractVideoId(rec.videoId);
            if (!videoId) continue;
            const prev = existingOrNull(videoId);
            pending.push({
                videoId,
                title: String(rec.name || rec.title || (prev ? prev.title : '') || videoId),
                artist: String(rec.artist || (prev ? prev.artist : '')),
                playCount: Math.max(prev ? prev.playCount : 0, Number(rec.playCount) || 0),
                listenedSeconds: Math.max(prev ? prev.listenedSeconds : 0, Number(rec.listenedSeconds) || 0),
                lastPlayedAt: Math.max(prev ? prev.lastPlayedAt : 0, Number(rec.lastPlayedAt) || 0)
            });
        }

        const offsets = snapshot.lyricOffsets && typeof snapshot.lyricOffsets === 'object' ? snapshot.lyricOffsets : {};
        for (const [rawId, rawOffset] of Object.entries(offsets)) {
            const videoId = extractVideoId(rawId);
            const offsetSec = Number(rawOffset);
            if (!videoId || !Number.isFinite(offsetSec)) continue;
            const prev = existingOrNull(videoId);
            if (prev && prev.lyrics) {
                pending.push({ videoId, lyrics: { ...prev.lyrics, offsetSec } });
            } else {
                pending.push({
                    videoId,
                    lyrics: {
                        kind: 'none',
                        source: 'imported-offset',
                        trackName: prev ? prev.title : videoId,
                        artistName: prev ? prev.artist : '',
                        durationSec: prev ? prev.durationSec : 0,
                        lines: [],
                        plainText: '',
                        offsetSec,
                        fetchedAt: Date.now()
                    }
                });
            }
        }

        const reportsObj = snapshot.songReports && typeof snapshot.songReports === 'object'
            ? (Array.isArray(snapshot.songReports)
                ? Object.fromEntries(snapshot.songReports.map(r => [r && r.videoId, r]))
                : snapshot.songReports)
            : {};
        for (const [rawId, rawReport] of Object.entries(reportsObj)) {
            const videoId = extractVideoId(rawId || (rawReport && rawReport.videoId));
            const report = normalizeReport(rawReport);
            if (!videoId || !report) continue;
            pending.push({ videoId, report });
        }

        // Collapse multiple updates for the same videoId in insertion order.
        /** @type {Map<string, Partial<StageTrackRecord> & { videoId: string }>} */
        const collapsed = new Map();
        for (const item of pending) {
            const prev = collapsed.get(item.videoId);
            collapsed.set(item.videoId, prev ? { ...prev, ...item } : item);
        }
        await upsertTracks(Array.from(collapsed.values()));
        return { added, starred, mergedTracks: collapsed.size };
    }

    /**
     * Import from either `voice-wei-library` JSON or pasted/uploaded YouTube URL lines.
     * @param {string} rawText
     */
    async function importLibraryPayload(rawText) {
        const trimmed = String(rawText || '').trim();
        if (!trimmed) throw new Error('Import payload is empty');

        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            let parsed;
            try {
                parsed = JSON.parse(trimmed);
            } catch (_err) {
                throw new Error('Import JSON is malformed');
            }
            if (Array.isArray(parsed)) {
                const res = await mergeSnapshotObject({ songs: parsed });
                return { added: res.added, starred: res.starred, invalid: 0, skippedPersonalLinks: 0 };
            }
            if (!parsed || typeof parsed !== 'object') {
                throw new Error('Unsupported JSON library structure');
            }
            const res = await mergeSnapshotObject(parsed);
            return { added: res.added, starred: res.starred, invalid: 0, skippedPersonalLinks: 0 };
        }

        const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        /** @type {Array<Partial<StageTrackRecord> & { videoId: string }>} */
        const toAdd = [];
        let invalid = 0;
        let skippedPersonalLinks = 0;

        for (const line of lines) {
            if (/[?&]list=(?:RD|WL|LL)/i.test(line)) {
                skippedPersonalLinks++;
                continue;
            }
            const id = extractVideoId(line);
            if (!id) {
                invalid++;
                continue;
            }
            toAdd.push({ videoId: id, title: id, sourceKind: 'import' });
        }
        if (!toAdd.length && (invalid || skippedPersonalLinks)) {
            throw new Error(skippedPersonalLinks
                ? 'Skipped personal YouTube Mix / Watch Later links; no valid video IDs found'
                : 'No valid YouTube video URLs or IDs found');
        }
        const existingIds = new Set((await getAllTracks()).map(t => t.videoId));
        const newIds = toAdd.filter(item => !existingIds.has(item.videoId));
        await upsertTracks(toAdd);
        return { added: newIds.length, starred: 0, invalid, skippedPersonalLinks };
    }

    /**
     * One-way read-only import of favorites and playlist items from the Classic Lyrics tab.
     * Never writes to Classic storage keys.
     */
    async function importFromClassicLyrics() {
        const rawFavorites = SettingsStore.peekData(StorageKeys.PLAYER_FAVORITES);
        const rawPlaylist = SettingsStore.peekData(StorageKeys.PLAYER_PLAYLIST);
        const favMap = rawFavorites && typeof rawFavorites === 'object' ? rawFavorites : {};
        const songs = Array.isArray(rawPlaylist)
            ? rawPlaylist
            : (rawPlaylist && Array.isArray(rawPlaylist.items) ? rawPlaylist.items : []);

        const existing = await getAllTracks();
        const existingSet = new Set(existing.map(t => t.videoId));
        const res = await mergeSnapshotObject({ favorites: favMap, songs });
        return {
            added: res.added,
            starred: res.starred,
            updated: Math.max(0, res.mergedTracks - existingSet.size)
        };
    }

    // ---------------- VWS1 Encrypted Sync ----------------

    /** @param {Uint8Array} bytes */
    function bytesToHex(bytes) {
        let out = '';
        for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
        return out;
    }

    /** @param {string} rawSyncKey */
    async function deriveSyncKeys(rawSyncKey) {
        const keyText = String(rawSyncKey || '').trim();
        if (keyText.length < MIN_SYNC_KEY_LENGTH) {
            throw new Error(`Sync key must be at least ${MIN_SYNC_KEY_LENGTH} characters`);
        }
        if (!crypto || !crypto.subtle) {
            throw new Error('Encrypted sync requires Web Crypto (HTTPS or localhost)');
        }
        const baseKey = await crypto.subtle.importKey('raw', textEncoder.encode(keyText), 'HKDF', false, ['deriveBits', 'deriveKey']);
        const authBits = await crypto.subtle.deriveBits(
            { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO_AUTH },
            baseKey,
            256
        );
        const authTokenHex = bytesToHex(new Uint8Array(authBits));
        const encKey = await crypto.subtle.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO_ENCRYPT },
            baseKey,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
        return { authTokenHex, encKey };
    }

    /** @param {Response} response @returns {Promise<string>} */
    async function readSyncErrorMessage(response) {
        const raw = await response.text();
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
                return `${parsed.error.trim()} (HTTP ${response.status})`;
            }
        } catch (_ignored) {
            // Non-JSON proxy or HTML error page.
        }
        const snippet = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
        return snippet ? `HTTP ${response.status}: ${snippet}` : `HTTP ${response.status}`;
    }

    /** @param {string} rawSyncKey */
    async function syncStatus(rawSyncKey) {
        const { authTokenHex } = await deriveSyncKeys(rawSyncKey);
        const response = await fetch('proxy.php?sync=status', {
            method: 'GET',
            headers: { 'X-Voice-Wei-Sync-Token': authTokenHex }
        });
        if (!response.ok) throw new Error(await readSyncErrorMessage(response));
        return response.json();
    }

    /** @param {string} rawSyncKey */
    async function syncPullMerge(rawSyncKey) {
        const { authTokenHex, encKey } = await deriveSyncKeys(rawSyncKey);
        const response = await fetch('proxy.php?sync=library', {
            method: 'GET',
            headers: { 'X-Voice-Wei-Sync-Token': authTokenHex }
        });
        if (response.status === 204) {
            return { mergedTracks: 0, starred: 0, etag: 'empty' };
        }
        if (!response.ok) throw new Error(await readSyncErrorMessage(response));
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length < 32 || textDecoder.decode(bytes.slice(0, 4)) !== BLOB_MAGIC_TEXT) {
            throw new Error('Unrecognized encrypted sync blob header');
        }
        let plainBuffer;
        try {
            plainBuffer = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: bytes.slice(4, 16), additionalData: BLOB_MAGIC },
                encKey,
                bytes.slice(16)
            );
        } catch (_err) {
            throw new Error('Could not decrypt remote sync library (verify your sync key)');
        }
        const snapshot = JSON.parse(textDecoder.decode(new Uint8Array(plainBuffer)));
        const merged = await mergeSnapshotObject(snapshot);
        const etag = String(response.headers.get('ETag') || '').replace(/^"|"$/g, '');
        if (etag) await saveMeta('syncEtag', etag);
        await saveMeta('lastSyncAt', Date.now());
        return { mergedTracks: merged.mergedTracks, starred: merged.starred, etag };
    }

    /** @param {string} rawSyncKey */
    async function syncPush(rawSyncKey) {
        const { authTokenHex, encKey } = await deriveSyncKeys(rawSyncKey);
        const snapshot = await exportLibraryJson('favorites');
        const iv = new Uint8Array(12);
        crypto.getRandomValues(iv);
        const cipher = new Uint8Array(await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: BLOB_MAGIC },
            encKey,
            textEncoder.encode(JSON.stringify(snapshot))
        ));
        const blob = new Uint8Array(BLOB_MAGIC.length + iv.length + cipher.length);
        blob.set(BLOB_MAGIC, 0);
        blob.set(iv, BLOB_MAGIC.length);
        blob.set(cipher, BLOB_MAGIC.length + iv.length);

        const cachedEtag = await loadMeta('syncEtag');
        /** @type {Record<string, string>} */
        const headers = {
            'Content-Type': 'application/octet-stream',
            'X-Voice-Wei-Sync-Token': authTokenHex
        };
        if (typeof cachedEtag === 'string' && cachedEtag && cachedEtag !== 'empty') {
            headers['If-Match'] = `"${cachedEtag}"`;
        }
        const response = await fetch('proxy.php?sync=library', {
            method: 'POST',
            headers,
            body: blob
        });
        if (!response.ok) throw new Error(await readSyncErrorMessage(response));
        const data = await response.json();
        if (data && data.etag) await saveMeta('syncEtag', String(data.etag));
        await saveMeta('lastSyncAt', Date.now());
        return { ok: true, etag: String(data?.etag || ''), bytes: Number(data?.bytes) || blob.length };
    }

    /** @param {(videoId: string, kind: string) => void} fn */
    function onChange(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
    }

    return {
        loadPrefs,
        savePrefs,
        openDb,
        ensurePersistentStorage,
        getTrack,
        getAllTracks,
        upsertTrack,
        upsertTracks,
        setStarred,
        recordListening,
        saveLyrics,
        saveOffset,
        saveReport,
        loadQueueSession,
        saveQueueSession,
        loadShuffleSession,
        saveShuffleSession,
        loadMeta,
        saveMeta,
        exportLibraryJson,
        importLibraryPayload,
        importFromClassicLyrics,
        syncStatus,
        syncPullMerge,
        syncPush,
        onChange
    };
})();

window.StageStore = StageStore;
