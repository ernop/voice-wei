// @ts-check
// Flat asynchronous telemetry (client capture, secret scrubbing, domain events,
// batching/gating, PHP ingest/rotation, authenticated read, and server error logging).

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { BASE_URL, launch, collectErrors, createReporter } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const PROXY_PATH = path.join(ROOT, 'proxy.php');
const APP_URL = 'https://fuseki.net/voice-wei/';
const REDIRECT_STUBS = ['ears.html'];

/** @param {string} relative */
function read(relative) {
    return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

/**
 * Call one PHP telemetry helper from proxy.php in an isolated temp workspace.
 * @param {string} fn
 * @param {unknown[]} args
 * @param {string} tempDir
 */
function callProxyPhp(fn, args, tempDir) {
    const script = [
        "$_SERVER['REQUEST_METHOD'] = 'GET';",
        'ob_start(); include $argv[1]; ob_end_clean();',
        '$job = json_decode(stream_get_contents(STDIN), true);',
        "echo json_encode(call_user_func_array($job['fn'], $job['args']));"
    ].join(' ');
    const result = spawnSync('php', ['-r', script, PROXY_PATH], {
        cwd: ROOT,
        encoding: 'utf8',
        input: JSON.stringify({ fn, args }),
        env: { ...process.env, TMPDIR: tempDir }
    });
    return {
        value: result.status === 0 && result.stdout ? JSON.parse(result.stdout) : null,
        status: result.status,
        stderr: result.stderr.trim()
    };
}

/**
 * Invoke proxy.php directly via CLI with query + method.
 * @param {string} query
 * @param {string} method
 * @param {string} tempDir
 */
function invokeProxy(query, method, tempDir) {
    const script = `$_SERVER['REQUEST_METHOD']=$argv[1]; parse_str($argv[2], $_GET); include $argv[3];`;
    return spawnSync('php', ['-r', script, method, query, PROXY_PATH], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, TMPDIR: tempDir }
    });
}

