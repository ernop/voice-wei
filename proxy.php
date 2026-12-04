<?php
// Same-origin keyless YouTube search, YouTube channel and playlist listing,
// fixed-provider lyrics search, and the webpage/PDF importer shared by Books
// and linked-page music requests. Every network hop is resolved and pinned
// before cURL connects so redirects and DNS rebinding cannot reach private
// hosts.
header('Content-Type: application/json');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$requestMethod = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$isSyncRequest = isset($_GET['sync']);
$isTelemetryRequest = isset($_GET['telemetry']);
if ($isSyncRequest) {
    if ($requestMethod !== 'GET' && $requestMethod !== 'POST') {
        http_response_code(405);
        header('Allow: GET, POST');
        echo json_encode(['error' => 'Only GET and POST requests are accepted for sync']);
        exit;
    }
} elseif ($isTelemetryRequest) {
    if ($requestMethod !== 'GET' && $requestMethod !== 'POST') {
        http_response_code(405);
        header('Allow: GET, POST');
        echo json_encode(['error' => 'Only GET and POST requests are accepted for telemetry']);
        exit;
    }
} elseif ($requestMethod !== 'GET') {
    http_response_code(405);
    header('Allow: GET');
    echo json_encode(['error' => 'Only GET requests are accepted']);
    exit;
}

function publicUrlTarget($url) {
    $parts = parse_url($url);
    if (!$parts || !isset($parts['scheme']) || !isset($parts['host'])) {
        return null;
    }

    $scheme = strtolower($parts['scheme']);
    if ($scheme !== 'http' && $scheme !== 'https') {
        return null;
    }

    if (isset($parts['user']) || isset($parts['pass'])) {
        return null;
    }
    $host = strtolower($parts['host']);
    if ($host === 'localhost' || substr($host, -6) === '.local') {
        return null;
    }

    $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'https' ? 443 : 80);
    if (($scheme === 'https' && $port !== 443) || ($scheme === 'http' && $port !== 80)) {
        return null;
    }
    $ips = gethostbynamel($host);
    if (!$ips || count($ips) === 0) {
        return null;
    }

    foreach ($ips as $ip) {
        if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
            return null;
        }
    }

    return ['host' => $host, 'port' => $port, 'ip' => $ips[0]];
}

function isPublicHttpUrl($url) {
    return publicUrlTarget($url) !== null;
}

// LessWrong and the Alignment Forum serve each post's text in their own HTML,
// so a post (/posts/...) is read from the site itself; their other pages
// (sequences, collections, tags) have no content container the reader
// recognizes and are read from the GreaterWrong mirror. The EA Forum answers
// server requests with a JavaScript challenge (Vercel's security checkpoint,
// seen 2026-11-01), so all of it is read from GreaterWrong's EA mirror.
const FORUM_MIRRORS = [
    'lesswrong.com' => ['mirror' => 'https://www.greaterwrong.com', 'postsReadDirectly' => true],
    'www.lesswrong.com' => ['mirror' => 'https://www.greaterwrong.com', 'postsReadDirectly' => true],
    'alignmentforum.org' => ['mirror' => 'https://www.greaterwrong.com', 'postsReadDirectly' => true],
    'www.alignmentforum.org' => ['mirror' => 'https://www.greaterwrong.com', 'postsReadDirectly' => true],
    'forum.effectivealtruism.org' => ['mirror' => 'https://ea.greaterwrong.com', 'postsReadDirectly' => false],
    'www.forum.effectivealtruism.org' => ['mirror' => 'https://ea.greaterwrong.com', 'postsReadDirectly' => false]
];

function resolveReadablePageUrl($url) {
    $parts = parse_url($url);
    if (!$parts || !isset($parts['host']) || !isset($parts['path'])) {
        return $url;
    }

    $host = strtolower($parts['host']);
    $path = $parts['path'];
    $query = isset($parts['query']) ? '?' . $parts['query'] : '';
    if (($host === 'tvtropes.org' || $host === 'www.tvtropes.org')
        && preg_match('/\/RegionalRiffs?$/i', $path)) {
        return 'https://allthetropes.org/wiki/Regional_Riff';
    }

    if (($host === 'github.com' || $host === 'www.github.com')
        && preg_match('/^\/([^\/]+)\/([^\/]+)\/blob\/(.+\.pdf)$/i', $path, $match)) {
        return 'https://raw.githubusercontent.com/' . $match[1] . '/' . $match[2] . '/' . $match[3];
    }

    $forum = FORUM_MIRRORS[$host] ?? null;
    if ($forum !== null && !($forum['postsReadDirectly'] && strpos($path, '/posts/') === 0)) {
        return $forum['mirror'] . $path . $query;
    }

    return $url;
}

// The default User-Agent names no project or person: the owner does not reveal
// this project to the sites and providers it fetches from (2026-10-23).
const PUBLIC_FETCH_USER_AGENT = 'Mozilla/5.0';

// $options['postJson']: send this JSON body as a POST. A redirect is then an
// error, so the body is never re-sent to wherever a redirect points.
// $options['userAgent']: the User-Agent header, or null to send none.
function requestPublicUrl($url, $accept, $maxBytes, $timeoutSeconds, $options = []) {
    $postJson = $options['postJson'] ?? null;
    $userAgent = array_key_exists('userAgent', $options) ? $options['userAgent'] : PUBLIC_FETCH_USER_AGENT;
    $headers = ['Accept: ' . $accept, 'Accept-Language: en-US,en;q=0.9'];
    if ($postJson !== null) {
        $headers[] = 'Content-Type: application/json';
    }
    $currentUrl = $url;
    for ($redirects = 0; $redirects <= 3; $redirects++) {
        $target = publicUrlTarget($currentUrl);
        if ($target === null) {
            return ['response' => false, 'httpCode' => 0, 'contentType' => '', 'error' => 'URL resolved to a non-public host'];
        }

        $response = '';
        $location = '';
        $tooLarge = false;
        $ch = curl_init();
        curl_setopt_array($ch, [
            CURLOPT_URL => $currentUrl,
            CURLOPT_RETURNTRANSFER => false,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => $timeoutSeconds,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RESOLVE => [
                "{$target['host']}:{$target['port']}:{$target['ip']}"
            ],
            CURLOPT_HEADERFUNCTION => function ($curl, $header) use (&$location, &$tooLarge, $maxBytes) {
                $length = strlen($header);
                if (stripos($header, 'Location:') === 0) {
                    $location = trim(substr($header, 9));
                }
                if (stripos($header, 'Content-Length:') === 0
                    && (int) trim(substr($header, 15)) > $maxBytes) {
                    $tooLarge = true;
                }
                return $length;
            },
            CURLOPT_WRITEFUNCTION => function ($curl, $chunk) use (&$response, &$tooLarge, $maxBytes) {
                if ($tooLarge || strlen($response) + strlen($chunk) > $maxBytes) {
                    $tooLarge = true;
                    return 0;
                }
                $response .= $chunk;
                return strlen($chunk);
            }
        ]);
        if ($userAgent !== null) {
            curl_setopt($ch, CURLOPT_USERAGENT, $userAgent);
        }
        if ($postJson !== null) {
            curl_setopt($ch, CURLOPT_POST, true);
            curl_setopt($ch, CURLOPT_POSTFIELDS, $postJson);
        }

        $ok = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $contentType = curl_getinfo($ch, CURLINFO_CONTENT_TYPE) ?: '';
        $error = curl_error($ch);

        if ($tooLarge) {
            return ['response' => false, 'httpCode' => 413, 'contentType' => $contentType, 'error' => 'Remote content exceeds the import size limit'];
        }
        if ($ok === false) {
            return ['response' => false, 'httpCode' => $httpCode, 'contentType' => $contentType, 'error' => $error];
        }
        if ($httpCode >= 300 && $httpCode < 400) {
            if ($postJson !== null) {
                return ['response' => false, 'httpCode' => $httpCode, 'contentType' => $contentType, 'error' => 'Remote answered a POST with a redirect'];
            }
            if ($location === '') {
                return ['response' => false, 'httpCode' => $httpCode, 'contentType' => $contentType, 'error' => 'Remote redirect had no Location header'];
            }
            $currentUrl = absolutizeUrl($location, $currentUrl);
            continue;
        }

        return [
            'response' => $response,
            'httpCode' => $httpCode,
            'contentType' => $contentType,
            'error' => '',
            'finalUrl' => $currentUrl
        ];
    }

    return ['response' => false, 'httpCode' => 0, 'contentType' => '', 'error' => 'Remote URL exceeded the redirect limit'];
}

function makePageRequest($url) {
    return requestPublicUrl(
        $url,
        'text/html,application/xhtml+xml,text/plain,application/pdf;q=0.9',
        8000000,
        20
    );
}

function makeSearchRequest($url) {
    return requestPublicUrl($url, 'application/json', 2000000, 15);
}

// preg_* report engine failures (backtrack limit, malformed input) as
// false/null. Read as "no match", that silently imported whole page chrome
// or empty text, so page extraction goes through these and fails loudly.
class PageTextExtractionError extends RuntimeException {}

function pregMatchStrict($pattern, $subject, &$matches = null, $flags = 0, $offset = 0) {
    $result = preg_match($pattern, $subject, $matches, $flags, $offset);
    if ($result === false) {
        throw new PageTextExtractionError(preg_last_error_msg() . " in $pattern");
    }
    return $result === 1;
}

function pregReplaceStrict($pattern, $replacement, $subject) {
    $result = preg_replace($pattern, $replacement, $subject);
    if ($result === null) {
        throw new PageTextExtractionError(preg_last_error_msg() . " in $pattern");
    }
    return $result;
}

function extractPageTitle($html) {
    if (pregMatchStrict('/<title[^>]*>(.*?)<\/title>/is', $html, $matches)) {
        return trim(html_entity_decode(strip_tags($matches[1]), ENT_QUOTES | ENT_HTML5, 'UTF-8'));
    }
    return '';
}

// Drop a trailing comment thread (everything from the first comment-section
// marker onward) so reader/listen text and link lists are not polluted by
// reader discussion. No-op when no marker is found.
function stripTrailingComments($source) {
    $pattern = '/<(?:div|section|ol|ul|aside)\b[^>]*(?:id|class)=["\'][^"\']*'
        . '(?:comments?-area|comment-list|commentlist|comment-respond|comment-thread|disqus_thread)/i';
    if (pregMatchStrict($pattern, $source, $matches, PREG_OFFSET_CAPTURE)) {
        return substr($source, 0, $matches[0][1]);
    }
    if (pregMatchStrict('/<[^>]+id=["\']comments["\'][^>]*>/i', $source, $matches, PREG_OFFSET_CAPTURE)) {
        return substr($source, 0, $matches[0][1]);
    }
    return $source;
}

