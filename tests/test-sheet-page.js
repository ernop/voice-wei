// @ts-check
// Sheet page (sheet.html): opens the example and checks what the singer
// sees and hears.
// - L3 / L2 / L1 switch locally (no request) and draw piano staves,
//   the vocal staff, or chords over words
// - the key and melody-octave steppers transpose what is drawn and played
// - Play sounds piano voices and moves the cursor; a key change while
//   playing kills the old notes before new ones start; Stop kills
// - the harmony practice part (Below by default) sits on its own staff,
//   inside the singer's range, plays with the piano, and says when no part
//   fits, with one-tap fixes
// - a sheet made from a YouTube video can follow the recording (fake
//   player): the cursor goes where the recording is, the key is locked,
//   seeks move the video, and player errors show fixes
// - Listen accepts the (fake) microphone; a bad file shows a notice with
//   one-tap fixes; print hides every control
// - module imports all carry the release version (import map)
// - no gray text, no sideways scrolling on a phone

const fs = require('fs');
const path = require('path');
const { BASE_URL, launchWithMic, collectErrors, instrumentVoices, installGrayTextScan, createReporter, holdPianoSamples } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const WAIT = { timeout: 20000 };

// A stand-in for YouTube's IFrame API: a player whose time runs while it
// plays, that reports its state changes like the real one, and logs calls.
const FAKE_YOUTUBE_API = `(() => {
    window.__yt = { calls: [], player: null };
    class Player {
        constructor(id, opts) {
            this.opts = opts;
            this.videoId = opts.videoId;
            this.state = -1;
            this.base = 0;
            this.startedAt = 0;
            window.__yt.player = this;
            window.__yt.calls.push(['new', opts.videoId]);
            setTimeout(() => opts.events.onReady({ target: this }), 0);
        }
        now() { return this.state === 1 ? this.base + (performance.now() - this.startedAt) / 1000 : this.base; }
        tell(state) { this.opts.events.onStateChange({ target: this, data: state }); }
        setVolume(volume) { window.__yt.calls.push(['setVolume', volume]); }
        getCurrentTime() { return this.now(); }
        getPlaybackRate() { return 1; }
        playVideo() {
            window.__yt.calls.push(['playVideo']);
            if (this.state !== 1) { this.startedAt = performance.now(); this.state = 1; }
            setTimeout(() => this.tell(1), 0);
        }
        pauseVideo() {
            window.__yt.calls.push(['pauseVideo']);
            if (this.state !== 1) return;
            this.base = this.now();
            this.state = 2;
            setTimeout(() => this.tell(2), 0);
        }
        seekTo(seconds) { window.__yt.calls.push(['seekTo', seconds]); this.base = seconds; this.startedAt = performance.now(); }
        cueVideoById(videoId) { window.__yt.calls.push(['cueVideoById', videoId]); this.videoId = videoId; this.base = 0; this.state = 5; }
    }
    window.YT = { Player, PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
    window.onYouTubeIframeAPIReady();
})();`;

/**
 * A sheet made from a YouTube video: four 4/4 bars of two seconds each,
 * starting one second in, at L2 (C4-G4 in C major).
 */
