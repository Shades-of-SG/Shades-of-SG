const crypto = require('crypto');
const fs = require('fs/promises');
const fsSync = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { ensureYtDlpBinary, getManagedYtDlpPath } = require('../scripts/ensureYtDlp');

const TEMP_DIR = path.join(__dirname, '..', 'storage', 'temp');
const YOUTUBE_URL_PATTERN = /^https?:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\//i;
const YOUTUBE_ID_PATTERN = /^[a-zA-Z0-9_-]{11}$/;
const DEFAULT_MAX_YOUTUBE_DURATION_SECS = 480;
const MAX_YOUTUBE_AUDIO_BYTES = 24 * 1024 * 1024;
const RENDER_COOKIE_PATH = '/etc/secrets/cookies.txt';
const LOCAL_COOKIE_PATH = path.resolve(process.cwd(), 'cookies.txt');
const TEMP_COOKIE_PATH = path.join(os.tmpdir(), 'cookies.txt');
const AUTH_COOKIE_NAMES = new Set([
    'LOGIN_INFO',
    'SAPISID',
    '__Secure-3PSID',
    '__Secure-1PSID',
    'SID',
    'HSID',
    'SSID',
    'APISID',
]);
const DEFAULT_FALLBACK_CLIENTS = 'android_vr,tv';

let pendingDownloadPromise = null;
let lastSeededCookieKey = null;

function createHttpError(message, status, code) {
    const error = new Error(message);
    error.status = status;
    error.statusCode = status;
    if (code) error.code = code;
    return error;
}

function getMaxYoutubeDurationSecs() {
    const parsed = Number(process.env.MAX_YOUTUBE_DURATION_SECS);
    if (Number.isFinite(parsed) && parsed > 0) {
        return Math.floor(parsed);
    }
    return DEFAULT_MAX_YOUTUBE_DURATION_SECS;
}

function formatDurationSecs(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) {
        return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatDurationLimitNoun(maxDurationSecs) {
    if (maxDurationSecs % 60 === 0) {
        return `${maxDurationSecs / 60}-minute`;
    }
    return formatDurationSecs(maxDurationSecs);
}

function formatDurationLimitPhrase(maxDurationSecs) {
    if (maxDurationSecs % 60 === 0) {
        const mins = maxDurationSecs / 60;
        return mins === 1 ? '1 minute' : `${mins} minutes`;
    }
    return formatDurationSecs(maxDurationSecs);
}

function buildYoutubeMatchFilter(maxDurationSecs = getMaxYoutubeDurationSecs()) {
    return `!is_live & live_status!=?is_live & live_status!=?is_upcoming & duration>0 & duration<=${maxDurationSecs}`;
}

function validateYoutubeVideoInfo(info, maxDurationSecs = getMaxYoutubeDurationSecs()) {
    if (!info || typeof info !== 'object') {
        throw createHttpError(
            `Unable to verify the length of this YouTube video. Only standard videos up to ${formatDurationLimitPhrase(maxDurationSecs)} long are supported.`,
            400,
            'YOUTUBE_DURATION_UNKNOWN'
        );
    }

    const isLive = Boolean(info.is_live ?? info.isLive);
    const liveStatus = String(info.live_status ?? info.liveStatus ?? '').trim().toLowerCase();

    if (isLive || liveStatus === 'is_live' || liveStatus === 'is_upcoming') {
        throw createHttpError(
            `YouTube livestreams and upcoming premieres are not supported. Paste a standard YouTube video up to ${formatDurationLimitPhrase(maxDurationSecs)} long.`,
            400,
            'YOUTUBE_LIVE_UNSUPPORTED'
        );
    }

    const rawDuration = info.duration === null || info.duration === undefined || info.duration === ''
        ? NaN
        : Number(info.duration);

    if (liveStatus === 'post_live' && (!Number.isFinite(rawDuration) || rawDuration <= 0)) {
        throw createHttpError(
            'This livestream recording is still processing on YouTube and has no final length yet. Please try again later or choose a standard video.',
            400,
            'YOUTUBE_LIVE_UNSUPPORTED'
        );
    }

    if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
        throw createHttpError(
            `Unable to verify the length of this YouTube video. Only standard videos up to ${formatDurationLimitPhrase(maxDurationSecs)} long are supported.`,
            400,
            'YOUTUBE_DURATION_UNKNOWN'
        );
    }

    if (rawDuration > maxDurationSecs) {
        throw createHttpError(
            `This YouTube video is ${formatDurationSecs(Math.round(rawDuration))} long, which exceeds the ${formatDurationLimitNoun(maxDurationSecs)} limit. Please choose a shorter track or upload an audio file instead.`,
            400,
            'YOUTUBE_DURATION_EXCEEDED'
        );
    }
}

