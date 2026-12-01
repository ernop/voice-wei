// @ts-check
// Books page controller: local bookshelf, author-native Table of Contents,
// one-unit-at-a-time reader, continuous timeline generation queue,
// MediaPlayer.Source playback, web/URL import, and AI Research.
// Storage (ebook-storage.js), parsing (ebook-parse.js), narration
// (ebook-tts.js), timeline/player adapter (ebook-timeline.js), and research
// (ebook-research.js) own their domain logic.

const AUTO_AHEAD_SECONDS = 60 * 60;
const SEEK_DEMAND_LOOKAHEAD_SECONDS = 5 * 60;
const LISTEN_HISTORY_INTERVAL_MS = 30000;
// Direct Books link: ebook.html?url=<encoded page address>
const BOOKS_LINK_URL_PARAM = 'url';
// A page added by a Books link narrates automatically only up to this duration,
// because anyone can craft a link and narration bills the saved narration key.
const LINKED_PAGE_NARRATION_MAX_SECONDS = 3 * 60 * 60;
const SEEK_HISTORY_ACTIONS = Object.freeze({
    scale: 'seek-bar',
    'half-back': 'quadratic-back',
    'half-forward': 'quadratic-forward'
});

/** @typedef {'contents' | 'read' | 'research' | 'manage'} BooksView */

/**
 * @typedef {Object} WebPage
 * @property {string} url
 * @property {string} title
 * @property {string} text
 * @property {{ text: string, url: string }[]} links
 * @property {boolean} truncated
 */

/**
 * @typedef {Object} UrlImportState
 * @property {string} rootUrl
 * @property {string} requestedUrl
 * @property {WebPage | null} rootPage
 * @property {boolean} building
 * @property {boolean} cancelled
 */

/**
 * @typedef {Object} UrlImportResult
 * @property {{ text: string, url: string }} link
 * @property {WebPage | null} page
 * @property {string} error
 */

/**
 * @typedef {Object} GenerationTarget
 * @property {string} unitId
 * @property {number} charOffset
 * @property {number} endCharLimit
 * @property {number} targetDurationSec
 * @property {number} generatedSoFarSec
 * @property {boolean} playWhenReady
 * @property {boolean} [priority]
 */

class BooksController {
    constructor() {
        /** @type {BooksStorage | null} */
        this.storage = null;
        /** @type {BookRecord[]} */
        this.books = [];
        /** @type {BookRecord | null} */
        this.currentBook = null;
        /** @type {BookFileRecord | null} */
        this.currentBookFile = null;
        /** @type {BookUnit[]} */
        this.units = [];
        /** @type {AudioSpan[]} */
        this.audioSpans = [];
        /** @type {Map<string, UnitTimeline>} */
        this.unitTimelines = new Map();
        this.bookTotals = {
            calibratedWps: 155 / 60,
            totalSec: 0,
            generatedSec: 0,
            playedSec: 0,
            percentReady: 0
        };
        /** @type {Map<string, string>} */
        this.inferredLabels = new Map();
        /** @type {BooksView} */
        this.activeView = 'contents';
        this.viewedUnitId = '';
        /** @type {BooksSettings} */
        this.settings = { ...BOOKS_SETTINGS_DEFAULTS };
        /** @type {Record<string, TtsVoiceSpec[]>} */
        this.extraVoicesByProvider = {};
        /** @type {ApiKeyProvider} */
        this.apiKeyOverlayProvider = 'gemini';

        // Bookshelf & search state
        this.showArchivedBooks = false;
        this.libraryQuery = '';
        this.tocQuery = '';
        this.readerQuery = '';
        /** @type {UrlImportState | null} */
        this.urlImport = null;

        // Time-targeted audio generation queue
        /** @type {AbortController | null} */
        this.generationAbort = null;
        this.isGenerating = false;
        this.autoGenerateAhead = false;
        /** @type {GenerationTarget[]} */
        this.generationQueue = [];
        /** @type {GenerationTarget | null} */
        this.activeGenerationTarget = null;
        this.generationCompletedSec = 0;
        this.generationTotalEstSec = 0;
        this.generationFailed = 0;
        this.generationConsecutiveErrors = 0;
        this.generationLastError = '';
        this.generationStoppedReason = '';
        this.generationCancelled = false;
        this.generationBarDismissed = false;
        /** @type {Promise<void> | null} */
        this.generationRun = null;

        // Continuous timeline player state
        /** @type {MediaPlayerInstance | null} */
        this.mediaPlayer = null;
        /** @type {BookChapterSource | null} */
        this.chapterSource = null;
        this.activeReadAlongKey = '';
        this.lastProgressSavedAt = 0;
        this.lastSavedListenKey = '';

        // Voice samples
        /** @type {HTMLAudioElement | null} */
        this.voiceSampleAudio = null;
        /** @type {string | null} */
        this.voiceSampleUrl = null;
        /** @type {string | null} */
        this.voiceSampleVoice = null;
        /** @type {string | null} */
        this.voiceSampleAccent = null;
        /** @type {AbortController | null} */
        this.voiceSampleAbort = null;
        this.voiceSampleToken = 0;
        /** @type {'all' | 'male' | 'female'} */
        this.voiceGenderFilter = 'all';
        /** @type {'short' | 'book'} */
        this.voiceSampleSource = 'short';

        // 1-minute audition comparator
        /** @type {'chapter' | 'sample'} */
        this.auditionSource = 'sample';
        this.auditionRunning = false;
        /** @type {AbortController | null} */
        this.auditionAbort = null;
        /** @type {Record<string, { state: 'idle' | 'generating' | 'done' | 'error', statusText: string, blob: Blob | null, sizeBytes: number, durationSec: number, elapsedMs: number, convertedFrom: string | null, settings: BooksSettings | null }>} */
        this.auditions = {};
        /** @type {HTMLAudioElement | null} */
        this.auditionAudio = null;
        /** @type {string | null} */
        this.auditionAudioUrl = null;
        /** @type {string | null} */
        this.auditionPlayingProvider = null;

        // Pending actions & confirmations
        /** @type {(() => void) | null} */
        this.pendingActionAfterApiKey = null;
        this.deleteBookArmed = false;

        // History & AI Research
        /** @type {BookHistoryEntry[]} */
        this.historyEntries = [];
        /** @type {AiResearchRecord[]} */
        this.researchEntries = [];
        this.lastListenHistoryAt = 0;
        this.lastAudioTimeForHistory = 0;
        this.lastReadHistoryAt = 0;
        this.lastReadWordOffset = 0;
        /** @type {{ unitId: string, charOffset: number, timeSec: number, bookText: string } | null} */
        this.aiQuestionContext = null;
        this.aiQuestionInFlight = false;
        /** @type {AbortController | null} */
        this.aiQuestionAbort = null;
        /** @type {ReturnType<typeof setInterval> | null} */
        this.aiQuestionTimer = null;
        this.aiQuestionStartedAt = 0;
        this.aiAnswerSpeaking = false;
        this.aiAnswerSpeechId = 0;
        this.aiAnswerCursor = 0;
        this.lastAiAnswer = '';
        this.bookOpenId = 0;
        this.storageWiped = false;
        /** @type {Promise<void> | null} */
        this.storageRecoveryPromise = null;
        this.lastStorageErrorKey = '';

        this.init();
    }

    async init() {
        this.loadExtraVoices();
        this.loadSettings();
        this.initAuditions();
        this.setupUI();
        this.updateApiKeyUI();
        this.renderAuditionBench();
        await this.setupStorage();
        await this.addLinkedPage();
    }

    async setupStorage() {
        if (!('indexedDB' in window)) {
            this.updateStatus('IndexedDB is required for saved books.');
            this.log('error', 'IndexedDB is unavailable in this browser');
            return;
        }
        this.storage = new BooksStorage({
            onUnexpectedClose: detail => {
                void this.handleStorageUnexpectedClose(detail.reason);
            }
        });
        await this.storage.open();
        await this.keepStorageByDefault();
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.log('info', 'Books library ready');
    }

    // =========================================================================
    // MULTI-PROVIDER API KEYS & VOICE SETTINGS
    // =========================================================================

    /** @param {ApiKeyProvider} provider */
    getProviderApiKey(provider) {
        return ApiKeysStore.get(provider);
    }

    /** @param {TtsProviderId} [providerId] */
    getTtsApiKey(providerId = this.settings.provider) {
        const keyProvider = BooksTts.apiKeyProviderFor(providerId);
        return keyProvider ? ApiKeysStore.get(keyProvider) : '';
    }

    /** @param {TtsProviderId} [providerId] */
    hasTtsCredentials(providerId = this.settings.provider) {
        const spec = BooksTts.requireProvider(providerId);
        return !spec.requiresApiKey || this.getTtsApiKey(providerId).length > 0;
    }

    getResearchApiKey() {
        return ApiKeysStore.get('openai');
    }

    /** @param {ApiKeyProvider} provider */
    providerKeyLabel(provider) {
        if (provider === 'openai') return 'OpenAI (AI Research)';
        return BooksTts.findProvider(provider)?.label || provider;
    }

    /** @param {ApiKeyProvider} provider @param {string} apiKey */
    saveProviderApiKey(provider, apiKey) {
        const clean = typeof apiKey === 'string' ? apiKey.trim() : '';
        if (!clean || clean.length < 8) {
            this.updateStatus('Invalid API key');
            return false;
        }
        if (/[\s\r\n]/.test(clean) || /[^\x21-\x7E]/.test(clean)) {
            this.updateStatus('API key cannot contain spaces, line breaks, or special characters');
            return false;
        }
        ApiKeysStore.set(provider, clean);
        this.updateApiKeyUI();
        this.renderAuditionBench();
        const pendingAction = this.pendingActionAfterApiKey;
        this.hideApiKeyOverlay(true);
        const label = this.providerKeyLabel(provider);
        this.updateStatus(`${label} API key saved`);
        this.log('info', `${label} API key saved`);
        if (provider === 'openai') {
            const settingsInput = /** @type {HTMLInputElement | null} */ (document.getElementById('openaiApiKeyInput'));
            if (settingsInput) settingsInput.value = '';
        }
        const overlayInput = /** @type {HTMLInputElement | null} */ (document.getElementById('providerApiKeyOverlayInput'));
        if (overlayInput) overlayInput.value = '';
        if (pendingAction) {
            pendingAction();
        } else {
            void this.narrateIfMarked();
        }
        return true;
    }

    /** @param {ApiKeyProvider} provider */
    removeProviderApiKey(provider) {
        ApiKeysStore.remove(provider);
        this.updateApiKeyUI();
        this.renderAuditionBench();
        const label = this.providerKeyLabel(provider);
        this.updateStatus(`${label} API key removed`);
        this.log('info', `${label} API key removed`);
    }

    updateApiKeyUI() {
        const activeProvider = BooksTts.requireProvider(this.settings.provider);
        const hasActiveTtsKey = this.hasTtsCredentials(activeProvider.id);
        const missingBanner = document.getElementById('apiKeyMissingBanner');
        const missingText = document.getElementById('apiKeyMissingText');
        if (missingBanner) missingBanner.hidden = hasActiveTtsKey;
        if (missingText && !hasActiveTtsKey) {
            missingText.textContent = `${activeProvider.label} API key is not set on this device. Audio generation needs a ${activeProvider.label} key (or switch to On-phone Kokoro-82M for free local audio).`;
        }

        const hasOpenAi = Boolean(this.getResearchApiKey());
        const statusEl = document.getElementById('apiKeyStatus');
        const inputRow = document.getElementById('apiKeyInputRow');
        const actionsRow = document.getElementById('apiKeyActions');
        if (statusEl && inputRow && actionsRow) {
            if (hasOpenAi) {
                const storedKey = this.getResearchApiKey();
                statusEl.textContent = `Configured: ${storedKey.substring(0, 7)}...${storedKey.substring(storedKey.length - 4)}`;
                statusEl.className = 'api-key-status configured';
                inputRow.hidden = true;
                actionsRow.hidden = false;
            } else {
                statusEl.textContent = 'Not configured';
                statusEl.className = 'api-key-status not-configured';
                inputRow.hidden = false;
                actionsRow.hidden = true;
            }
        }
        this.renderProviderKeysSettings();
    }

    renderProviderKeysSettings() {
        const container = document.getElementById('ttsProviderKeysList');
        if (!container) return;
        container.innerHTML = BooksTts.providers().filter(p => p.apiKeyProvider).map(provider => {
            const keyProvider = /** @type {ApiKeyProvider} */ (provider.apiKeyProvider);
            const saved = this.getProviderApiKey(keyProvider);
            const configured = saved.length > 0;
            const preview = configured ? `${saved.slice(0, 6)}...${saved.slice(-4)}` : 'Not set';
            return `
                <div class="provider-key-card" data-key-card="${escapeHtml(keyProvider)}">
                    <div class="provider-key-head">
                        <div class="provider-key-title">
                            <strong>${escapeHtml(provider.label)}</strong>
                            <span>${escapeHtml(provider.keyHint)}</span>
                        </div>
                        <span class="api-key-status ${configured ? 'configured' : 'not-configured'}">${escapeHtml(preview)}</span>
                    </div>
                    <div class="api-key-input-row" data-key-input-row="${escapeHtml(keyProvider)}"${configured ? ' hidden' : ''}>
                        <input type="password" class="text-input" data-key-input="${escapeHtml(keyProvider)}" placeholder="${escapeHtml(provider.keyPlaceholder)}" autocomplete="off" />
                        <button class="secondary-btn" type="button" data-key-action="save" data-key-provider="${escapeHtml(keyProvider)}">Save</button>
                    </div>
                    <div class="api-key-actions" data-key-actions="${escapeHtml(keyProvider)}"${configured ? '' : ' hidden'}>
                        <button class="panel-action-btn" type="button" data-key-action="show" data-key-provider="${escapeHtml(keyProvider)}">Show</button>
                        <button class="panel-action-btn" type="button" data-key-action="change" data-key-provider="${escapeHtml(keyProvider)}">Change</button>
                        <button class="panel-action-btn danger" type="button" data-key-action="remove" data-key-provider="${escapeHtml(keyProvider)}">Remove</button>
                    </div>
                </div>
            `;
        }).join('');
    }

    /**
     * @param {ApiKeyProvider} [provider]
     * @param {(() => void) | null} [afterSave]
     */
    showApiKeyOverlay(provider = BooksTts.apiKeyProviderFor(this.settings.provider) || 'gemini', afterSave = null) {
        this.apiKeyOverlayProvider = provider;
        this.pendingActionAfterApiKey = afterSave;
        const overlay = document.getElementById('apiKeyOverlay');
        const titleEl = document.getElementById('apiKeyOverlayTitle');
        const descEl = document.getElementById('apiKeyOverlayDescription');
        const privacyEl = document.getElementById('apiKeyOverlayPrivacy');
        const overlayInput = /** @type {HTMLInputElement | null} */ (document.getElementById('providerApiKeyOverlayInput'));

        if (provider === 'openai') {
            if (titleEl) titleEl.textContent = 'OpenAI API Key Required (AI Research)';
            if (descEl) {
                descEl.textContent = 'Books AI Research uses OpenAI Responses API (GPT-5.6 Sol). Add your key from ';
                const link = document.createElement('a');
                link.href = 'https://platform.openai.com/api-keys';
                link.target = '_blank';
                link.rel = 'noopener';
                link.textContent = 'OpenAI Platform';
                descEl.appendChild(link);
                descEl.appendChild(document.createTextNode('.'));
            }
            if (overlayInput) overlayInput.placeholder = 'sk-...';
            if (privacyEl) privacyEl.textContent = 'Saved in this browser and sent only to OpenAI for Ask AI research.';
        } else {
            const spec = BooksTts.findProvider(provider) || BooksTts.requireProvider('gemini');
            if (titleEl) titleEl.textContent = `${spec.label} API Key`;
            if (descEl) {
                descEl.textContent = `${spec.keyHint}. Create a key at `;
                const link = document.createElement('a');
                link.href = spec.keyUrl;
                link.target = '_blank';
                link.rel = 'noopener';
                link.textContent = new URL(spec.keyUrl).hostname.replace(/^www\./, '');
                descEl.appendChild(link);
                descEl.appendChild(document.createTextNode('.'));
            }
            if (overlayInput) overlayInput.placeholder = spec.keyPlaceholder || 'API key...';
            if (privacyEl) {
                privacyEl.textContent = `Stored only in this browser and sent directly to ${spec.shortLabel} for narration.`;
            }
        }
        if (overlay) overlay.hidden = false;
        if (overlayInput) {
            overlayInput.value = '';
            setTimeout(() => overlayInput.focus(), 20);
        }
    }

    hideApiKeyOverlay(clearPending = true) {
        if (clearPending) this.pendingActionAfterApiKey = null;
        const overlay = document.getElementById('apiKeyOverlay');
        if (overlay) overlay.hidden = true;
    }

    loadExtraVoices() {
        /** @param {unknown} value @returns {value is Record<string, TtsVoiceSpec[]>} */
        const isVoiceMap = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
        const loaded = SettingsStore.loadJson(StorageKeys.EBOOK_VOICES, /** @type {Record<string, TtsVoiceSpec[]>} */ ({}), isVoiceMap);
        this.extraVoicesByProvider = loaded || {};
    }

    saveExtraVoices() {
        SettingsStore.saveJson(StorageKeys.EBOOK_VOICES, this.extraVoicesByProvider);
    }

    loadSettings() {
        const snapshot = { ...this.settings };
        SettingsStore.load(StorageKeys.EBOOK_SETTINGS, snapshot, BOOKS_SETTINGS_KEYS);
        this.settings = BooksTts.normalizeSettings(snapshot, this.extraVoicesByProvider);
        this.syncTtsControls();
    }

    saveSettings() {
        SettingsStore.save(StorageKeys.EBOOK_SETTINGS, this.settings, BOOKS_SETTINGS_KEYS);
    }

