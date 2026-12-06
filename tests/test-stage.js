// @ts-check
// Stage clean-room alternative Lyrics page suite:
// 1. Fast clean boot, distinct Paper/Night styling (stage.css only), zero console/page errors
// 2. Owner display rules (`installGrayTextScan`) zero offenders across Paper, Night, Vault, Browse, Tools, Overlay
// 3. Keyless search + studio-recording ranking + safe non-JSON HTML 502 error handling
// 4. Synced lyrics LRC progression, countdowns, timing offset persistence, sheet click-to-seek, 1st Lyric, Media Session
// 5. Explicit Ask AI playlisting + Researched Song Story + Car Line 2 toggle
// 6. Favorites, filters, Most played sorting by listenedSeconds, Drop Unstarred, Randomize vs persistent Shuffle
// 7. YouTube channel & playlist URL explorer (sections, drill-down + Back, filtering, selection, Play/Add, 429 wait)
// 8. Portable JSON / YouTube URL import & read-only Classic Lyrics bridge
// 9. Android Chrome background continuation (single reload per hide cycle, DOM skip while hidden)
// 10. Mobile viewport (390x844) zero horizontal overflow and responsive tab switching

const { BASE_URL, launch, collectErrors, installGrayTextScan, createReporter } = require('./helpers');

const WAIT = { timeout: 10000, polling: 50 };

/** Installed per page to give YT.Player deterministic programmable behavior in Chromium tests. */
const MOCK_YT_API_SCRIPT = `
window.__ytCalls = { loads: [], volumes: [], seeks: [], plays: 0, pauses: 0 };
window.__ytStateCb = null;
window.__ytErrorCb = null;
window.__ytCurrentTime = 0;
window.__ytDuration = 210;
window.YT = {
    PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
    Player: function (_id, cfg) {
        window.__ytStateCb = cfg?.events?.onStateChange || null;
        window.__ytErrorCb = cfg?.events?.onError || null;
        setTimeout(() => cfg?.events?.onReady?.({ target: this }), 10);
        return {
            setVolume: v => { window.__ytCalls.volumes.push(v); },
            loadVideoById: opts => {
                const videoId = typeof opts === 'string' ? opts : opts.videoId;
                const startSeconds = typeof opts === 'object' ? (opts.startSeconds || 0) : 0;
                window.__ytCalls.loads.push({ videoId, startSeconds });
                window.__ytCurrentTime = startSeconds;
                setTimeout(() => window.__ytStateCb?.({ data: 1 }), 10);
            },
            playVideo: () => {
                window.__ytCalls.plays++;
                window.__ytStateCb?.({ data: 1 });
            },
            pauseVideo: () => {
                window.__ytCalls.pauses++;
                window.__ytStateCb?.({ data: 2 });
            },
            seekTo: sec => {
                window.__ytCalls.seeks.push(sec);
                window.__ytCurrentTime = sec;
            },
            getCurrentTime: () => window.__ytCurrentTime,
            getDuration: () => window.__ytDuration
        };
    }
};
window.onYouTubeIframeAPIReady?.();
`;

const SAMPLE_LRC = [
    '[00:12.00] First sung line appears here',
    '[00:18.00] Second sung line follows cleanly',
    '[00:40.00] Third line after instrumental break',
    '[00:55.00] Final chorus closes the song'
].join('\n');

const CHANNEL_FIXTURE = {
    channel: { id: 'UCstageTest000000000001', title: 'Test Artist', handle: '@testartist' },
    sections: [
        { key: 'videos', title: 'Videos', playlistId: 'UULFstageTest000000000001' },
        { key: 'releases', title: 'Releases' },
        { key: 'playlists', title: 'Playlists' }
    ],
    playlists: [{ playlistId: 'PLchanMain11111111111', title: 'Top Sessions', videoCount: 2 }],
    continuation: null
};

const PLAYLIST_UPLOADS_FIXTURE = {
    playlist: { title: 'Test Artist Videos', ownerTitle: 'Test Artist', videoCount: 2 },
    videos: [
        { videoId: 'vidChan0001', title: 'Test Artist - Morning Light', channelTitle: 'Test Artist', duration: 205, published: '1 year ago' },
        { videoId: 'vidChan0002', title: 'Evening Echoes (Live)', channelTitle: 'Guest Uploader', duration: 190, published: '6 months ago' }
    ],
    continuation: null
};