// Readable-content containers, most specific first: the opening tag and where
// its content ends, either at the first of some markers or at the container's
// own matching closing tag. The content is sliced by the offsets these bounded
// patterns find. A lazy capture spanning the whole article exhausted PCRE's
// backtrack limit on megabyte pages (every large Wikipedia article).
// A post body's own markup can carry any class name (LessWrong wraps every
// post in <div class="commentOnSelection">), so a post container ends at its
// matching </div>, not at the first element that looks like a comment section.
const READABLE_CONTAINERS = [
    [
        'start' => '/<div[^>]+id=["\']mw-content-text["\'][^>]*>/i',
        'boundary' => 'markers',
        'end' => '/<div[^>]+class=["\']printfooter|<div[^>]+id=["\']catlinks|<\/main>|<\/body>/i'
    ],
    [
        'start' => '/<article\b[^>]*>/i',
        'boundary' => 'markers',
        'end' => '/<\/article>/i'
    ],
    [
        'start' => '/<div[^>]+class=["\'][^"\']*(?:entry-content|post-content|postcontent|article-content|post-body|markdown-body)[^"\']*["\'][^>]*>/i',
        'boundary' => 'matching-close',
        'tag' => 'div'
    ],
    [
        'start' => '/<div[^>]+class=["\'](?:[^"\']*\s)?entry(?:\s[^"\']*)?["\'][^>]*>/i',
        'boundary' => 'matching-close',
        'tag' => 'div'
    ],
    [
        'start' => '/<main\b[^>]*>/i',
        'boundary' => 'markers',
        'end' => '/<\/main>|<\/body>/i'
    ]
];

// Offset of the closing tag that matches an opened <$tag> whose content starts
// at $contentStart, counting the same tag nested inside it; null when the page
// never closes it.
function matchingCloseOffset($body, $contentStart, $tag) {
    $pattern = '/<(\/?)' . $tag . '\b[^>]*>/i';
    $depth = 1;
    $offset = $contentStart;
    while (pregMatchStrict($pattern, $body, $match, PREG_OFFSET_CAPTURE, $offset)) {
        $depth += $match[1][0] === '/' ? -1 : 1;
        if ($depth === 0) {
            return $match[0][1];
        }
        $offset = $match[0][1] + strlen($match[0][0]);
    }
    return null;
}

// Remove every balanced <$tag ...>...</$tag> block matching $openPattern so
// share widgets and post-metadata footers never pollute text or link lists.
function stripMatchedBlocks($source, $openPattern, $tag) {
    $closeLen = strlen("</$tag>");
    $offset = 0;
    while (pregMatchStrict($openPattern, $source, $match, PREG_OFFSET_CAPTURE, $offset)) {
        $blockStart = $match[0][1];
        $contentStart = $blockStart + strlen($match[0][0]);
        $closeOffset = matchingCloseOffset($source, $contentStart, $tag);
        if ($closeOffset === null) {
            break;
        }
        $source = substr($source, 0, $blockStart) . ' ' . substr($source, $closeOffset + $closeLen);
        $offset = $blockStart + 1;
    }
    return $source;
}

function stripPostChrome($source) {
    $source = stripMatchedBlocks(
        $source,
        '/<div\b[^>]*class=["\'][^"\']*(?:really_simple_share|sharedaddy|jp-relatedposts)[^"\']*["\'][^>]*>/i',
        'div'
    );
    $source = stripMatchedBlocks(
        $source,
        '/<p\b[^>]*class=["\'][^"\']*\bpostmetadata\b[^"\']*["\'][^>]*>/i',
        'p'
    );
    return $source;
}

function readableSource($body) {
    return stripPostChrome(stripTrailingComments(narrowToReadable($body)));
}

function narrowToReadable($body) {
    foreach (READABLE_CONTAINERS as $container) {
        if (!pregMatchStrict($container['start'], $body, $start, PREG_OFFSET_CAPTURE)) {
            continue;
        }
        $contentStart = $start[0][1] + strlen($start[0][0]);
        if ($container['boundary'] === 'matching-close') {
            $contentEnd = matchingCloseOffset($body, $contentStart, $container['tag']);
        } else {
            $contentEnd = pregMatchStrict($container['end'], $body, $end, PREG_OFFSET_CAPTURE, $contentStart)
                ? $end[0][1]
                : null;
        }
        if ($contentEnd === null) {
            continue;
        }
        return substr($body, $contentStart, $contentEnd - $contentStart);
    }
    return $body;
}

// Markup rarely has whitespace between adjacent cells or list items, so
// stripping tags alone fused tracklist rows ('Buckingham2:432."Dreams"').
// Boundaries become marks first: cells a tab, rows/items/<br> a line break,
// blocks a paragraph break (the marks are control bytes absent from text).
const READABLE_CELL_TAGS = '/<\/?(?:td|th)\b[^>]*>/i';
const READABLE_LINE_TAGS = '/<br\b[^>]*>|<\/?(?:li|tr|dt|dd|caption|figcaption|summary|legend|option)\b[^>]*>/i';
const READABLE_BLOCK_TAGS = '/<\/?(?:p|div|h[1-6]|ul|ol|dl|table|thead|tbody|tfoot|blockquote|pre|section|article|header|footer|aside|nav|figure|main|hr|address|details|form|fieldset)\b[^>]*>/i';
const LINE_BREAK_MARK = "\x01";
const BLOCK_BREAK_MARK = "\x02";

