// @ts-check
//-----------------------------------------------------------------------
// PLAYER LIBRARY SYNC, EXPORT & IMPORT
// Local JSON/URL export & import plus optional client-side AES-256-GCM
// encrypted sync through proxy.php?sync=library.
//
// Security invariant:
// - The sync key never leaves the browser. HKDF-SHA256 derives two
//   independent 256-bit keys:
//     * authTokenHex (info="auth"): sent in X-Voice-Wei-Sync-Token;
//       the server stores only SHA-256(authTokenHex).
//     * encKey (info="encrypt"): AES-256-GCM key used only client-side.
// - Blob wire format: "VWS1" (4 bytes) || iv (12 random bytes) ||
//   AES-256-GCM(UTF-8 JSON, aad="VWS1").
//-----------------------------------------------------------------------

const PlayerLibrarySync = (function () {
    'use strict';

    const FORMAT = 'voice-wei-library';
    const SCHEMA_VERSION = 1;
    const BLOB_MAGIC_TEXT = 'VWS1';
    const HKDF_SALT_TEXT = 'voice-wei-sync-v1';
    const HKDF_INFO_AUTH_TEXT = 'auth';
    const HKDF_INFO_ENCRYPT_TEXT = 'encrypt';
    const MIN_SYNC_KEY_LENGTH = 16;
    const AUTO_SYNC_DEBOUNCE_MS = 4000;
    const MAX_TOMBSTONES = 5000;
    const MAX_CONFLICT_RETRIES = 3;
    const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

    const textEncoder = new TextEncoder();
    const textDecoder = new TextDecoder();
    const BLOB_MAGIC = textEncoder.encode(BLOB_MAGIC_TEXT);
    const HKDF_SALT = textEncoder.encode(HKDF_SALT_TEXT);
    const HKDF_INFO_AUTH = textEncoder.encode(HKDF_INFO_AUTH_TEXT);
    const HKDF_INFO_ENCRYPT = textEncoder.encode(HKDF_INFO_ENCRYPT_TEXT);

    /** @param {Uint8Array} bytes */
    function bytesToHex(bytes) {
        let out = '';
        for (let i = 0; i < bytes.length; i++) {
            out += bytes[i].toString(16).padStart(2, '0');
        }
        return out;
    }

    /** @param {Uint8Array} bytes */
    function bytesToBase64Url(bytes) {
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    /** Generate a 256-bit random sync key (43 URL-safe characters). */
    function generateSyncKey() {
        const bytes = new Uint8Array(32);
        crypto.getRandomValues(bytes);
        return bytesToBase64Url(bytes);
    }

    /**
     * Derive the server auth token, its server-side SHA-256 hash, and the
     * client-only AES-256-GCM CryptoKey from one sync key.
     * @param {string} rawSyncKey
     * @returns {Promise<{ authTokenHex: string, authTokenSha256: string, encKey: CryptoKey }>}
     */
    async function deriveSyncKeys(rawSyncKey) {
        const keyText = String(rawSyncKey || '').trim();
        if (keyText.length < MIN_SYNC_KEY_LENGTH) {
            throw new Error(`Sync key must be at least ${MIN_SYNC_KEY_LENGTH} characters`);
        }
        if (!crypto || !crypto.subtle) {
            throw new Error('Encrypted sync requires Web Crypto (HTTPS or localhost)');
        }
        const baseKey = await crypto.subtle.importKey(
            'raw',
            textEncoder.encode(keyText),
            'HKDF',
            false,
            ['deriveBits', 'deriveKey']
        );
        const authBits = await crypto.subtle.deriveBits(
            { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO_AUTH },
            baseKey,
            256
        );
        const authTokenHex = bytesToHex(new Uint8Array(authBits));
        const authHashBits = await crypto.subtle.digest('SHA-256', textEncoder.encode(authTokenHex));
        const authTokenSha256 = bytesToHex(new Uint8Array(authHashBits));
        const encKey = await crypto.subtle.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO_ENCRYPT },
            baseKey,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
        return { authTokenHex, authTokenSha256, encKey };
    }

    /**
     * Validate VWS1 header and minimum AES-GCM length before deriving keys or decrypting.
     * @param {Uint8Array} bytes
     */
    function validateEncryptedBlobHeader(bytes) {
        if (bytes.length < 32) {
            throw new Error('Encrypted library payload is too short');
        }
        for (let i = 0; i < BLOB_MAGIC.length; i++) {
            if (bytes[i] !== BLOB_MAGIC[i]) {
                throw new Error('Unrecognized encrypted library header');
            }
        }
    }

    /**
     * Encrypt a library snapshot with an already-derived AES-256-GCM key.
     * @param {LibrarySnapshot} snapshot
     * @param {CryptoKey} encKey
     * @returns {Promise<Uint8Array>}
     */
    async function encryptSnapshotWithKey(snapshot, encKey) {
        const iv = new Uint8Array(12);
        crypto.getRandomValues(iv);
        const plaintext = textEncoder.encode(JSON.stringify(snapshot));
        const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: BLOB_MAGIC },
            encKey,
            plaintext
        ));
        const blob = new Uint8Array(BLOB_MAGIC.length + iv.length + ciphertext.length);
        blob.set(BLOB_MAGIC, 0);
        blob.set(iv, BLOB_MAGIC.length);
        blob.set(ciphertext, BLOB_MAGIC.length + iv.length);
        return blob;
    }

    /**
     * Encrypt a library snapshot into the VWS1 binary blob format.
     * @param {LibrarySnapshot} snapshot
     * @param {string} rawSyncKey
     * @returns {Promise<Uint8Array>}
     */
    async function encryptSnapshot(snapshot, rawSyncKey) {
        const { encKey } = await deriveSyncKeys(rawSyncKey);
        return encryptSnapshotWithKey(snapshot, encKey);
    }

    /**
     * Decrypt a VWS1 binary blob with an already-derived AES-256-GCM key.
     * @param {Uint8Array} bytes
     * @param {CryptoKey} encKey
     * @returns {Promise<LibrarySnapshot>}
     */
    async function decryptSnapshotWithKey(bytes, encKey) {
        validateEncryptedBlobHeader(bytes);
        const iv = bytes.slice(4, 16);
        const ciphertext = bytes.slice(16);
        let plainBuffer;
        try {
            plainBuffer = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv, additionalData: BLOB_MAGIC },
                encKey,
                ciphertext
            );
        } catch (_error) {
            throw new Error('Could not decrypt synced library (check your sync key)');
        }
        const parsed = JSON.parse(textDecoder.decode(new Uint8Array(plainBuffer)));
        return normalizeLibrarySnapshot(parsed);
    }

    /**
     * Decrypt a VWS1 binary blob back into a parsed JSON snapshot.
     * @param {Uint8Array | ArrayBuffer} rawBytes
     * @param {string} rawSyncKey
     * @returns {Promise<LibrarySnapshot>}
     */
    async function decryptSnapshot(rawBytes, rawSyncKey) {
        const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
        validateEncryptedBlobHeader(bytes);
        const { encKey } = await deriveSyncKeys(rawSyncKey);
        return decryptSnapshotWithKey(bytes, encKey);
    }

    /**
     * Extract an 11-character YouTube videoId from a URL or bare ID string.
     * @param {unknown} raw
     * @returns {string}
     */
    function extractVideoId(raw) {
        const text = String(raw || '').trim();
        if (!text) return '';
        if (VIDEO_ID_PATTERN.test(text)) return text;
        try {
            const parsed = new URL(text);
            const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
            if (host === 'youtu.be') {
                const candidate = parsed.pathname.split('/').filter(Boolean)[0] || '';
                return VIDEO_ID_PATTERN.test(candidate) ? candidate : '';
            }
            if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
                const v = parsed.searchParams.get('v') || '';
                if (VIDEO_ID_PATTERN.test(v)) return v;
                const parts = parsed.pathname.split('/').filter(Boolean);
                if (parts.length >= 2 && (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live')) {
                    return VIDEO_ID_PATTERN.test(parts[1]) ? parts[1] : '';
                }
            }
        } catch (_ignored) {
            // Fall through to inline URL extraction for mixed text lines.
        }
        const match = text.match(/(?:youtube\.com\/watch\?[^#\s]*\bv=|youtu\.be\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})\b/);
        return match ? match[1] : '';
    }

    /**
     * Normalize one favorite entry using PlayerSongs.createFavorite when available.
     * @param {any} raw
     * @param {string} [fallbackVideoId]
     * @returns {FavoriteData | null}
     */
    function normalizeFavorite(raw, fallbackVideoId = '') {
        if (!raw || typeof raw !== 'object') return null;
        const videoId = extractVideoId(raw.videoId || raw.video_id || raw.url || fallbackVideoId);
        if (!videoId) return null;
        const base = typeof PlayerSongs !== 'undefined' && PlayerSongs.createFavorite
            ? PlayerSongs.createFavorite({ ...raw, videoId })
            : {
                videoId,
                name: String(raw.name || raw.title || videoId).trim(),
                artist: String(raw.artist || raw.channelTitle || '').trim(),
                year: String(raw.year || '').trim(),
                album: String(raw.album || '').trim(),
                comment: String(raw.comment || '').trim(),
                searchTerm: String(raw.searchTerm || '').trim(),
                title: String(raw.title || raw.name || videoId).trim(),
                channelTitle: String(raw.channelTitle || raw.artist || '').trim(),
                duration: String(raw.duration || '--:--').trim() || '--:--',
                durationSeconds: Number(raw.durationSeconds) || 0,
                favoritedAt: Number(raw.favoritedAt) || 0
            };
        if (!base) return null;
        const favoritedAt = Number(raw.favoritedAt) > 0 ? Math.floor(Number(raw.favoritedAt)) : (base.favoritedAt || 0);
        const updatedAt = Number(raw.updatedAt) > 0 ? Math.floor(Number(raw.updatedAt)) : favoritedAt;
        return {
            ...base,
            favoritedAt,
            updatedAt
        };
    }

    /** @param {Record<string, number>} tombstones */
    function pruneTombstones(tombstones) {
        const entries = Object.entries(tombstones || {}).filter(
            ([videoId, ts]) => VIDEO_ID_PATTERN.test(videoId) && typeof ts === 'number' && Number.isFinite(ts) && ts > 0
        );
        if (entries.length <= MAX_TOMBSTONES) {
            return Object.fromEntries(entries);
        }
        entries.sort((a, b) => b[1] - a[1]);
        return Object.fromEntries(entries.slice(0, MAX_TOMBSTONES));
    }

    /**
     * Build a canonical voice-wei-library v1 snapshot.
     * @param {{
     *   favorites?: Record<string, FavoriteData>,
     *   removedFavorites?: Record<string, number>,
     *   listening?: SongListeningRecord[] | Record<string, SongListeningRecord>,
     *   lyricOffsets?: Record<string, number>,
     *   songReports?: SongReportRecord[] | Record<string, SongReportRecord>,
     *   songs?: Song[],
     *   scope?: 'favorites' | 'playlist',
     *   title?: string,
     *   exportedAt?: number
     * }} input
     * @returns {LibrarySnapshot}
     */
    function buildLibrarySnapshot(input) {
        const scope = input.scope === 'playlist' ? 'playlist' : 'favorites';
        /** @type {Record<string, FavoriteData>} */
        const favorites = {};
        for (const [key, entry] of Object.entries(input.favorites || {})) {
            const norm = normalizeFavorite(entry, key);
            if (norm) favorites[norm.videoId] = norm;
        }
        const removedFavorites = pruneTombstones(input.removedFavorites || {});

        /** @type {Record<string, SongListeningRecord>} */
        const listening = {};
        const listeningValues = Array.isArray(input.listening)
            ? input.listening
            : Object.values(input.listening || {});
        for (const record of listeningValues) {
            if (!record || !VIDEO_ID_PATTERN.test(String(record.videoId || ''))) continue;
            const playCount = Math.max(0, Math.floor(Number(record.playCount) || 0));
            const listenedSeconds = Math.max(0, Math.round((Number(record.listenedSeconds) || 0) * 1000) / 1000);
            if (playCount === 0 && listenedSeconds === 0) continue;
            listening[record.videoId] = {
                videoId: record.videoId,
                playCount,
                listenedSeconds,
                firstPlayedAt: String(record.firstPlayedAt || ''),
                lastPlayedAt: String(record.lastPlayedAt || '')
            };
        }

        /** @type {Record<string, number>} */
        const lyricOffsets = {};
        for (const [videoId, rawOffset] of Object.entries(input.lyricOffsets || {})) {
            if (!VIDEO_ID_PATTERN.test(videoId)) continue;
            const num = Number(rawOffset);
            if (Number.isFinite(num) && num !== 0) {
                lyricOffsets[videoId] = Math.round(num * 100) / 100;
            }
        }

        /** @type {Record<string, SongReportRecord>} */
        const songReports = {};
        const reportValues = Array.isArray(input.songReports)
            ? input.songReports
            : Object.values(input.songReports || {});
        for (const report of reportValues) {
            if (!report || !VIDEO_ID_PATTERN.test(String(report.videoId || '')) || !Array.isArray(report.entries) || report.entries.length === 0) {
                continue;
            }
            songReports[report.videoId] = report;
        }

        /** @type {Song[]} */
        const songs = [];
        const seenSongIds = new Set();
        const sourceSongs = Array.isArray(input.songs) && input.songs.length > 0
            ? input.songs
            : Object.values(favorites).sort((a, b) => (b.favoritedAt || 0) - (a.favoritedAt || 0));
        for (const entry of sourceSongs) {
            const norm = normalizeFavorite(entry);
            if (!norm || seenSongIds.has(norm.videoId)) continue;
            seenSongIds.add(norm.videoId);
            const { favoritedAt: _f, updatedAt: _u, ...songOnly } = norm;
            songs.push(songOnly);
        }

        return {
            format: FORMAT,
            version: SCHEMA_VERSION,
            exportedAt: Number(input.exportedAt) || Date.now(),
            scope,
            title: String(input.title || (scope === 'playlist' ? 'Voice-Wei Playlist' : 'Voice-Wei Favorites')).trim(),
            favorites,
            removedFavorites,
            listening,
            lyricOffsets,
            songReports,
            songs
        };
    }

    /**
     * Normalize any parsed JSON object into a LibrarySnapshot.
     * Accepts voice-wei-library JSON, plain arrays of song objects, or { songs: [...] }.
     * @param {any} parsed
     * @returns {LibrarySnapshot}
     */
    function normalizeLibrarySnapshot(parsed) {
        if (Array.isArray(parsed)) {
            /** @type {Record<string, FavoriteData>} */
            const favorites = {};
            for (const entry of parsed) {
                const norm = normalizeFavorite(entry);
                if (norm) favorites[norm.videoId] = norm;
            }
            return buildLibrarySnapshot({ favorites, songs: Object.values(favorites) });
        }
        if (!parsed || typeof parsed !== 'object') {
            throw new Error('Imported data is not a JSON object or song list');
        }
        /** @type {Record<string, FavoriteData>} */
        const favorites = {};
        if (parsed.favorites && typeof parsed.favorites === 'object' && !Array.isArray(parsed.favorites)) {
            for (const [key, entry] of Object.entries(parsed.favorites)) {
                const norm = normalizeFavorite(entry, key);
                if (norm) favorites[norm.videoId] = norm;
            }
        }
        if (Array.isArray(parsed.songs)) {
            for (const entry of parsed.songs) {
                const norm = normalizeFavorite(entry);
                if (norm && !favorites[norm.videoId]) {
                    favorites[norm.videoId] = norm;
                }
            }
        }
        return buildLibrarySnapshot({
            favorites,
            removedFavorites: parsed.removedFavorites || {},
            listening: parsed.listening || {},
            lyricOffsets: parsed.lyricOffsets || {},
            songReports: parsed.songReports || {},
            songs: Array.isArray(parsed.songs) ? parsed.songs : undefined,
            scope: parsed.scope === 'playlist' ? 'playlist' : 'favorites',
            title: typeof parsed.title === 'string' ? parsed.title : undefined,
            exportedAt: Number(parsed.exportedAt) || Date.now()
        });
    }

    /**
     * Parse an imported JSON file or plain-text list of YouTube URLs / video IDs.
     * @param {string} rawText
     * @returns {LibrarySnapshot}
     */
    function parseImportedLibrary(rawText) {
        const trimmed = String(rawText || '').trim();
        if (!trimmed) {
            throw new Error('Import text is empty');
        }
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            return normalizeLibrarySnapshot(JSON.parse(trimmed));
        }
        const now = Date.now();
        /** @type {Record<string, FavoriteData>} */
        const favorites = {};
        /** @type {Song[]} */
        const songs = [];
        for (const rawLine of trimmed.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const videoId = extractVideoId(line);
            if (!videoId || favorites[videoId]) continue;
            const norm = normalizeFavorite({
                videoId,
                name: videoId,
                title: videoId,
                favoritedAt: now,
                updatedAt: now
            });
            if (norm) {
                favorites[videoId] = norm;
                songs.push(norm);
            }
        }
        if (songs.length === 0) {
            throw new Error('No voice-wei JSON or YouTube video links found');
        }
        return buildLibrarySnapshot({ favorites, songs, exportedAt: now });
    }

    /**
     * Pick the richer favorite record when merging two versions of the same videoId.
     * @param {FavoriteData} a
     * @param {FavoriteData} b
     * @returns {FavoriteData}
     */
    function mergeFavoriteRecord(a, b) {
        const aTime = Number(a.updatedAt || a.favoritedAt) || 0;
        const bTime = Number(b.updatedAt || b.favoritedAt) || 0;
        const primary = bTime > aTime ? b : a;
        const fallback = primary === b ? a : b;
        const pickText = (/** @type {string} */ p, /** @type {string} */ f) => {
            const cleanP = String(p || '').trim();
            const cleanF = String(f || '').trim();
            if (cleanP && cleanP !== primary.videoId && cleanP !== '--:--') return cleanP;
            if (cleanF && cleanF !== primary.videoId && cleanF !== '--:--') return cleanF;
            return cleanP || cleanF;
        };
        const positiveTimes = [Number(a.favoritedAt) || 0, Number(b.favoritedAt) || 0].filter(t => t > 0);
        const favoritedAt = positiveTimes.length > 0 ? Math.min(...positiveTimes) : 0;
        const updatedAt = Math.max(aTime, bTime, favoritedAt);
        return {
            videoId: primary.videoId,
            name: pickText(primary.name, fallback.name) || primary.videoId,
            artist: pickText(primary.artist, fallback.artist),
            year: pickText(primary.year, fallback.year),
            album: pickText(primary.album, fallback.album),
            comment: pickText(primary.comment, fallback.comment),
            searchTerm: pickText(primary.searchTerm, fallback.searchTerm),
            title: pickText(primary.title, fallback.title) || primary.videoId,
            channelTitle: pickText(primary.channelTitle, fallback.channelTitle),
            duration: pickText(primary.duration, fallback.duration) || '--:--',
            durationSeconds: Number(primary.durationSeconds) || Number(fallback.durationSeconds) || 0,
            favoritedAt,
            updatedAt
        };
    }

    /** @param {FavoriteData} a @param {FavoriteData} b */
    function favoriteEquals(a, b) {
        return a.videoId === b.videoId
            && a.name === b.name
            && a.artist === b.artist
            && a.year === b.year
            && a.album === b.album
            && a.comment === b.comment
            && a.title === b.title
            && a.channelTitle === b.channelTitle
            && a.duration === b.duration
            && a.durationSeconds === b.durationSeconds
            && (a.favoritedAt || 0) === (b.favoritedAt || 0)
            && (a.updatedAt || a.favoritedAt || 0) === (b.updatedAt || b.favoritedAt || 0);
    }

    /**
     * Deterministic, commutative CRDT merge of local and remote snapshots.
     * When applyTombstones is false (manual file import), existing local
     * favorites are never deleted by tombstones in the imported file.
     * @param {LibrarySnapshot} local
     * @param {LibrarySnapshot} remote
     * @param {{ applyTombstones?: boolean }} [options]
     * @returns {{ merged: LibrarySnapshot, summary: LibraryMergeSummary, remoteChanged: boolean }}
     */
    function mergeLibrarySnapshots(local, remote, options = {}) {
        const applyTombstones = options.applyTombstones !== false;
        const allIds = new Set([
            ...Object.keys(local.favorites || {}),
            ...Object.keys(remote.favorites || {}),
            ...Object.keys(local.removedFavorites || {}),
            ...(applyTombstones ? Object.keys(remote.removedFavorites || {}) : [])
        ]);

        /** @type {Record<string, FavoriteData>} */
        const mergedFavorites = {};
        /** @type {Record<string, number>} */
        const mergedRemoved = {};
        let addedFavorites = 0;
        let removedFavorites = 0;
        let updatedFavorites = 0;
        let remoteChanged = false;

        for (const videoId of allIds) {
            const lFav = local.favorites[videoId] || null;
            const rFav = remote.favorites[videoId] || null;
            const lRem = Number(local.removedFavorites[videoId]) || 0;
            const rRem = applyTombstones ? (Number(remote.removedFavorites[videoId]) || 0) : 0;

            const lFavTime = lFav ? (Number(lFav.updatedAt || lFav.favoritedAt) || 0) : -1;
            const rFavTime = rFav ? (Number(rFav.updatedAt || rFav.favoritedAt) || 0) : -1;
            const favTime = Math.max(lFavTime, rFavTime);
            const remTime = Math.max(lRem, rRem);

            if (remTime > 0 && remTime > favTime) {
                mergedRemoved[videoId] = remTime;
                if (lFav) removedFavorites++;
                if (rFav || (Number(remote.removedFavorites[videoId]) || 0) !== remTime) {
                    remoteChanged = true;
                }
            } else if (lFav || rFav) {
                const combined = lFav && rFav
                    ? mergeFavoriteRecord(lFav, rFav)
                    : /** @type {FavoriteData} */ (lFav || rFav);
                mergedFavorites[videoId] = combined;
                if (!lFav) {
                    addedFavorites++;
                } else if (!favoriteEquals(lFav, combined)) {
                    updatedFavorites++;
                }
                if (!rFav || !favoriteEquals(rFav, combined) || (Number(remote.removedFavorites[videoId]) || 0) > 0) {
                    remoteChanged = true;
                }
            }
        }

        // Listening stats: monotonic max/min per videoId.
        /** @type {Record<string, SongListeningRecord>} */
        const mergedListening = {};
        let mergedListeningCount = 0;
        const listeningIds = new Set([
            ...Object.keys(local.listening || {}),
            ...Object.keys(remote.listening || {})
        ]);
        for (const videoId of listeningIds) {
            const lRec = local.listening[videoId];
            const rRec = remote.listening[videoId];
            if (!lRec && rRec) {
                mergedListening[videoId] = { ...rRec };
                mergedListeningCount++;
            } else if (lRec && !rRec) {
                mergedListening[videoId] = { ...lRec };
                remoteChanged = true;
            } else if (lRec && rRec) {
                const playCount = Math.max(lRec.playCount || 0, rRec.playCount || 0);
                const listenedSeconds = Math.round(Math.max(lRec.listenedSeconds || 0, rRec.listenedSeconds || 0) * 1000) / 1000;
                const firsts = [lRec.firstPlayedAt, rRec.firstPlayedAt].filter(Boolean).sort();
                const lasts = [lRec.lastPlayedAt, rRec.lastPlayedAt].filter(Boolean).sort();
                const combined = {
                    videoId,
                    playCount,
                    listenedSeconds,
                    firstPlayedAt: firsts[0] || '',
                    lastPlayedAt: lasts[lasts.length - 1] || ''
                };
                mergedListening[videoId] = combined;
                if (combined.playCount !== lRec.playCount || combined.listenedSeconds !== lRec.listenedSeconds
                    || combined.firstPlayedAt !== lRec.firstPlayedAt || combined.lastPlayedAt !== lRec.lastPlayedAt) {
                    mergedListeningCount++;
                }
                if (combined.playCount !== rRec.playCount || combined.listenedSeconds !== rRec.listenedSeconds
                    || combined.firstPlayedAt !== rRec.firstPlayedAt || combined.lastPlayedAt !== rRec.lastPlayedAt) {
                    remoteChanged = true;
                }
            }
        }

        // Lyric timing offsets: fill missing locally, keep local on conflict unless remote is newer snapshot.
        /** @type {Record<string, number>} */
        const mergedOffsets = { ...(local.lyricOffsets || {}) };
        let mergedOffsetsCount = 0;
        const remoteNewer = (remote.exportedAt || 0) > (local.exportedAt || 0);
        for (const [videoId, rOffset] of Object.entries(remote.lyricOffsets || {})) {
            if (!(videoId in mergedOffsets)) {
                mergedOffsets[videoId] = rOffset;
                mergedOffsetsCount++;
            } else if (mergedOffsets[videoId] !== rOffset) {
                if (remoteNewer) {
                    mergedOffsets[videoId] = rOffset;
                    mergedOffsetsCount++;
                } else {
                    remoteChanged = true;
                }
            }
        }
        for (const [videoId, lOffset] of Object.entries(local.lyricOffsets || {})) {
            if (remote.lyricOffsets[videoId] !== lOffset) {
                remoteChanged = true;
            }
        }

        // Song reports: keep newer generatedAt per videoId.
        /** @type {Record<string, SongReportRecord>} */
        const mergedReports = { ...(local.songReports || {}) };
        let mergedReportsCount = 0;
        for (const [videoId, rReport] of Object.entries(remote.songReports || {})) {
            const lReport = mergedReports[videoId];
            if (!lReport || (Number(rReport.generatedAt) || 0) > (Number(lReport.generatedAt) || 0)) {
                mergedReports[videoId] = rReport;
                mergedReportsCount++;
            } else if ((Number(lReport.generatedAt) || 0) > (Number(rReport.generatedAt) || 0)) {
                remoteChanged = true;
            }
        }
        for (const videoId of Object.keys(local.songReports || {})) {
            if (!remote.songReports[videoId]) {
                remoteChanged = true;
            }
        }

        const merged = buildLibrarySnapshot({
            favorites: mergedFavorites,
            removedFavorites: mergedRemoved,
            listening: mergedListening,
            lyricOffsets: mergedOffsets,
            songReports: mergedReports,
            scope: 'favorites',
            title: local.title || remote.title || 'Voice-Wei Favorites',
            exportedAt: Math.max(Date.now(), local.exportedAt || 0, remote.exportedAt || 0)
        });

        return {
            merged,
            remoteChanged,
            summary: {
                addedFavorites,
                removedFavorites,
                updatedFavorites,
                mergedListening: mergedListeningCount,
                mergedOffsets: mergedOffsetsCount,
                mergedReports: mergedReportsCount
            }
        };
    }

    /**
     * Format a list of songs as one YouTube watch URL per line.
     * @param {Song[]} songs
     */
    function formatSongsAsUrls(songs) {
        return (songs || [])
            .map(song => extractVideoId(song?.videoId))
            .filter(Boolean)
            .map(videoId => `https://www.youtube.com/watch?v=${videoId}`)
            .join('\n');
    }

    /** @param {string} etag */
    function cleanEtag(etag) {
        return String(etag || '').replace(/^W\//, '').replace(/^"+|"+$/g, '').trim();
    }

    /** @param {number} epochMs */
    function formatClock(epochMs) {
        if (!epochMs) return '';
        const d = new Date(epochMs);
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    /** @param {string} filename @param {string} content @param {string} mimeType */
    function triggerDownload(filename, content, mimeType) {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /** @param {PlayerController} controller */
    function install(controller) {
        controller.favoriteTombstones = PlayerStorage.loadFavoriteTombstones();
        controller.syncSettings = PlayerStorage.loadSyncSettings();
        controller.syncInFlight = false;
        controller.syncDirtyLocal = false;
        controller.syncLocalRevision = 0;
        controller.syncSyncedRevision = 0;
        controller.syncAutoTimer = null;
        controller.syncLastError = '';

        /** @type {ReturnType<typeof setTimeout> | null} */
        let confirmRemoveTimer = null;
        let confirmRemoveArmed = false;

        Object.assign(controller, /** @type {ThisType<PlayerController>} */ ({
            setupLibrarySyncUI() {
                const exportFavBtn = document.getElementById('exportFavoritesBtn');
                const exportPlaylistBtn = document.getElementById('exportPlaylistBtn');
                const copyLinksBtn = document.getElementById('copyPlaylistUrlsBtn');
                const importBtn = document.getElementById('importLibraryBtn');
                const importInput = /** @type {HTMLInputElement | null} */ (document.getElementById('importLibraryInput'));
                const quickSyncBtn = document.getElementById('syncLibraryBtn');

                exportFavBtn?.addEventListener('click', () => { void this.exportLibraryFile('favorites'); });
                exportPlaylistBtn?.addEventListener('click', () => { void this.exportLibraryFile('playlist'); });
                copyLinksBtn?.addEventListener('click', () => { void this.copyShownOrFavoriteLinks(); });
                if (importBtn && importInput) {
                    importBtn.addEventListener('click', () => importInput.click());
                    importInput.addEventListener('change', () => {
                        const file = importInput.files && importInput.files[0];
                        if (file) {
                            void this.importLibraryFile(file);
                            importInput.value = '';
                        }
                    });
                }
                quickSyncBtn?.addEventListener('click', () => { void this.syncLibraryNow({ reason: 'manual' }); });

                // Settings panel sync controls
                const keyInput = /** @type {HTMLInputElement | null} */ (document.getElementById('syncKeyInput'));
                const saveKeyBtn = document.getElementById('saveSyncKeyBtn');
                const generateKeyBtn = document.getElementById('generateSyncKeyBtn');
                const showKeyBtn = document.getElementById('showSyncKeyBtn');
                const changeKeyBtn = document.getElementById('changeSyncKeyBtn');
                const removeKeyBtn = document.getElementById('removeSyncKeyBtn');
                const copyAuthBtn = document.getElementById('copySyncServerAuthBtn');
                const settingsSyncNowBtn = document.getElementById('settingsSyncNowBtn');
                const autoSyncToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('autoSyncLibraryToggle'));

                saveKeyBtn?.addEventListener('click', () => {
                    if (!keyInput) return;
                    void this.saveSyncKey(keyInput.value).then(saved => {
                        if (saved) keyInput.value = '';
                    });
                });
                keyInput?.addEventListener('keydown', event => {
                    if (event.key === 'Enter') {
                        void this.saveSyncKey(keyInput.value).then(saved => {
                            if (saved) keyInput.value = '';
                        });
                    }
                });
                generateKeyBtn?.addEventListener('click', () => {
                    const generated = generateSyncKey();
                    if (keyInput) {
                        keyInput.type = 'text';
                        keyInput.value = generated;
                        keyInput.focus();
                        keyInput.select();
                    }
                    void this.saveSyncKey(generated).then(() => {
                        this.updateStatus('Generated and saved a new sync key - copy it for yt-playlist-maker and your other devices');
                    });
                });
                showKeyBtn?.addEventListener('click', () => {
                    const statusEl = document.getElementById('syncKeyDisplay');
                    if (!statusEl) return;
                    if (showKeyBtn.textContent === 'Show') {
                        statusEl.textContent = this.syncSettings.key;
                        showKeyBtn.textContent = 'Hide';
                    } else {
                        this.updateSyncUI();
                        showKeyBtn.textContent = 'Show';
                    }
                });
                changeKeyBtn?.addEventListener('click', () => {
                    const inputRow = document.getElementById('syncKeyInputRow');
                    const actionsRow = document.getElementById('syncKeyActions');
                    if (inputRow) inputRow.style.display = 'flex';
                    if (actionsRow) actionsRow.style.display = 'none';
                });
                removeKeyBtn?.addEventListener('click', () => {
                    if (!confirmRemoveArmed) {
                        confirmRemoveArmed = true;
                        removeKeyBtn.textContent = 'Confirm remove';
                        if (confirmRemoveTimer) clearTimeout(confirmRemoveTimer);
                        confirmRemoveTimer = setTimeout(() => {
                            confirmRemoveArmed = false;
                            removeKeyBtn.textContent = 'Remove';
                        }, 5000);
                        return;
                    }
                    confirmRemoveArmed = false;
                    if (confirmRemoveTimer) clearTimeout(confirmRemoveTimer);
                    removeKeyBtn.textContent = 'Remove';
                    this.removeSyncKey();
                });
                copyAuthBtn?.addEventListener('click', () => { void this.copySyncServerAuthJson(); });
                settingsSyncNowBtn?.addEventListener('click', () => { void this.syncLibraryNow({ reason: 'manual' }); });
                if (autoSyncToggle) {
                    autoSyncToggle.checked = this.syncSettings.autoSync;
                    autoSyncToggle.addEventListener('input', () => {
                        this.syncSettings.autoSync = autoSyncToggle.checked;
                        PlayerStorage.saveSyncSettings(this.syncSettings);
                        this.updateSyncUI();
                        if (this.syncSettings.autoSync && this.syncSettings.key) {
                            this.scheduleAutoSync();
                        }
                    });
                }

                this.updateSyncUI();
            },

            updateSyncUI() {
                const hasKey = Boolean(this.syncSettings && this.syncSettings.key);
                const keyDisplay = document.getElementById('syncKeyDisplay');
                const inputRow = document.getElementById('syncKeyInputRow');
                const actionsRow = document.getElementById('syncKeyActions');
                const statusEl = document.getElementById('syncStatusText');
                const quickSyncBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('syncLibraryBtn'));
                const settingsSyncBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('settingsSyncNowBtn'));
                const copyAuthBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('copySyncServerAuthBtn'));
                const autoSyncToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('autoSyncLibraryToggle'));

                if (keyDisplay) {
                    keyDisplay.textContent = hasKey
                        ? `Sync key saved (${this.syncSettings.key.slice(0, 6)}...)`
                        : 'No sync key set';
                }
                if (inputRow) inputRow.style.display = hasKey ? 'none' : 'flex';
                if (actionsRow) actionsRow.style.display = hasKey ? 'flex' : 'none';
                if (autoSyncToggle) autoSyncToggle.checked = Boolean(this.syncSettings?.autoSync);
                if (copyAuthBtn) copyAuthBtn.disabled = !hasKey;
                if (settingsSyncBtn) {
                    settingsSyncBtn.disabled = !hasKey || this.syncInFlight;
                    settingsSyncBtn.textContent = this.syncInFlight ? 'Syncing...' : 'Sync now';
                }
                if (quickSyncBtn) {
                    quickSyncBtn.hidden = !hasKey;
                    quickSyncBtn.disabled = this.syncInFlight;
                    quickSyncBtn.textContent = this.syncInFlight ? 'Syncing...' : 'Sync';
                }
                if (statusEl) {
                    const favCount = Object.keys(this.favorites || {}).length;
                    if (!hasKey) {
                        statusEl.textContent = `${favCount} favorites saved locally in this browser`;
                        statusEl.classList.remove('is-error');
                    } else if (this.syncInFlight) {
                        statusEl.textContent = 'Syncing encrypted library...';
                        statusEl.classList.remove('is-error');
                    } else if (this.syncLastError) {
                        statusEl.textContent = `Sync failed: ${this.syncLastError}`;
                        statusEl.classList.add('is-error');
                    } else if (this.syncSettings.lastSyncedAt) {
                        statusEl.textContent = `Synced ${formatClock(this.syncSettings.lastSyncedAt)} · ${favCount} favorites`;
                        statusEl.classList.remove('is-error');
                    } else {
                        statusEl.textContent = `Ready to sync · ${favCount} favorites`;
                        statusEl.classList.remove('is-error');
                    }
                }
            },

            markLibraryDirty() {
                this.syncLocalRevision += 1;
                this.syncDirtyLocal = true;
                this.scheduleAutoSync();
            },

            scheduleAutoSync() {
                if (!this.syncSettings?.key || !this.syncSettings.autoSync) return;
                if (this.syncAutoTimer !== null) clearTimeout(this.syncAutoTimer);
                this.syncAutoTimer = setTimeout(() => {
                    this.syncAutoTimer = null;
                    void this.syncLibraryNow({ reason: 'auto', quiet: true });
                }, AUTO_SYNC_DEBOUNCE_MS);
            },

            /** @param {'favorites' | 'playlist'} [scope] */
            async buildLibrarySnapshot(scope = 'favorites') {
                const listening = window.PlayerHistoryDB
                    ? await window.PlayerHistoryDB.listSongListening()
                    : [];
                const lyricOffsets = window.PlayerHistoryDB
                    ? await window.PlayerHistoryDB.listLyricOffsets()
                    : {};
                const songReports = window.PlayerHistoryDB
                    ? await window.PlayerHistoryDB.listSongReports()
                    : [];

                if (scope === 'playlist') {
                    const shown = this.playlist.filter(item => this.itemPassesPlaylistView(item));
                    const shownIds = new Set(shown.map(item => item.videoId));
                    /** @type {Record<string, FavoriteData>} */
                    const shownFavorites = {};
                    for (const item of shown) {
                        if (this.favorites[item.videoId]) {
                            shownFavorites[item.videoId] = this.favorites[item.videoId];
                        }
                    }
                    /** @type {Record<string, number>} */
                    const shownOffsets = {};
                    for (const [videoId, offset] of Object.entries(lyricOffsets)) {
                        if (shownIds.has(videoId)) shownOffsets[videoId] = offset;
                    }
                    return buildLibrarySnapshot({
                        favorites: shownFavorites,
                        listening: listening.filter(record => shownIds.has(record.videoId)),
                        lyricOffsets: shownOffsets,
                        songReports: songReports.filter(report => shownIds.has(report.videoId)),
                        songs: shown,
                        scope: 'playlist',
                        title: 'Voice-Wei Playlist'
                    });
                }

                // Order favorites: if playlist is non-empty and sorted, keep favorite
                // recency order (newest starred first) for clean, stable exports.
                return buildLibrarySnapshot({
                    favorites: this.favorites,
                    removedFavorites: this.favoriteTombstones,
                    listening,
                    lyricOffsets,
                    songReports,
                    scope: 'favorites',
                    title: 'Voice-Wei Favorites'
                });
            },

            /** @param {'favorites' | 'playlist'} scope */
            async exportLibraryFile(scope) {
                try {
                    const snapshot = await this.buildLibrarySnapshot(scope);
                    const count = snapshot.songs.length;
                    if (count === 0) {
                        this.updateStatus(scope === 'playlist'
                            ? 'No shown songs in the playlist to export'
                            : 'No favorites saved to export');
                        return;
                    }
                    const dateStamp = new Date().toISOString().slice(0, 10);
                    const filename = scope === 'playlist'
                        ? `voice-wei-playlist-${dateStamp}.json`
                        : `voice-wei-favorites-${dateStamp}.json`;
                    triggerDownload(filename, JSON.stringify(snapshot, null, 2), 'application/json');
                    const label = scope === 'playlist' ? 'shown playlist song' : 'favorite';
                    const summary = `Exported ${count} ${label}${count === 1 ? '' : 's'} to ${filename}`;
                    this.updateStatus(summary);
                    this.addMessage('claude', 'Library export', summary);
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    this.logError('Library Export Error', error);
                    this.updateStatus(`Export failed: ${message}`);
                }
            },

            async copyShownOrFavoriteLinks() {
                const shown = this.playlist.filter(item => this.itemPassesPlaylistView(item));
                const sourceSongs = shown.length > 0
                    ? shown
                    : Object.values(this.favorites).sort((a, b) => (b.favoritedAt || 0) - (a.favoritedAt || 0));
                if (sourceSongs.length === 0) {
                    this.updateStatus('No songs or favorites to copy');
                    return;
                }
                const text = formatSongsAsUrls(sourceSongs);
                const label = shown.length > 0 ? 'playlist' : 'favorite';
                try {
                    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
                        throw new Error('Clipboard API is unavailable in this browser');
                    }
                    await navigator.clipboard.writeText(text);
                    const summary = `Copied ${sourceSongs.length} ${label} YouTube link${sourceSongs.length === 1 ? '' : 's'}`;
                    this.updateStatus(summary);
                    this.addMessage('claude', 'Copy links', summary);
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    this.logError('Copy Links Error', error);
                    this.updateStatus(`Could not copy links: ${message}`);
                }
            },

            /**
             * Merge imported JSON or YouTube URL lines into local favorites and IndexedDB.
             * Manual import is strictly additive (never deletes existing local favorites).
             * @param {string} rawText
             * @param {string} [sourceLabel]
             */
            async importLibraryFromText(rawText, sourceLabel = 'import') {
                const incoming = parseImportedLibrary(rawText);
                const local = await this.buildLibrarySnapshot('favorites');
                const { merged, summary } = mergeLibrarySnapshots(local, incoming, { applyTombstones: false });
                await this.applyMergedLibrarySnapshot(merged, { sourceKind: `library-${sourceLabel}` });
                const parts = [];
                if (summary.addedFavorites > 0) parts.push(`${summary.addedFavorites} new favorite${summary.addedFavorites === 1 ? '' : 's'}`);
                if (summary.updatedFavorites > 0) parts.push(`${summary.updatedFavorites} updated`);
                if (summary.mergedListening > 0) parts.push(`${summary.mergedListening} listening totals`);
                if (summary.mergedOffsets > 0) parts.push(`${summary.mergedOffsets} lyric offsets`);
                if (summary.mergedReports > 0) parts.push(`${summary.mergedReports} song reports`);
                const text = parts.length > 0
                    ? `Imported ${parts.join(', ')} (${Object.keys(this.favorites).length} favorites total)`
                    : `Import checked - all ${Object.keys(incoming.favorites).length} songs were already saved`;
                this.updateStatus(text);
                this.addMessage('claude', 'Library import', text);
                if (parts.length > 0) {
                    this.markLibraryDirty();
                }
                return summary;
            },

            /** @param {File} file */
            async importLibraryFile(file) {
                try {
                    const rawText = await file.text();
                    await this.importLibraryFromText(rawText, 'file-import');
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    this.logError('Library Import Error', error);
                    this.updateStatus(`Import failed: ${message}`);
                }
            },

            /**
             * Persist a merged snapshot to localStorage + IndexedDB and refresh UI surfaces.
             * @param {LibrarySnapshot} merged
             * @param {{ sourceKind?: string }} [options]
             */
            async applyMergedLibrarySnapshot(merged, options = {}) {
                const sourceKind = options.sourceKind || 'library-sync';
                this.favorites = { ...merged.favorites };
                this.favoriteTombstones = pruneTombstones(merged.removedFavorites || {});
                this.saveFavorites();
                PlayerStorage.saveFavoriteTombstones(this.favoriteTombstones);

                if (window.PlayerHistoryDB) {
                    const allFavs = Object.values(this.favorites);
                    if (allFavs.length > 0) {
                        window.PlayerHistoryDB.recordSongs(allFavs, sourceKind);
                    }
                    const listeningList = Object.values(merged.listening || {});
                    if (listeningList.length > 0) {
                        await window.PlayerHistoryDB.mergeSongListening(listeningList);
                    }
                    if (merged.lyricOffsets && Object.keys(merged.lyricOffsets).length > 0) {
                        await window.PlayerHistoryDB.mergeLyricOffsets(merged.lyricOffsets);
                        for (const item of this.playlist) {
                            if (typeof merged.lyricOffsets[item.videoId] === 'number') {
                                item.lyricOffsetSeconds = merged.lyricOffsets[item.videoId];
                            }
                        }
                        this.updateLyricOffsetControls();
                    }
                    const reportList = Object.values(merged.songReports || {});
                    if (reportList.length > 0) {
                        await window.PlayerHistoryDB.mergeSongReports(reportList);
                        const playingVideoId = this.playingPlaylistItem?.()?.videoId || '';
                        const selectedVideoId = this.currentPlaylistItem?.()?.videoId || '';
                        for (const report of reportList) {
                            if (this.songReports.has(report.videoId)
                                || report.videoId === playingVideoId
                                || report.videoId === selectedVideoId) {
                                this.cacheSongReport(report.videoId, report);
                            }
                        }
                        this.updateSongReportControls();
                    }
                }

                for (const item of this.playlist) {
                    this.refreshPlaylistRowFavorite(item);
                }
                this.updateNowPlayingStar();
                this.updatePlaylistLabel();
                if (this.settings.playlistFavoritesOnly) {
                    this.applyPlaylistFilter();
                }
                this.updateSyncUI();
            },

            /** @param {string} rawKey */
            async saveSyncKey(rawKey) {
                const key = String(rawKey || '').trim();
                try {
                    await deriveSyncKeys(key);
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    this.updateStatus(message);
                    return false;
                }
                this.syncSettings = {
                    ...this.syncSettings,
                    key,
                    lastEtag: '',
                    lastSyncedAt: 0
                };
                this.syncLastError = '';
                this.syncLocalRevision += 1;
                this.syncDirtyLocal = true;
                PlayerStorage.saveSyncSettings(this.syncSettings);
                this.updateSyncUI();
                this.addMessage('claude', 'Library sync', 'Saved sync key in localStorage');
                return true;
            },

            removeSyncKey() {
                if (this.syncAutoTimer !== null) {
                    clearTimeout(this.syncAutoTimer);
                    this.syncAutoTimer = null;
                }
                this.syncSettings = {
                    key: '',
                    autoSync: this.syncSettings.autoSync,
                    lastEtag: '',
                    lastSyncedAt: 0
                };
                this.syncLastError = '';
                this.syncSyncedRevision = this.syncLocalRevision;
                this.syncDirtyLocal = false;
                PlayerStorage.saveSyncSettings(this.syncSettings);
                this.updateSyncUI();
                this.addMessage('claude', 'Library sync', 'Removed sync key from localStorage');
                this.updateStatus('Removed sync key');
            },

            async copySyncServerAuthJson() {
                if (!this.syncSettings?.key) {
                    this.updateStatus('Save or generate a sync key first');
                    return;
                }
                try {
                    const { authTokenSha256 } = await deriveSyncKeys(this.syncSettings.key);
                    const snippet = JSON.stringify({ tokenSha256: authTokenSha256 }, null, 2);
                    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
                        throw new Error('Clipboard API is unavailable');
                    }
                    await navigator.clipboard.writeText(snippet);
                    this.updateStatus('Copied server sync-auth.json content (contains only the token hash, never your encryption key)');
                    this.addMessage('claude', 'Library sync', 'Copied sync-auth.json token hash for /srv/voice-wei/shared/sync-auth.json');
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    this.updateStatus(`Could not copy server auth JSON: ${message}`);
                }
            },

            /**
             * Synchronize the encrypted library snapshot with proxy.php?sync=library.
             * Handles ETag caching (304), empty server (204), CRDT merge, and
             * optimistic concurrency retries (409).
             * @param {{ reason?: string, quiet?: boolean }} [options]
             * @returns {Promise<boolean>}
             */
            async syncLibraryNow(options = {}) {
                const syncKey = this.syncSettings?.key || '';
                if (!syncKey) {
                    if (!options.quiet) this.updateStatus('Set a sync key in Settings first');
                    return false;
                }
                if (this.syncInFlight) return false;
                this.syncInFlight = true;
                this.syncLastError = '';
                this.updateSyncUI();

                try {
                    const { authTokenHex, encKey } = await deriveSyncKeys(syncKey);
                    let attempt = 0;
                    let forceRefresh = false;
                    while (attempt < MAX_CONFLICT_RETRIES) {
                        attempt++;
                        const dirtyBeforeGet = this.syncLocalRevision !== this.syncSyncedRevision;
                        /** @type {Record<string, string>} */
                        const getHeaders = { 'X-Voice-Wei-Sync-Token': authTokenHex };
                        if (!forceRefresh && !dirtyBeforeGet && this.syncSettings.lastEtag) {
                            getHeaders['If-None-Match'] = `"${this.syncSettings.lastEtag}"`;
                        }
                        forceRefresh = false;
                        const getRes = await fetch('proxy.php?sync=library', {
                            method: 'GET',
                            headers: getHeaders
                        });
                        if (this.syncSettings.key !== syncKey) return false;

                        if (getRes.status === 304) {
                            if (this.syncLocalRevision !== this.syncSyncedRevision) {
                                forceRefresh = true;
                                continue;
                            }
                            this.syncSettings.lastSyncedAt = Date.now();
                            PlayerStorage.saveSyncSettings(this.syncSettings);
                            if (!options.quiet) {
                                this.updateStatus(`Library is up to date (${Object.keys(this.favorites).length} favorites)`);
                            }
                            window.Telemetry?.record('player.sync.result', {
                                ok: true,
                                action: '304-unchanged',
                                favorites: Object.keys(this.favorites).length
                            });
                            return true;
                        }

                        if (getRes.status !== 200 && getRes.status !== 204) {
                            const errBody = await getRes.json().catch(() => ({}));
                            throw new Error(errBody.error || `Sync read failed (HTTP ${getRes.status})`);
                        }

                        const remoteEtag = getRes.status === 204
                            ? 'empty'
                            : cleanEtag(getRes.headers.get('ETag') || '');
                        /** @type {LibrarySnapshot | null} */
                        let remoteSnapshot = null;
                        if (getRes.status === 200) {
                            const remoteBytes = new Uint8Array(await getRes.arrayBuffer());
                            remoteSnapshot = await decryptSnapshotWithKey(remoteBytes, encKey);
                            if (this.syncSettings.key !== syncKey) return false;
                        }

                        // Capture local state after remote I/O & decryption so edits made while
                        // GET was in flight are included before merging or overwriting favorites.
                        let capturedRevision = this.syncLocalRevision;
                        let localSnapshot = await this.buildLibrarySnapshot('favorites');
                        while (this.syncLocalRevision !== capturedRevision) {
                            capturedRevision = this.syncLocalRevision;
                            localSnapshot = await this.buildLibrarySnapshot('favorites');
                        }
                        if (this.syncSettings.key !== syncKey) return false;

                        let merged = localSnapshot;
                        let needPush = getRes.status === 204 || capturedRevision !== this.syncSyncedRevision;
                        /** @type {LibraryMergeSummary} */
                        let summary = {
                            addedFavorites: 0,
                            removedFavorites: 0,
                            updatedFavorites: 0,
                            mergedListening: 0,
                            mergedOffsets: 0,
                            mergedReports: 0
                        };

                        if (remoteSnapshot) {
                            const result = mergeLibrarySnapshots(localSnapshot, remoteSnapshot, { applyTombstones: true });
                            merged = result.merged;
                            summary = result.summary;
                            needPush = needPush || result.remoteChanged;
                            const localChanged = summary.addedFavorites > 0
                                || summary.removedFavorites > 0
                                || summary.updatedFavorites > 0
                                || summary.mergedListening > 0
                                || summary.mergedOffsets > 0
                                || summary.mergedReports > 0;
                            if (localChanged) {
                                await this.applyMergedLibrarySnapshot(merged, { sourceKind: 'library-sync' });
                            }
                        }

                        let finalEtag = remoteEtag === 'empty' ? '' : remoteEtag;
                        if (needPush) {
                            const encrypted = await encryptSnapshotWithKey(merged, encKey);
                            /** @type {Record<string, string>} */
                            const postHeaders = {
                                'X-Voice-Wei-Sync-Token': authTokenHex,
                                'Content-Type': 'application/octet-stream',
                                'If-Match': `"${remoteEtag || 'empty'}"`
                            };
                            const postRes = await fetch('proxy.php?sync=library', {
                                method: 'POST',
                                headers: postHeaders,
                                body: /** @type {BodyInit} */ (encrypted)
                            });
                            if (this.syncSettings.key !== syncKey) return false;
                            if (postRes.status === 409) {
                                // Another device updated the slot in the meantime: pull & merge again.
                                forceRefresh = true;
                                continue;
                            }
                            if (!postRes.ok) {
                                const errBody = await postRes.json().catch(() => ({}));
                                throw new Error(errBody.error || `Sync write failed (HTTP ${postRes.status})`);
                            }
                            const postJson = await postRes.json().catch(() => ({}));
                            finalEtag = cleanEtag(postJson.etag || postRes.headers.get('ETag') || '');
                        }

                        this.syncSyncedRevision = Math.max(this.syncSyncedRevision, capturedRevision);
                        this.syncDirtyLocal = this.syncLocalRevision !== this.syncSyncedRevision;
                        if (!this.syncDirtyLocal && this.syncAutoTimer !== null) {
                            clearTimeout(this.syncAutoTimer);
                            this.syncAutoTimer = null;
                        }
                        this.syncSettings.lastEtag = finalEtag;
                        this.syncSettings.lastSyncedAt = Date.now();
                        PlayerStorage.saveSyncSettings(this.syncSettings);

                        const delta = [];
                        if (summary.addedFavorites > 0) delta.push(`+${summary.addedFavorites}`);
                        if (summary.removedFavorites > 0) delta.push(`-${summary.removedFavorites}`);
                        const note = `Synced ${Object.keys(this.favorites).length} favorites`
                            + (delta.length ? ` (${delta.join(', ')})` : '');
                        this.addMessage('claude', 'Library sync', note);
                        if (!options.quiet) {
                            this.updateStatus(note);
                        }
                        window.Telemetry?.record('player.sync.result', {
                            ok: true,
                            action: needPush ? 'pushed' : (remoteSnapshot ? 'pulled' : 'unchanged'),
                            favorites: Object.keys(this.favorites).length
                        });
                        return true;
                    }
                    throw new Error('Sync conflicted repeatedly; try again');
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    window.Telemetry?.record('player.sync.result', {
                        ok: false,
                        action: 'error',
                        error: message
                    });
                    this.syncLastError = message;
                    this.logError('Library Sync Error', error);
                    if (!options.quiet) {
                        this.updateStatus(`Sync failed: ${message}`);
                    }
                    return false;
                } finally {
                    this.syncInFlight = false;
                    this.updateSyncUI();
                    if (this.syncLocalRevision !== this.syncSyncedRevision && this.syncSettings?.key && this.syncSettings.autoSync) {
                        this.scheduleAutoSync();
                    }
                }
            }
        }));
    }

    return {
        FORMAT,
        SCHEMA_VERSION,
        BLOB_MAGIC_TEXT,
        generateSyncKey,
        deriveSyncKeys,
        encryptSnapshot,
        decryptSnapshot,
        extractVideoId,
        buildLibrarySnapshot,
        normalizeLibrarySnapshot,
        parseImportedLibrary,
        mergeLibrarySnapshots,
        formatSongsAsUrls,
        install
    };
})();

window.PlayerLibrarySync = PlayerLibrarySync;