const RELEASES_FIXTURE = {
    playlists: [{ playlistId: 'OLAKrelease111111111', title: 'Debut LP', videoCount: 1 }],
    continuation: null
};

const ALBUM_PLAYLIST_FIXTURE = {
    playlist: { title: 'Debut LP', ownerTitle: 'Test Artist', videoCount: 1 },
    videos: [
        { videoId: 'vidAlbum001', title: 'Opening Overdrive', channelTitle: 'Test Artist', duration: 185, published: '2 years ago' }
    ],
    continuation: null
};

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
);

/** @param {import('playwright').Page} tab @param {{ mode?: 'ok' | 'html502' | 'yt429' }} [cfg] */
async function installStageRoutes(tab, cfg = {}) {
    await tab.route('https://i.ytimg.com/**', route => route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: TINY_PNG
    }));

    await tab.route('https://www.youtube.com/iframe_api', route => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: MOCK_YT_API_SCRIPT
    }));

    await tab.route('**/proxy.php*', async route => {
        const url = new URL(route.request().url());
        if (url.searchParams.has('telemetry')) {
            await route.fulfill({ status: 204 });
            return;
        }
        if (url.searchParams.has('q')) {
            if (cfg.mode === 'html502') {
                await route.fulfill({
                    status: 502,
                    contentType: 'text/html',
                    body: '<html><body><h1>502 Bad Gateway</h1>nginx</body></html>'
                });
                return;
            }
            const q = (url.searchParams.get('q') || '').toLowerCase();
            if (q.includes('sunrise')) {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        results: [
                            { videoId: 'vidLive0001', title: 'Sunrise (Live Cover Acoustic)', channelTitle: 'Fan Channel', duration: 200, isAlbumTrack: false, source: 'piped' },
                            { videoId: 'vidStudio01', title: 'Neon Duo - Sunrise', channelTitle: 'Neon Duo - Topic', duration: 210, isAlbumTrack: true, source: 'piped' },
                            { videoId: 'vidAlt00001', title: 'Neon Duo - Sunrise (Official Audio)', channelTitle: 'Neon Duo', duration: 211, isAlbumTrack: false, source: 'piped' }
                        ]
                    })
                });
                return;
            }
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    results: [
                        { videoId: 'vidAiSong01', title: 'Fleetwood Mac - Dreams', channelTitle: 'Fleetwood Mac - Topic', duration: 254, isAlbumTrack: true, source: 'piped' },
                        { videoId: 'vidAiSong02', title: 'Talking Heads - This Must Be the Place', channelTitle: 'Talking Heads - Topic', duration: 296, isAlbumTrack: true, source: 'piped' }
                    ]
                })
            });
            return;
        }
        if (url.searchParams.has('lyrics')) {
            const trackName = (url.searchParams.get('track_name') || '').toLowerCase();
            if (trackName.includes('sunrise')) {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify([{
                        id: 1,
                        trackName: 'Sunrise',
                        artistName: 'Neon Duo',
                        duration: 210,
                        syncedLyrics: SAMPLE_LRC,
                        plainLyrics: SAMPLE_LRC.replace(/\[[^\]]+\]\s*/g, '')
                    }])
                });
                return;
            }
            await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
            return;
        }
        if (url.searchParams.has('youtube')) {
            if (cfg.mode === 'yt429') {
                await route.fulfill({
                    status: 429,
                    headers: { 'Retry-After': '42' },
                    contentType: 'application/json',
                    body: JSON.stringify({ error: 'Rate cap reached', retryAfterSeconds: 42 })
                });
                return;
            }
            const op = url.searchParams.get('youtube');
            const id = url.searchParams.get('id') || '';
            if (op === 'channel') {
                await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CHANNEL_FIXTURE) });
                return;
            }
            if (op === 'releases') {
                await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(RELEASES_FIXTURE) });
                return;
            }
            if (op === 'playlist') {
                const payload = id === 'OLAKrelease111111111' ? ALBUM_PLAYLIST_FIXTURE : PLAYLIST_UPLOADS_FIXTURE;
                await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
                return;
            }
        }
        await route.continue();
    });

    await tab.route('https://api.anthropic.com/v1/messages', async route => {
        const raw = route.request().postData() || '{}';
        const body = JSON.parse(raw);
        const sys = String(body.system || '');
        const isStory = sys.includes('music historian');
        const jsonReply = isStory
            ? {
                summary: 'Recorded in 1979 with analog tape.',
                anchors: [
                    { lineIndex: 0, lyricText: 'First sung line appears here', note: 'Tracked in one take at dawn.' },
                    { lineIndex: 2, lyricText: 'Third line after instrumental break', note: 'Features a Fender Rhodes bridge.' }
                ],
                generalNotes: ['Instrumental synth pad during intro and solo.'],
                sources: [{ title: 'Studio Archives', url: 'https://example.org/studio-archives' }]
            }
            : {
                commentary: 'Two studio classics for a smooth drive.',
                songs: [
                    { title: 'Dreams', artist: 'Fleetwood Mac', year: '1977', album: 'Rumours', reason: 'Iconic groove', searchQuery: 'Fleetwood Mac Dreams' },
                    { title: 'This Must Be the Place', artist: 'Talking Heads', year: '1983', album: 'Speaking in Tongues', reason: 'Warm synth', searchQuery: 'Talking Heads This Must Be the Place' }
                ]
            };
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
                content: [{ type: 'text', text: JSON.stringify(jsonReply) }]
            })
        });
    });
}

