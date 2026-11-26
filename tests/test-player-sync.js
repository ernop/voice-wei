// @ts-check
// Library export, import, client-side AES-256-GCM sync, YouTube list Star,
// and verified Lyrics bug fixes (keyless API-key removal, Known Songs count,
// favorite identity-repair merge, and large-playlist filtering).

const { BASE_URL, launch, collectErrors, createReporter } = require('./helpers');

// Fixed cross-language vector: yt-playlist-maker/tests/test_sync.py checks
// the exact same sync key and expects identical HKDF-SHA256 outputs.
const VECTOR_SYNC_KEY = 'voice-wei-cross-language-test-key-0123456789';

const FAKE_YOUTUBE_API = `(function () {
    window.YT = {
        Player: class {
            constructor(_id, opts) { setTimeout(() => opts.events.onReady({ target: this }), 0); }
            setVolume() {} mute() {} getDuration() { return 200; } getCurrentTime() { return 0; }
            getPlaybackRate() { return 1; } getPlayerState() { return 5; } getVideoLoadedFraction() { return 0; }
            loadVideoById() {} playVideo() {} pauseVideo() {} stopVideo() {} seekTo() {} destroy() {}
        },
        PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 }
    };
    if (typeof window.onYouTubeIframeAPIReady === 'function') window.onYouTubeIframeAPIReady();
})();`;

const YOUTUBE_PLAYLIST_ANSWER = {
    playlist: { title: 'Firefox Singing List', ownerTitle: 'Owner', videoCount: 2 },
    videos: [
        { videoId: 'ytstarvid01', title: 'Nina Simone - Feeling Good', channelTitle: 'Nina Simone - Topic', duration: '2:54', published: '1 year ago' },
        { videoId: 'ytstarvid02', title: 'Portishead - Roads', channelTitle: 'Portishead - Topic', duration: '5:03', published: '2 years ago' }
    ],
    continuation: null
};