function resolveYtDlpCommand() {
    const configuredPath = process.env.YT_DLP_PATH?.trim();
    if (configuredPath) return configuredPath;

    const managedPath = getManagedYtDlpPath();
    if (fsSync.existsSync(managedPath)) return managedPath;

    return 'yt-dlp';
}

function canAutoInstallYtDlp() {
    return !process.env.YT_DLP_PATH?.trim() && process.env.NODE_ENV !== 'test';
}

async function ensureRuntimeYtDlp() {
    if (!canAutoInstallYtDlp()) return resolveYtDlpCommand();
    if (!pendingDownloadPromise) {
        pendingDownloadPromise = ensureYtDlpBinary().finally(() => {
            pendingDownloadPromise = null;
        });
    }
    return pendingDownloadPromise;
}

const MIME_TYPES_BY_EXTENSION = {
    m4a: 'audio/mp4',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    webm: 'audio/webm',
};

function normalizeCookieText(rawText) {
    return String(rawText || '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
}

function inspectConfiguredCookies() {
    const cookiePath = [RENDER_COOKIE_PATH, LOCAL_COOKIE_PATH]
        .find((candidate) => fsSync.existsSync(candidate));

    let source = null;
    let rawText = '';

    if (cookiePath) {
        source = cookiePath === RENDER_COOKIE_PATH ? 'render-secret-file' : 'local-file';
        rawText = normalizeCookieText(fsSync.readFileSync(cookiePath, 'utf8'));
    } else {
        const encodedCookies = process.env.YOUTUBE_COOKIES_BASE64?.trim();
        if (encodedCookies) {
            source = 'env-base64';
            rawText = normalizeCookieText(Buffer.from(encodedCookies, 'base64').toString('utf8'));
        }
    }

    if (!rawText.trim()) {
        return {
            source: null,
            rawText: '',
            cookieCount: 0,
            hasYoutubeAuthCookies: false,
        };
    }

    let cookieCount = 0;
    let hasYoutubeAuthCookies = false;

    for (const line of rawText.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_')) continue;
        const fields = trimmed.split('\t');
        if (fields.length >= 7) {
            cookieCount += 1;
            if (AUTH_COOKIE_NAMES.has(fields[5])) {
                hasYoutubeAuthCookies = true;
            }
        }
    }

    return {
        source,
        rawText,
        cookieCount,
        hasYoutubeAuthCookies,
    };
}

function hasConfiguredCookies() {
    return Boolean(inspectConfiguredCookies().source);
}

function getAudioExtractionConfigStatus() {
    const cookieInfo = inspectConfiguredCookies();
    return {
        binaryReady: Boolean(process.env.YT_DLP_PATH?.trim() || fsSync.existsSync(getManagedYtDlpPath())),
        cookiesConfigured: Boolean(cookieInfo.source),
        cookieSource: cookieInfo.source,
        cookieCount: cookieInfo.cookieCount,
        hasYoutubeAuthCookies: cookieInfo.hasYoutubeAuthCookies,
        jsRuntime: 'node',
        maxDurationSecs: getMaxYoutubeDurationSecs(),
        maxFileSizeMb: MAX_YOUTUBE_AUDIO_BYTES / (1024 * 1024),
        proxyConfigured: Boolean(process.env.YT_DLP_PROXY?.trim()),
        tool: resolveYtDlpCommand(),
    };
}

function getCookieArgs() {
    const cookieInfo = inspectConfiguredCookies();
    if (!cookieInfo.source) return [];

    const hash = crypto.createHash('sha256').update(cookieInfo.rawText).digest('hex');
    const cookieKey = `${cookieInfo.source}:${hash}`;

    if (!fsSync.existsSync(TEMP_COOKIE_PATH) || cookieKey !== lastSeededCookieKey) {
        fsSync.writeFileSync(TEMP_COOKIE_PATH, cookieInfo.rawText, { encoding: 'utf8', mode: 0o600 });
        lastSeededCookieKey = cookieKey;
    }

    return ['--cookies', TEMP_COOKIE_PATH];
}

function getCommonYtDlpArgs() {
    const remoteComponent = process.env.YT_DLP_REMOTE_COMPONENT?.trim() || 'ejs:github';
    const proxy = process.env.YT_DLP_PROXY?.trim();

    return [
        '--no-playlist',
        '--js-runtimes',
        'node',
        '--remote-components',
        remoteComponent,
        ...(proxy ? ['--proxy', proxy] : []),
    ];
}

function redactUrlCredentials(text) {
    return String(text || '').replace(/(https?:\/\/)[^@\s'"]+@/gi, '$1<redacted>@');
}

function sanitizeStderrLine(line) {
    return redactUrlCredentials(line)
        .replace(/(?:\/etc\/secrets\/|\/tmp\/|\/var\/[^\s'"]*|\/opt\/[^\s'"]*|[A-Za-z]:\\)[^\s'"]*/g, '<path>')
        .slice(0, 260);
}

function isBotOrCookieFailure(err) {
    return Boolean(err?.isYouTubeBotOrCookieError);
}

function createYtDlpFailure(stderr, fallbackMessage) {
    const details = String(stderr || '').trim();
    const errorLines = details
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^(ERROR:|OSError:|PermissionError:|yt-dlp: error:)/i.test(line));
    const errorText = errorLines.join(' ') || details;
    let message = fallbackMessage;
    let isYouTubeBotOrCookieError = false;

    if (/sign in to confirm you.re not a bot|cookies-from-browser|cookies for the authentication/i.test(errorText)) {
        message = 'YouTube blocked audio extraction from this server. Configure fresh YouTube cookies on the backend, then retry, or upload the audio file instead.';
        isYouTubeBotOrCookieError = true;
    } else if (/no supported javascript runtime|js-runtimes/i.test(errorText)) {
        message = 'YouTube audio extraction is missing its JavaScript runtime. Check the backend yt-dlp deployment configuration, then retry.';
    } else if (/read-only file system|EROFS/i.test(errorText)) {
        message = 'YouTube audio extraction hit a read-only filesystem error while updating session files. Redeploy the backend and retry.';
    } else if (/cookies.*(expired|invalid|no longer valid|could not load|parse)|invalid cookie|login_required|page needs to be reloaded/i.test(errorText)) {
        message = 'The configured YouTube session has expired or is invalid. Refresh the backend YouTube cookies, then retry.';
        isYouTubeBotOrCookieError = true;
    } else if (errorLines.length > 0) {
        message = `YouTube audio extraction failed: ${sanitizeStderrLine(errorLines[errorLines.length - 1])}`;
    }

    if (details) console.error(`[yt-dlp] ${redactUrlCredentials(details)}`);
    const extractionError = new Error(message);
    extractionError.status = 502;
    extractionError.isYouTubeBotOrCookieError = isYouTubeBotOrCookieError;
    return extractionError;
}

function fetchYouTubeInfoJson(youtubeUrl) {
  return new Promise((resolve, reject) => {
    const attempt = (command, hasRetried = false) => {
      const child = spawn(command, [
        ...getCommonYtDlpArgs(),
        ...getCookieArgs(),
        '--dump-single-json',
        youtubeUrl,
      ], {
        windowsHide: true,
      })

      let stdout = ''
      let stderr = ''

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString()
      })

      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString()
      })

      child.on('error', (error) => {
        if (error.code === 'ENOENT' && !hasRetried && canAutoInstallYtDlp()) {
          ensureRuntimeYtDlp()
            .then((downloadedPath) => attempt(downloadedPath, true))
            .catch((installError) => {
              const extractionError = new Error(
                `Unable to run yt-dlp. ${error.message} (Auto-install failed: ${installError.message})`
              )
              extractionError.status = 503
              reject(extractionError)
            })
          return
        }

        const extractionError = new Error(
          `Unable to run yt-dlp. ${error.message}`
        )
        extractionError.status = 503
        reject(extractionError)
      })

      child.on('close', (code) => {
        if (code !== 0) {
          reject(createYtDlpFailure(stderr, `YouTube metadata extraction failed with exit code ${code}.`))
          return
        }

        try {
          resolve(JSON.parse(stdout))
        } catch {
          const extractionError = new Error(
            'Unable to read YouTube metadata.'
          )
          extractionError.status = 502
          reject(extractionError)
        }
      })
    }

    attempt(resolveYtDlpCommand())
  })
}

