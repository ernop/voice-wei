// @ts-check
// Sheet page (sheet.html): opens the example and checks what the singer
// sees and hears.
// - L3 / L2 / L1 switch locally (no request) and draw piano staves,
//   the vocal staff, or chords over words
// - the key and melody-octave steppers transpose what is drawn and played
// - Play sounds piano voices and moves the cursor; a key change while
//   playing kills the old notes before new ones start; Stop kills
// - Listen accepts the (fake) microphone; a bad file shows a notice with
//   one-tap fixes; print hides every control
// - module imports all carry the release version (import map)
// - no gray text, no sideways scrolling on a phone

const fs = require('fs');
const path = require('path');
const { BASE_URL, launchWithMic, collectErrors, instrumentVoices, installGrayTextScan, createReporter, holdPianoSamples } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const WAIT = { timeout: 20000 };

(async () => {
    const report = createReporter('sheet page');

    //-------IMPORT MAP-------
    // bump-version.sh rewrites ?v= in HTML only, so every module the page
    // imports must be mapped there to a versioned URL.
    const html = fs.readFileSync(path.join(ROOT, 'sheet.html'), 'utf8');
    const mapMatch = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
    /** @type {Record<string, string>} */
    const imports = mapMatch ? JSON.parse(mapMatch[1]).imports : {};
    const specifiers = new Set();
    for (const file of fs.readdirSync(ROOT).filter(name => /^sheet-.*\.js$/.test(name))) {
        for (const match of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/from '(\.\/[^']+)'/g)) specifiers.add(match[1]);
    }
    const unmapped = [...specifiers].filter(specifier => !/\?v=\d+$/.test(imports[specifier] || ''));
    report.check(`every module import is in the import map with ?v= (${[...specifiers].join(', ')})`, specifiers.size > 0 && unmapped.length === 0);
    unmapped.forEach(specifier => report.errors.push(`sheet.html import map lacks a versioned entry for ${specifier}`));

    const browser = await launchWithMic();
    const tab = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    collectErrors(tab, 'sheet', report.errors);
    await tab.addInitScript(() => {
        localStorage.clear();
        // An A2-F4 singer: the example (D4-D5) fits an octave down, same key.
        localStorage.setItem('voice-wei:sheet-settings', JSON.stringify({
            v: 'test', data: { level: 'L3', rangeLow: 45, rangeHigh: 65, speedPct: 150, playMelody: true, playPiano: true, countIn: false, sizePct: 100, follow: false }
        }));
    });
    await tab.goto(`${BASE_URL}/sheet.html`, { waitUntil: 'domcontentloaded' });
    await tab.waitForFunction(() => Boolean(window.sheetDebug), null, WAIT);
    report.check('with nothing saved, the page says how to open a sheet',
        await tab.evaluate(() => (document.querySelector('.sheet-empty')?.textContent || '').includes('load the example')));

    await tab.click('#exampleBtn');
    await tab.waitForFunction(() => window.sheetDebug.shownLevel() === 'L3', null, WAIT);
    const opened = await tab.evaluate(() => ({
        title: document.getElementById('songTitle')?.textContent,
        transposition: window.sheetDebug.transposition(),
        melodyValue: document.getElementById('melodyOctaveValue')?.textContent,
        systems: window.sheetDebug.systemCount(),
        staves: document.querySelectorAll('.sheet-system').length,
        lyrics: document.querySelectorAll('.sheet-lyric').length,
        chords: document.querySelectorAll('.sheet-chord').length
    }));
    report.check(`the example opens at L3 fitted to the range: same key, melody an octave down (${JSON.stringify(opened.transposition)})`,
        opened.title === 'Morning Lantern' && opened.transposition?.keySemitones === 0 && opened.transposition?.melodyOctaves === -1
        && opened.melodyValue === '-1 oct');
    report.check(`L3 draws systems with every syllable and chord (${opened.systems} systems, ${opened.lyrics} syllables, ${opened.chords} chords)`,
        opened.systems > 0 && opened.lyrics === 46 && opened.chords === 22);
    const pianoStaves = await tab.evaluate(() => document.querySelectorAll('.sheet-system svg .vf-stavenote').length);

    //-------LEVELS (local, instant)-------
    /** @type {string[]} */
    const requests = [];
    tab.on('request', request => requests.push(request.url()));
    await tab.click('[data-sheet-level="L2"]');
    const l2 = await tab.evaluate(() => ({
        level: window.sheetDebug.shownLevel(),
        notes: document.querySelectorAll('.sheet-system svg .vf-stavenote').length,
        lyrics: document.querySelectorAll('.sheet-lyric').length,
        extenders: document.querySelectorAll('.sheet-extender').length,
        // Browsers drop backgrounds on paper, so the line must be a border.
        extenderBorder: document.querySelector('.sheet-extender')
            ? getComputedStyle(/** @type {Element} */ (document.querySelector('.sheet-extender'))).borderTopWidth : ''
    }));
    await tab.click('[data-sheet-level="L1"]');
    const l1 = await tab.evaluate(() => ({
        level: window.sheetDebug.shownLevel(),
        systems: document.querySelectorAll('.sheet-system').length,
        lines: document.querySelectorAll('.sheet-line-lyrics').length,
        firstChord: document.querySelector('.sheet-line-lyrics .sheet-word-chord')?.textContent
    }));
    report.check(`L2 drops the piano staves but keeps the melody and words (${pianoStaves} -> ${l2.notes} notes and rests)`,
        l2.level === 'L2' && l2.notes > 0 && l2.notes < pianoStaves && l2.lyrics === 46);
    // road (tied), ing, low, now and flows are each sung over more than one note.
    report.check(`syllables held over several notes get extender lines (${l2.extenders})`, l2.extenders === 5);
    report.check(`extender lines are drawn with a border, so they print (${l2.extenderBorder})`, l2.extenderBorder === '1px');
    report.check(`L1 is chords over words: no staves, one line per lyric line (${l1.lines}), first chord ${l1.firstChord}`,
        l1.level === 'L1' && l1.systems === 0 && l1.lines === 6 && l1.firstChord === 'D/F#');
    report.check(`switching levels makes no request (${requests.length})`, requests.length === 0);
    await tab.click('[data-sheet-level="L3"]');

    //-------TRANSPOSITION-------
    await tab.click('[data-step-key="keyShift"][data-step-delta="1"]');
    await tab.click('[data-step-key="keyShift"][data-step-delta="1"]');
    const up2 = await tab.evaluate(() => ({
        keyRoot: window.sheetDebug.keyRoot(),
        key: document.getElementById('keyValue')?.textContent,
        value: document.getElementById('keyShiftValue')?.textContent,
        firstChord: document.querySelector('.sheet-chord')?.textContent
    }));
    report.check(`Key +2 moves G major to A major, chords included (${up2.key}, first chord ${up2.firstChord})`,
        up2.keyRoot === 9 && up2.key === 'A major' && up2.value === '+2' && up2.firstChord === 'A');
    await tab.click('#fitRangeBtn');
    report.check('fit my range goes back to the fitted transposition',
        await tab.evaluate(() => JSON.stringify(window.sheetDebug.transposition()) === JSON.stringify({ keySemitones: 0, melodyOctaves: -1 })));
    const stored = await tab.evaluate(() => JSON.parse(localStorage.getItem('voice-wei:sheet-document') || 'null'));
    report.check('the open sheet and its transposition are saved', Boolean(stored && stored.data && stored.data.sheet && stored.data.transposition));

    //-------PLAYBACK-------
    await tab.evaluate(instrumentVoices);
    await tab.click('#playBtn');
    await tab.waitForFunction(() => window.__voiceStarts >= 3 && window.sheetDebug.positionTick() > 48, null, WAIT);
    const playing = await tab.evaluate(() => ({
        playing: window.sheetDebug.playing(),
        cursor: Array.from(document.querySelectorAll('.sheet-cursor')).some(el => !(/** @type {HTMLElement} */ (el)).hidden),
        sounding: document.querySelectorAll('.sheet-sounding').length,
        events: window.sheetDebug.events(),
        label: document.querySelector('#playBtn .button-text')?.textContent
    }));
    report.check('Play sounds the piano and moves a visible cursor over sounding notes',
        playing.playing && playing.cursor && playing.sounding > 0 && playing.label === 'Pause');
    report.check('L3 plays the melody (an octave down, as fitted) and the piano part',
        playing.events.some(event => event.part === 'melody' && event.midis[0] === 50)
        && playing.events.some(event => event.part === 'piano'));
    // Test samples are 50 ms of silence and a voice leaves the registry when
    // its sample ends, so under load there may be nothing sounding at a
    // random moment. The change is made in the frame a voice starts, so
    // there is certainly an old voice it must kill first.
    const changeIdx = await tab.evaluate(() => new Promise(resolve => {
        const from = window.__trace.length;
        const poll = () => {
            if (!window.__trace.slice(from).some(entry => entry.type === 'voice-start')) {
                requestAnimationFrame(poll);
                return;
            }
            const idx = window.__trace.length;
            window.__trace.push({ t: performance.now(), type: 'change' });
            /** @type {HTMLElement} */ (document.querySelector('[data-step-key="keyShift"][data-step-delta="1"]')).click();
            resolve(idx);
        };
        requestAnimationFrame(poll);
    }));
    await tab.waitForFunction(idx => window.__trace.slice(idx + 1).some(entry => entry.type === 'voice-start'), changeIdx, WAIT);
    const afterChange = await tab.evaluate(idx => window.__trace.slice(idx + 1), changeIdx);
    const firstStart = afterChange.findIndex(entry => entry.type === 'voice-start');
    const firstKill = afterChange.findIndex(entry => entry.type === 'kill');
    report.check(`a key change while playing kills the old notes before any new one starts (kill ${firstKill}, start ${firstStart})`,
        firstKill !== -1 && firstKill < firstStart && await tab.evaluate(() => window.sheetDebug.playing()));
    // Test samples are 50 ms of silence and a voice leaves the registry when
    // its sample ends, so Stop is clicked in the frame a voice starts: there
    // is then certainly a voice for it to kill.
    const stopped = await tab.evaluate(() => new Promise(resolve => {
        const from = window.__trace.length;
        const countKills = () => window.__trace.filter(entry => entry.type === 'kill').length;
        const poll = () => {
            if (!window.__trace.slice(from).some(entry => entry.type === 'voice-start')) {
                requestAnimationFrame(poll);
                return;
            }
            const killsBefore = countKills();
            /** @type {HTMLElement} */ (document.getElementById('stopBtn')).click();
            resolve({ playing: window.sheetDebug.playing(), position: window.sheetDebug.positionTick(), killed: countKills() - killsBefore });
        };
        requestAnimationFrame(poll);
    }));
    report.check(`Stop kills the sounding voices and goes back to the start (${stopped.killed} killed)`,
        !stopped.playing && stopped.position === 0 && stopped.killed > 0);

    //-------MICROPHONE-------
    await tab.click('#listenBtn');
    await tab.waitForFunction(() => document.getElementById('listenBtn')?.getAttribute('aria-pressed') === 'true', null, WAIT);
    report.check('Listen starts the microphone', true);
    await tab.click('#listenBtn');

    //-------BAD FILES-------
    await tab.setInputFiles('#sheetFileInput', { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{ not json') });
    await tab.waitForFunction(() => !document.getElementById('sheetNotice')?.hidden, null, WAIT);
    const jsonNotice = await tab.evaluate(() => ({
        text: document.querySelector('.sheet-notice-text')?.textContent || '',
        fixes: Array.from(document.querySelectorAll('.sheet-notice-fix')).map(button => button.textContent)
    }));
    report.check(`a file that is not JSON names itself and offers fixes (${jsonNotice.fixes.join(', ')})`,
        jsonNotice.text.includes('broken.json is not JSON') && jsonNotice.fixes.includes('Load the example'));
    const wrong = JSON.parse(fs.readFileSync(path.join(ROOT, 'sheet-example.json'), 'utf8'));
    wrong.melody[0].midi = 200;
    await tab.setInputFiles('#sheetFileInput', { name: 'wrong.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(wrong)) });
    await tab.waitForFunction(() => (document.querySelector('.sheet-notice-text')?.textContent || '').includes('wrong.json'), null, WAIT);
    const schemaNotice = await tab.evaluate(() => document.querySelector('.sheet-notice-text')?.textContent || '');
    report.check('a sheet that breaks the format names the field', /melody\[0\]\.midi/.test(schemaNotice));
    report.check('the sheet that was open stays open after a refused file',
        await tab.evaluate(() => window.sheetDebug.shownLevel() === 'L3' && document.querySelectorAll('.sheet-system').length > 0));
    await tab.click('.sheet-notice-fix:has-text("Load the example")');
    await tab.waitForFunction(() => document.getElementById('sheetNotice')?.hidden === true, null, WAIT);
    report.check('the one-tap fix loads the example and clears the notice', true);
    report.check('the notice sits inside the stage, so full screen (which shows only the stage) shows it too',
        await tab.evaluate(() => Boolean(document.querySelector('#sheetStage #sheetNotice'))));

    //-------OFF THE RHYTHM GRID-------
    // Codex audit 2026-12-10: a valid sheet with a note 1/24 beat short
    // replaced the open sheet, then failed to draw. Now the levels it cannot
    // draw are unavailable, with the reason next to the level buttons.
    const offGrid = JSON.parse(fs.readFileSync(path.join(ROOT, 'sheet-example.json'), 'utf8'));
    offGrid.melody[1].durationTicks -= 1;
    await tab.setInputFiles('#sheetFileInput', { name: 'offgrid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(offGrid)) });
    await tab.waitForFunction(() => window.sheetDebug.shownLevel() === 'L1', null, WAIT);
    const offGridState = await tab.evaluate(() => ({
        noticeHidden: document.getElementById('sheetNotice')?.hidden,
        note: document.getElementById('levelNote')?.textContent || '',
        disabled: ['L2', 'L3'].every(level => (/** @type {HTMLButtonElement} */ (document.querySelector(`[data-sheet-level="${level}"]`))).disabled),
        words: document.querySelectorAll('.sheet-line-lyrics').length
    }));
    report.check(`a sheet off the rhythm grid opens at L1 with the reason by the level buttons (${offGridState.note})`,
        offGridState.noticeHidden === true && offGridState.disabled && offGridState.words === 6
        && /L2 cannot be drawn: bar \d+, .*melody/.test(offGridState.note));
    await tab.click('#exampleBtn');
    await tab.waitForFunction(() => window.sheetDebug.shownLevel() === 'L3', null, WAIT);

    //-------MULTI-BAR RESTS-------
    // Real produced songs are about a third instrumental bars at L2.
    const quietRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'sheet-example.json'), 'utf8'));
    quietRaw.melody = quietRaw.melody.filter((/** @type {{ bar: number }} */ note) => note.bar < 13);
    quietRaw.lyrics = quietRaw.lyrics.filter((/** @type {{ bar: number }} */ syllable) => syllable.bar < 13);
    quietRaw.chords = quietRaw.chords.filter((/** @type {{ bar: number }} */ chord) => chord.bar < 14);
    await tab.evaluate(raw => window.sheetDebug.openRaw(raw), quietRaw);
    await tab.click('[data-sheet-level="L2"]');
    const quietL2 = await tab.evaluate(() => window.sheetDebug.drawnBars().filter(bar => bar.barCount > 1));
    await tab.click('[data-sheet-level="L3"]');
    const quietL3 = await tab.evaluate(() => window.sheetDebug.drawnBars().filter(bar => bar.barCount > 1));
    report.check(`four empty bars under one chord draw as one multi-bar rest at L2, not at L3 where the piano plays (${JSON.stringify(quietL2)})`,
        quietL2.length === 1 && quietL2[0].number === 13 && quietL2[0].barCount === 4 && quietL3.length === 0);
    // Audit 2026-12-10: a lyric before a multi-bar rest must not extend across
    // the collapsed rest onto a later wordless note.
    const gapRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'sheet-example.json'), 'utf8'));
    gapRaw.bars = gapRaw.bars.slice(0, 6);
    gapRaw.sections = [];
    gapRaw.chords = [{ bar: 1, tick: 0, root: 7, quality: 'major', bass: null }];
    gapRaw.melody = [
        { id: 'g1', bar: 1, tick: 0, durationTicks: 96, midi: 67 },
        { id: 'g2', bar: 6, tick: 0, durationTicks: 96, midi: 69 }
    ];
    gapRaw.lyrics = [{ bar: 1, tick: 0, text: 'Hold', hyphenToNext: false, lineEnd: true }];
    gapRaw.accompaniment = [{ id: 'a1', bar: 1, tick: 0, durationTicks: 96, hand: 'left', midis: [43, 50] }];
    await tab.evaluate(raw => window.sheetDebug.openRaw(raw), gapRaw);
    await tab.click('[data-sheet-level="L2"]');
    const gapL2 = await tab.evaluate(() => ({
        rests: window.sheetDebug.drawnBars().filter(bar => bar.barCount > 1),
        extenders: document.querySelectorAll('.sheet-extender').length
    }));
    await tab.click('[data-sheet-level="L3"]');
    const gapL3 = await tab.evaluate(() => ({
        rests: window.sheetDebug.drawnBars().filter(bar => bar.barCount > 1),
        extenders: document.querySelectorAll('.sheet-extender').length
    }));
    report.check(`collapsed multi-bar rests break lyric extenders at L2 and L3 (L2 ${JSON.stringify(gapL2)}, L3 ${JSON.stringify(gapL3)})`,
        gapL2.rests.length === 1 && gapL2.rests[0].barCount === 4 && gapL2.extenders === 0
        && gapL3.rests.length === 1 && gapL3.rests[0].barCount === 4 && gapL3.extenders === 0);
    await tab.click('#exampleBtn');
    await tab.waitForFunction(() => window.sheetDebug.shownLevel() === 'L3' && window.sheetDebug.drawnBars().length === 16, null, WAIT);
    // Audit 2026-12-10: clicking the right edge of a non-final system seeks to
    // that system's last bar, not the first bar of the next system.
    const edgeSeek = await tab.evaluate(() => {
        const systems = document.querySelectorAll('.sheet-system');
        if (systems.length < 2) return null;
        const first = systems[0];
        const second = systems[1];
        const firstRect = first.getBoundingClientRect();
        const secondRect = second.getBoundingClientRect();
        second.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: secondRect.left + 1, clientY: secondRect.top + 10 }));
        const secondStart = window.sheetDebug.positionTick();
        first.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: firstRect.right - 1, clientY: firstRect.top + 10 }));
        const firstEdge = window.sheetDebug.positionTick();
        return { firstEdge, secondStart };
    });
    report.check(`clicking the right edge of system 1 stays on system 1's last bar (${JSON.stringify(edgeSeek)})`,
        Boolean(edgeSeek) && edgeSeek.secondStart > 0 && edgeSeek.firstEdge === edgeSeek.secondStart - 96);
    await tab.click('#stopBtn');

    //-------STOP WHILE PLAY IS STILL LOADING-------
    // Codex audit 2026-12-10: Play awaits the piano samples; Stop during
    // that wait did not cancel it, so the sheet started after Stop.
    const slow = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    collectErrors(slow, 'sheet (slow samples)', report.errors);
    const releaseSamples = await holdPianoSamples(slow);
    await slow.addInitScript(() => localStorage.clear());
    await slow.goto(`${BASE_URL}/sheet.html`, { waitUntil: 'domcontentloaded' });
    await slow.waitForFunction(() => Boolean(window.sheetDebug), null, WAIT);
    await slow.evaluate(instrumentVoices);
    await slow.click('#exampleBtn');
    await slow.waitForFunction(() => window.sheetDebug.shownLevel() === 'L3', null, WAIT);
    await slow.click('#playBtn');
    await slow.waitForFunction(() => (document.querySelector('#playBtn .button-text')?.textContent || '') === 'Starting', null, WAIT);
    await slow.click('#stopBtn');
    releaseSamples();
    await slow.waitForFunction(() => window.sheetDebug.pianoLoaded(), null, WAIT);
    // Negative check: give a wrongly resumed start a few frames to show itself.
    await slow.waitForTimeout(300);
    const afterStop = await slow.evaluate(() => ({
        playing: window.sheetDebug.playing(),
        voices: window.__voiceStarts,
        label: document.querySelector('#playBtn .button-text')?.textContent
    }));
    report.check(`Stop during loading cancels Play: nothing starts once the piano arrives (${afterStop.voices} voices, button "${afterStop.label}")`,
        !afterStop.playing && afterStop.voices === 0 && afterStop.label === 'Play');
    await slow.close();

    //-------DISPLAY RULES, PRINT, PHONE-------
    await tab.evaluate(installGrayTextScan);
    const gray = await tab.evaluate(() => window.__scanGrayText());
    report.check(`no gray text (${gray.length})`, gray.length === 0);
    gray.slice(0, 5).forEach(item => report.errors.push(`gray text: ${JSON.stringify(item)}`));

    await tab.emulateMedia({ media: 'print' });
    await tab.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    const print = await tab.evaluate(() => {
        const visible = (/** @type {string} */ selector) => Array.from(document.querySelectorAll(selector))
            .some(el => getComputedStyle(el).display !== 'none' && (/** @type {HTMLElement} */ (el)).offsetParent !== null);
        const container = /** @type {HTMLElement} */ (document.querySelector('.container'));
        return {
            controls: visible('.sheet-controls') || visible('.sheet-transport') || visible('#siteHeader') || visible('.sheet-level-row'),
            sheet: visible('.sheet-system'),
            width: document.querySelector('.sheet-system svg')?.getAttribute('width'),
            clipped: [document.body, container, document.querySelector('main')]
                .some(el => el && getComputedStyle(el).overflow !== 'visible')
                || container.getBoundingClientRect().height < document.querySelectorAll('.sheet-system').length * 100
        };
    });
    report.check(`print shows the sheet at paper width without any control (svg width ${print.width})`,
        !print.controls && print.sheet && print.width === '700');
    // The site shell clips to the screen; on paper that cut the sheet to its first page.
    report.check('print lets the sheet run onto further pages (no clipping container)', !print.clipped);
    await tab.emulateMedia({ media: 'screen' });
    await tab.evaluate(() => window.dispatchEvent(new Event('afterprint')));

    await tab.setViewportSize({ width: 390, height: 844 });
    await tab.waitForFunction(() => {
        const svg = document.querySelector('.sheet-system svg');
        return Boolean(svg) && Number(svg?.getAttribute('width')) <= 390;
    }, null, WAIT);
    const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    report.check(`on a phone the sheet reflows to the screen, no sideways scrolling (${overflow}px over)`, overflow <= 0);
    await tab.waitForTimeout(300);
    const monitored = await tab.evaluate(() => window.__voiceWeiErrors || []);
    report.check(`the page's error monitor saw nothing (${monitored.length})`, monitored.length === 0);
    monitored.forEach(error => report.errors.push(`monitor: ${error.type}: ${error.message}`));

    await browser.close();
    report.finish();
})();
