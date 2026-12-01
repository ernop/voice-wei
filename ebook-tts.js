// @ts-check
// Books narration: Gemini 3.8 TTS (30 studio voices, 16 accents, Google voice
// library filter, and Voice Design), saved narration settings, browser-side
// WAV -> MP3 encoding via lamejs, and ~15s sample excerpts.

/**
 * @typedef {'gemini'} TtsProviderId
 * @typedef {'gemini'} TtsApiKeyProvider
 *
 * @typedef {Object} TtsModelSpec
 * @property {string} id
 * @property {string} label
 * @property {string} price
 * @property {number} costPerMinute
 * @property {number} costPerChar
 * @property {boolean} supportsInstructions
 *
 * @typedef {'female' | 'male' | 'neutral'} TtsVoiceGender
 *
 * @typedef {Object} TtsVoiceSpec
 * @property {string} id
 * @property {string} label
 * @property {string} accent
 * @property {string} description
 * @property {'curated' | 'api' | 'designed'} [source]
 * @property {TtsVoiceGender} [gender]
 *
 * @typedef {Object} TtsAccentSpec
 * @property {string} id
 * @property {string} label
 * @property {string} shortLabel
 * @property {string} languageCode
 * @property {string} apiAccent
 * @property {string} instruction
 * @property {string} promptTag
 *
 * @typedef {Object} TtsSpanBudget
 * @property {number} firstChars
 * @property {number} steadyChars
 * @property {number} maxChars
 * @property {number} maxTokens
 *
 * @typedef {Object} TtsProviderSpec
 * @property {TtsProviderId} id
 * @property {string} label
 * @property {string} shortLabel
 * @property {string} summary
 * @property {boolean} requiresApiKey
 * @property {TtsApiKeyProvider} apiKeyProvider
 * @property {string} keyUrl
 * @property {string} keyHint
 * @property {string} keyPlaceholder
 * @property {'wav'} outputSource
 * @property {number} maxCharsPerRequest
 * @property {TtsSpanBudget} spanBudget
 * @property {boolean} supportsVoiceDesign
 * @property {boolean} supportsCatalogFetch
 * @property {string} defaultModel
 * @property {string} defaultVoice
 * @property {TtsModelSpec[]} models
 * @property {TtsVoiceSpec[]} voices
 *
 * @typedef {Object} BooksSettings
 * @property {TtsProviderId} provider
 * @property {string} model
 * @property {string} voice
 * @property {string} accent
 * @property {string} style
 * @property {string} instructions
 * @property {boolean} speakAiAnswers
 */

