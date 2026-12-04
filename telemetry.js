// @ts-check
//-----------------------------------------------------------------------
// TELEMETRY
// Flat, asynchronous, non-blocking client telemetry for Voice-Wei.
// Auto-captures page lifecycle, delegated UI clicks/changes, and
// dev-error-monitor errors, plus explicit tool workflow events, and
// batches them to proxy.php?telemetry=1. Always scrubs API keys,
// passwords, and tokens, and never blocks or breaks the app.
// Policy: docs/product-goals.md, "Telemetry and usage statistics".
//-----------------------------------------------------------------------

const Telemetry = (function () {
    'use strict';

    const ENDPOINT = 'proxy.php?telemetry=1';
    const FLUSH_INTERVAL_MS = 10000;
    const BATCH_SIZE = 20;
    const MAX_SEND_BATCH = 50;
    const MAX_QUEUE = 200;
    const MAX_RECENT = 200;
    const MAX_STRING_CHARS = 300;
    const MAX_VALUE_DEPTH = 4;
    const MAX_OBJECT_KEYS = 30;
    const HIDE_DEBOUNCE_MS = 1000;

    const HEX_ID = /^[0-9a-f]{16}$/;
    const SENSITIVE_KEY = /(?:api[_-]?key|token|secret|password|passphrase|authorization|cookie|credential)/i;
    const SENSITIVE_ELEMENT_HINT = /(?:api[_-]?key|passphrase|password|sync[_-]?key|token|secret|credential)/i;
    const SECRET_VALUE_PATTERN = /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})|Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi;

    const loadedAtMs = performance.now();
    const sid = randomHex(8);

    /** @type {TelemetryEventRecord[]} */
    const queue = [];
    /** @type {TelemetryEventRecord[]} */
    const recentEvents = [];

    /** @type {string | null} */
    let cachedCid = null;
    let flushInFlight = false;
    let lastHideSentAt = 0;
    let pageOpenRecorded = false;

    /** @param {number} bytes */
    function randomHex(bytes) {
        const buf = new Uint8Array(bytes);
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            crypto.getRandomValues(buf);
        } else {
            for (let i = 0; i < buf.length; i++) {
                buf[i] = Math.floor(Math.random() * 256);
            }
        }
        return Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
    }

    function pageName() {
        const parts = String(location.pathname || '').split('/').filter(Boolean);
        return parts.length ? parts[parts.length - 1] : 'index.html';
    }

    function appVersion() {
        return (typeof window.AppVersion !== 'undefined' && window.AppVersion && window.AppVersion.current)
            ? String(window.AppVersion.current)
            : '';
    }

    /** @param {unknown} v @returns {v is string} */
    function isHexId(v) {
        return typeof v === 'string' && HEX_ID.test(v);
    }

    // Never touch localStorage directly: SettingsStore owns all storage keys.
    function getClientId() {
        if (cachedCid) return cachedCid;
        try {
            if (window.SettingsStore && window.StorageKeys && window.StorageKeys.TELEMETRY_CLIENT_ID) {
                const key = window.StorageKeys.TELEMETRY_CLIENT_ID;
                const existing = window.SettingsStore.loadJson(key, null, isHexId);
                if (existing) {
                    cachedCid = existing;
                    return cachedCid;
                }
                const created = randomHex(8);
                window.SettingsStore.saveJson(key, created);
                cachedCid = created;
                return cachedCid;
            }
        } catch (_err) {
            // Fall back to session id when storage is unavailable.
        }
        cachedCid = sid;
        return cachedCid;
    }

    function shouldUpload() {
        if (window.__voiceWeiTelemetryForceSend === true) return true;
        if (location.protocol === 'https:') return true;
        try {
            return new URLSearchParams(location.search).get('telemetry') === '1';
        } catch (_err) {
            return false;
        }
    }

    /** @param {unknown} raw @param {number} [maxLen] */
    function sanitizeString(raw, maxLen = MAX_STRING_CHARS) {
        let text = String(raw).replace(SECRET_VALUE_PATTERN, '[redacted]');
        if (text.length > maxLen) {
            text = `${text.slice(0, Math.max(0, maxLen - 3))}...`;
        }
        return text;
    }

    /**
     * @param {unknown} value
     * @param {number} [depth]
     * @returns {unknown}
     */
    function sanitizeValue(value, depth = 0) {
        if (value === null || value === undefined) return null;
        if (typeof value === 'boolean') return value;
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        if (typeof value === 'string') return sanitizeString(value);
        if (depth >= MAX_VALUE_DEPTH) return '[truncated]';
        if (Array.isArray(value)) {
            return value.slice(0, MAX_OBJECT_KEYS).map(item => sanitizeValue(item, depth + 1));
        }
        if (typeof value === 'object') {
            /** @type {Record<string, unknown>} */
            const out = {};
            const entries = Object.entries(value);
            for (let i = 0; i < entries.length && i < MAX_OBJECT_KEYS; i++) {
                const [k, v] = entries[i];
                const safeKey = sanitizeString(k, 64);
                if (!safeKey) continue;
                out[safeKey] = SENSITIVE_KEY.test(safeKey)
                    ? '[redacted]'
                    : sanitizeValue(v, depth + 1);
            }
            return out;
        }
        return sanitizeString(value);
    }

    /** @param {Element} el */
    function isSensitiveElement(el) {
        if (el.closest('[data-telemetry-ignore]')) return true;
        if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'password') return true;
        const attrs = [
            el.id,
            el.getAttribute('name') || '',
            el.getAttribute('aria-label') || '',
            el.getAttribute('placeholder') || '',
            el.getAttribute('autocomplete') || ''
        ];
        return attrs.some(val => val && SENSITIVE_ELEMENT_HINT.test(val));
    }

    /** @param {Element} el */
    function compactText(el) {
        const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
        return raw ? sanitizeString(raw, 80) : '';
    }

    /** @param {HTMLElement} el */
    function collectDataset(el) {
        /** @type {Record<string, string>} */
        const data = {};
        let count = 0;
        for (const [k, v] of Object.entries(el.dataset)) {
            if (count >= 6) break;
            if (!v || SENSITIVE_KEY.test(k)) continue;
            data[sanitizeString(k, 32)] = sanitizeString(v, 60);
            count++;
        }
        return count > 0 ? data : null;
    }

    /** @param {string} href */
    function compactHref(href) {
        try {
            const url = new URL(href, location.href);
            if (url.origin === location.origin) {
                return sanitizeString(url.pathname, 100);
            }
            return sanitizeString(`${url.hostname}${url.pathname}`, 100);
        } catch (_err) {
            return sanitizeString(href, 100);
        }
    }

    /**
     * @param {string} event
     * @param {Record<string, unknown>} [data]
     * @param {TelemetryRecordOptions} [options]
     */
    function record(event, data = {}, options = {}) {
        try {
            const name = String(event || '').trim().toLowerCase();
            if (!name) return;
            const cleanData = /** @type {Record<string, unknown>} */ (
                sanitizeValue(data && typeof data === 'object' ? data : {})
            );
            /** @type {TelemetryEventRecord} */
            const entry = {
                event: sanitizeString(name, 80),
                ts: new Date().toISOString(),
                page: pageName(),
                data: cleanData || {}
            };
            recentEvents.push(entry);
            if (recentEvents.length > MAX_RECENT) {
                recentEvents.splice(0, recentEvents.length - MAX_RECENT);
            }
            queue.push(entry);
            if (queue.length > MAX_QUEUE) {
                queue.splice(0, queue.length - MAX_QUEUE);
            }
            if ((options && options.immediate) || queue.length >= BATCH_SIZE) {
                void flush();
            }
        } catch (_err) {
            // Telemetry must never break or throw into callers.
        }
    }

    /** @param {TelemetryFlushOptions} [options] @returns {Promise<boolean>} */
    async function flush(options = {}) {
        try {
            if (!queue.length) return true;
            if (!shouldUpload()) return true;
            if (flushInFlight && !(options && options.useBeacon)) return true;

            const batch = queue.splice(0, MAX_SEND_BATCH);
            const payload = JSON.stringify({
                cid: getClientId(),
                sid,
                page: pageName(),
                ver: appVersion(),
                vp: `${window.innerWidth}x${window.innerHeight}`,
                events: batch
            });

            if (options && options.useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
                try {
                    const blob = new Blob([payload], { type: 'text/plain;charset=UTF-8' });
                    if (navigator.sendBeacon(ENDPOINT, blob)) {
                        return true;
                    }
                } catch (_beaconErr) {
                    // Fall through to keepalive fetch below.
                }
            }

            flushInFlight = true;
            try {
                const response = await fetch(ENDPOINT, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: payload,
                    keepalive: true
                });
                return response.ok;
            } catch (_netErr) {
                return false;
            } finally {
                flushInFlight = false;
            }
        } catch (_err) {
            return false;
        }
    }

    function drainEarlyErrors() {
        try {
            const list = window.__voiceWeiErrors;
            if (!Array.isArray(list) || !list.length) return;
            const startAt = Number(window.__voiceWeiTelemetryDrained || 0);
            for (let i = startAt; i < list.length; i++) {
                const err = list[i];
                if (!err) continue;
                record('runtime.error', {
                    errorType: err.type || 'error',
                    message: err.message || '',
                    source: err.source || ''
                }, { immediate: true });
            }
            window.__voiceWeiTelemetryDrained = list.length;
        } catch (_err) {
            // Ignore.
        }
    }

    function recordPageOpen() {
        if (pageOpenRecorded) return;
        pageOpenRecorded = true;
        /** @type {string[]} */
        let queryKeys = [];
        try {
            queryKeys = Array.from(new URLSearchParams(location.search).keys()).slice(0, 10);
        } catch (_err) {
            queryKeys = [];
        }
        record('page.open', {
            path: sanitizeString(location.pathname, 100),
            queryKeys,
            vp: `${window.innerWidth}x${window.innerHeight}`,
            touch: (navigator.maxTouchPoints || 0) > 0,
            online: navigator.onLine
        });
    }

    /** @param {MouseEvent} event */
    function handleDocumentClick(event) {
        try {
            const rawTarget = event.target;
            if (!(rawTarget instanceof Element)) return;
            const control = rawTarget.closest(
                'button, a, [role="button"], [role="tab"], input[type="checkbox"], input[type="radio"], summary, .home-card, .playlist-item, [data-action]'
            );
            if (!control || !(control instanceof HTMLElement) || isSensitiveElement(control)) return;

            /** @type {Record<string, unknown>} */
            const info = {
                tag: control.tagName.toLowerCase()
            };
            if (control.id) info.id = sanitizeString(control.id, 64);
            if (control.classList.length) {
                info.cls = Array.from(control.classList).slice(0, 2).join('.');
            }
            const aria = control.getAttribute('aria-label');
            if (aria) info.aria = sanitizeString(aria, 80);
            const role = control.getAttribute('role');
            if (role) info.role = sanitizeString(role, 24);
            if (!(control instanceof HTMLInputElement)) {
                const text = compactText(control);
                if (text) info.text = text;
            } else {
                info.type = control.type || 'text';
                info.checked = control.checked;
            }
            if (control instanceof HTMLAnchorElement && control.getAttribute('href')) {
                info.href = compactHref(control.getAttribute('href') || '');
            }
            const pressed = control.getAttribute('aria-pressed');
            if (pressed !== null) info.pressed = pressed === 'true';
            const expanded = control.getAttribute('aria-expanded');
            if (expanded !== null) info.expanded = expanded === 'true';
            const ds = collectDataset(control);
            if (ds) info.data = ds;

            record('ui.click', info);
        } catch (_err) {
            // Ignore.
        }
    }

    /** @param {Event} event */
    function handleDocumentChange(event) {
        try {
            const el = event.target;
            if (!(el instanceof HTMLInputElement
                || el instanceof HTMLSelectElement
                || el instanceof HTMLTextAreaElement)) {
                return;
            }
            /** @type {Record<string, unknown>} */
            const info = {
                tag: el.tagName.toLowerCase()
            };
            if (el.id) info.id = sanitizeString(el.id, 64);
            const name = el.getAttribute('name');
            if (name) info.name = sanitizeString(name, 48);

            if (isSensitiveElement(el)) {
                info.redacted = true;
                record('ui.change', info);
                return;
            }

            if (el instanceof HTMLSelectElement) {
                info.type = 'select';
                info.value = sanitizeString(el.value, 80);
            } else if (el instanceof HTMLInputElement) {
                const type = (el.type || 'text').toLowerCase();
                info.type = type;
                if (type === 'checkbox' || type === 'radio') {
                    info.checked = el.checked;
                    info.value = sanitizeString(el.value, 60);
                } else if (type === 'file') {
                    const files = el.files ? Array.from(el.files) : [];
                    info.fileCount = files.length;
                    info.exts = files.slice(0, 6).map(file => {
                        const dot = file.name.lastIndexOf('.');
                        return dot >= 0 ? sanitizeString(file.name.slice(dot + 1).toLowerCase(), 16) : '';
                    }).filter(Boolean);
                } else if (type === 'range' || type === 'number') {
                    info.value = sanitizeString(el.value, 32);
                } else {
                    info.valueLen = el.value.length;
                    info.value = sanitizeString(el.value, 120);
                }
            } else {
                info.type = 'textarea';
                info.valueLen = el.value.length;
                info.value = sanitizeString(el.value, 120);
            }
            record('ui.change', info);
        } catch (_err) {
            // Ignore.
        }
    }

    /** @param {string} reason @param {boolean} [persisted] @param {boolean} [deferFlush] */
    function handlePageHide(reason, persisted = false, deferFlush = false) {
        try {
            const now = performance.now();
            if (now - lastHideSentAt >= HIDE_DEBOUNCE_MS) {
                lastHideSentAt = now;
                record('page.hide', {
                    reason,
                    durationMs: Math.round(now - loadedAtMs),
                    persisted
                });
            }
            if (deferFlush) {
                // Allow synchronous visibilitychange listeners to enqueue their
                // transition events before the combined beacon flushes.
                queueMicrotask(() => { void flush({ useBeacon: true }); });
            } else {
                void flush({ useBeacon: true });
            }
        } catch (_err) {
            // Ignore.
        }
    }

    function init() {
        drainEarlyErrors();
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', recordPageOpen, { once: true });
        } else {
            recordPageOpen();
        }
        document.addEventListener('click', handleDocumentClick, true);
        document.addEventListener('change', handleDocumentChange, true);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                handlePageHide('hidden', false, true);
            }
        });
        window.addEventListener('pagehide', event => {
            handlePageHide('pagehide', Boolean(event && event.persisted));
        });
        setInterval(() => {
            if (queue.length > 0 && shouldUpload()) {
                void flush();
            }
        }, FLUSH_INTERVAL_MS);
    }

    try {
        init();
    } catch (_err) {
        // Never block page scripts if init fails.
    }

    return {
        record,
        flush,
        recent: () => recentEvents.slice(),
        pendingCount: () => queue.length
    };
})();

window.Telemetry = Telemetry;
