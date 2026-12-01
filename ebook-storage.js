// @ts-check
// Books storage: the IndexedDB database (schema v7) holding every saved book,
// write-once binary files and MP3 spans (kept out of frequently updated
// metadata stores), author-native book units, engine-generated audio spans,
// listening history, and saved research.

const EBOOK_DB_NAME = 'voice-wei-books';
const EBOOK_DB_VERSION = 8;
const BOOK_STORE = 'books';
const BOOK_FILE_STORE = 'bookFiles';
const UNIT_STORE = 'units';
const AUDIO_SPAN_STORE = 'audioSpans';
const SPAN_AUDIO_STORE = 'spanAudio';
const VOICE_SAMPLE_STORE = 'voiceSamples';
const VOICE_SAMPLE_AUDIO_STORE = 'voiceSampleAudio';
const HISTORY_STORE = 'history';
const RESEARCH_STORE = 'research';
const HISTORY_STORE_CAP = 2000;

/** @typedef {'chapter' | 'section' | 'page' | 'article' | 'book'} BookUnitKind */

/**
 * @typedef {Object} BookUnitMarker
 * @property {number} charOffset
 * @property {string} label
 */

/**
 * @typedef {Object} BookUnit
 * @property {string} key
 * @property {string} bookId
 * @property {string} id
 * @property {number} orderIndex
 * @property {BookUnitKind} kind
 * @property {string} title
 * @property {string} text
 * @property {string} html
 * @property {number} charStart
 * @property {number} charEnd
 * @property {number} wordCount
 * @property {number} estimatedDurationSec
 * @property {BookUnitMarker[]} markers
 */

/**
 * @typedef {Object} AudioSpan
 * @property {string} key
 * @property {string} bookId
 * @property {string} id
 * @property {string} unitId
 * @property {number} charStart
 * @property {number} charEnd
 * @property {number} wordCount
 * @property {number} durationSec
 * @property {boolean} durationVerified
 * @property {number} audioSize
 * @property {string} generatedAt
 * @property {BooksSettings} audioSettings
 * @property {Blob | null} blob
 */

/**
 * @typedef {Object} StoredAudioSpan
 * @property {string} key
 * @property {string} bookId
 * @property {string} id
 * @property {string} unitId
 * @property {number} charStart
 * @property {number} charEnd
 * @property {number} wordCount
 * @property {number} durationSec
 * @property {boolean} durationVerified
 * @property {number} audioSize
 * @property {string} generatedAt
 * @property {BooksSettings} audioSettings
 */

/**
 * @typedef {Object} SpanAudioRecord
 * @property {string} key
 * @property {string} bookId
 * @property {Blob} blob
 */

/**
 * @typedef {Object} VoiceSampleRecord
 * @property {string} id
 * @property {string} createdAt
 * @property {string} sourceKind
 * @property {string} sourceLabel
 * @property {string} text
 * @property {number} durationSec
 * @property {number} audioSize
 * @property {string} sexLabel
 * @property {string} voiceLabel
 * @property {string} summary
 * @property {BooksSettings} settings
 * @property {Blob | null} blob
 */

/**
 * @typedef {Object} StoredVoiceSample
 * @property {string} id
 * @property {string} createdAt
 * @property {string} sourceKind
 * @property {string} sourceLabel
 * @property {string} text
 * @property {number} durationSec
 * @property {number} audioSize
 * @property {string} sexLabel
 * @property {string} voiceLabel
 * @property {string} summary
 * @property {BooksSettings} settings
 */

/**
 * @typedef {Object} VoiceSampleAudioRecord
 * @property {string} id
 * @property {Blob} blob
 */

/**
 * @typedef {Object} BookRecord
 * @property {string} id
 * @property {number} schemaVersion
 * @property {string} title
 * @property {string} author
 * @property {string} format
 * @property {string} fileName
 * @property {string} fileType
 * @property {number} fileSize
 * @property {number} unitCount
 * @property {BookUnitKind} unitKind
 * @property {number} wordCount
 * @property {number} charCount
 * @property {number} estimatedDurationSec
 * @property {number} generatedDurationSec
 * @property {number} playedDurationSec
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string} lastOpenedAt
 * @property {string} [archivedAt]
 * @property {string} readingUnitId
 * @property {number} readingCharOffset
 * @property {string} listeningUnitId
 * @property {number} listeningCharOffset
 * @property {number} listeningTimeSec
 * @property {string} [contentOrigin]
 * @property {string} [sourceUrl]
 * @property {string} [sourceRequestedUrl]
 * @property {string} [lastFetchedAt]
 * @property {string[]} [sourcePageUrls]
 * @property {boolean} [narrateWhenOpen] Opening the book narrates ungenerated
 *   ranges automatically. A Books link sets it; Delete all audio clears it.
 */