    syncTtsControls() {
        this.settings = BooksTts.normalizeSettings(this.settings, this.extraVoicesByProvider);
        const providerSpec = BooksTts.requireProvider(this.settings.provider);
        const providerEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsProvider'));
        const modelEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsModel'));
        const voiceEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsVoice'));
        const customVoiceField = document.getElementById('customVoiceIdField');
        const customVoiceInput = /** @type {HTMLInputElement | null} */ (document.getElementById('generatorCustomVoiceId'));
        const catalogRow = document.getElementById('providerCatalogRow');
        const geminiLocaleFilterEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('geminiCatalogLocaleFilter'));
        const geminiGenderFilterEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('geminiCatalogGenderFilter'));
        const accentFilterEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('elevenLabsAccentFilter'));
        const voiceDesignBox = document.getElementById('geminiVoiceDesignBox');
        const accentEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsAccent'));
        const styleEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsStyle'));
        const instructionsEl = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('generatorTtsInstructions'));
        const speedValueEl = document.getElementById('generatorTtsSpeedValue');
        const summaryEl = document.getElementById('currentVoiceSummary');
        const settingsSummaryEl = document.getElementById('settingsVoiceSummary');
        const voiceDescEl = document.getElementById('generatorVoiceDescription');
        const samplesHintEl = document.getElementById('voiceSamplesHint');

        if (providerEl) {
            if (providerEl.options.length !== TTS_PROVIDERS.length) {
                providerEl.innerHTML = BooksTts.providers().map(p =>
                    `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`
                ).join('');
            }
            providerEl.value = this.settings.provider;
        }
        if (modelEl) {
            const models = BooksTts.modelsForProvider(this.settings.provider);
            modelEl.innerHTML = models.map(m =>
                `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)} (${escapeHtml(m.price)})</option>`
            ).join('');
            modelEl.value = this.settings.model;
        }
        if (voiceEl) {
            const voices = BooksTts.voicesForProvider(this.settings.provider, this.extraVoicesByProvider);
            if (!voices.some(v => v.id === this.settings.voice)) {
                voices.unshift({
                    id: this.settings.voice,
                    label: `${this.settings.voice} (Custom / Designed)`,
                    accent: 'Custom',
                    description: 'Saved custom voice ID',
                    source: 'designed'
                });
            }
            voiceEl.innerHTML = voices.map(v =>
                `<option value="${escapeHtml(v.id)}">${escapeHtml(v.label)}</option>`
            ).join('');
            voiceEl.value = this.settings.voice;
        }
        if (customVoiceField) customVoiceField.hidden = !providerSpec.supportsCustomVoiceId;
        if (customVoiceInput) customVoiceInput.value = this.settings.customVoiceId || '';
        if (catalogRow) catalogRow.hidden = !providerSpec.supportsCatalogFetch;
        if (geminiLocaleFilterEl) geminiLocaleFilterEl.hidden = this.settings.provider !== 'gemini';
        if (geminiGenderFilterEl) geminiGenderFilterEl.hidden = this.settings.provider !== 'gemini';
        if (accentFilterEl) accentFilterEl.hidden = this.settings.provider !== 'elevenlabs';
        if (voiceDesignBox) voiceDesignBox.hidden = !providerSpec.supportsVoiceDesign;
        if (accentEl) {
            if (accentEl.options.length === 0) {
                accentEl.innerHTML = TTS_ACCENTS.map(a =>
                    `<option value="${escapeHtml(a.id)}">${escapeHtml(a.label)}</option>`
                ).join('');
            }
            accentEl.value = this.settings.accent;
        }
        if (styleEl) {
            if (styleEl.options.length === 0) {
                styleEl.innerHTML = TTS_STYLES.map(s =>
                    `<option value="${escapeHtml(s.id)}">${escapeHtml(s.label)}</option>`
                ).join('');
            }
            styleEl.value = this.settings.style;
        }
        const canPrompt = BooksTts.supportsInstructions(this.settings.provider, this.settings.model);
        if (accentEl) accentEl.disabled = !canPrompt;
        if (styleEl) styleEl.disabled = !canPrompt;
        if (instructionsEl) {
            instructionsEl.disabled = !canPrompt;
            instructionsEl.value = this.settings.instructions || '';
            instructionsEl.placeholder = canPrompt
                ? 'Example: Gentle British storyteller with calm pauses.'
                : `Voice direction is not used by ${BooksTts.modelFor(this.settings.provider, this.settings.model).label} — pick accent from the Voice dropdown.`;
        }

        const model = BooksTts.modelFor(this.settings.provider, this.settings.model);
        const pricingEl = document.getElementById('generatorModelPricingDescription');
        if (pricingEl) {
            pricingEl.textContent = `${providerSpec.label} (${model.label}): ${model.price}. ${providerSpec.summary}.`;
        }
        if (voiceDescEl) {
            const selectedVoice = BooksTts.voiceFor(
                this.settings.provider,
                BooksTts.effectiveVoiceId(this.settings),
                this.extraVoicesByProvider
            );
            voiceDescEl.textContent = selectedVoice
                ? `${selectedVoice.label}: ${selectedVoice.description}`
                : `Using voice ID ${BooksTts.effectiveVoiceId(this.settings)}`;
        }
        if (samplesHintEl) {
            samplesHintEl.textContent = this.settings.provider === 'kokoro'
                ? 'On-phone sample (free)'
                : `Short ${providerSpec.shortLabel} sample`;
        }
        if (speedValueEl) speedValueEl.textContent = `${BooksTts.formatSpeed(this.settings.speed)}x`;
        const summaryText = BooksTts.settingsSummary(this.settings, this.extraVoicesByProvider);
        if (summaryEl) summaryEl.textContent = summaryText;
        if (settingsSummaryEl) settingsSummaryEl.textContent = summaryText;
        this.renderVoiceSampleControls();
        this.renderVoiceSampleButtons();
        this.renderAccentSampleButtons();
        this.refreshVoiceSettingsMismatch();
        this.updateApiKeyUI();
    }

    /** @param {'all' | 'male' | 'female'} gender */
    setVoiceGenderFilter(gender) {
        this.voiceGenderFilter = gender === 'male' || gender === 'female' ? gender : 'all';
        this.renderVoiceSampleControls();
        this.renderVoiceSampleButtons();
    }

    /** @param {'short' | 'book'} source */
    setVoiceSampleSource(source) {
        this.voiceSampleSource = source === 'book' && this.hasOpenBookInWorkspace() ? 'book' : 'short';
        this.renderVoiceSampleControls();
    }

    renderVoiceSampleControls() {
        const hasOpenBook = this.hasOpenBookInWorkspace() && Boolean((this.getViewedUnit() || this.getListeningUnit())?.text);
        if (this.voiceSampleSource === 'book' && !hasOpenBook) {
            this.voiceSampleSource = 'short';
        }
        for (const button of document.querySelectorAll('[data-voice-gender-filter]')) {
            const val = button.getAttribute('data-voice-gender-filter');
            button.classList.toggle('selected', val === this.voiceGenderFilter);
        }
        const shortBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('voiceSampleSourceShortBtn'));
        const bookBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('voiceSampleSourceBookBtn'));
        if (shortBtn) shortBtn.classList.toggle('selected', this.voiceSampleSource === 'short');
        if (bookBtn) {
            bookBtn.disabled = !hasOpenBook;
            bookBtn.classList.toggle('selected', this.voiceSampleSource === 'book');
        }
        const currentBtn = document.getElementById('playCurrentVoiceSampleBtn');
        if (currentBtn) {
            const playingCurrent = Boolean(
                this.voiceSampleAudio
                && !this.voiceSampleAudio.paused
                && this.voiceSampleVoice === BooksTts.effectiveVoiceId(this.settings)
            );
            currentBtn.textContent = playingCurrent ? 'Stop sample' : 'Sample current';
        }
    }

    /** @param {TtsVoiceSpec} voice */
    voiceMatchesGenderFilter(voice) {
        if (this.voiceGenderFilter === 'all') return true;
        if (voice.gender === 'male' || voice.gender === 'female') {
            return voice.gender === this.voiceGenderFilter;
        }
        const label = voice.label || '';
        const desc = `${voice.description || ''} ${label}`;
        if (this.voiceGenderFilter === 'male') {
            return /\bM\)/.test(label) || /\b(male|man|baritone)\b/i.test(desc);
        }
        return /\bF\)/.test(label) || /\b(female|woman)\b/i.test(desc);
    }

    getVoiceSampleText() {
        if (this.voiceSampleSource === 'book' && this.hasOpenBookInWorkspace()) {
            const unit = this.getViewedUnit() || this.getListeningUnit();
            if (unit?.text?.trim()) {
                const startChar = unit.id === this.currentBook?.listeningUnitId
                    ? (this.currentBook?.listeningCharOffset || 0)
                    : 0;
                return BooksTts.extractSampleExcerpt(unit.text, startChar);
            }
        }
        return VOICE_SAMPLE_TEXT;
    }

    /** @param {number} speed */
    setTtsSpeed(speed) {
        this.settings.speed = Math.round(Math.max(0.25, Math.min(4, speed)) * 100) / 100;
        this.saveSettings();
        this.syncTtsControls();
        this.renderAuditionBench();
    }

    renderVoiceSampleButtons() {
        const grid = document.getElementById('voiceSampleGrid');
        if (!grid) return;
        const allVoices = BooksTts.voicesForProvider(this.settings.provider, this.extraVoicesByProvider);
        const voices = allVoices.filter(v => this.voiceMatchesGenderFilter(v));
        const selectedId = BooksTts.effectiveVoiceId(this.settings);
        if (voices.length === 0) {
            grid.innerHTML = '<div class="catalog-status-text">No matching voices for this filter — switch to All or load from API.</div>';
            this.renderVoiceSampleControls();
            return;
        }
        grid.innerHTML = voices.map(voice => {
            const isSelected = voice.id === selectedId && !this.settings.customVoiceId;
            const playing = this.voiceSampleVoice === voice.id && Boolean(this.voiceSampleAudio && !this.voiceSampleAudio.paused);
            const cls = `vf-btn${isSelected ? ' selected' : ''}${playing ? ' playing' : ''}`;
            return `<button type="button" class="${cls}" data-voice-sample="${escapeHtml(voice.id)}" title="${escapeHtml(voice.description)}">${escapeHtml(voice.label)}</button>`;
        }).join('');
        this.renderVoiceSampleControls();
    }

    renderAccentSampleButtons() {
        const card = document.getElementById('accentSamplesCard');
        const grid = document.getElementById('accentSampleGrid');
        const hintEl = document.getElementById('accentSamplesHint');
        if (!card || !grid) return;
        const canPrompt = BooksTts.supportsInstructions(this.settings.provider, this.settings.model);
        card.hidden = !canPrompt;
        if (!canPrompt) return;
        const voiceId = BooksTts.effectiveVoiceId(this.settings);
        const voiceLabel = BooksTts.voiceFor(this.settings.provider, voiceId, this.extraVoicesByProvider)?.label || voiceId;
        if (hintEl) hintEl.textContent = `Uses ${voiceLabel}`;
        const playingAudio = Boolean(this.voiceSampleAudio && !this.voiceSampleAudio.paused);
        grid.innerHTML = TTS_ACCENTS.map(accent => {
            const isSelected = accent.id === this.settings.accent;
            const playing = playingAudio && this.voiceSampleAccent === accent.id;
            const cls = `vf-btn${isSelected ? ' selected' : ''}${playing ? ' playing' : ''}`;
            return `<button type="button" class="${cls}" data-accent-sample="${escapeHtml(accent.id)}" title="${escapeHtml(accent.label)}">${escapeHtml(accent.shortLabel || accent.label)}</button>`;
        }).join('');
    }

    /** @param {string} voice @param {{ accentToggle?: boolean, preserveCustomVoiceId?: boolean }} [options] */
    async playVoiceSample(voice, options = {}) {
        const isPlaying = Boolean(this.voiceSampleAudio && !this.voiceSampleAudio.paused);
        const wasSamePlaying = isPlaying
            && this.voiceSampleVoice === voice
            && (!options.accentToggle || this.voiceSampleAccent === this.settings.accent);
        const voiceMeta = BooksTts.voiceFor(this.settings.provider, voice, this.extraVoicesByProvider) || { id: voice, label: voice };

        // Clicking a voice pill selects that voice for generation too.
        if (!options.preserveCustomVoiceId) {
            this.settings.voice = voice;
            this.settings.customVoiceId = '';
        }
        this.saveSettings();
        this.syncTtsControls();
        this.renderAuditionBench();

        const statusEl = document.getElementById('voiceSampleStatus');
        const accentSpec = TTS_ACCENTS.find(item => item.id === this.settings.accent);
        const accentNote = BooksTts.supportsInstructions(this.settings.provider, this.settings.model) && accentSpec && accentSpec.id !== 'default'
            ? ` (${accentSpec.label})`
            : '';

        if (wasSamePlaying) {
            this.clearVoiceSampleAudio();
            if (statusEl) statusEl.textContent = `Stopped sample. Selected ${voiceMeta.label}${accentNote}.`;
            this.renderVoiceSampleButtons();
            this.renderAccentSampleButtons();
            return;
        }
        if (!this.hasTtsCredentials(this.settings.provider)) {
            const keyProvider = BooksTts.apiKeyProviderFor(this.settings.provider) || 'gemini';
            if (statusEl) statusEl.textContent = `Selected ${voiceMeta.label}${accentNote}. Add your API key to preview.`;
            this.showApiKeyOverlay(keyProvider, () => { void this.playVoiceSample(voice, options); });
            this.updateStatus('API key required for voice samples');
            return;
        }

        if (this.chapterSource && !this.chapterSource.paused) this.chapterSource.pause();
        this.stopAuditionAudio();
        this.clearVoiceSampleAudio();

        const token = ++this.voiceSampleToken;
        const abort = new AbortController();
        this.voiceSampleAbort = abort;

        if (statusEl) statusEl.textContent = `Loading ${voiceMeta.label}${accentNote} sample...`;
        this.renderVoiceSampleButtons();
        this.renderAccentSampleButtons();
        try {
            const sampleText = this.getVoiceSampleText();
            const result = await BooksTts.synthesizeToMp3(sampleText, this.settings, {
                apiKey: this.getTtsApiKey(this.settings.provider),
                voiceOverride: voice,
                signal: abort.signal,
                extraVoicesByProvider: this.extraVoicesByProvider,
                onProgress: message => {
                    if (token === this.voiceSampleToken && !abort.signal.aborted && statusEl) {
                        statusEl.textContent = message;
                    }
                }
            });
            if (token !== this.voiceSampleToken || abort.signal.aborted) return;
            this.voiceSampleAbort = null;
            this.voiceSampleUrl = URL.createObjectURL(result.blob);
            this.voiceSampleAudio = new Audio(this.voiceSampleUrl);
            this.voiceSampleAudio.volume = AudioVolume.MEDIA_GAIN;
            this.voiceSampleVoice = voice;
            this.voiceSampleAccent = this.settings.accent;
            this.voiceSampleAudio.addEventListener('ended', () => {
                if (token !== this.voiceSampleToken) return;
                if (statusEl) statusEl.textContent = `${voiceMeta.label}${accentNote} sample finished.`;
                this.clearVoiceSampleAudio();
                this.renderVoiceSampleButtons();
                this.renderAccentSampleButtons();
            });
            if (statusEl) statusEl.textContent = `Playing ${voiceMeta.label}${accentNote} sample (${this.formatFileSize(result.blob.size)}).`;
            this.renderVoiceSampleButtons();
            this.renderAccentSampleButtons();
            await this.voiceSampleAudio.play();
        } catch (error) {
            if (token !== this.voiceSampleToken || abort.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
                return;
            }
            const message = error instanceof Error ? error.message : String(error);
            this.clearVoiceSampleAudio();
            if (statusEl) statusEl.textContent = `Voice sample failed: ${message}`;
            this.log('error', `Voice sample failed: ${message}`);
            this.renderVoiceSampleButtons();
            this.renderAccentSampleButtons();
        }
    }

    /** @param {string} accentId */
    async playAccentSample(accentId) {
        const wasSamePlaying = Boolean(this.voiceSampleAudio && !this.voiceSampleAudio.paused)
            && this.voiceSampleVoice === BooksTts.effectiveVoiceId(this.settings)
            && this.voiceSampleAccent === accentId;
        this.settings.accent = accentId;
        this.saveSettings();
        this.syncTtsControls();
        this.renderAuditionBench();
        const voice = BooksTts.effectiveVoiceId(this.settings);
        if (wasSamePlaying) {
            this.clearVoiceSampleAudio();
            const statusEl = document.getElementById('voiceSampleStatus');
            const accentSpec = TTS_ACCENTS.find(item => item.id === accentId);
            const voiceMeta = BooksTts.voiceFor(this.settings.provider, voice, this.extraVoicesByProvider) || { id: voice, label: voice };
            if (statusEl) statusEl.textContent = `Stopped sample. Selected ${voiceMeta.label}${accentSpec && accentSpec.id !== 'default' ? ` (${accentSpec.label})` : ''}.`;
            this.renderVoiceSampleButtons();
            this.renderAccentSampleButtons();
            return;
        }
        await this.playVoiceSample(voice, { accentToggle: true, preserveCustomVoiceId: true });
    }

    clearVoiceSampleAudio() {
        this.voiceSampleToken++;
        if (this.voiceSampleAbort) {
            this.voiceSampleAbort.abort();
            this.voiceSampleAbort = null;
        }
        if (this.voiceSampleAudio) this.voiceSampleAudio.pause();
        if (this.voiceSampleUrl) URL.revokeObjectURL(this.voiceSampleUrl);
        this.voiceSampleAudio = null;
        this.voiceSampleUrl = null;
        this.voiceSampleVoice = null;
        this.voiceSampleAccent = null;
    }

    // =========================================================================
    // UI WIRING
    // =========================================================================

    setupUI() {
        const settingsBtn = document.getElementById('settingsBtn');
        const settingsPanel = document.getElementById('settingsPanel');
        const closeSettingsBtn = document.getElementById('closeSettingsBtn');
        if (settingsBtn && settingsPanel) {
            settingsBtn.addEventListener('click', () => { settingsPanel.hidden = !settingsPanel.hidden; });
        }
        if (closeSettingsBtn && settingsPanel) {
            closeSettingsBtn.addEventListener('click', () => { settingsPanel.hidden = true; });
        }

        this.setupStorageRecoveryUI();
        this.setupApiKeyUI();
        this.setupTtsUI();
        this.setupAuditionUI();
        this.setupLibraryUI();
        this.setupUrlImportUI();
        this.setupWorkspaceUI();
        this.setupPlayerUI();
        this.setupAiQuestionUI();
        this.log('info', 'Books ready');
    }

    setupStorageRecoveryUI() {
        this.bindButton('retryStoragePersistenceBtn', async () => {
            await this.keepStorageByDefault();
        });
        this.bindButton('rescueRestoreBookBtn', () => this.rescueOpenBookToStorage());
        this.bindButton('rescueDownloadAudioBtn', () => this.rescueDownloadAudio());
        this.bindButton('rescueDownloadOriginalBtn', () => this.rescueDownloadOriginal());
        this.bindButton('rescueRetryBtn', () => this.retryStorageConnection());
        this.bindButton('rescueDismissBtn', () => this.dismissStorageRescue());
    }

    setupApiKeyUI() {
        const providerKeysList = document.getElementById('ttsProviderKeysList');
        if (providerKeysList) {
            providerKeysList.addEventListener('click', e => {
                const target = e.target instanceof HTMLElement ? e.target : null;
                const button = target?.closest('[data-key-action][data-key-provider]');
                if (!button) return;
                const action = button.getAttribute('data-key-action');
                const provider = /** @type {ApiKeyProvider | null} */ (button.getAttribute('data-key-provider'));
                if (!provider) return;
                if (action === 'save') {
                    const input = /** @type {HTMLInputElement | null} */ (providerKeysList.querySelector(`[data-key-input="${provider}"]`));
                    if (input) {
                        this.saveProviderApiKey(provider, input.value.trim());
                        input.value = '';
                    }
                } else if (action === 'show') {
                    const status = providerKeysList.querySelector(`[data-key-card="${provider}"] .api-key-status`);
                    const saved = this.getProviderApiKey(provider);
                    if (!status || !saved) return;
                    if (button.textContent === 'Show') {
                        status.textContent = saved;
                        button.textContent = 'Hide';
                    } else {
                        status.textContent = `${saved.slice(0, 6)}...${saved.slice(-4)}`;
                        button.textContent = 'Show';
                    }
                } else if (action === 'change') {
                    const inputRow = providerKeysList.querySelector(`[data-key-input-row="${provider}"]`);
                    const actionsRow = providerKeysList.querySelector(`[data-key-actions="${provider}"]`);
                    const input = /** @type {HTMLInputElement | null} */ (providerKeysList.querySelector(`[data-key-input="${provider}"]`));
                    if (inputRow instanceof HTMLElement && actionsRow instanceof HTMLElement) {
                        inputRow.hidden = false;
                        actionsRow.hidden = true;
                        input?.focus();
                    }
                } else if (action === 'remove') {
                    this.removeProviderApiKey(provider);
                }
            });
            providerKeysList.addEventListener('keydown', e => {
                if (e.key !== 'Enter') return;
                const target = e.target instanceof HTMLInputElement ? e.target : null;
                const provider = /** @type {ApiKeyProvider | null} */ (target?.getAttribute('data-key-input'));
                if (provider && target) {
                    this.saveProviderApiKey(provider, target.value.trim());
                    target.value = '';
                }
            });
        }

        const saveBtn = document.getElementById('saveApiKeyBtn');
        const inputEl = /** @type {HTMLInputElement | null} */ (document.getElementById('openaiApiKeyInput'));
        const showBtn = document.getElementById('showApiKeyBtn');
        const changeBtn = document.getElementById('changeApiKeyBtn');
        const removeBtn = document.getElementById('removeApiKeyBtn');
        const overlay = document.getElementById('apiKeyOverlay');
        const overlayInput = /** @type {HTMLInputElement | null} */ (document.getElementById('providerApiKeyOverlayInput'));
        const overlaySaveBtn = document.getElementById('saveApiKeyOverlayBtn');
        const overlayCloseBtn = document.getElementById('closeApiKeyOverlayBtn');
        const openOverlayBtn = document.getElementById('openApiKeyOverlayBtn');

        if (saveBtn && inputEl) {
            saveBtn.addEventListener('click', () => this.saveProviderApiKey('openai', inputEl.value.trim()));
            inputEl.addEventListener('keydown', e => { if (e.key === 'Enter') this.saveProviderApiKey('openai', inputEl.value.trim()); });
        }
        if (overlaySaveBtn && overlayInput) {
            overlaySaveBtn.addEventListener('click', () => this.saveProviderApiKey(this.apiKeyOverlayProvider, overlayInput.value.trim()));
            overlayInput.addEventListener('keydown', e => { if (e.key === 'Enter') this.saveProviderApiKey(this.apiKeyOverlayProvider, overlayInput.value.trim()); });
        }
        if (overlayCloseBtn) overlayCloseBtn.addEventListener('click', () => this.hideApiKeyOverlay(true));
        if (openOverlayBtn) {
            openOverlayBtn.addEventListener('click', () => {
                this.showApiKeyOverlay(BooksTts.apiKeyProviderFor(this.settings.provider) || 'gemini', null);
            });
        }
        if (overlay) {
            overlay.addEventListener('click', e => { if (e.target === overlay) this.hideApiKeyOverlay(true); });
        }
        if (showBtn) {
            showBtn.addEventListener('click', () => {
                const statusEl = document.getElementById('apiKeyStatus');
                if (!statusEl) return;
                if (showBtn.textContent === 'Show') {
                    statusEl.textContent = this.getResearchApiKey();
                    showBtn.textContent = 'Hide';
                } else {
                    showBtn.textContent = 'Show';
                    this.updateApiKeyUI();
                }
            });
        }
        if (changeBtn && inputEl) {
            changeBtn.addEventListener('click', () => {
                const inputRow = document.getElementById('apiKeyInputRow');
                const actionsRow = document.getElementById('apiKeyActions');
                if (inputRow && actionsRow) {
                    inputRow.hidden = false;
                    actionsRow.hidden = true;
                    inputEl.focus();
                }
            });
        }
        if (removeBtn) removeBtn.addEventListener('click', () => this.removeProviderApiKey('openai'));
    }

    setupTtsUI() {
        const providerSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsProvider'));
        const modelSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsModel'));
        const voiceSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsVoice'));
        const customVoiceInput = /** @type {HTMLInputElement | null} */ (document.getElementById('generatorCustomVoiceId'));
        const accentSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsAccent'));
        const styleSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsStyle'));
        const instructionsInput = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('generatorTtsInstructions'));
        const sampleGrid = document.getElementById('voiceSampleGrid');
        const accentGrid = document.getElementById('accentSampleGrid');
        const genderFilterRow = document.getElementById('voiceGenderFilterRow');
        const sampleSourceRow = document.getElementById('voiceSampleSourceRow');

        if (providerSelect) {
            providerSelect.addEventListener('change', () => {
                this.settings.provider = /** @type {TtsProviderId} */ (providerSelect.value);
                this.settings.customVoiceId = '';
                this.settings = BooksTts.normalizeSettings(this.settings, this.extraVoicesByProvider);
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
                const status = document.getElementById('providerCatalogStatus');
                if (status) status.textContent = '';
            });
        }
        if (modelSelect) {
            modelSelect.addEventListener('change', () => {
                this.settings.model = modelSelect.value;
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
            });
        }
        if (voiceSelect) {
            voiceSelect.addEventListener('change', () => {
                this.settings.voice = voiceSelect.value;
                this.settings.customVoiceId = '';
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
            });
        }
        if (customVoiceInput) {
            customVoiceInput.addEventListener('input', () => {
                this.settings.customVoiceId = customVoiceInput.value.trim();
                this.saveSettings();
                const summaryText = BooksTts.settingsSummary(this.settings, this.extraVoicesByProvider);
                const summaryEl = document.getElementById('currentVoiceSummary');
                const settingsSummaryEl = document.getElementById('settingsVoiceSummary');
                if (summaryEl) summaryEl.textContent = summaryText;
                if (settingsSummaryEl) settingsSummaryEl.textContent = summaryText;
                this.renderVoiceSampleButtons();
                this.renderAccentSampleButtons();
                this.refreshVoiceSettingsMismatch();
                this.renderAuditionBench();
            });
        }
        for (const button of document.querySelectorAll('[data-tts-speed-step]')) {
            button.addEventListener('click', () => {
                const step = Number(button.getAttribute('data-tts-speed-step') || 0);
                this.setTtsSpeed((this.settings.speed || 1) + step);
            });
        }
        if (accentSelect) {
            accentSelect.addEventListener('change', () => {
                this.settings.accent = accentSelect.value;
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
            });
        }
        if (styleSelect) {
            styleSelect.addEventListener('change', () => {
                this.settings.style = styleSelect.value;
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
            });
        }
        if (instructionsInput) {
            instructionsInput.addEventListener('input', () => {
                this.settings.instructions = instructionsInput.value;
                this.saveSettings();
                const summaryText = BooksTts.settingsSummary(this.settings, this.extraVoicesByProvider);
                const summaryEl = document.getElementById('currentVoiceSummary');
                const settingsSummaryEl = document.getElementById('settingsVoiceSummary');
                if (summaryEl) summaryEl.textContent = summaryText;
                if (settingsSummaryEl) settingsSummaryEl.textContent = summaryText;
                this.refreshVoiceSettingsMismatch();
            });
        }
        if (genderFilterRow) {
            genderFilterRow.addEventListener('click', e => {
                const target = e.target instanceof HTMLElement ? e.target : null;
                const gender = target?.closest('[data-voice-gender-filter]')?.getAttribute('data-voice-gender-filter');
                if (gender === 'all' || gender === 'male' || gender === 'female') {
                    this.setVoiceGenderFilter(gender);
                }
            });
        }
        if (sampleSourceRow) {
            sampleSourceRow.addEventListener('click', e => {
                const target = e.target instanceof HTMLElement ? e.target : null;
                const source = target?.closest('[data-voice-sample-source]')?.getAttribute('data-voice-sample-source');
                if (source === 'short' || source === 'book') {
                    this.setVoiceSampleSource(source);
                }
            });
        }
        if (sampleGrid) {
            sampleGrid.addEventListener('click', e => {
                const target = e.target instanceof HTMLElement ? e.target : null;
                const voice = target?.closest('[data-voice-sample]')?.getAttribute('data-voice-sample');
                if (voice) void this.playVoiceSample(voice);
            });
        }
        if (accentGrid) {
            accentGrid.addEventListener('click', e => {
                const target = e.target instanceof HTMLElement ? e.target : null;
                const accent = target?.closest('[data-accent-sample]')?.getAttribute('data-accent-sample');
                if (accent) void this.playAccentSample(accent);
            });
        }

        this.bindButton('playCurrentVoiceSampleBtn', () => this.playVoiceSample(BooksTts.effectiveVoiceId(this.settings), { preserveCustomVoiceId: true }));
        this.bindButton('openSettingsVoiceBtn', () => this.jumpToVoiceConfig());
        this.bindButton('openShelfVoiceBtn', () => this.jumpToVoiceConfig());
        this.bindButton('openWorkspaceVoiceBtn', () => this.jumpToVoiceConfig());
        this.bindButton('openTocVoiceBtn', () => this.jumpToVoiceConfig());
        this.bindButton('loadProviderVoicesBtn', () => this.loadProviderVoicesFromApi());
        this.bindButton('createGeminiVoiceBtn', () => this.createGeminiDesignedVoice());
        this.bindButton('jumpToCompareVoicesBtn', () => this.jumpToVoiceCompare());
        this.bindButton('openShelfVoiceCompareBtn', () => this.jumpToVoiceCompare());
        this.bindButton('regenerate15MinBtn', () => this.regenerateNextDuration(900));
        this.bindButton('regenerateChapterBtn', () => this.regenerateViewedOrListeningUnit());
        this.bindButton('regenerateBookBtn', () => this.regenerateAllMismatched());
    }

    jumpToVoiceConfig() {
        const settingsPanel = document.getElementById('settingsPanel');
        if (settingsPanel) settingsPanel.hidden = true;
        const details = /** @type {HTMLDetailsElement | null} */ (document.getElementById('voiceConfigDetails'));
        if (!details) return;
        details.open = true;
        this.syncTtsControls();
        details.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async loadProviderVoicesFromApi() {
        const provider = this.settings.provider;
        const statusEl = document.getElementById('providerCatalogStatus');
        if (!this.hasTtsCredentials(provider)) {
            const keyProvider = BooksTts.apiKeyProviderFor(provider) || 'gemini';
            this.showApiKeyOverlay(keyProvider, () => { void this.loadProviderVoicesFromApi(); });
            return;
        }
        const accentFilter = provider === 'elevenlabs'
            ? (/** @type {HTMLSelectElement | null} */ (document.getElementById('elevenLabsAccentFilter'))?.value || '')
            : '';
        const languageCode = provider === 'gemini'
            ? (/** @type {HTMLSelectElement | null} */ (document.getElementById('geminiCatalogLocaleFilter'))?.value || '')
            : '';
        const genderFilter = provider === 'gemini'
            ? (/** @type {HTMLSelectElement | null} */ (document.getElementById('geminiCatalogGenderFilter'))?.value || '')
            : '';
        if (statusEl) statusEl.textContent = 'Loading voices...';
        try {
            const fetched = await BooksTts.fetchProviderVoices(provider, this.getTtsApiKey(provider), {
                accentFilter,
                languageCode,
                genderFilter
            });
            const existingDesigned = (this.extraVoicesByProvider[provider] || []).filter(v => v.source === 'designed');
            const byId = new Map();
            for (const voice of [...existingDesigned, ...fetched]) {
                if (!byId.has(voice.id)) byId.set(voice.id, voice);
            }
            this.extraVoicesByProvider[provider] = Array.from(byId.values());
            this.saveExtraVoices();
            this.syncTtsControls();
            this.renderAuditionBench();
            if (statusEl) {
                const filterParts = [accentFilter, languageCode, genderFilter].filter(Boolean);
                const filterSuffix = filterParts.length ? ` (${filterParts.join(', ')})` : '';
                statusEl.textContent = fetched.length > 0
                    ? `Loaded ${fetched.length} voices${filterSuffix}.`
                    : (filterParts.length
                        ? `No voices matched${filterSuffix} — try "All locales" or Gemini Voice Design below.`
                        : 'No extra voices returned for this key.');
            }
            this.log('info', `Loaded ${fetched.length} API voices for ${provider}`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (statusEl) statusEl.textContent = message;
            this.log('error', `Could not load ${provider} voices: ${message}`);
        }
    }

    async createGeminiDesignedVoice() {
        const statusEl = document.getElementById('geminiDesignStatus');
        const nameInput = /** @type {HTMLInputElement | null} */ (document.getElementById('geminiDesignName'));
        const langSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('geminiDesignLang'));
        const genderSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('geminiDesignGender'));
        const promptInput = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('geminiDesignPrompt'));

        if (!this.hasTtsCredentials('gemini')) {
            this.showApiKeyOverlay('gemini', () => { void this.createGeminiDesignedVoice(); });
            return;
        }
        if (statusEl) statusEl.textContent = 'Designing voice via Gemini...';
        try {
            const designed = await BooksTts.createGeminiPromptedVoice(this.getTtsApiKey('gemini'), {
                displayName: nameInput?.value || '',
                languageCode: langSelect?.value || 'en-GB',
                gender: genderSelect?.value || 'female',
                prompt: promptInput?.value || '',
                model: this.settings.model
            });
            const existing = (this.extraVoicesByProvider.gemini || []).filter(v => v.id !== designed.id);
            this.extraVoicesByProvider.gemini = [designed, ...existing];
            this.saveExtraVoices();
            this.settings.provider = 'gemini';
            this.settings.voice = designed.id;
            this.settings.customVoiceId = '';
            this.saveSettings();
            this.syncTtsControls();
            this.renderAuditionBench();
            if (statusEl) statusEl.textContent = `Saved & selected "${designed.label}". Tap sample pills below or Compare 1m to audition.`;
            this.log('info', `Created Gemini prompted voice: ${designed.label} (${designed.id})`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (statusEl) statusEl.textContent = message;
            this.log('error', `Gemini Voice Design failed: ${message}`);
        }
    }

    jumpToVoiceCompare() {
        const details = /** @type {HTMLDetailsElement | null} */ (document.getElementById('voiceCompareDetails'));
        if (!details) return;
        details.open = true;
        this.renderAuditionBench();
        details.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    /** @param {AudioSpan} span */
    isSpanMismatched(span) {
        return Boolean(span?.blob) && !BooksTts.settingsMatchForNarration(span.audioSettings, this.settings, this.extraVoicesByProvider);
    }

    refreshVoiceSettingsMismatch() {
        this.renderVoiceMismatchBanner();
        if (this.hasOpenBookInWorkspace()) {
            this.renderToc();
        }
    }

    renderVoiceMismatchBanner() {
        const banner = document.getElementById('voiceMismatchBanner');
        const textEl = document.getElementById('voiceMismatchText');
        const partialBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('regenerate15MinBtn'));
        const chapterBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('regenerateChapterBtn'));
        const bookBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('regenerateBookBtn'));
        if (!banner || !textEl) return;
        if (!this.hasOpenBookInWorkspace() || !this.currentBook || this.audioSpans.length === 0) {
            banner.hidden = true;
            return;
        }
        const targetUnitId = this.viewedUnitId || this.getListeningUnitId() || this.units[0]?.id || '';
        const unitSpans = this.audioSpans.filter(span => span.unitId === targetUnitId && Boolean(span.blob));
        const bookSpans = this.audioSpans.filter(span => Boolean(span.blob));
        const unitMismatch = unitSpans.find(span => this.isSpanMismatched(span));
        const bookMismatch = bookSpans.find(span => this.isSpanMismatched(span));

        if (!unitMismatch && !bookMismatch) {
            banner.hidden = true;
            return;
        }
        const sample = unitMismatch || bookMismatch;
        const oldSummary = BooksTts.settingsSummary(sample?.audioSettings, this.extraVoicesByProvider);
        const newSummary = BooksTts.settingsSummary(this.settings, this.extraVoicesByProvider);
        textEl.textContent = `Existing audio uses "${oldSummary}". Current voice is "${newSummary}".`;
        if (partialBtn) partialBtn.hidden = !bookMismatch;
        if (chapterBtn) {
            chapterBtn.hidden = !unitMismatch;
            const terms = BooksParse.unitDisplayTerms(this.currentBook.unitKind, this.units.length);
            chapterBtn.textContent = this.units.length <= 1 ? 'Regenerate all generated' : `Regenerate ${terms.lowerSingular}`;
        }
        if (bookBtn) bookBtn.hidden = !bookMismatch || this.units.length <= 1;
        banner.hidden = false;
    }

    /**
     * Delete only `spansToReplace`, align listening playhead cleanly if it sat
     * inside a replaced span, and queue contiguous ranges for regeneration.
     * @param {AudioSpan[]} spansToReplace
     */
    async regenerateSpans(spansToReplace) {
        if (!this.currentBook || !this.storage || !Array.isArray(spansToReplace) || spansToReplace.length === 0) return;
        const activeProvider = BooksTts.requireProvider(this.settings.provider);
        if (!this.hasTtsCredentials(activeProvider.id)) {
            const keyProvider = BooksTts.apiKeyProviderFor(activeProvider.id) || 'gemini';
            this.showApiKeyOverlay(keyProvider, () => { void this.regenerateSpans(spansToReplace); });
            this.updateStatus(`${activeProvider.label} API key required to regenerate audio`);
            return;
        }

        const replaceKeys = new Set(spansToReplace.map(span => span.key));
        /** @type {GenerationTarget[]} */
        const targets = [];
        for (const unit of this.units) {
            const unitSpans = spansToReplace
                .filter(span => span.unitId === unit.id)
                .sort((a, b) => a.charStart - b.charStart);
            let groupStart = -1;
            let groupEnd = -1;
            const flushGroup = () => {
                if (groupStart < 0 || groupEnd <= groupStart) return;
                targets.push({
                    unitId: unit.id,
                    charOffset: groupStart,
                    endCharLimit: groupEnd,
                    targetDurationSec: Infinity,
                    generatedSoFarSec: 0,
                    playWhenReady: targets.length === 0
                });
            };
            for (const span of unitSpans) {
                if (groupStart < 0) {
                    groupStart = span.charStart;
                    groupEnd = span.charEnd;
                } else if (span.charStart <= groupEnd + 2) {
                    groupEnd = Math.max(groupEnd, span.charEnd);
                } else {
                    flushGroup();
                    groupStart = span.charStart;
                    groupEnd = span.charEnd;
                }
            }
            flushGroup();
        }
        if (targets.length === 0) return;

        this.stopGeneration();
        const affectedUnitIds = new Set(targets.map(t => t.unitId));
        const listeningUnitId = this.getListeningUnitId();
        const listeningChar = this.currentBook.listeningCharOffset || 0;
        const listeningSpanRemoved = spansToReplace.some(span =>
            span.unitId === listeningUnitId && listeningChar >= span.charStart && listeningChar <= span.charEnd
        );
        if (this.chapterSource && affectedUnitIds.has(listeningUnitId)) {
            this.chapterSource.reset();
            this.showListenPlayer(false);
        }

        await this.storage.deleteAudioSpans(Array.from(replaceKeys));
        this.audioSpans = this.audioSpans.filter(span => !replaceKeys.has(span.key));
        const remainingInListeningUnit = this.audioSpans.some(span => span.unitId === listeningUnitId);
        if (listeningSpanRemoved || (affectedUnitIds.has(listeningUnitId) && !remainingInListeningUnit)) {
            this.currentBook.listeningUnitId = targets[0].unitId;
            this.currentBook.listeningCharOffset = targets[0].charOffset;
            this.currentBook.listeningTimeSec = 0;
        }
        await this.recalculateBookTotals(true);
        this.renderWorkspace();
        await this.generateRange(targets, false);
    }

    /** @param {number} [seconds] */
    async regenerateNextDuration(seconds = 900) {
        if (!this.currentBook) return;
        const orderedMismatched = [];
        for (const unit of this.units) {
            const unitMismatched = this.audioSpans
                .filter(span => span.unitId === unit.id && this.isSpanMismatched(span))
                .sort((a, b) => a.charStart - b.charStart);
            orderedMismatched.push(...unitMismatched);
        }
        if (orderedMismatched.length === 0) return;

        const listeningUnitId = this.getListeningUnitId();
        const listeningIdx = Math.max(0, this.units.findIndex(u => u.id === listeningUnitId));
        const listeningChar = this.currentBook.listeningCharOffset || 0;
        const unitOrder = new Map(this.units.map((u, idx) => [u.id, idx]));

        let ahead = orderedMismatched.filter(span => {
            const idx = unitOrder.get(span.unitId) ?? 0;
            return idx > listeningIdx || (idx === listeningIdx && span.charEnd > listeningChar);
        });
        if (ahead.length === 0) ahead = orderedMismatched;

        /** @type {AudioSpan[]} */
        const selected = [];
        let accSec = 0;
        for (const span of ahead) {
            selected.push(span);
            accSec += Math.max(1, span.durationSec || 0);
            if (accSec >= seconds) break;
        }
        await this.regenerateSpans(selected);
    }

    /** @param {string} unitId */
    async regenerateUnit(unitId) {
        if (!this.currentBook) return;
        const unitSpans = this.audioSpans
            .filter(span => span.unitId === unitId && Boolean(span.blob))
            .sort((a, b) => a.charStart - b.charStart);
        const mismatched = unitSpans.filter(span => this.isSpanMismatched(span));
        await this.regenerateSpans(mismatched.length > 0 ? mismatched : unitSpans);
    }

    async regenerateViewedOrListeningUnit() {
        const unitId = this.viewedUnitId || this.getListeningUnitId() || this.units[0]?.id || '';
        if (!unitId) return;
        await this.regenerateUnit(unitId);
    }

    async regenerateAllMismatched() {
        if (!this.currentBook) return;
        const mismatched = this.audioSpans.filter(span => this.isSpanMismatched(span));
        await this.regenerateSpans(mismatched);
    }

    initAuditions() {
        for (const provider of BooksTts.providers()) {
            this.auditions[provider.id] = {
                state: 'idle',
                statusText: '',
                blob: null,
                sizeBytes: 0,
                durationSec: 0,
                elapsedMs: 0,
                convertedFrom: null,
                settings: null
            };
        }
    }

    setupAuditionUI() {
        this.bindButton('auditionSourceChapterBtn', () => this.setAuditionSource('chapter'));
        this.bindButton('auditionSourceSampleBtn', () => this.setAuditionSource('sample'));
        this.bindButton('generateAllAuditionsBtn', () => this.generateAllAuditions());
        this.bindButton('stopAuditionsBtn', () => this.stopAuditions());

        const kokoroToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('includeKokoroAuditionToggle'));
        if (kokoroToggle) {
            kokoroToggle.addEventListener('change', () => this.renderAuditionBench());
        }

        const optionList = document.getElementById('auditionOptionList');
        if (optionList) {
            optionList.addEventListener('click', event => {
                const target = event.target instanceof HTMLElement ? event.target : null;
                const button = target?.closest('[data-audition-action][data-audition-provider]');
                if (!button) return;
                const action = button.getAttribute('data-audition-action');
                const providerId = /** @type {TtsProviderId | null} */ (button.getAttribute('data-audition-provider'));
                if (!action || !providerId) return;
                if (action === 'add-key') {
                    const keyProvider = BooksTts.apiKeyProviderFor(providerId);
                    if (keyProvider) this.showApiKeyOverlay(keyProvider, () => this.renderAuditionBench());
                } else if (action === 'generate') {
                    void this.generateAuditionForProvider(providerId, { batch: false });
                } else if (action === 'play') {
                    void this.playAudition(providerId);
                } else if (action === 'download') {
                    this.downloadAudition(providerId);
                } else if (action === 'use') {
                    this.useAuditionOption(providerId);
                }
            });
        }
        this.renderAuditionPassageInfo();
    }

    /** @param {'chapter' | 'sample'} source */
    setAuditionSource(source) {
        this.auditionSource = source === 'chapter' && this.hasOpenBookInWorkspace() ? 'chapter' : 'sample';
        this.renderAuditionPassageInfo();
    }

    getAuditionPassageText() {
        if (this.auditionSource === 'chapter' && this.hasOpenBookInWorkspace()) {
            const unit = this.getViewedUnit() || this.getListeningUnit();
            const rawText = unit?.text || '';
            if (rawText.trim()) return BooksTts.extractOneMinuteExcerpt(rawText, this.settings.speed);
        }
        return BooksTts.extractOneMinuteExcerpt(AUDITION_PASSAGE_TEXT, this.settings.speed);
    }

    renderAuditionPassageInfo() {
        const chapterBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('auditionSourceChapterBtn'));
        const sampleBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('auditionSourceSampleBtn'));
        const metaEl = document.getElementById('auditionPassageMeta');
        const textEl = document.getElementById('auditionPassageText');
        const hasOpenChapter = Boolean(this.hasOpenBookInWorkspace() && (this.getViewedUnit() || this.getListeningUnit())?.text);
        if (chapterBtn) chapterBtn.disabled = !hasOpenChapter;
        if (this.auditionSource === 'chapter' && !hasOpenChapter) this.auditionSource = 'sample';

        const usingChapter = this.auditionSource === 'chapter';
        if (chapterBtn) chapterBtn.classList.toggle('selected', usingChapter);
        if (sampleBtn) sampleBtn.classList.toggle('selected', !usingChapter);

        const passage = this.getAuditionPassageText();
        const words = passage.split(/\s+/).filter(Boolean).length;
        const estSec = BooksParse.estimateDuration(words, this.settings.speed);
        const sourceLabel = usingChapter
            ? `From ${(this.getViewedUnit() || this.getListeningUnit())?.title || 'current chapter'}`
            : 'Built-in sample passage';
        if (metaEl) metaEl.textContent = `${sourceLabel} · ${words} words (${passage.length} chars) · ~${this.formatDuration(estSec)} at ${BooksTts.formatSpeed(this.settings.speed)}x`;
        if (textEl) textEl.textContent = passage;
    }

    renderAuditionBench() {
        this.renderAuditionPassageInfo();
        const listEl = document.getElementById('auditionOptionList');
        const summaryEl = document.getElementById('voiceCompareSummary');
        const generateAllBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('generateAllAuditionsBtn'));
        const stopBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('stopAuditionsBtn'));
        const includeKokoro = /** @type {HTMLInputElement | null} */ (document.getElementById('includeKokoroAuditionToggle'))?.checked ?? true;

        const readyCount = BooksTts.providers().filter(p => (p.id !== 'kokoro' || includeKokoro) && this.hasTtsCredentials(p.id)).length;
        const doneCount = Object.values(this.auditions).filter(item => item.state === 'done').length;
        if (summaryEl) {
            summaryEl.textContent = doneCount > 0
                ? `${doneCount} sample${doneCount === 1 ? '' : 's'} ready (${readyCount} enabled)`
                : `${readyCount} of 6 ready`;
        }
        if (generateAllBtn) generateAllBtn.disabled = this.auditionRunning || readyCount === 0;
        if (stopBtn) stopBtn.hidden = !this.auditionRunning;
        if (!listEl) return;

        listEl.innerHTML = BooksTts.providers().map(provider => {
            const entry = this.auditions[provider.id];
            const sampleSettings = BooksTts.auditionSettingsForProvider(provider.id, this.settings, this.extraVoicesByProvider);
            const model = BooksTts.modelFor(provider.id, sampleSettings.model);
            const voiceMeta = BooksTts.voiceFor(provider.id, BooksTts.effectiveVoiceId(sampleSettings), this.extraVoicesByProvider);
            const baseVoiceName = voiceMeta?.label || BooksTts.effectiveVoiceId(sampleSettings);
            const accentSpec = BooksTts.supportsInstructions(provider.id, sampleSettings.model) && sampleSettings.accent !== 'default'
                ? TTS_ACCENTS.find(a => a.id === sampleSettings.accent)
                : null;
            const voiceName = accentSpec ? `${baseVoiceName} · ${accentSpec.label}` : baseVoiceName;
            const hasKey = this.hasTtsCredentials(provider.id);
            const isSelected = this.settings.provider === provider.id;

            let badgeClass = '';
            let statusText = '';
            if (entry.state === 'generating') {
                badgeClass = 'is-busy';
                statusText = entry.statusText || 'Generating...';
            } else if (entry.state === 'done' && entry.blob) {
                badgeClass = 'is-done';
                const convNote = entry.convertedFrom ? ` · ${entry.convertedFrom.toUpperCase()} -> MP3` : '';
                const durNote = entry.durationSec > 0 ? this.formatDuration(entry.durationSec) : 'MP3';
                statusText = `${durNote} · ${this.formatFileSize(entry.sizeBytes)} · ${(entry.elapsedMs / 1000).toFixed(1)}s${convNote}`;
            } else if (entry.state === 'error') {
                badgeClass = 'is-error';
                statusText = entry.statusText || 'Failed';
            } else if (!hasKey) {
                statusText = 'Needs API key';
            } else {
                statusText = provider.id === 'kokoro' && !includeKokoro ? 'Ready (unchecked for batch)' : 'Ready';
            }

            const isPlaying = this.auditionPlayingProvider === provider.id && this.auditionAudio && !this.auditionAudio.paused;
            const buttons = [];
            if (!hasKey && provider.apiKeyProvider) {
                buttons.push(`<button class="panel-action-btn" type="button" data-audition-action="add-key" data-audition-provider="${escapeHtml(provider.id)}">Add key</button>`);
            } else {
                const genLabel = entry.state === 'done' ? 'Regen 1m' : 'Generate 1m';
                buttons.push(`<button class="secondary-btn" type="button" data-audition-action="generate" data-audition-provider="${escapeHtml(provider.id)}"${this.auditionRunning ? ' disabled' : ''}>${genLabel}</button>`);
            }
            if (entry.blob) {
                buttons.push(`<button class="vf-btn${isPlaying ? ' playing' : ''}" type="button" data-audition-action="play" data-audition-provider="${escapeHtml(provider.id)}">${isPlaying ? 'Pause' : 'Play'}</button>`);
                buttons.push(`<button class="panel-action-btn" type="button" data-audition-action="download" data-audition-provider="${escapeHtml(provider.id)}">MP3</button>`);
                buttons.push(`<button class="primary-btn" type="button" data-audition-action="use" data-audition-provider="${escapeHtml(provider.id)}">${isSelected ? 'Selected' : 'Use this'}</button>`);
            }

            return `
                <div class="audition-row${isSelected ? ' is-active-provider' : ''}" data-audition-row="${escapeHtml(provider.id)}">
                    <div class="audition-row-head">
                        <div class="audition-row-title">
                            <strong>${escapeHtml(provider.label)}</strong>
                            <span>${escapeHtml(voiceName)} · ${escapeHtml(model.price)}</span>
                        </div>
                        <span class="audition-status-pill ${badgeClass}">${escapeHtml(statusText)}</span>
                    </div>
                    <div class="audition-row-actions">${buttons.join('')}</div>
                </div>
            `;
        }).join('');
    }

    /** @param {string} message @param {'info' | 'warn' | 'error'} [level] */
    setAuditionBanner(message, level = 'info') {
        const banner = document.getElementById('auditionStatusBanner');
        if (!banner) return;
        const clean = message.trim();
        banner.hidden = !clean;
        banner.textContent = clean;
        banner.classList.toggle('is-warn', level === 'warn');
        banner.classList.toggle('is-error', level === 'error');
    }

    /** @param {Blob} blob @returns {Promise<number>} */
    measureAudioBlobDuration(blob) {
        return new Promise(resolve => {
            if (typeof Audio === 'undefined') {
                resolve(0);
                return;
            }
            const url = URL.createObjectURL(blob);
            const probe = new Audio();
            let settled = false;
            const finish = duration => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                probe.removeAttribute('src');
                URL.revokeObjectURL(url);
                resolve(Number.isFinite(duration) && duration > 0 ? duration : 0);
            };
            const timer = setTimeout(() => finish(0), 1500);
            probe.addEventListener('loadedmetadata', () => finish(probe.duration));
            probe.addEventListener('error', () => finish(0));
            probe.src = url;
        });
    }

    /**
     * @param {TtsProviderId} providerId
     * @param {{ batch?: boolean, signal?: AbortSignal | null }} [options]
     */
    async generateAuditionForProvider(providerId, options = {}) {
        const provider = BooksTts.requireProvider(providerId);
        if (!this.hasTtsCredentials(providerId)) {
            if (!options.batch && provider.apiKeyProvider) {
                this.showApiKeyOverlay(provider.apiKeyProvider, () => {
                    void this.generateAuditionForProvider(providerId, { batch: false });
                });
            }
            return;
        }
        if (this.auditionPlayingProvider === providerId) this.stopAuditionAudio();
        const sampleSettings = BooksTts.auditionSettingsForProvider(providerId, this.settings, this.extraVoicesByProvider);
        const passage = this.getAuditionPassageText();
        const entry = this.auditions[providerId];
        entry.state = 'generating';
        entry.statusText = 'Starting...';
        entry.settings = sampleSettings;
        if (!options.batch) this.setAuditionBanner(`Generating 1-minute sample for ${provider.label}...`, 'info');
        this.renderAuditionBench();

        try {
            const result = await BooksTts.synthesizeToMp3(passage, sampleSettings, {
                apiKey: this.getTtsApiKey(providerId),
                signal: options.signal || null,
                extraVoicesByProvider: this.extraVoicesByProvider,
                onProgress: msg => {
                    entry.statusText = msg;
                    this.renderAuditionBench();
                }
            });
            const durationSec = await this.measureAudioBlobDuration(result.blob);
            entry.state = 'done';
            entry.blob = result.blob;
            entry.sizeBytes = result.blob.size;
            entry.durationSec = durationSec;
            entry.elapsedMs = result.elapsedMs;
            entry.convertedFrom = result.convertedFrom;
            entry.statusText = 'Ready';
            if (!options.batch) this.setAuditionBanner(`${provider.label} 1-minute MP3 ready (${this.formatFileSize(result.blob.size)}).`, 'info');
            this.log('info', `Audition ready (${provider.label}): ${this.formatFileSize(result.blob.size)}, ${(result.elapsedMs / 1000).toFixed(1)}s`);
        } catch (error) {
            const cancelled = Boolean(options.signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
            entry.state = cancelled ? 'idle' : 'error';
            entry.statusText = cancelled ? '' : (error instanceof Error ? error.message : String(error));
            if (!cancelled) {
                if (!options.batch) this.setAuditionBanner(`${provider.label} failed: ${entry.statusText}`, 'error');
                this.log('error', `Audition failed (${provider.label}): ${entry.statusText}`);
            }
        }
        this.renderAuditionBench();
    }

    async generateAllAuditions() {
        if (this.auditionRunning) return;
        const includeKokoro = /** @type {HTMLInputElement | null} */ (document.getElementById('includeKokoroAuditionToggle'))?.checked ?? true;
        const targets = BooksTts.providers().filter(provider => {
            if (provider.id === 'kokoro' && !includeKokoro) return false;
            return this.hasTtsCredentials(provider.id);
        });
        if (targets.length === 0) {
            this.setAuditionBanner('Add at least one cloud API key or enable On-phone Kokoro to run 1-minute comparisons.', 'warn');
            return;
        }
        const abort = new AbortController();
        this.auditionAbort = abort;
        this.auditionRunning = true;
        this.renderAuditionBench();
        let completed = 0;
        let failed = 0;
        try {
            for (let i = 0; i < targets.length; i++) {
                if (abort.signal.aborted) break;
                const provider = targets[i];
                this.setAuditionBanner(`Generating 1m clips: ${i + 1}/${targets.length} (${provider.label})...`, 'info');
                await this.generateAuditionForProvider(provider.id, { batch: true, signal: abort.signal });
                if (this.auditions[provider.id]?.state === 'done') completed++;
                else if (this.auditions[provider.id]?.state === 'error') failed++;
            }
            if (abort.signal.aborted) {
                this.setAuditionBanner(`Stopped 1-minute audition batch (${completed} ready).`, 'warn');
            } else {
                const level = failed > 0 ? (completed > 0 ? 'warn' : 'error') : 'info';
                this.setAuditionBanner(`1-minute audition complete: ${completed} ready${failed ? `, ${failed} failed` : ''}.`, level);
            }
        } finally {
            this.auditionRunning = false;
            this.auditionAbort = null;
            this.renderAuditionBench();
        }
    }

    stopAuditions() {
        this.auditionAbort?.abort();
    }

    /** @param {TtsProviderId} providerId */
    async playAudition(providerId) {
        const entry = this.auditions[providerId];
        if (!entry?.blob) return;
        if (this.auditionPlayingProvider === providerId && this.auditionAudio && !this.auditionAudio.paused) {
            this.stopAuditionAudio();
            this.renderAuditionBench();
            return;
        }
        if (this.chapterSource && !this.chapterSource.paused) this.chapterSource.pause();
        this.clearVoiceSampleAudio();
        this.stopAuditionAudio();

        this.auditionAudioUrl = URL.createObjectURL(entry.blob);
        this.auditionAudio = new Audio(this.auditionAudioUrl);
        this.auditionAudio.volume = AudioVolume.MEDIA_GAIN;
        this.auditionPlayingProvider = providerId;
        this.auditionAudio.addEventListener('ended', () => {
            this.stopAuditionAudio();
            this.renderAuditionBench();
        });
        this.renderVoiceSampleButtons();
        this.renderAuditionBench();
        try {
            await this.auditionAudio.play();
        } catch (error) {
            this.stopAuditionAudio();
            this.setAuditionBanner(`Could not play sample: ${error instanceof Error ? error.message : String(error)}`, 'error');
            this.renderAuditionBench();
        }
    }

    stopAuditionAudio() {
        if (this.auditionAudio) this.auditionAudio.pause();
        if (this.auditionAudioUrl) URL.revokeObjectURL(this.auditionAudioUrl);
        this.auditionAudio = null;
        this.auditionAudioUrl = null;
        this.auditionPlayingProvider = null;
    }

    /** @param {TtsProviderId} providerId */
    downloadAudition(providerId) {
        const entry = this.auditions[providerId];
        if (!entry?.blob) return;
        this.downloadBlob(entry.blob, `books-audition-${providerId}.mp3`);
    }

    /** @param {TtsProviderId} providerId */
    useAuditionOption(providerId) {
        this.stopAuditionAudio();
        const entry = this.auditions[providerId];
        const chosen = entry?.settings || BooksTts.auditionSettingsForProvider(providerId, this.settings, this.extraVoicesByProvider);
        this.settings = BooksTts.normalizeSettings({ ...chosen, speakAiAnswers: this.settings.speakAiAnswers }, this.extraVoicesByProvider);
        this.saveSettings();
        this.syncTtsControls();
        this.updateApiKeyUI();
        this.renderAuditionBench();
        const provider = BooksTts.requireProvider(providerId);
        this.setAuditionBanner(`Active Books voice switched to ${provider.label}.`, 'info');
        this.updateStatus(`Books voice set to ${provider.label}`);
    }

    setupLibraryUI() {
        const uploadButton = document.getElementById('uploadButton');
        const fileInput = /** @type {HTMLInputElement | null} */ (document.getElementById('fileInput'));
        const savedBookList = document.getElementById('savedBookList');
        const librarySearch = /** @type {HTMLInputElement | null} */ (document.getElementById('librarySearch'));

        if (uploadButton && fileInput) uploadButton.addEventListener('click', () => fileInput.click());
        if (fileInput) {
            fileInput.addEventListener('change', e => {
                const target = /** @type {HTMLInputElement} */ (e.target);
                if (target.files && target.files[0]) void this.importFile(target.files[0]);
                target.value = '';
            });
        }
        if (savedBookList) {
            savedBookList.addEventListener('click', e => {
                const target = e.target instanceof HTMLElement ? e.target : null;
                const id = target?.closest('.saved-book-item[data-book-id]')?.getAttribute('data-book-id');
                if (id) void this.openBook(id);
            });
        }
        if (librarySearch) {
            librarySearch.addEventListener('input', () => {
                this.libraryQuery = librarySearch.value.trim().toLowerCase();
                this.renderLibrary();
            });
        }
        this.bindButton('shelfActiveBtn', () => this.setArchiveView(false));
        this.bindButton('shelfArchiveBtn', () => this.setArchiveView(true));
    }

    setupUrlImportUI() {
        const urlInput = /** @type {HTMLInputElement | null} */ (document.getElementById('urlInput'));
        const filter = /** @type {HTMLInputElement | null} */ (document.getElementById('urlImportFilter'));
        const links = document.getElementById('urlImportLinks');

        this.bindButton('importUrlButton', () => this.startUrlImport());
        if (urlInput) urlInput.addEventListener('keydown', e => { if (e.key === 'Enter') void this.startUrlImport(); });
        this.bindButton('urlImportSelectAll', () => this.setAllUrlImportLinks(true));
        this.bindButton('urlImportSelectNone', () => this.setAllUrlImportLinks(false));
        this.bindButton('urlImportInvert', () => this.invertUrlImportLinks());
        this.bindButton('urlImportSubmitBtn', () => this.submitUrlImport());
        this.bindButton('urlImportCancelBtn', () => this.cancelUrlImport());
        if (filter) filter.addEventListener('input', () => this.filterUrlImportLinks(filter.value));
        if (links) links.addEventListener('change', () => this.updateUrlImportSubmitLabel());
    }

    setupWorkspaceUI() {
        const navTabs = document.getElementById('workspaceNavTabs');
        if (navTabs) {
            navTabs.addEventListener('click', e => {
                const target = e.target instanceof HTMLElement ? e.target : null;
                const view = target?.closest('[data-books-view]')?.getAttribute('data-books-view');
                if (view === 'contents' || view === 'read' || view === 'research' || view === 'manage') {
                    this.setActiveView(view);
                }
            });
        }

        const tocList = document.getElementById('tocList');
        if (tocList) tocList.addEventListener('click', e => this.handleTocClick(e));
        const tocFilter = /** @type {HTMLInputElement | null} */ (document.getElementById('tocFilterInput'));
        if (tocFilter) {
            tocFilter.addEventListener('input', () => {
                this.tocQuery = tocFilter.value.trim().toLowerCase();
                this.renderToc();
            });
        }

        const readerView = document.getElementById('readerView');
        if (readerView) readerView.addEventListener('click', e => this.handleReaderClick(e));

        const readerSearch = /** @type {HTMLInputElement | null} */ (document.getElementById('readerSearch'));
        const readerSearchClearBtn = document.getElementById('readerSearchClearBtn');
        const readerSearchResults = document.getElementById('readerSearchResults');
        if (readerSearch) {
            readerSearch.addEventListener('input', () => {
                this.readerQuery = readerSearch.value.trim();
                if (readerSearchClearBtn) readerSearchClearBtn.hidden = !this.readerQuery;
                this.renderReaderSearchResults();
                this.renderReader();
            });
        }
        if (readerSearchClearBtn && readerSearch) {
            readerSearchClearBtn.addEventListener('click', () => {
                readerSearch.value = '';
                this.readerQuery = '';
                readerSearchClearBtn.hidden = true;
                this.renderReaderSearchResults();
                this.renderReader();
            });
        }
        if (readerSearchResults) {
            readerSearchResults.addEventListener('click', e => {
                const target = e.target instanceof HTMLElement ? e.target : null;
                const unitId = target?.closest('[data-search-unit-id]')?.getAttribute('data-search-unit-id');
                if (unitId) this.openUnitInReader(unitId, { markRead: false, switchView: true, scrollToTop: true });
            });
        }

        const autoToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('autoGenerateAheadToggle'));
        if (autoToggle) {
            autoToggle.addEventListener('change', () => {
                this.autoGenerateAhead = autoToggle.checked;
                if (this.autoGenerateAhead) this.ensureGeneratedAhead();
            });
        }

        document.addEventListener('keydown', e => {
            if (e.key !== 'Escape') return;
            const apiOverlay = document.getElementById('apiKeyOverlay');
            if (apiOverlay && !apiOverlay.hidden) {
                this.hideApiKeyOverlay(true);
                return;
            }
            const urlOverlay = document.getElementById('urlImportOverlay');
            if (urlOverlay && !urlOverlay.hidden) {
                this.cancelUrlImport();
                return;
            }
            if (document.body.classList.contains('reader-fullscreen-mode')) {
                this.setReaderFullscreen(false);
            }
        });

        this.bindButton('backToLibraryBtn', () => this.backToLibrary());
        this.bindButton('readerShowTocBtn', () => this.setActiveView('contents'));
        this.bindButton('readerPrevChapterBtn', () => this.stepViewedUnit(-1));
        this.bindButton('readerNextChapterBtn', () => this.stepViewedUnit(1));
        this.bindButton('readerFooterPrevBtn', () => this.stepViewedUnit(-1));
        this.bindButton('readerFooterNextBtn', () => this.stepViewedUnit(1));
        this.bindButton('readerFooterAudioBtn', () => this.playOrGenerateViewedUnit());
        this.bindButton('goToLatestReadBtn', () => this.goToLatestRead());
        this.bindButton('goToPlayingSectionBtn', () => this.goToPlayingUnit());
        this.bindButton('readerFullscreenBtn', () => this.toggleReaderFullscreen());

        this.bindButton('generateNext15Btn', () => this.generateNextDuration(15 * 60, false));
        this.bindButton('generateNext60Btn', () => this.generateNextDuration(60 * 60, false));
        this.bindButton('generateAllBtn', () => this.generateAllRemaining());
        this.bindButton('cancelGenerationBtn', () => this.cancelGeneration());
        this.bindButton('dismissGenerationBtn', () => this.dismissGenerationBar());

        this.bindButton('downloadOriginalBtn', () => this.downloadCurrentOriginal());
        this.bindButton('downloadCurrentChapterBtn', () => this.downloadCurrentUnitAudio());
        this.bindButton('downloadCombinedBtn', () => this.downloadCombinedBookAudio());
        this.bindButton('toggleArchiveCurrentBookBtn', () => this.toggleCurrentBookArchive());
        this.bindButton('deleteAllAudioBtn', () => this.deleteCurrentBookAudio());
        this.bindButton('deleteBookBtn', () => this.requestDeleteCurrentBook());
        this.bindButton('clearLogBtn', () => this.clearLog());
    }

    setupPlayerUI() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (audio) {
            audio.volume = AudioVolume.MEDIA_GAIN;
            this.chapterSource = new BookChapterSource({
                audioElement: audio,
                onNeedAudioAt: request => { void this.handleNeedAudioAt(request); },
                onSpanDurationDecoded: (span, actualDurationSec) => { void this.handleSpanDurationDecoded(span, actualDurationSec); },
                onPositionChanged: snapshot => this.handleSourcePositionChanged(snapshot),
                onPlaybackError: (message, recoverable) => {
                    this.setPlayerNotice(message, recoverable ? 'error' : 'info');
                    this.updateStatus(message);
                    if (recoverable) this.log('error', message);
                }
            });
            this.mediaPlayer = MediaPlayer.attach(this.chapterSource, {
                stage: audio,
                kind: 'audio',
                title: 'Books',
                resume: false,
                halfJumps: true,
                skips: [30]
            });
            this.chapterSource.addEventListener('play', () => this.handleSourcePlay());
            this.chapterSource.addEventListener('pause', () => this.handleSourcePause());
            this.chapterSource.addEventListener('ended', () => { void this.handleSourceEnded(); });
        }
        const listenPlayer = document.getElementById('listenPlayer');
        if (listenPlayer) {
            listenPlayer.addEventListener('media-player:seek', event => this.recordPlayerSeek(event.detail));
        }
        this.bindButton('playFromProgressBtn', () => this.playFromProgress());
    }

    setupAiQuestionUI() {
        const speakToggles = ['speakAiAnswersToggle', 'settingsSpeakAiAnswersToggle']
            .map(id => /** @type {HTMLInputElement | null} */ (document.getElementById(id)))
            .filter(/** @returns {toggle is HTMLInputElement} */ toggle => Boolean(toggle));
        for (const speakToggle of speakToggles) {
            speakToggle.checked = this.settings.speakAiAnswers;
            speakToggle.addEventListener('change', () => {
                this.settings.speakAiAnswers = speakToggle.checked;
                this.saveSettings();
                for (const peer of speakToggles) peer.checked = this.settings.speakAiAnswers;
                if (!this.settings.speakAiAnswers && this.aiAnswerSpeaking) this.stopAiAnswerSpeech();
            });
        }
        this.bindButton('aiQuestionBtn', () => this.openAiQuestion());
        this.bindButton('askAiQuestionBtn', () => this.askAiQuestionFromInput());
        this.bindButton('repeatAiAnswerBtn', () => this.toggleAiAnswerSpeech());
        const answerNavigation = document.getElementById('aiAnswerNavigation');
        if (answerNavigation) answerNavigation.addEventListener('click', event => this.handleAiAnswerNavigation(event));
        const researchHistory = document.getElementById('aiResearchHistoryList');
        if (researchHistory) researchHistory.addEventListener('click', event => this.handleAiResearchHistoryClick(event));
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        if (input) {
            input.addEventListener('input', () => this.renderAiQuestionRequestPreview());
            input.addEventListener('keydown', event => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    void this.askAiQuestionFromInput();
                }
            });
        }
        const route = document.getElementById('aiResearchRoute');
        if (route) route.textContent = BOOK_QUESTION_MODEL_LABEL;
    }

    /** @param {string} id @param {() => (void | Promise<void>)} handler */
    bindButton(id, handler) {
        const button = document.getElementById(id);
        if (!button) return;
        button.addEventListener('click', () => {
            try {
                const result = handler();
                if (result && typeof result.catch === 'function') {
                    result.catch(error => this.reportActionFailure(id, error));
                }
            } catch (error) {
                this.reportActionFailure(id, error);
            }
        });
    }

    /** @param {string} action @param {unknown} error */
    reportActionFailure(action, error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log('error', `Action ${action} failed: ${message}`);
        this.updateStatus(`Error: ${message}`);
    }

    // =========================================================================
    // VIEW SWITCHING & WORKSPACE NAVIGATION
    // =========================================================================

    /** @param {BooksView} view */
    setActiveView(view) {
        this.activeView = view;
        const workspace = document.getElementById('bookWorkspace');
        if (workspace) workspace.dataset.view = view;
        const split = document.getElementById('workspaceSplit');
        const research = document.getElementById('booksViewResearch');
        const manage = document.getElementById('booksViewManage');
        const isSplit = view === 'contents' || view === 'read';
        if (split) split.hidden = !isSplit;
        if (research) research.hidden = view !== 'research';
        if (manage) manage.hidden = view !== 'manage';

        for (const button of document.querySelectorAll('#workspaceNavTabs [data-books-view]')) {
            const isSelected = button.getAttribute('data-books-view') === view;
            button.classList.toggle('selected', isSelected);
            button.setAttribute('aria-pressed', String(isSelected));
        }

        if (view === 'research') {
            this.prepareAiQuestion(false);
        } else if (view === 'manage') {
            this.renderHistoryPanel();
        }
    }

    updateViewTabBadges() {
        const contentsBtn = document.getElementById('tabContentsBtn');
        const researchBtn = document.getElementById('tabResearchBtn');
        if (contentsBtn) {
            contentsBtn.textContent = this.units.length > 1 ? `Contents (${this.units.length})` : 'Contents';
        }
        if (researchBtn) {
            researchBtn.textContent = this.researchEntries.length ? `Research (${this.researchEntries.length})` : 'Research';
        }
    }

    /** @param {boolean} show */
    showWorkspace(show) {
        const library = document.getElementById('booksLibraryPanel');
        const workspace = document.getElementById('bookWorkspace');
        const shell = document.getElementById('booksShell');
        if (library) library.hidden = show;
        if (workspace) workspace.hidden = !show;
        if (shell) shell.classList.toggle('book-open', show);
        document.body.classList.toggle('books-workspace-open', show);
        this.renderVoiceSampleControls();
        this.renderVoiceMismatchBanner();
    }

    backToLibrary() {
        this.bookOpenId++;
        this.currentBookFile = null;
        this.lastSavedListenKey = '';
        this.setReaderFullscreen(false);
        this.resetAudioPlayerForBookSwitch();
        this.showWorkspace(false);
        this.updateStatus('Bookshelf');
        this.renderLibrary();
        this.renderAuditionBench();
    }

    toggleReaderFullscreen() {
        this.setReaderFullscreen(!document.body.classList.contains('reader-fullscreen-mode'));
    }

    /** @param {boolean} enabled */
    setReaderFullscreen(enabled) {
        if (enabled && this.activeView !== 'read') this.setActiveView('read');
        document.body.classList.toggle('reader-fullscreen-mode', enabled);
        const button = document.getElementById('readerFullscreenBtn');
        if (button) button.textContent = enabled ? 'Exit fullscreen' : 'Fullscreen';
    }

    // =========================================================================
    // BOOKSHELF & LIBRARY
    // =========================================================================

    async refreshLibrary() {
        if (!this.storage) return;
        this.books = await this.storage.getBooks();
        this.renderLibrary();
    }

    /** @param {boolean} archived */
    setArchiveView(archived) {
        if (this.showArchivedBooks === archived) return;
        this.showArchivedBooks = archived;
        this.showWorkspace(false);
        this.currentBook = null;
        this.currentBookFile = null;
        this.lastSavedListenKey = '';
        this.units = [];
        this.audioSpans = [];
        this.unitTimelines = new Map();
        this.viewedUnitId = '';
        this.updateStatus(this.showArchivedBooks ? 'Archive' : 'Bookshelf');
        this.renderLibrary();
    }

    renderLibrary() {
        const list = document.getElementById('savedBookList');
        if (!list) return;
        const activeCount = this.books.filter(book => !this.isBookArchived(book)).length;
        const archivedCount = this.books.length - activeCount;

        const activeBtn = document.getElementById('shelfActiveBtn');
        const archiveBtn = document.getElementById('shelfArchiveBtn');
        if (activeBtn) {
            activeBtn.textContent = `Active (${activeCount})`;
            activeBtn.classList.toggle('selected', !this.showArchivedBooks);
            activeBtn.setAttribute('aria-pressed', String(!this.showArchivedBooks));
        }
        if (archiveBtn) {
            archiveBtn.textContent = `Archive (${archivedCount})`;
            archiveBtn.classList.toggle('selected', this.showArchivedBooks);
            archiveBtn.setAttribute('aria-pressed', String(this.showArchivedBooks));
        }

        const scopedBooks = this.books.filter(book => this.isBookArchived(book) === this.showArchivedBooks);
        this.renderLibraryProgressSummary(scopedBooks);
        const books = scopedBooks.filter(book => {
            if (!this.libraryQuery) return true;
            return `${book.title} ${book.author} ${book.fileName}`.toLowerCase().includes(this.libraryQuery);
        });
        if (books.length === 0) {
            const label = this.showArchivedBooks ? 'archived books' : 'active books';
            list.innerHTML = `<div class="library-empty">No matching ${label}.</div>`;
            return;
        }
        list.innerHTML = books.map(book => {
            const selectedClass = this.currentBook?.id === book.id ? ' selected' : '';
            const readPercent = this.getBookReadPercent(book);
            const audioPercent = this.getBookGeneratedPercent(book);
            const readyText = `${this.formatDuration(book.generatedDurationSec || 0)} ready`;
            const authorHtml = book.author
                ? `<span class="saved-book-author">${escapeHtml(book.author)}</span>`
                : '';
            return `
                <button class="saved-book-item${selectedClass}" type="button" data-book-id="${escapeHtml(book.id)}">
                    <div class="saved-book-main">
                        <span class="saved-book-title">${escapeHtml(book.title)}</span>
                        ${authorHtml}
                    </div>
                    <span class="saved-book-meta">
                        <span>Read <strong>${readPercent}%</strong></span>
                        <span>Audio <strong>${audioPercent}%</strong></span>
                        ${this.formatDurationHtml(book.estimatedDurationSec)}
                        <span>${escapeHtml(readyText)}</span>
                    </span>
                    <span class="saved-book-progress-bars" title="Read ${readPercent}%, audio ${audioPercent}%">
                        <span class="saved-book-progress read"><span class="saved-book-progress-fill" style="width: ${readPercent}%"></span></span>
                        <span class="saved-book-progress mp3"><span class="saved-book-progress-fill" style="width: ${audioPercent}%"></span></span>
                    </span>
                </button>
            `;
        }).join('');
    }

    /** @param {BookRecord[]} books */
    renderLibraryProgressSummary(books = this.books) {
        const summary = document.getElementById('libraryProgressSummary');
        if (!summary) return;
        const scope = this.showArchivedBooks ? 'Archive' : 'Bookshelf';
        if (books.length === 0) {
            summary.innerHTML = `<strong>${scope}</strong><span>${this.showArchivedBooks ? 'No archived books.' : 'No books imported yet.'}</span>`;
            return;
        }
        const totalChars = books.reduce((sum, book) => sum + (book.charCount || 0), 0);
        const readChars = books.reduce((sum, book) => sum + Math.max(0, Math.min(book.charCount || 0, book.readingCharOffset || 0)), 0);
        const totalDuration = books.reduce((sum, book) => sum + (book.estimatedDurationSec || 0), 0);
        const generatedDuration = books.reduce((sum, book) => sum + (book.generatedDurationSec || 0), 0);
        const readPercent = totalChars ? Math.round(readChars / totalChars * 100) : 0;
        const generatedPercent = totalDuration ? Math.round(generatedDuration / totalDuration * 100) : 0;
        summary.innerHTML = `
            <strong>${scope}</strong>
            <span>${books.length} book${books.length === 1 ? '' : 's'} · Read ${readPercent}% · Audio ${generatedPercent}% (${this.formatDurationHtml(generatedDuration)} / ${this.formatDurationHtml(totalDuration)})</span>
        `;
    }

    /** @param {File} file */
    async importFile(file) {
        if (!this.storage) return;
        const books = await this.storage.getBooks();
        const existing = books.find(b => b.fileName === file.name && b.fileSize === file.size);
        const existingFile = existing ? await this.storage.getBookFile(existing.id) : null;
        if (existing && (existingFile?.rawFile?.size || 0) > 0) {
            this.log('info', `Skipping import; ${file.name} is already saved`);
            this.updateStatus(`Already saved: ${existing.title}`);
            this.showWorkspace(false);
            await this.refreshLibrary();
            return;
        }
        this.updateStatus('Importing book...');
        this.log('info', `Importing ${file.name} (${this.formatFileSize(file.size)})`);
        const imported = await this.parseBookFile(file, this.createId('book'));
        await this.storage.saveNewBook({
            book: imported.book,
            rawFile: imported.rawFile,
            units: imported.units
        });
        this.storageWiped = false;
        this.hideStorageRescueBanner();
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.showWorkspace(false);
        this.currentBook = null;
        this.currentBookFile = null;
        this.lastSavedListenKey = '';
        this.units = [];
        this.audioSpans = [];
        this.unitTimelines = new Map();
        this.viewedUnitId = '';
        this.renderLibrary();
        this.updateStatus(`Imported ${imported.book.title} and added it to the bookshelf`);
        const terms = BooksParse.unitDisplayTerms(imported.book.unitKind, imported.units.length);
        const structureNote = imported.units.length === 1 && imported.book.unitKind === 'book'
            ? 'single continuous timeline'
            : `${imported.units.length} ${terms.plural}`;
        this.log('info', `Imported ${imported.book.title}: ${structureNote} (${this.formatDuration(imported.book.estimatedDurationSec)})`);
    }

    // =========================================================================
    // WEB URL IMPORT & DIRECT BOOKS LINK (?url=...)
    // =========================================================================

    /** @param {string} value */
    normalizeUrl(value) {
        let url = (value || '').trim();
        if (!url) return '';
        if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) url = `https://${url}`;
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('Only http and https URLs are supported');
        }
        return parsed.href;
    }

    async startUrlImport() {
        const input = /** @type {HTMLInputElement | null} */ (document.getElementById('urlInput'));
        let url = '';
        try {
            url = this.normalizeUrl(input?.value || '');
        } catch (error) {
            this.updateStatus(error instanceof Error ? error.message : 'Invalid URL');
            return;
        }
        if (!url) {
            this.updateStatus('Paste a webpage or PDF URL first');
            input?.focus();
            return;
        }
        if (input) input.value = url;

        this.urlImport = { rootUrl: url, requestedUrl: input?.value || url, rootPage: null, building: false, cancelled: false };
        this.openUrlImportOverlay();
        this.showUrlImportMode('loading');
        this.setUrlImportMessage(`Reading ${url} ...`);
        this.log('info', `Reading URL ${url}`);
        try {
            const page = await this.fetchWebPage(url);
            if (!this.urlImport || this.urlImport.cancelled) return;
            this.urlImport.rootPage = page;
            this.renderUrlImportSelection();
            this.showUrlImportMode('select');
            this.log('info', `Read ${page.title || page.url}: ${page.text.length} chars, ${page.links.length} outbound links`);
        } catch (error) {
            if (!this.urlImport || this.urlImport.cancelled) return;
            const message = error instanceof Error ? error.message : String(error);
            this.log('error', `Could not read ${url}: ${message}`);
            this.setUrlImportMessage(`Could not read ${url}: ${message}`);
            this.showUrlImportMode('error');
        }
    }

    async addLinkedPage() {
        const rawUrl = new URLSearchParams(location.search).get(BOOKS_LINK_URL_PARAM);
        if (rawUrl === null || !this.storage) return;
        /** @type {URL | null} */
        let pageUrl = null;
        try {
            pageUrl = new URL(rawUrl.trim());
        } catch (_invalidUrl) {
            pageUrl = null;
        }
        if (!pageUrl || (pageUrl.protocol !== 'http:' && pageUrl.protocol !== 'https:')) {
            this.updateStatus(`Books link needs a full http(s) page address in "${BOOKS_LINK_URL_PARAM}" (got "${rawUrl}")`);
            this.clearLinkedPageFromLocation();
            return;
        }
        const url = pageUrl.href;

        let book = this.books.find(item => item.sourceUrl === url) || null;
        if (!book) {
            this.updateStatus(`Reading ${url} ...`);
            try {
                const page = await this.fetchWebPage(url);
                this.log('info', `Read ${page.title || page.url}: ${page.text.length} chars, ${page.links.length} outbound links`);
                book = (await this.saveWebBook(url, rawUrl.trim(), page, [])).book;
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.log('error', `Could not read ${url}: ${message}`);
                this.clearLinkedPageFromLocation();
                const urlInput = /** @type {HTMLInputElement | null} */ (document.getElementById('urlInput'));
                if (urlInput) urlInput.value = url;
                this.updateStatus(`Could not read ${url}: ${message}. Press Import URL to try again.`);
                return;
            }
            await this.refreshLibrary();
            await this.updateStorageEstimate();
        }
        this.clearLinkedPageFromLocation();

        const narrate = book.estimatedDurationSec <= LINKED_PAGE_NARRATION_MAX_SECONDS;
        if (book.narrateWhenOpen !== narrate) {
            book.narrateWhenOpen = narrate;
            await this.storage.putBook(book);
        }
        await this.openBook(book.id);
        if (!narrate) {
            this.updateStatus(`${book.title} plays about ${this.formatDuration(book.estimatedDurationSec)}. A Books link narrates pages up to ${this.formatDuration(LINKED_PAGE_NARRATION_MAX_SECONDS)} by itself; press Whole book to narrate this one.`);
        }
    }

    clearLinkedPageFromLocation() {
        const url = new URL(location.href);
        url.searchParams.delete(BOOKS_LINK_URL_PARAM);
        history.replaceState(history.state, '', url.href);
    }

    /** @param {string} url @returns {Promise<WebPage>} */
    async fetchWebPage(url) {
        const response = await fetch(`proxy.php?readUrl=${encodeURIComponent(url)}`);
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.error) {
            throw new Error(data.error || `HTTP ${response.status}`);
        }
        return {
            url: data.url || url,
            title: data.title || '',
            text: data.text || '',
            links: Array.isArray(data.links) ? data.links : [],
            truncated: Boolean(data.truncated)
        };
    }

    /** @param {string} url @param {string} titleHint @returns {Promise<WebPage>} */
    async fetchPdfPage(url, titleHint) {
        const response = await fetch(`proxy.php?assetUrl=${encodeURIComponent(url)}`);
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.error || `PDF download failed (HTTP ${response.status})`);
        }
        const blob = await response.blob();
        const file = new File([blob], this.fileNameFromUrl(url), { type: 'application/pdf' });
        const units = await BooksParse.parsePdf(file, () => {});
        const text = units.map(unit => unit.text).join('\n\n');
        return {
            url,
            title: titleHint || file.name.replace(/\.pdf$/i, ''),
            text,
            links: [],
            truncated: false
        };
    }

    /** @param {string} url */
    fileNameFromUrl(url) {
        try {
            const last = new URL(url).pathname.split('/').pop() || 'document.pdf';
            return last.toLowerCase().endsWith('.pdf') ? last : `${last}.pdf`;
        } catch (_error) {
            return 'document.pdf';
        }
    }

    renderUrlImportSelection() {
        const page = this.urlImport?.rootPage;
        const current = document.getElementById('urlImportCurrent');
        const linksWrap = document.getElementById('urlImportLinks');
        if (!page || !current || !linksWrap) return;

        const words = BooksParse.countWords(page.text || '').toLocaleString();
        current.textContent = `${page.title || page.url} · ${words} words · ${page.links.length} outbound link${page.links.length === 1 ? '' : 's'}${page.truncated ? ' (trimmed)' : ''}`;
        if (page.links.length === 0) {
            linksWrap.innerHTML = '<div class="url-import-empty">No outbound links found; Submit saves this page alone.</div>';
            this.updateUrlImportSubmitLabel();
            return;
        }
        linksWrap.innerHTML = page.links.map((link, index) => {
            const text = link.text || link.url;
            const search = `${text} ${link.url}`.toLowerCase();
            return `
                <label class="url-import-link" data-link-text="${escapeHtml(search)}" title="${escapeHtml(link.url)}">
                    <input id="urlImportLink${index}" type="checkbox" data-link-index="${index}" checked />
                    <span class="url-import-link-text">${escapeHtml(text)}</span>
                    <span class="url-import-link-url">${escapeHtml(link.url)}</span>
                </label>
            `;
        }).join('');
        this.updateUrlImportSubmitLabel();
    }

    updateUrlImportSubmitLabel() {
        const submit = /** @type {HTMLButtonElement | null} */ (document.getElementById('urlImportSubmitBtn'));
        if (!submit) return;
        const selected = document.querySelectorAll('#urlImportLinks input[data-link-index]:checked').length;
        const page = this.urlImport?.rootPage;
        if (!page || page.links.length === 0) {
            submit.textContent = 'Save page';
            return;
        }
        submit.textContent = `Submit and build (${selected} link${selected === 1 ? '' : 's'})`;
    }

    /** @param {boolean} checked */
    setAllUrlImportLinks(checked) {
        for (const box of document.querySelectorAll('#urlImportLinks input[data-link-index]')) {
            if (box instanceof HTMLInputElement && !box.closest('.url-import-link')?.hasAttribute('hidden')) {
                box.checked = checked;
            }
        }
        this.updateUrlImportSubmitLabel();
    }

    invertUrlImportLinks() {
        for (const box of document.querySelectorAll('#urlImportLinks input[data-link-index]')) {
            if (box instanceof HTMLInputElement && !box.closest('.url-import-link')?.hasAttribute('hidden')) {
                box.checked = !box.checked;
            }
        }
        this.updateUrlImportSubmitLabel();
    }

    /** @param {string} term */
    filterUrlImportLinks(term) {
        const needle = term.trim().toLowerCase();
        for (const row of document.querySelectorAll('#urlImportLinks .url-import-link')) {
            if (!(row instanceof HTMLElement)) continue;
            const hay = row.getAttribute('data-link-text') || '';
            row.hidden = Boolean(needle && !hay.includes(needle));
        }
    }

    async submitUrlImport() {
        const state = this.urlImport;
        if (!state || !state.rootPage || state.building) return;
        const links = state.rootPage.links;
        const selected = Array.from(document.querySelectorAll('#urlImportLinks input[data-link-index]:checked'))
            .map(el => links[Number(el.getAttribute('data-link-index'))])
            .filter(Boolean);

        state.building = true;
        this.showUrlImportMode('building');
        this.updateUrlImportBuildProgress(0, selected.length, selected.length ? 'Downloading linked pages...' : 'Saving page...');

        const results = await this.downloadSelectedPages(state, selected, (done, total) => {
            this.updateUrlImportBuildProgress(done, total, `Downloaded ${done} of ${total} linked pages`);
        });
        if (state.cancelled) return;

        this.updateUrlImportBuildProgress(selected.length, selected.length, 'Building book...');
        await this.buildMetabook(state, results);
    }

    /**
     * @param {UrlImportState} state
     * @param {{ text: string, url: string }[]} links
     * @param {(done: number, total: number) => void} onProgress
     * @returns {Promise<UrlImportResult[]>}
     */
    async downloadSelectedPages(state, links, onProgress) {
        const results = new Array(links.length);
        let nextIndex = 0;
        let done = 0;
        const workers = Array.from({ length: Math.min(5, links.length) }, async () => {
            while (nextIndex < links.length && !state.cancelled) {
                const index = nextIndex++;
                const link = links[index];
                try {
                    const isPdf = /\.pdf(?:$|[?#])/i.test(link.url);
                    const page = isPdf ? await this.fetchPdfPage(link.url, link.text) : await this.fetchWebPage(link.url);
                    results[index] = { link, page, error: '' };
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    results[index] = { link, page: null, error: message };
                    this.log('warn', `Skipped link ${link.url}: ${message}`);
                }
                done++;
                onProgress(done, links.length);
            }
        });
        await Promise.all(workers);
        return results;
    }

    /** @param {UrlImportState} state @param {UrlImportResult[]} results */
    async buildMetabook(state, results) {
        if (!state.rootPage) return;
        const { book, succeeded, failed } = await this.saveWebBook(state.rootUrl, state.requestedUrl, state.rootPage, results);
        this.closeUrlImportOverlay();
        this.urlImport = null;
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        await this.openBook(book.id);
        const failNote = failed ? `, ${failed} link${failed === 1 ? '' : 's'} could not be read` : '';
        const unitLabel = book.unitCount === 1 ? '1 article' : `contents + ${succeeded} linked page${succeeded === 1 ? '' : 's'}`;
        this.updateStatus(`Built ${book.title}: ${unitLabel}${failNote}`);
        this.log('info', `Built web book ${book.title}: ${book.unitCount} units (${succeeded} from links, ${failed} failed)`);
    }

    /**
     * @param {string} rootUrl
     * @param {string} requestedUrl
     * @param {WebPage} rootPage
     * @param {UrlImportResult[]} results
     * @returns {Promise<{ book: BookRecord, succeeded: number, failed: number }>}
     */
    async saveWebBook(rootUrl, requestedUrl, rootPage, results) {
        if (!this.storage) throw new Error('IndexedDB is required for saved books.');
        const books = await this.storage.getBooks();
        const existing = books.find(b => b.sourceUrl && b.sourceUrl === rootUrl);
        const bookId = existing ? existing.id : this.createId('book');

        /** @type {RawBookUnit[]} */
        const linkedUnits = [];
        /** @type {string[]} */
        const tocLines = [];
        /** @type {string[]} */
        const pageUrls = [rootPage.url];
        let succeeded = 0;
        let failed = 0;
        let chapterNo = 2;
        for (const result of results) {
            const linkTitle = (result.link.text || result.page?.title || result.link.url).trim();
            if (result.page && result.page.text.trim()) {
                linkedUnits.push({ kind: 'article', title: linkTitle, text: BooksParse.cleanText(result.page.text), html: '', markers: [] });
                tocLines.push(`Article ${chapterNo}: ${linkTitle}`);
                pageUrls.push(result.page.url);
                chapterNo++;
                succeeded++;
            } else {
                const reason = result.error || 'no readable text';
                tocLines.push(`(could not include) ${linkTitle} - ${reason} [${result.link.url}]`);
                failed++;
            }
        }

        const pageText = [rootPage.title, '', BooksParse.cleanText(rootPage.text)].join('\n');
        const firstUnitText = tocLines.length
            ? [pageText, '', 'Contents', '', ...tocLines].join('\n')
            : pageText;

        /** @type {RawBookUnit[]} */
        const rawUnits = [
            {
                kind: /** @type {BookUnitKind} */ ('article'),
                title: rootPage.title || 'Article',
                text: BooksParse.cleanText(firstUnitText),
                html: '',
                markers: []
            },
            ...linkedUnits
        ].filter(unit => unit.text.length > 0);
        if (rawUnits.length === 0) throw new Error('No readable text collected');

        if (existing) await this.storage.deleteBookCascade(existing.id);
        const built = BooksParse.buildBookUnits(bookId, rawUnits, this.settings.speed);
        const title = rootPage.title || rootUrl;
        const snapshot = JSON.stringify({
            rootUrl,
            requestedUrl,
            fetchedAt: new Date().toISOString(),
            contents: { succeeded, failed },
            toc: tocLines,
            pages: [{ url: rootPage.url, title: rootPage.title, text: rootPage.text }]
                .concat(results.filter(r => r.page).map(r => ({
                    url: /** @type {WebPage} */ (r.page).url,
                    title: /** @type {WebPage} */ (r.page).title,
                    text: /** @type {WebPage} */ (r.page).text
                })))
        }, null, 2);
        const rawFile = new Blob([snapshot], { type: 'application/json' });
        const now = new Date().toISOString();
        /** @type {BookRecord} */
        const book = {
            id: bookId,
            schemaVersion: 4,
            title,
            author: this.hostnameFor(rootUrl),
            format: 'web',
            fileName: `${this.slugify(title)}.web.json`,
            fileType: 'application/json',
            fileSize: rawFile.size,
            unitCount: built.units.length,
            unitKind: built.dominantKind,
            wordCount: built.totalWords,
            charCount: built.charCount,
            estimatedDurationSec: built.estimatedDurationSec,
            generatedDurationSec: 0,
            playedDurationSec: 0,
            createdAt: existing?.createdAt || now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingUnitId: built.units[0]?.id || '',
            readingCharOffset: 0,
            listeningUnitId: built.units[0]?.id || '',
            listeningCharOffset: 0,
            listeningTimeSec: 0,
            contentOrigin: 'url',
            sourceUrl: rootUrl,
            sourceRequestedUrl: requestedUrl,
            lastFetchedAt: now,
            sourcePageUrls: pageUrls,
            narrateWhenOpen: false
        };

        await this.storage.saveNewBook({ book, rawFile, units: built.units });
        this.storageWiped = false;
        this.hideStorageRescueBanner();
        return { book, succeeded, failed };
    }

    /** @param {number} done @param {number} total @param {string} label */
    updateUrlImportBuildProgress(done, total, label) {
        const fill = document.getElementById('urlImportBuildFill');
        const status = document.getElementById('urlImportBuildStatus');
        const percent = total ? Math.round(done / total * 100) : 100;
        if (fill) fill.style.width = `${percent}%`;
        if (status) status.textContent = total ? `${label} (${percent}%)` : label;
    }

    cancelUrlImport() {
        if (this.urlImport) this.urlImport.cancelled = true;
        this.closeUrlImportOverlay();
        this.urlImport = null;
        this.updateStatus('Web import cancelled');
    }

    /** @param {'loading' | 'select' | 'building' | 'error'} mode */
    showUrlImportMode(mode) {
        const linkTools = document.getElementById('urlImportLinkTools');
        const links = document.getElementById('urlImportLinks');
        const build = document.getElementById('urlImportBuild');
        const submit = /** @type {HTMLButtonElement | null} */ (document.getElementById('urlImportSubmitBtn'));
        const selectMode = mode === 'select';
        if (linkTools) linkTools.hidden = !selectMode;
        if (links) links.hidden = !selectMode;
        if (build) build.hidden = mode !== 'building';
        if (submit) submit.disabled = !selectMode;
    }

    /** @param {string} message */
    setUrlImportMessage(message) {
        const current = document.getElementById('urlImportCurrent');
        if (current) current.textContent = message;
        const linksWrap = document.getElementById('urlImportLinks');
        if (linksWrap) linksWrap.innerHTML = '';
    }

    openUrlImportOverlay() {
        const overlay = document.getElementById('urlImportOverlay');
        if (overlay) overlay.hidden = false;
        const filter = /** @type {HTMLInputElement | null} */ (document.getElementById('urlImportFilter'));
        if (filter) filter.value = '';
    }

    closeUrlImportOverlay() {
        const overlay = document.getElementById('urlImportOverlay');
        if (overlay) overlay.hidden = true;
    }

    /** @param {string} url */
    hostnameFor(url) {
        try {
            return new URL(url).hostname.replace(/^www\./, '');
        } catch (_error) {
            return '';
        }
    }

    /** @param {string} value */
    slugify(value) {
        return (value || 'web-book')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 60) || 'web-book';
    }

    // =========================================================================
    // OPENING BOOKS & TIMELINE RECALCULATION
    // =========================================================================

    /** @param {File} file @param {string} bookId */
    parseBookFile(file, bookId) {
        return BooksParse.parseFile(file, bookId, {
            speed: this.settings.speed,
            onProgress: message => this.updateStatus(message)
        });
    }

    /** @param {string} bookId */
    async openBook(bookId) {
        if (!this.storage) return;
        const openId = ++this.bookOpenId;
        this.resetAudioPlayerForBookSwitch();
        this.currentBook = null;
        this.currentBookFile = null;
        this.lastSavedListenKey = '';
        this.units = [];
        this.audioSpans = [];
        this.unitTimelines = new Map();
        this.inferredLabels = new Map();
        this.historyEntries = [];
        this.researchEntries = [];
        this.viewedUnitId = '';
        this.tocQuery = '';
        this.readerQuery = '';
        const tocFilter = /** @type {HTMLInputElement | null} */ (document.getElementById('tocFilterInput'));
        const readerSearch = /** @type {HTMLInputElement | null} */ (document.getElementById('readerSearch'));
        const readerSearchClearBtn = document.getElementById('readerSearchClearBtn');
        if (tocFilter) tocFilter.value = '';
        if (readerSearch) readerSearch.value = '';
        if (readerSearchClearBtn) readerSearchClearBtn.hidden = true;

        this.updateStatus('Opening book...');
        const book = await this.storage.getBook(bookId);
        if (openId !== this.bookOpenId) return;
        if (!book) throw new Error('Book not found');
        book.lastOpenedAt = new Date().toISOString();
        await this.storage.putBook(book);
        const [bookFile, units, audioSpans, historyEntries, researchEntries] = await Promise.all([
            this.storage.getBookFile(bookId),
            this.storage.getUnits(bookId),
            this.storage.getAudioSpans(bookId),
            this.storage.getHistory(bookId),
            this.storage.getResearch(bookId)
        ]);
        if (openId !== this.bookOpenId) return;
        this.currentBook = book;
        this.currentBookFile = bookFile;
        this.units = units;
        this.audioSpans = audioSpans;
        this.inferredLabels = BooksParse.inferChapterLabels(units);
        this.historyEntries = historyEntries;
        this.researchEntries = researchEntries;
        this.recalculateBookTotalsState();

        const savedReadId = book.readingUnitId;
        this.viewedUnitId = units.some(u => u.id === savedReadId)
            ? savedReadId
            : (units[0]?.id || '');

        this.showWorkspace(true);
        this.setActiveView(units.length <= 1 ? 'read' : 'contents');
        this.loadListeningUnit();
        this.renderWorkspace();
        this.renderLibrary();
        this.renderAuditionBench();
        this.updateStatus(`Opened ${book.title}`);
        await this.narrateIfMarked();
    }

    async narrateIfMarked() {
        if (this.currentBook?.narrateWhenOpen !== true) return;
        const hasGaps = this.units.some(u => !this.unitTimelines.get(u.id)?.isComplete);
        if (!hasGaps) return;
        await this.generateAllRemaining();
    }

    recalculateBookTotalsState() {
        if (!this.currentBook) return;
        const totals = BooksTimeline.computeBookTotals(this.units, this.audioSpans, {
            speed: this.settings.speed,
            listeningUnitId: this.currentBook.listeningUnitId || this.units[0]?.id || '',
            listeningCharOffset: this.currentBook.listeningCharOffset || 0
        });
        this.unitTimelines = totals.unitTimelines;
        this.bookTotals = {
            calibratedWps: totals.calibratedWps,
            totalSec: totals.totalSec,
            generatedSec: totals.generatedSec,
            playedSec: totals.playedSec,
            percentReady: totals.percentReady
        };
        this.currentBook.estimatedDurationSec = totals.totalSec;
        this.currentBook.generatedDurationSec = totals.generatedSec;
        this.currentBook.playedDurationSec = totals.playedSec;
    }

    /** @param {boolean} [persist] */
    async recalculateBookTotals(persist = false) {
        this.recalculateBookTotalsState();
        if (!persist || !this.storage || !this.currentBook || this.storageWiped) return;
        this.currentBook.updatedAt = new Date().toISOString();
        await this.trackStorageWrite(this.storage.putBook(this.currentBook), 'book duration totals');
    }

    // =========================================================================
    // WORKSPACE RENDERING: HEADER, TOC, READER
    // =========================================================================

    renderWorkspace() {
        if (!this.currentBook) return;
        this.renderWorkspaceMeta();
        this.updateViewTabBadges();
        this.renderToc();
        this.renderConversionSummary();
        this.renderReaderSearchResults();
        this.renderReader();
        this.renderPlayerNow();
        this.updatePlayerItems();
        this.renderAiResearchHistory();
        this.syncCurrentBookArchiveButton();
        this.renderGenerationProgress();
        this.renderVoiceMismatchBanner();
        this.renderAuditionPassageInfo();
        if (this.activeView === 'manage') this.renderHistoryPanel();
    }

    /** @param {string} unitId */
    renderWorkspaceAfterUnitChange(unitId) {
        if (!this.currentBook) return;
        this.renderWorkspaceMeta();
        this.renderToc();
        this.renderConversionSummary();
        if (this.viewedUnitId === unitId) {
            this.renderReaderFooter();
        }
        this.syncReadAlongHighlight();
        this.renderPlayerNow();
        this.updatePlayerItems();
        this.renderVoiceMismatchBanner();
    }

    renderWorkspaceMeta() {
        if (!this.currentBook) return;
        const title = document.getElementById('workspaceTitle');
        const meta = document.getElementById('workspaceMeta');
        if (title) title.textContent = this.currentBook.title;
        if (meta) {
            const author = this.currentBook.author || 'Unknown author';
            const readPercent = this.getBookReadPercent(this.currentBook);
            const played = this.formatDuration(this.bookTotals.playedSec);
            const generated = this.formatDuration(this.bookTotals.generatedSec);
            const total = this.formatDuration(this.bookTotals.totalSec);
            const terms = BooksParse.unitDisplayTerms(this.currentBook.unitKind, this.units.length);
            const scopeLabel = this.units.length === 1 && this.currentBook.unitKind === 'book'
                ? 'Full book'
                : `${this.units.length} ${terms.plural}`;
            meta.textContent = `${author} · ${scopeLabel} · Played ${played} of ${total} · Audio ${generated} ready · Read ${readPercent}%`;
        }
    }

    renderToc() {
        const list = document.getElementById('tocList');
        const summary = document.getElementById('tocSummary');
        const filterRow = document.getElementById('tocFilterRow');
        const heading = document.getElementById('tocHeading');
        if (!list) return;

        const unitKind = this.currentBook?.unitKind || 'chapter';
        const terms = BooksParse.unitDisplayTerms(unitKind, this.units.length);
        if (heading) {
            heading.textContent = this.units.length <= 1 ? 'Book' : 'Contents';
        }
        const readyCount = this.units.filter(unit => this.unitTimelines.get(unit.id)?.isComplete).length;
        if (summary) {
            if (this.units.length === 1 && unitKind === 'book') {
                const tl = this.unitTimelines.get(this.units[0].id);
                summary.textContent = `${this.formatDuration(tl?.generatedSec || 0)} / ${this.formatDuration(tl?.totalSec || 0)} ready`;
            } else {
                summary.textContent = `${readyCount}/${this.units.length} ${terms.plural} ready`;
            }
        }
        if (filterRow) {
            filterRow.hidden = this.units.length <= 6 && !this.tocQuery;
        }
        if (this.units.length === 0) {
            list.innerHTML = '<div class="toc-empty">No content loaded.</div>';
            return;
        }

        const listeningUnitId = this.getListeningUnitId();
        const readUnitId = this.getReadingUnitId();
        const filtered = this.units.filter(unit => {
            if (!this.tocQuery) return true;
            return this.getUnitLabel(unit).toLowerCase().includes(this.tocQuery);
        });
        if (filtered.length === 0) {
            list.innerHTML = `<div class="toc-empty">No matching ${escapeHtml(terms.plural)}.</div>`;
            return;
        }

        list.innerHTML = filtered.map(unit => {
            const label = this.getUnitLabel(unit);
            const tl = this.unitTimelines.get(unit.id);
            const totalSec = tl?.totalSec || unit.estimatedDurationSec;
            const generatedSec = tl?.generatedSec || 0;
            const percent = tl?.percentReady || 0;
            const hasPlayable = Boolean(tl?.hasPlayable);
            const isComplete = Boolean(tl?.isComplete);
            const isViewed = unit.id === this.viewedUnitId;
            const isPlayingUnit = unit.id === listeningUnitId && Boolean(this.audioSpans.some(s => s.unitId === unit.id));
            const isReadBookmark = unit.id === readUnitId && !isPlayingUnit;
            const activelyGenerating = this.isUnitActivelyGenerating(unit.id);
            const queued = this.isUnitQueued(unit.id);

            const rowClasses = [
                'toc-row',
                isViewed ? 'is-viewed' : '',
                isPlayingUnit ? 'is-playing' : ''
            ].filter(Boolean).join(' ');

            const badge = isPlayingUnit
                ? '<span class="toc-badge toc-badge-playing">Playing</span>'
                : isReadBookmark
                    ? '<span class="toc-badge toc-badge-read">Read</span>'
                    : '';

            const durationClass = isComplete ? 'toc-row-duration is-ready' : 'toc-row-duration';
            const durationText = isComplete
                ? this.formatDuration(totalSec)
                : `${this.formatDuration(generatedSec)} / ${this.formatDuration(totalSec)}`;

            const unitHasMismatch = this.audioSpans.some(span => span.unitId === unit.id && this.isSpanMismatched(span));
            let actionsHtml = '';
            if (activelyGenerating || queued) {
                const statusLabel = activelyGenerating ? 'Generating...' : 'Queued';
                actionsHtml = hasPlayable
                    ? `<button class="panel-action-btn" type="button" data-toc-action="play" data-unit-id="${escapeHtml(unit.id)}">Play</button><span class="toc-row-duration">${statusLabel}</span>`
                    : `<span class="toc-row-duration">${statusLabel}</span>`;
            } else if (isComplete) {
                actionsHtml = `<button class="panel-action-btn" type="button" data-toc-action="play" data-unit-id="${escapeHtml(unit.id)}">Play</button>`;
            } else if (hasPlayable) {
                actionsHtml = `<button class="panel-action-btn" type="button" data-toc-action="play" data-unit-id="${escapeHtml(unit.id)}">Play</button>`
                    + `<button class="panel-action-btn" type="button" data-toc-action="generate" data-unit-id="${escapeHtml(unit.id)}">Finish</button>`;
            } else {
                actionsHtml = `<button class="panel-action-btn" type="button" data-toc-action="generate" data-unit-id="${escapeHtml(unit.id)}">Generate</button>`;
            }
            if (!activelyGenerating && !queued && unitHasMismatch) {
                actionsHtml += `<button class="panel-action-btn" type="button" data-toc-action="regenerate" data-unit-id="${escapeHtml(unit.id)}">Regen</button>`;
            }

            return `
                <div class="${rowClasses}" data-unit-id="${escapeHtml(unit.id)}">
                    <button class="toc-row-open" type="button" data-toc-action="read" data-unit-id="${escapeHtml(unit.id)}" title="${escapeHtml(label)}">
                        ${badge}
                        <span class="toc-row-title">${escapeHtml(label)}</span>
                    </button>
                    <div class="toc-row-controls">
                        <span class="${durationClass}">${escapeHtml(durationText)}</span>
                        ${actionsHtml}
                    </div>
                    <span class="toc-row-progress" aria-hidden="true"><span style="width: ${percent}%"></span></span>
                </div>
            `;
        }).join('');
    }

    /** @param {Event} event */
    handleTocClick(event) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        const button = target?.closest('[data-toc-action][data-unit-id]');
        if (!button) return;
        const action = button.getAttribute('data-toc-action');
        const unitId = button.getAttribute('data-unit-id') || '';
        if (!unitId) return;
        if (action === 'read') {
            this.openUnitInReader(unitId, { markRead: true, switchView: true, scrollToTop: true });
        } else if (action === 'play') {
            this.playUnit(unitId);
        } else if (action === 'generate') {
            void this.generateUnit(unitId);
        } else if (action === 'regenerate') {
            void this.regenerateUnit(unitId);
        }
    }

    renderConversionSummary() {
        const costEl = document.getElementById('conversionCostText');
        if (!costEl) return;
        costEl.textContent = `${this.formatCurrency(BooksTts.estimateSpansCost(this.audioSpans, this.settings))} est`;
    }

    // =========================================================================
    // ONE-UNIT-AT-A-TIME READER & WHOLE-BOOK SEARCH
    // =========================================================================

    /**
     * @param {string} unitId
     * @param {{ markRead?: boolean, switchView?: boolean, scrollToTop?: boolean }} [options]
     */
    openUnitInReader(unitId, options = {}) {
        const unit = this.units.find(item => item.id === unitId);
        if (!unit) return;
        this.viewedUnitId = unit.id;
        if (options.markRead) {
            this.markReadingProgress(unit.id, 0);
        }
        if (options.switchView) {
            this.setActiveView('read');
        }
        this.renderWorkspaceMeta();
        this.renderToc();
        this.renderReaderSearchResults();
        this.renderReader();
        this.renderVoiceMismatchBanner();
        this.renderAuditionPassageInfo();
        if (options.scrollToTop) {
            const pane = document.getElementById('booksViewRead');
            if (pane) pane.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
    }

    /** @param {number} delta */
    stepViewedUnit(delta) {
        if (this.units.length === 0) return;
        const currentIndex = Math.max(0, this.units.findIndex(u => u.id === this.viewedUnitId));
        const nextIndex = Math.max(0, Math.min(this.units.length - 1, currentIndex + delta));
        if (nextIndex === currentIndex) return;
        this.openUnitInReader(this.units[nextIndex].id, { markRead: true, switchView: false, scrollToTop: true });
    }

    renderReader() {
        const reader = document.getElementById('readerView');
        if (!reader) return;
        this.activeReadAlongKey = '';
        const unit = this.getViewedUnit();
        if (!unit) {
            reader.innerHTML = '';
            this.renderReaderToolbar();
            this.renderReaderFooter();
            return;
        }

        const query = this.readerQuery;
        const heading = `<h3 class="reader-chapter-heading">${escapeHtml(this.getUnitLabel(unit))}</h3>`;
        let bodyHtml = '';
        if (unit.html) {
            // Render sanitized HTML once — never duplicate plain text underneath.
            bodyHtml = `<div class="epub-section-html" data-unit-id="${escapeHtml(unit.id)}">${this.highlightSanitizedHtml(unit.html, query)}</div>`;
        } else {
            const paragraphs = BooksParse.splitParagraphsWithOffsets(unit.text);
            bodyHtml = paragraphs.map(p =>
                `<p class="reader-paragraph" data-unit-id="${escapeHtml(unit.id)}" data-char-start="${p.start}" data-char-end="${p.end}">${this.highlightText(p.text, query)}</p>`
            ).join('');
        }
        reader.innerHTML = `<section class="reader-section" id="reader-${escapeHtml(unit.id)}">${heading}${bodyHtml}</section>`;
        this.syncReadAlongHighlight();
        this.renderReaderToolbar();
        this.renderReaderFooter();
    }

    renderReaderToolbar() {
        const index = Math.max(0, this.units.findIndex(u => u.id === this.viewedUnitId));
        const total = this.units.length;
        const posEl = document.getElementById('readerChapterPos');
        const terms = BooksParse.unitDisplayTerms(this.currentBook?.unitKind || 'chapter', total);
        if (posEl) {
            if (total === 0) posEl.textContent = 'No text';
            else if (total === 1) posEl.textContent = this.currentBook?.unitKind === 'book' ? 'Full book' : this.getUnitLabel(this.units[0]);
            else posEl.textContent = `${terms.singular} ${index + 1} of ${total}`;
        }

        const atStart = index <= 0;
        const atEnd = index >= total - 1;
        for (const id of ['readerPrevChapterBtn', 'readerFooterPrevBtn']) {
            const btn = /** @type {HTMLButtonElement | null} */ (document.getElementById(id));
            if (btn) btn.disabled = atStart;
        }
        for (const id of ['readerNextChapterBtn', 'readerFooterNextBtn']) {
            const btn = /** @type {HTMLButtonElement | null} */ (document.getElementById(id));
            if (btn) btn.disabled = atEnd;
        }
    }

    renderReaderFooter() {
        const audioBtn = document.getElementById('readerFooterAudioBtn');
        const unit = this.getViewedUnit();
        if (!audioBtn || !unit) return;
        const tl = this.unitTimelines.get(unit.id);
        const terms = BooksParse.unitDisplayTerms(unit.kind, this.units.length);
        const targetLabel = this.units.length <= 1 ? 'book' : terms.lowerSingular;
        audioBtn.textContent = tl?.hasPlayable ? `Play ${targetLabel}` : `Generate & play ${targetLabel}`;
    }

    renderReaderSearchResults() {
        const resultsEl = document.getElementById('readerSearchResults');
        if (!resultsEl) return;
        const query = this.readerQuery;
        if (!query) {
            resultsEl.hidden = true;
            resultsEl.innerHTML = '';
            return;
        }
        const regex = new RegExp(this.escapeRegExp(query), 'gi');
        /** @type {{ unit: BookUnit, count: number }[]} */
        const matches = [];
        let totalMatches = 0;
        for (const unit of this.units) {
            const found = unit.text.match(regex);
            if (found && found.length > 0) {
                matches.push({ unit, count: found.length });
                totalMatches += found.length;
            }
        }
        resultsEl.hidden = false;
        if (matches.length === 0) {
            resultsEl.innerHTML = `<span class="reader-search-summary">No matches for "${escapeHtml(query)}".</span>`;
            return;
        }
        const terms = BooksParse.unitDisplayTerms(this.currentBook?.unitKind || 'chapter', matches.length);
        const summary = `<span class="reader-search-summary">${totalMatches} match${totalMatches === 1 ? '' : 'es'} in ${matches.length} ${terms.plural}:</span>`;
        const chips = matches.map(({ unit, count }) => {
            const selected = unit.id === this.viewedUnitId ? ' selected' : '';
            const label = `${this.getUnitLabel(unit)} (${count})`;
            return `<button class="vf-btn${selected}" type="button" data-search-unit-id="${escapeHtml(unit.id)}">${escapeHtml(label)}</button>`;
        }).join('');
        resultsEl.innerHTML = `${summary}${chips}`;
    }

    /** @param {Event} event */
    handleReaderClick(event) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        const paraEl = target?.closest('.reader-paragraph[data-unit-id]');
        if (paraEl) {
            const unitId = paraEl.getAttribute('data-unit-id') || '';
            const charStart = Number(paraEl.getAttribute('data-char-start') || 0);
            this.markReadingProgress(unitId, charStart);
            this.renderWorkspaceMeta();
            this.renderToc();
            this.renderLibrary();
            return;
        }
        const htmlSection = target?.closest('.epub-section-html[data-unit-id]');
        if (htmlSection) {
            const unitId = htmlSection.getAttribute('data-unit-id') || '';
            this.markReadingProgress(unitId, 0);
            this.renderWorkspaceMeta();
            this.renderToc();
            this.renderLibrary();
        }
    }

    goToLatestRead() {
        const unitId = this.getReadingUnitId();
        if (!unitId) return;
        this.openUnitInReader(unitId, { markRead: false, switchView: true, scrollToTop: false });
        const node = document.getElementById(`reader-${unitId}`);
        if (node) node.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    goToPlayingUnit() {
        const unitId = this.getListeningUnitId();
        if (!unitId) return;
        const charOffset = this.currentBook?.listeningCharOffset || 0;
        this.openUnitInReader(unitId, { markRead: false, switchView: true, scrollToTop: false });
        const para = Array.from(document.querySelectorAll(`.reader-paragraph[data-unit-id="${CSS.escape(unitId)}"]`))
            .find(el => charOffset >= Number(el.getAttribute('data-char-start') || 0)
                && charOffset <= Number(el.getAttribute('data-char-end') || 0));
        const target = para || document.getElementById(`reader-${unitId}`);
        if (target) target.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    syncReadAlongHighlight() {
        const unitId = this.getListeningUnitId();
        const charOffset = this.currentBook?.listeningCharOffset || 0;
        this.updateReadAlongForPosition(unitId, charOffset);
    }

    /** @param {string} unitId @param {number} charOffset */
    updateReadAlongForPosition(unitId, charOffset) {
        if (!unitId || this.viewedUnitId !== unitId) {
            document.querySelectorAll('.reader-paragraph.current').forEach(node => node.classList.remove('current'));
            this.activeReadAlongKey = '';
            return;
        }
        const paragraphs = Array.from(document.querySelectorAll(`.reader-paragraph[data-unit-id="${CSS.escape(unitId)}"]`));
        let matched = null;
        for (const para of paragraphs) {
            const start = Number(para.getAttribute('data-char-start') || 0);
            const end = Number(para.getAttribute('data-char-end') || 0);
            if (charOffset >= start && charOffset <= end) {
                matched = para;
                break;
            }
        }
        const newKey = matched ? `${unitId}:${matched.getAttribute('data-char-start')}` : '';
        if (this.activeReadAlongKey !== newKey) {
            document.querySelectorAll('.reader-paragraph.current').forEach(node => {
                node.classList.remove('current');
                if (node instanceof HTMLElement) node.style.setProperty('--read-progress', '0%');
            });
            if (matched) matched.classList.add('current');
            this.activeReadAlongKey = newKey;
        }
        if (matched instanceof HTMLElement) {
            const start = Number(matched.getAttribute('data-char-start') || 0);
            const end = Number(matched.getAttribute('data-char-end') || 0);
            const ratio = end > start ? Math.max(0, Math.min(1, (charOffset - start) / (end - start))) : 0;
            matched.style.setProperty('--read-progress', `${Math.round(ratio * 100)}%`);
        }
    }

    // =========================================================================
    // ENGINE-NATIVE TIME-TARGETED AUDIO GENERATION QUEUE
    // =========================================================================

    /** @param {string} unitId */
    async generateUnit(unitId) {
        const unit = this.units.find(u => u.id === unitId);
        if (!unit) return;
        await this.generateRange([{
            unitId: unit.id,
            charOffset: 0,
            endCharLimit: unit.text.length,
            targetDurationSec: Infinity,
            generatedSoFarSec: 0,
            playWhenReady: false
        }], false);
    }

    async generateAllRemaining() {
        /** @type {GenerationTarget[]} */
        const targets = [];
        for (const unit of this.units) {
            const tl = this.unitTimelines.get(unit.id);
            if (tl?.isComplete) continue;
            targets.push({
                unitId: unit.id,
                charOffset: 0,
                endCharLimit: unit.text.length,
                targetDurationSec: Infinity,
                generatedSoFarSec: 0,
                playWhenReady: false
            });
        }
        await this.generateRange(targets, false);
    }

    /** @param {number} seconds @param {boolean} automatic */
    async generateNextDuration(seconds, automatic) {
        if (!this.currentBook || this.units.length === 0) return;
        const activeProvider = BooksTts.requireProvider(this.settings.provider);
        if (!this.hasTtsCredentials(activeProvider.id)) {
            if (!automatic) {
                const keyProvider = BooksTts.apiKeyProviderFor(activeProvider.id) || 'gemini';
                this.showApiKeyOverlay(keyProvider, () => { void this.generateNextDuration(seconds, false); });
                this.updateStatus(`${activeProvider.label} API key required to generate audio`);
            }
            return;
        }
        if (!this.storage) return;

        const allActive = [this.activeGenerationTarget, ...this.generationQueue].filter(Boolean);
        const finiteForward = allActive
            .filter(t => t && !t.priority && Number.isFinite(t.targetDurationSec))
            .sort((a, b) => {
                const ia = this.units.findIndex(u => u.id === a?.unitId);
                const ib = this.units.findIndex(u => u.id === b?.unitId);
                return ia - ib;
            });

        let remainingSec = seconds;
        let extendedInPlaceSec = 0;
        let tailUnitIdx = -1;

        if (finiteForward.length > 0) {
            const tail = /** @type {GenerationTarget} */ (finiteForward[finiteForward.length - 1]);
            const idx = this.units.findIndex(u => u.id === tail.unitId);
            tailUnitIdx = idx;
            const tl = this.unitTimelines.get(tail.unitId);
            if (tl) {
                const unitGapSec = this.ungeneratedSecondsFrom(tl, tail.charOffset);
                const budgetedRemaining = Math.max(0, tail.targetDurationSec - tail.generatedSoFarSec);
                const roomSec = Math.max(0, unitGapSec - budgetedRemaining);
                const addSec = Math.min(remainingSec, roomSec);
                if (addSec > 0.5) {
                    tail.targetDurationSec += addSec;
                    extendedInPlaceSec += addSec;
                    remainingSec -= addSec;
                }
            }
        }

        const targets = remainingSec > 0.5
            ? this.selectPendingRangesFrom(
                tailUnitIdx !== -1 ? tailUnitIdx + 1 : -1,
                remainingSec,
                allActive
            )
            : [];

        if (extendedInPlaceSec > 0) {
            this.generationTotalEstSec += extendedInPlaceSec;
            this.generationBarDismissed = false;
            if (targets.length === 0) {
                if (!automatic) {
                    this.updateStatus(`Queued ~${this.formatDuration(extendedInPlaceSec)}`);
                }
                this.renderToc();
                this.renderGenerationProgress();
                return;
            }
        }

        await this.generateRange(targets, automatic, { preAddedEstSec: extendedInPlaceSec });
    }

    /**
     * Plan ranges for `seconds` of ungenerated text either starting after `afterUnitIdx`
     * (at charOffset 0 on each unit) or starting from the current listening playhead.
     * @param {number} afterUnitIdx
     * @param {number} seconds
     * @param {(GenerationTarget | null)[]} allActive
     * @returns {GenerationTarget[]}
     */
    selectPendingRangesFrom(afterUnitIdx, seconds, allActive) {
        const coveredWholeUnits = new Set(
            allActive
                .filter(t => t && !t.priority && !Number.isFinite(t.targetDurationSec))
                .map(t => t?.unitId)
        );
        const startPos = afterUnitIdx >= 0
            ? { unitId: this.units[afterUnitIdx]?.id || '', charOffset: 0 }
            : { unitId: this.getListeningUnitId(), charOffset: this.currentBook?.listeningCharOffset || 0 };
        const startUnitIdx = afterUnitIdx >= 0
            ? afterUnitIdx
            : Math.max(0, this.units.findIndex(u => u.id === startPos.unitId));

        let remainingSec = seconds;
        /** @type {GenerationTarget[]} */
        const targets = [];

        for (let i = startUnitIdx; i < this.units.length && remainingSec > 0; i++) {
            const unit = this.units[i];
            if (coveredWholeUnits.has(unit.id)) continue;
            const tl = this.unitTimelines.get(unit.id);
            if (!tl || tl.isComplete) continue;
            const fromChar = i === startUnitIdx && afterUnitIdx < 0
                ? Math.min(unit.text.length, startPos.charOffset)
                : 0;
            const gapSec = this.ungeneratedSecondsFrom(tl, fromChar);
            if (gapSec <= 0) continue;

            const requestedForUnit = Math.min(remainingSec, gapSec);
            targets.push({
                unitId: unit.id,
                charOffset: fromChar,
                endCharLimit: unit.text.length,
                targetDurationSec: requestedForUnit,
                generatedSoFarSec: 0,
                playWhenReady: false
            });
            remainingSec -= requestedForUnit;
        }
        return targets;
    }

    /** @param {UnitTimeline} tl @param {number} fromChar @param {number} [endCharLimit] */
    ungeneratedSecondsFrom(tl, fromChar, endCharLimit = Infinity) {
        let total = 0;
        for (const entry of tl.entries) {
            if (entry.kind !== 'gap' || entry.charEnd <= fromChar || entry.charStart >= endCharLimit) continue;
            const overlapStart = Math.max(entry.charStart, fromChar);
            const overlapEnd = Math.min(entry.charEnd, endCharLimit);
            if (overlapEnd <= overlapStart) continue;
            const spanChars = Math.max(1, entry.charEnd - entry.charStart);
            total += entry.durationSec * (overlapEnd - overlapStart) / spanChars;
        }
        return total;
    }

    /**
     * @param {GenerationTarget[]} targets
     * @param {boolean} automatic
     * @param {{ priorityFront?: boolean, preAddedEstSec?: number }} [options]
     */
    async generateRange(targets, automatic, options = {}) {
        const activeProvider = BooksTts.requireProvider(this.settings.provider);
        if (!this.hasTtsCredentials(activeProvider.id)) {
            if (!automatic) {
                const keyProvider = BooksTts.apiKeyProviderFor(activeProvider.id) || 'gemini';
                this.showApiKeyOverlay(keyProvider, () => { void this.generateRange(targets, false, options); });
                this.updateStatus(`${activeProvider.label} API key required to generate audio`);
            }
            return;
        }
        if (!this.storage || !this.currentBook) return;

        /** @type {GenerationTarget[]} */
        const usable = [];
        for (const t of targets) {
            const tl = this.unitTimelines.get(t.unitId);
            if (!tl) continue;
            const estGap = this.ungeneratedSecondsFrom(tl, t.charOffset, t.endCharLimit);
            if (estGap <= 0) continue;
            usable.push({ ...t });
        }

        if (usable.length === 0) {
            if (!automatic && !(options.preAddedEstSec && options.preAddedEstSec > 0)) {
                this.updateStatus('Selected audio range is already ready');
            }
            return;
        }

        const wasGenerating = this.isGenerating;
        if (!wasGenerating && this.generationQueue.length === 0) {
            this.generationCompletedSec = 0;
            this.generationTotalEstSec = options.preAddedEstSec || 0;
            this.generationFailed = 0;
            this.generationConsecutiveErrors = 0;
            this.generationLastError = '';
            this.generationStoppedReason = '';
        }
        this.generationBarDismissed = false;

        let addedSec = options.preAddedEstSec || 0;
        for (const target of usable) {
            const tl = this.unitTimelines.get(target.unitId);
            const est = tl ? Math.min(target.targetDurationSec, this.ungeneratedSecondsFrom(tl, target.charOffset, target.endCharLimit)) : 0;
            addedSec += Math.max(1, est);
            this.generationTotalEstSec += Math.max(1, est);
        }
        if (options.priorityFront) {
            this.generationQueue.unshift(...usable);
        } else {
            this.generationQueue.push(...usable);
        }

        if (!automatic) {
            const durLabel = this.formatDuration(addedSec);
            this.updateStatus(wasGenerating ? `Queued ~${durLabel}` : `Generating ~${durLabel}...`);
        }
        this.ensureGenerationWorker();
        this.renderToc();
        this.renderGenerationProgress();
    }

    /** @param {NeedAudioRequest} request */
    async handleNeedAudioAt(request) {
        if (!this.currentBook) return;
        const unit = this.units.find(u => u.id === request.unitId);
        if (!unit) return;
        const provider = BooksTts.requireProvider(this.settings.provider);
        if (!this.hasTtsCredentials(provider.id)) {
            this.chapterSource?.cancelWaitingOnFailure();
            const keyProvider = BooksTts.apiKeyProviderFor(provider.id) || 'gemini';
            this.setPlayerNotice(`${provider.label} API key required to play at this position.`, 'warn');
            this.showApiKeyOverlay(keyProvider, () => {
                void this.playUnit(request.unitId, { charOffset: request.charOffset });
            });
            return;
        }
        // Check if active/queued work already targets right at this seek offset.
        const matchingQueued = [this.activeGenerationTarget, ...this.generationQueue]
            .filter(Boolean)
            .find(t => t && t.unitId === request.unitId && Math.abs(t.charOffset - request.charOffset) <= 8);
        if (matchingQueued) {
            matchingQueued.playWhenReady = true;
            matchingQueued.priority = true;
            this.setPlayerNotice(`Generating audio at ${this.formatDuration(request.timeSec)}...`, 'info');
            return;
        }
        this.setPlayerNotice(`Generating audio at ${this.formatDuration(request.timeSec)}...`, 'info');
        await this.generateRange([{
            unitId: request.unitId,
            charOffset: request.charOffset,
            endCharLimit: unit.text.length,
            targetDurationSec: SEEK_DEMAND_LOOKAHEAD_SECONDS,
            generatedSoFarSec: 0,
            playWhenReady: request.autoplay,
            priority: true
        }], false, { priorityFront: true });
    }

    ensureGenerationWorker() {
        if (this.isGenerating) return;
        this.generationRun = this.runGenerationWorker().catch(error => {
            const message = error instanceof Error ? error.message : String(error);
            this.isGenerating = false;
            this.generationAbort = null;
            this.activeGenerationTarget = null;
            this.generationStoppedReason = message;
            this.generationLastError = message;
            this.chapterSource?.cancelWaitingOnFailure(message);
            this.log('error', `Audio generation worker failed: ${message}`);
            this.updateStatus(`Audio generation failed: ${message}`);
            this.renderToc();
            this.renderGenerationProgress();
        });
    }

    async runGenerationWorker() {
        if (this.isGenerating || !this.storage || !this.currentBook || this.generationQueue.length === 0) return;
        const bookId = this.currentBook.id;
        this.isGenerating = true;
        this.generationCancelled = false;
        this.generationAbort = new AbortController();
        let stoppedEarly = false;

        try {
            while (this.generationQueue.length > 0) {
                if (this.generationCancelled || this.currentBook?.id !== bookId) break;
                const target = /** @type {GenerationTarget} */ (this.generationQueue.shift());
                this.activeGenerationTarget = target;
                const unit = this.units.find(u => u.id === target.unitId);
                const tl = unit ? this.unitTimelines.get(unit.id) : null;
                if (!unit || !tl) {
                    this.activeGenerationTarget = null;
                    continue;
                }

                const settingsSnapshot = { ...this.settings };
                const isFirstInUnit = !tl.hasPlayable || target.playWhenReady;
                const budget = BooksTts.spanBudgetFor(settingsSnapshot.provider, isFirstInUnit);
                const slice = BooksTimeline.planNextGapSlice(tl, target.charOffset, target.endCharLimit, budget);
                if (!slice) {
                    if (target.playWhenReady) {
                        this.startPlaybackAt(unit.id, target.charOffset);
                        target.playWhenReady = false;
                    }
                    this.activeGenerationTarget = null;
                    continue;
                }

                this.renderToc();
                this.renderGenerationProgress();

                try {
                    const synth = await BooksTts.synthesizeToMp3(slice.text, settingsSnapshot, {
                        apiKey: this.getTtsApiKey(settingsSnapshot.provider),
                        signal: this.generationAbort.signal,
                        extraVoicesByProvider: this.extraVoicesByProvider
                    });
                    if (this.generationCancelled || this.currentBook?.id !== bookId) break;
                    const blob = synth.blob;
                    if (!blob || blob.size === 0) throw new Error('Provider returned empty audio data');

                    const measuredSec = await this.measureAudioBlobDuration(blob);
                    const durationVerified = measuredSec > 0;
                    const durationSec = durationVerified ? Math.round(measuredSec * 1000) / 1000 : slice.estimatedDurationSec;

                    const spanId = this.createId('span');
                    /** @type {AudioSpan} */
                    const span = {
                        key: `${bookId}:${spanId}`,
                        bookId,
                        id: spanId,
                        unitId: unit.id,
                        charStart: slice.charStart,
                        charEnd: slice.charEnd,
                        wordCount: slice.wordCount,
                        durationSec,
                        durationVerified,
                        audioSize: blob.size,
                        generatedAt: new Date().toISOString(),
                        audioSettings: settingsSnapshot,
                        blob
                    };
                    await this.storage.saveAudioSpan(span, blob);
                    this.audioSpans.push(span);
                    await this.recalculateBookTotals(true);

                    this.generationCompletedSec += durationSec;
                    this.generationConsecutiveErrors = 0;

                    const updatedTl = this.unitTimelines.get(unit.id);
                    if (updatedTl) {
                        const waitingOnUnit = this.chapterSource && this.chapterSource.timeline?.unitId === unit.id;
                        if (target.playWhenReady) {
                            target.playWhenReady = false;
                            this.startPlaybackAt(unit.id, span.charStart);
                        } else if (waitingOnUnit) {
                            this.chapterSource?.updateTimeline(updatedTl);
                            this.updatePlayerItems();
                        } else if (!this.chapterSource?.timeline) {
                            this.loadListeningUnit();
                        }
                    }

                    this.renderGenerationProgress();
                    this.renderWorkspaceAfterUnitChange(unit.id);

                    target.charOffset = slice.charEnd;
                    const budgetStepSec = durationSec >= 1 || slice.estimatedDurationSec < 3
                        ? durationSec
                        : slice.estimatedDurationSec;
                    target.generatedSoFarSec += budgetStepSec;
                    const needsMore = target.charOffset < target.endCharLimit
                        && target.generatedSoFarSec < target.targetDurationSec
                        && updatedTl
                        && this.ungeneratedSecondsFrom(updatedTl, target.charOffset, target.endCharLimit) > 0;
                    if (needsMore) {
                        if (target.priority) {
                            const idx = this.generationQueue.findIndex(q => !q.playWhenReady);
                            if (idx === -1) this.generationQueue.push(target);
                            else this.generationQueue.splice(idx, 0, target);
                        } else {
                            let idx = 0;
                            while (idx < this.generationQueue.length && this.generationQueue[idx].priority) {
                                idx++;
                            }
                            this.generationQueue.splice(idx, 0, target);
                        }
                    }
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    const cancelled = this.generationCancelled || Boolean(this.generationAbort?.signal.aborted);
                    if (cancelled) break;

                    if (BooksStorage.isConnectionClosingError(error) || BooksStorage.isQuotaError(error)) {
                        stoppedEarly = true;
                        this.generationStoppedReason = message;
                        this.generationQueue = [];
                        this.handleStorageWriteError(error, 'audio generation');
                        this.updateStatus(`Stopped audio generation: ${message}`);
                        this.renderGenerationProgress();
                        break;
                    }

                    this.generationFailed++;
                    this.generationConsecutiveErrors++;
                    this.generationLastError = message;
                    this.log('error', `Could not generate ${this.getUnitLabel(unit)}: ${message}`);

                    if (target.playWhenReady || (this.chapterSource?.waitingForCharOffset !== null)) {
                        this.chapterSource?.cancelWaitingOnFailure(`Could not generate audio: ${message}`);
                    }
                    if (this.isFatalSpeechError(message)) {
                        stoppedEarly = true;
                        this.generationStoppedReason = message;
                        this.generationQueue = [];
                        this.updateStatus(`Stopped after generation failure: ${message}`);
                        this.renderGenerationProgress();
                        break;
                    }
                    if (this.isNetworkSpeechError(message)) {
                        stoppedEarly = true;
                        this.generationStoppedReason = `Network error: ${message}. Remaining audio was kept ungenerated for retry.`;
                        this.generationQueue = [];
                        this.updateStatus(`Paused generation after network error: ${message}`);
                        this.renderGenerationProgress();
                        break;
                    }
                    if (this.generationConsecutiveErrors >= 3) {
                        stoppedEarly = true;
                        this.generationStoppedReason = `Stopped after ${this.generationConsecutiveErrors} consecutive failures: ${message}`;
                        this.generationQueue = [];
                        this.updateStatus(`Stopped after repeated failures: ${message}`);
                        this.renderGenerationProgress();
                        break;
                    }
                    this.renderGenerationProgress();
                } finally {
                    this.activeGenerationTarget = null;
                }
            }

            if (!this.generationCancelled && !stoppedEarly) {
                if (this.generationFailed === 0) {
                    this.updateStatus('Audio generation complete');
                } else if (this.generationCompletedSec <= 0) {
                    this.updateStatus(`Audio generation failed: ${this.generationLastError}`);
                } else {
                    this.updateStatus(`Audio generation finished with ${this.generationFailed} error(s): ${this.generationLastError}`);
                }
            }
        } finally {
            this.isGenerating = false;
            this.generationAbort = null;
            this.activeGenerationTarget = null;
        }

        if (!this.generationCancelled && this.generationQueue.length > 0) {
            this.ensureGenerationWorker();
            return;
        }
        this.renderToc();
        this.renderGenerationProgress();
        if (!this.storageWiped) {
            await this.refreshLibrary();
            await this.updateStorageEstimate();
        }
    }

    stopGeneration() {
        this.generationQueue = [];
        this.activeGenerationTarget = null;
        if (this.isGenerating) {
            this.generationCancelled = true;
            this.generationAbort?.abort();
            this.updateStatus('Stopping audio generation...');
        }
        this.renderToc();
        this.renderGenerationProgress();
    }

    cancelGeneration() {
        this.stopGeneration();
        this.updateStatus('Audio generation cancelled');
    }

    dismissGenerationBar() {
        if (this.isGenerating) return;
        this.generationBarDismissed = true;
        this.generationStoppedReason = '';
        this.generationLastError = '';
        this.renderGenerationProgress();
    }

    renderGenerationProgress() {
        const bar = document.getElementById('generationLiveBar');
        const status = document.getElementById('generationStatus');
        const detail = document.getElementById('generationDetail');
        const fill = document.getElementById('generationProgressFill');
        const cancelBtn = document.getElementById('cancelGenerationBtn');
        const dismissBtn = document.getElementById('dismissGenerationBtn');
        const errorBox = document.getElementById('generationErrorBox');
        if (!bar) return;

        const active = this.isGenerating || this.generationQueue.length > 0;
        const hasError = Boolean(this.generationStoppedReason || this.generationFailed > 0);
        const visible = active || (!this.generationBarDismissed && (this.generationCompletedSec > 0 || hasError));
        bar.hidden = !visible;
        if (!visible) return;

        const doneSec = this.generationCompletedSec;
        const totalSec = Math.max(doneSec, this.generationTotalEstSec);
        const percent = active
            ? (totalSec > 0 ? Math.min(99, Math.round(doneSec / totalSec * 100)) : 0)
            : (this.generationStoppedReason || (this.generationFailed > 0 && doneSec === 0) ? Math.round(doneSec / Math.max(1, totalSec) * 100) : 100);

        let message = 'Idle';
        let state = 'idle';
        if (active) {
            const activeUnit = this.activeGenerationTarget
                ? this.units.find(u => u.id === this.activeGenerationTarget?.unitId)
                : null;
            const unitSuffix = activeUnit ? ` ${this.getUnitLabel(activeUnit)}` : '';
            message = `Generating${unitSuffix}...`;
        } else if (this.generationCancelled) {
            message = 'Generation cancelled';
        } else if (this.generationStoppedReason) {
            message = 'Generation stopped';
            state = 'error';
        } else if (this.generationFailed > 0 && doneSec === 0) {
            message = 'Generation failed';
            state = 'error';
        } else if (this.generationFailed > 0) {
            message = `Finished with ${this.generationFailed} error(s)`;
            state = 'partial';
        } else {
            message = 'Generation complete';
            state = 'ok';
        }

        bar.classList.toggle('has-error', state === 'error');
        bar.classList.toggle('has-partial-error', state === 'partial');
        if (status) status.textContent = message;
        if (fill) {
            fill.style.width = `${percent}%`;
            fill.classList.toggle('has-error', state === 'error');
            fill.classList.toggle('has-partial-error', state === 'partial');
        }
        if (detail) {
            const failedPart = this.generationFailed ? ` · ${this.generationFailed} failed` : '';
            detail.textContent = totalSec > 0
                ? `${this.formatDuration(doneSec)} / ${this.formatDuration(totalSec)} (${percent}%)${failedPart} · Book ${this.formatDuration(this.bookTotals.generatedSec)} / ${this.formatDuration(this.bookTotals.totalSec)} ready`
                : `Book ${this.formatDuration(this.bookTotals.generatedSec)} / ${this.formatDuration(this.bookTotals.totalSec)} ready`;
        }
        if (cancelBtn) cancelBtn.hidden = !active;
        if (dismissBtn) dismissBtn.hidden = active;

        if (errorBox) {
            const errorText = this.formatGenerationErrorBanner();
            errorBox.hidden = !errorText;
            errorBox.replaceChildren();
            if (errorText) {
                const textEl = document.createElement('span');
                textEl.textContent = errorText;
                errorBox.appendChild(textEl);
                if (this.isAuthSpeechError(errorText)) {
                    const keyProvider = BooksTts.apiKeyProviderFor(this.settings.provider);
                    if (keyProvider) {
                        const providerLabel = BooksTts.requireProvider(this.settings.provider).shortLabel;
                        const keyBtn = document.createElement('button');
                        keyBtn.type = 'button';
                        keyBtn.className = 'panel-action-btn';
                        keyBtn.textContent = `Update ${providerLabel} key`;
                        keyBtn.addEventListener('click', () => this.showApiKeyOverlay(keyProvider));
                        errorBox.appendChild(keyBtn);
                    }
                }
            }
        }
    }

    formatGenerationErrorBanner() {
        const raw = this.generationStoppedReason || (this.generationFailed > 0 ? this.generationLastError : '');
        if (!raw) return '';
        if (this.isAuthSpeechError(raw)) {
            const label = BooksTts.requireProvider(this.settings.provider).label;
            return `${raw} — Update your ${label} API key.`;
        }
        return raw;
    }

    // =========================================================================
    // CONTINUOUS TIMELINE PLAYBACK & MEDIA PLAYER INTEGRATION
    // =========================================================================

    loadListeningUnit() {
        if (!this.chapterSource || !this.currentBook || this.units.length === 0) {
            this.showListenPlayer(false);
            return;
        }
        const unitId = this.getListeningUnitId();
        const tl = this.unitTimelines.get(unitId);
        if (!tl || this.audioSpans.length === 0) {
            this.showListenPlayer(false);
            return;
        }
        const charOffset = this.currentBook.listeningUnitId === unitId ? (this.currentBook.listeningCharOffset || 0) : 0;
        this.chapterSource.loadUnit(tl, { charOffset, autoplay: false });
        this.syncMediaPlayerDecorations(tl);
        this.showListenPlayer(true);
        this.renderPlayerNow();
    }

    /** @param {UnitTimeline} tl */
    syncMediaPlayerDecorations(tl) {
        if (!this.mediaPlayer) return;
        this.mediaPlayer.title = this.playerTitle(tl.unit);
        const isPageMarkers = tl.markers.some(m => /^Page \d+$/i.test(m.label));
        this.mediaPlayer.setMarkers(tl.markers, isPageMarkers ? 'Page' : 'Section');
        this.updatePlayerItems();
    }

    /** @param {string} unitId */
    playUnit(unitId, { charOffset = 0 } = {}) {
        const unit = this.units.find(u => u.id === unitId);
        const tl = unit ? this.unitTimelines.get(unit.id) : null;
        if (!unit || !tl || !tl.hasPlayable) {
            void this.playOrGenerateUnit(unitId, charOffset);
            return;
        }
        const resumeChar = charOffset > 0
            ? charOffset
            : (this.currentBook?.listeningUnitId === unitId ? (this.currentBook.listeningCharOffset || 0) : 0);
        this.startPlaybackAt(unitId, resumeChar);
    }

    async playOrGenerateViewedUnit() {
        const unit = this.getViewedUnit();
        if (!unit) return;
        await this.playOrGenerateUnit(unit.id, 0);
    }

    async playFromProgress() {
        const unitId = this.getListeningUnitId() || this.viewedUnitId || this.units[0]?.id || '';
        const charOffset = this.currentBook?.listeningUnitId === unitId ? (this.currentBook.listeningCharOffset || 0) : 0;
        await this.playOrGenerateUnit(unitId, charOffset);
    }

    /** @param {string} unitId @param {number} [charOffset] */
    async playOrGenerateUnit(unitId, charOffset = 0) {
        const unit = this.units.find(u => u.id === unitId);
        const tl = unit ? this.unitTimelines.get(unit.id) : null;
        if (!unit || !tl) return;

        const targetTime = BooksTimeline.charToTime(tl, charOffset);
        const loc = BooksTimeline.timeToLocation(tl, targetTime);
        if (loc.entry?.kind === 'span') {
            this.setPlayerNotice('');
            this.startPlaybackAt(unitId, charOffset);
            return;
        }

        const provider = BooksTts.requireProvider(this.settings.provider);
        if (!this.hasTtsCredentials(provider.id)) {
            const keyProvider = BooksTts.apiKeyProviderFor(provider.id) || 'gemini';
            this.setPlayerNotice(`${provider.label} API key required to generate audio.`, 'warn');
            this.showApiKeyOverlay(keyProvider, () => { void this.playOrGenerateUnit(unitId, charOffset); });
            return;
        }

        const snappedStart = Math.max(0, BooksParse.snapToSentenceStart(unit.text, charOffset));
        const terms = BooksParse.unitDisplayTerms(unit.kind, this.units.length);
        const label = this.units.length <= 1 ? 'this book' : `${terms.lowerSingular}: ${this.getUnitLabel(unit)}`;
        this.setPlayerNotice(`Generating audio for ${label} — playback starts automatically once ready.`, 'info');
        await this.generateRange([{
            unitId: unit.id,
            charOffset: snappedStart,
            endCharLimit: unit.text.length,
            targetDurationSec: Infinity,
            generatedSoFarSec: 0,
            playWhenReady: true
        }], false);
    }

    /** @param {string} unitId @param {number} charOffset */
    startPlaybackAt(unitId, charOffset) {
        const tl = this.unitTimelines.get(unitId);
        if (!tl || !this.chapterSource || !this.currentBook) return;
        this.clearVoiceSampleAudio();
        this.stopAuditionAudio();
        this.renderVoiceSampleButtons();
        this.renderAuditionBench();

        this.currentBook.listeningUnitId = unitId;
        this.currentBook.listeningCharOffset = charOffset;
        this.currentBook.listeningTimeSec = BooksTimeline.charToTime(tl, charOffset);
        this.recalculateBookTotalsState();
        this.saveCurrentBookProgress(true);

        this.chapterSource.loadUnit(tl, { charOffset, autoplay: true });
        this.syncMediaPlayerDecorations(tl);
        this.showListenPlayer(true);
        this.renderWorkspaceMeta();
        this.renderToc();
        this.renderPlayerNow();
        this.syncReadAlongHighlight();
    }

    /** @param {string} unitId @param {boolean} autoplay */
    switchListeningUnit(unitId, autoplay) {
        const unit = this.units.find(u => u.id === unitId);
        const tl = unit ? this.unitTimelines.get(unit.id) : null;
        if (!unit || !tl) return;
        this.recordHistory('switch-unit', `Switched to ${this.getUnitLabel(unit)}`);
        if (autoplay) {
            void this.playOrGenerateUnit(unitId, 0);
        } else if (this.chapterSource && this.currentBook) {
            this.currentBook.listeningUnitId = unitId;
            this.currentBook.listeningCharOffset = 0;
            this.currentBook.listeningTimeSec = 0;
            this.recalculateBookTotalsState();
            this.saveCurrentBookProgress(true);
            this.chapterSource.loadUnit(tl, { charOffset: 0, autoplay: false });
            this.syncMediaPlayerDecorations(tl);
            this.renderWorkspaceMeta();
            this.renderToc();
            this.renderPlayerNow();
            this.syncReadAlongHighlight();
        }
    }

    updatePlayerItems() {
        if (!this.mediaPlayer || !this.currentBook) return;
        if (this.units.length <= 1) {
            this.mediaPlayer.setItems(null);
            return;
        }
        const currentId = this.getListeningUnitId();
        const idx = this.units.findIndex(u => u.id === currentId);
        const prevUnit = idx > 0 ? this.units[idx - 1] : null;
        const nextUnit = idx !== -1 && idx + 1 < this.units.length ? this.units[idx + 1] : null;
        const terms = BooksParse.unitDisplayTerms(this.currentBook.unitKind, this.units.length);
        const isPlaying = Boolean(this.chapterSource && !this.chapterSource.paused);
        this.mediaPlayer.setItems({
            label: terms.singular,
            previous: prevUnit ? () => this.switchListeningUnit(prevUnit.id, isPlaying) : null,
            next: nextUnit ? () => this.switchListeningUnit(nextUnit.id, isPlaying) : null
        });
    }

    /** @param {boolean} show */
    showListenPlayer(show) {
        const listenPlayer = document.getElementById('listenPlayer');
        const playBtn = document.getElementById('playFromProgressBtn');
        if (listenPlayer) listenPlayer.hidden = !show;
        if (playBtn) {
            playBtn.hidden = show;
            if (!show) {
                const hasAnyAudio = this.audioSpans.some(span => Boolean(span.blob));
                playBtn.textContent = hasAnyAudio ? 'Play from progress' : 'Generate & play';
            }
        }
    }

    /** @param {string} message @param {'info' | 'warn' | 'error'} [level] */
    setPlayerNotice(message, level = 'info') {
        const notice = document.getElementById('playerNotice');
        if (!notice) return;
        const clean = message.trim();
        notice.hidden = !clean;
        notice.textContent = clean;
        notice.classList.toggle('is-warn', level === 'warn');
        notice.classList.toggle('is-error', level === 'error');
    }

    renderPlayerNow() {
        const el = document.getElementById('playerNow');
        if (!el) return;
        if (!this.currentBook || this.units.length === 0) {
            el.textContent = 'No audio selected';
            return;
        }
        const unit = this.getListeningUnit();
        if (!unit) {
            el.textContent = 'No audio selected';
            return;
        }
        const tl = this.unitTimelines.get(unit.id);
        const charOffset = this.currentBook.listeningUnitId === unit.id ? (this.currentBook.listeningCharOffset || 0) : 0;
        const loc = tl ? BooksTimeline.timeToLocation(tl, BooksTimeline.charToTime(tl, charOffset)) : null;
        const activeSpan = loc?.entry?.kind === 'span' ? loc.entry.span : tl?.spans[0] || null;
        const voiceNote = activeSpan
            ? ` · Voice: ${BooksTts.settingsSummary(activeSpan.audioSettings, this.extraVoicesByProvider)}`
            : ' · audio not generated yet';

        if (this.units.length <= 1) {
            el.textContent = `Played ${this.formatDuration(this.bookTotals.playedSec)} of ${this.formatDuration(this.bookTotals.totalSec)}${voiceNote}`;
            return;
        }
        const unitPos = tl ? BooksTimeline.charToTime(tl, charOffset) : 0;
        const unitTotal = tl?.totalSec || unit.estimatedDurationSec;
        el.textContent = `${this.getUnitLabel(unit)} · ${this.formatDuration(unitPos)} / ${this.formatDuration(unitTotal)} · Book ${this.formatDuration(this.bookTotals.playedSec)} / ${this.formatDuration(this.bookTotals.totalSec)}${voiceNote}`;
    }

    /** @param {AudioSpan} span @param {number} actualDurationSec */
    async handleSpanDurationDecoded(span, actualDurationSec) {
        if (!this.storage || !this.currentBook || this.currentBook.id !== span.bookId) return;
        const target = this.audioSpans.find(s => s.id === span.id);
        if (!target) return;
        if (target.durationVerified && Math.abs((target.durationSec || 0) - actualDurationSec) < 0.05) return;
        target.durationSec = actualDurationSec;
        target.durationVerified = true;
        if (!this.storageWiped) {
            const ok = await this.trackStorageWrite(this.storage.putAudioSpanMeta(target), 'audio span duration');
            if (!ok) return;
        }
        if (this.currentBook?.id !== target.bookId) return;
        await this.recalculateBookTotals(true);
        const tl = this.unitTimelines.get(target.unitId);
        if (tl && this.chapterSource?.timeline?.unitId === target.unitId) {
            this.chapterSource.updateTimeline(tl);
        }
        this.renderWorkspaceMeta();
        this.renderToc();
        this.renderPlayerNow();
        this.renderLibrary();
    }

    /** @param {PositionSnapshot} snapshot */
    handleSourcePositionChanged(snapshot) {
        if (!this.currentBook || !this.storage) return;
        this.currentBook.listeningUnitId = snapshot.unitId;
        this.currentBook.listeningCharOffset = snapshot.charOffset;
        this.currentBook.listeningTimeSec = snapshot.timeSec;
        this.recalculateBookTotalsState();
        this.updateReadAlongForPosition(snapshot.unitId, snapshot.charOffset);
        this.renderPlayerNow();

        const now = Date.now();
        if (now - this.lastProgressSavedAt > 5000) {
            this.lastProgressSavedAt = now;
            if (this.saveCurrentBookProgress(false)) {
                this.renderLibrary();
            }
        }
        if (!snapshot.paused && now - this.lastListenHistoryAt > LISTEN_HISTORY_INTERVAL_MS) {
            const delta = Math.max(0, snapshot.timeSec - this.lastAudioTimeForHistory);
            if (delta > 0) this.recordHistory('listen-progress', 'Listening progress sample', delta);
            this.lastAudioTimeForHistory = snapshot.timeSec;
            this.lastListenHistoryAt = now;
        }
        if (!snapshot.paused && this.autoGenerateAhead && !this.isGenerating && !this.storageWiped) {
            this.ensureGeneratedAhead();
        }
    }

    handleSourcePlay() {
        this.clearVoiceSampleAudio();
        this.stopAuditionAudio();
        this.setPlayerNotice('');
        this.lastAudioTimeForHistory = this.chapterSource?.currentTime || 0;
        this.lastListenHistoryAt = Date.now();
        this.recordHistory('play', 'Playback started');
        this.updatePlayerItems();
    }

    handleSourcePause() {
        const cur = this.chapterSource?.currentTime || 0;
        const delta = Math.max(0, cur - this.lastAudioTimeForHistory);
        if (delta > 0) {
            this.recordHistory('pause', 'Playback paused', delta);
            this.lastAudioTimeForHistory = cur;
            this.lastListenHistoryAt = Date.now();
        } else {
            this.recordHistory('pause', 'Playback paused');
        }
        this.saveCurrentBookProgress(true);
        this.updatePlayerItems();
    }

    async handleSourceEnded() {
        const cur = this.chapterSource?.currentTime || 0;
        const delta = Math.max(0, cur - this.lastAudioTimeForHistory);
        this.recordHistory('unit-ended', 'Audio finished', delta);
        this.lastAudioTimeForHistory = cur;
        this.lastListenHistoryAt = Date.now();
        this.saveCurrentBookProgress(true);

        if (this.chapterSource?.loop) return;
        const currentId = this.getListeningUnitId();
        const idx = this.units.findIndex(u => u.id === currentId);
        const nextUnit = idx !== -1 && idx + 1 < this.units.length ? this.units[idx + 1] : null;
        if (!nextUnit) {
            this.updateStatus('End of book');
            return;
        }
        const nextTl = this.unitTimelines.get(nextUnit.id);
        if (nextTl?.hasPlayable || this.hasTtsCredentials(this.settings.provider)) {
            await this.playOrGenerateUnit(nextUnit.id, 0);
        } else {
            this.updateStatus(`End of ${this.getUnitLabel(this.units[idx])}`);
        }
    }

    flushPlaybackStateOnHide() {
        if (!this.currentBook || !this.storage || this.storageWiped) return;
        if (this.chapterSource && !this.chapterSource.paused) {
            const cur = this.chapterSource.currentTime || 0;
            const delta = Math.max(0, cur - this.lastAudioTimeForHistory);
            if (delta > 0) {
                this.recordHistory('listen-progress', 'Listening progress sample', delta);
                this.lastAudioTimeForHistory = cur;
                this.lastListenHistoryAt = Date.now();
            }
        }
        this.saveCurrentBookProgress(true);
    }

    /** @param {MediaPlayerSeekDetail} detail */
    recordPlayerSeek(detail) {
        if (detail.to === detail.from) return;
        const action = detail.cause === 'skip'
            ? `${detail.to < detail.from ? 'back' : 'forward'}-${Math.round(Math.abs(detail.to - detail.from))}`
            : SEEK_HISTORY_ACTIONS[detail.cause] || detail.cause;
        this.recordHistory(action, `${this.formatClock(detail.from)} -> ${this.formatClock(detail.to)}`);
    }

    /** @param {BookUnit} unit */
    playerTitle(unit) {
        const label = this.getUnitLabel(unit);
        if (!this.currentBook) return label;
        return this.units.length <= 1 ? this.currentBook.title : `${this.currentBook.title} · ${label}`;
    }

    ensureGeneratedAhead() {
        if (!this.autoGenerateAhead || !this.hasTtsCredentials(this.settings.provider)) return;
        const ahead = this.generatedAheadSeconds();
        if (ahead < AUTO_AHEAD_SECONDS) void this.generateNextDuration(AUTO_AHEAD_SECONDS - ahead, true);
    }

    generatedAheadSeconds() {
        const startId = this.getListeningUnitId();
        const startIdx = Math.max(0, this.units.findIndex(u => u.id === startId));
        let total = 0;
        for (let i = startIdx; i < this.units.length; i++) {
            const tl = this.unitTimelines.get(this.units[i].id);
            if (!tl) break;
            const fromChar = i === startIdx ? (this.currentBook?.listeningCharOffset || 0) : 0;
            let hitGap = false;
            for (const entry of tl.entries) {
                if (entry.charEnd <= fromChar) continue;
                if (entry.kind === 'gap') {
                    hitGap = true;
                    break;
                }
                const overlapStart = Math.max(entry.charStart, fromChar);
                const spanChars = Math.max(1, entry.charEnd - entry.charStart);
                total += entry.durationSec * (entry.charEnd - overlapStart) / spanChars;
            }
            if (hitGap) break;
        }
        return total;
    }

    resetAudioPlayerForBookSwitch() {
        this.stopGeneration();
        this.clearVoiceSampleAudio();
        this.stopAuditionAudio();
        this.setPlayerNotice('');
        this.activeReadAlongKey = '';
        this.deleteBookArmed = false;
        const deleteButton = document.getElementById('deleteBookBtn');
        if (deleteButton) deleteButton.textContent = 'Delete book';

        this.aiQuestionAbort?.abort();
        this.aiQuestionAbort = null;
        this.aiQuestionInFlight = false;
        this.stopAiQuestionTimer(true);
        this.setAiQuestionBusy(false);
        this.stopAiAnswerSpeech();
        this.aiQuestionContext = null;
        this.lastAiAnswer = '';
        const answerEl = document.getElementById('aiQuestionAnswer');
        if (answerEl) answerEl.hidden = true;
        const inputEl = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        if (inputEl) inputEl.value = '';
        this.updateAiQuestionStatus('Type a question and press Research.');

        this.chapterSource?.reset();
        if (this.mediaPlayer) {
            this.mediaPlayer.setItems(null);
            this.mediaPlayer.setMarkers([]);
        }
        this.lastAudioTimeForHistory = 0;
    }

    // =========================================================================
    // AI RESEARCH (PARAGRAPH CONTEXT AROUND READING/LISTENING POSITION)
    // =========================================================================

    openAiQuestion() {
        this.prepareAiQuestion(true);
        this.setActiveView('research');
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        input?.focus();
    }

    /** @param {boolean} pauseAudio */
    prepareAiQuestion(pauseAudio) {
        const snapshot = this.getAiQuestionContextSnapshot();
        if (!snapshot) {
            this.updateAiQuestionStatus('Open a book with readable text to ask a question.');
            return false;
        }
        this.aiQuestionContext = snapshot;
        if (pauseAudio) {
            if (this.chapterSource && !this.chapterSource.paused) this.chapterSource.pause();
            if (typeof VoiceOutput !== 'undefined') VoiceOutput.stop();
        }
        const context = document.getElementById('aiQuestionContextText');
        const label = document.getElementById('aiQuestionContextLabel');
        if (context) context.textContent = snapshot.bookText;
        if (label) {
            const unit = this.units.find(u => u.id === snapshot.unitId);
            const title = unit ? this.getUnitLabel(unit) : 'Passage';
            label.textContent = `${title} · ${snapshot.bookText.length.toLocaleString()} characters of current audio context`;
        }
        this.renderAiQuestionRequestPreview();
        return true;
    }

    getAiQuestionContextSnapshot() {
        if (!this.currentBook || this.units.length === 0) return null;
        const unit = this.getListeningUnit() || this.getViewedUnit() || this.units[0];
        if (!unit) return null;
        const charOffset = this.currentBook.listeningUnitId === unit.id
            ? (this.currentBook.listeningCharOffset || 0)
            : (this.currentBook.readingUnitId === unit.id ? (this.currentBook.readingCharOffset || 0) : 0);
        const tl = this.unitTimelines.get(unit.id);
        const timeSec = tl ? BooksTimeline.charToTime(tl, charOffset) : 0;
        const bookText = BooksParse.extractResearchWindow(unit.text, charOffset, 6000);
        return { unitId: unit.id, charOffset, timeSec, bookText };
    }

    async askAiQuestionFromInput() {
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        await this.askAiQuestion(input?.value.trim() || '');
    }

    /** @param {string} question */
    async askAiQuestion(question) {
        if (this.aiQuestionInFlight) return;
        if (!question) {
            this.updateAiQuestionStatus('Type a question first.');
            return;
        }
        const researchKey = this.getResearchApiKey();
        if (!researchKey) {
            this.showApiKeyOverlay('openai', () => { void this.askAiQuestion(question); });
            this.updateAiQuestionStatus('OpenAI API key required for AI Research.');
            return;
        }
        if (!this.aiQuestionContext) this.prepareAiQuestion(false);
        const ctx = this.aiQuestionContext;
        const bookId = this.currentBook?.id || '';
        if (!ctx || !bookId) {
            this.updateAiQuestionStatus('The source book context is no longer available.');
            return;
        }
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        if (input) input.value = question;
        this.renderAiQuestionRequestPreview();
        this.aiQuestionInFlight = true;
        const abort = new AbortController();
        this.aiQuestionAbort = abort;
        this.setAiQuestionBusy(true);
        this.updateAiQuestionStatus(`Sending to ${BOOK_QUESTION_MODEL_LABEL}...`);
        this.startAiQuestionTimer();
        this.stopAiAnswerSpeech();
        const answerContainer = document.getElementById('aiQuestionAnswer');
        if (answerContainer) answerContainer.hidden = true;
        try {
            const requestBody = this.buildAiQuestionRequest(question, ctx);
            const data = await BooksResearch.send(researchKey, requestBody, abort.signal);
            if (abort.signal.aborted || this.currentBook?.id !== bookId) return;
            const result = BooksResearch.readResult(data);
            const elapsed = this.stopAiQuestionTimer();
            this.lastAiAnswer = result.answer;
            this.renderAiResearchResult(result);
            this.renderAiQuestionElapsedTotal(elapsed);
            let saved = true;
            try {
                await this.persistAiResearch(question, ctx, requestBody, result, elapsed);
            } catch (error) {
                saved = false;
                const message = error instanceof Error ? error.message : String(error);
                this.log('error', `Could not save AI research: ${message}`);
            }
            this.updateAiQuestionStatus(saved
                ? `Answered and saved · ${BOOK_QUESTION_MODEL_LABEL}.`
                : `Answered by ${BOOK_QUESTION_MODEL_LABEL}, but local saving failed.`);
            this.recordHistory('ai-question', question);
            this.log('info', `AI question: ${question}`);
            if (this.settings.speakAiAnswers && typeof VoiceOutput !== 'undefined') {
                this.startAiAnswerSpeech();
            }
        } catch (error) {
            if (abort.signal.aborted) return;
            const elapsed = this.stopAiQuestionTimer();
            const message = error instanceof Error ? error.message : String(error);
            this.renderAiQuestionElapsedTotal(elapsed);
            this.updateAiQuestionStatus(`Research failed: ${message}`);
            this.log('error', `AI question failed: ${message}`);
        } finally {
            if (this.aiQuestionAbort === abort) {
                this.stopAiQuestionTimer(false);
                this.aiQuestionAbort = null;
                this.aiQuestionInFlight = false;
                this.setAiQuestionBusy(false);
            }
        }
    }

    /**
     * @param {string} question
     * @param {{ unitId: string, bookText: string }} ctx
     * @param {string} [bookText]
     */
    buildAiQuestionRequest(question, ctx, bookText = ctx.bookText) {
        const unit = this.units.find(u => u.id === ctx.unitId);
        return BooksResearch.buildRequest({
            question,
            title: this.currentBook?.title || 'Unknown title',
            author: this.currentBook?.author || 'Unknown author',
            section: unit ? this.getUnitLabel(unit) : 'Passage',
            bookText
        });
    }

    /**
     * @param {string} question
     * @param {{ unitId: string, charOffset: number, timeSec: number, bookText: string }} ctx
     * @param {Record<string, any>} request
     * @param {BookResearchResult} result
     * @param {number} elapsedMs
     */
    async persistAiResearch(question, ctx, request, result, elapsedMs) {
        if (!this.storage || !this.currentBook) throw new Error('Books storage unavailable');
        /** @type {AiResearchRecord} */
        const record = {
            id: this.createId('research'),
            bookId: this.currentBook.id,
            unitId: ctx.unitId,
            charOffset: ctx.charOffset,
            timeSec: ctx.timeSec,
            timestamp: new Date().toISOString(),
            question,
            answer: result.answer,
            bookText: ctx.bookText,
            citations: result.citations,
            sources: result.sources,
            images: result.images,
            request,
            modelLabel: BOOK_QUESTION_MODEL_LABEL,
            elapsedMs,
            spokenAtReturn: this.settings.speakAiAnswers
        };
        await this.storage.putResearch(record);
        this.researchEntries.unshift(record);
        this.renderAiResearchHistory();
        this.updateViewTabBadges();
    }

    renderAiResearchHistory() {
        const count = document.getElementById('aiResearchHistoryCount');
        const list = document.getElementById('aiResearchHistoryList');
        if (count) count.textContent = String(this.researchEntries.length);
        if (!list) return;
        if (!this.researchEntries.length) {
            list.innerHTML = '<div class="toc-empty">No saved research yet.</div>';
            return;
        }
        list.innerHTML = this.researchEntries.map(record => `
            <button class="ai-research-history-item" type="button" data-research-id="${escapeHtml(record.id)}" title="${escapeHtml(record.question)}">
                <span>${escapeHtml(record.question)}</span>
                <small>${escapeHtml(new Date(record.timestamp).toLocaleString())}</small>
            </button>
        `).join('');
    }

    /** @param {Event} event */
    handleAiResearchHistoryClick(event) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        const id = target?.closest('[data-research-id]')?.getAttribute('data-research-id');
        const record = this.researchEntries.find(entry => entry.id === id);
        if (record) this.loadAiResearchRecord(record);
    }

    /** @param {AiResearchRecord} record */
    loadAiResearchRecord(record) {
        this.stopAiAnswerSpeech();
        this.aiQuestionContext = {
            unitId: record.unitId,
            charOffset: record.charOffset || 0,
            timeSec: record.timeSec || 0,
            bookText: record.bookText
        };
        this.lastAiAnswer = record.answer;
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        const context = document.getElementById('aiQuestionContextText');
        const preview = document.getElementById('aiQuestionRequestPreview');
        if (input) input.value = record.question;
        if (context) context.textContent = record.bookText;
        if (preview) {
            const request = { ...record.request };
            const marker = 'Full text of the current audio context:\n';
            const markerIndex = typeof request.input === 'string' ? request.input.indexOf(marker) : -1;
            if (markerIndex !== -1) {
                request.input = `${request.input.slice(0, markerIndex + marker.length)}[Full current book context shown separately below — ${record.bookText.length.toLocaleString()} characters]`;
            }
            preview.textContent = [
                'POST https://api.openai.com/v1/responses',
                'Headers: Authorization: Bearer <your OpenAI API key>, Content-Type: application/json',
                '',
                JSON.stringify(request, null, 2)
            ].join('\n');
        }
        this.renderAiResearchResult({
            answer: record.answer,
            citations: record.citations || [],
            sources: record.sources || [],
            images: record.images || []
        });
        this.renderAiQuestionElapsedTotal(record.elapsedMs || 0);
        this.updateAiQuestionStatus(`Saved result · ${record.modelLabel || BOOK_QUESTION_MODEL_LABEL}`);
    }

    renderAiQuestionRequestPreview() {
        const preview = document.getElementById('aiQuestionRequestPreview');
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        const ctx = this.aiQuestionContext;
        if (!preview || !ctx) return;
        const placeholder = `[Full current book context shown separately below — ${ctx.bookText.length.toLocaleString()} characters]`;
        const requestBody = this.buildAiQuestionRequest(input?.value.trim() || '', ctx, placeholder);
        preview.textContent = [
            'POST https://api.openai.com/v1/responses',
            'Headers: Authorization: Bearer <your OpenAI API key>, Content-Type: application/json',
            '',
            JSON.stringify(requestBody, null, 2)
        ].join('\n');
    }

    /** @param {BookResearchResult} result */
    renderAiResearchResult(result) {
        const answer = document.getElementById('aiQuestionAnswer');
        const textEl = document.getElementById('aiQuestionAnswerText');
        const sourcesEl = document.getElementById('aiQuestionSources');
        const imagesEl = document.getElementById('aiQuestionImages');
        if (!answer || !textEl || !sourcesEl || !imagesEl) return;
        answer.hidden = false;
        this.aiAnswerCursor = 0;
        BooksResearch.renderAnswerText(textEl, result);
        BooksResearch.renderSources(sourcesEl, result.sources);
        BooksResearch.renderImages(imagesEl, result.images);
        this.highlightAiAnswerAt(0);
    }

    startAiQuestionTimer() {
        this.stopAiQuestionTimer(false);
        this.aiQuestionStartedAt = Date.now();
        const elapsedEl = document.getElementById('aiQuestionElapsed');
        const render = () => {
            if (!elapsedEl) return;
            elapsedEl.hidden = false;
            elapsedEl.textContent = this.formatElapsed(Date.now() - this.aiQuestionStartedAt);
        };
        render();
        this.aiQuestionTimer = setInterval(render, 250);
    }

    /** @param {boolean} [hide] */
    stopAiQuestionTimer(hide = false) {
        const elapsed = this.aiQuestionStartedAt ? Date.now() - this.aiQuestionStartedAt : 0;
        if (this.aiQuestionTimer) {
            clearInterval(this.aiQuestionTimer);
            this.aiQuestionTimer = null;
        }
        const elapsedEl = document.getElementById('aiQuestionElapsed');
        if (elapsedEl && hide) elapsedEl.hidden = true;
        return elapsed;
    }

    /** @param {number} milliseconds */
    formatElapsed(milliseconds) {
        const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
        if (totalSeconds < 60) return `${totalSeconds}s`;
        const minutes = Math.floor(totalSeconds / 60);
        return `${minutes}m ${String(totalSeconds % 60).padStart(2, '0')}s`;
    }

    /** @param {number} milliseconds */
    renderAiQuestionElapsedTotal(milliseconds) {
        const elapsedEl = document.getElementById('aiQuestionElapsed');
        if (elapsedEl) {
            elapsedEl.hidden = false;
            elapsedEl.textContent = `${this.formatElapsed(milliseconds)} total`;
        }
    }

    /** @param {boolean} busy */
    setAiQuestionBusy(busy) {
        const askButton = /** @type {HTMLButtonElement | null} */ (document.getElementById('askAiQuestionBtn'));
        const questionButton = /** @type {HTMLButtonElement | null} */ (document.getElementById('aiQuestionBtn'));
        if (askButton) {
            askButton.disabled = busy;
            askButton.textContent = busy ? 'Researching...' : 'Research';
        }
        if (questionButton) questionButton.disabled = busy;
    }

    /** @param {string} message */
    updateAiQuestionStatus(message) {
        const status = document.getElementById('aiQuestionStatus');
        if (status) status.textContent = message;
    }

    toggleAiAnswerSpeech() {
        if (this.aiAnswerSpeaking) this.stopAiAnswerSpeech();
        else this.startAiAnswerSpeech();
    }

    startAiAnswerSpeech() {
        if (!this.lastAiAnswer || typeof VoiceOutput === 'undefined') return;
        const speechId = ++this.aiAnswerSpeechId;
        const spokenStart = this.aiAnswerCursor;
        this.aiAnswerSpeaking = true;
        this.renderAiAnswerPlayState(true);
        VoiceOutput.speak(this.lastAiAnswer.slice(spokenStart), {
            onBoundary: event => {
                if (speechId === this.aiAnswerSpeechId) this.highlightAiAnswerAt(spokenStart + event.charIndex);
            }
        }).then(() => {
            if (speechId !== this.aiAnswerSpeechId) return;
            this.aiAnswerSpeaking = false;
            this.renderAiAnswerPlayState(false);
        });
    }

    stopAiAnswerSpeech() {
        this.aiAnswerSpeechId++;
        if (typeof VoiceOutput !== 'undefined') VoiceOutput.stop();
        this.aiAnswerSpeaking = false;
        this.renderAiAnswerPlayState(false);
        this.highlightAiAnswerAt(this.aiAnswerCursor);
    }

    /** @param {boolean} playing */
    renderAiAnswerPlayState(playing) {
        const button = document.getElementById('repeatAiAnswerBtn');
        if (!button) return;
        button.textContent = playing ? 'Stop' : 'Play';
        button.classList.toggle('playing', playing);
        button.setAttribute('aria-label', playing ? 'Stop reading answer' : 'Play answer aloud');
    }

    /** @param {number} charIndex */
    highlightAiAnswerAt(charIndex) {
        const sentences = Array.from(document.querySelectorAll('.ai-answer-sentence'));
        let current = null;
        for (const sentence of sentences) {
            const start = Number(sentence.getAttribute('data-start') || 0);
            const end = Number(sentence.getAttribute('data-end') || 0);
            const selected = charIndex >= start && charIndex < end;
            sentence.classList.toggle('current', selected);
            if (selected) current = sentence;
        }
        if (charIndex >= 0) this.aiAnswerCursor = charIndex;
        if (current instanceof HTMLElement) {
            const pane = document.getElementById('aiQuestionAnswerText');
            if (pane) {
                const top = current.offsetTop;
                const bottom = top + current.offsetHeight;
                if (top < pane.scrollTop) pane.scrollTop = top;
                else if (bottom > pane.scrollTop + pane.clientHeight) pane.scrollTop = bottom - pane.clientHeight;
            }
        }
    }

    /** @param {Event} event */
    handleAiAnswerNavigation(event) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        const action = target?.closest('[data-ai-answer-nav]')?.getAttribute('data-ai-answer-nav');
        if (!action || !this.lastAiAnswer) return;
        this.stopAiAnswerSpeech();
        if (action === 'page-back' || action === 'page-forward') {
            this.navigateAiAnswerPage(action === 'page-forward' ? 1 : -1);
            return;
        }
        const direction = action.endsWith('forward') ? 1 : -1;
        this.navigateAiAnswerUnit(action.startsWith('paragraph') ? 'paragraph' : 'sentence', direction);
    }

    /** @param {'sentence' | 'paragraph'} unit @param {number} direction */
    navigateAiAnswerUnit(unit, direction) {
        const starts = unit === 'sentence'
            ? Array.from(document.querySelectorAll('.ai-answer-sentence')).map(node => Number(node.getAttribute('data-start') || 0))
            : this.getAiAnswerParagraphStarts();
        if (!starts.length) return;
        let currentIndex = 0;
        for (let i = 0; i < starts.length; i++) {
            if (starts[i] <= this.aiAnswerCursor) currentIndex = i;
            else break;
        }
        const nextIndex = Math.max(0, Math.min(starts.length - 1, currentIndex + direction));
        this.highlightAiAnswerAt(starts[nextIndex]);
    }

    /** @returns {number[]} */
    getAiAnswerParagraphStarts() {
        const starts = [];
        const pattern = /(?:^|\n\s*\n)(\S)/g;
        for (const match of this.lastAiAnswer.matchAll(pattern)) {
            starts.push((match.index || 0) + match[0].lastIndexOf(match[1]));
        }
        return starts.length ? starts : [0];
    }

    /** @param {number} direction */
    navigateAiAnswerPage(direction) {
        const pane = document.getElementById('aiQuestionAnswerText');
        if (!pane) return;
        pane.scrollTop = Math.max(0, pane.scrollTop + direction * Math.max(80, pane.clientHeight * 0.85));
        const sentences = Array.from(document.querySelectorAll('.ai-answer-sentence'));
        const nearest = sentences.find(node => node instanceof HTMLElement && node.offsetTop + node.offsetHeight >= pane.scrollTop);
        if (nearest) this.highlightAiAnswerAt(Number(nearest.getAttribute('data-start') || 0));
    }

    // =========================================================================
    // MANAGE: DOWNLOADS, ARCHIVE, DELETE, HISTORY, STORAGE
    // =========================================================================

    syncCurrentBookArchiveButton() {
        const button = document.getElementById('toggleArchiveCurrentBookBtn');
        if (!button || !this.currentBook) return;
        button.textContent = this.isBookArchived(this.currentBook) ? 'Restore to main list' : 'Move to archive';
    }

    async toggleCurrentBookArchive() {
        if (!this.currentBook || !this.storage) return;
        const archived = this.isBookArchived(this.currentBook);
        this.currentBook.archivedAt = archived ? '' : new Date().toISOString();
        this.currentBook.updatedAt = new Date().toISOString();
        await this.storage.putBook(this.currentBook);
        await this.refreshLibrary();
        this.syncCurrentBookArchiveButton();
        this.updateStatus(archived ? 'Restored to main book list' : 'Moved to archive');
    }

    async downloadCurrentOriginal() {
        if (!this.currentBook || !this.storage) return;
        const bookFile = this.currentBookFile?.bookId === this.currentBook.id
            ? this.currentBookFile
            : await this.storage.getBookFile(this.currentBook.id);
        if (!bookFile?.rawFile) {
            this.updateStatus('Original file is unavailable on this device');
            return;
        }
        const fresh = await this.readFreshBlob(bookFile.rawFile);
        if (!fresh) {
            this.updateStatus('Original file could not be read from device storage');
            return;
        }
        this.downloadBlob(fresh, this.currentBook.fileName);
    }

    async downloadCurrentUnitAudio() {
        if (!this.currentBook) return;
        const unitId = this.getListeningUnitId() || this.viewedUnitId;
        const unit = this.units.find(item => item.id === unitId);
        const tl = unit ? this.unitTimelines.get(unit.id) : null;
        if (!unit || !tl || tl.spans.length === 0) {
            this.updateStatus('Current chapter has no generated audio yet');
            return;
        }
        const blobs = tl.spans.map(s => s.blob).filter(/** @returns {b is Blob} */ b => Boolean(b));
        const merged = await BooksTts.mergeMp3Blobs(blobs);
        const unitName = this.safeFilename(this.getUnitLabel(unit));
        this.downloadBlob(merged, `${this.safeFilename(this.currentBook.title)}-${unitName}.mp3`);
    }

    async downloadCombinedBookAudio() {
        if (!this.currentBook || !this.storage) return;
        const spans = await this.orderedBookSpans(this.currentBook.id);
        const blobs = spans.map(s => s.blob).filter(/** @returns {b is Blob} */ b => Boolean(b));
        if (blobs.length === 0) {
            this.updateStatus('No generated MP3 audio to download');
            return;
        }
        const merged = await BooksTts.mergeMp3Blobs(blobs);
        this.downloadBlob(merged, `${this.safeFilename(this.currentBook.title)}-audiobook.mp3`);
    }

    /** @param {string} bookId */
    async orderedBookSpans(bookId) {
        if (!this.storage) return [];
        const unitOrder = new Map(this.units.map(u => [u.id, u.orderIndex]));
        const spans = this.currentBook?.id === bookId ? this.audioSpans.slice() : await this.storage.getAudioSpans(bookId);
        return spans.filter(s => Boolean(s.blob)).sort((a, b) => {
            const ua = unitOrder.get(a.unitId) ?? 0;
            const ub = unitOrder.get(b.unitId) ?? 0;
            return (ua - ub) || (a.charStart - b.charStart);
        });
    }

    async deleteCurrentBookAudio() {
        if (this.currentBook) await this.deleteBookAudio(this.currentBook.id);
    }

    /** @param {string} id */
    async deleteBookAudio(id) {
        if (!this.storage) return;
        const book = await this.storage.getBook(id);
        if (book) {
            book.generatedDurationSec = 0;
            book.playedDurationSec = 0;
            book.updatedAt = new Date().toISOString();
            book.narrateWhenOpen = false;
            await this.storage.clearBookAudio(id, book);
            if (this.currentBook?.id === id) this.currentBook = book;
        }
        if (this.currentBook?.id === id) {
            this.audioSpans = [];
            this.recalculateBookTotalsState();
            this.chapterSource?.reset();
            this.showListenPlayer(false);
            this.renderWorkspace();
        }
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.updateStatus('Deleted generated MP3s for this book');
    }

    async requestDeleteCurrentBook() {
        if (!this.currentBook) return;
        if (!this.deleteBookArmed) {
            this.deleteBookArmed = true;
            const button = document.getElementById('deleteBookBtn');
            if (button) button.textContent = 'Confirm: delete book';
            this.updateStatus('Deleting removes this book, its generated audio, its listening history and its saved research from this device. Press the confirmation button to continue.');
            return;
        }
        await this.deleteBook(this.currentBook.id);
    }

    /** @param {string} id */
    async deleteBook(id) {
        if (!this.storage) return;
        if (this.currentBook?.id === id) {
            this.backToLibrary();
            await this.generationRun;
            this.currentBook = null;
            this.currentBookFile = null;
            this.lastSavedListenKey = '';
            this.units = [];
            this.audioSpans = [];
            this.unitTimelines = new Map();
            this.researchEntries = [];
            this.viewedUnitId = '';
        }
        await this.storage.deleteBookCascade(id);
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.updateStatus('Deleted saved book from this device');
    }

    async keepStorageByDefault() {
        const statusEl = document.getElementById('storagePersistenceStatus');
        if (!navigator.storage?.persist) {
            if (statusEl) statusEl.textContent = 'Browser manages retention';
            return;
        }
        const persistedBefore = await navigator.storage.persisted?.();
        const persisted = persistedBefore || await navigator.storage.persist();
        if (statusEl) statusEl.textContent = persisted ? 'Persistent storage on' : 'Persistent storage requested';
        this.log(persisted ? 'info' : 'warn', persisted ? 'Persistent storage is enabled' : 'Browser did not grant persistent storage yet');
        await this.updateStorageEstimate();
    }

    async updateStorageEstimate() {
        const estimateEl = document.getElementById('storageEstimate');
        const persistStatus = document.getElementById('storagePersistenceStatus');
        const noticeEl = document.getElementById('storagePersistenceNotice');
        const noticeTextEl = document.getElementById('storagePersistenceNoticeText');
        const retryBtn = document.getElementById('retryStoragePersistenceBtn');
        if (!estimateEl) return;
        let usage = 0;
        let quota = 0;
        if (!navigator.storage?.estimate) {
            estimateEl.textContent = 'Storage quota unavailable';
        } else {
            const estimate = await navigator.storage.estimate();
            usage = estimate.usage || 0;
            quota = estimate.quota || 0;
            estimateEl.textContent = `Storage: ${this.formatFileSize(usage)}${quota ? ` / ${this.formatFileSize(quota)}` : ''}`;
        }
        let persisted = true;
        if (persistStatus && navigator.storage?.persisted) {
            persisted = await navigator.storage.persisted();
            persistStatus.textContent = persisted ? 'Persistent storage on' : 'Best-effort storage';
            persistStatus.classList.toggle('is-best-effort', !persisted);
        }
        if (!noticeEl || !noticeTextEl || !retryBtn) return;
        const nearFull = quota > 0 && usage / quota >= 0.8;
        if (nearFull) {
            noticeEl.hidden = false;
            noticeEl.classList.remove('is-warn');
            noticeEl.classList.add('is-error');
            noticeTextEl.textContent = `Browser storage is nearly full (${this.formatFileSize(usage)} / ${this.formatFileSize(quota)}). Free space on this device or delete unused book audio so Chrome does not clear your library.`;
            retryBtn.hidden = persisted || !navigator.storage?.persist;
        } else if (!persisted && this.books.length > 0) {
            noticeEl.hidden = false;
            noticeEl.classList.remove('is-error');
            noticeEl.classList.add('is-warn');
            noticeTextEl.textContent = 'Browser storage is best-effort — Chrome can clear saved books and audio if this device runs low on space. Keep free disk space or download finished MP3s in Manage.';
            retryBtn.hidden = !navigator.storage?.persist;
        } else {
            noticeEl.hidden = true;
            retryBtn.hidden = true;
        }
    }

    /** @param {string} unitId @param {number} localCharOffset @param {string} [action] */
    markReadingProgress(unitId, localCharOffset, action = 'read-position') {
        if (!this.currentBook || !this.storage) return;
        const unit = this.units.find(u => u.id === unitId);
        if (!unit) return;
        const clampedLocal = Math.max(0, Math.min(unit.text.length, localCharOffset));
        const globalOffset = unit.charStart + clampedLocal;
        this.currentBook.readingUnitId = unit.id;
        this.currentBook.readingCharOffset = globalOffset;
        this.currentBook.updatedAt = new Date().toISOString();
        if (!this.storageWiped) {
            void this.trackStorageWrite(this.storage.putBook(this.currentBook), 'reading progress');
        }
        if (action.startsWith('reader') || action === 'read-position') {
            const now = Date.now();
            const wordOffset = this.estimateWordOffset(globalOffset);
            const readWords = Math.max(0, wordOffset - this.lastReadWordOffset);
            const readSec = this.lastReadHistoryAt ? Math.max(0, (now - this.lastReadHistoryAt) / 1000) : 0;
            this.lastReadWordOffset = wordOffset;
            this.lastReadHistoryAt = now;
            this.recordHistory(action, 'Reader position changed', 0, readSec, readWords);
        }
    }

    /**
     * @param {string} action
     * @param {string} detail
     * @param {number} [listenedSec]
     * @param {number} [readSec]
     * @param {number} [readWords]
     */
    recordHistory(action, detail, listenedSec = 0, readSec = 0, readWords = 0) {
        if (!this.storage || !this.currentBook) return;
        const unit = this.getListeningUnit();
        const unitId = unit?.id || this.currentBook.readingUnitId || '';
        const tl = unit ? this.unitTimelines.get(unit.id) : null;
        const now = new Date();
        const dateKey = this.dateKey(now);
        const charOffset = this.currentBook.listeningCharOffset || 0;
        const positionSec = this.chapterSource?.timeline?.unitId === unitId
            ? (this.chapterSource.currentTime || 0)
            : (this.currentBook.listeningTimeSec || 0);
        const durationSec = tl?.totalSec || unit?.estimatedDurationSec || 0;

        const latest = this.historyEntries[0];
        if (action === 'listen-progress'
            && latest
            && latest.action === 'listen-progress'
            && latest.bookId === this.currentBook.id
            && latest.dateKey === dateKey
            && latest.unitId === unitId) {
            latest.timestamp = now.toISOString();
            latest.charOffset = charOffset;
            latest.positionSec = positionSec;
            latest.durationSec = durationSec;
            latest.listenedSec = Math.round(((latest.listenedSec || 0) + listenedSec) * 1000) / 1000;
            latest.detail = detail;
            if (!this.storageWiped) {
                void this.trackStorageWrite(this.storage.putHistory(latest), 'listening history');
            }
            if (this.activeView === 'manage') this.renderHistoryPanel();
            return;
        }

        /** @type {BookHistoryEntry} */
        const entry = {
            id: this.createId('history'),
            bookId: this.currentBook.id,
            dateKey,
            timestamp: now.toISOString(),
            action,
            unitId,
            charOffset,
            positionSec,
            durationSec,
            listenedSec,
            readSec,
            readWords,
            detail
        };
        this.historyEntries.unshift(entry);
        if (!this.storageWiped) {
            void this.trackStorageWrite(this.storage.putHistory(entry), 'listening history');
        }
        if (this.activeView === 'manage') this.renderHistoryPanel();
    }

    renderHistoryPanel() {
        const summaryEl = document.getElementById('historySummary');
        const listEl = document.getElementById('historyList');
        if (!summaryEl || !listEl) return;
        const byDay = new Map();
        for (const entry of this.historyEntries) {
            if (!byDay.has(entry.dateKey)) byDay.set(entry.dateKey, { listened: 0, read: 0, words: 0, events: 0 });
            const day = byDay.get(entry.dateKey);
            day.listened += entry.listenedSec || 0;
            day.read += entry.readSec || 0;
            day.words += entry.readWords || 0;
            day.events++;
        }
        const dayRows = Array.from(byDay.entries()).slice(0, 7).map(([day, totals]) => {
            const wpm = totals.read > 30 && totals.words > 0 ? ` · read ~${Math.round(totals.words / (totals.read / 60))} wpm` : '';
            return `<div>${escapeHtml(day)}: listened ${this.formatDuration(totals.listened)} · read ${this.formatDuration(totals.read)}${wpm} · ${totals.events} events</div>`;
        });
        summaryEl.innerHTML = dayRows.length ? dayRows.join('') : '<div>No history yet.</div>';
        listEl.innerHTML = this.historyEntries.slice(0, 120).map(entry => {
            const date = new Date(entry.timestamp);
            const unit = entry.unitId ? this.units.find(u => u.id === entry.unitId) : null;
            const unitLabel = unit ? this.getUnitLabel(unit) : 'Book';
            const timeNote = entry.positionSec > 0 ? ` (${this.formatClock(entry.positionSec)})` : '';
            const line = `${date.toLocaleString()} · ${entry.action} · ${unitLabel}${timeNote} · ${entry.detail}`;
            return `<div class="history-item" title="${escapeHtml(line)}">${escapeHtml(line)}</div>`;
        }).join('');
    }

    // =========================================================================
    // STATE QUERIES, LABELS & FORMATTERS
    // =========================================================================

    getListeningUnitId() {
        const savedId = this.currentBook?.listeningUnitId || '';
        if (savedId && this.units.some(u => u.id === savedId)) return savedId;
        return this.units[0]?.id || '';
    }

    /** @returns {BookUnit | null} */
    getListeningUnit() {
        const id = this.getListeningUnitId();
        return this.units.find(u => u.id === id) || this.units[0] || null;
    }

    getReadingUnitId() {
        const saved = this.currentBook?.readingUnitId || '';
        return this.units.some(unit => unit.id === saved) ? saved : (this.units[0]?.id || '');
    }

    /** @returns {BookUnit | null} */
    getViewedUnit() {
        return this.units.find(unit => unit.id === this.viewedUnitId) || this.units[0] || null;
    }

    /** @param {string} unitId */
    isUnitActivelyGenerating(unitId) {
        return this.isGenerating && this.activeGenerationTarget?.unitId === unitId;
    }

    /** @param {string} unitId */
    isUnitQueued(unitId) {
        return this.generationQueue.some(target => target.unitId === unitId);
    }

    /** @param {BookUnit} unit */
    getUnitLabel(unit) {
        return BooksParse.formatUnitLabel(unit, this.inferredLabels, this.units.length);
    }

    /** @param {BookRecord} book */
    getBookReadPercent(book) {
        if (!book.charCount) return 0;
        return Math.max(0, Math.min(100, Math.round((book.readingCharOffset || 0) / book.charCount * 100)));
    }

    /** @param {BookRecord} book */
    getBookGeneratedPercent(book) {
        if (!book.estimatedDurationSec) return 0;
        return Math.max(0, Math.min(100, Math.round((book.generatedDurationSec || 0) / book.estimatedDurationSec * 100)));
    }

    /** @param {BookRecord} book */
    isBookArchived(book) {
        return Boolean(book.archivedAt);
    }

    /** @param {string} message */
    isAuthSpeechError(message) {
        const lower = message.toLowerCase();
        return lower.includes('invalid api key')
            || lower.includes('incorrect api key')
            || lower.includes('invalid_api_key')
            || lower.includes('api key not valid')
            || lower.includes('api_key_invalid')
            || lower.includes('invalid x-api-key')
            || lower.includes('unauthorized')
            || lower.includes('authentication')
            || lower.includes('http 401')
            || lower.includes('api key is empty')
            || lower.includes('contains spaces, line breaks');
    }

    /** @param {string} message */
    isFatalSpeechError(message) {
        const lower = message.toLowerCase();
        return this.isAuthSpeechError(message)
            || lower.includes('insufficient_quota')
            || lower.includes('exceeded your current quota')
            || lower.includes('billing')
            || lower.includes('rate limit')
            || lower.includes('http 403')
            || lower.includes('http 404')
            || lower.includes('http 429')
            || lower.includes('model_not_found')
            || lower.includes('not enabled on this key')
            || lower.includes('omits cors headers')
            || lower.includes('does not exist')
            || lower.includes('account')
            || lower.includes('quotaexceeded');
    }

    /** @param {string} message */
    isNetworkSpeechError(message) {
        const lower = message.toLowerCase();
        return lower.includes('failed to fetch')
            || lower.includes('networkerror')
            || lower.includes('network request failed')
            || lower.includes('load failed')
            || lower.includes('browser is offline')
            || lower.includes('could not reach')
            || lower.includes('err_internet_disconnected');
    }

    // =========================================================================
    // STORAGE LIFECYCLE, OBSERVABLE WRITES & IN-MEMORY RESCUE
    // =========================================================================

    hasOpenBookInWorkspace() {
        const workspace = document.getElementById('bookWorkspace');
        return Boolean(this.currentBook && workspace && !workspace.hidden);
    }

    /** @param {boolean} [force] @returns {boolean} */
    saveCurrentBookProgress(force = false) {
        if (!this.storage || !this.currentBook || this.storageWiped) return false;
        const key = `${this.currentBook.id}:${this.currentBook.listeningUnitId}:${Math.floor(this.currentBook.listeningCharOffset || 0)}`;
        if (!force && key === this.lastSavedListenKey) return false;
        this.lastSavedListenKey = key;
        this.currentBook.updatedAt = new Date().toISOString();
        void this.trackStorageWrite(this.storage.putBook(this.currentBook), 'listening progress');
        return true;
    }

    /** @param {Promise<any>} promise @param {string} context @returns {Promise<boolean>} */
    async trackStorageWrite(promise, context) {
        try {
            await promise;
            return true;
        } catch (error) {
            this.handleStorageWriteError(error, context);
            return false;
        }
    }

    /** @param {unknown} error @param {string} context */
    handleStorageWriteError(error, context) {
        if (BooksStorage.isConnectionClosingError(error)) {
            void this.handleStorageUnexpectedClose('close');
            return;
        }
        const message = error instanceof Error ? error.message : String(error);
        const key = `${context}:${message}`;
        const isFirst = key !== this.lastStorageErrorKey;
        this.lastStorageErrorKey = key;
        if (BooksStorage.isQuotaError(error)) {
            this.stopGeneration();
            this.showStorageRescueBanner({
                message: `Browser storage is full while saving ${context}. Free space on this device or delete unused book audio.`,
                canRestore: false,
                canRetry: false,
                canDismiss: true
            });
            void this.updateStorageEstimate();
        }
        if (isFirst) this.log('error', `Could not save ${context}: ${message}`);
        this.updateStatus(`Could not save ${context}: ${message}`);
        if (this.hasOpenBookInWorkspace()) {
            this.setPlayerNotice(`Could not save ${context}: ${message}`, 'error');
        }
    }

    /** @param {'close' | 'deleted' | 'upgraded'} reason */
    handleStorageUnexpectedClose(reason) {
        if (this.storageRecoveryPromise) return this.storageRecoveryPromise;
        const run = (async () => {
            this.stopGeneration();
            const openBook = this.hasOpenBookInWorkspace() ? this.currentBook : null;
            if (reason === 'upgraded') {
                this.storageWiped = true;
                this.log('warn', 'Another tab upgraded Books storage; reload to continue saving.');
                this.showStorageRescueBanner({
                    message: 'Books storage was upgraded in another tab. Reload this page after saving any open audio.',
                    canRestore: false,
                    canRetry: false,
                    canDismiss: true
                });
                return;
            }
            if (reason === 'deleted') {
                if (!openBook && this.books.length === 0) return;
                this.storageWiped = true;
                this.log('error', 'Books storage was cleared externally while the page was open');
                this.showStorageRescueBanner({
                    message: openBook
                        ? 'Browser cleared Books storage while this book was open. Do not reload yet — you can restore this open book or download its audio from memory.'
                        : 'Browser cleared Books storage while this page was open.',
                    canRestore: Boolean(openBook),
                    canRetry: false,
                    canDismiss: true
                });
                return;
            }
            if (!this.storage) return;
            try {
                await this.storage.open();
                const remaining = await this.storage.getBooks();
                if (openBook) {
                    if (remaining.some(item => item.id === openBook.id)) {
                        this.books = remaining;
                        this.storageWiped = false;
                        this.lastStorageErrorKey = '';
                        this.hideStorageRescueBanner();
                        this.renderLibrary();
                        this.saveCurrentBookProgress(true);
                        this.log('info', 'Reconnected to Books storage after browser closed the connection');
                        return;
                    }
                    this.storageWiped = true;
                    this.books = remaining;
                    this.renderLibrary();
                    this.log('error', 'Books storage was cleared by the browser while this book was open');
                    this.showStorageRescueBanner({
                        message: 'Browser cleared Books storage while this book was open. Do not reload yet — you can restore this open book or download its audio from memory.',
                        canRestore: true,
                        canRetry: false,
                        canDismiss: true
                    });
                    return;
                }
                if (this.books.length > 0 && remaining.length === 0) {
                    this.storageWiped = true;
                    this.books = remaining;
                    this.renderLibrary();
                    this.log('error', 'Books storage was cleared by the browser while the page was open');
                    this.showStorageRescueBanner({
                        message: 'Browser cleared Books storage while this page was open.',
                        canRestore: false,
                        canRetry: false,
                        canDismiss: true
                    });
                    return;
                }
                this.books = remaining;
                this.storageWiped = false;
                this.lastStorageErrorKey = '';
                this.hideStorageRescueBanner();
                this.renderLibrary();
                this.log('info', 'Reconnected to Books storage after browser closed the connection');
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.storageWiped = true;
                this.log('error', `Could not reopen Books storage: ${message}`);
                this.showStorageRescueBanner({
                    message: `Books storage connection closed (${message}). Do not reload if you have an open book to save.`,
                    canRestore: Boolean(openBook),
                    canRetry: true,
                    canDismiss: true
                });
            }
        })().finally(() => {
            if (this.storageRecoveryPromise === run) this.storageRecoveryPromise = null;
        });
        this.storageRecoveryPromise = run;
        return run;
    }

    /** @param {{ message: string, canRestore: boolean, canRetry: boolean, canDismiss: boolean }} options */
    showStorageRescueBanner({ message, canRestore, canRetry, canDismiss }) {
        const banner = document.getElementById('storageRescueBanner');
        const text = document.getElementById('storageRescueText');
        const restoreBtn = document.getElementById('rescueRestoreBookBtn');
        const downloadAudioBtn = document.getElementById('rescueDownloadAudioBtn');
        const downloadOriginalBtn = document.getElementById('rescueDownloadOriginalBtn');
        const retryBtn = document.getElementById('rescueRetryBtn');
        const dismissBtn = document.getElementById('rescueDismissBtn');
        if (!banner || !text) return;
        const openBook = this.hasOpenBookInWorkspace();
        const hasOpenPlayable = openBook && this.audioSpans.some(span => Boolean(span.blob));
        const hasOpenOriginal = openBook && Boolean(this.currentBookFile?.rawFile);
        text.textContent = message;
        if (restoreBtn) restoreBtn.hidden = !canRestore;
        if (downloadAudioBtn) downloadAudioBtn.hidden = !hasOpenPlayable;
        if (downloadOriginalBtn) downloadOriginalBtn.hidden = !hasOpenOriginal;
        if (retryBtn) retryBtn.hidden = !canRetry;
        if (dismissBtn) dismissBtn.hidden = !canDismiss;
        banner.hidden = false;
    }

    hideStorageRescueBanner() {
        const banner = document.getElementById('storageRescueBanner');
        if (banner) banner.hidden = true;
    }

    /**
     * Copy a Blob into a fresh memory-backed Blob so an evicted/unlinked
     * IndexedDB backing file fails per-item rather than aborting rescue.
     * @param {Blob | null | undefined} blob
     * @returns {Promise<Blob | null>}
     */
    async readFreshBlob(blob) {
        if (!blob) return null;
        try {
            const buffer = await blob.arrayBuffer();
            return new Blob([buffer], { type: blob.type || 'application/octet-stream' });
        } catch (_error) {
            return null;
        }
    }

    async rescueOpenBookToStorage() {
        if (!this.storage || !this.currentBook) return;
        const restoreBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('rescueRestoreBookBtn'));
        if (restoreBtn?.disabled) return;
        if (restoreBtn) {
            restoreBtn.disabled = true;
            restoreBtn.textContent = 'Restoring...';
        }
        try {
            const book = { ...this.currentBook };
            const rawFile = await this.readFreshBlob(this.currentBookFile?.rawFile);
            let unlinkedAudio = 0;
            let rescuedAudio = 0;
            /** @type {AudioSpan[]} */
            const rescuedSpans = [];
            for (const span of this.audioSpans) {
                if (!span.blob) continue;
                const fresh = await this.readFreshBlob(span.blob);
                if (fresh) {
                    rescuedSpans.push({
                        ...span,
                        blob: fresh,
                        audioSize: fresh.size
                    });
                    rescuedAudio++;
                } else {
                    unlinkedAudio++;
                }
            }
            this.audioSpans = rescuedSpans;
            this.recalculateBookTotalsState();
            book.generatedDurationSec = this.bookTotals.generatedSec;
            book.estimatedDurationSec = this.bookTotals.totalSec;
            book.playedDurationSec = this.bookTotals.playedSec;
            book.updatedAt = new Date().toISOString();
            try {
                await this.storage.restoreBookSnapshot({
                    book,
                    rawFile,
                    units: this.units,
                    audioSpans: rescuedSpans,
                    history: this.historyEntries,
                    research: this.researchEntries
                });
            } catch (error) {
                this.handleStorageWriteError(error, 'restore open book');
                return;
            }
            this.currentBook = book;
            this.currentBookFile = rawFile ? { bookId: book.id, rawFile } : null;
            this.storageWiped = false;
            this.lastStorageErrorKey = '';
            this.lastSavedListenKey = '';
            this.hideStorageRescueBanner();
            await this.refreshLibrary();
            await this.updateStorageEstimate();
            this.renderWorkspace();
            const lostNote = unlinkedAudio > 0
                ? `; ${unlinkedAudio} cached range(s) had already been unlinked by the browser`
                : '';
            const originalNote = rawFile ? ' and original file' : '';
            const summary = `Restored ${book.title} (${this.formatDuration(book.generatedDurationSec)} audio${originalNote})${lostNote}`;
            this.updateStatus(summary);
            this.setPlayerNotice(summary, unlinkedAudio > 0 ? 'warn' : 'info');
            this.log(unlinkedAudio > 0 ? 'warn' : 'info', summary);
        } finally {
            if (restoreBtn) {
                restoreBtn.disabled = false;
                restoreBtn.textContent = 'Restore open book';
            }
        }
    }

    async rescueDownloadAudio() {
        if (!this.currentBook) return;
        const ordered = await this.orderedBookSpans(this.currentBook.id);
        if (ordered.length === 0) {
            this.updateStatus('No generated audio available to download.');
            return;
        }
        /** @type {Blob[]} */
        const blobs = [];
        let unlinked = 0;
        for (const span of ordered) {
            const fresh = await this.readFreshBlob(span.blob);
            if (fresh) blobs.push(fresh);
            else unlinked++;
        }
        if (blobs.length === 0) {
            this.updateStatus('Audio files were already unlinked by the browser and could not be read from memory.');
            return;
        }
        const merged = await BooksTts.mergeMp3Blobs(blobs);
        this.downloadBlob(merged, `${this.safeFilename(this.currentBook.title)}-rescued.mp3`);
        const msg = unlinked > 0
            ? `Downloaded ${this.formatFileSize(merged.size)} audio (${unlinked} unlinked section(s) skipped)`
            : `Downloaded ${this.formatFileSize(merged.size)} audio from memory`;
        this.updateStatus(msg);
    }

    async rescueDownloadOriginal() {
        if (!this.currentBook) return;
        const fresh = await this.readFreshBlob(this.currentBookFile?.rawFile);
        if (!fresh) {
            this.updateStatus('Original file could not be read from memory.');
            return;
        }
        this.downloadBlob(fresh, this.currentBook.fileName);
    }

    async retryStorageConnection() {
        if (!this.storage) return;
        try {
            await this.storage.open();
            await this.refreshLibrary();
            await this.updateStorageEstimate();
            if (this.hasOpenBookInWorkspace() && this.currentBook && !this.books.some(b => b.id === this.currentBook?.id)) {
                this.storageWiped = true;
                this.showStorageRescueBanner({
                    message: 'Storage reconnected, but this open book is no longer saved on disk. Press Restore open book to write it back.',
                    canRestore: true,
                    canRetry: false,
                    canDismiss: true
                });
                return;
            }
            this.storageWiped = false;
            this.lastStorageErrorKey = '';
            this.hideStorageRescueBanner();
            this.updateStatus('Books storage reconnected');
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.updateStatus(`Could not reconnect storage: ${message}`);
        }
    }

    dismissStorageRescue() {
        this.hideStorageRescueBanner();
        if (!this.hasOpenBookInWorkspace()) this.storageWiped = false;
    }

    /** @param {number} charOffset */
    estimateWordOffset(charOffset) {
        if (!this.currentBook?.charCount || !this.currentBook.wordCount) return 0;
        return Math.round(Math.max(0, Math.min(1, charOffset / this.currentBook.charCount)) * this.currentBook.wordCount);
    }

    /** @param {string} prefix */
    createId(prefix) {
        if (crypto.randomUUID) return `${prefix}-${crypto.randomUUID()}`;
        return `${prefix}-${Date.now()}-${Math.round(Math.random() * 1000000000)}`;
    }

    /** @param {string} sanitizedHtml @param {string} query */
    highlightSanitizedHtml(sanitizedHtml, query) {
        if (!query) return sanitizedHtml;
        const template = document.createElement('template');
        template.innerHTML = sanitizedHtml;
        const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
        /** @type {Text[]} */
        const textNodes = [];
        while (walker.nextNode()) textNodes.push(/** @type {Text} */ (walker.currentNode));
        const regex = new RegExp(this.escapeRegExp(query), 'gi');
        for (const textNode of textNodes) {
            const value = textNode.nodeValue || '';
            if (!regex.test(value)) continue;
            regex.lastIndex = 0;
            const fragment = document.createDocumentFragment();
            let lastIndex = 0;
            let match;
            while ((match = regex.exec(value))) {
                fragment.appendChild(document.createTextNode(value.slice(lastIndex, match.index)));
                const mark = document.createElement('mark');
                mark.textContent = match[0];
                fragment.appendChild(mark);
                lastIndex = match.index + match[0].length;
            }
            fragment.appendChild(document.createTextNode(value.slice(lastIndex)));
            textNode.replaceWith(fragment);
        }
        return template.innerHTML;
    }

    /** @param {number} bytes */
    formatFileSize(bytes) {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    /** @param {number} seconds */
    formatDuration(seconds) {
        if (!seconds || seconds < 1) return '0s';
        if (seconds < 60) return `${Math.round(seconds)}s`;
        const minutes = Math.floor(seconds / 60);
        const secs = Math.round(seconds % 60);
        if (minutes < 60) return secs ? `${minutes}m ${secs}s` : `${minutes}m`;
        const hours = Math.floor(minutes / 60);
        const remainingMinutes = minutes % 60;
        return remainingMinutes ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
    }

    /** @param {number} seconds */
    formatDurationHtml(seconds) {
        const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
        const totalMinutes = Math.max(0, Math.round(safeSeconds / 60));
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        const label = this.formatDuration(seconds);
        return `<span class="duration-value" aria-label="${escapeHtml(label)}"><span class="duration-number">${this.formatPaddedNumberHtml(hours, 2)}</span><span class="duration-unit">h</span><span class="duration-number">${this.formatPaddedNumberHtml(minutes, 2)}</span><span class="duration-unit">m</span></span>`;
    }

    /** @param {number} value @param {number} width */
    formatPaddedNumberHtml(value, width) {
        const text = String(Math.max(0, Math.floor(value)));
        const padLength = Math.max(0, width - text.length);
        const pad = Array.from({ length: padLength }, () => '<span class="numeric-placeholder">0</span>').join('');
        return `${pad}${escapeHtml(text)}`;
    }

    /** @param {number} value */
    formatCurrency(value) {
        if (value < 0.01) return `$${value.toFixed(4)}`;
        return `$${value.toFixed(2)}`;
    }

    /** @param {number} seconds */
    formatClock(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
        const whole = Math.floor(seconds);
        const mins = Math.floor(whole / 60);
        const secs = whole % 60;
        return `${mins}:${String(secs).padStart(2, '0')}`;
    }

    /** @param {Date} date */
    dateKey(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    /** @param {Blob} blob @param {string} filename */
    downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    /** @param {string} value */
    safeFilename(value) {
        return value.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'book';
    }

    /**
     * Escaped markup for text with every match of query wrapped in <mark>.
     * Matching runs on the raw text so a query never matches inside an entity.
     * @param {string} text @param {string} query
     */
    highlightText(text, query) {
        if (!query) return escapeHtml(text);
        return text.split(new RegExp(`(${this.escapeRegExp(query)})`, 'gi'))
            .map((part, index) => index % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part))
            .join('');
    }

    /** @param {string} value */
    escapeRegExp(value) {
        return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    /** @param {string} message */
    updateStatus(message) {
        const status = document.getElementById('status');
        if (status) status.textContent = message;
    }

    /** @param {'info' | 'warn' | 'error'} type @param {string} message */
    log(type, message) {
        const logContent = document.getElementById('logContent');
        if (!logContent) return;
        const timestamp = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const line = document.createElement('div');
        line.className = `log-line log-${type === 'warn' ? 'user' : type === 'error' ? 'error' : 'claude'}`;
        line.textContent = `[${timestamp}] ${message}`;
        logContent.appendChild(line);
        logContent.scrollTop = logContent.scrollHeight;
    }

    clearLog() {
        const logContent = document.getElementById('logContent');
        if (logContent) logContent.innerHTML = '';
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.booksController = new BooksController();
});
