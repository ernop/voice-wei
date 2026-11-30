/**
 * The shared media player (media-player.js / media-player.css, a pinned copy of the owner's
 * library; docs/architecture.md, "Shared libraries"). The typecheck leaves the pinned copy
 * alone, so the part of its API this repo uses is declared here.
 */

interface MediaPlayerSeekDetail {
    from: number;
    to: number;
    /** What the player did: skip, percent, half-back, half-forward, jump-back, start, end, scale, media-session, ... */
    cause: string;
}

interface MediaPlayerMarker {
    t: number;
    label: string;
    kind?: string;
}

interface MediaPlayerMarkerKind {
    kind: string;
    label: string;
    color?: string;
}

interface MediaPlayerItems {
    /** What one item is called, for messages such as "No next chapter". */
    label: string;
    previous: (() => void) | null;
    next: (() => void) | null;
}

interface MediaPlayerOptions {
    title?: string;
    duration?: number;
    markers?: MediaPlayerMarker[];
    markersLabel?: string;
    markerKinds?: MediaPlayerMarkerKind[];
    resume?: boolean;
    halfJumps?: boolean;
    skips?: number[];
}

interface MediaPlayerAttachOptions extends MediaPlayerOptions {
    stage: HTMLElement;
    kind: 'audio' | 'video';
}

declare class MediaPlayerSource extends EventTarget {
    loop: boolean;
    get buffered(): TimeRanges | null;
    get error(): MediaError | null;
    readonly textTracks: any[];
    get readyState(): number;
    emit(type: string): void;
}

interface MediaPlayerInstance {
    /** Shown by the system's media controls (lock screen, car). */
    title: string;
    setItems(items: MediaPlayerItems | null): void;
    setMarkers(list: MediaPlayerMarker[], how?: string | { label?: string; kinds?: MediaPlayerMarkerKind[] }): void;
    focus(): void;
    duration(): number;
    seek(t: number, label?: string | null, cause?: string): number;
}

declare const MediaPlayer: {
    Source: typeof MediaPlayerSource;
    enhance(media: HTMLMediaElement, options?: MediaPlayerOptions): MediaPlayerInstance;
    attach(source: MediaPlayerSource, options: MediaPlayerAttachOptions): MediaPlayerInstance;
    get(media: HTMLMediaElement | MediaPlayerSource): MediaPlayerInstance | null;
};

interface HTMLElementEventMap {
    'media-player:seek': CustomEvent<MediaPlayerSeekDetail>;
}
