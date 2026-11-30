// @ts-check
// Books page controller: local bookshelf, interactive table of contents,
// one-chapter-at-a-time reader, audiobook generation queue, shared media
// player, web/URL import, and AI Research. Parsing (ebook-parse.js), storage
// (ebook-storage.js), narration (ebook-tts.js), and research
// (ebook-research.js) own their domain logic.

const AUTO_AHEAD_SECONDS = 60 * 60;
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
        /** @type {BookSection[]} */
        this.sections = [];
        /** @type {AudioSegment[]} */
        this.segments = [];
        /** @type {Map<string, string>} */
        this.inferredLabels = new Map();
        /** @type {BooksView} */
        this.activeView = 'contents';
        this.viewedSectionId = '';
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

        // Audio generation queue
        /** @type {AbortController | null} */
        this.generationAbort = null;
        this.isGenerating = false;
        this.autoGenerateAhead = false;
        /** @type {string[]} Segment IDs awaiting generation (FIFO). */
        this.generationQueue = [];
        this.generationDone = 0;
        this.generationTotal = 0;
        this.generationFailed = 0;
        this.generationConsecutiveErrors = 0;
        this.generationLastError = '';
        this.generationStoppedReason = '';
        /** @type {string | null} */
        this.generatingSegmentId = null;
        this.generationCancelled = false;
        this.generationBarDismissed = false;
        /** @type {Promise<void> | null} */
        this.generationRun = null;

        // Playback & preloading
        /** @type {MediaPlayerInstance | null} */
        this.mediaPlayer = null;
        /** @type {string | null} */
        this.currentAudioUrl = null;
        /** @type {HTMLAudioElement | null} */
        this.preloadAudio = null;
        /** @type {string | null} */
        this.preloadSegmentId = null;
        /** @type {string | null} */
        this.preloadUrl = null;
        /** @type {string | null} */
        this.activeReadAlongSegmentId = null;
        /** @type {string | null} */
        this.playWhenSegmentReadyId = null;
        this.lastProgressSavedAt = 0;

        // Voice samples
        /** @type {HTMLAudioElement | null} */
        this.voiceSampleAudio = null;
        /** @type {string | null} */
        this.voiceSampleUrl = null;
        /** @type {string | null} */
        this.voiceSampleVoice = null;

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

        // Pending actions & armed destructive confirmations
        /** @type {(() => void) | null} */
        this.pendingActionAfterApiKey = null;
        this.rebuildAudioPlanArmed = false;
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
        /** @type {string | null} */
        this.aiQuestionSegmentId = null;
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
        this.lastSavedListenKey = '';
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
        await this.migrateLegacyBooks();
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.log('info', 'Books library ready');
    }

    // =========================================================================
    // API KEYS & SETTINGS
    // =========================================================================

    /** @param {ApiKeyProvider} provider */
    getProviderApiKey(provider) {
        return ApiKeysStore.get(provider).trim();
    }

    /** @param {string} [providerId] */
    getTtsApiKey(providerId = this.settings.provider) {
        const keyProvider = BooksTts.apiKeyProviderFor(providerId);
        return keyProvider ? this.getProviderApiKey(keyProvider) : '';
    }

    /** @param {string} [providerId] */
    hasTtsCredentials(providerId = this.settings.provider) {
        const provider = BooksTts.requireProvider(providerId);
        return !provider.requiresApiKey || Boolean(this.getTtsApiKey(providerId));
    }

    getResearchApiKey() {
        return this.getProviderApiKey('openai');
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
        const providers = BooksTts.providers().filter(item => item.requiresApiKey && item.apiKeyProvider);
        container.innerHTML = providers.map(provider => {
            const keyProvider = /** @type {TtsApiKeyProvider} */ (provider.apiKeyProvider);
            const saved = this.getProviderApiKey(keyProvider);
            const configured = Boolean(saved);
            const masked = configured ? `Configured: ${saved.slice(0, 6)}...${saved.slice(-4)}` : 'Not configured';
            const statusClass = configured ? 'api-key-status configured' : 'api-key-status not-configured';
            return `
                <div class="tts-provider-key-row" data-key-provider="${escapeHtml(keyProvider)}">
                    <div class="tts-provider-key-head">
                        <strong>${escapeHtml(provider.label)}</strong>
                        <a class="tts-provider-key-link" href="${escapeHtml(provider.keyUrl)}" target="_blank" rel="noopener">Get key</a>
                    </div>
                    <div class="${statusClass}" data-key-status="${escapeHtml(keyProvider)}">${escapeHtml(masked)}</div>
                    <div class="api-key-input-row" data-key-input-row="${escapeHtml(keyProvider)}"${configured ? ' hidden' : ''}>
                        <input type="password" data-key-input="${escapeHtml(keyProvider)}" placeholder="${escapeHtml(provider.keyPlaceholder)}" class="text-input api-key-input" />
                        <button class="panel-action-btn" type="button" data-key-action="save" data-key-provider="${escapeHtml(keyProvider)}">Save</button>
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
                link.textContent = 'platform.openai.com';
                descEl.append(link, '.');
            }
            if (overlayInput) overlayInput.placeholder = 'sk-...';
            if (privacyEl) privacyEl.textContent = "Stored only in this browser's localStorage and sent only to OpenAI.";
        } else {
            const spec = BooksTts.requireProvider(provider);
            if (titleEl) titleEl.textContent = `${spec.label} API Key Required`;
            if (descEl) {
                descEl.textContent = `${spec.keyHint}. Get a key at `;
                const link = document.createElement('a');
                link.href = spec.keyUrl;
                link.target = '_blank';
                link.rel = 'noopener';
                link.textContent = spec.keyUrl.replace(/^https?:\/\//, '');
                descEl.append(link, '.');
            }
            if (overlayInput) overlayInput.placeholder = spec.keyPlaceholder || 'Paste API key...';
            if (privacyEl) privacyEl.textContent = `Stored only in this browser's localStorage and sent directly to ${spec.label}.`;
        }

        if (overlay) overlay.hidden = false;
        if (overlayInput) {
            overlayInput.value = '';
            overlayInput.focus();
        }
    }

    /** @param {boolean} [clearPending] */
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
        const accentFilterEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('elevenLabsAccentFilter'));
        const voiceDesignBox = document.getElementById('geminiVoiceDesignBox');
        const accentEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsAccent'));
        const styleEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsStyle'));
        const instructionsEl = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('generatorTtsInstructions'));
        const speedValueEl = document.getElementById('generatorTtsSpeedValue');

        if (providerEl) {
            providerEl.innerHTML = BooksTts.providers()
                .map(provider => `<option value="${escapeHtml(provider.id)}">${escapeHtml(provider.label)}</option>`)
                .join('');
            providerEl.value = this.settings.provider;
        }
        if (modelEl) {
            const models = BooksTts.modelsForProvider(this.settings.provider);
            modelEl.innerHTML = models
                .map(model => `<option value="${escapeHtml(model.id)}">${escapeHtml(model.label)} · ${escapeHtml(model.price)}</option>`)
                .join('');
            modelEl.value = this.settings.model;
        }
        const voices = BooksTts.voicesForProvider(this.settings.provider, this.extraVoicesByProvider);
        if (voiceEl) {
            voiceEl.innerHTML = voices
                .map(voice => `<option value="${escapeHtml(voice.id)}">${escapeHtml(voice.label)} - ${escapeHtml(voice.description)}</option>`)
                .join('');
            voiceEl.value = this.settings.voice;
        }
        if (customVoiceField) customVoiceField.hidden = !providerSpec.supportsCustomVoiceId;
        if (customVoiceInput) customVoiceInput.value = this.settings.customVoiceId || '';
        if (catalogRow) catalogRow.hidden = !providerSpec.supportsCatalogFetch;
        if (accentFilterEl) accentFilterEl.hidden = providerSpec.id !== 'elevenlabs';
        if (voiceDesignBox) voiceDesignBox.hidden = !providerSpec.supportsVoiceDesign;

        const supportsInstructions = BooksTts.supportsInstructions(this.settings.provider, this.settings.model);
        if (accentEl) {
            accentEl.innerHTML = TTS_ACCENTS
                .map(accent => `<option value="${escapeHtml(accent.id)}">${escapeHtml(accent.label)}</option>`)
                .join('');
            accentEl.value = this.settings.accent;
            accentEl.disabled = !supportsInstructions;
        }
        if (styleEl) {
            styleEl.innerHTML = TTS_STYLES
                .map(style => `<option value="${escapeHtml(style.id)}">${escapeHtml(style.label)}</option>`)
                .join('');
            styleEl.value = this.settings.style;
            styleEl.disabled = !supportsInstructions;
        }
        if (instructionsEl) {
            instructionsEl.value = this.settings.instructions;
            instructionsEl.disabled = !supportsInstructions;
        }
        if (speedValueEl) {
            speedValueEl.textContent = `${BooksTts.formatSpeed(this.settings.speed)}x`;
        }
        for (const button of document.querySelectorAll('[data-tts-speed-step]')) {
            if (!(button instanceof HTMLButtonElement)) continue;
            const step = parseFloat(button.getAttribute('data-tts-speed-step') || '0');
            button.disabled = step < 0 ? this.settings.speed <= 0.25 : this.settings.speed >= 4;
        }

        const model = BooksTts.modelFor(this.settings.provider, this.settings.model);
        const pricingEl = document.getElementById('generatorModelPricingDescription');
        if (pricingEl) {
            pricingEl.textContent = `${providerSpec.label} (${model.label}): ${model.price}. ${providerSpec.summary}.`;
        }
        const descEl = document.getElementById('generatorVoiceDescription');
        if (descEl) {
            const voiceMeta = BooksTts.voiceFor(this.settings.provider, BooksTts.effectiveVoiceId(this.settings), this.extraVoicesByProvider);
            const voiceLine = this.settings.customVoiceId
                ? `Using custom voice ID "${this.settings.customVoiceId}".`
                : (voiceMeta ? `${voiceMeta.label}: ${voiceMeta.description}` : '');
            const note = supportsInstructions
                ? 'Accent, style, and extra instructions apply to new audio parts.'
                : 'This engine uses each voice\'s built-in accent (accent/style prompts are disabled).';
            descEl.textContent = [voiceLine, note].filter(Boolean).join(' ');
        }
        const summaryEl = document.getElementById('currentVoiceSummary');
        if (summaryEl) summaryEl.textContent = BooksTts.settingsSummary(this.settings, this.extraVoicesByProvider);
        const hintEl = document.getElementById('voiceSamplesHint');
        if (hintEl) hintEl.textContent = `Short MP3 via ${providerSpec.shortLabel}`;
        this.renderVoiceSampleButtons();
        this.renderVoiceMismatchBanner();
    }

    /** @param {number} speed */
    setTtsSpeed(speed) {
        const stepped = Math.round(speed * 10) / 10;
        this.settings.speed = Math.max(0.25, Math.min(4, stepped));
        this.saveSettings();
        this.syncTtsControls();
        this.renderAuditionPassageInfo();
    }

    renderVoiceSampleButtons() {
        const grid = document.getElementById('voiceSampleGrid');
        if (!grid) return;
        const voices = BooksTts.voicesForProvider(this.settings.provider, this.extraVoicesByProvider);
        const activeVoice = BooksTts.effectiveVoiceId(this.settings);
        grid.innerHTML = voices.map(voice => {
            const selected = voice.id === activeVoice ? ' selected' : '';
            const playing = voice.id === this.voiceSampleVoice && this.voiceSampleAudio && !this.voiceSampleAudio.paused ? ' playing' : '';
            return `<button class="vf-btn${selected}${playing}" type="button" data-voice-sample="${escapeHtml(voice.id)}" title="${escapeHtml(voice.description)}">${escapeHtml(voice.label)}</button>`;
        }).join('');
    }

    /** @param {string} voice */
    async playVoiceSample(voice) {
        const voiceMeta = BooksTts.voiceFor(this.settings.provider, voice, this.extraVoicesByProvider);
        if (!voiceMeta) return;

        const wasSamePlaying = Boolean(this.voiceSampleAudio && this.voiceSampleVoice === voice && !this.voiceSampleAudio.paused);
        this.settings.voice = voice;
        this.settings.customVoiceId = '';
        this.saveSettings();
        this.syncTtsControls();
        this.renderAuditionBench();

        const statusEl = document.getElementById('voiceSampleStatus');
        if (wasSamePlaying) {
            this.clearVoiceSampleAudio();
            if (statusEl) statusEl.textContent = `Stopped sample. Selected ${voiceMeta.label}.`;
            this.renderVoiceSampleButtons();
            return;
        }
        if (!this.hasTtsCredentials(this.settings.provider)) {
            const keyProvider = BooksTts.apiKeyProviderFor(this.settings.provider) || 'gemini';
            if (statusEl) statusEl.textContent = `Selected ${voiceMeta.label}. Add your API key to preview.`;
            this.showApiKeyOverlay(keyProvider, () => { void this.playVoiceSample(voice); });
            this.updateStatus('API key required for voice samples');
            return;
        }

        const bookAudio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (bookAudio && !bookAudio.paused) bookAudio.pause();
        this.stopAuditionAudio();
        this.clearVoiceSampleAudio();

        if (statusEl) statusEl.textContent = `Loading ${voiceMeta.label} sample...`;
        this.renderVoiceSampleButtons();
        try {
            const result = await BooksTts.synthesizeToMp3(VOICE_SAMPLE_TEXT, this.settings, {
                apiKey: this.getTtsApiKey(this.settings.provider),
                voiceOverride: voice,
                onProgress: message => { if (statusEl) statusEl.textContent = message; }
            });
            this.voiceSampleUrl = URL.createObjectURL(result.blob);
            this.voiceSampleAudio = new Audio(this.voiceSampleUrl);
            this.voiceSampleAudio.volume = AudioVolume.MEDIA_GAIN;
            this.voiceSampleVoice = voice;
            this.voiceSampleAudio.addEventListener('ended', () => {
                if (statusEl) statusEl.textContent = `${voiceMeta.label} sample finished.`;
                this.clearVoiceSampleAudio();
                this.renderVoiceSampleButtons();
            });
            if (statusEl) statusEl.textContent = `Playing ${voiceMeta.label} sample (${this.formatFileSize(result.blob.size)}).`;
            this.renderVoiceSampleButtons();
            await this.voiceSampleAudio.play();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.clearVoiceSampleAudio();
            if (statusEl) statusEl.textContent = `Voice sample failed: ${message}`;
            this.log('error', `Voice sample failed: ${message}`);
            this.renderVoiceSampleButtons();
        }
    }

    clearVoiceSampleAudio() {
        if (this.voiceSampleAudio) this.voiceSampleAudio.pause();
        if (this.voiceSampleUrl) URL.revokeObjectURL(this.voiceSampleUrl);
        this.voiceSampleAudio = null;
        this.voiceSampleUrl = null;
        this.voiceSampleVoice = null;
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
        this.setupApiKeyUI();
        this.setupTtsUI();
        this.setupAuditionUI();
        this.setupLibraryUI();
        this.setupWorkspaceUI();
        this.setupPlayerUI();
        this.setupAiQuestionUI();
        this.setupStorageRecoveryUI();
    }

    setupStorageRecoveryUI() {
        this.bindButton('rescueRestoreBookBtn', () => this.rescueOpenBookToStorage());
        this.bindButton('rescueDownloadAudioBtn', () => this.rescueDownloadAudio());
        this.bindButton('rescueDownloadOriginalBtn', () => this.rescueDownloadOriginal());
        this.bindButton('rescueRetryBtn', () => this.retryStorageConnection());
        this.bindButton('rescueDismissBtn', () => this.dismissStorageRescue());
        this.bindButton('retryStoragePersistenceBtn', () => this.keepStorageByDefault());
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) this.flushPlaybackStateOnHide();
        });
        window.addEventListener('pagehide', () => this.flushPlaybackStateOnHide());
    }

    setupApiKeyUI() {
        const providerKeysList = document.getElementById('ttsProviderKeysList');
        if (providerKeysList) {
            providerKeysList.addEventListener('click', event => {
                const target = event.target instanceof HTMLElement ? event.target : null;
                const button = target?.closest('[data-key-action][data-key-provider]');
                if (!button) return;
                const action = button.getAttribute('data-key-action');
                const provider = /** @type {TtsApiKeyProvider | null} */ (button.getAttribute('data-key-provider'));
                if (!provider) return;
                const row = button.closest('[data-key-provider]');
                if (!row) return;
                if (action === 'save') {
                    const input = /** @type {HTMLInputElement | null} */ (row.querySelector(`[data-key-input="${provider}"]`));
                    if (input) this.saveProviderApiKey(provider, input.value.trim());
                } else if (action === 'show') {
                    const statusEl = row.querySelector(`[data-key-status="${provider}"]`);
                    if (!statusEl) return;
                    if (button.textContent === 'Show') {
                        statusEl.textContent = this.getProviderApiKey(provider);
                        button.textContent = 'Hide';
                    } else {
                        this.renderProviderKeysSettings();
                    }
                } else if (action === 'change') {
                    const inputRow = /** @type {HTMLElement | null} */ (row.querySelector(`[data-key-input-row="${provider}"]`));
                    const actionsRow = /** @type {HTMLElement | null} */ (row.querySelector(`[data-key-actions="${provider}"]`));
                    if (inputRow) inputRow.hidden = false;
                    if (actionsRow) actionsRow.hidden = true;
                } else if (action === 'remove') {
                    this.removeProviderApiKey(provider);
                }
            });
            providerKeysList.addEventListener('keydown', event => {
                if (event.key !== 'Enter') return;
                const target = event.target instanceof HTMLInputElement ? event.target : null;
                const provider = /** @type {TtsApiKeyProvider | null} */ (target?.getAttribute('data-key-input'));
                if (provider && target) this.saveProviderApiKey(provider, target.value.trim());
            });
        }

        const saveBtn = document.getElementById('saveApiKeyBtn');
        const showBtn = document.getElementById('showApiKeyBtn');
        const changeBtn = document.getElementById('changeApiKeyBtn');
        const removeBtn = document.getElementById('removeApiKeyBtn');
        const inputEl = /** @type {HTMLInputElement | null} */ (document.getElementById('openaiApiKeyInput'));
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
                    this.updateApiKeyUI();
                    showBtn.textContent = 'Show';
                }
            });
        }
        if (changeBtn) {
            changeBtn.addEventListener('click', () => {
                const inputRow = document.getElementById('apiKeyInputRow');
                const actionsRow = document.getElementById('apiKeyActions');
                if (inputRow) inputRow.hidden = false;
                if (actionsRow) actionsRow.hidden = true;
            });
        }
        if (removeBtn) removeBtn.addEventListener('click', () => this.removeProviderApiKey('openai'));
    }

    setupTtsUI() {
        const providerEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsProvider'));
        const voiceEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsVoice'));
        const modelEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsModel'));
        const customVoiceEl = /** @type {HTMLInputElement | null} */ (document.getElementById('generatorCustomVoiceId'));
        const accentEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsAccent'));
        const styleEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('generatorTtsStyle'));
        const instructionsEl = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('generatorTtsInstructions'));

        if (providerEl) {
            providerEl.addEventListener('change', () => {
                this.settings.provider = /** @type {TtsProviderId} */ (providerEl.value);
                this.settings.customVoiceId = '';
                this.settings = BooksTts.normalizeSettings(this.settings, this.extraVoicesByProvider);
                this.saveSettings();
                this.syncTtsControls();
                this.updateApiKeyUI();
                this.renderAuditionBench();
            });
        }
        if (voiceEl) {
            voiceEl.addEventListener('change', () => {
                this.settings.voice = voiceEl.value;
                this.settings.customVoiceId = '';
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
            });
        }
        if (modelEl) {
            modelEl.addEventListener('change', () => {
                this.settings.model = modelEl.value;
                this.settings = BooksTts.normalizeSettings(this.settings, this.extraVoicesByProvider);
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
            });
        }
        if (customVoiceEl) {
            customVoiceEl.addEventListener('input', () => {
                this.settings.customVoiceId = customVoiceEl.value.trim();
                this.saveSettings();
                const summaryEl = document.getElementById('currentVoiceSummary');
                if (summaryEl) summaryEl.textContent = BooksTts.settingsSummary(this.settings, this.extraVoicesByProvider);
                this.renderVoiceMismatchBanner();
                this.renderAuditionBench();
            });
        }
        for (const button of document.querySelectorAll('[data-tts-speed-step]')) {
            button.addEventListener('click', () => {
                const step = parseFloat(button.getAttribute('data-tts-speed-step') || '0');
                this.setTtsSpeed(this.settings.speed + step);
            });
        }
        if (accentEl) {
            accentEl.addEventListener('change', () => {
                this.settings.accent = accentEl.value;
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
            });
        }
        if (styleEl) {
            styleEl.addEventListener('change', () => {
                this.settings.style = styleEl.value;
                this.saveSettings();
                this.syncTtsControls();
                this.renderAuditionBench();
            });
        }
        if (instructionsEl) {
            instructionsEl.addEventListener('input', () => {
                this.settings.instructions = instructionsEl.value;
                this.saveSettings();
                const summaryEl = document.getElementById('currentVoiceSummary');
                if (summaryEl) summaryEl.textContent = BooksTts.settingsSummary(this.settings, this.extraVoicesByProvider);
                this.renderVoiceMismatchBanner();
            });
        }
        const voiceSampleGrid = document.getElementById('voiceSampleGrid');
        if (voiceSampleGrid) {
            voiceSampleGrid.addEventListener('click', event => {
                const target = event.target instanceof HTMLElement ? event.target : null;
                const voice = target?.closest('[data-voice-sample]')?.getAttribute('data-voice-sample');
                if (voice) void this.playVoiceSample(voice);
            });
        }
        this.bindButton('loadProviderVoicesBtn', () => this.loadProviderVoicesFromApi());
        this.bindButton('createGeminiVoiceBtn', () => this.createGeminiDesignedVoice());
        this.bindButton('regenerateChapterBtn', () => this.regenerateViewedOrListeningChapter());
        this.bindButton('regenerateBookBtn', () => this.regenerateEntireBook());
        this.bindButton('jumpToCompareVoicesBtn', () => this.jumpToVoiceCompare());
    }

    async loadProviderVoicesFromApi() {
        const provider = BooksTts.requireProvider(this.settings.provider);
        const statusEl = document.getElementById('providerCatalogStatus');
        if (!provider.supportsCatalogFetch) {
            if (statusEl) statusEl.textContent = `${provider.label} uses its built-in voices.`;
            return;
        }
        if (!this.hasTtsCredentials(provider.id)) {
            const keyProvider = BooksTts.apiKeyProviderFor(provider.id) || 'gemini';
            this.showApiKeyOverlay(keyProvider, () => { void this.loadProviderVoicesFromApi(); });
            return;
        }
        const accentFilterEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('elevenLabsAccentFilter'));
        const accentFilter = provider.id === 'elevenlabs' ? (accentFilterEl?.value || '') : '';
        if (statusEl) statusEl.textContent = `Loading ${provider.shortLabel} voices...`;
        try {
            const fetched = await BooksTts.fetchProviderVoices(provider.id, this.getTtsApiKey(provider.id), { accentFilter });
            const existingDesigned = (this.extraVoicesByProvider[provider.id] || []).filter(item => item.source === 'designed');
            const byId = new Map();
            for (const voice of existingDesigned) byId.set(voice.id, voice);
            for (const voice of fetched) {
                if (!byId.has(voice.id)) byId.set(voice.id, voice);
            }
            this.extraVoicesByProvider[provider.id] = Array.from(byId.values());
            this.saveExtraVoices();
            this.syncTtsControls();
            this.renderAuditionBench();
            if (statusEl) statusEl.textContent = `Loaded ${fetched.length} ${provider.shortLabel} voices.`;
            this.log('info', `Loaded ${fetched.length} voices for ${provider.label}`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (statusEl) statusEl.textContent = `Could not load voices: ${message}`;
            this.log('error', `Voice catalog load failed (${provider.label}): ${message}`);
        }
    }

    async createGeminiDesignedVoice() {
        const nameEl = /** @type {HTMLInputElement | null} */ (document.getElementById('geminiDesignName'));
        const langEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('geminiDesignLang'));
        const genderEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('geminiDesignGender'));
        const promptEl = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('geminiDesignPrompt'));
        const statusEl = document.getElementById('geminiDesignStatus');

        if (!this.hasTtsCredentials('gemini')) {
            this.showApiKeyOverlay('gemini', () => { void this.createGeminiDesignedVoice(); });
            return;
        }
        const displayName = nameEl?.value.trim() || '';
        const prompt = promptEl?.value.trim() || '';
        const languageCode = langEl?.value || 'en-GB';
        const gender = genderEl?.value || 'female';
        if (statusEl) statusEl.textContent = 'Creating Gemini prompted voice...';
        try {
            const created = await BooksTts.createGeminiPromptedVoice(this.getTtsApiKey('gemini'), {
                displayName,
                languageCode,
                gender,
                prompt,
                model: this.settings.provider === 'gemini' ? this.settings.model : 'gemini-3.8-flash-tts'
            });
            const existing = this.extraVoicesByProvider.gemini || [];
            this.extraVoicesByProvider.gemini = [created, ...existing.filter(item => item.id !== created.id)];
            this.saveExtraVoices();
            this.settings.provider = 'gemini';
            this.settings.voice = created.id;
            this.settings.customVoiceId = '';
            this.saveSettings();
            this.syncTtsControls();
            this.renderAuditionBench();
            if (statusEl) statusEl.textContent = `Saved & selected "${created.label}" (${created.id}).`;
            this.log('info', `Created Gemini Voice Design voice: ${created.label} (${created.id})`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (statusEl) statusEl.textContent = `Voice Design failed: ${message}`;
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

    renderVoiceMismatchBanner() {
        const banner = document.getElementById('voiceMismatchBanner');
        const textEl = document.getElementById('voiceMismatchText');
        const chapterBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('regenerateChapterBtn'));
        const bookBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('regenerateBookBtn'));
        if (!banner || !textEl) return;
        if (!this.currentBook || this.segments.length === 0) {
            banner.hidden = true;
            return;
        }
        const targetSectionId = this.viewedSectionId || this.getListeningSectionId() || this.sections[0]?.id || '';
        const chapterPlayable = this.segments.filter(segment => segment.sectionId === targetSectionId && this.isSegmentPlayable(segment));
        const bookPlayable = this.segments.filter(segment => this.isSegmentPlayable(segment));
        const chapterMismatch = chapterPlayable.find(segment => !BooksTts.settingsMatchForNarration(segment.audioSettings, this.settings, this.extraVoicesByProvider));
        const bookMismatch = bookPlayable.find(segment => !BooksTts.settingsMatchForNarration(segment.audioSettings, this.settings, this.extraVoicesByProvider));

        if (!chapterMismatch && !bookMismatch) {
            banner.hidden = true;
            return;
        }
        const sample = chapterMismatch || bookMismatch;
        const oldSummary = BooksTts.settingsSummary(sample?.audioSettings, this.extraVoicesByProvider);
        const newSummary = BooksTts.settingsSummary(this.settings, this.extraVoicesByProvider);
        textEl.textContent = `Existing audio uses "${oldSummary}". Current voice is "${newSummary}".`;
        if (chapterBtn) chapterBtn.hidden = !chapterMismatch;
        if (bookBtn) bookBtn.hidden = !bookMismatch;
        banner.hidden = false;
    }

    async regenerateViewedOrListeningChapter() {
        if (!this.currentBook || !this.storage) return;
        const sectionId = this.viewedSectionId || this.getListeningSectionId() || this.sections[0]?.id || '';
        const chapterSegments = this.segments.filter(segment => segment.sectionId === sectionId);
        if (chapterSegments.length === 0) return;

        this.stopGeneration();
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        const loadedSegment = this.getSegmentById(audio?.dataset.segmentId || '');
        if (audio && loadedSegment && loadedSegment.sectionId === sectionId) {
            audio.pause();
            audio.removeAttribute('src');
            audio.removeAttribute('data-segment-id');
            this.releaseAudioUrls();
            this.showListenPlayer(false);
        }
        for (const segment of chapterSegments) {
            if (this.isSegmentPlayable(segment)) await this.clearSegmentAudio(segment);
        }
        await this.recalculateBookGeneration();
        this.renderWorkspace();
        this.playWhenSegmentReadyId = chapterSegments[0].id;
        await this.generateSegments(chapterSegments, false);
    }

    async regenerateEntireBook() {
        if (!this.currentBook) return;
        this.stopGeneration();
        await this.deleteBookAudio(this.currentBook.id);
        await this.generateAllRemaining();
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
                if (!providerId) return;
                if (action === 'add-key') {
                    const keyProvider = BooksTts.apiKeyProviderFor(providerId);
                    if (keyProvider) this.showApiKeyOverlay(keyProvider, null);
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
    }

    /** @param {'chapter' | 'sample'} source */
    setAuditionSource(source) {
        if (source === 'chapter' && (!this.currentBook || this.sections.length === 0)) return;
        this.auditionSource = source;
        this.renderAuditionPassageInfo();
    }

    getAuditionPassageText() {
        if (this.auditionSource === 'chapter' && this.currentBook && this.sections.length > 0) {
            const section = this.getViewedSection() || this.sections.find(item => item.id === this.getListeningSectionId()) || this.sections[0];
            if (section?.text) {
                return BooksTts.extractOneMinuteExcerpt(section.text, this.settings.speed);
            }
        }
        return AUDITION_PASSAGE_TEXT;
    }

    renderAuditionPassageInfo() {
        const chapterBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('auditionSourceChapterBtn'));
        const sampleBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('auditionSourceSampleBtn'));
        const metaEl = document.getElementById('auditionPassageMeta');
        const textEl = document.getElementById('auditionPassageText');

        const hasChapter = Boolean(this.currentBook && this.sections.some(item => item.text?.trim()));
        if (!hasChapter && this.auditionSource === 'chapter') this.auditionSource = 'sample';
        if (chapterBtn) {
            chapterBtn.disabled = !hasChapter;
            chapterBtn.classList.toggle('selected', this.auditionSource === 'chapter');
        }
        if (sampleBtn) {
            sampleBtn.classList.toggle('selected', this.auditionSource === 'sample');
        }

        const passage = this.getAuditionPassageText();
        const words = passage ? passage.split(/\s+/).filter(Boolean).length : 0;
        const estSec = Math.max(1, Math.round(words / ((155 * (this.settings.speed || 1)) / 60)));
        if (metaEl) {
            const sourceLabel = this.auditionSource === 'chapter'
                ? `Current chapter (${this.getChapterLabel(this.getViewedSection() || this.sections[0])})`
                : 'Built-in audition passage';
            metaEl.textContent = `${sourceLabel} · ${words} words · ${passage.length.toLocaleString()} chars (~${this.formatDuration(estSec)} at ${BooksTts.formatSpeed(this.settings.speed)}x)`;
        }
        if (textEl) textEl.textContent = passage;
    }

    renderAuditionBench() {
        this.renderAuditionPassageInfo();
        const listEl = document.getElementById('auditionOptionList');
        const summaryEl = document.getElementById('voiceCompareSummary');
        const generateAllBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('generateAllAuditionsBtn'));
        const stopBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('stopAuditionsBtn'));
        const includeKokoro = /** @type {HTMLInputElement | null} */ (document.getElementById('includeKokoroAuditionToggle'))?.checked ?? true;

        const providers = BooksTts.providers();
        const readyCount = providers.filter(p => this.hasTtsCredentials(p.id) && (p.id !== 'kokoro' || includeKokoro)).length;
        const doneCount = providers.filter(p => this.auditions[p.id]?.state === 'done').length;

        if (summaryEl) {
            summaryEl.textContent = doneCount > 0
                ? `${doneCount}/${providers.length} 1m clips ready · ${readyCount} enabled`
                : `${readyCount}/${providers.length} options ready`;
        }
        if (generateAllBtn) generateAllBtn.disabled = this.auditionRunning || readyCount === 0;
        if (stopBtn) stopBtn.hidden = !this.auditionRunning;
        if (!listEl) return;

        listEl.innerHTML = providers.map(provider => {
            const entry = this.auditions[provider.id] || { state: 'idle', statusText: '', blob: null, sizeBytes: 0, durationSec: 0, elapsedMs: 0, convertedFrom: null, settings: null };
            const sampleSettings = entry.settings || BooksTts.auditionSettingsForProvider(provider.id, this.settings, this.extraVoicesByProvider);
            const hasKey = this.hasTtsCredentials(provider.id);
            const isSelected = this.settings.provider === provider.id;
            const voiceId = BooksTts.effectiveVoiceId(sampleSettings);
            const voiceMeta = BooksTts.voiceFor(provider.id, voiceId, this.extraVoicesByProvider);
            const voiceLabel = voiceMeta?.label || voiceId;

            let statusText = 'Needs API key';
            let statusClass = 'audition-row-status';
            if (entry.state === 'generating') {
                statusText = entry.statusText || 'Generating 1m clip...';
            } else if (entry.state === 'error') {
                statusText = entry.statusText || 'Generation failed';
                statusClass += ' is-error';
            } else if (entry.state === 'done' && entry.blob) {
                const durText = entry.durationSec > 0 ? `${this.formatDuration(entry.durationSec)} · ` : '';
                const convText = entry.convertedFrom ? ` (${entry.convertedFrom.toUpperCase()} -> MP3)` : '';
                const genSec = `${(entry.elapsedMs / 1000).toFixed(1)}s gen`;
                statusText = `Done · ${durText}${this.formatFileSize(entry.sizeBytes)} MP3${convText} · ${genSec}`;
                statusClass += ' is-done';
            } else if (hasKey) {
                statusText = provider.id === 'kokoro' && !includeKokoro ? 'Ready (unchecked for batch)' : 'Ready';
            }

            const isPlaying = this.auditionPlayingProvider === provider.id && this.auditionAudio && !this.auditionAudio.paused;
            const buttons = [];
            if (!hasKey && provider.apiKeyProvider) {
                buttons.push(`<button class="panel-action-btn" type="button" data-audition-action="add-key" data-audition-provider="${escapeHtml(provider.id)}">Add key</button>`);
            } else {
                const genLabel = entry.state === 'done' ? 'Re-generate 1m' : 'Generate 1m';
                buttons.push(`<button class="secondary-btn" type="button" data-audition-action="generate" data-audition-provider="${escapeHtml(provider.id)}"${this.auditionRunning ? ' disabled' : ''}>${genLabel}</button>`);
            }
            if (entry.state === 'done' && entry.blob) {
                buttons.push(`<button class="vf-btn${isPlaying ? ' playing' : ''}" type="button" data-audition-action="play" data-audition-provider="${escapeHtml(provider.id)}">${isPlaying ? 'Pause' : 'Play'}</button>`);
                buttons.push(`<button class="panel-action-btn" type="button" data-audition-action="download" data-audition-provider="${escapeHtml(provider.id)}">MP3</button>`);
                buttons.push(`<button class="primary-btn" type="button" data-audition-action="use" data-audition-provider="${escapeHtml(provider.id)}">${isSelected ? 'Selected' : 'Use this'}</button>`);
            }

            return `
                <div class="audition-row${isSelected ? ' is-active-provider' : ''}" data-audition-row="${escapeHtml(provider.id)}">
                    <div class="audition-row-head">
                        <span class="audition-row-title">${escapeHtml(provider.label)}</span>
                        <span class="audition-row-voice">${escapeHtml(voiceLabel)}</span>
                    </div>
                    <div class="audition-row-summary">${escapeHtml(provider.summary)}</div>
                    <div class="${statusClass}">${escapeHtml(statusText)}</div>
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
        const bookAudio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (bookAudio && !bookAudio.paused) bookAudio.pause();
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
        this.renderAuditionBench();
        try {
            await this.auditionAudio.play();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.stopAuditionAudio();
            this.setAuditionBanner(`Could not play audition clip: ${message}`, 'error');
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
        this.bindButton('openShelfVoiceCompareBtn', () => this.jumpToVoiceCompare());
        this.setupUrlImportUI();
    }

    setupUrlImportUI() {
        const urlInput = /** @type {HTMLInputElement | null} */ (document.getElementById('urlInput'));
        this.bindButton('importUrlButton', () => this.startUrlImport());
        if (urlInput) {
            urlInput.addEventListener('keydown', e => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    void this.startUrlImport();
                }
            });
        }
        this.bindButton('urlImportSubmitBtn', () => this.submitUrlImport());
        this.bindButton('urlImportCancelBtn', () => this.cancelUrlImport());
        this.bindButton('urlImportSelectAll', () => this.setAllUrlImportLinks(true));
        this.bindButton('urlImportSelectNone', () => this.setAllUrlImportLinks(false));
        this.bindButton('urlImportInvert', () => this.invertUrlImportLinks());
        const linksWrap = document.getElementById('urlImportLinks');
        if (linksWrap) linksWrap.addEventListener('change', () => this.updateUrlImportSubmitLabel());
        const filter = /** @type {HTMLInputElement | null} */ (document.getElementById('urlImportFilter'));
        if (filter) filter.addEventListener('input', () => this.filterUrlImportLinks(filter.value.trim().toLowerCase()));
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
        if (tocList) {
            tocList.addEventListener('click', e => this.handleTocClick(e));
        }
        const tocFilter = /** @type {HTMLInputElement | null} */ (document.getElementById('tocFilterInput'));
        if (tocFilter) {
            tocFilter.addEventListener('input', () => {
                this.tocQuery = tocFilter.value.trim().toLowerCase();
                this.renderToc();
            });
        }

        const advancedParts = document.getElementById('advancedPartsList');
        if (advancedParts) {
            advancedParts.addEventListener('click', e => this.handleAdvancedPartClick(e));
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
                const sectionId = target?.closest('[data-search-section-id]')?.getAttribute('data-search-section-id');
                if (sectionId) this.openSectionInReader(sectionId, { markRead: false, switchView: true, scrollToTop: true });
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
        this.bindButton('readerPrevChapterBtn', () => this.stepViewedChapter(-1));
        this.bindButton('readerNextChapterBtn', () => this.stepViewedChapter(1));
        this.bindButton('readerFooterPrevBtn', () => this.stepViewedChapter(-1));
        this.bindButton('readerFooterNextBtn', () => this.stepViewedChapter(1));
        this.bindButton('readerFooterAudioBtn', () => this.playOrGenerateViewedSection());
        this.bindButton('goToLatestReadBtn', () => this.goToLatestRead());
        this.bindButton('goToPlayingSectionBtn', () => this.goToPlayingSection());
        this.bindButton('readerFullscreenBtn', () => this.toggleReaderFullscreen());

        this.bindButton('generateNext15Btn', () => this.generateNextDuration(15 * 60, false));
        this.bindButton('generateNext60Btn', () => this.generateNextDuration(60 * 60, false));
        this.bindButton('generateAllBtn', () => this.generateAllRemaining());
        this.bindButton('generateCurrentChunkBtn', () => this.generateCurrentChunk());
        this.bindButton('cancelGenerationBtn', () => this.cancelGeneration());
        this.bindButton('dismissGenerationBtn', () => this.dismissGenerationBar());

        this.bindButton('downloadOriginalBtn', () => this.downloadCurrentOriginal());
        this.bindButton('downloadCurrentChapterBtn', () => this.downloadCurrentChapter());
        this.bindButton('downloadCurrentSegmentBtn', () => this.downloadCurrentSegment());
        this.bindButton('downloadAllSegmentsBtn', () => this.downloadAllSegments());
        this.bindButton('downloadCombinedBtn', () => this.downloadCombinedSegments());
        this.bindButton('toggleArchiveCurrentBookBtn', () => this.toggleCurrentBookArchive());
        this.bindButton('deleteCurrentSegmentAudioBtn', () => this.deleteCurrentSegmentAudio());
        this.bindButton('deleteAllAudioBtn', () => this.deleteCurrentBookAudio());
        this.bindButton('rebuildAudioPlanBtn', () => this.requestRebuildAudioPlan());
        this.bindButton('deleteBookBtn', () => this.requestDeleteCurrentBook());
        this.bindButton('clearLogBtn', () => this.clearLog());
    }

    setupPlayerUI() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (audio) {
            audio.volume = AudioVolume.MEDIA_GAIN;
            this.mediaPlayer = MediaPlayer.enhance(audio, { title: 'Books', resume: false, halfJumps: true, skips: [30] });
            audio.addEventListener('timeupdate', () => this.handleAudioTimeUpdate());
            audio.addEventListener('ended', () => this.handleAudioEnded());
            audio.addEventListener('loadedmetadata', () => { void this.handleAudioMetadataLoaded(); });
            audio.addEventListener('play', () => this.handleAudioPlay());
            audio.addEventListener('pause', () => this.handleAudioPause());
            audio.addEventListener('error', () => this.handleAudioError());
            audio.addEventListener('seeking', () => { this.lastAudioTimeForHistory = audio.currentTime || 0; });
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
            contentsBtn.textContent = this.sections.length ? `Contents (${this.sections.length})` : 'Contents';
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
        this.sections = [];
        this.segments = [];
        this.viewedSectionId = '';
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
            sections: imported.sections,
            segments: imported.segments
        });
        this.storageWiped = false;
        this.hideStorageRescueBanner();
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.showWorkspace(false);
        this.currentBook = null;
        this.currentBookFile = null;
        this.lastSavedListenKey = '';
        this.sections = [];
        this.segments = [];
        this.viewedSectionId = '';
        this.renderLibrary();
        this.updateStatus(`Imported ${imported.book.title} and added it to the bookshelf`);
        this.log('info', `Imported ${imported.book.title}: ${imported.sections.length} chapters, ${imported.segments.length} audio parts planned`);
    }

    // =========================================================================
    // WEB URL IMPORT & DIRECT BOOKS LINK (?url=...)
    // =========================================================================

    /** @param {string} value */
    normalizeUrl(value) {
        let url = (value || '').trim();
        if (!url) return '';
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
        try {
            return new URL(url).href;
        } catch (_error) {
            return '';
        }
    }

    async startUrlImport() {
        const urlInput = /** @type {HTMLInputElement | null} */ (document.getElementById('urlInput'));
        const url = this.normalizeUrl(urlInput?.value || '');
        if (!url) {
            this.updateStatus('Enter a valid http(s) URL to import');
            return;
        }
        this.urlImport = {
            rootUrl: url,
            requestedUrl: urlInput?.value.trim() || url,
            rootPage: null,
            building: false,
            cancelled: false
        };
        if (urlInput) urlInput.value = '';
        this.openUrlImportOverlay();
        this.showUrlImportMode('loading');
        this.setUrlImportMessage(`Reading ${url} ...`);
        try {
            const page = await this.fetchWebPage(url);
            if (!this.urlImport || this.urlImport.cancelled) return;
            this.urlImport.rootPage = page;
            this.log('info', `Read ${page.title || page.url}: ${page.text.length} chars, ${page.links.length} outbound links`);
            this.renderUrlImportSelection();
        } catch (error) {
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

    /**
     * @param {string} url
     * @returns {Promise<WebPage>}
     */
    async fetchWebPage(url) {
        const response = await fetch(`proxy.php?readUrl=${encodeURIComponent(url)}`);
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.error) {
            throw new Error(data.error || `HTTP ${response.status}`);
        }
        if (data.kind === 'pdf' || data.isBinary) {
            return this.fetchPdfPage(data.url || url, data.title);
        }
        if (!data.text || !String(data.text).trim()) {
            throw new Error('No readable text found');
        }
        const links = Array.isArray(data.links)
            ? data.links
                .filter(link => link && typeof link.url === 'string')
                .map(link => ({ text: String(link.text || '').trim(), url: link.url }))
            : [];
        return {
            url: data.url || url,
            title: String(data.title || '').trim() || url,
            text: String(data.text),
            links,
            truncated: Boolean(data.truncated)
        };
    }

    /**
     * @param {string} url
     * @param {string} [titleHint]
     * @returns {Promise<WebPage>}
     */
    async fetchPdfPage(url, titleHint) {
        const response = await fetch(`proxy.php?assetUrl=${encodeURIComponent(url)}`);
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.error || `PDF fetch failed: HTTP ${response.status}`);
        }
        const blob = await response.blob();
        const fileName = this.fileNameFromUrl(url) || 'document.pdf';
        const file = new File([blob], fileName, { type: 'application/pdf' });
        const sections = await BooksParse.parsePdf(file, message => this.updateStatus(message));
        const text = sections.map(section => section.text || '').join('\n\n').trim();
        if (!text) throw new Error('No readable text in PDF');
        return {
            url,
            title: (titleHint || '').trim() || fileName || url,
            text,
            links: [],
            truncated: false
        };
    }

    /** @param {string} url */
    fileNameFromUrl(url) {
        try {
            const path = new URL(url).pathname;
            return decodeURIComponent(path.split('/').filter(Boolean).pop() || '');
        } catch (_error) {
            return '';
        }
    }

    renderUrlImportSelection() {
        const state = this.urlImport;
        const current = document.getElementById('urlImportCurrent');
        const linksWrap = document.getElementById('urlImportLinks');
        if (!state || !state.rootPage || !current || !linksWrap) return;
        const page = state.rootPage;
        const truncatedNote = page.truncated ? ' (page text was truncated)' : '';
        const count = page.links.length;
        current.innerHTML = [
            `<div class="url-import-pagehead"><strong>${escapeHtml(page.title)}</strong>`,
            `<a href="${escapeHtml(page.url)}" target="_blank" rel="noopener">${escapeHtml(page.url)}</a></div>`,
            `<p>This page becomes chapter 1${truncatedNote}. Pick which of its ${count} link${count === 1 ? '' : 's'} to download as additional chapters, then Submit.</p>`
        ].join('');

        if (count === 0) {
            linksWrap.innerHTML = '<div class="url-import-empty">No outbound links found. Submit to import just this page.</div>';
        } else {
            linksWrap.innerHTML = page.links.map((link, index) => {
                const label = link.text || link.url;
                return `<label class="url-import-link" data-link-text="${escapeHtml((link.text + ' ' + link.url).toLowerCase())}" title="${escapeHtml(link.url)}">`
                    + `<input type="checkbox" checked data-link-url="${escapeHtml(link.url)}" id="urlImportLink${index}" />`
                    + `<span class="url-import-link-text">${escapeHtml(label)}</span>`
                    + `<span class="url-import-link-url">${escapeHtml(link.url)}</span>`
                    + `</label>`;
            }).join('');
        }
        const filter = /** @type {HTMLInputElement | null} */ (document.getElementById('urlImportFilter'));
        if (filter) filter.value = '';
        this.updateUrlImportSubmitLabel?.();
        this.showUrlImportMode('select');
    }

    updateUrlImportSubmitLabel() {
        const submit = document.getElementById('urlImportSubmitBtn');
        const linksWrap = document.getElementById('urlImportLinks');
        if (!submit) return;
        const count = linksWrap ? linksWrap.querySelectorAll('input[type="checkbox"]:checked').length : 0;
        submit.textContent = count > 0
            ? `Submit and build (${count} link${count === 1 ? '' : 's'})`
            : 'Submit and build (page only)';
    }

    /** @param {boolean} checked */
    setAllUrlImportLinks(checked) {
        const linksWrap = document.getElementById('urlImportLinks');
        if (!linksWrap) return;
        linksWrap.querySelectorAll('label.url-import-link').forEach(label => {
            if (label instanceof HTMLElement && label.hidden) return;
            const box = label.querySelector('input[type="checkbox"]');
            if (box instanceof HTMLInputElement) box.checked = checked;
        });
        this.updateUrlImportSubmitLabel();
    }

    invertUrlImportLinks() {
        const linksWrap = document.getElementById('urlImportLinks');
        if (!linksWrap) return;
        linksWrap.querySelectorAll('label.url-import-link').forEach(label => {
            if (label instanceof HTMLElement && label.hidden) return;
            const box = label.querySelector('input[type="checkbox"]');
            if (box instanceof HTMLInputElement) box.checked = !box.checked;
        });
        this.updateUrlImportSubmitLabel();
    }

    /** @param {string} term */
    filterUrlImportLinks(term) {
        const linksWrap = document.getElementById('urlImportLinks');
        if (!linksWrap) return;
        linksWrap.querySelectorAll('label.url-import-link').forEach(label => {
            if (!(label instanceof HTMLElement)) return;
            const haystack = label.getAttribute('data-link-text') || '';
            label.hidden = Boolean(term && !haystack.includes(term));
        });
    }

    async submitUrlImport() {
        const state = this.urlImport;
        if (!state || !state.rootPage || state.building || !this.storage) return;
        const linksWrap = document.getElementById('urlImportLinks');
        const checked = new Set();
        if (linksWrap) {
            linksWrap.querySelectorAll('input[type="checkbox"]:checked').forEach(box => {
                const url = box.getAttribute('data-link-url');
                if (url) checked.add(url);
            });
        }
        const selected = state.rootPage.links.filter(link => checked.has(link.url));
        state.building = true;
        state.cancelled = false;
        this.showUrlImportMode('building');
        this.updateUrlImportBuildProgress(0, selected.length, selected.length ? 'Starting downloads...' : 'Building...');
        const results = await this.downloadSelectedPages(state, selected, (done, total) =>
            this.updateUrlImportBuildProgress(done, total, `Downloading ${done}/${total} pages...`));
        if (!this.urlImport || state.cancelled) return;
        await this.buildMetabook(state, results);
    }

    /**
     * @param {UrlImportState} state
     * @param {{ text: string, url: string }[]} links
     * @param {(done: number, total: number) => void} onProgress
     * @returns {Promise<UrlImportResult[]>}
     */
    async downloadSelectedPages(state, links, onProgress) {
        /** @type {UrlImportResult[]} */
        const results = new Array(links.length);
        const total = links.length;
        let nextIndex = 0;
        let done = 0;
        const concurrency = Math.min(5, Math.max(1, links.length));
        const worker = async () => {
            while (true) {
                const i = nextIndex++;
                if (i >= links.length) break;
                const link = links[i];
                if (state.cancelled) {
                    results[i] = { link, page: null, error: 'cancelled' };
                } else {
                    try {
                        const page = await this.fetchWebPage(link.url);
                        results[i] = { link, page, error: '' };
                    } catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        results[i] = { link, page: null, error: message };
                    }
                }
                done++;
                onProgress(done, total);
            }
        };
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
        return results;
    }

    /** @param {UrlImportState} state @param {UrlImportResult[]} results */
    async buildMetabook(state, results) {
        if (!this.storage || !state.rootPage || state.cancelled) return;
        /** @type {{ book: BookRecord, succeeded: number, failed: number }} */
        let saved;
        try {
            saved = await this.saveWebBook(state.rootUrl, state.requestedUrl, state.rootPage, results);
        } catch (error) {
            this.updateStatus(error instanceof Error ? error.message : String(error));
            this.cancelUrlImport();
            return;
        }
        const { book, succeeded, failed } = saved;
        this.closeUrlImportOverlay();
        this.urlImport = null;
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        await this.openBook(book.id);
        const failNote = failed ? `, ${failed} link${failed === 1 ? '' : 's'} could not be read` : '';
        this.updateStatus(`Built ${book.title}: contents + ${succeeded} chapter${succeeded === 1 ? '' : 's'}${failNote}`);
        this.log('info', `Built web book ${book.title}: ${book.sectionCount} chapters (${succeeded} from links, ${failed} failed), ${book.segmentCount} audio parts planned`);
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

        /** @type {RawBookSection[]} */
        const chapterSections = [];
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
                chapterSections.push({ title: linkTitle, text: BooksParse.cleanText(result.page.text), html: '' });
                tocLines.push(`Chapter ${chapterNo}: ${linkTitle}`);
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
        const firstChapterText = tocLines.length
            ? [pageText, '', 'Contents', '', ...tocLines].join('\n')
            : pageText;

        /** @type {RawBookSection[]} */
        const rawSections = [{ title: rootPage.title || 'Contents', text: BooksParse.cleanText(firstChapterText), html: '' }, ...chapterSections]
            .filter(section => section.text.length > 0);
        if (rawSections.length === 0) throw new Error('No readable text collected');

        if (existing) await this.storage.deleteBookCascade(existing.id);
        const { sections, segments, totalWords, charCount } = BooksParse.assembleSectionsAndSegments(bookId, rawSections, this.settings.speed);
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
            audioPlanVersion: AUDIO_PLAN_VERSION,
            title,
            author: this.hostnameFor(rootUrl),
            format: 'web',
            fileName: `${this.slugify(title)}.web.json`,
            fileType: 'application/json',
            fileSize: rawFile.size,
            sectionCount: sections.length,
            segmentCount: segments.length,
            generatedSegmentCount: 0,
            wordCount: totalWords,
            charCount,
            estimatedDurationSec: BooksParse.estimateDuration(totalWords, this.settings.speed),
            generatedDurationSec: 0,
            createdAt: existing?.createdAt || now,
            updatedAt: now,
            lastOpenedAt: now,
            archivedAt: '',
            readingSectionId: sections[0]?.id || '',
            readingCharOffset: 0,
            listeningSegmentId: segments[0]?.id || '',
            listeningOffsetSec: 0,
            legacyAudioSize: 0,
            contentOrigin: 'url',
            sourceUrl: rootUrl,
            sourceRequestedUrl: requestedUrl,
            lastFetchedAt: now,
            sourcePageUrls: pageUrls,
            narrateWhenOpen: false
        };

        await this.storage.saveNewBook({ book, rawFile, sections, segments });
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
    // OPENING BOOKS & LEGACY UPGRADES
    // =========================================================================

    async migrateLegacyBooks() {
        if (!this.storage) return;
        const books = await this.storage.getBooks();
        for (const oldBook of books) {
            if (oldBook.schemaVersion >= 3) continue;
            const oldFileRecord = await this.storage.getBookFile(oldBook.id);
            const rawFile = oldFileRecord?.rawFile || /** @type {any} */ (oldBook).rawFile || null;
            if (!(rawFile instanceof Blob)) continue;
            try {
                const file = new File([rawFile], oldBook.fileName || `${oldBook.title || 'book'}.${oldBook.format || 'txt'}`, {
                    type: oldBook.fileType || 'application/octet-stream',
                    lastModified: Date.parse(oldBook.updatedAt || oldBook.createdAt || new Date().toISOString())
                });
                const imported = await this.parseBookFile(file, oldBook.id);
                imported.book.createdAt = oldBook.createdAt || imported.book.createdAt;
                imported.book.updatedAt = new Date().toISOString();
                imported.book.lastOpenedAt = oldBook.lastOpenedAt || '';
                const legacyAudioBlob = oldFileRecord?.legacyAudioBlob
                    || (/** @type {any} */ (oldBook).legacyAudioBlob instanceof Blob ? /** @type {any} */ (oldBook).legacyAudioBlob : null)
                    || (/** @type {any} */ (oldBook).audioBlob instanceof Blob ? /** @type {any} */ (oldBook).audioBlob : null);
                if (legacyAudioBlob) {
                    imported.book.legacyAudioSize = oldBook.legacyAudioSize || /** @type {any} */ (oldBook).audioSize || legacyAudioBlob.size;
                }
                await this.storage.saveNewBook({
                    book: imported.book,
                    rawFile: imported.rawFile,
                    legacyAudioBlob,
                    sections: imported.sections,
                    segments: imported.segments
                });
                this.log('info', `Migrated saved book: ${imported.book.title}`);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.log('error', `Could not migrate saved book: ${message}`);
            }
        }
    }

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
        this.sections = [];
        this.segments = [];
        this.inferredLabels = new Map();
        this.historyEntries = [];
        this.researchEntries = [];
        this.viewedSectionId = '';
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
        const [bookFile, sections, segments, historyEntries, researchEntries] = await Promise.all([
            this.storage.getBookFile(bookId),
            this.storage.getSections(bookId),
            this.storage.getSegments(bookId),
            this.storage.getHistory(bookId),
            this.storage.getResearch(bookId)
        ]);
        if (openId !== this.bookOpenId) return;
        this.currentBook = book;
        this.currentBookFile = bookFile;
        this.sections = sections;
        this.segments = segments;
        this.inferredLabels = BooksParse.inferChapterLabels(sections);
        this.historyEntries = historyEntries;
        this.researchEntries = researchEntries;
        await this.recoverInterruptedGenerationStates();
        if (openId !== this.bookOpenId) return;
        if (this.shouldAutoRebuildLegacyTextPlan()) {
            await this.rebuildAudioPlan();
            return;
        }
        const savedReadId = book.readingSectionId;
        this.viewedSectionId = sections.some(s => s.id === savedReadId)
            ? savedReadId
            : (sections[0]?.id || '');

        this.showWorkspace(true);
        this.setActiveView(sections.length <= 1 ? 'read' : 'contents');
        this.loadListeningPart();
        this.renderWorkspace();
        this.renderLibrary();
        this.renderAuditionBench();
        this.updateStatus(`Opened ${book.title}`);
        await this.narrateIfMarked();
    }

    async narrateIfMarked() {
        if (this.currentBook?.narrateWhenOpen !== true) return;
        if (!this.segments.some(segment => this.isSegmentPending(segment))) return;
        await this.generateAllRemaining();
    }

    shouldAutoRebuildLegacyTextPlan() {
        return this.currentBook?.format === 'txt'
            && this.currentBook.audioPlanVersion !== AUDIO_PLAN_VERSION
            && !this.segments.some(segment => this.isSegmentPlayable(segment))
            && this.sections.length > 1
            && this.sections.every(section => /^Part \d+$/.test(section.title));
    }

    // =========================================================================
    // WORKSPACE RENDERING: HEADER, TOC, READER, ADVANCED PARTS
    // =========================================================================

    renderWorkspace() {
        if (!this.currentBook) return;
        this.renderWorkspaceMeta();
        this.updateViewTabBadges();
        this.renderToc();
        this.renderConversionSummary();
        this.renderAdvancedParts();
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

    /**
     * Lightweight refresh after one audio part finishes or fails, preserving
     * reader scroll, open disclosures, and filters.
     * @param {AudioSegment} segment
     */
    renderWorkspaceAfterSegmentChange(segment) {
        if (!this.currentBook) return;
        this.renderWorkspaceMeta();
        this.renderToc();
        this.renderConversionSummary();
        this.renderAdvancedParts();
        this.renderSegmentStatus(segment);
        this.renderReaderFooter();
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
            const generated = this.formatDuration(this.currentBook.generatedDurationSec);
            const total = this.formatDuration(this.currentBook.estimatedDurationSec);
            const chapters = `${this.currentBook.sectionCount} chapter${this.currentBook.sectionCount === 1 ? '' : 's'}`;
            meta.textContent = `${author} · ${chapters} · Read ${readPercent}% · Audio ${generated} / ${total}`;
        }
    }

    renderToc() {
        const list = document.getElementById('tocList');
        const summary = document.getElementById('tocSummary');
        const filterRow = document.getElementById('tocFilterRow');
        if (!list) return;

        const readyCount = this.sections.filter(section => this.getSectionAudioProgress(section.id).percent === 100).length;
        if (summary) {
            summary.textContent = `${readyCount}/${this.sections.length} chapters ready`;
        }
        if (filterRow) {
            filterRow.hidden = this.sections.length <= 6 && !this.tocQuery;
        }
        if (this.sections.length === 0) {
            list.innerHTML = '<div class="toc-empty">No chapters loaded.</div>';
            return;
        }

        const playingSectionId = this.getListeningSectionId();
        const readSectionId = this.getReadingSectionId();
        const filtered = this.sections.filter(section => {
            if (!this.tocQuery) return true;
            return this.getChapterLabel(section).toLowerCase().includes(this.tocQuery);
        });
        if (filtered.length === 0) {
            list.innerHTML = '<div class="toc-empty">No matching chapters.</div>';
            return;
        }

        list.innerHTML = filtered.map(section => {
            const label = this.getChapterLabel(section);
            const progress = this.getSectionAudioProgress(section.id);
            const isViewed = section.id === this.viewedSectionId;
            const isPlayingSection = section.id === playingSectionId && this.isAudioLoadedInSection(section.id);
            const isReadBookmark = section.id === readSectionId && !isPlayingSection;
            const queuedOrActive = this.isSectionGeneratingOrQueued(section.id);

            const rowClasses = [
                'toc-row',
                isViewed ? 'is-viewed' : '',
                isPlayingSection ? 'is-playing' : ''
            ].filter(Boolean).join(' ');

            const badge = isPlayingSection
                ? '<span class="toc-badge toc-badge-playing">Playing</span>'
                : isReadBookmark
                    ? '<span class="toc-badge toc-badge-read">Read</span>'
                    : '';

            const durationClass = progress.percent === 100 ? 'toc-row-duration is-ready' : 'toc-row-duration';
            const durationText = progress.percent === 100
                ? this.formatDuration(progress.totalSec)
                : `${this.formatDuration(progress.generatedSec)} / ${this.formatDuration(progress.totalSec)}`;

            let actionsHtml = '';
            if (queuedOrActive) {
                const statusLabel = this.isSectionActivelyGenerating(section.id) ? 'Generating...' : 'Queued';
                actionsHtml = progress.hasPlayable
                    ? `<button class="panel-action-btn" type="button" data-toc-action="play" data-section-id="${escapeHtml(section.id)}">Play</button><span class="toc-row-duration">${statusLabel}</span>`
                    : `<span class="toc-row-duration">${statusLabel}</span>`;
            } else if (progress.percent === 100) {
                actionsHtml = `<button class="panel-action-btn" type="button" data-toc-action="play" data-section-id="${escapeHtml(section.id)}">Play</button>`;
            } else if (progress.hasPlayable) {
                actionsHtml = `<button class="panel-action-btn" type="button" data-toc-action="play" data-section-id="${escapeHtml(section.id)}">Play</button>`
                    + `<button class="panel-action-btn" type="button" data-toc-action="generate" data-section-id="${escapeHtml(section.id)}">Finish</button>`;
            } else {
                actionsHtml = `<button class="panel-action-btn" type="button" data-toc-action="generate" data-section-id="${escapeHtml(section.id)}">Generate</button>`;
            }

            return `
                <div class="${rowClasses}" data-section-id="${escapeHtml(section.id)}">
                    <button class="toc-row-open" type="button" data-toc-action="read" data-section-id="${escapeHtml(section.id)}" title="${escapeHtml(label)}">
                        ${badge}
                        <span class="toc-row-title">${escapeHtml(label)}</span>
                    </button>
                    <div class="toc-row-controls">
                        <span class="${durationClass}">${escapeHtml(durationText)}</span>
                        ${actionsHtml}
                    </div>
                    <span class="toc-row-progress" aria-hidden="true"><span style="width: ${progress.percent}%"></span></span>
                </div>
            `;
        }).join('');
    }

    /** @param {Event} event */
    handleTocClick(event) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        const button = target?.closest('[data-toc-action][data-section-id]');
        if (!button) return;
        const action = button.getAttribute('data-toc-action');
        const sectionId = button.getAttribute('data-section-id') || '';
        if (!sectionId) return;
        if (action === 'read') {
            this.openSectionInReader(sectionId, { markRead: true, switchView: true, scrollToTop: true });
        } else if (action === 'play') {
            this.playSection(sectionId);
        } else if (action === 'generate') {
            void this.generateSection(sectionId);
        }
    }

    renderConversionSummary() {
        const costEl = document.getElementById('conversionCostText');
        if (!costEl) return;
        const done = this.segments.filter(segment => this.isSegmentPlayable(segment));
        costEl.textContent = `${this.formatCurrency(BooksTts.estimateConversionCost(done, this.settings))} est`;
    }

    renderAdvancedParts() {
        const list = document.getElementById('advancedPartsList');
        const summary = document.getElementById('advancedPartsSummary');
        const doneCount = this.segments.filter(segment => this.isSegmentPlayable(segment)).length;
        if (summary) summary.textContent = `${doneCount}/${this.segments.length} parts ready`;
        if (!list) return;
        const activeId = this.getListeningSegment()?.id || '';
        list.innerHTML = this.sections.map(section => {
            const sectionSegments = this.segments.filter(segment => segment.sectionId === section.id);
            const dots = sectionSegments.map(segment => {
                const classes = [
                    'chunk-dot',
                    this.isSegmentPlayable(segment) ? 'done' : segment.status === 'generating' ? 'generating' : segment.status === 'error' ? 'error' : 'pending',
                    segment.id === activeId ? 'current' : ''
                ].filter(Boolean).join(' ');
                const errorSuffix = segment.status === 'error' && segment.error ? ` — ${segment.error}` : '';
                const title = `Part ${segment.sectionSegmentIndex + 1}: ${segment.status}${errorSuffix}`;
                return `<button class="${classes}" type="button" data-segment-id="${escapeHtml(segment.id)}" title="${escapeHtml(title)}">${segment.sectionSegmentIndex + 1}</button>`;
            }).join('');
            return `
                <div class="advanced-chapter-group">
                    <div class="advanced-chapter-label">${escapeHtml(this.getChapterLabel(section))}</div>
                    <div class="chunk-dot-row">${dots}</div>
                </div>
            `;
        }).join('');
    }

    /** @param {Event} event */
    handleAdvancedPartClick(event) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        const segmentId = target?.closest('[data-segment-id]')?.getAttribute('data-segment-id');
        if (!segmentId) return;
        const segment = this.getSegmentById(segmentId);
        if (!segment) return;
        if (this.isSegmentPlayable(segment)) {
            this.playSegment(segment.id, true);
        } else {
            const detail = segment.status === 'error' && segment.error
                ? `Audio part failed: ${segment.error}`
                : 'Audio part is not generated yet. Press Generate on its chapter or Generate 1 part.';
            this.setPlayerNotice(detail, segment.status === 'error' ? 'error' : 'info');
            this.updateStatus(detail);
        }
    }

    // =========================================================================
    // ONE-CHAPTER-AT-A-TIME READER & WHOLE-BOOK SEARCH
    // =========================================================================

    /**
     * @param {string} sectionId
     * @param {{ markRead?: boolean, switchView?: boolean, scrollToTop?: boolean }} [options]
     */
    openSectionInReader(sectionId, options = {}) {
        const section = this.sections.find(item => item.id === sectionId);
        if (!section) return;
        this.viewedSectionId = section.id;
        if (options.markRead) {
            const firstSeg = this.segments.find(segment => segment.sectionId === section.id);
            if (firstSeg) this.markReadingProgress(firstSeg);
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
    stepViewedChapter(delta) {
        if (this.sections.length === 0) return;
        const currentIndex = Math.max(0, this.sections.findIndex(s => s.id === this.viewedSectionId));
        const nextIndex = Math.max(0, Math.min(this.sections.length - 1, currentIndex + delta));
        if (nextIndex === currentIndex) return;
        this.openSectionInReader(this.sections[nextIndex].id, { markRead: true, switchView: false, scrollToTop: true });
    }

    renderReader() {
        const reader = document.getElementById('readerView');
        if (!reader) return;
        this.activeReadAlongSegmentId = null;
        const section = this.getViewedSection();
        if (!section) {
            reader.innerHTML = '';
            this.renderReaderToolbar();
            this.renderReaderFooter();
            return;
        }

        const query = this.readerQuery;
        const heading = `<h3 class="reader-chapter-heading">${escapeHtml(this.getChapterLabel(section))}</h3>`;
        const listeningId = this.getListeningSegment()?.id || '';
        let bodyHtml = '';
        if (section.html) {
            // Render sanitized HTML once — never duplicate plain text underneath.
            bodyHtml = `<div class="epub-section-html" data-section-id="${escapeHtml(section.id)}">${this.highlightSanitizedHtml(section.html, query)}</div>`;
        } else {
            const sectionSegments = this.segments.filter(segment => segment.sectionId === section.id);
            bodyHtml = sectionSegments.map(segment => {
                const statusClass = this.isSegmentPlayable(segment) ? ' generated' : segment.status === 'generating' ? ' generating' : '';
                const currentClass = segment.id === listeningId ? ' current' : '';
                return `<span class="reader-segment${statusClass}${currentClass}" data-segment-id="${escapeHtml(segment.id)}">${this.highlightText(segment.text, query)}</span>`;
            }).join('');
        }
        reader.innerHTML = `<section class="reader-section" id="reader-${escapeHtml(section.id)}">${heading}${bodyHtml}</section>`;
        this.syncReadAlongHighlight();
        this.renderReaderToolbar();
        this.renderReaderFooter();
    }

    renderReaderToolbar() {
        const index = Math.max(0, this.sections.findIndex(s => s.id === this.viewedSectionId));
        const total = this.sections.length;
        const posEl = document.getElementById('readerChapterPos');
        if (posEl) posEl.textContent = total ? `Chapter ${index + 1} of ${total}` : 'No chapters';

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
        const section = this.getViewedSection();
        if (!audioBtn || !section) return;
        const progress = this.getSectionAudioProgress(section.id);
        audioBtn.textContent = progress.hasPlayable ? 'Play chapter' : 'Generate & play chapter';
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
        /** @type {{ section: BookSection, count: number }[]} */
        const matches = [];
        let totalMatches = 0;
        for (const section of this.sections) {
            const found = section.text.match(regex);
            if (found && found.length > 0) {
                matches.push({ section, count: found.length });
                totalMatches += found.length;
            }
        }
        resultsEl.hidden = false;
        if (matches.length === 0) {
            resultsEl.innerHTML = `<span class="reader-search-summary">No matches for "${escapeHtml(query)}".</span>`;
            return;
        }
        const summary = `<span class="reader-search-summary">${totalMatches} match${totalMatches === 1 ? '' : 'es'} in ${matches.length} chapter${matches.length === 1 ? '' : 's'}:</span>`;
        const chips = matches.map(({ section, count }) => {
            const selected = section.id === this.viewedSectionId ? ' selected' : '';
            const label = `${this.getChapterLabel(section)} (${count})`;
            return `<button class="vf-btn${selected}" type="button" data-search-section-id="${escapeHtml(section.id)}">${escapeHtml(label)}</button>`;
        }).join('');
        resultsEl.innerHTML = `${summary}${chips}`;
    }

    /** @param {Event} event */
    handleReaderClick(event) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        const segEl = target?.closest('[data-segment-id]');
        if (segEl) {
            const segment = this.getSegmentById(segEl.getAttribute('data-segment-id') || '');
            if (segment) {
                this.markReadingProgress(segment);
                this.renderWorkspaceMeta();
                this.renderToc();
                this.renderLibrary();
            }
            return;
        }
        const htmlSection = target?.closest('.epub-section-html[data-section-id]');
        if (htmlSection) {
            const sectionId = htmlSection.getAttribute('data-section-id') || '';
            const firstSeg = this.segments.find(segment => segment.sectionId === sectionId);
            if (firstSeg) {
                this.markReadingProgress(firstSeg);
                this.renderWorkspaceMeta();
                this.renderToc();
                this.renderLibrary();
            }
        }
    }

    goToLatestRead() {
        const sectionId = this.getReadingSectionId();
        if (!sectionId) return;
        this.openSectionInReader(sectionId, { markRead: false, switchView: true, scrollToTop: false });
        const node = document.getElementById(`reader-${sectionId}`);
        if (node) node.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    goToPlayingSection() {
        const segment = this.getListeningSegment();
        if (!segment) return;
        this.openSectionInReader(segment.sectionId, { markRead: false, switchView: true, scrollToTop: false });
        const segNode = document.querySelector(`.reader-segment[data-segment-id="${CSS.escape(segment.id)}"]`);
        const target = segNode || document.getElementById(`reader-${segment.sectionId}`);
        if (target) target.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    /** @param {AudioSegment} segment */
    renderSegmentStatus(segment) {
        const node = document.querySelector(`.reader-segment[data-segment-id="${CSS.escape(segment.id)}"]`);
        if (!node) return;
        node.classList.toggle('generated', this.isSegmentPlayable(segment));
        node.classList.toggle('generating', segment.status === 'generating');
    }

    syncReadAlongHighlight() {
        document.querySelectorAll('.reader-segment.current').forEach(node => node.classList.remove('current'));
        const segment = this.getListeningSegment();
        if (!segment) return;
        const node = document.querySelector(`.reader-segment[data-segment-id="${CSS.escape(segment.id)}"]`);
        if (!node) return;
        node.classList.add('current');
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        const ratio = audio && audio.dataset.segmentId === segment.id && Number.isFinite(audio.duration) && audio.duration > 0
            ? (audio.currentTime || 0) / audio.duration
            : 0;
        this.updateReadAlongProgress(segment, ratio);
    }

    /** @param {AudioSegment} segment @param {number} ratio */
    updateReadAlongProgress(segment, ratio) {
        if (this.activeReadAlongSegmentId && this.activeReadAlongSegmentId !== segment.id) {
            const previous = document.querySelector(`.reader-segment[data-segment-id="${CSS.escape(this.activeReadAlongSegmentId)}"]`);
            if (previous instanceof HTMLElement) previous.style.setProperty('--read-progress', '0%');
        }
        const node = document.querySelector(`.reader-segment[data-segment-id="${CSS.escape(segment.id)}"]`);
        if (node instanceof HTMLElement) {
            node.style.setProperty('--read-progress', `${Math.max(0, Math.min(100, ratio * 100))}%`);
            this.activeReadAlongSegmentId = segment.id;
        }
    }

    // =========================================================================
    // AUDIO GENERATION QUEUE
    // =========================================================================

    /** @param {string} sectionId */
    async generateSection(sectionId) {
        const pending = this.segments.filter(segment => segment.sectionId === sectionId && this.isSegmentPending(segment));
        await this.generateSegments(pending, false);
    }

    async generateCurrentChunk() {
        const viewed = this.viewedSectionId;
        const inViewed = this.segments.find(item => item.sectionId === viewed && this.isSegmentPending(item));
        const segment = inViewed || this.segments.find(item => this.isSegmentPending(item));
        if (!segment) {
            this.updateStatus('No pending audio parts to generate');
            return;
        }
        await this.generateSegments([segment], false);
    }

    async generateAllRemaining() {
        await this.generateSegments(this.segments.filter(segment => this.isSegmentPending(segment)), false);
    }

    /** @param {number} seconds @param {boolean} automatic */
    async generateNextDuration(seconds, automatic) {
        const selected = this.selectPendingSegmentsForDuration(seconds, {
            fromIndex: Math.max(0, this.getListeningSegmentIndex()),
            excludeIds: this.getGenerationClaimedSegmentIds()
        });
        await this.generateSegments(selected, automatic);
    }

    /** @returns {Set<string>} */
    getGenerationClaimedSegmentIds() {
        const claimed = new Set(this.generationQueue);
        if (this.generatingSegmentId) claimed.add(this.generatingSegmentId);
        return claimed;
    }

    /**
     * @param {number} seconds
     * @param {{ fromIndex?: number, excludeIds?: Set<string> }} [options]
     * @returns {AudioSegment[]}
     */
    selectPendingSegmentsForDuration(seconds, options = {}) {
        const fromIndex = Math.max(0, options.fromIndex || 0);
        const excludeIds = options.excludeIds || new Set();
        let total = 0;
        /** @type {AudioSegment[]} */
        const selected = [];
        for (let i = fromIndex; i < this.segments.length; i++) {
            const segment = this.segments[i];
            if (!this.isSegmentPending(segment) || excludeIds.has(segment.id)) continue;
            selected.push(segment);
            total += segment.estimatedDurationSec;
            if (total >= seconds) break;
        }
        return selected;
    }

    /** @param {AudioSegment[]} selected @param {boolean} automatic */
    async generateSegments(selected, automatic) {
        const terms = this.getAudioUnitTerms();
        const activeProvider = BooksTts.requireProvider(this.settings.provider);
        if (!this.hasTtsCredentials(activeProvider.id)) {
            if (!automatic) {
                const keyProvider = BooksTts.apiKeyProviderFor(activeProvider.id) || 'gemini';
                this.showApiKeyOverlay(keyProvider, () => { void this.generateSegments(selected, false); });
                this.updateStatus(`${activeProvider.label} API key required to generate audio`);
            }
            return;
        }
        if (!this.storage || !this.currentBook) return;

        const queuedSet = new Set(this.generationQueue);
        const toAdd = selected.filter(segment =>
            this.isSegmentPending(segment)
            && !queuedSet.has(segment.id)
            && segment.id !== this.generatingSegmentId
        );
        if (toAdd.length === 0) {
            if (!automatic) {
                const pendingExists = selected.some(segment => this.isSegmentPending(segment));
                this.updateStatus(pendingExists ? 'Already queued or generating' : `No pending ${terms.plural} to generate`);
            }
            return;
        }

        const wasGenerating = this.isGenerating;
        if (!wasGenerating && this.generationQueue.length === 0) {
            this.generationDone = 0;
            this.generationTotal = 0;
            this.generationFailed = 0;
            this.generationConsecutiveErrors = 0;
            this.generationLastError = '';
            this.generationStoppedReason = '';
        }
        this.generationBarDismissed = false;
        for (const segment of toAdd) this.generationQueue.push(segment.id);
        this.generationTotal += toAdd.length;
        if (!automatic) {
            const count = `${toAdd.length} ${toAdd.length === 1 ? terms.singular : terms.plural}`;
            this.updateStatus(wasGenerating ? `Queued ${count}` : `Generating ${count}...`);
        }
        this.ensureGenerationWorker();
        this.renderToc();
        this.renderGenerationProgress();
    }

    ensureGenerationWorker() {
        if (this.isGenerating) return;
        this.generationRun = this.runGenerationWorker().catch(error => {
            const message = error instanceof Error ? error.message : String(error);
            this.isGenerating = false;
            this.generationAbort = null;
            this.generatingSegmentId = null;
            this.generationStoppedReason = message;
            this.generationLastError = message;
            this.log('error', `Audio generation worker failed: ${message}`);
            this.updateStatus(`Audio generation failed: ${message}`);
            this.renderToc();
            this.renderGenerationProgress();
        });
    }

    async runGenerationWorker() {
        if (this.isGenerating || !this.storage || !this.currentBook || this.generationQueue.length === 0) return;
        const bookId = this.currentBook.id;
        const terms = this.getAudioUnitTerms();
        this.isGenerating = true;
        this.generationCancelled = false;
        this.generationAbort = new AbortController();
        let stoppedEarly = false;
        try {
            while (this.generationQueue.length > 0) {
                if (this.generationCancelled || this.currentBook?.id !== bookId) break;
                const segmentId = this.generationQueue.shift();
                const segment = this.getSegmentById(segmentId || '');
                if (!segment) {
                    this.generationTotal = Math.max(this.generationDone, this.generationTotal - 1);
                    this.renderGenerationProgress();
                    continue;
                }
                if (this.isSegmentPlayable(segment)) {
                    await this.repairPlayableSegmentMetadata(segment);
                    this.generationDone++;
                    this.renderGenerationProgress();
                    continue;
                }
                this.generatingSegmentId = segment.id;
                try {
                    segment.status = 'generating';
                    segment.error = '';
                    await this.storage.putSegmentMeta(segment);
                    this.replaceSegment(segment);
                    this.renderSegmentStatus(segment);
                    this.renderToc();
                    this.renderGenerationProgress();
                    const synth = await BooksTts.synthesizeToMp3(segment.text, this.settings, {
                        apiKey: this.getTtsApiKey(this.settings.provider),
                        signal: this.generationAbort.signal,
                        extraVoicesByProvider: this.extraVoicesByProvider
                    });
                    const blob = synth.blob;
                    if (!blob || blob.size === 0) throw new Error('Provider returned empty audio data');
                    segment.blob = blob;
                    segment.audioSize = blob.size;
                    segment.status = 'done';
                    segment.error = '';
                    segment.generatedAt = new Date().toISOString();
                    segment.audioSettings = { ...this.settings };
                    segment.durationSec = segment.estimatedDurationSec;
                    await this.storage.saveSegmentAudio(segment, blob);
                    this.replaceSegment(segment);
                    await this.recalculateBookGeneration();
                    this.generationDone++;
                    this.generationConsecutiveErrors = 0;
                    this.renderGenerationProgress();
                    this.renderWorkspaceAfterSegmentChange(segment);

                    const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
                    const loadedSegmentId = audio?.dataset.segmentId || '';
                    if (this.playWhenSegmentReadyId === segment.id) {
                        this.playWhenSegmentReadyId = null;
                        this.setPlayerNotice('');
                        this.playSegment(segment.id, true);
                    } else if (!loadedSegmentId && (segment.id === this.currentBook.listeningSegmentId || !this.listeningPart())) {
                        this.loadSegmentIntoPlayer(segment, false);
                    }
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    const cancelled = this.generationCancelled || Boolean(this.generationAbort?.signal.aborted);
                    if (cancelled) {
                        if (this.currentBook?.id === bookId) {
                            segment.status = 'pending';
                            segment.error = '';
                            if (!this.storageWiped) {
                                await this.trackStorageWrite(this.storage.putSegmentMeta(segment), 'audio generation reset');
                            }
                            this.replaceSegment(segment);
                            this.renderSegmentStatus(segment);
                        }
                        break;
                    }
                    if (BooksStorage.isConnectionClosingError(error) || BooksStorage.isQuotaError(error)) {
                        stoppedEarly = true;
                        this.generationStoppedReason = message;
                        this.generationQueue = [];
                        this.handleStorageWriteError(error, 'audio generation');
                        this.updateStatus(`Stopped audio generation: ${message}`);
                        this.renderGenerationProgress();
                        break;
                    }
                    segment.status = 'error';
                    segment.error = message;
                    if (!this.storageWiped) {
                        await this.trackStorageWrite(this.storage.putSegmentMeta(segment), 'audio generation status');
                    }
                    this.replaceSegment(segment);
                    this.renderSegmentStatus(segment);
                    this.renderToc();
                    this.renderAdvancedParts();
                    this.generationDone++;
                    this.generationFailed++;
                    this.generationConsecutiveErrors++;
                    this.generationLastError = message;
                    this.log('error', `Could not generate ${terms.singular}: ${message}`);
                    if (this.playWhenSegmentReadyId === segment.id) {
                        this.playWhenSegmentReadyId = null;
                        this.setPlayerNotice(`Could not generate audio: ${message}`, 'error');
                    }
                    if (this.isFatalSpeechError(message)) {
                        stoppedEarly = true;
                        this.generationStoppedReason = message;
                        this.generationQueue = [];
                        this.updateStatus(`Stopped after ${terms.singular} failure: ${message}`);
                        this.renderGenerationProgress();
                        break;
                    }
                    if (this.isNetworkSpeechError(message)) {
                        stoppedEarly = true;
                        this.generationStoppedReason = `Network error: ${message}. Remaining parts were kept pending for retry.`;
                        this.generationQueue = [];
                        this.updateStatus(`Paused generation after network error: ${message}`);
                        this.renderGenerationProgress();
                        break;
                    }
                    if (this.generationConsecutiveErrors >= 3 && this.generationQueue.length > 0) {
                        stoppedEarly = true;
                        this.generationStoppedReason = `Stopped after ${this.generationConsecutiveErrors} consecutive failures: ${message}`;
                        this.generationQueue = [];
                        this.updateStatus(`Stopped after repeated failures: ${message}`);
                        this.renderGenerationProgress();
                        break;
                    }
                    this.renderGenerationProgress();
                } finally {
                    this.generatingSegmentId = null;
                }
            }
            if (!this.generationCancelled && !stoppedEarly) {
                const failed = this.generationFailed;
                if (failed === 0) {
                    this.updateStatus('Audio generation complete');
                } else if (failed >= this.generationDone) {
                    this.updateStatus(`Audio generation failed: ${this.generationLastError}`);
                } else {
                    this.updateStatus(`Audio generation finished with ${failed} failed ${failed === 1 ? terms.singular : terms.plural}: ${this.generationLastError}`);
                }
            }
        } finally {
            this.isGenerating = false;
            this.generationAbort = null;
            this.generatingSegmentId = null;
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
        this.playWhenSegmentReadyId = null;
        if (this.isGenerating) {
            this.generationCancelled = true;
            if (this.generationAbort) this.generationAbort.abort();
        }
        this.generationDone = 0;
        this.generationTotal = 0;
        this.generationFailed = 0;
        this.generationConsecutiveErrors = 0;
        this.generationLastError = '';
        this.generationStoppedReason = '';
        this.generationBarDismissed = false;
    }

    cancelGeneration() {
        if (!this.isGenerating && this.generationQueue.length === 0) return;
        this.stopGeneration();
        this.setPlayerNotice('');
        this.updateStatus('Cancelled generation and cleared the queue');
        this.renderToc();
        this.renderGenerationProgress();
    }

    dismissGenerationBar() {
        if (this.isGenerating || this.generationQueue.length > 0) return;
        this.generationBarDismissed = true;
        this.generationDone = 0;
        this.generationTotal = 0;
        this.generationFailed = 0;
        this.generationLastError = '';
        this.generationStoppedReason = '';
        this.renderGenerationProgress();
    }

    renderGenerationProgress() {
        const bar = document.getElementById('generationLiveBar');
        const status = document.getElementById('generationStatus');
        const fill = document.getElementById('generationProgressFill');
        const detail = document.getElementById('generationDetail');
        const errorBox = document.getElementById('generationErrorBox');
        const cancelBtn = document.getElementById('cancelGenerationBtn');
        const dismissBtn = document.getElementById('dismissGenerationBtn');

        const active = this.isGenerating || this.generationQueue.length > 0;
        const hasStatus = active || this.generationTotal > 0 || Boolean(this.generationStoppedReason);
        if (bar) bar.hidden = !hasStatus || this.generationBarDismissed;
        if (!hasStatus) return;

        const terms = this.getAudioUnitTerms();
        const queued = this.generationQueue.length;
        const done = this.generationDone;
        const total = this.generationTotal;
        const percent = total ? Math.round(done / total * 100) : 0;

        /** @type {'ok' | 'partial' | 'error'} */
        let state = 'ok';
        let message = 'Idle';
        if (active) {
            const failSuffix = this.generationFailed ? `, ${this.generationFailed} failed` : '';
            message = `Generating ${terms.plural}: ${done}/${total} done${failSuffix}${queued ? `, ${queued} queued` : ''}`;
            state = this.generationFailed > 0 ? 'partial' : 'ok';
        } else {
            const succeeded = Math.max(0, done - this.generationFailed);
            if (this.generationStoppedReason) {
                message = 'Generation stopped';
                state = 'error';
            } else if (this.generationFailed > 0 && succeeded === 0) {
                message = 'Generation failed';
                state = 'error';
            } else if (this.generationFailed > 0) {
                message = `Finished with ${this.generationFailed} failed`;
                state = 'partial';
            } else {
                message = 'Generation complete';
                state = 'ok';
            }
        }

        if (bar) {
            bar.classList.toggle('has-error', state === 'error');
            bar.classList.toggle('has-partial-error', state === 'partial');
        }
        if (status) status.textContent = message;
        if (fill) {
            fill.style.width = `${percent}%`;
            fill.classList.toggle('has-error', state === 'error');
            fill.classList.toggle('has-partial-error', state === 'partial');
        }
        if (detail) {
            const generated = this.segments.filter(segment => this.isSegmentPlayable(segment)).length;
            const remainingInJob = Math.max(0, total - done);
            const failedPart = this.generationFailed ? ` · ${this.generationFailed} failed` : '';
            detail.textContent = total
                ? `${done}/${total} (${percent}%)${failedPart} · ${remainingInJob} remaining · ${generated}/${this.segments.length} total ready`
                : `${generated}/${this.segments.length} total ready`;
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
        const lower = raw.toLowerCase();
        if (lower.includes('2000 token') || lower.includes('maximum input') || lower.includes('4096')) {
            return `${raw} — Try Contents -> Advanced audio parts -> Rebuild audio plan.`;
        }
        if (this.isAuthSpeechError(raw)) {
            const label = BooksTts.requireProvider(this.settings.provider).label;
            return `${raw} — Update your ${label} API key.`;
        }
        return raw;
    }

    async recalculateBookGeneration() {
        if (!this.storage || !this.currentBook) return;
        const done = this.segments.filter(segment => this.isSegmentPlayable(segment));
        this.currentBook.generatedSegmentCount = done.length;
        this.currentBook.generatedDurationSec = done.reduce((sum, segment) => sum + (segment.durationSec || segment.estimatedDurationSec), 0);
        this.currentBook.updatedAt = new Date().toISOString();
        if (this.storageWiped) return;
        await this.trackStorageWrite(this.storage.putBook(this.currentBook), 'book generation totals');
    }

    // =========================================================================
    // AUDIO PLAYBACK & SHARED MEDIA PLAYER
    // =========================================================================

    /** @returns {AudioSegment | null} */
    listeningPart() {
        const savedId = this.currentBook?.listeningSegmentId || '';
        if (savedId) {
            const saved = this.getSegmentById(savedId);
            return saved && this.isSegmentPlayable(saved) ? saved : null;
        }
        return this.segments.find(item => this.isSegmentPlayable(item)) || null;
    }

    loadListeningPart() {
        const segment = this.listeningPart();
        if (segment) this.loadSegmentIntoPlayer(segment, false);
        else this.showListenPlayer(false);
    }

    /** @param {string} sectionId */
    playSection(sectionId) {
        const saved = this.getSegmentById(this.currentBook?.listeningSegmentId || '');
        const target = (saved && saved.sectionId === sectionId && this.isSegmentPlayable(saved))
            ? saved
            : this.segments.find(segment => segment.sectionId === sectionId && this.isSegmentPlayable(segment));
        if (!target) {
            this.setPlayerNotice('That chapter has no generated audio yet.', 'warn');
            return;
        }
        this.setPlayerNotice('');
        this.playSegment(target.id, true);
    }

    async playOrGenerateViewedSection() {
        const section = this.getViewedSection();
        if (!section) return;
        const playable = this.segments.find(segment => segment.sectionId === section.id && this.isSegmentPlayable(segment));
        if (playable) {
            this.playSection(section.id);
            return;
        }
        if (!this.hasTtsCredentials(this.settings.provider)) {
            const provider = BooksTts.requireProvider(this.settings.provider);
            const keyProvider = BooksTts.apiKeyProviderFor(provider.id) || 'gemini';
            this.setPlayerNotice(`Add your ${provider.label} API key to generate and play audio.`, 'warn');
            this.showApiKeyOverlay(keyProvider, () => { void this.playOrGenerateViewedSection(); });
            return;
        }
        const pending = this.segments.filter(segment => segment.sectionId === section.id && this.isSegmentPending(segment));
        if (pending.length === 0) return;
        this.playWhenSegmentReadyId = pending[0].id;
        this.setPlayerNotice(`Generating audio for ${this.getChapterLabel(section)} — playback will start when the first part is ready.`, 'info');
        await this.generateSegments(pending, false);
    }

    async playFromProgress() {
        const segment = this.listeningPart() || this.segments.find(item => this.isSegmentPlayable(item));
        if (segment) {
            this.setPlayerNotice('');
            this.recordHistory('play-from-progress', 'Play from saved listening position');
            this.playSegment(segment.id, true);
            return;
        }
        if (!this.currentBook || this.segments.length === 0) {
            this.setPlayerNotice('No readable text in this book.', 'error');
            this.updateStatus('No readable text in this book');
            return;
        }
        if (!this.hasTtsCredentials(this.settings.provider)) {
            const provider = BooksTts.requireProvider(this.settings.provider);
            const keyProvider = BooksTts.apiKeyProviderFor(provider.id) || 'gemini';
            this.setPlayerNotice(`Add your ${provider.label} API key to generate and play audio.`, 'warn');
            this.updateStatus(`${provider.label} API key required to generate and play audio`);
            this.showApiKeyOverlay(keyProvider, () => { void this.playFromProgress(); });
            return;
        }
        const preferredSectionId = this.getListeningSectionId() || this.viewedSectionId || this.sections[0]?.id || '';
        let targetSegments = this.segments.filter(item => item.sectionId === preferredSectionId && this.isSegmentPending(item));
        if (targetSegments.length === 0) {
            const firstPending = this.segments.find(item => this.isSegmentPending(item));
            if (firstPending) {
                targetSegments = this.segments.filter(item => item.sectionId === firstPending.sectionId && this.isSegmentPending(item));
            }
        }
        if (targetSegments.length === 0) {
            this.setPlayerNotice('No pending audio parts found.', 'warn');
            return;
        }
        const firstTarget = targetSegments[0];
        this.playWhenSegmentReadyId = firstTarget.id;
        const section = this.sections.find(item => item.id === firstTarget.sectionId);
        const chapterLabel = section ? this.getChapterLabel(section) : this.getSectionTitle(firstTarget.sectionId);
        this.setPlayerNotice(`Generating audio for ${chapterLabel} — playback will start when the first part is ready.`, 'info');
        await this.generateSegments(targetSegments, false);
    }

    /** @param {AudioSegment} segment @param {number} direction @returns {AudioSegment | null} */
    adjacentPlayablePart(segment, direction) {
        const candidates = this.segments.filter(item => this.isSegmentPlayable(item)
            && (direction > 0 ? item.segmentIndex > segment.segmentIndex : item.segmentIndex < segment.segmentIndex));
        candidates.sort((a, b) => direction * (a.segmentIndex - b.segmentIndex));
        return candidates[0] || null;
    }

    updatePlayerItems() {
        if (!this.mediaPlayer) return;
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        const current = this.getSegmentById(audio?.dataset.segmentId || '');
        const previous = current ? this.adjacentPlayablePart(current, -1) : null;
        const next = current ? this.adjacentPlayablePart(current, 1) : null;
        this.mediaPlayer.setItems({
            label: 'Part',
            previous: previous ? () => this.playAdjacentPart(previous, -1) : null,
            next: next ? () => this.playAdjacentPart(next, 1) : null
        });
    }

    /** @param {AudioSegment} segment @param {number} direction */
    playAdjacentPart(segment, direction) {
        this.recordHistory(direction > 0 ? 'next-segment' : 'previous-segment', `${direction > 0 ? 'Next' : 'Previous'} MP3 segment`);
        this.playSegment(segment.id, true);
    }

    /** @param {boolean} show */
    showListenPlayer(show) {
        const listenPlayer = document.getElementById('listenPlayer');
        const playBtn = document.getElementById('playFromProgressBtn');
        if (listenPlayer) listenPlayer.hidden = !show;
        if (playBtn) {
            playBtn.hidden = show;
            if (!show) {
                const hasAnyAudio = this.segments.some(segment => this.isSegmentPlayable(segment));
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

    /** @param {boolean} autoplay */
    playNextGenerated(autoplay) {
        const currentIndex = this.getListeningSegmentIndex();
        const next = this.segments.find(segment => segment.segmentIndex > currentIndex && this.isSegmentPlayable(segment));
        if (next) {
            this.playSegment(next.id, autoplay);
            return true;
        }
        const immediateNext = this.segments.find(segment => segment.segmentIndex === currentIndex + 1);
        if (autoplay && immediateNext && (immediateNext.id === this.generatingSegmentId || this.generationQueue.includes(immediateNext.id))) {
            this.playWhenSegmentReadyId = immediateNext.id;
            this.setPlayerNotice('Waiting for the next audio part to finish generating...', 'info');
            this.updateStatus('Waiting for the next audio part to finish generating...');
            return false;
        }
        this.updateStatus('End of generated audio');
        return false;
    }

    /** @param {string} segmentId @param {boolean} autoplay */
    playSegment(segmentId, autoplay) {
        const segment = this.getSegmentById(segmentId);
        if (!segment || !this.isSegmentPlayable(segment)) {
            this.setPlayerNotice('That audio part has not been generated yet.', 'warn');
            this.updateStatus('That segment has not been generated yet');
            return;
        }
        this.clearVoiceSampleAudio();
        this.stopAuditionAudio();
        this.renderVoiceSampleButtons();
        this.renderAuditionBench();
        this.repairPlayableSegmentMetadata(segment).catch(error => {
            const message = error instanceof Error ? error.message : String(error);
            this.log('warn', `Could not repair MP3 metadata: ${message}`);
        });
        if (this.currentBook) {
            if (this.currentBook.listeningSegmentId !== segment.id) {
                this.currentBook.listeningSegmentId = segment.id;
                this.currentBook.listeningOffsetSec = 0;
            }
            this.saveCurrentBookProgress(true);
        }
        this.loadSegmentIntoPlayer(segment, autoplay);
        this.renderToc();
        this.renderAdvancedParts();
        this.renderPlayerNow();
        this.syncReadAlongHighlight();
    }

    /** @param {AudioSegment} segment @param {boolean} autoplay */
    loadSegmentIntoPlayer(segment, autoplay) {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (!audio || !segment.blob) return;
        if (this.currentAudioUrl) URL.revokeObjectURL(this.currentAudioUrl);
        this.currentAudioUrl = this.takePreloadUrl(segment.id) || URL.createObjectURL(segment.blob);
        audio.src = this.currentAudioUrl;
        audio.dataset.segmentId = segment.id;
        this.lastAudioTimeForHistory = 0;
        this.showListenPlayer(true);
        if (this.mediaPlayer) this.mediaPlayer.title = this.playerTitle(segment);
        this.updatePlayerItems();
        this.renderPlayerNow();
        this.preloadNextGenerated();
        if (autoplay) {
            const playResult = audio.play();
            if (playResult && typeof playResult.then === 'function') {
                playResult.then(() => {
                    this.setPlayerNotice('');
                }).catch(error => {
                    const name = error instanceof Error ? error.name : '';
                    const detail = error instanceof Error ? error.message : String(error);
                    if (name === 'NotAllowedError') {
                        this.setPlayerNotice('Audio ready — tap Play above to start.', 'info');
                        this.updateStatus('Tap play to start audio');
                    } else if (name !== 'AbortError') {
                        this.setPlayerNotice(`Playback error: ${detail}`, 'error');
                        this.updateStatus(`Playback error: ${detail}`);
                        this.log('error', `Playback failed: ${detail}`);
                    }
                });
            }
        }
    }

    renderPlayerNow() {
        const el = document.getElementById('playerNow');
        if (!el) return;
        const segment = this.getListeningSegment();
        if (!segment) {
            el.textContent = 'No audio selected';
            return;
        }
        const sectionSegments = this.segments.filter(item => item.sectionId === segment.sectionId);
        const before = sectionSegments
            .filter(item => item.segmentIndex < segment.segmentIndex)
            .reduce((sum, item) => sum + (item.durationSec || item.estimatedDurationSec), 0);
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        const position = before + (audio?.dataset.segmentId === segment.id ? audio.currentTime || 0 : (segment.id === this.currentBook?.listeningSegmentId ? this.currentBook.listeningOffsetSec || 0 : 0));
        const total = sectionSegments.reduce((sum, item) => sum + (item.durationSec || item.estimatedDurationSec), 0);
        const ready = this.isSegmentPlayable(segment);
        const section = this.sections.find(item => item.id === segment.sectionId);
        const chapterLabel = section ? this.getChapterLabel(section) : this.getSectionTitle(segment.sectionId);
        const voiceNote = ready ? ` · Voice: ${BooksTts.settingsSummary(segment.audioSettings, this.extraVoicesByProvider)}` : ' · audio not generated';
        el.textContent = `${chapterLabel} · ${this.formatDuration(position)} / ${this.formatDuration(total)}${voiceNote}`;
    }

    handleAudioError() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (!audio || !audio.getAttribute('src')) return;
        const code = audio.error?.code;
        const reasons = {
            1: 'Audio loading was aborted',
            2: 'Network error while loading audio',
            3: 'Browser could not decode this audio file',
            4: 'Unsupported or corrupted audio file'
        };
        const message = (code && reasons[code]) || audio.error?.message || 'Audio playback failed';
        this.log('error', `Audio element error (code ${code || 'unknown'}): ${message}`);
    }

    restoreListeningOffset() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (!audio || !this.currentBook) return;
        if (audio.dataset.segmentId === this.currentBook.listeningSegmentId
            && this.currentBook.listeningOffsetSec > 0
            && this.currentBook.listeningOffsetSec < audio.duration - 1) {
            audio.currentTime = this.currentBook.listeningOffsetSec;
        }
    }

    async handleAudioMetadataLoaded() {
        this.restoreListeningOffset();
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (!audio || !this.storage || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
        const segment = this.getSegmentById(audio.dataset.segmentId || '');
        if (!segment) return;
        const actualDuration = Math.round(audio.duration * 1000) / 1000;
        if (Math.abs((segment.durationSec || 0) - actualDuration) < 0.01) return;
        segment.durationSec = actualDuration;
        if (!this.storageWiped) {
            try {
                await this.storage.putSegmentMeta(segment);
            } catch (error) {
                this.handleStorageWriteError(error, 'audio duration');
                return;
            }
        }
        if (this.currentBook?.id !== segment.bookId) return;
        this.replaceSegment(segment);
        await this.recalculateBookGeneration();
        this.renderWorkspaceMeta();
        this.renderToc();
        this.renderPlayerNow();
        this.renderLibrary();
    }

    handleAudioTimeUpdate() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (!audio || !this.currentBook || !this.storage) return;
        const segment = this.getSegmentById(audio.dataset.segmentId || '');
        if (!segment) return;
        this.currentBook.listeningSegmentId = segment.id;
        this.currentBook.listeningOffsetSec = audio.currentTime || 0;
        const ratio = audio.duration ? Math.min(1, audio.currentTime / audio.duration) : 0;
        this.updateReadAlongProgress(segment, ratio);
        this.renderPlayerNow();
        this.preloadNextGenerated();
        const now = Date.now();
        if (now - this.lastProgressSavedAt > 5000) {
            this.lastProgressSavedAt = now;
            if (this.saveCurrentBookProgress(false)) {
                this.renderLibrary();
            }
        }
        if (!audio.paused && now - this.lastListenHistoryAt > LISTEN_HISTORY_INTERVAL_MS) {
            const delta = Math.max(0, (audio.currentTime || 0) - this.lastAudioTimeForHistory);
            if (delta > 0) this.recordHistory('listen-progress', 'Listening progress sample', delta);
            this.lastAudioTimeForHistory = audio.currentTime || 0;
            this.lastListenHistoryAt = now;
        }
        if (this.autoGenerateAhead && !this.isGenerating && !this.storageWiped) this.ensureGeneratedAhead();
    }

    handleAudioPlay() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        this.clearVoiceSampleAudio();
        this.stopAuditionAudio();
        this.setPlayerNotice('');
        this.lastAudioTimeForHistory = audio?.currentTime || 0;
        this.lastListenHistoryAt = Date.now();
        this.recordHistory('play', 'Playback started');
    }

    handleAudioPause() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (audio) {
            const delta = Math.max(0, (audio.currentTime || 0) - this.lastAudioTimeForHistory);
            if (delta > 0) {
                this.recordHistory('pause', 'Playback paused', delta);
                this.lastAudioTimeForHistory = audio.currentTime || 0;
                this.lastListenHistoryAt = Date.now();
            } else {
                this.recordHistory('pause', 'Playback paused');
            }
            if (this.currentBook && audio.dataset.segmentId) {
                this.currentBook.listeningSegmentId = audio.dataset.segmentId;
                this.currentBook.listeningOffsetSec = audio.currentTime || 0;
            }
        } else {
            this.recordHistory('pause', 'Playback paused');
        }
        this.saveCurrentBookProgress(false);
    }

    handleAudioEnded() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (audio) {
            const delta = Math.max(0, (audio.currentTime || 0) - this.lastAudioTimeForHistory);
            this.recordHistory('segment-ended', 'MP3 segment ended', delta);
            this.lastAudioTimeForHistory = audio.currentTime || 0;
            this.lastListenHistoryAt = Date.now();
        } else {
            this.recordHistory('segment-ended', 'MP3 segment ended');
        }
        this.saveCurrentBookProgress(false);
        this.playNextGenerated(true);
    }

    flushPlaybackStateOnHide() {
        if (!this.currentBook || !this.storage || this.storageWiped) return;
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (audio && audio.dataset.segmentId) {
            this.currentBook.listeningSegmentId = audio.dataset.segmentId;
            this.currentBook.listeningOffsetSec = audio.currentTime || 0;
            if (!audio.paused) {
                const delta = Math.max(0, (audio.currentTime || 0) - this.lastAudioTimeForHistory);
                if (delta > 0) {
                    this.recordHistory('listen-progress', 'Listening progress sample', delta);
                    this.lastAudioTimeForHistory = audio.currentTime || 0;
                    this.lastListenHistoryAt = Date.now();
                }
            }
        }
        this.saveCurrentBookProgress(false);
    }

    /** @param {MediaPlayerSeekDetail} detail */
    recordPlayerSeek(detail) {
        if (detail.to === detail.from) return;
        const action = detail.cause === 'skip'
            ? `${detail.to < detail.from ? 'back' : 'forward'}-${Math.round(Math.abs(detail.to - detail.from))}`
            : SEEK_HISTORY_ACTIONS[detail.cause] || detail.cause;
        this.recordHistory(action, `${this.formatClock(detail.from)} -> ${this.formatClock(detail.to)}`);
    }

    /** @param {AudioSegment} segment */
    playerTitle(segment) {
        const section = this.sections.find(item => item.id === segment.sectionId);
        const chapter = section ? this.getChapterLabel(section) : this.getSectionTitle(segment.sectionId);
        return this.currentBook ? `${this.currentBook.title} · ${chapter}` : chapter;
    }

    ensureGeneratedAhead() {
        if (!this.autoGenerateAhead || !this.hasTtsCredentials(this.settings.provider)) return;
        const ahead = this.generatedAheadSeconds();
        if (ahead < AUTO_AHEAD_SECONDS) void this.generateNextDuration(AUTO_AHEAD_SECONDS - ahead, true);
    }

    generatedAheadSeconds() {
        const startIndex = Math.max(0, this.getListeningSegmentIndex());
        let total = 0;
        for (let i = startIndex; i < this.segments.length; i++) {
            const segment = this.segments[i];
            if (!this.isSegmentPlayable(segment)) break;
            total += segment.durationSec || segment.estimatedDurationSec;
        }
        return total;
    }

    preloadNextGenerated() {
        const currentIndex = this.getListeningSegmentIndex();
        const next = this.segments.find(segment => segment.segmentIndex > currentIndex && this.isSegmentPlayable(segment));
        if (!next || next.id === this.preloadSegmentId || !next.blob) return;
        if (this.preloadUrl) URL.revokeObjectURL(this.preloadUrl);
        this.preloadUrl = URL.createObjectURL(next.blob);
        this.preloadSegmentId = next.id;
        this.preloadAudio = new Audio(this.preloadUrl);
        this.preloadAudio.preload = 'auto';
    }

    /** @param {string} segmentId */
    takePreloadUrl(segmentId) {
        if (this.preloadSegmentId !== segmentId || !this.preloadUrl) return null;
        const url = this.preloadUrl;
        this.preloadUrl = null;
        this.preloadSegmentId = null;
        this.preloadAudio = null;
        return url;
    }

    releaseAudioUrls() {
        if (this.currentAudioUrl) URL.revokeObjectURL(this.currentAudioUrl);
        if (this.preloadUrl) URL.revokeObjectURL(this.preloadUrl);
        this.currentAudioUrl = null;
        this.preloadUrl = null;
        this.preloadSegmentId = null;
        this.preloadAudio = null;
    }

    resetAudioPlayerForBookSwitch() {
        this.stopGeneration();
        this.clearVoiceSampleAudio();
        this.stopAuditionAudio();
        this.setPlayerNotice('');
        this.activeReadAlongSegmentId = null;
        this.rebuildAudioPlanArmed = false;
        const rebuildButton = document.getElementById('rebuildAudioPlanBtn');
        if (rebuildButton) rebuildButton.textContent = 'Rebuild audio plan';
        this.deleteBookArmed = false;
        const deleteButton = document.getElementById('deleteBookBtn');
        if (deleteButton) deleteButton.textContent = 'Delete book';

        this.aiQuestionAbort?.abort();
        this.aiQuestionAbort = null;
        this.aiQuestionInFlight = false;
        this.stopAiQuestionTimer(true);
        this.setAiQuestionBusy(false);
        this.stopAiAnswerSpeech();
        this.aiQuestionSegmentId = null;
        this.lastAiAnswer = '';
        const answerEl = document.getElementById('aiQuestionAnswer');
        if (answerEl) answerEl.hidden = true;
        const inputEl = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        if (inputEl) inputEl.value = '';
        this.updateAiQuestionStatus('Type a question and press Research.');

        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        if (audio) {
            audio.pause();
            audio.removeAttribute('src');
            audio.removeAttribute('data-segment-id');
            audio.load();
        }
        this.releaseAudioUrls();
        this.lastAudioTimeForHistory = 0;
        this.showListenPlayer(false);
        if (this.mediaPlayer) this.mediaPlayer.setItems(null);
    }

    // =========================================================================
    // AI RESEARCH
    // =========================================================================

    openAiQuestion() {
        if (!this.prepareAiQuestion(true)) return;
        this.setActiveView('research');
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        if (input) input.focus();
    }

    /** @param {boolean} pauseAudio @returns {boolean} */
    prepareAiQuestion(pauseAudio) {
        const segment = this.getAiQuestionSourceSegment();
        if (!segment) {
            this.updateStatus('Open a book before asking a question');
            return false;
        }
        this.aiQuestionSegmentId = segment.id;
        if (pauseAudio) {
            const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
            if (audio && !audio.paused) audio.pause();
            if (typeof VoiceOutput !== 'undefined') VoiceOutput.stop();
        }
        const context = document.getElementById('aiQuestionContextText');
        const label = document.getElementById('aiQuestionContextLabel');
        if (context) context.textContent = segment.text;
        if (label) {
            const section = this.sections.find(item => item.id === segment.sectionId);
            const title = section ? this.getChapterLabel(section) : this.getSectionTitle(segment.sectionId);
            label.textContent = `${title} · ${segment.text.length.toLocaleString()} characters of current audio context`;
        }
        this.renderAiQuestionRequestPreview();
        return true;
    }

    /** @returns {AudioSegment | null} */
    getAiQuestionSourceSegment() {
        const listening = this.getListeningSegment();
        if (listening) return listening;
        const inViewed = this.segments.find(segment => segment.sectionId === this.viewedSectionId);
        return inViewed || this.segments[0] || null;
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
        if (!this.aiQuestionSegmentId) this.prepareAiQuestion(false);
        const segment = this.getSegmentById(this.aiQuestionSegmentId || '');
        if (!segment) {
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
        this.startAiQuestionTimer();
        this.stopAiAnswerSpeech();
        const answerContainer = document.getElementById('aiQuestionAnswer');
        if (answerContainer) answerContainer.hidden = true;
        try {
            const requestBody = this.buildAiQuestionRequest(question, segment);
            const data = await BooksResearch.send(researchKey, requestBody, abort.signal);
            if (abort.signal.aborted || this.currentBook?.id !== segment.bookId) return;
            const result = BooksResearch.readResult(data);
            const elapsed = this.stopAiQuestionTimer();
            this.lastAiAnswer = result.answer;
            this.renderAiResearchResult(result);
            this.renderAiQuestionElapsedTotal(elapsed);
            let saved = true;
            try {
                await this.persistAiResearch(question, segment, requestBody, result, elapsed);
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

    /** @param {string} question @param {AudioSegment} segment @param {string} [bookText] */
    buildAiQuestionRequest(question, segment, bookText = segment.text) {
        return BooksResearch.buildRequest({
            question,
            title: this.currentBook?.title || 'Unknown title',
            author: this.currentBook?.author || 'Unknown author',
            section: this.getSectionTitle(segment.sectionId),
            bookText
        });
    }

    /**
     * @param {string} question
     * @param {AudioSegment} segment
     * @param {Record<string, any>} request
     * @param {BookResearchResult} result
     * @param {number} elapsedMs
     */
    async persistAiResearch(question, segment, request, result, elapsedMs) {
        if (!this.storage || !this.currentBook) throw new Error('Books storage unavailable');
        /** @type {AiResearchRecord} */
        const record = {
            id: this.createId('research'),
            bookId: this.currentBook.id,
            sectionId: segment.sectionId,
            segmentId: segment.id,
            timestamp: new Date().toISOString(),
            question,
            answer: result.answer,
            bookText: segment.text,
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
        this.aiQuestionSegmentId = record.segmentId;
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
                'SAVED REQUEST',
                `Recorded ${new Date(record.timestamp).toLocaleString()}`,
                '',
                JSON.stringify(request, null, 2)
            ].join('\n');
        }
        this.renderAiResearchResult({
            answer: record.answer,
            citations: record.citations,
            sources: record.sources,
            images: record.images
        });
        this.renderAiQuestionElapsedTotal(record.elapsedMs);
        this.updateAiQuestionStatus(`Saved research · ${record.modelLabel}.`);
    }

    renderAiQuestionRequestPreview() {
        const preview = document.getElementById('aiQuestionRequestPreview');
        const segment = this.getSegmentById(this.aiQuestionSegmentId || '');
        if (!preview || !segment) return;
        const questionInput = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('aiQuestionInput'));
        const request = this.buildAiQuestionRequest(
            questionInput?.value.trim() || '[Your question]',
            segment,
            `[Full current book context shown separately below — ${segment.text.length.toLocaleString()} characters]`
        );
        preview.textContent = [
            'POST https://api.openai.com/v1/responses',
            'Authorization: browser-stored OpenAI key',
            'Content-Type: application/json',
            '',
            'EXACT REQUEST BODY (only the separately shown book context is replaced)',
            JSON.stringify(request, null, 2)
        ].join('\n');
    }

    /** @param {BookResearchResult} result */
    renderAiResearchResult(result) {
        const container = document.getElementById('aiQuestionAnswer');
        const textEl = document.getElementById('aiQuestionAnswerText');
        if (container) container.hidden = false;
        BooksResearch.renderAnswerText(textEl, result);
        BooksResearch.renderSources(document.getElementById('aiQuestionSources'), result.sources);
        BooksResearch.renderImages(document.getElementById('aiQuestionImages'), result.images);
        this.renderAiAnswerPlayState(false);
        this.aiAnswerCursor = 0;
        this.highlightAiAnswerAt(0);
    }

    startAiQuestionTimer() {
        this.stopAiQuestionTimer(false);
        this.aiQuestionStartedAt = Date.now();
        const elapsedEl = document.getElementById('aiQuestionElapsed');
        if (elapsedEl) elapsedEl.hidden = false;
        const update = () => {
            const elapsed = Date.now() - this.aiQuestionStartedAt;
            if (elapsedEl) elapsedEl.textContent = this.formatElapsed(elapsed);
            this.updateAiQuestionStatus(`Sending to ${BOOK_QUESTION_MODEL_LABEL} · researching the web...`);
        };
        update();
        this.aiQuestionTimer = setInterval(update, 250);
    }

    /** @param {boolean} [hide] @returns {number} */
    stopAiQuestionTimer(hide = false) {
        if (this.aiQuestionTimer) clearInterval(this.aiQuestionTimer);
        this.aiQuestionTimer = null;
        const elapsed = this.aiQuestionStartedAt ? Date.now() - this.aiQuestionStartedAt : 0;
        this.aiQuestionStartedAt = 0;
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
    // MANAGE: DOWNLOADS, ARCHIVE, REBUILD, DELETE, HISTORY, STORAGE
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

    async downloadCurrentChapter() {
        if (!this.currentBook) return;
        const sectionId = this.getListeningSectionId() || this.viewedSectionId;
        const section = this.sections.find(item => item.id === sectionId);
        const generated = this.segments.filter(segment => segment.sectionId === sectionId && this.isSegmentPlayable(segment));
        if (!section || generated.length === 0) {
            this.updateStatus('Current chapter has no generated audio yet');
            return;
        }
        const blobs = generated.map(segment => /** @type {Blob} */ (segment.blob));
        const chapterName = this.safeFilename(this.getChapterLabel(section));
        this.downloadBlob(new Blob(blobs, { type: 'audio/mpeg' }), `${this.safeFilename(this.currentBook.title)}-${chapterName}.mp3`);
    }

    async downloadCurrentSegment() {
        const segment = this.getListeningSegment();
        if (!segment || !segment.blob || !this.currentBook) {
            this.updateStatus(`Current ${this.getAudioUnitTerms().singular} has no MP3 yet`);
            return;
        }
        this.downloadBlob(segment.blob, this.segmentFilename(this.currentBook, segment));
    }

    async downloadAllSegments() {
        if (!this.currentBook) return;
        const done = this.segments.filter(segment => this.isSegmentPlayable(segment));
        if (done.length === 0) {
            this.updateStatus(`No generated MP3 ${this.getAudioUnitTerms().plural} to download`);
            return;
        }
        for (const segment of done) {
            if (segment.blob) this.downloadBlob(segment.blob, this.segmentFilename(this.currentBook, segment));
        }
    }

    async downloadCombinedSegments() {
        if (!this.currentBook || !this.storage) return;
        const book = await this.storage.getBook(this.currentBook.id);
        if (!book) return;
        const segments = await this.storage.getSegments(book.id);
        const done = segments.filter(segment => this.isSegmentPlayable(segment));
        if (done.length === 0) {
            const bookFile = this.currentBookFile?.bookId === book.id
                ? this.currentBookFile
                : await this.storage.getBookFile(book.id);
            if (bookFile?.legacyAudioBlob) {
                const freshLegacy = await this.readFreshBlob(bookFile.legacyAudioBlob);
                if (freshLegacy) {
                    this.downloadBlob(freshLegacy, `${this.safeFilename(book.title)}.mp3`);
                    return;
                }
            }
            this.updateStatus('No generated MP3 audio to download');
            return;
        }
        const blobs = done.map(segment => /** @type {Blob} */ (segment.blob));
        this.downloadBlob(new Blob(blobs, { type: 'audio/mpeg' }), `${this.safeFilename(book.title)}-generated.mp3`);
    }

    async deleteCurrentSegmentAudio() {
        if (!this.currentBook) return;
        const segment = this.getListeningSegment();
        if (!segment) return;
        await this.clearSegmentAudio(segment);
        await this.recalculateBookGeneration();
        this.loadListeningPart();
        this.renderWorkspace();
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.updateStatus(`Deleted current ${this.getAudioUnitTerms().singular} MP3`);
    }

    async deleteCurrentBookAudio() {
        if (this.currentBook) await this.deleteBookAudio(this.currentBook.id);
    }

    /** @param {string} id */
    async deleteBookAudio(id) {
        if (!this.storage) return;
        const book = await this.storage.getBook(id);
        if (book) {
            book.generatedSegmentCount = 0;
            book.generatedDurationSec = 0;
            book.updatedAt = new Date().toISOString();
            book.legacyAudioSize = 0;
            book.narrateWhenOpen = false;
            await this.storage.clearBookAudio(id, book);
            if (this.currentBook?.id === id) this.currentBook = book;
        }
        if (this.currentBook?.id === id) {
            this.segments = await this.storage.getSegments(id);
            this.currentBookFile = await this.storage.getBookFile(id);
            this.releaseAudioUrls();
            const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
            if (audio) {
                audio.pause();
                audio.removeAttribute('src');
                audio.removeAttribute('data-segment-id');
            }
            this.showListenPlayer(false);
            this.renderWorkspace();
        }
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.updateStatus('Deleted generated MP3s for this book');
    }

    /** @param {AudioSegment} segment */
    async clearSegmentAudio(segment) {
        if (!this.storage) return;
        segment.status = 'pending';
        segment.blob = null;
        segment.audioSize = 0;
        segment.durationSec = 0;
        segment.generatedAt = '';
        segment.audioSettings = null;
        segment.error = '';
        await this.storage.clearSegmentAudio(segment);
        this.replaceSegment(segment);
    }

    async requestRebuildAudioPlan() {
        const button = document.getElementById('rebuildAudioPlanBtn');
        if (!this.rebuildAudioPlanArmed) {
            this.rebuildAudioPlanArmed = true;
            if (button) button.textContent = 'Confirm: delete audio and rebuild';
            this.updateStatus('Rebuilding the audio plan deletes every generated MP3 for this book. Press the confirmation button to continue.');
            return;
        }
        this.rebuildAudioPlanArmed = false;
        if (button) button.textContent = 'Rebuild audio plan';
        await this.rebuildAudioPlan();
    }

    async rebuildAudioPlan() {
        if (!this.currentBook || !this.storage) return;
        const book = this.currentBook;
        const oldListeningSegment = this.getSegmentById(book.listeningSegmentId);
        const oldListeningDuration = oldListeningSegment
            ? oldListeningSegment.durationSec || oldListeningSegment.estimatedDurationSec
            : 0;
        const listeningRatio = oldListeningDuration
            ? Math.max(0, Math.min(1, book.listeningOffsetSec / oldListeningDuration))
            : 0;
        const listeningCharOffset = oldListeningSegment
            ? Math.round(oldListeningSegment.charStart + (oldListeningSegment.charEnd - oldListeningSegment.charStart) * listeningRatio)
            : 0;
        let rebuilt;
        if (book.contentOrigin === 'url') {
            rebuilt = BooksParse.assembleSectionsAndSegments(
                book.id,
                this.sections.map(section => ({ title: section.title, text: section.text, html: section.html })),
                this.settings.speed
            );
        } else {
            const bookFile = this.currentBookFile?.bookId === book.id
                ? this.currentBookFile
                : await this.storage.getBookFile(book.id);
            const rawFile = bookFile?.rawFile;
            if (!rawFile) {
                throw new Error('Original file is unavailable on this device; cannot rebuild audio plan');
            }
            rebuilt = await this.parseBookFile(
                new File([rawFile], book.fileName, { type: book.fileType }),
                book.id
            );
        }
        const rebuiltSections = 'sections' in rebuilt ? rebuilt.sections : [];
        const rebuiltSegments = 'segments' in rebuilt ? rebuilt.segments : [];
        const rebuiltCharCount = 'charCount' in rebuilt ? rebuilt.charCount : rebuilt.book.charCount;
        const rebuiltWordCount = 'totalWords' in rebuilt ? rebuilt.totalWords : rebuilt.book.wordCount;

        this.resetAudioPlayerForBookSwitch();
        book.sectionCount = rebuiltSections.length;
        book.segmentCount = rebuiltSegments.length;
        book.audioPlanVersion = AUDIO_PLAN_VERSION;
        book.generatedSegmentCount = 0;
        book.charCount = rebuiltCharCount;
        book.wordCount = rebuiltWordCount;
        book.estimatedDurationSec = rebuiltSegments.reduce((sum, segment) => sum + segment.estimatedDurationSec, 0);
        book.generatedDurationSec = 0;
        const rebuiltListeningSegment = rebuiltSegments.find(segment =>
            listeningCharOffset >= segment.charStart && listeningCharOffset < segment.charEnd
        ) || rebuiltSegments[0];
        book.listeningSegmentId = rebuiltListeningSegment?.id || '';
        book.listeningOffsetSec = rebuiltListeningSegment
            ? Math.max(0, listeningCharOffset - rebuiltListeningSegment.charStart)
                / Math.max(1, rebuiltListeningSegment.charEnd - rebuiltListeningSegment.charStart)
                * rebuiltListeningSegment.estimatedDurationSec
            : 0;
        book.updatedAt = new Date().toISOString();

        await this.storage.replaceBookContent(book, rebuiltSections, rebuiltSegments);
        this.currentBook = book;
        this.sections = rebuiltSections;
        this.segments = rebuiltSegments;
        this.inferredLabels = BooksParse.inferChapterLabels(rebuiltSections);
        this.viewedSectionId = rebuiltSections.some(s => s.id === book.readingSectionId)
            ? book.readingSectionId
            : (rebuiltSections[0]?.id || '');
        this.showWorkspace(true);
        this.setActiveView(rebuiltSections.length <= 1 ? 'read' : 'contents');
        this.renderWorkspace();
        await this.refreshLibrary();
        await this.updateStorageEstimate();
        this.updateStatus('Rebuilt the chapter audio plan with sentence-safe boundaries; generated audio was cleared');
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
            this.sections = [];
            this.segments = [];
            this.researchEntries = [];
            this.viewedSectionId = '';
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

    /** @param {AudioSegment} segment @param {string} [action] */
    markReadingProgress(segment, action = 'read-position') {
        if (!this.currentBook || !this.storage) return;
        this.currentBook.readingSectionId = segment.sectionId;
        this.currentBook.readingCharOffset = segment.charStart;
        this.currentBook.updatedAt = new Date().toISOString();
        if (!this.storageWiped) {
            void this.trackStorageWrite(this.storage.putBook(this.currentBook), 'reading progress');
        }
        if (action.startsWith('reader') || action === 'read-position') {
            const now = Date.now();
            const wordOffset = this.estimateWordOffset(segment.charStart);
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
        const segment = this.getListeningSegment();
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        const now = new Date();
        const dateKey = this.dateKey(now);
        const segmentId = segment?.id || '';
        const positionSec = audio?.currentTime || this.currentBook.listeningOffsetSec || 0;
        const durationSec = Number.isFinite(audio?.duration) ? audio.duration : segment?.durationSec || segment?.estimatedDurationSec || 0;

        const latest = this.historyEntries[0];
        if (action === 'listen-progress'
            && latest
            && latest.action === 'listen-progress'
            && latest.bookId === this.currentBook.id
            && latest.dateKey === dateKey
            && latest.segmentId === segmentId) {
            latest.timestamp = now.toISOString();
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
            segmentId,
            sectionId: segment?.sectionId || this.currentBook.readingSectionId || '',
            segmentIndex: segment?.segmentIndex ?? -1,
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
            const section = entry.sectionId ? this.getSectionTitle(entry.sectionId) : 'Book';
            const segment = entry.segmentIndex >= 0 ? `part ${entry.segmentIndex + 1}` : '';
            const line = `${date.toLocaleString()} · ${entry.action} · ${section} ${segment} · ${entry.detail}`;
            return `<div class="history-item" title="${escapeHtml(line)}">${escapeHtml(line)}</div>`;
        }).join('');
    }

    // =========================================================================
    // STATE QUERIES, LABELS & FORMATTERS
    // =========================================================================

    /** @returns {AudioSegment | null} */
    getListeningSegment() {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        const loadedId = audio?.dataset.segmentId || '';
        if (loadedId) {
            const loaded = this.getSegmentById(loadedId);
            if (loaded) return loaded;
        }
        const savedId = this.currentBook?.listeningSegmentId || '';
        if (savedId) {
            const saved = this.getSegmentById(savedId);
            if (saved) return saved;
        }
        return this.segments[0] || null;
    }

    getListeningSegmentIndex() {
        return this.getListeningSegment()?.segmentIndex ?? 0;
    }

    getListeningSectionId() {
        return this.getListeningSegment()?.sectionId || this.sections[0]?.id || '';
    }

    /** @param {string} sectionId */
    isAudioLoadedInSection(sectionId) {
        const audio = /** @type {HTMLAudioElement | null} */ (document.getElementById('audioPlayer'));
        const loaded = this.getSegmentById(audio?.dataset.segmentId || '');
        return Boolean(loaded && loaded.sectionId === sectionId);
    }

    getReadingSectionId() {
        const saved = this.currentBook?.readingSectionId || '';
        return this.sections.some(section => section.id === saved) ? saved : (this.sections[0]?.id || '');
    }

    /** @returns {BookSection | null} */
    getViewedSection() {
        return this.sections.find(section => section.id === this.viewedSectionId) || this.sections[0] || null;
    }

    /** @param {string} sectionId */
    getSectionAudioProgress(sectionId) {
        const segments = this.segments.filter(segment => segment.sectionId === sectionId);
        const totalSec = segments.reduce((sum, segment) => sum + (segment.durationSec || segment.estimatedDurationSec), 0);
        const playable = segments.filter(segment => this.isSegmentPlayable(segment));
        const generatedSec = playable.reduce((sum, segment) => sum + (segment.durationSec || segment.estimatedDurationSec), 0);
        const percent = totalSec ? Math.min(100, Math.round(generatedSec / totalSec * 100)) : 0;
        return { totalSec, generatedSec, percent, hasPlayable: playable.length > 0 };
    }

    /** @param {string} sectionId */
    isSectionActivelyGenerating(sectionId) {
        if (!this.generatingSegmentId) return false;
        const seg = this.getSegmentById(this.generatingSegmentId);
        return Boolean(seg && seg.sectionId === sectionId);
    }

    /** @param {string} sectionId */
    isSectionGeneratingOrQueued(sectionId) {
        if (this.isSectionActivelyGenerating(sectionId)) return true;
        return this.generationQueue.some(id => this.getSegmentById(id)?.sectionId === sectionId);
    }

    /** @param {AudioSegment} segment */
    replaceSegment(segment) {
        const index = this.segments.findIndex(item => item.id === segment.id);
        if (index !== -1) this.segments[index] = segment;
    }

    hasSplitChapters() {
        return this.sections.some(section => this.segments.filter(segment => segment.sectionId === section.id).length > 1);
    }

    getAudioUnitTerms() {
        return this.hasSplitChapters()
            ? { singular: 'audio part', plural: 'audio parts' }
            : { singular: 'chapter', plural: 'chapters' };
    }

    /** @param {string} id */
    getSegmentById(id) {
        return this.segments.find(segment => segment.id === id) || null;
    }

    /** @param {string} sectionId */
    getSectionTitle(sectionId) {
        return this.sections.find(section => section.id === sectionId)?.title || 'Section';
    }

    /** @param {BookSection} section */
    getChapterLabel(section) {
        return BooksParse.formatChapterLabel(section, this.inferredLabels);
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

    /** @param {AudioSegment | null | undefined} segment */
    isSegmentPlayable(segment) {
        return Boolean(segment?.blob);
    }

    /** @param {AudioSegment} segment */
    isSegmentPending(segment) {
        return !this.isSegmentPlayable(segment);
    }

    async recoverInterruptedGenerationStates() {
        if (!this.storage) return;
        let changed = false;
        for (const segment of this.segments) {
            if (segment.status !== 'generating' || this.isSegmentPlayable(segment)) continue;
            segment.status = 'pending';
            segment.error = '';
            await this.storage.putSegmentMeta(segment);
            this.replaceSegment(segment);
            changed = true;
        }
        if (changed) this.log('info', 'Reset interrupted MP3 generations so missing audio can be filled');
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
            || lower.includes('could not reach api.openai.com')
            || lower.includes('err_internet_disconnected');
    }

    /** @param {AudioSegment} segment */
    async repairPlayableSegmentMetadata(segment) {
        if (!this.isSegmentPlayable(segment)) return;
        let changed = false;
        if (segment.status !== 'done') {
            segment.status = 'done';
            segment.error = '';
            changed = true;
        }
        if (!segment.audioSize && segment.blob) {
            segment.audioSize = segment.blob.size;
            changed = true;
        }
        if (!segment.generatedAt) {
            segment.generatedAt = new Date().toISOString();
            changed = true;
        }
        if (!segment.durationSec) {
            segment.durationSec = segment.estimatedDurationSec;
            changed = true;
        }
        if (changed && this.storage && !this.storageWiped) {
            await this.trackStorageWrite(this.storage.putSegmentMeta(segment), 'audio part metadata');
            this.replaceSegment(segment);
        }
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
        const key = `${this.currentBook.id}:${this.currentBook.listeningSegmentId}:${Math.floor(this.currentBook.listeningOffsetSec || 0)}`;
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
        const hasOpenPlayable = openBook && this.segments.some(seg => this.isSegmentPlayable(seg));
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
            const legacyAudioBlob = await this.readFreshBlob(this.currentBookFile?.legacyAudioBlob);
            let unlinkedAudio = 0;
            let rescuedAudio = 0;
            /** @type {AudioSegment[]} */
            const rescuedSegments = [];
            for (const segment of this.segments) {
                if (!segment.blob) {
                    rescuedSegments.push({ ...segment });
                    continue;
                }
                const fresh = await this.readFreshBlob(segment.blob);
                if (fresh) {
                    rescuedSegments.push({
                        ...segment,
                        blob: fresh,
                        audioSize: fresh.size,
                        status: 'done',
                        error: ''
                    });
                    rescuedAudio++;
                } else {
                    rescuedSegments.push({
                        ...segment,
                        blob: null,
                        audioSize: 0,
                        durationSec: 0,
                        generatedAt: '',
                        audioSettings: null,
                        status: 'pending',
                        error: ''
                    });
                    unlinkedAudio++;
                }
            }
            const done = rescuedSegments.filter(seg => this.isSegmentPlayable(seg));
            book.generatedSegmentCount = done.length;
            book.generatedDurationSec = done.reduce((sum, seg) => sum + (seg.durationSec || seg.estimatedDurationSec), 0);
            book.updatedAt = new Date().toISOString();
            try {
                await this.storage.restoreBookSnapshot({
                    book,
                    rawFile,
                    legacyAudioBlob,
                    sections: this.sections,
                    segments: rescuedSegments,
                    history: this.historyEntries,
                    research: this.researchEntries
                });
            } catch (error) {
                this.handleStorageWriteError(error, 'restore open book');
                return;
            }
            this.currentBook = book;
            this.currentBookFile = (rawFile || legacyAudioBlob)
                ? { bookId: book.id, rawFile, legacyAudioBlob }
                : null;
            this.segments = rescuedSegments;
            this.storageWiped = false;
            this.lastStorageErrorKey = '';
            this.lastSavedListenKey = '';
            this.hideStorageRescueBanner();
            await this.refreshLibrary();
            await this.updateStorageEstimate();
            this.renderWorkspace();
            const lostNote = unlinkedAudio > 0
                ? `; ${unlinkedAudio} audio part${unlinkedAudio === 1 ? '' : 's'} had already been unlinked by the browser and reset to pending`
                : '';
            const originalNote = rawFile ? ' and original file' : '';
            const summary = `Restored ${book.title} (${rescuedAudio} MP3 part${rescuedAudio === 1 ? '' : 's'}${originalNote})${lostNote}`;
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
        const playable = this.segments.filter(seg => this.isSegmentPlayable(seg));
        if (playable.length === 0) {
            await this.downloadCombinedSegments();
            return;
        }
        /** @type {Blob[]} */
        const blobs = [];
        let unlinked = 0;
        for (const seg of playable) {
            const fresh = await this.readFreshBlob(seg.blob);
            if (fresh) blobs.push(fresh);
            else unlinked++;
        }
        if (blobs.length === 0) {
            this.updateStatus('Audio files were already unlinked by the browser and could not be read from memory.');
            return;
        }
        this.downloadBlob(new Blob(blobs, { type: 'audio/mpeg' }), `${this.safeFilename(this.currentBook.title)}-rescued.mp3`);
        const msg = unlinked > 0
            ? `Downloaded ${blobs.length} MP3 parts (${unlinked} already unlinked by browser)`
            : `Downloaded ${blobs.length} MP3 parts from memory`;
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

    /** @param {BookRecord} book @param {AudioSegment} segment */
    segmentFilename(book, segment) {
        const section = this.sections.find(item => item.id === segment.sectionId);
        const chapterPart = section
            ? `${String(section.spineIndex + 1).padStart(3, '0')}-${this.safeFilename(section.title).slice(0, 48)}`
            : String(segment.segmentIndex + 1).padStart(4, '0');
        return `${this.safeFilename(book.title)}-${chapterPart}-chunk-${String(segment.sectionSegmentIndex + 1).padStart(2, '0')}.mp3`;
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