/**
 * @typedef {Object} BookFileRecord
 * @property {string} bookId
 * @property {Blob | null} rawFile
 */

/**
 * @typedef {Object} BookHistoryEntry
 * @property {string} id
 * @property {string} bookId
 * @property {string} dateKey
 * @property {string} timestamp
 * @property {string} action
 * @property {string} unitId
 * @property {number} charOffset
 * @property {number} positionSec
 * @property {number} durationSec
 * @property {number} listenedSec
 * @property {number} readSec
 * @property {number} readWords
 * @property {string} detail
 */

/**
 * @typedef {Object} AiResearchRecord
 * @property {string} id
 * @property {string} bookId
 * @property {string} unitId
 * @property {number} charOffset
 * @property {number} timeSec
 * @property {string} timestamp
 * @property {string} question
 * @property {string} answer
 * @property {string} bookText
 * @property {BookResearchCitation[]} citations
 * @property {BookResearchSource[]} sources
 * @property {BookResearchImage[]} images
 * @property {Record<string, any>} request
 * @property {string} modelLabel
 * @property {number} elapsedMs
 * @property {boolean} spokenAtReturn
 */

/** @typedef {{ reason: 'close' | 'deleted' | 'upgraded' }} BooksStorageCloseDetail */
/** @typedef {{ onUnexpectedClose?: (detail: BooksStorageCloseDetail) => void }} BooksStorageOptions */

/**
 * Guard against storing Blobs inside metadata stores whose rows are overwritten
 * repeatedly during playback or reading.
 * @param {Record<string, any>} record
 * @param {string} storeName
 */
function assertMetadataHasNoBlobs(record, storeName) {
    if (typeof Blob === 'undefined') return;
    for (const [key, value] of Object.entries(record)) {
        if (value instanceof Blob) {
            throw new Error(`${storeName} metadata record must not contain Blob field "${key}"`);
        }
    }
}

/**
 * @param {BookRecord | Record<string, any>} book
 * @returns {BookRecord}
 */
function toStoredBookRecord(book) {
    /** @type {any} */
    const clean = { ...book };
    delete clean.rawFile;
    delete clean.audioBlob;
    assertMetadataHasNoBlobs(clean, BOOK_STORE);
    return clean;
}

/**
 * @param {AudioSpan | StoredAudioSpan | Record<string, any>} span
 * @returns {StoredAudioSpan}
 */
function toStoredAudioSpanRecord(span) {
    /** @type {any} */
    const clean = { ...span };
    delete clean.blob;
    assertMetadataHasNoBlobs(clean, AUDIO_SPAN_STORE);
    return clean;
}

/**
 * @param {VoiceSampleRecord | StoredVoiceSample | Record<string, any>} sample
 * @returns {StoredVoiceSample}
 */
function toStoredVoiceSampleRecord(sample) {
    /** @type {any} */
    const clean = { ...sample };
    delete clean.blob;
    assertMetadataHasNoBlobs(clean, VOICE_SAMPLE_STORE);
    return clean;
}

class BooksStorage {
    /** @param {BooksStorageOptions} [options] */
    constructor(options = {}) {
        /** @type {IDBDatabase | null} */
        this.db = null;
        /** @type {Promise<IDBDatabase> | null} */
        this.openPromise = null;
        /** @type {((detail: BooksStorageCloseDetail) => void) | null} */
        this.onUnexpectedClose = options.onUnexpectedClose || null;
        /** @type {WeakSet<IDBDatabase>} */
        this.intentionallyClosedDbs = new WeakSet();
        /** @type {WeakSet<IDBDatabase>} */
        this.reportedClosedDbs = new WeakSet();
    }

