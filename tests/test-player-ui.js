// @ts-check
// Lyrics page layout and curation contract (the 2026-09-27 redo): prominent
// transport, one-tap favorites, unload, live Favorites only, a notched seek
// scale, one-line rows, and the owner display rules (no gray text). Play and
// Next never change the now-playing card's height or move the page, and the
// track and position buttons sit directly on the seek bar at phone and wide
// widths.

const { BASE_URL, launch, collectErrors, installGrayTextScan, createReporter } = require('./helpers');

const PHONE = { width: 412, height: 915 };
const WIDE = { width: 1280, height: 800 };

// A clock-driven stand-in for the YouTube IFrame API: playback state and
// position are real to the page, and no external network is touched.
// window.__uiReadyDelayMs / __uiBufferMs stretch the player's creation and
// a buffering spell before each start, as a real first Play has them.
// window.__uiPlayerCalls lists the transport calls the page made, in order.
const FAKE_YOUTUBE_API = `(function () {
    window.__uiPlayerCalls = [];
    const logged = ['loadVideoById', 'playVideo', 'pauseVideo', 'stopVideo', 'seekTo'];
    class Player {
        constructor(id, opts) {
            this.opts = opts;
            this.videoId = opts.videoId;
            this.state = -1;
            this.base = 0;
            this.startedAt = 0;
            setTimeout(() => opts.events.onReady({ target: this }), window.__uiReadyDelayMs || 0);
        }
        now() { return this.state === 1 ? this.base + (performance.now() - this.startedAt) / 1000 : this.base; }
        setVolume() {}
        mute() {}
        getDuration() { return (window.__uiDurations || {})[this.videoId] || 200; }
        getCurrentTime() { return Math.min(this.now(), this.getDuration()); }
        getPlaybackRate() { return 1; }
        getPlayerState() { return this.state; }
        getVideoLoadedFraction() { return 0.5; }
        loadVideoById(id) { this.videoId = id; this.base = 0; this.state = -1; this.playVideo(); }
        playVideo() {
            const bufferMs = window.__uiBufferMs || 0;
            if (bufferMs > 0 && this.state !== 1) {
                this.state = 3;
                setTimeout(() => this.opts.events.onStateChange({ target: this, data: 3 }), 0);
                setTimeout(() => {
                    this.startedAt = performance.now();
                    this.state = 1;
                    this.opts.events.onStateChange({ target: this, data: 1 });
                }, bufferMs);
                return;
            }
            if (this.state !== 1) { this.startedAt = performance.now(); this.state = 1; }
            setTimeout(() => this.opts.events.onStateChange({ target: this, data: 1 }), 0);
        }
        pauseVideo() { this.base = this.now(); this.state = 2; }
        stopVideo() { this.base = 0; this.state = 5; }
        seekTo(time) { this.base = time; this.startedAt = performance.now(); }
        destroy() {}
        // The sounding song reaching its end, as YouTube reports it.
        end() { this.base = this.getDuration(); this.state = 0; this.opts.events.onStateChange({ target: this, data: 0 }); }
    }
    for (const name of logged) {
        const call = Player.prototype[name];
        Player.prototype[name] = function (...args) {
            window.__uiPlayerCalls.push(name);
            return call.apply(this, args);
        };
    }
    window.YT = { Player, PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
    if (typeof window.onYouTubeIframeAPIReady === 'function') window.onYouTubeIframeAPIReady();
})();`;

/** @param {string} name @param {string} artist @param {string} duration @param {boolean} starred @param {string} lyrics */
function song(name, artist, duration, starred, lyrics) {
    const videoId = `ui${name.toLowerCase().replace(/[^a-z]/g, '').slice(0, 9).padEnd(9, 'x')}`;
    const [m, s] = duration.split(':').map(Number);
    return {
        starred,
        lyrics,
        record: {
            videoId, name, artist, year: '1970', album: `${name} Album`, comment: `Note about ${name}`,
            searchTerm: `${artist} ${name}`, title: `${artist} - ${name}`, channelTitle: artist,
            duration, durationSeconds: m * 60 + s
        }
    };
}

const SONGS = [
    song('Amazing Grace', 'Judy Collins', '4:05', true, 'timed'),
    song('Shenandoah', 'Tennessee Ernie Ford', '3:08', false, 'timed'),
    song('Danny Boy', 'Harry Belafonte', '4:31', false, 'simple'),
    song('The Water Is Wide', 'Karla Bonoff', '3:52', true, 'timed'),
    song('Red River Valley', 'Marty Robbins', '2:47', false, 'none'),
    song('Greensleeves', 'Loreena McKennitt', '4:14', true, 'timed')
];
const EXTRA_FAVORITES = [
    song('Barbara Allen', 'Joan Baez', '4:26', true, 'timed'),
    song('The Parting Glass', 'The Wailin Jennys', '2:56', true, 'timed')
];

const TRANSITION_SONGS = [
    song('Wild Mountain Thyme', 'The Corries', '4:10', true, 'timed'),
    song('Scarborough Fair', 'Simon and Garfunkel', '3:10', false, 'timed')
];
// A blank timed line between two sung ones, the second long enough to wrap.
const TRANSITION_LYRICS = '[00:02.90]first line\n[00:03.20]\n[00:03.50]second line with quite a few more words than the first one had, so it wraps';

// One channel for the YouTube list card's display rules: titles long enough
// to trim at phone width, a guest video (its channel cell shows), and more
// pages (the load buttons show).
const YOUTUBE_LIST_ANSWERS = {
    channel: {
        channel: { id: 'UCuitestchannel000000000', title: 'UI Test Channel', handle: '@uitest' },
        sections: [
            { key: 'videos', title: 'Videos', playlistId: 'UULFuitestchannel000000000' },
            { key: 'playlists', title: 'Playlists' }
        ],
        playlists: [{ playlistId: 'PLuitest0001', title: 'A playlist with a title long enough to trim at phone width', videoCount: 1234 }],
        continuation: 'UI-TEST-PLAYLISTS-PAGE-2'
    },
    playlist: {
        playlist: { title: 'Videos', ownerTitle: 'UI Test Channel', videoCount: 250 },
        videos: [
            { videoId: 'uitestvid01', title: 'UI Test Channel - A video title long enough to trim at phone width', channelTitle: 'UI Test Channel', duration: '1:02:03', published: '2 weeks ago' },
            { videoId: 'uitestvid02', title: 'A guest video', channelTitle: 'Guest Channel With A Long Name', duration: '3:04', published: 'Streamed 5 years ago' }
        ],
        continuation: 'UI-TEST-VIDEOS-PAGE-2'
    }
};

/**
 * Play from rest, then Next, with a tap each (a tap is when the reported
 * jump happened, so layout shifts right after input count too). The first
 * song's lyrics are held until its identity intro ends, so one Play walks
 * the card through player loading, buffering, the identity intro, an empty
 * lyric row, the lyrics arriving, a blank timed line, and a wrapping line;
 * Next then crosses a song boundary. Every animation frame records the
 * card's heights; the returned cluster geometry is measured while playing.
 * @param {import('playwright').Browser} browser
 * @param {{ width: number, height: number }} viewport
 * @param {string[]} errors
 */