/** @type {TtsProviderSpec[]} */
const TTS_PROVIDERS = [
    {
        id: 'gemini',
        label: 'Gemini 3.8 TTS',
        shortLabel: 'Gemini 3.8',
        summary: '30 studio voices · 16 English accents · Google voice library & Voice Design · WAV -> MP3 in browser',
        requiresApiKey: true,
        apiKeyProvider: 'gemini',
        keyUrl: 'https://aistudio.google.com/apikey',
        keyHint: 'Google AI Studio key (free tier available, no annual sub)',
        keyPlaceholder: 'AIza...',
        outputSource: 'wav',
        maxCharsPerRequest: 4800,
        spanBudget: { firstChars: 1400, steadyChars: 4200, maxChars: 4800, maxTokens: 2000 },
        supportsVoiceDesign: true,
        supportsCatalogFetch: true,
        defaultModel: 'gemini-3.8-flash-tts',
        defaultVoice: 'Kore',
        models: [
            {
                id: 'gemini-3.8-flash-tts',
                label: 'Gemini 3.8 Flash TTS',
                price: '~$0.81/hr ($0.50/1M in + $9/1M audio tokens, free tier in AI Studio)',
                costPerMinute: 0.0135,
                costPerChar: 0,
                supportsInstructions: true
            },
            {
                id: 'gemini-3.8-flash-lite-tts',
                label: 'Gemini 3.8 Flash-Lite TTS',
                price: '~$0.54/hr ($0.50/1M in + $6/1M audio tokens)',
                costPerMinute: 0.009,
                costPerChar: 0,
                supportsInstructions: true
            }
        ],
        voices: [
            { id: 'Kore', label: 'Kore (F)', accent: 'Promptable', gender: 'female', description: 'Firm, clear female narrator; adapts well to accent style prompts.', source: 'curated' },
            { id: 'Charon', label: 'Charon (M)', accent: 'Promptable', gender: 'male', description: 'Informative, steady male baritone for non-fiction and essays.', source: 'curated' },
            { id: 'Aoede', label: 'Aoede (F)', accent: 'Promptable', gender: 'female', description: 'Breezy, expressive female voice for narrative prose.', source: 'curated' },
            { id: 'Orus', label: 'Orus (M)', accent: 'Promptable', gender: 'male', description: 'Firm, grounded male narrator.', source: 'curated' },
            { id: 'Leda', label: 'Leda (F)', accent: 'Promptable', gender: 'female', description: 'Youthful, articulate female voice.', source: 'curated' },
            { id: 'Puck', label: 'Puck (M)', accent: 'Promptable', gender: 'male', description: 'Upbeat, lively male pacing.', source: 'curated' },
            { id: 'Zephyr', label: 'Zephyr (F)', accent: 'Promptable', gender: 'female', description: 'Bright, open female voice.', source: 'curated' },
            { id: 'Fenrir', label: 'Fenrir (M)', accent: 'Promptable', gender: 'male', description: 'Excitable, punchy dramatic male delivery.', source: 'curated' },
            { id: 'Sulafat', label: 'Sulafat (F)', accent: 'Promptable', gender: 'female', description: 'Warm, relaxed female storyteller.', source: 'curated' },
            { id: 'Algenib', label: 'Algenib (M)', accent: 'Promptable', gender: 'male', description: 'Deep, gravelly male storyteller.', source: 'curated' },
            { id: 'Achernar', label: 'Achernar (F)', accent: 'Promptable', gender: 'female', description: 'Soft, calm female voice.', source: 'curated' },
            { id: 'Algieba', label: 'Algieba (M)', accent: 'Promptable', gender: 'male', description: 'Smooth, flowing male narrator.', source: 'curated' },
            { id: 'Laomedeia', label: 'Laomedeia (F)', accent: 'Promptable', gender: 'female', description: 'Upbeat, bright female voice.', source: 'curated' },
            { id: 'Alnilam', label: 'Alnilam (M)', accent: 'Promptable', gender: 'male', description: 'Firm, confident male narrator.', source: 'curated' },
            { id: 'Autonoe', label: 'Autonoe (F)', accent: 'Promptable', gender: 'female', description: 'Crisp, clear female voice.', source: 'curated' },
            { id: 'Rasalgethi', label: 'Rasalgethi (M)', accent: 'Promptable', gender: 'male', description: 'Informative documentary-style male voice.', source: 'curated' },
            { id: 'Callirrhoe', label: 'Callirrhoe (F)', accent: 'Promptable', gender: 'female', description: 'Easy-going, conversational female narrator.', source: 'curated' },
            { id: 'Schedar', label: 'Schedar (M)', accent: 'Promptable', gender: 'male', description: 'Even, steady-paced male narrator.', source: 'curated' },
            { id: 'Despina', label: 'Despina (F)', accent: 'Promptable', gender: 'female', description: 'Smooth, refined female voice.', source: 'curated' },
            { id: 'Iapetus', label: 'Iapetus (M)', accent: 'Promptable', gender: 'male', description: 'Calm, measured male voice.', source: 'curated' },
            { id: 'Erinome', label: 'Erinome (F)', accent: 'Promptable', gender: 'female', description: 'Crisp, articulate female voice.', source: 'curated' },
            { id: 'Enceladus', label: 'Enceladus (M)', accent: 'Promptable', gender: 'male', description: 'Breathy, intimate close-mic male read.', source: 'curated' },
            { id: 'Gacrux', label: 'Gacrux (F)', accent: 'Promptable', gender: 'female', description: 'Mature, seasoned female narrator.', source: 'curated' },
            { id: 'Achird', label: 'Achird (M)', accent: 'Promptable', gender: 'male', description: 'Friendly, conversational male voice.', source: 'curated' },
            { id: 'Pulcherrima', label: 'Pulcherrima (F)', accent: 'Promptable', gender: 'female', description: 'Clear, forward-projected female voice.', source: 'curated' },
            { id: 'Sadachbia', label: 'Sadachbia (M)', accent: 'Promptable', gender: 'male', description: 'Lively, animated male voice.', source: 'curated' },
            { id: 'Vindemiatrix', label: 'Vindemiatrix (F)', accent: 'Promptable', gender: 'female', description: 'Gentle, unhurried female voice.', source: 'curated' },
            { id: 'Umbriel', label: 'Umbriel (M)', accent: 'Promptable', gender: 'male', description: 'Easy-going, relaxed male narrator.', source: 'curated' },
            { id: 'Sadaltager', label: 'Sadaltager (F)', accent: 'Promptable', gender: 'female', description: 'Knowledgeable, clear female presenter.', source: 'curated' },
            { id: 'Zubenelgenubi', label: 'Zubenelgenubi (M)', accent: 'Promptable', gender: 'male', description: 'Casual, natural male narrator.', source: 'curated' }
        ]
    }
];

/** @type {TtsAccentSpec[]} */
const TTS_ACCENTS = [
    { id: 'default', label: 'Default', shortLabel: 'Default', languageCode: '', apiAccent: '', instruction: '', promptTag: '' },
    { id: 'american', label: 'American English', shortLabel: 'American', languageCode: 'en-US', apiAccent: '', instruction: 'Use a natural American English accent.', promptTag: 'American accent' },
    { id: 'british', label: 'British English', shortLabel: 'British', languageCode: 'en-GB', apiAccent: '', instruction: 'Use a natural British RP English accent.', promptTag: 'British accent' },
    { id: 'scottish', label: 'Scottish English', shortLabel: 'Scottish', languageCode: 'en-GB', apiAccent: 'Scottish', instruction: 'Use a natural Scottish English accent.', promptTag: 'Scottish accent' },
    { id: 'irish', label: 'Irish English', shortLabel: 'Irish', languageCode: 'en-IE', apiAccent: '', instruction: 'Use a natural Irish English accent.', promptTag: 'Irish accent' },
    { id: 'welsh', label: 'Welsh English', shortLabel: 'Welsh', languageCode: 'en-GB', apiAccent: 'Welsh', instruction: 'Use a natural Welsh English accent.', promptTag: 'Welsh accent' },
    { id: 'australian', label: 'Australian English', shortLabel: 'Australian', languageCode: 'en-AU', apiAccent: '', instruction: 'Use a natural Australian English accent.', promptTag: 'Australian accent' },
    { id: 'new-zealand', label: 'New Zealand English', shortLabel: 'New Zealand', languageCode: 'en-NZ', apiAccent: '', instruction: 'Use a natural New Zealand English accent.', promptTag: 'New Zealand accent' },
    { id: 'canadian', label: 'Canadian English', shortLabel: 'Canadian', languageCode: 'en-CA', apiAccent: '', instruction: 'Use a natural Canadian English accent.', promptTag: 'Canadian accent' },
    { id: 'indian', label: 'Indian English', shortLabel: 'Indian', languageCode: 'en-IN', apiAccent: '', instruction: 'Use a natural Indian English accent.', promptTag: 'Indian English accent' },
    { id: 'singaporean', label: 'Singaporean English', shortLabel: 'Singaporean', languageCode: 'en-SG', apiAccent: '', instruction: 'Use a natural Singaporean English accent.', promptTag: 'Singaporean accent' },
    { id: 'new-york', label: 'New York English', shortLabel: 'New York', languageCode: 'en-US', apiAccent: 'New York', instruction: 'Use a light New York English accent.', promptTag: 'New York accent' },
    { id: 'southern-us', label: 'Southern US English', shortLabel: 'Southern US', languageCode: 'en-US', apiAccent: 'Southern US', instruction: 'Use a light Southern US English accent.', promptTag: 'Southern US accent' },
    { id: 'french-english', label: 'French-accented English', shortLabel: 'French', languageCode: 'en-US', apiAccent: 'French', instruction: 'Speak English with a gentle French accent.', promptTag: 'French accent' },
    { id: 'german-english', label: 'German-accented English', shortLabel: 'German', languageCode: 'en-US', apiAccent: 'German', instruction: 'Speak English with a gentle German accent.', promptTag: 'German accent' },
    { id: 'south-african', label: 'South African English', shortLabel: 'South African', languageCode: 'en-ZA', apiAccent: '', instruction: 'Use a natural South African English accent.', promptTag: 'South African accent' }
];

