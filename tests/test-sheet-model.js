// @ts-check
// sheet-model.js in Node (docs/architecture.md, "The lead-sheet
// document"): the bar timeline, written-value splitting, notation that
// fills every bar exactly, transposition and range fitting, the tempo
// map, piano playback events, the L1 chords-over-words lines and system
// packing. Runs on the served example and the small test fixture.

const fs = require('fs');
const path = require('path');
const { createReporter } = require('./helpers');

const ROOT = path.join(__dirname, '..');

/** Loads an ES module from the root by its bytes (package.json stays CommonJS). @param {string} file @param {Record<string, string>} rewrite */
async function importModule(file, rewrite) {
    let source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const [from, to] of Object.entries(rewrite)) source = source.split(from).join(to);
    return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

(async () => {
    const report = createReporter('sheet model');
    const leadSheetUrl = `data:text/javascript;base64,${fs.readFileSync(path.join(ROOT, 'lead-sheet.js')).toString('base64')}`;
    const LeadSheet = await import(leadSheetUrl);
    const harmonySource = fs.readFileSync(path.join(ROOT, 'harmony.js'), 'utf8').split("'./lead-sheet.js'").join(`'${leadSheetUrl}'`);
    const harmonyUrl = `data:text/javascript;base64,${Buffer.from(harmonySource).toString('base64')}`;
    const M = await importModule('sheet-model.js', { "'./lead-sheet.js'": `'${leadSheetUrl}'`, "'./harmony.js'": `'${harmonyUrl}'` });
    const example = LeadSheet.validateLeadSheet(JSON.parse(fs.readFileSync(path.join(ROOT, 'sheet-example.json'), 'utf8')));
    const fixture = LeadSheet.validateLeadSheet(JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'lead-sheet', 'lantern-road-l3.json'), 'utf8')));

    //-------TIMELINE-------
    const fixtureTimeline = M.barTimeline(fixture);
    report.check('a pickup bar is as long as pickupTicks and the rest follow it',
        fixtureTimeline[0].number === 0 && fixtureTimeline[0].ticks === 24 && fixtureTimeline[1].startTick === 24
        && fixtureTimeline[1].ticks === 96);
    report.check('barAtTick finds the bar holding a tick', M.barAtTick(fixtureTimeline, 24).number === 1
        && M.barAtTick(fixtureTimeline, 23).number === 0 && M.barAtTick(fixtureTimeline, 1000).number === 4);

    //-------WRITTEN VALUES-------
    const written = (/** @type {number} */ ticks) => M.splitTicks(ticks).map(value =>
        `${value.duration}${'.'.repeat(value.dots)}${value.tuplet ? 't' : ''}`).join(' ');
    report.check('whole lengths take one written value (96 w, 72 h., 36 q., 8 triplet eighth)',
        written(96) === 'w' && written(72) === 'h.' && written(36) === 'q.' && written(8) === '8t');
    report.check('other lengths take the fewest tied values, then the fewest triplets (30 = q 16, 20 = 8 8t)',
        written(30) === 'q 16' && written(20) === '8 8t');
    /** @type {unknown} */
    let offGrid = null;
    try { M.splitTicks(5); } catch (error) { offGrid = error; }
    report.check('a length no written value reaches is refused loudly as a NotationError (5 ticks)',
        offGrid instanceof M.NotationError && /5\/24 of a beat cannot be written/.test(String(offGrid)));

    //-------NOTATION FILLS EVERY BAR-------
    for (const [label, sheet] of [['example', example], ['fixture', fixture]]) {
        const timeline = M.barTimeline(sheet);
        // notateSheet is exactly what the view draws.
        const notation = M.notateSheet(sheet, timeline);
        const lines = [
            { name: 'melody', line: notation.vocal },
            ...notation.left.map((line, index) => ({ name: `left hand layer ${index}`, line })),
            ...notation.right.map((line, index) => ({ name: `right hand layer ${index}`, line }))
        ];
        const bad = [];
        for (const { name, line } of lines) {
            for (const bar of timeline) {
                const tokens = line.get(bar.number) || [];
                const sum = tokens.reduce((total, token) => total + token.ticks, 0);
                const contiguous = tokens.every((token, i) => i === 0 ? token.startTick === bar.startTick
                    : token.startTick === tokens[i - 1].startTick + tokens[i - 1].ticks);
                if (sum !== bar.ticks || !contiguous) bad.push(`${name} bar ${bar.number}: ${sum}/${bar.ticks}`);
            }
        }
        report.check(`${label}: every voice fills every bar exactly, without gaps (${bad.join('; ') || 'all bars'})`, bad.length === 0);
    }
    const fixtureMelody = M.notateLine(M.melodyEvents(fixture, fixtureTimeline), fixtureTimeline, 'rest', 'melody');
    const held = [...(fixtureMelody.get(2) || []), ...(fixtureMelody.get(3) || [])].filter(token => token.eventId === 'm4');
    report.check('a note held across a barline is tied into the next bar (m4: whole, then tied half)',
        held.length === 2 && held[0].tieToNext && !held[0].tieFromPrevious && held[1].tieFromPrevious && !held[1].tieToNext
        && held[0].value.duration === 'w' && held[1].value.duration === 'h');
    const exampleTimeline = M.barTimeline(example);
    const exampleMelody = M.notateLine(M.melodyEvents(example, exampleTimeline), exampleTimeline, 'rest', 'melody');
    const intro = exampleMelody.get(1) || [];
    report.check('an empty bar is one whole-bar rest', intro.length === 1 && intro[0].fullBar && intro[0].kind === 'rest');
    report.check('the example writes its triplet as three triplet eighths (bar 6)',
        (exampleMelody.get(6) || []).filter(token => token.value.tuplet).length === 3);
    //-------METRIC RULES-------
    const shape = (/** @type {any[]} */ tokens) => tokens.map(token =>
        `${token.kind === 'note' ? 'n' : 'r'}${token.value.duration}${'.'.repeat(token.value.dots)}${token.tieToNext ? '~' : ''}`).join(' ');
    report.check(`rests show the beats in 4/4: three beats from beat 1 are a half and a quarter (bar 2: ${shape(exampleMelody.get(2) || [])})`,
        shape(exampleMelody.get(2) || []) === 'rh rq n8 n8');
    report.check(`a rest from beat 3 to the last eighth is a quarter and an eighth, not a dotted quarter (bar 10: ${shape(exampleMelody.get(10) || [])})`,
        shape(exampleMelody.get(10) || []) === 'nh rq r8 n8');
    const oneBar = (/** @type {number} */ numerator, /** @type {number} */ denominator) => M.barTimeline({
        ...fixture, pickupTicks: 0, bars: [{ number: 1, startSeconds: null, endSeconds: null }],
        meters: [{ bar: 1, numerator, denominator }], keys: [{ bar: 1, root: 0, type: 'major' }]
    });
    const offBeat = M.notateLine([{ id: 'o', startTick: 12, durationTicks: 48, midis: [60] }], oneBar(4, 4), 'rest', 'melody').get(1) || [];
    report.check(`in 4/4 an off-beat note crossing the middle of the bar is tied there (${shape(offBeat)})`,
        shape(offBeat) === 'r8 nq.~ n8 r8 rq');
    const onBeat = M.notateLine([{ id: 'b', startTick: 24, durationTicks: 48, midis: [60] }], oneBar(4, 4), 'rest', 'melody').get(1) || [];
    report.check(`a note on beat 2 may cross the middle as one half note (${shape(onBeat)})`, shape(onBeat) === 'rq nh rq');
    const compound = M.notateLine([{ id: 'c', startTick: 0, durationTicks: 12, midis: [60] }], oneBar(6, 8), 'rest', 'melody').get(1) || [];
    report.check(`in 6/8 rests fill out the dotted-quarter beat, then rest a whole beat (${shape(compound)})`,
        M.beatTicks({ numerator: 6, denominator: 8 }) === 36 && shape(compound) === 'n8 rq rq.');
    // lyrics-overlay writes triplet-feel songs in 6/8, 9/8 and 12/8 (2026-12-10):
    // in compound time a note never hides the dotted beat (compoundNoteSpans).
    const compoundShape = (/** @type {number} */ numerator, /** @type {Array<[number, number]>} */ notes) => shape(M.notateLine(
        notes.map(([start, length], i) => ({ id: `k${i}`, startTick: start * 12, durationTicks: length * 12, midis: [60 + i] })),
        oneBar(numerator, 8), 'rest', 'melody').get(1) || []);
    const compoundCases = [
        { what: 'four eighths from beat 1 are a dotted quarter tied to an eighth, not a half', numerator: 6, notes: [[0, 4], [4, 2]], want: 'nq.~ n8 nq' },
        { what: 'a quarter across the middle of 6/8 is tied there', numerator: 6, notes: [[0, 2], [2, 2], [4, 1], [5, 1]], want: 'nq n8~ n8 n8 n8' },
        { what: 'q e q e keeps its shape (nothing crosses a beat)', numerator: 6, notes: [[0, 2], [2, 1], [3, 2], [5, 1]], want: 'nq n8 nq n8' },
        { what: 'two beats from beat 1 are one dotted half', numerator: 6, notes: [[0, 6]], want: 'nh.' },
        { what: 'a full 9/8 bar is a dotted half tied to a dotted quarter, not a whole tied to an eighth', numerator: 9, notes: [[0, 9]], want: 'nh.~ nq.' },
        { what: 'an off-beat dotted quarter in 9/8 is tied at the beat it crosses', numerator: 9, notes: [[0, 1], [1, 3], [5, 1], [6, 2], [8, 1]], want: 'n8 nq~ n8 r8 n8 nq n8' },
        { what: 'a full 12/8 bar is one dotted whole', numerator: 12, notes: [[0, 12]], want: 'nw.' },
        { what: 'beats 2-4 of 12/8 are a dotted half from beat 2, tied to a dotted quarter', numerator: 12, notes: [[3, 9]], want: 'rq. nh.~ nq.' }
    ];
    for (const { what, numerator, notes, want } of compoundCases) {
        const got = compoundShape(numerator, notes);
        report.check(`${numerator}/8: ${what} (${got})`, got === want);
    }
    // Codex Audit #92: metric splitting must never manufacture an unwritable
    // 1/2/5-tick fragment from legal writable durations; 24/16 uses one dotted
    // whole (8 dotted-eighth beats); beatFraction drives beams from the model.
    const makeOneBarSheet = (/** @type {number} */ numerator, /** @type {number} */ denominator, /** @type {number[]} */ durations) => {
        let cursor = 0;
        const melody = durations.map((durationTicks, i) => {
            const note = { id: `n${i}`, bar: 1, tick: cursor, durationTicks, midi: 60 + (i % 5) };
            cursor += durationTicks;
            return note;
        });
        return LeadSheet.validateLeadSheet({
            ...fixture, level: 'L2', pickupTicks: 0,
            bars: [{ number: 1, startSeconds: 0, endSeconds: 2 }],
            meters: [{ bar: 1, numerator, denominator }],
            keys: [{ bar: 1, root: 0, type: 'major' }],
            tempos: [{ bar: 1, quarterNotesPerMinute: 120 }],
            sections: [], chords: [], lyrics: [], melody, accompaniment: []
        });
    };
    const sixSixteen = makeOneBarSheet(6, 16, [8, 8, 8, 12]);
    const sixSixteenWritable = M.writableLevel(sixSixteen);
    const sixSixteenTokens = M.notateSheet(sixSixteen, M.barTimeline(sixSixteen)).vocal.get(1) || [];
    report.check(`6/16 (8,8,8,12) stays writable at L2 without a 2-tick split (${shape(sixSixteenTokens)})`,
        sixSixteenWritable.level === 'L2' && sixSixteenWritable.problem === null
        && sixSixteenTokens.length === 4 && sixSixteenTokens.slice(0, 3).every(token => token.value.tuplet && token.ticks === 8)
        && sixSixteenTokens[3].ticks === 12);
    const sixEightSync = makeOneBarSheet(6, 8, [16, 18, 6, 16, 16]);
    const sixEightSyncWritable = M.writableLevel(sixEightSync);
    const sixEightSyncTokens = M.notateSheet(sixEightSync, M.barTimeline(sixEightSync)).vocal.get(1) || [];
    report.check(`6/8 (16,18,6,16,16) stays writable at L2 without a 2-tick split (${shape(sixEightSyncTokens)})`,
        sixEightSyncWritable.level === 'L2' && sixEightSyncWritable.problem === null
        && sixEightSyncTokens.reduce((sum, token) => sum + token.ticks, 0) === 72);
    const twentyFourSixteen = M.notateLine([{ id: 'full', startTick: 0, durationTicks: 144, midis: [60] }], oneBar(24, 16), 'rest', 'melody').get(1) || [];
    report.check(`24/16 full bar is one dotted whole, not two tied dotted halves (${shape(twentyFourSixteen)})`,
        shape(twentyFourSixteen) === 'nw.');
    const nineEightTail = M.notateLine([
        { id: 'a', startTick: 0, durationTicks: 74, midis: [60] },
        { id: 'b', startTick: 74, durationTicks: 34, midis: [62] }
    ], oneBar(9, 8), 'rest', 'melody').get(1) || [];
    report.check(`9/8 (74+34) keeps beat 2 clear without a 2-tick tail (${shape(nineEightTail)})`,
        nineEightTail[0].ticks === 36 && nineEightTail.reduce((sum, token) => sum + token.ticks, 0) === 108);
    const restAcrossBeat = M.notateLine([
        { id: 'a', startTick: 0, durationTicks: 16, midis: [60] },
        { id: 'b', startTick: 24, durationTicks: 12, midis: [62] }
    ], oneBar(6, 16), 'rest', 'melody').get(1) || [];
    report.check(`6/16 writable rest across dotted beat (8 ticks) stays writable (${shape(restAcrossBeat)})`,
        restAcrossBeat[1].kind === 'rest' && restAcrossBeat[1].ticks === 8 && restAcrossBeat[1].value.tuplet);
    const commonOffBeat = M.notateLine([
        { id: 'a', startTick: 46, durationTicks: 12, midis: [60] }
    ], oneBar(4, 4), 'rest', 'melody').get(1) || [];
    report.check(`4/4 off-beat note crossing the middle by 2 ticks stays writable (${shape(commonOffBeat)})`,
        commonOffBeat.some(token => token.eventId === 'a' && token.ticks === 12));
    const genuineOffGridCompound = makeOneBarSheet(6, 8, [34, 5, 33]);
    const genuineOffGridResult = M.writableLevel(genuineOffGridCompound);
    report.check(`6/8 genuine 5-tick note crossing beat 2 still drops to L1 (${genuineOffGridResult.problem})`,
        genuineOffGridResult.level === 'L1' && /5\/24 of a beat/.test(genuineOffGridResult.problem || ''));
    // Codex Audit #103: counting beats (`beatTicks`) and engraving beam groups
    // (`beamGroupTicks` / `beamRuns`) are separate policies; beamRuns honors
    // rests, spacers and pickup offsets from each token's true bar position.
    const beamGroupChecks = [
        { meter: { numerator: 3, denominator: 8 }, beat: 12, beam: 36 },
        { meter: { numerator: 6, denominator: 8 }, beat: 36, beam: 36 },
        { meter: { numerator: 9, denominator: 8 }, beat: 36, beam: 36 },
        { meter: { numerator: 12, denominator: 8 }, beat: 36, beam: 36 },
        { meter: { numerator: 3, denominator: 16 }, beat: 6, beam: 18 },
        { meter: { numerator: 6, denominator: 16 }, beat: 18, beam: 18 },
        { meter: { numerator: 2, denominator: 8 }, beat: 12, beam: 24 },
        { meter: { numerator: 4, denominator: 8 }, beat: 12, beam: 24 },
        { meter: { numerator: 4, denominator: 4 }, beat: 24, beam: 24 },
        { meter: { numerator: 2, denominator: 2 }, beat: 48, beam: 48 }
    ];
    report.check('beamGroupTicks separates engraving groups from beatTicks (3/8 beams by 3/8 while counting by 1/8)',
        beamGroupChecks.every(({ meter, beat, beam }) => M.beatTicks(meter) === beat && M.beamGroupTicks(meter) === beam));
    const runSignature = (/** @type {any} */ bar, /** @type {any[]} */ tokens) =>
        M.beamRuns(bar, tokens).map((/** @type {number[]} */ run) => run.join(',')).join(' | ');
    const threeEightTimeline = oneBar(3, 8);
    const threeEightTokens = M.notateLine([0, 12, 24].map((startTick, i) => ({ id: `t${i}`, startTick, durationTicks: 12, midis: [60 + i] })),
        threeEightTimeline, 'rest', 'melody').get(1) || [];
    report.check(`3/8 three eighths beam together as one 3-note group (${runSignature(threeEightTimeline[0], threeEightTokens)})`,
        runSignature(threeEightTimeline[0], threeEightTokens) === '0,1,2');
    const sixEightTimeline = oneBar(6, 8);
    const restThenFive = M.notateLine([12, 24, 36, 48, 60].map((startTick, i) => ({ id: `r${i}`, startTick, durationTicks: 12, midis: [60 + i] })),
        sixEightTimeline, 'rest', 'melody').get(1) || [];
    report.check(`6/8 eighth rest + five eighths beam 2+3, not 3+2 (${runSignature(sixEightTimeline[0], restThenFive)})`,
        runSignature(sixEightTimeline[0], restThenFive) === '1,2 | 3,4,5');
    const sixEightPickupTimeline = M.barTimeline({
        ...fixture, pickupTicks: 48,
        bars: [{ number: 0, startSeconds: null, endSeconds: null }, { number: 1, startSeconds: null, endSeconds: null }],
        meters: [{ bar: 0, numerator: 6, denominator: 8 }], keys: [{ bar: 0, root: 0, type: 'major' }]
    });
    const pickupFour = M.notateLine([0, 12, 24, 36].map((startTick, i) => ({ id: `p${i}`, startTick, durationTicks: 12, midis: [60 + i] })),
        sixEightPickupTimeline, 'rest', 'melody').get(0) || [];
    report.check(`6/8 four-eighth pickup beams 1+3, not 3+1 (${runSignature(sixEightPickupTimeline[0], pickupFour)})`,
        runSignature(sixEightPickupTimeline[0], pickupFour) === '1,2,3');
    const commonPickupTimeline = M.barTimeline({
        ...fixture, pickupTicks: 36,
        bars: [{ number: 0, startSeconds: null, endSeconds: null }, { number: 1, startSeconds: null, endSeconds: null }],
        meters: [{ bar: 0, numerator: 4, denominator: 4 }], keys: [{ bar: 0, root: 0, type: 'major' }]
    });
    const pickupThreeCommon = M.notateLine([0, 12, 24].map((startTick, i) => ({ id: `c${i}`, startTick, durationTicks: 12, midis: [60 + i] })),
        commonPickupTimeline, 'rest', 'melody').get(0) || [];
    report.check(`4/4 three-eighth pickup beams 1+2 on beats 3-and, 4, 4-and (${runSignature(commonPickupTimeline[0], pickupThreeCommon)})`,
        runSignature(commonPickupTimeline[0], pickupThreeCommon) === '1,2');
    const commonTimeline = oneBar(4, 4);
    const restThenThreeCommon = M.notateLine([12, 24, 36].map((startTick, i) => ({ id: `m${i}`, startTick, durationTicks: 12, midis: [60 + i] })),
        commonTimeline, 'rest', 'melody').get(1) || [];
    report.check(`4/4 eighth rest + three eighths beam 1+2 (${runSignature(commonTimeline[0], restThenThreeCommon)})`,
        runSignature(commonTimeline[0], restThenThreeCommon) === '2,3');
    const sixSixteenTimeline = oneBar(6, 16);
    const sixSixteenSix = M.notateLine([0, 6, 12, 18, 24, 30].map((startTick, i) => ({ id: `s${i}`, startTick, durationTicks: 6, midis: [60 + i] })),
        sixSixteenTimeline, 'rest', 'melody').get(1) || [];
    report.check(`6/16 six sixteenths beam 3+3 (${runSignature(sixSixteenTimeline[0], sixSixteenSix)})`,
        runSignature(sixSixteenTimeline[0], sixSixteenSix) === '0,1,2 | 3,4,5');
    report.check(`6/16 (8,8,8,12) keeps the opening triplet beamed on its own (${runSignature(sixSixteenTimeline[0], sixSixteenTokens)})`,
        runSignature(sixSixteenTimeline[0], sixSixteenTokens) === '0,1,2');

    let overlap = '';
    try {
        M.notateLine([{ id: 'a', startTick: 0, durationTicks: 48, midis: [60] }, { id: 'b', startTick: 24, durationTicks: 24, midis: [62] }], exampleTimeline, 'rest', 'melody');
    } catch (error) { overlap = String(error); }
    report.check('one voice refuses overlapping events', /overlaps/.test(overlap));
    const layered = M.handLayers({ ...fixture, accompaniment: [
        { id: 'x1', bar: 1, tick: 0, durationTicks: 96, hand: 'left', midis: [43] },
        { id: 'x2', bar: 1, tick: 0, durationTicks: 24, hand: 'left', midis: [50, 55] },
        { id: 'x3', bar: 1, tick: 0, durationTicks: 24, hand: 'left', midis: [59] },
        { id: 'x4', bar: 1, tick: 24, durationTicks: 24, hand: 'left', midis: [50, 55] }
    ] }, fixtureTimeline, 'left');
    report.check('a hand with a held bass under moving chords splits into two layers; same-start same-length events merge',
        layered.length === 2 && layered[0].length === 1 && layered[1].length === 2
        && layered[1][0].midis.join() === '50,55,59');
    // Codex audit 2026-12-10: merged ids were "a+b", which another event may
    // already be called, so a tie could join the wrong hand. A merged chord
    // keeps its first event's id (unique sheet-wide).
    const collide = { ...fixture, accompaniment: [
        { id: 'a', bar: 1, tick: 0, durationTicks: 120, hand: 'right', midis: [60] },
        { id: 'b', bar: 1, tick: 0, durationTicks: 120, hand: 'right', midis: [64] },
        { id: 'a+b', bar: 1, tick: 0, durationTicks: 120, hand: 'left', midis: [48, 52] }
    ] };
    const rightIds = M.handLayers(collide, fixtureTimeline, 'right').flat().map(event => event.id);
    const leftIds = M.handLayers(collide, fixtureTimeline, 'left').flat().map(event => event.id);
    report.check(`a merged chord keeps its first event's id, so ids stay unique across hands (right ${rightIds}, left ${leftIds})`,
        rightIds.join() === 'a' && leftIds.join() === 'a+b');

    //-------DRAWABLE LEVELS-------
    const exampleWritable = M.writableLevel(example);
    report.check('a sheet on the rhythm grid can be drawn at its own level', exampleWritable.level === 'L3' && exampleWritable.problem === null);
    const shortMelody = { ...fixture, melody: fixture.melody.map((note, i) => i === 1 ? { ...note, durationTicks: note.durationTicks - 1 } : note) };
    const melodyOff = M.writableLevel(shortMelody);
    report.check(`a melody off the grid can be shown only as L1, and the reason names the bar (${melodyOff.problem})`,
        melodyOff.level === 'L1' && /^L2 cannot be drawn: bar \d+, (on beat \d|between beats \d and \d|after beat \d): a melody (rest|note) 1\/24 of a beat long/.test(melodyOff.problem || ''));
    const shortPiano = { ...fixture, accompaniment: fixture.accompaniment.map((event, i) => i === 0 ? { ...event, durationTicks: event.durationTicks - 1 } : event) };
    const pianoOff = M.writableLevel(shortPiano);
    report.check(`a piano part off the grid keeps L2 and names the hand (${pianoOff.problem})`,
        pianoOff.level === 'L2' && /^L3 cannot be drawn: bar \d+, .*: a (left|right) hand/.test(pianoOff.problem || ''));

    //-------TRANSPOSITION-------
    const up2 = M.transposeSheet(fixture, { keySemitones: 2, melodyOctaves: 0 });
    report.check('a key shift moves notes, chord roots and basses, and the key (G -> A, D/F# -> E/G#)',
        up2.melody[0].midi === fixture.melody[0].midi + 2 && up2.keys[0].root === 9
        && up2.chords[2].root === 4 && up2.chords[2].bass === 8 && up2.accompaniment[0].midis[0] === fixture.accompaniment[0].midis[0] + 2);
    const down8 = M.transposeSheet(fixture, { keySemitones: 0, melodyOctaves: -1 });
    report.check('a melody octave moves only the sung line',
        down8.melody[0].midi === fixture.melody[0].midi - 12 && down8.accompaniment[0].midis[0] === fixture.accompaniment[0].midis[0]
        && down8.keys[0].root === fixture.keys[0].root);
    report.check('no transposition returns the same document', M.transposeSheet(fixture, M.NO_TRANSPOSITION) === fixture);
    report.check('transpositions beyond a tritone of key or two octaves of melody do not fit',
        !M.transpositionFits(fixture, { keySemitones: 7, melodyOctaves: 0 }) && !M.transpositionFits(fixture, { keySemitones: 0, melodyOctaves: 3 }));
    const highSheet = { ...fixture, melody: fixture.melody.map(note => ({ ...note, midi: note.midi + 36 })) };
    report.check('a transposition that would push a note off the piano does not fit',
        !M.transpositionFits(highSheet, { keySemitones: 0, melodyOctaves: 1 }));
    // The example melody spans D4-D5 (62-74).
    const baritone = M.fitTransposition(example, { lowMidi: 45, highMidi: 65 });
    report.check('a low range keeps the key and drops the melody an octave (A2-F4: key 0, -1 octave)',
        Boolean(baritone) && baritone.keySemitones === 0 && baritone.melodyOctaves === -1);
    const soprano = M.fitTransposition(example, { lowMidi: 60, highMidi: 79 });
    report.check('a range the melody already fits changes nothing (C4-G5)',
        Boolean(soprano) && soprano.keySemitones === 0 && soprano.melodyOctaves === 0);
    const narrow = M.fitTransposition(example, { lowMidi: 64, highMidi: 76 });
    report.check('a range the melody fits only in another key moves the key (E4-E5: +2)',
        Boolean(narrow) && narrow.keySemitones === 2 && narrow.melodyOctaves === 0);
    report.check('a sheet without a melody has nothing to fit', M.fitTransposition(LeadSheet.reduceToLevel(example, 'L1'), { lowMidi: 45, highMidi: 65 }) === null);

    //-------TEMPO-------
    const tempo = M.tempoMap(example, exampleTimeline, 1);
    const quarter = 60 / 92;
    report.check('ticks map to seconds at the written tempo (92 per minute) and back',
        Math.abs(tempo.tickToSeconds(24) - quarter) < 1e-9 && Math.abs(tempo.secondsToTick(tempo.tickToSeconds(500)) - 500) < 1e-6
        && Math.abs(tempo.totalSeconds - 64 * quarter) < 1e-9);
    const half = M.tempoMap(example, exampleTimeline, 0.5);
    report.check('half speed doubles every time', Math.abs(half.totalSeconds - 2 * tempo.totalSeconds) < 1e-9);
    const changing = { ...example, tempos: [{ bar: 1, quarterNotesPerMinute: 60 }, { bar: 2, quarterNotesPerMinute: 120 }] };
    const changingMap = M.tempoMap(changing, exampleTimeline, 1);
    report.check('a tempo change applies from its bar (bar 1 at 60, then 120)',
        Math.abs(changingMap.tickToSeconds(96) - 4) < 1e-9 && Math.abs(changingMap.tickToSeconds(96 + 24) - 4.5) < 1e-9);

    //-------PLAYBACK-------
    const l2 = LeadSheet.reduceToLevel(example, 'L2');
    const chordsOnly = M.playbackEvents(l2, exampleTimeline, { melody: false, harmony: [], piano: true });
    const bar7 = chordsOnly.filter(event => event.startTick >= 7 * 96 - 96 && event.startTick < 7 * 96);
    report.check('without a piano part, chords play and strike again at each barline they last across',
        chordsOnly.length > 0 && bar7.length === 1 && bar7[0].durationTicks === 96 && chordsOnly.every(event => event.part === 'piano'));
    report.check('chord voicings put the bass in 36-47 and the chord in 55-66 (D/F# = F#2 + D A F#)',
        JSON.stringify(M.chordVoicing({ bar: 1, tick: 0, root: 2, quality: 'major', bass: 6 })) === JSON.stringify([42, 57, 62, 66]));
    report.check('no-chord plays nothing', M.chordVoicing({ bar: 1, tick: 0, root: null, quality: 'no-chord', bass: null }) === null);
    const l3Events = M.playbackEvents(example, exampleTimeline, { melody: true, harmony: [], piano: true });
    report.check('with a piano part, the piano plays it (not chord blocks) alongside the melody',
        l3Events.filter(event => event.part === 'piano').length === example.accompaniment.length
        && l3Events.filter(event => event.part === 'melody').length === example.melody.length
        && l3Events.every((event, i) => i === 0 || l3Events[i - 1].startTick <= event.startTick));

    //-------MULTI-BAR RESTS-------
    // The example with nothing sung after bar 12 and one chord (G) holding from bar 13.
    const quiet = LeadSheet.validateLeadSheet({
        ...example,
        melody: example.melody.filter(note => note.bar < 13),
        lyrics: example.lyrics.filter(syllable => syllable.bar < 13),
        chords: example.chords.filter(chord => chord.bar < 14)
    });
    const runsAt = (/** @type {any} */ sheet, /** @type {string} */ level) => {
        const reduced = LeadSheet.reduceToLevel(sheet, level);
        const timeline = M.barTimeline(reduced);
        return M.drawnBars(reduced, timeline, M.notateSheet(reduced, timeline))
            .filter(bar => bar.barCount > 1).map(bar => `${bar.number}x${bar.barCount}:${bar.ticks}`).join(' ');
    };
    report.check(`empty bars under one chord draw as one multi-bar rest spanning their ticks (L2: ${runsAt(quiet, 'L2')})`,
        runsAt(quiet, 'L2') === '13x4:384');
    const quietChange = { ...quiet, chords: [...quiet.chords, { bar: 15, tick: 0, root: 2, quality: 'major', bass: null }] };
    report.check(`a chord change starts a new drawn bar, so it stays visible (${runsAt(quietChange, 'L2')})`,
        runsAt(quietChange, 'L2') === '13x2:192 15x2:192');
    const quietMidBar = { ...quiet, chords: [...quiet.chords, { bar: 13, tick: 48, root: 2, quality: 'major', bass: null }] };
    report.check(`a bar with a mid-bar chord stays unmerged while later empty bars still merge (${runsAt(quietMidBar, 'L2')})`,
        runsAt(quietMidBar, 'L2') === '14x3:288');
    report.check(`bars where the piano plays are not rests at L3 (${runsAt(quiet, 'L3') || 'none'})`, runsAt(quiet, 'L3') === '');
    report.check('the example has no run of empty bars to merge', runsAt(example, 'L2') === '');
    const across = [{ tick: 1152, x: 40 }, { tick: 1536, x: 140 }];
    report.check('ticks map evenly across a multi-bar rest and back (a click there seeks to the bar under it)',
        M.xAtTick(across, 1344) === 90 && M.tickAtX(across, 115) === 1440 && M.tickAtX(across, 10) === 1152 && M.tickAtX(across, 500) === 1536);
    const sys1Points = [{ tick: 0, x: 40 }, { tick: 384, x: 400 }];
    report.check('clicking at or past a non-final system right edge stays on its last bar rather than jumping to the next system',
        M.seekBarStartTick(exampleTimeline, sys1Points, 384, 400) === 288
        && M.seekBarStartTick(exampleTimeline, sys1Points, 384, 900) === 288
        && M.seekBarStartTick(exampleTimeline, across, 1536, 115) === 1440);

    //-------RESUMING MID-NOTE-------
    const resumeEvents = [
        { startTick: 0, durationTicks: 96, midis: [48], part: 'piano' },
        { startTick: 0, durationTicks: 24, midis: [60], part: 'melody' },
        { startTick: 24, durationTicks: 24, midis: [62], part: 'melody' },
        { startTick: 48, durationTicks: 48, midis: [64], part: 'melody' }
    ];
    // Codex audit 2026-12-10: resuming at tick 30 used to skip the held bass and the note on beat 2.
    report.check('resuming mid-bar starts with the first event still sounding (a held bass), not the next onset',
        M.resumeIndex(resumeEvents, 30) === 0 && M.resumeIndex(resumeEvents.slice(1), 30) === 1
        && M.resumeIndex(resumeEvents, 96) === resumeEvents.length);

    //-------L1 LINES-------
    const lines = M.sheetLines(LeadSheet.reduceToLevel(example, 'L1'), exampleTimeline);
    const lyricLines = lines.filter(line => line.kind === 'lyrics');
    report.check('one L1 line per lyric line (6), with chord-only lines for the intro and the bar-7 interlude',
        lyricLines.length === 6 && lines[0].kind === 'chords' && lines[0].section === 'Intro'
        && lines.some(line => line.kind === 'chords' && line.bars.some(bar => bar.bar === 7)));
    const firstLine = lyricLines[0];
    // L1 writes chords plain (lead-sheet.js reduceToLevel; owner, 2026-12-11): the
    // example's D/F# is D there, and L2 keeps the slash bass.
    const l2Slash = LeadSheet.reduceToLevel(example, 'L2').chords.find(chord => chord.bar === 2);
    report.check('a chord less than a bar before a line opens that line (D over "In"; D/F# at L2)',
        firstLine.kind === 'lyrics' && firstLine.items[0].text === 'In'
        && firstLine.items[0].chords[0].chord.root === 2 && firstLine.items[0].chords[0].chord.bass === null
        && l2Slash?.root === 2 && l2Slash?.bass === 6
        && firstLine.section === 'Verse');
    const lastLine = lyricLines[lyricLines.length - 1];
    report.check('two chords in one syllable both sit over it (Dsus4 then D on "and", "the")',
        lastLine.kind === 'lyrics' && lastLine.items[0].chords.map(placed => placed.chord.quality).join() === 'sus4'
        && lastLine.items[1].chords.map(placed => placed.chord.quality).join() === 'major');

    // Audit #303 L1 section-layout regressions: Outro with sustained chord, consecutive
    // instrumental sections (Bridge/Solo), and 2/4 interlude before a 4/4 Chorus.
    const l1Sections = LeadSheet.validateLeadSheet({
        ...example,
        level: 'L1',
        pickupTicks: 0,
        meters: [{ bar: 1, numerator: 4, denominator: 4 }, { bar: 6, numerator: 2, denominator: 4 }, { bar: 7, numerator: 4, denominator: 4 }],
        keys: example.keys.slice(0, 1),
        tempos: example.tempos.slice(0, 1),
        bars: Array.from({ length: 9 }, (_, i) => ({ number: i + 1, startSeconds: null, endSeconds: null })),
        sections: [
            { bar: 1, label: 'Verse' },
            { bar: 2, label: 'Bridge' },
            { bar: 4, label: 'Solo' },
            { bar: 6, label: 'Interlude' },
            { bar: 7, label: 'Chorus' },
            { bar: 8, label: 'Outro' }
        ],
        chords: [
            { bar: 1, tick: 0, root: 0, quality: 'major', bass: null },
            { bar: 6, tick: 0, root: 7, quality: 'major', bass: null },
            { bar: 7, tick: 0, root: 0, quality: 'major', bass: null }
        ],
        melody: [],
        lyrics: [
            { bar: 1, tick: 0, text: 'hello', hyphenToNext: false, lineEnd: true },
            { bar: 7, tick: 0, text: 'chorus', hyphenToNext: false, lineEnd: true }
        ],
        accompaniment: []
    });
    const l1SecLines = M.sheetLines(l1Sections, M.barTimeline(l1Sections));
    const l1Labels = l1SecLines.map(line => `${line.kind}:${line.section ?? ''}`).join(' ');
    report.check(`L1 preserves Bridge, Solo, 2/4 Interlude, Chorus, and sustained Outro (${l1Labels})`,
        l1SecLines.some(line => line.kind === 'chords' && line.section === 'Bridge')
        && l1SecLines.some(line => line.kind === 'chords' && line.section === 'Solo')
        && l1SecLines.some(line => line.kind === 'chords' && line.section === 'Interlude')
        && l1SecLines.some(line => line.kind === 'lyrics' && line.section === 'Chorus')
        && l1SecLines.some(line => line.kind === 'chords' && line.section === 'Outro'));

    //-------HARMONY PRACTICE PART (decision 5)-------
    const exampleL2 = LeadSheet.reduceToLevel(example, 'L2');
    const wide = { lowMidi: 36, highMidi: 84 };
    const melodyById = new Map(exampleL2.melody.map(note => [note.id, note]));
    const melodyLow = Math.min(...exampleL2.melody.map(note => note.midi));
    const melodyHigh = Math.max(...exampleL2.melody.map(note => note.midi));
    for (const direction of /** @type {const} */ (['below', 'above'])) {
        const part = M.practicePart(exampleL2, direction, wide);
        const notes = part.ok ? part.notes : [];
        const sides = notes.every(note => {
            const sung = melodyById.get(note.melodyId);
            return sung !== undefined && (direction === 'below' ? note.midi < sung.midi : note.midi > sung.midi);
        });
        const rhythm = notes.every(note => {
            const sung = melodyById.get(note.melodyId);
            return sung !== undefined && sung.bar === note.bar && sung.tick === note.tick && sung.durationTicks === note.durationTicks;
        });
        const window = direction === 'below'
            ? notes.every(note => note.midi >= melodyLow - 12 && note.midi < melodyHigh)
            : notes.every(note => note.midi > melodyLow && note.midi <= melodyHigh + 12);
        report.check(`the ${direction} part sings on the melody's notes, on its side, within an octave of the melody (${notes.length} of ${exampleL2.melody.length} notes)`,
            part.ok && notes.length > exampleL2.melody.length * 0.8 && sides && rhythm && window);
    }
    const singer = { lowMidi: 55, highMidi: 74 };
    const ranged = M.practicePart(exampleL2, 'below', singer);
    report.check('the part stays inside the singer\'s range',
        ranged.ok && ranged.notes.every(note => note.midi >= singer.lowMidi && note.midi <= singer.highMidi));
    const cramped = M.practicePart(exampleL2, 'below', { lowMidi: 60, highMidi: 66 });
    report.check('a range with less than a fifth of room for the part gives no part, and says where the room was',
        !cramped.ok && cramped.reason === 'no-room' && cramped.low === 60 && cramped.high === 66);
    const fixtureL3 = LeadSheet.reduceToLevel(fixture, 'L3');
    const fixturePart = M.practicePart(fixtureL3, 'below', wide);
    report.check('a part is written over a pickup and a note tied across a barline (the L3 fixture)',
        fixturePart.ok && fixturePart.notes.length === fixtureL3.melody.length);
    let l1Part = '';
    try { M.practicePart(LeadSheet.reduceToLevel(example, 'L1'), 'below', wide); } catch (error) { l1Part = String(error); }
    report.check('an L1 sheet (no melody) is refused loudly, never given an empty part', /no melody/.test(l1Part));
    const partNotes = M.practicePart(exampleL2, 'below', wide);
    const withHarmony = M.playbackEvents(exampleL2, exampleTimeline, { melody: true, harmony: partNotes.ok ? partNotes.notes : [], piano: false });
    const harmonyEvents = withHarmony.filter(event => event.part === 'harmony');
    report.check('the harmony part plays its notes at their ticks, in start order with the melody',
        partNotes.ok && harmonyEvents.length === partNotes.notes.length
        && harmonyEvents.every((event, index) => event.midis[0] === partNotes.notes[index].midi
            && event.startTick === M.absoluteTick(exampleTimeline, partNotes.notes[index]))
        && withHarmony.every((event, index) => index === 0 || withHarmony[index - 1].startTick <= event.startTick));
    report.check('no harmony notes, no harmony events',
        M.playbackEvents(exampleL2, exampleTimeline, { melody: true, harmony: [], piano: true }).every(event => event.part !== 'harmony'));

    //-------RECORDING CLOCK (decision 6)-------
    // The fixture's bars: pickup 0.5-1 s, then 2 s bars from 1 s; ticks 24 + 96 per bar.
    const clock = M.recordingClock(fixture);
    report.check('a sheet without a YouTube source has no recording to follow', M.recordingClock(example) === null);
    report.check('the clock names the video and the first and last bar seconds',
        clock !== null && clock.videoId === 'abcdefghijk' && clock.startSeconds === 0.5 && clock.endSeconds === 9);
    if (clock) {
        report.check('seconds map to ticks linearly inside each bar, from the pickup on',
            clock.tickAtSeconds(0.5) === 0 && clock.tickAtSeconds(0.75) === 12 && clock.tickAtSeconds(1) === 24
            && clock.tickAtSeconds(2) === 72 && clock.tickAtSeconds(3) === 120);
        report.check('before the first bar the clock reads the first tick; after the last, the end',
            clock.tickAtSeconds(0) === 0 && clock.tickAtSeconds(60) === 24 + 4 * 96);
        report.check('ticks map back to the same seconds (a click on the score seeks the recording there)',
            [0, 12, 24, 72, 120, 24 + 4 * 96].every(tick => Math.abs(clock.tickAtSeconds(clock.secondsAtTick(tick)) - tick) < 1e-9));
        const gapped = JSON.parse(JSON.stringify(fixture));
        gapped.bars[2].startSeconds = 3.5;
        const gapClock = M.recordingClock(LeadSheet.validateLeadSheet(gapped));
        report.check('in a gap between two bars the clock waits at the next bar\'s first tick',
            gapClock !== null && gapClock.tickAtSeconds(3.2) === 120 && gapClock.tickAtSeconds(3.5) === 120 && gapClock.tickAtSeconds(4.25) === 168);
    }

    //-------SYSTEMS-------
    const packed = M.packSystems([{ number: 1, minWidth: 300 }, { number: 2, minWidth: 300 }, { number: 3, minWidth: 900 }, { number: 4, minWidth: 100 }], 800, 100);
    report.check('systems take bars while they fit; an over-wide bar gets its own line',
        JSON.stringify(packed) === JSON.stringify([[1, 2], [3], [4]]));

    report.finish();
})();
