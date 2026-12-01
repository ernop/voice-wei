// @ts-check
// Books narration: six phone-ready TTS providers (five CORS-direct cloud PAYG
// APIs plus on-device Kokoro-82M), saved narration settings, remote voice
// catalog / Gemini Voice Design, browser-side WAV/PCM -> MP3 encoding via
// lamejs, and 1-minute audition excerpts.

/**
 * @typedef {'gemini' | 'elevenlabs' | 'inworld' | 'deepgram' | 'cartesia' | 'kokoro'} TtsProviderId
 * @typedef {'gemini' | 'elevenlabs' | 'inworld' | 'deepgram' | 'cartesia'} TtsApiKeyProvider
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
 * @property {TtsApiKeyProvider | null} apiKeyProvider
 * @property {string} keyUrl
 * @property {string} keyHint
 * @property {string} keyPlaceholder
 * @property {'wav' | 'mp3' | 'pcm'} outputSource
 * @property {number} maxCharsPerRequest
 * @property {TtsSpanBudget} spanBudget
 * @property {boolean} supportsVoiceDesign
 * @property {boolean} supportsCatalogFetch
 * @property {boolean} supportsCustomVoiceId
 * @property {string} defaultModel
 * @property {string} defaultVoice
 * @property {TtsModelSpec[]} models
 * @property {TtsVoiceSpec[]} voices
 *
 * @typedef {Object} BooksSettings
 * @property {TtsProviderId} provider
 * @property {string} model
 * @property {string} voice
 * @property {string} customVoiceId
 * @property {number} speed
 * @property {string} accent
 * @property {string} style
 * @property {string} instructions
 * @property {boolean} speakAiAnswers
 */