function extractReadableText($body) {
    $source = readableSource($body);
    $text = pregReplaceStrict('/<(script|style|svg|noscript|template)\b[^>]*>.*?<\/\1>/is', ' ', $source);
    $text = pregReplaceStrict('/<!--.*?-->/s', ' ', $text);
    // Newlines inside HTML source render as spaces; only tags break lines.
    $text = pregReplaceStrict('/[ \t\r\n\f]+/', ' ', $text);
    $text = pregReplaceStrict(READABLE_CELL_TAGS, "\t", $text);
    $text = pregReplaceStrict(READABLE_LINE_TAGS, LINE_BREAK_MARK, $text);
    $text = pregReplaceStrict(READABLE_BLOCK_TAGS, BLOCK_BREAK_MARK, $text);
    $text = html_entity_decode(strip_tags($text), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    return normalizeReadableWhitespace($text);
}

// Plain-text pages keep their own lines; blank lines separate paragraphs.
function extractPlainText($body) {
    $text = pregReplaceStrict('/\r\n?/', "\n", $body);
    $text = pregReplaceStrict('/\n[ \t]*\n[ \t\n]*/', BLOCK_BREAK_MARK, $text);
    return normalizeReadableWhitespace(str_replace("\n", LINE_BREAK_MARK, $text));
}

// One line per row, item, or line break; a tab between cells; one blank line
// between blocks. Adjacent boundaries merge to the strongest one rather than
// stacking (a closing </li> plus the next <li> is still one line break).
function normalizeReadableWhitespace($text) {
    $text = str_replace("\xC2\xA0", ' ', $text);
    $text = pregReplaceStrict('/[ \t]*\t[ \t]*/', "\t", $text);
    $text = pregReplaceStrict('/ {2,}/', ' ', $text);
    $text = pregReplaceStrict('/[ \t\x01\x02]*\x02[ \t\x01\x02]*/', "\n\n", $text);
    $text = pregReplaceStrict('/[ \t\x01]*\x01[ \t\x01]*/', "\n", $text);
    return trim($text);
}

// Longest prefix of at most $maxBytes that does not split a UTF-8 character
// (a split character makes json_encode fail and the answer come back empty).
function utf8Prefix($text, $maxBytes) {
    if (strlen($text) <= $maxBytes) {
        return $text;
    }
    $cut = $maxBytes;
    while ($cut > 0 && (ord($text[$cut]) & 0xC0) === 0x80) {
        $cut--;
    }
    return substr($text, 0, $cut);
}

// Resolve a possibly-relative href against the page URL it was found on.
function absolutizeUrl($href, $baseUrl) {
    $href = trim($href);
    if ($href === '') {
        return '';
    }
    if (preg_match('/^[a-zA-Z][a-zA-Z0-9+.\-]*:\/\//', $href)) {
        return $href;
    }
    if (substr($href, 0, 2) === '//') {
        $base = parse_url($baseUrl);
        $scheme = isset($base['scheme']) ? $base['scheme'] : 'https';
        return $scheme . ':' . $href;
    }

    $base = parse_url($baseUrl);
    if (!$base || !isset($base['scheme']) || !isset($base['host'])) {
        return '';
    }
    $origin = $base['scheme'] . '://' . $base['host'] . (isset($base['port']) ? ':' . $base['port'] : '');

    if ($href[0] === '/') {
        return $origin . $href;
    }

    $basePath = isset($base['path']) ? $base['path'] : '/';
    $dir = substr($basePath, -1) === '/' ? $basePath : substr($basePath, 0, strrpos($basePath, '/') + 1);
    if ($dir === '') {
        $dir = '/';
    }

    $combined = $dir . $href;
    $segments = [];
    foreach (explode('/', $combined) as $segment) {
        if ($segment === '' || $segment === '.') {
            continue;
        }
        if ($segment === '..') {
            array_pop($segments);
            continue;
        }
        $segments[] = $segment;
    }
    return $origin . '/' . implode('/', $segments);
}

// Pull outbound links (with their visible text) from a page's main content,
// skipping site chrome so the list reads like a table of readings.
function extractOutboundLinks($body, $baseUrl) {
    $source = readableSource($body);
    $source = pregReplaceStrict('/<(script|style|svg|noscript|template)\b[^>]*>.*?<\/\1>/is', ' ', $source);
    $source = pregReplaceStrict('/<(nav|header|footer)\b[^>]*>.*?<\/\1>/is', ' ', $source);

    $linkPattern = '/<a\b[^>]*\bhref=["\']([^"\']+)["\'][^>]*>(.*?)<\/a>/is';
    $found = preg_match_all($linkPattern, $source, $matches, PREG_SET_ORDER);
    if ($found === false) {
        throw new PageTextExtractionError(preg_last_error_msg() . " in $linkPattern");
    }
    if ($found === 0) {
        return [];
    }

    $links = [];
    $seen = [];
    foreach ($matches as $match) {
        $href = html_entity_decode($match[1], ENT_QUOTES | ENT_HTML5, 'UTF-8');
        if ($href === '' || $href[0] === '#' || stripos($href, 'javascript:') === 0
            || stripos($href, 'mailto:') === 0 || stripos($href, 'tel:') === 0) {
            continue;
        }
        $resolved = absolutizeUrl($href, $baseUrl);
        if ($resolved === '' || !preg_match('/^https?:\/\//i', $resolved)) {
            continue;
        }
        $canonical = strtok($resolved, '#');
        if ($canonical === false || $canonical === '' || $canonical === $baseUrl) {
            continue;
        }
        if (isset($seen[$canonical])) {
            continue;
        }
        $seen[$canonical] = true;

        $text = pregReplaceStrict('/<[^>]+>/', ' ', $match[2]);
        $text = html_entity_decode($text, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $text = trim(pregReplaceStrict('/\s+/', ' ', $text));
        $text = utf8Prefix($text, 300);

        $links[] = ['text' => $text, 'url' => $canonical];
        if (count($links) >= 400) {
            break;
        }
    }
    return $links;
}

const STRUCTURED_DATA_MAX_BYTES = 1000000;

// The page's JSON-LD blocks, parsed, in page order. Music pages often carry
// their tracklist only here (Apple Music renders its song list client-side),
// so the importer passes the blocks through and each client takes what it
// can use. A block that is not valid JSON carries no data and is skipped.
function extractStructuredData($body) {
    $pattern = '/<script\b[^>]*\btype=["\']application\/ld\+json["\'][^>]*>(.*?)<\/script>/is';
    $found = preg_match_all($pattern, $body, $matches);
    if ($found === false) {
        throw new PageTextExtractionError(preg_last_error_msg() . " in $pattern");
    }
    $blocks = [];
    $bytes = 0;
    foreach ($matches[1] as $raw) {
        $bytes += strlen($raw);
        if ($bytes > STRUCTURED_DATA_MAX_BYTES) {
            break;
        }
        $decoded = json_decode(trim($raw));
        if ($decoded !== null) {
            $blocks[] = $decoded;
        }
    }
    return $blocks;
}

const READABLE_TEXT_MAX_BYTES = 800000;

// The readUrl answer for a fetched page that is not a PDF:
// [HTTP status, JSON-ready body].
function readablePageAnswer($url, $requestedUrl, $contentType, $body) {
    $isPlainText = stripos($contentType, 'text/plain') !== false;
    try {
        $title = $isPlainText ? '' : extractPageTitle($body);
        $text = $isPlainText ? extractPlainText($body) : extractReadableText($body);
        $links = $isPlainText ? [] : extractOutboundLinks($body, $url);
        $structuredData = $isPlainText ? [] : extractStructuredData($body);
    } catch (PageTextExtractionError $error) {
        return [500, ['error' => "Could not extract readable text from $url: {$error->getMessage()}"]];
    }

    $originalCharCount = strlen($text);
    $truncated = $originalCharCount > READABLE_TEXT_MAX_BYTES;
    $text = utf8Prefix($text, READABLE_TEXT_MAX_BYTES);
    if ($text === '') {
        return [422, ['error' => 'No readable text found on linked page']];
    }

    return [200, [
        'url' => $url,
        'requestedUrl' => $requestedUrl,
        'title' => $title,
        'text' => $text,
        'charCount' => strlen($text),
        'originalCharCount' => $originalCharCount,
        'truncated' => $truncated,
        'contentType' => $contentType,
        'links' => $links,
        'structuredData' => $structuredData
    ]];
}

// ---------------- YouTube channel and playlist listing ----------------
// proxy.php?youtube=... lists a channel's uploads, releases, and playlists so
// the Lyrics page can load them in bulk. The browser names a channel, a
// playlist, or a next-page token; the outbound host is always
// www.youtube.com (the keyless API youtube.com's own pages call), so this
// mode adds no general-purpose fetch. Requests carry no User-Agent, cookie,
// or other header that could identify this site or its user.
//
// Answers are cached here for every browser, and every outbound call spends
// one shared budget. YouTube publishes no limit for this API, so the budget
// is a politeness cap: a call past it is refused (HTTP 429 naming the wait),
// never queued or retried.
const YOUTUBE_API_BASE = 'https://www.youtube.com/youtubei/v1/';
// The web client version youtube.com reported on 2026-10-07. Once YouTube
// stops accepting it, every call fails loudly; update it then.
const YOUTUBE_CLIENT_CONTEXT = [
    'client' => ['clientName' => 'WEB', 'clientVersion' => '2.20261007.01.00', 'hl' => 'en', 'gl' => 'US']
];
// Channel tab selectors exactly as YouTube's own link resolver issues them.
const YOUTUBE_TAB_PARAMS = [
    'playlists' => 'EglwbGF5bGlzdHO4AQCSAwDyBgQKAkIA',
    'releases' => 'EghyZWxlYXNlc7gBAJIDAPIGBQoDsgEA'
];
const YOUTUBE_RESPONSE_MAX_BYTES = 6000000; // a 100-video page is about 1.3 MB
const YOUTUBE_TIMEOUT_SECONDS = 20;
// Part of every cache key: bump it whenever an answer's shape changes, so an
// answer cached in the old shape is never served.
const YOUTUBE_CACHE_VERSION = 1;
// Uploads and playlists can change at any moment; the channel a link names
// almost never does.
const YOUTUBE_LISTING_TTL_SECONDS = 21600; // 6 hours
const YOUTUBE_RESOLVE_TTL_SECONDS = 2592000; // 30 days
// Outbound calls allowed per window (window seconds => calls), across all
// browsers. Opening a channel costs up to three calls; Load all, up to ten.
const YOUTUBE_BUDGET = [60 => 30, 3600 => 300];
const YOUTUBE_CHANNEL_ID = '/^UC[A-Za-z0-9_-]{22}$/';
const YOUTUBE_PLAYLIST_ID = '/^[A-Za-z0-9_-]{2,64}$/';
const YOUTUBE_PAGE_TOKEN = '/^[A-Za-z0-9_%=+\/-]{16,4000}$/';

class YouTubeListingError extends RuntimeException {
    public $status;
    public $retryAfterSeconds;

    public function __construct($status, $message, $retryAfterSeconds = 0) {
        parent::__construct($message);
        $this->status = $status;
        $this->retryAfterSeconds = $retryAfterSeconds;
    }
}

// Cache entries and the budget live in the system temp directory, the one
// place the PHP pool may write besides the site (open_basedir).
function youtubeStateDir() {
    $dir = sys_get_temp_dir() . '/voice-wei-youtube';
    if (!is_dir($dir) && !mkdir($dir, 0700) && !is_dir($dir)) {
        throw new YouTubeListingError(500, "Cannot create the YouTube listing cache at $dir");
    }
    return $dir;
}

// Entry names carry their lifetime so the sweep can expire them.
function youtubeCachePath($key, $ttlSeconds) {
    return youtubeStateDir() . "/cache-$ttlSeconds-" . hash('sha256', YOUTUBE_CACHE_VERSION . "|$key") . '.json';
}

// The answer stored under $key while it is younger than $ttlSeconds;
// otherwise $fetch() supplies it, and it is stored for every later request.
function youtubeCached($key, $ttlSeconds, callable $fetch) {
    $path = youtubeCachePath($key, $ttlSeconds);
    if (is_file($path) && time() - filemtime($path) < $ttlSeconds) {
        $cached = json_decode((string) file_get_contents($path), true);
        if (is_array($cached)) {
            return $cached;
        }
    }
    $answer = $fetch();
    $temp = "$path." . bin2hex(random_bytes(6)) . '.tmp';
    if (file_put_contents($temp, json_encode($answer)) === false || !rename($temp, $path)) {
        throw new YouTubeListingError(500, 'Cannot write the YouTube listing cache');
    }
    youtubeSweepCache(time());
    return $answer;
}

// Expired entries, and temp files a crashed write left behind, are deleted
// at most once a day, by the first cache write that finds the stamp a day old.
function youtubeSweepCache($now) {
    $dir = youtubeStateDir();
    $stamp = "$dir/sweep-stamp";
    if (is_file($stamp) && $now - filemtime($stamp) < 86400) {
        return;
    }
    touch($stamp);
    foreach (glob("$dir/cache-*") ?: [] as $file) {
        $lifetime = preg_match('/\/cache-(\d+)-[0-9a-f]{64}\.json$/', $file, $match) ? (int) $match[1] : 3600;
        if (is_file($file) && $now - filemtime($file) >= $lifetime) {
            unlink($file);
        }
    }
}

// Fixed windows, each counting the calls since it opened. A call is refused
// while any window is full; the wait is until the fullest one closes.
function youtubeBudgetDecision($state, $now) {
    $windows = [];
    $waitSeconds = 0;
    foreach (YOUTUBE_BUDGET as $seconds => $limit) {
        $window = $state[$seconds] ?? null;
        if (!is_array($window) || $now - $window['start'] >= $seconds) {
            $window = ['start' => $now, 'calls' => 0];
        }
        if ($window['calls'] >= $limit) {
            $waitSeconds = max($waitSeconds, $window['start'] + $seconds - $now);
        }
        $windows[$seconds] = $window;
    }
    if ($waitSeconds > 0) {
        return ['allowed' => false, 'state' => $state, 'waitSeconds' => $waitSeconds];
    }
    foreach ($windows as $seconds => $window) {
        $windows[$seconds]['calls']++;
    }
    return ['allowed' => true, 'state' => $windows, 'waitSeconds' => 0];
}

// Counts one outbound call against the shared budget (the file lock makes
// concurrent PHP workers take turns), or refuses it with the wait.
function youtubeSpendBudget() {
    $handle = fopen(youtubeStateDir() . '/budget.json', 'c+');
    if ($handle === false || !flock($handle, LOCK_EX)) {
        throw new YouTubeListingError(500, 'Cannot open the YouTube request budget');
    }
    $state = json_decode((string) stream_get_contents($handle), true);
    $decision = youtubeBudgetDecision(is_array($state) ? $state : [], time());
    if ($decision['allowed']) {
        ftruncate($handle, 0);
        rewind($handle);
        fwrite($handle, json_encode($decision['state']));
        fflush($handle);
    }
    flock($handle, LOCK_UN);
    fclose($handle);
    if (!$decision['allowed']) {
        throw new YouTubeListingError(
            429,
            "This site's YouTube request budget is used up; try again in {$decision['waitSeconds']} seconds",
            $decision['waitSeconds']
        );
    }
}

// One budgeted call to YouTube's web API. YouTube answers 400 or 404 when it
// does not know what was named; $missing says what that was.
function youtubeApi($endpoint, $body, $missing) {
    youtubeSpendBudget();
    $result = requestPublicUrl(
        YOUTUBE_API_BASE . $endpoint . '?prettyPrint=false',
        'application/json',
        YOUTUBE_RESPONSE_MAX_BYTES,
        YOUTUBE_TIMEOUT_SECONDS,
        ['postJson' => json_encode(['context' => YOUTUBE_CLIENT_CONTEXT] + $body), 'userAgent' => null]
    );
    $status = $result['httpCode'];
    $data = $result['response'] === false ? null : json_decode($result['response'], true);
    if ($status === 400 || $status === 404) {
        $said = $data['error']['message'] ?? "HTTP $status";
        throw new YouTubeListingError(404, "$missing (YouTube said: $said)");
    }
    if ($status !== 200 || !is_array($data)) {
        $detail = $result['error'] ?: "HTTP $status";
        throw new YouTubeListingError(502, "YouTube did not answer $endpoint: $detail");
    }
    return $data;
}

// Every value stored under $key anywhere inside $node, depth first.
function youtubeFindAll($node, $key, &$found = []) {
    if (is_array($node)) {
        foreach ($node as $childKey => $child) {
            if ($childKey === $key) {
                $found[] = $child;
            }
            youtubeFindAll($child, $key, $found);
        }
    }
    return $found;
}

function youtubeRunsText($node) {
    $text = '';
    foreach ($node['runs'] ?? [] as $run) {
        $text .= (string) ($run['text'] ?? '');
    }
    return $text;
}

// "19,452 videos" -> 19452, "No videos" -> 0, anything else -> null.
function youtubeCount($text) {
    if (preg_match('/\d[\d,]*/', $text, $match)) {
        return (int) str_replace(',', '', $match[0]);
    }
    return stripos($text, 'no ') === 0 ? 0 : null;
}

// One video from a lockup, or null for anything that is not a playable
// video (playlists, shelves, malformed entries).
function youtubeVideoItem($lockup) {
    $videoId = $lockup['contentId'] ?? '';
    if (($lockup['contentType'] ?? '') !== 'LOCKUP_CONTENT_TYPE_VIDEO'
        || !is_string($videoId) || !preg_match('/^[A-Za-z0-9_-]{11}$/', $videoId)) {
        return null;
    }
    $meta = $lockup['metadata']['lockupMetadataViewModel'] ?? [];
    $rows = $meta['metadata']['contentMetadataViewModel']['metadataRows'] ?? [];
    $duration = '';
    foreach (youtubeFindAll($lockup['contentImage'] ?? [], 'thumbnailBadgeViewModel') as $badge) {
        $text = (string) ($badge['text'] ?? '');
        if (preg_match('/^\d+(?::\d\d){1,2}$/', $text)) {
            $duration = $text;
            break;
        }
    }
    return [
        'videoId' => $videoId,
        'title' => (string) ($meta['title']['content'] ?? ''),
        'channelTitle' => (string) ($rows[0]['metadataParts'][0]['text']['content'] ?? ''),
        'duration' => $duration,
        'published' => (string) ($rows[1]['metadataParts'][1]['text']['content'] ?? '')
    ];
}

// One playlist: a channel playlist (a lockup) or a release (a
// playlistRenderer), or null for anything else.
function youtubePlaylistItem($entry) {
    if (isset($entry['playlistRenderer'])) {
        $renderer = $entry['playlistRenderer'];
        $playlistId = (string) ($renderer['playlistId'] ?? '');
        $title = (string) ($renderer['title']['simpleText'] ?? '');
        $videoCount = isset($renderer['videoCount']) ? (int) $renderer['videoCount'] : null;
    } elseif (($entry['lockupViewModel']['contentType'] ?? '') === 'LOCKUP_CONTENT_TYPE_PLAYLIST') {
        $lockup = $entry['lockupViewModel'];
        $playlistId = (string) ($lockup['contentId'] ?? '');
        $title = (string) ($lockup['metadata']['lockupMetadataViewModel']['title']['content'] ?? '');
        $videoCount = null;
        foreach (youtubeFindAll($lockup['contentImage'] ?? [], 'thumbnailBadgeViewModel') as $badge) {
            if (preg_match('/^[\d,]+ videos?$/', (string) ($badge['text'] ?? ''))) {
                $videoCount = youtubeCount($badge['text']);
                break;
            }
        }
    } else {
        return null;
    }
    if (!preg_match(YOUTUBE_PLAYLIST_ID, $playlistId)) {
        return null;
    }
    return ['playlistId' => $playlistId, 'title' => $title, 'videoCount' => $videoCount];
}

// The array holding a listing's items. Playlist pages, channel grids, and
// next-page answers keep their items, then the next-page token, in one
// array. The other tokens in a response (channel header panels, the
// recommendations YouTube appends to short playlists) load unrelated lists,
// so only this array is read.
function youtubeItemArray($node) {
    if (!is_array($node)) {
        return null;
    }
    if (array_is_list($node)) {
        foreach ($node as $entry) {
            if (isset($entry['lockupViewModel']) || isset($entry['playlistRenderer']) || isset($entry['richItemRenderer'])) {
                return $node;
            }
        }
    }
    foreach ($node as $child) {
        $found = youtubeItemArray($child);
        if ($found !== null) {
            return $found;
        }
    }
    return null;
}

function youtubeContinuationToken($node) {
    if (!is_array($node)) {
        return null;
    }
    if (is_string($node['continuationCommand']['token'] ?? null)) {
        return $node['continuationCommand']['token'];
    }
    foreach ($node as $child) {
        $token = youtubeContinuationToken($child);
        if ($token !== null) {
            return $token;
        }
    }
    return null;
}

// Videos, playlists, and the next-page token from one item array. Channel
// grids end in a continuationItemRenderer, playlist pages in a
// continuationItemViewModel. Entries none of which can be read mean
// YouTube changed its format, which is reported rather than shown as an
// empty list.
function youtubeListing($items) {
    $listing = ['videos' => [], 'playlists' => [], 'continuation' => null];
    $entries = 0;
    foreach ($items ?? [] as $entry) {
        $holder = $entry['continuationItemRenderer'] ?? $entry['continuationItemViewModel'] ?? null;
        if ($holder !== null) {
            $listing['continuation'] = youtubeContinuationToken($holder);
            continue;
        }
        $entries++;
        $entry = $entry['richItemRenderer']['content'] ?? $entry;
        $video = isset($entry['lockupViewModel']) ? youtubeVideoItem($entry['lockupViewModel']) : null;
        if ($video !== null) {
            $listing['videos'][] = $video;
            continue;
        }
        $playlist = youtubePlaylistItem($entry);
        if ($playlist !== null) {
            $listing['playlists'][] = $playlist;
        }
    }
    if ($entries > 0 && !$listing['videos'] && !$listing['playlists']) {
        throw new YouTubeListingError(502, "YouTube's list format changed: none of its $entries entries could be read");
    }
    return $listing;
}

function youtubeSelectedTab($response) {
    foreach ($response['contents']['twoColumnBrowseResultsRenderer']['tabs'] ?? [] as $tab) {
        if (($tab['tabRenderer']['selected'] ?? false) === true) {
            return $tab['tabRenderer'];
        }
    }
    throw new YouTubeListingError(502, "YouTube's answer held no list (it may be private or removed)");
}

// The last path segment a channel tab links to: "videos", "playlists", ...
function youtubeTabPath($tab) {
    $url = (string) ($tab['endpoint']['commandMetadata']['webCommandMetadata']['url'] ?? '');
    return substr($url, strrpos($url, '/') + 1);
}

// A channel answer: identity, the sections it has, and its first page of
// playlists. A channel's long-form uploads, most popular uploads, and past
// live streams are playlists whose ids replace the channel id's UC prefix.
function youtubeChannelPage($response) {
    $metadata = $response['metadata']['channelMetadataRenderer'] ?? [];
    $channelId = (string) ($metadata['externalId'] ?? '');
    if (!preg_match(YOUTUBE_CHANNEL_ID, $channelId)) {
        throw new YouTubeListingError(502, "YouTube's channel answer had no channel id");
    }
    $tabs = array_map(
        fn($tab) => youtubeTabPath($tab['tabRenderer'] ?? []),
        $response['contents']['twoColumnBrowseResultsRenderer']['tabs'] ?? []
    );
    $uploads = substr($channelId, 2);
    $sections = [];
    if (in_array('videos', $tabs, true)) {
        $sections[] = ['key' => 'videos', 'title' => 'Videos', 'playlistId' => "UULF$uploads"];
        $sections[] = ['key' => 'popular', 'title' => 'Popular', 'playlistId' => "UULP$uploads"];
    }
    if (in_array('streams', $tabs, true)) {
        $sections[] = ['key' => 'live', 'title' => 'Live', 'playlistId' => "UULV$uploads"];
    }
    if (in_array('releases', $tabs, true)) {
        $sections[] = ['key' => 'releases', 'title' => 'Releases'];
    }
    $listing = ['playlists' => [], 'continuation' => null];
    if (in_array('playlists', $tabs, true)) {
        $sections[] = ['key' => 'playlists', 'title' => 'Playlists'];
        $selected = youtubeSelectedTab($response);
        if (youtubeTabPath($selected) === 'playlists') {
            $listing = youtubeListing(youtubeItemArray($selected['content'] ?? []));
        }
    }
    $vanityUrl = (string) ($metadata['vanityChannelUrl'] ?? '');
    return [
        'channel' => [
            'id' => $channelId,
            'title' => (string) ($metadata['title'] ?? ''),
            'handle' => preg_match('~/(@[^/]+)$~', $vanityUrl, $match) ? rawurldecode($match[1]) : ''
        ],
        'sections' => $sections,
        'playlists' => $listing['playlists'],
        'continuation' => $listing['continuation']
    ];
}

// A channel's Releases tab: albums, EPs, and singles, each a playlist.
function youtubeReleasesPage($response) {
    $selected = youtubeSelectedTab($response);
    if (youtubeTabPath($selected) !== 'releases') {
        return ['playlists' => [], 'continuation' => null];
    }
    $listing = youtubeListing(youtubeItemArray($selected['content'] ?? []));
    return ['playlists' => $listing['playlists'], 'continuation' => $listing['continuation']];
}

// Who a playlist belongs to. A channel's playlist names the channel in the
// sidebar; an album (OLAK...) belongs to no channel, and its header
// subtitle names the artist instead ("Fleet Foxes • Album").
function youtubePlaylistOwner($response) {
    $owner = youtubeFindAll($response['sidebar'] ?? [], 'videoOwnerRenderer')[0] ?? null;
    if ($owner !== null) {
        return youtubeRunsText($owner['title'] ?? []);
    }
    $subtitle = (string) ($response['header']['playlistHeaderRenderer']['subtitle']['simpleText'] ?? '');
    return preg_match('/^(.+) \x{2022} Album$/u', $subtitle, $match) ? $match[1] : '';
}

// One playlist's first page. The sidebar carries the count in both of
// YouTube's playlist header formats.
function youtubePlaylistPage($response) {
    $listing = youtubeListing(youtubeItemArray(youtubeSelectedTab($response)['content'] ?? []));
    $primary = youtubeFindAll($response['sidebar'] ?? [], 'playlistSidebarPrimaryInfoRenderer')[0] ?? [];
    return [
        'playlist' => [
            'title' => (string) ($response['metadata']['playlistMetadataRenderer']['title'] ?? ''),
            'ownerTitle' => youtubePlaylistOwner($response),
            'videoCount' => youtubeCount(youtubeRunsText($primary['stats'][0] ?? []))
        ],
        'videos' => $listing['videos'],
        'continuation' => $listing['continuation']
    ];
}

// The page a next-page token names (videos or playlists, by list).
function youtubeNextPage($response) {
    foreach ($response['onResponseReceivedActions'] ?? [] as $action) {
        if (isset($action['appendContinuationItemsAction'])) {
            return youtubeListing($action['appendContinuationItemsAction']['continuationItems'] ?? []);
        }
    }
    throw new YouTubeListingError(502, "YouTube's next-page answer had no items");
}

// A channel link reduced to its channel part on www.youtube.com (any tab or
// query dropped), or null when the link names no channel.
function youtubeChannelUrl($url) {
    $parts = parse_url($url);
    if (!is_array($parts)
        || !in_array(strtolower($parts['scheme'] ?? ''), ['http', 'https'], true)
        || !in_array(strtolower($parts['host'] ?? ''), ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'], true)
        || !preg_match('~^/(@[^/]+|(?:channel|c|user)/[^/]+)~', $parts['path'] ?? '', $match)) {
        return null;
    }
    return 'https://www.youtube.com/' . $match[1];
}

function youtubeResolveChannelId($channelUrl) {
    if (preg_match('~/channel/(UC[A-Za-z0-9_-]{22})$~', $channelUrl, $match)) {
        return $match[1];
    }
    $answer = youtubeCached("resolve|$channelUrl", YOUTUBE_RESOLVE_TTL_SECONDS, function () use ($channelUrl) {
        $response = youtubeApi('navigation/resolve_url', ['url' => $channelUrl], "No YouTube channel at $channelUrl");
        $channelId = (string) ($response['endpoint']['browseEndpoint']['browseId'] ?? '');
        if (!preg_match(YOUTUBE_CHANNEL_ID, $channelId)) {
            throw new YouTubeListingError(404, "No YouTube channel at $channelUrl");
        }
        return ['channelId' => $channelId];
    });
    return $answer['channelId'];
}

// The answer to one youtube= request. Everything is validated before any
// cache, budget, or network work.
function youtubeListingAnswer($params) {
    foreach (['youtube', 'id', 'url', 'token'] as $name) {
        if (isset($params[$name]) && (!is_string($params[$name]) || strlen($params[$name]) > 4000)) {
            throw new YouTubeListingError(400, "The $name parameter must be text of at most 4000 characters");
        }
    }
    $id = trim($params['id'] ?? '');
    switch ($params['youtube'] ?? '') {
        case 'channel':
            if ($id === '') {
                $channelUrl = youtubeChannelUrl(trim($params['url'] ?? ''));
                if ($channelUrl === null) {
                    throw new YouTubeListingError(400, 'Not a YouTube channel link');
                }
                $id = youtubeResolveChannelId($channelUrl);
            }
            if (!preg_match(YOUTUBE_CHANNEL_ID, $id)) {
                throw new YouTubeListingError(400, 'Not a YouTube channel id');
            }
            return youtubeCached("channel|$id", YOUTUBE_LISTING_TTL_SECONDS, fn() => youtubeChannelPage(
                youtubeApi('browse', ['browseId' => $id, 'params' => YOUTUBE_TAB_PARAMS['playlists']], "No YouTube channel $id")
            ));
        case 'releases':
            if (!preg_match(YOUTUBE_CHANNEL_ID, $id)) {
                throw new YouTubeListingError(400, 'Not a YouTube channel id');
            }
            return youtubeCached("releases|$id", YOUTUBE_LISTING_TTL_SECONDS, fn() => youtubeReleasesPage(
                youtubeApi('browse', ['browseId' => $id, 'params' => YOUTUBE_TAB_PARAMS['releases']], "No YouTube channel $id")
            ));
        case 'playlist':
            if (!preg_match(YOUTUBE_PLAYLIST_ID, $id)) {
                throw new YouTubeListingError(400, 'Not a YouTube playlist id');
            }
            return youtubeCached("playlist|$id", YOUTUBE_LISTING_TTL_SECONDS, fn() => youtubePlaylistPage(
                youtubeApi('browse', ['browseId' => "VL$id"], "No YouTube playlist $id")
            ));
        case 'more':
            $token = trim($params['token'] ?? '');
            if (!preg_match(YOUTUBE_PAGE_TOKEN, $token)) {
                throw new YouTubeListingError(400, 'Not a YouTube next-page token');
            }
            return youtubeCached("more|$token", YOUTUBE_LISTING_TTL_SECONDS, fn() => youtubeNextPage(
                youtubeApi('browse', ['continuation' => $token], 'YouTube no longer accepts this next-page token; reopen the list')
            ));
    }
    throw new YouTubeListingError(400, 'Unknown YouTube operation (use channel, releases, playlist, or more)');
}

// ---------------- Flat asynchronous telemetry & server logging ----------------
// Client interaction/goal/error batches (POST proxy.php?telemetry=1) and
// server-side route/error diagnostics append to shared/telemetry.jsonl
// (outside webroot in the releases layout, or system temp dir locally).
// Reading over HTTP (GET proxy.php?telemetry=read) uses shared/sync-auth.json.
const TELEMETRY_MAX_BODY_BYTES = 65536;
const TELEMETRY_MAX_EVENTS_PER_BATCH = 50;
const TELEMETRY_MAX_FILE_BYTES = 20971520; // 20 MiB
const TELEMETRY_MAX_STRING_CHARS = 500;
const TELEMETRY_MAX_DEPTH = 4;
const TELEMETRY_MAX_KEYS = 40;
const TELEMETRY_READ_DEFAULT_LIMIT = 200;
const TELEMETRY_READ_MAX_LIMIT = 1000;
const TELEMETRY_READ_TAIL_BYTES = 4194304; // 4 MiB per file tail scan

function telemetryStorageDir($scriptDir = __DIR__) {
    $shared = syncSharedDirectory($scriptDir);
    if ($shared !== null) {
        return $shared;
    }
    $dir = rtrim(sys_get_temp_dir(), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'voice-wei-telemetry';
    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
    }
    return is_dir($dir) ? $dir : null;
}

function telemetryUtcIso() {
    $now = microtime(true);
    $secs = (int) floor($now);
    $ms = (int) round(($now - $secs) * 1000);
    if ($ms >= 1000) {
        $secs += 1;
        $ms = 0;
    }
    return gmdate('Y-m-d\TH:i:s', $secs) . sprintf('.%03dZ', $ms);
}

function telemetryUrlHost($url) {
    $host = @parse_url((string) $url, PHP_URL_HOST);
    return is_string($host) ? strtolower($host) : '';
}

function telemetrySanitizeString($value, $maxLen = TELEMETRY_MAX_STRING_CHARS) {
    $str = (string) $value;
    $str = preg_replace(
        '/\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})|Bearer\s+[A-Za-z0-9._~+\/-]+=*/i',
        '[redacted]',
        $str
    );
    if ($str === null) {
        return '';
    }
    if (strlen($str) > $maxLen) {
        return substr($str, 0, max(0, $maxLen - 3)) . '...';
    }
    return $str;
}

function telemetryIsSensitiveKey($key) {
    return preg_match('/(?:api[_-]?key|token|secret|password|passphrase|authorization|cookie|credential)/i', (string) $key) === 1;
}

function telemetrySanitizeValue($value, $depth = 0) {
    if ($value === null || is_bool($value) || is_int($value)) {
        return $value;
    }
    if (is_float($value)) {
        return is_finite($value) ? $value : null;
    }
    if (is_string($value)) {
        return telemetrySanitizeString($value);
    }
    if (!is_array($value)) {
        return null;
    }
    if ($depth >= TELEMETRY_MAX_DEPTH) {
        return '[truncated]';
    }
    $isList = array_is_list($value);
    $out = [];
    $count = 0;
    foreach ($value as $k => $v) {
        if ($count >= TELEMETRY_MAX_KEYS) {
            break;
        }
        $count++;
        if ($isList) {
            $out[] = telemetrySanitizeValue($v, $depth + 1);
        } else {
            $safeKey = telemetrySanitizeString((string) $k, 64);
            if ($safeKey === '') {
                continue;
            }
            $out[$safeKey] = telemetryIsSensitiveKey($safeKey)
                ? '[redacted]'
                : telemetrySanitizeValue($v, $depth + 1);
        }
    }
    return $out;
}

function telemetryAppendLines($lines, $scriptDir = __DIR__, $maxFileBytes = TELEMETRY_MAX_FILE_BYTES) {
    if (!is_array($lines) || count($lines) === 0) {
        return false;
    }
    $dir = telemetryStorageDir($scriptDir);
    if ($dir === null) {
        return false;
    }
    $lockPath = $dir . DIRECTORY_SEPARATOR . 'telemetry.lock';
    $lock = @fopen($lockPath, 'c+');
    if ($lock === false) {
        return false;
    }
    if (!flock($lock, LOCK_EX)) {
        fclose($lock);
        return false;
    }
    try {
        $logPath = $dir . DIRECTORY_SEPARATOR . 'telemetry.jsonl';
        $rotatedPath = $dir . DIRECTORY_SEPARATOR . 'telemetry.1.jsonl';
        if (is_file($logPath)) {
            clearstatcache(true, $logPath);
            $size = @filesize($logPath);
            if ($size !== false && $size >= $maxFileBytes) {
                @rename($logPath, $rotatedPath);
            }
        }
        $payload = implode("\n", $lines) . "\n";
        $written = @file_put_contents($logPath, $payload, FILE_APPEND);
        @chmod($logPath, 0600);
        return $written === strlen($payload);
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function telemetryLogServerEvent($event, $data = [], $scriptDir = __DIR__) {
    $record = [
        'ts' => telemetryUtcIso(),
        'src' => 'server',
        'event' => telemetrySanitizeString($event, 80),
        'data' => telemetrySanitizeValue($data)
    ];
    $line = json_encode($record, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if (!is_string($line)) {
        return;
    }
    telemetryAppendLines([$line], $scriptDir);
    $status = (int) ($data['status'] ?? 200);
    if (PHP_SAPI !== 'cli' && $status >= 400) {
        @error_log('[voice-wei proxy] ' . $line);
    }
}

function telemetryReadFileTailLines($path, $maxBytes = TELEMETRY_READ_TAIL_BYTES) {
    if (!is_file($path) || !is_readable($path)) {
        return [];
    }
    clearstatcache(true, $path);
    $size = @filesize($path);
    if ($size === false || $size === 0) {
        return [];
    }
    $fh = @fopen($path, 'rb');
    if ($fh === false) {
        return [];
    }
    try {
        $offset = $size > $maxBytes ? ($size - $maxBytes) : 0;
        if ($offset > 0) {
            fseek($fh, $offset);
        }
        $chunk = fread($fh, $maxBytes);
        if (!is_string($chunk) || $chunk === '') {
            return [];
        }
        if ($offset > 0) {
            $firstNl = strpos($chunk, "\n");
            if ($firstNl === false) {
                return [];
            }
            $chunk = substr($chunk, $firstNl + 1);
        }
        $rawLines = explode("\n", trim($chunk));
        return array_values(array_filter($rawLines, fn($line) => $line !== ''));
    } finally {
        fclose($fh);
    }
}

function telemetryMatchesFilter($record, $eventPrefix, $pageFilter, $srcFilter, $sinceFilter) {
    if (!is_array($record)) {
        return false;
    }
    if ($eventPrefix !== '' && strpos((string) ($record['event'] ?? ''), $eventPrefix) !== 0) {
        return false;
    }
    if ($pageFilter !== '' && ((string) ($record['page'] ?? '')) !== $pageFilter) {
        return false;
    }
    if ($srcFilter !== '' && ((string) ($record['src'] ?? '')) !== $srcFilter) {
        return false;
    }
    if ($sinceFilter !== '' && strcmp((string) ($record['ts'] ?? ''), $sinceFilter) < 0) {
        return false;
    }
    return true;
}

function telemetryReadEvents($query, $scriptDir = __DIR__) {
    $limit = isset($query['limit']) ? (int) $query['limit'] : TELEMETRY_READ_DEFAULT_LIMIT;
    if ($limit < 1) {
        $limit = 1;
    } elseif ($limit > TELEMETRY_READ_MAX_LIMIT) {
        $limit = TELEMETRY_READ_MAX_LIMIT;
    }
    $eventPrefix = is_string($query['event'] ?? null) ? trim($query['event']) : '';
    $pageFilter = is_string($query['page'] ?? null) ? trim($query['page']) : '';
    $srcFilter = is_string($query['src'] ?? null) ? trim($query['src']) : '';
    $sinceFilter = is_string($query['since'] ?? null) ? trim($query['since']) : '';

    $dir = telemetryStorageDir($scriptDir);
    if ($dir === null) {
        return ['count' => 0, 'totalScanned' => 0, 'fileBytes' => 0, 'events' => []];
    }
    $logPath = $dir . DIRECTORY_SEPARATOR . 'telemetry.jsonl';
    $rotatedPath = $dir . DIRECTORY_SEPARATOR . 'telemetry.1.jsonl';
    $fileBytes = is_file($logPath) ? (int) @filesize($logPath) : 0;

    $primaryLines = telemetryReadFileTailLines($logPath);
    $matchedRev = [];
    $scanned = 0;
    for ($i = count($primaryLines) - 1; $i >= 0; $i--) {
        $scanned++;
        $rec = json_decode($primaryLines[$i], true);
        if (telemetryMatchesFilter($rec, $eventPrefix, $pageFilter, $srcFilter, $sinceFilter)) {
            $matchedRev[] = $rec;
            if (count($matchedRev) >= $limit) {
                break;
            }
        }
    }
    if (count($matchedRev) < $limit && is_file($rotatedPath)) {
        $olderLines = telemetryReadFileTailLines($rotatedPath);
        for ($i = count($olderLines) - 1; $i >= 0; $i--) {
            $scanned++;
            $rec = json_decode($olderLines[$i], true);
            if (telemetryMatchesFilter($rec, $eventPrefix, $pageFilter, $srcFilter, $sinceFilter)) {
                $matchedRev[] = $rec;
                if (count($matchedRev) >= $limit) {
                    break;
                }
            }
        }
    }

    $events = array_reverse($matchedRev);
    return [
        'count' => count($events),
        'totalScanned' => $scanned,
        'fileBytes' => $fileBytes,
        'events' => $events
    ];
}

function telemetryHandleRequest($op, $method, $headers, $query, $rawBody, $scriptDir = __DIR__, $serverMeta = []) {
    if (!is_string($op)) {
        return [
            'status' => 400,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Unknown telemetry operation'])
        ];
    }

    if ($op === 'read') {
        if ($method !== 'GET') {
            return [
                'status' => 405,
                'headers' => ['Content-Type' => 'application/json', 'Allow' => 'GET'],
                'body' => json_encode(['error' => 'Telemetry read accepts GET only'])
            ];
        }
        $sharedDir = syncSharedDirectory($scriptDir);
        $expectedHash = syncReadAuthHash($sharedDir);
        if ($expectedHash === null) {
            return [
                'status' => 503,
                'headers' => ['Content-Type' => 'application/json'],
                'body' => json_encode(['error' => 'Telemetry read is not configured on this server'])
            ];
        }
        $token = is_string($headers['token'] ?? null) ? trim($headers['token']) : '';
        if ($token === '' || !hash_equals($expectedHash, hash('sha256', $token))) {
            telemetryLogServerEvent('proxy.error', [
                'route' => 'telemetry-read',
                'status' => 401,
                'code' => 'invalid_sync_token'
            ], $scriptDir);
            return [
                'status' => 401,
                'headers' => ['Content-Type' => 'application/json'],
                'body' => json_encode(['error' => 'Invalid sync key'])
            ];
        }
        $result = telemetryReadEvents($query, $scriptDir);
        return [
            'status' => 200,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode($result, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)
        ];
    }

    if ($op !== '1' && $op !== 'ingest') {
        return [
            'status' => 400,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Unknown telemetry operation'])
        ];
    }
    if ($method !== 'POST') {
        return [
            'status' => 405,
            'headers' => ['Content-Type' => 'application/json', 'Allow' => 'POST'],
            'body' => json_encode(['error' => 'Telemetry ingest accepts POST only'])
        ];
    }

    if (!is_string($rawBody)) {
        $rawBody = '';
    }
    if (strlen($rawBody) > TELEMETRY_MAX_BODY_BYTES) {
        telemetryLogServerEvent('proxy.error', [
            'route' => 'telemetry-ingest',
            'status' => 413,
            'code' => 'payload_too_large',
            'bytes' => strlen($rawBody)
        ], $scriptDir);
        return [
            'status' => 413,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Telemetry payload exceeds 64 KiB limit'])
        ];
    }

    $decoded = json_decode($rawBody, true);
    if (!is_array($decoded)) {
        return [
            'status' => 400,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Malformed telemetry JSON'])
        ];
    }

    $rawEvents = [];
    if (isset($decoded['events']) && is_array($decoded['events'])) {
        $rawEvents = array_slice($decoded['events'], 0, TELEMETRY_MAX_EVENTS_PER_BATCH);
    } elseif (isset($decoded['event'])) {
        $rawEvents = [$decoded];
    }

    $envCid = is_string($decoded['cid'] ?? null) ? telemetrySanitizeString($decoded['cid'], 64) : '';
    $envSid = is_string($decoded['sid'] ?? null) ? telemetrySanitizeString($decoded['sid'], 64) : '';
    $envPage = is_string($decoded['page'] ?? null) ? telemetrySanitizeString($decoded['page'], 80) : '';
    $envVer = is_string($decoded['ver'] ?? null) ? telemetrySanitizeString($decoded['ver'], 32) : '';
    $envVp = is_string($decoded['vp'] ?? null) ? telemetrySanitizeString($decoded['vp'], 32) : '';
    $ua = is_string($serverMeta['ua'] ?? null) ? telemetrySanitizeString($serverMeta['ua'], 160) : '';
    $remoteAddr = is_string($serverMeta['remoteAddr'] ?? null) ? trim($serverMeta['remoteAddr']) : '';
    $ipHash = $remoteAddr !== '' ? substr(hash('sha256', $remoteAddr . '|' . gmdate('Y-m-d')), 0, 12) : '';

    $lines = [];
    foreach ($rawEvents as $item) {
        if (!is_array($item) || !is_string($item['event'] ?? null)) {
            continue;
        }
        $eventName = strtolower(trim($item['event']));
        if (!preg_match('/^[a-z0-9][a-z0-9._:-]{0,79}$/', $eventName)) {
            continue;
        }
        $page = is_string($item['page'] ?? null) && $item['page'] !== ''
            ? telemetrySanitizeString($item['page'], 80)
            : $envPage;
        $record = [
            'ts' => telemetryUtcIso(),
            'src' => 'client',
            'event' => $eventName,
            'page' => $page
        ];
        if ($envVer !== '') {
            $record['ver'] = $envVer;
        }
        if ($envCid !== '') {
            $record['cid'] = $envCid;
        }
        if ($envSid !== '') {
            $record['sid'] = $envSid;
        }
        if ($envVp !== '') {
            $record['vp'] = $envVp;
        }
        if (is_string($item['ts'] ?? null) && $item['ts'] !== '') {
            $record['clientTs'] = telemetrySanitizeString($item['ts'], 40);
        }
        if ($ua !== '') {
            $record['ua'] = $ua;
        }
        if ($ipHash !== '') {
            $record['ip'] = $ipHash;
        }
        $record['data'] = isset($item['data']) && is_array($item['data'])
            ? telemetrySanitizeValue($item['data'])
            : [];
        $encoded = json_encode($record, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (is_string($encoded)) {
            $lines[] = $encoded;
        }
    }

    if (count($lines) === 0) {
        return [
            'status' => 400,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'No valid telemetry events'])
        ];
    }

    if (!telemetryAppendLines($lines, $scriptDir)) {
        return [
            'status' => 500,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Could not persist telemetry'])
        ];
    }

    return [
        'status' => 204,
        'headers' => [],
        'body' => ''
    ];
}

// Page-read mode: proxy.php?readUrl=https://example.com/page
if (isset($_GET['readUrl'])) {
    $startedAt = microtime(true);
    $requestedUrl = trim($_GET['readUrl']);
    $url = resolveReadablePageUrl($requestedUrl);
    if (!isPublicHttpUrl($url)) {
        telemetryLogServerEvent('proxy.error', ['route' => 'readUrl', 'status' => 400, 'code' => 'non_public_url', 'host' => telemetryUrlHost($requestedUrl)]);
        http_response_code(400);
        echo json_encode(['error' => 'Only public http(s) page URLs can be read']);
        exit;
    }

    $result = makePageRequest($url);
    if ($result['httpCode'] < 200 || $result['httpCode'] >= 300 || !$result['response']) {
        $respStatus = $result['httpCode'] === 413 ? 413 : 502;
        telemetryLogServerEvent('proxy.error', [
            'route' => 'readUrl',
            'status' => $respStatus,
            'upstreamStatus' => $result['httpCode'],
            'host' => telemetryUrlHost($url),
            'error' => $result['error']
        ]);
        http_response_code($respStatus);
        echo json_encode(['error' => $result['error'] ?: "Could not read page: HTTP {$result['httpCode']}"]);
        exit;
    }
    $url = $result['finalUrl'] ?? $url;

    // PDFs cannot be turned into readable text by tag stripping; tell the
    // client to fetch the bytes (via assetUrl) and parse them with PDF.js.
    $isHtmlResponse = stripos($result['contentType'], 'text/html') !== false
        || stripos($result['contentType'], 'application/xhtml+xml') !== false;
    $looksPdf = stripos($result['contentType'], 'application/pdf') !== false
        || substr($result['response'], 0, 5) === '%PDF-'
        || (!$isHtmlResponse && preg_match('/\.pdf($|\?)/i', $url));
    if ($looksPdf) {
        $pathName = basename(parse_url($url, PHP_URL_PATH) ?: '');
        telemetryLogServerEvent('proxy.readurl.ok', [
            'host' => telemetryUrlHost($url),
            'kind' => 'pdf',
            'ms' => (int) round((microtime(true) - $startedAt) * 1000)
        ]);
        echo json_encode([
            'url' => $url,
            'requestedUrl' => $requestedUrl,
            'title' => $pathName !== '' ? $pathName : $url,
            'kind' => 'pdf',
            'isBinary' => true,
            'contentType' => $result['contentType'] ?: 'application/pdf'
        ]);
        exit;
    }
    $readableContentType = $result['contentType'] === ''
        || stripos($result['contentType'], 'text/html') !== false
        || stripos($result['contentType'], 'application/xhtml+xml') !== false
        || stripos($result['contentType'], 'text/plain') !== false;
    if (!$readableContentType) {
        telemetryLogServerEvent('proxy.error', [
            'route' => 'readUrl',
            'status' => 415,
            'host' => telemetryUrlHost($url),
            'contentType' => $result['contentType']
        ]);
        http_response_code(415);
        echo json_encode(['error' => 'Remote URL is not a readable webpage or PDF']);
        exit;
    }

    $body = strlen($result['response']) > 8000000 ? substr($result['response'], 0, 8000000) : $result['response'];
    [$status, $answer] = readablePageAnswer($url, $requestedUrl, $result['contentType'], $body);
    $json = json_encode($answer);
    if ($json === false) {
        telemetryLogServerEvent('proxy.error', [
            'route' => 'readUrl',
            'status' => 502,
            'host' => telemetryUrlHost($url),
            'error' => json_last_error_msg()
        ]);
        http_response_code(502);
        echo json_encode(['error' => "Page text from $url could not be encoded as JSON: " . json_last_error_msg()]);
        exit;
    }
    if ($status >= 400) {
        telemetryLogServerEvent('proxy.error', [
            'route' => 'readUrl',
            'status' => $status,
            'host' => telemetryUrlHost($url),
            'error' => $answer['error'] ?? ''
        ]);
    } else {
        telemetryLogServerEvent('proxy.readurl.ok', [
            'host' => telemetryUrlHost($url),
            'kind' => 'text',
            'charCount' => $answer['charCount'] ?? 0,
            'ms' => (int) round((microtime(true) - $startedAt) * 1000)
        ]);
    }
    http_response_code($status);
    echo $json;
    exit;
}

// Asset passthrough: proxy.php?assetUrl=https://example.com/file.pdf
// Streams raw bytes back with the upstream content type so the browser can
// parse cross-origin assets (e.g. PDFs via PDF.js) without hitting CORS.
if (isset($_GET['assetUrl'])) {
    $startedAt = microtime(true);
    $assetUrl = trim($_GET['assetUrl']);
    if (!isPublicHttpUrl($assetUrl)) {
        telemetryLogServerEvent('proxy.error', ['route' => 'assetUrl', 'status' => 400, 'code' => 'non_public_url', 'host' => telemetryUrlHost($assetUrl)]);
        http_response_code(400);
        echo json_encode(['error' => 'Only public http(s) asset URLs can be fetched']);
        exit;
    }

    $result = requestPublicUrl($assetUrl, 'application/pdf', 60000000, 45);
    $bytes = $result['response'];
    $httpCode = $result['httpCode'];
    $contentType = $result['contentType'];
    if ($httpCode < 200 || $httpCode >= 300 || $bytes === false || $bytes === '') {
        $respStatus = $httpCode === 413 ? 413 : 502;
        telemetryLogServerEvent('proxy.error', [
            'route' => 'assetUrl',
            'status' => $respStatus,
            'upstreamStatus' => $httpCode,
            'host' => telemetryUrlHost($assetUrl),
            'error' => $result['error']
        ]);
        http_response_code($respStatus);
        echo json_encode(['error' => $result['error'] ?: "Could not fetch PDF: HTTP {$httpCode}"]);
        exit;
    }
    if (stripos($contentType, 'application/pdf') === false && substr($bytes, 0, 5) !== '%PDF-') {
        telemetryLogServerEvent('proxy.error', [
            'route' => 'assetUrl',
            'status' => 415,
            'host' => telemetryUrlHost($assetUrl),
            'contentType' => $contentType
        ]);
        http_response_code(415);
        echo json_encode(['error' => 'Remote asset is not a PDF']);
        exit;
    }

    telemetryLogServerEvent('proxy.asseturl.ok', [
        'host' => telemetryUrlHost($assetUrl),
        'bytes' => strlen($bytes),
        'ms' => (int) round((microtime(true) - $startedAt) * 1000)
    ]);
    header('Content-Type: application/pdf');
    header('Content-Length: ' . strlen($bytes));
    echo $bytes;
    exit;
}

// YouTube listing mode: proxy.php?youtube=channel&url=<channel link> (or
// &id=UC...), youtube=releases&id=UC..., youtube=playlist&id=<playlist id>,
// youtube=more&token=<next-page token>.
if (isset($_GET['youtube'])) {
    $startedAt = microtime(true);
    $ytOp = is_string($_GET['youtube']) ? $_GET['youtube'] : '';
    try {
        $answer = youtubeListingAnswer($_GET);
        telemetryLogServerEvent('proxy.youtube.ok', [
            'op' => $ytOp,
            'ms' => (int) round((microtime(true) - $startedAt) * 1000)
        ]);
        echo json_encode($answer);
    } catch (YouTubeListingError $error) {
        telemetryLogServerEvent('proxy.error', [
            'route' => 'youtube',
            'op' => $ytOp,
            'status' => $error->status,
            'retryAfter' => $error->retryAfterSeconds,
            'error' => $error->getMessage()
        ]);
        http_response_code($error->status);
        $body = ['error' => $error->getMessage()];
        if ($error->retryAfterSeconds > 0) {
            header('Retry-After: ' . $error->retryAfterSeconds);
            $body['retryAfterSeconds'] = $error->retryAfterSeconds;
        }
        echo json_encode($body);
    }
    exit;
}

// Encrypted personal library sync: proxy.php?sync=status|library
// Stores one client-side AES-256-GCM encrypted blob outside the served
// webroot (in the host's releases/shared/ directory), gated by a SHA-256 hash
// of the derived auth token in shared/sync-auth.json. Without sync-auth.json
// the endpoint stays disabled (503), so unauthenticated visitors cannot read
// or write anything.
const SYNC_BLOB_MAX_BYTES = 5242880; // 5 MiB
const SYNC_BLOB_MIN_BYTES = 32;      // 4-byte magic + 12-byte IV + 16-byte GCM tag
const SYNC_BLOB_MAGIC = 'VWS1';

function syncSharedDirectory($scriptDir = __DIR__) {
    $real = realpath($scriptDir);
    if ($real === false) {
        return null;
    }
    $parent = dirname($real);
    if (basename($parent) !== 'releases') {
        return null;
    }
    $shared = dirname($parent) . DIRECTORY_SEPARATOR . 'shared';
    return is_dir($shared) ? $shared : null;
}

function syncReadAuthHash($sharedDir) {
    if (!is_string($sharedDir) || $sharedDir === '') {
        return null;
    }
    $authPath = $sharedDir . DIRECTORY_SEPARATOR . 'sync-auth.json';
    if (!is_file($authPath) || !is_readable($authPath)) {
        return null;
    }
    $raw = @file_get_contents($authPath);
    if ($raw === false) {
        return null;
    }
    $parsed = json_decode($raw, true);
    if (!is_array($parsed) || !isset($parsed['tokenSha256']) || !is_string($parsed['tokenSha256'])) {
        return null;
    }
    $hash = strtolower(trim($parsed['tokenSha256']));
    if (!preg_match('/^[0-9a-f]{64}$/', $hash)) {
        return null;
    }
    return $hash;
}

function syncNormalizeEtag($value) {
    if (!is_string($value)) {
        return '';
    }
    $trimmed = trim($value);
    if (strpos($trimmed, 'W/') === 0) {
        $trimmed = trim(substr($trimmed, 2));
    }
    return trim($trimmed, "\" \t\r\n");
}

function syncEtagMatches($headerValue, $currentEtag) {
    if (!is_string($headerValue) || trim($headerValue) === '') {
        return false;
    }
    foreach (explode(',', $headerValue) as $part) {
        $candidate = syncNormalizeEtag($part);
        if ($candidate === '*' || ($candidate !== '' && hash_equals($currentEtag, $candidate))) {
            return true;
        }
    }
    return false;
}

function syncHandleRequest($op, $method, $headers, $rawBody, $scriptDir = __DIR__) {
    if (!is_string($op) || ($op !== 'status' && $op !== 'library')) {
        return [
            'status' => 400,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Unknown sync operation'])
        ];
    }
    if ($op === 'status' && $method !== 'GET') {
        return [
            'status' => 405,
            'headers' => ['Content-Type' => 'application/json', 'Allow' => 'GET'],
            'body' => json_encode(['error' => 'Sync status accepts GET only'])
        ];
    }

    $sharedDir = syncSharedDirectory($scriptDir);
    $expectedHash = syncReadAuthHash($sharedDir);
    if ($expectedHash === null) {
        return [
            'status' => 503,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Sync is not configured on this server'])
        ];
    }

    $token = is_string($headers['token'] ?? null) ? trim($headers['token']) : '';
    if ($token === '' || !hash_equals($expectedHash, hash('sha256', $token))) {
        return [
            'status' => 401,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Invalid sync key'])
        ];
    }

    $blobPath = $sharedDir . DIRECTORY_SEPARATOR . 'sync-library.bin';
    $lockPath = $sharedDir . DIRECTORY_SEPARATOR . 'sync-library.lock';
    $lock = @fopen($lockPath, 'c+');
    if ($lock === false) {
        return [
            'status' => 500,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Could not open sync storage lock'])
        ];
    }

    $lockMode = ($method === 'POST') ? LOCK_EX : LOCK_SH;
    if (!flock($lock, $lockMode)) {
        fclose($lock);
        return [
            'status' => 500,
            'headers' => ['Content-Type' => 'application/json'],
            'body' => json_encode(['error' => 'Could not acquire sync storage lock'])
        ];
    }

    try {
        $exists = is_file($blobPath);
        $currentBytes = $exists ? @file_get_contents($blobPath) : false;
        if ($exists && $currentBytes === false) {
            return [
                'status' => 500,
                'headers' => ['Content-Type' => 'application/json'],
                'body' => json_encode(['error' => 'Could not read sync storage'])
            ];
        }
        $hasBlob = ($exists && is_string($currentBytes) && strlen($currentBytes) >= SYNC_BLOB_MIN_BYTES);
        $currentEtag = $hasBlob ? hash('sha256', $currentBytes) : 'empty';
        $updatedAt = $hasBlob ? ((int) @filemtime($blobPath) * 1000) : null;

        if ($op === 'status') {
            return [
                'status' => 200,
                'headers' => [
                    'Content-Type' => 'application/json',
                    'ETag' => '"' . $currentEtag . '"'
                ],
                'body' => json_encode([
                    'configured' => true,
                    'hasBlob' => $hasBlob,
                    'etag' => $currentEtag,
                    'bytes' => $hasBlob ? strlen($currentBytes) : 0,
                    'updatedAt' => $updatedAt
                ])
            ];
        }

        if ($method === 'GET') {
            if (!$hasBlob) {
                return [
                    'status' => 204,
                    'headers' => ['ETag' => '"empty"'],
                    'body' => ''
                ];
            }
            $ifNoneMatch = is_string($headers['ifNoneMatch'] ?? null) ? $headers['ifNoneMatch'] : '';
            if (syncEtagMatches($ifNoneMatch, $currentEtag)) {
                return [
                    'status' => 304,
                    'headers' => ['ETag' => '"' . $currentEtag . '"'],
                    'body' => ''
                ];
            }
            return [
                'status' => 200,
                'headers' => [
                    'Content-Type' => 'application/octet-stream',
                    'ETag' => '"' . $currentEtag . '"',
                    'X-Voice-Wei-Updated-At' => (string) $updatedAt
                ],
                'body' => $currentBytes
            ];
        }

        // POST proxy.php?sync=library
        if (!is_string($rawBody)) {
            $rawBody = '';
        }
        if (strlen($rawBody) > SYNC_BLOB_MAX_BYTES) {
            return [
                'status' => 413,
                'headers' => ['Content-Type' => 'application/json'],
                'body' => json_encode(['error' => 'Encrypted library exceeds 5 MiB limit'])
            ];
        }
        if (strlen($rawBody) < SYNC_BLOB_MIN_BYTES || substr($rawBody, 0, 4) !== SYNC_BLOB_MAGIC) {
            return [
                'status' => 400,
                'headers' => ['Content-Type' => 'application/json'],
                'body' => json_encode(['error' => 'Malformed encrypted library payload'])
            ];
        }

        $ifMatch = is_string($headers['ifMatch'] ?? null) ? trim($headers['ifMatch']) : '';
        if ($ifMatch !== '' && !syncEtagMatches($ifMatch, $currentEtag)) {
            return [
                'status' => 409,
                'headers' => [
                    'Content-Type' => 'application/json',
                    'ETag' => '"' . $currentEtag . '"'
                ],
                'body' => json_encode([
                    'error' => 'Sync state changed on another device',
                    'etag' => $currentEtag
                ])
            ];
        }

        $tmpPath = $sharedDir . DIRECTORY_SEPARATOR . 'sync-library.bin.tmp.' . getmypid() . '.' . bin2hex(random_bytes(6));
        if (@file_put_contents($tmpPath, $rawBody, LOCK_EX) !== strlen($rawBody)) {
            @unlink($tmpPath);
            return [
                'status' => 500,
                'headers' => ['Content-Type' => 'application/json'],
                'body' => json_encode(['error' => 'Could not write sync storage'])
            ];
        }
        @chmod($tmpPath, 0600);
        if (!@rename($tmpPath, $blobPath)) {
            @unlink($tmpPath);
            return [
                'status' => 500,
                'headers' => ['Content-Type' => 'application/json'],
                'body' => json_encode(['error' => 'Could not commit sync storage'])
            ];
        }
        $newEtag = hash('sha256', $rawBody);
        $newUpdatedAt = (int) @filemtime($blobPath) * 1000;
        return [
            'status' => 200,
            'headers' => [
                'Content-Type' => 'application/json',
                'ETag' => '"' . $newEtag . '"'
            ],
            'body' => json_encode([
                'ok' => true,
                'etag' => $newEtag,
                'bytes' => strlen($rawBody),
                'updatedAt' => $newUpdatedAt
            ])
        ];
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

if (isset($_GET['telemetry'])) {
    $rawBody = $requestMethod === 'POST'
        ? file_get_contents('php://input', false, null, 0, TELEMETRY_MAX_BODY_BYTES + 1)
        : '';
    $telemetryResponse = telemetryHandleRequest(
        $_GET['telemetry'],
        $requestMethod,
        ['token' => $_SERVER['HTTP_X_VOICE_WEI_SYNC_TOKEN'] ?? ''],
        $_GET,
        $rawBody === false ? '' : $rawBody,
        __DIR__,
        [
            'ua' => $_SERVER['HTTP_USER_AGENT'] ?? '',
            'remoteAddr' => $_SERVER['REMOTE_ADDR'] ?? ''
        ]
    );
    http_response_code($telemetryResponse['status']);
    foreach ($telemetryResponse['headers'] as $name => $value) {
        header($name . ': ' . $value);
    }
    if ($telemetryResponse['body'] !== '') {
        echo $telemetryResponse['body'];
    }
    exit;
}

if (isset($_GET['sync'])) {
    $rawBody = $requestMethod === 'POST'
        ? file_get_contents('php://input', false, null, 0, SYNC_BLOB_MAX_BYTES + 1)
        : '';
    $syncResponse = syncHandleRequest(
        $_GET['sync'],
        $requestMethod,
        [
            'token' => $_SERVER['HTTP_X_VOICE_WEI_SYNC_TOKEN'] ?? '',
            'ifNoneMatch' => $_SERVER['HTTP_IF_NONE_MATCH'] ?? '',
            'ifMatch' => $_SERVER['HTTP_IF_MATCH'] ?? ''
        ],
        $rawBody === false ? '' : $rawBody
    );
    if ($syncResponse['status'] >= 400) {
        telemetryLogServerEvent('proxy.error', [
            'route' => 'sync',
            'op' => is_string($_GET['sync']) ? $_GET['sync'] : '',
            'method' => $requestMethod,
            'status' => $syncResponse['status']
        ]);
    }
    http_response_code($syncResponse['status']);
    foreach ($syncResponse['headers'] as $name => $value) {
        header($name . ': ' . $value);
    }
    if ($syncResponse['body'] !== '') {
        echo $syncResponse['body'];
    }
    exit;
}

// Fixed-provider lyrics search: proxy.php?lyrics=search&track_name=...&artist_name=...
// The browser supplies only identity fields; it cannot choose the outbound
// host, so this path adds no general-purpose SSRF surface.
if (isset($_GET['lyrics'])) {
    $startedAt = microtime(true);
    if ($_GET['lyrics'] !== 'search') {
        telemetryLogServerEvent('proxy.error', ['route' => 'lyrics', 'status' => 400, 'code' => 'unknown_operation']);
        http_response_code(400);
        echo json_encode(['error' => 'Unknown lyrics operation']);
        exit;
    }

    $trackParam = $_GET['track_name'] ?? '';
    $artistParam = $_GET['artist_name'] ?? '';
    if (!is_string($trackParam) || !is_string($artistParam)) {
        telemetryLogServerEvent('proxy.error', ['route' => 'lyrics', 'status' => 400, 'code' => 'non_string_identity']);
        http_response_code(400);
        echo json_encode(['error' => 'Lyrics search identity must be text']);
        exit;
    }
    $trackName = trim($trackParam);
    $artistName = trim($artistParam);
    if ($trackName === '') {
        telemetryLogServerEvent('proxy.error', ['route' => 'lyrics', 'status' => 400, 'code' => 'missing_track']);
        http_response_code(400);
        echo json_encode(['error' => 'Lyrics search requires track_name']);
        exit;
    }
    if (strlen($trackName) > 300 || strlen($artistName) > 300) {
        telemetryLogServerEvent('proxy.error', ['route' => 'lyrics', 'status' => 400, 'code' => 'identity_too_long']);
        http_response_code(400);
        echo json_encode(['error' => 'Lyrics search identity is too long']);
        exit;
    }

    $query = ['track_name' => $trackName];
    if ($artistName !== '') {
        $query['artist_name'] = $artistName;
    }
    $url = 'https://lrclib.net/api/search?' . http_build_query(
        $query,
        '',
        '&',
        PHP_QUERY_RFC3986
    );
    $result = requestPublicUrl($url, 'application/json', 2000000, 12);
    $httpCode = $result['httpCode'];
    $body = $result['response'];
    if ($httpCode < 200 || $httpCode >= 300 || $body === false) {
        $timedOut = $httpCode === 504 || stripos($result['error'], 'timed out') !== false;
        telemetryLogServerEvent('proxy.error', [
            'route' => 'lyrics',
            'status' => $timedOut ? 504 : 502,
            'upstreamStatus' => $httpCode,
            'error' => $result['error']
        ]);
        http_response_code($timedOut ? 504 : 502);
        echo json_encode([
            'error' => $timedOut
                ? 'Lyrics provider timed out'
                : ($result['error'] ?: "Lyrics provider returned HTTP {$httpCode}")
        ]);
        exit;
    }

    $data = json_decode($body, true);
    if (!is_array($data)) {
        telemetryLogServerEvent('proxy.error', ['route' => 'lyrics', 'status' => 502, 'code' => 'invalid_json']);
        http_response_code(502);
        echo json_encode(['error' => 'Lyrics provider returned invalid JSON']);
        exit;
    }

    telemetryLogServerEvent('proxy.lyrics.ok', [
        'count' => count($data),
        'ms' => (int) round((microtime(true) - $startedAt) * 1000)
    ]);
    echo json_encode($data);
    exit;
}

// Test mode: proxy.php?test=1
// deploy/smoke-live.sh recognizes this proxy answering outside the app
// directory by the status text, so rewording it blinds that check.
if (isset($_GET['test'])) {
    echo json_encode([
        'status' => 'Search and Books URL import are working',
        'php_version' => PHP_VERSION,
        'curl_available' => function_exists('curl_init'),
        'openssl_version' => defined('OPENSSL_VERSION_TEXT') ? OPENSSL_VERSION_TEXT : 'unknown',
        'server_time' => date('Y-m-d H:i:s')
    ]);
    exit;
}

$query = trim($_GET['q'] ?? '');
if ($query !== '') {
    $startedAt = microtime(true);
    if (strlen($query) > 500) {
        telemetryLogServerEvent('proxy.error', ['route' => 'search', 'status' => 400, 'code' => 'query_too_long']);
        http_response_code(400);
        echo json_encode(['error' => 'Search query is too long']);
        exit;
    }

    $pipedInstances = [
        'https://api.piped.private.coffee',
        'https://pipedapi.kavin.rocks',
        'https://pipedapi.adminforge.de'
    ];
    $invidiousInstances = [
        'https://invidious.private.coffee',
        'https://inv.nadeko.net'
    ];
    $lastError = '';
    $triedInstances = [];

    // YouTube's auto-generated album tracks ("Provided to YouTube by ...",
    // uploaded under "<Artist> - Topic") are the studio recording by
    // construction. Piped strips the " - Topic" suffix from uploader names,
    // so the description prefix is the reliable signal there; Invidious
    // keeps the suffix. Detect per source and pass one normalized flag.
    $isAutoGeneratedTrack = function ($uploaderName, $description) {
        if (preg_match('/ - Topic$/', trim((string) $uploaderName))) {
            return true;
        }
        return stripos(ltrim((string) $description), 'Provided to YouTube by') === 0;
    };

    foreach ($pipedInstances as $instance) {
        $triedInstances[] = $instance;
        $result = makeSearchRequest($instance . '/search?q=' . urlencode($query) . '&filter=videos');
        if ($result['httpCode'] === 200 && $result['response']) {
            $data = json_decode($result['response'], true);
            $results = [];
            foreach (($data['items'] ?? []) as $item) {
                if (($item['type'] ?? '') !== 'stream') {
                    continue;
                }
                $videoId = str_replace('/watch?v=', '', $item['url'] ?? '');
                if ($videoId === '') {
                    continue;
                }
                $results[] = [
                    'videoId' => $videoId,
                    'title' => $item['title'] ?? 'Unknown',
                    'channelTitle' => $item['uploaderName'] ?? 'Unknown',
                    'duration' => $item['duration'] ?? 0,
                    'isAlbumTrack' => $isAutoGeneratedTrack($item['uploaderName'] ?? '', $item['shortDescription'] ?? ''),
                    'source' => 'piped',
                    'instance' => $instance
                ];
            }
            if ($results) {
                telemetryLogServerEvent('proxy.search.ok', [
                    'source' => 'piped',
                    'instance' => $instance,
                    'count' => count($results),
                    'ms' => (int) round((microtime(true) - $startedAt) * 1000)
                ]);
                echo json_encode(['results' => $results, 'source' => 'piped', 'instance' => $instance]);
                exit;
            }
        }
        $lastError = $result['error'] ?: "HTTP {$result['httpCode']} from $instance";
    }

    foreach ($invidiousInstances as $instance) {
        $triedInstances[] = $instance;
        $result = makeSearchRequest($instance . '/api/v1/search?q=' . urlencode($query) . '&type=video');
        if ($result['httpCode'] === 200 && $result['response']) {
            $data = json_decode($result['response'], true);
            $results = [];
            foreach ((is_array($data) ? $data : []) as $item) {
                if (!isset($item['videoId'])) {
                    continue;
                }
                $results[] = [
                    'videoId' => $item['videoId'],
                    'title' => $item['title'] ?? 'Unknown',
                    'channelTitle' => $item['author'] ?? 'Unknown',
                    'duration' => $item['lengthSeconds'] ?? 0,
                    'isAlbumTrack' => $isAutoGeneratedTrack($item['author'] ?? '', $item['description'] ?? ''),
                    'source' => 'invidious',
                    'instance' => $instance
                ];
            }
            if ($results) {
                telemetryLogServerEvent('proxy.search.ok', [
                    'source' => 'invidious',
                    'instance' => $instance,
                    'count' => count($results),
                    'ms' => (int) round((microtime(true) - $startedAt) * 1000)
                ]);
                echo json_encode(['results' => $results, 'source' => 'invidious', 'instance' => $instance]);
                exit;
            }
        }
        $lastError = $result['error'] ?: "HTTP {$result['httpCode']} from $instance";
    }

    telemetryLogServerEvent('proxy.error', [
        'route' => 'search',
        'status' => 503,
        'triedCount' => count($triedInstances),
        'lastError' => $lastError,
        'ms' => (int) round((microtime(true) - $startedAt) * 1000)
    ]);
    http_response_code(503);
    echo json_encode([
        'error' => 'All search instances unavailable',
        'lastError' => $lastError,
        'triedInstances' => $triedInstances,
        'suggestion' => 'Try again in a few minutes'
    ]);
    exit;
}

if (count($_GET) > 0) {
    telemetryLogServerEvent('proxy.error', [
        'route' => 'unknown',
        'status' => 400,
        'params' => array_keys($_GET)
    ]);
}
http_response_code(400);
echo json_encode(['error' => 'Use q for music search, youtube for channel and playlist listing, lyrics for lyrics search, readUrl for webpages, or assetUrl for PDFs']);
