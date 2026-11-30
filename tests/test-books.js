// @ts-check
// Books browser checks: full-width shelf, desktop split vs phone tabs,
// interactive TOC, one-chapter reader, EPUB single-render, whole-book search,
// shared MediaPlayer, voice config/samples, AI Research, Books links, mobile
// metabook import, generation error diagnosis, and rendered display rules.

const { BASE_URL, launch, collectErrors, installGrayTextScan, createReporter } = require('./helpers');

function makeTestWavBase64(sampleCount = 2400, sampleRate = 24000, withJunk = false) {
    const extraChunkBytes = withJunk ? 12 : 0;
    const dataBytes = sampleCount * 2;
    const totalBytes = 44 + extraChunkBytes + dataBytes;
    const buf = Buffer.alloc(totalBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(totalBytes - 8, 4);
    buf.write('WAVE', 8, 'ascii');
    let off = 12;
    if (withJunk) {
        buf.write('JUNK', off, 'ascii');
        buf.writeUInt32LE(4, off + 4);
        buf.writeUInt32LE(0x12345678, off + 8);
        off += 12;
    }
    buf.write('fmt ', off, 'ascii');
    buf.writeUInt32LE(16, off + 4);
    buf.writeUInt16LE(1, off + 8);
    buf.writeUInt16LE(1, off + 10);
    buf.writeUInt32LE(sampleRate, off + 12);
    buf.writeUInt32LE(sampleRate * 2, off + 16);
    buf.writeUInt16LE(2, off + 20);
    buf.writeUInt16LE(16, off + 22);
    off += 24;
    buf.write('data', off, 'ascii');
    buf.writeUInt32LE(dataBytes, off + 4);
    off += 8;
    for (let i = 0; i < sampleCount; i++) {
        buf.writeInt16LE(Math.round(Math.sin(i * 0.1) * 12000), off + i * 2);
    }
    return buf.toString('base64');
}

const TEST_WAV_B64 = makeTestWavBase64(2400, 24000, false);
const TEST_WAV_JUNK_B64 = makeTestWavBase64(2400, 24000, true);

async function clearBooksDb(page) {
    await page.evaluate(async () => {
        window.booksController?.storage?.close();
        await new Promise((resolve, reject) => {
            const deleteRequest = indexedDB.deleteDatabase('voice-wei-books');
            deleteRequest.onsuccess = () => resolve(undefined);
            deleteRequest.onerror = () => reject(deleteRequest.error || new Error('Failed to delete voice-wei-books'));
        });
    });
}

async function seedGeneratedBook(page) {
    await page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 6);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const put = (store, value) => new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).put(value);
            tx.oncomplete = () => resolve(undefined);
            tx.onerror = () => reject(tx.error || req.error);
        });
        const now = new Date().toISOString();
        const book = {
            id: 'book-suite-generated',
            schemaVersion: 3,
            title: 'Generated Suite Book',
            author: 'Suite',
            format: 'txt',
            fileName: 'generated-suite.txt',
            fileType: 'text/plain',
            fileSize: 20,
            sectionCount: 1,
            segmentCount: 2,
            generatedSegmentCount: 2,
            wordCount: 20,
            charCount: 200,
            estimatedDurationSec: 720,
            generatedDurationSec: 720,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            readingSectionId: 'sec-0',
            readingCharOffset: 0,
            listeningSegmentId: 'seg-0',
            listeningOffsetSec: 0,
            legacyAudioSize: 0
        };
        const section = {
            key: 'book-suite-generated:sec-0',
            bookId: book.id,
            id: 'sec-0',
            spineIndex: 0,
            title: 'Section',
            text: 'First segment. Second segment.',
            html: '',
            charStart: 0,
            charEnd: 200,
            wordCount: 20
        };
        const segment = (id, index) => ({
            key: `book-suite-generated:${id}`,
            bookId: book.id,
            id,
            sectionId: 'sec-0',
            segmentIndex: index,
            sectionSegmentIndex: index,
            charStart: index * 100,
            charEnd: index * 100 + 99,
            text: `Segment ${index}`,
            wordCount: 10,
            estimatedDurationSec: 360,
            status: index === 1 ? 'pending' : 'done',
            audioSize: 10,
            durationSec: 360,
            generatedAt: now,
            audioSettings: { voice: 'alloy', model: 'tts-1', speed: 1 },
            error: ''
        });
        await put('books', book);
        await put('bookFiles', {
            bookId: book.id,
            rawFile: new Blob(['suite'], { type: 'text/plain' }),
            legacyAudioBlob: null
        });
        await put('sections', section);
        await put('segments', segment('seg-0', 0));
        await put('segments', segment('seg-1', 1));
        await put('segmentAudio', { key: 'book-suite-generated:seg-0', bookId: book.id, blob: new Blob(['fake-seg-0'], { type: 'audio/mpeg' }) });
        await put('segmentAudio', { key: 'book-suite-generated:seg-1', bookId: book.id, blob: new Blob(['fake-seg-1'], { type: 'audio/mpeg' }) });
        db.close();
    });
}

async function seedTocReaderBook(page) {
    await page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 6);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const put = (store, value) => new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).put(value);
            tx.oncomplete = () => resolve(undefined);
            tx.onerror = () => reject(tx.error || req.error);
        });
        const now = new Date().toISOString();
        const book = {
            id: 'book-suite-toc-reader',
            schemaVersion: 3,
            title: 'Three Chapter Reader Book',
            author: 'Suite Author',
            format: 'epub',
            fileName: 'three-chapter.epub',
            fileType: 'application/epub+zip',
            fileSize: 120,
            sectionCount: 3,
            segmentCount: 3,
            generatedSegmentCount: 2,
            wordCount: 60,
            charCount: 300,
            estimatedDurationSec: 300,
            generatedDurationSec: 200,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingSectionId: 'sec-0',
            readingCharOffset: 0,
            listeningSegmentId: 'seg-0',
            listeningOffsetSec: 0,
            legacyAudioSize: 0
        };
        const chapters = [
            {
                id: 'sec-0',
                title: 'Chapter 1: Dawn',
                text: 'Morning light across the valley. Unique keyword alpha-beacon appears here.',
                html: '<p>Morning light across the valley.</p><p>Unique keyword alpha-beacon appears here.</p>',
                ready: true
            },
            {
                id: 'sec-1',
                title: 'Chapter 2: Noon',
                text: 'Midday sun warms the stone. Unique keyword zenith-signal appears here.',
                html: '',
                ready: false
            },
            {
                id: 'sec-2',
                title: 'Chapter 3: Dusk',
                text: 'Evening settles quietly. Shared keyword alpha-beacon returns at dusk.',
                html: '<p>Evening settles quietly. Shared keyword alpha-beacon returns at dusk.</p>',
                ready: true
            }
        ];
        await put('books', book);
        await put('bookFiles', {
            bookId: book.id,
            rawFile: new Blob(['epub'], { type: 'application/epub+zip' }),
            legacyAudioBlob: null
        });
        for (let index = 0; index < chapters.length; index++) {
            const ch = chapters[index];
            await put('sections', {
                key: `book-suite-toc-reader:${ch.id}`,
                bookId: book.id,
                id: ch.id,
                spineIndex: index,
                title: ch.title,
                text: ch.text,
                html: ch.html,
                charStart: index * 100,
                charEnd: index * 100 + 99,
                wordCount: 20
            });
            await put('segments', {
                key: `book-suite-toc-reader:seg-${index}`,
                bookId: book.id,
                id: `seg-${index}`,
                sectionId: ch.id,
                segmentIndex: index,
                sectionSegmentIndex: 0,
                charStart: index * 100,
                charEnd: index * 100 + 99,
                text: ch.text,
                wordCount: 20,
                estimatedDurationSec: 100,
                status: ch.ready ? 'done' : 'pending',
                audioSize: ch.ready ? 12 : 0,
                durationSec: ch.ready ? 100 : 0,
                generatedAt: ch.ready ? now : '',
                audioSettings: ch.ready ? { voice: 'alloy', model: 'gpt-4o-mini-tts', speed: 1 } : null,
                error: ''
            });
            if (ch.ready) {
                await put('segmentAudio', {
                    key: `book-suite-toc-reader:seg-${index}`,
                    bookId: book.id,
                    blob: new Blob([`fake-ch-${index}`], { type: 'audio/mpeg' })
                });
            }
        }
        db.close();
    });
}

async function seedGapBook(page) {
    await page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 6);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const put = (store, value) => new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).put(value);
            tx.oncomplete = () => resolve(undefined);
            tx.onerror = () => reject(tx.error || req.error);
        });
        const now = new Date().toISOString();
        const book = {
            id: 'book-suite-gap',
            schemaVersion: 3,
            title: 'Gap Suite Book',
            author: 'Suite',
            format: 'txt',
            fileName: 'gap-suite.txt',
            fileType: 'text/plain',
            fileSize: 20,
            sectionCount: 1,
            segmentCount: 6,
            generatedSegmentCount: 0,
            wordCount: 60,
            charCount: 600,
            estimatedDurationSec: 1800,
            generatedDurationSec: 0,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            readingSectionId: 'sec-gap',
            readingCharOffset: 0,
            listeningSegmentId: 'seg-gap-0',
            listeningOffsetSec: 0,
            legacyAudioSize: 0
        };
        const section = {
            key: 'book-suite-gap:sec-gap',
            bookId: book.id,
            id: 'sec-gap',
            spineIndex: 0,
            title: 'Section',
            text: 'Six pending chunks for duration enqueue checks.',
            html: '',
            charStart: 0,
            charEnd: 600,
            wordCount: 60
        };
        const segment = (index) => ({
            key: `book-suite-gap:seg-gap-${index}`,
            bookId: book.id,
            id: `seg-gap-${index}`,
            sectionId: 'sec-gap',
            segmentIndex: index,
            sectionSegmentIndex: index,
            charStart: index * 100,
            charEnd: index * 100 + 99,
            text: `DURATION_CHUNK_${index}`,
            wordCount: 10,
            estimatedDurationSec: 300,
            status: 'pending',
            audioSize: 0,
            durationSec: 0,
            generatedAt: '',
            audioSettings: null,
            error: ''
        });
        await put('books', book);
        await put('bookFiles', {
            bookId: book.id,
            rawFile: new Blob(['suite'], { type: 'text/plain' }),
            legacyAudioBlob: null
        });
        await put('sections', section);
        for (let index = 0; index < 6; index++) await put('segments', segment(index));
        db.close();
    });
}

async function seedSecondGeneratedBook(page) {
    await page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 6);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const put = (store, value) => new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).put(value);
            tx.oncomplete = () => resolve(undefined);
            tx.onerror = () => reject(tx.error || req.error);
        });
        const now = new Date().toISOString();
        const book = {
            id: 'book-suite-generated-two',
            schemaVersion: 3,
            title: 'Generated Suite Book Two',
            author: 'Suite',
            format: 'txt',
            fileName: 'generated-suite-two.txt',
            fileType: 'text/plain',
            fileSize: 20,
            sectionCount: 1,
            segmentCount: 1,
            generatedSegmentCount: 1,
            wordCount: 10,
            charCount: 100,
            estimatedDurationSec: 360,
            generatedDurationSec: 360,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingSectionId: 'sec-b',
            readingCharOffset: 0,
            listeningSegmentId: 'seg-b0',
            listeningOffsetSec: 0,
            legacyAudioSize: 0
        };
        await put('books', book);
        await put('bookFiles', {
            bookId: book.id,
            rawFile: new Blob(['suite two'], { type: 'text/plain' }),
            legacyAudioBlob: null
        });
        await put('sections', {
            key: 'book-suite-generated-two:sec-b',
            bookId: book.id,
            id: 'sec-b',
            spineIndex: 0,
            title: 'Section Two',
            text: 'Only segment.',
            html: '',
            charStart: 0,
            charEnd: 100,
            wordCount: 10
        });
        await put('segments', {
            key: 'book-suite-generated-two:seg-b0',
            bookId: book.id,
            id: 'seg-b0',
            sectionId: 'sec-b',
            segmentIndex: 0,
            sectionSegmentIndex: 0,
            charStart: 0,
            charEnd: 100,
            text: 'Only segment.',
            wordCount: 10,
            estimatedDurationSec: 360,
            status: 'done',
            audioSize: 10,
            durationSec: 360,
            generatedAt: now,
            audioSettings: { voice: 'verse', model: 'gpt-4o-mini-tts', speed: 1 },
            error: ''
        });
        await put('segmentAudio', {
            key: 'book-suite-generated-two:seg-b0',
            bookId: book.id,
            blob: new Blob(['fake-second-book'], { type: 'audio/mpeg' })
        });
        db.close();
    });
}

async function seedFrontMatterBook(page) {
    await page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 6);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const put = (store, value) => new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).put(value);
            tx.oncomplete = () => resolve(undefined);
            tx.onerror = () => reject(tx.error || req.error);
        });
        const now = new Date().toISOString();
        const book = {
            id: 'book-suite-front-matter',
            schemaVersion: 3,
            title: 'Front Matter Suite Book',
            author: 'Suite',
            format: 'txt',
            fileName: 'front-matter-suite.txt',
            fileType: 'text/plain',
            fileSize: 20,
            sectionCount: 6,
            segmentCount: 6,
            generatedSegmentCount: 1,
            wordCount: 60,
            charCount: 600,
            estimatedDurationSec: 360,
            generatedDurationSec: 60,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingSectionId: 'sec-0',
            readingCharOffset: 0,
            listeningSegmentId: 'seg-3',
            listeningOffsetSec: 0,
            legacyAudioSize: 0
        };
        const titles = ['Chapter 2', 'Contents', '1', '2', '3', "Author's Note"];
        await put('books', book);
        await put('bookFiles', {
            bookId: book.id,
            rawFile: new Blob(['suite'], { type: 'text/plain' }),
            legacyAudioBlob: null
        });
        for (let index = 0; index < titles.length; index++) {
            const sectionId = `sec-${index}`;
            const ready = index === 3;
            await put('sections', {
                key: `book-suite-front-matter:${sectionId}`,
                bookId: book.id,
                id: sectionId,
                spineIndex: index,
                title: titles[index],
                text: `${titles[index]} text.`,
                html: '',
                charStart: index * 100,
                charEnd: index * 100 + 99,
                wordCount: 10
            });
            await put('segments', {
                key: `book-suite-front-matter:seg-${index}`,
                bookId: book.id,
                id: `seg-${index}`,
                sectionId,
                segmentIndex: index,
                sectionSegmentIndex: 0,
                charStart: index * 100,
                charEnd: index * 100 + 99,
                text: `${titles[index]} text.`,
                wordCount: 10,
                estimatedDurationSec: 60,
                status: ready ? 'done' : 'pending',
                audioSize: ready ? 10 : 0,
                durationSec: ready ? 60 : 0,
                generatedAt: ready ? now : '',
                audioSettings: ready ? { voice: 'alloy', model: 'tts-1', speed: 1 } : null,
                error: ''
            });
            if (ready) {
                await put('segmentAudio', {
                    key: `book-suite-front-matter:seg-${index}`,
                    bookId: book.id,
                    blob: new Blob(['fake-fm-3'], { type: 'audio/mpeg' })
                });
            }
        }
        db.close();
    });
}

/** Every saved book with what a Books link test checks: its chapters and how many parts have audio. */
async function readSavedBooks(page) {
    return page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 6);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const readAll = store => new Promise((resolve, reject) => {
            const req = db.transaction(store, 'readonly').objectStore(store).getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const [books, sections, segmentAudio] = await Promise.all([readAll('books'), readAll('sections'), readAll('segmentAudio')]);
        db.close();
        return books.map(book => ({
            id: book.id,
            title: book.title,
            format: book.format,
            sourceUrl: book.sourceUrl,
            narrateWhenOpen: book.narrateWhenOpen,
            segmentCount: book.segmentCount,
            sectionTexts: sections.filter(section => section.bookId === book.id).map(section => section.text),
            segmentsWithAudio: segmentAudio.filter(audio => audio.bookId === book.id && audio.blob).length
        }));
    });
}

/** Drops the audio of a book's last part, as an interrupted narration leaves it. */
async function dropLastPartAudio(page, bookId) {
    await page.evaluate(async (id) => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 6);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        await new Promise((resolve, reject) => {
            const tx = db.transaction(['segments', 'segmentAudio'], 'readwrite');
            const store = tx.objectStore('segments');
            const audioStore = tx.objectStore('segmentAudio');
            const req = store.getAll();
            req.onsuccess = () => {
                const last = req.result
                    .filter(segment => segment.bookId === id)
                    .sort((a, b) => a.segmentIndex - b.segmentIndex)
                    .pop();
                Object.assign(last, { status: 'pending', audioSize: 0, durationSec: 0, generatedAt: '', audioSettings: null });
                store.put(last);
                audioStore.delete(last.key);
            };
            tx.oncomplete = () => resolve(undefined);
            tx.onerror = () => reject(tx.error);
        });
        db.close();
    }, bookId);
}

