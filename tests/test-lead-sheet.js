// @ts-check
// The shared lead-sheet document (docs/architecture.md, "The lead-sheet
// document"): the root copy is lyrics-overlay's shared/lead-sheet.js,
// unedited (lead-sheet.sha256); the checked-in fixture passes it at every
// level; its pitch range is the piano sampler's; and pages load it only as
// an ES module. No browser and no network.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createReporter } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const FILE = 'lead-sheet.js';
const CHECKSUMS = 'lead-sheet.sha256';
const FIXTURE = path.join(__dirname, 'fixtures', 'lead-sheet', 'lantern-road-l3.json');

/** @param {string} relative */
function read(relative) {
    return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

/** @param {unknown} sheet */
function clone(sheet) {
    return JSON.parse(JSON.stringify(sheet));
}

(async () => {
    const report = createReporter('shared lead-sheet document');

    //-------COPY-------
    const source = read(FILE);
    const digest = crypto.createHash('sha256').update(source.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
    const listed = read(CHECKSUMS).trim().split(/\s+\*?/);
    const same = listed[1] === FILE && listed[0] === digest;
    report.check(`${FILE} is lyrics-overlay's file, unedited`, same);
    if (!same) {
        report.errors.push(`${FILE} differs from ${CHECKSUMS}: change shared/lead-sheet.js in lyrics-overlay, then run its scripts/copy-lead-sheet-into.sh here`);
    }

    // A data: URL loads the exact bytes as an ES module without making
    // package.json "type": "module" (every other Node file here is CommonJS).
    const LeadSheet = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

    //-------FIXTURE AT EVERY LEVEL-------
    const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    /** @param {string} label @param {() => unknown} run */
    function accepts(label, run) {
        try {
            run();
            report.check(label, true);
        } catch (error) {
            report.check(label, false);
            report.errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    /** @param {string} label @param {unknown} sheet @param {RegExp} pattern */
    function refuses(label, sheet, pattern) {
        try {
            LeadSheet.validateLeadSheet(sheet);
            report.check(label, false);
            report.errors.push(`${label}: accepted`);
        } catch (error) {
            const ok = LeadSheet.isLeadSheetError(error) && pattern.test(String(/** @type {Error} */ (error).message));
            report.check(label, ok);
            if (!ok) report.errors.push(`${label}: ${String(error)}`);
        }
    }
    accepts('the L3 fixture validates', () => LeadSheet.validateLeadSheet(fixture));
    for (const level of LeadSheet.LEVELS) {
        accepts(`the fixture reduced to ${level} validates`, () => LeadSheet.validateLeadSheet(LeadSheet.reduceToLevel(fixture, level)));
    }
    const l1 = LeadSheet.reduceToLevel(fixture, 'L1');
    report.check('L1 keeps chords and lyrics and drops both note layers',
        l1.chords.length === fixture.chords.length && l1.lyrics.length === fixture.lyrics.length
        && l1.melody.length === 0 && l1.accompaniment.length === 0);

    //-------PITCH RANGE = PIANO SAMPLER RANGE-------
    // piano-core samples A0 (21) through C8 (108); every pitch the document
    // accepts must be playable, and nothing outside it may be accepted.
    const piano = read('piano-core.js');
    report.check('piano-core samples A0 and C8', /'A0':/.test(piano) && /'C8':/.test(piano));
    for (const midi of [21, 108]) {
        const sheet = clone(fixture);
        sheet.melody[0].midi = midi;
        accepts(`melody MIDI ${midi} is accepted`, () => LeadSheet.validateLeadSheet(sheet));
    }
    for (const midi of [20, 109]) {
        const sheet = clone(fixture);
        sheet.melody[0].midi = midi;
        refuses(`melody MIDI ${midi} is refused`, sheet, /melody/);
    }
    const unknownField = clone(fixture);
    unknownField.transposeSemitones = 2;
    refuses('an unknown top-level field is refused (transposition is a view setting)', unknownField, /transposeSemitones|field/);

    //-------PAGES LOAD IT AS A MODULE-------
    // The file uses `export`; a classic <script src> would throw a SyntaxError.
    const pages = fs.readdirSync(ROOT).filter(name => name.endsWith('.html'));
    const classic = pages.filter(page => {
        const tags = read(page).match(/<script\b[^>]*\bsrc="lead-sheet\.js[?"][^>]*>/g) || [];
        return tags.some(tag => !/\btype="module"/.test(tag));
    });
    report.check('no page loads lead-sheet.js as a classic script', classic.length === 0);
    classic.forEach(page => report.errors.push(`${page} loads lead-sheet.js without type="module"; import it from a module script instead`));

    report.finish();
})();
