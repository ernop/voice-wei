// @ts-check
// Musical invariants across the six practice surfaces, with deterministic
// synthesis/clock seams so tests check notes and contracts, not speakers.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { BASE_URL, launchWithMic, collectErrors, createReporter } = require('./helpers');
const report = createReporter('practice music');
const context = vm.createContext({ window: {}, console });
for (const file of ['music-constants.js', 'scales-patterns.js', 'pattern-practice-core.js', 'pitch-score.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
}
const evaluate = code => vm.runInContext(code, context, { timeout: 30000 });

report.check('frequency/MIDI/cents round trips preserve octaves and fractional pitches', evaluate(`
    Array.from({length: 128}, (_, midi) => midi + 0.37).every(midi =>
        Math.abs(freqToMidi(midiToFreq(midi)) - midi) < 1e-10)
    && midiToFreq(69) === 440 && Math.abs(getCentsDeviation(midiToFreq(60.25)) - 25) < 1e-9
`));
report.check('just major plays pure frequency ratios rather than rounded cents', evaluate(`
    SCALE_PATTERNS.just_major.every((step, i) =>
        Math.abs(midiToFreq(60 + step) / midiToFreq(60) - [1,9/8,5/4,4/3,3/2,5/3,15/8,2][i]) < 1e-12)
`));
report.check('microtonal degree lookup survives transposition; movement walks preserve scale membership', evaluate(`
    ['slendro', 'just_major', 'rast', 'bayati', 'sikah', 'quarter_tone'].every(scale =>
        Array.from({length:12}, (_, key) => key + 48).every(root => {
            const refs = scaleIntervalsInRange(scale, 0, 24).map(n => root + n);
            return refs.every(midi => {
                if (!scaleDegreeForInterval(scale, midi - root)) return false;
                return [-1,1].every(direction => {
                    const walk = ScalesPatterns.scaleNotesFrom(midi, refs, 30, direction);
                    return walk.length === 30 && walk.every((note,i) =>
                        direction * (note - (i ? walk[i-1] : midi)) > 0
                        && scaleDegreeForInterval(scale, note-root) !== null);
                });
            });
        }))
`));
report.check('shifting exercises stop before an incomplete contour, never dropping high notes', evaluate(`
    ScalesPatterns.buildExerciseNotes(60, 'major', [0,7,0], 15).length === 0
    && ScalesPatterns.buildExerciseNotes(60, 'major', [0,7,0], 14).join(',') === '84,96,84'
`));
report.check('jazz melodic minor stays raised in both directions; modal triads follow the selected scale', evaluate(`
    ScalesPatterns.buildScalePlaybackPlan({rootMidi:60, scaleType:'melodic_minor', direction:'descending',
        movementStyle:'normal', sectionLength:'1o', ladder:'off', ladderSize:3, seamlessLoop:false}).notes.join(',') === '72,71,69,67,65,63,62,60'
    && ScalesPatterns.getDiatonicInterval(60,60,'fifth','locrian') === 66
`));
report.check('Sing targets keep ladder rests and one vocal section note per chord', evaluate(`
    (() => {
        const targets = ScalesPatterns.buildSingTimeline({ groups: [
            {notes:[60,62,64], sectionIndex:0, isChord:false},
            {notes:[62,64,65], sectionIndex:0, isChord:false}], noteLengthMs:300, gapMs:0, groupGapMs:500});
        const chord = ScalesPatterns.buildSingTimeline({groups:[{notes:[60,64,67],sectionIndex:0,isChord:true},
            {notes:[62,65,69],sectionIndex:0,isChord:true}], noteLengthMs:300,gapMs:0,groupGapMs:0});
        return targets[3].startMs === 1400 && targets[5].endMs === 2300
            && chord.length === 2 && chord[1].startMs === 300;
    })()
`));
report.check('interval spelling uses both letter distance and semitones, including octave crossings', evaluate(`
    spellIntervalNotes({rootMidi:60,interval:'m3',direction:'ascending'}).target === 'Eb4'
    && spellIntervalNotes({rootMidi:60,interval:'M3',direction:'descending'}).target === 'Ab3'
    && spellIntervalNotes({rootMidi:66,interval:'P4',direction:'ascending'}).target === 'B4'
    && spellIntervalNotes({rootMidi:61,interval:'M7',direction:'ascending'}).target === 'B#4'
`));
report.check('random phrase starts and all fixed-shape lessons respect negative, high, and narrow ranges', evaluate(`
    (() => {
        const options = {scaleType:'major', startAtOne:false,returnToInitial:false,returnToRoot:false,
            minLength:12,maxLength:12, accidentalRate:0};
        for (const [rangeLow,rangeHigh] of [[-7,-6],[-7,-2],[9,13],[3,4],[0,7]]) {
            for (const phraseAlgo of ['random','stepwise','leapy','arch','motif','alto_gaps','balanced']) {
                for (let i=0;i<20;i++) {
                    const notes = PatternPracticeCore.generatePhraseOffsets({...options,rangeLow,rangeHigh,phraseAlgo});
                    if (notes.length !== 12 || notes.some(n=>n<rangeLow || n>rangeHigh)) return false;
                }
            }
            for (const phraseLesson of ['sight_cadence','genre_classical','genre_blackbird_folk','genre_hello_pop','genre_simon_folk','genre_scarborough_modal']) {
                const opts = {...options,rangeLow,rangeHigh,phraseStyle:phraseLesson.startsWith('sight')?'sight':'genre',phraseLesson};
                for (let i=0;i<20;i++) {
                    const notes = PatternPracticeCore.generatePhraseOffsets(opts);
                    if (notes.length !== 12 || notes.some((n,i)=>n<rangeLow || n>rangeHigh || (i && n===notes[i-1]))) return false;
                    const anchored = PatternPracticeCore.generatePhraseOffsets({...opts,startAtOne:true,returnToInitial:true});
                    if (anchored[0] !== 0 || anchored.at(-1) !== 0) return false;
                }
            }
        }
        return true;
    })()
`));
report.check('grading rejects opposite wrong notes whose median lands exactly on the target', evaluate(`
    PitchScore.scoreWindow([59,61,59,61,59,61].map(midi=>({midi})),60).verdict === 'missed'
    && PitchScore.scoreWindow([60.1,60.2,60.1,60.2].map(midi=>({midi})),60).verdict === 'good'
    && PitchScore.scoreWindow([72,72,72,72].map(midi=>({midi})),60).verdict === 'missed'
`));

(async () => {
    const browser = await launchWithMic();
    try {
        const tab = await browser.newPage();
        collectErrors(tab, 'practice-music', report.errors);
        tab.setDefaultTimeout(5000);
        await tab.goto(`${BASE_URL}/intervals.html?mode=ear`);
        await tab.waitForFunction(() => window.intervalsDebug?.ear?.piano);
        const ear = await tab.evaluate(async () => {
            const e = window.intervalsDebug.ear;
            let rangeValid = true;
            for (const mode of ['identify','sing','both']) {
                e.mode = mode;
                for (const root of [36,48,60,72]) {
                    e.rootRangeMid = root;
                    for (const interval of INTERVAL_ORDER) {
                        e.currentInterval = interval;
                        for (const direction of ['ascending','descending','harmonic']) {
                            e.currentDirection = direction;
                            const bounds = e.questionRange();
                            for (let i=0;i<8;i++) {
                                const first = e.selectRootMidi();
                                const last = first + (direction === 'descending' ? -1 : 1)*INTERVAL_SEMITONES[interval];
                                rangeValid &&= first>=bounds.low && first<=bounds.high && last>=bounds.low && last<=bounds.high;
                                if (mode !== 'identify') rangeValid &&= Math.min(first,last)>=PitchDetectCore.VOICE_MIN_MIDI && Math.max(first,last)<=PitchDetectCore.VOICE_MAX_MIDI;
                            }
                        }
                    }
                }
            }
            let holdsValid = true;
            for (const fps of [30,60,120]) {
                e.updateSingHold(false,0);
                for (let i=0;i<fps;i++) holdsValid &&= !e.updateSingHold(true, i*1000/fps);
                holdsValid &&= e.updateSingHold(true,1000) === false;
                for (let i=1;i<=fps/2;i++) e.updateSingHold(true,1000+i*1000/fps);
                holdsValid &&= e.singHeldMs >= 1499.99;
                e.updateSingHold(false,1600);
                holdsValid &&= !e.updateSingHold(true,1700);
            }
            e.updateSingHold(false,0); e.updateSingHold(true,0);
            holdsValid &&= !e.updateSingHold(true,2000);
            const played = [];
            e.piano.playMidi = midi => played.push(midi);
            e.piano.playMidiChord = midis => played.push(...midis);
            e.piano.whenSilent = async () => {};
            e.startPitchDetection = async () => {};
            e.mode = 'sing'; e.selectInterval = ()=>'M3'; e.getDirection = ()=>'ascending'; e.selectRootMidi = ()=>60;
            await e.playNextInterval();
            const singOnlyReference = played.join(',') === '60';
            e.cancelQuestion();
            played.length = 0;
            e.mode = 'identify'; e.getDirection = ()=>'descending';
            let release;
            const realSleep = PianoCore.sleep;
            PianoCore.sleep = () => new Promise(resolve => { release=resolve; });
            const old = e.playNextInterval();
            while (!release) await new Promise(resolve=>setTimeout(resolve,0));
            e.cancelQuestion(); release(); await old;
            const cancelled = played.join(',') === '60';
            const releases=[];
            PianoCore.sleep = () => new Promise(resolve=>releases.push(resolve));
            played.length=0;
            const question=e.playNextInterval();
            while(releases.length<1) await new Promise(resolve=>setTimeout(resolve,0));
            const replay=e.repeatCurrentInterval();
            while(releases.length<2) await new Promise(resolve=>setTimeout(resolve,0));
            releases[0](); await question;
            releases[1](); await replay;
            const repeatReady=e.awaitingAnswer && played.join(',')==='60,60,56';
            PianoCore.sleep = async () => {};
            played.length=0;
            await e.playNextInterval();
            const hidden = document.getElementById('intervalNotes').textContent === '';
            e.setMode('sing');
            const stableMode=e.questionMode==='identify';
            e.submitAnswer('M3');
            const spelling = document.getElementById('intervalNotes').textContent;
            e.cancelQuestion(); PianoCore.sleep = realSleep;
            return {rangeValid,holdsValid,singOnlyReference,cancelled,repeatReady,stableMode,hidden,spelling};
        });
        report.check('Ears both endpoints fit every range, direction, interval and the singing detector band', ear.rangeValid);
        report.check('Ears holds last 1.5 seconds at 30/60/120 Hz and reset on silence or frame stalls', ear.holdsValid);
        report.check('Ears Sing plays only the reference; cancellation prevents the stale second note', ear.singOnlyReference && ear.cancelled);
        report.check('Ears replay during the initial cue preserves the question, and mode changes apply next round',ear.repeatReady && ear.stableMode);
        report.check('Ears hides pitch clues until answered and reveals descending C4 → Ab3', ear.hidden && ear.spelling === 'C4 → Ab3');
        await tab.goto(`${BASE_URL}/intervals.html`);
        await tab.waitForFunction(() => window.intervalsDebug?.generate);
        const intervals = await tab.evaluate(() => {
            const a = window.intervalsDebug.generate();
            document.querySelector('[data-type="B"]').click();
            let coherent = true;
            for (let i=0;i<100;i++) {
                const b=window.intervalsDebug.generate();
                coherent &&= b.notes.every(note => Math.abs(PatternPracticeCore.scaleOffsetToMidi(b.key.rootMidi,b.key.scaleType,note.offset)-note.midi)<1e-6);
            }
            return {root:a.notes[0].midi, selected:a.key.rootMidi, coherent};
        });
        report.check('Intervals uses the selected octave and cluster degrees retain their key-relative meaning', intervals.root === intervals.selected && intervals.coherent);
        await tab.goto(`${BASE_URL}/scales.html`);
        await tab.waitForFunction(() => window.scalesController?.audio?.piano);
        const scales = await tab.evaluate(async () => {
            const c=window.scalesController;
            c.stopPlayback();
            c.settings.repeatCount=1; c.settings.risingSemitones=0; c.settings.shiftingSteps=0;
            c.settings.noteLengthMs=300; c.settings.gapMs=-0.5;
            let scheduled=0, sounded=0;
            const waits=[];
            c.audio.showWhenAudible=(_id,update)=>{scheduled++;update();};
            c.audio.audibleDelayMs=()=>250;
            c.audio.sleep=async ms=>{waits.push(ms);};
            c.showSounding=midis=>{if(midis.length)sounded++;};
            c.audio.piano.playMidi=()=>{};c.audio.piano.playMidiChord=()=>{};
            const results=[];
            for (const [movementStyle,exercise] of [['third_up','none'],['chords','none'],['normal','octave_jump'],['normal','none']]) {
                c.settings.movementStyle=movementStyle;c.settings.exercise=exercise;
                scheduled=0;sounded=0;waits.length=0;
                await c.playScale();
                results.push(scheduled>0 && scheduled===sounded && waits.at(-1)===400);
            }
            let killed=0;
            c.audio.piano.stopAll=()=>{killed++;};
            c.singPanel.cancelGuide();
            return {timing:results.every(Boolean),cancelled:killed===1};
        });
        report.check('Scales movements, chords, exercises and plain walks align highlights to audio and keep the final overlapped note',scales.timing);
        report.check('shared Sing guide cancellation releases actual voices through its required audio contract',scales.cancelled);
        await tab.goto(`${BASE_URL}/trace.html`);
        await tab.waitForFunction(() => window.traceDebug?.pianoReady());
        const trace = await tab.evaluate(async () => {
            const sources=[];
            const start=Tone.ToneBufferSource.prototype.start;
            Tone.ToneBufferSource.prototype.start=function(...args){sources.push(args);return start.apply(this,args);};
            document.getElementById('playGuidesToggle').click();
            const input=/** @type {HTMLInputElement} */(document.getElementById('patternInput'));
            input.value='1 3 5';input.dispatchEvent(new Event('input'));
            document.getElementById('resetBtn').click();
            const deadline=performance.now()+2000;
            while (!sources.length) {
                if (performance.now()>deadline) throw new Error('Guide did not start');
                await new Promise(resolve=>setTimeout(resolve,0));
            }
            document.querySelector('[data-scale="minor"]').click();
            const silentBy=PianoCore.soundEndsAtMs()-performance.now();
            Tone.ToneBufferSource.prototype.start=start;
            return silentBy;
        });
        report.check('Trace key/scale reset kills the guide voice immediately', trace <= 25);
        await tab.route('**/pitch-meter.js*', route => route.fulfill({
            contentType: 'application/javascript',
            body: `
                window.__musicWaits = [];
                window.__musicNotes = [];
                PianoCore.sleep = ms => new Promise(resolve => window.__musicWaits.push({ms, resolve}));
                const makeTestPiano = PianoCore.createPiano;
                PianoCore.createPiano = async () => {
                    const piano = await makeTestPiano();
                    window.__musicPiano = piano;
                    const play = piano.playMidi;
                    piano.playMidi = (midi, duration) => { window.__musicNotes.push({midi,duration}); play(midi,duration); };
                    return piano;
                };
                const makeTestSession = PitchDetectCore.createTraceSession;
                PitchDetectCore.createTraceSession = options => {
                    const session = makeTestSession(options);
                    session.start = async () => true;
                    return session;
                };
            ` + fs.readFileSync(path.join(__dirname, '..', 'pitch-meter.js'), 'utf8')
        }));
        await tab.goto(`${BASE_URL}/pitch-meter.html`);
        await tab.waitForFunction(() => window.pitchDebug?.pianoReady());
        await tab.click('#exerciseBtn');
        await tab.waitForFunction(() => window.__musicWaits.length === 1);
        const quiet = await tab.evaluate(() => window.__musicPiano.activeVoices().length === 0);
        report.check('Pitch response window opens after reference, lookahead and release have finished', quiet);
        for (let i=0;i<8;i++) {
            await tab.waitForFunction(() => window.__musicWaits.length === 1);
            await tab.evaluate(index => {
                // One successful note followed by seven misses must score 1/8.
                if (index === 0) for (let k=0;k<8;k++) window.pitchDebug.recordSample(60,100+k*20);
                window.__musicWaits.shift().resolve();
            }, i);
            await tab.waitForFunction(() => window.__musicWaits.length === 1);
            await tab.evaluate(() => window.__musicWaits.shift().resolve());
        }
        await tab.waitForFunction(() => !window.pitchDebug.exerciseRunning());
        const response = await tab.evaluate(() => ({
            accuracy: document.getElementById('overallAccuracy').textContent,
            hits: document.getElementById('notesHit').textContent
        }));
        report.check('Pitch call-response average includes all missed notes (1/8 = 13%)', response.accuracy === '13%' && response.hits === '1/8');
        await tab.click('[data-mode="play-along"]');
        await tab.click('#exerciseBtn');
        await tab.waitForFunction(() => window.__musicWaits.length === 1);
        await tab.evaluate(() => { window.__musicNotes.length=0; window.__musicWaits.shift().resolve(); });
        for (let i=0;i<8;i++) {
            await tab.waitForFunction(() => window.__musicWaits.length === 1);
            await tab.evaluate(index => {
                // Sing the scale backwards against ascending prompts.
                const midi=[72,71,69,67,65,64,62,60][index];
                for (let k=0;k<8;k++) window.pitchDebug.recordSample(midi,100+index*1000+k*20);
                window.__musicWaits.shift().resolve();
            },i);
        }
        await tab.waitForFunction(() => !window.pitchDebug.exerciseRunning());
        const along = await tab.evaluate(() => ({
            notes: window.__musicNotes,
            hits: document.getElementById('notesHit').textContent
        }));
        report.check('Pitch play-along sustains the selected span and rejects notes sung in the wrong turn',
            along.notes.length === 8 && along.notes.every(note => note.duration === 2) && along.hits === '0/8');
        const sine = await tab.evaluate(() => {
            const synth = PianoCore.createSineSynth();
            const frequencies=[];
            synth.synth.triggerAttackRelease = frequency => { frequencies.push(frequency); return synth.synth; };
            synth.synth.triggerAttack = frequency => { frequencies.push(frequency); return synth.synth; };
            synth.playMidi(60.5,0.3); synth.startMidi(60.5); synth.stopAll();
            return frequencies.every(freq=>Math.abs(freq-midiToFreq(60.5))<1e-9);
        });
        report.check('shared sine synthesis preserves fractional MIDI without invalid pitch strings', sine);
        await tab.close();
    } finally {
        await browser.close();
    }
    report.finish();
})().catch(error => { console.error(error, report.errors); process.exitCode=1; });