async function playTransition(browser, viewport, errors) {
    const ctx = await browser.newContext({ viewport, hasTouch: true });
    await ctx.route('https://www.youtube.com/iframe_api', route => route.fulfill({
        contentType: 'text/javascript', body: FAKE_YOUTUBE_API
    }));
    await ctx.route('https://i.ytimg.com/**', route => route.fulfill({ status: 204, body: '' }));
    const [first, second] = TRANSITION_SONGS;
    /** @type {(value?: unknown) => void} */
    let releaseFirstLyrics = () => {};
    const firstLyricsHeld = new Promise(resolve => { releaseFirstLyrics = resolve; });
    await ctx.route(/\/proxy\.php\?.*lyrics=search/, async route => {
        const track = new URL(route.request().url()).searchParams.get('track_name') || '';
        const entry = TRANSITION_SONGS.find(candidate => candidate.record.name === track);
        if (entry === first) await firstLyricsHeld;
        await route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify(entry ? [{
                trackName: entry.record.name,
                artistName: entry.record.artist,
                albumName: entry.record.album,
                duration: entry.record.durationSeconds,
                instrumental: false,
                plainLyrics: 'first line\nsecond line',
                syncedLyrics: TRANSITION_LYRICS
            }] : [])
        });
    });
    const tab = await ctx.newPage();
    collectErrors(tab, `player-ui ${viewport.width}px`, errors);
    await tab.goto(`${BASE_URL}/player.html`, { waitUntil: 'domcontentloaded' });
    await tab.waitForFunction(() => window.__voiceWeiStartup?.ready === true);
    await tab.evaluate(songs => {
        SettingsStore.saveJson(StorageKeys.PLAYER_PLAYLIST, {
            items: songs.map(entry => ({ ...entry, sourceKind: 'search', sourceLabel: 'UI test', sourceSearchTerm: entry.searchTerm })),
            currentPlaylistIndex: 0
        });
    }, TRANSITION_SONGS.map(entry => entry.record));
    await tab.reload({ waitUntil: 'domcontentloaded' });
    await tab.waitForFunction(() => {
        const c = window.musicController;
        return window.__voiceWeiStartup?.ready === true
            && c.playlist[0]?.lyricsStatus === 'loading' && c.playlist[1]?.lyricsStatus === 'ready';
    });
    await tab.evaluate(() => {
        window.__uiReadyDelayMs = 300;
        window.__uiBufferMs = 300;
        const c = window.musicController;
        const card = /** @type {HTMLElement} */ (document.getElementById('playlistTransportBar'));
        const info = /** @type {HTMLElement} */ (card.querySelector('.now-playing-info'));
        const lyricRow = /** @type {HTMLElement} */ (document.getElementById('transportBarLyric'));
        const status = /** @type {HTMLElement} */ (document.getElementById('status'));
        /** @param {HTMLElement} el */
        const height = el => Math.round(el.getBoundingClientRect().height * 10) / 10;
        const run = {
            frames: /** @type {any[]} */ ([]),
            shifts: /** @type {string[]} */ ([]),
            observable: PerformanceObserver.supportedEntryTypes.includes('layout-shift'),
            stop: false
        };
        window.__transition = run;
        new PerformanceObserver(list => {
            for (const entry of /** @type {any[]} */ (list.getEntries())) {
                const moved = (entry.sources || []).map(source => source.node?.id || source.node?.className || source.node?.nodeName);
                run.shifts.push(`${Math.round(entry.startTime)}ms ${entry.value.toFixed(4)} ${moved.join(',')}`);
            }
        }).observe({ type: 'layout-shift' });
        const sample = () => {
            run.frames.push({
                card: height(card),
                info: height(info),
                lyricRow: lyricRow.hidden ? 0 : height(lyricRow),
                status: height(status),
                lyric: lyricRow.textContent,
                phase: c.playback.status,
                buffering: c.playback.player?.getPlayerState() === 3
            });
            if (!run.stop) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    });
    await tab.waitForTimeout(150);
    await tab.tap('#transportPlayPauseBtn');
    await tab.waitForFunction(() => window.musicController.isPlaying
        && window.musicController.currentPlaybackTime() >= 2
        && document.getElementById('transportBarLyric')?.textContent === '\u00A0');
    releaseFirstLyrics();
    await tab.waitForFunction(() => document.getElementById('transportBarLyric')?.textContent?.startsWith('second line'));
    await tab.tap('#transportNextBtn');
    await tab.waitForFunction(name => window.musicController.playingPlaylistItem()?.name === name
        && window.musicController.isPlaying
        && window.musicController.playback.player?.getPlayerState() === 1, second.record.name);
    await tab.waitForTimeout(300);

    const result = await tab.evaluate(() => {
        const run = window.__transition;
        run.stop = true;
        /** @param {string} key */
        const distinct = key => [...new Set(run.frames.map(frame => frame[key]))];
        /** @param {Element} el */
        const box = el => el.getBoundingClientRect();
        const rows = ['now-playing-transport', 'seek-scale', 'now-playing-seek']
            .map(name => /** @type {HTMLElement} */ (document.querySelector(`#playlistTransportBar .${name}`)));
        const [transport, scale, position] = rows.map(box);
        const track = box(/** @type {HTMLElement} */ (document.getElementById('transportProgressTrack')));
        /** @param {Element} row */
        const buttons = row => Array.from(row.querySelectorAll('button')).map(button => ({
            label: button.textContent?.trim() || button.getAttribute('aria-label') || '',
            left: box(button).left,
            width: box(button).width,
            height: box(button).height,
            disabled: /** @type {HTMLButtonElement} */ (button).disabled
        }));
        return {
            frames: run.frames.length,
            cards: distinct('card'),
            infos: distinct('info'),
            lyricRows: distinct('lyricRow'),
            statuses: distinct('status'),
            lyrics: distinct('lyric'),
            phases: distinct('phase'),
            buffered: run.frames.some(frame => frame.buffering),
            shifts: run.shifts,
            observable: run.observable,
            cluster: {
                siblings: rows.every((row, index) => index === 0 || row.previousElementSibling === rows[index - 1]),
                gaps: [scale.top - transport.bottom, position.top - scale.bottom].map(gap => Math.round(gap * 10) / 10),
                trackGaps: [track.top - transport.bottom, position.top - track.bottom].map(Math.round),
                edges: [transport, scale, position].map(rect => [Math.round(rect.left), Math.round(rect.right)]),
                transportButtons: buttons(rows[0]),
                positionButtons: buttons(rows[2])
            }
        };
    });
    await ctx.close();
    const identity = /** @param {{ record: { artist: string, name: string, year: string, album: string } }} entry */ entry =>
        [entry.record.artist, entry.record.name, entry.record.year, entry.record.album].join(' - ');
    return { ...result, firstIdentity: identity(first), secondIdentity: identity(second) };
}