async function getYouTubeMetadata(youtubeUrl) {
  const data = await fetchYouTubeInfoJson(youtubeUrl)
  return {
    durationSecs: Math.round(Number(data.duration) || 0),
    title: String(data.title || ''),
    videoId: String(data.id || ''),
  }
}

async function extractAudioFromYouTube(youtubeUrl) {
    const cleanUrl = String(youtubeUrl || '').trim();
    validateYoutubeUrl(cleanUrl);

    const maxDurationSecs = getMaxYoutubeDurationSecs();
    const matchFilter = buildYoutubeMatchFilter(maxDurationSecs);

    await fs.mkdir(TEMP_DIR, { recursive: true });

    const jobId = `youtube-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const outputTemplate = path.join(TEMP_DIR, `${jobId}.%(ext)s`);
    const infoJsonPath = path.join(TEMP_DIR, `${jobId}.info.json`);
    let parsedInfo = null;
    let metadata = {
        durationSecs: 0,
        title: '',
        videoId: getYoutubeVideoId(cleanUrl),
    };
    let ytDlpOutput = { stdout: '', stderr: '' };

    const downloadArgs = [
        '--no-progress',
        '--write-info-json',
        '--match-filters',
        matchFilter,
        '--max-filesize',
        `${MAX_YOUTUBE_AUDIO_BYTES}`,
        '-f',
        'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
        '-o',
        outputTemplate,
        cleanUrl,
    ];

    try {
        const hadCookies = hasConfiguredCookies();
        try {
            ytDlpOutput = await runYtDlpWithOutput(downloadArgs);
        } catch (primaryError) {
            const allowFallback = process.env.YT_DLP_DISABLE_CLIENT_FALLBACK !== '1';
            if (!isBotOrCookieFailure(primaryError) || !allowFallback) {
                throw primaryError;
            }
            const fallbackClients = process.env.YT_DLP_FALLBACK_CLIENTS?.trim() || DEFAULT_FALLBACK_CLIENTS;
            console.warn(
                `[yt-dlp] Primary extraction failed with bot/cookie error${hadCookies ? ' (cookies configured)' : ''}; retrying once without cookies using player_client=${fallbackClients}...`
            );
            await cleanupJobArtifacts(jobId);
            try {
                ytDlpOutput = await runYtDlpWithOutput(downloadArgs, {
                    omitCookies: true,
                    extraArgs: ['--extractor-args', `youtube:player_client=${fallbackClients}`],
                });
            } catch (fallbackError) {
                console.error(`[yt-dlp] Cookieless fallback client retry failed: ${fallbackError.message}`);
                throw primaryError;
            }
        }

        try {
            const rawInfo = await fs.readFile(infoJsonPath, 'utf8');
            parsedInfo = JSON.parse(rawInfo);
            metadata = {
                durationSecs: Math.round(Number(parsedInfo.duration) || 0),
                title: String(parsedInfo.title || ''),
                videoId: String(parsedInfo.id || getYoutubeVideoId(cleanUrl)),
            };
        } catch {
            // Leave fallback metadata if info.json was not written
        }
    } finally {
        await removeFileQuietly(infoJsonPath);
    }

    const extractedFile = await findExtractedFile(jobId);

    if (!extractedFile) {
        const combinedOutput = `${ytDlpOutput.stdout}\n${ytDlpOutput.stderr}`;

        if (/does not pass filter/i.test(combinedOutput)) {
            let inspectedInfo = null;
            try {
                inspectedInfo = await fetchYouTubeInfoJson(cleanUrl);
            } catch {
                // Fall back to generic limit/livestream rejection below
            }
            if (inspectedInfo) {
                validateYoutubeVideoInfo(inspectedInfo, maxDurationSecs);
            }
            throw createHttpError(
                `This YouTube video cannot be used. Only standard (non-live) YouTube videos up to ${formatDurationLimitPhrase(maxDurationSecs)} long are supported.`,
                400,
                'YOUTUBE_FILTER_REJECTED'
            );
        }

        if (/file is larger than max-filesize/i.test(combinedOutput)) {
            throw createHttpError(
                'Extracted YouTube audio is too large for AI transcription.',
                413,
                'YOUTUBE_FILE_TOO_LARGE'
            );
        }

        const error = new Error('YouTube audio extraction completed without producing an audio file.');
        error.status = 502;
        throw error;
    }

    if (parsedInfo) {
        try {
            validateYoutubeVideoInfo(parsedInfo, maxDurationSecs);
        } catch (validationError) {
            await removeFileQuietly(extractedFile);
            throw validationError;
        }
    }

    const stats = await fs.stat(extractedFile);

    if (stats.size > MAX_YOUTUBE_AUDIO_BYTES) {
        await removeFileQuietly(extractedFile);
        const error = new Error('Extracted YouTube audio is too large for AI transcription.');
        error.status = 413;
        throw error;
    }

    return {
        cleanup: () => removeFileQuietly(extractedFile),
        durationSecs: metadata.durationSecs,
        fileName: path.basename(extractedFile),
        filePath: extractedFile,
        mimeType: getMimeType(extractedFile),
        title: metadata.title,
        videoId: metadata.videoId,
    };
}

async function downloadMediaFromUrl(url, jobId) {
    await fs.mkdir(TEMP_DIR, { recursive: true });

    let fetchUrl = String(url || '').trim();
    if (fetchUrl.startsWith('/')) {
        const port = process.env.PORT || 5000;
        fetchUrl = `http://localhost:${port}${fetchUrl}`;
    }

    try {
        const response = await fetch(fetchUrl);
        if (!response.ok) {
            throw new Error(`Failed to fetch media from ${fetchUrl}: ${response.status} ${response.statusText}`);
        }

        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        let ext = 'mp3';
        if (contentType.includes('video/mp4') || contentType.includes('audio/mp4') || fetchUrl.toLowerCase().includes('.mp4')) {
            ext = 'mp4';
        } else if (contentType.includes('audio/m4a') || fetchUrl.toLowerCase().includes('.m4a')) {
            ext = 'm4a';
        } else if (contentType.includes('webm') || fetchUrl.toLowerCase().includes('.webm')) {
            ext = 'webm';
        } else if (contentType.includes('wav') || fetchUrl.toLowerCase().includes('.wav')) {
            ext = 'wav';
        }

        const outputFileName = `${jobId}_audio.${ext}`;
        const outputPath = path.join(TEMP_DIR, outputFileName);

        const arrayBuffer = await response.arrayBuffer();
        await fs.writeFile(outputPath, Buffer.from(arrayBuffer));

        return {
            cleanup: () => removeFileQuietly(outputPath),
            fileName: outputFileName,
            filePath: outputPath,
            mimeType: getMimeType(outputPath),
        };
    } catch (err) {
        const error = new Error(`Direct media download failed: ${err.message}`);
        error.status = 502;
        throw error;
    }
}