/** Records stored for one book in each Books object store. */
async function countBookRecords(page, bookId) {
    return page.evaluate(async (id) => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 6);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const counts = {};
        for (const store of ['books', 'bookFiles', 'sections', 'segments', 'segmentAudio', 'history', 'research']) {
            const records = await new Promise((resolve, reject) => {
                const req = db.transaction(store, 'readonly').objectStore(store).getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            counts[store] = records.filter(record => (store === 'books' ? record.id : record.bookId) === id).length;
        }
        db.close();
        return counts;
    }, bookId);
}

(async () => {
    const report = createReporter('books');
    const browser = await launch();

    // 1. Full-width bookshelf, file import, archive/restore via Manage, and 2-click delete cascade.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-library', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });

        const desktopShelfWidth = await page.evaluate(() => Math.round(document.querySelector('#booksLibraryPanel')?.getBoundingClientRect().width || 0));
        report.check(`bookshelf uses full desktop width instead of a narrow sidebar (width=${desktopShelfWidth}px)`, desktopShelfWidth >= 800);

        await page.setViewportSize({ width: 460, height: 900 });
        for (const [index, name] of ['one', 'two'].entries()) {
            await page.setInputFiles('#fileInput', {
                name: `${name}.txt`,
                mimeType: 'text/plain',
                buffer: Buffer.from(`${name} text `.repeat(120))
            });
            await page.waitForFunction(({ expectedCount, title }) => {
                return document.querySelectorAll('.saved-book-item').length === expectedCount
                    && !document.querySelector('.books-shell')?.classList.contains('book-open')
                    && document.querySelector('#status')?.textContent?.includes(`Imported ${title} and added`);
            }, { expectedCount: index + 1, title: name });
        }

        const shelf = await page.evaluate(async () => {
            const rows = Array.from(document.querySelectorAll('.saved-book-item'));
            const first = rows[0];
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const segments = await new Promise((resolve, reject) => {
                const tx = db.transaction('segments', 'readonly');
                const req = tx.objectStore('segments').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return {
                rowCount: rows.length,
                titleNowrap: getComputedStyle(first.querySelector('.saved-book-title')).whiteSpace,
                metaNowrap: getComputedStyle(first.querySelector('.saved-book-meta')).whiteSpace,
                metaText: first.querySelector('.saved-book-meta')?.textContent || '',
                durationColumns: first.querySelectorAll('.duration-value .duration-number').length,
                inlineButtons: first.querySelectorAll('button, [data-action]').length,
                activeBtnText: document.querySelector('#shelfActiveBtn')?.textContent?.trim() || '',
                archiveBtnText: document.querySelector('#shelfArchiveBtn')?.textContent?.trim() || '',
                libraryVisible: !document.querySelector('#booksLibraryPanel')?.hidden,
                workspaceHidden: Boolean(document.querySelector('#bookWorkspace')?.hidden),
                summaryText: document.querySelector('#libraryProgressSummary')?.textContent || '',
                librarySearchPlaceholder: document.querySelector('#librarySearch')?.getAttribute('placeholder') || '',
                exactSegmentOffsets: segments.every(segment =>
                    segment.text === segment.text.trim()
                    && segment.text.length === segment.charEnd - segment.charStart)
            };
        });
        report.check(`books import stays on shelf with overall progress (rows=${shelf.rowCount})`,
            shelf.rowCount === 2
            && shelf.titleNowrap === 'nowrap' && shelf.metaNowrap === 'nowrap'
            && !shelf.metaText.includes('TXT') && shelf.metaText.includes('Read') && shelf.metaText.includes('Audio')
            && shelf.durationColumns === 2
            && shelf.activeBtnText === 'Active (2)' && shelf.archiveBtnText === 'Archive (0)'
            && shelf.inlineButtons === 0 && shelf.libraryVisible && shelf.workspaceHidden
            && shelf.librarySearchPlaceholder.includes('titles, authors, and filenames')
            && shelf.summaryText.includes('Bookshelf') && shelf.summaryText.includes('2 books') && shelf.summaryText.includes('Audio')
            && shelf.exactSegmentOffsets);

        await page.click('.saved-book-item[data-book-id]');
        await page.waitForFunction(() => document.querySelector('.books-shell')?.classList.contains('book-open'));
        const opened = await page.evaluate(() => ({
            libraryHidden: Boolean(document.querySelector('#booksLibraryPanel')?.hidden),
            workspaceVisible: !document.querySelector('#bookWorkspace')?.hidden,
            backText: document.querySelector('#backToLibraryBtn')?.textContent || '',
            hasRetiredControls: Boolean(document.querySelector('.spine-panel, #spineList, #generationChapterSelect, #generateSelectedChapterBtn')),
            advancedAudioOpen: Boolean(document.querySelector('#advancedAudioDetails')?.open),
            voiceConfigOpen: Boolean(document.querySelector('#voiceConfigDetails')?.open),
            tocRowCount: document.querySelectorAll('#tocList .toc-row').length
        }));
        report.check('books open into workspace with interactive TOC and no retired clutter',
            opened.libraryHidden && opened.workspaceVisible && opened.backText.includes('Bookshelf')
            && !opened.hasRetiredControls && !opened.advancedAudioOpen && !opened.voiceConfigOpen
            && opened.tocRowCount === 1);

        await page.click('#tabManageBtn');
        await page.click('#toggleArchiveCurrentBookBtn');
        await page.click('#backToLibraryBtn');
        await page.waitForFunction(() => !document.querySelector('.books-shell')?.classList.contains('book-open'));
        const archivedMain = await page.evaluate(() => ({
            rowCount: document.querySelectorAll('.saved-book-item').length,
            activeBtnText: document.querySelector('#shelfActiveBtn')?.textContent?.trim() || '',
            archiveBtnText: document.querySelector('#shelfArchiveBtn')?.textContent?.trim() || '',
            status: document.querySelector('#status')?.textContent || ''
        }));
        await page.click('#shelfArchiveBtn');
        await page.waitForFunction(() => document.querySelector('#shelfArchiveBtn')?.classList.contains('selected'));
        const archivedView = await page.evaluate(() => ({
            rowCount: document.querySelectorAll('.saved-book-item').length,
            summary: document.querySelector('#libraryProgressSummary')?.textContent || ''
        }));
        await page.click('.saved-book-item[data-book-id]');
        await page.waitForFunction(() => document.querySelector('.books-shell')?.classList.contains('book-open'));
        await page.click('#tabManageBtn');
        const restoreText = await page.evaluate(() => document.querySelector('#toggleArchiveCurrentBookBtn')?.textContent || '');
        await page.click('#toggleArchiveCurrentBookBtn');
        await page.click('#backToLibraryBtn');
        await page.waitForFunction(() => !document.querySelector('.books-shell')?.classList.contains('book-open'));
        const restoredArchiveRows = await page.evaluate(() => document.querySelectorAll('.saved-book-item').length);
        await page.click('#shelfActiveBtn');
        await page.waitForFunction(() => document.querySelector('#shelfActiveBtn')?.classList.contains('selected'));
        const restoredMainRows = await page.evaluate(() => document.querySelectorAll('.saved-book-item').length);
        report.check('books archive and restore via Manage and segmented shelf tabs',
            archivedMain.rowCount === 1 && archivedMain.activeBtnText === 'Active (1)' && archivedMain.archiveBtnText === 'Archive (1)'
            && archivedMain.status.includes('Bookshelf')
            && archivedView.rowCount === 1 && archivedView.summary.includes('Archive')
            && restoreText === 'Restore to main list'
            && restoredArchiveRows === 0 && restoredMainRows === 2);

        const deletedId = await page.evaluate(() => document.querySelector('.saved-book-item[data-book-id]')?.getAttribute('data-book-id') || '');
        const storedBefore = await countBookRecords(page, deletedId);
        await page.click(`.saved-book-item[data-book-id="${deletedId}"]`);
        await page.waitForFunction(() => document.querySelector('.books-shell')?.classList.contains('book-open'));
        await page.click('#tabManageBtn');
        await page.click('#deleteBookBtn');
        const armed = await page.evaluate(() => ({
            text: document.querySelector('#deleteBookBtn')?.textContent || '',
            status: document.querySelector('#status')?.textContent || '',
            open: Boolean(document.querySelector('.books-shell')?.classList.contains('book-open'))
        }));
        const storedWhileArmed = await countBookRecords(page, deletedId);
        await page.click('#deleteBookBtn');
        await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Deleted saved book from this device');
        const storedAfter = await countBookRecords(page, deletedId);
        const shelfAfter = await page.evaluate(() => ({
            rowCount: document.querySelectorAll('.saved-book-item').length,
            open: Boolean(document.querySelector('.books-shell')?.classList.contains('book-open'))
        }));
        report.check(`books delete a book on confirming second press with all 7 stores (before ${JSON.stringify(storedBefore)}, after ${JSON.stringify(storedAfter)})`,
            storedBefore.books === 1 && storedBefore.bookFiles === 1 && storedBefore.sections > 0 && storedBefore.segments > 0
            && armed.text === 'Confirm: delete book' && armed.status.includes('Deleting removes') && armed.open
            && storedWhileArmed.books === 1
            && Object.values(storedAfter).every(count => count === 0)
            && shelfAfter.rowCount === 1 && !shelfAfter.open);
        await page.close();
    }

    // 2. Escaping & entity-safe search highlighting.
    {
        const page = await browser.newPage();
        collectErrors(page, 'books-escaping', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        const escaping = await page.evaluate(() => {
            const hostile = 'Say "hi" onmouseover="window.__booksInjected=1" x=\'';
            const importHost = {
                urlImport: { rootPage: { title: 'Page', url: 'https://example.test/', truncated: false, links: [{ text: hostile, url: 'https://example.test/a' }] } },
                showUrlImportMode() {},
                updateUrlImportSubmitLabel() {}
            };
            BooksController.prototype.renderUrlImportSelection.call(importHost);
            const label = document.querySelector('#urlImportLinks .url-import-link');
            const highlightHost = { escapeRegExp: BooksController.prototype.escapeRegExp };
            return {
                labelAttributes: label ? label.getAttributeNames().join(',') : '',
                linkText: label?.getAttribute('data-link-text') || '',
                shownText: label?.querySelector('.url-import-link-text')?.textContent || '',
                noEntityMatch: BooksController.prototype.highlightText.call(highlightHost, 'Tom & Jerry', 'amp'),
                quoteMatch: BooksController.prototype.highlightText.call(highlightHost, 'say "hi" now', '"hi"')
            };
        });
        report.check('books keep quotes in imported text as text, and search never matches inside an entity',
            escaping.labelAttributes === 'class,data-link-text,title'
            && escaping.linkText.startsWith('say "hi" onmouseover="window.__booksinjected=1"')
            && escaping.shownText.startsWith('Say "hi" onmouseover=')
            && escaping.noEntityMatch === 'Tom &amp; Jerry'
            && escaping.quoteMatch === 'say <mark>&quot;hi&quot;</mark> now');
        await page.close();
    }

    // 3. Sentence-safe splitting, TXT chapter detection, 2-click Rebuild, and legacy Part auto-rebuild.
    {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        collectErrors(page, 'books-sentence-boundaries', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        const hardWrappedSentence = `${'This sentence continues across a visual line wrap without ending\n'.repeat(56)}and finally ends here."`;
        const following = ` Second sentence begins cleanly. ${'More ordinary prose follows. '.repeat(80)}`;
        const sourceText = [
            'CONTENTS',
            'CHAPTER 1. First.',
            'CHAPTER 2. Second.',
            '',
            'This front matter explains the edition. '.repeat(12),
            '',
            'CHAPTER 1. First.',
            hardWrappedSentence + following,
            '',
            'CHAPTER 2. Second.',
            `Short intro. ${'This deliberately long sentence continues without terminal punctuation across another visual line\n'.repeat(60)}and eventually ends.`
        ].join('\n');
        await page.setInputFiles('#fileInput', {
            name: 'hard-wrapped.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from(sourceText)
        });
        await page.waitForFunction(() => {
            return document.querySelectorAll('.saved-book-item').length === 1
                && document.querySelector('#status')?.textContent?.includes('Imported hard-wrapped and added');
        });
        const parsedText = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const segments = await new Promise((resolve, reject) => {
                const tx = db.transaction('segments', 'readonly');
                const req = tx.objectStore('segments').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const sections = await new Promise((resolve, reject) => {
                const tx = db.transaction('sections', 'readonly');
                const req = tx.objectStore('sections').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            segments.sort((a, b) => a.segmentIndex - b.segmentIndex);
            sections.sort((a, b) => a.spineIndex - b.spineIndex);
            return {
                boundaries: segments.map(segment => segment.text),
                sectionTitles: sections.map(section => section.title)
            };
        });
        const boundaries = parsedText.boundaries;
        report.check('books ignore hard-wrapped newlines and split MP3 audio at sentence endings',
            boundaries.length >= 2
            && boundaries.slice(0, 4).every(text => /[.!?]["'”’)]?$/.test(text))
            && !boundaries.some(text => text.endsWith('without ending'))
            && boundaries.every(text => text.length <= 3800));
        const shortSentenceIndex = boundaries.findIndex(text => text.endsWith('Short intro.'));
        report.check('books prefer a short complete sentence over cutting the following long sentence',
            shortSentenceIndex !== -1
            && boundaries[shortSentenceIndex + 1]?.startsWith('This deliberately long sentence'));
        report.check('books infer real TXT chapter headings instead of exposing arbitrary parts',
            parsedText.sectionTitles.includes('CHAPTER 1. First.')
            && parsedText.sectionTitles.includes('CHAPTER 2. Second.')
            && !parsedText.sectionTitles.some(title => /^Part \d+/.test(title)));

        await page.click('.saved-book-item[data-book-id]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.click('#advancedAudioDetails > summary');
        await page.click('#rebuildAudioPlanBtn');
        const armedRebuild = await page.evaluate(() => ({
            button: document.querySelector('#rebuildAudioPlanBtn')?.textContent || '',
            status: document.querySelector('#status')?.textContent || ''
        }));
        await page.click('#rebuildAudioPlanBtn');
        await page.waitForFunction(() => document.querySelector('#status')?.textContent?.includes('sentence-safe boundaries'));
        report.check('books require explicit confirmation before rebuilding the sentence-safe audio plan',
            armedRebuild.button.includes('Confirm')
            && armedRebuild.status.includes('deletes every generated MP3'));

        await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const sections = await new Promise((resolve, reject) => {
                const tx = db.transaction('sections', 'readonly');
                const req = tx.objectStore('sections').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const segments = await new Promise((resolve, reject) => {
                const tx = db.transaction('segments', 'readonly');
                const req = tx.objectStore('segments').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            for (let index = 0; index < sections.length; index++) {
                sections[index].title = `Part ${index + 1}`;
                await new Promise((resolve, reject) => {
                    const tx = db.transaction('sections', 'readwrite');
                    const req = tx.objectStore('sections').put(sections[index]);
                    req.onsuccess = () => resolve(undefined);
                    req.onerror = () => reject(req.error);
                });
            }
            await new Promise((resolve, reject) => {
                const tx = db.transaction('books', 'readwrite');
                const store = tx.objectStore('books');
                const get = store.get(sections[0].bookId);
                get.onsuccess = () => {
                    delete get.result.audioPlanVersion;
                    const laterSegment = segments[Math.min(2, segments.length - 1)];
                    get.result.readingCharOffset = 0;
                    get.result.listeningSegmentId = laterSegment.id;
                    get.result.listeningOffsetSec = laterSegment.estimatedDurationSec / 2;
                    const put = store.put(get.result);
                    put.onsuccess = () => resolve(undefined);
                    put.onerror = () => reject(put.error);
                };
                get.onerror = () => reject(get.error);
            });
            db.close();
        });
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id]');
        await page.waitForFunction(() => document.querySelector('#status')?.textContent?.includes('sentence-safe boundaries'));
        const migratedState = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const book = await new Promise((resolve, reject) => {
                const tx = db.transaction('books', 'readonly');
                const req = tx.objectStore('books').getAll();
                req.onsuccess = () => resolve(req.result[0]);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return {
                labels: Array.from(document.querySelectorAll('#tocList .toc-row-title')).map(el => el.textContent?.trim() || ''),
                readingCharOffset: book.readingCharOffset,
                listeningSegmentId: book.listeningSegmentId,
                listeningOffsetSec: book.listeningOffsetSec
            };
        });
        report.check('books automatically replace legacy Part plans when no generated audio would be lost',
            migratedState.labels.some(label => label.includes('Chapter 1: First.'))
            && !migratedState.labels.some(label => /^Part \d+/.test(label)));
        report.check('books preserve listening separately from reading while rebuilding audio',
            migratedState.readingCharOffset === 0
            && migratedState.listeningSegmentId !== 'seg-0'
            && migratedState.listeningOffsetSec > 0);
        await page.close();
    }

    // 4. Desktop split vs phone tabs, interactive TOC, independent Read/Listen cursors,
    //    one-chapter reader, EPUB single-render fix, whole-book search, fullscreen, gray-text scan.
    {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        collectErrors(page, 'books-toc-reader-layout', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedTocReaderBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.evaluate(installGrayTextScan);
        await page.evaluate(() => {
            window.__tocPlayCalls = [];
            HTMLMediaElement.prototype.play = function () {
                window.__tocPlayCalls.push(this.dataset.segmentId || 'none');
                this.dispatchEvent(new Event('play'));
                return Promise.resolve();
            };
        });

        const shelfGray = await page.evaluate(() => window.__scanGrayText());
        report.check(`bookshelf renders zero gray or dimmed text (${shelfGray.slice(0, 3).join('; ') || 'none'})`, shelfGray.length === 0);

        await page.click('.saved-book-item[data-book-id="book-suite-toc-reader"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');

        const desktopState = await page.evaluate(() => {
            const contentsRect = document.querySelector('#booksViewContents')?.getBoundingClientRect();
            const readRect = document.querySelector('#booksViewRead')?.getBoundingClientRect();
            const readerText = document.querySelector('#readerView')?.textContent || '';
            const morningCount = (readerText.match(/Morning light/g) || []).length;
            return {
                contentsWidth: Math.round(contentsRect?.width || 0),
                readWidth: Math.round(readRect?.width || 0),
                sideBySide: Boolean(contentsRect && readRect && contentsRect.right <= readRect.left + 2),
                tocRows: document.querySelectorAll('#tocList .toc-row').length,
                tocActions: Array.from(document.querySelectorAll('#tocList .toc-row')).map(row =>
                    Array.from(row.querySelectorAll('[data-toc-action="play"], [data-toc-action="generate"]'))
                        .map(btn => btn.textContent?.trim() || '').join('+')),
                renderedChapters: document.querySelectorAll('#readerView .reader-section').length,
                renderedSectionId: document.querySelector('#readerView .reader-section')?.id || '',
                epubHtmlCount: document.querySelectorAll('#readerView .epub-section-html').length,
                duplicateSegmentCount: document.querySelectorAll('#readerView .reader-segment, #readerView .reader-audio-segments').length,
                morningCount,
                chapterPos: document.querySelector('#readerChapterPos')?.textContent?.trim() || '',
                prevDisabled: Boolean(/** @type {HTMLButtonElement | null} */ (document.querySelector('#readerPrevChapterBtn'))?.disabled),
                nextDisabled: Boolean(/** @type {HTMLButtonElement | null} */ (document.querySelector('#readerNextChapterBtn'))?.disabled),
                gray: window.__scanGrayText()
            };
        });
        report.check(`desktop shows TOC split beside one-chapter EPUB reader without duplicate text (gray=${desktopState.gray.length})`,
            desktopState.contentsWidth >= 260 && desktopState.readWidth >= 450 && desktopState.sideBySide
            && desktopState.tocRows === 3
            && desktopState.tocActions.join('|') === 'Play|Generate|Play'
            && desktopState.renderedChapters === 1 && desktopState.renderedSectionId === 'reader-sec-0'
            && desktopState.epubHtmlCount === 1 && desktopState.duplicateSegmentCount === 0
            && desktopState.morningCount === 1
            && desktopState.chapterPos === 'Chapter 1 of 3'
            && desktopState.prevDisabled && !desktopState.nextDisabled
            && desktopState.gray.length === 0);

        // Tap Chapter 2 title -> opens Chapter 2 in Read, updates saved reading bookmark, leaves audio on Chapter 1.
        await page.click('.toc-row[data-section-id="sec-1"] [data-toc-action="read"]');
        // Tap Chapter 3 Play chip -> switches audio to seg-2 WITHOUT moving Reader off Chapter 2.
        await page.click('.toc-row[data-section-id="sec-2"] [data-toc-action="play"]');
        const independentCursors = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const book = await new Promise((resolve, reject) => {
                const req = db.transaction('books', 'readonly').objectStore('books').get('book-suite-toc-reader');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return {
                readerSectionId: document.querySelector('#readerView .reader-section')?.id || '',
                chapterPos: document.querySelector('#readerChapterPos')?.textContent?.trim() || '',
                audioSegmentId: document.querySelector('#audioPlayer')?.dataset.segmentId || '',
                playCalls: window.__tocPlayCalls.slice(),
                savedReadingSectionId: book?.readingSectionId || '',
                savedListeningSegmentId: book?.listeningSegmentId || ''
            };
        });
        report.check('TOC title tap reads chapter while TOC Play chip plays another chapter independently',
            independentCursors.readerSectionId === 'reader-sec-1'
            && independentCursors.chapterPos === 'Chapter 2 of 3'
            && independentCursors.audioSegmentId === 'seg-2'
            && independentCursors.playCalls.includes('seg-2')
            && independentCursors.savedReadingSectionId === 'sec-1'
            && independentCursors.savedListeningSegmentId === 'seg-2');

        // Explicit Playing jump views Chapter 3 without overwriting Latest read (Chapter 2); Latest read returns to Chapter 2.
        await page.click('#goToPlayingSectionBtn');
        const atPlaying = await page.evaluate(() => document.querySelector('#readerView .reader-section')?.id || '');
        await page.click('#goToLatestReadBtn');
        const backAtLatestRead = await page.evaluate(() => document.querySelector('#readerView .reader-section')?.id || '');
        report.check('Playing and Latest read jumps stay independent across chapters',
            atPlaying === 'reader-sec-2' && backAtLatestRead === 'reader-sec-1');

        // Whole-book search lists all matching chapters as chips; clicking chip highlights inside EPUB HTML without overwriting bookmark.
        await page.fill('#readerSearch', 'alpha-beacon');
        const searchState = await page.evaluate(() => ({
            resultsVisible: !document.querySelector('#readerSearchResults')?.hidden,
            summary: document.querySelector('#readerSearchResults .reader-search-summary')?.textContent || '',
            chips: Array.from(document.querySelectorAll('#readerSearchResults [data-search-section-id]')).map(el => ({
                id: el.getAttribute('data-search-section-id'),
                text: el.textContent?.trim()
            }))
        }));
        await page.click('#readerSearchResults [data-search-section-id="sec-2"]');
        const afterSearchJump = await page.evaluate(() => ({
            readerSectionId: document.querySelector('#readerView .reader-section')?.id || '',
            markText: document.querySelector('#readerView .epub-section-html mark')?.textContent || ''
        }));
        await page.click('#readerSearchClearBtn');
        await page.click('#goToLatestReadBtn');
        const bookmarkIntact = await page.evaluate(() => ({
            resultsHidden: Boolean(document.querySelector('#readerSearchResults')?.hidden),
            readerSectionId: document.querySelector('#readerView .reader-section')?.id || ''
        }));
        report.check('whole-book search lists matching chapters, highlights matches, and preserves reading bookmark',
            searchState.resultsVisible && searchState.summary.includes('2 matches in 2 chapters')
            && searchState.chips.length === 2
            && searchState.chips[0].id === 'sec-0' && searchState.chips[1].id === 'sec-2'
            && afterSearchJump.readerSectionId === 'reader-sec-2' && afterSearchJump.markText === 'alpha-beacon'
            && bookmarkIntact.resultsHidden && bookmarkIntact.readerSectionId === 'reader-sec-1');

        // Prev/Next chapter navigation & Fullscreen + Escape.
        await page.click('#readerPrevChapterBtn');
        const afterPrev = await page.evaluate(() => document.querySelector('#readerView .reader-section')?.id || '');
        await page.click('#readerFullscreenBtn');
        const fullscreenOn = await page.evaluate(() => ({
            bodyClass: document.body.classList.contains('reader-fullscreen-mode'),
            buttonText: document.querySelector('#readerFullscreenBtn')?.textContent?.trim() || '',
            contentsHidden: getComputedStyle(document.querySelector('#booksViewContents')).display === 'none',
            readVisible: getComputedStyle(document.querySelector('#booksViewRead')).display !== 'none'
        }));
        await page.keyboard.press('Escape');
        const fullscreenOff = await page.evaluate(() => !document.body.classList.contains('reader-fullscreen-mode'));
        report.check('chapter Prev/Next and Fullscreen mode with Escape exit work cleanly',
            afterPrev === 'reader-sec-0'
            && fullscreenOn.bodyClass && fullscreenOn.buttonText === 'Exit fullscreen'
            && fullscreenOn.contentsHidden && fullscreenOn.readVisible && fullscreenOff);

        // Gray-text scan on Research and Manage views.
        await page.click('#tabResearchBtn');
        const researchGray = await page.evaluate(() => window.__scanGrayText());
        await page.click('#tabManageBtn');
        const manageGray = await page.evaluate(() => window.__scanGrayText());
        report.check(`Research and Manage views render zero gray or dimmed text (research=${researchGray.length}, manage=${manageGray.length})`,
            researchGray.length === 0 && manageGray.length === 0);

        // Phone viewport (412px): single-pane switching between Contents and Read, zero horizontal overflow, zero gray text.
        await page.setViewportSize({ width: 412, height: 915 });
        await page.click('#tabContentsBtn');
        const phoneContents = await page.evaluate(() => ({
            contentsVisible: getComputedStyle(document.querySelector('#booksViewContents')).display !== 'none',
            readHidden: getComputedStyle(document.querySelector('#booksViewRead')).display === 'none',
            scrollWidth: document.documentElement.scrollWidth,
            gray: window.__scanGrayText()
        }));
        await page.click('.toc-row[data-section-id="sec-0"] [data-toc-action="read"]');
        const phoneRead = await page.evaluate(() => ({
            contentsHidden: getComputedStyle(document.querySelector('#booksViewContents')).display === 'none',
            readVisible: getComputedStyle(document.querySelector('#booksViewRead')).display !== 'none',
            tocBtnVisible: getComputedStyle(document.querySelector('#readerShowTocBtn')).display !== 'none',
            scrollWidth: document.documentElement.scrollWidth,
            gray: window.__scanGrayText()
        }));
        await page.click('#readerShowTocBtn');
        const phoneBackToToc = await page.evaluate(() => getComputedStyle(document.querySelector('#booksViewContents')).display !== 'none');
        report.check(`phone 412px switches cleanly between Contents and Read with no overflow or gray text (scroll=${phoneContents.scrollWidth}/${phoneRead.scrollWidth})`,
            phoneContents.contentsVisible && phoneContents.readHidden && phoneContents.scrollWidth <= 412 && phoneContents.gray.length === 0
            && phoneRead.contentsHidden && phoneRead.readVisible && phoneRead.tocBtnVisible && phoneRead.scrollWidth <= 412 && phoneRead.gray.length === 0
            && phoneBackToToc);

        await page.close();
    }

    // 5. Shared player, single-Play-button rule, voice config/samples, AI Research, history, and book switching.
    {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        collectErrors(page, 'books-player', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:openai', 'sk-test-books-suite');
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-test-books-suite');
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGeneratedBook(page);
        await seedSecondGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(() => {
            Object.defineProperty(HTMLMediaElement.prototype, 'duration', { configurable: true, get() { return 360; } });
            window.__bookScrollCalls = [];
            Element.prototype.scrollIntoView = function () {
                window.__bookScrollCalls.push(this.id || this.getAttribute('data-segment-id') || this.className || 'unknown');
            };
            const pausedByMedia = new WeakMap();
            Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
                configurable: true,
                get() { return pausedByMedia.has(this) ? pausedByMedia.get(this) : true; }
            });
            window.__bookPlayCalls = [];
            window.__bookPauseCalls = [];
            HTMLMediaElement.prototype.play = function () {
                pausedByMedia.set(this, false);
                window.__bookPlayCalls.push(this.dataset.segmentId || 'none');
                this.dispatchEvent(new Event('play'));
                return Promise.resolve();
            };
            HTMLMediaElement.prototype.pause = function () {
                pausedByMedia.set(this, true);
                window.__bookPauseCalls.push(this.dataset.segmentId || 'none');
                this.dispatchEvent(new Event('pause'));
            };
        });

        const layout = await page.evaluate(() => ({
            workspaceMeta: document.querySelector('#workspaceMeta')?.textContent || '',
            batchButtons: Array.from(document.querySelectorAll('.toc-batch-actions button')).map(button => button.textContent?.trim() || ''),
            providerOptions: Array.from(document.querySelectorAll('#generatorTtsProvider option')).map(option => option.value),
            voiceOptions: Array.from(document.querySelectorAll('#generatorTtsVoice option')).map(option => option.value),
            modelOptions: Array.from(document.querySelectorAll('#generatorTtsModel option')).map(option => option.value),
            modelLabels: Array.from(document.querySelectorAll('#generatorTtsModel option')).map(option => option.textContent?.trim() || ''),
            pricingLine: document.querySelector('#generatorModelPricingDescription')?.textContent || '',
            accentOptions: Array.from(document.querySelectorAll('#generatorTtsAccent option')).map(option => option.value),
            styleOptions: Array.from(document.querySelectorAll('#generatorTtsStyle option')).map(option => option.value),
            speedSliderCount: document.querySelectorAll('.speed-slider, input[type="range"][id*="TtsSpeed"], input[type="range"][id*="ttsSpeed"]').length,
            speedButtonCount: document.querySelectorAll('[data-tts-speed-step]').length,
            generatorSpeedValue: document.querySelector('#generatorTtsSpeedValue')?.textContent || '',
            hasInstructions: Boolean(document.querySelector('#generatorTtsInstructions')),
            voiceConfigOpen: Boolean(document.querySelector('#voiceConfigDetails')?.open),
            voiceSummary: document.querySelector('#currentVoiceSummary')?.textContent || '',
            voiceMismatchVisible: !document.querySelector('#voiceMismatchBanner')?.hidden,
            conversionCost: document.querySelector('#conversionCostText')?.textContent || '',
            tocRowCount: document.querySelectorAll('#tocList .toc-row').length,
            chunkDotCount: document.querySelectorAll('#advancedPartsList .chunk-dot').length,
            advancedAudioOpen: Boolean(document.querySelector('#advancedAudioDetails')?.open),
            playFromProgressHidden: Boolean(document.querySelector('#playFromProgressBtn')?.hidden),
            listenPlayerVisible: !document.querySelector('#listenPlayer')?.hidden,
            generationBarHidden: Boolean(document.querySelector('#generationLiveBar')?.hidden),
            playerNow: document.querySelector('#playerNow')?.textContent || '',
            aiQuestionButton: document.querySelector('#aiQuestionBtn')?.textContent?.trim() || '',
            aiResearchTitle: document.querySelector('#aiResearchTitle')?.textContent?.trim() || '',
            aiResearchRoute: document.querySelector('#aiResearchRoute')?.textContent?.trim() || '',
            aiQuestionSpeakDefault: Boolean(/** @type {HTMLInputElement | null} */ (document.querySelector('#speakAiAnswersToggle'))?.checked),
            researchPaneHidden: Boolean(document.querySelector('#booksViewResearch')?.hidden),
            answerNavLabels: Array.from(document.querySelectorAll('#aiAnswerNavigation button')).map(button => button.textContent?.trim() || ''),
            sampleButtons: Array.from(document.querySelectorAll('#voiceSampleGrid button')).map(button => button.textContent?.trim() || ''),
            sampleStatus: document.querySelector('#voiceSampleStatus')?.textContent || '',
            controlLabels: Array.from(document.querySelectorAll('.listen-player .mp-controls button'))
                .filter(button => /** @type {HTMLElement} */ (button).offsetParent)
                .map(button => button.textContent?.trim() || button.getAttribute('title') || ''),
            controlHeights: Array.from(document.querySelectorAll('.listen-player .mp-controls button'))
                .filter(button => /** @type {HTMLElement} */ (button).offsetParent)
                .map(button => Math.round(button.getBoundingClientRect().height)),
            readerSearchPlaceholder: document.querySelector('#readerSearch')?.getAttribute('placeholder') || '',
            readerJumpButtons: [
                document.querySelector('#goToLatestReadBtn')?.textContent?.trim(),
                document.querySelector('#goToPlayingSectionBtn')?.textContent?.trim()
            ],
            nativeAudioDisplay: getComputedStyle(document.querySelector('#audioPlayer')).display,
            readerBoxed: getComputedStyle(document.querySelector('.reader-segment')).borderLeftStyle !== 'none'
        }));
        report.check('books redesigned workspace, single Play button rule, voice config, and shared player layout',
            layout.workspaceMeta.includes('Read') && layout.workspaceMeta.includes('Audio')
            && ['+15 min', '+1 hour', 'Whole book'].every(label => layout.batchButtons.includes(label))
            && !layout.batchButtons.includes('+Chunk') && !layout.batchButtons.includes('-Chapter')
            && ['gemini', 'elevenlabs', 'inworld', 'deepgram', 'cartesia', 'kokoro'].every(p => layout.providerOptions.includes(p))
            && ['Kore', 'Charon', 'Aoede', 'Puck', 'Fenrir', 'Leda', 'Zephyr'].every(voice => layout.voiceOptions.includes(voice))
            && layout.modelOptions.includes('gemini-3.8-flash-tts') && layout.hasInstructions
            && layout.modelLabels.some(label => label.includes('$0.81/hr'))
            && layout.pricingLine.includes('~$0.81/hr')
            && ['default', 'american', 'british', 'scottish', 'irish', 'australian', 'indian', 'new-york', 'southern-us']
                .every(accent => layout.accentOptions.includes(accent))
            && ['audiobook', 'neutral', 'dramatic', 'warm', 'documentary', 'bedtime', 'whisper']
                .every(style => layout.styleOptions.includes(style))
            && layout.speedSliderCount === 0 && layout.speedButtonCount === 2 && layout.generatorSpeedValue === '1x'
            && !layout.voiceConfigOpen && layout.voiceSummary.includes('Gemini 3.8 Flash TTS') && layout.voiceSummary.includes('Kore')
            && layout.voiceMismatchVisible
            && layout.conversionCost.includes('$') && layout.tocRowCount === 1 && layout.chunkDotCount === 2
            && !layout.advancedAudioOpen
            && layout.playFromProgressHidden && layout.listenPlayerVisible && layout.generationBarHidden
            && ['Kore', 'Charon', 'Aoede', 'Puck', 'Fenrir', 'Leda', 'Orus', 'Zephyr', 'Sulafat']
                .every(voice => layout.sampleButtons.includes(voice))
            && layout.sampleStatus.includes('short sample')
            && ['Previous part', 'Play', 'Next part', '-30', '+30', 'Half back', 'Half fwd']
                .every(label => layout.controlLabels.some(text => text.startsWith(label)))
            && !layout.controlLabels.includes('+5')
            && layout.controlHeights.length > 0 && Math.min(...layout.controlHeights) >= 58
            && layout.readerSearchPlaceholder.includes('Search whole book')
            && layout.readerJumpButtons[0] === 'Latest read'
            && layout.readerJumpButtons[1] === 'Playing'
            && layout.playerNow.includes('Voice:') && layout.nativeAudioDisplay === 'none'
            && layout.readerBoxed === false
            && layout.aiQuestionButton === 'Ask AI'
            && layout.aiResearchTitle === 'AI Research'
            && layout.aiResearchRoute.includes('OpenAI Responses API')
            && layout.aiResearchRoute.includes('GPT-5.6 Sol')
            && layout.aiResearchRoute.includes('reasoning high')
            && layout.aiQuestionSpeakDefault === false
            && ['Page −', 'Para −', 'Sent −', 'Play', 'Sent +', 'Para +', 'Page +']
                .every((label, index) => layout.answerNavLabels[index] === label)
            && layout.researchPaneHidden);

        await page.evaluate((wavB64) => {
            window.__bookSpeechPayloads = [];
            window.__bookQuestionPayloads = [];
            window.__bookSpokenAnswers = [];
            window.__bookQuestionRelease = null;
            window.__bookAnswerSpeechRelease = null;
            VoiceOutput.speak = (text, options = {}) => new Promise(resolve => {
                window.__bookSpokenAnswers.push(text);
                options.onBoundary?.({ charIndex: text.indexOf('Independent') });
                window.__bookAnswerSpeechRelease = resolve;
            });
            VoiceOutput.stop = () => {
                window.__bookAnswerSpeechRelease?.();
                window.__bookAnswerSpeechRelease = null;
            };
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    window.__bookSpeechPayloads.push(JSON.parse(String(init?.body || '{}')));
                    return new Response(JSON.stringify({
                        steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }]
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                if (url === 'https://api.openai.com/v1/responses') {
                    window.__bookQuestionPayloads.push(JSON.parse(String(init?.body || '{}')));
                    await new Promise(resolve => { window.__bookQuestionRelease = resolve; });
                    const answer = 'The passage tests the Books research flow.\n\nIndependent research confirms the second point [1].';
                    const citationStart = answer.indexOf('[1]');
                    return new Response(JSON.stringify({
                        output_text: answer,
                        output: [{
                            type: 'web_search_call',
                            action: {
                                sources: [{ type: 'url', url: 'https://example.com/source' }]
                            },
                            results: [{
                                type: 'image_result',
                                image_url: 'https://127.0.0.1/private.jpg',
                                thumbnail_url: 'https://127.0.0.1/private-thumb.jpg',
                                source_website_url: 'https://127.0.0.1/private',
                                caption: 'Private network image'
                            }, {
                                type: 'image_result',
                                image_url: 'https://example.com/research-image.jpg',
                                thumbnail_url: 'https://example.com/research-thumb.jpg',
                                source_website_url: 'https://example.com/source',
                                caption: 'Research image'
                            }]
                        }, {
                            type: 'message',
                            content: [{
                                type: 'output_text',
                                text: answer,
                                annotations: [{
                                    type: 'url_citation',
                                    start_index: citationStart,
                                    end_index: citationStart + 3,
                                    url: 'https://example.com/source',
                                    title: 'Source One'
                                }]
                            }]
                        }]
                    }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' }
                    });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);

        await page.click('#voiceConfigDetails > summary');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceConfigDetails')?.open));
        await page.selectOption('#generatorTtsAccent', 'british');
        await page.selectOption('#generatorTtsStyle', 'dramatic');
        await page.click('#generatorTtsSpeedValue + [data-tts-speed-step="0.1"]');
        await page.click('[data-voice-sample="Charon"]');
        await page.waitForFunction(() => window.__bookSpeechPayloads?.length === 1
            && (document.querySelector('#voiceSampleStatus')?.textContent || '').includes('Playing Charon'));
        const sampleCheck = await page.evaluate(() => ({
            payload: window.__bookSpeechPayloads[0],
            selectedVoice: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsVoice'))?.value || '',
            savedVoice: JSON.parse(localStorage.getItem('voice-wei:ebook-settings') || '{}').data?.voice || '',
            status: document.querySelector('#voiceSampleStatus')?.textContent || ''
        }));
        const sampleContent = sampleCheck.payload?.input?.[0]?.content?.[0] || {};
        const sampleStyle = sampleContent?.annotations?.[0]?.style || '';
        report.check('books voice sample uses selected speech settings, selects clicked voice, and encodes WAV to MP3',
            sampleCheck.payload?.model === 'gemini-3.8-flash-tts'
            && sampleCheck.payload?.generation_config?.speech_config?.[0]?.voice === 'Charon'
            && sampleCheck.selectedVoice === 'Charon'
            && sampleCheck.savedVoice === 'Charon'
            && String(sampleContent.text || '').includes('Torrenthia')
            && sampleStyle.includes('British RP English accent')
            && sampleStyle.includes('dramatic suspense')
            && sampleStyle.includes('1.1x pace')
            && sampleCheck.status.includes('Charon'));

        // Start playback via shared MediaPlayer Play button, then click Ask AI.
        await page.click('.listen-player .mp-play');
        await page.waitForFunction(() => (window.__bookPlayCalls || []).includes('seg-0'));
        await page.click('#aiQuestionBtn');
        const questionFocused = await page.evaluate(() => ({
            focused: document.activeElement?.id === 'aiQuestionInput',
            researchVisible: !document.querySelector('#booksViewResearch')?.hidden
        }));
        report.check('books Ask AI switches to Research view and focuses the question box',
            questionFocused.focused && questionFocused.researchVisible);

        await page.fill('#aiQuestionInput', 'What does this passage mean?');
        await page.click('#askAiQuestionBtn');
        await page.waitForFunction(() => (window.__bookQuestionPayloads || []).length === 1);
        await page.waitForFunction(() => document.querySelector('#aiQuestionElapsed')?.textContent === '1s');
        const inFlight = await page.evaluate(() => ({
            elapsed: document.querySelector('#aiQuestionElapsed')?.textContent || '',
            status: document.querySelector('#aiQuestionStatus')?.textContent || '',
            requestPreview: document.querySelector('#aiQuestionRequestPreview')?.textContent || '',
            context: document.querySelector('#aiQuestionContextText')?.textContent || ''
        }));
        // Toggle live speech via the visible .display-toggle label while request is in flight.
        await page.click('label:has(#speakAiAnswersToggle)');
        await page.evaluate(() => window.__bookQuestionRelease?.());
        await page.waitForFunction(() => document.querySelector('#aiQuestionAnswerText')?.textContent?.includes('Books research flow'));
        await page.waitForFunction(() => window.__bookSpokenAnswers?.length === 1);
        const aiQuestion = await page.evaluate(async () => {
            const payload = window.__bookQuestionPayloads[0] || {};
            const questionIndex = String(payload.input || '').indexOf('Reader question: What does this passage mean?');
            const chunkIndex = String(payload.input || '').indexOf('Full text of the current audio context:\nSegment 0');
            const saved = JSON.parse(localStorage.getItem('voice-wei:ebook-settings') || '{}');
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const researchRecords = await new Promise((resolve, reject) => {
                const tx = db.transaction('research', 'readonly');
                const req = tx.objectStore('research').index('bookId').getAll('book-suite-generated');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            const research = researchRecords[0] || {};
            return {
                researchVisible: !document.querySelector('#booksViewResearch')?.hidden,
                context: document.querySelector('#aiQuestionContextText')?.textContent || '',
                question: /** @type {HTMLTextAreaElement | null} */ (document.querySelector('#aiQuestionInput'))?.value || '',
                answer: document.querySelector('#aiQuestionAnswerText')?.textContent || '',
                model: payload.model,
                reasoning: payload.reasoning?.effort,
                toolChoice: payload.tool_choice,
                searchContext: payload.tools?.[0]?.search_context_size,
                contentTypes: payload.tools?.[0]?.search_content_types || [],
                imageCount: payload.tools?.[0]?.image_settings?.max_results,
                maxOutputTokens: payload.max_output_tokens,
                instructions: payload.instructions || '',
                questionBeforeChunk: questionIndex >= 0 && chunkIndex > questionIndex,
                spokenAnswers: window.__bookSpokenAnswers,
                pauseCalls: window.__bookPauseCalls,
                persistedSpeak: saved.data?.speakAiAnswers,
                sourcesVisible: !document.querySelector('#aiQuestionSources')?.hidden,
                imagesVisible: !document.querySelector('#aiQuestionImages')?.hidden,
                sourceHref: document.querySelector('#aiQuestionSources a')?.getAttribute('href') || '',
                citationHref: document.querySelector('#aiQuestionAnswerText a')?.getAttribute('href') || '',
                imageHref: document.querySelector('#aiQuestionImages .ai-question-image')?.getAttribute('href') || '',
                imageSrc: document.querySelector('#aiQuestionImages img')?.getAttribute('src') || '',
                renderedImageCount: document.querySelectorAll('#aiQuestionImages .ai-question-image').length,
                highlightedAnswer: document.querySelector('.ai-answer-sentence.current')?.textContent || '',
                playButton: document.querySelector('#repeatAiAnswerBtn')?.textContent || '',
                finalStatus: document.querySelector('#aiQuestionStatus')?.textContent || '',
                researchCount: document.querySelector('#aiResearchHistoryCount')?.textContent || '',
                tabBadge: document.querySelector('#tabResearchBtn')?.textContent?.trim() || '',
                savedQuestion: research.question,
                savedAnswer: research.answer,
                savedBookText: research.bookText,
                savedSourceUrl: research.sources?.[0]?.url,
                savedImageUrl: research.images?.[0]?.imageUrl,
                savedModelLabel: research.modelLabel
            };
        });
        const booksOrwellSixRules = [
            'i. Never use a metaphor, simile or other figure of speech which you are used to seeing in print.',
            'ii. Never use a long word where a short one will do.',
            'iii. If it is possible to cut a word out, always cut it out.',
            'iv. Never use the passive where you can use the active.',
            'v. Never use a foreign phrase, a scientific word or a jargon word if you can think of an everyday English equivalent.',
            'vi. Break any of these rules sooner than say anything outright barbarous.'
        ].join('\n');
        report.check('books AI Research instructions require plain spoken-ready prose under Orwell\'s six rules',
            aiQuestion.instructions.includes('shown on screen and read aloud exactly as written')
            && aiQuestion.instructions.includes('ordinary, literal English')
            && aiQuestion.instructions.includes('Do not use markdown, headings, bullet characters')
            && aiQuestion.instructions.includes('Never put a raw URL in the answer text')
            && aiQuestion.instructions.includes('Do not repeat the reader\'s question, the book title, the author, or the chapter name')
            && aiQuestion.instructions.includes('let the citation carry the attribution')
            && aiQuestion.instructions.includes('Write the answer under George Orwell\'s six rules, reproduced here verbatim:')
            && aiQuestion.instructions.includes(booksOrwellSixRules));
        report.check('books AI Research discloses prompt, times request, searches web/images, and honors live speech toggle',
            aiQuestion.researchVisible
            && aiQuestion.context === 'Segment 0'
            && aiQuestion.question === 'What does this passage mean?'
            && aiQuestion.answer.includes('Books research flow')
            && aiQuestion.model === 'gpt-5.6'
            && aiQuestion.reasoning === 'high'
            && aiQuestion.toolChoice === 'required'
            && aiQuestion.searchContext === 'high'
            && aiQuestion.contentTypes.includes('text')
            && aiQuestion.contentTypes.includes('image')
            && aiQuestion.imageCount === 6
            && aiQuestion.maxOutputTokens === 12000
            && aiQuestion.instructions.includes('deeply research every question')
            && aiQuestion.instructions.includes('Do not treat it as canonically true')
            && aiQuestion.instructions.includes('You work for the listener')
            && aiQuestion.questionBeforeChunk
            && aiQuestion.spokenAnswers.includes(aiQuestion.answer)
            && aiQuestion.pauseCalls.includes('seg-0')
            && aiQuestion.persistedSpeak === true
            && aiQuestion.sourcesVisible && aiQuestion.imagesVisible
            && aiQuestion.sourceHref === 'https://example.com/source'
            && aiQuestion.citationHref === 'https://example.com/source'
            && aiQuestion.imageHref === 'https://example.com/source'
            && aiQuestion.imageSrc === 'https://example.com/research-thumb.jpg'
            && aiQuestion.renderedImageCount === 1
            && aiQuestion.highlightedAnswer.includes('Independent research')
            && aiQuestion.playButton === 'Stop'
            && aiQuestion.finalStatus.includes('OpenAI Responses API')
            && aiQuestion.finalStatus.includes('GPT-5.6 Sol')
            && aiQuestion.finalStatus.includes('saved')
            && aiQuestion.researchCount === '1'
            && aiQuestion.tabBadge === 'Research (1)'
            && aiQuestion.savedQuestion === aiQuestion.question
            && aiQuestion.savedAnswer === aiQuestion.answer
            && aiQuestion.savedBookText === 'Segment 0'
            && aiQuestion.savedSourceUrl === 'https://example.com/source'
            && aiQuestion.savedImageUrl === 'https://example.com/research-image.jpg'
            && aiQuestion.savedModelLabel.includes('GPT-5.6 Sol')
            && inFlight.elapsed === '1s'
            && inFlight.status.includes('Sending to OpenAI Responses API')
            && inFlight.status.includes('GPT-5.6 Sol')
            && inFlight.requestPreview.includes('POST https://api.openai.com/v1/responses')
            && inFlight.requestPreview.includes('deeply research every question')
            && inFlight.requestPreview.includes('[Full current book context shown separately below')
            && !inFlight.requestPreview.includes('Segment 0')
            && inFlight.context === 'Segment 0');

        await page.click('#repeatAiAnswerBtn');
        await page.waitForFunction(() => document.querySelector('#repeatAiAnswerBtn')?.textContent === 'Play');
        await page.click('[data-ai-answer-nav="sentence-back"]');
        const firstSentence = await page.evaluate(() => document.querySelector('.ai-answer-sentence.current')?.textContent || '');
        await page.click('[data-ai-answer-nav="paragraph-forward"]');
        const nextParagraph = await page.evaluate(() => document.querySelector('.ai-answer-sentence.current')?.textContent || '');
        await page.click('[data-ai-answer-nav="paragraph-back"]');
        await page.click('[data-ai-answer-nav="sentence-forward"]');
        const nextSentence = await page.evaluate(() => document.querySelector('.ai-answer-sentence.current')?.textContent || '');
        await page.click('#repeatAiAnswerBtn');
        await page.waitForFunction(() => window.__bookSpokenAnswers?.length === 2);
        const resumedSpeech = await page.evaluate(() => window.__bookSpokenAnswers[1]);
        await page.click('#repeatAiAnswerBtn');
        report.check('books answer buttons navigate sentences/paragraphs and resume local speech there',
            firstSentence.includes('passage tests')
            && nextParagraph.includes('Independent research')
            && nextSentence.includes('Independent research')
            && resumedSpeech.trimStart().startsWith('Independent research'));

        await page.click('#tabReadBtn');
        await page.evaluate(() => {
            const audio = /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer'));
            audio.currentTime = 60;
            audio.dispatchEvent(new Event('timeupdate'));
        });
        const readAlong = await page.evaluate(() => getComputedStyle(document.querySelector('.reader-segment.current')).getPropertyValue('--read-progress').trim());
        await page.click('.listen-player .mp-half-forward');
        const qForward = await page.evaluate(() => /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer')).currentTime);
        await page.evaluate(() => { /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer')).currentTime = 60; });
        await page.click('.listen-player .mp-half-back');
        const qBack = await page.evaluate(() => /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer')).currentTime);
        await page.click('.listen-player .mp-skip[title="Forward 30 seconds"]');
        const plus30 = await page.evaluate(() => /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer')).currentTime);
        await page.click('.listen-player .mp-item[title^="Next part"]');
        await page.waitForFunction(() => document.querySelector('#audioPlayer')?.dataset.segmentId === 'seg-1');
        await page.click('#tabManageBtn');
        await page.waitForSelector('#booksViewManage:not([hidden])');
        const player = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const entries = await new Promise((resolve, reject) => {
                const tx = db.transaction('history', 'readonly');
                const req = tx.objectStore('history').index('bookId').getAll('book-suite-generated');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return {
                segmentId: document.querySelector('#audioPlayer')?.dataset.segmentId,
                playCalls: window.__bookPlayCalls,
                actions: entries.map(entry => entry.action),
                historyItemCount: document.querySelectorAll('#historyList .history-item').length
            };
        });
        report.check(`books media player jumps/history (qf=${qForward}, qb=${qBack}, +30=${plus30})`,
            Math.abs(qForward - 300) <= 0.5 && Math.abs(qBack - 30) <= 0.5
            && Math.abs(plus30 - 60) <= 0.5 && player.segmentId === 'seg-1'
            && readAlong !== '' && readAlong !== '0%'
            && player.playCalls.includes('seg-1') && player.historyItemCount >= 5
            && ['ai-question', 'quadratic-forward', 'quadratic-back', 'forward-30', 'next-segment']
                .every(action => player.actions.includes(action)));

        await page.evaluate(() => {
            Object.defineProperty(HTMLMediaElement.prototype, 'duration', { configurable: true, get() { return 417; } });
            document.querySelector('#audioPlayer')?.dispatchEvent(new Event('loadedmetadata'));
        });
        await page.waitForFunction(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const segment = await new Promise((resolve, reject) => {
                const tx = db.transaction('segments', 'readonly');
                const req = tx.objectStore('segments').get('book-suite-generated:seg-1');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return segment?.durationSec === 417;
        });
        const actualDuration = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const book = await new Promise((resolve, reject) => {
                const tx = db.transaction('books', 'readonly');
                const req = tx.objectStore('books').get('book-suite-generated');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return book.generatedDurationSec;
        });
        report.check('books persist decoded MP3 duration for generated accounting', actualDuration === 777);

        await page.click('#tabReadBtn');
        const automaticScrollCalls = await page.evaluate(() => window.__bookScrollCalls.slice());
        await page.click('#goToPlayingSectionBtn');
        await page.click('#goToLatestReadBtn');
        const explicitScrollCalls = await page.evaluate(() => window.__bookScrollCalls.slice());
        report.check('books never auto-scroll the window and expose explicit reader jumps',
            automaticScrollCalls.length === 0
            && explicitScrollCalls.length === 2
            && explicitScrollCalls[0] === 'seg-1'
            && explicitScrollCalls[1] === 'reader-sec-0');

        await page.click('#backToLibraryBtn');
        await page.waitForFunction(() => !document.querySelector('.books-shell')?.classList.contains('book-open'));
        await page.click('.saved-book-item[data-book-id="book-suite-generated-two"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        const clearedBeforeSecondPlay = await page.evaluate(() => {
            const audio = /** @type {HTMLAudioElement | null} */ (document.querySelector('#audioPlayer'));
            return Boolean(audio?.paused) && !['seg-0', 'seg-1'].includes(audio?.dataset.segmentId || '');
        });
        await page.click('.listen-player .mp-play');
        await page.waitForFunction(() => (window.__bookPlayCalls || []).includes('seg-b0'));
        const switchedBook = await page.evaluate(() => ({
            segmentId: document.querySelector('#audioPlayer')?.dataset.segmentId,
            playCalls: window.__bookPlayCalls
        }));
        report.check('books clear stale MP3 when switching books',
            clearedBeforeSecondPlay && switchedBook.segmentId === 'seg-b0'
            && switchedBook.playCalls.includes('seg-b0'));

        await page.click('#advancedAudioDetails > summary');
        await page.click('#advancedPartsList .chunk-dot[data-segment-id="seg-b0"]');
        await page.waitForFunction(() => (window.__bookPlayCalls || []).filter(id => id === 'seg-b0').length >= 2);
        const chunkClickPlay = await page.evaluate(() => ({
            segmentId: document.querySelector('#audioPlayer')?.dataset.segmentId,
            playCalls: window.__bookPlayCalls
        }));
        report.check('books Advanced audio part click plays immediately',
            chunkClickPlay.segmentId === 'seg-b0'
            && chunkClickPlay.playCalls.filter(id => id === 'seg-b0').length >= 2);

        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.click('#tabResearchBtn');
        await page.click('.ai-research-history-item');
        const researchAfterReload = await page.evaluate(() => ({
            count: document.querySelector('#aiResearchHistoryCount')?.textContent || '',
            question: /** @type {HTMLTextAreaElement | null} */ (document.querySelector('#aiQuestionInput'))?.value || '',
            answer: document.querySelector('#aiQuestionAnswerText')?.textContent || ''
        }));
        report.check('books saved AI research survives reload with complete output',
            researchAfterReload.count === '1'
            && researchAfterReload.question === 'What does this passage mean?'
            && researchAfterReload.answer.includes('Books research flow'));
        await page.close();
    }

    // 6. Repeated +15 min enqueues consecutive audio without duplicating already-queued parts.
    {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        collectErrors(page, 'books-duration-enqueue', report.errors);
        await page.addInitScript(() => localStorage.setItem('voice-wei:api-key:gemini', 'AIza-test-books-suite'));
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGapBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-gap"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate((wavB64) => {
            window.__bookSpeechPayloads = [];
            window.__speechReleases = [];
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    window.__bookSpeechPayloads.push(JSON.parse(String(init?.body || '{}')));
                    await new Promise(resolve => window.__speechReleases.push(resolve));
                    return new Response(JSON.stringify({
                        steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }]
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);
        await page.click('#generateNext15Btn');
        await page.waitForFunction(() => (window.__bookSpeechPayloads || []).length === 1);
        await page.click('#generateNext15Btn');
        const queuedStatus = await page.evaluate(() => document.querySelector('#status')?.textContent || '');
        await page.evaluate(async () => {
            const deadline = Date.now() + 10000;
            while (document.querySelectorAll('#advancedPartsList .chunk-dot.done').length < 6) {
                if (Date.now() > deadline) throw new Error('timed out draining speech queue');
                for (const release of window.__speechReleases.splice(0)) release();
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        });
        const enqueue = await page.evaluate(() => ({
            inputs: (window.__bookSpeechPayloads || []).map(payload => payload.input?.[0]?.content?.[0]?.text || ''),
            doneDots: document.querySelectorAll('#advancedPartsList .chunk-dot.done').length
        }));
        report.check('books second +15 min enqueues the next fifteen after current queue',
            queuedStatus.includes('Queued')
            && enqueue.inputs.slice(0, 3).join('|') === 'DURATION_CHUNK_0|DURATION_CHUNK_1|DURATION_CHUNK_2'
            && enqueue.inputs.slice(3, 6).join('|') === 'DURATION_CHUNK_3|DURATION_CHUNK_4|DURATION_CHUNK_5'
            && enqueue.doneDots === 6);
        await page.close();
    }

    // 7. Front-matter inference and independent Playing vs Latest read jumps.
    {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        collectErrors(page, 'books-front-matter', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedFrontMatterBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-front-matter"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(() => {
            window.__readerJumpCalls = [];
            Element.prototype.scrollIntoView = function () {
                window.__readerJumpCalls.push(this.id || this.getAttribute('data-segment-id') || 'unknown');
            };
        });
        await page.click('#goToPlayingSectionBtn');
        const playingSection = await page.evaluate(() => document.querySelector('#readerView .reader-section')?.id || '');
        await page.click('#goToLatestReadBtn');
        const latestReadSection = await page.evaluate(() => document.querySelector('#readerView .reader-section')?.id || '');
        const separateReaderJumps = await page.evaluate(() => window.__readerJumpCalls.slice());
        const labels = await page.evaluate(() => Array.from(document.querySelectorAll('#tocList .toc-row-title')).map(el => el.textContent?.trim() || ''));
        report.check('books infer front matter before numeric chapter run',
            labels[0] === 'Front matter 1'
            && labels[1] === 'Front matter 2: Contents'
            && labels[2] === 'Chapter 1'
            && labels[3] === 'Chapter 2'
            && labels[4] === 'Chapter 3'
            && labels[5] === "Author's Note");
        report.check('books keep latest-read and playing audio section as separate reader jumps',
            playingSection === 'reader-sec-3'
            && latestReadSection === 'reader-sec-0'
            && separateReaderJumps[0] === 'seg-3'
            && separateReaderJumps[1] === 'reader-sec-0');
        await page.close();
    }

    // 8. Books link (ebook.html?url=...) auto-save, open, narrate, resume, >3h guard, error handling.
    {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        /** @type {string[]} */
        const pageErrors = [];
        collectErrors(page, 'books-link', pageErrors);
        const storyUrl = 'https://example.test/stories/linked-story';
        const longUrl = 'https://example.test/stories/long-page';
        const unreachableUrl = 'https://example.test/stories/unreachable';
        const storyText = `LINKED_STORY_OPENING begins here. ${'The story goes on for a while. '.repeat(200)}LINKED_STORY_ENDING is here.`;
        /** @type {Record<string, { status: number, body: object }>} */
        const proxyAnswers = {
            [storyUrl]: { status: 200, body: { url: storyUrl, requestedUrl: storyUrl, title: 'A Linked Story', text: storyText, links: [{ text: 'Another story', url: 'https://example.test/stories/another' }], truncated: false } },
            [longUrl]: { status: 200, body: { url: longUrl, requestedUrl: longUrl, title: 'A Long Page', text: `LONG_PAGE_OPENING. ${'word '.repeat(30000)}`, links: [], truncated: false } },
            [unreachableUrl]: { status: 502, body: { error: 'Failed to connect to example.test port 443' } }
        };
        /** @type {string[]} */
        const readUrls = [];
        await page.route('**/proxy.php?*', route => {
            const readUrl = new URL(route.request().url()).searchParams.get('readUrl');
            if (readUrl === null) return route.continue();
            readUrls.push(readUrl);
            const answer = proxyAnswers[readUrl] || { status: 404, body: { error: `no stub for ${readUrl}` } };
            return route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
        });
        await page.addInitScript((wavB64) => {
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-test-books-suite');
            window.__bookSpeechInputs = [];
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    const body = JSON.parse(String(init?.body || '{}'));
                    window.__bookSpeechInputs.push(body.input?.[0]?.content?.[0]?.text || '');
                    return new Response(JSON.stringify({
                        steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }]
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);
        const bookLink = url => `${BASE_URL}/ebook.html?url=${encodeURIComponent(url)}`;
        const statusText = () => page.evaluate(() => document.querySelector('#status')?.textContent || '');
        const waitForStatus = prefix => page.waitForFunction(
            expected => (document.querySelector('#status')?.textContent || '').startsWith(expected), prefix);
        const waitForNarrationDone = () => page.waitForFunction(() => {
            const dots = document.querySelectorAll('#advancedPartsList .chunk-dot');
            return dots.length > 0 && document.querySelectorAll('#advancedPartsList .chunk-dot.done').length === dots.length;
        });
        const speechInputs = () => page.evaluate(() => window.__bookSpeechInputs.slice());

        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);

        await page.goto(bookLink(storyUrl), { waitUntil: 'load' });
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await waitForNarrationDone();
        const linkedSearch = await page.evaluate(() => location.search);
        const linkedSpeech = await speechInputs();
        const linkedBooks = await readSavedBooks(page);
        const story = linkedBooks.find(book => book.sourceUrl === storyUrl);
        report.check(`a Books link saves the page as a one-chapter book, opens it and narrates every part (reads ${readUrls.length}, parts ${story?.segmentCount}, narrated ${linkedSpeech.length})`,
            readUrls.length === 1 && readUrls[0] === storyUrl
            && linkedSearch === ''
            && linkedBooks.length === 1
            && story?.format === 'web'
            && story.narrateWhenOpen === true
            && story.sectionTexts.length === 1
            && story.sectionTexts[0].startsWith('A Linked Story\n\nLINKED_STORY_OPENING')
            && story.sectionTexts[0].endsWith('LINKED_STORY_ENDING is here.')
            && story.segmentCount >= 2
            && story.segmentsWithAudio === story.segmentCount
            && linkedSpeech.length === story.segmentCount
            && linkedSpeech[0].includes('LINKED_STORY_OPENING')
            && linkedSpeech[linkedSpeech.length - 1].includes('LINKED_STORY_ENDING'));

        await page.goto(bookLink(storyUrl), { waitUntil: 'load' });
        await waitForStatus('Opened ');
        const reopenStatus = await statusText();
        const reopenSpeech = await speechInputs();
        report.check('opening the same Books link again opens the saved book without reading the page or narrating it again',
            readUrls.length === 1
            && reopenStatus === 'Opened A Linked Story'
            && reopenSpeech.length === 0
            && (await readSavedBooks(page)).length === 1);

        await dropLastPartAudio(page, story?.id);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await page.click(`.saved-book-item[data-book-id="${story?.id}"]`);
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await waitForNarrationDone();
        const resumedSpeech = await speechInputs();
        report.check('a book added by a Books link narrates the parts an interrupted narration left out when it is opened from the shelf',
            resumedSpeech.length === 1 && resumedSpeech[0].includes('LINKED_STORY_ENDING'));

        await page.click('#tabManageBtn');
        await page.click('#deleteAllAudioBtn');
        await waitForStatus('Deleted generated MP3s');
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await page.click(`.saved-book-item[data-book-id="${story?.id}"]`);
        await waitForStatus('Opened ');
        const afterDeleteStatus = await statusText();
        const afterDelete = (await readSavedBooks(page)).find(book => book.id === story?.id);
        report.check('deleting a linked book\'s audio stops it narrating when opened',
            afterDeleteStatus === 'Opened A Linked Story'
            && (await speechInputs()).length === 0
            && afterDelete?.narrateWhenOpen === false
            && afterDelete.segmentsWithAudio === 0);

        await page.goto(bookLink(longUrl), { waitUntil: 'load' });
        await waitForStatus('A Long Page plays about');
        const longStatus = await statusText();
        const longBook = (await readSavedBooks(page)).find(book => book.sourceUrl === longUrl);
        report.check(`a Books link saves and opens a page over three hours but leaves narrating it to Whole book (${longStatus})`,
            longStatus.includes('press Whole book')
            && longBook?.narrateWhenOpen === false
            && (await speechInputs()).length === 0);

        await page.goto(bookLink(unreachableUrl), { waitUntil: 'load' });
        await waitForStatus('Could not read');
        const failure = await page.evaluate(() => ({
            status: document.querySelector('#status')?.textContent || '',
            input: /** @type {HTMLInputElement} */ (document.querySelector('#urlInput')).value,
            search: location.search
        }));
        report.check(`a Books link to a page that cannot be read says why and leaves its address ready to retry (${failure.status})`,
            failure.status.includes('Failed to connect to example.test')
            && failure.input === unreachableUrl
            && failure.search === ''
            && !(await readSavedBooks(page)).some(book => book.sourceUrl === unreachableUrl));

        const readsBeforeInvalid = readUrls.length;
        await page.goto(`${BASE_URL}/ebook.html?url=not%20a%20page`, { waitUntil: 'load' });
        await waitForStatus('Books link needs');
        report.check('a Books link without a full http(s) page address reads nothing',
            readUrls.length === readsBeforeInvalid
            && await page.evaluate(() => location.search) === '');

        report.errors.push(...pageErrors.filter(error => !error.includes('status of 502')));
        await page.close();
    }

    // 9. Mobile Chrome (412px) end-to-end: web metabook import, math token-chunking,
    //    dismissible key modal, auto-resume generation, and OpenAI /v1/models CORS error diagnosis.
    {
        const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
        collectErrors(page, 'books-mobile-and-errors', report.errors);
        const rootUrl = 'https://example.test/blog/long-post';
        const mathUrl = 'https://example.test/papers/math-paper';
        const extraUrl = 'https://example.test/papers/extra-note';
        const longTitle = 'A Very Long Blog Archive Title » Extended Multi-Word Technical Edition With Many Words';
        // Dense math/Unicode + PDF control bytes (\u0012): exceeds 2000 tokens if left in one 3800-char chunk.
        const denseMath = Array.from({ length: 75 }, (_, i) =>
            `Lemma ${i + 1}: ∀x ∈ ℝ, Φ(x_${i}, η) ≥ (1 / (q + 1)) · ∑_{k=1}^{m} α_k · \u0012 TV(M_k, U_k) ≠ 0.`
        ).join(' ');
        const proxyPages = {
            [rootUrl]: {
                url: rootUrl,
                requestedUrl: rootUrl,
                title: longTitle,
                text: `Opening paragraph of the blog post. ${'Another clear sentence follows here. '.repeat(140)}Final sentence of chapter one.`,
                links: [
                    { text: 'Dense math paper with a very long descriptive chapter title that should wrap on mobile', url: mathUrl },
                    { text: 'Optional companion note', url: extraUrl }
                ],
                truncated: false
            },
            [mathUrl]: {
                url: mathUrl,
                requestedUrl: mathUrl,
                title: 'Dense Math Paper',
                text: denseMath,
                links: [],
                truncated: false
            },
            [extraUrl]: {
                url: extraUrl,
                requestedUrl: extraUrl,
                title: 'Companion Note',
                text: 'Short companion note text.',
                links: [],
                truncated: false
            }
        };
        await page.route('**/proxy.php?*', route => {
            const readUrl = new URL(route.request().url()).searchParams.get('readUrl');
            if (readUrl === null) return route.continue();
            const body = proxyPages[readUrl];
            if (!body) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found' }) });
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });

        await page.fill('#urlInput', rootUrl);
        await page.click('#importUrlButton');
        await page.waitForFunction(() => document.querySelectorAll('#urlImportLinks .url-import-link').length === 2);
        const beforeUncheck = await page.evaluate(() => document.querySelector('#urlImportSubmitBtn')?.textContent || '');
        await page.uncheck('#urlImportLink1');
        const afterUncheck = await page.evaluate(() => document.querySelector('#urlImportSubmitBtn')?.textContent || '');
        await page.click('#urlImportSubmitBtn');
        await page.waitForFunction(() => document.querySelector('.books-shell')?.classList.contains('book-open'));

        const mobileCheck = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const segments = await new Promise((resolve, reject) => {
                const req = db.transaction('segments', 'readonly').objectStore('segments').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            const ids = ['.listen-bar', '#playFromProgressBtn', '#tocList', '#generateNext15Btn', '#generateAllBtn'];
            const maxRight = Math.max(...ids.map(sel => Math.round(document.querySelector(sel)?.getBoundingClientRect().right || 0)));
            const mathSegments = segments.filter(segment => segment.sectionId === 'sec-1');
            return {
                status: document.querySelector('#status')?.textContent || '',
                scrollWidth: document.documentElement.scrollWidth,
                maxRight,
                missingKeyBannerVisible: !document.querySelector('#apiKeyMissingBanner')?.hidden,
                generationBarHidden: Boolean(document.querySelector('#generationLiveBar')?.hidden),
                mathSegmentCount: mathSegments.length,
                maxMathTokens: Math.max(...mathSegments.map(segment => BooksParse.estimateSpeechTokens(segment.text))),
                hasControlBytes: segments.some(segment => /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(segment.text))
            };
        });
        report.check(`books web import tracks live link count, opens directly, fits 412px width, and token-chunks math (scroll=${mobileCheck.scrollWidth}, maxRight=${mobileCheck.maxRight}, maxTok=${mobileCheck.maxMathTokens})`,
            beforeUncheck === 'Submit and build (2 links)'
            && afterUncheck === 'Submit and build (1 link)'
            && mobileCheck.status.includes('contents + 1 chapter')
            && mobileCheck.scrollWidth <= 412
            && mobileCheck.maxRight <= 412
            && mobileCheck.missingKeyBannerVisible
            && mobileCheck.generationBarHidden
            && mobileCheck.mathSegmentCount >= 3
            && mobileCheck.maxMathTokens <= 1500
            && !mobileCheck.hasControlBytes);

        await page.click('#tabReadBtn');
        const mobileToolbarPos = await page.evaluate(() => getComputedStyle(document.querySelector('.reader-toolbar')).position);
        await page.click('#tabContentsBtn');
        report.check(`books mobile reader toolbar is non-sticky at 412px (position=${mobileToolbarPos})`,
            mobileToolbarPos === 'static');

        await page.evaluate(() => {
            window.__mobilePlayCalls = [];
            window.__mobileSpeechMode = 'ok';
            window.__mobileSpeechHits = 0;
            window.__mobileSpeechReleases = [];
            HTMLMediaElement.prototype.play = function () {
                window.__mobilePlayCalls.push(this.dataset.segmentId || 'none');
                this.dispatchEvent(new Event('play'));
                return Promise.resolve();
            };
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    window.__mobileSpeechHits++;
                    if (window.__mobileSpeechMode === 'gated') {
                        await new Promise(resolve => window.__mobileSpeechReleases.push(resolve));
                        return new Response(JSON.stringify({
                            steps: [{ type: 'audio', mime_type: 'audio/wav', data: window.__mobileTestWavB64 }]
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }
                    if (window.__mobileSpeechMode === '401') {
                        return new Response(JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }), {
                            status: 401,
                            headers: { 'Content-Type': 'application/json' }
                        });
                    }
                    if (window.__mobileSpeechMode === '400') {
                        return new Response(JSON.stringify({ error: { message: 'Input text exceeds maximum limit of 2000 tokens' } }), {
                            status: 400,
                            headers: { 'Content-Type': 'application/json' }
                        });
                    }
                    if (window.__mobileSpeechMode === 'network') {
                        throw new TypeError('Failed to fetch');
                    }
                    return new Response(JSON.stringify({
                        steps: [{ type: 'audio', mime_type: 'audio/wav', data: window.__mobileTestWavB64 }]
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                return originalFetch(input, init);
            };
        });
        await page.evaluate((wavB64) => { window.__mobileTestWavB64 = wavB64; }, TEST_WAV_B64);

        // Play without key opens dismissible overlay; Close dismisses cleanly.
        await page.click('#playFromProgressBtn');
        const noKeyOverlay = await page.evaluate(() => ({
            visible: !document.querySelector('#apiKeyOverlay')?.hidden,
            notice: document.querySelector('#playerNotice')?.textContent || ''
        }));
        await page.click('#closeApiKeyOverlayBtn');
        const dismissedOverlay = await page.evaluate(() => Boolean(document.querySelector('#apiKeyOverlay')?.hidden));
        report.check('books Play without API key shows inline notice and dismissible overlay',
            noKeyOverlay.visible && noKeyOverlay.notice.includes('Gemini 3.8 Flash TTS API key') && dismissedOverlay);

        // Play again, save key -> auto-resumes generation, reveals live bar with Cancel,
        // reveals #listenPlayer on first part, hides duplicate Play button, preserves open disclosure.
        await page.evaluate(() => { window.__mobileSpeechMode = 'gated'; });
        await page.click('#playFromProgressBtn');
        await page.fill('#providerApiKeyOverlayInput', 'AIza-test-mobile-books-123456');
        await page.click('#saveApiKeyOverlayBtn');
        await page.waitForFunction(() => window.__mobileSpeechReleases.length === 1);
        const midGen = await page.evaluate(() => ({
            barVisible: !document.querySelector('#generationLiveBar')?.hidden,
            cancelVisible: !document.querySelector('#cancelGenerationBtn')?.hidden,
            status: document.querySelector('#generationStatus')?.textContent || ''
        }));
        await page.click('#advancedAudioDetails > summary');
        await page.evaluate(() => window.__mobileSpeechReleases.shift()?.());
        await page.waitForFunction(() => document.querySelector('#listenPlayer')?.hidden === false);
        const afterFirstPart = await page.evaluate(() => ({
            listenPlayerVisible: document.querySelector('#listenPlayer')?.hidden === false,
            playBtnHidden: Boolean(document.querySelector('#playFromProgressBtn')?.hidden),
            audioSegId: document.querySelector('#audioPlayer')?.dataset.segmentId || '',
            playCalls: window.__mobilePlayCalls.slice(),
            advancedStillOpen: Boolean(document.querySelector('#advancedAudioDetails')?.open),
            missingKeyBannerHidden: Boolean(document.querySelector('#apiKeyMissingBanner')?.hidden)
        }));
        await page.evaluate(async () => {
            const deadline = Date.now() + 10000;
            while (document.querySelector('#generationStatus')?.textContent !== 'Generation complete') {
                if (Date.now() > deadline) throw new Error('timed out draining chapter 1');
                while (window.__mobileSpeechReleases.length) window.__mobileSpeechReleases.shift()?.();
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        });
        const afterComplete = await page.evaluate(() => ({
            cancelHidden: Boolean(document.querySelector('#cancelGenerationBtn')?.hidden),
            dismissVisible: !document.querySelector('#dismissGenerationBtn')?.hidden
        }));
        report.check('books Play auto-generates after key save, shows live bar, reveals player on first part, and preserves open disclosure',
            midGen.barVisible && midGen.cancelVisible
            && midGen.status.startsWith('Generating ') && !midGen.status.includes('complete')
            && afterFirstPart.listenPlayerVisible && afterFirstPart.playBtnHidden
            && afterFirstPart.audioSegId === 'seg-0'
            && afterFirstPart.playCalls.includes('seg-0')
            && afterFirstPart.advancedStillOpen
            && afterFirstPart.missingKeyBannerHidden
            && afterComplete.cancelHidden && afterComplete.dismissVisible);

        // Network failure on chapter 2 stops queue after 1 request and displays error banner.
        await page.evaluate(() => {
            window.__mobileSpeechMode = 'network';
            window.__mobileSpeechHits = 0;
        });
        await page.click('.toc-row[data-section-id="sec-1"] [data-toc-action="generate"]');
        await page.waitForFunction(() => document.querySelector('#generationStatus')?.textContent === 'Generation stopped');
        const networkFail = await page.evaluate(() => ({
            hits: window.__mobileSpeechHits,
            status: document.querySelector('#generationStatus')?.textContent || '',
            errorVisible: !document.querySelector('#generationErrorBox')?.hidden,
            errorText: document.querySelector('#generationErrorBox')?.textContent || '',
            barHasError: Boolean(document.querySelector('#generationLiveBar')?.classList.contains('has-error'))
        }));
        report.check(`books pauses remaining parts on network error and shows visible error banner (hits=${networkFail.hits})`,
            networkFail.hits === 1
            && networkFail.status === 'Generation stopped'
            && networkFail.errorVisible
            && networkFail.errorText.includes('Failed to fetch')
            && networkFail.barHasError);

        // HTTP 401 speech auth failure displays exact error and offers inline provider key update button.
        await page.evaluate(() => {
            window.__mobileSpeechMode = '401';
            window.__mobileSpeechHits = 0;
        });
        await page.click('.toc-row[data-section-id="sec-1"] [data-toc-action="generate"]');
        await page.waitForFunction(() => (document.querySelector('#generationErrorBox')?.textContent || '').includes('API key not valid'));
        const authFail = await page.evaluate(() => ({
            hits: window.__mobileSpeechHits,
            errorText: document.querySelector('#generationErrorBox')?.textContent || '',
            hasUpdateKeyBtn: Array.from(document.querySelectorAll('#generationErrorBox button'))
                .some(btn => (btn.textContent || '').includes('Update Gemini 3.8 key'))
        }));
        report.check('books reports HTTP 401 auth errors cleanly and offers inline provider key update',
            authFail.hits === 1
            && authFail.errorText.includes('API key not valid')
            && authFail.errorText.includes('HTTP 401')
            && authFail.hasUpdateKeyBtn);

        // HTTP 400 token error reports visibly in live bar with Rebuild audio plan hint.
        await page.evaluate(() => {
            window.__mobileSpeechMode = '400';
            window.__mobileSpeechHits = 0;
        });
        await page.click('.toc-row[data-section-id="sec-1"] [data-toc-action="generate"]');
        await page.waitForFunction(() => {
            const text = document.querySelector('#generationStatus')?.textContent || '';
            return text === 'Generation failed' || text === 'Generation stopped';
        });
        const tokenFail = await page.evaluate(() => ({
            status: document.querySelector('#generationStatus')?.textContent || '',
            errorVisible: !document.querySelector('#generationErrorBox')?.hidden,
            errorText: document.querySelector('#generationErrorBox')?.textContent || '',
            fillHasError: Boolean(document.querySelector('#generationProgressFill')?.classList.contains('has-error'))
        }));
        report.check('books reports HTTP 400 speech errors visibly inside generation bar instead of fake Generation complete',
            tokenFail.status !== 'Generation complete'
            && tokenFail.errorVisible
            && tokenFail.errorText.includes('2000 tokens')
            && tokenFail.errorText.includes('HTTP 400')
            && tokenFail.errorText.includes('Rebuild audio plan')
            && tokenFail.fillHasError);

        await page.close();
    }

    // 10. Schema v5 -> v6 migration separates Blobs into write-once stores, and progress/duration
    //     updates never put Blobs in books/segments or rewrite bookFiles/segmentAudio.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-v5-migration', report.errors);
        await page.goto(`${BASE_URL}/index.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.evaluate(async () => {
            await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 5);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    const books = db.createObjectStore('books', { keyPath: 'id' });
                    books.createIndex('updatedAt', 'updatedAt');
                    books.createIndex('title', 'title');
                    const sections = db.createObjectStore('sections', { keyPath: 'key' });
                    sections.createIndex('bookId', 'bookId');
                    sections.createIndex('bookSpine', ['bookId', 'spineIndex']);
                    const segments = db.createObjectStore('segments', { keyPath: 'key' });
                    segments.createIndex('bookId', 'bookId');
                    segments.createIndex('bookSegment', ['bookId', 'segmentIndex']);
                    segments.createIndex('bookSection', ['bookId', 'sectionId']);
                    segments.createIndex('bookStatus', ['bookId', 'status']);
                    const history = db.createObjectStore('history', { keyPath: 'id' });
                    history.createIndex('bookId', 'bookId');
                    history.createIndex('bookDay', ['bookId', 'dateKey']);
                    history.createIndex('timestamp', 'timestamp');
                    const research = db.createObjectStore('research', { keyPath: 'id' });
                    research.createIndex('bookId', 'bookId');
                    research.createIndex('timestamp', 'timestamp');
                };
                req.onsuccess = () => {
                    const db = req.result;
                    const now = new Date().toISOString();
                    const tx = db.transaction(['books', 'sections', 'segments'], 'readwrite');
                    tx.objectStore('books').put({
                        id: 'book-v5-legacy',
                        schemaVersion: 3,
                        title: 'Migrated v5 Book',
                        author: 'Legacy',
                        format: 'txt',
                        fileName: 'migrated-v5.txt',
                        fileType: 'text/plain',
                        fileSize: 15,
                        rawFile: new Blob(['original-v5-epub'], { type: 'text/plain' }),
                        sectionCount: 1,
                        segmentCount: 1,
                        generatedSegmentCount: 1,
                        wordCount: 10,
                        charCount: 100,
                        estimatedDurationSec: 300,
                        generatedDurationSec: 300,
                        createdAt: now,
                        updatedAt: now,
                        lastOpenedAt: now,
                        readingSectionId: 'sec-0',
                        readingCharOffset: 0,
                        listeningSegmentId: 'seg-0',
                        listeningOffsetSec: 0,
                        legacyAudioBlob: new Blob(['legacy-v5-mp3'], { type: 'audio/mpeg' }),
                        legacyAudioSize: 13
                    });
                    tx.objectStore('sections').put({
                        key: 'book-v5-legacy:sec-0',
                        bookId: 'book-v5-legacy',
                        id: 'sec-0',
                        spineIndex: 0,
                        title: 'Chapter 1',
                        text: 'Migrated text body.',
                        html: '',
                        charStart: 0,
                        charEnd: 100,
                        wordCount: 10
                    });
                    tx.objectStore('segments').put({
                        key: 'book-v5-legacy:seg-0',
                        bookId: 'book-v5-legacy',
                        id: 'seg-0',
                        sectionId: 'sec-0',
                        segmentIndex: 0,
                        sectionSegmentIndex: 0,
                        charStart: 0,
                        charEnd: 100,
                        text: 'Migrated text body.',
                        wordCount: 10,
                        estimatedDurationSec: 300,
                        status: 'done',
                        blob: new Blob(['seg-v5-mp3'], { type: 'audio/mpeg' }),
                        audioSize: 10,
                        durationSec: 300,
                        generatedAt: now,
                        audioSettings: { voice: 'alloy', model: 'tts-1', speed: 1 },
                        error: ''
                    });
                    tx.oncomplete = () => {
                        db.close();
                        resolve(undefined);
                    };
                    tx.onerror = () => reject(tx.error);
                };
                req.onerror = () => reject(req.error);
            });
        });

        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await page.waitForSelector('.saved-book-item[data-book-id="book-v5-legacy"]');

        const migrated = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const getOne = (store, key) => new Promise((resolve, reject) => {
                const req = db.transaction(store, 'readonly').objectStore(store).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => reject(req.error);
            });
            const book = await getOne('books', 'book-v5-legacy');
            const bookFile = await getOne('bookFiles', 'book-v5-legacy');
            const segment = await getOne('segments', 'book-v5-legacy:seg-0');
            const segmentAudio = await getOne('segmentAudio', 'book-v5-legacy:seg-0');
            db.close();
            return {
                version: db.version,
                bookHasBlob: Object.values(book || {}).some(val => val instanceof Blob),
                segmentHasBlob: Object.values(segment || {}).some(val => val instanceof Blob),
                rawText: await bookFile?.rawFile?.text(),
                legacyText: await bookFile?.legacyAudioBlob?.text(),
                segAudioText: await segmentAudio?.blob?.text()
            };
        });

        await page.click('.saved-book-item[data-book-id="book-v5-legacy"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(() => {
            const audio = /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer'));
            Object.defineProperty(audio, 'duration', { configurable: true, get: () => 417 });
            audio.currentTime = 42;
            window.booksController.lastProgressSavedAt = 0;
            audio.dispatchEvent(new Event('loadedmetadata'));
            audio.dispatchEvent(new Event('timeupdate'));
        });
        await page.waitForFunction(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const [book, segment] = await Promise.all([
                new Promise((resolve, reject) => {
                    const req = db.transaction('books', 'readonly').objectStore('books').get('book-v5-legacy');
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                }),
                new Promise((resolve, reject) => {
                    const req = db.transaction('segments', 'readonly').objectStore('segments').get('book-v5-legacy:seg-0');
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                })
            ]);
            db.close();
            return book?.listeningOffsetSec === 42 && segment?.durationSec === 417;
        });

        const afterProgress = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const getOne = (store, key) => new Promise((resolve, reject) => {
                const req = db.transaction(store, 'readonly').objectStore(store).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => reject(req.error);
            });
            const book = await getOne('books', 'book-v5-legacy');
            const bookFile = await getOne('bookFiles', 'book-v5-legacy');
            const segment = await getOne('segments', 'book-v5-legacy:seg-0');
            const segmentAudio = await getOne('segmentAudio', 'book-v5-legacy:seg-0');
            db.close();
            return {
                bookHasBlob: Object.values(book || {}).some(val => val instanceof Blob),
                segmentHasBlob: Object.values(segment || {}).some(val => val instanceof Blob),
                rawText: await bookFile?.rawFile?.text(),
                legacyText: await bookFile?.legacyAudioBlob?.text(),
                segAudioText: await segmentAudio?.blob?.text()
            };
        });

        report.check(`v5 -> v6 migration separates Blobs into write-once stores and keeps metadata Blob-free (${JSON.stringify(migrated)})`,
            migrated.version === 6
            && !migrated.bookHasBlob
            && !migrated.segmentHasBlob
            && migrated.rawText === 'original-v5-epub'
            && migrated.legacyText === 'legacy-v5-mp3'
            && migrated.segAudioText === 'seg-v5-mp3'
            && !afterProgress.bookHasBlob
            && !afterProgress.segmentHasBlob
            && afterProgress.rawText === 'original-v5-epub'
            && afterProgress.legacyText === 'legacy-v5-mp3'
            && afterProgress.segAudioText === 'seg-v5-mp3');
        await page.close();
    }

    // 11. Listen-progress history coalescing sums consecutive samples into one row.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-history-coalesce', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(() => {
            const audio = /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer'));
            Object.defineProperty(audio, 'paused', { configurable: true, get: () => false });
            Object.defineProperty(audio, 'duration', { configurable: true, get: () => 360 });
            audio.currentTime = 10;
            window.booksController.lastAudioTimeForHistory = 10;
            window.booksController.lastListenHistoryAt = Date.now() - 35000;
            audio.currentTime = 35;
            audio.dispatchEvent(new Event('timeupdate'));
            window.booksController.lastListenHistoryAt = Date.now() - 35000;
            audio.currentTime = 60;
            audio.dispatchEvent(new Event('timeupdate'));
        });
        await page.waitForFunction(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const entries = await new Promise((resolve, reject) => {
                const req = db.transaction('history', 'readonly').objectStore('history').index('bookId').getAll('book-suite-generated');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            const samples = entries.filter(entry => entry.action === 'listen-progress');
            return samples.length === 1 && Math.abs(samples[0].listenedSec - 50) < 0.01;
        });
        report.check('books coalesce consecutive listen-progress history samples into one row', true);
        await page.close();
    }

    // 12. Unexpected close transient reconnect keeps book open, avoids banner, and saves progress.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-transient-reconnect', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(() => {
            const storage = window.booksController.storage;
            const staleDb = storage.db;
            window.__staleBooksDb = staleDb;
            staleDb.close();
            staleDb.dispatchEvent(new Event('close'));
        });
        await page.waitForFunction(() => {
            const db = window.booksController?.storage?.db;
            return Boolean(db && db !== window.__staleBooksDb);
        });
        await page.evaluate(() => {
            const audio = /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer'));
            audio.currentTime = 77;
            window.booksController.lastProgressSavedAt = 0;
            audio.dispatchEvent(new Event('timeupdate'));
        });
        await page.waitForFunction(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const book = await new Promise((resolve, reject) => {
                const req = db.transaction('books', 'readonly').objectStore('books').get('book-suite-generated');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return book?.listeningOffsetSec === 77;
        });
        const bannerHidden = await page.evaluate(() => Boolean(document.querySelector('#storageRescueBanner')?.hidden));
        report.check('books automatically reconnects after transient IndexedDB close with zero errors or rescue banner', bannerHidden);
        await page.close();
    }

    // 13. Storage wipe while book is open surfaces rescue banner and restores book + audio from memory.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-wipe-rescue', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(async () => {
            await new Promise((resolve, reject) => {
                const req = indexedDB.deleteDatabase('voice-wei-books');
                req.onsuccess = () => resolve(undefined);
                req.onerror = () => reject(req.error);
            });
        });
        await page.waitForFunction(() => !document.querySelector('#storageRescueBanner')?.hidden);
        const bannerState = await page.evaluate(() => ({
            text: document.querySelector('#storageRescueText')?.textContent || '',
            restoreVisible: !document.querySelector('#rescueRestoreBookBtn')?.hidden,
            downloadAudioVisible: !document.querySelector('#rescueDownloadAudioBtn')?.hidden,
            downloadOriginalVisible: !document.querySelector('#rescueDownloadOriginalBtn')?.hidden
        }));
        await page.evaluate(() => {
            const audio = /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer'));
            audio.currentTime = 88;
            window.booksController.lastProgressSavedAt = 0;
            audio.dispatchEvent(new Event('timeupdate'));
        });
        await page.click('#rescueRestoreBookBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#storageRescueBanner')?.hidden)
            && (document.querySelector('#status')?.textContent || '').includes('Restored Generated Suite Book'));
        await page.reload({ waitUntil: 'load' });
        const restoredBooks = await readSavedBooks(page);
        const restored = restoredBooks.find(book => book.id === 'book-suite-generated');
        const shelfTitle = await page.evaluate(() => document.querySelector('.saved-book-item[data-book-id="book-suite-generated"] .saved-book-title')?.textContent || '');
        report.check(`books rescues open book after IndexedDB wipe without reloading (${JSON.stringify(bannerState)}, restored=${JSON.stringify(restored)})`,
            bannerState.text.includes('Do not reload')
            && bannerState.restoreVisible
            && bannerState.downloadAudioVisible
            && bannerState.downloadOriginalVisible
            && restoredBooks.length === 1
            && restored?.segmentsWithAudio === 2
            && shelfTitle === 'Generated Suite Book');
        await page.close();
    }

    // 14. Best-effort storage warning renders cleanly on 412px phone with zero gray text.
    {
        const page = await browser.newPage({ viewport: { width: 412, height: 900 } });
        collectErrors(page, 'books-best-effort-notice', report.errors);
        await page.addInitScript(() => {
            if (navigator.storage) {
                Object.defineProperty(navigator.storage, 'persisted', {
                    configurable: true,
                    value: async () => false
                });
                Object.defineProperty(navigator.storage, 'persist', {
                    configurable: true,
                    value: async () => false
                });
            }
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.waitForSelector('#storagePersistenceNotice:not([hidden])');
        await page.evaluate(installGrayTextScan);
        const bestEffort = await page.evaluate(() => ({
            noticeText: document.querySelector('#storagePersistenceNoticeText')?.textContent || '',
            retryVisible: !document.querySelector('#retryStoragePersistenceBtn')?.hidden,
            statusClass: document.querySelector('#storagePersistenceStatus')?.className || '',
            scrollWidth: document.documentElement.scrollWidth,
            gray: window.__scanGrayText()
        }));
        report.check(`best-effort storage warning renders on 412px phone with zero overflow or gray text (scroll=${bestEffort.scrollWidth}, gray=${bestEffort.gray.length})`,
            bestEffort.noticeText.includes('best-effort')
            && bestEffort.retryVisible
            && bestEffort.statusClass.includes('is-best-effort')
            && bestEffort.scrollWidth <= 412
            && bestEffort.gray.length === 0);
        await page.close();
    }

    // 15. dev-error-monitor preserves First (#1) error alongside Latest (#N) and collapses repeats.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await page.evaluate(() => {
            void Promise.reject(new Error('RootCauseErrorAlpha'));
        });
        await page.waitForSelector('#voiceWeiErrorBanner');
        await page.evaluate(() => {
            void Promise.reject(new Error('FollowupErrorBeta'));
        });
        await page.waitForFunction(() => (document.querySelector('#voiceWeiErrorBanner')?.textContent || '').includes('FollowupErrorBeta'));
        const distinctBanner = await page.evaluate(() => document.querySelector('#voiceWeiErrorBanner')?.textContent || '');
        await page.close();

        const repeatPage = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        await repeatPage.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await repeatPage.evaluate(() => {
            void Promise.reject(new Error('RepeatedErrorGamma'));
        });
        await repeatPage.waitForSelector('#voiceWeiErrorBanner');
        await repeatPage.evaluate(() => {
            void Promise.reject(new Error('RepeatedErrorGamma'));
        });
        await repeatPage.waitForFunction(() => (document.querySelector('#voiceWeiErrorBanner')?.textContent || '').includes('(repeated 2x)'));
        const repeatBanner = await repeatPage.evaluate(() => document.querySelector('#voiceWeiErrorBanner')?.textContent || '');
        await repeatPage.close();

        report.check('dev-error-monitor preserves First (#1) error alongside Latest (#2) and collapses identical repeats',
            distinctBanner.includes('Voice-Wei frontend error (2)')
            && distinctBanner.includes('First (#1)')
            && distinctBanner.includes('RootCauseErrorAlpha')
            && distinctBanner.includes('Latest (#2)')
            && distinctBanner.includes('FollowupErrorBeta')
            && repeatBanner.includes('(repeated 2x)')
            && repeatBanner.includes('RepeatedErrorGamma'));
    }

    // 16. In-browser WAV/PCM -> MP3 conversion via lamejs and legacy OpenAI settings migration.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-mp3-conversion', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:ebook-settings', JSON.stringify({
                v: 1,
                data: { model: 'gpt-4o-mini-tts', voice: 'alloy', speed: 1.25 }
            }));
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        const mp3Check = await page.evaluate(async ({ wavB64, junkWavB64 }) => {
            const b64ToBuf = b64 => {
                const bin = atob(b64);
                const out = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
                return out.buffer;
            };
            const isMpegFrame = bytes => bytes.length > 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
            const singleBlob = BooksTts.wavToMp3Blob(b64ToBuf(junkWavB64));
            const singleBytes = new Uint8Array(await singleBlob.arrayBuffer());
            const multiBlob = BooksTts.concatWavsToMp3Blob([b64ToBuf(wavB64), b64ToBuf(junkWavB64)]);
            const multiBytes = new Uint8Array(await multiBlob.arrayBuffer());
            const float32 = new Float32Array(2400);
            for (let i = 0; i < float32.length; i++) float32[i] = Math.sin(i * 0.1) * 0.4;
            const pcmBlob = BooksTts.pcmFloat32ToMp3Blob(float32, 24000);
            const pcmBytes = new Uint8Array(await pcmBlob.arrayBuffer());
            return {
                migrated: {
                    provider: window.booksController.settings.provider,
                    model: window.booksController.settings.model,
                    voice: window.booksController.settings.voice,
                    speed: window.booksController.settings.speed
                },
                singleType: singleBlob.type,
                singleSize: singleBytes.length,
                singleMpeg: isMpegFrame(singleBytes),
                multiSize: multiBytes.length,
                multiMpeg: isMpegFrame(multiBytes),
                pcmType: pcmBlob.type,
                pcmSize: pcmBytes.length,
                pcmMpeg: isMpegFrame(pcmBytes)
            };
        }, { wavB64: TEST_WAV_B64, junkWavB64: TEST_WAV_JUNK_B64 });
        report.check('books migrates retired OpenAI TTS settings to Gemini and converts RIFF WAV + Float32 PCM to real MP3 frames',
            mp3Check.migrated.provider === 'gemini'
            && mp3Check.migrated.model === 'gemini-3.8-flash-tts'
            && mp3Check.migrated.voice === 'Kore'
            && mp3Check.migrated.speed === 1.25
            && mp3Check.singleType === 'audio/mpeg' && mp3Check.singleMpeg
            && mp3Check.multiMpeg && mp3Check.multiSize > mp3Check.singleSize
            && mp3Check.pcmType === 'audio/mpeg' && mp3Check.pcmMpeg && mp3Check.pcmSize > 100);
        await page.close();
    }

    // 17. All 6 phone-ready TTS providers (Gemini, ElevenLabs, Inworld, Deepgram, Cartesia, on-phone Kokoro).
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-six-providers', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        const sixCheck = await page.evaluate(async (wavB64) => {
            const requests = [];
            const kokoroCalls = [];
            const originalFetch = window.fetch.bind(window);
            const fakeMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]);
            const fakeMp3B64 = btoa(String.fromCharCode(...fakeMp3));
            window.fetch = async (input, init = {}) => {
                const url = typeof input === 'string' ? input : input.url;
                const headers = {};
                if (init.headers) {
                    for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = v;
                }
                const body = init.body ? JSON.parse(String(init.body)) : null;
                requests.push({ url, method: init.method || 'GET', headers, body });
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    return new Response(JSON.stringify({ steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }] }), { status: 200 });
                }
                if (url.startsWith('https://api.elevenlabs.io/v1/text-to-speech/')) {
                    return new Response(fakeMp3.slice(), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
                }
                if (url === 'https://api.inworld.ai/tts/v1/voice') {
                    return new Response(JSON.stringify({ audioContent: fakeMp3B64 }), { status: 200 });
                }
                if (url.startsWith('https://api.deepgram.com/v1/speak')) {
                    return new Response(fakeMp3.slice(), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
                }
                if (url === 'https://api.cartesia.ai/tts/bytes') {
                    return new Response(fakeMp3.slice(), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
                }
                return originalFetch(input, init);
            };
            BooksTts.setKokoroLoader(async () => ({
                KokoroTTS: {
                    from_pretrained: async () => ({
                        generate: async (chunk, opts) => {
                            kokoroCalls.push({ chunkLen: chunk.length, voice: opts.voice, speed: opts.speed });
                            const pcm = new Float32Array(1200);
                            for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(i * 0.1) * 0.4;
                            return { audio: pcm, sampling_rate: 24000 };
                        }
                    })
                }
            }));

            try {
                const longText = 'Sentence one has clear rhythm and balanced cadence. '.repeat(45); // ~2430 chars
                const base = { speed: 1, accent: 'british', style: 'dramatic', instructions: 'Quiet edge', speakAiAnswers: false };

                const geminiRes = await BooksTts.synthesizeToMp3('Hello world.', { ...base, provider: 'gemini', model: 'gemini-3.8-flash-tts', voice: 'Kore', customVoiceId: '' }, { apiKey: 'AIza-key' });
                const elTurbo = await BooksTts.synthesizeToMp3('Hello world.', { ...base, provider: 'elevenlabs', model: 'eleven_v4_turbo', voice: 'JBFqnCBsd6RMkjVDRZzb', customVoiceId: '' }, { apiKey: 'xi-key' });
                const elFlash = await BooksTts.synthesizeToMp3('Hello world.', { ...base, provider: 'elevenlabs', model: 'eleven_flash_v2_5', voice: 'JBFqnCBsd6RMkjVDRZzb', customVoiceId: '' }, { apiKey: 'xi-key' });
                const inworld2 = await BooksTts.synthesizeToMp3(longText, { ...base, provider: 'inworld', model: 'inworld-tts-2', voice: 'Edward', customVoiceId: '' }, { apiKey: 'inw-key' });
                const inworldFlash = await BooksTts.synthesizeToMp3('Short.', { ...base, provider: 'inworld', model: 'inworld-tts-2-flash', voice: 'Edward', customVoiceId: '' }, { apiKey: 'inw-key' });
                const deepgramRes = await BooksTts.synthesizeToMp3(longText, { ...base, provider: 'deepgram', model: 'aura-2', voice: 'aura-2-draco-en', customVoiceId: '' }, { apiKey: 'dg-key' });
                const cartesiaRes = await BooksTts.synthesizeToMp3('Hello world.', { ...base, provider: 'cartesia', model: 'sonic-3.6', voice: '694f9389-aac1-45b6-b726-9d9369183238', customVoiceId: '', speed: 2.0 }, { apiKey: 'car-key' });
                const kokoroRes = await BooksTts.synthesizeToMp3('Part one sentence here. '.repeat(45), { ...base, provider: 'kokoro', model: 'kokoro-82m-q8', voice: 'bm_george', customVoiceId: '', speed: 1.1 }, { apiKey: '' });
                const kokoroBytes = new Uint8Array(await kokoroRes.blob.arrayBuffer());

                return {
                    requests,
                    kokoroCalls,
                    geminiConverted: geminiRes.convertedFrom,
                    elTurboType: elTurbo.blob.type,
                    elFlashType: elFlash.blob.type,
                    inworld2Chunks: inworld2.chunks,
                    inworldFlashSize: inworldFlash.blob.size,
                    deepgramChunks: deepgramRes.chunks,
                    cartesiaSize: cartesiaRes.blob.size,
                    kokoroConverted: kokoroRes.convertedFrom,
                    kokoroMpeg: kokoroBytes[0] === 0xff && (kokoroBytes[1] & 0xe0) === 0xe0
                };
            } finally {
                BooksTts.setKokoroLoader(null);
            }
        }, TEST_WAV_B64);

        const gemReq = sixCheck.requests.find(r => r.url.includes('generativelanguage.googleapis.com'));
        const elTurboReq = sixCheck.requests.find(r => r.url.includes('elevenlabs.io') && r.body?.model_id === 'eleven_v4_turbo');
        const elFlashReq = sixCheck.requests.find(r => r.url.includes('elevenlabs.io') && r.body?.model_id === 'eleven_flash_v2_5');
        const inwReqs = sixCheck.requests.filter(r => r.url.includes('api.inworld.ai') && r.body?.modelId === 'inworld-tts-2');
        const inwFlashReq = sixCheck.requests.find(r => r.url.includes('api.inworld.ai') && r.body?.modelId === 'inworld-tts-2-flash');
        const dgReqs = sixCheck.requests.filter(r => r.url.includes('api.deepgram.com'));
        const carReq = sixCheck.requests.find(r => r.url.includes('api.cartesia.ai'));

        report.check('books supports all 6 phone-ready TTS providers with exact headers, splitting, tags, and local encoding',
            gemReq?.headers['x-goog-api-key'] === 'AIza-key'
            && gemReq?.body?.input?.[0]?.content?.[0]?.annotations?.[0]?.style.includes('British RP English accent')
            && sixCheck.geminiConverted === 'wav'
            && elTurboReq?.headers['xi-api-key'] === 'xi-key'
            && elTurboReq?.url.includes('output_format=mp3_44100_128')
            && elTurboReq?.body?.text.startsWith('[British accent;')
            && !elFlashReq?.body?.text.startsWith('[')
            && inwReqs.length >= 2 && inwReqs[0].headers['authorization'] === 'Basic inw-key'
            && inwReqs[0].body?.text.startsWith('[say British accent;')
            && !inwFlashReq?.body?.text.startsWith('[say')
            && dgReqs.length >= 2 && dgReqs[0].headers['authorization'] === 'Token dg-key'
            && dgReqs[0].url.includes('model=aura-2-draco-en&encoding=mp3')
            && carReq?.headers['authorization'] === 'Bearer car-key'
            && carReq?.headers['cartesia-version'] === '2026-08-14'
            && carReq?.body?.voice?.id === '694f9389-aac1-45b6-b726-9d9369183238'
            && carReq?.body?.voice?.mode === undefined
            && carReq?.body?.generation_config?.speed === 1.5
            && sixCheck.kokoroCalls.length >= 2
            && sixCheck.kokoroConverted === 'pcm' && sixCheck.kokoroMpeg);
        await page.close();
    }

    // 18. ElevenLabs accent Voice Library fetch + Gemini Voice Design creation and reload persistence.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-catalog-and-design', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:elevenlabs', 'xi-catalog-test');
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-design-test');
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedTocReaderBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-toc-reader"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(() => {
            window.__catalogUrls = [];
            window.__designedPayloads = [];
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init = {}) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://api.elevenlabs.io/v1/voices') {
                    window.__catalogUrls.push(url);
                    return new Response(JSON.stringify({
                        voices: [{ voice_id: 'el-acct-1', name: 'Evelyn', labels: { accent: 'british', description: 'Crisp studio read' } }]
                    }), { status: 200 });
                }
                if (url.startsWith('https://api.elevenlabs.io/v1/shared-voices')) {
                    window.__catalogUrls.push(url);
                    return new Response(JSON.stringify({
                        voices: [{ voice_id: 'el-scot-1', name: 'Callum', accent: 'scottish', description: 'Warm Edinburgh narrator' }]
                    }), { status: 200 });
                }
                if (url === 'https://generativelanguage.googleapis.com/v1beta/voices' && (init.method || 'GET').toUpperCase() === 'POST') {
                    window.__designedPayloads.push(JSON.parse(String(init.body || '{}')));
                    return new Response(JSON.stringify({
                        id: 'voices/custom-edinburgh-1',
                        display_name: 'Edinburgh Storyteller',
                        language_code: 'en-GB'
                    }), { status: 200 });
                }
                return originalFetch(input, init);
            };
        });

        await page.click('#voiceConfigDetails > summary');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceConfigDetails')?.open));
        await page.selectOption('#generatorTtsProvider', 'elevenlabs');
        await page.selectOption('#elevenLabsAccentFilter', 'scottish');
        await page.click('#loadProviderVoicesBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#generatorTtsVoice option[value="el-scot-1"]')));
        await page.selectOption('#generatorTtsVoice', 'el-scot-1');
        const elCatalogState = await page.evaluate(() => ({
            urls: window.__catalogUrls,
            cached: JSON.parse(localStorage.getItem('voice-wei:ebook-voices') || '{}').data?.elevenlabs?.map(v => v.id) || []
        }));

        await page.selectOption('#generatorTtsProvider', 'gemini');
        await page.fill('#geminiDesignName', 'Edinburgh Storyteller');
        await page.selectOption('#geminiDesignLang', 'en-GB');
        await page.selectOption('#geminiDesignGender', 'female');
        await page.fill('#geminiDesignPrompt', 'Warm Edinburgh storyteller with rhythmic clarity');
        await page.click('#createGeminiVoiceBtn');
        await page.waitForFunction(() => /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsVoice'))?.value === 'voices/custom-edinburgh-1');
        const designedPayload = await page.evaluate(() => window.__designedPayloads[0]);

        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-toc-reader"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.click('#voiceConfigDetails > summary');
        const persistedVoice = await page.evaluate(() => ({
            provider: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsProvider'))?.value || '',
            voice: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsVoice'))?.value || ''
        }));

        report.check('books loads accent-filtered ElevenLabs voices and persists Gemini Voice Design custom voices',
            elCatalogState.urls.some(u => u.includes('/v1/shared-voices?language=en&accent=scottish'))
            && elCatalogState.cached.includes('el-scot-1')
            && designedPayload?.voice?.type === 'prompted'
            && designedPayload?.voice?.prompted?.input.includes('Edinburgh storyteller')
            && persistedVoice.provider === 'gemini'
            && persistedVoice.voice === 'voices/custom-edinburgh-1');
        await page.close();
    }

    // 19. 1-Minute Voice Compare: generate for all ready options, switch passage, non-overlapping playback, and Use this.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-voice-compare', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-compare-test');
            localStorage.setItem('voice-wei:api-key:deepgram', 'dg-compare-test');
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });

        await page.click('#openShelfVoiceCompareBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceCompareDetails')?.open));
        const shelfSampleOnly = await page.evaluate(() => Boolean(/** @type {HTMLButtonElement | null} */ (document.querySelector('#auditionSourceChapterBtn'))?.disabled));

        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate((wavB64) => {
            const fakeMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]);
            const pausedState = new WeakMap();
            Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
                configurable: true,
                get() { return pausedState.has(this) ? pausedState.get(this) : true; }
            });
            HTMLMediaElement.prototype.play = function () {
                pausedState.set(this, false);
                this.dispatchEvent(new Event('play'));
                return Promise.resolve();
            };
            HTMLMediaElement.prototype.pause = function () {
                pausedState.set(this, true);
                this.dispatchEvent(new Event('pause'));
            };
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    return new Response(JSON.stringify({ steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }] }), { status: 200 });
                }
                if (url.startsWith('https://api.deepgram.com/v1/speak')) {
                    return new Response(fakeMp3.slice(), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
                }
                return originalFetch(input, init);
            };
            BooksTts.setKokoroLoader(async () => ({
                KokoroTTS: {
                    from_pretrained: async () => ({
                        generate: async () => {
                            const pcm = new Float32Array(1200);
                            for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(i * 0.1) * 0.4;
                            return { audio: pcm, sampling_rate: 24000 };
                        }
                    })
                }
            }));
        }, TEST_WAV_B64);

        try {
            await page.click('#voiceConfigDetails > summary');
            await page.click('#jumpToCompareVoicesBtn');
            await page.waitForFunction(() => Boolean(document.querySelector('#voiceCompareDetails')?.open));
            await page.click('#auditionSourceChapterBtn');
            const chapterPassage = await page.evaluate(() => document.querySelector('#auditionPassageText')?.textContent || '');
            await page.click('#auditionSourceSampleBtn');
            const samplePassage = await page.evaluate(() => document.querySelector('#auditionPassageText')?.textContent || '');

            await page.click('#generateAllAuditionsBtn');
            await page.waitForFunction(() =>
                Boolean(document.querySelector('[data-audition-action="play"][data-audition-provider="gemini"]'))
                && Boolean(document.querySelector('[data-audition-action="play"][data-audition-provider="deepgram"]'))
                && Boolean(document.querySelector('[data-audition-action="play"][data-audition-provider="kokoro"]')));

            await page.click('.listen-player .mp-play');
            const bookPlayingBefore = await page.evaluate(() => !/** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer')).paused);
            await page.click('[data-audition-action="play"][data-audition-provider="deepgram"]');
            const playOverlapCheck = await page.evaluate(() => ({
                bookAudioPaused: /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer')).paused,
                auditionPlaying: window.booksController.auditionPlayingProvider
            }));
            await page.click('[data-audition-action="use"][data-audition-provider="deepgram"]');
            const afterUse = await page.evaluate(() => ({
                provider: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsProvider'))?.value || '',
                summary: document.querySelector('#currentVoiceSummary')?.textContent || '',
                auditionStopped: window.booksController.auditionPlayingProvider === null
            }));

            report.check('books 1-Minute Voice Compare generates ready options, avoids playback overlap, and switches voice via Use this',
                shelfSampleOnly
                && chapterPassage.includes('First segment.')
                && samplePassage.includes('ferry cleared the breakwater')
                && bookPlayingBefore
                && playOverlapCheck.bookAudioPaused
                && playOverlapCheck.auditionPlaying === 'deepgram'
                && afterUse.provider === 'deepgram'
                && afterUse.summary.includes('Aura-2')
                && afterUse.auditionStopped);
        } finally {
            await page.evaluate(() => BooksTts.setKokoroLoader(null));
            await page.close();
        }
    }

    // 20. Voice mismatch notice appears when settings diverge from generated audio and Regenerate chapter updates audio.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-voice-mismatch-regen', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-mismatch-test');
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const put = (store, value) => new Promise((resolve, reject) => {
                const tx = db.transaction(store, 'readwrite');
                tx.objectStore(store).put(value);
                tx.oncomplete = () => resolve(undefined);
                tx.onerror = () => reject(tx.error);
            });
            const now = new Date().toISOString();
            const matchingSettings = BooksTts.normalizeSettings({});
            await put('books', {
                id: 'book-suite-mismatch',
                schemaVersion: 3,
                title: 'Mismatch Test Book',
                author: 'Suite',
                format: 'txt',
                fileName: 'mismatch.txt',
                fileType: 'text/plain',
                fileSize: 20,
                sectionCount: 2,
                segmentCount: 2,
                generatedSegmentCount: 1,
                wordCount: 20,
                charCount: 120,
                estimatedDurationSec: 60,
                generatedDurationSec: 30,
                createdAt: now,
                updatedAt: now,
                lastOpenedAt: now,
                readingSectionId: 'sec-0',
                readingCharOffset: 0,
                listeningSegmentId: 'seg-0',
                listeningOffsetSec: 0,
                legacyAudioSize: 0
            });
            await put('bookFiles', { bookId: 'book-suite-mismatch', rawFile: new Blob(['x']), legacyAudioBlob: null });
            await put('sections', { key: 'book-suite-mismatch:sec-0', bookId: 'book-suite-mismatch', id: 'sec-0', spineIndex: 0, title: 'Chapter 1', text: 'Chapter one line.', html: '', charStart: 0, charEnd: 17, wordCount: 3 });
            await put('sections', { key: 'book-suite-mismatch:sec-1', bookId: 'book-suite-mismatch', id: 'sec-1', spineIndex: 1, title: 'Chapter 2', text: 'Chapter two line.', html: '', charStart: 18, charEnd: 35, wordCount: 3 });
            await put('segments', {
                key: 'book-suite-mismatch:seg-0', bookId: 'book-suite-mismatch', id: 'seg-0', sectionId: 'sec-0',
                segmentIndex: 0, sectionSegmentIndex: 0, charStart: 0, charEnd: 17, text: 'Chapter one line.', wordCount: 3,
                estimatedDurationSec: 30, status: 'done', audioSize: 10, durationSec: 30, generatedAt: now,
                audioSettings: matchingSettings, error: ''
            });
            await put('segments', {
                key: 'book-suite-mismatch:seg-1', bookId: 'book-suite-mismatch', id: 'seg-1', sectionId: 'sec-1',
                segmentIndex: 1, sectionSegmentIndex: 0, charStart: 18, charEnd: 35, text: 'Chapter two line.', wordCount: 3,
                estimatedDurationSec: 30, status: 'pending', audioSize: 0, durationSec: 0, generatedAt: '',
                audioSettings: null, error: ''
            });
            await put('segmentAudio', { key: 'book-suite-mismatch:seg-0', bookId: 'book-suite-mismatch', blob: new Blob(['ok'], { type: 'audio/mpeg' }) });
            db.close();
        });
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-mismatch"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate((wavB64) => {
            window.__regenPayloads = [];
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    window.__regenPayloads.push(JSON.parse(String(init?.body || '{}')));
                    return new Response(JSON.stringify({ steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }] }), { status: 200 });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);

        const initialBannerHidden = await page.evaluate(() => Boolean(document.querySelector('#voiceMismatchBanner')?.hidden));
        await page.click('#voiceConfigDetails > summary');
        await page.selectOption('#generatorTtsAccent', 'irish');
        const divergedBanner = await page.evaluate(() => ({
            hidden: Boolean(document.querySelector('#voiceMismatchBanner')?.hidden),
            text: document.querySelector('#voiceMismatchText')?.textContent || ''
        }));
        await page.click('#regenerateChapterBtn');
        await page.waitForFunction(() => document.querySelector('#voiceMismatchBanner')?.hidden === true);
        const regenCheck = await page.evaluate(() => ({
            count: window.__regenPayloads.length,
            style: window.__regenPayloads[0]?.input?.[0]?.content?.[0]?.annotations?.[0]?.style || '',
            segAccent: window.booksController.segments.find(s => s.id === 'seg-0')?.audioSettings?.accent || ''
        }));

        report.check('books detects voice mismatch and regenerates chapter with updated settings',
            initialBannerHidden
            && !divergedBanner.hidden
            && regenCheck.count === 1
            && regenCheck.style.includes('Irish English accent')
            && regenCheck.segAccent === 'irish');
        await page.close();
    }

    await browser.close();
    report.finish();
})();