(async () => {
    const report = createReporter('player library sync and fixes');
    const browser = await launch();
    const errors = [];
    const ctx = await browser.newContext();

    await ctx.route('https://www.youtube.com/iframe_api', route => route.fulfill({
        contentType: 'text/javascript', body: FAKE_YOUTUBE_API
    }));
    await ctx.route('https://i.ytimg.com/**', route => route.fulfill({ status: 204, body: '' }));
    await ctx.route(/\/proxy\.php\?.*lyrics=search/, route => route.fulfill({
        contentType: 'application/json', body: '[]'
    }));
    await ctx.route(/\/proxy\.php\?.*youtube=playlist/, route => route.fulfill({
        contentType: 'application/json', body: JSON.stringify(YOUTUBE_PLAYLIST_ANSWER)
    }));

    // In-memory mock for proxy.php?sync=library with real ETag & If-Match semantics.
    const cryptoNode = require('crypto');
    /**
     * @type {{
     *   bytes: Buffer | null,
     *   etag: string,
     *   calls: Array<{ method: string, status: number }>,
     *   injectConflictOnce: boolean,
     *   beforePost: (() => Promise<void>) | null,
     *   beforeGet: (() => Promise<void>) | null
     * }}
     */
    const syncServer = { bytes: null, etag: 'empty', calls: [], injectConflictOnce: false, beforePost: null, beforeGet: null };
    await ctx.route(/\/proxy\.php\?.*sync=library/, async route => {
        const req = route.request();
        const method = req.method();
        const headers = req.headers();
        if (method === 'GET') {
            if (syncServer.beforeGet) {
                const hook = syncServer.beforeGet;
                syncServer.beforeGet = null;
                await hook();
            }
            if (!syncServer.bytes) {
                syncServer.calls.push({ method, status: 204 });
                await route.fulfill({ status: 204, headers: { ETag: '"empty"' }, body: '' });
                return;
            }
            const inm = String(headers['if-none-match'] || '').replace(/^"+|"+$/g, '');
            if (inm && inm === syncServer.etag) {
                syncServer.calls.push({ method, status: 304 });
                await route.fulfill({ status: 304, headers: { ETag: `"${syncServer.etag}"` }, body: '' });
                return;
            }
            syncServer.calls.push({ method, status: 200 });
            await route.fulfill({
                status: 200,
                contentType: 'application/octet-stream',
                headers: { ETag: `"${syncServer.etag}"` },
                body: syncServer.bytes
            });
            return;
        }
        if (method === 'POST') {
            if (syncServer.beforePost) {
                const hook = syncServer.beforePost;
                syncServer.beforePost = null;
                await hook();
            }
            const bodyBuf = req.postDataBuffer() || Buffer.alloc(0);
            const ifMatch = String(headers['if-match'] || '').replace(/^"+|"+$/g, '');
            if (syncServer.injectConflictOnce) {
                syncServer.injectConflictOnce = false;
                syncServer.calls.push({ method, status: 409 });
                await route.fulfill({
                    status: 409,
                    contentType: 'application/json',
                    headers: { ETag: `"${syncServer.etag}"` },
                    body: JSON.stringify({ error: 'Sync state changed on another device', etag: syncServer.etag })
                });
                return;
            }
            if (ifMatch && ifMatch !== '*' && ifMatch !== syncServer.etag) {
                syncServer.calls.push({ method, status: 409 });
                await route.fulfill({
                    status: 409,
                    contentType: 'application/json',
                    headers: { ETag: `"${syncServer.etag}"` },
                    body: JSON.stringify({ error: 'Sync state changed on another device', etag: syncServer.etag })
                });
                return;
            }
            syncServer.bytes = Buffer.from(bodyBuf);
            syncServer.etag = cryptoNode.createHash('sha256').update(syncServer.bytes).digest('hex');
            syncServer.calls.push({ method, status: 200 });
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: { ETag: `"${syncServer.etag}"` },
                body: JSON.stringify({ ok: true, etag: syncServer.etag, bytes: syncServer.bytes.length, updatedAt: Date.now() })
            });
            return;
        }
        await route.fulfill({ status: 405, body: '{}' });
    });

    const tab = await ctx.newPage();
    collectErrors(tab, 'player-sync', errors);
    await tab.goto(`${BASE_URL}/player.html`, { waitUntil: 'networkidle' });
    await tab.waitForFunction(() => window.__voiceWeiStartup?.ready === true, undefined, { timeout: 10000 });

    // 1. Crypto & HKDF deterministic test vector + tamper detection.
    const cryptoResult = await tab.evaluate(async (syncKey) => {
        const derived = await PlayerLibrarySync.deriveSyncKeys(syncKey);
        const sample = PlayerLibrarySync.buildLibrarySnapshot({
            favorites: {
                abc12345678: {
                    videoId: 'abc12345678', name: 'Roads', artist: 'Portishead', year: '1994',
                    album: 'Dummy', comment: '', searchTerm: 'Portishead Roads',
                    title: 'Portishead - Roads', channelTitle: 'Portishead',
                    duration: '5:03', durationSeconds: 303, favoritedAt: 1700000000000, updatedAt: 1700000000000
                }
            }
        });
        const encrypted = await PlayerLibrarySync.encryptSnapshot(sample, syncKey);
        const decrypted = await PlayerLibrarySync.decryptSnapshot(encrypted, syncKey);
        let wrongKeyFailed = false;
        try {
            await PlayerLibrarySync.decryptSnapshot(encrypted, 'different-wrong-sync-key-9876543210');
        } catch (_e) {
            wrongKeyFailed = true;
        }
        const tampered = new Uint8Array(encrypted);
        tampered[tampered.length - 1] ^= 0xff;
        let tamperFailed = false;
        try {
            await PlayerLibrarySync.decryptSnapshot(tampered, syncKey);
        } catch (_e) {
            tamperFailed = true;
        }
        return {
            authTokenHex: derived.authTokenHex,
            authTokenSha256: derived.authTokenSha256,
            magic: String.fromCharCode(...encrypted.slice(0, 4)),
            roundTripName: decrypted.favorites.abc12345678?.name,
            wrongKeyFailed,
            tamperFailed
        };
    }, VECTOR_SYNC_KEY);
    // Independently check authTokenSha256 = sha256(authTokenHex) via Node crypto.
    const expectedSha = cryptoNode.createHash('sha256').update(cryptoResult.authTokenHex).digest('hex');
    report.check('AES-256-GCM encryption round-trips cleanly and rejects wrong keys or tampered ciphertext',
        cryptoResult.magic === 'VWS1'
        && cryptoResult.authTokenHex.length === 64
        && cryptoResult.authTokenSha256 === expectedSha
        && cryptoResult.roundTripName === 'Roads'
        && cryptoResult.wrongKeyFailed
        && cryptoResult.tamperFailed);

    // 2. CRDT merge semantics: sync vs additive manual import.
    const mergeResult = await tab.evaluate(() => {
        const song = (id, name, at) => ({
            videoId: id, name, artist: 'Artist', year: '1999', album: '', comment: '',
            searchTerm: name, title: name, channelTitle: 'Artist', duration: '3:00', durationSeconds: 180,
            favoritedAt: at, updatedAt: at
        });
        const local = PlayerLibrarySync.buildLibrarySnapshot({
            favorites: {
                keepLocal01: song('keepLocal01', 'Local Song', 1000),
                unstarRem01: song('unstarRem01', 'Unstarred On Remote', 1000),
                restarLoc01: song('restarLoc01', 'Restarred Locally', 3000)
            },
            listening: [{ videoId: 'keepLocal01', playCount: 2, listenedSeconds: 120, firstPlayedAt: '2026-01-02T00:00:00Z', lastPlayedAt: '2026-01-05T00:00:00Z' }]
        });
        const remote = PlayerLibrarySync.buildLibrarySnapshot({
            favorites: {
                newRemote01: song('newRemote01', 'Remote Song', 2000)
            },
            removedFavorites: {
                unstarRem01: 2500,
                restarLoc01: 2000
            },
            listening: [{ videoId: 'keepLocal01', playCount: 5, listenedSeconds: 310, firstPlayedAt: '2026-01-01T00:00:00Z', lastPlayedAt: '2026-01-04T00:00:00Z' }]
        });
        const syncMerged = PlayerLibrarySync.mergeLibrarySnapshots(local, remote, { applyTombstones: true });
        const importMerged = PlayerLibrarySync.mergeLibrarySnapshots(local, remote, { applyTombstones: false });
        const parsedUrls = PlayerLibrarySync.parseImportedLibrary(
            'https://www.youtube.com/watch?v=urlvid00001\nhttps://youtu.be/urlvid00002\nurlvid00003\n'
        );
        return {
            syncIds: Object.keys(syncMerged.merged.favorites).sort(),
            syncTombstones: Object.keys(syncMerged.merged.removedFavorites),
            importIds: Object.keys(importMerged.merged.favorites).sort(),
            listening: syncMerged.merged.listening.keepLocal01,
            parsedUrlIds: Object.keys(parsedUrls.favorites).sort()
        };
    });
    report.check('CRDT merge propagates remote stars/tombstones on sync, keeps newer re-stars, merges listening monotonically, and keeps manual imports additive',
        JSON.stringify(mergeResult.syncIds) === JSON.stringify(['keepLocal01', 'newRemote01', 'restarLoc01'])
        && JSON.stringify(mergeResult.syncTombstones) === JSON.stringify(['unstarRem01'])
        && JSON.stringify(mergeResult.importIds) === JSON.stringify(['keepLocal01', 'newRemote01', 'restarLoc01', 'unstarRem01'])
        && mergeResult.listening.playCount === 5
        && mergeResult.listening.listenedSeconds === 310
        && mergeResult.listening.firstPlayedAt === '2026-01-01T00:00:00Z'
        && mergeResult.listening.lastPlayedAt === '2026-01-05T00:00:00Z'
        && JSON.stringify(mergeResult.parsedUrlIds) === JSON.stringify(['urlvid00001', 'urlvid00002', 'urlvid00003']));

    // 3. Full encrypted sync E2E (204 -> POST -> 304 -> remote update 200 -> 409 conflict retry).
    const syncE2E = await tab.evaluate(async (syncKey) => {
        const c = window.musicController;
        await c.importLibraryFromText(JSON.stringify({
            format: 'voice-wei-library',
            version: 1,
            favorites: {
                syncloc0001: {
                    videoId: 'syncloc0001', name: 'Glory Box', artist: 'Portishead', year: '1994',
                    album: 'Dummy', comment: '', searchTerm: 'Portishead Glory Box',
                    title: 'Portishead - Glory Box', channelTitle: 'Portishead',
                    duration: '5:06', durationSeconds: 306, favoritedAt: 1700000001000, updatedAt: 1700000001000
                }
            },
            listening: {
                syncloc0001: { videoId: 'syncloc0001', playCount: 4, listenedSeconds: 600, firstPlayedAt: '2026-02-01T00:00:00Z', lastPlayedAt: '2026-02-02T00:00:00Z' }
            },
            lyricOffsets: { syncloc0001: -0.75 }
        }), 'test');

        await c.saveSyncKey(syncKey);
        const firstOk = await c.syncLibraryNow({ reason: 'test-initial' });
        const secondOk = await c.syncLibraryNow({ reason: 'test-304' });
        const lyricState = await PlayerHistoryDB.getLyricState('syncloc0001');
        const listening = await PlayerHistoryDB.listSongListening();
        return {
            firstOk,
            secondOk,
            favCount: Object.keys(c.favorites).length,
            offset: lyricState?.lyricOffsetSeconds,
            plays: listening.find(r => r.videoId === 'syncloc0001')?.playCount,
            etagSet: Boolean(c.syncSettings.lastEtag)
        };
    }, VECTOR_SYNC_KEY);

    // Inject a conflict on the next push after starring a second song.
    syncServer.injectConflictOnce = true;
    const conflictE2E = await tab.evaluate(async () => {
        const c = window.musicController;
        c.toggleFavorite('syncloc0002', {
            videoId: 'syncloc0002', name: 'Sour Times', artist: 'Portishead', year: '1994',
            album: 'Dummy', comment: '', searchTerm: 'Portishead Sour Times',
            title: 'Portishead - Sour Times', channelTitle: 'Portishead',
            duration: '4:14', durationSeconds: 254
        });
        const ok = await c.syncLibraryNow({ reason: 'test-conflict-retry' });
        return { ok, favCount: Object.keys(c.favorites).length };
    });
    const statuses = syncServer.calls.map(call => `${call.method}:${call.status}`);
    report.check(`encrypted sync completes initial push, 304 no-op, and 409 conflict retry (${statuses.join(' -> ')})`,
        syncE2E.firstOk && syncE2E.secondOk && syncE2E.favCount === 1
        && syncE2E.offset === -0.75 && syncE2E.plays === 4 && syncE2E.etagSet
        && conflictE2E.ok && conflictE2E.favCount === 2
        && statuses.includes('GET:204')
        && statuses.includes('GET:304')
        && statuses.includes('POST:409'));

    // 3b. Concurrent local edits while syncLibraryNow() is awaiting POST or GET 200 are never lost.
    syncServer.beforePost = async () => {
        await tab.evaluate(() => {
            window.musicController.toggleFavorite('syncmid0001', {
                videoId: 'syncmid0001', name: 'Wandering Star', artist: 'Portishead', year: '1994',
                album: 'Dummy', comment: '', searchTerm: 'Portishead Wandering Star',
                title: 'Portishead - Wandering Star', channelTitle: 'Portishead',
                duration: '4:51', durationSeconds: 291
            });
        });
    };
    const midPostRace = await tab.evaluate(async () => {
        const c = window.musicController;
        c.syncSettings.autoSync = true;
        c.toggleFavorite('syncloc0003', {
            videoId: 'syncloc0003', name: 'Mysterons', artist: 'Portishead', year: '1994',
            album: 'Dummy', comment: '', searchTerm: 'Portishead Mysterons',
            title: 'Portishead - Mysterons', channelTitle: 'Portishead',
            duration: '5:02', durationSeconds: 302
        });
        const firstOk = await c.syncLibraryNow({ reason: 'test-mid-post' });
        const dirtyAfterFirst = c.syncDirtyLocal;
        const autoScheduledAfterFirst = c.syncAutoTimer !== null;
        if (c.syncAutoTimer !== null) {
            clearTimeout(c.syncAutoTimer);
            c.syncAutoTimer = null;
        }
        const followUpOk = await c.syncLibraryNow({ reason: 'test-mid-post-followup' });
        return {
            firstOk,
            dirtyAfterFirst,
            autoScheduledAfterFirst,
            followUpOk,
            dirtyAfterFollowUp: c.syncDirtyLocal
        };
    });
    const uploadedAfterMidPost = await tab.evaluate(async ({ bytes, syncKey }) => {
        const remote = await PlayerLibrarySync.decryptSnapshot(new Uint8Array(bytes), syncKey);
        return {
            hasBeforePost: Boolean(remote.favorites.syncloc0003),
            hasMidPost: Boolean(remote.favorites.syncmid0001)
        };
    }, { bytes: Array.from(syncServer.bytes || []), syncKey: VECTOR_SYNC_KEY });

    // Seed a remote-only favorite on the server so GET returns 200, then star another song during GET.
    const remoteSeedBytes = await tab.evaluate(async ({ bytes, syncKey }) => {
        const remote = await PlayerLibrarySync.decryptSnapshot(new Uint8Array(bytes), syncKey);
        remote.favorites.syncrem0001 = {
            videoId: 'syncrem0001', name: 'Numb', artist: 'Portishead', year: '1994',
            album: 'Dummy', comment: '', searchTerm: 'Portishead Numb',
            title: 'Portishead - Numb', channelTitle: 'Portishead',
            duration: '3:54', durationSeconds: 234, favoritedAt: 1700000009000, updatedAt: 1700000009000
        };
        return Array.from(await PlayerLibrarySync.encryptSnapshot(remote, syncKey));
    }, { bytes: Array.from(syncServer.bytes || []), syncKey: VECTOR_SYNC_KEY });
    syncServer.bytes = Buffer.from(remoteSeedBytes);
    syncServer.etag = cryptoNode.createHash('sha256').update(syncServer.bytes).digest('hex');
    syncServer.beforeGet = async () => {
        await tab.evaluate(() => {
            window.musicController.toggleFavorite('syncmid0002', {
                videoId: 'syncmid0002', name: 'Biscuit', artist: 'Portishead', year: '1994',
                album: 'Dummy', comment: '', searchTerm: 'Portishead Biscuit',
                title: 'Portishead - Biscuit', channelTitle: 'Portishead',
                duration: '5:01', durationSeconds: 301
            });
        });
    };
    const midGetRace = await tab.evaluate(async () => {
        const c = window.musicController;
        const ok = await c.syncLibraryNow({ reason: 'test-mid-get' });
        const autoTimerCleared = c.syncAutoTimer === null;
        c.syncSettings.autoSync = false;
        return {
            ok,
            autoTimerCleared,
            hasRemote: c.isFavorite('syncrem0001'),
            hasLocalDuringGet: c.isFavorite('syncmid0002'),
            dirtyAfter: c.syncDirtyLocal
        };
    });
    const uploadedAfterMidGet = await tab.evaluate(async ({ bytes, syncKey }) => {
        const remote = await PlayerLibrarySync.decryptSnapshot(new Uint8Array(bytes), syncKey);
        return {
            hasRemote: Boolean(remote.favorites.syncrem0001),
            hasLocalDuringGet: Boolean(remote.favorites.syncmid0002)
        };
    }, { bytes: Array.from(syncServer.bytes || []), syncKey: VECTOR_SYNC_KEY });
    report.check('concurrent favorites made during in-flight POST or GET sync stay dirty, survive merge, and reach the server',
        midPostRace.firstOk && midPostRace.dirtyAfterFirst && midPostRace.autoScheduledAfterFirst
        && midPostRace.followUpOk && !midPostRace.dirtyAfterFollowUp
        && uploadedAfterMidPost.hasBeforePost && uploadedAfterMidPost.hasMidPost
        && midGetRace.ok && midGetRace.autoTimerCleared && midGetRace.hasRemote && midGetRace.hasLocalDuringGet && !midGetRace.dirtyAfter
        && uploadedAfterMidGet.hasRemote && uploadedAfterMidGet.hasLocalDuringGet);

    // 4. YouTube List card: Star button stars shown videos without duplicates.
    const ytStar = await tab.evaluate(async () => {
        const c = window.musicController;
        const link = PlayerYouTubeLists.parseLink('https://www.youtube.com/playlist?list=PLsyncStarTest001');
        await c.openYouTubeListLink(link);
        const btn = /** @type {HTMLButtonElement | null} */ (document.getElementById('youtubeListStarBtn'));
        const visibleBefore = Boolean(btn && !btn.hidden);
        const labelBefore = btn?.textContent || '';
        btn?.click();
        const afterFirst = {
            has1: c.isFavorite('ytstarvid01'),
            has2: c.isFavorite('ytstarvid02'),
            status: document.getElementById('status')?.textContent || ''
        };
        btn?.click();
        const afterSecondStatus = document.getElementById('status')?.textContent || '';
        c.closeYouTubeList();
        return { visibleBefore, labelBefore, afterFirst, afterSecondStatus };
    });
    report.check(`YouTube list Star button stars all shown videos and skips duplicates (${ytStar.labelBefore})`,
        ytStar.visibleBefore
        && ytStar.labelBefore === 'Star 2'
        && ytStar.afterFirst.has1 && ytStar.afterFirst.has2
        && ytStar.afterFirst.status.includes('Starred 2')
        && ytStar.afterSecondStatus.includes('already starred'));

    // 5. Verified bug fixes: keyless API-key removal, Known Songs count, repair merge, large filter.
    const fixes = await tab.evaluate(() => {
        const c = window.musicController;
        // (a) Save then remove the only API key via 2-click confirm -> overlay stays hidden!
        c.saveApiKeyForProvider('claude', 'sk-ant-test-key-1234567890');
        const removeBtn = /** @type {HTMLButtonElement} */ (document.getElementById('removeClaudeApiKeyBtn'));
        removeBtn.click();
        const armedLabel = removeBtn.textContent;
        const stillHasKeyAfterFirstClick = Boolean(c.config?.claudeApiKey);
        removeBtn.click();
        const removedAfterSecondClick = !c.config?.claudeApiKey;
        const overlayHidden = document.getElementById('apiKeyOverlay')?.style.display === 'none';
        const removeStatus = document.getElementById('status')?.textContent || '';

        // (b) addKnownSongsToPlaylist reports actual added count when duplicates exist.
        c.clearPlaylist();
        const s1 = { videoId: 'knownfix001', name: 'Song One', artist: 'Artist A', year: '2001', duration: '3:10', durationSeconds: 190 };
        const s2 = { videoId: 'knownfix002', name: 'Song Two', artist: 'Artist B', year: '2002', duration: '3:20', durationSeconds: 200 };
        c.addKnownSongsToPlaylist([s1]);
        c.addKnownSongsToPlaylist([s1, s2]);
        const partialStatus = document.getElementById('status')?.textContent || '';
        c.addKnownSongsToPlaylist([s1, s2]);
        const allDupStatus = document.getElementById('status')?.textContent || '';

        // (c) transitionVideoIdentity preserves earlier favoritedAt when merging into an existing favorite.
        c.favorites.repairOld01 = PlayerSongs.createFavorite({ videoId: 'repairOld01', name: 'Old', artist: 'A' });
        c.favorites.repairOld01.favoritedAt = 2000;
        c.favorites.repairNew01 = PlayerSongs.createFavorite({ videoId: 'repairNew01', name: 'New', artist: 'A', album: 'Existing Album' });
        c.favorites.repairNew01.favoritedAt = 1000;
        c.transitionVideoIdentity('repairOld01', {
            videoId: 'repairNew01', title: 'A - Old', channelTitle: 'A', duration: '3:00', durationSeconds: 180
        }, { relation: 'equivalent-recording' });
        const mergedFavAt = c.favorites.repairNew01?.favoritedAt;
        const oldGone = !c.favorites.repairOld01;

        // (d) Filtering a large playlist (250 items) uses the indexed DOM pass accurately.
        c.clearPlaylist();
        const many = [];
        for (let i = 0; i < 250; i++) {
            const id = `bulk${String(i).padStart(7, '0')}`;
            many.push(PlayerSongs.createPlaylistItem({
                videoId: id,
                name: i === 123 ? 'Unique Needle Song' : `Track Number ${i}`,
                artist: 'Bulk Artist',
                year: '2000',
                duration: '3:00',
                durationSeconds: 180
            }, { sourceKind: 'favorite', sourceLabel: 'Bulk' }));
        }
        c.appendPlaylistItems(many);
        c.setPlaylistFilter('Unique Needle');
        const visibleRows = Array.from(document.querySelectorAll('#playlistBody .playlist-row')).filter(el => !/** @type {HTMLElement} */ (el).hidden).length;
        c.clearPlaylistFilter();

        return {
            armedLabel,
            stillHasKeyAfterFirstClick,
            removedAfterSecondClick,
            overlayHidden,
            removeStatus,
            partialStatus,
            allDupStatus,
            mergedFavAt,
            oldGone,
            visibleRows
        };
    });
    report.check('removing last API key uses two-click confirm and stays keyless without opening the API key overlay',
        fixes.armedLabel === 'Confirm remove'
        && fixes.stillHasKeyAfterFirstClick
        && fixes.removedAfterSecondClick
        && fixes.overlayHidden
        && fixes.removeStatus.includes('without a key'));
    report.check('addKnownSongsToPlaylist reports exact added/skipped counts, identity repair preserves earliest favoritedAt, and 250-row filter works',
        fixes.partialStatus.includes('Loaded 1 known song') && fixes.partialStatus.includes('1 already in the playlist')
        && fixes.allDupStatus.includes('already in the playlist')
        && fixes.mergedFavAt === 1000 && fixes.oldGone
        && fixes.visibleRows === 1);

    await ctx.close();
    await browser.close();
    report.finish();
})();