(async () => {
    const report = createReporter('telemetry');

    // ============ 1. HTML WIRING & STATIC INVARIANTS ============
    const pages = fs.readdirSync(ROOT)
        .filter(file => file.endsWith('.html') && !REDIRECT_STUBS.includes(file))
        .sort();
    const missingScript = pages.filter(page => {
        const html = read(page);
        const appVerAt = html.search(/<script src="app-version\.js[?"]/);
        const telAt = html.search(/<script src="telemetry\.js[?"]/);
        return appVerAt === -1 || telAt === -1 || telAt < appVerAt;
    });
    report.check(`every page loads telemetry.js after app-version.js (${pages.length} pages)`, missingScript.length === 0);
    missingScript.forEach(page => report.errors.push(`${page} must load telemetry.js after app-version.js`));
    report.check('telemetry.js never calls localStorage directly', !/localStorage\./.test(read('telemetry.js')));

    // ============ 2. PHP BACKEND: INGEST, SCRUBBING, ROTATION, READ AUTH, SERVER ERRORS ============
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-wei-telemetry-test-'));
    try {
        const relDir = path.join(tmpBase, 'releases', 'r1');
        const sharedDir = path.join(tmpBase, 'shared');
        const tmpSub = path.join(tmpBase, 'tmp');
        fs.mkdirSync(relDir, { recursive: true });
        fs.mkdirSync(sharedDir, { recursive: true });
        fs.mkdirSync(tmpSub, { recursive: true });

        // Unconfigured read must fail closed with 503.
        const unconfiguredRead = callProxyPhp('telemetryHandleRequest', ['read', 'GET', {}, {}, '', relDir, {}], tmpSub);
        report.check('GET ?telemetry=read fails closed (503) before sync-auth.json exists',
            unconfiguredRead.value?.status === 503 && !unconfiguredRead.stderr);

        // Configure shared/sync-auth.json.
        const readToken = 'test-sync-token-telemetry-999';
        const tokenHash = crypto.createHash('sha256').update(readToken).digest('hex');
        fs.writeFileSync(path.join(sharedDir, 'sync-auth.json'), JSON.stringify({ tokenSha256: tokenHash }), 'utf8');

        // Reject bad methods / invalid payloads / oversized payloads.
        const wrongIngestMethod = callProxyPhp('telemetryHandleRequest', ['1', 'GET', {}, {}, '', relDir, {}], tmpSub);
        const wrongReadMethod = callProxyPhp('telemetryHandleRequest', ['read', 'POST', {}, {}, '', relDir, {}], tmpSub);
        const badJson = callProxyPhp('telemetryHandleRequest', ['1', 'POST', {}, {}, 'not-json', relDir, {}], tmpSub);
        const oversized = callProxyPhp('telemetryHandleRequest', ['1', 'POST', {}, {}, 'x'.repeat(70000), relDir, {}], tmpSub);
        report.check('telemetry endpoint rejects wrong methods (405), malformed JSON (400), and >64KiB batches (413)',
            wrongIngestMethod.value?.status === 405
            && wrongReadMethod.value?.status === 405
            && badJson.value?.status === 400
            && oversized.value?.status === 413);

        // Valid ingest + secret scrubbing.
        const batch = {
            cid: '0123456789abcdef',
            sid: 'fedcba9876543210',
            page: 'player.html',
            ver: '397',
            vp: '1280x800',
            events: [
                {
                    event: 'player.search.submit',
                    ts: '2026-12-04T12:00:00.000Z',
                    data: {
                        query: 'Fleetwood Mac Dreams',
                        apiKey: 'secret-field-value',
                        token: 'secret-token-value',
                        password: 'my-password',
                        note: 'used key sk-ant-api03-SECRETVALUE12345 and Bearer topsecretbearer123'
                    }
                },
                {
                    event: 'ui.click',
                    ts: '2026-12-04T12:00:01.000Z',
                    data: { id: 'typedCommandSubmitBtn', text: 'Search' }
                }
            ]
        };
        const ingestRes = callProxyPhp('telemetryHandleRequest', [
            '1',
            'POST',
            {},
            {},
            JSON.stringify(batch),
            relDir,
            { ua: 'PlaywrightTest/1.0', remoteAddr: '203.0.113.42' }
        ], tmpSub);
        const logFile = path.join(sharedDir, 'telemetry.jsonl');
        const logExists = fs.existsSync(logFile);
        const logLines = logExists ? fs.readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
        const rawLogText = logExists ? fs.readFileSync(logFile, 'utf8') : '';
        report.check('POST ?telemetry=1 appends flat JSONL records and returns 204',
            ingestRes.value?.status === 204 && logLines.length >= 3 && !ingestRes.stderr);
        const clientSearch = logLines.find(e => e.event === 'player.search.submit');
        report.check('server scrubs credential keys and API key / Bearer patterns in JSONL',
            Boolean(clientSearch)
            && clientSearch.src === 'client'
            && clientSearch.cid === '0123456789abcdef'
            && clientSearch.data?.query === 'Fleetwood Mac Dreams'
            && clientSearch.data?.apiKey === '[redacted]'
            && clientSearch.data?.token === '[redacted]'
            && clientSearch.data?.password === '[redacted]'
            && !rawLogText.includes('secret-field-value')
            && !rawLogText.includes('SECRETVALUE12345')
            && !rawLogText.includes('topsecretbearer123')
            && !rawLogText.includes('203.0.113.42'));

        // Unauthorized read -> 401; Authorized read -> 200 with filters.
        const badTokenRead = callProxyPhp('telemetryHandleRequest', [
            'read', 'GET', { token: 'wrong' }, {}, '', relDir, {}
        ], tmpSub);
        const goodRead = callProxyPhp('telemetryHandleRequest', [
            'read', 'GET', { token: readToken }, { event: 'ui.', src: 'client', limit: '10' }, '', relDir, {}
        ], tmpSub);
        const goodBody = goodRead.value?.status === 200 ? JSON.parse(goodRead.value.body) : null;
        report.check('GET ?telemetry=read rejects invalid tokens (401) and returns filtered events on valid token (200)',
            badTokenRead.value?.status === 401
            && goodRead.value?.status === 200
            && goodBody?.count === 1
            && goodBody.events[0]?.event === 'ui.click');

        // Log rotation + reading across rotated telemetry.1.jsonl.
        const firstRotate = callProxyPhp('telemetryAppendLines', [
            [JSON.stringify({ ts: '2026-12-04T12:00:02.000Z', src: 'client', event: 'rot.one', page: 'scales.html', data: {} })],
            relDir,
            10
        ], tmpSub);
        const secondRotate = callProxyPhp('telemetryAppendLines', [
            [JSON.stringify({ ts: '2026-12-04T12:00:03.000Z', src: 'client', event: 'rot.two', page: 'scales.html', data: {} })],
            relDir,
            10
        ], tmpSub);
        const rotatedRead = callProxyPhp('telemetryReadEvents', [{ event: 'rot.', limit: '10' }, relDir], tmpSub);
        report.check('telemetry rotates telemetry.jsonl to telemetry.1.jsonl and reads across both',
            firstRotate.value === true
            && secondRotate.value === true
            && fs.existsSync(path.join(sharedDir, 'telemetry.1.jsonl'))
            && rotatedRead.value?.events?.map(e => e.event).join(',') === 'rot.one,rot.two');

        // Server-side proxy.php error logging writes to telemetry.jsonl with zero stderr.
        const errDir = path.join(tmpBase, 'srv-err');
        fs.mkdirSync(errDir, { recursive: true });
        const cliErrInvoke = invokeProxy('lyrics=download&track_name=TestSong', 'GET', errDir);
        const srvLogPath = path.join(errDir, 'voice-wei-telemetry', 'telemetry.jsonl');
        const srvLines = fs.existsSync(srvLogPath)
            ? fs.readFileSync(srvLogPath, 'utf8').trim().split('\n').map(l => JSON.parse(l))
            : [];
        report.check('proxy.php 4xx handler logs structured server event with empty stderr',
            cliErrInvoke.status === 0
            && cliErrInvoke.stderr.trim() === ''
            && srvLines.some(e => e.src === 'server' && e.event === 'proxy.error' && e.data?.route === 'lyrics' && e.data?.status === 400));
    } finally {
        fs.rmSync(tmpBase, { recursive: true, force: true });
    }

    // ============ 3. BROWSER END-TO-END: CAPTURE, REDACTION, ERRORS, GATING ============
    const browser = await launch();
    try {
        // 3a. HTTPS fuseki origin: captures clicks, changes, domain events, errors, and redacts secrets.
        const ctx = await browser.newContext();
        /** @type {Array<{ cid: string, sid: string, page: string, events: Array<{ event: string, page: string, data: Record<string, any> }> }>} */
        const uploadedBatches = [];
        let forceFailPost = false;

        await ctx.route('https://fuseki.net/**', async route => {
            const url = new URL(route.request().url());
            if (!url.pathname.startsWith('/voice-wei/')) {
                await route.abort();
                return;
            }
            if (url.pathname === '/voice-wei/_event') {
                await route.fulfill({ status: 204 });
                return;
            }
            if (url.pathname === '/voice-wei/proxy.php' && url.searchParams.has('telemetry')) {
                const body = route.request().postData() || '{}';
                try {
                    uploadedBatches.push(JSON.parse(body));
                } catch (_err) {
                    // ignore
                }
                await route.fulfill({ status: forceFailPost ? 500 : 204 });
                return;
            }
            if (url.pathname === '/voice-wei/proxy.php' && url.searchParams.has('test')) {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ status: 'Search and Books URL import are working', curl_available: true })
                });
                return;
            }
            if (url.pathname === '/voice-wei/proxy.php' && url.searchParams.has('lyrics')) {
                await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
                return;
            }
            const local = `${BASE_URL}/${url.pathname.slice('/voice-wei/'.length)}${url.search}`;
            await route.fulfill({ response: await route.fetch({ url: local }) });
        });
        await ctx.route('https://www.youtube.com/iframe_api', route => route.fulfill({
            contentType: 'text/javascript', body: 'window.YT = window.YT || {};'
        }));

        const gamesPage = await ctx.newPage();
        /** @type {string[]} */
        const gamesErrors = [];
        collectErrors(gamesPage, 'games', gamesErrors);
        await gamesPage.goto(`${APP_URL}games.html`, { waitUntil: 'networkidle' });

        await gamesPage.click('button[data-puzzle="projection-2"]');
        const firstSlot = gamesPage.locator('#findSlots input').first();
        await firstSlot.fill('s');
        await firstSlot.dispatchEvent('change');
        await gamesPage.waitForFunction(
            () => Boolean(window.Telemetry?.recent().some(e => e.event === 'games.progress')),
            null,
            { timeout: 5000 }
        );
        const flushedOk = await gamesPage.evaluate(() => window.Telemetry.flush());
        const gamesEvents = uploadedBatches.flatMap(b => b.events);
        report.check('games.html uploads page.open, ui.click, ui.change, games.select, and games.progress cleanly',
            flushedOk
            && gamesErrors.length === 0
            && uploadedBatches.some(b => /^[0-9a-f]{16}$/.test(b.cid) && /^[0-9a-f]{16}$/.test(b.sid))
            && gamesEvents.some(e => e.event === 'page.open' && e.page === 'games.html')
            && gamesEvents.some(e => e.event === 'ui.click' && e.data?.data?.puzzle === 'projection-2')
            && gamesEvents.some(e => e.event === 'games.select' && e.data?.puzzleId === 'projection-2')
            && gamesEvents.some(e => e.event === 'games.progress' && e.data?.puzzleId === 'projection-2' && e.data?.filled === 1));

        // Player page: startup event, shuffle domain event, and API-key/password redaction + fail-silent POST 500.
        uploadedBatches.length = 0;
        const playerPage = await ctx.newPage();
        /** @type {string[]} */
        const playerErrors = [];
        collectErrors(playerPage, 'player', playerErrors);
        await playerPage.goto(`${APP_URL}player.html`, { waitUntil: 'networkidle' });
        await playerPage.waitForFunction(() => Boolean(window.__voiceWeiStartup?.ready), null, { timeout: 10000 });

        await playerPage.evaluate(() => {
            window.musicController?.toggleFavorite('telvid00001', {
                videoId: 'telvid00001',
                name: 'Telemetry Song',
                artist: 'Test Artist',
                channelTitle: 'Test Artist - Topic'
            });
        });
        await playerPage.click('#loadFavoritesBtn');
        await playerPage.click('#transportShuffleBtn');
        await playerPage.click('#shufflePlaylistBtn');
        // Open Settings, enter a secret in Claude API key input, toggle checkbox, and trigger change.
        await playerPage.click('#settingsBtn');
        await playerPage.fill('#claudeApiKeyInput', 'sk-ant-api03-TESTSECRET987654321');
        await playerPage.locator('#claudeApiKeyInput').dispatchEvent('change');
        await playerPage.click('label:has(#readClaudeResponse)');
        const errorsBeforeFail = playerErrors.slice();
        let uncaughtDuringFail = 0;
        playerPage.on('pageerror', () => { uncaughtDuringFail++; });
        // Verify fail-silent JS behavior when server returns 500 on telemetry upload.
        forceFailPost = true;
        const failedPostOk = await playerPage.evaluate(() => window.Telemetry.flush());
        const uploadedText = JSON.stringify(uploadedBatches);
        const playerRecent = await playerPage.evaluate(() => window.Telemetry.recent());
        const playerCheck = {
            failedPostOk: failedPostOk === false,
            errorsBeforeFail: errorsBeforeFail.length === 0,
            uncaughtDuringFail: uncaughtDuringFail === 0,
            noSecretUploaded: !uploadedText.includes('TESTSECRET987654321'),
            noSecretBuffered: !JSON.stringify(playerRecent).includes('TESTSECRET987654321'),
            apiKeyRedacted: playerRecent.some(e => e.event === 'ui.change' && e.data?.id === 'claudeApiKeyInput' && e.data?.redacted === true),
            checkboxChanged: playerRecent.some(e => e.event === 'ui.change' && e.data?.id === 'readClaudeResponse' && typeof e.data?.checked === 'boolean'),
            startup: playerRecent.some(e => e.event === 'player.startup' && Number.isFinite(e.data?.readyAtMs)),
            favToggle: playerRecent.some(e => e.event === 'player.favorite.toggle' && e.data?.starred === true),
            favLoad: playerRecent.some(e => e.event === 'player.favorites.load' && e.data?.addedCount === 1),
            randomize: playerRecent.some(e => e.event === 'player.playlist.randomize' && e.data?.playlistCount === 1),
            shuffleToggle: playerRecent.some(e => e.event === 'player.shuffle.toggle' && e.data?.enabled === true)
        };
        const playerAllOk = Object.values(playerCheck).every(Boolean);
        if (!playerAllOk) {
            report.errors.push(`player telemetry mismatch: ${JSON.stringify({ playerCheck, errorsBeforeFail })}`);
        }
        report.check('player.html records startup, favorites load, shuffle/randomize, redacts API key input, and stays silent on HTTP 500',
            playerAllOk);

        // Wording page: select option change + uncaught error forwarding via dev-error-monitor.js -> immediate runtime.error flush.
        forceFailPost = false;
        uploadedBatches.length = 0;
        const errPage = await ctx.newPage();
        await errPage.goto(`${APP_URL}wording.html`, { waitUntil: 'networkidle' });
        await errPage.selectOption('#combineExpand', '30');
        await errPage.evaluate(() => {
            setTimeout(() => { throw new Error('telemetry-uncaught-probe'); }, 0);
        });
        await errPage.waitForFunction(
            () => Boolean(window.Telemetry?.recent().some(e => e.event === 'runtime.error' && String(e.data?.message).includes('telemetry-uncaught-probe'))),
            null,
            { timeout: 5000 }
        );
        // Yield briefly for the immediate fetch to complete through ctx.route.
        await errPage.waitForTimeout(50);
        const wordingUploaded = uploadedBatches.flatMap(b => b.events);
        const wordingAll = await errPage.evaluate(() => window.Telemetry.recent());
        report.check('wording.html captures select change and dev-error-monitor forwards uncaught JS errors immediately',
            wordingAll.some(e => e.event === 'ui.change' && e.data?.id === 'combineExpand' && e.data?.value === '30')
            && wordingUploaded.some(e => e.event === 'runtime.error' && String(e.data?.message).includes('telemetry-uncaught-probe')));
        await ctx.close();

        // 3b. Plain HTTP localhost without opt-in: captures locally without sending POSTs to static server.
        const localCtx = await browser.newContext();
        let localPosts = 0;
        await localCtx.route('**/proxy.php?telemetry=*', route => {
            localPosts++;
            return route.fulfill({ status: 204 });
        });
        const localPage = await localCtx.newPage();
        /** @type {string[]} */
        const localErrors = [];
        collectErrors(localPage, 'local-http', localErrors);
        await localPage.goto(`${BASE_URL}/games.html`, { waitUntil: 'networkidle' });
        await localPage.click('button[data-puzzle="projection-2"]');
        const flushedLocal = await localPage.evaluate(() => window.Telemetry.flush());
        const localRecent = await localPage.evaluate(() => window.Telemetry.recent());
        report.check('plain HTTP localhost skips network uploads unless opted in while still buffering events',
            flushedLocal
            && localPosts === 0
            && localErrors.length === 0
            && localRecent.some(e => e.event === 'games.select'));
        await localCtx.close();
    } finally {
        await browser.close();
    }

    report.finish();
})();
