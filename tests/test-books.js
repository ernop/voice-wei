// @ts-check
// Books browser checks: full-width shelf, desktop split vs phone tabs,
// interactive TOC, one-unit reader, author-native units (chapter/section/page/article/book),
// contiguous audio spans, continuous BookChapterSource playback via MediaPlayer.attach,
// calibrated timing, sentence-snapped on-demand seeking, ordered Gemini voice setup,
// persistent 15s Sample library, AI Research, Books links, storage v8 invariants,
// and rendered display rules.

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
let cachedValidMp3B64 = '';

async function getValidMp3Base64(page) {
    if (cachedValidMp3B64) return cachedValidMp3B64;
    cachedValidMp3B64 = await page.evaluate(async wavB64 => {
        const bin = atob(wavB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = BooksTts.wavToMp3Blob(bytes.buffer);
        const mp3Bytes = new Uint8Array(await blob.arrayBuffer());
        let out = '';
        for (let i = 0; i < mp3Bytes.length; i++) out += String.fromCharCode(mp3Bytes[i]);
        return btoa(out);
    }, TEST_WAV_B64);
    return cachedValidMp3B64;
}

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
    const mp3B64 = await getValidMp3Base64(page);
    await page.evaluate(async b64 => {
        const bin = atob(b64);
        const mp3Bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) mp3Bytes[i] = bin.charCodeAt(i);
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 8);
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
        const ch1Text = 'First paragraph opens the chapter with twelve clear words for testing now.\n\nSecond paragraph closes the chapter with twelve clear words for testing too.';
        const splitAt = ch1Text.indexOf('\n\n') + 2;
        const ch2Text = 'Chapter two continues cleanly with ten clear words right here.';
        const book = {
            id: 'book-suite-generated',
            schemaVersion: 4,
            title: 'Generated Suite Book',
            author: 'Suite',
            format: 'txt',
            fileName: 'generated-suite.txt',
            fileType: 'text/plain',
            fileSize: 210,
            unitCount: 2,
            unitKind: 'chapter',
            wordCount: 34,
            charCount: ch1Text.length + ch2Text.length,
            estimatedDurationSec: 900,
            generatedDurationSec: 900,
            playedDurationSec: 0,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingUnitId: 'unit-0',
            readingCharOffset: 0,
            listeningUnitId: 'unit-0',
            listeningCharOffset: 0,
            listeningTimeSec: 0,
            narrateWhenOpen: false
        };
        await put('books', book);
        await put('bookFiles', {
            bookId: book.id,
            rawFile: new Blob(['suite'], { type: 'text/plain' })
        });
        await put('units', {
            key: `${book.id}:unit-0`,
            bookId: book.id,
            id: 'unit-0',
            orderIndex: 0,
            kind: 'chapter',
            title: 'Chapter 1',
            text: ch1Text,
            html: '',
            charStart: 0,
            charEnd: ch1Text.length,
            wordCount: 24,
            estimatedDurationSec: 720,
            markers: [
                { charOffset: 0, label: 'Part A' },
                { charOffset: splitAt, label: 'Part B' }
            ]
        });
        await put('units', {
            key: `${book.id}:unit-1`,
            bookId: book.id,
            id: 'unit-1',
            orderIndex: 1,
            kind: 'chapter',
            title: 'Chapter 2',
            text: ch2Text,
            html: '',
            charStart: ch1Text.length,
            charEnd: ch1Text.length + ch2Text.length,
            wordCount: 10,
            estimatedDurationSec: 180,
            markers: []
        });
        const makeSpan = (id, unitId, charStart, charEnd, wordCount, durationSec) => ({
            key: `${book.id}:${id}`,
            bookId: book.id,
            id,
            unitId,
            charStart,
            charEnd,
            wordCount,
            durationSec,
            durationVerified: false,
            audioSize: mp3Bytes.length,
            generatedAt: now,
            audioSettings: { provider: 'gemini', model: 'gemini-3.8-flash-tts', voice: 'Kore', speed: 1, accent: 'default', style: 'audiobook', instructions: '' }
        });
        await put('audioSpans', makeSpan('span-0', 'unit-0', 0, splitAt, 12, 360));
        await put('audioSpans', makeSpan('span-1', 'unit-0', splitAt, ch1Text.length, 12, 360));
        await put('audioSpans', makeSpan('span-2', 'unit-1', 0, ch2Text.length, 10, 180));
        for (const id of ['span-0', 'span-1', 'span-2']) {
            await put('spanAudio', {
                key: `${book.id}:${id}`,
                bookId: book.id,
                blob: new Blob([mp3Bytes], { type: 'audio/mpeg' })
            });
        }
        db.close();
    }, mp3B64);
}

async function seedTocReaderBook(page) {
    const mp3B64 = await getValidMp3Base64(page);
    await page.evaluate(async b64 => {
        const bin = atob(b64);
        const mp3Bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) mp3Bytes[i] = bin.charCodeAt(i);
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 8);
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
        const chapters = [
            {
                id: 'unit-0',
                title: 'Chapter 1: Dawn',
                text: 'Morning light across the valley. Unique keyword alpha-beacon appears here.',
                html: '<p>Morning light across the valley.</p><p>Unique keyword alpha-beacon appears here.</p>',
                ready: true
            },
            {
                id: 'unit-1',
                title: 'Chapter 2: Noon',
                text: 'Midday sun warms the stone. Unique keyword zenith-signal appears here.',
                html: '',
                ready: false
            },
            {
                id: 'unit-2',
                title: 'Chapter 3: Dusk',
                text: 'Evening settles quietly. Shared keyword alpha-beacon returns at dusk.',
                html: '<p>Evening settles quietly. Shared keyword alpha-beacon returns at dusk.</p>',
                ready: true
            }
        ];
        const totalChars = chapters.reduce((sum, ch) => sum + ch.text.length, 0);
        await put('books', {
            id: 'book-suite-toc-reader',
            schemaVersion: 4,
            title: 'Three Chapter Reader Book',
            author: 'Suite Author',
            format: 'epub',
            fileName: 'three-chapter.epub',
            fileType: 'application/epub+zip',
            fileSize: 120,
            unitCount: 3,
            unitKind: 'chapter',
            wordCount: 60,
            charCount: totalChars,
            estimatedDurationSec: 300,
            generatedDurationSec: 200,
            playedDurationSec: 0,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingUnitId: 'unit-0',
            readingCharOffset: 0,
            listeningUnitId: 'unit-0',
            listeningCharOffset: 0,
            listeningTimeSec: 0,
            narrateWhenOpen: false
        });
        await put('bookFiles', {
            bookId: 'book-suite-toc-reader',
            rawFile: new Blob(['epub'], { type: 'application/epub+zip' })
        });
        let charCursor = 0;
        for (let index = 0; index < chapters.length; index++) {
            const ch = chapters[index];
            await put('units', {
                key: `book-suite-toc-reader:${ch.id}`,
                bookId: 'book-suite-toc-reader',
                id: ch.id,
                orderIndex: index,
                kind: 'chapter',
                title: ch.title,
                text: ch.text,
                html: ch.html,
                charStart: charCursor,
                charEnd: charCursor + ch.text.length,
                wordCount: 20,
                estimatedDurationSec: 100,
                markers: []
            });
            charCursor += ch.text.length;
            if (ch.ready) {
                const spanId = `span-${index}`;
                await put('audioSpans', {
                    key: `book-suite-toc-reader:${spanId}`,
                    bookId: 'book-suite-toc-reader',
                    id: spanId,
                    unitId: ch.id,
                    charStart: 0,
                    charEnd: ch.text.length,
                    wordCount: 20,
                    durationSec: 100,
                    durationVerified: false,
                    audioSize: mp3Bytes.length,
                    generatedAt: now,
                    audioSettings: { provider: 'gemini', model: 'gemini-3.8-flash-tts', voice: 'Kore', speed: 1, accent: 'default', style: 'audiobook', instructions: '' }
                });
                await put('spanAudio', {
                    key: `book-suite-toc-reader:${spanId}`,
                    bookId: 'book-suite-toc-reader',
                    blob: new Blob([mp3Bytes], { type: 'audio/mpeg' })
                });
            }
        }
        db.close();
    }, mp3B64);
}

async function seedGapBook(page) {
    await page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 8);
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
        const sentencesA = Array.from({ length: 450 }, (_, i) => `Gap chapter one sentence ${String(i).padStart(3, '0')} carries ten steady words here.`);
        const textA = sentencesA.join(' ');
        const sentencesB = Array.from({ length: 200 }, (_, i) => `Gap chapter two sentence ${String(i).padStart(3, '0')} holds another ten steady words.`);
        const textB = sentencesB.join(' ');
        const wordsA = BooksParse.countWords(textA);
        const wordsB = BooksParse.countWords(textB);
        const estA = BooksParse.estimateDuration(wordsA, 1);
        const estB = BooksParse.estimateDuration(wordsB, 1);
        const book = {
            id: 'book-suite-gap',
            schemaVersion: 4,
            title: 'Gap Suite Book',
            author: 'Suite',
            format: 'txt',
            fileName: 'gap-suite.txt',
            fileType: 'text/plain',
            fileSize: textA.length + textB.length,
            unitCount: 2,
            unitKind: 'chapter',
            wordCount: wordsA + wordsB,
            charCount: textA.length + textB.length,
            estimatedDurationSec: estA + estB,
            generatedDurationSec: 0,
            playedDurationSec: 0,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingUnitId: 'unit-0',
            readingCharOffset: 0,
            listeningUnitId: 'unit-0',
            listeningCharOffset: 0,
            listeningTimeSec: 0,
            narrateWhenOpen: false
        };
        await put('books', book);
        await put('bookFiles', { bookId: book.id, rawFile: new Blob([textA, '\n\n', textB], { type: 'text/plain' }) });
        await put('units', {
            key: `${book.id}:unit-0`,
            bookId: book.id,
            id: 'unit-0',
            orderIndex: 0,
            kind: 'chapter',
            title: 'Chapter 1',
            text: textA,
            html: '',
            charStart: 0,
            charEnd: textA.length,
            wordCount: wordsA,
            estimatedDurationSec: estA,
            markers: []
        });
        await put('units', {
            key: `${book.id}:unit-1`,
            bookId: book.id,
            id: 'unit-1',
            orderIndex: 1,
            kind: 'chapter',
            title: 'Chapter 2',
            text: textB,
            html: '',
            charStart: textA.length,
            charEnd: textA.length + textB.length,
            wordCount: wordsB,
            estimatedDurationSec: estB,
            markers: []
        });
        db.close();
    });
}

async function seedSecondGeneratedBook(page) {
    const mp3B64 = await getValidMp3Base64(page);
    await page.evaluate(async b64 => {
        const bin = atob(b64);
        const mp3Bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) mp3Bytes[i] = bin.charCodeAt(i);
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 8);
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
        const text = 'Only unsubdivided book text with ten clear words right here.';
        const book = {
            id: 'book-suite-generated-two',
            schemaVersion: 4,
            title: 'Generated Suite Book Two',
            author: 'Suite',
            format: 'txt',
            fileName: 'generated-suite-two.txt',
            fileType: 'text/plain',
            fileSize: text.length,
            unitCount: 1,
            unitKind: 'book',
            wordCount: 10,
            charCount: text.length,
            estimatedDurationSec: 360,
            generatedDurationSec: 360,
            playedDurationSec: 0,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingUnitId: 'unit-b0',
            readingCharOffset: 0,
            listeningUnitId: 'unit-b0',
            listeningCharOffset: 0,
            listeningTimeSec: 0,
            narrateWhenOpen: false
        };
        await put('books', book);
        await put('bookFiles', { bookId: book.id, rawFile: new Blob([text], { type: 'text/plain' }) });
        await put('units', {
            key: `${book.id}:unit-b0`,
            bookId: book.id,
            id: 'unit-b0',
            orderIndex: 0,
            kind: 'book',
            title: 'Generated Suite Book Two',
            text,
            html: '',
            charStart: 0,
            charEnd: text.length,
            wordCount: 10,
            estimatedDurationSec: 360,
            markers: []
        });
        await put('audioSpans', {
            key: `${book.id}:span-b0`,
            bookId: book.id,
            id: 'span-b0',
            unitId: 'unit-b0',
            charStart: 0,
            charEnd: text.length,
            wordCount: 10,
            durationSec: 360,
            durationVerified: false,
            audioSize: mp3Bytes.length,
            generatedAt: now,
            audioSettings: { provider: 'gemini', model: 'gemini-3.8-flash-tts', voice: 'Aoede', speed: 1, accent: 'default', style: 'audiobook', instructions: '' }
        });
        await put('spanAudio', {
            key: `${book.id}:span-b0`,
            bookId: book.id,
            blob: new Blob([mp3Bytes], { type: 'audio/mpeg' })
        });
        db.close();
    }, mp3B64);
}

async function seedFrontMatterBook(page) {
    const mp3B64 = await getValidMp3Base64(page);
    await page.evaluate(async b64 => {
        const bin = atob(b64);
        const mp3Bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) mp3Bytes[i] = bin.charCodeAt(i);
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 8);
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
        const titles = ['Chapter 2', 'Contents', '1', '2', '3', "Author's Note"];
        await put('books', {
            id: 'book-suite-front-matter',
            schemaVersion: 4,
            title: 'Front Matter Suite Book',
            author: 'Suite',
            format: 'txt',
            fileName: 'front-matter-suite.txt',
            fileType: 'text/plain',
            fileSize: 20,
            unitCount: 6,
            unitKind: 'chapter',
            wordCount: 60,
            charCount: 600,
            estimatedDurationSec: 360,
            generatedDurationSec: 60,
            playedDurationSec: 180,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingUnitId: 'unit-0',
            readingCharOffset: 0,
            listeningUnitId: 'unit-3',
            listeningCharOffset: 0,
            listeningTimeSec: 0,
            narrateWhenOpen: false
        });
        await put('bookFiles', { bookId: 'book-suite-front-matter', rawFile: new Blob(['suite'], { type: 'text/plain' }) });
        for (let index = 0; index < titles.length; index++) {
            const unitId = `unit-${index}`;
            const text = `${titles[index]} text.`;
            await put('units', {
                key: `book-suite-front-matter:${unitId}`,
                bookId: 'book-suite-front-matter',
                id: unitId,
                orderIndex: index,
                kind: 'chapter',
                title: titles[index],
                text,
                html: '',
                charStart: index * 100,
                charEnd: index * 100 + text.length,
                wordCount: 10,
                estimatedDurationSec: 60,
                markers: []
            });
            if (index === 3) {
                await put('audioSpans', {
                    key: 'book-suite-front-matter:span-3',
                    bookId: 'book-suite-front-matter',
                    id: 'span-3',
                    unitId,
                    charStart: 0,
                    charEnd: text.length,
                    wordCount: 10,
                    durationSec: 60,
                    durationVerified: false,
                    audioSize: mp3Bytes.length,
                    generatedAt: now,
                    audioSettings: { provider: 'gemini', model: 'gemini-3.8-flash-tts', voice: 'Kore', speed: 1, accent: 'default', style: 'audiobook', instructions: '' }
                });
                await put('spanAudio', {
                    key: 'book-suite-front-matter:span-3',
                    bookId: 'book-suite-front-matter',
                    blob: new Blob([mp3Bytes], { type: 'audio/mpeg' })
                });
            }
        }
        db.close();
    }, mp3B64);
}

