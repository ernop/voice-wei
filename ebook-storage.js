// @ts-check
// Books storage: the IndexedDB database holding every saved book, its
// write-once binary files/MP3s (kept out of frequently updated metadata stores),
// reader sections, audio parts, listening history, and saved research.

const EBOOK_DB_NAME = 'voice-wei-books';
const EBOOK_DB_VERSION = 6;
const BOOK_STORE = 'books';
const BOOK_FILE_STORE = 'bookFiles';
const SECTION_STORE = 'sections';
const SEGMENT_STORE = 'segments';
const SEGMENT_AUDIO_STORE = 'segmentAudio';
const HISTORY_STORE = 'history';
const RESEARCH_STORE = 'research';
const HISTORY_STORE_CAP = 2000;

/**
 * @typedef {Object} BookRecord
 * @property {string} id
 * @property {number} schemaVersion
 * @property {number | undefined} audioPlanVersion
 * @property {string} title
 * @property {string} author
 * @property {string} format
 * @property {string} fileName
 * @property {string} fileType
 * @property {number} fileSize
 * @property {number} sectionCount
 * @property {number} segmentCount
 * @property {number} generatedSegmentCount
 * @property {number} wordCount
 * @property {number} charCount
 * @property {number} estimatedDurationSec
 * @property {number} generatedDurationSec
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string} lastOpenedAt
 * @property {string} [archivedAt]
 * @property {string} readingSectionId
 * @property {number} readingCharOffset
 * @property {string} listeningSegmentId
 * @property {number} listeningOffsetSec
 * @property {number | undefined} legacyAudioSize
 * @property {string} [contentOrigin]
 * @property {string} [sourceUrl]
 * @property {string} [sourceRequestedUrl]
 * @property {string} [lastFetchedAt]
 * @property {string[]} [sourcePageUrls]
 * @property {boolean} [narrateWhenOpen] Opening the book narrates every part
 *   that has no audio yet. A Books link sets it; deleting the book's audio
 *   clears it. Books saved before links existed lack it and are not narrated.
 */

/**
 * @typedef {Object} BookFileRecord
 * @property {string} bookId
 * @property {Blob | null} rawFile
 * @property {Blob | null} legacyAudioBlob
 */

/**
 * @typedef {Object} BookSection
 * @property {string} key
 * @property {string} bookId
 * @property {string} id
 * @property {number} spineIndex
 * @property {string} title
 * @property {string} text
 * @property {string} html
 * @property {number} charStart
 * @property {number} charEnd
 * @property {number} wordCount
 */

/** @typedef {'pending' | 'generating' | 'done' | 'error'} SegmentStatus */

/**
 * @typedef {Object} AudioSegment
 * @property {string} key
 * @property {string} bookId
 * @property {string} id
 * @property {string} sectionId
 * @property {number} segmentIndex
 * @property {number} sectionSegmentIndex
 * @property {number} charStart
 * @property {number} charEnd
 * @property {string} text
 * @property {number} wordCount
 * @property {number} estimatedDurationSec
 * @property {SegmentStatus} status
 * @property {Blob | null} blob
 * @property {number} audioSize
 * @property {number} durationSec
 * @property {string} generatedAt
 * @property {BooksSettings | null} audioSettings
 * @property {string} error
 */

/**
 * @typedef {Object} StoredAudioSegment
 * @property {string} key
 * @property {string} bookId
 * @property {string} id
 * @property {string} sectionId
 * @property {number} segmentIndex
 * @property {number} sectionSegmentIndex
 * @property {number} charStart
 * @property {number} charEnd
 * @property {string} text
 * @property {number} wordCount
 * @property {number} estimatedDurationSec
 * @property {SegmentStatus} status
 * @property {number} audioSize
 * @property {number} durationSec
 * @property {string} generatedAt
 * @property {BooksSettings | null} audioSettings
 * @property {string} error
 */