function recordedSheet() {
    const steps = [0, 2, 4, 5];
    const melody = [];
    for (let bar = 1; bar <= 4; bar++) {
        for (let beat = 0; beat < 4; beat++) {
            melody.push({ id: `r${bar}-${beat}`, bar, tick: beat * 24, durationTicks: 24, midi: 60 + steps[(bar + beat) % 4] + (bar === 4 && beat === 3 ? 7 : 0) });
        }
    }
    return {
        format: 'lead-sheet', version: 1, level: 'L2',
        song: { title: 'Recorded check', artist: null },
        source: { kind: 'youtube', videoId: 'abcdefghijk' },
        provenance: { generator: 'test', generatedAt: '2026-12-14T00:00:00Z' },
        pickupTicks: 0,
        bars: [1, 2, 3, 4].map(number => ({ number, startSeconds: 1 + (number - 1) * 2, endSeconds: 1 + number * 2 })),
        meters: [{ bar: 1, numerator: 4, denominator: 4 }],
        keys: [{ bar: 1, root: 0, type: 'major' }],
        tempos: [{ bar: 1, quarterNotesPerMinute: 120 }],
        sections: [], chords: [], lyrics: [], melody, accompaniment: []
    };
}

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
    // L1 writes chords plain (lead-sheet.js reduceToLevel; owner, 2026-12-11): D/F# is D.
    report.check(`L1 is chords over words: no staves, one line per lyric line (${l1.lines}), first chord ${l1.firstChord}`,
        l1.level === 'L1' && l1.systems === 0 && l1.lines === 6 && l1.firstChord === 'D');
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
    const harmonyEvents = playing.events.filter(event => event.part === 'harmony');
    report.check(`L3 plays the harmony part too, inside the singer's range A2-F4 (${harmonyEvents.length} notes)`,
        harmonyEvents.length > 0 && harmonyEvents.every(event => event.midis[0] >= 45 && event.midis[0] <= 65));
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

    //-------HARMONY PRACTICE PART (decision 5)-------
    const staffNotes = () => tab.evaluate(() => document.querySelectorAll('.sheet-system svg .vf-stavenote').length);
    const harmonyState = () => tab.evaluate(() => ({
        part: window.sheetDebug.harmony(),
        selected: Array.from(document.querySelectorAll('[data-sheet-harmony].selected')).map(el => (/** @type {HTMLElement} */ (el)).dataset.sheetHarmony),
        noteHidden: document.getElementById('harmonyNote')?.hidden,
        note: document.querySelector('#harmonyNote .sheet-notice-text')?.textContent || '',
        fixes: Array.from(document.querySelectorAll('#harmonyNote .sheet-notice-fix')).map(button => button.textContent),
        playHarmonyDisabled: (/** @type {HTMLInputElement} */ (document.getElementById('playHarmonyToggle'))).disabled
    }));
    const below = await harmonyState();
    const withPart = await staffNotes();
    report.check(`with nothing chosen, harmony is Below and a part is drawn (${JSON.stringify(below.part)})`,
        below.selected.join() === 'below' && below.part !== null && 'notes' in below.part && below.part.notes > 0 && below.noteHidden === true);
    // The example has a triplet; the part sings it too, and its bracket must not land on the lyrics above it.
    const bracketsOnWords = () => tab.evaluate(() => {
        const words = Array.from(document.querySelectorAll('.sheet-lyric')).map(el => el.getBoundingClientRect());
        const brackets = Array.from(document.querySelectorAll('.sheet-system svg .vf-tuplet')).map(el => el.getBoundingClientRect());
        const hits = brackets.filter(b => words.some(w => b.left < w.right && w.left < b.right && b.top < w.bottom && w.top < b.bottom));
        return { brackets: brackets.length, hits: hits.length };
    });
    const l3Brackets = await bracketsOnWords();
    await tab.click('[data-sheet-level="L2"]');
    const l2Brackets = await bracketsOnWords();
    await tab.click('[data-sheet-level="L3"]');
    report.check(`the part's triplet brackets stay off the lyrics (L3 ${l3Brackets.hits} of ${l3Brackets.brackets} overlap, L2 ${l2Brackets.hits} of ${l2Brackets.brackets})`,
        l3Brackets.brackets >= 2 && l2Brackets.brackets >= 2 && l3Brackets.hits === 0 && l2Brackets.hits === 0);
    await tab.click('[data-sheet-harmony="off"]');
    const off = await harmonyState();
    const withoutPart = await staffNotes();
    report.check(`Off removes the harmony staff: ${withPart} drawn notes become ${withoutPart}, its play switch goes off`,
        off.part === null && withoutPart < withPart && off.playHarmonyDisabled);
    await tab.click('[data-sheet-harmony="above"]');
    const above = await harmonyState();
    report.check(`Above draws a part over the melody (${JSON.stringify(above.part)})`,
        above.selected.join() === 'above' && above.part !== null && 'notes' in above.part && await staffNotes() === withPart);
    await tab.click('[data-sheet-harmony="below"]');
    // The fitted melody is D3-D4; a range starting at G#3 leaves under 7 semitones below it.
    for (let i = 0; i < 11; i++) await tab.click('[data-step-key="rangeLow"][data-step-delta="1"]');
    const cramped = await harmonyState();
    report.check(`when no part fits inside the range, the note says so and offers fixes (${cramped.note} | ${cramped.fixes.join(', ')})`,
        cramped.part !== null && 'reason' in cramped.part && cramped.part.reason === 'no-room' && cramped.noteHidden === false
        && cramped.note.includes('inside your range') && cramped.fixes.includes('Try above') && cramped.fixes.includes('Harmony off')
        && await staffNotes() === withoutPart);
    await tab.click('#harmonyNote .sheet-notice-fix:has-text("Try above")');
    const tried = await harmonyState();
    report.check('the one-tap fix switches to Above, which fits, and the note goes away',
        tried.selected.join() === 'above' && tried.part !== null && 'notes' in tried.part && tried.noteHidden === true);
    for (let i = 0; i < 11; i++) await tab.click('[data-step-key="rangeLow"][data-step-delta="-1"]');
    await tab.click('[data-sheet-harmony="below"]');
    await tab.click('[data-sheet-level="L1"]');
    const atL1 = await tab.evaluate(() => ({
        part: window.sheetDebug.harmony(),
        disabled: Array.from(document.querySelectorAll('[data-sheet-harmony]')).every(el => (/** @type {HTMLButtonElement} */ (el)).disabled),
        note: document.querySelector('#harmonyNote .sheet-notice-text')?.textContent || ''
    }));
    report.check(`L1 (chords over words) draws no part and says where it is (${atL1.note})`,
        atL1.part === null && atL1.disabled && atL1.note.includes('L2 and L3'));
    await tab.click('[data-sheet-level="L3"]');
    report.check('back at L3 the Below part is drawn again',
        (await harmonyState()).selected.join() === 'below' && await staffNotes() === withPart);
    report.check('the harmony choice is saved with the other settings',
        await tab.evaluate(() => JSON.parse(localStorage.getItem('voice-wei:sheet-settings') || '{}').data?.harmony === 'below'));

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

    //-------IMPORT FROM LYRICS OVERLAY (window.postMessage)-------
    // Ernest, 2026-12-10, option B: the overlay's page (http://127.0.0.1:8792)
    // opens sheet.html?import=lyrics-overlay; Sheet says it is ready; the
    // overlay sends the sheet; Sheet validates it like a file and answers.
    // A routed stand-in page plays the overlay (and, on 8793, an impostor).
    const OVERLAY_PAGE = `<!doctype html><title>overlay stand-in</title><script>
        window.acks = []; window.readyFrom = null; window.toSend = null;
        window.addEventListener('message', event => {
            if (event.data && event.data.type === 'voice-wei-sheet-ready') {
                window.readyFrom = event.origin;
                if (window.toSend) event.source.postMessage(window.toSend, event.origin);
            }
            if (event.data && event.data.type === 'voice-wei-sheet-opened') window.acks.push(event.data);
        });
    </script>`;
    const importCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    for (const port of [8792, 8793]) {
        await importCtx.route(`http://127.0.0.1:${port}/**`, route => route.fulfill({ status: 200, contentType: 'text/html', body: OVERLAY_PAGE }));
    }
    const exampleSheet = JSON.parse(fs.readFileSync(path.join(ROOT, 'sheet-example.json'), 'utf8'));
    const overlay = await importCtx.newPage();
    await overlay.goto('http://127.0.0.1:8792/settings');
    await overlay.evaluate(sheet => {
        window.toSend = { type: 'voice-wei-lead-sheet', protocol: 1, name: 'Morning Lantern from the overlay', sheet };
    }, exampleSheet);
    const [imported] = await Promise.all([
        importCtx.waitForEvent('page'),
        overlay.evaluate(url => { window.sheetWindow = window.open(url, 'voice-wei-sheet'); }, `${BASE_URL}/sheet.html?import=lyrics-overlay`)
    ]);
    collectErrors(imported, 'sheet (import)', report.errors);
    await imported.waitForFunction(() => Boolean(window.sheetDebug) && window.sheetDebug.shownLevel() === 'L3', null, WAIT);
    await overlay.waitForFunction(() => window.acks.length === 1, null, WAIT);
    const importState = {
        readyFrom: await overlay.evaluate(() => window.readyFrom),
        ack: await overlay.evaluate(() => window.acks[0]),
        title: await imported.evaluate(() => document.getElementById('songTitle')?.textContent),
        url: imported.url(),
        noticeHidden: await imported.evaluate(() => document.getElementById('sheetNotice')?.hidden)
    };
    report.check(`"Open in Sheet": the page tells the overlay it is ready, opens the sheet it sends, and answers ok (ready from ${importState.readyFrom}, ack ${JSON.stringify(importState.ack)})`,
        importState.readyFrom === new URL(BASE_URL).origin && importState.ack.ok === true
        && importState.title === 'Morning Lantern' && importState.noticeHidden === true);
    report.check(`after the import the address drops ?import, so a reload restores the saved sheet instead of waiting (${importState.url})`,
        !importState.url.includes('import='));

    const brokenSheet = { ...exampleSheet, melody: [{ ...exampleSheet.melody[0], midi: 200 }, ...exampleSheet.melody.slice(1)] };
    await imported.evaluate(() => {
        window.__importTelemetry = [];
        const orig = window.Telemetry && window.Telemetry.record;
        window.Telemetry = {
            ...(window.Telemetry || {}),
            record: (name, data) => {
                window.__importTelemetry.push({ name, data });
                if (orig) orig.call(window.Telemetry, name, data);
            }
        };
    });
    await overlay.evaluate(sheet => window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: 1, name: 'Broken song', sheet }, '*'), brokenSheet);
    await overlay.waitForFunction(() => window.acks.length === 2, null, WAIT);
    const refusedAck = await overlay.evaluate(() => window.acks[1]);
    const refusedState = await imported.evaluate(() => ({
        notice: document.querySelector('.sheet-notice-text')?.textContent || '',
        fixes: Array.from(document.querySelectorAll('.sheet-notice-fix')).map(button => button.textContent),
        title: document.getElementById('songTitle')?.textContent,
        telemetry: window.__importTelemetry.slice()
    }));
    report.check(`a sheet the format refuses is checked like a file: the notice and the overlay's answer name the field, and the open sheet stays (${refusedAck.error})`,
        refusedAck.ok === false && /melody\[0\]\.midi/.test(refusedAck.error) && /melody\[0\]\.midi/.test(refusedState.notice)
        && refusedState.fixes.includes('Open a file') && refusedState.title === 'Morning Lantern');
    report.check('schema refusal during import records sheet.import.error with code schema',
        refusedState.telemetry.some(entry => entry.name === 'sheet.import.error' && entry.data?.code === 'schema'));

    // Codex Audit #79: protocol mismatch with non-coercible object ({toString: null})
    // must not throw; still shows notice, records telemetry, and sends negative ack.
    await overlay.evaluate(sheet => {
        window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: { toString: null }, name: 'Bad proto', sheet }, '*');
    }, exampleSheet);
    await overlay.waitForFunction(() => window.acks.length === 3, null, WAIT);
    const protoAck = await overlay.evaluate(() => window.acks[2]);
    const protoState = await imported.evaluate(() => ({
        notice: document.querySelector('.sheet-notice-text')?.textContent || '',
        telemetry: window.__importTelemetry.slice()
    }));
    report.check(`malformed protocol ({toString: null}) is safely refused and acknowledged (${protoAck.error})`,
        protoAck.ok === false && /protocol object, expected 1/.test(protoAck.error) && /protocol object, expected 1/.test(protoState.notice)
        && protoState.telemetry.some(entry => entry.name === 'sheet.import.error' && entry.data?.code === 'protocol'));

    // Codex Audit #79: null event.source must not throw after handling an import message.
    await imported.evaluate(sheet => {
        window.dispatchEvent(new MessageEvent('message', {
            origin: 'http://127.0.0.1:8792',
            data: { type: 'voice-wei-lead-sheet', protocol: 1, name: 'Null source sheet', sheet },
            source: null
        }));
    }, exampleSheet);
    report.check('a message with null event.source opens without throwing on reply',
        await imported.evaluate(() => window.sheetDebug.shownLevel() === 'L3' && document.getElementById('songTitle')?.textContent === 'Morning Lantern'));

    // Codex Audit #79: storage quota failure during import leaves the previous
    // open sheet and display consistent, shows a notice, and sends a negative ack.
    const renamedSheet = { ...exampleSheet, song: { ...exampleSheet.song, title: 'Unsaved Quota Song' } };
    await imported.evaluate(() => {
        window.__origSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
            if (key === 'voice-wei:sheet-document') throw new DOMException('Quota exceeded', 'QuotaExceededError');
            return window.__origSetItem.call(this, key, value);
        };
    });
    await overlay.evaluate(sheet => window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: 1, name: 'Quota song', sheet }, '*'), renamedSheet);
    await overlay.waitForFunction(() => window.acks.length === 4, null, WAIT);
    await imported.evaluate(() => { Storage.prototype.setItem = window.__origSetItem; });
    const quotaAck = await overlay.evaluate(() => window.acks[3]);
    const quotaState = await imported.evaluate(() => ({
        title: document.getElementById('songTitle')?.textContent,
        notice: document.querySelector('.sheet-notice-text')?.textContent || '',
        systems: window.sheetDebug.systemCount(),
        telemetry: window.__importTelemetry.slice()
    }));
    report.check(`storage quota error keeps the previous sheet consistent and sends a negative ack (${quotaAck.error})`,
        quotaAck.ok === false && /browser storage/.test(quotaAck.error) && /browser storage/.test(quotaState.notice)
        && quotaState.title === 'Morning Lantern' && quotaState.systems > 0
        && quotaState.telemetry.some(entry => entry.name === 'sheet.import.error' && entry.data?.code === 'storage'));

    // Codex Audit #79 + #103: render failure during import must roll back
    // completely (keeping the previous sheet, display, and browser storage
    // intact), send a negative ack, and still allow L1 recovery on demand.
    const renderErrCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    await renderErrCtx.route('http://127.0.0.1:8792/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: OVERLAY_PAGE }));
    const renderOverlay = await renderErrCtx.newPage();
    await renderOverlay.goto('http://127.0.0.1:8792/settings');
    await renderOverlay.evaluate(sheet => {
        window.toSend = { type: 'voice-wei-lead-sheet', protocol: 1, name: 'Initial Good Song', sheet };
    }, exampleSheet);
    const [renderTarget] = await Promise.all([
        renderErrCtx.waitForEvent('page'),
        renderOverlay.evaluate(url => { window.sheetWindow = window.open(url, 'voice-wei-sheet-render-err'); }, `${BASE_URL}/sheet.html?import=lyrics-overlay`)
    ]);
    /** @type {string[]} */
    const renderPageErrors = [];
    renderTarget.on('pageerror', err => renderPageErrors.push(err.message));
    await renderTarget.waitForFunction(() => Boolean(window.sheetDebug), null, WAIT);
    await renderOverlay.waitForFunction(() => window.acks.length === 1, null, WAIT);
    const beforeRenderFailSystems = await renderTarget.evaluate(() => window.sheetDebug.systemCount());
    const crashCandidate = { ...exampleSheet, song: { ...exampleSheet.song, title: 'Forced Draw Crash Song' } };
    await renderTarget.evaluate(() => {
        window.__importTelemetry = [];
        const origRec = window.Telemetry && window.Telemetry.record;
        window.Telemetry = {
            ...(window.Telemetry || {}),
            record: (name, data) => {
                window.__importTelemetry.push({ name, data });
                if (origRec) origRec.call(window.Telemetry, name, data);
            }
        };
        const origFormat = window.Vex.Flow.Formatter.prototype.format;
        window.Vex.Flow.Formatter.prototype.format = function() {
            window.Vex.Flow.Formatter.prototype.format = origFormat;
            throw new Error('forced draw error');
        };
    });
    await renderOverlay.evaluate(sheet => window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: 1, name: 'Forced draw crash', sheet }, '*'), crashCandidate);
    await renderOverlay.waitForFunction(() => window.acks.length === 2, null, WAIT);
    const renderAck = await renderOverlay.evaluate(() => window.acks[1]);
    const renderFailState = await renderTarget.evaluate(() => {
        const storedRaw = localStorage.getItem('voice-wei:sheet-document');
        const stored = storedRaw ? JSON.parse(storedRaw) : null;
        return {
            title: document.getElementById('songTitle')?.textContent || '',
            systems: window.sheetDebug.systemCount(),
            domSystems: document.querySelectorAll('#sheetHost .sheet-system').length,
            // SettingsStore keeps { v, data }.
            storedTitle: stored?.data?.sheet?.song?.title || '',
            notice: document.querySelector('.sheet-notice-text')?.textContent || '',
            fixes: Array.from(document.querySelectorAll('.sheet-notice-fix')).map(button => button.textContent),
            telemetry: window.__importTelemetry.slice()
        };
    });
    report.check(`render failure rolls back storage/state/display, sends negative ack, and offers L1 recovery (${renderAck.error})`,
        renderPageErrors.length === 0 && renderAck.ok === false && /forced draw error/.test(renderAck.error)
        && /forced draw error/.test(renderFailState.notice) && renderFailState.fixes.includes('Show L1 (chords and words)')
        && renderFailState.title === 'Morning Lantern' && renderFailState.storedTitle === 'Morning Lantern'
        && renderFailState.systems === beforeRenderFailSystems && renderFailState.domSystems === beforeRenderFailSystems
        && renderFailState.telemetry.some(entry => entry.name === 'sheet.import.error' && entry.data?.code === 'render'));
    // Clicking the L1 recovery button opens the failed candidate at L1.
    await renderTarget.click('.sheet-notice-fix:has-text("Show L1")');
    await renderTarget.waitForFunction(() => document.getElementById('songTitle')?.textContent === 'Forced Draw Crash Song' && window.sheetDebug.shownLevel() === 'L1', null, WAIT);
    const recoveredL1 = await renderTarget.evaluate(() => ({
        title: document.getElementById('songTitle')?.textContent || '',
        level: window.sheetDebug.shownLevel(),
        noticeHidden: document.getElementById('sheetNotice')?.hidden
    }));
    report.check(`L1 recovery button opens the candidate sheet at L1 (${recoveredL1.title}, ${recoveredL1.level})`,
        recoveredL1.title === 'Forced Draw Crash Song' && recoveredL1.level === 'L1' && recoveredL1.noticeHidden === true);

    // Codex Audit #103: acknowledgement must survive history.replaceState failures
    // and notice/telemetry errors during protocol or internal error reporting.
    await renderTarget.evaluate(() => {
        window.__origReplaceState = history.replaceState.bind(history);
        history.replaceState = () => { throw new DOMException('history blocked', 'SecurityError'); };
    });
    await renderOverlay.evaluate(sheet => window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: 1, name: 'History blocked song', sheet }, '*'), exampleSheet);
    await renderOverlay.waitForFunction(() => window.acks.length === 3, null, WAIT);
    const historyBlockedAck = await renderOverlay.evaluate(() => window.acks[2]);
    await renderTarget.evaluate(() => {
        history.replaceState = window.__origReplaceState;
        const origRec = window.Telemetry.record;
        window.__origTelemetryRec = origRec;
        window.Telemetry.record = () => { throw new Error('telemetry boom'); };
    });
    await renderOverlay.evaluate(sheet => window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: 99, name: 'Protocol + telemetry boom', sheet }, '*'), exampleSheet);
    await renderOverlay.waitForFunction(() => window.acks.length === 4, null, WAIT);
    const protoBoomAck = await renderOverlay.evaluate(() => window.acks[3]);
    await renderTarget.evaluate(() => {
        window.Telemetry.record = window.__origTelemetryRec;
        const noticeEl = document.getElementById('sheetNotice');
        window.__origNoticeDesc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
        if (noticeEl) {
            Object.defineProperty(noticeEl, 'textContent', {
                configurable: true,
                get() { return ''; },
                set() { throw new Error('notice render boom'); }
            });
        }
    });
    await renderOverlay.evaluate(() => window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: 1, name: 'Notice boom bad sheet', sheet: { invalid: true } }, '*'));
    await renderOverlay.waitForFunction(() => window.acks.length === 5, null, WAIT);
    const noticeBoomAck = await renderOverlay.evaluate(() => window.acks[4]);
    report.check(`acknowledgement survives history.replaceState, telemetry, and notice-rendering throws (${historyBlockedAck.ok}, ${protoBoomAck.ok}, ${noticeBoomAck.ok})`,
        renderPageErrors.length === 0 && historyBlockedAck.ok === true
        && protoBoomAck.ok === false && /protocol 99/.test(protoBoomAck.error)
        && noticeBoomAck.ok === false && /notice render boom/.test(noticeBoomAck.error));
    await renderErrCtx.close();

    // Codex Audit #79: re-importing while Play is still waiting on piano samples
    // cancels the pending start cleanly (zero voices after samples arrive).
    const reimportCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    await reimportCtx.route('http://127.0.0.1:8792/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: OVERLAY_PAGE }));
    const reimportOverlay = await reimportCtx.newPage();
    await reimportOverlay.goto('http://127.0.0.1:8792/settings');
    await reimportOverlay.evaluate(sheet => {
        window.toSend = { type: 'voice-wei-lead-sheet', protocol: 1, name: 'First song', sheet };
    }, exampleSheet);
    const [reimportTarget] = await Promise.all([
        reimportCtx.waitForEvent('page'),
        reimportOverlay.evaluate(url => { window.sheetWindow = window.open(url, 'voice-wei-sheet-reimport'); }, `${BASE_URL}/sheet.html?import=lyrics-overlay`)
    ]);
    collectErrors(reimportTarget, 'sheet (reimport while starting)', report.errors);
    const releaseReimportSamples = await holdPianoSamples(reimportTarget);
    await reimportTarget.waitForFunction(() => Boolean(window.sheetDebug) && window.sheetDebug.shownLevel() === 'L3', null, WAIT);
    await reimportOverlay.waitForFunction(() => window.acks.length === 1, null, WAIT);
    await reimportTarget.evaluate(instrumentVoices);
    await reimportTarget.click('#playBtn');
    await reimportTarget.waitForFunction(() => (document.querySelector('#playBtn .button-text')?.textContent || '') === 'Starting', null, WAIT);
    const secondSong = { ...exampleSheet, song: { ...exampleSheet.song, title: 'Second Imported Song' } };
    await reimportOverlay.evaluate(sheet => window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: 1, name: 'Second song', sheet }, '*'), secondSong);
    await reimportOverlay.waitForFunction(() => window.acks.length === 2, null, WAIT);
    releaseReimportSamples();
    await reimportTarget.waitForFunction(() => window.sheetDebug.pianoLoaded(), null, WAIT);
    await reimportTarget.waitForTimeout(250);
    const afterReimport = await reimportTarget.evaluate(() => ({
        title: document.getElementById('songTitle')?.textContent,
        playing: window.sheetDebug.playing(),
        voices: window.__voiceStarts
    }));
    const reimportAck = await reimportOverlay.evaluate(() => window.acks[1]);
    report.check(`re-importing while Play is starting cancels playback and opens the new sheet (${afterReimport.title}, ${afterReimport.voices} voices)`,
        reimportAck.ok === true && afterReimport.title === 'Second Imported Song' && !afterReimport.playing && afterReimport.voices === 0);
    await reimportCtx.close();

    // Codex Audit #79: timeout fires after IMPORT_WAIT_MS and drops ?import;
    // manual recovery during waiting cancels the timer so it never overwrites the sheet.
    const timerCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    await timerCtx.route('http://127.0.0.1:8792/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: OVERLAY_PAGE }));
    await timerCtx.clock.install();
    const silentOverlay = await timerCtx.newPage();
    await silentOverlay.goto('http://127.0.0.1:8792/settings');
    const [timedOut] = await Promise.all([
        timerCtx.waitForEvent('page'),
        silentOverlay.evaluate(url => { window.open(url, 'voice-wei-sheet-timeout'); }, `${BASE_URL}/sheet.html?import=lyrics-overlay`)
    ]);
    collectErrors(timedOut, 'sheet (timeout)', report.errors);
    await timedOut.waitForFunction(() => Boolean(window.sheetDebug), null, WAIT);
    await timerCtx.clock.fastForward(8500);
    await timedOut.waitForFunction(() => document.getElementById('sheetNotice')?.hidden === false, null, WAIT);
    const timeoutState = {
        notice: await timedOut.evaluate(() => document.querySelector('.sheet-notice-text')?.textContent || ''),
        url: timedOut.url()
    };
    report.check(`import wait timeout shows a notice and clears ?import (${timeoutState.url})`,
        /No sheet arrived/.test(timeoutState.notice) && !timeoutState.url.includes('import='));

    const [recovered] = await Promise.all([
        timerCtx.waitForEvent('page'),
        silentOverlay.evaluate(url => { window.open(url, 'voice-wei-sheet-manual'); }, `${BASE_URL}/sheet.html?import=lyrics-overlay`)
    ]);
    collectErrors(recovered, 'sheet (manual recovery)', report.errors);
    await recovered.waitForFunction(() => Boolean(window.sheetDebug), null, WAIT);
    await recovered.click('#exampleBtn');
    await recovered.waitForFunction(() => window.sheetDebug.shownLevel() === 'L3', null, WAIT);
    await timerCtx.clock.fastForward(9000);
    const manualState = {
        noticeHidden: await recovered.evaluate(() => document.getElementById('sheetNotice')?.hidden),
        title: await recovered.evaluate(() => document.getElementById('songTitle')?.textContent),
        url: recovered.url()
    };
    report.check(`manual recovery during import wait cancels the timeout and clears ?import (${manualState.url})`,
        manualState.noticeHidden === true && manualState.title === 'Morning Lantern' && !manualState.url.includes('import='));
    await timerCtx.close();

    // An impostor origin that opens Sheet itself: the ready message is addressed to the
    // overlay's origin only, and a sheet it sends is refused, visibly, unanswered, and cleans up ?import.
    const impostorCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    await impostorCtx.route('http://127.0.0.1:8793/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: OVERLAY_PAGE }));
    await impostorCtx.clock.install();
    const impostor = await impostorCtx.newPage();
    await impostor.goto('http://127.0.0.1:8793/settings');
    const [target] = await Promise.all([
        impostorCtx.waitForEvent('page'),
        impostor.evaluate(url => { window.sheetWindow = window.open(url, 'voice-wei-sheet'); }, `${BASE_URL}/sheet.html?import=lyrics-overlay`)
    ]);
    collectErrors(target, 'sheet (impostor)', report.errors);
    await target.waitForFunction(() => Boolean(window.sheetDebug), null, WAIT);
    await impostor.evaluate(sheet => window.sheetWindow.postMessage({ type: 'voice-wei-lead-sheet', protocol: 1, name: 'Not from the overlay', sheet }, '*'), exampleSheet);
    await target.waitForFunction(() => (document.querySelector('.sheet-notice-text')?.textContent || '').includes('8793'), null, WAIT);
    await impostorCtx.clock.fastForward(9000);
    const impostorState = {
        shown: await target.evaluate(() => window.sheetDebug.shownLevel()),
        heardReady: await impostor.evaluate(() => window.readyFrom),
        acks: await impostor.evaluate(() => window.acks.length),
        url: target.url(),
        notice: await target.evaluate(() => document.querySelector('.sheet-notice-text')?.textContent || '')
    };
    report.check(`a sheet from any other origin is refused with a notice naming it, clears ?import, cancels the timeout, and answers nothing (shown ${impostorState.shown}, ready ${impostorState.heardReady}, acks ${impostorState.acks})`,
        impostorState.shown === null && impostorState.heardReady === null && impostorState.acks === 0
        && !impostorState.url.includes('import=') && impostorState.notice.includes('8793'));
    await impostorCtx.close();

    // Handshake also works from http://localhost:8792 (lyrics-overlay's default settings URL).
    const localhostCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    await localhostCtx.route('http://localhost:8792/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: OVERLAY_PAGE }));
    const localhostOverlay = await localhostCtx.newPage();
    await localhostOverlay.goto('http://localhost:8792/settings');
    await localhostOverlay.evaluate(sheet => {
        window.toSend = { type: 'voice-wei-lead-sheet', protocol: 1, name: 'Localhost Overlay Song', sheet };
    }, exampleSheet);
    const [localhostTab] = await Promise.all([
        localhostCtx.waitForEvent('page'),
        localhostOverlay.evaluate(url => { window.sheetWindow = window.open(url, 'voice-wei-sheet-localhost'); }, `${BASE_URL}/sheet.html?import=lyrics-overlay`)
    ]);
    collectErrors(localhostTab, 'sheet (localhost overlay)', report.errors);
    await localhostOverlay.waitForFunction(() => window.acks.length === 1, null, WAIT);
    const localhostAck = await localhostOverlay.evaluate(() => ({ readyFrom: window.readyFrom, ack: window.acks[0] }));
    const localhostShown = await localhostTab.evaluate(() => window.sheetDebug.shownLevel());
    report.check(`sheet import handshake succeeds from http://localhost:8792 (ready from ${localhostAck.readyFrom}, shown ${localhostShown})`,
        localhostAck.readyFrom === BASE_URL && localhostAck.ack.ok === true && localhostShown === 'L3');
    await localhostCtx.close();

    // Closed opener before Sheet's script runs: treated as no-opener immediately.
    const closedCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    await closedCtx.route('http://127.0.0.1:8792/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: OVERLAY_PAGE }));
    const closingOverlay = await closedCtx.newPage();
    await closingOverlay.goto('http://127.0.0.1:8792/settings');
    /** @type {() => void} */
    let releaseSheetApp = () => {};
    const holdSheetApp = new Promise(resolve => { releaseSheetApp = () => resolve(undefined); });
    await closedCtx.route(`${BASE_URL}/sheet-app.js*`, async route => {
        await holdSheetApp;
        await route.continue();
    });
    const [closedOpenerTab] = await Promise.all([
        closedCtx.waitForEvent('page'),
        closingOverlay.evaluate(url => { window.open(url, 'voice-wei-sheet-closed'); }, `${BASE_URL}/sheet.html?import=lyrics-overlay`)
    ]);
    collectErrors(closedOpenerTab, 'sheet (closed opener)', report.errors);
    await closingOverlay.close();
    releaseSheetApp();
    await closedOpenerTab.waitForFunction(() => document.getElementById('sheetNotice')?.hidden === false, null, WAIT);
    const closedNotice = await closedOpenerTab.evaluate(() => document.querySelector('.sheet-notice-text')?.textContent || '');
    report.check('when the overlay tab closes before Sheet starts, Sheet reports no-opener immediately',
        closedNotice.includes('no link back') && !closedOpenerTab.url().includes('import='));
    await closedCtx.close();

    // Codex Audit #92: compound /16 VexFlow beaming (3+3, not 4+2) and legal
    // sequences that cross compound beats draw cleanly in VexFlow.
    const makeCompoundBar = (/** @type {number} */ numerator, /** @type {number} */ denominator, /** @type {number[]} */ durations) => {
        let cursor = 0;
        const melody = durations.map((durationTicks, i) => {
            const note = { id: `c${i}`, bar: 1, tick: cursor, durationTicks, midi: 64 + (i % 4) };
            cursor += durationTicks;
            return note;
        });
        return {
            format: 'lead-sheet', version: 1, level: 'L2',
            song: { title: `${numerator}/${denominator} check`, artist: null },
            source: { kind: 'audio-file', sha256: '0'.repeat(64) },
            provenance: { generator: 'test', generatedAt: '2026-12-10T00:00:00Z' },
            pickupTicks: 0,
            bars: [{ number: 1, startSeconds: 0, endSeconds: 2 }],
            meters: [{ bar: 1, numerator, denominator }],
            keys: [{ bar: 1, root: 0, type: 'major' }],
            tempos: [{ bar: 1, quarterNotesPerMinute: 120 }],
            sections: [], chords: [], lyrics: [], melody, accompaniment: []
        };
    };
    const sixSixteenths = makeCompoundBar(6, 16, [6, 6, 6, 6, 6, 6]);
    await tab.evaluate(raw => window.sheetDebug.openRaw(raw), sixSixteenths);
    await tab.waitForFunction(() => window.sheetDebug.shownLevel() === 'L2' && document.getElementById('songTitle')?.textContent === '6/16 check', null, WAIT);
    const beamCheck = await tab.evaluate(() => {
        const beams = Array.from(document.querySelectorAll('.sheet-system svg .vf-beam'))
            .map(el => el.getBoundingClientRect().width)
            .filter(w => w > 0);
        const harmony = window.sheetDebug.harmony();
        return {
            count: beams.length,
            // Two groups on the melody staff, and two more on the harmony staff when it is drawn.
            expected: harmony && 'notes' in harmony ? 4 : 2,
            widths: beams,
            ratio: beams.length ? Math.max(...beams) / Math.min(...beams) : 0,
            noticeHidden: document.getElementById('sheetNotice')?.hidden
        };
    });
    report.check(`6/16 six sixteenths beam 3+3 rather than 4+2 on each sung staff (${beamCheck.count} beams of ${beamCheck.expected}, widths ${beamCheck.widths.map(w => Math.round(w)).join('/')})`,
        beamCheck.count === beamCheck.expected && beamCheck.ratio < 1.5 && beamCheck.noticeHidden === true);

    // Codex Audit #103: 3/8 beams all three eighths; 6/8 eighth rest + five
    // eighths beams 2+3; 6/8 four-eighth pickup beams 1+3 (last three notes).
    // These measure the melody staff's beams and noteheads alone, so the
    // harmony staff is off meanwhile.
    await tab.click('[data-sheet-harmony="off"]');
    const threeEightSheet = makeCompoundBar(3, 8, [12, 12, 12]);
    await tab.evaluate(raw => window.sheetDebug.openRaw(raw), threeEightSheet);
    await tab.waitForFunction(() => document.getElementById('songTitle')?.textContent === '3/8 check', null, WAIT);
    const threeEightBeams = await tab.evaluate(() => ({
        count: document.querySelectorAll('.sheet-system svg .vf-beam').length,
        noticeHidden: document.getElementById('sheetNotice')?.hidden
    }));
    report.check(`3/8 three eighths draw one 3-note beam rather than singletons (${threeEightBeams.count} beam)`,
        threeEightBeams.count === 1 && threeEightBeams.noticeHidden === true);

    const sixEightRestLead = {
        ...makeCompoundBar(6, 8, []),
        song: { title: '6/8 rest+5 check', artist: null },
        melody: [12, 24, 36, 48, 60].map((tick, i) => ({ id: `r${i}`, bar: 1, tick, durationTicks: 12, midi: 64 + (i % 4) }))
    };
    await tab.evaluate(raw => window.sheetDebug.openRaw(raw), sixEightRestLead);
    await tab.waitForFunction(() => document.getElementById('songTitle')?.textContent === '6/8 rest+5 check', null, WAIT);
    const restLeadBeams = await tab.evaluate(() => {
        const beams = Array.from(document.querySelectorAll('.sheet-system svg .vf-beam'))
            .map(el => el.getBoundingClientRect())
            .sort((a, b) => a.left - b.left)
            .map(rect => rect.width);
        return { count: beams.length, widths: beams, noticeHidden: document.getElementById('sheetNotice')?.hidden };
    });
    report.check(`6/8 eighth rest + five eighths beam 2+3 rather than 3+2 (${restLeadBeams.count} beams, widths ${restLeadBeams.widths.map(w => Math.round(w)).join('/')})`,
        restLeadBeams.count === 2 && restLeadBeams.widths[1] > restLeadBeams.widths[0] * 1.4 && restLeadBeams.noticeHidden === true);

    const sixEightPickup = {
        ...makeCompoundBar(6, 8, []),
        song: { title: '6/8 pickup check', artist: null },
        pickupTicks: 48,
        bars: [{ number: 0, startSeconds: 0, endSeconds: 1 }, { number: 1, startSeconds: 1, endSeconds: 3 }],
        // The pickup takes bar 1's meter; keys and tempos start on bar 0 (lead-sheet-schema.md).
        meters: [{ bar: 1, numerator: 6, denominator: 8 }],
        keys: [{ bar: 0, root: 0, type: 'major' }],
        tempos: [{ bar: 0, quarterNotesPerMinute: 120 }],
        melody: [0, 12, 24, 36].map((tick, i) => ({ id: `p${i}`, bar: 0, tick, durationTicks: 12, midi: 64 + i }))
    };
    await tab.evaluate(raw => window.sheetDebug.openRaw(raw), sixEightPickup);
    await tab.waitForFunction(() => document.getElementById('songTitle')?.textContent === '6/8 pickup check', null, WAIT);
    const pickupBeam = await tab.evaluate(() => {
        const beams = Array.from(document.querySelectorAll('.sheet-system svg .vf-beam')).map(el => el.getBoundingClientRect());
        const noteHeads = Array.from(document.querySelectorAll('.sheet-system svg .vf-notehead'))
            .map(el => el.getBoundingClientRect().left)
            .sort((a, b) => a - b);
        return {
            count: beams.length,
            beamLeft: beams[0]?.left ?? 0,
            firstNoteLeft: noteHeads[0] ?? 0,
            secondNoteLeft: noteHeads[1] ?? 0,
            noticeHidden: document.getElementById('sheetNotice')?.hidden
        };
    });
    report.check(`6/8 four-eighth pickup beams 1+3 (beam starts at 2nd note, not 1st: ${Math.round(pickupBeam.beamLeft)} vs ${Math.round(pickupBeam.firstNoteLeft)}/${Math.round(pickupBeam.secondNoteLeft)})`,
        pickupBeam.count === 1 && pickupBeam.beamLeft > pickupBeam.firstNoteLeft + 5
        && Math.abs(pickupBeam.beamLeft - pickupBeam.secondNoteLeft) < 20 && pickupBeam.noticeHidden === true);
    await tab.click('[data-sheet-harmony="below"]');

    for (const [label, sheet] of [
        ['6/16 (8,8,8,12)', makeCompoundBar(6, 16, [8, 8, 8, 12])],
        ['6/8 (16,18,6,16,16)', makeCompoundBar(6, 8, [16, 18, 6, 16, 16])]
    ]) {
        await tab.evaluate(raw => window.sheetDebug.openRaw(raw), sheet);
        const drawn = await tab.evaluate(() => ({
            level: window.sheetDebug.shownLevel(),
            notes: document.querySelectorAll('.sheet-system svg .vf-stavenote').length,
            noticeHidden: document.getElementById('sheetNotice')?.hidden
        }));
        report.check(`${label} opens and draws at L2 in VexFlow with no notice (${drawn.notes} notes)`,
            drawn.level === 'L2' && drawn.notes >= 4 && drawn.noticeHidden === true);
    }
    await tab.click('#exampleBtn');
    await tab.waitForFunction(() => window.sheetDebug.shownLevel() === 'L3', null, WAIT);

    const orphan = await importCtx.newPage();
    collectErrors(orphan, 'sheet (no opener)', report.errors);
    await orphan.goto(`${BASE_URL}/sheet.html?import=lyrics-overlay`, { waitUntil: 'domcontentloaded' });
    await orphan.waitForFunction(() => document.getElementById('sheetNotice')?.hidden === false, null, WAIT);
    const orphanNotice = await orphan.evaluate(() => ({
        text: document.querySelector('.sheet-notice-text')?.textContent || '',
        fixes: Array.from(document.querySelectorAll('.sheet-notice-fix')).map(button => button.textContent)
    }));
    report.check('opened for an import with no link back to the overlay, the page says so at once and offers the file route',
        orphanNotice.text.includes('no link back') && orphanNotice.fixes.includes('Open a file'));
    await importCtx.close();

    //-------FOLLOWING THE RECORDING (decision 6)-------
    let youtubeRequests = 0;
    await tab.route('https://www.youtube.com/iframe_api', route => {
        youtubeRequests++;
        return route.fulfill({ contentType: 'text/javascript', body: FAKE_YOUTUBE_API });
    });
    report.check('a sheet with no recording (the example) offers no recording to play',
        await tab.evaluate(() => document.getElementById('sourceRow')?.hidden === true && window.sheetDebug.recordingVideo() === null));
    await tab.evaluate(raw => window.sheetDebug.openRaw(raw), recordedSheet());
    await tab.waitForFunction(() => document.getElementById('songTitle')?.textContent === 'Recorded check', null, WAIT);
    const offered = await tab.evaluate(() => ({
        row: document.getElementById('sourceRow')?.hidden === false,
        selected: document.querySelector('[data-sheet-source].selected')?.getAttribute('data-sheet-source'),
        box: document.getElementById('recordingBox')?.hidden,
        video: window.sheetDebug.recordingVideo()
    }));
    report.check(`a sheet made from a YouTube video offers it, the piano still chosen, nothing loaded from YouTube (${youtubeRequests} requests)`,
        offered.row && offered.selected === 'piano' && offered.box === true && offered.video === 'abcdefghijk' && youtubeRequests === 0);
    await tab.click('[data-step-key="keyShift"][data-step-delta="1"]');
    const pianoKey = await tab.evaluate(() => window.sheetDebug.keyRoot());
    await tab.click('[data-sheet-source="recording"]');
    await tab.waitForFunction(() => (window.__yt?.calls || []).some(call => call[0] === 'seekTo'), null, WAIT);
    const locked = await tab.evaluate(() => {
        const disabled = (/** @type {string} */ selector) => (/** @type {HTMLButtonElement | HTMLInputElement} */ (document.querySelector(selector))).disabled;
        return {
            calls: window.__yt.calls,
            box: document.getElementById('recordingBox')?.hidden,
            keyRoot: window.sheetDebug.keyRoot(),
            saved: window.sheetDebug.transposition(),
            keyValue: document.getElementById('keyShiftValue')?.textContent,
            locked: ['[data-step-key="keyShift"][data-step-delta="1"]', '[data-step-key="keyShift"][data-step-delta="-1"]',
                '[data-step-key="speedPct"][data-step-delta="1"]', '[data-step-key="speedPct"][data-step-delta="-1"]',
                '#playMelodyToggle', '#playHarmonyToggle', '#playPianoToggle', '#countInToggle', '#fitRangeBtn'].filter(selector => !disabled(selector)),
            note: document.querySelector('#sourceNote .sheet-notice-text')?.textContent || '',
            undashed: ['playMelodyToggle', 'playHarmonyToggle', 'playPianoToggle', 'countInToggle']
                .filter(id => getComputedStyle(/** @type {HTMLElement} */ (document.getElementById(id)?.closest('.display-toggle'))).borderStyle !== 'dashed')
        };
    });
    report.check(`choosing the recording loads the player for its video at -6 dB and cues the first bar (${JSON.stringify(locked.calls)})`,
        locked.box === false && JSON.stringify(locked.calls[0]) === '["new","abcdefghijk"]'
        && locked.calls.some(call => call[0] === 'setVolume' && call[1] === 50)
        && locked.calls.some(call => call[0] === 'seekTo' && call[1] === 1));
    report.check(`the recording locks the key: the sheet shows the written key (root ${locked.keyRoot}, was ${pianoKey}), the saved shift stays`,
        pianoKey === 1 && locked.keyRoot === 0 && locked.keyValue === '0' && locked.saved?.keySemitones === 1);
    report.check(`key, speed, the piano's switches and fit-to-range are off while the recording plays (still on: ${locked.locked.join(', ') || 'none'})`,
        locked.locked.length === 0 && locked.note.includes('score follows'));
    report.check(`the switches that are off show it: a dashed outline (not dashed: ${locked.undashed.join(', ') || 'none'})`, locked.undashed.length === 0);
    const tracePlayFrom = await tab.evaluate(() => window.__trace.length);
    await tab.click('#playBtn');
    await tab.waitForFunction(() => window.sheetDebug.playing() && window.sheetDebug.positionTick() > 110, null, WAIT);
    const following = await tab.evaluate(from => ({
        seconds: window.__yt.player.getCurrentTime(),
        tick: window.sheetDebug.positionTick(),
        label: document.querySelector('#playBtn .button-text')?.textContent,
        cursor: Array.from(document.querySelectorAll('.sheet-cursor')).some(el => !(/** @type {HTMLElement} */ (el)).hidden),
        voices: window.__trace.slice(from).filter(entry => entry.type === 'voice-start').length
    }), tracePlayFrom);
    // Bars are two seconds (96 ticks) from 1 s, so the tick is (seconds - 1) * 48.
    const expectedTick = (following.seconds - 1) * 48;
    report.check(`the cursor goes where the recording is (${following.seconds.toFixed(2)} s: tick ${following.tick.toFixed(1)}, expected ${expectedTick.toFixed(1)})`,
        Math.abs(following.tick - expectedTick) <= 12 && following.cursor && following.label === 'Pause');
    report.check(`Sheet's piano stays silent while the recording plays (${following.voices} voices)`, following.voices === 0);
    const lastSystem = tab.locator('.sheet-system').last();
    const box = await lastSystem.boundingBox();
    if (!box) throw new Error('no sheet system to click');
    await tab.mouse.click(box.x + box.width - 20, box.y + 30);
    const sought = await tab.evaluate(() => {
        const seeks = window.__yt.calls.filter(call => call[0] === 'seekTo');
        return { seconds: Number(seeks[seeks.length - 1][1]), tick: window.sheetDebug.positionTick() };
    });
    report.check(`a click on the score moves the recording to that bar's seconds (tick ${sought.tick} -> ${sought.seconds} s)`,
        sought.tick >= 192 && Math.abs(sought.seconds - (1 + sought.tick / 48)) < 0.01);
    await tab.evaluate(() => window.__yt.player.pauseVideo());
    await tab.waitForFunction(() => !window.sheetDebug.playing(), null, WAIT);
    report.check('pausing from the video\'s own controls pauses the sheet',
        await tab.evaluate(() => document.querySelector('#playBtn .button-text')?.textContent === 'Play'));
    await tab.evaluate(() => window.__yt.player.playVideo());
    await tab.waitForFunction(() => window.sheetDebug.playing(), null, WAIT);
    report.check('playing from the video\'s own controls plays the sheet', true);
    await tab.click('#stopBtn');
    const stoppedRecording = await tab.evaluate(() => {
        const seeks = window.__yt.calls.filter(call => call[0] === 'seekTo');
        return { playing: window.sheetDebug.playing(), tick: window.sheetDebug.positionTick(), seek: seeks[seeks.length - 1][1], state: window.__yt.player.state };
    });
    report.check(`Stop pauses the recording and puts it back at the first bar (${JSON.stringify(stoppedRecording)})`,
        !stoppedRecording.playing && stoppedRecording.tick === 0 && stoppedRecording.seek === 1 && stoppedRecording.state === 2);
    await tab.evaluate(() => window.__yt.player.opts.events.onError({ data: 150 }));
    await tab.waitForFunction(() => document.getElementById('sheetNotice')?.hidden === false, null, WAIT);
    const refused = await tab.evaluate(() => ({
        text: document.querySelector('#sheetNotice .sheet-notice-text')?.textContent || '',
        fixes: Array.from(document.querySelectorAll('#sheetNotice .sheet-notice-fix')).map(button => button.textContent)
    }));
    report.check(`a video that may not play elsewhere says so, with fixes (${refused.fixes.join(', ')})`,
        refused.text.includes('does not allow it to play on other sites')
        && refused.fixes.includes('Play the piano instead') && refused.fixes.includes('Open it on YouTube'));
    await tab.evaluate(installGrayTextScan);
    const recordingGray = await tab.evaluate(() => window.__scanGrayText());
    report.check(`no gray text with the recording, its note and a notice showing (${recordingGray.length})`, recordingGray.length === 0);
    recordingGray.slice(0, 5).forEach(item => report.errors.push(`gray text (recording): ${JSON.stringify(item)}`));
    await tab.click('#sheetNotice .sheet-notice-fix:has-text("Play the piano instead")');
    const backToPiano = await tab.evaluate(() => ({
        source: window.sheetDebug.source(),
        keyRoot: window.sheetDebug.keyRoot(),
        box: document.getElementById('recordingBox')?.hidden,
        notice: document.getElementById('sheetNotice')?.hidden,
        keyUp: (/** @type {HTMLButtonElement} */ (document.querySelector('[data-step-key="keyShift"][data-step-delta="1"]'))).disabled
    }));
    report.check(`the fix returns to the piano in the saved key (root ${backToPiano.keyRoot}) with the key unlocked`,
        backToPiano.source === 'piano' && backToPiano.keyRoot === pianoKey && backToPiano.box === true
        && backToPiano.notice === true && backToPiano.keyUp === false);
    await tab.unroute('https://www.youtube.com/iframe_api');

    // The player API cannot load (offline, or blocked): a notice with a retry that works.
    const blockedCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    let youtubeReachable = false;
    await blockedCtx.route('https://www.youtube.com/iframe_api', route => (youtubeReachable
        ? route.fulfill({ contentType: 'text/javascript', body: FAKE_YOUTUBE_API })
        : route.abort('internetdisconnected')));
    const blocked = await blockedCtx.newPage();
    await blocked.goto(`${BASE_URL}/sheet.html`, { waitUntil: 'domcontentloaded' });
    await blocked.waitForFunction(() => Boolean(window.sheetDebug), null, WAIT);
    await blocked.evaluate(raw => window.sheetDebug.openRaw(raw), recordedSheet());
    await blocked.waitForFunction(() => document.getElementById('songTitle')?.textContent === 'Recorded check', null, WAIT);
    await blocked.click('[data-sheet-source="recording"]');
    await blocked.waitForFunction(() => document.getElementById('sheetNotice')?.hidden === false, null, WAIT);
    const unloaded = await blocked.evaluate(() => ({
        text: document.querySelector('#sheetNotice .sheet-notice-text')?.textContent || '',
        fixes: Array.from(document.querySelectorAll('#sheetNotice .sheet-notice-fix')).map(button => button.textContent)
    }));
    report.check(`when the YouTube player cannot load, the notice says so with fixes (${unloaded.fixes.join(', ')})`,
        unloaded.text.includes('did not load') && unloaded.fixes.includes('Try again') && unloaded.fixes.includes('Play the piano instead'));
    youtubeReachable = true;
    await blocked.click('#sheetNotice .sheet-notice-fix:has-text("Try again")');
    await blocked.waitForFunction(() => (window.__yt?.calls || []).some(call => call[0] === 'seekTo'), null, WAIT);
    report.check('Try again loads the player once YouTube is reachable, and clears the notice',
        await blocked.evaluate(() => document.getElementById('sheetNotice')?.hidden === true && window.sheetDebug.source() === 'recording'));
    await blockedCtx.close();

    await tab.click('#exampleBtn');
    await tab.waitForFunction(() => window.sheetDebug.shownLevel() === 'L3' && document.getElementById('sourceRow')?.hidden === true, null, WAIT);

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