/** Every saved book with its author-native units and generated audio spans. */
async function readSavedBooks(page) {
    return page.evaluate(async () => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 8);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const readAll = store => new Promise((resolve, reject) => {
            const req = db.transaction(store, 'readonly').objectStore(store).getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const [books, units, audioSpans, spanAudio] = await Promise.all([
            readAll('books'),
            readAll('units'),
            readAll('audioSpans'),
            readAll('spanAudio')
        ]);
        db.close();
        return books.map(book => ({
            id: book.id,
            title: book.title,
            format: book.format,
            sourceUrl: book.sourceUrl,
            narrateWhenOpen: book.narrateWhenOpen,
            unitCount: book.unitCount,
            unitKind: book.unitKind,
            unitTexts: units.filter(u => u.bookId === book.id).sort((a, b) => a.orderIndex - b.orderIndex).map(u => u.text),
            spans: audioSpans.filter(s => s.bookId === book.id).sort((a, b) => a.charStart - b.charStart),
            spansWithAudio: spanAudio.filter(audio => audio.bookId === book.id && audio.blob).length
        }));
    });
}

/** Drops the last audio span for a book, as an interrupted narration leaves it. */
async function dropLastSpanAudio(page, bookId) {
    await page.evaluate(async id => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 8);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        await new Promise((resolve, reject) => {
            const tx = db.transaction(['audioSpans', 'spanAudio'], 'readwrite');
            const spanStore = tx.objectStore('audioSpans');
            const audioStore = tx.objectStore('spanAudio');
            const req = spanStore.getAll();
            req.onsuccess = () => {
                const last = req.result
                    .filter(span => span.bookId === id)
                    .sort((a, b) => a.charStart - b.charStart)
                    .pop();
                if (last) {
                    spanStore.delete(last.key);
                    audioStore.delete(last.key);
                }
            };
            tx.oncomplete = () => resolve(undefined);
            tx.onerror = () => reject(tx.error);
        });
        db.close();
    }, bookId);
}