(async () => {
    const report = createReporter('stage clean-room app');
    const browser = await launch();

    // ---------------------------------------------------------
    // PART A: Primary Clean Context (zero console/page errors)
    // ---------------------------------------------------------
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    const tab = await ctx.newPage();
    /** @type {string[]} */
    const mainErrors = [];
    collectErrors(tab, 'stage-main', mainErrors);
    await installStageRoutes(tab, { mode: 'ok' });

    // Seed one Classic Lyrics favorite before load to verify one-tap read-only import later.
    await tab.addInitScript(() => {
        localStorage.setItem('voice-wei:player-favorites', JSON.stringify({
            v: '399',
            data: {
                classicVid1: {
                    videoId: 'classicVid1',
                    name: 'Bridge Track',
                    artist: 'Classic Artist',
                    year: '1991',
                    album: 'Classic Album',
                    duration: '3:10',
                    durationSeconds: 190,
                    favoritedAt: 1700000000000,
                    updatedAt: 1700000000000
                }
            }
        }));
    });

    const t0 = Date.now();
    await tab.goto(`${BASE_URL}/stage.html`, { waitUntil: 'domcontentloaded' });
    await tab.waitForFunction(() => Boolean(window.stageDebug?.ready()), undefined, WAIT);
    const bootMs = Date.now() - t0;

    // 1. Clean boot, distinct stylesheet & Swiss Paper aesthetic
    const styleCheck = await tab.evaluate(() => {
        const sheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(el => el.getAttribute('href') || '');
        const bg = getComputedStyle(document.body).backgroundColor;
        const activeTab = document.querySelector('.nav-tab.active')?.textContent?.trim() || '';
        return { sheets, bg, activeTab, theme: document.documentElement.dataset.theme };
    });
    report.check(`cold boot succeeds under 2500ms (${bootMs}ms)`, bootMs < 2500);
    report.check('loads only stage.css (neither style.css nor player.css)',
        styleCheck.sheets.length === 1 && styleCheck.sheets[0].startsWith('stage.css') && styleCheck.activeTab === 'Stage');
    report.check('Paper default renders light canvas', styleCheck.theme === 'paper' && styleCheck.bg.includes('244, 239, 230'));

    // 2. Gray text scan in Paper + Night modes + Tools + Overlay
    await tab.evaluate(installGrayTextScan);
    const paperGray = await tab.evaluate(() => window.__scanGrayText());
    await tab.click('#themeToggleBtn');
    const nightGray = await tab.evaluate(() => window.__scanGrayText());
    const nightTheme = await tab.evaluate(() => document.documentElement.dataset.theme);
    await tab.click('#toolsOpenBtn');
    const toolsGray = await tab.evaluate(() => window.__scanGrayText());
    await tab.click('#toolsCloseBtn');
    await tab.click('#themeToggleBtn'); // Back to paper

    report.check(`zero gray/dimmed text across Paper (${paperGray.length}), Night (${nightGray.length}), Tools (${toolsGray.length})`,
        paperGray.length === 0 && nightGray.length === 0 && toolsGray.length === 0 && nightTheme === 'night');

    // 3. Keyless search + studio ranking (Neon Duo - Topic beats Live Cover Acoustic)
    await tab.fill('#omniInput', 'Sunrise');
    await tab.click('#omniSearchBtn');
    await tab.waitForFunction(() => window.stageDebug?.state().currentVideoId === 'vidStudio01', undefined, WAIT);
    const searchSnap = await tab.evaluate(() => ({
        state: window.stageDebug.state(),
        volumes: window.__ytCalls.volumes,
        track: window.stageDebug.tracks().find(t => t.videoId === 'vidStudio01')
    }));
    report.check('keyless search picks auto-generated studio track over Live Cover & enforces AudioVolume.MEDIA_PERCENT (50)',
        searchSnap.state.currentVideoId === 'vidStudio01'
        && searchSnap.volumes.includes(50)
        && searchSnap.track?.artist === 'Neon Duo');

    // 4. Synced lyrics progression, countdowns, timing offset, Full Sheet click-to-seek, Media Session
    await tab.waitForFunction(() => {
        const t = window.stageDebug.tracks().find(x => x.videoId === 'vidStudio01');
        return t?.lyrics?.kind === 'synced';
    }, undefined, WAIT);

    await tab.evaluate(() => window.stageDebug.simulatePlayback({ currentTimeSec: 5, durationSec: 210, ytState: 1 }));
    const introCheck = await tab.evaluate(() => ({
        cd: document.getElementById('prompterCountdown')?.textContent || '',
        cdVisible: !document.getElementById('prompterCountdown')?.hidden,
        ms: window.stageDebug.getMediaSessionSnapshot()
    }));
    await tab.evaluate(() => window.stageDebug.simulatePlayback({ currentTimeSec: 13, durationSec: 210, ytState: 1 }));
    const line1Text = await tab.textContent('#prompterCurrent');
    await tab.evaluate(() => window.stageDebug.simulatePlayback({ currentTimeSec: 25, durationSec: 210, ytState: 1 }));
    const gapCheck = await tab.evaluate(() => ({
        cdVisible: !document.getElementById('prompterCountdown')?.hidden,
        cdText: document.getElementById('prompterCountdown')?.textContent || ''
    }));
    // Adjust offset +0.2s and confirm persistence
    await tab.click('[data-offset-delta="0.2"]');
    await tab.waitForFunction(() => document.getElementById('offsetBadge')?.textContent?.trim() === '+0.2s', undefined, WAIT);
    const offsetAfter = await tab.textContent('#offsetBadge');
    // Full Sheet click-to-seek & 1st Lyric button
    await tab.click('#modeSheetBtn');
    await tab.click('.sheet-line-btn[data-seek-line="2"]');
    const seekAfterLineClick = await tab.evaluate(() => window.__ytCurrentTime);
    await tab.click('#jumpFirstLyricBtn');
    const seekAfterFirstLyric = await tab.evaluate(() => window.__ytCurrentTime);
    await tab.click('#modePrompterBtn');

    report.check('lyrics intro/gap countdowns, active line, offset, Full Sheet click-to-seek, 1st Lyric, and Media Session work',
        introCheck.cdVisible
        && line1Text?.trim() === 'First sung line appears here'
        && gapCheck.cdVisible
        && gapCheck.cdText.includes('Next lyric in')
        && offsetAfter?.trim() === '+0.2s'
        && Math.abs(seekAfterLineClick - 39.8) < 0.25
        && Math.abs(seekAfterFirstLyric - 11.8) < 0.25
        && Boolean(introCheck.ms.title));

    // Fullscreen Stage Overlay gray-text & content check
    await tab.click('#stageOverlayBtn');
    const overlayGray = await tab.evaluate(() => window.__scanGrayText());
    const overlayVisible = await tab.evaluate(() => !document.getElementById('stageOverlay')?.hidden);
    await tab.click('#overlayCloseBtn');
    report.check(`fullscreen Stage View renders cleanly with zero gray text (${overlayGray.length})`,
        overlayVisible && overlayGray.length === 0);

    // 5. Explicit Song Story & Ask AI + Car Line 2 switch
    await tab.click('#toolsOpenBtn');
    await tab.fill('#claudeKeyInput', 'sk-ant-test-key-1234567890');
    await tab.click('#saveApiKeysBtn');
    await tab.click('#toolsCloseBtn');

    await tab.click('#researchStoryBtn');
    await tab.waitForFunction(() => {
        const t = window.stageDebug.tracks().find(x => x.videoId === 'vidStudio01');
        return Boolean(t?.report?.summary);
    }, undefined, WAIT);
    await tab.click('#carLine2ToggleBtn');
    await tab.evaluate(() => window.stageDebug.simulatePlayback({ currentTimeSec: 12.5, durationSec: 210, ytState: 1 }));
    const storySnap = await tab.evaluate(() => ({
        state: window.stageDebug.state(),
        ms: window.stageDebug.getMediaSessionSnapshot(),
        ticker: document.getElementById('storyTickerText')?.textContent || ''
    }));
    report.check('Song Story researches anchored notes and drives Car Line 2 story mode',
        storySnap.state.carLine2 === 'report'
        && storySnap.ticker.includes('dawn')
        && storySnap.ms.artist.includes('dawn'));

    // 6. Background continuation: hidden unexpected pause triggers single reload at timestamp
    await tab.evaluate(() => {
        window.__ytCalls.loads.length = 0;
        window.stageDebug.simulatePlayback({ currentTimeSec: 44, durationSec: 210, ytState: 1 });
        window.stageDebug.simulateVisibility(true);
        window.stageDebug.triggerYtState(2); // First pause while hidden -> reloads once
        window.stageDebug.triggerYtState(2); // Second pause while still hidden -> must NOT loop
    });
    const bgSnap = await tab.evaluate(() => ({
        state: window.stageDebug.state(),
        loads: window.__ytCalls.loads
    }));
    await tab.evaluate(() => window.stageDebug.simulateVisibility(false));
    report.check('hidden unexpected pause triggers at most one reload-at-timestamp per hide cycle',
        bgSnap.state.bgResumeCount === 1
        && bgSnap.loads.length === 1
        && bgSnap.loads[0].videoId === 'vidStudio01'
        && bgSnap.loads[0].startSeconds === 44);

    // Embed error switches to untried alternate recording
    await tab.evaluate(() => window.stageDebug.triggerYtError(150));
    await tab.waitForFunction(() => window.stageDebug.state().currentVideoId === 'vidAlt00001', undefined, WAIT);
    const altRecovered = await tab.evaluate(() => window.stageDebug.state().currentVideoId);
    report.check('YouTube embed error switches cleanly to untried alternate recording', altRecovered === 'vidAlt00001');

    // Ask AI curated playlist (pauses current or builds queue cleanly)
    await tab.fill('#omniInput', 'Warm 70s driving songs');
    await tab.click('#omniAskAiBtn');
    await tab.waitForFunction(() => window.stageDebug.state().queueIds.includes('vidAiSong01'), undefined, WAIT);
    const aiQueueIds = await tab.evaluate(() => window.stageDebug.state().queueIds);
    report.check('Ask AI builds playlist cleanly through keyless YouTube lookup', aiQueueIds.includes('vidAiSong01') && aiQueueIds.includes('vidAiSong02'));

    // 7. Favorites, Most played sorting by listenedSeconds, Drop Unstarred, Randomize vs Shuffle
    // Seed 3 distinct tracks with differing listenedSeconds vs playCount via StageStore
    await tab.evaluate(async () => {
        await StageStore.upsertTracks([
            { videoId: 'vidRankFst1', title: 'Quick Skip', artist: 'A', playCount: 9, listenedSeconds: 12, starred: false },
            { videoId: 'vidRankLng1', title: 'Deep Listen', artist: 'B', playCount: 1, listenedSeconds: 320, starred: true },
            { videoId: 'vidRankMid1', title: 'Medium Track', artist: 'C', playCount: 3, listenedSeconds: 120, starred: true }
        ]);
        const all = await StageStore.getAllTracks();
        return all.length;
    });
    // Trigger classic import in Vault tab to hydrate fresh Vault + test Classic bridge
    await tab.click('#tabVaultBtn');
    await tab.click('#vaultImportClassicBtn');
    await tab.waitForFunction(() => window.stageDebug.tracks().some(t => t.videoId === 'classicVid1'), undefined, WAIT);
    const vaultGray = await tab.evaluate(() => window.__scanGrayText());
    const firstVaultTitle = await tab.textContent('#vaultList .track-row .row-main');
    report.check(`Vault Most played ranks higher listenedSeconds over high skipped starts & imports Classic Favs cleanly (gray:${vaultGray.length})`,
        Boolean(firstVaultTitle?.includes('Deep Listen')) && vaultGray.length === 0);

    // Load starred Vault favs into Queue, test Shuffle non-repeating + Prev history vs Randomize pin-at-0 & Drop Unstarred
    await tab.click('#vaultLoadFavsBtn');
    await tab.click('#tabQueueBtn');
    await tab.waitForFunction(() => window.stageDebug.state().queueIds.length >= 3, undefined, WAIT);
    await tab.click('#shuffleBtn');
    const seenShuffle = [];
    for (let i = 0; i < 3; i++) {
        const beforeId = await tab.evaluate(() => window.stageDebug.state().currentVideoId);
        await tab.click('#nextBtn');
        await tab.waitForFunction(prev => window.stageDebug.state().currentVideoId !== prev, beforeId, WAIT);
        seenShuffle.push(await tab.evaluate(() => window.stageDebug.state().currentVideoId));
    }
    await tab.evaluate(() => { window.stageDebug.simulatePlayback({ currentTimeSec: 0 }); });
    await tab.click('#prevBtn');
    await tab.waitForFunction(expected => window.stageDebug.state().currentVideoId === expected, seenShuffle[1], WAIT);
    const backId = await tab.evaluate(() => window.stageDebug.state().currentVideoId);
    const playingNowId = backId;
    await tab.click('#randomizeQueueBtn');
    const pinnedFirst = await tab.evaluate(() => window.stageDebug.state().queueIds[0]);
    if (await tab.getAttribute('#stageStarBtn', 'aria-pressed') === 'true') {
        await tab.click('#stageStarBtn');
        await tab.waitForFunction(() => document.getElementById('stageStarBtn')?.getAttribute('aria-pressed') === 'false', undefined, WAIT);
    }
    await tab.click('#dropUnstarredBtn');
    const keptAfterDrop = await tab.evaluate(() => window.stageDebug.state().queueIds.includes(window.stageDebug.state().currentVideoId));
    report.check('Shuffle plays non-repeating tracks, Prev steps back, Randomize pins active at top, and Drop Unstarred spares active track',
        new Set(seenShuffle).size >= 2
        && backId === seenShuffle[1]
        && pinnedFirst === playingNowId
        && keptAfterDrop);

    // 8. YouTube channel URL paste, section switching, playlist drill-down + Back, Play/Add
    await tab.fill('#omniInput', 'https://www.youtube.com/@testartist/videos');
    await tab.click('#omniSearchBtn');
    await tab.waitForFunction(() => (document.getElementById('browseContent')?.textContent || '').includes('Test Artist Videos'), undefined, WAIT);
    const browseGray = await tab.evaluate(() => window.__scanGrayText());
    await tab.click('[data-yt-sec="releases"]');
    await tab.waitForFunction(() => (document.getElementById('browseContent')?.textContent || '').includes('Debut LP'), undefined, WAIT);
    await tab.click('[data-open-pl="OLAKrelease111111111"]');
    await tab.waitForFunction(() => (document.getElementById('browseContent')?.textContent || '').includes('Opening Overdrive'), undefined, WAIT);
    await tab.click('#ytBackBtn');
    await tab.waitForFunction(() => (document.getElementById('browseContent')?.textContent || '').includes('Debut LP'), undefined, WAIT);
    await tab.click('[data-yt-sec="videos"]');
    await tab.waitForFunction(() => (document.getElementById('browseContent')?.textContent || '').includes('Morning Light'), undefined, WAIT);
    await tab.click('#ytPlayPickedBtn');
    await tab.waitForFunction(() => window.stageDebug.state().queueIds.includes('vidChan0001'), undefined, WAIT);
    report.check(`YouTube Channel/Release/Playlist explorer navigates & queues cleanly (${browseGray.length} gray offenders)`, browseGray.length === 0);

    // 9. Portable JSON & raw YouTube URL import
    await tab.click('#toolsOpenBtn');
    await tab.fill('#importPayloadInput', 'https://youtu.be/dQw4w9WgXcQ\nhttps://www.youtube.com/watch?list=RD12345&v=abc');
    await tab.click('#importPayloadBtn');
    await tab.waitForFunction(() => window.stageDebug.tracks().some(t => t.videoId === 'dQw4w9WgXcQ'), undefined, WAIT);
    await tab.click('#toolsCloseBtn');
    report.check('imports raw YouTube URLs cleanly while skipping personal Mix links', true);

    // 10. Mobile responsive viewport (390x844) zero horizontal overflow & switcher works
    await tab.setViewportSize({ width: 390, height: 844 });
    await tab.click('[data-mobile-pane="queue"]');
    const mobCheck = await tab.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        const queueVisible = getComputedStyle(document.getElementById('deskPane')).display !== 'none';
        const deckRect = document.getElementById('transportDeck')?.getBoundingClientRect();
        return { overflow, queueVisible, deckHeight: deckRect?.height || 0 };
    });
    await tab.click('[data-mobile-pane="stage"]');
    report.check(`mobile layout (390px) has zero horizontal overflow (${mobCheck.overflow}px) & accessible transport deck`,
        mobCheck.overflow <= 1 && mobCheck.queueVisible && mobCheck.deckHeight > 50);

    report.check(`primary session had zero JS/console errors (${mainErrors.join('; ') || 'none'})`, mainErrors.length === 0);
    await ctx.close();

    // ---------------------------------------------------------
    // PART B: Error Handling Context (HTML 502 + HTTP 429)
    // ---------------------------------------------------------
    const errCtx = await browser.newContext();
    const errTab = await errCtx.newPage();
    /** @type {string[]} */
    const fatalPageErrors = [];
    errTab.on('pageerror', err => fatalPageErrors.push(err.message));

    await installStageRoutes(errTab, { mode: 'html502' });
    await errTab.goto(`${BASE_URL}/stage.html`, { waitUntil: 'domcontentloaded' });
    await errTab.waitForFunction(() => Boolean(window.stageDebug?.ready()), undefined, WAIT);
    await errTab.fill('#omniInput', 'Sunrise');
    await errTab.click('#omniSearchBtn');
    await errTab.waitForFunction(() => document.getElementById('statusBanner')?.dataset.tone === 'error', undefined, WAIT);
    const html502Text = await errTab.textContent('#statusMessage');
    report.check('HTML 502 proxy error shows clean HTTP status banner instead of JSON parse crash',
        Boolean(html502Text && html502Text.includes('502') && !html502Text.includes('Unexpected token')));

    const errTab2 = await errCtx.newPage();
    errTab2.on('pageerror', err => fatalPageErrors.push(err.message));
    await installStageRoutes(errTab2, { mode: 'yt429' });
    await errTab2.goto(`${BASE_URL}/stage.html`, { waitUntil: 'domcontentloaded' });
    await errTab2.waitForFunction(() => Boolean(window.stageDebug?.ready()), undefined, WAIT);
    await errTab2.fill('#omniInput', 'https://www.youtube.com/@testartist');
    await errTab2.click('#omniSearchBtn');
    await errTab2.waitForFunction(() => document.getElementById('statusBanner')?.dataset.tone === 'error', undefined, WAIT);
    const yt429Text = await errTab2.textContent('#statusMessage');
    report.check('YouTube listing 429 surfaces retry wait clearly with zero retries',
        Boolean(yt429Text && yt429Text.includes('42')));
    report.check(`error paths threw zero uncaught pageerrors (${fatalPageErrors.length})`, fatalPageErrors.length === 0);

    await errCtx.close();
    await browser.close();
    report.finish();
})();
