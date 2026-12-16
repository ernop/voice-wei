// @ts-check
//-----------------------------------------------------------------------
// YOUTUBE IFRAME API
// Loads YouTube's IFrame Player API once per page and hands back its `YT`
// namespace, or a visible failure: a script the network or a blocker
// refuses, or an API that loads but never says it is ready, rejects
// instead of leaving the caller waiting. A failed load can be retried.
// Sheet uses it (docs/architecture.md, "Following the recording"); Stage
// and Player still load the API their own way.
//-----------------------------------------------------------------------

const YouTubeIframeApi = (() => {
    const SCRIPT_URL = 'https://www.youtube.com/iframe_api';
    /** The API loads its player script after this one; past this it is not coming. */
    const READY_TIMEOUT_MS = 15000;
    /** @type {Promise<typeof YT> | null} */
    let loading = null;

    /** @returns {Promise<typeof YT>} */
    function load() {
        if (typeof YT !== 'undefined' && typeof YT.Player === 'function') return Promise.resolve(YT);
        if (loading) return loading;
        loading = new Promise((resolve, reject) => {
            const tag = document.createElement('script');
            const fail = (/** @type {string} */ why) => {
                clearTimeout(timer);
                tag.remove();
                loading = null;
                reject(new Error(why));
            };
            const timer = setTimeout(() => fail(`the YouTube player API did not become ready within ${READY_TIMEOUT_MS / 1000} seconds`), READY_TIMEOUT_MS);
            window.onYouTubeIframeAPIReady = () => {
                clearTimeout(timer);
                resolve(YT);
            };
            tag.src = SCRIPT_URL;
            tag.async = true;
            tag.onerror = () => fail(`${SCRIPT_URL} did not load`);
            document.head.appendChild(tag);
        });
        return loading;
    }

    return Object.freeze({ load });
})();
