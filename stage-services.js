// @ts-check
//-----------------------------------------------------------------------
// STAGE SERVICES
// Clean-room network, search ranking, LRC lyrics parsing, YouTube channel
// and playlist explorer, webpage extraction, and multi-provider AI
// owner for stage.html.
//-----------------------------------------------------------------------

const StageServices = (function () {
    'use strict';

    /** @type {Readonly<Record<'claude' | 'openai' | 'gemini', readonly string[]>>} */
    const AI_MODELS = Object.freeze({
        claude: Object.freeze([
            'claude-sonnet-4-6',
            'claude-haiku-4-5-20251001',
            'claude-opus-4-6'
        ]),
        openai: Object.freeze([
            'gpt-6.3-astra',
            'gpt-5.4-mini',
            'gpt-5.4',
            'gpt-4.1-mini'
        ]),
        gemini: Object.freeze([
            'gemini-2.5-flash',
            'gemini-2.5-pro'
        ])
    });

    const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
    const PENALIZED_VARIANT_TERMS = [
        'live', 'cover', 'karaoke', 'instrumental', 'remix', 'acoustic',
        'sped up', 'slowed', 'reverb', 'reaction', 'tutorial', 'lesson', '8d audio'
    ];

    /** @param {unknown} raw @returns {string} */
    function extractVideoId(raw) {
        const text = String(raw || '').trim();
        if (!text) return '';
        if (VIDEO_ID_PATTERN.test(text)) return text;
        try {
            const parsed = new URL(text);
            const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
            if (host === 'youtu.be') {
                const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
                return VIDEO_ID_PATTERN.test(seg) ? seg : '';
            }
            if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
                const v = parsed.searchParams.get('v') || '';
                if (VIDEO_ID_PATTERN.test(v)) return v;
                const segs = parsed.pathname.split('/').filter(Boolean);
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

    /**
     * Classify user input from the Omni-Bar or URL query.
     * Distinguishes YouTube channels, public playlists, personal Mix/WL/LL
     * lists, single videos, general web links, and search queries.
     * @param {string} rawText
     */
    function classifyInput(rawText) {
        const text = String(rawText || '').trim();
        if (!text) return { kind: /** @type {const} */ ('empty'), text: '' };

        let candidateUrl = text;
        if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidateUrl)
            && /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(candidateUrl)) {
            candidateUrl = `https://${candidateUrl}`;
        }

        /** @type {URL | null} */
        let url = null;
        try {
            url = new URL(candidateUrl);
        } catch (_ignored) {
            return { kind: /** @type {const} */ ('query'), text };
        }

        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return { kind: /** @type {const} */ ('query'), text };
        }

        const host = url.hostname.replace(/^www\./, '').toLowerCase();
        const isYt = host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtu.be';

        if (isYt) {
            const listId = (url.searchParams.get('list') || '').trim();
            if (/^(?:RD|WL$|LL$)/i.test(listId)) {
                return { kind: /** @type {const} */ ('yt-personal'), text };
            }
            if (host !== 'youtu.be' && /^(?:PL|OLAK|UU|FL|LP)[A-Za-z0-9_-]+$/.test(listId)
                && (url.pathname === '/playlist' || url.pathname === '/watch')) {
                return { kind: /** @type {const} */ ('yt-playlist'), text: url.href, playlistId: listId };
            }
            if (host !== 'youtu.be' && /^\/(@[^/]+|(?:channel|c|user)\/[^/]+)/.test(url.pathname)) {
                const segs = url.pathname.split('/').filter(Boolean);
                const tabRaw = (segs[segs.length - 1] || '').toLowerCase();
                const tab = ['videos', 'popular', 'streams', 'live', 'releases', 'playlists'].includes(tabRaw)
                    ? (tabRaw === 'streams' ? 'live' : tabRaw)
                    : 'videos';
                const baseSeg = url.pathname.startsWith('/@') ? `/${segs[0]}` : `/${segs[0]}/${segs[1] || ''}`;
                return {
                    kind: /** @type {const} */ ('yt-channel'),
                    text: url.href,
                    channelUrl: `https://www.youtube.com${baseSeg}`,
                    channelTab: tab
                };
            }
            const videoId = extractVideoId(url.href);
            if (videoId) {
                return { kind: /** @type {const} */ ('yt-video'), text: url.href, videoId };
            }
        }

        return { kind: /** @type {const} */ ('url'), text: url.href };
    }

    /** @param {number} seconds @returns {string} */
    function formatDuration(seconds) {
        const whole = Math.max(0, Math.round(Number(seconds) || 0));
        if (!whole) return '--:--';
        const h = Math.floor(whole / 3600);
        const m = Math.floor((whole % 3600) / 60);
        const s = whole % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        return `${m}:${String(s).padStart(2, '0')}`;
    }

    /** @param {string} rawTitle @param {string} [channelTitle] */
    function parseTrackTitle(rawTitle, channelTitle = '') {
        let cleaned = String(rawTitle || '').trim();
        let year = '';
        const yearMatch = cleaned.match(/(?:remastered\s+|[\[(])((?:19|20)\d{2})(?:[\])]|\b)/i);
        if (yearMatch) year = yearMatch[1];

        cleaned = cleaned
            .replace(/\s*[\[(](?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|lyrics?|hd|4k|hq|remaster(?:ed)?(?:\s+\d{4})?)[\])]/gi, '')
            .replace(/\s{2,}/g, ' ')
            .trim();

        const cleanChannel = String(channelTitle || '')
            .replace(/\s*-\s*Topic$/i, '')
            .replace(/VEVO$/i, '')
            .trim();

        const dashParts = cleaned.split(/\s+[-–—]\s+/);
        if (dashParts.length >= 2) {
            return {
                artist: dashParts[0].trim(),
                title: dashParts.slice(1).join(' - ').trim(),
                year
            };
        }
        return {
            artist: cleanChannel,
            title: cleaned || rawTitle,
            year
        };
    }

    /**
     * Deterministic studio-recording ranking score. Prefers YouTube auto-generated
     * album tracks ("Topic" / "Provided to YouTube by") and official releases, and
     * demotes live/cover/karaoke/remix variants unless requested in the query.
     * @param {any} item
     * @param {string} query
     */
    function scoreSearchCandidate(item, query) {
        const q = String(query || '').toLowerCase();
        const title = String(item?.title || '').toLowerCase();
        const channel = String(item?.channelTitle || '').toLowerCase();
        const duration = Number(item?.duration) || 0;
        let score = 0;

        if (item?.isAlbumTrack) score += 60;
        if (channel.endsWith(' - topic')) score += 45;
        if (channel.includes('vevo') || channel.includes('official')) score += 20;
        if (title.includes('official audio')) score += 22;
        if (title.includes('official video') || title.includes('official music video')) score += 12;

        for (const term of PENALIZED_VARIANT_TERMS) {
            if (!q.includes(term) && title.includes(term)) {
                score -= 40;
            }
        }

        if (duration > 0 && duration < 45) score -= 35;
        if (duration > 900 && !/\b(?:mix|full album|medley|hour)\b/.test(q)) score -= 35;

        const words = q.split(/\s+/).filter(w => w.length > 2);
        let hits = 0;
        for (const word of words) {
            if (title.includes(word) || channel.includes(word)) hits++;
        }
        if (words.length > 0) score += Math.round((hits / words.length) * 30);

        return score;
    }

    /**
     * Read HTTP response body safely before parsing JSON so proxy/nginx HTML error
     * pages surface clear HTTP status errors instead of raw JSON syntax exceptions.
     * @param {string} url
     * @param {RequestInit} [options]
     * @returns {Promise<{ ok: boolean, status: number, retryAfterSeconds: number, data: any }>}
     */
    async function safeFetchJson(url, options = {}) {
        const response = await fetch(url, options);
        const rawText = await response.text();
        const retryAfter = Number(response.headers.get('Retry-After') || 0) || 0;

        /** @type {any} */
        let parsed = null;
        if (rawText.trim()) {
            try {
                parsed = JSON.parse(rawText);
            } catch (_ignored) {
                parsed = null;
            }
        }

        if (!response.ok) {
            const msgFromJson = parsed && typeof parsed.error === 'string' ? parsed.error.trim() : '';
            const htmlSnippet = rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
            const detail = msgFromJson || htmlSnippet || `HTTP ${response.status}`;
            const retryVal = Number(parsed?.retryAfterSeconds || retryAfter) || 0;
            const err = new Error(retryVal > 0 ? `${detail} (retry in ${retryVal}s)` : `${detail} (HTTP ${response.status})`);
            /** @type {any} */ (err).status = response.status;
            /** @type {any} */ (err).retryAfterSeconds = retryVal;
            throw err;
        }

        if (parsed === null && rawText.trim()) {
            throw new Error(`Unexpected non-JSON response from ${url.split('?')[0]} (HTTP ${response.status})`);
        }
        return { ok: true, status: response.status, retryAfterSeconds: retryAfter, data: parsed };
    }

    /**
     * @param {string} query
     * @param {AbortSignal | null} [signal]
     * @returns {Promise<StageSearchCandidate[]>}
     */
    async function searchYouTube(query, signal = null) {
        const trimmed = String(query || '').trim();
        if (!trimmed) throw new Error('Enter a song, artist, or link to search');
        const { data } = await safeFetchJson(`proxy.php?q=${encodeURIComponent(trimmed)}`, {
            signal: signal || undefined
        });
        const list = Array.isArray(data?.results) ? data.results : [];
        /** @type {StageSearchCandidate[]} */
        const normalized = [];
        const seen = new Set();

        for (const item of list) {
            const videoId = extractVideoId(item?.videoId);
            if (!videoId || seen.has(videoId)) continue;
            seen.add(videoId);
            const rawTitle = String(item?.title || videoId).trim();
            const channelTitle = String(item?.channelTitle || '').trim();
            const parsed = parseTrackTitle(rawTitle, channelTitle);
            const durationSec = Math.max(0, Number(item?.duration) || 0);
            normalized.push({
                videoId,
                rawTitle,
                title: parsed.title,
                artist: parsed.artist,
                year: parsed.year,
                channelTitle,
                durationSec,
                durationText: formatDuration(durationSec),
                isAlbumTrack: Boolean(item?.isAlbumTrack),
                source: String(item?.source || 'proxy'),
                score: scoreSearchCandidate(item, trimmed)
            });
        }

        normalized.sort((a, b) => b.score - a.score);
        return normalized;
    }

    // ---------------- Lyrics Fetching & Frame Computation ----------------

    /** @param {string} lrcText @returns {StageLyricLine[]} */
    function parseLrc(lrcText) {
        const lines = [];
        const rows = String(lrcText || '').split(/\r?\n/);
        for (const row of rows) {
            const tagMatches = [...row.matchAll(/\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
            if (!tagMatches.length) continue;
            const text = row.replace(/\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g, '').trim();
            if (!text) continue;
            for (const m of tagMatches) {
                const min = Number(m[1]);
                const sec = Number(m[2]);
                const fracRaw = m[3] || '0';
                const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
                const timeSec = min * 60 + sec + frac;
                if (Number.isFinite(timeSec)) {
                    lines.push({ timeSec: Number(timeSec.toFixed(3)), text });
                }
            }
        }
        lines.sort((a, b) => a.timeSec - b.timeSec);
        return lines;
    }

    /** @param {string} s */
    function normMatch(s) {
        return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    }

    /**
     * @param {Pick<StageTrackRecord, 'title' | 'artist' | 'durationSec'>} track
     * @param {AbortSignal | null} [signal]
     * @returns {Promise<StageLyricsRecord>}
     */
    async function fetchLyrics(track, signal = null) {
        const cleanTitle = track.title.replace(/\s*[\[(][^\])]*[\])]/g, '').trim() || track.title;
        const cleanArtist = (track.artist || '').trim();
        const params = new URLSearchParams({ track_name: cleanTitle });
        if (cleanArtist) params.set('artist_name', cleanArtist);

        let { data } = await safeFetchJson(`proxy.php?lyrics=search&${params.toString()}`, {
            signal: signal || undefined
        });
        let rows = Array.isArray(data) ? data : [];
        if (!rows.length && cleanArtist) {
            const fallback = await safeFetchJson(`proxy.php?lyrics=search&track_name=${encodeURIComponent(cleanTitle)}`, {
                signal: signal || undefined
            });
            rows = Array.isArray(fallback.data) ? fallback.data : [];
        }

        if (!rows.length) {
            return {
                kind: 'none',
                source: 'lrclib',
                trackName: track.title,
                artistName: track.artist,
                durationSec: track.durationSec,
                lines: [],
                plainText: '',
                offsetSec: 0,
                fetchedAt: Date.now()
            };
        }

        const wantTitle = normMatch(cleanTitle);
        const wantArtist = normMatch(cleanArtist);

        const scored = rows.map(row => {
            const synced = typeof row?.syncedLyrics === 'string' && row.syncedLyrics.trim() ? row.syncedLyrics : '';
            const plain = typeof row?.plainLyrics === 'string' && row.plainLyrics.trim() ? row.plainLyrics : '';
            const parsedLines = synced ? parseLrc(synced) : [];
            let score = 0;
            if (parsedLines.length > 0) score += 100;
            else if (plain) score += 20;
            if (row?.instrumental) score -= 50;
            if (normMatch(row?.trackName) === wantTitle) score += 30;
            else if (normMatch(row?.trackName).includes(wantTitle)) score += 15;
            if (wantArtist && normMatch(row?.artistName) === wantArtist) score += 30;
            else if (wantArtist && normMatch(row?.artistName).includes(wantArtist)) score += 15;
            if (track.durationSec > 0 && Number(row?.duration) > 0) {
                const diff = Math.abs(track.durationSec - Number(row.duration));
                if (diff <= 5) score += 25;
                else if (diff <= 15) score += 10;
                else if (diff > 45) score -= 20;
            }
            return { row, parsedLines, plain, score };
        }).sort((a, b) => b.score - a.score);

        const best = scored[0];
        if (!best || (!best.parsedLines.length && !best.plain)) {
            return {
                kind: 'none',
                source: 'lrclib',
                trackName: track.title,
                artistName: track.artist,
                durationSec: track.durationSec,
                lines: [],
                plainText: '',
                offsetSec: 0,
                fetchedAt: Date.now()
            };
        }

        const kind = best.parsedLines.length > 0 ? 'synced' : 'plain';
        return {
            kind,
            source: 'lrclib',
            trackName: String(best.row.trackName || track.title),
            artistName: String(best.row.artistName || track.artist),
            durationSec: Number(best.row.duration) || track.durationSec,
            lines: best.parsedLines,
            plainText: best.plain || best.parsedLines.map(l => l.text).join('\n'),
            offsetSec: 0,
            fetchedAt: Date.now()
        };
    }

    /**
     * Compute active lyric frame, intro/gap countdowns, and Car/Lock-screen lines
     * at playback timestamp `timeSec`.
     * @param {StageLyricsRecord | null} lyrics
     * @param {number} timeSec
     * @param {Pick<StageTrackRecord, 'title' | 'artist' | 'year' | 'durationSec'> | null} track
     * @param {StageReportRecord | null} report
     * @returns {StageLyricFrame}
     */
    function computeLyricFrame(lyrics, timeSec, track, report) {
        const artistTitle = track
            ? [track.year, track.artist, track.title].filter(Boolean).join(' - ')
            : 'Stage';
        const generalNotes = report && Array.isArray(report.generalNotes) ? report.generalNotes : [];

        if (!lyrics || lyrics.kind === 'none') {
            const firstNote = generalNotes[0] || '';
            return {
                phase: 'none',
                activeIndex: -1,
                prevLine: null,
                currentLine: null,
                nextLines: [],
                countdownSec: null,
                firstLyricSec: null,
                carLine1: track ? track.title : 'Stage',
                carLine2Identity: artistTitle,
                carLine2Story: firstNote || artistTitle,
                activeAnchorNote: firstNote
            };
        }

        if (lyrics.kind === 'plain' || !lyrics.lines.length) {
            const firstNote = generalNotes[0] || '';
            return {
                phase: 'plain',
                activeIndex: -1,
                prevLine: null,
                currentLine: null,
                nextLines: [],
                countdownSec: null,
                firstLyricSec: null,
                carLine1: track ? `${track.title} (Text lyrics)` : 'Text lyrics',
                carLine2Identity: artistTitle,
                carLine2Story: firstNote || artistTitle,
                activeAnchorNote: firstNote
            };
        }

        const offset = Number(lyrics.offsetSec) || 0;
        const t = Math.max(0, Number(timeSec) || 0) + offset;
        const lines = lyrics.lines;
        const firstLyricSec = Math.max(0, lines[0].timeSec - offset);

        if (t < lines[0].timeSec) {
            const remain = Math.max(0, lines[0].timeSec - t);
            const countdownSec = remain >= 3 ? Math.ceil(remain) : null;
            const note = generalNotes[0] || (report ? report.summary : '');
            const carLine1 = countdownSec !== null
                ? `In ${countdownSec}s: ${lines[0].text}`
                : artistTitle;
            return {
                phase: 'intro',
                activeIndex: -1,
                prevLine: null,
                currentLine: null,
                nextLines: lines.slice(0, 2),
                countdownSec,
                firstLyricSec,
                carLine1,
                carLine2Identity: artistTitle,
                carLine2Story: note || artistTitle,
                activeAnchorNote: note
            };
        }

        let activeIndex = 0;
        for (let i = 1; i < lines.length; i++) {
            if (lines[i].timeSec <= t) activeIndex = i;
            else break;
        }

        const currentLine = lines[activeIndex];
        const prevLine = activeIndex > 0 ? lines[activeIndex - 1] : null;
        const nextLine = activeIndex + 1 < lines.length ? lines[activeIndex + 1] : null;
        const nextLines = lines.slice(activeIndex + 1, activeIndex + 3);

        // Instrumental gap detection: when a line has finished sounding (>= 3.5s)
        // and the upcoming line is still >= 3s away (with a >= 7s gap total).
        let phase = /** @type {StageLyricFrame['phase']} */ ('active');
        /** @type {number | null} */
        let countdownSec = null;
        if (nextLine && (nextLine.timeSec - currentLine.timeSec) >= 7
            && (t - currentLine.timeSec) >= 3.5
            && (nextLine.timeSec - t) >= 3) {
            phase = 'gap';
            countdownSec = Math.ceil(nextLine.timeSec - t);
        } else if (!nextLine && (t - currentLine.timeSec) >= 8) {
            phase = 'outro';
        }

        // Resolve anchored Story Note, falling back to general notes during intro/gaps.
        let activeAnchorNote = '';
        if (report) {
            if (phase === 'active') {
                const exact = report.anchors.find(a => a.lineIndex === activeIndex);
                const nearby = exact || report.anchors.find(a => Math.abs(a.lineIndex - activeIndex) <= 1);
                activeAnchorNote = nearby ? nearby.note : '';
            }
            if (!activeAnchorNote && generalNotes.length) {
                const slot = Math.max(0, activeIndex) % generalNotes.length;
                activeAnchorNote = generalNotes[slot];
            }
            if (!activeAnchorNote) activeAnchorNote = report.summary || '';
        }

        const carLine1 = phase === 'gap' && countdownSec !== null && nextLine
            ? `In ${countdownSec}s: ${nextLine.text}`
            : currentLine.text;

        return {
            phase,
            activeIndex,
            prevLine,
            currentLine,
            nextLines,
            countdownSec,
            firstLyricSec,
            carLine1,
            carLine2Identity: artistTitle,
            carLine2Story: activeAnchorNote || artistTitle,
            activeAnchorNote
        };
    }

    // ---------------- YouTube Channel / Playlist / Web Page Proxy ----------------

    /** @param {{ url?: string, id?: string }} params */
    async function fetchYouTubeChannel(params) {
        const qs = new URLSearchParams({ youtube: 'channel' });
        if (params.id) qs.set('id', params.id);
        else if (params.url) qs.set('url', params.url);
        const { data } = await safeFetchJson(`proxy.php?${qs.toString()}`);
        return data;
    }

    /** @param {string} channelId */
    async function fetchYouTubeReleases(channelId) {
        const qs = new URLSearchParams({ youtube: 'releases', id: channelId });
        const { data } = await safeFetchJson(`proxy.php?${qs.toString()}`);
        return data;
    }

    /** @param {string} playlistId */
    async function fetchYouTubePlaylist(playlistId) {
        const qs = new URLSearchParams({ youtube: 'playlist', id: playlistId });
        const { data } = await safeFetchJson(`proxy.php?${qs.toString()}`);
        return data;
    }

    /** @param {string} token */
    async function fetchYouTubeMore(token) {
        const qs = new URLSearchParams({ youtube: 'more', token });
        const { data } = await safeFetchJson(`proxy.php?${qs.toString()}`);
        return data;
    }

    /** @param {string} url */
    async function readWebPage(url) {
        const { data } = await safeFetchJson(`proxy.php?readUrl=${encodeURIComponent(url)}`);
        return {
            url: String(data?.url || url),
            title: String(data?.title || ''),
            text: String(data?.text || ''),
            links: Array.isArray(data?.links) ? data.links : []
        };
    }

    // ---------------- Clean-Room Multi-Provider AI Client ----------------

    /**
     * Extract JSON object from model text, handling ```json fences or surrounding prose.
     * @param {string} rawText
     */
    function extractJsonPayload(rawText) {
        const cleaned = String(rawText || '').trim();
        if (!cleaned) throw new Error('AI returned an empty response');
        try {
            return JSON.parse(cleaned);
        } catch (_ignored) {
            // Try stripping markdown fences.
        }
        const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fence) {
            return JSON.parse(fence[1].trim());
        }
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
            return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        }
        throw new Error('AI response did not contain valid JSON');
    }

    /**
     * @param {{
     *   provider: 'claude' | 'openai' | 'gemini',
     *   model: string,
     *   apiKey: string,
     *   systemPrompt: string,
     *   userPrompt: string,
     *   webSearch?: boolean,
     *   signal?: AbortSignal | null
     * }} opts
     * @returns {Promise<{ text: string, sources: Array<{ title: string, url: string }> }>}
     */
    async function callAiProvider(opts) {
        const key = String(opts.apiKey || '').trim();
        if (!key) throw new Error(`Missing API key for ${opts.provider}. Open Tools to add your key.`);

        /** @type {Array<{ title: string, url: string }>} */
        const sources = [];

        if (opts.provider === 'claude') {
            /** @type {Record<string, any>} */
            const body = {
                model: opts.model || AI_MODELS.claude[0],
                max_tokens: 2400,
                system: opts.systemPrompt,
                messages: [{ role: 'user', content: opts.userPrompt }]
            };
            if (opts.webSearch) {
                body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }];
            }
            const res = await fetch('https://api.anthropic.com/v1/messages', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': key,
                    'anthropic-version': '2023-06-01',
                    'anthropic-dangerous-direct-browser-access': 'true'
                },
                body: JSON.stringify(body),
                signal: opts.signal || undefined
            });
            const raw = await res.text();
            let parsed = null;
            try { parsed = JSON.parse(raw); } catch (_ignored) { parsed = null; }
            if (!res.ok) {
                throw new Error(parsed?.error?.message || `Claude HTTP ${res.status}: ${raw.slice(0, 140)}`);
            }
            const blocks = Array.isArray(parsed?.content) ? parsed.content : [];
            const texts = [];
            for (const block of blocks) {
                if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text);
                if (Array.isArray(block?.citations)) {
                    for (const cite of block.citations) {
                        if (cite?.url) sources.push({ title: String(cite.title || cite.url), url: String(cite.url) });
                    }
                }
            }
            return { text: texts.join('\n').trim(), sources };
        }

        if (opts.provider === 'openai') {
            /** @type {Record<string, any>} */
            const body = {
                model: opts.model || AI_MODELS.openai[0],
                instructions: opts.systemPrompt,
                input: opts.userPrompt
            };
            if (opts.webSearch) body.tools = [{ type: 'web_search' }];
            let res;
            try {
                res = await fetch('https://api.openai.com/v1/responses', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${key}`
                    },
                    body: JSON.stringify(body),
                    signal: opts.signal || undefined
                });
            } catch (err) {
                if (typeof ApiKeysStore !== 'undefined' && ApiKeysStore.diagnoseOpenAiPostError) {
                    throw await ApiKeysStore.diagnoseOpenAiPostError(key, {
                        endpoint: '/v1/responses',
                        model: body.model,
                        signal: opts.signal || null,
                        error: err
                    });
                }
                throw err;
            }
            const raw = await res.text();
            let parsed = null;
            try { parsed = JSON.parse(raw); } catch (_ignored) { parsed = null; }
            if (!res.ok) {
                throw new Error(parsed?.error?.message || `OpenAI HTTP ${res.status}: ${raw.slice(0, 140)}`);
            }
            const output = Array.isArray(parsed?.output) ? parsed.output : [];
            const texts = [];
            for (const item of output) {
                if (item?.type === 'message' && Array.isArray(item.content)) {
                    for (const part of item.content) {
                        if (typeof part?.text === 'string') texts.push(part.text);
                        if (Array.isArray(part?.annotations)) {
                            for (const ann of part.annotations) {
                                if (ann?.url) sources.push({ title: String(ann.title || ann.url), url: String(ann.url) });
                            }
                        }
                    }
                }
            }
            const text = texts.join('\n').trim() || String(parsed?.output_text || '').trim();
            return { text, sources };
        }

        // Gemini Interactions API
        /** @type {Record<string, any>} */
        const geminiBody = {
            model: opts.model || AI_MODELS.gemini[0],
            input: `${opts.systemPrompt}\n\n${opts.userPrompt}`
        };
        if (opts.webSearch) geminiBody.tools = [{ type: 'google_search' }];
        const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': key
            },
            body: JSON.stringify(geminiBody),
            signal: opts.signal || undefined
        });
        const raw = await res.text();
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (_ignored) { parsed = null; }
        if (!res.ok) {
            throw new Error(parsed?.error?.message || `Gemini HTTP ${res.status}: ${raw.slice(0, 140)}`);
        }
        const outputs = Array.isArray(parsed?.outputs) ? parsed.outputs : [];
        const texts = outputs.filter(o => o?.type === 'text' && typeof o.text === 'string').map(o => o.text);
        return { text: texts.join('\n').trim(), sources };
    }

    /**
     * @param {{
     *   prompt: string,
     *   provider: 'claude' | 'openai' | 'gemini',
     *   model: string,
     *   apiKey: string,
     *   signal?: AbortSignal | null
     * }} options
     */
    async function askAiPlaylist(options) {
        const systemPrompt = [
            'You are a knowledgeable music curator helping build a listening queue.',
            'Respond ONLY with a JSON object of shape:',
            '{ "commentary": "concise note", "songs": [ { "title": "Song", "artist": "Artist", "year": "YYYY", "album": "Album", "reason": "short note", "searchQuery": "Artist Song studio audio" } ] }',
            'Choose 5 to 12 real, well-matched songs. Never invent fake titles.'
        ].join(' ');
        const { text } = await callAiProvider({
            provider: options.provider,
            model: options.model,
            apiKey: options.apiKey,
            systemPrompt,
            userPrompt: options.prompt,
            signal: options.signal || null
        });
        const parsed = extractJsonPayload(text);
        const songs = Array.isArray(parsed?.songs)
            ? parsed.songs
                .filter(s => s && typeof s === 'object' && s.title)
                .map(s => ({
                    title: String(s.title || '').trim(),
                    artist: String(s.artist || '').trim(),
                    year: String(s.year || '').trim(),
                    album: String(s.album || '').trim(),
                    reason: String(s.reason || '').trim(),
                    searchQuery: String(s.searchQuery || `${s.artist || ''} ${s.title || ''}`.trim()).trim()
                }))
            : [];
        if (!songs.length) throw new Error('AI returned no songs for that request');
        return {
            commentary: String(parsed?.commentary || '').trim(),
            songs
        };
    }

    /**
     * @param {{
     *   track: StageTrackRecord,
     *   provider: 'claude' | 'openai' | 'gemini',
     *   model: string,
     *   apiKey: string,
     *   signal?: AbortSignal | null
     * }} options
     * @returns {Promise<StageReportRecord>}
     */
    async function researchSongStory(options) {
        const track = options.track;
        const lines = track.lyrics && track.lyrics.lines.length
            ? track.lyrics.lines.map((l, idx) => `${idx}: ${l.text}`).join('\n')
            : (track.lyrics?.plainText || '(Lyrics unavailable)');

        const systemPrompt = [
            'You are a music historian writing concise, source-grounded notes synced to a song.',
            'Use web search when available to verify recording details, inspiration, instrumentation, and factual meaning.',
            'Respond ONLY with JSON:',
            '{ "summary": "2-3 sentence overview", "anchors": [ { "lineIndex": 0, "lyricText": "exact line", "note": "short 1-sentence car-readable insight <= 90 chars" } ], "generalNotes": [ "short note for intros/gaps" ], "sources": [ { "title": "Source", "url": "https://..." } ] }'
        ].join(' ');

        const userPrompt = [
            `Song: ${track.title}`,
            `Artist: ${track.artist || track.channelTitle || 'Unknown'}`,
            track.album ? `Album: ${track.album}` : '',
            track.year ? `Year: ${track.year}` : '',
            '',
            'Numbered lyrics:',
            lines.slice(0, 6000)
        ].filter(Boolean).join('\n');

        const { text, sources: providerSources } = await callAiProvider({
            provider: options.provider,
            model: options.model,
            apiKey: options.apiKey,
            systemPrompt,
            userPrompt,
            webSearch: true,
            signal: options.signal || null
        });

        const parsed = extractJsonPayload(text);
        const jsonSources = Array.isArray(parsed?.sources)
            ? parsed.sources
                .filter(s => s && typeof s.url === 'string' && /^https?:\/\//.test(s.url))
                .map(s => ({ title: String(s.title || s.url).trim(), url: String(s.url).trim() }))
            : [];
        const allSources = [...jsonSources, ...providerSources];
        const dedupedSources = Array.from(new Map(allSources.map(s => [s.url, s])).values());

        /** @type {StageReportRecord} */
        const report = {
            summary: String(parsed?.summary || '').trim(),
            anchors: Array.isArray(parsed?.anchors)
                ? parsed.anchors
                    .filter(a => a && typeof a.note === 'string' && a.note.trim())
                    .map(a => ({
                        lineIndex: Number.isInteger(Number(a.lineIndex)) ? Number(a.lineIndex) : 0,
                        lyricText: String(a.lyricText || '').trim(),
                        note: String(a.note || '').trim()
                    }))
                : [],
            generalNotes: Array.isArray(parsed?.generalNotes)
                ? parsed.generalNotes.map(n => String(n || '').trim()).filter(Boolean)
                : [],
            sources: dedupedSources,
            model: options.model || AI_MODELS[options.provider][0],
            provider: options.provider,
            generatedAt: Date.now()
        };
        if (!report.summary && !report.anchors.length && !report.generalNotes.length) {
            throw new Error('Song research returned no usable notes');
        }
        return report;
    }

    /**
     * @param {{
     *   pageData: { url: string, title: string, text: string, links: Array<{ url: string, text: string }> },
     *   provider: 'claude' | 'openai' | 'gemini',
     *   model: string,
     *   apiKey: string,
     *   signal?: AbortSignal | null
     * }} options
     */
    async function extractSongsFromPage(options) {
        const ytLinks = options.pageData.links
            .map(l => ({ url: l.url, text: l.text, videoId: extractVideoId(l.url) }))
            .filter(l => l.videoId);

        const systemPrompt = [
            'Extract songs/musical recordings mentioned on this webpage.',
            'Respond ONLY with JSON:',
            '{ "commentary": "summary", "songs": [ { "title": "Song", "artist": "Artist", "year": "YYYY", "videoId": "optional 11-char ID from links", "searchQuery": "Artist Song" } ] }'
        ].join(' ');

        const userPrompt = [
            `Page URL: ${options.pageData.url}`,
            `Page Title: ${options.pageData.title}`,
            ytLinks.length ? `YouTube links found: ${JSON.stringify(ytLinks.slice(0, 40))}` : '',
            'Page text:',
            options.pageData.text.slice(0, 12000)
        ].filter(Boolean).join('\n\n');

        const { text } = await callAiProvider({
            provider: options.provider,
            model: options.model,
            apiKey: options.apiKey,
            systemPrompt,
            userPrompt,
            signal: options.signal || null
        });
        const parsed = extractJsonPayload(text);
        const songs = Array.isArray(parsed?.songs)
            ? parsed.songs
                .filter(s => s && (s.title || s.videoId))
                .map(s => ({
                    title: String(s.title || '').trim(),
                    artist: String(s.artist || '').trim(),
                    year: String(s.year || '').trim(),
                    videoId: extractVideoId(s.videoId || ''),
                    searchQuery: String(s.searchQuery || `${s.artist || ''} ${s.title || ''}`.trim()).trim()
                }))
            : [];
        return {
            commentary: String(parsed?.commentary || '').trim(),
            songs
        };
    }

    return {
        AI_MODELS,
        extractVideoId,
        classifyInput,
        parseTrackTitle,
        formatDuration,
        scoreSearchCandidate,
        searchYouTube,
        fetchLyrics,
        parseLrc,
        computeLyricFrame,
        fetchYouTubeChannel,
        fetchYouTubeReleases,
        fetchYouTubePlaylist,
        fetchYouTubeMore,
        readWebPage,
        askAiPlaylist,
        researchSongStory,
        extractSongsFromPage
    };
})();

window.StageServices = StageServices;
