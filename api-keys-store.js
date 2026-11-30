// @ts-check
//-----------------------------------------------------------------------
// API KEYS STORE
// Single read/write/remove path for provider API keys in localStorage.
//-----------------------------------------------------------------------

/** @typedef {'claude' | 'openai' | 'gemini' | 'elevenlabs' | 'inworld' | 'deepgram' | 'cartesia'} ApiKeyProvider */

const ApiKeysStore = (function () {
    'use strict';

    /** @type {Readonly<Record<ApiKeyProvider, string>>} */
    const PROVIDER_STORAGE_KEYS = Object.freeze({
        claude: StorageKeys.API_CLAUDE,
        openai: StorageKeys.API_OPENAI,
        gemini: StorageKeys.API_GEMINI,
        elevenlabs: StorageKeys.API_ELEVENLABS,
        inworld: StorageKeys.API_INWORLD,
        deepgram: StorageKeys.API_DEEPGRAM,
        cartesia: StorageKeys.API_CARTESIA
    });

    /** @param {ApiKeyProvider} provider */
    function storageKey(provider) {
        const key = PROVIDER_STORAGE_KEYS[provider];
        if (!key) throw new Error(`Unknown API provider: ${String(provider)}`);
        return key;
    }

    /** @param {ApiKeyProvider} provider */
    function get(provider) {
        const legacy = LegacyStorageKeys[storageKey(provider)];
        const raw = localStorage.getItem(storageKey(provider))
            ?? (legacy ? localStorage.getItem(legacy) : null);
        if (!raw) return '';
        // Keys are stored as plain strings (not version envelopes).
        return raw;
    }

    /** @param {ApiKeyProvider} provider @param {string} apiKey */
    function set(provider, apiKey) {
        const key = storageKey(provider);
        localStorage.setItem(key, apiKey.trim());
        const legacy = LegacyStorageKeys[key];
        if (legacy) localStorage.removeItem(legacy);
    }

    /** @param {ApiKeyProvider} provider */
    function remove(provider) {
        const key = storageKey(provider);
        localStorage.removeItem(key);
        const legacy = LegacyStorageKeys[key];
        if (legacy) localStorage.removeItem(legacy);
    }

    /** @param {ApiKeyProvider} provider */
    function has(provider) {
        return get(provider).length > 0;
    }

    /**
     * OpenAI POST endpoints (/v1/responses, /v1/chat/completions) omit
     * Access-Control-Allow-Origin on edge-rejected 401 responses, so browsers
     * reject fetch() with an opaque TypeError ("Failed to fetch"). GET
     * /v1/models still returns Access-Control-Allow-Origin: * on both 200 and
     * 401, so probing it turns a blind network error into the actual auth,
     * model-access, or offline failure.
     *
     * @param {string} apiKey
     * @param {{ endpoint: string, model?: string, signal?: AbortSignal | null, error: unknown }} options
     * @returns {Promise<Error>}
     */
    async function diagnoseOpenAiPostError(apiKey, options) {
        const original = options.error instanceof Error ? options.error : new Error(String(options.error));
        if (options.signal?.aborted || original.name === 'AbortError') return original;

        const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
        if (!trimmed) {
            return new Error('OpenAI API key is empty.');
        }
        if (/[\s\r\n]/.test(apiKey) || /[^\x21-\x7E]/.test(trimmed)) {
            return new Error('Saved OpenAI API key contains spaces, line breaks, or invalid characters (HTTP 401). Re-enter it in Settings.');
        }

        const rawMessage = original.message || 'Failed to fetch';
        try {
            const probe = await fetch('https://api.openai.com/v1/models', {
                method: 'GET',
                headers: { 'Authorization': `Bearer ${trimmed}` },
                signal: options.signal || undefined
            });
            if (!probe.ok) {
                const errorData = await probe.json().catch(() => ({}));
                const apiMessage = typeof errorData?.error?.message === 'string' ? errorData.error.message.trim() : '';
                return new Error(apiMessage ? `${apiMessage} (HTTP ${probe.status})` : `OpenAI API error: HTTP ${probe.status}`);
            }
            const data = await probe.json().catch(() => null);
            const ids = Array.isArray(data?.data) ? data.data.map(item => item && item.id).filter(Boolean) : [];
            if (options.model && ids.length > 0 && !ids.includes(options.model)) {
                return new Error(`OpenAI accepted your API key, but model "${options.model}" is not enabled on this key and POST ${options.endpoint} returned a browser-blocked error (${rawMessage}). Check OpenAI project model permissions or switch models.`);
            }
            return new Error(`OpenAI accepted your API key on /v1/models, but POST ${options.endpoint} failed with "${rawMessage}". OpenAI hides error details when it omits CORS headers; check OpenAI billing/quota, project permissions, or browser content blockers.`);
        } catch (probeError) {
            if (options.signal?.aborted || (probeError instanceof Error && probeError.name === 'AbortError')) {
                return probeError instanceof Error ? probeError : original;
            }
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                return new Error(`Browser is offline (${rawMessage}).`);
            }
            return new Error(`Could not reach api.openai.com (${rawMessage}). Check connection, VPN, or browser content blocker.`);
        }
    }

    return { get, set, remove, has, diagnoseOpenAiPostError };
})();

window.ApiKeysStore = ApiKeysStore;