/** @type {TtsProviderSpec[]} */
const TTS_PROVIDERS = [
    {
        id: 'gemini',
        label: 'Gemini 3.8 Flash TTS',
        shortLabel: 'Gemini 3.8',
        summary: '132 accents + Voice Design · free tier in AI Studio or ~$0.81/hr PAYG · WAV converted to MP3 in browser',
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
        supportsCustomVoiceId: true,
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
    },
    {
        id: 'elevenlabs',
        label: 'ElevenLabs v4',
        shortLabel: 'ElevenLabs',
        summary: 'Thousands of real regional accents via Voice Library · PAYG prepaid credits · native MP3',
        requiresApiKey: true,
        apiKeyProvider: 'elevenlabs',
        keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
        keyHint: 'ElevenLabs API key (Pay As You Go credits, no annual sub)',
        keyPlaceholder: 'sk_...',
        outputSource: 'mp3',
        maxCharsPerRequest: 4000,
        spanBudget: { firstChars: 1200, steadyChars: 3400, maxChars: 4000, maxTokens: 1600 },
        supportsVoiceDesign: false,
        supportsCatalogFetch: true,
        supportsCustomVoiceId: true,
        defaultModel: 'eleven_v4_turbo',
        defaultVoice: 'JBFqnCBsd6RMkjVDRZzb',
        models: [
            {
                id: 'eleven_v4_turbo',
                label: 'Eleven v4 Turbo',
                price: '$40 / 1M chars (~$2.16/hr) · fast + inline [tags]',
                costPerMinute: 0,
                costPerChar: 40 / 1000000,
                supportsInstructions: true
            },
            {
                id: 'eleven_v4',
                label: 'Eleven v4',
                price: '$80 / 1M chars (~$4.32/hr) · flagship + inline [tags]',
                costPerMinute: 0,
                costPerChar: 80 / 1000000,
                supportsInstructions: true
            },
            {
                id: 'eleven_flash_v2_5',
                label: 'Flash v2.5',
                price: '$40 / 1M chars (~$2.16/hr) · ultra-low latency, no tags',
                costPerMinute: 0,
                costPerChar: 40 / 1000000,
                supportsInstructions: false
            }
        ],
        voices: [
            { id: 'JBFqnCBsd6RMkjVDRZzb', label: 'George (British)', accent: 'British', gender: 'male', description: 'Warm, slightly raspy British storyteller.', source: 'curated' },
            { id: 'Xb7hH8MSUJpSbSDYk0k2', label: 'Alice (British)', accent: 'British', gender: 'female', description: 'Clear, confident British narrator.', source: 'curated' },
            { id: 'onwK4e9ZLuTAKqWW03F9', label: 'Daniel (British)', accent: 'British', gender: 'male', description: 'Deep, authoritative British voice.', source: 'curated' },
            { id: 'pFZP5JQG7iQjIQuC4Bku', label: 'Lily (British)', accent: 'British', gender: 'female', description: 'Velvety British audiobook voice.', source: 'curated' },
            { id: 'IKne3meq5aSn9XLyUdCD', label: 'Charlie (Australian)', accent: 'Australian', gender: 'male', description: 'Casual, natural Australian voice.', source: 'curated' },
            { id: 'N2lVS1w4EtoT3dr4eOWO', label: 'Callum (Transatlantic)', accent: 'Transatlantic', gender: 'male', description: 'Intense mid-Atlantic storyteller.', source: 'curated' },
            { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Sarah (American)', accent: 'American', gender: 'female', description: 'Soft, clear American narrator.', source: 'curated' },
            { id: 'XrExE9yKIg1WjnnlVkGX', label: 'Matilda (American)', accent: 'American', gender: 'female', description: 'Warm American audiobook voice.', source: 'curated' },
            { id: 'TX3LPaxmHKxFdv7VOQHJ', label: 'Liam (American)', accent: 'American', gender: 'male', description: 'Articulate, neutral American voice.', source: 'curated' }
        ]
    },
    {
        id: 'inworld',
        label: 'Inworld TTS-2',
        shortLabel: 'Inworld',
        summary: '200+ langs/dialects + [say ...] accent/mood steering · On-Demand $0/mo base · native MP3',
        requiresApiKey: true,
        apiKeyProvider: 'inworld',
        keyUrl: 'https://platform.inworld.ai/',
        keyHint: 'Inworld Basic API key (On-Demand PAYG, $0/mo base)',
        keyPlaceholder: 'Base64 Basic key...',
        outputSource: 'mp3',
        maxCharsPerRequest: 1800,
        spanBudget: { firstChars: 1000, steadyChars: 1750, maxChars: 1800, maxTokens: 1200 },
        supportsVoiceDesign: false,
        supportsCatalogFetch: true,
        supportsCustomVoiceId: true,
        defaultModel: 'inworld-tts-2',
        defaultVoice: 'Edward',
        models: [
            {
                id: 'inworld-tts-2',
                label: 'Inworld TTS-2',
                price: '$25 / 1M chars (~$1.35/hr) · supports [say ...] direction',
                costPerMinute: 0,
                costPerChar: 25 / 1000000,
                supportsInstructions: true
            },
            {
                id: 'inworld-tts-2-flash',
                label: 'Inworld TTS-2 Flash',
                price: '$15 / 1M chars (~$0.81/hr) · fast, ignores tags',
                costPerMinute: 0,
                costPerChar: 15 / 1000000,
                supportsInstructions: false
            }
        ],
        voices: [
            { id: 'Edward', label: 'Edward', accent: 'Steerable', gender: 'male', description: 'Measured male voice; takes [say ...] accent cues.', source: 'curated' },
            { id: 'Sarah', label: 'Sarah', accent: 'Steerable', gender: 'female', description: 'Warm, clear female narrator.', source: 'curated' },
            { id: 'Ashley', label: 'Ashley', accent: 'Steerable', gender: 'female', description: 'Expressive conversational female voice.', source: 'curated' },
            { id: 'Dennis', label: 'Dennis', accent: 'Steerable', gender: 'male', description: 'Steady, rich male voice.', source: 'curated' },
            { id: 'Chloe', label: 'Chloe', accent: 'Steerable', gender: 'female', description: 'Bright, nimble narrator.', source: 'curated' },
            { id: 'Alex', label: 'Alex', accent: 'Steerable', gender: 'male', description: 'Balanced, engaging narrator.', source: 'curated' },
            { id: 'Olivia', label: 'Olivia', accent: 'Steerable', gender: 'female', description: 'Gentle, attentive storyteller.', source: 'curated' },
            { id: 'Marcus', label: 'Marcus', accent: 'Steerable', gender: 'male', description: 'Deep, authoritative non-fiction voice.', source: 'curated' }
        ]
    },
    {
        id: 'deepgram',
        label: 'Deepgram Aura-2',
        shortLabel: 'Deepgram',
        summary: 'Native British/Australian/American voices · $30/1M chars PAYG · native MP3',
        requiresApiKey: true,
        apiKeyProvider: 'deepgram',
        keyUrl: 'https://console.deepgram.com/',
        keyHint: 'Deepgram API key (PAYG, $200 starter credit)',
        keyPlaceholder: 'dg...',
        outputSource: 'mp3',
        maxCharsPerRequest: 1800,
        spanBudget: { firstChars: 1000, steadyChars: 1750, maxChars: 1800, maxTokens: 1200 },
        supportsVoiceDesign: false,
        supportsCatalogFetch: false,
        supportsCustomVoiceId: true,
        defaultModel: 'aura-2',
        defaultVoice: 'aura-2-draco-en',
        models: [
            {
                id: 'aura-2',
                label: 'Aura-2 English',
                price: '$30 / 1M chars (~$1.62/hr) · accent chosen by voice',
                costPerMinute: 0,
                costPerChar: 30 / 1000000,
                supportsInstructions: false
            }
        ],
        voices: [
            { id: 'aura-2-draco-en', label: 'Draco (British)', accent: 'British', gender: 'male', description: 'Warm, approachable British baritone.', source: 'curated' },
            { id: 'aura-2-pandora-en', label: 'Pandora (British)', accent: 'British', gender: 'female', description: 'Smooth, calm, melodic British narrator.', source: 'curated' },
            { id: 'aura-2-hyperion-en', label: 'Hyperion (Australian)', accent: 'Australian', gender: 'male', description: 'Warm, caring Australian voice.', source: 'curated' },
            { id: 'aura-2-thalia-en', label: 'Thalia (American)', accent: 'American', gender: 'female', description: 'Clear, energetic American voice.', source: 'curated' },
            { id: 'aura-2-andromeda-en', label: 'Andromeda (American)', accent: 'American', gender: 'female', description: 'Expressive, casual American voice.', source: 'curated' },
            { id: 'aura-2-helena-en', label: 'Helena (American)', accent: 'American', gender: 'female', description: 'Caring, natural American narrator.', source: 'curated' },
            { id: 'aura-2-apollo-en', label: 'Apollo (American)', accent: 'American', gender: 'male', description: 'Confident, conversational American voice.', source: 'curated' },
            { id: 'aura-2-arcas-en', label: 'Arcas (American)', accent: 'American', gender: 'male', description: 'Smooth, natural American voice.', source: 'curated' },
            { id: 'aura-2-aries-en', label: 'Aries (American)', accent: 'American', gender: 'male', description: 'Warm, authoritative American voice.', source: 'curated' },
            { id: 'aura-2-orpheus-en', label: 'Orpheus (American)', accent: 'American', gender: 'male', description: 'Trustworthy, clear narrator.', source: 'curated' }
        ]
    },
    {
        id: 'cartesia',
        label: 'Cartesia Sonic 3.6',
        shortLabel: 'Cartesia',
        summary: '44 languages + low-latency Sonic voices · PAYG credits · native MP3',
        requiresApiKey: true,
        apiKeyProvider: 'cartesia',
        keyUrl: 'https://play.cartesia.ai/keys',
        keyHint: 'Cartesia API key (20k free credits/mo, PAYG packs)',
        keyPlaceholder: 'sk_car_...',
        outputSource: 'mp3',
        maxCharsPerRequest: 3500,
        spanBudget: { firstChars: 1200, steadyChars: 3200, maxChars: 3500, maxTokens: 1600 },
        supportsVoiceDesign: false,
        supportsCatalogFetch: true,
        supportsCustomVoiceId: true,
        defaultModel: 'sonic-3.6',
        defaultVoice: '694f9389-aac1-45b6-b726-9d9369183238',
        models: [
            {
                id: 'sonic-3.6',
                label: 'Sonic 3.6',
                price: '~$49 / 1M chars (~$2.65/hr) · latest expressive model',
                costPerMinute: 0,
                costPerChar: 49 / 1000000,
                supportsInstructions: false
            },
            {
                id: 'sonic-3',
                label: 'Sonic 3',
                price: '~$49 / 1M chars (~$2.65/hr)',
                costPerMinute: 0,
                costPerChar: 49 / 1000000,
                supportsInstructions: false
            }
        ],
        voices: [
            { id: '694f9389-aac1-45b6-b726-9d9369183238', label: 'Classy British Man', accent: 'British', gender: 'male', description: 'Poised British narrator.', source: 'curated' },
            { id: 'f146dcec-e481-45be-8ad2-96e1e40e7f32', label: 'Reading Man (American)', accent: 'American', gender: 'male', description: 'Steady audiobook narrator.', source: 'curated' },
            { id: 'a0e99841-438c-4a64-b679-ae501e7d6091', label: 'Barbershop Man (American)', accent: 'American', gender: 'male', description: 'Warm, friendly baritone.', source: 'curated' }
        ]
    },
    {
        id: 'kokoro',
        label: 'On-phone Kokoro-82M (Local)',
        shortLabel: 'Kokoro (Phone)',
        summary: 'Runs directly in this browser (WebGPU/WASM) · Free, offline after ~92 MB one-time download · US & British',
        requiresApiKey: false,
        apiKeyProvider: null,
        keyUrl: '',
        keyHint: 'No API key required; runs locally on your phone or computer',
        keyPlaceholder: '',
        outputSource: 'pcm',
        maxCharsPerRequest: 450,
        spanBudget: { firstChars: 320, steadyChars: 440, maxChars: 450, maxTokens: 600 },
        supportsVoiceDesign: false,
        supportsCatalogFetch: false,
        supportsCustomVoiceId: false,
        defaultModel: 'kokoro-82m-q8',
        defaultVoice: 'bm_george',
        models: [
            {
                id: 'kokoro-82m-q8',
                label: 'Kokoro-82M q8 (On-device)',
                price: 'Free · ~92 MB one-time download cached in browser',
                costPerMinute: 0,
                costPerChar: 0,
                supportsInstructions: false
            }
        ],
        voices: [
            { id: 'bm_george', label: 'George (British M)', accent: 'British', gender: 'male', description: 'Clear British male audiobook voice.', source: 'curated' },
            { id: 'bf_emma', label: 'Emma (British F)', accent: 'British', gender: 'female', description: 'Natural British female narrator.', source: 'curated' },
            { id: 'bf_isabella', label: 'Isabella (British F)', accent: 'British', gender: 'female', description: 'Warm British female voice.', source: 'curated' },
            { id: 'bm_fable', label: 'Fable (British M)', accent: 'British', gender: 'male', description: 'Expressive British storyteller.', source: 'curated' },
            { id: 'bm_daniel', label: 'Daniel (British M)', accent: 'British', gender: 'male', description: 'Measured British male voice.', source: 'curated' },
            { id: 'bm_lewis', label: 'Lewis (British M)', accent: 'British', gender: 'male', description: 'Crisp British male voice.', source: 'curated' },
            { id: 'bf_alice', label: 'Alice (British F)', accent: 'British', gender: 'female', description: 'Bright British female voice.', source: 'curated' },
            { id: 'bf_lily', label: 'Lily (British F)', accent: 'British', gender: 'female', description: 'Gentle British female voice.', source: 'curated' },
            { id: 'af_heart', label: 'Heart (American F)', accent: 'American', gender: 'female', description: 'Kokoro flagship American female voice.', source: 'curated' },
            { id: 'af_bella', label: 'Bella (American F)', accent: 'American', gender: 'female', description: 'Top-rated warm American female voice.', source: 'curated' },
            { id: 'af_sarah', label: 'Sarah (American F)', accent: 'American', gender: 'female', description: 'Calm, even American narrator.', source: 'curated' },
            { id: 'af_nicole', label: 'Nicole (American F)', accent: 'American', gender: 'female', description: 'Intimate, close-mic narrator.', source: 'curated' },
            { id: 'af_nova', label: 'Nova (American F)', accent: 'American', gender: 'female', description: 'Friendly American female voice.', source: 'curated' },
            { id: 'af_sky', label: 'Sky (American F)', accent: 'American', gender: 'female', description: 'Light, crisp American voice.', source: 'curated' },
            { id: 'af_aoede', label: 'Aoede (American F)', accent: 'American', gender: 'female', description: 'Balanced American female voice.', source: 'curated' },
            { id: 'af_alloy', label: 'Alloy (American F)', accent: 'American', gender: 'female', description: 'Neutral American female voice.', source: 'curated' },
            { id: 'af_jessica', label: 'Jessica (American F)', accent: 'American', gender: 'female', description: 'Conversational American voice.', source: 'curated' },
            { id: 'af_kore', label: 'Kore (American F)', accent: 'American', gender: 'female', description: 'Clear American female voice.', source: 'curated' },
            { id: 'af_river', label: 'River (American F)', accent: 'American', gender: 'female', description: 'Soft American female voice.', source: 'curated' },
            { id: 'am_michael', label: 'Michael (American M)', accent: 'American', gender: 'male', description: 'Steady, natural American baritone.', source: 'curated' },
            { id: 'am_fenrir', label: 'Fenrir (American M)', accent: 'American', gender: 'male', description: 'Rich American male voice.', source: 'curated' },
            { id: 'am_puck', label: 'Puck (American M)', accent: 'American', gender: 'male', description: 'Energetic American male voice.', source: 'curated' },
            { id: 'am_adam', label: 'Adam (American M)', accent: 'American', gender: 'male', description: 'Classic American male narrator.', source: 'curated' },
            { id: 'am_echo', label: 'Echo (American M)', accent: 'American', gender: 'male', description: 'Articulate American male voice.', source: 'curated' },
            { id: 'am_eric', label: 'Eric (American M)', accent: 'American', gender: 'male', description: 'Casual American male voice.', source: 'curated' },
            { id: 'am_liam', label: 'Liam (American M)', accent: 'American', gender: 'male', description: 'Modern American male voice.', source: 'curated' },
            { id: 'am_onyx', label: 'Onyx (American M)', accent: 'American', gender: 'male', description: 'Deep American male voice.', source: 'curated' },
            { id: 'am_santa', label: 'Santa (American M)', accent: 'American', gender: 'male', description: 'Jovial deep storyteller voice.', source: 'curated' }
        ]
    }
];

const TTS_ACCENTS = [
    { id: 'default', label: 'Default', shortLabel: 'Default', instruction: '', promptTag: '' },
    { id: 'american', label: 'American English', shortLabel: 'American', instruction: 'Use a natural American English accent.', promptTag: 'American accent' },
    { id: 'british', label: 'British English', shortLabel: 'British', instruction: 'Use a natural British RP English accent.', promptTag: 'British accent' },
    { id: 'scottish', label: 'Scottish English', shortLabel: 'Scottish', instruction: 'Use a natural Scottish English accent.', promptTag: 'Scottish accent' },
    { id: 'irish', label: 'Irish English', shortLabel: 'Irish', instruction: 'Use a natural Irish English accent.', promptTag: 'Irish accent' },
    { id: 'welsh', label: 'Welsh English', shortLabel: 'Welsh', instruction: 'Use a natural Welsh English accent.', promptTag: 'Welsh accent' },
    { id: 'australian', label: 'Australian English', shortLabel: 'Australian', instruction: 'Use a natural Australian English accent.', promptTag: 'Australian accent' },
    { id: 'new-zealand', label: 'New Zealand English', shortLabel: 'New Zealand', instruction: 'Use a natural New Zealand English accent.', promptTag: 'New Zealand accent' },
    { id: 'canadian', label: 'Canadian English', shortLabel: 'Canadian', instruction: 'Use a natural Canadian English accent.', promptTag: 'Canadian accent' },
    { id: 'indian', label: 'Indian English', shortLabel: 'Indian', instruction: 'Use a natural Indian English accent.', promptTag: 'Indian English accent' },
    { id: 'singaporean', label: 'Singaporean English', shortLabel: 'Singaporean', instruction: 'Use a natural Singaporean English accent.', promptTag: 'Singaporean accent' },
    { id: 'new-york', label: 'New York English', shortLabel: 'New York', instruction: 'Use a light New York English accent.', promptTag: 'New York accent' },
    { id: 'southern-us', label: 'Southern US English', shortLabel: 'Southern US', instruction: 'Use a light Southern US English accent.', promptTag: 'Southern US accent' },
    { id: 'french-english', label: 'French-accented English', shortLabel: 'French', instruction: 'Speak English with a gentle French accent.', promptTag: 'French accent' },
    { id: 'german-english', label: 'German-accented English', shortLabel: 'German', instruction: 'Speak English with a gentle German accent.', promptTag: 'German accent' },
    { id: 'south-african', label: 'South African English', shortLabel: 'South African', instruction: 'Use a natural South African English accent.', promptTag: 'South African accent' }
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

const VOICE_SAMPLE_TEXT = 'It was a dark and stormy night. The datacenter was centrally located in the data plains of Torrenthia, humming along as usual, blotting out the sound of scraping from beneath.';

const AUDITION_PASSAGE_TEXT = [
    'At seven minutes past midnight, the ferry cleared the breakwater and slid into open water. On the upper deck, Clara pulled her wool coat tighter and checked the brass barometer bolted beside the wheelhouse door. Dropping fast.',
    '"You hear that?" she asked the captain, raising her voice over the diesel hum. "Every gull in the harbor went quiet twenty minutes ago."',
    'The old man did not look up from his chart. With one thumb he traced the narrow channel between Black Rock and the outer shoal, where the tide turned twice as hard as the almanac promised. "Sea knows the weather before the wireless does," he said calmly. "Keep your boots on, keep your lantern dry, and tell the passengers downstairs there is hot tea in the galley until we make the point."'
].join(' ');

const KOKORO_MODULE_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm';
const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const CARTESIA_API_VERSION = '2026-08-14';
const DEFAULT_MP3_BITRATE_KBPS = 96;

/** @type {Readonly<BooksSettings>} */
const BOOKS_SETTINGS_DEFAULTS = Object.freeze({
    provider: 'gemini',
    model: 'gemini-3.8-flash-tts',
    voice: 'Kore',
    customVoiceId: '',
    speed: 1,
    accent: 'default',
    style: 'audiobook',
    instructions: '',
    speakAiAnswers: false
});
const BOOKS_SETTINGS_KEYS = Object.keys(BOOKS_SETTINGS_DEFAULTS);

const BooksTts = (function () {
    'use strict';

    /** @type {(() => Promise<any>) | null} */
    let kokoroModuleLoaderOverride = null;
    /** @type {Map<string, Promise<any>>} */
    const kokoroInstancePromises = new Map();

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
        const provider = findProvider(raw.provider)?.id || defaults.provider;
        const providerSpec = requireProvider(provider);
        const modelMatchesProvider = providerSpec.models.some(item => item.id === raw.model);
        const model = modelMatchesProvider
            ? /** @type {string} */ (raw.model)
            : providerSpec.defaultModel;
        const voices = voicesForProvider(provider, extraVoicesByProvider);
        const curatedElsewhere = typeof raw.voice === 'string'
            && TTS_PROVIDERS.some(p => p.id !== provider && p.voices.some(v => v.id === raw.voice));
        const allowUnlistedVoice = (providerSpec.supportsCatalogFetch || providerSpec.supportsVoiceDesign || providerSpec.supportsCustomVoiceId)
            && typeof raw.voice === 'string'
            && raw.voice.trim() !== ''
            && raw.provider === provider
            && modelMatchesProvider
            && !curatedElsewhere;
        const voice = (voices.some(item => item.id === raw.voice) || allowUnlistedVoice)
            ? /** @type {string} */ (raw.voice).trim()
            : (voices.some(item => item.id === providerSpec.defaultVoice) ? providerSpec.defaultVoice : voices[0].id);
        const customVoiceId = providerSpec.supportsCustomVoiceId && typeof raw.customVoiceId === 'string'
            ? raw.customVoiceId.trim()
            : '';
        const speed = Number.isFinite(raw.speed) ? Math.max(0.25, Math.min(4, Number(raw.speed))) : defaults.speed;
        return {
            provider,
            model,
            voice,
            customVoiceId,
            speed,
            accent: TTS_ACCENTS.some(item => item.id === raw.accent) ? /** @type {string} */ (raw.accent) : defaults.accent,
            style: TTS_STYLES.some(item => item.id === raw.style) ? /** @type {string} */ (raw.style) : defaults.style,
            instructions: typeof raw.instructions === 'string' ? raw.instructions : defaults.instructions,
            speakAiAnswers: Boolean(raw.speakAiAnswers)
        };
    }

    /** @param {BooksSettings} settings */
    function effectiveVoiceId(settings) {
        const custom = typeof settings.customVoiceId === 'string' ? settings.customVoiceId.trim() : '';
        return custom || settings.voice;
    }

    /** @param {BooksSettings} settings */
    function narrationInstructions(settings) {
        if (!supportsInstructions(settings.provider, settings.model)) return '';
        const accent = TTS_ACCENTS.find(item => item.id === settings.accent)?.instruction || '';
        const style = TTS_STYLES.find(item => item.id === settings.style)?.instruction || '';
        const speedNote = settings.provider === 'gemini' && Math.abs((settings.speed || 1) - 1) >= 0.05
            ? `Speak at ${formatSpeed(settings.speed)}x pace.`
            : '';
        const custom = (settings.instructions || '').trim();
        return [accent, style, speedNote, custom].filter(Boolean).join(' ');
    }

    /** @param {BooksSettings} settings */
    function inlinePromptTags(settings) {
        if (!supportsInstructions(settings.provider, settings.model)) return '';
        const accent = TTS_ACCENTS.find(item => item.id === settings.accent)?.promptTag || '';
        const style = TTS_STYLES.find(item => item.id === settings.style)?.promptTag || '';
        const custom = (settings.instructions || '').trim();
        return [accent, style, custom].filter(Boolean).join('; ');
    }

    /** @param {number} value */
    function formatSpeed(value) {
        return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
    }

    /**
     * @param {any} settings
     * @param {Record<string, TtsVoiceSpec[]>} [extraVoicesByProvider]
     */
    function settingsSummary(settings, extraVoicesByProvider = {}) {
        if (!settings) return 'Unknown voice settings';
        const provider = findProvider(settings.provider);
        if (!provider) {
            // Pre-migration segments saved in IndexedDB carry OpenAI model/voice names.
            const legacyVoice = settings.voice || 'Unknown voice';
            const legacyModel = settings.model || 'Legacy model';
            const legacySpeed = formatSpeed(settings.speed || 1);
            return `${legacyVoice} · ${legacyModel} · ${legacySpeed}x`;
        }
        const normalized = normalizeSettings(settings, extraVoicesByProvider);
        const model = modelFor(normalized.provider, normalized.model);
        const voiceId = effectiveVoiceId(normalized);
        const voice = voiceFor(normalized.provider, voiceId, extraVoicesByProvider)?.label || voiceId;
        const base = `${model.label} · ${voice} · ${formatSpeed(normalized.speed)}x`;
        if (!supportsInstructions(normalized.provider, normalized.model)) return base;
        const accent = TTS_ACCENTS.find(item => item.id === normalized.accent)?.label || 'Default';
        const style = TTS_STYLES.find(item => item.id === normalized.style)?.label || 'Audiobook narrator';
        return `${base} · ${accent} · ${style}`;
    }

    /**
     * True when generated audio matches current narration settings closely enough
     * that re-generating would produce the same provider, voice, speed, and cues.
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
        if (effectiveVoiceId(a) !== effectiveVoiceId(b)) return false;
        if (Math.abs(a.speed - b.speed) > 0.01) return false;
        if (supportsInstructions(b.provider, b.model)) {
            if (a.accent !== b.accent || a.style !== b.style) return false;
            if (a.instructions.trim() !== b.instructions.trim()) return false;
        }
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
     * Pick a clean ~1-minute passage at the target speed from chapter text,
     * falling back to AUDITION_PASSAGE_TEXT only when no readable text exists.
     * @param {string} text
     * @param {number} [speed]
     */
    function extractOneMinuteExcerpt(text, speed = 1) {
        const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
        if (!clean) return AUDITION_PASSAGE_TEXT;
        const safeSpeed = Number.isFinite(speed) ? Math.max(0.5, Math.min(2.5, speed)) : 1;
        const targetWords = Math.max(70, Math.min(260, Math.round(155 * safeSpeed)));
        const maxChars = Math.max(450, Math.min(1800, targetWords * 7));
        const words = clean.split(' ');
        if (words.length <= targetWords && clean.length <= maxChars) return clean;
        const rawSlice = words.slice(0, targetWords).join(' ').slice(0, maxChars);
        const sentenceEnd = Math.max(rawSlice.lastIndexOf('. '), rawSlice.lastIndexOf('? '), rawSlice.lastIndexOf('! '));
        if (sentenceEnd >= Math.floor(rawSlice.length * 0.45)) {
            return rawSlice.slice(0, sentenceEnd + 1).trim();
        }
        const lastSpace = rawSlice.lastIndexOf(' ');
        const trimmed = (lastSpace > 40 ? rawSlice.slice(0, lastSpace) : rawSlice).trim();
        return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
    }

    /**
     * Pick a short ~180–260 character sample snippet near `startChar`, falling
     * back to VOICE_SAMPLE_TEXT only when no readable text exists.
     * @param {string} text
     * @param {number} [startChar]
     */
    function extractSampleExcerpt(text, startChar = 0) {
        if (typeof text !== 'string' || !text.trim()) return VOICE_SAMPLE_TEXT;
        const safeStart = Math.max(0, Math.min(text.length, Math.floor(Number(startChar) || 0)));
        let windowText = text.slice(safeStart, safeStart + 600).replace(/\s+/g, ' ').trim();
        if (!windowText) {
            windowText = text.slice(0, 600).replace(/\s+/g, ' ').trim();
        }
        if (!windowText) return VOICE_SAMPLE_TEXT;
        const maxChars = 250;
        if (windowText.length <= maxChars) return windowText;
        const rawSlice = windowText.slice(0, maxChars);
        const sentenceEnd = Math.max(rawSlice.lastIndexOf('. '), rawSlice.lastIndexOf('? '), rawSlice.lastIndexOf('! '));
        if (sentenceEnd >= 90) {
            return rawSlice.slice(0, sentenceEnd + 1).trim();
        }
        const lastSpace = rawSlice.lastIndexOf(' ');
        const trimmed = (lastSpace > 40 ? rawSlice.slice(0, lastSpace) : rawSlice).trim();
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

    /** @param {Float32Array} float32Samples @param {number} sampleRate @param {number} [kbps] */
    function pcmFloat32ToMp3Blob(float32Samples, sampleRate, kbps = DEFAULT_MP3_BITRATE_KBPS) {
        if (!(float32Samples instanceof Float32Array) || float32Samples.length === 0) {
            throw new Error('Cannot convert empty Float32 PCM audio to MP3');
        }
        const int16 = new Int16Array(float32Samples.length);
        for (let i = 0; i < float32Samples.length; i++) {
            const clamped = Math.max(-1, Math.min(1, float32Samples[i]));
            int16[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
        }
        return encodePcm16ToMp3Blob(int16, sampleRate, 1, kbps);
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
     * @param {string} apiKey
     * @param {string} chunk
     * @param {BooksSettings} settings
     * @param {string} voiceId
     * @param {AbortSignal | null | undefined} signal
     * @returns {Promise<Uint8Array>}
     */
    async function fetchElevenLabsMp3Chunk(apiKey, chunk, settings, voiceId, signal) {
        const tags = inlinePromptTags(settings);
        const text = tags ? `[${tags}] ${chunk}` : chunk;
        const speed = Math.max(0.7, Math.min(1.2, settings.speed || 1));
        const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
            method: 'POST',
            headers: {
                'xi-api-key': apiKey,
                'Content-Type': 'application/json',
                'Accept': 'audio/mpeg'
            },
            body: JSON.stringify({
                text,
                model_id: settings.model,
                voice_settings: {
                    stability: 0.5,
                    similarity_boost: 0.75,
                    speed
                }
            }),
            signal: signal || undefined
        });
        if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'ElevenLabs'));
        return new Uint8Array(await response.arrayBuffer());
    }

    /**
     * @param {string} apiKey
     * @param {string} chunk
     * @param {BooksSettings} settings
     * @param {string} voiceId
     * @param {AbortSignal | null | undefined} signal
     * @returns {Promise<Uint8Array>}
     */
    async function fetchInworldMp3Chunk(apiKey, chunk, settings, voiceId, signal) {
        const tags = inlinePromptTags(settings);
        const text = tags ? `[say ${tags}] ${chunk}` : chunk;
        const speakingRate = Math.max(0.5, Math.min(1.5, settings.speed || 1));
        const response = await fetch('https://api.inworld.ai/tts/v1/voice', {
            method: 'POST',
            headers: {
                'Authorization': `Basic ${apiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                voiceId,
                modelId: settings.model,
                text,
                audioConfig: {
                    audioEncoding: 'MP3',
                    sampleRateHertz: 24000,
                    speakingRate
                }
            }),
            signal: signal || undefined
        });
        if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'Inworld TTS-2'));
        const data = await response.json();
        if (typeof data?.audioContent !== 'string' || !data.audioContent) {
            throw new Error('Inworld TTS-2 response missing audioContent');
        }
        return base64ToUint8Array(data.audioContent);
    }

    /**
     * @param {string} apiKey
     * @param {string} chunk
     * @param {string} voiceId
     * @param {AbortSignal | null | undefined} signal
     * @returns {Promise<Uint8Array>}
     */
    async function fetchDeepgramMp3Chunk(apiKey, chunk, voiceId, signal) {
        const response = await fetch(`https://api.deepgram.com/v1/speak?model=${encodeURIComponent(voiceId)}&encoding=mp3`, {
            method: 'POST',
            headers: {
                'Authorization': `Token ${apiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ text: chunk }),
            signal: signal || undefined
        });
        if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'Deepgram Aura-2'));
        return new Uint8Array(await response.arrayBuffer());
    }

    /**
     * @param {string} apiKey
     * @param {string} chunk
     * @param {BooksSettings} settings
     * @param {string} voiceId
     * @param {AbortSignal | null | undefined} signal
     * @returns {Promise<Uint8Array>}
     */
    async function fetchCartesiaMp3Chunk(apiKey, chunk, settings, voiceId, signal) {
        const speed = Math.max(0.6, Math.min(1.5, settings.speed || 1));
        const response = await fetch('https://api.cartesia.ai/tts/bytes', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Cartesia-Version': CARTESIA_API_VERSION,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model_id: settings.model,
                transcript: chunk,
                voice: { id: voiceId },
                generation_config: { speed },
                output_format: {
                    container: 'mp3',
                    sample_rate: 44100,
                    bit_rate: 128000
                },
                language: 'en'
            }),
            signal: signal || undefined
        });
        if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'Cartesia Sonic'));
        return new Uint8Array(await response.arrayBuffer());
    }

    /** @param {(() => Promise<any>) | null} loader */
    function setKokoroLoader(loader) {
        kokoroModuleLoaderOverride = loader;
        kokoroInstancePromises.clear();
    }

    function resetKokoroCache() {
        kokoroInstancePromises.clear();
    }

    /** @param {((message: string) => void) | undefined} onProgress */
    async function getKokoroInstance(onProgress) {
        const nav = typeof navigator !== 'undefined' ? /** @type {any} */ (navigator) : null;
        let device = 'wasm';
        if (nav?.gpu && typeof nav.gpu.requestAdapter === 'function') {
            try {
                const adapter = await nav.gpu.requestAdapter();
                if (adapter) device = 'webgpu';
            } catch (_ignoreAdapterCheck) {
                device = 'wasm';
            }
        }
        const cacheKey = `${KOKORO_MODEL_ID}|${device}`;
        if (!kokoroInstancePromises.has(cacheKey)) {
            const loadPromise = (async () => {
                onProgress?.(`Loading Kokoro-82M (${device.toUpperCase()})...`);
                const mod = kokoroModuleLoaderOverride
                    ? await kokoroModuleLoaderOverride()
                    : await import(KOKORO_MODULE_URL);
                if (!mod?.KokoroTTS || typeof mod.KokoroTTS.from_pretrained !== 'function') {
                    throw new Error('Kokoro-js module did not export KokoroTTS.from_pretrained');
                }
                return mod.KokoroTTS.from_pretrained(KOKORO_MODEL_ID, {
                    dtype: 'q8',
                    device,
                    progress_callback: info => {
                        if (!info || !onProgress) return;
                        if (info.status === 'progress' && Number.isFinite(info.progress)) {
                            onProgress(`Downloading Kokoro-82M (${Math.round(info.progress)}%)...`);
                        } else if (info.status === 'ready') {
                            onProgress('Kokoro-82M model ready');
                        }
                    }
                });
            })().catch(error => {
                kokoroInstancePromises.delete(cacheKey);
                throw error;
            });
            kokoroInstancePromises.set(cacheKey, loadPromise);
        }
        return kokoroInstancePromises.get(cacheKey);
    }

    /**
     * @param {string[]} chunks
     * @param {BooksSettings} settings
     * @param {string} voiceId
     * @param {AbortSignal | null | undefined} signal
     * @param {((message: string) => void) | undefined} onProgress
     */
    async function synthesizeKokoroToMp3(chunks, settings, voiceId, signal, onProgress) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const tts = await getKokoroInstance(onProgress);
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const speed = Math.max(0.5, Math.min(2, settings.speed || 1));
        /** @type {Float32Array[]} */
        const buffers = [];
        let sampleRate = 24000;
        for (let i = 0; i < chunks.length; i++) {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            onProgress?.(chunks.length > 1 ? `Synthesizing on-phone part ${i + 1}/${chunks.length}...` : 'Synthesizing on-phone...');
            const result = await tts.generate(chunks[i], { voice: voiceId, speed });
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            const audioData = result?.audio;
            if (!(audioData instanceof Float32Array) || audioData.length === 0) {
                throw new Error('Kokoro returned empty audio samples');
            }
            if (Number.isFinite(result.sampling_rate) && result.sampling_rate > 0) {
                sampleRate = result.sampling_rate;
            }
            buffers.push(audioData);
        }
        const gapSamples = Math.round(sampleRate * 0.14);
        const totalLength = buffers.reduce((sum, item, idx) => sum + item.length + (idx > 0 ? gapSamples : 0), 0);
        const merged = new Float32Array(totalLength);
        let offset = 0;
        for (let i = 0; i < buffers.length; i++) {
            if (i > 0) offset += gapSamples;
            merged.set(buffers[i], offset);
            offset += buffers[i].length;
        }
        onProgress?.('Converting PCM -> MP3...');
        return pcmFloat32ToMp3Blob(merged, sampleRate);
    }

    /**
     * Synthesize arbitrary-length text with the configured provider and return
     * one clean audio/mpeg Blob, converting WAV or Float32 PCM in-browser.
     * @param {string} text
     * @param {BooksSettings} settings
     * @param {{ apiKey?: string | null, signal?: AbortSignal | null, voiceOverride?: string, extraVoicesByProvider?: Record<string, TtsVoiceSpec[]>, onProgress?: (message: string) => void }} [options]
     */
    async function synthesizeToMp3(text, settings, options = {}) {
        const startedAt = Date.now();
        const normalized = normalizeSettings(settings, options.extraVoicesByProvider);
        const provider = requireProvider(normalized.provider);
        const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
        if (provider.requiresApiKey && !apiKey) {
            throw new Error(`${provider.label} API key not configured`);
        }
        const voiceId = (options.voiceOverride && options.voiceOverride.trim()) || effectiveVoiceId(normalized);
        const chunks = splitForProvider(text, provider.maxCharsPerRequest);
        if (chunks.length === 0) throw new Error('No text to synthesize');
        const signal = options.signal || null;
        const onProgress = options.onProgress;

        let blob;
        /** @type {'wav' | 'pcm' | null} */
        let convertedFrom = null;

        if (provider.id === 'kokoro') {
            blob = await synthesizeKokoroToMp3(chunks, normalized, voiceId, signal, onProgress);
            convertedFrom = 'pcm';
        } else if (provider.id === 'gemini') {
            /** @type {ArrayBuffer[]} */
            const wavs = [];
            for (let i = 0; i < chunks.length; i++) {
                if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
                onProgress?.(chunks.length > 1 ? `Generating Gemini part ${i + 1}/${chunks.length}...` : 'Generating via Gemini...');
                wavs.push(await fetchGeminiWavChunk(apiKey, chunks[i], normalized, voiceId, signal));
            }
            onProgress?.('Converting WAV -> MP3...');
            blob = concatWavsToMp3Blob(wavs);
            convertedFrom = 'wav';
        } else {
            /** @type {Uint8Array[]} */
            const mp3s = [];
            for (let i = 0; i < chunks.length; i++) {
                if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
                onProgress?.(chunks.length > 1 ? `Generating ${provider.shortLabel} part ${i + 1}/${chunks.length}...` : `Generating via ${provider.shortLabel}...`);
                if (provider.id === 'elevenlabs') {
                    mp3s.push(await fetchElevenLabsMp3Chunk(apiKey, chunks[i], normalized, voiceId, signal));
                } else if (provider.id === 'inworld') {
                    mp3s.push(await fetchInworldMp3Chunk(apiKey, chunks[i], normalized, voiceId, signal));
                } else if (provider.id === 'deepgram') {
                    mp3s.push(await fetchDeepgramMp3Chunk(apiKey, chunks[i], voiceId, signal));
                } else if (provider.id === 'cartesia') {
                    mp3s.push(await fetchCartesiaMp3Chunk(apiKey, chunks[i], normalized, voiceId, signal));
                } else {
                    throw new Error(`Unsupported TTS provider: ${provider.id}`);
                }
            }
            blob = concatMp3ChunksToBlob(mp3s);
        }

        if (!blob || blob.size === 0) {
            throw new Error(`${provider.label} produced empty MP3 audio`);
        }
        return {
            blob,
            mimeType: 'audio/mpeg',
            convertedFrom,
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
     * Fetch a provider's live voice catalog (plus Gemini locale/gender/accent
     * filters and ElevenLabs accent-filtered Voice Library matches).
     * @param {TtsProviderId} providerId
     * @param {string} apiKey
     * @param {{ accentFilter?: string, languageCode?: string, genderFilter?: string, signal?: AbortSignal | null }} [options]
     * @returns {Promise<TtsVoiceSpec[]>}
     */
    async function fetchProviderVoices(providerId, apiKey, options = {}) {
        const provider = requireProvider(providerId);
        if (!provider.supportsCatalogFetch) {
            throw new Error(`${provider.label} uses its built-in voice catalog.`);
        }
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

        if (providerId === 'gemini') {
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

        if (providerId === 'elevenlabs') {
            const ownResp = await fetch('https://api.elevenlabs.io/v1/voices', {
                method: 'GET',
                headers: { 'xi-api-key': cleanKey },
                signal: options.signal || undefined
            });
            if (!ownResp.ok) throw new Error(await readHttpErrorMessage(ownResp, 'ElevenLabs Voices'));
            const ownData = await ownResp.json();
            for (const item of ownData?.voices || []) {
                if (!item?.voice_id) continue;
                const accent = item.labels?.accent || item.category || 'Account';
                const gender = normalizeVoiceGender(item.labels?.gender);
                const desc = item.labels?.description || item.description || item.labels?.gender || 'Account voice';
                addVoice({
                    id: String(item.voice_id),
                    label: `${item.name || item.voice_id} (${accent})`,
                    accent: String(accent),
                    ...(gender ? { gender } : {}),
                    description: String(desc),
                    source: 'api'
                });
            }
            const accentFilter = typeof options.accentFilter === 'string' ? options.accentFilter.trim() : '';
            if (accentFilter) {
                const sharedResp = await fetch(
                    `https://api.elevenlabs.io/v1/shared-voices?language=en&accent=${encodeURIComponent(accentFilter)}&page_size=30`,
                    {
                        method: 'GET',
                        headers: { 'xi-api-key': cleanKey },
                        signal: options.signal || undefined
                    }
                );
                if (!sharedResp.ok) throw new Error(await readHttpErrorMessage(sharedResp, 'ElevenLabs Library'));
                const sharedData = await sharedResp.json();
                for (const item of sharedData?.voices || []) {
                    if (!item?.voice_id) continue;
                    const accent = item.accent || accentFilter;
                    const gender = normalizeVoiceGender(item.gender);
                    const desc = item.description || item.descriptive || 'Shared library voice';
                    addVoice({
                        id: String(item.voice_id),
                        label: `${item.name || item.voice_id} (${accent})`,
                        accent: String(accent),
                        ...(gender ? { gender } : {}),
                        description: String(desc),
                        source: 'api'
                    });
                }
            }
            return collected;
        }

        if (providerId === 'inworld') {
            const response = await fetch('https://api.inworld.ai/voices/v1/voices', {
                method: 'GET',
                headers: { 'Authorization': `Basic ${cleanKey}` },
                signal: options.signal || undefined
            });
            if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'Inworld Voices'));
            const data = await response.json();
            const items = Array.isArray(data) ? data : (data?.voices || []);
            for (const item of items) {
                const id = item?.voiceId || item?.id || item?.name;
                if (!id) continue;
                const display = item.displayName || item.name || id;
                const lang = Array.isArray(item.languages) ? item.languages.join(', ') : (item.language || 'Multilingual');
                addVoice({
                    id: String(id),
                    label: `${display} (${lang})`,
                    accent: String(lang),
                    description: String(item.description || 'Inworld catalog voice'),
                    source: 'api'
                });
            }
            return collected;
        }

        if (providerId === 'cartesia') {
            const response = await fetch('https://api.cartesia.ai/voices', {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${cleanKey}`,
                    'Cartesia-Version': CARTESIA_API_VERSION
                },
                signal: options.signal || undefined
            });
            if (!response.ok) throw new Error(await readHttpErrorMessage(response, 'Cartesia Voices'));
            const data = await response.json();
            const items = Array.isArray(data) ? data : (data?.data || data?.voices || []);
            for (const item of items) {
                const id = item?.id;
                if (!id) continue;
                const lang = item.language || 'en';
                addVoice({
                    id: String(id),
                    label: `${item.name || id} (${lang})`,
                    accent: String(lang),
                    description: String(item.description || 'Cartesia voice'),
                    source: 'api'
                });
            }
            return collected;
        }

        throw new Error(`Voice catalog fetch is not implemented for ${providerId}`);
    }

    /**
     * Create a persistent prompted voice in Gemini Voice Design (POST /v1beta/voices).
     * @param {string} apiKey
     * @param {{ displayName: string, languageCode: string, gender: string, prompt: string, model?: string }} config
     * @returns {Promise<TtsVoiceSpec>}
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
        const parsedGender = normalizeVoiceGender(gender);
        const genderTag = parsedGender === 'male' ? 'M' : (parsedGender === 'female' ? 'F' : '');
        return {
            id,
            label: genderTag ? `${displayName} (${languageCode}, ${genderTag})` : `${displayName} (${languageCode})`,
            accent: languageCode,
            ...(parsedGender ? { gender: parsedGender } : {}),
            description: prompt,
            source: 'designed'
        };
    }

    /**
     * Build clean audition settings for comparing one provider's 1-minute sample
     * against all the others, using active settings when that provider is already selected.
     * @param {TtsProviderId} providerId
     * @param {BooksSettings} [baseSettings]
     * @param {Record<string, TtsVoiceSpec[]>} [extraVoicesByProvider]
     * @returns {BooksSettings}
     */
    function auditionSettingsForProvider(providerId, baseSettings = BOOKS_SETTINGS_DEFAULTS, extraVoicesByProvider = {}) {
        const provider = requireProvider(providerId);
        const base = normalizeSettings(baseSettings, extraVoicesByProvider);
        if (base.provider === providerId) return base;
        return normalizeSettings({
            ...base,
            provider: provider.id,
            model: provider.defaultModel,
            voice: provider.defaultVoice,
            customVoiceId: ''
        }, extraVoicesByProvider);
    }

    return {
        providers,
        findProvider,
        requireProvider,
        modelsForProvider,
        modelFor,
        voicesForProvider,
        voiceFor,
        supportsInstructions,
        apiKeyProviderFor,
        spanBudgetFor,
        normalizeSettings,
        effectiveVoiceId,
        narrationInstructions,
        inlinePromptTags,
        formatSpeed,
        settingsSummary,
        settingsMatchForNarration,
        estimateSpanCost,
        estimateSpansCost,
        mergeMp3Blobs,
        extractOneMinuteExcerpt,
        extractSampleExcerpt,
        splitForProvider,
        parseWavPcm16,
        encodePcm16ToMp3Blob,
        wavToMp3Blob,
        concatWavsToMp3Blob,
        pcmFloat32ToMp3Blob,
        synthesizeToMp3,
        fetchProviderVoices,
        createGeminiPromptedVoice,
        auditionSettingsForProvider,
        setKokoroLoader,
        resetKokoroCache
    };
})();

window.BooksTts = BooksTts;