(async () => {
    const report = createReporter('player page layout and curation');
    const browser = await launch();
    // Timed in real seconds, so they run alongside the rest of the suite.
    const transitions = Promise.all([PHONE, WIDE].map(viewport => playTransition(browser, viewport, report.errors)
        .then(result => ({ viewport, ...result }))));
    const ctx = await browser.newContext({ viewport: PHONE });
    await ctx.route('https://www.youtube.com/iframe_api', route => route.fulfill({
        contentType: 'text/javascript', body: FAKE_YOUTUBE_API
    }));
    await ctx.route('https://i.ytimg.com/**', route => route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    }));
    const all = [...SONGS, ...EXTRA_FAVORITES];
    await ctx.route(/\/proxy\.php\?.*lyrics=search/, route => {
        const track = new URL(route.request().url()).searchParams.get('track_name') || '';
        const entry = all.find(candidate => candidate.record.name === track);
        const records = !entry || entry.lyrics === 'none' ? [] : [{
            trackName: entry.record.name,
            artistName: entry.record.artist,
            albumName: entry.record.album,
            duration: entry.record.durationSeconds,
            instrumental: false,
            plainLyrics: 'first line\nsecond line',
            syncedLyrics: entry.lyrics === 'timed' ? '[00:10.00]first line\n[00:20.00]second line' : null
        }];
        route.fulfill({ contentType: 'application/json', body: JSON.stringify(records) });
    });
    await ctx.route(/\/proxy\.php\?.*youtube=/, route => {
        const operation = new URL(route.request().url()).searchParams.get('youtube') || '';
        route.fulfill({ contentType: 'application/json', body: JSON.stringify(YOUTUBE_LIST_ANSWERS[operation]) });
    });
    // The car's next button reaches the page as a Media Session action, and
    // any media element pause is recorded for the song-change checks.
    await ctx.addInitScript(() => {
        window.__mediaSessionHandlers = {};
        const setActionHandler = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
        navigator.mediaSession.setActionHandler = (action, handler) => {
            window.__mediaSessionHandlers[action] = handler;
            setActionHandler(action, handler);
        };
        window.__mediaPauses = [];
        const pause = HTMLMediaElement.prototype.pause;
        HTMLMediaElement.prototype.pause = function () {
            window.__mediaPauses.push(this.hasAttribute('data-media-session-keep-alive') ? 'keep-alive' : this.tagName);
            return pause.call(this);
        };
    });
    const tab = await ctx.newPage();
    collectErrors(tab, 'player-ui', report.errors);

    await tab.goto(`${BASE_URL}/player.html`, { waitUntil: 'domcontentloaded' });
    await tab.waitForFunction(() => window.__voiceWeiStartup?.ready === true);
    await tab.evaluate(({ songs, favorites }) => {
        SettingsStore.saveJson(StorageKeys.PLAYER_PLAYLIST, {
            items: songs.map(entry => ({ ...entry, sourceKind: 'search', sourceLabel: 'UI test', sourceSearchTerm: entry.searchTerm })),
            currentPlaylistIndex: 0
        });
        SettingsStore.saveJson(StorageKeys.PLAYER_FAVORITES, Object.fromEntries(
            favorites.map((entry, index) => [entry.videoId, { ...entry, favoritedAt: 1000 + index }])
        ));
    }, {
        songs: SONGS.map(entry => entry.record),
        favorites: all.filter(entry => entry.starred).map(entry => entry.record)
    });
    await tab.reload({ waitUntil: 'domcontentloaded' });
    await tab.waitForFunction(() => window.__voiceWeiStartup?.ready === true);
    await tab.evaluate(durations => { window.__uiDurations = durations; },
        Object.fromEntries(all.map(entry => [entry.record.videoId, entry.record.durationSeconds])));
    await tab.waitForFunction(() => {
        const c = window.musicController;
        return c.lyricsFetchQueue.length === 0 && c.lyricsFetchActive === 0 && c.lyricsLookupsInFlight.size === 0
            && c.playlist.every(item => item.lyricsStatus !== 'idle' && item.lyricsStatus !== 'loading');
    });

    // ---- At rest, the card shows the restored selection and its lyric state.
    const atRest = await tab.evaluate(() => ({
        identity: document.querySelector('#transportBarInfo .now-playing-name')?.textContent,
        bigLyrics: document.getElementById('lyricsOverlayBtn')?.textContent,
        playLabel: document.getElementById('transportPlayPauseBtn')?.getAttribute('aria-label')
    }));
    report.check(`at rest the now-playing card names the selected song and its lyric state ("${atRest.identity}", "${atRest.bigLyrics}")`,
        atRest.identity === 'Amazing Grace'
        && atRest.bigLyrics === 'Big \u00b7 timed'
        && atRest.playLabel === 'Play');

    // ---- Play the first song at 21s so the card, lyric row, and scale are live.
    await tab.evaluate(() => { void window.musicController.playVideo(window.musicController.playlist[0]); });
    await tab.waitForFunction(() => window.musicController.isPlaying === true);
    await tab.evaluate(() => {
        const c = window.musicController;
        c.playback.player.seekTo(21, true);
        c.resyncProgressClock();
    });
    await tab.waitForFunction(() => document.getElementById('transportBarTimeCurrent')?.textContent === '0:21');

    const layout = await tab.evaluate(() => {
        const rect = id => /** @type {HTMLElement} */ (document.getElementById(id)).getBoundingClientRect();
        const card = rect('playlistTransportBar');
        const shuffle = rect('transportShuffleBtn');
        const prev = rect('transportPrevBtn');
        const play = rect('transportPlayPauseBtn');
        const next = rect('transportNextBtn');
        const labels = Array.from(document.querySelectorAll('#transportProgressTicks .seek-tick-label'))
            .map(label => label.textContent);
        return {
            cardShare: card.height / window.innerHeight,
            transportHeights: [shuffle.height, prev.height, play.height, next.height],
            playWidthRatio: play.width / prev.width,
            transportIsLargest: Array.from(document.querySelectorAll('main button'))
                .filter(button => button.getBoundingClientRect().height > 0)
                .every(button => button.getBoundingClientRect().height <= play.height + 0.5),
            playLabel: document.getElementById('transportPlayPauseBtn')?.getAttribute('aria-label'),
            identity: [
                document.querySelector('#transportBarInfo .now-playing-name')?.textContent,
                document.querySelector('#transportBarInfo .now-playing-detail')?.textContent
            ],
            lyric: document.getElementById('transportBarLyric')?.textContent,
            ticks: document.querySelectorAll('#transportProgressTicks .seek-tick').length,
            labels,
            elapsed: document.getElementById('transportBarTimeCurrent')?.textContent,
            remaining: document.getElementById('transportBarTimeTotal')?.textContent,
            sliderValue: document.getElementById('transportProgressTrack')?.getAttribute('aria-valuetext')
        };
    });
    report.check(`transport is the largest control and the now-playing card stays under half the phone screen (${Math.round(layout.cardShare * 100)}%, buttons ${layout.transportHeights.map(Math.round).join('/')}px)`,
        layout.cardShare < 0.5
        && layout.transportHeights.every(height => height >= 56)
        && layout.playWidthRatio >= 1.4
        && layout.transportIsLargest
        && layout.playLabel === 'Pause'
        && layout.identity.join('|') === 'Amazing Grace|Judy Collins \u00b7 1970'
        && layout.lyric === 'second line');
    report.check(`seek scale shows notches, both endpoints, and the current value (${layout.labels.join(' ')}; ${layout.elapsed} / ${layout.remaining})`,
        layout.ticks === 6
        && layout.labels.join('|') === '0:00|1:00|2:00|3:00|4:05'
        && layout.elapsed === '0:21'
        && layout.remaining === '-3:44'
        && layout.sliderValue === '0:21 of 4:05');

    // ---- Owner display rules: no gray text anywhere visible, one-line rows.
    await tab.evaluate(installGrayTextScan);
    const displayRules = await tab.evaluate(() => {
        const offenders = window.__scanGrayText();
        const rows = Array.from(document.querySelectorAll('#playlistBody .playlist-row'));
        const rowHeights = () => rows.filter(row => !row.hidden).map(row => Math.round(row.getBoundingClientRect().height));
        const plainHeights = rowHeights();
        window.musicController.settings.showSongNotes = true;
        window.musicController.applySongNotesVisibility();
        const notesHeights = rowHeights();
        const noteShown = getComputedStyle(/** @type {Element} */ (document.querySelector('.playlist-song-comment'))).display !== 'none';
        window.musicController.settings.showSongNotes = false;
        window.musicController.applySongNotesVisibility();

        // Every workspace view + secondary surface, then Big Lyrics with its options.
        window.musicController.setWorkspaceView('lyrics');
        const lyricsOffenders = window.__scanGrayText();
        window.musicController.setWorkspaceView('tools');
        const toolsOffenders = window.__scanGrayText();
        window.musicController.setWorkspaceView('queue');
        document.getElementById('settingsPanel').style.display = 'block';
        window.musicController.toggleLogPanel();
        window.musicController.showRequest('a typed request');
        const panelOffenders = window.__scanGrayText();
        document.getElementById('settingsPanel').style.display = 'none';
        window.musicController.toggleLogPanel();
        window.musicController.openLyricsOverlay();
        window.musicController.toggleLyricsConfig();
        const overlayOffenders = window.__scanGrayText();
        window.musicController.closeLyricsOverlay();
        return {
            offenders: [...offenders, ...lyricsOffenders, ...toolsOffenders, ...panelOffenders, ...overlayOffenders],
            plainHeights,
            notesHeights,
            noteShown
        };
    });
    report.check(`no gray text on the page (${displayRules.offenders.length} offenders${displayRules.offenders.length ? ': ' + displayRules.offenders.slice(0, 6).join('; ') : ''})`,
        displayRules.offenders.length === 0);
    report.check(`playlist rows stay one line, notes included (${displayRules.plainHeights[0]}px / ${displayRules.notesHeights[0]}px)`,
        displayRules.noteShown
        && displayRules.plainHeights.length === SONGS.length
        && displayRules.plainHeights.every(height => height <= 48)
        && displayRules.notesHeights.join() === displayRules.plainHeights.join());

    // ---- The YouTube list card, videos (one picked) and playlists alike.
    const youtubeRules = await tab.evaluate(async () => {
        const c = window.musicController;
        const link = PlayerYouTubeLists.parseLink('https://www.youtube.com/@uitest');
        if (!link) return null;
        await c.openYouTubeListLink(link);
        /** @type {HTMLInputElement} */ (document.querySelector('#youtubeListRows [data-youtube-pick]')).click();
        const heights = () => Array.from(document.querySelectorAll('#youtubeListRows .youtube-list-row'))
            .map(row => Math.round(row.getBoundingClientRect().height));
        const videoHeights = heights();
        const videoOffenders = window.__scanGrayText();
        /** @type {HTMLElement} */ (document.querySelector('[data-youtube-section="playlists"]')).click();
        const playlistHeights = heights();
        const playlistOffenders = window.__scanGrayText();
        c.closeYouTubeList();
        return { videoHeights, playlistHeights, offenders: [...videoOffenders, ...playlistOffenders] };
    });
    report.check(`the YouTube list card has no gray text and one-line rows (${youtubeRules
        ? `${youtubeRules.videoHeights.join('/')}px videos, ${youtubeRules.playlistHeights.join('/')}px playlists; ${youtubeRules.offenders.slice(0, 4).join('; ') || 'no offenders'}`
        : 'the link did not parse'})`,
        youtubeRules !== null
        && youtubeRules.videoHeights.length === 2 && youtubeRules.playlistHeights.length === 1
        && [...youtubeRules.videoHeights, ...youtubeRules.playlistHeights].every(height => height <= 48)
        && youtubeRules.offenders.length === 0);

    // ---- Star from the now-playing card; every view follows.
    const nowPlayingStar = await tab.evaluate(() => {
        const c = window.musicController;
        const shenandoah = c.playlist[1];
        void c.playVideo(shenandoah);
        const star = /** @type {HTMLButtonElement} */ (document.getElementById('nowPlayingStarBtn'));
        const rowStar = () => document.querySelector(`.playlist-row[data-item-id="${shenandoah.id}"] .favorite-btn`);
        const before = { card: star.classList.contains('favorited'), row: rowStar()?.classList.contains('favorited'), count: document.getElementById('playlistStarCount')?.textContent };
        star.click();
        const after = {
            card: star.classList.contains('favorited'),
            row: rowStar()?.classList.contains('favorited'),
            count: document.getElementById('playlistStarCount')?.textContent,
            stored: !!SettingsStore.peekData(StorageKeys.PLAYER_FAVORITES)?.[shenandoah.videoId],
            status: document.getElementById('status')?.textContent
        };
        /** @type {HTMLButtonElement} */ (rowStar()).click();
        const unstarredFromRow = { card: star.classList.contains('favorited'), label: star.getAttribute('aria-label') };
        return { before, after, unstarredFromRow };
    });
    report.check(`now-playing star and row stars are one favorite (${nowPlayingStar.before.count} -> ${nowPlayingStar.after.count} starred)`,
        !nowPlayingStar.before.card && !nowPlayingStar.before.row
        && nowPlayingStar.after.card && nowPlayingStar.after.row
        && nowPlayingStar.after.stored
        && Number(nowPlayingStar.after.count) === Number(nowPlayingStar.before.count) + 1
        && nowPlayingStar.after.status === 'Starred: Shenandoah'
        && !nowPlayingStar.unstarredFromRow.card
        && nowPlayingStar.unstarredFromRow.label === 'Star this song');

    // ---- Favorites only: live hide on unstar, and Next/Previous follow the view.
    const favoritesOnly = await tab.evaluate(() => {
        const c = window.musicController;
        const shownNames = () => c.playlist
            .filter(item => !document.querySelector(`.playlist-row[data-item-id="${item.id}"]`)?.hidden)
            .map(item => item.name);
        void c.playVideo(c.playlist[0]);
        const toggle = /** @type {HTMLInputElement} */ (document.getElementById('playlistFavoritesOnlyToggle'));
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change'));
        const shown = shownNames();
        const statusText = document.getElementById('playlistFilterStatusText')?.textContent || '';
        c.playNext();
        const afterNext = c.playingPlaylistItem()?.name;
        c.playNext();
        const afterSecondNext = c.playingPlaylistItem()?.name;
        c.playNext();
        const wrapped = c.playingPlaylistItem()?.name;
        c.playPrevious();
        const afterPrevious = c.playingPlaylistItem()?.name;
        const water = c.playlist.find(item => item.name === 'The Water Is Wide');
        /** @type {HTMLButtonElement} */ (document.querySelector(`.playlist-row[data-item-id="${water.id}"] .favorite-btn`)).click();
        const afterUnstar = shownNames();
        const hiddenStatus = document.getElementById('status')?.textContent;
        /** @type {HTMLButtonElement} */ (document.querySelector(`.playlist-row[data-item-id="${water.id}"] .favorite-btn`)).click();
        const afterRestar = shownNames();
        const persisted = SettingsStore.peekData(StorageKeys.PLAYER_SETTINGS)?.playlistFavoritesOnly;
        return { shown, statusText, afterNext, afterSecondNext, wrapped, afterPrevious, afterUnstar, hiddenStatus, afterRestar, persisted };
    });
    report.check(`Favorites only hides unstarred rows and updates live as stars change (${favoritesOnly.shown.join(', ')})`,
        favoritesOnly.shown.join('|') === 'Amazing Grace|The Water Is Wide|Greensleeves'
        && favoritesOnly.statusText.startsWith('Filtering for favorites only - 3 of 6 shown')
        && favoritesOnly.afterUnstar.join('|') === 'Amazing Grace|Greensleeves'
        && favoritesOnly.hiddenStatus === 'Unstarred: The Water Is Wide - hidden by Favorites only'
        && favoritesOnly.afterRestar.join('|') === 'Amazing Grace|The Water Is Wide|Greensleeves'
        && favoritesOnly.persisted === true);
    report.check(`Next and Previous step through the shown songs only (${favoritesOnly.afterNext} -> ${favoritesOnly.afterSecondNext} -> ${favoritesOnly.wrapped} <- ${favoritesOnly.afterPrevious})`,
        favoritesOnly.afterNext === 'The Water Is Wide'
        && favoritesOnly.afterSecondNext === 'Greensleeves'
        && favoritesOnly.wrapped === 'Amazing Grace'
        && favoritesOnly.afterPrevious === 'Greensleeves');

    // ---- Load favorites (one tap), Unload unstarred (keeps the playing song), Show all.
    const curation = await tab.evaluate(() => {
        const c = window.musicController;
        document.getElementById('playlistFilterCancelBtn')?.click();
        const showAllCleared = !c.settings.playlistFavoritesOnly
            && !/** @type {HTMLInputElement} */ (document.getElementById('playlistFavoritesOnlyToggle')).checked
            && c.playlist.every(item => !document.querySelector(`.playlist-row[data-item-id="${item.id}"]`)?.hidden);
        const countBefore = document.getElementById('loadFavoritesCount')?.textContent;
        document.getElementById('loadFavoritesBtn')?.click();
        const loaded = { count: document.getElementById('loadFavoritesCount')?.textContent, songs: c.playlist.length, status: document.getElementById('status')?.textContent };
        document.getElementById('loadFavoritesBtn')?.click();
        const reloadedStatus = document.getElementById('status')?.textContent;
        const danny = c.playlist.find(item => item.name === 'Danny Boy');
        void c.playVideo(danny);
        document.getElementById('unloadUnstarredBtn')?.click();
        return {
            showAllCleared,
            countBefore,
            loaded,
            reloadedStatus,
            afterUnload: c.playlist.map(item => item.name),
            rows: document.querySelectorAll('#playlistBody .playlist-row').length,
            playing: c.playingPlaylistItem()?.name,
            stillPlaying: c.isPlaying && !c.isPaused,
            unloadStatus: document.getElementById('status')?.textContent,
            persisted: SettingsStore.peekData(StorageKeys.PLAYER_PLAYLIST)?.items.map(item => item.name)
        };
    });
    report.check(`Show all clears Favorites only; Load favorites adds the missing ones in one tap (${curation.countBefore} -> ${curation.loaded.count})`,
        curation.showAllCleared
        && curation.countBefore === '+2'
        && curation.loaded.count === '+0'
        && curation.loaded.songs === 8
        && curation.loaded.status === 'Loaded 2 favorites'
        && curation.reloadedStatus === 'All 5 favorites are already in the playlist');
    report.check(`Unload unstarred drops unstarred songs but never cuts off the playing one (${curation.afterUnload.join(', ')})`,
        curation.afterUnload.join('|') === 'Amazing Grace|Danny Boy|The Water Is Wide|Greensleeves|Barbara Allen|The Parting Glass'
        && curation.rows === 6
        && curation.playing === 'Danny Boy'
        && curation.stillPlaying
        && curation.unloadStatus === 'Unloaded 2 unstarred songs; the playing song stays until you skip it'
        && curation.persisted?.join('|') === curation.afterUnload.join('|'));

    // ---- Shuffle playback mode (with filter + history) and Randomize order.
    const shuffleRun = await tab.evaluate(() => {
        const c = window.musicController;
        const shuffleBtn = /** @type {HTMLButtonElement} */ (document.getElementById('transportShuffleBtn'));
        const overlayShuffleBtn = /** @type {HTMLButtonElement} */ (document.getElementById('lyricsTransportShuffle'));
        const initiallyOff = !shuffleBtn.classList.contains('selected')
            && shuffleBtn.getAttribute('aria-pressed') === 'false';

        shuffleBtn.click();
        const turnedOn = shuffleBtn.classList.contains('selected')
            && shuffleBtn.getAttribute('aria-pressed') === 'true'
            && SettingsStore.peekData(StorageKeys.PLAYER_SETTINGS)?.shufflePlayback === true;

        c.openLyricsOverlay();
        const overlaySyncedOn = overlayShuffleBtn.classList.contains('selected')
            && overlayShuffleBtn.getAttribute('aria-pressed') === 'true';
        overlayShuffleBtn.click();
        const overlayToggledOff = !shuffleBtn.classList.contains('selected')
            && !overlayShuffleBtn.classList.contains('selected');
        overlayShuffleBtn.click();
        c.closeLyricsOverlay();

        // Filter to Favorites only (5 starred favorites + 1 unstarred Danny Boy currently playing).
        const favToggle = /** @type {HTMLInputElement} */ (document.getElementById('playlistFavoritesOnlyToggle'));
        favToggle.checked = true;
        favToggle.dispatchEvent(new Event('change'));
        const favNames = new Set(c.playlist.filter(item => c.isFavorite(item.videoId)).map(item => item.name));

        // Start on a starred song so all 5 favorites cycle without repeats.
        const startItem = c.playlist.find(item => c.isFavorite(item.videoId));
        void c.playVideo(startItem);
        const forward = [c.playingPlaylistItem()?.name];
        for (let i = 0; i < 6; i++) {
            c.playNext();
            forward.push(c.playingPlaylistItem()?.name);
        }
        const cycle = forward.slice(0, favNames.size);
        const allStarred = forward.every(name => favNames.has(name));
        const fullUniqueCycle = new Set(cycle).size === favNames.size;
        const noImmediateRepeat = forward.every((name, idx) => idx === 0 || name !== forward[idx - 1]);

        c.playPrevious();
        const back1 = c.playingPlaylistItem()?.name;
        c.playPrevious();
        const back2 = c.playingPlaylistItem()?.name;
        c.playNext();
        const fwdBack = c.playingPlaylistItem()?.name;

        // Randomize while playing pins the active song at index 0.
        const beforeRandomizeCount = c.playlist.length;
        const playingBeforeRandomize = c.playingPlaylistItem()?.name;
        document.getElementById('shufflePlaylistBtn')?.click();
        const pinnedFirst = c.playlist[0]?.name === playingBeforeRandomize
            && c.playlist.length === beforeRandomizeCount
            && c.isPlaying;

        // Clear filter and verify Shuffle stays persisted across reload, then turn off.
        document.getElementById('playlistFilterCancelBtn')?.click();
        return {
            initiallyOff,
            turnedOn,
            overlaySyncedOn,
            overlayToggledOff,
            favCount: favNames.size,
            forward,
            allStarred,
            fullUniqueCycle,
            noImmediateRepeat,
            backHistoryOk: back1 === forward[forward.length - 2]
                && back2 === forward[forward.length - 3]
                && fwdBack === forward[forward.length - 2],
            pinnedFirst
        };
    });
    report.check(`Shuffle playback cycles all ${shuffleRun.favCount} shown songs without repeats or hidden songs, and walks history on Previous (${shuffleRun.forward.join(' -> ')})`,
        shuffleRun.initiallyOff
        && shuffleRun.turnedOn
        && shuffleRun.overlaySyncedOn
        && shuffleRun.overlayToggledOff
        && shuffleRun.allStarred
        && shuffleRun.fullUniqueCycle
        && shuffleRun.noImmediateRepeat
        && shuffleRun.backHistoryOk);
    report.check('Randomize keeps the playing song pinned at index 0',
        shuffleRun.pinnedFirst);

    // Reload preserves Shuffle ON, then test idle Randomize and turning Shuffle OFF.
    await tab.reload({ waitUntil: 'domcontentloaded' });
    await tab.waitForFunction(() => window.__voiceWeiStartup?.ready === true);
    const idleAndPersist = await tab.evaluate(() => {
        const c = window.musicController;
        const shuffleBtn = /** @type {HTMLButtonElement} */ (document.getElementById('transportShuffleBtn'));
        const persistedOn = shuffleBtn.classList.contains('selected')
            && shuffleBtn.getAttribute('aria-pressed') === 'true';
        document.getElementById('shufflePlaylistBtn')?.click();
        const firstSong = c.playlist[c.currentPlaylistIndex]?.name || '';
        const cardSong = document.querySelector('#transportBarInfo .now-playing-name')?.textContent || '';
        shuffleBtn.click();
        const turnedOff = !shuffleBtn.classList.contains('selected')
            && SettingsStore.peekData(StorageKeys.PLAYER_SETTINGS)?.shufflePlayback === false;
        return { persistedOn, idleSynced: !!firstSong && firstSong === cardSong, turnedOff };
    });
    report.check('Shuffle setting persists across reload and idle Randomize updates Now Playing',
        idleAndPersist.persistedOn && idleAndPersist.idleSynced && idleAndPersist.turnedOff);

    // ---- Rearranged phone workspace tabs: Playlist, Lyrics & Song, Library & Tools.
    const phoneTabs = await tab.evaluate(() => {
        const c = window.musicController;
        const visible = id => (document.getElementById(id)?.getBoundingClientRect().height || 0) > 0;
        const ws = () => document.getElementById('lyricsWorkspace')?.getAttribute('data-view');
        const initialQueue = ws() === 'queue' && visible('playlistContainer') && !visible('lyricsPanel') && !visible('libraryTransferCard');
        document.getElementById('tabLyricsBtn')?.click();
        const lyricsTab = ws() === 'lyrics' && !visible('playlistContainer') && visible('lyricsPanel') && visible('songCard');
        document.getElementById('tabToolsBtn')?.click();
        const toolsTab = ws() === 'tools' && !visible('playlistContainer') && visible('libraryTransferCard') && visible('musicHistoryPanel') && visible('songLibraryPanel');
        document.getElementById('tabQueueBtn')?.click();
        const backToQueue = ws() === 'queue' && visible('playlistContainer') && !visible('libraryTransferCard');
        /** @type {HTMLElement | null} */ (document.querySelector('#playlistBody .lyrics-row-btn'))?.click();
        const rowChipOpenedLyrics = ws() === 'lyrics' && visible('lyricsPanel');
        document.getElementById('transportBarInfo')?.click();
        const barReturnedToQueue = ws() === 'queue' && visible('playlistContainer');
        c.setWorkspaceView('queue');
        return { initialQueue, lyricsTab, toolsTab, backToQueue, rowChipOpenedLyrics, barReturnedToQueue };
    });
    report.check('phone workspace switches cleanly between Playlist, Lyrics & Song, and Library & Tools',
        phoneTabs.initialQueue
        && phoneTabs.lyricsTab
        && phoneTabs.toolsTab
        && phoneTabs.backToQueue
        && phoneTabs.rowChipOpenedLyrics
        && phoneTabs.barReturnedToQueue);

    // ---- A linked-page build ends visibly at "tap Play": status, request card, and Play all on screen.
    const linkedPage = await tab.evaluate(() => {
        const c = window.musicController;
        c.showRequest('Linked page (onlyURL=true): https://example.test/album');
        c.updateStatus('Playlist ready: 6 songs - tap Play to start');
        const onScreen = id => {
            const box = /** @type {HTMLElement} */ (document.getElementById(id)).getBoundingClientRect();
            return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
        };
        document.querySelector('main').scrollTop = 0;
        const main = /** @type {HTMLElement} */ (document.querySelector('main'));
        const card = /** @type {HTMLElement} */ (document.getElementById('requestCard'));
        c.showRequest('Linked page (onlyURL=true): https://en.wikipedia.org/wiki/Rumours_(album)?with=a-long-unbroken-query-string');
        return {
            status: onScreen('status'),
            request: onScreen('requestCard'),
            play: onScreen('transportPlayPauseBtn'),
            urlWraps: card.scrollWidth <= card.clientWidth && main.scrollWidth <= main.clientWidth
        };
    });
    report.check('a linked-page build shows its request (long URLs wrap), the tap-Play status, and Play without scrolling',
        linkedPage.status && linkedPage.request && linkedPage.play && linkedPage.urlWraps);

    // ---- Big Lyrics: star and transport ride along; display options are canonical segment rows.
    const overlay = await tab.evaluate(() => {
        const c = window.musicController;
        c.openLyricsOverlay();
        const star = /** @type {HTMLButtonElement} */ (document.getElementById('lyricsOverlayStarBtn'));
        const starredBefore = star.classList.contains('favorited');
        star.click();
        const starredAfter = star.classList.contains('favorited');
        const cardAgrees = document.getElementById('nowPlayingStarBtn')?.classList.contains('favorited') === starredAfter;
        star.click();
        /** @type {HTMLElement} */ (document.querySelector('[data-lyrics-width="focus"]')).click();
        document.getElementById('lyricsFontUpBtn')?.click();
        const overlayStyle = () => getComputedStyle(/** @type {HTMLElement} */ (document.getElementById('lyricsOverlay')));
        const opaque = color => !/rgba\([^)]*,\s*0?\.\d+\)/.test(color);
        const dimOpaque = opaque(overlayStyle().backgroundColor);
        /** @type {HTMLElement} */ (document.querySelector('[data-lyrics-backdrop="blackout"]')).click();
        const blackOpaque = overlayStyle().backgroundColor === 'rgb(0, 0, 0)';
        /** @type {HTMLElement} */ (document.querySelector('[data-lyrics-backdrop="dim"]')).click();
        const view = {
            dimOpaque,
            blackOpaque,
            width: overlayStyle().getPropertyValue('--lyrics-overlay-width').trim(),
            focusSelected: document.querySelector('[data-lyrics-width="focus"]')?.classList.contains('selected'),
            size: document.getElementById('lyricsFontValue')?.textContent
        };
        /** @type {HTMLElement} */ (document.querySelector('[data-lyrics-width="wide"]')).click();
        document.getElementById('lyricsFontDownBtn')?.click();
        c.closeLyricsOverlay();
        return { starredBefore, starredAfter, cardAgrees, view };
    });
    report.check(`Big Lyrics stars the sounding song, uses fluid widths, and never lets the page show through (${overlay.view.width}, size ${overlay.view.size})`,
        overlay.starredAfter !== overlay.starredBefore
        && overlay.view.dimOpaque
        && overlay.view.blackOpaque
        && overlay.cardAgrees
        && overlay.view.width === '74%'
        && overlay.view.focusSelected
        && overlay.view.size === '112%');

    // ---- Song changes: every way of changing songs loads the next video
    // directly. Pausing the sounding one first is an explicit pause, which
    // Chrome answers by stopping the page's audio stream and reporting
    // "paused" over Bluetooth. Each switch also resumes a silent keep-alive
    // that Android paused, in the same step as the load, so the phone keeps
    // sounding while YouTube rebuilds its stream.
    await tab.evaluate(() => { void window.musicController.playVideo(window.musicController.playlist[0]); });
    await tab.waitForFunction(() => window.musicController.isPlaying === true && window.musicController.playback.player !== null);
    const switches = await tab.evaluate(() => {
        const c = window.musicController;
        const keepAlive = /** @type {HTMLAudioElement} */ (document.querySelector('audio[data-media-session-keep-alive]'));
        const anotherRow = () => {
            const playing = c.playingPlaylistItem();
            const target = c.playlist.find(item => item.id !== playing?.id);
            return /** @type {HTMLElement} */ (document.querySelector(`.playlist-row[data-item-id="${target?.id}"]`));
        };
        /** @type {Array<[string, () => void]>} */
        const paths = [
            ['Next', () => document.getElementById('transportNextBtn')?.click()],
            ['Previous', () => document.getElementById('transportPrevBtn')?.click()],
            ['row tap', () => anotherRow().click()],
            ['song end', () => c.playback.player.end()],
            ['car next', () => window.__mediaSessionHandlers.nexttrack({ action: 'nexttrack' })]
        ];
        return paths.map(([label, act]) => {
            keepAlive.pause();
            window.__uiPlayerCalls.length = 0;
            window.__mediaPauses.length = 0;
            const from = c.playingPlaylistItem()?.name;
            act();
            const calls = window.__uiPlayerCalls.slice();
            const load = calls.indexOf('loadVideoById');
            return {
                label,
                changed: !!from && c.playingPlaylistItem()?.name !== from,
                calls: calls.join(' '),
                pausedFirst: load < 0
                    || calls.slice(0, load).some(name => name === 'pauseVideo' || name === 'stopVideo')
                    || window.__mediaPauses.length > 0,
                keepAliveResumed: !keepAlive.paused
            };
        });
    });
    report.check(`a song change loads the next video without pausing media first (${switches.map(s => `${s.label}: ${s.calls}`).join('; ')})`,
        switches.length === 5
        && switches.every(s => s.changed && !s.pausedFirst));
    report.check(`a song change resumes a keep-alive Android paused, in the same step as the load (${switches.map(s => `${s.label} ${s.keepAliveResumed ? 'resumed' : 'still paused'}`).join(', ')})`,
        switches.length === 5
        && switches.every(s => s.keepAliveResumed));

    // ---- Play and Next never move the page, and the controls sit on the seek bar.
    for (const run of await transitions) {
        const width = `${run.viewport.width}px`;
        report.check(`${width}: the Play transition walked loading, buffering, identity, an empty lyric row, first, wrapping, and next-song lines (${run.phases.join(' > ')}; ${run.lyrics.length} lyric texts)`,
            run.phases.includes('loading')
            && run.buffered
            && [run.firstIdentity, '\u00A0', 'first line', run.secondIdentity].every(text => run.lyrics.includes(text))
            && run.lyrics.some(text => text.startsWith('second line')));
        report.check(`${width}: Play and Next hold the now-playing card at ${run.cards.join('/')}px (song column ${run.infos.join('/')}px, lyric row ${run.lyricRows.join('/')}px, status ${run.statuses.join('/')}px) over ${run.frames} frames with ${run.shifts.length} layout shifts${run.shifts.length ? ': ' + run.shifts.slice(0, 4).join('; ') : ''}`,
            run.frames >= 60
            && run.cards.length === 1 && run.cards[0] > 0
            && run.infos.length === 1 && run.infos[0] > 0
            && run.lyricRows.length === 1 && run.lyricRows[0] > 0
            && run.statuses.length === 1
            && run.observable
            && run.shifts.length === 0);
        const cluster = run.cluster;
        const positionLefts = cluster.positionButtons.map(button => button.left);
        const smallest = /** @param {{ height: number }[]} list */ list => Math.round(Math.min(...list.map(button => button.height)));
        report.check(`${width}: Shuffle / Previous / Play / Next sit directly on the seek bar and -30 / -5 / 1st lyric / +5 / +30 directly under it (row gaps ${cluster.gaps.join('/')}px, to the bar ${cluster.trackGaps.join('/')}px; buttons ${smallest(cluster.transportButtons)}px / ${smallest(cluster.positionButtons)}px tall)`,
            cluster.siblings
            && cluster.gaps.every(gap => gap >= 0 && gap <= 6)
            && cluster.edges.every(([left, right]) => Math.abs(left - cluster.edges[1][0]) <= 1 && Math.abs(right - cluster.edges[1][1]) <= 1)
            && cluster.transportButtons.length === 4
            && cluster.transportButtons.every(button => button.height >= 56 && button.width >= 56 && !button.disabled)
            && cluster.positionButtons.map(button => button.label).join('|') === '\u221230|\u22125|1st lyric|+5|+30'
            && positionLefts.every((left, index) => index === 0 || left > positionLefts[index - 1])
            && cluster.positionButtons.every(button => button.height >= 48 && button.width >= 44 && !button.disabled));
    }

    // ---- Wide desktop split view (1280px): Playlist beside Lyrics & Song, and Library & Tools tab.
    const wideSplit = await (async () => {
        const ctxWide = await browser.newContext({ viewport: WIDE });
        await ctxWide.route('https://www.youtube.com/iframe_api', route => route.fulfill({
            contentType: 'text/javascript', body: FAKE_YOUTUBE_API
        }));
        await ctxWide.route('https://i.ytimg.com/**', route => route.fulfill({ status: 204, body: '' }));
        await ctxWide.route(/\/proxy\.php\?.*lyrics=search/, route => route.fulfill({
            contentType: 'application/json', body: '[]'
        }));
        const pageWide = await ctxWide.newPage();
        collectErrors(pageWide, 'player-ui-wide-split', report.errors);
        await pageWide.goto(`${BASE_URL}/player.html`, { waitUntil: 'domcontentloaded' });
        await pageWide.waitForFunction(() => window.__voiceWeiStartup?.ready === true);
        const result = await pageWide.evaluate(() => {
            const box = id => /** @type {HTMLElement} */ (document.getElementById(id)).getBoundingClientRect();
            const lyricsTabBtn = box('tabLyricsBtn');
            const playlist = box('playlistContainer');
            const lyrics = box('lyricsPanel');
            const song = box('songCard');
            document.getElementById('tabToolsBtn')?.click();
            const transferInTools = box('libraryTransferCard').height > 0 && box('playlistContainer').height === 0;
            document.getElementById('tabQueueBtn')?.click();
            const restoredSplit = box('playlistContainer').height > 0 && box('lyricsPanel').height > 0;
            return {
                lyricsTabHidden: lyricsTabBtn.height === 0,
                sideBySide: playlist.height > 0 && lyrics.height > 0 && song.height > 0 && lyrics.left >= playlist.right - 1,
                transferInTools,
                restoredSplit
            };
        });
        await ctxWide.close();
        return result;
    })();
    report.check('wide workspace shows Playlist beside Lyrics & Song and switches to Library & Tools',
        wideSplit.lyricsTabHidden && wideSplit.sideBySide && wideSplit.transferInTools && wideSplit.restoredSplit);

    // ---- Phone-width (390px) overflow guard across every workspace view and panel.
    const overflow390 = await (async () => {
        const ctx390 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
        await ctx390.route('https://www.youtube.com/iframe_api', route => route.fulfill({
            contentType: 'text/javascript', body: FAKE_YOUTUBE_API
        }));
        await ctx390.route('https://i.ytimg.com/**', route => route.fulfill({ status: 204, body: '' }));
        await ctx390.route(/\/proxy\.php\?.*lyrics=search/, route => route.fulfill({
            contentType: 'application/json', body: '[]'
        }));
        const page390 = await ctx390.newPage();
        collectErrors(page390, 'player-ui-390', report.errors);
        await page390.goto(`${BASE_URL}/player.html`, { waitUntil: 'networkidle' });
        await page390.waitForFunction(() => window.__voiceWeiStartup?.ready === true, undefined, { timeout: 10000 });
        const result = await page390.evaluate(async () => {
            const c = window.musicController;
            const longTitle = 'A Very Long Unbroken Song Title With Featured Artists Remastered Anniversary Edition 1999';
            const longArtist = 'An Extraordinarily Long Orchestra And Vocal Ensemble Name';
            const item = PlayerSongs.createPlaylistItem({
                videoId: 'ovf390vid01',
                name: longTitle,
                artist: longArtist,
                year: '1999',
                album: 'Long Album Name',
                comment: 'Long note',
                searchTerm: longTitle,
                title: `${longArtist} - ${longTitle}`,
                channelTitle: longArtist,
                duration: '4:12',
                durationSeconds: 252
            }, { sourceKind: 'favorite', sourceLabel: 'Test' });
            c.appendPlaylistItems([item]);
            c.toggleFavorite(item.videoId, item);
            c.updatePlaylistLabel();
            c.songLibrary.songs = [{
                id: 'midi-long-1',
                title: longTitle,
                sourceType: 'midi',
                sourceName: 'very_long_filename_without_breaks_for_phone_width_check.mid',
                importedAt: Date.now(),
                favorite: true,
                tempoBpm: 120,
                durationMs: 185000,
                noteCount: 420,
                lyricsText: 'Some lyrics text',
                lyricLines: [],
                notes: []
            }];
            c.renderSongLibrary();

            const checkPanel = id => {
                const el = document.getElementById(id);
                return { id, overflow: el ? el.scrollWidth - el.clientWidth : -1 };
            };
            const docOvf = () => document.documentElement.scrollWidth - document.documentElement.clientWidth;

            document.getElementById('settingsPanel').style.display = 'block';
            c.setWorkspaceView('queue');
            const queueOvf = { doc: docOvf(), panels: [checkPanel('settingsPanel'), checkPanel('playlistContainer')] };

            c.setWorkspaceView('lyrics');
            const lyricsOvf = { doc: docOvf(), panels: [checkPanel('lyricsPanel'), checkPanel('songCard')] };

            c.setWorkspaceView('tools');
            c.renderLookupHistory([{
                id: 1,
                createdAt: new Date().toISOString(),
                requestText: `${longArtist} ${longTitle} live studio album collection`,
                songCount: 42,
                songList: [{ name: longTitle, artist: longArtist }]
            }]);
            c.renderKnownSongsHistory([{
                videoId: 'ovf390vid01',
                name: longTitle,
                artist: longArtist,
                year: '1999',
                duration: '4:12'
            }]);
            c.renderSearchCacheHistory([{
                query: `${longArtist} ${longTitle}`,
                resultCount: 15,
                updatedAt: new Date().toISOString(),
                results: [{ videoId: 'ovf390vid01', title: longTitle, channelTitle: longArtist, duration: 252 }]
            }]);
            const toolsOvf = {
                doc: docOvf(),
                panels: [checkPanel('libraryTransferCard'), checkPanel('musicHistoryPanel'), checkPanel('songLibraryPanel')]
            };
            return {
                docOverflow: Math.max(queueOvf.doc, lyricsOvf.doc, toolsOvf.doc),
                panels: [...queueOvf.panels, ...lyricsOvf.panels, ...toolsOvf.panels]
            };
        });
        await ctx390.close();
        return result;
    })();
    report.check(`390px phone width: no panel overflows horizontally (doc=${overflow390.docOverflow}px, ${overflow390.panels.map(p => `${p.id}=${p.overflow}px`).join(', ')})`,
        overflow390.docOverflow <= 1 && overflow390.panels.every(p => p.overflow >= 0 && p.overflow <= 1));

    await ctx.close();
    await browser.close();
    report.finish();
})();