/** Records stored for one book across all 7 v7 Books object stores. */
async function countBookRecords(page, bookId) {
    return page.evaluate(async id => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('voice-wei-books', 8);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const counts = {};
        for (const store of ['books', 'bookFiles', 'units', 'audioSpans', 'spanAudio', 'history', 'research']) {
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

    // 1. Full-width bookshelf, file import, archive/restore via Manage, 2-click delete cascade across v7 stores, zero chunk UI.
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
                buffer: Buffer.from(`${name} text. `.repeat(120))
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
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const units = await new Promise((resolve, reject) => {
                const req = db.transaction('units', 'readonly').objectStore('units').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const spans = await new Promise((resolve, reject) => {
                const req = db.transaction('audioSpans', 'readonly').objectStore('audioSpans').getAll();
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
                unitCount: units.length,
                spanCount: spans.length,
                exactUnitOffsets: units.every(u => u.text === u.text.trim() && u.text.length === u.charEnd - u.charStart)
            };
        });
        report.check(`books import stays on shelf with author-native units and zero pre-cut chunks (rows=${shelf.rowCount}, units=${shelf.unitCount}, spans=${shelf.spanCount})`,
            shelf.rowCount === 2
            && shelf.titleNowrap === 'nowrap' && shelf.metaNowrap === 'nowrap'
            && !shelf.metaText.includes('TXT') && shelf.metaText.includes('Read') && shelf.metaText.includes('Audio')
            && shelf.durationColumns === 2
            && shelf.activeBtnText === 'Active (2)' && shelf.archiveBtnText === 'Archive (0)'
            && shelf.inlineButtons === 0 && shelf.libraryVisible && shelf.workspaceHidden
            && shelf.librarySearchPlaceholder.includes('titles, authors, and filenames')
            && shelf.summaryText.includes('Bookshelf') && shelf.summaryText.includes('2 books') && shelf.summaryText.includes('Audio')
            && shelf.unitCount === 2 && shelf.spanCount === 0
            && shelf.exactUnitOffsets);

        await page.click('.saved-book-item[data-book-id]');
        await page.waitForFunction(() => document.querySelector('.books-shell')?.classList.contains('book-open'));
        const opened = await page.evaluate(() => ({
            libraryHidden: Boolean(document.querySelector('#booksLibraryPanel')?.hidden),
            workspaceVisible: !document.querySelector('#bookWorkspace')?.hidden,
            backText: document.querySelector('#backToLibraryBtn')?.textContent || '',
            hasRetiredControls: Boolean(document.querySelector('.spine-panel, #spineList, #generationChapterSelect, #generateSelectedChapterBtn, #advancedAudioDetails, #rebuildAudioPlanBtn, #advancedPartsList, .chunk-dot')),
            voiceConfigOpen: Boolean(document.querySelector('#voiceConfigDetails')?.open),
            tocRowCount: document.querySelectorAll('#tocList .toc-row').length
        }));
        report.check('books open into workspace with interactive TOC and zero chunk/part UI',
            opened.libraryHidden && opened.workspaceVisible && opened.backText.includes('Bookshelf')
            && !opened.hasRetiredControls && !opened.voiceConfigOpen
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
        report.check(`books delete a book on confirming second press across all 7 v8 book stores (before ${JSON.stringify(storedBefore)}, after ${JSON.stringify(storedAfter)})`,
            storedBefore.books === 1 && storedBefore.bookFiles === 1 && storedBefore.units === 1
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

    // 3. Author-native parsing across unheaded TXT, headed TXT, EPUB #fragments, PDF outline/pages, HTML h1/h2 vs article, and sentence-safe slicing.
    {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        collectErrors(page, 'books-author-native-parsing', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });

        // 3a. Unheaded TXT -> 1 single 'book' unit (Full book, zero fake Part 1..N).
        const unheadedProse = 'An unheaded essay opens clearly.\n\n'.repeat(160);
        await page.setInputFiles('#fileInput', {
            name: 'long-essay.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from(unheadedProse)
        });
        await page.waitForFunction(() => document.querySelectorAll('.saved-book-item').length === 1);
        await page.click('.saved-book-item[data-book-id]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        const unheadedState = await page.evaluate(() => ({
            chapterPos: document.querySelector('#readerChapterPos')?.textContent?.trim() || '',
            tocHeading: document.querySelector('#tocHeading')?.textContent?.trim() || '',
            tocTitles: Array.from(document.querySelectorAll('#tocList .toc-row-title')).map(el => el.textContent?.trim() || ''),
            meta: document.querySelector('#workspaceMeta')?.textContent || '',
            playerNow: document.querySelector('#playerNow')?.textContent || '',
            itemBtnHiddenCount: Array.from(document.querySelectorAll('.listen-player .mp-item')).filter(el => /** @type {HTMLElement} */ (el).hidden).length,
            unitKind: window.booksController.currentBook?.unitKind || '',
            unitCount: window.booksController.units.length
        }));
        report.check('unheaded TXT stays a single Whole book unit without fake Part 1..N splits',
            unheadedState.unitCount === 1
            && unheadedState.unitKind === 'book'
            && unheadedState.chapterPos === 'Full book'
            && unheadedState.tocHeading === 'Book'
            && unheadedState.tocTitles.length === 1
            && !unheadedState.tocTitles.some(t => /^Part \d+/.test(t))
            && unheadedState.meta.includes('Full book') && unheadedState.meta.includes('Played')
            && unheadedState.playerNow.startsWith('Played ')
            && unheadedState.itemBtnHiddenCount === 2);

        // 3b. Headed TXT (with TOC list duplicate, hard wraps, Markdown #, Roman I/II) + extractSpanSlice sentence safety.
        await page.click('#backToLibraryBtn');
        await page.waitForFunction(() => !document.querySelector('.books-shell')?.classList.contains('book-open'));
        const hardWrappedSentence = `${'This sentence continues across a visual line wrap without ending\n'.repeat(56)}and finally ends here."`;
        const following = ` Second sentence begins cleanly. ${'More ordinary prose follows. '.repeat(80)}`;
        const headedTxt = [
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
            name: 'headed-novel.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from(headedTxt)
        });
        await page.waitForFunction(() => document.querySelectorAll('.saved-book-item').length === 2);
        const headedCheck = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const allUnits = await new Promise((resolve, reject) => {
                const req = db.transaction('units', 'readonly').objectStore('units').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const books = await new Promise((resolve, reject) => {
                const req = db.transaction('books', 'readonly').objectStore('books').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            const headedBook = books.find(b => b.title === 'headed-novel');
            const headedUnits = allUnits.filter(u => u.bookId === headedBook?.id).sort((a, b) => a.orderIndex - b.orderIndex);
            const ch2 = headedUnits.find(u => u.title.includes('CHAPTER 2'));
            const slicesCh2 = [];
            if (ch2) {
                let cursor = 0;
                while (cursor < ch2.text.length) {
                    const s = BooksParse.extractSpanSlice(ch2.text, cursor, ch2.text.length, { targetChars: 3400, maxChars: 3800, maxTokens: 2000 });
                    if (!s) break;
                    slicesCh2.push(s);
                    cursor = s.charEnd;
                }
            }
            const opts = { speed: 1, onProgress: () => {} };
            const mdAndRoman = await BooksParse.parseFile(new File([
                '# Opening Part\n\nFirst markdown section body.\n\n## Deep Dive\n\nSecond markdown section body.'
            ], 'md.md', { type: 'text/markdown' }), 'book-md-test', opts);
            const romanTxt = await BooksParse.parseFile(new File([
                'I\n\nRoman chapter one prose.\n\nII\n\nRoman chapter two prose.\n\nIII\n\nRoman chapter three prose.'
            ], 'roman.txt', { type: 'text/plain' }), 'book-roman-test', opts);
            return {
                unitTitles: headedUnits.map(u => u.title),
                ch2Slices: slicesCh2.map(s => s.text),
                mdTitles: mdAndRoman.units.map(u => u.title),
                romanTitles: romanTxt.units.map(u => u.title)
            };
        });
        report.check('headed TXT, Markdown, and Roman numerals yield author chapters and sentence-safe slices',
            headedCheck.unitTitles.includes('CHAPTER 1. First.')
            && headedCheck.unitTitles.includes('CHAPTER 2. Second.')
            && !headedCheck.unitTitles.some(t => /^Part \d+/.test(t))
            && headedCheck.ch2Slices[0]?.endsWith('Short intro.')
            && headedCheck.ch2Slices[1]?.startsWith('This deliberately long sentence')
            && headedCheck.mdTitles.join('|') === 'Opening Part|Deep Dive'
            && headedCheck.romanTitles.join('|') === 'Chapter I|Chapter II|Chapter III');

        // 3c. EPUB #fragment TOC splitting, HTML heading vs article, and outlined vs unoutlined PDF parsing.
        const multiFormatCheck = await page.evaluate(async () => {
            const zip = new JSZip();
            zip.file('mimetype', 'application/epub+zip');
            zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/sparql-results+xml"/></rootfiles></container>');
            zip.file('OEBPS/content.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Fragment EPUB</dc:title><dc:creator>Ada</dc:creator></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch"/></spine></package>');
            zip.file('OEBPS/nav.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="ch.xhtml#c1">One: Sunrise</a></li><li><a href="ch.xhtml#c2">Two: Midnight</a></li></ol></nav></body></html>');
            zip.file('OEBPS/ch.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><section id="c1"><h1>One: Sunrise</h1><h2>Morning Tea</h2><p>First anchor chapter opens.</p><h2>Afternoon Walk</h2><p>First anchor chapter continues.</p></section><section id="c2"><h1>Two: Midnight</h1><h2>Late Watch</h2><p>Second anchor chapter opens.</p><h2>Midnight Bell</h2><p>Second anchor chapter finishes.</p></section></body></html>');
            const epubBlob = await zip.generateAsync({ type: 'blob' });
            const parseOpts = { speed: 1, onProgress: () => {} };
            const epubParsed = await BooksParse.parseFile(new File([epubBlob], 'fragment.epub', { type: 'application/epub+zip' }), 'book-epub-test', parseOpts);

            const htmlSections = await BooksParse.parseFile(new File([
                '<html><head><title>Spec</title></head><body><h1>Architecture</h1><p>First section words.</p><h2>Playback</h2><p>Second section words.</p></body></html>'
            ], 'spec.html', { type: 'text/html' }), 'book-html-sec-test', parseOpts);
            const htmlArticle = await BooksParse.parseFile(new File([
                '<html><head><title>Essay</title></head><body><h1>Single Essay</h1><p>One continuous article body with no sub-sections.</p></body></html>'
            ], 'essay.html', { type: 'text/html' }), 'book-html-art-test', parseOpts);

            const origPdfJs = /** @type {any} */ (window).pdfjsLib;
            /** @param {any[] | null} outline */
            const mockPdf = outline => ({
                GlobalWorkerOptions: {},
                getDocument: () => ({
                    promise: Promise.resolve({
                        numPages: 3,
                        getPage: async n => ({
                            getTextContent: async () => ({ items: [{ str: `Page ${n} unique content sentence.` }] })
                        }),
                        getOutline: async () => outline,
                        getDestination: async () => null,
                        getPageIndex: async ref => ref.pageIdx
                    })
                })
            });
            /** @type {any} */ (window).pdfjsLib = mockPdf([{ title: 'Chapter One', dest: [{ pageIdx: 1 }], items: [] }]);
            const outlinedPdf = await BooksParse.parseFile(new File(['%PDF'], 'outlined.pdf', { type: 'application/pdf' }), 'book-pdf-out-test', parseOpts);
            /** @type {any} */ (window).pdfjsLib = mockPdf(null);
            const pagedPdf = await BooksParse.parseFile(new File(['%PDF'], 'paged.pdf', { type: 'application/pdf' }), 'book-pdf-page-test', parseOpts);
            /** @type {any} */ (window).pdfjsLib = origPdfJs;

            return {
                epubTitles: epubParsed.units.map(u => u.title),
                epubMarkers: epubParsed.units.map(u => u.markers.map(m => m.label)),
                htmlSectionKinds: htmlSections.units.map(u => `${u.kind}:${u.title}`),
                htmlArticleKinds: htmlArticle.units.map(u => `${u.kind}:${u.title}`),
                outlinedPdfUnits: outlinedPdf.units.map(u => `${u.kind}:${u.title}:${u.markers.map(m => m.label).join(',')}`),
                pagedPdfUnits: pagedPdf.units.map(u => `${u.kind}:${u.title}`)
            };
        });
        report.check('EPUB #fragments, HTML sections vs single article, and PDF outline vs Page 1..N parse author-natively',
            multiFormatCheck.epubTitles.join('|') === 'One: Sunrise|Two: Midnight'
            && multiFormatCheck.epubMarkers[0]?.join('|') === 'Morning Tea|Afternoon Walk'
            && multiFormatCheck.epubMarkers[1]?.join('|') === 'Late Watch|Midnight Bell'
            && multiFormatCheck.htmlSectionKinds.join('|') === 'section:Architecture|section:Playback'
            && multiFormatCheck.htmlArticleKinds.join('|') === 'article:Single Essay'
            && multiFormatCheck.outlinedPdfUnits[0]?.startsWith('section:Front matter')
            && multiFormatCheck.outlinedPdfUnits[1] === 'chapter:Chapter One:Page 2,Page 3'
            && multiFormatCheck.pagedPdfUnits.join('|') === 'page:Page 1|page:Page 2|page:Page 3');

        await page.close();
    }

    // 4. Desktop split vs phone tabs, interactive TOC, independent Read/Listen cursors,
    //    one-chapter reader, EPUB single-render, whole-book search, fullscreen, gray-text scan.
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
                window.__tocPlayCalls.push(this.dataset.unitId || 'none');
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
            && desktopState.renderedChapters === 1 && desktopState.renderedSectionId === 'reader-unit-0'
            && desktopState.epubHtmlCount === 1 && desktopState.duplicateSegmentCount === 0
            && desktopState.morningCount === 1
            && desktopState.chapterPos === 'Chapter 1 of 3'
            && desktopState.prevDisabled && !desktopState.nextDisabled
            && desktopState.gray.length === 0);

        // Tap Chapter 2 title -> opens Chapter 2 in Read, updates saved reading bookmark, leaves audio on Chapter 1.
        await page.click('.toc-row[data-unit-id="unit-1"] [data-toc-action="read"]');
        // Tap Chapter 3 Play chip -> switches audio to unit-2 WITHOUT moving Reader off Chapter 2.
        await page.click('.toc-row[data-unit-id="unit-2"] [data-toc-action="play"]');
        const independentCursors = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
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
                audioUnitId: document.querySelector('#audioPlayer')?.dataset.unitId || '',
                playCalls: window.__tocPlayCalls.slice(),
                savedReadingUnitId: book?.readingUnitId || '',
                savedListeningUnitId: book?.listeningUnitId || ''
            };
        });
        report.check('TOC title tap reads chapter while TOC Play chip plays another chapter independently',
            independentCursors.readerSectionId === 'reader-unit-1'
            && independentCursors.chapterPos === 'Chapter 2 of 3'
            && independentCursors.audioUnitId === 'unit-2'
            && independentCursors.playCalls.includes('unit-2')
            && independentCursors.savedReadingUnitId === 'unit-1'
            && independentCursors.savedListeningUnitId === 'unit-2');

        // Explicit Playing jump views Chapter 3 without overwriting Latest read (Chapter 2); Latest read returns to Chapter 2.
        await page.click('#goToPlayingSectionBtn');
        const atPlaying = await page.evaluate(() => document.querySelector('#readerView .reader-section')?.id || '');
        await page.click('#goToLatestReadBtn');
        const backAtLatestRead = await page.evaluate(() => document.querySelector('#readerView .reader-section')?.id || '');
        report.check('Playing and Latest read jumps stay independent across chapters',
            atPlaying === 'reader-unit-2' && backAtLatestRead === 'reader-unit-1');

        // Whole-book search lists all matching chapters as chips; clicking chip highlights inside EPUB HTML without overwriting bookmark.
        await page.fill('#readerSearch', 'alpha-beacon');
        const searchState = await page.evaluate(() => ({
            resultsVisible: !document.querySelector('#readerSearchResults')?.hidden,
            summary: document.querySelector('#readerSearchResults .reader-search-summary')?.textContent || '',
            chips: Array.from(document.querySelectorAll('#readerSearchResults [data-search-unit-id]')).map(el => ({
                id: el.getAttribute('data-search-unit-id'),
                text: el.textContent?.trim()
            }))
        }));
        await page.click('#readerSearchResults [data-search-unit-id="unit-2"]');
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
            && searchState.chips[0].id === 'unit-0' && searchState.chips[1].id === 'unit-2'
            && afterSearchJump.readerSectionId === 'reader-unit-2' && afterSearchJump.markText === 'alpha-beacon'
            && bookmarkIntact.resultsHidden && bookmarkIntact.readerSectionId === 'reader-unit-1');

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
            afterPrev === 'reader-unit-0'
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
        await page.click('.toc-row[data-unit-id="unit-0"] [data-toc-action="read"]');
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

    // 5. Continuous BookChapterSource + MediaPlayer.attach playback, seamless span transition,
    //    decoded duration calibration, voice config/samples, AI Research, history, merged MP3, book switching.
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
        await page.evaluate(() => {
            Object.defineProperty(HTMLMediaElement.prototype, 'duration', { configurable: true, get() { return 360; } });
            const mockTimes = new WeakMap();
            Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
                configurable: true,
                get() { return mockTimes.get(this) || 0; },
                set(v) { mockTimes.set(this, Number(v) || 0); }
            });
            HTMLMediaElement.prototype.load = function () {};
            window.__bookScrollCalls = [];
            Element.prototype.scrollIntoView = function () {
                window.__bookScrollCalls.push(this.id || this.getAttribute('data-char-start') || this.className || 'unknown');
            };
            const pausedByMedia = new WeakMap();
            Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
                configurable: true,
                get() { return pausedByMedia.has(this) ? pausedByMedia.get(this) : true; }
            });
            window.__bookPlayCalls = [];
            window.__bookPauseCalls = [];
            window.__sourceEndedCount = 0;
            window.booksController.chapterSource?.addEventListener('ended', () => {
                window.__sourceEndedCount++;
            });
            HTMLMediaElement.prototype.play = function () {
                pausedByMedia.set(this, false);
                window.__bookPlayCalls.push(this.dataset.spanId || 'none');
                this.dispatchEvent(new Event('play'));
                return Promise.resolve();
            };
            HTMLMediaElement.prototype.pause = function () {
                pausedByMedia.set(this, true);
                window.__bookPauseCalls.push(this.dataset.spanId || 'none');
                this.dispatchEvent(new Event('pause'));
            };
        });
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');

        const layout = await page.evaluate(() => ({
            workspaceMeta: document.querySelector('#workspaceMeta')?.textContent || '',
            batchButtons: Array.from(document.querySelectorAll('.toc-batch-actions button')).map(button => button.textContent?.trim() || ''),
            hasRetiredControls: Boolean(document.querySelector('#generatorTtsProvider, #generatorCustomVoiceId, [data-tts-speed-step], #voiceCompareDetails')),
            sexButtons: Array.from(document.querySelectorAll('#voiceSexSegment button')).map(button => button.getAttribute('data-voice-sex') || ''),
            femaleSelected: Boolean(document.querySelector('#voiceSexFemaleBtn')?.classList.contains('selected')),
            voiceOptions: Array.from(document.querySelectorAll('#generatorTtsVoice option')).map(option => option.value),
            modelOptions: Array.from(document.querySelectorAll('#generatorTtsModel option')).map(option => option.value),
            modelLabels: Array.from(document.querySelectorAll('#generatorTtsModel option')).map(option => option.textContent?.trim() || ''),
            pricingLine: document.querySelector('#generatorModelPricingDescription')?.textContent || '',
            accentOptions: Array.from(document.querySelectorAll('#generatorTtsAccent option')).map(option => option.value),
            styleOptions: Array.from(document.querySelectorAll('#generatorTtsStyle option')).map(option => option.value),
            speedSliderCount: document.querySelectorAll('.speed-slider, input[type="range"][id*="TtsSpeed"], input[type="range"][id*="ttsSpeed"]').length,
            hasInstructions: Boolean(document.querySelector('#generatorTtsInstructions')),
            hasMakeSampleBtn: Boolean(document.querySelector('#makeVoiceSampleBtn')),
            hasSampleLibrary: Boolean(document.querySelector('#voiceSampleLibraryDetails')),
            voiceConfigOpen: Boolean(document.querySelector('#voiceConfigDetails')?.open),
            voiceSummary: document.querySelector('#currentVoiceSummary')?.textContent || '',
            voiceMismatchVisible: !document.querySelector('#voiceMismatchBanner')?.hidden,
            conversionCost: document.querySelector('#conversionCostText')?.textContent || '',
            tocRowCount: document.querySelectorAll('#tocList .toc-row').length,
            hasChunkUi: Boolean(document.querySelector('#advancedAudioDetails, .chunk-dot, #rebuildAudioPlanBtn')),
            playFromProgressHidden: Boolean(document.querySelector('#playFromProgressBtn')?.hidden),
            listenPlayerVisible: !document.querySelector('#listenPlayer')?.hidden,
            generationBarHidden: Boolean(document.querySelector('#generationLiveBar')?.hidden),
            playerNow: document.querySelector('#playerNow')?.textContent || '',
            sourceDuration: window.booksController.chapterSource?.duration || 0,
            markerTicks: document.querySelectorAll('.listen-player .mp-tick').length,
            aiQuestionButton: document.querySelector('#aiQuestionBtn')?.textContent?.trim() || '',
            aiResearchTitle: document.querySelector('#aiResearchTitle')?.textContent?.trim() || '',
            aiResearchRoute: document.querySelector('#aiResearchRoute')?.textContent?.trim() || '',
            aiQuestionSpeakDefault: Boolean(/** @type {HTMLInputElement | null} */ (document.querySelector('#speakAiAnswersToggle'))?.checked),
            researchPaneHidden: Boolean(document.querySelector('#booksViewResearch')?.hidden),
            answerNavLabels: Array.from(document.querySelectorAll('#aiAnswerNavigation button')).map(button => button.textContent?.trim() || ''),
            sampleSourceBookSelected: Boolean(document.querySelector('#voiceSampleSourceBookBtn')?.classList.contains('selected')),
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
            readerParagraphCount: document.querySelectorAll('#readerView .reader-paragraph').length
        }));
        report.check('books continuous chapter player, single Play rule, ordered Gemini setup, markers, and zero chunk UI',
            layout.workspaceMeta.includes('2 chapters') && layout.workspaceMeta.includes('Played') && layout.workspaceMeta.includes('Audio')
            && ['+15 min', '+1 hour', 'Whole book'].every(label => layout.batchButtons.includes(label))
            && !layout.hasRetiredControls
            && layout.sexButtons.join(',') === 'male,female' && layout.femaleSelected
            && layout.voiceOptions.length === 15
            && ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Sulafat'].every(voice => layout.voiceOptions.includes(voice))
            && layout.modelOptions.includes('gemini-3.8-flash-tts') && layout.modelOptions.includes('gemini-3.8-flash-lite-tts') && layout.hasInstructions
            && layout.modelLabels.some(label => label.includes('$0.81/hr'))
            && layout.pricingLine.includes('$0.81/hr')
            && ['default', 'american', 'british', 'scottish', 'irish', 'australian', 'indian', 'new-york', 'southern-us']
                .every(accent => layout.accentOptions.includes(accent))
            && ['audiobook', 'neutral', 'dramatic', 'warm', 'documentary', 'bedtime', 'whisper']
                .every(style => layout.styleOptions.includes(style))
            && layout.speedSliderCount === 0
            && layout.hasMakeSampleBtn && layout.hasSampleLibrary
            && layout.sampleSourceBookSelected
            && !layout.voiceConfigOpen && layout.voiceSummary.includes('Gemini 3.8 Flash TTS') && layout.voiceSummary.includes('Kore')
            && !layout.voiceMismatchVisible
            && layout.conversionCost.includes('$') && layout.tocRowCount === 2 && !layout.hasChunkUi
            && layout.playFromProgressHidden && layout.listenPlayerVisible && layout.generationBarHidden
            && layout.sourceDuration === 720 && layout.markerTicks >= 1
            && layout.sampleStatus.includes('Make 15s sample')
            && ['Previous chapter', 'Play', 'Next chapter', '-30', '+30', 'Half back', 'Half fwd']
                .every(label => layout.controlLabels.some(text => text.startsWith(label)))
            && !layout.controlLabels.includes('Previous part') && !layout.controlLabels.includes('Next part')
            && layout.controlHeights.length > 0 && Math.min(...layout.controlHeights) >= 58
            && layout.readerSearchPlaceholder.includes('Search whole book')
            && layout.readerJumpButtons[0] === 'Latest read'
            && layout.readerJumpButtons[1] === 'Playing'
            && layout.playerNow.includes('Chapter 1') && layout.playerNow.includes('Voice:') && layout.nativeAudioDisplay === 'none'
            && layout.readerParagraphCount === 2
            && layout.aiQuestionButton === 'Ask AI'
            && layout.aiResearchTitle === 'AI Research'
            && layout.aiResearchRoute.includes('OpenAI Responses API')
            && layout.aiResearchRoute.includes('GPT-6.3 Astra')
            && layout.aiResearchRoute.includes('reasoning high')
            && layout.aiQuestionSpeakDefault === false
            && ['Page −', 'Para −', 'Sent −', 'Play', 'Sent +', 'Para +', 'Page +']
                .every((label, index) => layout.answerNavLabels[index] === label)
            && layout.researchPaneHidden);

        await page.evaluate(wavB64 => {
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
                            action: { sources: [{ type: 'url', url: 'https://example.com/source' }] },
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
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);

        // Ordered Gemini setup: Sex -> Accent -> Voice -> Style -> Make 15s built-in sample & save to Sample library.
        await page.click('#voiceConfigDetails > summary');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceConfigDetails')?.open));
        await page.click('#voiceSexMaleBtn');
        await page.selectOption('#generatorTtsAccent', 'british');
        await page.selectOption('#generatorTtsVoice', 'Charon');
        await page.selectOption('#generatorTtsStyle', 'dramatic');
        await page.click('#voiceSampleSourceShortBtn');
        await page.click('#makeVoiceSampleBtn');
        await page.waitForFunction(() => window.__bookSpeechPayloads?.length === 1
            && window.booksController.voiceSamples.length === 1
            && Boolean(document.querySelector('#voiceSampleLibraryList [data-sample-row]')));
        const sampleCheck = await page.evaluate(() => ({
            payload: window.__bookSpeechPayloads[0],
            selectedVoice: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsVoice'))?.value || '',
            savedVoice: JSON.parse(localStorage.getItem('voice-wei:ebook-settings') || '{}').data?.voice || '',
            status: document.querySelector('#voiceSampleStatus')?.textContent || '',
            libraryOpen: Boolean(document.querySelector('#voiceSampleLibraryDetails')?.open),
            libraryCount: document.querySelectorAll('#voiceSampleLibraryList [data-sample-row]').length,
            hasUseBtn: Boolean(document.querySelector('#voiceSampleLibraryList [data-sample-action="use"]'))
        }));
        const sampleContent = sampleCheck.payload?.input?.[0]?.content?.[0] || {};
        const sampleStyle = sampleContent?.annotations?.[0]?.style || '';
        report.check('books ordered Gemini setup synthesizes ~15s sample, excludes pace hack, and saves into Sample library',
            sampleCheck.payload?.model === 'gemini-3.8-flash-tts'
            && sampleCheck.payload?.generation_config?.speech_config?.[0]?.voice === 'Charon'
            && sampleCheck.selectedVoice === 'Charon'
            && sampleCheck.savedVoice === 'Charon'
            && String(sampleContent.text || '').includes('Torrenthia')
            && sampleStyle.includes('British RP English accent')
            && sampleStyle.includes('dramatic suspense')
            && !sampleStyle.includes('x pace')
            && sampleCheck.libraryOpen
            && sampleCheck.libraryCount === 1
            && sampleCheck.hasUseBtn
            && sampleCheck.status.includes('Charon'));

        // Start playback via shared MediaPlayer Play button, test seamless internal span advance, then click Ask AI.
        await page.click('.listen-player .mp-play');
        await page.waitForFunction(() => (window.__bookPlayCalls || []).includes('span-0'));

        // Simulate internal span-0 reaching its end: BookChapterSource silently transitions to span-1 without emitting 'ended'.
        const seamlessSpanAdvance = await page.evaluate(() => {
            const audio = /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer'));
            audio.dispatchEvent(new Event('ended'));
            return {
                activeSpanId: window.booksController.chapterSource?.activeSpanId || '',
                audioSpanDataset: audio.dataset.spanId || '',
                virtualTime: window.booksController.chapterSource?.currentTime || 0,
                sourceEndedCount: window.__sourceEndedCount,
                paused: Boolean(window.booksController.chapterSource?.paused),
                playCalls: window.__bookPlayCalls.slice()
            };
        });
        report.check('BookChapterSource advances seamlessly across internal span boundaries without emitting ended',
            seamlessSpanAdvance.activeSpanId === 'span-1'
            && seamlessSpanAdvance.audioSpanDataset === 'span-1'
            && Math.abs(seamlessSpanAdvance.virtualTime - 360) <= 0.1
            && seamlessSpanAdvance.sourceEndedCount === 0
            && !seamlessSpanAdvance.paused
            && seamlessSpanAdvance.playCalls.includes('span-1'));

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
        await page.click('label:has(#speakAiAnswersToggle)');
        await page.evaluate(() => window.__bookQuestionRelease?.());
        await page.waitForFunction(() => document.querySelector('#aiQuestionAnswerText')?.textContent?.includes('Books research flow'));
        await page.waitForFunction(() => window.__bookSpokenAnswers?.length === 1);
        const aiQuestion = await page.evaluate(async () => {
            const payload = window.__bookQuestionPayloads[0] || {};
            const questionIndex = String(payload.input || '').indexOf('Reader question: What does this passage mean?');
            const contextMarker = 'Full text of the current audio context:\n';
            const contextIndex = String(payload.input || '').indexOf(contextMarker);
            const saved = JSON.parse(localStorage.getItem('voice-wei:ebook-settings') || '{}');
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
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
                questionBeforeContext: questionIndex >= 0 && contextIndex > questionIndex,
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
        report.check('books AI Research sends multi-paragraph window, discloses prompt, times request, and honors live speech toggle',
            aiQuestion.researchVisible
            && aiQuestion.context.includes('First paragraph opens the chapter')
            && aiQuestion.context.includes('Second paragraph closes the chapter')
            && aiQuestion.question === 'What does this passage mean?'
            && aiQuestion.answer.includes('Books research flow')
            && aiQuestion.model === 'gpt-6.3-astra'
            && aiQuestion.reasoning === 'high'
            && aiQuestion.toolChoice === 'required'
            && aiQuestion.searchContext === 'high'
            && aiQuestion.contentTypes.includes('text')
            && aiQuestion.contentTypes.includes('image')
            && aiQuestion.imageCount === 6
            && aiQuestion.maxOutputTokens === 12000
            && aiQuestion.questionBeforeContext
            && aiQuestion.spokenAnswers.includes(aiQuestion.answer)
            && aiQuestion.pauseCalls.includes('span-1')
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
            && aiQuestion.finalStatus.includes('GPT-6.3 Astra')
            && aiQuestion.finalStatus.includes('saved')
            && aiQuestion.researchCount === '1'
            && aiQuestion.tabBadge === 'Research (1)'
            && aiQuestion.savedQuestion === aiQuestion.question
            && aiQuestion.savedAnswer === aiQuestion.answer
            && aiQuestion.savedBookText.includes('First paragraph opens the chapter')
            && aiQuestion.savedSourceUrl === 'https://example.com/source'
            && aiQuestion.savedImageUrl === 'https://example.com/research-image.jpg'
            && aiQuestion.savedModelLabel.includes('GPT-6.3 Astra')
            && inFlight.elapsed === '1s'
            && inFlight.status.includes('Sending to OpenAI Responses API')
            && inFlight.requestPreview.includes('POST https://api.openai.com/v1/responses')
            && inFlight.requestPreview.includes('[Full current book context shown separately below'));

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

        // Read view: paragraph click updates reading position, chapter-wide virtual clock updates read-along & jumps across spans.
        await page.click('#tabReadBtn');
        await page.click('#readerView .reader-paragraph[data-char-start]:nth-of-type(2)');
        const clickedReadingOffset = await page.evaluate(() => window.booksController.currentBook?.readingCharOffset || 0);
        await page.evaluate(() => {
            window.booksController.chapterSource.currentTime = 60;
        });
        const readAlong = await page.evaluate(() => getComputedStyle(document.querySelector('.reader-paragraph.current')).getPropertyValue('--read-progress').trim());
        await page.click('.listen-player .mp-half-forward');
        const qForward = await page.evaluate(() => window.booksController.chapterSource?.currentTime || 0);
        await page.evaluate(() => { window.booksController.chapterSource.currentTime = 60; });
        await page.click('.listen-player .mp-half-back');
        const qBack = await page.evaluate(() => window.booksController.chapterSource?.currentTime || 0);
        await page.click('.listen-player .mp-skip[title="Forward 30 seconds"]');
        const plus30 = await page.evaluate(() => window.booksController.chapterSource?.currentTime || 0);
        await page.click('.listen-player .mp-play');
        await page.click('.listen-player .mp-item[title^="Next chapter"]');
        await page.waitForFunction(() => document.querySelector('#audioPlayer')?.dataset.unitId === 'unit-1');
        await page.click('#tabManageBtn');
        await page.waitForSelector('#booksViewManage:not([hidden])');
        const player = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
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
                unitId: document.querySelector('#audioPlayer')?.dataset.unitId,
                spanId: document.querySelector('#audioPlayer')?.dataset.spanId,
                playCalls: window.__bookPlayCalls,
                actions: entries.map(entry => entry.action),
                historyItemCount: document.querySelectorAll('#historyList .history-item').length
            };
        });
        report.check(`books chapter timeline jumps & history (qf=${qForward}, qb=${qBack}, +30=${plus30}, readClick=${clickedReadingOffset})`,
            clickedReadingOffset > 0
            && Math.abs(qForward - 660) <= 1 && Math.abs(qBack - 30) <= 0.5
            && Math.abs(plus30 - 60) <= 0.5
            && player.unitId === 'unit-1' && player.spanId === 'span-2'
            && readAlong !== '' && readAlong !== '0%'
            && player.playCalls.includes('span-2') && player.historyItemCount >= 5
            && ['ai-question', 'quadratic-forward', 'quadratic-back', 'forward-30', 'switch-unit']
                .every(action => player.actions.includes(action)));

        // Decoded MP3 duration update calibrates generated accounting (180 -> 417 on span-2 => total 360 + 360 + 417 = 1137).
        await page.evaluate(() => {
            Object.defineProperty(HTMLMediaElement.prototype, 'duration', { configurable: true, get() { return 417; } });
            document.querySelector('#audioPlayer')?.dispatchEvent(new Event('loadedmetadata'));
        });
        await page.waitForFunction(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const span = await new Promise((resolve, reject) => {
                const req = db.transaction('audioSpans', 'readonly').objectStore('audioSpans').get('book-suite-generated:span-2');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return span?.durationSec === 417 && span?.durationVerified === true;
        });
        const actualDuration = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const book = await new Promise((resolve, reject) => {
                const req = db.transaction('books', 'readonly').objectStore('books').get('book-suite-generated');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return book.generatedDurationSec;
        });
        report.check(`books persist verified decoded MP3 duration (actualDuration=${actualDuration})`, actualDuration === 1137);

        // Merged MP3 download utility strips duplicate ID3v2 headers cleanly across spans.
        const mergeCheck = await page.evaluate(async () => {
            const id3A = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 4, 1, 2, 3, 4, 0xff, 0xfb, 0x90, 0x00]);
            const id3B = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 4, 5, 6, 7, 8, 0xff, 0xfb, 0x90, 0x01]);
            const merged = await BooksTts.mergeMp3Blobs([new Blob([id3A], { type: 'audio/mpeg' }), new Blob([id3B], { type: 'audio/mpeg' })]);
            const bytes = new Uint8Array(await merged.arrayBuffer());
            return { type: merged.type, bytes: Array.from(bytes) };
        });
        report.check('BooksTts.mergeMp3Blobs keeps leading MP3 frames and strips internal ID3 tags cleanly',
            mergeCheck.type === 'audio/mpeg'
            && mergeCheck.bytes.join(',') === [0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 4, 1, 2, 3, 4, 0xff, 0xfb, 0x90, 0x00, 0xff, 0xfb, 0x90, 0x01].join(','));

        await page.click('#tabReadBtn');
        const automaticScrollCalls = await page.evaluate(() => window.__bookScrollCalls.slice());
        await page.click('#goToPlayingSectionBtn');
        await page.click('#goToLatestReadBtn');
        const explicitScrollCalls = await page.evaluate(() => window.__bookScrollCalls.slice());
        report.check('books never auto-scroll the window and expose explicit reader jumps',
            automaticScrollCalls.length === 0
            && explicitScrollCalls.length === 2
            && explicitScrollCalls[1] === 'reader-unit-0');

        // Switching to a single-unit unsubdivided book clears stale MP3, shows single-book clock, and hides chapter prev/next items.
        await page.click('#backToLibraryBtn');
        await page.waitForFunction(() => !document.querySelector('.books-shell')?.classList.contains('book-open'));
        await page.click('.saved-book-item[data-book-id="book-suite-generated-two"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        const clearedBeforeSecondPlay = await page.evaluate(() => {
            const audio = /** @type {HTMLAudioElement | null} */ (document.querySelector('#audioPlayer'));
            return Boolean(audio?.paused) && !['span-0', 'span-1', 'span-2'].includes(audio?.dataset.spanId || '');
        });
        await page.click('.listen-player .mp-play');
        await page.waitForFunction(() => (window.__bookPlayCalls || []).includes('span-b0'));
        const switchedBook = await page.evaluate(() => ({
            spanId: document.querySelector('#audioPlayer')?.dataset.spanId,
            playerNow: document.querySelector('#playerNow')?.textContent || '',
            hiddenItemButtons: Array.from(document.querySelectorAll('.listen-player .mp-item')).filter(el => /** @type {HTMLElement} */ (el).hidden).length
        }));
        report.check('books clear stale MP3 on book switch and format single-unit book clock cleanly',
            clearedBeforeSecondPlay && switchedBook.spanId === 'span-b0'
            && switchedBook.playerNow.startsWith('Played ') && switchedBook.playerNow.includes('Aoede')
            && switchedBook.hiddenItemButtons === 2);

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

    // 6. Repeated +15 min extends queue cleanly without duplicating offsets or leaving character gaps.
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
        await page.evaluate(wavB64 => {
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
            while (document.querySelector('#generationStatus')?.textContent !== 'Generation complete') {
                if (Date.now() > deadline) throw new Error('timed out draining speech queue');
                for (const release of window.__speechReleases.splice(0)) release();
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        });
        const enqueue = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const spans = await new Promise((resolve, reject) => {
                const req = db.transaction('audioSpans', 'readonly').objectStore('audioSpans').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            const byUnit = id => spans.filter(s => s.unitId === id).sort((a, b) => a.charStart - b.charStart);
            const u0 = byUnit('unit-0');
            const u1 = byUnit('unit-1');
            const contiguous = list => list.every((s, idx) => idx === 0 || s.charStart >= list[idx - 1].charEnd);
            return {
                requests: (window.__bookSpeechPayloads || []).length,
                u0Count: u0.length,
                u1Count: u1.length,
                u0Start: u0[0]?.charStart ?? -1,
                u0Contiguous: contiguous(u0),
                u1Contiguous: contiguous(u1),
                u0CoverEnd: u0[u0.length - 1]?.charEnd || 0,
                u0TotalLen: window.booksController.units[0]?.text.length || 0
            };
        });
        report.check(`books repeated +15 min extends queue contiguously without gaps or duplicates (${JSON.stringify(enqueue)})`,
            queuedStatus.includes('Queued')
            && enqueue.requests >= 7
            && enqueue.u0Count >= 6
            && enqueue.u1Count >= 1
            && enqueue.u0Start === 0
            && enqueue.u0Contiguous && enqueue.u1Contiguous
            && enqueue.u0CoverEnd === enqueue.u0TotalLen);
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
                window.__readerJumpCalls.push(this.id || `${this.getAttribute('data-unit-id')}:${this.getAttribute('data-char-start')}` || 'unknown');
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
        report.check('books keep latest-read and playing audio unit as separate reader jumps',
            playingSection === 'reader-unit-3'
            && latestReadSection === 'reader-unit-0'
            && separateReaderJumps[0] === 'unit-3:0'
            && separateReaderJumps[1] === 'reader-unit-0');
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
        await page.addInitScript(wavB64 => {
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
            return document.querySelector('#generationStatus')?.textContent === 'Generation complete';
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
        report.check(`a Books link saves the page as a single-unit book, opens it and narrates every span (reads ${readUrls.length}, spans ${story?.spans.length}, narrated ${linkedSpeech.length})`,
            readUrls.length === 1 && readUrls[0] === storyUrl
            && linkedSearch === ''
            && linkedBooks.length === 1
            && story?.format === 'web'
            && story.narrateWhenOpen === true
            && story.unitTexts.length === 1
            && story.unitTexts[0].startsWith('A Linked Story\n\nLINKED_STORY_OPENING')
            && story.unitTexts[0].endsWith('LINKED_STORY_ENDING is here.')
            && story.spans.length >= 2
            && story.spansWithAudio === story.spans.length
            && linkedSpeech.length === story.spans.length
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

        await dropLastSpanAudio(page, story?.id);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await page.click(`.saved-book-item[data-book-id="${story?.id}"]`);
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await waitForNarrationDone();
        const resumedSpeech = await speechInputs();
        report.check('a book added by a Books link narrates the tail an interrupted narration left out when reopened',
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
            && afterDelete.spansWithAudio === 0);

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

    // 9. Mobile Chrome (412px) end-to-end: web metabook import, math token-safe synthesis,
    //    dismissible key modal, auto-resume generation, and HTTP 401/400/network error diagnosis.
    {
        const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
        collectErrors(page, 'books-mobile-and-errors', report.errors);
        const rootUrl = 'https://example.test/blog/long-post';
        const mathUrl = 'https://example.test/papers/math-paper';
        const extraUrl = 'https://example.test/papers/extra-note';
        const longTitle = 'A Very Long Blog Archive Title » Extended Multi-Word Technical Edition With Many Words';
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
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const units = await new Promise((resolve, reject) => {
                const req = db.transaction('units', 'readonly').objectStore('units').getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            const ids = ['.listen-bar', '#playFromProgressBtn', '#tocList', '#generateNext15Btn', '#generateAllBtn'];
            const maxRight = Math.max(...ids.map(sel => Math.round(document.querySelector(sel)?.getBoundingClientRect().right || 0)));
            const mathUnit = units.find(u => u.id === 'unit-1');
            const mathSlices = [];
            if (mathUnit) {
                const budget = BooksTts.spanBudgetFor('gemini', false);
                let cursor = 0;
                while (cursor < mathUnit.text.length) {
                    const s = BooksParse.extractSpanSlice(mathUnit.text, cursor, mathUnit.text.length, budget);
                    if (!s) break;
                    mathSlices.push(s);
                    cursor = s.charEnd;
                }
            }
            return {
                status: document.querySelector('#status')?.textContent || '',
                scrollWidth: document.documentElement.scrollWidth,
                maxRight,
                missingKeyBannerVisible: !document.querySelector('#apiKeyMissingBanner')?.hidden,
                generationBarHidden: Boolean(document.querySelector('#generationLiveBar')?.hidden),
                mathSliceCount: mathSlices.length,
                maxMathTokens: Math.max(...mathSlices.map(s => BooksParse.estimateSpeechTokens(s.text))),
                hasControlBytes: units.some(u => /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(u.text))
            };
        });
        report.check(`books web import tracks live link count, fits 412px width, and strips control bytes (scroll=${mobileCheck.scrollWidth}, maxRight=${mobileCheck.maxRight}, maxTok=${mobileCheck.maxMathTokens})`,
            beforeUncheck === 'Submit and build (2 links)'
            && afterUncheck === 'Submit and build (1 link)'
            && mobileCheck.status.includes('contents + 1 linked page')
            && mobileCheck.scrollWidth <= 412
            && mobileCheck.maxRight <= 412
            && mobileCheck.missingKeyBannerVisible
            && mobileCheck.generationBarHidden
            && mobileCheck.mathSliceCount >= 3
            && mobileCheck.maxMathTokens <= 2000
            && !mobileCheck.hasControlBytes);

        await page.click('#tabReadBtn');
        const mobileToolbarPos = await page.evaluate(() => getComputedStyle(document.querySelector('.reader-toolbar')).position);
        await page.click('#tabContentsBtn');
        report.check(`books mobile reader toolbar is non-sticky at 412px (position=${mobileToolbarPos})`,
            mobileToolbarPos === 'static');

        await page.evaluate(wavB64 => {
            window.__mobileTestWavB64 = wavB64;
            window.__mobilePlayCalls = [];
            window.__mobileSpeechMode = 'ok';
            window.__mobileSpeechHits = 0;
            window.__mobileSpeechReleases = [];
            HTMLMediaElement.prototype.play = function () {
                window.__mobilePlayCalls.push(this.dataset.spanId || 'none');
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
        }, TEST_WAV_B64);

        // Play without key opens dismissible overlay; Close dismisses cleanly.
        await page.click('#playFromProgressBtn');
        const noKeyOverlay = await page.evaluate(() => ({
            visible: !document.querySelector('#apiKeyOverlay')?.hidden,
            notice: document.querySelector('#playerNotice')?.textContent || ''
        }));
        await page.click('#closeApiKeyOverlayBtn');
        const dismissedOverlay = await page.evaluate(() => Boolean(document.querySelector('#apiKeyOverlay')?.hidden));
        report.check('books Play without API key shows inline notice and dismissible overlay',
            noKeyOverlay.visible && noKeyOverlay.notice.includes('Gemini 3.8 TTS API key') && dismissedOverlay);

        // Play again, save key -> auto-resumes generation, reveals live bar with Cancel,
        // reveals #listenPlayer on first span, hides duplicate Play button, preserves open disclosure.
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
        await page.click('#voiceConfigDetails > summary');
        await page.evaluate(() => window.__mobileSpeechReleases.shift()?.());
        await page.waitForFunction(() => document.querySelector('#listenPlayer')?.hidden === false);
        const afterFirstSpan = await page.evaluate(() => ({
            listenPlayerVisible: document.querySelector('#listenPlayer')?.hidden === false,
            playBtnHidden: Boolean(document.querySelector('#playFromProgressBtn')?.hidden),
            audioSpanId: document.querySelector('#audioPlayer')?.dataset.spanId || '',
            playCallCount: window.__mobilePlayCalls.length,
            voiceStillOpen: Boolean(document.querySelector('#voiceConfigDetails')?.open),
            missingKeyBannerHidden: Boolean(document.querySelector('#apiKeyMissingBanner')?.hidden)
        }));
        await page.evaluate(async () => {
            const deadline = Date.now() + 10000;
            while (document.querySelector('#generationStatus')?.textContent !== 'Generation complete') {
                if (Date.now() > deadline) throw new Error('timed out draining unit 0');
                while (window.__mobileSpeechReleases.length) window.__mobileSpeechReleases.shift()?.();
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        });
        const afterComplete = await page.evaluate(() => ({
            cancelHidden: Boolean(document.querySelector('#cancelGenerationBtn')?.hidden),
            dismissVisible: !document.querySelector('#dismissGenerationBtn')?.hidden
        }));
        report.check('books Play auto-generates after key save, shows live bar, reveals player on first span, and preserves open disclosure',
            midGen.barVisible && midGen.cancelVisible
            && midGen.status.startsWith('Generating ') && !midGen.status.includes('complete')
            && afterFirstSpan.listenPlayerVisible && afterFirstSpan.playBtnHidden
            && afterFirstSpan.audioSpanId.startsWith('span-')
            && afterFirstSpan.playCallCount >= 1
            && afterFirstSpan.voiceStillOpen
            && afterFirstSpan.missingKeyBannerHidden
            && afterComplete.cancelHidden && afterComplete.dismissVisible);

        // Network failure on unit 1 stops queue after 1 request and displays error banner.
        await page.evaluate(() => {
            window.__mobileSpeechMode = 'network';
            window.__mobileSpeechHits = 0;
        });
        await page.click('.toc-row[data-unit-id="unit-1"] [data-toc-action="generate"]');
        await page.waitForFunction(() => document.querySelector('#generationStatus')?.textContent === 'Generation stopped');
        const networkFail = await page.evaluate(() => ({
            hits: window.__mobileSpeechHits,
            status: document.querySelector('#generationStatus')?.textContent || '',
            errorVisible: !document.querySelector('#generationErrorBox')?.hidden,
            errorText: document.querySelector('#generationErrorBox')?.textContent || '',
            barHasError: Boolean(document.querySelector('#generationLiveBar')?.classList.contains('has-error'))
        }));
        report.check(`books pauses remaining audio on network error and shows visible error banner (hits=${networkFail.hits})`,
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
        await page.click('.toc-row[data-unit-id="unit-1"] [data-toc-action="generate"]');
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

        // HTTP 400 token error reports visibly in live bar.
        await page.evaluate(() => {
            window.__mobileSpeechMode = '400';
            window.__mobileSpeechHits = 0;
        });
        await page.click('.toc-row[data-unit-id="unit-1"] [data-toc-action="generate"]');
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
            && !tokenFail.errorText.includes('Rebuild audio plan')
            && tokenFail.fillHasError);

        await page.close();
    }

    // 10. Engine-native span sizing (Kokoro small vs Gemini large) + on-demand sentence-snapped gap seeking.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-engine-spans-and-seek', report.errors);
        await page.addInitScript(() => localStorage.setItem('voice-wei:api-key:gemini', 'AIza-test-seek'));
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });

        // 10a. Import one plain book and verify Kokoro generates small spans (<= 450 chars) while Gemini generates larger spans (~1400-4200 chars) with zero rebuild step.
        const essayText = Array.from({ length: 180 }, (_, i) =>
            `Paragraph sentence ${String(i).padStart(3, '0')} carries distinct rhythm and eight crisp words.`
        ).join(' ');
        await page.setInputFiles('#fileInput', {
            name: 'engine-native.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from(essayText)
        });
        await page.waitForFunction(() => document.querySelectorAll('.saved-book-item').length === 1);
        await page.click('.saved-book-item[data-book-id]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');

        await page.evaluate(wavB64 => {
            window.__seekPayloads = [];
            window.__seekReleases = [];
            window.__seekGated = false;
            window.__seekPlayCalls = [];
            HTMLMediaElement.prototype.play = function () {
                window.__seekPlayCalls.push(this.dataset.spanId || 'none');
                this.dispatchEvent(new Event('play'));
                return Promise.resolve();
            };
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    const body = JSON.parse(String(init?.body || '{}'));
                    window.__seekPayloads.push(body.input?.[0]?.content?.[0]?.text || '');
                    if (window.__seekGated) {
                        await new Promise((resolve, reject) => {
                            window.__seekReleases.push(resolve);
                            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                        });
                    }
                    return new Response(JSON.stringify({
                        steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }]
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);

        try {
            // Start span #1 with gemini-3.8-flash-lite-tts, release only span #1, cancel during span #2,
            // then switch mid-book to gemini-3.8-flash-tts with ~14k chars still ungenerated.
            await page.evaluate(() => { window.__seekGated = true; });
            await page.click('#voiceConfigDetails > summary');
            await page.selectOption('#generatorTtsModel', 'gemini-3.8-flash-lite-tts');
            await page.click('#generateNext15Btn');
            await page.waitForFunction(() => window.__seekReleases.length === 1);
            await page.evaluate(() => window.__seekReleases.shift()?.());
            await page.waitForFunction(() => window.booksController.audioSpans.some(s => s.audioSettings?.model === 'gemini-3.8-flash-lite-tts')
                && window.__seekReleases.length === 1);
            await page.click('#cancelGenerationBtn');
            await page.waitForFunction(() => !window.booksController.isGenerating);
            await page.evaluate(() => { window.__seekReleases.length = 0; });
            const liteSpan = await page.evaluate(() => {
                const s = window.booksController.audioSpans.find(item => item.audioSettings?.model === 'gemini-3.8-flash-lite-tts');
                return s ? { len: s.charEnd - s.charStart, charEnd: s.charEnd } : null;
            });

            // Switch immediately to gemini-3.8-flash-tts on the very same book -> contiguous span joining + on-demand seek preemption!
            await page.selectOption('#generatorTtsModel', 'gemini-3.8-flash-tts');
            await page.click('#generateAllBtn');
            await page.waitForFunction(() => window.__seekReleases.length === 1);

            // Seek far into the ungenerated ~80% tail while span #2 is in flight!
            const midSeekState = await page.evaluate(() => {
                const tl = window.booksController.unitTimelines.get(window.booksController.units[0].id);
                const midTime = (tl?.totalSec || 100) * 0.8;
                window.booksController.chapterSource.currentTime = midTime;
                const loc = BooksTimeline.timeToLocation(tl, window.booksController.chapterSource.currentTime);
                return {
                    midTime,
                    snappedTime: window.booksController.chapterSource.currentTime,
                    waitingChar: window.booksController.chapterSource.waitingForCharOffset,
                    notice: document.querySelector('#playerNotice')?.textContent || '',
                    locChar: loc.charOffset
                };
            });

            // Resolve in-flight span #2 and wait for the high-priority seek request to fire next!
            await page.evaluate(() => window.__seekReleases.shift()?.());
            await page.waitForFunction(() => window.__seekReleases.length === 1 && window.__seekPayloads.length === 4);
            const seekPreemptedText = await page.evaluate(() => window.__seekPayloads[3] || '');
            // Resolve the high-priority seek span -> must auto-start playback right there!
            await page.evaluate(() => window.__seekReleases.shift()?.());
            await page.waitForFunction(() => window.__seekPlayCalls.length >= 1);
            await page.click('#cancelGenerationBtn');

            const afterSeekReady = await page.evaluate(() => {
                const spans = window.booksController.audioSpans.slice().sort((a, b) => a.charStart - b.charStart);
                const liteSpans = spans.filter(s => s.audioSettings?.model === 'gemini-3.8-flash-lite-tts');
                const lastLite = liteSpans[liteSpans.length - 1];
                const flashLead = spans.find(s => s.audioSettings?.model === 'gemini-3.8-flash-tts');
                const playedSpan = spans.find(s => s.id === document.querySelector('#audioPlayer')?.dataset.spanId);
                return {
                    liteCount: liteSpans.length,
                    flashStartsAtLiteEnd: Boolean(flashLead && lastLite && flashLead.charStart === lastLite.charEnd),
                    flashLen: flashLead ? flashLead.charEnd - flashLead.charStart : 0,
                    activeSpanId: document.querySelector('#audioPlayer')?.dataset.spanId || '',
                    playedStartChar: playedSpan?.charStart ?? -1,
                    waitingCleared: window.booksController.chapterSource?.waitingForCharOffset === null,
                    paused: Boolean(window.booksController.chapterSource?.paused),
                    noOverlap: spans.every((s, idx) => idx === 0 || s.charStart >= spans[idx - 1].charEnd)
                };
            });

            report.check(`multi-model contiguous spans + on-demand seek snaps to sentence start and preempts batch (${JSON.stringify({ liteSpan, afterSeekReady })})`,
                Boolean(liteSpan && liteSpan.len >= 500 && liteSpan.len <= 4800)
                && afterSeekReady.liteCount >= 1
                && afterSeekReady.flashStartsAtLiteEnd
                && afterSeekReady.flashLen >= 1000 && afterSeekReady.flashLen <= 4800
                && afterSeekReady.noOverlap
                && (midSeekState.waitingChar || 0) > 6000
                && midSeekState.notice.startsWith('Generating audio at ')
                && seekPreemptedText.startsWith('Paragraph sentence')
                && afterSeekReady.playedStartChar === midSeekState.waitingChar
                && afterSeekReady.waitingCleared && !afterSeekReady.paused);
        } finally {
            await page.close();
        }
    }

    // 11. IndexedDB v6 -> v7 upgrade replaces legacy chunk stores, and v7 keeps Blobs isolated in write-once stores.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-v7-upgrade-and-blob-isolation', report.errors);
        await page.goto(`${BASE_URL}/index.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.evaluate(async () => {
            await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 6);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    db.createObjectStore('books', { keyPath: 'id' });
                    db.createObjectStore('bookFiles', { keyPath: 'bookId' });
                    db.createObjectStore('sections', { keyPath: 'key' });
                    db.createObjectStore('segments', { keyPath: 'key' });
                    db.createObjectStore('segmentAudio', { keyPath: 'key' });
                    db.createObjectStore('history', { keyPath: 'id' });
                    db.createObjectStore('research', { keyPath: 'id' });
                };
                req.onsuccess = () => { req.result.close(); resolve(undefined); };
                req.onerror = () => reject(req.error);
            });
        });

        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        const upgradeCheck = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const names = Array.from(db.objectStoreNames).sort();
            db.close();
            return { version: db.version, names };
        });

        await seedGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(() => {
            Object.defineProperty(HTMLMediaElement.prototype, 'duration', { configurable: true, get() { return 417; } });
            document.querySelector('#audioPlayer')?.dispatchEvent(new Event('loadedmetadata'));
            window.booksController.lastProgressSavedAt = 0;
            window.booksController.chapterSource.currentTime = 42;
        });
        await page.waitForFunction(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const [book, span] = await Promise.all([
                new Promise((resolve, reject) => {
                    const req = db.transaction('books', 'readonly').objectStore('books').get('book-suite-generated');
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                }),
                new Promise((resolve, reject) => {
                    const req = db.transaction('audioSpans', 'readonly').objectStore('audioSpans').get('book-suite-generated:span-0');
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                })
            ]);
            db.close();
            return Math.abs((book?.listeningTimeSec || 0) - 42) < 1 && span?.durationSec === 417;
        });
        const isolationCheck = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const getOne = (store, key) => new Promise((resolve, reject) => {
                const req = db.transaction(store, 'readonly').objectStore(store).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => reject(req.error);
            });
            const book = await getOne('books', 'book-suite-generated');
            const bookFile = await getOne('bookFiles', 'book-suite-generated');
            const span = await getOne('audioSpans', 'book-suite-generated:span-0');
            const spanAudio = await getOne('spanAudio', 'book-suite-generated:span-0');
            db.close();
            return {
                bookHasBlob: Object.values(book || {}).some(val => val instanceof Blob),
                spanHasBlob: Object.values(span || {}).some(val => val instanceof Blob),
                hasRawFile: bookFile?.rawFile instanceof Blob,
                hasSpanAudioBlob: spanAudio?.blob instanceof Blob
            };
        });
        report.check(`v6 -> v8 upgrade cleanly replaces legacy stores and isolates Blobs from metadata (${JSON.stringify(upgradeCheck)})`,
            upgradeCheck.version === 8
            && upgradeCheck.names.join(',') === 'audioSpans,bookFiles,books,history,research,spanAudio,units,voiceSampleAudio,voiceSamples'
            && !isolationCheck.bookHasBlob && !isolationCheck.spanHasBlob
            && isolationCheck.hasRawFile && isolationCheck.hasSpanAudioBlob);

        // Verify v7 -> v8 upgrade is non-destructive and preserves existing user books while creating sample stores.
        await clearBooksDb(page);
        await page.evaluate(async () => {
            await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 7);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    db.createObjectStore('books', { keyPath: 'id' });
                    db.createObjectStore('bookFiles', { keyPath: 'bookId' });
                    db.createObjectStore('units', { keyPath: 'key' });
                    db.createObjectStore('audioSpans', { keyPath: 'key' });
                    db.createObjectStore('spanAudio', { keyPath: 'key' });
                    db.createObjectStore('history', { keyPath: 'id' });
                    db.createObjectStore('research', { keyPath: 'id' });
                };
                req.onsuccess = () => {
                    const db = req.result;
                    const tx = db.transaction('books', 'readwrite');
                    tx.objectStore('books').put({
                        id: 'v7-preserved-book',
                        schemaVersion: 4,
                        title: 'Preserved V7 Book',
                        author: 'Tester',
                        format: 'txt',
                        fileName: 'preserved.txt',
                        fileType: 'text/plain',
                        fileSize: 100,
                        unitCount: 1,
                        unitKind: 'book',
                        wordCount: 10,
                        charCount: 50,
                        estimatedDurationSec: 4,
                        generatedDurationSec: 0,
                        playedDurationSec: 0,
                        createdAt: '2026-10-01T00:00:00.000Z',
                        updatedAt: '2026-10-01T00:00:00.000Z',
                        lastOpenedAt: '2026-10-01T00:00:00.000Z',
                        archivedAt: '',
                        readingUnitId: 'unit-0',
                        readingCharOffset: 0,
                        listeningUnitId: 'unit-0',
                        listeningCharOffset: 0,
                        listeningTimeSec: 0
                    });
                    tx.oncomplete = () => { db.close(); resolve(undefined); };
                    tx.onerror = () => reject(tx.error);
                };
                req.onerror = () => reject(req.error);
            });
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        const v7ToV8Check = await page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const names = Array.from(db.objectStoreNames).sort();
            const keptBook = await new Promise((resolve, reject) => {
                const req = db.transaction('books', 'readonly').objectStore('books').get('v7-preserved-book');
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return { version: db.version, names, keptTitle: keptBook?.title || '' };
        });
        report.check(`v7 -> v8 upgrade preserves existing books and adds sample library stores (${JSON.stringify(v7ToV8Check)})`,
            v7ToV8Check.version === 8
            && v7ToV8Check.keptTitle === 'Preserved V7 Book'
            && v7ToV8Check.names.includes('voiceSamples')
            && v7ToV8Check.names.includes('voiceSampleAudio'));
        await page.close();
    }

    // 12. Listen-progress history coalescing sums consecutive samples into one row.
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
            const src = window.booksController.chapterSource;
            src._paused = false;
            src.currentTime = 10;
            window.booksController.lastAudioTimeForHistory = 10;
            window.booksController.lastListenHistoryAt = Date.now() - 35000;
            src.currentTime = 35;
            window.booksController.lastListenHistoryAt = Date.now() - 35000;
            src.currentTime = 60;
        });
        await page.waitForFunction(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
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

    // 13. Unexpected close transient reconnect keeps book open, avoids banner, and saves progress.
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
            window.booksController.lastProgressSavedAt = 0;
            window.booksController.chapterSource.currentTime = 77;
        });
        await page.waitForFunction(async () => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const book = await new Promise((resolve, reject) => {
                const req = db.transaction('books', 'readonly').objectStore('books').get('book-suite-generated');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return Math.abs((book?.listeningTimeSec || 0) - 77) < 1;
        });
        const bannerHidden = await page.evaluate(() => Boolean(document.querySelector('#storageRescueBanner')?.hidden));
        report.check('books automatically reconnects after transient IndexedDB close with zero errors or rescue banner', bannerHidden);
        await page.close();
    }

    // 14. Storage wipe while book is open surfaces rescue banner and restores all v7 book stores + audio from memory.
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
            window.booksController.lastProgressSavedAt = 0;
            window.booksController.chapterSource.currentTime = 88;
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
            && restored?.unitCount === 2
            && restored?.spansWithAudio === 3
            && shelfTitle === 'Generated Suite Book');
        await page.close();
    }

    // 15. Best-effort storage warning renders cleanly on 412px phone with zero gray text.
    {
        const page = await browser.newPage({ viewport: { width: 412, height: 900 } });
        collectErrors(page, 'books-best-effort-notice', report.errors);
        await page.addInitScript(() => {
            if (navigator.storage) {
                Object.defineProperty(navigator.storage, 'persisted', { configurable: true, value: async () => false });
                Object.defineProperty(navigator.storage, 'persist', { configurable: true, value: async () => false });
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

    // 16. dev-error-monitor preserves First (#1) error alongside Latest (#N) and collapses repeats.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await page.evaluate(() => { void Promise.reject(new Error('RootCauseErrorAlpha')); });
        await page.waitForSelector('#voiceWeiErrorBanner');
        await page.evaluate(() => { void Promise.reject(new Error('FollowupErrorBeta')); });
        await page.waitForFunction(() => (document.querySelector('#voiceWeiErrorBanner')?.textContent || '').includes('FollowupErrorBeta'));
        const distinctBanner = await page.evaluate(() => document.querySelector('#voiceWeiErrorBanner')?.textContent || '');
        await page.close();

        const repeatPage = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        await repeatPage.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await repeatPage.evaluate(() => { void Promise.reject(new Error('RepeatedErrorGamma')); });
        await repeatPage.waitForSelector('#voiceWeiErrorBanner');
        await repeatPage.evaluate(() => { void Promise.reject(new Error('RepeatedErrorGamma')); });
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

    // 17. In-browser WAV -> MP3 conversion via lamejs, 15s excerpt helper, and legacy multi-provider settings migration.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-mp3-conversion', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:ebook-settings', JSON.stringify({
                v: 1,
                data: { provider: 'elevenlabs', model: 'eleven_v4_turbo', voice: 'JBFqnCBsd6RMkjVDRZzb', speed: 1.25 }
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
            const longChapter = 'The harbor bell rang once in the cold morning fog while sailors carried oak crates across the granite pier. '.repeat(8);
            const excerpt15 = BooksTts.extractFifteenSecondExcerpt(longChapter, 0);
            const openAiMigrated = BooksTts.normalizeSettings({ model: 'gpt-4o-mini-tts', voice: 'alloy' });
            return {
                migrated: {
                    provider: window.booksController.settings.provider,
                    model: window.booksController.settings.model,
                    voice: window.booksController.settings.voice,
                    hasSpeed: Object.prototype.hasOwnProperty.call(window.booksController.settings, 'speed'),
                    hasCustomVoiceId: Object.prototype.hasOwnProperty.call(window.booksController.settings, 'customVoiceId')
                },
                openAiMigrated,
                excerptWords: excerpt15.split(/\s+/).filter(Boolean).length,
                excerptLen: excerpt15.length,
                singleType: singleBlob.type,
                singleSize: singleBytes.length,
                singleMpeg: isMpegFrame(singleBytes),
                multiSize: multiBytes.length,
                multiMpeg: isMpegFrame(multiBytes)
            };
        }, { wavB64: TEST_WAV_B64, junkWavB64: TEST_WAV_JUNK_B64 });
        report.check('books migrates retired OpenAI/multi-provider settings to Gemini, slices ~15s excerpts, and converts RIFF WAV to MP3 frames',
            mp3Check.migrated.provider === 'gemini'
            && mp3Check.migrated.model === 'gemini-3.8-flash-tts'
            && mp3Check.migrated.voice === 'Kore'
            && !mp3Check.migrated.hasSpeed && !mp3Check.migrated.hasCustomVoiceId
            && mp3Check.openAiMigrated.provider === 'gemini' && mp3Check.openAiMigrated.voice === 'Kore'
            && mp3Check.excerptWords >= 20 && mp3Check.excerptWords <= 45 && mp3Check.excerptLen <= 270
            && mp3Check.singleType === 'audio/mpeg' && mp3Check.singleMpeg
            && mp3Check.multiMpeg && mp3Check.multiSize > mp3Check.singleSize);
        await page.close();
    }

    // 18. Gemini-only TTS API contract: chunk splitting, speech_metadata annotations, both Flash/Lite models, and API key store.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-gemini-api-contract', report.errors);
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        const gemCheck = await page.evaluate(async wavB64 => {
            const requests = [];
            const originalFetch = window.fetch.bind(window);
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
                return originalFetch(input, init);
            };

            const longText = 'Sentence one has clear rhythm and balanced cadence across the long harbor chapter. '.repeat(75);
            const flashRes = await BooksTts.synthesizeToMp3(longText, {
                provider: 'gemini',
                model: 'gemini-3.8-flash-tts',
                voice: 'Charon',
                accent: 'australian',
                style: 'dramatic',
                instructions: 'Crisp pauses on dialogue.',
                speakAiAnswers: false
            }, { apiKey: 'AIza-flash-key' });
            const liteRes = await BooksTts.synthesizeToMp3('Short line.', {
                provider: 'gemini',
                model: 'gemini-3.8-flash-lite-tts',
                voice: 'Kore',
                accent: 'default',
                style: 'audiobook',
                instructions: '',
                speakAiAnswers: false
            }, { apiKey: 'AIza-lite-key' });
            const flashBytes = new Uint8Array(await flashRes.blob.arrayBuffer());
            const auAccent = BooksTts.accentFor('australian');
            return {
                providerIds: BooksTts.providers().map(p => p.id),
                auLanguageCode: auAccent.languageCode,
                requests,
                flashChunks: flashRes.chunks,
                flashConverted: flashRes.convertedFrom,
                flashMpeg: flashBytes[0] === 0xff && (flashBytes[1] & 0xe0) === 0xe0,
                liteModel: requests[requests.length - 1]?.body?.model || ''
            };
        }, TEST_WAV_B64);

        const flashReq = gemCheck.requests[0];
        const flashStyle = flashReq?.body?.input?.[0]?.content?.[0]?.annotations?.[0]?.style || '';
        report.check('books enforces Gemini-only contract with chunking, speech_metadata annotations, and WAV -> MP3 encoding',
            gemCheck.providerIds.join(',') === 'gemini'
            && gemCheck.auLanguageCode === 'en-AU'
            && gemCheck.flashChunks >= 2
            && flashReq?.headers['x-goog-api-key'] === 'AIza-flash-key'
            && flashReq?.body?.generation_config?.speech_config?.[0]?.voice === 'Charon'
            && flashStyle.includes('Australian English accent')
            && flashStyle.includes('dramatic suspense')
            && flashStyle.includes('Crisp pauses on dialogue.')
            && !flashStyle.includes('x pace')
            && gemCheck.flashConverted === 'wav' && gemCheck.flashMpeg
            && gemCheck.liteModel === 'gemini-3.8-flash-lite-tts');
        await page.close();
    }

    // 19. Sex + Accent filtered Google Voice Library fetch + Gemini Voice Design inheriting Sex & Accent + sample capture + reload persistence.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-catalog-and-design', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-design-test');
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedTocReaderBook(page);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-toc-reader"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(wavB64 => {
            window.__catalogUrls = [];
            window.__designedPayloads = [];
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init = {}) => {
                const url = typeof input === 'string' ? input : input.url;
                const method = (init.method || 'GET').toUpperCase();
                if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/voices?') && method === 'GET') {
                    window.__catalogUrls.push(url);
                    return new Response(JSON.stringify({
                        voices: [
                            { id: 'au-male-1', display_name: 'Lachlan', language_code: 'en-AU', accent: 'Australian', gender: 'male', persona: 'Warm Sydney narrator' }
                        ]
                    }), { status: 200 });
                }
                if (url === 'https://generativelanguage.googleapis.com/v1beta/voices' && method === 'POST') {
                    window.__designedPayloads.push(JSON.parse(String(init.body || '{}')));
                    return new Response(JSON.stringify({
                        id: 'voices/custom-au-male-1',
                        display_name: 'Outback Historian',
                        language_code: 'en-AU',
                        sample_audio: { mime_type: 'audio/wav', data: wavB64 }
                    }), { status: 200 });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);

        await page.click('#voiceConfigDetails > summary');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceConfigDetails')?.open));
        await page.click('#voiceSexMaleBtn');
        await page.selectOption('#generatorTtsAccent', 'australian');
        await page.click('#loadProviderVoicesBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#generatorTtsVoice option[value="au-male-1"]')));

        await page.click('#geminiVoiceDesignDetails > summary');
        await page.fill('#geminiDesignName', 'Outback Historian');
        await page.fill('#geminiDesignPrompt', 'Warm middle-aged Australian male historian reading calmly');
        await page.click('#createGeminiVoiceBtn');
        await page.waitForFunction(() => /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsVoice'))?.value === 'voices/custom-au-male-1'
            && window.booksController.voiceSamples.length === 1);
        const designResult = await page.evaluate(() => ({
            catalogUrls: window.__catalogUrls,
            designedPayload: window.__designedPayloads[0],
            voiceOptions: Array.from(document.querySelectorAll('#generatorTtsVoice option')).map(o => o.value),
            sampleVoiceLabel: window.booksController.voiceSamples[0]?.voiceLabel || ''
        }));

        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-toc-reader"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.click('#voiceConfigDetails > summary');
        const persistedVoice = await page.evaluate(() => ({
            voice: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsVoice'))?.value || '',
            maleSelected: Boolean(document.querySelector('#voiceSexMaleBtn')?.classList.contains('selected')),
            accent: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsAccent'))?.value || '',
            sampleCount: window.booksController.voiceSamples.length
        }));

        report.check('books loads Sex+Accent filtered Google library voices and persists Voice Design inheriting Sex & Accent plus sample preview',
            designResult.catalogUrls.some(u => u.includes('language_code=en-AU') && u.includes('gender=male'))
            && designResult.voiceOptions.includes('au-male-1')
            && !designResult.voiceOptions.includes('Kore')
            && designResult.designedPayload?.voice?.type === 'prompted'
            && designResult.designedPayload?.voice?.gender === 'male'
            && designResult.designedPayload?.voice?.language_code === 'en-AU'
            && designResult.designedPayload?.voice?.prompted?.input.includes('Australian male historian')
            && designResult.sampleVoiceLabel.includes('Outback Historian')
            && persistedVoice.voice === 'voices/custom-au-male-1'
            && persistedVoice.maleSelected
            && persistedVoice.accent === 'australian'
            && persistedVoice.sampleCount === 1);
        await page.close();
    }

    // 20. Persistent 15s Sample Library: shelf & open-book access, reload survival, non-overlapping playback, Use this voice, and Delete.
    {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-sample-library', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-sample-library-test');
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });

        await page.evaluate(wavB64 => {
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
            window.__sampleReqBodies = [];
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    window.__sampleReqBodies.push(JSON.parse(String(init?.body || '{}')));
                    return new Response(JSON.stringify({ steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }] }), { status: 200 });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);

        // On Bookshelf: Samples button opens Sample library; make built-in 15s Male Australian Charon sample.
        await page.click('#openShelfSamplesBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceSampleLibraryDetails')?.open));
        const shelfSourceDisabled = await page.evaluate(() => Boolean(/** @type {HTMLButtonElement | null} */ (document.querySelector('#voiceSampleSourceBookBtn'))?.disabled));

        await page.click('#openShelfVoiceBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceConfigDetails')?.open));
        await page.click('#voiceSexMaleBtn');
        await page.selectOption('#generatorTtsAccent', 'australian');
        await page.selectOption('#generatorTtsVoice', 'Charon');
        await page.click('#makeVoiceSampleBtn');
        await page.waitForFunction(() => window.booksController.voiceSamples.length === 1);

        // Open book -> source defaults to Book excerpt (~15s); switch to Female British Aoede and make second sample.
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.click('#voiceSexFemaleBtn');
        await page.selectOption('#generatorTtsAccent', 'british');
        await page.selectOption('#generatorTtsVoice', 'Aoede');
        await page.click('#makeVoiceSampleBtn');
        await page.waitForFunction(() => window.booksController.voiceSamples.length === 2);

        // Verify chapter vs library playback non-overlap.
        await page.click('.listen-player .mp-play');
        const bookPlayingBefore = await page.evaluate(() => !window.booksController.chapterSource?.paused);
        const charonId = await page.evaluate(() => window.booksController.voiceSamples.find(s => s.settings.voice === 'Charon')?.id || '');
        await page.click(`[data-sample-action="play"][data-sample-id="${charonId}"]`);
        const overlapCheck = await page.evaluate(() => ({
            bookSourcePaused: Boolean(window.booksController.chapterSource?.paused),
            bookAudioPaused: /** @type {HTMLAudioElement} */ (document.querySelector('#audioPlayer')).paused,
            playingId: window.booksController.sampleLibraryPlayingId
        }));

        // Reload page -> both samples survive in IndexedDB and appear from Bookshelf or Open Book.
        await page.reload({ waitUntil: 'load' });
        await page.evaluate(wavB64 => {
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    return new Response(JSON.stringify({ steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }] }), { status: 200 });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);
        await page.waitForFunction(() => window.booksController.voiceSamples.length === 2);
        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.click('#voiceSampleLibraryDetails > summary');
        const loadedRows = await page.evaluate(() => document.querySelectorAll('#voiceSampleLibraryList [data-sample-row]').length);

        // Use this voice on Charon Australian sample -> switches active Sex/Accent/Voice and raises mismatch banner.
        await page.click(`[data-sample-action="use"][data-sample-id="${charonId}"]`);
        const afterUse = await page.evaluate(cid => ({
            voice: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsVoice'))?.value || '',
            accent: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsAccent'))?.value || '',
            maleSelected: Boolean(document.querySelector('#voiceSexMaleBtn')?.classList.contains('selected')),
            mismatchVisible: !document.querySelector('#voiceMismatchBanner')?.hidden,
            activeRow: Boolean(document.querySelector(`[data-sample-row="${cid}"]`)?.classList.contains('is-active-settings')),
            libraryStopped: window.booksController.sampleLibraryPlayingId === null
        }), charonId);

        // Delete Aoede sample -> count becomes 1 and stays 1 across reload.
        const aoedeId = await page.evaluate(() => window.booksController.voiceSamples.find(s => s.settings.voice === 'Aoede')?.id || '');
        await page.click(`[data-sample-action="delete"][data-sample-id="${aoedeId}"]`);
        await page.waitForFunction(() => window.booksController.voiceSamples.length === 1);
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => window.booksController.voiceSamples.length === 1);
        const countAfterDeleteReload = await page.evaluate(() => document.querySelectorAll('#voiceSampleLibraryList [data-sample-row]').length);

        report.check('books persistent 15s Sample Library survives reloads, prevents audio overlap, restores via Use this voice, and deletes cleanly',
            shelfSourceDisabled
            && bookPlayingBefore
            && overlapCheck.bookSourcePaused && overlapCheck.bookAudioPaused && overlapCheck.playingId === charonId
            && loadedRows === 2
            && afterUse.voice === 'Charon' && afterUse.accent === 'australian' && afterUse.maleSelected
            && afterUse.mismatchVisible && afterUse.activeRow && afterUse.libraryStopped
            && countAfterDeleteReload === 1);
        await page.close();
    }

    // 21. Voice mismatch notice appears when settings diverge from generated audio and Regenerate chapter updates audio.
    {
        const mp3B64 = await getValidMp3Base64(await (async () => {
            const tmp = await browser.newPage();
            await tmp.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
            await getValidMp3Base64(tmp);
            await tmp.close();
            return tmp;
        })()).catch(() => cachedValidMp3B64);

        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(page, 'books-voice-mismatch-regen', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-mismatch-test');
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await page.evaluate(async b64 => {
            const bin = atob(b64 || '');
            const mp3Bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) mp3Bytes[i] = bin.charCodeAt(i);
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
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
                schemaVersion: 4,
                title: 'Mismatch Test Book',
                author: 'Suite',
                format: 'txt',
                fileName: 'mismatch.txt',
                fileType: 'text/plain',
                fileSize: 40,
                unitCount: 2,
                unitKind: 'chapter',
                wordCount: 6,
                charCount: 34,
                estimatedDurationSec: 60,
                generatedDurationSec: 30,
                playedDurationSec: 0,
                createdAt: now,
                updatedAt: now,
                lastOpenedAt: now,
                archivedAt: '',
                readingUnitId: 'unit-0',
                readingCharOffset: 0,
                listeningUnitId: 'unit-0',
                listeningCharOffset: 0,
                listeningTimeSec: 0,
                narrateWhenOpen: false
            });
            await put('bookFiles', { bookId: 'book-suite-mismatch', rawFile: new Blob(['x']) });
            await put('units', {
                key: 'book-suite-mismatch:unit-0', bookId: 'book-suite-mismatch', id: 'unit-0',
                orderIndex: 0, kind: 'chapter', title: 'Chapter 1', text: 'Chapter one line.', html: '',
                charStart: 0, charEnd: 17, wordCount: 3, estimatedDurationSec: 30, markers: []
            });
            await put('units', {
                key: 'book-suite-mismatch:unit-1', bookId: 'book-suite-mismatch', id: 'unit-1',
                orderIndex: 1, kind: 'chapter', title: 'Chapter 2', text: 'Chapter two line.', html: '',
                charStart: 17, charEnd: 34, wordCount: 3, estimatedDurationSec: 30, markers: []
            });
            await put('audioSpans', {
                key: 'book-suite-mismatch:span-0', bookId: 'book-suite-mismatch', id: 'span-0', unitId: 'unit-0',
                charStart: 0, charEnd: 17, wordCount: 3, durationSec: 30, durationVerified: false,
                audioSize: mp3Bytes.length, generatedAt: now, audioSettings: matchingSettings
            });
            await put('spanAudio', { key: 'book-suite-mismatch:span-0', bookId: 'book-suite-mismatch', blob: new Blob([mp3Bytes], { type: 'audio/mpeg' }) });
            db.close();
        }, cachedValidMp3B64 || mp3B64);
        await page.reload({ waitUntil: 'load' });
        await page.click('.saved-book-item[data-book-id="book-suite-mismatch"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.evaluate(wavB64 => {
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
        await page.waitForFunction(() => window.booksController.audioSpans.some(s => s.unitId === 'unit-0' && s.audioSettings?.accent === 'irish'));
        await page.waitForFunction(() => document.querySelector('#voiceMismatchBanner')?.hidden === true);
        const regenCheck = await page.evaluate(() => ({
            count: window.__regenPayloads.length,
            style: window.__regenPayloads[0]?.input?.[0]?.content?.[0]?.annotations?.[0]?.style || '',
            spanAccent: window.booksController.audioSpans.find(s => s.unitId === 'unit-0')?.audioSettings?.accent || ''
        }));

        report.check('books detects voice mismatch and regenerates unit with updated settings',
            initialBannerHidden
            && !divergedBanner.hidden
            && regenCheck.count === 1
            && regenCheck.style.includes('Irish English accent')
            && regenCheck.spanAccent === 'irish');
        // 22. Discoverability (shelf/settings/workspace shortcuts, mobile width), gender/accent sampling,
        // non-overlapping rapid sample taps, filtered Gemini catalog, and partial/TOC/mismatch regeneration.
        await page.close();
    }

    {
        const mp3B64 = cachedValidMp3B64 || await (async () => {
            const tmp = await browser.newPage();
            await tmp.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
            const b64 = await getValidMp3Base64(tmp);
            await tmp.close();
            return b64;
        })();

        // Mobile viewport test for shelf/settings/workspace shortcuts, zero overflow, Sex filter,
        // cancellable sample generation, book excerpt 15s sample, and filtered Gemini GET /v1beta/voices.
        const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
        collectErrors(page, 'books-voice-discoverability-and-accents', report.errors);
        await page.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-discover-test');
        });
        await page.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(page);
        await page.reload({ waitUntil: 'load' });
        await seedGeneratedBook(page);
        await page.reload({ waitUntil: 'load' });

        await page.click('#openShelfVoiceBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceConfigDetails')?.open));
        const shelfOpenScroll = await page.evaluate(() => ({
            open: Boolean(document.querySelector('#voiceConfigDetails')?.open),
            scrollWidth: document.documentElement.scrollWidth,
            bookSourceDisabled: Boolean(/** @type {HTMLButtonElement | null} */ (document.querySelector('#voiceSampleSourceBookBtn'))?.disabled)
        }));
        await page.click('#voiceConfigDetails > summary');
        await page.waitForFunction(() => !document.querySelector('#voiceConfigDetails')?.open);

        await page.click('#settingsBtn');
        await page.waitForSelector('#settingsPanel:not([hidden])');
        await page.click('#openSettingsVoiceBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceConfigDetails')?.open)
            && Boolean(document.querySelector('#settingsPanel')?.hidden));

        await page.click('.saved-book-item[data-book-id="book-suite-generated"]');
        await page.waitForSelector('#bookWorkspace:not([hidden])');
        await page.click('#tabReadBtn');
        await page.click('#voiceConfigDetails > summary');
        await page.click('#openWorkspaceVoiceBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#voiceConfigDetails')?.open));

        await page.evaluate(wavB64 => {
            window.__samplePayloads = [];
            window.__catalogUrls = [];
            window.__playedSampleIds = [];
            const pausedState = new WeakMap();
            Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
                configurable: true,
                get() { return pausedState.has(this) ? pausedState.get(this) : true; }
            });
            HTMLMediaElement.prototype.play = function () {
                pausedState.set(this, false);
                if (window.booksController.sampleLibraryPlayingId) {
                    window.__playedSampleIds.push(window.booksController.sampleLibraryPlayingId);
                }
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
                if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/voices?') && (init?.method || 'GET').toUpperCase() === 'GET') {
                    window.__catalogUrls.push(url);
                    return new Response(JSON.stringify({
                        voices: [
                            { id: 'au-male-1', display_name: 'Jacko', language_code: 'en-AU', accent: 'Australian', gender: 'male', persona: 'Laid-back Australian narrator' }
                        ]
                    }), { status: 200 });
                }
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    const body = JSON.parse(String(init?.body || '{}'));
                    window.__samplePayloads.push(body);
                    const voice = body?.generation_config?.speech_config?.[0]?.voice || '';
                    if (voice === 'Orus' && !window.__firstSampleAborted) {
                        window.__firstSampleAborted = true;
                        await new Promise((_resolve, reject) => {
                            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                        });
                    }
                    return new Response(JSON.stringify({ steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }] }), { status: 200 });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);

        // Step 1: Male filters Voice dropdown to Male only; Stop cancels in-flight Orus without saving.
        await page.click('#voiceSexMaleBtn');
        const maleOptions = await page.evaluate(() => Array.from(document.querySelectorAll('#generatorTtsVoice option')).map(o => o.value));
        await page.selectOption('#generatorTtsVoice', 'Orus');
        await page.click('#makeVoiceSampleBtn');
        await page.waitForFunction(() => !document.querySelector('#stopVoiceSampleBtn')?.hidden);
        await page.click('#stopVoiceSampleBtn');
        await page.waitForFunction(() => (document.querySelector('#voiceSampleStatus')?.textContent || '').includes('stopped')
            && window.booksController.voiceSamples.length === 0);

        // Step 2 & 3 & 5: Australian accent + Puck + Book excerpt -> Make 15s sample saves and plays.
        await page.selectOption('#generatorTtsAccent', 'australian');
        await page.selectOption('#generatorTtsVoice', 'Puck');
        await page.click('#voiceSampleSourceBookBtn');
        await page.click('#makeVoiceSampleBtn');
        await page.waitForFunction(() => window.booksController.voiceSamples.length === 1 && window.__playedSampleIds.length === 1);

        // Filtered Gemini GET /v1beta/voices fetch inherits Sex (male) + Accent (en-AU).
        await page.click('#loadProviderVoicesBtn');
        await page.waitForFunction(() => Boolean(document.querySelector('#generatorTtsVoice option[value="au-male-1"]')));

        await page.evaluate(installGrayTextScan);
        const mobileVoiceState = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            grayHits: window.__scanGrayText(),
            playedCount: window.__playedSampleIds.length,
            accentPayloadStyle: window.__samplePayloads[window.__samplePayloads.length - 1]?.input?.[0]?.content?.[0]?.annotations?.[0]?.style || '',
            accentPayloadText: window.__samplePayloads[window.__samplePayloads.length - 1]?.input?.[0]?.content?.[0]?.text || '',
            accentSelectValue: /** @type {HTMLSelectElement | null} */ (document.querySelector('#generatorTtsAccent'))?.value || '',
            catalogUrls: window.__catalogUrls,
            auOptionLabel: document.querySelector('#generatorTtsVoice option[value="au-male-1"]')?.textContent?.trim() || ''
        }));

        report.check(`books ordered mobile (412px) shortcuts, Sex filter, cancellable 15s sample, book excerpt, zero gray text, and filtered Google library work (${JSON.stringify({ grayHits: mobileVoiceState.grayHits })})`,
            shelfOpenScroll.open
            && shelfOpenScroll.scrollWidth <= 412
            && shelfOpenScroll.bookSourceDisabled
            && mobileVoiceState.scrollWidth <= 412
            && mobileVoiceState.grayHits.length === 0
            && maleOptions.includes('Charon')
            && !maleOptions.includes('Kore')
            && mobileVoiceState.playedCount === 1
            && mobileVoiceState.accentSelectValue === 'australian'
            && mobileVoiceState.accentPayloadStyle.includes('Australian English accent')
            && mobileVoiceState.accentPayloadText.includes('First paragraph opens the chapter')
            && mobileVoiceState.catalogUrls.some(u => u.includes('language_code=en-AU') && u.includes('gender=male') && u.includes('page_size=200'))
            && mobileVoiceState.auOptionLabel === 'Jacko (Australian, M)');
        await page.close();

        // Partial regeneration (Regenerate 15 min), TOC Regen, Regenerate all generated, and missing-key safety.
        const regenPage = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        collectErrors(regenPage, 'books-partial-and-toc-regen', report.errors);
        await regenPage.addInitScript(() => {
            localStorage.setItem('voice-wei:api-key:gemini', 'AIza-regen-suite');
        });
        await regenPage.goto(`${BASE_URL}/ebook.html`, { waitUntil: 'load' });
        await clearBooksDb(regenPage);
        await regenPage.reload({ waitUntil: 'load' });
        await regenPage.evaluate(async b64 => {
            const bin = atob(b64 || '');
            const mp3Bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) mp3Bytes[i] = bin.charCodeAt(i);
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('voice-wei-books', 8);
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
            const oldSettings = BooksTts.normalizeSettings({});
            const ch1Part1 = 'First span opens chapter one clearly. ';
            const ch1Part2 = 'Second span continues chapter one steadily. ';
            const ch1Part3 = 'Third span finishes chapter one cleanly.';
            const ch1Text = ch1Part1 + ch1Part2 + ch1Part3;
            const ch2Text = 'Chapter two already generated text.';
            const ch3Text = 'Chapter three untouched text.';
            await put('books', {
                id: 'book-suite-partial-regen',
                schemaVersion: 4,
                title: 'Partial Regen Book',
                author: 'Suite',
                format: 'txt',
                fileName: 'partial-regen.txt',
                fileType: 'text/plain',
                fileSize: 120,
                unitCount: 3,
                unitKind: 'chapter',
                wordCount: 26,
                charCount: ch1Text.length + ch2Text.length + ch3Text.length,
                estimatedDurationSec: 3600,
                generatedDurationSec: 3120,
                playedDurationSec: 0,
                createdAt: now,
                updatedAt: now,
                lastOpenedAt: now,
                archivedAt: '',
                readingUnitId: 'unit-0',
                readingCharOffset: 0,
                listeningUnitId: 'unit-0',
                listeningCharOffset: 0,
                listeningTimeSec: 0,
                narrateWhenOpen: false
            });
            await put('bookFiles', { bookId: 'book-suite-partial-regen', rawFile: new Blob(['x']) });
            await put('units', {
                key: 'book-suite-partial-regen:unit-0', bookId: 'book-suite-partial-regen', id: 'unit-0',
                orderIndex: 0, kind: 'chapter', title: 'Chapter 1', text: ch1Text, html: '',
                charStart: 0, charEnd: ch1Text.length, wordCount: 18, estimatedDurationSec: 2520, markers: []
            });
            await put('units', {
                key: 'book-suite-partial-regen:unit-1', bookId: 'book-suite-partial-regen', id: 'unit-1',
                orderIndex: 1, kind: 'chapter', title: 'Chapter 2', text: ch2Text, html: '',
                charStart: ch1Text.length, charEnd: ch1Text.length + ch2Text.length, wordCount: 5, estimatedDurationSec: 600, markers: []
            });
            await put('units', {
                key: 'book-suite-partial-regen:unit-2', bookId: 'book-suite-partial-regen', id: 'unit-2',
                orderIndex: 2, kind: 'chapter', title: 'Chapter 3', text: ch3Text, html: '',
                charStart: ch1Text.length + ch2Text.length, charEnd: ch1Text.length + ch2Text.length + ch3Text.length, wordCount: 4, estimatedDurationSec: 600, markers: []
            });
            await put('audioSpans', {
                key: 'book-suite-partial-regen:span-0', bookId: 'book-suite-partial-regen', id: 'span-0', unitId: 'unit-0',
                charStart: 0, charEnd: ch1Part1.length, wordCount: 6, durationSec: 960, durationVerified: false,
                audioSize: mp3Bytes.length, generatedAt: now, audioSettings: oldSettings
            });
            await put('spanAudio', { key: 'book-suite-partial-regen:span-0', bookId: 'book-suite-partial-regen', blob: new Blob([mp3Bytes], { type: 'audio/mpeg' }) });
            await put('audioSpans', {
                key: 'book-suite-partial-regen:span-1', bookId: 'book-suite-partial-regen', id: 'span-1', unitId: 'unit-0',
                charStart: ch1Part1.length, charEnd: ch1Part1.length + ch1Part2.length, wordCount: 6, durationSec: 960, durationVerified: false,
                audioSize: mp3Bytes.length, generatedAt: now, audioSettings: oldSettings
            });
            await put('spanAudio', { key: 'book-suite-partial-regen:span-1', bookId: 'book-suite-partial-regen', blob: new Blob([mp3Bytes], { type: 'audio/mpeg' }) });
            await put('audioSpans', {
                key: 'book-suite-partial-regen:span-2', bookId: 'book-suite-partial-regen', id: 'span-2', unitId: 'unit-0',
                charStart: ch1Part1.length + ch1Part2.length, charEnd: ch1Text.length, wordCount: 6, durationSec: 600, durationVerified: false,
                audioSize: mp3Bytes.length, generatedAt: now, audioSettings: oldSettings
            });
            await put('spanAudio', { key: 'book-suite-partial-regen:span-2', bookId: 'book-suite-partial-regen', blob: new Blob([mp3Bytes], { type: 'audio/mpeg' }) });
            await put('audioSpans', {
                key: 'book-suite-partial-regen:span-3', bookId: 'book-suite-partial-regen', id: 'span-3', unitId: 'unit-1',
                charStart: 0, charEnd: ch2Text.length, wordCount: 5, durationSec: 600, durationVerified: false,
                audioSize: mp3Bytes.length, generatedAt: now, audioSettings: oldSettings
            });
            await put('spanAudio', { key: 'book-suite-partial-regen:span-3', bookId: 'book-suite-partial-regen', blob: new Blob([mp3Bytes], { type: 'audio/mpeg' }) });
            db.close();
        }, mp3B64);

        await regenPage.reload({ waitUntil: 'load' });
        await regenPage.click('.saved-book-item[data-book-id="book-suite-partial-regen"]');
        await regenPage.waitForSelector('#bookWorkspace:not([hidden])');
        await regenPage.evaluate(wavB64 => {
            window.__partialPayloads = [];
            HTMLMediaElement.prototype.play = function () {
                this.dispatchEvent(new Event('play'));
                return Promise.resolve();
            };
            const originalFetch = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
                    window.__partialPayloads.push(JSON.parse(String(init?.body || '{}')));
                    return new Response(JSON.stringify({ steps: [{ type: 'audio', mime_type: 'audio/wav', data: wavB64 }] }), { status: 200 });
                }
                return originalFetch(input, init);
            };
        }, TEST_WAV_B64);

        // Switch voice to Male Charon + Australian.
        await regenPage.click('#voiceConfigDetails > summary');
        await regenPage.click('#voiceSexMaleBtn');
        await regenPage.selectOption('#generatorTtsVoice', 'Charon');
        await regenPage.selectOption('#generatorTtsAccent', 'australian');
        await regenPage.waitForFunction(() => !document.querySelector('#voiceMismatchBanner')?.hidden
            && Boolean(document.querySelector('[data-toc-action="regenerate"][data-unit-id="unit-0"]')));

        // Without API key, clicking regenerate must prompt overlay and NOT delete existing audio.
        await regenPage.evaluate(() => localStorage.removeItem('voice-wei:api-key:gemini'));
        await regenPage.click('#regenerate15MinBtn');
        const noKeyGuard = await regenPage.evaluate(() => ({
            overlayVisible: !document.querySelector('#apiKeyOverlay')?.hidden,
            spanCount: window.booksController.audioSpans.length
        }));
        await regenPage.click('#closeApiKeyOverlayBtn');
        await regenPage.evaluate(() => localStorage.setItem('voice-wei:api-key:gemini', 'AIza-regen-suite'));

        // Regenerate 15 min replaces span-0 (~0.14s) + span-1 (960s) >= 900s in one contiguous synthesis call,
        // leaving span-2 (rest of Chapter 1) and span-3 (Chapter 2) in Kore.
        await regenPage.click('#regenerate15MinBtn');
        await regenPage.waitForFunction(() => window.__partialPayloads.length === 1 && !window.booksController.isGenerating);
        const after15 = await regenPage.evaluate(() => ({
            ch1Spans: window.booksController.audioSpans.filter(s => s.unitId === 'unit-0').sort((a, b) => a.charStart - b.charStart).map(s => s.audioSettings?.voice),
            ch2Voices: window.booksController.audioSpans.filter(s => s.unitId === 'unit-1').map(s => s.audioSettings?.voice),
            bannerStillVisible: !document.querySelector('#voiceMismatchBanner')?.hidden
        }));

        // TOC Regen on unit-0 replaces only the remaining mismatched span-2 in Chapter 1, leaving Chapter 2 still mismatched.
        await regenPage.click('[data-toc-action="regenerate"][data-unit-id="unit-0"]');
        await regenPage.waitForFunction(() => window.__partialPayloads.length === 2 && !window.booksController.isGenerating);
        const afterTocRegen = await regenPage.evaluate(() => ({
            ch1Spans: window.booksController.audioSpans.filter(s => s.unitId === 'unit-0').sort((a, b) => a.charStart - b.charStart).map(s => s.audioSettings?.voice),
            ch1HasRegenBtn: Boolean(document.querySelector('[data-toc-action="regenerate"][data-unit-id="unit-0"]')),
            ch2HasRegenBtn: Boolean(document.querySelector('[data-toc-action="regenerate"][data-unit-id="unit-1"]'))
        }));

        // Regenerate all generated replaces Chapter 2 without generating untouched Chapter 3.
        await regenPage.click('#regenerateBookBtn');
        await regenPage.waitForFunction(() => window.__partialPayloads.length === 3 && !window.booksController.isGenerating);
        const afterAllGenerated = await regenPage.evaluate(() => ({
            ch2Voices: window.booksController.audioSpans.filter(s => s.unitId === 'unit-1').map(s => s.audioSettings?.voice),
            ch3Spans: window.booksController.audioSpans.filter(s => s.unitId === 'unit-2').length,
            bannerHidden: Boolean(document.querySelector('#voiceMismatchBanner')?.hidden)
        }));

        report.check('books partial Regenerate 15 min, TOC Regen, Regenerate all generated, and missing-key guard work without deleting/billing untouched chapters',
            noKeyGuard.overlayVisible && noKeyGuard.spanCount === 4
            && after15.ch1Spans.length === 2 && after15.ch1Spans[0] === 'Charon' && after15.ch1Spans[1] === 'Kore'
            && after15.ch2Voices[0] === 'Kore' && after15.bannerStillVisible
            && afterTocRegen.ch1Spans.every(v => v === 'Charon') && !afterTocRegen.ch1HasRegenBtn && afterTocRegen.ch2HasRegenBtn
            && afterAllGenerated.ch2Voices[0] === 'Charon' && afterAllGenerated.ch3Spans === 0 && afterAllGenerated.bannerHidden);
        await regenPage.close();
    }

    await browser.close();
    report.finish();
})();
