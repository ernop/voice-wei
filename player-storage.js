// @ts-check
//-----------------------------------------------------------------------
// PLAYER STORAGE
// All player persistence via StorageKeys + SettingsStore (no direct
// localStorage in player modules).
//-----------------------------------------------------------------------

// The one list of saved player settings: loading and saving take their keys
// from it, so a retired setting leaves storage at the next save.
/** @type {Readonly<PlayerAppSettings>} */
const PLAYER_SETTINGS_DEFAULTS = Object.freeze({
    readClaudeResponse: false,
    claudeModel: 'claude-fable-5',
    openaiModel: 'gpt-5.5',
    aiProvider: 'claude',
    llmMigration: '',
    lyricsOnNowPlaying: true,
    showSongNotes: false,
    playlistTimedOnly: false,
    playlistFavoritesOnly: false,
    shufflePlayback: false,
    songDisplayMode: 'identity',
    songReportIntervalSeconds: 8
});
const PLAYER_SETTINGS_KEYS = Object.keys(PLAYER_SETTINGS_DEFAULTS);

/** @type {LyricsViewSettings} */
const LYRICS_VIEW_DEFAULTS = {
    fontScale: 1,
    widthMode: 'wide',
    align: 'center',
    spacing: 'roomy',
    backdrop: 'dim'
};

/** @param {unknown} value @returns {value is Record<string, any>} */
function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is Record<string, FavoriteData>} */
function isFavoritesRecord(value) {
    return isPlainObject(value);
}

/** @param {unknown} value @returns {value is SongLibraryStore} */
function isSongLibraryStore(value) {
    return isPlainObject(value) && Array.isArray(/** @type {{ songs?: unknown }} */ (value).songs);
}

/** @param {unknown} value @returns {value is Partial<LyricsViewSettings>} */
function isLyricsViewSettings(value) {
    return isPlainObject(value);
}

/** @param {unknown} value @returns {value is { items: PersistedPlaylistEntry[], currentPlaylistIndex: number }} */
function isPlaylistEnvelope(value) {
    return isPlainObject(value) && Array.isArray(/** @type {{ items?: unknown }} */ (value).items);
}

/** @type {LibrarySyncSettings} */
const LIBRARY_SYNC_DEFAULTS = Object.freeze({
    key: '',
    autoSync: true,
    lastEtag: '',
    lastSyncedAt: 0
});

/** @param {unknown} value @returns {value is Record<string, number>} */
function isFavoriteTombstonesRecord(value) {
    return isPlainObject(value);
}

/** @param {unknown} value @returns {value is Partial<LibrarySyncSettings>} */
function isLibrarySyncSettings(value) {
    return isPlainObject(value);
}

const PlayerStorage = (function () {
    'use strict';

    function loadFavorites() {
        return SettingsStore.loadJson(StorageKeys.PLAYER_FAVORITES, {}, isFavoritesRecord);
    }

    /** @param {Record<string, FavoriteData>} favorites */
    function saveFavorites(favorites) {
        SettingsStore.saveJson(StorageKeys.PLAYER_FAVORITES, favorites);
    }

    /** @returns {Record<string, number>} */
    function loadFavoriteTombstones() {
        const raw = SettingsStore.loadJson(
            StorageKeys.PLAYER_FAVORITES_TOMBSTONES,
            {},
            isFavoriteTombstonesRecord
        );
        /** @type {Record<string, number>} */
        const clean = {};
        for (const [videoId, removedAt] of Object.entries(raw)) {
            if (videoId && typeof removedAt === 'number' && Number.isFinite(removedAt) && removedAt > 0) {
                clean[videoId] = removedAt;
            }
        }
        return clean;
    }

    /** @param {Record<string, number>} tombstones */
    function saveFavoriteTombstones(tombstones) {
        SettingsStore.saveJson(StorageKeys.PLAYER_FAVORITES_TOMBSTONES, tombstones);
    }

    /** @returns {LibrarySyncSettings} */
    function loadSyncSettings() {
        const saved = SettingsStore.loadJson(
            StorageKeys.PLAYER_SYNC,
            LIBRARY_SYNC_DEFAULTS,
            isLibrarySyncSettings
        );
        return {
            key: typeof saved.key === 'string' ? saved.key : '',
            autoSync: typeof saved.autoSync === 'boolean' ? saved.autoSync : true,
            lastEtag: typeof saved.lastEtag === 'string' ? saved.lastEtag : '',
            lastSyncedAt: typeof saved.lastSyncedAt === 'number' && Number.isFinite(saved.lastSyncedAt)
                ? saved.lastSyncedAt
                : 0
        };
    }

    /** @param {LibrarySyncSettings} sync */
    function saveSyncSettings(sync) {
        SettingsStore.saveJson(StorageKeys.PLAYER_SYNC, sync);
    }

    function loadSongLibrary() {
        return SettingsStore.loadJson(StorageKeys.PLAYER_SONG_LIBRARY, { songs: [] }, isSongLibraryStore);
    }

    /** @param {SongLibraryStore} library */
    function saveSongLibrary(library) {
        SettingsStore.saveJson(StorageKeys.PLAYER_SONG_LIBRARY, library);
    }

    function loadLyricsViewSettings() {
        const saved = SettingsStore.loadJson(
            StorageKeys.PLAYER_LYRICS_VIEW,
            LYRICS_VIEW_DEFAULTS,
            isLyricsViewSettings
        );
        return { ...LYRICS_VIEW_DEFAULTS, ...saved };
    }

    /** @param {LyricsViewSettings} settings */
    function saveLyricsViewSettings(settings) {
        SettingsStore.saveJson(StorageKeys.PLAYER_LYRICS_VIEW, settings);
    }

    /** @returns {PlayerAppSettings} */
    function loadSettings() {
        const state = { ...PLAYER_SETTINGS_DEFAULTS };
        SettingsStore.load(StorageKeys.PLAYER_SETTINGS, state, PLAYER_SETTINGS_KEYS);
        return state;
    }

    /** @param {PlayerAppSettings} settings */
    function saveSettings(settings) {
        SettingsStore.save(StorageKeys.PLAYER_SETTINGS, settings, PLAYER_SETTINGS_KEYS);
    }

    /** @returns {{ items: PersistedPlaylistEntry[], currentPlaylistIndex: number }} */
    function loadPlaylist() {
        /** @type {{ items: PersistedPlaylistEntry[], currentPlaylistIndex: number }} */
        const empty = { items: [], currentPlaylistIndex: -1 };
        const data = SettingsStore.loadJson(StorageKeys.PLAYER_PLAYLIST, empty, isPlaylistEnvelope);
        if (!data || !Array.isArray(data.items)) {
            return empty;
        }
        return {
            items: data.items,
            currentPlaylistIndex: typeof data.currentPlaylistIndex === 'number'
                ? data.currentPlaylistIndex
                : -1
        };
    }

    /** @param {PersistedPlaylistEntry[]} items @param {number} currentPlaylistIndex */
    function savePlaylist(items, currentPlaylistIndex) {
        SettingsStore.saveJson(StorageKeys.PLAYER_PLAYLIST, { items, currentPlaylistIndex });
    }

    return {
        loadFavorites,
        saveFavorites,
        loadFavoriteTombstones,
        saveFavoriteTombstones,
        loadSyncSettings,
        saveSyncSettings,
        loadSongLibrary,
        saveSongLibrary,
        loadLyricsViewSettings,
        saveLyricsViewSettings,
        loadSettings,
        saveSettings,
        loadPlaylist,
        savePlaylist
    };
})();

window.PlayerStorage = PlayerStorage;