    /** @param {unknown} error */
    static isConnectionClosingError(error) {
        if (!error) return false;
        const name = error instanceof Error || typeof error === 'object' ? String(/** @type {any} */ (error).name || '') : '';
        const message = error instanceof Error ? error.message : String(/** @type {any} */ (error).message || error);
        return name === 'InvalidStateError' || /database connection is closing/i.test(message);
    }

    /** @param {unknown} error */
    static isQuotaError(error) {
        if (!error) return false;
        const name = error instanceof Error || typeof error === 'object' ? String(/** @type {any} */ (error).name || '') : '';
        const message = error instanceof Error ? error.message : String(/** @type {any} */ (error).message || error);
        return name === 'QuotaExceededError' || /quota/i.test(message);
    }

    /**
     * @param {IDBDatabase} db
     * @param {'close' | 'deleted' | 'upgraded'} reason
     */
    notifyUnexpectedClose(db, reason) {
        if (this.reportedClosedDbs.has(db)) return;
        this.reportedClosedDbs.add(db);
        if (this.onUnexpectedClose) this.onUnexpectedClose({ reason });
    }

    async open() {
        await this.ensureOpen();
    }

    /** @returns {Promise<IDBDatabase>} */
    ensureOpen() {
        if (this.db) return Promise.resolve(this.db);
        if (this.openPromise) return this.openPromise;
        /** @type {Promise<IDBDatabase>} */
        const promise = new Promise((resolve, reject) => {
            const request = indexedDB.open(EBOOK_DB_NAME, EBOOK_DB_VERSION);
            request.onupgradeneeded = event => {
                const db = request.result;
                // Clean v7 schema: remove pre-v7 stores so legacy chunk plans/audio
                // never mix with author-native units and character-span audio.
                if (event.oldVersion > 0 && event.oldVersion < 7) {
                    for (const name of Array.from(db.objectStoreNames)) {
                        db.deleteObjectStore(name);
                    }
                }
                if (!db.objectStoreNames.contains(BOOK_STORE)) {
                    const books = db.createObjectStore(BOOK_STORE, { keyPath: 'id' });
                    books.createIndex('updatedAt', 'updatedAt');
                    books.createIndex('title', 'title');
                }
                if (!db.objectStoreNames.contains(BOOK_FILE_STORE)) {
                    db.createObjectStore(BOOK_FILE_STORE, { keyPath: 'bookId' });
                }
                if (!db.objectStoreNames.contains(UNIT_STORE)) {
                    const units = db.createObjectStore(UNIT_STORE, { keyPath: 'key' });
                    units.createIndex('bookId', 'bookId');
                    units.createIndex('bookOrder', ['bookId', 'orderIndex']);
                }
                if (!db.objectStoreNames.contains(AUDIO_SPAN_STORE)) {
                    const spans = db.createObjectStore(AUDIO_SPAN_STORE, { keyPath: 'key' });
                    spans.createIndex('bookId', 'bookId');
                    spans.createIndex('bookUnit', ['bookId', 'unitId']);
                }
                if (!db.objectStoreNames.contains(SPAN_AUDIO_STORE)) {
                    const spanAudio = db.createObjectStore(SPAN_AUDIO_STORE, { keyPath: 'key' });
                    spanAudio.createIndex('bookId', 'bookId');
                }
                if (!db.objectStoreNames.contains(VOICE_SAMPLE_STORE)) {
                    const samples = db.createObjectStore(VOICE_SAMPLE_STORE, { keyPath: 'id' });
                    samples.createIndex('createdAt', 'createdAt');
                }
                if (!db.objectStoreNames.contains(VOICE_SAMPLE_AUDIO_STORE)) {
                    db.createObjectStore(VOICE_SAMPLE_AUDIO_STORE, { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains(HISTORY_STORE)) {
                    const history = db.createObjectStore(HISTORY_STORE, { keyPath: 'id' });
                    history.createIndex('bookId', 'bookId');
                    history.createIndex('bookDay', ['bookId', 'dateKey']);
                    history.createIndex('timestamp', 'timestamp');
                }
                if (!db.objectStoreNames.contains(RESEARCH_STORE)) {
                    const research = db.createObjectStore(RESEARCH_STORE, { keyPath: 'id' });
                    research.createIndex('bookId', 'bookId');
                    research.createIndex('timestamp', 'timestamp');
                }
            };
            request.onsuccess = () => {
                const db = request.result;
                this.db = db;
                if (this.openPromise === promise) this.openPromise = null;
                db.onclose = () => {
                    if (this.db === db) this.db = null;
                    if (!this.intentionallyClosedDbs.has(db)) this.notifyUnexpectedClose(db, 'close');
                };
                db.onversionchange = event => {
                    this.intentionallyClosedDbs.add(db);
                    if (this.db === db) this.db = null;
                    db.close();
                    const reason = event.newVersion === null ? 'deleted' : 'upgraded';
                    this.notifyUnexpectedClose(db, reason);
                };
                resolve(db);
            };
            request.onerror = () => {
                if (this.openPromise === promise) this.openPromise = null;
                reject(request.error || new Error('Could not open Books storage'));
            };
        });
        this.openPromise = promise;
        return promise;
    }

    close() {
        const db = this.db;
        this.db = null;
        this.openPromise = null;
        if (db) {
            this.intentionallyClosedDbs.add(db);
            db.close();
        }
    }

    /**
     * Execute one IndexedDB transaction and settle only on tx.oncomplete / tx.onerror / tx.onabort.
     * @template T
     * @param {string | string[]} storeNames
     * @param {'readonly' | 'readwrite'} mode
     * @param {(tx: IDBTransaction, setResult: (value: T) => void) => void} executor
     * @returns {Promise<T>}
     */
    async runTransaction(storeNames, mode, executor) {
        const db = await this.ensureOpen();
        /** @type {IDBTransaction} */
        let tx;
        try {
            tx = db.transaction(storeNames, mode);
        } catch (error) {
            if (BooksStorage.isConnectionClosingError(error)) {
                if (this.db === db) this.db = null;
                this.notifyUnexpectedClose(db, 'close');
            }
            throw error;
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
                const err = tx.error || new Error('Books storage transaction failed');
                if (BooksStorage.isConnectionClosingError(err)) {
                    if (this.db === db) this.db = null;
                    this.notifyUnexpectedClose(db, 'close');
                }
                reject(err);
            };
            tx.onabort = () => {
                if (settled) return;
                settled = true;
                const err = tx.error || new Error('Books storage transaction aborted');
                if (BooksStorage.isConnectionClosingError(err)) {
                    if (this.db === db) this.db = null;
                    this.notifyUnexpectedClose(db, 'close');
                }
                reject(err);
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

    /** @param {BookRecord} book */
    async putBook(book) {
        await this.put(BOOK_STORE, toStoredBookRecord(book));
    }

    /** @param {string} id */
    async getBook(id) {
        return /** @type {Promise<BookRecord | null>} */ (this.get(BOOK_STORE, id));
    }

    async getBooks() {
        const books = await /** @type {Promise<BookRecord[]>} */ (this.getAll(BOOK_STORE));
        books.sort((a, b) => (b.lastOpenedAt || b.updatedAt).localeCompare(a.lastOpenedAt || a.updatedAt));
        return books;
    }

    /** @param {string} bookId @returns {Promise<BookFileRecord | null>} */
    async getBookFile(bookId) {
        return /** @type {Promise<BookFileRecord | null>} */ (this.get(BOOK_FILE_STORE, bookId));
    }

    /**
     * Persist a newly imported book atomically across metadata, original file,
     * and author-native units (zero import-time audio chunking).
     * @param {{ book: BookRecord, rawFile?: Blob | null, units: BookUnit[] }} payload
     */
    async saveNewBook({ book, rawFile = null, units }) {
        const cleanBook = toStoredBookRecord(book);
        const stores = [BOOK_STORE, BOOK_FILE_STORE, UNIT_STORE];
        await this.runTransaction(stores, 'readwrite', tx => {
            tx.objectStore(BOOK_STORE).put(cleanBook);
            if (rawFile) {
                tx.objectStore(BOOK_FILE_STORE).put({ bookId: cleanBook.id, rawFile });
            }
            const unitStore = tx.objectStore(UNIT_STORE);
            for (const unit of units) unitStore.put(unit);
        });
    }

    /**
     * Restore a complete in-memory book (original file, units, generated spans
     * and MP3 blobs, history, research) in one atomic transaction after eviction.
     * @param {{ book: BookRecord, rawFile?: Blob | null, units: BookUnit[], audioSpans?: AudioSpan[], history?: BookHistoryEntry[], research?: AiResearchRecord[] }} snapshot
     */
    async restoreBookSnapshot({ book, rawFile = null, units, audioSpans = [], history = [], research = [] }) {
        const cleanBook = toStoredBookRecord(book);
        const stores = [BOOK_STORE, BOOK_FILE_STORE, UNIT_STORE, AUDIO_SPAN_STORE, SPAN_AUDIO_STORE, HISTORY_STORE, RESEARCH_STORE];
        await this.runTransaction(stores, 'readwrite', tx => {
            tx.objectStore(BOOK_STORE).put(cleanBook);
            if (rawFile) {
                tx.objectStore(BOOK_FILE_STORE).put({ bookId: cleanBook.id, rawFile });
            }
            const unitStore = tx.objectStore(UNIT_STORE);
            for (const unit of units) unitStore.put(unit);
            const spanStore = tx.objectStore(AUDIO_SPAN_STORE);
            const audioStore = tx.objectStore(SPAN_AUDIO_STORE);
            for (const span of audioSpans) {
                spanStore.put(toStoredAudioSpanRecord(span));
                if (span.blob) {
                    audioStore.put({ key: span.key, bookId: span.bookId, blob: span.blob });
                }
            }
            const historyStore = tx.objectStore(HISTORY_STORE);
            for (const entry of history.slice(0, HISTORY_STORE_CAP)) historyStore.put(entry);
            const researchStore = tx.objectStore(RESEARCH_STORE);
            for (const item of research) researchStore.put(item);
        });
    }

    /** @param {string} bookId */
    async getUnits(bookId) {
        const units = await /** @type {Promise<BookUnit[]>} */ (this.getAllByIndex(UNIT_STORE, 'bookId', bookId));
        units.sort((a, b) => a.orderIndex - b.orderIndex);
        return units;
    }

    /** @param {string} bookId @returns {Promise<AudioSpan[]>} */
    async getAudioSpans(bookId) {
        return this.runTransaction([AUDIO_SPAN_STORE, SPAN_AUDIO_STORE], 'readonly', (tx, setResult) => {
            /** @type {StoredAudioSpan[]} */
            let spans = [];
            /** @type {SpanAudioRecord[]} */
            let audioRecords = [];
            let gotSpans = false;
            let gotAudio = false;
            const finish = () => {
                if (!gotSpans || !gotAudio) return;
                /** @type {Map<string, Blob>} */
                const audioByKey = new Map();
                for (const record of audioRecords) {
                    if (record?.blob) audioByKey.set(record.key, record.blob);
                }
                /** @type {AudioSpan[]} */
                const hydrated = [];
                for (const span of spans) {
                    const blob = audioByKey.get(span.key) || null;
                    if (!blob) continue;
                    hydrated.push({ ...span, blob });
                }
                hydrated.sort((a, b) => a.unitId.localeCompare(b.unitId) || (a.charStart - b.charStart));
                setResult(hydrated);
            };
            const spanReq = tx.objectStore(AUDIO_SPAN_STORE).index('bookId').getAll(bookId);
            spanReq.onsuccess = () => {
                spans = spanReq.result || [];
                gotSpans = true;
                finish();
            };
            const audioReq = tx.objectStore(SPAN_AUDIO_STORE).index('bookId').getAll(bookId);
            audioReq.onsuccess = () => {
                audioRecords = audioReq.result || [];
                gotAudio = true;
                finish();
            };
        });
    }

    /**
     * Save decoded MP3 duration/metadata without rewriting the write-once MP3 blob.
     * @param {AudioSpan} span
     */
    async putAudioSpanMeta(span) {
        await this.put(AUDIO_SPAN_STORE, toStoredAudioSpanRecord(span));
    }

    /**
     * Atomically persist a newly generated MP3 blob and its character-span metadata.
     * @param {AudioSpan} span
     * @param {Blob} blob
     */
    async saveAudioSpan(span, blob) {
        const clean = toStoredAudioSpanRecord(span);
        await this.runTransaction([AUDIO_SPAN_STORE, SPAN_AUDIO_STORE], 'readwrite', tx => {
            tx.objectStore(AUDIO_SPAN_STORE).put(clean);
            tx.objectStore(SPAN_AUDIO_STORE).put({ key: clean.key, bookId: clean.bookId, blob });
        });
    }

    /**
     * Atomically delete all generated audio spans + blobs for a single unit.
     * @param {string} bookId
     * @param {string} unitId
     */
    async clearUnitAudio(bookId, unitId) {
        await this.runTransaction([AUDIO_SPAN_STORE, SPAN_AUDIO_STORE], 'readwrite', tx => {
            const spanStore = tx.objectStore(AUDIO_SPAN_STORE);
            const audioStore = tx.objectStore(SPAN_AUDIO_STORE);
            const req = spanStore.index('bookUnit').getAllKeys([bookId, unitId]);
            req.onsuccess = () => {
                for (const key of req.result || []) {
                    spanStore.delete(key);
                    audioStore.delete(key);
                }
            };
        });
    }

    /**
     * Atomically delete specific generated audio spans + blobs by key.
     * @param {string[]} spanKeys
     */
    async deleteAudioSpans(spanKeys) {
        const keys = Array.isArray(spanKeys) ? spanKeys.filter(k => typeof k === 'string' && k) : [];
        if (keys.length === 0) return;
        await this.runTransaction([AUDIO_SPAN_STORE, SPAN_AUDIO_STORE], 'readwrite', tx => {
            const spanStore = tx.objectStore(AUDIO_SPAN_STORE);
            const audioStore = tx.objectStore(SPAN_AUDIO_STORE);
            for (const key of keys) {
                spanStore.delete(key);
                audioStore.delete(key);
            }
        });
    }

    /**
     * Atomically clear all generated audio spans + blobs for a book without
     * rewriting rawFile in bookFiles.
     * @param {string} bookId
     * @param {BookRecord} updatedBook
     */
    async clearBookAudio(bookId, updatedBook) {
        const cleanBook = toStoredBookRecord(updatedBook);
        await this.runTransaction([BOOK_STORE, AUDIO_SPAN_STORE, SPAN_AUDIO_STORE], 'readwrite', tx => {
            tx.objectStore(BOOK_STORE).put(cleanBook);
            for (const storeName of [AUDIO_SPAN_STORE, SPAN_AUDIO_STORE]) {
                const store = tx.objectStore(storeName);
                const req = store.index('bookId').getAllKeys(bookId);
                req.onsuccess = () => {
                    for (const key of req.result || []) store.delete(key);
                };
            }
        });
    }

    /** @param {string} bookId */
    async deleteBookCascade(bookId) {
        const stores = [BOOK_STORE, BOOK_FILE_STORE, UNIT_STORE, AUDIO_SPAN_STORE, SPAN_AUDIO_STORE, HISTORY_STORE, RESEARCH_STORE];
        await this.runTransaction(stores, 'readwrite', tx => {
            tx.objectStore(BOOK_STORE).delete(bookId);
            tx.objectStore(BOOK_FILE_STORE).delete(bookId);
            for (const storeName of [UNIT_STORE, AUDIO_SPAN_STORE, SPAN_AUDIO_STORE, HISTORY_STORE, RESEARCH_STORE]) {
                const store = tx.objectStore(storeName);
                const keysReq = store.index('bookId').getAllKeys(bookId);
                keysReq.onsuccess = () => {
                    for (const key of keysReq.result || []) store.delete(key);
                };
            }
        });
    }

    /** @param {BookHistoryEntry} entry */
    async putHistory(entry) {
        await this.runTransaction(HISTORY_STORE, 'readwrite', tx => {
            const store = tx.objectStore(HISTORY_STORE);
            store.put(entry);
            const countReq = store.count();
            countReq.onsuccess = () => {
                let toDelete = (countReq.result || 0) - HISTORY_STORE_CAP;
                if (toDelete <= 0) return;
                const cursorReq = store.index('timestamp').openCursor();
                cursorReq.onsuccess = () => {
                    const cursor = cursorReq.result;
                    if (!cursor || toDelete <= 0) return;
                    cursor.delete();
                    toDelete--;
                    cursor.continue();
                };
            };
        });
    }

    /** @param {string} bookId */
    async getHistory(bookId) {
        const entries = await /** @type {Promise<BookHistoryEntry[]>} */ (this.getAllByIndex(HISTORY_STORE, 'bookId', bookId));
        entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        return entries;
    }

    /** @param {AiResearchRecord} record */
    async putResearch(record) {
        await this.put(RESEARCH_STORE, record);
    }

    /** @param {string} bookId */
    async getResearch(bookId) {
        const records = await /** @type {Promise<AiResearchRecord[]>} */ (this.getAllByIndex(RESEARCH_STORE, 'bookId', bookId));
        records.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        return records;
    }

    /**
     * Atomically persist a voice sample's metadata and MP3 audio blob.
     * @param {VoiceSampleRecord | StoredVoiceSample} sample
     * @param {Blob} blob
     */
    async saveVoiceSample(sample, blob) {
        if (typeof Blob !== 'undefined' && !(blob instanceof Blob)) {
            throw new Error('voiceSampleAudio requires a Blob');
        }
        const cleanSample = toStoredVoiceSampleRecord(sample);
        /** @type {VoiceSampleAudioRecord} */
        const audioRecord = { id: cleanSample.id, blob };
        await this.runTransaction([VOICE_SAMPLE_STORE, VOICE_SAMPLE_AUDIO_STORE], 'readwrite', tx => {
            tx.objectStore(VOICE_SAMPLE_STORE).put(cleanSample);
            tx.objectStore(VOICE_SAMPLE_AUDIO_STORE).put(audioRecord);
        });
    }

    /** @returns {Promise<VoiceSampleRecord[]>} */
    async getVoiceSamples() {
        return this.runTransaction([VOICE_SAMPLE_STORE, VOICE_SAMPLE_AUDIO_STORE], 'readonly', (tx, setResult) => {
            const metaReq = tx.objectStore(VOICE_SAMPLE_STORE).getAll();
            const audioReq = tx.objectStore(VOICE_SAMPLE_AUDIO_STORE).getAll();
            /** @type {StoredVoiceSample[] | null} */
            let metas = null;
            /** @type {VoiceSampleAudioRecord[] | null} */
            let audios = null;
            const tryResolve = () => {
                if (!metas || !audios) return;
                const audioById = new Map(audios.map(row => [row.id, row.blob]));
                /** @type {VoiceSampleRecord[]} */
                const merged = metas.map(row => ({
                    ...row,
                    blob: audioById.get(row.id) || null
                }));
                merged.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
                setResult(merged);
            };
            metaReq.onsuccess = () => {
                metas = metaReq.result || [];
                tryResolve();
            };
            audioReq.onsuccess = () => {
                audios = audioReq.result || [];
                tryResolve();
            };
        });
    }

    /** @param {string} sampleId */
    async deleteVoiceSample(sampleId) {
        await this.runTransaction([VOICE_SAMPLE_STORE, VOICE_SAMPLE_AUDIO_STORE], 'readwrite', tx => {
            tx.objectStore(VOICE_SAMPLE_STORE).delete(sampleId);
            tx.objectStore(VOICE_SAMPLE_AUDIO_STORE).delete(sampleId);
        });
    }

    /** @param {string} storeName @param {any} value */
    async put(storeName, value) {
        await this.runTransaction(storeName, 'readwrite', tx => {
            tx.objectStore(storeName).put(value);
        });
    }

    /** @param {string} storeName @param {string} key */
    async get(storeName, key) {
        return this.runTransaction(storeName, 'readonly', (tx, setResult) => {
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => setResult(req.result || null);
        });
    }

    /** @param {string} storeName */
    async getAll(storeName) {
        return this.runTransaction(storeName, 'readonly', (tx, setResult) => {
            const req = tx.objectStore(storeName).getAll();
            req.onsuccess = () => setResult(req.result || []);
        });
    }

    /** @param {string} storeName @param {string} indexName @param {any} value */
    async getAllByIndex(storeName, indexName, value) {
        return this.runTransaction(storeName, 'readonly', (tx, setResult) => {
            const req = tx.objectStore(storeName).index(indexName).getAll(value);
            req.onsuccess = () => setResult(req.result || []);
        });
    }

    /** @param {string} storeName @param {string} key */
    async delete(storeName, key) {
        await this.runTransaction(storeName, 'readwrite', tx => {
            tx.objectStore(storeName).delete(key);
        });
    }
}

window.BooksStorage = BooksStorage;