const TTS_STYLES = [
    { id: 'audiobook', label: 'Audiobook narrator', instruction: 'Read like an attentive audiobook narrator with clear pacing.', promptTag: 'attentive audiobook narrator' },
    { id: 'neutral', label: 'Neutral', instruction: 'Read in a neutral, natural style.', promptTag: 'neutral, natural' },
    { id: 'dramatic', label: 'Dramatic suspense', instruction: 'Read with dramatic suspense, careful pauses, and rising tension.', promptTag: 'dramatic, suspenseful' },
    { id: 'warm', label: 'Warm storyteller', instruction: 'Read warmly, like a close storyteller.', promptTag: 'warm storyteller' },
    { id: 'documentary', label: 'Documentary', instruction: 'Read with a calm documentary narration style.', promptTag: 'calm documentary tone' },
    { id: 'bedtime', label: 'Calm bedtime', instruction: 'Read softly and calmly, suitable for relaxed listening.', promptTag: 'soft, calm' },
    { id: 'whisper', label: 'Whisper', instruction: 'Read in a quiet whisper while remaining intelligible.', promptTag: 'whispers' }
];

const VOICE_SAMPLE_TEXT = 'It was a dark and stormy night. The datacenter sat quietly on the wet plains of Torrenthia, its glass towers humming through the rain while someone with a brass lantern climbed the narrow iron stairwell beneath the turbine hall.';

const DEFAULT_MP3_BITRATE_KBPS = 96;

/** @type {Readonly<BooksSettings>} */
const BOOKS_SETTINGS_DEFAULTS = Object.freeze({
    provider: 'gemini',
    model: 'gemini-3.8-flash-tts',
    voice: 'Kore',
    accent: 'default',
    style: 'audiobook',
    instructions: '',
    speakAiAnswers: false
});
const BOOKS_SETTINGS_KEYS = Object.keys(BOOKS_SETTINGS_DEFAULTS);