function validateYoutubeUrl(youtubeUrl) {
    const trimmed = String(youtubeUrl || '').trim();
    if (!trimmed || !YOUTUBE_URL_PATTERN.test(trimmed)) {
        throw createHttpError('A valid YouTube URL is required for server-side audio extraction.', 400);
    }

    try {
        const parsedUrl = new URL(trimmed);
        if (parsedUrl.pathname.toLowerCase() === '/playlist') {
            throw createHttpError(
                `YouTube playlists are not supported. Paste a link to a single video up to ${formatDurationLimitPhrase(getMaxYoutubeDurationSecs())} long.`,
                400,
                'YOUTUBE_PLAYLIST_UNSUPPORTED'
            );
        }
    } catch (err) {
        if (err.status === 400) throw err;
    }

    const videoId = getYoutubeVideoId(trimmed);

    if (!videoId || !YOUTUBE_ID_PATTERN.test(videoId)) {
        throw createHttpError('The YouTube link looks incomplete. Paste the full YouTube URL with an 11-character video ID.', 400);
    }
}

function getYoutubeVideoId(youtubeUrl) {
    try {
        const url = new URL(youtubeUrl);

        if (url.hostname.includes('youtu.be')) {
            return url.pathname.split('/').filter(Boolean)[0] || '';
        }

        const queryId = url.searchParams.get('v');
        if (queryId) return queryId;

        const pathMatch = url.pathname.match(/^\/(shorts|embed|live)\/([^/?#]+)/i);
        return pathMatch ? pathMatch[2] : '';
    } catch {
        return '';
    }
}

function runYtDlpWithOutput(args, options = {}) {
    const { omitCookies = false, extraArgs = [] } = options;
    return new Promise((resolve, reject) => {
        const attempt = (command, hasRetried = false) => {
            const child = spawn(command, [
                ...getCommonYtDlpArgs(),
                ...(omitCookies ? [] : getCookieArgs()),
                ...extraArgs,
                ...args,
            ], {
                windowsHide: true,
            });
            let stdout = '';
            let stderr = '';

            if (child.stdout) {
                child.stdout.on('data', (chunk) => {
                    stdout += chunk.toString();
                });
            }

            if (child.stderr) {
                child.stderr.on('data', (chunk) => {
                    stderr += chunk.toString();
                });
            }

            child.on('error', (error) => {
                if (error.code === 'ENOENT' && !hasRetried && canAutoInstallYtDlp()) {
                    ensureRuntimeYtDlp()
                        .then((downloadedPath) => attempt(downloadedPath, true))
                        .catch((installError) => {
                            const extractionError = new Error(
                                `Unable to run yt-dlp. Install yt-dlp or set YT_DLP_PATH in backend/.env. ${error.message} (Auto-install failed: ${installError.message})`
                            );
                            extractionError.status = 503;
                            reject(extractionError);
                        });
                    return;
                }

                const extractionError = new Error(
                    `Unable to run yt-dlp. Install yt-dlp or set YT_DLP_PATH in backend/.env. ${error.message}`
                );
                extractionError.status = 503;
                reject(extractionError);
            });

            child.on('close', (code) => {
                if (code === 0) {
                    resolve({ stdout, stderr });
                    return;
                }

                reject(createYtDlpFailure(stderr, `YouTube audio extraction failed with exit code ${code}.`));
            });
        };

        attempt(resolveYtDlpCommand());
    });
}

async function runYtDlp(args) {
    await runYtDlpWithOutput(args);
}

const IGNORED_EXTRACTED_EXTENSIONS = new Set(['.json', '.part', '.ytdl', '.tmp']);

async function findExtractedFile(jobId) {
    const files = await fs.readdir(TEMP_DIR);
    const fileName = files.find((name) => {
        if (!name.startsWith(`${jobId}.`)) return false;
        const ext = path.extname(name).toLowerCase();
        return !IGNORED_EXTRACTED_EXTENSIONS.has(ext);
    });

    return fileName ? path.join(TEMP_DIR, fileName) : null;
}

function getMimeType(filePath) {
    const extension = path.extname(filePath).slice(1).toLowerCase();
    return MIME_TYPES_BY_EXTENSION[extension] || 'audio/mpeg';
}

async function cleanupJobArtifacts(jobId) {
    try {
        const files = await fs.readdir(TEMP_DIR);
        const targets = files.filter((name) => name.startsWith(`${jobId}.`));
        await Promise.all(targets.map((name) => removeFileQuietly(path.join(TEMP_DIR, name))));
    } catch {
        // Temp directory may not exist yet or may be unreadable
    }
}

async function removeFileQuietly(filePath) {
    await fs.unlink(filePath).catch(() => {});
}

module.exports = {
    DEFAULT_MAX_YOUTUBE_DURATION_SECS,
    buildYoutubeMatchFilter,
    createYtDlpFailure,
    downloadMediaFromUrl,
    extractAudioFromYouTube,
    findExtractedFile,
    getAudioExtractionConfigStatus,
    getCookieArgs,
    getMaxYoutubeDurationSecs,
    getYouTubeMetadata,
    getYoutubeVideoId,
    resolveYtDlpCommand,
    runYtDlp,
    validateYoutubeUrl,
    validateYoutubeVideoInfo,
};