/**
 * @typedef {Object} SegmentAudioRecord
 * @property {string} key
 * @property {string} bookId
 * @property {Blob} blob
 */

/**
 * @typedef {Object} BookHistoryEntry
 * @property {string} id
 * @property {string} bookId
 * @property {string} dateKey
 * @property {string} timestamp
 * @property {string} action
 * @property {string} segmentId
 * @property {string} sectionId
 * @property {number} segmentIndex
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
 * @property {string} sectionId
 * @property {string} segmentId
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
    delete clean.legacyAudioBlob;
    delete clean.audioBlob;
    assertMetadataHasNoBlobs(clean, BOOK_STORE);
    return clean;
}

/**
 * @param {AudioSegment | StoredAudioSegment | Record<string, any>} segment
 * @returns {StoredAudioSegment}
 */
function toStoredSegmentRecord(segment) {
    /** @type {any} */
    const clean = { ...segment };
    delete clean.blob;
    assertMetadataHasNoBlobs(clean, SEGMENT_STORE);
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
                if (!db.objectStoreNames.contains(BOOK_STORE)) {
                    const books = db.createObjectStore(BOOK_STORE, { keyPath: 'id' });
                    books.createIndex('updatedAt', 'updatedAt');
                    books.createIndex('title', 'title');
                }
                if (!db.objectStoreNames.contains(BOOK_FILE_STORE)) {
                    db.createObjectStore(BOOK_FILE_STORE, { keyPath: 'bookId' });
                }
                if (!db.objectStoreNames.contains(SECTION_STORE)) {
                    const sections = db.createObjectStore(SECTION_STORE, { keyPath: 'key' });
                    sections.createIndex('bookId', 'bookId');
                    sections.createIndex('bookSpine', ['bookId', 'spineIndex']);
                }
                if (!db.objectStoreNames.contains(SEGMENT_STORE)) {
                    const segments = db.createObjectStore(SEGMENT_STORE, { keyPath: 'key' });
                    segments.createIndex('bookId', 'bookId');
                    segments.createIndex('bookSegment', ['bookId', 'segmentIndex']);
                    segments.createIndex('bookSection', ['bookId', 'sectionId']);
                    segments.createIndex('bookStatus', ['bookId', 'status']);
                }
                if (!db.objectStoreNames.contains(SEGMENT_AUDIO_STORE)) {
                    const segmentAudio = db.createObjectStore(SEGMENT_AUDIO_STORE, { keyPath: 'key' });
                    segmentAudio.createIndex('bookId', 'bookId');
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

                if (event.oldVersion > 0 && event.oldVersion < 6 && request.transaction) {
                    const tx = request.transaction;
                    const bookStore = tx.objectStore(BOOK_STORE);
                    const bookFileStore = tx.objectStore(BOOK_FILE_STORE);
                    const bookCursorReq = bookStore.openCursor();
                    bookCursorReq.onsuccess = () => {
                        const cursor = bookCursorReq.result;
                        if (!cursor) return;
                        const record = /** @type {any} */ (cursor.value);
                        const rawFile = typeof Blob !== 'undefined' && record.rawFile instanceof Blob ? record.rawFile : null;
                        const legacyAudioBlob = typeof Blob !== 'undefined' && record.legacyAudioBlob instanceof Blob
                            ? record.legacyAudioBlob
                            : (typeof Blob !== 'undefined' && record.audioBlob instanceof Blob ? record.audioBlob : null);
                        if (rawFile || legacyAudioBlob) {
                            bookFileStore.put({ bookId: record.id, rawFile, legacyAudioBlob });
                        }
                        const clean = toStoredBookRecord(record);
                        if (rawFile && !clean.fileSize) clean.fileSize = rawFile.size;
                        if (legacyAudioBlob && !clean.legacyAudioSize) clean.legacyAudioSize = legacyAudioBlob.size;
                        cursor.update(clean);
                        cursor.continue();
                    };

                    const segStore = tx.objectStore(SEGMENT_STORE);
                    const segAudioStore = tx.objectStore(SEGMENT_AUDIO_STORE);
                    const segCursorReq = segStore.openCursor();
                    segCursorReq.onsuccess = () => {
                        const cursor = segCursorReq.result;
                        if (!cursor) return;
                        const record = /** @type {any} */ (cursor.value);
                        const blob = typeof Blob !== 'undefined' && record.blob instanceof Blob ? record.blob : null;
                        if (blob) {
                            segAudioStore.put({ key: record.key, bookId: record.bookId, blob });
                        }
                        const clean = toStoredSegmentRecord(record);
                        if (blob && !clean.audioSize) clean.audioSize = blob.size;
                        cursor.update(clean);
                        cursor.continue();
                    };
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
        const clean = toStoredBookRecord(book);
        await this.put(BOOK_STORE, clean);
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

    /**
     * @param {string} bookId
     * @param {Blob | null} rawFile
     * @param {Blob | null} [legacyAudioBlob]
     */
    async putBookFile(bookId, rawFile, legacyAudioBlob = null) {
        await this.put(BOOK_FILE_STORE, {
            bookId,
            rawFile: rawFile || null,
            legacyAudioBlob: legacyAudioBlob || null
        });
    }

    /** @param {string} bookId @returns {Promise<BookFileRecord | null>} */
    async getBookFile(bookId) {
        return /** @type {Promise<BookFileRecord | null>} */ (this.get(BOOK_FILE_STORE, bookId));
    }

    /**
     * Persist a newly imported book atomically across metadata, write-once binary
     * files, sections, and planned audio parts.
     * @param {{ book: BookRecord, rawFile?: Blob | null, legacyAudioBlob?: Blob | null, sections: BookSection[], segments: AudioSegment[] }} payload
     */
    async saveNewBook({ book, rawFile = null, legacyAudioBlob = null, sections, segments }) {
        const cleanBook = toStoredBookRecord(book);
        const stores = [BOOK_STORE, BOOK_FILE_STORE, SECTION_STORE, SEGMENT_STORE, SEGMENT_AUDIO_STORE];
        await this.runTransaction(stores, 'readwrite', tx => {
            tx.objectStore(BOOK_STORE).put(cleanBook);
            if (rawFile || legacyAudioBlob) {
                tx.objectStore(BOOK_FILE_STORE).put({
                    bookId: cleanBook.id,
                    rawFile: rawFile || null,
                    legacyAudioBlob: legacyAudioBlob || null
                });
            }
            const sectionStore = tx.objectStore(SECTION_STORE);
            for (const section of sections) sectionStore.put(section);
            const segmentStore = tx.objectStore(SEGMENT_STORE);
            const audioStore = tx.objectStore(SEGMENT_AUDIO_STORE);
            for (const segment of segments) {
                segmentStore.put(toStoredSegmentRecord(segment));
                if (segment.blob) {
                    audioStore.put({ key: segment.key, bookId: segment.bookId, blob: segment.blob });
                }
            }
        });
    }

    /**
     * Restore a complete in-memory book (original file, sections, parts, MP3s,
     * history, research) in one atomic transaction after storage eviction.
     * @param {{ book: BookRecord, rawFile?: Blob | null, legacyAudioBlob?: Blob | null, sections: BookSection[], segments: AudioSegment[], history?: BookHistoryEntry[], research?: AiResearchRecord[] }} snapshot
     */
    async restoreBookSnapshot({ book, rawFile = null, legacyAudioBlob = null, sections, segments, history = [], research = [] }) {
        const cleanBook = toStoredBookRecord(book);
        const stores = [BOOK_STORE, BOOK_FILE_STORE, SECTION_STORE, SEGMENT_STORE, SEGMENT_AUDIO_STORE, HISTORY_STORE, RESEARCH_STORE];
        await this.runTransaction(stores, 'readwrite', tx => {
            tx.objectStore(BOOK_STORE).put(cleanBook);
            if (rawFile || legacyAudioBlob) {
                tx.objectStore(BOOK_FILE_STORE).put({
                    bookId: cleanBook.id,
                    rawFile: rawFile || null,
                    legacyAudioBlob: legacyAudioBlob || null
                });
            }
            const sectionStore = tx.objectStore(SECTION_STORE);
            for (const section of sections) sectionStore.put(section);
            const segmentStore = tx.objectStore(SEGMENT_STORE);
            const audioStore = tx.objectStore(SEGMENT_AUDIO_STORE);
            for (const segment of segments) {
                segmentStore.put(toStoredSegmentRecord(segment));
                if (segment.blob) {
                    audioStore.put({ key: segment.key, bookId: segment.bookId, blob: segment.blob });
                }
            }
            const historyStore = tx.objectStore(HISTORY_STORE);
            for (const entry of history.slice(0, HISTORY_STORE_CAP)) historyStore.put(entry);
            const researchStore = tx.objectStore(RESEARCH_STORE);
            for (const item of research) researchStore.put(item);
        });
    }

    /** @param {BookSection[]} sections */
    async putSections(sections) {
        await this.putBatch(SECTION_STORE, sections);
    }

    /** @param {AudioSegment[]} segments */
    async putSegments(segments) {
        if (segments.length === 0) return;
        await this.runTransaction([SEGMENT_STORE, SEGMENT_AUDIO_STORE], 'readwrite', tx => {
            const segmentStore = tx.objectStore(SEGMENT_STORE);
            const audioStore = tx.objectStore(SEGMENT_AUDIO_STORE);
            for (const segment of segments) {
                segmentStore.put(toStoredSegmentRecord(segment));
                if (segment.blob) {
                    audioStore.put({ key: segment.key, bookId: segment.bookId, blob: segment.blob });
                }
            }
        });
    }

    /** @param {string} storeName @param {any[]} values */
    async putBatch(storeName, values) {
        if (values.length === 0) return;
        await this.runTransaction(storeName, 'readwrite', tx => {
            const store = tx.objectStore(storeName);
            for (const value of values) store.put(value);
        });
    }

    /**
     * Save only segment metadata (duration, status, error); never touches the
     * write-once MP3 blob store.
     * @param {AudioSegment} segment
     */
    async putSegmentMeta(segment) {
        const clean = toStoredSegmentRecord(segment);
        await this.put(SEGMENT_STORE, clean);
    }

    /**
     * Atomically persist a newly generated MP3 blob and its segment metadata.
     * @param {AudioSegment} segment
     * @param {Blob} blob
     */
    async saveSegmentAudio(segment, blob) {
        const clean = toStoredSegmentRecord(segment);
        await this.runTransaction([SEGMENT_STORE, SEGMENT_AUDIO_STORE], 'readwrite', tx => {
            tx.objectStore(SEGMENT_STORE).put(clean);
            tx.objectStore(SEGMENT_AUDIO_STORE).put({ key: clean.key, bookId: clean.bookId, blob });
        });
    }

    /**
     * Atomically reset a segment to pending and delete its MP3 blob.
     * @param {AudioSegment} segment
     */
    async clearSegmentAudio(segment) {
        const clean = toStoredSegmentRecord(segment);
        await this.runTransaction([SEGMENT_STORE, SEGMENT_AUDIO_STORE], 'readwrite', tx => {
            tx.objectStore(SEGMENT_STORE).put(clean);
            tx.objectStore(SEGMENT_AUDIO_STORE).delete(clean.key);
        });
    }

    /**
     * Atomically clear all generated MP3 blobs for a book and reset its parts
     * without rewriting rawFile in bookFiles.
     * @param {string} bookId
     * @param {BookRecord} updatedBook
     */
    async clearBookAudio(bookId, updatedBook) {
        const cleanBook = toStoredBookRecord(updatedBook);
        await this.runTransaction([BOOK_STORE, BOOK_FILE_STORE, SEGMENT_STORE, SEGMENT_AUDIO_STORE], 'readwrite', tx => {
            tx.objectStore(BOOK_STORE).put(cleanBook);
            const segAudioStore = tx.objectStore(SEGMENT_AUDIO_STORE);
            const audioKeysReq = segAudioStore.index('bookId').getAllKeys(bookId);
            const segStore = tx.objectStore(SEGMENT_STORE);
            const segReq = segStore.index('bookId').getAll(bookId);

            /** @type {Set<string>} */
            const audioKeys = new Set();
            let keysReady = false;
            let segsReady = false;
            const maybeResetSegments = () => {
                if (!keysReady || !segsReady) return;
                for (const seg of /** @type {StoredAudioSegment[]} */ (segReq.result || [])) {
                    if (seg.status !== 'pending' || seg.audioSize > 0 || seg.durationSec > 0 || seg.generatedAt || seg.audioSettings || audioKeys.has(seg.key)) {
                        segStore.put(toStoredSegmentRecord({
                            ...seg,
                            status: 'pending',
                            audioSize: 0,
                            durationSec: 0,
                            generatedAt: '',
                            audioSettings: null,
                            error: ''
                        }));
                    }
                }
            };

            audioKeysReq.onsuccess = () => {
                for (const key of audioKeysReq.result || []) {
                    audioKeys.add(String(key));
                    segAudioStore.delete(key);
                }
                keysReady = true;
                maybeResetSegments();
            };
            segReq.onsuccess = () => {
                segsReady = true;
                maybeResetSegments();
            };

            const bookFileStore = tx.objectStore(BOOK_FILE_STORE);
            const fileReq = bookFileStore.get(bookId);
            fileReq.onsuccess = () => {
                const fileRecord = /** @type {BookFileRecord | undefined} */ (fileReq.result);
                if (fileRecord && fileRecord.legacyAudioBlob) {
                    bookFileStore.put({
                        bookId,
                        rawFile: fileRecord.rawFile || null,
                        legacyAudioBlob: null
                    });
                }
            };
        });
    }

    /** @param {string} key @returns {Promise<AudioSegment | null>} */
    async getSegment(key) {
        return this.runTransaction([SEGMENT_STORE, SEGMENT_AUDIO_STORE], 'readonly', (tx, setResult) => {
            /** @type {StoredAudioSegment | null} */
            let segment = null;
            /** @type {SegmentAudioRecord | null} */
            let audio = null;
            let gotSegment = false;
            let gotAudio = false;
            const finish = () => {
                if (!gotSegment || !gotAudio) return;
                setResult(segment ? { ...segment, blob: audio?.blob || null } : null);
            };
            const segReq = tx.objectStore(SEGMENT_STORE).get(key);
            segReq.onsuccess = () => {
                segment = segReq.result || null;
                gotSegment = true;
                finish();
            };
            const audioReq = tx.objectStore(SEGMENT_AUDIO_STORE).get(key);
            audioReq.onsuccess = () => {
                audio = audioReq.result || null;
                gotAudio = true;
                finish();
            };
        });
    }

    /** @param {string} bookId */
    async getSections(bookId) {
        const sections = await /** @type {Promise<BookSection[]>} */ (this.getAllByIndex(SECTION_STORE, 'bookId', bookId));
        sections.sort((a, b) => a.spineIndex - b.spineIndex);
        return sections;
    }

    /** @param {string} bookId @param {BookSection[]} sections */
    async replaceSections(bookId, sections) {
        await this.runTransaction(SECTION_STORE, 'readwrite', tx => {
            const sectionStore = tx.objectStore(SECTION_STORE);
            const keysReq = sectionStore.index('bookId').getAllKeys(bookId);
            keysReq.onsuccess = () => {
                for (const key of keysReq.result || []) sectionStore.delete(key);
                for (const section of sections) sectionStore.put(section);
            };
        });
    }

    /** @param {string} bookId @returns {Promise<AudioSegment[]>} */
    async getSegments(bookId) {
        return this.runTransaction([SEGMENT_STORE, SEGMENT_AUDIO_STORE], 'readonly', (tx, setResult) => {
            /** @type {StoredAudioSegment[]} */
            let segments = [];
            /** @type {SegmentAudioRecord[]} */
            let audioRecords = [];
            let gotSegments = false;
            let gotAudio = false;
            const finish = () => {
                if (!gotSegments || !gotAudio) return;
                /** @type {Map<string, Blob>} */
                const audioByKey = new Map();
                for (const record of audioRecords) {
                    if (record?.blob) audioByKey.set(record.key, record.blob);
                }
                const hydrated = segments.map(segment => ({
                    ...segment,
                    blob: audioByKey.get(segment.key) || null
                }));
                hydrated.sort((a, b) => a.segmentIndex - b.segmentIndex);
                setResult(hydrated);
            };
            const segReq = tx.objectStore(SEGMENT_STORE).index('bookId').getAll(bookId);
            segReq.onsuccess = () => {
                segments = segReq.result || [];
                gotSegments = true;
                finish();
            };
            const audioReq = tx.objectStore(SEGMENT_AUDIO_STORE).index('bookId').getAll(bookId);
            audioReq.onsuccess = () => {
                audioRecords = audioReq.result || [];
                gotAudio = true;
                finish();
            };
        });
    }

    /** @param {BookRecord} book @param {BookSection[]} sections @param {AudioSegment[]} segments */
    async replaceBookContent(book, sections, segments) {
        const cleanBook = toStoredBookRecord(book);
        await this.runTransaction([BOOK_STORE, SECTION_STORE, SEGMENT_STORE, SEGMENT_AUDIO_STORE], 'readwrite', tx => {
            const sectionStore = tx.objectStore(SECTION_STORE);
            const segmentStore = tx.objectStore(SEGMENT_STORE);
            const audioStore = tx.objectStore(SEGMENT_AUDIO_STORE);
            const sectionKeys = sectionStore.index('bookId').getAllKeys(cleanBook.id);
            const segmentKeys = segmentStore.index('bookId').getAllKeys(cleanBook.id);
            const audioKeys = audioStore.index('bookId').getAllKeys(cleanBook.id);
            sectionKeys.onsuccess = () => {
                for (const key of sectionKeys.result || []) sectionStore.delete(key);
                for (const section of sections) sectionStore.put(section);
            };
            segmentKeys.onsuccess = () => {
                for (const key of segmentKeys.result || []) segmentStore.delete(key);
                for (const segment of segments) segmentStore.put(toStoredSegmentRecord(segment));
            };
            audioKeys.onsuccess = () => {
                for (const key of audioKeys.result || []) audioStore.delete(key);
                for (const segment of segments) {
                    if (segment.blob) {
                        audioStore.put({ key: segment.key, bookId: segment.bookId, blob: segment.blob });
                    }
                }
            };
            tx.objectStore(BOOK_STORE).put(cleanBook);
        });
    }

    /** @param {string} bookId */
    async deleteBookCascade(bookId) {
        const stores = [BOOK_STORE, BOOK_FILE_STORE, SECTION_STORE, SEGMENT_STORE, SEGMENT_AUDIO_STORE, HISTORY_STORE, RESEARCH_STORE];
        await this.runTransaction(stores, 'readwrite', tx => {
            tx.objectStore(BOOK_STORE).delete(bookId);
            tx.objectStore(BOOK_FILE_STORE).delete(bookId);
            for (const storeName of [SECTION_STORE, SEGMENT_STORE, SEGMENT_AUDIO_STORE, HISTORY_STORE, RESEARCH_STORE]) {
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