const BooksTts = (function () {
    'use strict';

    function providers() {
        return TTS_PROVIDERS;
    }

    /** @param {string | null | undefined} providerId @returns {TtsProviderSpec | null} */
    function findProvider(providerId) {
        return TTS_PROVIDERS.find(item => item.id === providerId) || null;
    }

    /** @param {string} providerId @returns {TtsProviderSpec} */
    function requireProvider(providerId) {
        const provider = findProvider(providerId);
        if (!provider) throw new Error(`Unknown TTS provider: ${String(providerId)}`);
        return provider;
    }

    /** @param {string} providerId */
    function modelsForProvider(providerId) {
        return requireProvider(providerId).models;
    }

    /** @param {string} providerId @param {string} modelId */
    function modelFor(providerId, modelId) {
        const provider = requireProvider(providerId);
        return provider.models.find(item => item.id === modelId) || provider.models[0];
    }

    /**
     * @param {string} providerId
     * @param {Record<string, TtsVoiceSpec[]>} [extraVoicesByProvider]
     * @returns {TtsVoiceSpec[]}
     */
    function voicesForProvider(providerId, extraVoicesByProvider = {}) {
        const provider = requireProvider(providerId);
        const extras = Array.isArray(extraVoicesByProvider?.[providerId]) ? extraVoicesByProvider[providerId] : [];
        const byId = new Map();
        for (const voice of extras) {
            if (voice && typeof voice.id === 'string' && voice.id) {
                byId.set(voice.id, voice);
            }
        }
        for (const voice of provider.voices) {
            if (!byId.has(voice.id)) byId.set(voice.id, voice);
        }
        return Array.from(byId.values());
    }

    /**
     * @param {string} providerId
     * @param {string} voiceId
     * @param {Record<string, TtsVoiceSpec[]>} [extraVoicesByProvider]
     */
    function voiceFor(providerId, voiceId, extraVoicesByProvider = {}) {
        return voicesForProvider(providerId, extraVoicesByProvider).find(item => item.id === voiceId) || null;
    }

    /** @param {string} providerId @param {string} modelId */
    function supportsInstructions(providerId, modelId) {
        return Boolean(modelFor(providerId, modelId)?.supportsInstructions);
    }

    /** @param {string} providerId */
    function apiKeyProviderFor(providerId) {
        return requireProvider(providerId).apiKeyProvider;
    }

    /**
     * Engine-native synthesis span target sizes (`isFirst` uses a smaller slice
     * for quick startup playback, then larger steady-state spans).
     * @param {string} providerId
     * @param {boolean} [isFirst]
     */
    function spanBudgetFor(providerId, isFirst = false) {
        const provider = requireProvider(providerId);
        const budget = provider.spanBudget;
        return {
            targetChars: isFirst ? budget.firstChars : budget.steadyChars,
            maxChars: budget.maxChars,
            maxTokens: budget.maxTokens
        };
    }

    /**
     * @param {Partial<BooksSettings> | null | undefined} settings
     * @param {Record<string, TtsVoiceSpec[]>} [extraVoicesByProvider]
     * @returns {BooksSettings}
     */
    function normalizeSettings(settings, extraVoicesByProvider = {}) {
        const raw = settings || {};
        const defaults = BOOKS_SETTINGS_DEFAULTS;
        const provider = 'gemini';
        const providerSpec = requireProvider(provider);
        const modelMatchesProvider = providerSpec.models.some(item => item.id === raw.model);
        const model = modelMatchesProvider
            ? /** @type {string} */ (raw.model)
            : providerSpec.defaultModel;
        const voices = voicesForProvider(provider, extraVoicesByProvider);
        const rawVoice = typeof raw.voice === 'string' ? raw.voice.trim() : '';
        const allowUnlistedVoice = rawVoice !== ''
            && raw.provider === provider
            && modelMatchesProvider;
        const voice = (voices.some(item => item.id === rawVoice) || allowUnlistedVoice)
            ? rawVoice
            : (voices.some(item => item.id === providerSpec.defaultVoice) ? providerSpec.defaultVoice : voices[0].id);
        return {
            provider,
            model,
            voice,
            accent: TTS_ACCENTS.some(item => item.id === raw.accent) ? /** @type {string} */ (raw.accent) : defaults.accent,
            style: TTS_STYLES.some(item => item.id === raw.style) ? /** @type {string} */ (raw.style) : defaults.style,
            instructions: typeof raw.instructions === 'string' ? raw.instructions : defaults.instructions,
            speakAiAnswers: Boolean(raw.speakAiAnswers)
        };
    }

    /** @param {string | null | undefined} accentId @returns {TtsAccentSpec} */
    function accentFor(accentId) {
        return TTS_ACCENTS.find(item => item.id === accentId) || TTS_ACCENTS[0];
    }

    /** @param {string | null | undefined} styleId */
    function styleFor(styleId) {
        return TTS_STYLES.find(item => item.id === styleId) || TTS_STYLES[0];
    }

    /** @param {BooksSettings} settings */
    function narrationInstructions(settings) {
        if (!supportsInstructions(settings.provider, settings.model)) return '';
        const accent = accentFor(settings.accent).instruction || '';
        const style = styleFor(settings.style).instruction || '';
        const custom = (settings.instructions || '').trim();
        return [accent, style, custom].filter(Boolean).join(' ');
    }

    /**
     * @param {any} settings
     * @param {Record<string, TtsVoiceSpec[]>} [extraVoicesByProvider]
     */
    function settingsSummary(settings, extraVoicesByProvider = {}) {
        if (!settings) return 'Unknown voice settings';
        const provider = findProvider(settings.provider);
        if (!provider) {
            const legacyVoice = settings.voice || 'Unknown voice';
            const legacyModel = settings.model || 'Legacy model';
            return `${legacyVoice} · ${legacyModel}`;
        }
        const normalized = normalizeSettings(settings, extraVoicesByProvider);
        const model = modelFor(normalized.provider, normalized.model);
        const voice = voiceFor(normalized.provider, normalized.voice, extraVoicesByProvider)?.label || normalized.voice;
        const accent = accentFor(normalized.accent).shortLabel;
        const style = styleFor(normalized.style).label;
        return `${model.label} · ${voice} · ${accent} · ${style}`;
    }

    /**
     * True when generated audio matches current narration settings closely enough
     * that re-generating would produce the same voice, accent, model, and cues.
     * @param {any} savedSettings
     * @param {BooksSettings} currentSettings
     * @param {Record<string, TtsVoiceSpec[]>} [extraVoicesByProvider]
     */
    function settingsMatchForNarration(savedSettings, currentSettings, extraVoicesByProvider = {}) {
        if (!savedSettings) return false;
        const savedProvider = findProvider(savedSettings.provider);
        if (!savedProvider) return false;
        const a = normalizeSettings(savedSettings, extraVoicesByProvider);
        const b = normalizeSettings(currentSettings, extraVoicesByProvider);
        if (a.provider !== b.provider || a.model !== b.model) return false;
        if (a.voice !== b.voice) return false;
        if (a.accent !== b.accent || a.style !== b.style) return false;
        if (a.instructions.trim() !== b.instructions.trim()) return false;
        return true;
    }

    /**
     * @param {number} charCount
     * @param {number} durationSec
     * @param {BooksSettings} settings
     */
    function estimateSpanCost(charCount, durationSec, settings) {
        const provider = findProvider(settings?.provider);
        if (!provider) return 0;
        const model = modelFor(provider.id, settings.model || provider.defaultModel);
        if (model.costPerChar > 0) return Math.max(0, charCount) * model.costPerChar;
        if (model.costPerMinute > 0) return Math.max(0, durationSec) / 60 * model.costPerMinute;
        return 0;
    }

    /** @param {AudioSpan[]} spans @param {BooksSettings} defaultSettings */
    function estimateSpansCost(spans, defaultSettings) {
        return spans.reduce((sum, span) => {
            const charCount = Math.max(0, (span.charEnd || 0) - (span.charStart || 0));
            return sum + estimateSpanCost(charCount, span.durationSec || 0, span.audioSettings || defaultSettings);
        }, 0);
    }

    /**
     * Pick a ~15-second excerpt (~42 words / up to 270 chars) near `startChar`,
     * returning VOICE_SAMPLE_TEXT when no readable text exists.
     * @param {string} text
     * @param {number} [startChar]
     */
    function extractFifteenSecondExcerpt(text, startChar = 0) {
        if (typeof text !== 'string' || !text.trim()) return VOICE_SAMPLE_TEXT;
        const safeStart = Math.max(0, Math.min(text.length, Math.floor(Number(startChar) || 0)));
        let windowText = text.slice(safeStart, safeStart + 800).replace(/\s+/g, ' ').trim();
        if (!windowText) {
            windowText = text.slice(0, 800).replace(/\s+/g, ' ').trim();
        }
        if (!windowText) return VOICE_SAMPLE_TEXT;
        const maxWords = 42;
        const maxChars = 270;
        const words = windowText.split(' ');
        if (words.length <= maxWords && windowText.length <= maxChars) return windowText;
        const rawSlice = words.slice(0, maxWords).join(' ').slice(0, maxChars);
        const sentenceEnd = Math.max(rawSlice.lastIndexOf('. '), rawSlice.lastIndexOf('? '), rawSlice.lastIndexOf('! '));
        if (sentenceEnd >= 120) {
            return rawSlice.slice(0, sentenceEnd + 1).trim();
        }
        const lastSpace = rawSlice.lastIndexOf(' ');
        const trimmed = (lastSpace > 50 ? rawSlice.slice(0, lastSpace) : rawSlice).trim();
        return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
    }

    /**
     * Split long text at paragraph, sentence, clause, or word boundaries so no
     * provider call exceeds its per-request character ceiling.
     * @param {string} text
     * @param {number} maxChars
     * @returns {string[]}
     */
    function splitForProvider(text, maxChars) {
        const clean = typeof text === 'string' ? text.trim() : '';
        if (!clean) return [];
        const limit = Math.max(120, Math.floor(maxChars));
        if (clean.length <= limit) return [clean];

        /** @type {string[]} */
        const chunks = [];
        let cursor = 0;
        while (cursor < clean.length) {
            while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++;
            if (cursor >= clean.length) break;
            if (clean.length - cursor <= limit) {
                chunks.push(clean.slice(cursor).trim());
                break;
            }
            const candidate = clean.slice(cursor, cursor + limit);
            const minBreak = Math.floor(limit * 0.45);
            let breakAt = findBoundary(candidate, /\n\s*\n/g, minBreak, true);
            if (breakAt === -1) breakAt = findBoundary(candidate, /[.!?]["')\]]*\s+/g, minBreak, true);
            if (breakAt === -1) breakAt = findBoundary(candidate, /[,;:\u2014]\s+/g, minBreak, true);
            if (breakAt === -1) breakAt = findBoundary(candidate, /\s+/g, Math.floor(limit * 0.25), false);
            if (breakAt === -1 || breakAt <= 0) breakAt = limit;
            const piece = clean.slice(cursor, cursor + breakAt).trim();
            if (piece) chunks.push(piece);
            cursor += breakAt;
        }
        return chunks;
    }

    /** @param {string} text @param {RegExp} regex @param {number} minIndex @param {boolean} keepDelimiter */
    function findBoundary(text, regex, minIndex, keepDelimiter) {
        let found = -1;
        let match;
        while ((match = regex.exec(text)) !== null) {
            const end = keepDelimiter ? match.index + match[0].trimEnd().length : match.index;
            if (end >= minIndex) found = end;
        }
        return found;
    }

    /** @param {DataView} view @param {number} start @param {number} length */
    function readAscii(view, start, length) {
        let out = '';
        for (let i = 0; i < length; i++) {
            out += String.fromCharCode(view.getUint8(start + i));
        }
        return out;
    }

    /**
     * Parse any standard RIFF/WAVE PCM-16 buffer, walking chunks explicitly
     * instead of assuming a 44-byte header.
     * @param {ArrayBuffer} buffer
     * @returns {{ sampleRate: number, channels: number, samples: Int16Array }}
     */
    function parseWavPcm16(buffer) {
        if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 44) {
            throw new Error('Invalid WAV audio: file too small');
        }
        const view = new DataView(buffer);
        if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
            throw new Error('Invalid WAV audio: missing RIFF/WAVE header');
        }
        let sampleRate = 0;
        let channels = 0;
        let audioFormat = 0;
        let bitsPerSample = 0;
        let dataStart = -1;
        let dataBytes = 0;
        let offset = 12;

        while (offset + 8 <= buffer.byteLength) {
            const chunkId = readAscii(view, offset, 4);
            const chunkSize = view.getUint32(offset + 4, true);
            const payloadStart = offset + 8;
            if (chunkId === 'fmt ' && chunkSize >= 16 && payloadStart + 16 <= buffer.byteLength) {
                audioFormat = view.getUint16(payloadStart, true);
                channels = view.getUint16(payloadStart + 2, true);
                sampleRate = view.getUint32(payloadStart + 4, true);
                bitsPerSample = view.getUint16(payloadStart + 14, true);
            } else if (chunkId === 'data') {
                dataStart = payloadStart;
                dataBytes = Math.min(chunkSize, Math.max(0, buffer.byteLength - payloadStart));
                break;
            }
            const step = 8 + chunkSize + (chunkSize % 2);
            if (step <= 8) break;
            offset += step;
        }

        if (!sampleRate || !channels) throw new Error('Invalid WAV audio: missing fmt chunk');
        if (audioFormat !== 1 || bitsPerSample !== 16) {
            throw new Error(`Unsupported WAV PCM format (format=${audioFormat}, bits=${bitsPerSample})`);
        }
        if (dataStart < 0 || dataBytes < 2) throw new Error('Invalid WAV audio: missing PCM data chunk');

        const sampleCount = Math.floor(dataBytes / 2);
        const samples = new Int16Array(sampleCount);
        for (let i = 0; i < sampleCount; i++) {
            samples[i] = view.getInt16(dataStart + i * 2, true);
        }
        return { sampleRate, channels, samples };
    }

    /**
     * Encode signed 16-bit PCM samples into an audio/mpeg Blob using cdnjs lamejs.
     * @param {Int16Array} samples
     * @param {number} sampleRate
     * @param {number} [channels]
     * @param {number} [kbps]
     */
    function encodePcm16ToMp3Blob(samples, sampleRate, channels = 1, kbps = DEFAULT_MP3_BITRATE_KBPS) {
        const lame = window.lamejs;
        if (!lame || typeof lame.Mp3Encoder !== 'function') {
            throw new Error('MP3 encoder (lamejs) is not loaded');
        }
        if (!(samples instanceof Int16Array) || samples.length === 0) {
            throw new Error('Cannot encode empty PCM audio to MP3');
        }
        const safeChannels = channels === 2 ? 2 : 1;
        const encoder = new lame.Mp3Encoder(safeChannels, sampleRate, kbps);
        const blockSize = 1152;
        /** @type {Uint8Array[]} */
        const mp3Chunks = [];

        if (safeChannels === 1) {
            for (let i = 0; i < samples.length; i += blockSize) {
                const slice = samples.subarray(i, Math.min(i + blockSize, samples.length));
                const encoded = encoder.encodeBuffer(slice);
                if (encoded.length > 0) mp3Chunks.push(new Uint8Array(encoded));
            }
        } else {
            const frames = Math.floor(samples.length / 2);
            const left = new Int16Array(blockSize);
            const right = new Int16Array(blockSize);
            for (let i = 0; i < frames; i += blockSize) {
                const count = Math.min(blockSize, frames - i);
                for (let j = 0; j < count; j++) {
                    left[j] = samples[(i + j) * 2];
                    right[j] = samples[(i + j) * 2 + 1];
                }
                const encoded = encoder.encodeBuffer(left.subarray(0, count), right.subarray(0, count));
                if (encoded.length > 0) mp3Chunks.push(new Uint8Array(encoded));
            }
        }
        const tail = encoder.flush();
        if (tail.length > 0) mp3Chunks.push(new Uint8Array(tail));
        if (mp3Chunks.length === 0) throw new Error('MP3 encoder produced no output bytes');
        return new Blob(/** @type {BlobPart[]} */ (mp3Chunks), { type: 'audio/mpeg' });
    }

    /** @param {ArrayBuffer} wavBuffer @param {number} [kbps] */
    function wavToMp3Blob(wavBuffer, kbps = DEFAULT_MP3_BITRATE_KBPS) {
        const parsed = parseWavPcm16(wavBuffer);
        return encodePcm16ToMp3Blob(parsed.samples, parsed.sampleRate, parsed.channels, kbps);
    }

    /** @param {ArrayBuffer[]} wavBuffers @param {number} [kbps] */
    function concatWavsToMp3Blob(wavBuffers, kbps = DEFAULT_MP3_BITRATE_KBPS) {
        if (!Array.isArray(wavBuffers) || wavBuffers.length === 0) {
            throw new Error('No WAV audio chunks to convert');
        }
        if (wavBuffers.length === 1) return wavToMp3Blob(wavBuffers[0], kbps);
        const parsed = wavBuffers.map(parseWavPcm16);
        const { sampleRate, channels } = parsed[0];
        const gapSamples = Math.round(sampleRate * 0.12) * channels;
        let totalSamples = 0;
        for (let i = 0; i < parsed.length; i++) {
            if (parsed[i].sampleRate !== sampleRate || parsed[i].channels !== channels) {
                throw new Error('WAV chunks have mismatched sample rate or channel count');
            }
            totalSamples += parsed[i].samples.length + (i > 0 ? gapSamples : 0);
        }
        const combined = new Int16Array(totalSamples);
        let writeOffset = 0;
        for (let i = 0; i < parsed.length; i++) {
            if (i > 0) writeOffset += gapSamples;
            combined.set(parsed[i].samples, writeOffset);
            writeOffset += parsed[i].samples.length;
        }
        return encodePcm16ToMp3Blob(combined, sampleRate, channels, kbps);
    }

    /** @param {Uint8Array} bytes */
    function stripLeadingId3v2(bytes) {
        if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
            const size = ((bytes[6] & 0x7f) << 21)
                | ((bytes[7] & 0x7f) << 14)
                | ((bytes[8] & 0x7f) << 7)
                | (bytes[9] & 0x7f);
            const total = 10 + size;
            if (total < bytes.length) return bytes.subarray(total);
        }
        return bytes;
    }

    /** @param {Uint8Array[]} chunks */
    function concatMp3ChunksToBlob(chunks) {
        if (!Array.isArray(chunks) || chunks.length === 0) {
            throw new Error('Provider returned no MP3 audio chunks');
        }
        const parts = chunks.map((chunk, index) => (index === 0 ? chunk : stripLeadingId3v2(chunk)));
        return new Blob(/** @type {BlobPart[]} */ (parts), { type: 'audio/mpeg' });
    }

    /**
     * Merge ordered span MP3 Blobs into one contiguous audio/mpeg download,
     * stripping redundant ID3v2 headers from subsequent spans.
     * @param {Blob[]} blobs
     * @returns {Promise<Blob>}
     */
    async function mergeMp3Blobs(blobs) {
        if (!Array.isArray(blobs) || blobs.length === 0) {
            throw new Error('No MP3 audio spans to merge');
        }
        /** @type {Uint8Array[]} */
        const chunks = [];
        for (const blob of blobs) {
            chunks.push(new Uint8Array(await blob.arrayBuffer()));
        }
        return concatMp3ChunksToBlob(chunks);
    }

    /** @param {string} base64 */
    function base64ToUint8Array(base64) {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

    /**
     * Parse provider error bodies safely so HTML proxy error pages never throw
     * raw JSON.parse crashes.
     * @param {Response} response
     * @param {string} providerLabel
     */
    async function readHttpErrorMessage(response, providerLabel) {
        const raw = await response.text().catch(() => '');
        const trimmed = raw.trim();
        let detail = '';
        if (trimmed) {
            try {
                const parsed = JSON.parse(trimmed);
                if (typeof parsed?.error?.message === 'string') detail = parsed.error.message.trim();
                else if (typeof parsed?.detail?.message === 'string') detail = parsed.detail.message.trim();
                else if (typeof parsed?.detail === 'string') detail = parsed.detail.trim();
                else if (typeof parsed?.message === 'string') detail = parsed.message.trim();
                else if (typeof parsed?.error === 'string') detail = parsed.error.trim();
            } catch (_ignoreJson) {
                const plain = trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                detail = plain.slice(0, 240);
            }
        }
        return detail
            ? `${providerLabel}: ${detail} (HTTP ${response.status})`
            : `${providerLabel} API error (HTTP ${response.status})`;
    }

    /** @param {any} data */
    function extractGeminiWavBytes(data) {
        if (data?.error) {
            const msg = typeof data.error?.message === 'string' ? data.error.message : JSON.stringify(data.error);
            throw new Error(`Gemini TTS error: ${msg}`);
        }
        if (data?.status && data.status !== 'completed') {
            throw new Error(`Gemini TTS did not complete (status: ${data.status})`);
        }
        const steps = Array.isArray(data?.steps) ? data.steps : (Array.isArray(data?.outputs) ? data.outputs : []);
        for (const step of steps) {
            if (!step || typeof step !== 'object') continue;
            if (step.type === 'audio' && typeof step.data === 'string' && step.data) {
                return base64ToUint8Array(step.data).buffer;
            }
            const content = Array.isArray(step.content) ? step.content : [];
            for (const item of content) {
                if (item && item.type === 'audio' && typeof item.data === 'string' && item.data) {
                    return base64ToUint8Array(item.data).buffer;
                }
            }
        }
        throw new Error('Gemini TTS response contained no audio block');
    }

    /**
     * @param {string} apiKey
     * @param {string} chunk
     * @param {BooksSettings} settings
     * @param {string} voiceId
     * @param {AbortSignal | null | undefined} signal
     * @returns {Promise<ArrayBuffer>}
     */
    async function fetchGeminiWavChunk(apiKey, chunk, settings, voiceId, signal) {
        const style = narrationInstructions(settings);
        /** @type {Record<string, any>} */
        const contentItem = { type: 'text', text: chunk };
        if (style) {
            contentItem.annotations = [{ type: 'speech_metadata', style }];
        }
        const payload = {
            model: settings.model,
            input: [{ type: 'user_input', content: [contentItem] }],
            response_format: { type: 'audio', mime_type: 'audio/wav' },
            generation_config: { speech_config: [{ voice: voiceId }] }
        };
        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
            method: 'POST',
            headers: {
                'x-goog-api-key': apiKey,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload),
            signal: signal || undefined
        });
        if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'Gemini TTS'));
        const data = await response.json();
        return extractGeminiWavBytes(data);
    }

    /**
     * Synthesize arbitrary-length text with Gemini 3.8 TTS and return one
     * audio/mpeg Blob converted from WAV in-browser.
     * @param {string} text
     * @param {BooksSettings} settings
     * @param {{ apiKey?: string | null, signal?: AbortSignal | null, voiceOverride?: string, extraVoicesByProvider?: Record<string, TtsVoiceSpec[]>, onProgress?: (message: string) => void }} [options]
     */
    async function synthesizeToMp3(text, settings, options = {}) {
        const startedAt = Date.now();
        const normalized = normalizeSettings(settings, options.extraVoicesByProvider);
        const provider = requireProvider(normalized.provider);
        const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
        if (!apiKey) {
            throw new Error(`${provider.label} API key not configured`);
        }
        const voiceId = (options.voiceOverride && options.voiceOverride.trim()) || normalized.voice;
        const chunks = splitForProvider(text, provider.maxCharsPerRequest);
        if (chunks.length === 0) throw new Error('No text to synthesize');
        const signal = options.signal || null;
        const onProgress = options.onProgress;

        /** @type {ArrayBuffer[]} */
        const wavs = [];
        for (let i = 0; i < chunks.length; i++) {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            onProgress?.(chunks.length > 1 ? `Generating Gemini part ${i + 1}/${chunks.length}...` : 'Generating via Gemini...');
            wavs.push(await fetchGeminiWavChunk(apiKey, chunks[i], normalized, voiceId, signal));
        }
        onProgress?.('Converting WAV -> MP3...');
        const blob = concatWavsToMp3Blob(wavs);
        if (!blob || blob.size === 0) {
            throw new Error(`${provider.label} produced empty MP3 audio`);
        }
        return {
            blob,
            mimeType: 'audio/mpeg',
            convertedFrom: /** @type {'wav'} */ ('wav'),
            chunks: chunks.length,
            elapsedMs: Date.now() - startedAt
        };
    }

    /** @param {string | null | undefined} value @returns {TtsVoiceGender | undefined} */
    function normalizeVoiceGender(value) {
        const clean = typeof value === 'string' ? value.trim().toLowerCase() : '';
        if (clean === 'male' || clean === 'female' || clean === 'neutral') return clean;
        return undefined;
    }

    /**
     * Fetch Gemini's Voice Library catalog with optional locale, accent, and
     * gender filters (GET /v1beta/voices).
     * @param {TtsProviderId} providerId
     * @param {string} apiKey
     * @param {{ accentFilter?: string, languageCode?: string, genderFilter?: string, signal?: AbortSignal | null }} [options]
     * @returns {Promise<TtsVoiceSpec[]>}
     */
    async function fetchProviderVoices(providerId, apiKey, options = {}) {
        const provider = requireProvider(providerId);
        const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
        if (!cleanKey) throw new Error(`${provider.label} API key not configured`);

        /** @type {TtsVoiceSpec[]} */
        const collected = [];
        const seen = new Set();
        /** @param {TtsVoiceSpec} voice */
        const addVoice = voice => {
            if (!voice.id || seen.has(voice.id)) return;
            seen.add(voice.id);
            collected.push(voice);
        };

        const params = new URLSearchParams();
        params.set('page_size', '200');
        const languageCode = typeof options.languageCode === 'string' ? options.languageCode.trim() : '';
        const accentFilter = typeof options.accentFilter === 'string' ? options.accentFilter.trim() : '';
        const genderFilter = normalizeVoiceGender(options.genderFilter);
        if (languageCode) params.append('language_code', languageCode);
        if (accentFilter) params.append('accent', accentFilter);
        if (genderFilter) params.append('gender', genderFilter);

        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/voices?${params.toString()}`, {
            method: 'GET',
            headers: { 'x-goog-api-key': cleanKey },
            signal: options.signal || undefined
        });
        if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'Gemini Voices'));
        const data = await response.json();
        for (const item of data?.voices || []) {
            const id = item?.id || item?.name;
            if (!id) continue;
            const display = String(item.display_name || item.displayName || id);
            const gender = normalizeVoiceGender(item.gender);
            const genderTag = gender === 'male' ? 'M' : (gender === 'female' ? 'F' : '');
            const locale = String(item.language_code || item.languageCode || '').trim();
            const accentName = String(item.accent || '').trim();
            const accent = accentName || locale || 'API';
            const meta = [accent, genderTag].filter(Boolean).join(', ');
            const descParts = [
                item.prompted?.input,
                item.description,
                item.persona,
                item.pitch ? `${item.pitch} pitch` : '',
                locale && locale !== accent ? locale : ''
            ].filter(v => typeof v === 'string' && v.trim());
            const source = String(item.type || '').toLowerCase() === 'prompted' ? 'designed' : 'api';
            addVoice({
                id: String(id),
                label: meta ? `${display} (${meta})` : display,
                accent,
                ...(gender ? { gender } : {}),
                description: descParts.join(' · ') || 'Gemini voice',
                source
            });
        }
        return collected;
    }

    /**
     * Create a persistent prompted voice in Gemini Voice Design (POST /v1beta/voices)
     * and return both its voice descriptor and any encoded MP3 preview returned by Google.
     * @param {string} apiKey
     * @param {{ displayName: string, languageCode: string, gender: string, prompt: string, model?: string }} config
     * @returns {Promise<{ voice: TtsVoiceSpec, sampleBlob: Blob | null }>}
     */
    async function createGeminiPromptedVoice(apiKey, config) {
        const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
        if (!cleanKey) throw new Error('Gemini API key not configured');
        const displayName = (config.displayName || '').trim();
        const prompt = (config.prompt || '').trim();
        if (!displayName) throw new Error('Enter a name for the designed voice.');
        if (!prompt) throw new Error('Describe the voice accent, age, and tone.');
        const model = config.model && config.model.startsWith('gemini-') ? config.model : 'gemini-3.8-flash-tts';
        const languageCode = (config.languageCode || 'en-GB').trim();
        const gender = (config.gender || 'female').trim();

        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/voices', {
            method: 'POST',
            headers: {
                'x-goog-api-key': cleanKey,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                store: true,
                voice: {
                    model,
                    type: 'prompted',
                    display_name: displayName,
                    gender,
                    language_code: languageCode,
                    prompted: { input: prompt }
                }
            })
        });
        if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'Gemini Voice Design'));
        const data = await response.json();
        const id = data?.id || data?.voice?.id || data?.name || data?.voice?.name;
        if (typeof id !== 'string' || !id) {
            throw new Error('Gemini Voice Design did not return a voice ID');
        }
        const rawSampleB64 = data?.sample_audio?.data || data?.voice?.sample_audio?.data;
        const sampleBlob = typeof rawSampleB64 === 'string' && rawSampleB64
            ? wavToMp3Blob(base64ToUint8Array(rawSampleB64).buffer)
            : null;
        const parsedGender = normalizeVoiceGender(gender);
        const genderTag = parsedGender === 'male' ? 'M' : (parsedGender === 'female' ? 'F' : '');
        return {
            voice: {
                id,
                label: genderTag ? `${displayName} (${languageCode}, ${genderTag})` : `${displayName} (${languageCode})`,
                accent: languageCode,
                ...(parsedGender ? { gender: parsedGender } : {}),
                description: prompt,
                source: 'designed'
            },
            sampleBlob
        };
    }

    return {
        providers,
        findProvider,
        requireProvider,
        modelsForProvider,
        modelFor,
        voicesForProvider,
        voiceFor,
        accentFor,
        styleFor,
        supportsInstructions,
        apiKeyProviderFor,
        spanBudgetFor,
        normalizeSettings,
        narrationInstructions,
        settingsSummary,
        settingsMatchForNarration,
        estimateSpanCost,
        estimateSpansCost,
        mergeMp3Blobs,
        extractFifteenSecondExcerpt,
        splitForProvider,
        parseWavPcm16,
        encodePcm16ToMp3Blob,
        wavToMp3Blob,
        concatWavsToMp3Blob,
        synthesizeToMp3,
        fetchProviderVoices,
        createGeminiPromptedVoice
    };
})();

window.BooksTts = BooksTts;
