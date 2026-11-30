// @ts-check
// Books parsing: an imported file (EPUB, PDF, HTML, plain text) or web page
// becomes author-native reader units (chapters, sections, pages, articles, or
// one unsubdivided book) with zero import-time chunking. Owns pdf.js and JSZip.

if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const ESTIMATED_WORDS_PER_MINUTE = 155;

/**
 * @typedef {Object} RawBookUnit
 * @property {BookUnitKind} [kind]
 * @property {string} title
 * @property {string} text
 * @property {string} [html]
 * @property {BookUnitMarker[]} [markers]
 */

/**
 * @typedef {Object} BookParagraphSlice
 * @property {number} start
 * @property {number} end
 * @property {string} text
 */

const BooksParse = (function () {
    'use strict';

    /**
     * @param {File} file
     * @param {string} bookId
     * @param {{ speed: number, onProgress: (message: string) => void }} options
     */
    async function parseFile(file, bookId, { speed, onProgress }) {
        const extension = file.name.split('.').pop()?.toLowerCase() || 'txt';
        let title = file.name.replace(/\.[^.]+$/, '');
        let author = '';
        /** @type {RawBookUnit[]} */
        let rawUnits = [];
        if (extension === 'epub') {
            const epub = await parseEpub(file);
            title = epub.title || title;
            author = epub.author || '';
            rawUnits = epub.units;
        } else if (extension === 'pdf') {
            rawUnits = await parsePdf(file, onProgress);
        } else if (extension === 'html' || extension === 'htm') {
            rawUnits = await parseHtml(file);
        } else if (extension === 'txt' || extension === 'md') {
            rawUnits = unitsFromText(await readTextFile(file));
        } else {
            throw new Error(`Unsupported file format: ${extension}`);
        }

        const built = buildBookUnits(bookId, rawUnits, speed);
        const now = new Date().toISOString();
        /** @type {BookRecord} */
        const book = {
            id: bookId,
            schemaVersion: 4,
            title,
            author,
            format: extension,
            fileName: file.name,
            fileType: file.type || 'application/octet-stream',
            fileSize: file.size,
            unitCount: built.units.length,
            unitKind: built.dominantKind,
            wordCount: built.totalWords,
            charCount: built.charCount,
            estimatedDurationSec: built.estimatedDurationSec,
            generatedDurationSec: 0,
            playedDurationSec: 0,
            createdAt: now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingUnitId: built.units[0]?.id || '',
            readingCharOffset: 0,
            listeningUnitId: built.units[0]?.id || '',
            listeningCharOffset: 0,
            listeningTimeSec: 0,
            narrateWhenOpen: false
        };
        return { book, rawFile: file, units: built.units };
    }

    /**
     * Turn raw author-native units into persistent BookUnit records (with exact
     * book-level and unit-level offsets, word counts, and sub-markers).
     * Shared by file imports and web URL imports.
     * @param {string} bookId
     * @param {RawBookUnit[]} rawUnits
     * @param {number} speed
     */
    function buildBookUnits(bookId, rawUnits, speed) {
        const cleaned = rawUnits
            .map((raw, index) => {
                const text = cleanText(raw.text || '');
                const html = raw.html ? sanitizeReaderHtml(raw.html) : '';
                /** @type {BookUnitKind} */
                const kind = raw.kind || 'chapter';
                const title = cleanText(raw.title || '') || defaultTitleForKind(kind, index);
                const markers = Array.isArray(raw.markers)
                    ? raw.markers
                        .map(m => ({
                            charOffset: Math.max(0, Math.min(text.length, Math.round(Number(m.charOffset) || 0))),
                            label: cleanText(String(m.label || ''))
                        }))
                        .filter(m => m.label.length > 0)
                        .sort((a, b) => a.charOffset - b.charOffset)
                    : [];
                return { kind, title, text, html, markers };
            })
            .filter(unit => unit.text.length > 0);

        if (cleaned.length === 0) throw new Error('No readable text found');

        /** @type {BookUnit[]} */
        const units = [];
        let charCursor = 0;
        let totalWords = 0;
        /** @type {Map<BookUnitKind, number>} */
        const kindCounts = new Map();

        for (let i = 0; i < cleaned.length; i++) {
            const raw = cleaned[i];
            const id = `unit-${i}`;
            const wordCount = countWords(raw.text);
            const charStart = charCursor;
            const charEnd = charStart + raw.text.length;
            units.push({
                key: unitKey(bookId, id),
                bookId,
                id,
                orderIndex: i,
                kind: raw.kind,
                title: raw.title,
                text: raw.text,
                html: raw.html,
                charStart,
                charEnd,
                wordCount,
                estimatedDurationSec: estimateDuration(wordCount, speed),
                markers: raw.markers
            });
            totalWords += wordCount;
            kindCounts.set(raw.kind, (kindCounts.get(raw.kind) || 0) + 1);
            charCursor = charEnd + 2;
        }

        /** @type {BookUnitKind} */
        let dominantKind = units[0].kind;
        let bestCount = -1;
        for (const [kind, count] of kindCounts.entries()) {
            if (count > bestCount) {
                bestCount = count;
                dominantKind = kind;
            }
        }
        const estimatedDurationSec = units.reduce((sum, unit) => sum + unit.estimatedDurationSec, 0);
        return { units, totalWords, charCount: charCursor, estimatedDurationSec, dominantKind };
    }

    /** @param {BookUnitKind} kind @param {number} index */
    function defaultTitleForKind(kind, index) {
        if (kind === 'page') return `Page ${index + 1}`;
        if (kind === 'section') return `Section ${index + 1}`;
        if (kind === 'article') return `Article ${index + 1}`;
        if (kind === 'book') return 'Full book';
        return `Chapter ${index + 1}`;
    }

    /** @param {File} file */
    async function parseEpub(file) {
        if (typeof JSZip === 'undefined') throw new Error('JSZip library not loaded');
        const zip = await JSZip.loadAsync(file);
        const containerXml = await zip.file('META-INF/container.xml')?.async('text');
        if (!containerXml) throw new Error('Invalid EPUB: missing container.xml');
        const parser = new DOMParser();
        const containerDoc = parser.parseFromString(containerXml, 'text/xml');
        const rootfilePath = containerDoc.querySelector('rootfile')?.getAttribute('full-path');
        if (!rootfilePath) throw new Error('Invalid EPUB: cannot find content.opf');
        const opfContent = await zip.file(rootfilePath)?.async('text');
        if (!opfContent) throw new Error('Invalid EPUB: cannot read content.opf');
        const opfDoc = parser.parseFromString(opfContent, 'text/xml');
        const title = opfDoc.querySelector('metadata title, dc\\:title')?.textContent?.trim() || '';
        const author = opfDoc.querySelector('metadata creator, dc\\:creator')?.textContent?.trim() || '';
        const basePath = rootfilePath.substring(0, rootfilePath.lastIndexOf('/') + 1);
        const manifest = new Map();
        const manifestItems = new Map();
        const mediaTypes = new Map();
        opfDoc.querySelectorAll('manifest item').forEach(item => {
            const id = item.getAttribute('id');
            const href = item.getAttribute('href');
            const mediaType = item.getAttribute('media-type') || '';
            if (id && href) {
                const path = normalizePath(basePath + href);
                const properties = item.getAttribute('properties') || '';
                manifest.set(id, href);
                manifestItems.set(id, { href, path, mediaType, properties });
                mediaTypes.set(path, mediaType);
            }
        });
        const tocEntriesByPath = await parseEpubToc(zip, opfDoc, manifestItems);
        /** @type {RawBookUnit[]} */
        const units = [];
        const spineItems = Array.from(opfDoc.querySelectorAll('spine itemref'));
        for (let i = 0; i < spineItems.length; i++) {
            const idref = spineItems[i].getAttribute('idref');
            const href = idref ? manifest.get(idref) : '';
            if (!href) continue;
            const content = await zip.file(basePath + href)?.async('text');
            if (!content) continue;
            const doc = parser.parseFromString(content, 'text/html');
            doc.querySelectorAll('script, style, nav, footer').forEach(el => el.remove());
            const filePath = normalizePath(basePath + href);
            const fileDir = filePath.substring(0, filePath.lastIndexOf('/') + 1);
            const images = Array.from(doc.querySelectorAll('img, image'));
            for (const img of images) {
                const rawSrc = img.getAttribute('src') || img.getAttribute('xlink:href') || img.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
                if (!rawSrc || rawSrc.startsWith('data:')) continue;
                const resolved = normalizePath(rawSrc.startsWith('/') ? rawSrc.substring(1) : fileDir + rawSrc);
                const imgFile = zip.file(resolved);
                if (!imgFile) continue;
                const blob = await imgFile.async('blob');
                const typedBlob = new Blob([blob], { type: mediaTypes.get(resolved) || getMimeTypeFromFilename(resolved) });
                const dataUrl = await blobToDataUrl(typedBlob);
                img.setAttribute('src', dataUrl);
                img.removeAttribute('xlink:href');
            }

            const tocForFile = tocEntriesByPath.get(filePath) || [];
            const fragmentUnits = splitEpubSpineByFragments(doc, tocForFile);
            if (fragmentUnits.length > 0) {
                units.push(...fragmentUnits);
                continue;
            }
            const firstTocTitle = tocForFile[0]?.title || '';
            const heading = cleanText(doc.querySelector('h1, h2, h3')?.textContent || '');
            const text = doc.body?.textContent || '';
            const resolvedTitle = firstTocTitle || heading || `Chapter ${units.length + 1}`;
            const markers = doc.body ? extractSubheadingMarkers(doc, doc.body, resolvedTitle) : [];
            units.push({
                kind: 'chapter',
                title: resolvedTitle,
                text,
                html: doc.body?.innerHTML || '',
                markers
            });
        }
        return { title, author, units };
    }

    /**
     * When multiple TOC entries point to distinct #fragment anchors inside the same
     * XHTML file, split it cleanly along DOM Range boundaries into separate chapters.
     * @param {Document} doc
     * @param {{ title: string, fragment: string }[]} tocEntries
     * @returns {RawBookUnit[]}
     */
    function splitEpubSpineByFragments(doc, tocEntries) {
        if (!doc.body || tocEntries.length < 2) return [];
        /** @type {{ title: string, el: Element }[]} */
        const anchors = [];
        const seenEls = new Set();
        let fileRootTitle = '';
        for (const entry of tocEntries) {
            if (!entry.fragment) {
                if (!fileRootTitle) fileRootTitle = entry.title;
                continue;
            }
            const el = findElementByFragment(doc, entry.fragment);
            if (el && !seenEls.has(el)) {
                seenEls.add(el);
                anchors.push({ title: entry.title, el });
            }
        }
        if (anchors.length < 2) return [];

        anchors.sort((a, b) => {
            const rel = a.el.compareDocumentPosition(b.el);
            if (rel & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
            if (rel & Node.DOCUMENT_POSITION_PRECEDING) return 1;
            return 0;
        });

        /** @type {RawBookUnit[]} */
        const result = [];
        if (doc.body.firstChild) {
            const leadRange = doc.createRange();
            leadRange.setStart(doc.body, 0);
            leadRange.setEndBefore(anchors[0].el);
            const lead = serializeDomRange(leadRange);
            if (cleanText(lead.text).length > 120) {
                const leadTitle = fileRootTitle || cleanText(lead.firstHeading) || 'Front matter';
                result.push({ kind: 'section', title: leadTitle, text: lead.text, html: lead.html, markers: [] });
            }
        }
        for (let i = 0; i < anchors.length; i++) {
            const range = doc.createRange();
            range.setStartBefore(anchors[i].el);
            if (i + 1 < anchors.length) {
                range.setEndBefore(anchors[i + 1].el);
            } else {
                range.selectNodeContents(doc.body);
                range.setStartBefore(anchors[i].el);
            }
            const slice = serializeDomRange(range, anchors[i].title);
            if (cleanText(slice.text).length === 0) continue;
            result.push({
                kind: 'chapter',
                title: anchors[i].title,
                text: slice.text,
                html: slice.html,
                markers: slice.markers
            });
        }
        return result;
    }

    /** @param {Document} doc @param {string} fragment */
    function findElementByFragment(doc, fragment) {
        const direct = doc.getElementById(fragment);
        if (direct) return direct;
        for (const el of Array.from(doc.querySelectorAll('[id], a[name]'))) {
            if (el.getAttribute('id') === fragment || el.getAttribute('name') === fragment) return el;
        }
        return null;
    }

    /** @param {Range} range @param {string} [markerTitle] */
    function serializeDomRange(range, markerTitle = '') {
        const fragment = range.cloneContents();
        const box = document.createElement('div');
        box.appendChild(fragment);
        const firstHeading = box.querySelector('h1, h2, h3')?.textContent || '';
        const text = box.textContent || '';
        const html = box.innerHTML;
        const markers = extractSubheadingMarkers(document, box, markerTitle);
        return { text, html, firstHeading, markers };
    }

    /**
     * Capture h2/h3 subheadings inside a parsed DOM unit as character-offset
     * chapter sub-markers (used on the player seek scale when >= 2 exist).
     * @param {Document} doc
     * @param {Element} root
     * @param {string} unitTitle
     * @returns {BookUnitMarker[]}
     */
    function extractSubheadingMarkers(doc, root, unitTitle) {
        const ownerDoc = root.ownerDocument || doc;
        const normalizedTitle = cleanText(unitTitle).toLowerCase();
        const headings = Array.from(root.querySelectorAll('h2, h3'));
        /** @type {BookUnitMarker[]} */
        const markers = [];
        for (const heading of headings) {
            const label = cleanText(heading.textContent || '');
            if (!label || (normalizedTitle && label.toLowerCase() === normalizedTitle)) continue;
            const pre = ownerDoc.createRange();
            pre.setStart(root, 0);
            pre.setEndBefore(heading);
            const charOffset = cleanText(pre.toString()).length;
            markers.push({ charOffset, label });
        }
        return markers.length >= 2 ? markers : [];
    }

    /**
     * @param {any} zip
     * @param {Document} opfDoc
     * @param {Map<string, { href: string, path: string, mediaType: string, properties: string }>} manifestItems
     * @returns {Promise<Map<string, { title: string, fragment: string }[]>>}
     */
    async function parseEpubToc(zip, opfDoc, manifestItems) {
        /** @type {Map<string, { title: string, fragment: string }[]>} */
        const byPath = new Map();
        const navItem = Array.from(manifestItems.values())
            .find(item => item.properties.split(/\s+/).includes('nav'));
        if (navItem) {
            const navContent = await zip.file(navItem.path)?.async('text');
            if (navContent) addEpubNavEntries(byPath, navContent, navItem.path);
        }
        const ncxId = opfDoc.querySelector('spine')?.getAttribute('toc') || '';
        const ncxItem = ncxId ? manifestItems.get(ncxId) : null;
        if (ncxItem && byPath.size === 0) {
            const ncxContent = await zip.file(ncxItem.path)?.async('text');
            if (ncxContent) addEpubNcxEntries(byPath, ncxContent, ncxItem.path);
        }
        return byPath;
    }

    /**
     * @param {Map<string, { title: string, fragment: string }[]>} byPath
     * @param {string} path
     * @param {string} fragment
     * @param {string} title
     */
    function pushTocEntry(byPath, path, fragment, title) {
        const list = byPath.get(path) || [];
        if (!list.some(item => item.fragment === fragment)) {
            list.push({ title, fragment });
            byPath.set(path, list);
        }
    }

    /**
     * @param {Map<string, { title: string, fragment: string }[]>} byPath
     * @param {string} navContent
     * @param {string} navPath
     */
    function addEpubNavEntries(byPath, navContent, navPath) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(navContent, 'text/html');
        const navs = Array.from(doc.querySelectorAll('nav'));
        const tocNav = navs.find(nav => /\btoc\b/i.test(nav.getAttribute('epub:type') || nav.getAttribute('type') || nav.getAttribute('role') || '')) || navs[0];
        if (!tocNav) return;
        const navDir = navPath.substring(0, navPath.lastIndexOf('/') + 1);
        for (const link of Array.from(tocNav.querySelectorAll('a[href]'))) {
            const label = cleanText(link.textContent || '');
            const href = link.getAttribute('href') || '';
            if (!label || !href) continue;
            const resolved = resolveEpubHref(navDir, href);
            if (!resolved) continue;
            pushTocEntry(byPath, resolved.path, resolved.fragment, label);
        }
    }

    /**
     * @param {Map<string, { title: string, fragment: string }[]>} byPath
     * @param {string} ncxContent
     * @param {string} ncxPath
     */
    function addEpubNcxEntries(byPath, ncxContent, ncxPath) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(ncxContent, 'text/xml');
        const ncxDir = ncxPath.substring(0, ncxPath.lastIndexOf('/') + 1);
        for (const navPoint of Array.from(doc.querySelectorAll('navPoint'))) {
            const label = cleanText(navPoint.querySelector('navLabel text')?.textContent || '');
            const src = navPoint.querySelector('content')?.getAttribute('src') || '';
            if (!label || !src) continue;
            const resolved = resolveEpubHref(ncxDir, src);
            if (!resolved) continue;
            pushTocEntry(byPath, resolved.path, resolved.fragment, label);
        }
    }

    /** @param {string} directory @param {string} href */
    function resolveEpubHref(directory, href) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
        const hashIndex = href.indexOf('#');
        const pathPart = hashIndex === -1 ? href : href.slice(0, hashIndex);
        const fragment = hashIndex === -1 ? '' : decodeURIComponent(href.slice(hashIndex + 1));
        const path = normalizePath(pathPart.startsWith('/') ? pathPart.substring(1) : directory + pathPart);
        if (!path) return null;
        return { path, fragment };
    }

    /** @param {File} file @param {(message: string) => void} onProgress @returns {Promise<RawBookUnit[]>} */
    async function parsePdf(file, onProgress) {
        if (typeof pdfjsLib === 'undefined') throw new Error('PDF.js library not loaded');
        const arrayBuffer = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        /** @type {string[]} */
        const pageTexts = [];
        for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            const textContent = await page.getTextContent();
            const text = textContent.items.map((/** @type {any} */ item) => item.str).join(' ');
            pageTexts.push(cleanText(text));
            if (pdf.numPages > 20 && i % 10 === 0) onProgress(`Reading PDF ${Math.round(i / pdf.numPages * 100)}%`);
        }
        const outline = await pdf.getOutline();
        const outlineUnits = outline ? await unitsFromPdfOutline(pdf, outline, pageTexts) : [];
        if (outlineUnits.length > 0) return outlineUnits;
        return pageTexts
            .map((text, index) => ({ kind: /** @type {BookUnitKind} */ ('page'), title: `Page ${index + 1}`, text, markers: [] }))
            .filter(unit => unit.text.length > 0);
    }

    /**
     * @param {any} pdf
     * @param {any[]} outline
     * @param {string[]} pageTexts
     * @returns {Promise<RawBookUnit[]>}
     */
    async function unitsFromPdfOutline(pdf, outline, pageTexts) {
        const flat = flattenPdfOutline(outline);
        /** @type {{ title: string, page: number }[]} */
        const entries = [];
        for (const item of flat) {
            const page = await resolvePdfOutlinePage(pdf, item.dest);
            if (page >= 1 && page <= pageTexts.length) entries.push({ title: item.title, page });
        }
        const unique = entries
            .filter((entry, index, list) => list.findIndex(item => item.page === entry.page) === index)
            .sort((a, b) => a.page - b.page);
        if (unique.length === 0) return [];

        /** @type {RawBookUnit[]} */
        const units = [];
        if (unique[0].page > 1) {
            const front = joinPdfPagesWithMarkers(pageTexts, 1, unique[0].page - 1);
            if (front.text.length > 0) {
                units.push({
                    kind: 'section',
                    title: 'Front matter',
                    text: front.text,
                    markers: front.markers
                });
            }
        }
        for (let index = 0; index < unique.length; index++) {
            const entry = unique[index];
            const lastPage = (unique[index + 1]?.page || (pageTexts.length + 1)) - 1;
            const joined = joinPdfPagesWithMarkers(pageTexts, entry.page, lastPage);
            if (joined.text.length === 0) continue;
            units.push({
                kind: 'chapter',
                title: entry.title || `Page ${entry.page}`,
                text: joined.text,
                markers: joined.markers
            });
        }
        return units;
    }

    /**
     * Join 1-based page numbers `[firstPage, lastPage]` and emit `Page N`
     * markers whenever a chapter spans multiple pages.
     * @param {string[]} pageTexts
     * @param {number} firstPage
     * @param {number} lastPage
     */
    function joinPdfPagesWithMarkers(pageTexts, firstPage, lastPage) {
        /** @type {string[]} */
        const parts = [];
        /** @type {BookUnitMarker[]} */
        const markers = [];
        let cursor = 0;
        for (let pageNum = firstPage; pageNum <= lastPage; pageNum++) {
            const pageText = (pageTexts[pageNum - 1] || '').trim();
            if (!pageText) continue;
            if (parts.length > 0) cursor += 2;
            markers.push({ charOffset: cursor, label: `Page ${pageNum}` });
            parts.push(pageText);
            cursor += pageText.length;
        }
        return {
            text: parts.join('\n\n'),
            markers: markers.length >= 2 ? markers : []
        };
    }

    /** @param {any[]} items */
    function flattenPdfOutline(items) {
        /** @type {{ title: string, dest: any }[]} */
        const flat = [];
        for (const item of items) {
            flat.push({ title: cleanText(item.title || ''), dest: item.dest });
            if (item.items?.length) flat.push(...flattenPdfOutline(item.items));
        }
        return flat;
    }

    /** @param {any} pdf @param {any} dest */
    async function resolvePdfOutlinePage(pdf, dest) {
        if (!dest) return -1;
        try {
            const explicitDest = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
            const ref = Array.isArray(explicitDest) ? explicitDest[0] : null;
            if (!ref) return -1;
            return await pdf.getPageIndex(ref) + 1;
        } catch (_error) {
            return -1;
        }
    }

    /** @param {File} file @returns {Promise<RawBookUnit[]>} */
    async function parseHtml(file) {
        const html = await readTextFile(file);
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');
        doc.querySelectorAll('script, style, nav, footer').forEach(el => el.remove());
        if (!doc.body) return [];
        const docTitle = cleanText(doc.querySelector('title')?.textContent || '');
        const headings = Array.from(doc.body.querySelectorAll('h1, h2'))
            .filter(h => cleanText(h.textContent || '').length > 0);

        if (headings.length < 2) {
            const singleTitle = cleanText(headings[0]?.textContent || '') || docTitle || 'HTML document';
            const markers = extractSubheadingMarkers(doc, doc.body, singleTitle);
            return [{
                kind: 'article',
                title: singleTitle,
                text: doc.body.textContent || '',
                html: doc.body.innerHTML || '',
                markers
            }];
        }

        /** @type {RawBookUnit[]} */
        const units = [];
        const leadRange = doc.createRange();
        leadRange.setStart(doc.body, 0);
        leadRange.setEndBefore(headings[0]);
        const lead = serializeDomRange(leadRange);
        if (cleanText(lead.text).length > 120) {
            units.push({
                kind: 'section',
                title: docTitle || 'Introduction',
                text: lead.text,
                html: lead.html,
                markers: []
            });
        }
        for (let i = 0; i < headings.length; i++) {
            const range = doc.createRange();
            range.setStartBefore(headings[i]);
            if (i + 1 < headings.length) {
                range.setEndBefore(headings[i + 1]);
            } else {
                range.selectNodeContents(doc.body);
                range.setStartBefore(headings[i]);
            }
            const slice = serializeDomRange(range);
            if (cleanText(slice.text).length === 0) continue;
            units.push({
                kind: 'section',
                title: cleanText(headings[i].textContent || '') || `Section ${units.length + 1}`,
                text: slice.text,
                html: slice.html,
                markers: []
            });
        }
        return units;
    }

    /**
     * Split plain text ONLY on genuine author headings (prose chapter/part/section
     * headings, Markdown `#`/`##` headings, or sequential Roman numerals). When
     * a text file has no author headings, keep it as one single unsubdivided book
     * unit instead of inventing arbitrary `Part 1..N` chunks.
     * @param {string} text
     * @returns {RawBookUnit[]}
     */
    function unitsFromText(text) {
        const clean = cleanText(text);
        if (!clean) return [];

        const named = unitsFromTextHeadings(clean);
        if (named.length > 0) return named;

        const markdown = unitsFromMarkdownHeadings(clean);
        if (markdown.length > 0) return markdown;

        const roman = unitsFromRomanHeadings(clean);
        if (roman.length > 0) return roman;

        return [{ kind: 'book', title: 'Full book', text: clean, markers: [] }];
    }

    /** @param {string} text @returns {RawBookUnit[]} */
    function unitsFromTextHeadings(text) {
        const headingPattern = /^[ \t]*((?:chapter|part|book|section|appendix)\s+(?:\d+|[ivxlcdm]+)\b\.?(?:[ \t]+[^\n]+)?|(?:prologue|epilogue|introduction|preface|foreword|afterword)\b\.?(?:[ \t]*[:.\-][ \t]*[^\n]+)?)[ \t]*$/gim;
        const matches = Array.from(text.matchAll(headingPattern)).map(match => ({
            title: match[1].trim(),
            start: match.index || 0,
            normalized: match[1].replace(/\s+/g, ' ').trim().toLowerCase()
        }));
        if (matches.length < 2) return [];

        /** @type {Map<string, typeof matches>} */
        const occurrences = new Map();
        for (const match of matches) {
            const grouped = occurrences.get(match.normalized) || [];
            grouped.push(match);
            occurrences.set(match.normalized, grouped);
        }
        const hasContentsDuplicates = Array.from(occurrences.values()).some(group => group.length > 1);
        const headings = hasContentsDuplicates
            ? Array.from(occurrences.values()).map(group => group[group.length - 1]).sort((a, b) => a.start - b.start)
            : matches;
        if (headings.length < 2) return [];

        /** @type {RawBookUnit[]} */
        const units = [];
        const frontMatter = text.slice(0, headings[0].start).trim();
        if (frontMatter.length > 200) {
            units.push({ kind: 'section', title: 'Front matter', text: frontMatter, markers: [] });
        }
        for (let i = 0; i < headings.length; i++) {
            const unitText = text.slice(headings[i].start, headings[i + 1]?.start || text.length).trim();
            if (unitText) units.push({ kind: 'chapter', title: headings[i].title, text: unitText, markers: [] });
        }
        return units;
    }

    /** @param {string} text @returns {RawBookUnit[]} */
    function unitsFromMarkdownHeadings(text) {
        const mdPattern = /^#{1,2}[ \t]+([^\n#][^\n]*)[ \t]*$/gm;
        const headings = Array.from(text.matchAll(mdPattern))
            .map(match => ({ title: match[1].trim(), start: match.index || 0 }))
            .filter(h => h.title.length > 0 && h.title.length <= 120);
        if (headings.length < 2) return [];

        /** @type {RawBookUnit[]} */
        const units = [];
        const frontMatter = text.slice(0, headings[0].start).trim();
        if (frontMatter.length > 200) {
            units.push({ kind: 'section', title: 'Front matter', text: frontMatter, markers: [] });
        }
        for (let i = 0; i < headings.length; i++) {
            const unitText = text.slice(headings[i].start, headings[i + 1]?.start || text.length).trim();
            if (unitText) units.push({ kind: 'section', title: headings[i].title, text: unitText, markers: [] });
        }
        return units;
    }

    /** @param {string} numeral */
    function romanToInt(numeral) {
        const values = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
        const clean = numeral.toUpperCase();
        if (!/^(?=[IVXLCDM]+$)M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(clean)) return 0;
        let total = 0;
        for (let i = 0; i < clean.length; i++) {
            const curr = values[/** @type {keyof typeof values} */ (clean[i])];
            const next = values[/** @type {keyof typeof values} */ (clean[i + 1])] || 0;
            total += curr < next ? -curr : curr;
        }
        return total;
    }

    /** @param {string} text @returns {RawBookUnit[]} */
    function unitsFromRomanHeadings(text) {
        const romanPattern = /(?:^|\n{2})[ \t]*([IVXLCDM]{1,8})\.?[ \t]*(?=\n{2})/g;
        const candidates = [];
        for (const match of text.matchAll(romanPattern)) {
            const num = romanToInt(match[1]);
            if (num <= 0) continue;
            const rawStart = (match.index || 0) + match[0].indexOf(match[1]);
            candidates.push({ num, title: match[1], start: rawStart });
        }
        if (candidates.length < 2) return [];
        // Keep the first sequential run starting at 1 (I, II, III...).
        const firstOne = candidates.findIndex(c => c.num === 1);
        if (firstOne === -1) return [];
        const sequence = [candidates[firstOne]];
        for (let i = firstOne + 1; i < candidates.length; i++) {
            if (candidates[i].num === sequence[sequence.length - 1].num + 1) {
                sequence.push(candidates[i]);
            }
        }
        if (sequence.length < 2) return [];

        /** @type {RawBookUnit[]} */
        const units = [];
        const frontMatter = text.slice(0, sequence[0].start).trim();
        if (frontMatter.length > 200) {
            units.push({ kind: 'section', title: 'Front matter', text: frontMatter, markers: [] });
        }
        for (let i = 0; i < sequence.length; i++) {
            const unitText = text.slice(sequence[i].start, sequence[i + 1]?.start || text.length).trim();
            if (unitText) units.push({ kind: 'chapter', title: `Chapter ${sequence[i].title}`, text: unitText, markers: [] });
        }
        return units;
    }

    /** @param {File} file */
    async function readTextFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = e => resolve(/** @type {string} */ (e.target?.result) || '');
            reader.onerror = () => reject(new Error('Failed to read file'));
            reader.readAsText(file);
        });
    }

    /**
     * Conservative upper-bound token count so dense math/symbols split safely.
     * @param {string} text
     */
    function estimateSpeechTokens(text) {
        let tokens = 0;
        const matches = text.matchAll(/[A-Za-z]{2,}|[0-9]+|\n+|[^\s]/g);
        for (const match of matches) {
            const token = match[0];
            const firstCode = token.charCodeAt(0);
            if (token.length >= 2 && ((firstCode >= 65 && firstCode <= 90) || (firstCode >= 97 && firstCode <= 122))) {
                tokens += Math.ceil(token.length / 6);
            } else if (firstCode >= 48 && firstCode <= 57) {
                tokens += Math.ceil(token.length / 3);
            } else if (firstCode > 127) {
                tokens += 2;
            } else {
                tokens += 1;
            }
        }
        return tokens;
    }

    /** @param {string} text @param {number} cursor @param {number} maxEnd @param {number} maxTokens */
    function findTokenSafeEnd(text, cursor, maxEnd, maxTokens) {
        if (estimateSpeechTokens(text.slice(cursor, maxEnd)) <= maxTokens) {
            return maxEnd;
        }
        let low = cursor + 1;
        let high = maxEnd;
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            if (estimateSpeechTokens(text.slice(cursor, mid)) <= maxTokens) {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        return low;
    }

    /**
     * Snap an arbitrary character offset back to the start of its sentence (or
     * paragraph) so seeking into ungenerated audio speaks a complete sentence.
     * @param {string} text
     * @param {number} charOffset
     */
    function snapToSentenceStart(text, charOffset) {
        if (!text) return 0;
        const clamped = Math.max(0, Math.min(text.length, Math.round(charOffset)));
        const windowStart = Math.max(0, clamped - 2000);
        const prefix = text.slice(windowStart, clamped);
        const boundary = /[.!?](?:["'”’)\]]+)?(?=\s|$)|\n{2,}/g;
        let start = windowStart === 0 ? 0 : windowStart;
        let foundBoundary = false;
        for (const match of prefix.matchAll(boundary)) {
            start = windowStart + (match.index || 0) + match[0].length;
            foundBoundary = true;
        }
        if (!foundBoundary && windowStart > 0) {
            const ws = prefix.search(/\s\S/);
            start = ws !== -1 ? windowStart + ws + 1 : clamped;
        }
        while (start < text.length && /\s/.test(text[start])) start++;
        return Math.min(start, text.length);
    }

    /**
     * Slice the next TTS synthesis span starting at or after `startChar` inside
     * `[startChar, endCharLimit)` respecting the active provider's character and
     * token budgets while breaking cleanly at sentence/clause boundaries.
     * @param {string} text
     * @param {number} startChar
     * @param {number} endCharLimit
     * @param {{ targetChars: number, maxChars: number, maxTokens: number }} budget
     */
    function extractSpanSlice(text, startChar, endCharLimit, budget) {
        const limit = Math.max(0, Math.min(text.length, endCharLimit));
        let cursor = Math.max(0, Math.min(limit, startChar));
        while (cursor < limit && /\s/.test(text[cursor])) cursor++;
        if (cursor >= limit) return null;

        const targetCap = Math.min(limit, cursor + Math.max(80, budget.targetChars));
        const maxCap = Math.min(limit, cursor + Math.max(budget.targetChars, budget.maxChars));
        let end = findTokenSafeEnd(text, cursor, targetCap, budget.maxTokens);

        if (end < limit) {
            const minBreak = Math.min(end, cursor + Math.floor((budget.targetChars || 400) * 0.35));
            const sentenceEnd = lastSentenceBoundary(text, cursor, end);
            if (sentenceEnd !== -1 && sentenceEnd >= minBreak) {
                end = sentenceEnd;
            } else {
                // Allow looking slightly past targetCap up to maxCap/maxTokens
                // if one long sentence finishes cleanly inside the provider cap.
                const safeMaxEnd = findTokenSafeEnd(text, cursor, maxCap, budget.maxTokens);
                const nextSentenceEnd = firstSentenceBoundary(text, end, safeMaxEnd);
                if (nextSentenceEnd !== -1 && nextSentenceEnd <= safeMaxEnd) {
                    end = nextSentenceEnd;
                } else {
                    end = findSegmentBreak(text, cursor, end, minBreak);
                }
            }
        }

        let cleanEnd = end;
        while (cleanEnd > cursor && /\s/.test(text[cleanEnd - 1])) cleanEnd--;
        let nextCursor = end;
        while (nextCursor < limit && /\s/.test(text[nextCursor])) nextCursor++;
        const sliceText = text.slice(cursor, cleanEnd);
        if (!sliceText) return null;
        // Extend charEnd to nextCursor only up to limit so generated spans tile cleanly
        // with zero ungenerated whitespace gaps left behind.
        return {
            charStart: cursor,
            charEnd: nextCursor,
            text: sliceText,
            wordCount: countWords(sliceText)
        };
    }

    /** @param {string} text @param {number} cursor @param {number} hardEnd */
    function lastSentenceBoundary(text, cursor, hardEnd) {
        const candidate = text.slice(cursor, hardEnd);
        const sentenceBoundary = /[.!?](?:["'”’)\]]+)?(?=\s|$)|\n{2,}/g;
        let sentenceEnd = -1;
        for (const match of candidate.matchAll(sentenceBoundary)) {
            sentenceEnd = cursor + (match.index || 0) + match[0].length;
        }
        return sentenceEnd;
    }

    /** @param {string} text @param {number} fromPos @param {number} maxEnd */
    function firstSentenceBoundary(text, fromPos, maxEnd) {
        if (fromPos >= maxEnd) return -1;
        const candidate = text.slice(fromPos, maxEnd);
        const match = candidate.match(/[.!?](?:["'”’)\]]+)?(?=\s|$)|\n{2,}/);
        return match ? fromPos + (match.index || 0) + match[0].length : -1;
    }

    /** @param {string} text @param {number} cursor @param {number} hardEnd @param {number} [minOffset] */
    function findSegmentBreak(text, cursor, hardEnd, minOffset = cursor + 120) {
        const sentenceEnd = lastSentenceBoundary(text, cursor, hardEnd);
        if (sentenceEnd !== -1) return sentenceEnd;

        const candidate = text.slice(cursor, hardEnd);
        let clauseEnd = -1;
        const clauseBoundary = /[;:](?=\s)/g;
        for (const match of candidate.matchAll(clauseBoundary)) {
            const end = cursor + (match.index || 0) + 1;
            if (end > minOffset) clauseEnd = end;
        }
        if (clauseEnd !== -1) return clauseEnd;

        for (let end = hardEnd; end > minOffset; end--) {
            if (/\s/.test(text[end - 1])) return end - 1;
        }
        return hardEnd;
    }

    /**
     * Split plain text into paragraphs with exact `[start, end)` offsets inside
     * the parent unit's `text`.
     * @param {string} text
     * @returns {BookParagraphSlice[]}
     */
    function splitParagraphsWithOffsets(text) {
        if (!text) return [];
        /** @type {BookParagraphSlice[]} */
        const result = [];
        let cursor = 0;
        const separator = /\n{2,}/g;
        for (const match of text.matchAll(separator)) {
            const rawEnd = match.index || 0;
            pushTrimmedParagraph(result, text, cursor, rawEnd);
            cursor = rawEnd + match[0].length;
        }
        pushTrimmedParagraph(result, text, cursor, text.length);
        return result;
    }

    /** @param {BookParagraphSlice[]} out @param {string} text @param {number} start @param {number} end */
    function pushTrimmedParagraph(out, text, start, end) {
        let s = start;
        let e = end;
        while (s < e && /\s/.test(text[s])) s++;
        while (e > s && /\s/.test(text[e - 1])) e--;
        if (e > s) out.push({ start: s, end: e, text: text.slice(s, e) });
    }

    /**
     * Extract a clean multi-paragraph context window around `charOffset` for
     * Ask AI research, avoiding arbitrary TTS chunk boundaries.
     * @param {string} text
     * @param {number} charOffset
     * @param {number} [maxChars]
     */
    function extractResearchWindow(text, charOffset, maxChars = 6000) {
        if (!text) return '';
        if (text.length <= maxChars) return text;
        const paragraphs = splitParagraphsWithOffsets(text);
        if (paragraphs.length === 0) return text.slice(0, maxChars);
        const clamped = Math.max(0, Math.min(text.length, charOffset));
        let anchorIndex = paragraphs.findIndex(p => clamped <= p.end);
        if (anchorIndex === -1) anchorIndex = paragraphs.length - 1;

        if (paragraphs[anchorIndex].text.length >= maxChars) {
            const half = Math.floor(maxChars / 2);
            const start = Math.max(paragraphs[anchorIndex].start, clamped - half);
            const end = Math.min(paragraphs[anchorIndex].end, start + maxChars);
            return text.slice(start, end).trim();
        }

        let left = anchorIndex;
        let right = anchorIndex;
        let total = paragraphs[anchorIndex].text.length;
        let expanded = true;
        while (expanded) {
            expanded = false;
            if (left > 0 && total + 2 + paragraphs[left - 1].text.length <= maxChars) {
                left--;
                total += 2 + paragraphs[left].text.length;
                expanded = true;
            }
            if (right + 1 < paragraphs.length && total + 2 + paragraphs[right + 1].text.length <= maxChars) {
                right++;
                total += 2 + paragraphs[right].text.length;
                expanded = true;
            }
        }
        return paragraphs.slice(left, right + 1).map(p => p.text).join('\n\n');
    }

    /** @param {number} words @param {number} speed */
    function estimateDuration(words, speed) {
        return Math.max(1, Math.round(words / ESTIMATED_WORDS_PER_MINUTE * 60 / Math.max(0.25, speed || 1)));
    }

    /** @param {string} bookId @param {string} unitId */
    function unitKey(bookId, unitId) {
        return `${bookId}:${unitId}`;
    }

    /** @param {string} text */
    function cleanText(text) {
        return text
            .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, ' ')
            .replace(/[\t\f\v]+/g, ' ')
            .replace(/\r\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .replace(/ {2,}/g, ' ')
            .split('\n')
            .map(line => line.trim())
            .join('\n')
            .trim();
    }

    /** @param {string} html */
    function sanitizeReaderHtml(html) {
        const template = document.createElement('template');
        template.innerHTML = html;
        const allowedTags = new Set([
            'A', 'ABBR', 'B', 'BLOCKQUOTE', 'BR', 'CITE', 'CODE', 'DIV', 'EM',
            'FIGCAPTION', 'FIGURE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR',
            'I', 'IMG', 'LI', 'OL', 'P', 'PRE', 'SECTION', 'SMALL', 'SPAN',
            'STRONG', 'SUB', 'SUP', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD',
            'TR', 'U', 'UL'
        ]);
        const allowedAttrs = new Set(['alt', 'colspan', 'href', 'rowspan', 'src', 'title']);
        const elements = Array.from(template.content.querySelectorAll('*'));
        for (const el of elements) {
            if (!allowedTags.has(el.tagName)) {
                el.replaceWith(document.createTextNode(el.textContent || ''));
                continue;
            }
            for (const attr of Array.from(el.attributes)) {
                const name = attr.name.toLowerCase();
                const value = attr.value || '';
                const allowed = allowedAttrs.has(name) || name.startsWith('aria-');
                const safeUrl = !['href', 'src'].includes(name) || value.startsWith('data:') || value.startsWith('#') || value.startsWith('http://') || value.startsWith('https://');
                if (!allowed || !safeUrl) el.removeAttribute(attr.name);
            }
            if (el.tagName === 'A') {
                el.setAttribute('target', '_blank');
                el.setAttribute('rel', 'noopener');
            }
        }
        return template.innerHTML;
    }

    /** @param {string} path */
    function normalizePath(path) {
        const parts = path.split('/').filter(part => part && part !== '.');
        /** @type {string[]} */
        const result = [];
        for (const part of parts) {
            if (part === '..') result.pop();
            else result.push(part);
        }
        return result.join('/');
    }

    /** @param {string} filename */
    function getMimeTypeFromFilename(filename) {
        const ext = filename.split('.').pop()?.toLowerCase() || '';
        const mimeTypes = {
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            png: 'image/png',
            gif: 'image/gif',
            svg: 'image/svg+xml',
            webp: 'image/webp'
        };
        return mimeTypes[ext] || 'application/octet-stream';
    }

    /** @param {Blob} blob */
    async function blobToDataUrl(blob) {
        return /** @type {Promise<string>} */ (new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Could not read EPUB image'));
            reader.readAsDataURL(blob);
        }));
    }

    /** @param {string} title */
    function parseChapterLikeTitle(title) {
        const clean = (title || '').trim();
        if (!clean) return null;
        const chapterMatch = clean.match(/^chapter\s+(\d+)\b\s*[:.\-]?\s*(.*)$/i);
        if (chapterMatch) {
            return { number: Number(chapterMatch[1]), suffix: chapterMatch[2].trim() };
        }
        const numericMatch = clean.match(/^(\d+)\b\s*[:.\-]?\s*(.*)$/);
        if (numericMatch) {
            return { number: Number(numericMatch[1]), suffix: numericMatch[2].trim() };
        }
        return null;
    }

    /**
     * When a book has unnumbered front matter before a numbered Chapter 1..N run,
     * infer explicit "Front matter k" and "Chapter n" labels for every unit.
     * @param {BookUnit[]} units
     * @returns {Map<string, string>}
     */
    function inferChapterLabels(units) {
        const labels = new Map();
        const parsed = units.map(unit => (unit.kind === 'page' ? null : parseChapterLikeTitle(unit.title)));
        let bestStart = -1;
        let bestLength = 0;
        for (let i = 0; i < parsed.length; i++) {
            if (parsed[i]?.number !== 1) continue;
            let length = 1;
            for (let j = i + 1; j < parsed.length; j++) {
                if (parsed[j]?.number !== length + 1) break;
                length++;
            }
            if (length > bestLength) {
                bestStart = i;
                bestLength = length;
            }
        }
        if (bestStart <= 0 || bestLength < 2) return labels;

        for (let i = 0; i < bestStart; i++) {
            const title = (units[i].title || '').trim();
            const parsedTitle = parsed[i];
            const suffix = title && !parsedTitle?.number ? `: ${title}` : '';
            labels.set(units[i].id, `Front matter ${i + 1}${suffix}`);
        }
        for (let i = bestStart; i < bestStart + bestLength; i++) {
            const parsedTitle = parsed[i];
            if (!parsedTitle) continue;
            const suffix = parsedTitle.suffix ? `: ${parsedTitle.suffix}` : '';
            labels.set(units[i].id, `Chapter ${parsedTitle.number}${suffix}`);
        }
        for (let i = bestStart + bestLength; i < units.length; i++) {
            const title = (units[i].title || '').trim();
            const parsedTitle = parsed[i];
            if (parsedTitle) {
                const suffix = parsedTitle.suffix ? `: ${parsedTitle.suffix}` : '';
                labels.set(units[i].id, `Chapter ${parsedTitle.number}${suffix}`);
            } else if (title) {
                labels.set(units[i].id, title);
            }
        }
        return labels;
    }

    /**
     * @param {BookUnit} unit
     * @param {Map<string, string>} [inferredLabels]
     * @param {number} [totalUnits]
     */
    function formatUnitLabel(unit, inferredLabels, totalUnits = 2) {
        const inferred = inferredLabels?.get(unit.id);
        if (inferred) return inferred;
        const title = (unit.title || '').trim();
        if (totalUnits === 1) {
            if (unit.kind === 'book') return 'Full book';
            return title || defaultTitleForKind(unit.kind, unit.orderIndex);
        }
        if (unit.kind === 'article' && title) return title;
        const numbered = /^(chapter|part|book|section|page|front matter|prologue|epilogue|introduction|preface|foreword|afterword|appendix)\b/i.test(title);
        if (!title) return defaultTitleForKind(unit.kind, unit.orderIndex);
        if (numbered) return title;
        if (unit.kind === 'section') return `Section ${unit.orderIndex + 1}: ${title}`;
        return `Chapter ${unit.orderIndex + 1}: ${title}`;
    }

    /**
     * @param {BookUnitKind} kind
     * @param {number} count
     */
    function unitDisplayTerms(kind, count = 2) {
        const table = {
            chapter: { singular: 'Chapter', plural: 'chapters', lowerSingular: 'chapter' },
            section: { singular: 'Section', plural: 'sections', lowerSingular: 'section' },
            page: { singular: 'Page', plural: 'pages', lowerSingular: 'page' },
            article: { singular: 'Article', plural: 'articles', lowerSingular: 'article' },
            book: { singular: 'Book', plural: 'book', lowerSingular: 'book' }
        };
        const entry = table[kind] || table.chapter;
        return {
            singular: entry.singular,
            lowerSingular: entry.lowerSingular,
            plural: count === 1 ? entry.lowerSingular : entry.plural
        };
    }

    /** @param {string | undefined | null} text */
    function countWords(text) {
        return String(text || '').split(/\s+/).filter(Boolean).length;
    }

    return {
        parseFile,
        parsePdf,
        buildBookUnits,
        extractSpanSlice,
        snapToSentenceStart,
        extractResearchWindow,
        splitParagraphsWithOffsets,
        cleanText,
        estimateDuration,
        estimateSpeechTokens,
        countWords,
        inferChapterLabels,
        formatUnitLabel,
        unitDisplayTerms
    };
})();

window.BooksParse = BooksParse;
