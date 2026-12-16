// @ts-check
// The shared lead-sheet document (docs/architecture.md, "The lead-sheet
// document"): the root copies of lyrics-overlay's shared/lead-sheet.js and
// shared/harmony.js are unedited (lead-sheet.sha256, harmony.sha256); the
// checked-in fixture passes the validator at every level; its pitch range
// is the piano sampler's; and pages load both only as ES modules. No
// browser and no network.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createReporter } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const FILE = 'lead-sheet.js';
/** lyrics-overlay's shared files copied here unedited, each with its checksum file. */
const COPIES = Object.freeze([
    { file: 'lead-sheet.js', checksums: 'lead-sheet.sha256', copyScript: 'scripts/copy-lead-sheet-into.sh .' },
    { file: 'harmony.js', checksums: 'harmony.sha256', copyScript: 'cp <lyrics-overlay>/shared/harmony.js . && sha256sum harmony.js > harmony.sha256' }
]);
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

    //-------COPIES-------
    for (const copy of COPIES) {
        const digest = crypto.createHash('sha256').update(read(copy.file).replace(/\r\n/g, '\n'), 'utf8').digest('hex');
        const listed = read(copy.checksums).trim().split(/\s+\*?/);
        const same = listed[1] === copy.file && listed[0] === digest;
        report.check(`${copy.file} is lyrics-overlay's file, unedited`, same);
        if (!same) {
            report.errors.push(`${copy.file} differs from ${copy.checksums}: change shared/${copy.file} in lyrics-overlay, then copy it here (${copy.copyScript})`);
        }
    }
    const source = read(FILE);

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

    //-------PAGES LOAD THEM AS MODULES-------
    // The files use `export`; a classic <script src> would throw a SyntaxError.
    const pages = fs.readdirSync(ROOT).filter(name => name.endsWith('.html'));
    for (const copy of COPIES) {
        const pattern = new RegExp(`<script\\b[^>]*\\bsrc="${copy.file.replace('.', '\\.')}[?"][^>]*>`, 'g');
        const classic = pages.filter(page => (read(page).match(pattern) || []).some(tag => !/\btype="module"/.test(tag)));
        report.check(`no page loads ${copy.file} as a classic script`, classic.length === 0);
        classic.forEach(page => report.errors.push(`${page} loads ${copy.file} without type="module"; import it from a module script instead`));
    }

    report.finish();
})();
