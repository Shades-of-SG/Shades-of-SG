const { toFile } = require('openai');
const { getWhisperClient } = require('./whisperClient');
const {
    deriveBlocksFromLyrics,
    isPlaceholderLyric,
    normalizeBlock,
    normalizeBlocks,
    parseJsonArray,
} = require('../utils/sceneBlocks');

const MAX_TRANSCRIPTION_BYTES = 25 * 1024 * 1024;
const DEFAULT_TRANSCRIPTION_MODEL = 'whisper-1';
const PROMPT_ECHO_TEXT = 'Preserve repeated choruses, repeated phrases, ad-libs, and line breaks as much as possible.';

const SUPPORTED_MIME_TYPES = new Set([
    'audio/m4a',
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/mpga',
    'audio/webm',
    'audio/wav',
    'audio/x-wav',
    'video/webm',
    'video/mp4',
]);

const MIME_TYPES_BY_EXTENSION = {
    m4a: 'audio/mp4',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    mpeg: 'audio/mpeg',
    mpga: 'audio/mpeg',
    wav: 'audio/wav',
    webm: 'audio/webm',
};

function normalizeMimeType(fileName, mimeType) {
    if (mimeType && SUPPORTED_MIME_TYPES.has(mimeType)) {
        return mimeType;
    }

    const extension = String(fileName || '').toLowerCase().split('.').pop();
    return MIME_TYPES_BY_EXTENSION[extension] || mimeType;
}

function getTranscriptionConfigStatus() {
    return {
        configured: Boolean(process.env.OPENAI_API_KEY),
        maxFileSizeMb: MAX_TRANSCRIPTION_BYTES / (1024 * 1024),
        model: process.env.OPENAI_TRANSCRIPTION_MODEL || DEFAULT_TRANSCRIPTION_MODEL,
        supportedMimeTypes: Array.from(SUPPORTED_MIME_TYPES).sort(),
    };
}

async function transcribeMedia({ fileName, mediaBase64, mimeType }) {
    if (!process.env.OPENAI_API_KEY) {
        const error = new Error('OpenAI transcription is not configured.');
        error.status = 503;
        throw error;
    }

    if (!mediaBase64 || !fileName || !mimeType) {
        const error = new Error('A media file, file name, and MIME type are required.');
        error.status = 400;
        throw error;
    }

    const normalizedMimeType = normalizeMimeType(fileName, mimeType);

    if (!SUPPORTED_MIME_TYPES.has(normalizedMimeType)) {
        const error = new Error('Unsupported media type. Upload MP3, WAV, M4A, WEBM, or MP4 media.');
        error.status = 400;
        throw error;
    }

    const mediaBuffer = Buffer.from(mediaBase64, 'base64');

    return transcribeMediaBuffer({ fileName, mediaBuffer, mimeType });
}

function buildTimedSegmentsFromWords(rawWords, maxDurationSecs = null) {
    if (!Array.isArray(rawWords) || rawWords.length === 0) return [];

    const hasMaxDuration = Number.isFinite(maxDurationSecs) && maxDurationSecs > 0;
    const words = rawWords
        .map((item) => {
            const text = String(item?.word || '').trim();
            const rawStart = Number(item?.start);
            const rawEnd = Number(item?.end);
            if (!text || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return null;

            let start = Math.max(0, rawStart);
            let end = Math.max(start, rawEnd);
            if (hasMaxDuration) {
                start = Math.min(start, maxDurationSecs);
                end = Math.min(end, maxDurationSecs);
            }

            return { start, end, text };
        })
        .filter(Boolean);

    if (words.length === 0) return [];

    const segments = [];
    let current = [];
    const maxEndCap = hasMaxDuration ? Number(maxDurationSecs.toFixed(2)) : null;

    const flush = () => {
        if (current.length === 0) return;
        const first = current[0];
        const last = current[current.length - 1];
        const start = Number(first.start.toFixed(2));
        let end = Number(Math.max(first.start + 0.05, last.end).toFixed(2));
        if (maxEndCap !== null) end = Math.min(end, maxEndCap);
        end = Math.max(start, end);
        const text = current.map((w) => w.text).join(' ').replace(/\s+([.,!?;:])/g, '$1').trim();
        if (text) segments.push({ start, end, text });
        current = [];
    };

    for (const word of words) {
        if (current.length > 0) {
            const first = current[0];
            const prev = current[current.length - 1];
            const gap = word.start - prev.end;
            const currentDuration = prev.end - first.start;
            const potentialDuration = word.end - first.start;

            if (gap >= 0.45 || currentDuration >= 3.0 || potentialDuration > 3.8 || current.length >= 7) {
                flush();
            }
        }

        current.push(word);

        if ((/[.!?]$/.test(word.text) && current.length >= 3) || (/[,;:]$/.test(word.text) && current.length >= 4)) {
            flush();
        }
    }

    flush();
    return segments;
}

const PHRASE_BREAK_STARTERS = new Set([
    'and',
    'but',
    'cause',
    "'cause",
    'from',
    'i',
    "i'd",
    "i'll",
    "i'm",
    "i've",
    'if',
    'in',
    'oh',
    'so',
    'that',
    'then',
    'we',
    "we're",
    'what',
    'when',
    'where',
    'who',
    'with',
    'you',
    "you're",
]);

function splitLongFallbackSegment(seg, maxDurationSecs = null) {
    const text = String(seg?.text || '').trim();
    if (!text) return [];

    const hasMaxDuration = Number.isFinite(maxDurationSecs) && maxDurationSecs > 0;
    let start = Math.max(0, Number(seg?.start) || 0);
    let end = Math.max(start, Number(seg?.end) || start);
    if (hasMaxDuration) {
        start = Math.min(start, maxDurationSecs);
        end = Math.min(end, maxDurationSecs);
    }
    end = Math.max(start, end);

    const words = text.split(/\s+/).filter(Boolean);
    if (words.length <= 7 && (end - start) <= 4.2) {
        return [{
            start: Number(start.toFixed(2)),
            end: Number(end.toFixed(2)),
            text: words.join(' '),
        }];
    }

    const chunks = [];
    let current = [];

    for (let i = 0; i < words.length; i += 1) {
        const word = words[i];
        const prevWord = current[current.length - 1] || '';
        const normalizedWord = word.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');

        if (current.length > 0) {
            const shouldBreak = current.length >= 6
                || (current.length >= 4 && PHRASE_BREAK_STARTERS.has(normalizedWord))
                || (current.length >= 3 && /[,.;:!?]$/.test(prevWord));
            if (shouldBreak) {
                chunks.push(current);
                current = [];
            }
        }

        current.push(word);
    }

    if (current.length > 0) {
        if (current.length <= 2 && chunks.length > 0 && chunks[chunks.length - 1].length <= 5) {
            chunks[chunks.length - 1].push(...current);
        } else {
            chunks.push(current);
        }
    }

    const texts = chunks.map((chunk) => chunk.join(' '));
    const weights = texts.map((chunkText) => Math.max(1, chunkText.length));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    const totalDuration = end - start;
    const roundedStart = Number(start.toFixed(2));
    const roundedEnd = Number(end.toFixed(2));

    let cursorWeight = 0;
    let prevEnd = roundedStart;

    return texts.map((chunkText, idx) => {
        const segStart = idx === 0 ? roundedStart : prevEnd;
        cursorWeight += weights[idx];
        const rawEnd = idx === texts.length - 1
            ? roundedEnd
            : start + (totalDuration * (cursorWeight / totalWeight));
        const segEnd = idx === texts.length - 1
            ? Math.max(segStart, roundedEnd)
            : Math.min(roundedEnd, Math.max(segStart, Number(rawEnd.toFixed(2))));
        prevEnd = segEnd;
        return {
            start: segStart,
            end: segEnd,
            text: chunkText,
        };
    });
}

function normalizeFallbackSegments(rawSegments, maxDurationSecs = null) {
    if (!Array.isArray(rawSegments)) return [];
    return rawSegments.flatMap((seg) => splitLongFallbackSegment(seg, maxDurationSecs));
}

async function transcribeMediaBuffer({ fileName, mediaBuffer, mimeType, maxDurationSecs = null }) {
    const whisper = getWhisperClient();

    if (!mediaBuffer || !fileName || !mimeType) {
        const error = new Error('A media file, file name, and MIME type are required.');
        error.status = 400;
        throw error;
    }

    const normalizedMimeType = normalizeMimeType(fileName, mimeType);

    if (!SUPPORTED_MIME_TYPES.has(normalizedMimeType)) {
        const error = new Error('Unsupported media type. Upload MP3, WAV, M4A, WEBM, or MP4 media.');
        error.status = 400;
        throw error;
    }

    if (mediaBuffer.byteLength > MAX_TRANSCRIPTION_BYTES) {
        const error = new Error('Transcription files must be 25MB or smaller.');
        error.status = 413;
        throw error;
    }

    const file = await toFile(mediaBuffer, fileName, { type: normalizedMimeType });
    let responseBody;
    try {
        responseBody = await whisper.audio.transcriptions.create({
            file,
            model: process.env.OPENAI_TRANSCRIPTION_MODEL || DEFAULT_TRANSCRIPTION_MODEL,
            response_format: 'verbose_json',
            timestamp_granularities: ['word', 'segment'],
        });
    } catch (cause) {
        const error = new Error(cause?.message || 'Unable to transcribe media.', { cause });
        error.status = Number(cause?.status || cause?.statusCode) || 502;
        throw error;
    }

    const rawLyrics = String(responseBody.text || '').trim();
    if (!rawLyrics || isPromptEcho(rawLyrics)) {
        const error = new Error('No usable vocals were detected. Try a clearer audio track with less silence or instrumental-only content.');
        error.status = 422;
        throw error;
    }

    const rawDuration = Number(responseBody.duration);
    const whisperDuration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;
    const configuredMaxDuration = Number(maxDurationSecs);
    const validMaxDuration = Number.isFinite(configuredMaxDuration) && configuredMaxDuration > 0 ? configuredMaxDuration : null;
    const audioDuration = whisperDuration && validMaxDuration
        ? Math.min(whisperDuration, validMaxDuration)
        : (whisperDuration || validMaxDuration);
    const wordSegments = buildTimedSegmentsFromWords(responseBody.words, audioDuration);
    const segments = wordSegments.length > 0
        ? wordSegments
        : normalizeFallbackSegments(responseBody.segments || [], audioDuration);

    console.log(`[Whisper] Transcribed ${fileName}: words=${Array.isArray(responseBody.words) ? responseBody.words.length : 0}, rawSegments=${Array.isArray(responseBody.segments) ? responseBody.segments.length : 0}, finalBlocks=${segments.length}, duration=${audioDuration ?? 'unknown'}`);

    const formattedLyrics = segments.length > 0
        ? segments
            .map(s => s.text.trim())
            .filter(Boolean)
            .join('\n')
        : formatLyricsDraft(rawLyrics);

    return {
        lyrics: formattedLyrics,
        rawLyrics,
        segments,
        model: process.env.OPENAI_TRANSCRIPTION_MODEL || DEFAULT_TRANSCRIPTION_MODEL,
    };
}

function isPromptEcho(text) {
    const normalizedText = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const normalizedPrompt = PROMPT_ECHO_TEXT.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!normalizedText || !normalizedPrompt) return false;
    const withoutPrompt = normalizedText.split(normalizedPrompt).join('').trim();
    const occurrences = normalizedText.split(normalizedPrompt).length - 1;
    return occurrences >= 1 && !withoutPrompt;
}

function formatLyricsDraft(text) {
    const normalizedText = String(text || '')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    if (!normalizedText) {
        return '';
    }

    const existingLines = normalizedText.split('\n').filter(Boolean);

    if (existingLines.length > 4) {
        return normalizedText;
    }

    const words = normalizedText.split(' ');
    const lines = [];
    let currentLine = [];

    words.forEach((word) => {
        if (shouldStartNewLine(word, currentLine)) {
            pushLine(lines, currentLine);
            currentLine = [];
        }

        currentLine.push(word);

        if (shouldEndLine(word, currentLine)) {
            pushLine(lines, currentLine);
            currentLine = [];
        }
    });

    pushLine(lines, currentLine);

    return groupLinesIntoStanzas(lines);
}

function shouldStartNewLine(word, currentLine) {
    if (currentLine.length < 4) {
        return false;
    }

    const normalizedWord = word.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');
    const phraseStarters = new Set([
        'and',
        'baby',
        'but',
        "can't",
        'cause',
        "'cause",
        'i',
        "i'd",
        "i'll",
        "i'm",
        "i've",
        'if',
        'meet',
        'oh',
        'since',
        'so',
        'then',
        'we',
        "we're",
        'when',
        'where',
        'you',
        "you're",
    ]);

    return phraseStarters.has(normalizedWord);
}

function shouldEndLine(word, currentLine) {
    if (currentLine.length >= 11) {
        return true;
    }

    if (currentLine.length >= 5 && /[.!?]$/.test(word)) {
        return true;
    }

    return currentLine.length >= 7 && /[,;:]$/.test(word);
}

function pushLine(lines, currentLine) {
    const line = currentLine.join(' ').trim();

    if (line) {
        lines.push(line);
    }
}

function groupLinesIntoStanzas(lines) {
    return lines
        .reduce((stanzas, line, index) => {
            stanzas.push(line);

            if ((index + 1) % 4 === 0 && index !== lines.length - 1) {
                stanzas.push('');
            }

            return stanzas;
        }, [])
        .join('\n');
}

function normalizeWordsKey(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/\[.*?\]/g, '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/[^a-z0-9\s]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Re-compiles and syncs song.transcriptionSegments from all current SceneSegment records for a given song.
 * Ensures public captions (e.g. in SongExperience) stay live-synced with edited lyrics and atomic blocks.
 *
 * @param {number|string} songId
 */
async function syncSongTranscriptionSegments(songId) {
    const { Song, SceneSegment } = require('../models');
    const song = await Song.findByPk(songId);
    if (!song) return [];

    const sceneSegments = await SceneSegment.findAll({
        where: { songId },
        order: [['startTime', 'ASC']],
    });

    if (!sceneSegments || sceneSegments.length === 0) return [];

    const existingSongSegments = parseJsonArray(song.transcriptionSegments)
        .map((s, idx) => normalizeBlock(s, idx, 0, 0))
        .filter((s) => !isPlaceholderLyric(s.text));

    const newTranscriptionSegments = [];

    for (const seg of sceneSegments) {
        const segStart = Number(seg.startTime) || 0;
        const segEnd = Number(seg.endTime) || segStart;
        const normalizedBlocks = normalizeBlocks(seg.blocks, segStart, segEnd)
            .filter((b) => !isPlaceholderLyric(b.text));

        if (normalizedBlocks.length > 0) {
            for (const b of normalizedBlocks) {
                newTranscriptionSegments.push({
                    id: b.id,
                    start: b.startTime,
                    end: b.endTime,
                    startTime: b.startTime,
                    endTime: b.endTime,
                    text: b.text,
                    lyrics: b.text,
                });
            }
            continue;
        }

        const rawLyrics = String(seg.lyrics || '').trim();
        if (isPlaceholderLyric(rawLyrics)) continue;

        const matchingExisting = existingSongSegments.filter(
            (item) => item.startTime < segEnd && item.endTime > segStart
        );
        const existingJoined = normalizeWordsKey(matchingExisting.map((m) => m.text).join(' '));
        const currentNorm = normalizeWordsKey(rawLyrics);

        if (matchingExisting.length > 0 && existingJoined && existingJoined === currentNorm) {
            for (const m of matchingExisting) {
                newTranscriptionSegments.push({
                    id: m.id,
                    start: m.startTime,
                    end: m.endTime,
                    startTime: m.startTime,
                    endTime: m.endTime,
                    text: m.text,
                    lyrics: m.text,
                });
            }
        } else {
            const derived = deriveBlocksFromLyrics(rawLyrics, segStart, segEnd, `seg_${seg.id}`);
            for (const d of derived) {
                newTranscriptionSegments.push({
                    id: d.id,
                    start: d.startTime,
                    end: d.endTime,
                    startTime: d.startTime,
                    endTime: d.endTime,
                    text: d.text,
                    lyrics: d.text,
                });
            }
        }
    }

    newTranscriptionSegments.sort((a, b) => (a.start - b.start) || (a.end - b.end));

    song.transcriptionSegments = newTranscriptionSegments;
    song.changed('transcriptionSegments', true);
    await song.save();
    return newTranscriptionSegments;
}

function generateFallbackSegmentsFromLyrics(rawLyrics, totalDurationSecs = 30) {
    const lines = String(rawLyrics || '')
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean);
    if (!lines.length) return [];

    const duration = Math.max(10, Number(totalDurationSecs) || 30);
    const lineDuration = duration / lines.length;

    return lines.map((line, idx) => {
        const start = Number((idx * lineDuration).toFixed(2));
        const end = idx === lines.length - 1 ? duration : Number(((idx + 1) * lineDuration).toFixed(2));
        return {
            id: `fallback_${idx}_${start}`,
            start,
            end,
            startTime: start,
            endTime: end,
            text: line,
            lyrics: line,
        };
    });
}

module.exports = {
    buildTimedSegmentsFromWords,
    DEFAULT_TRANSCRIPTION_MODEL,
    splitLongFallbackSegment,
    formatLyricsDraft,
    generateFallbackSegmentsFromLyrics,
    getTranscriptionConfigStatus,
    MAX_TRANSCRIPTION_BYTES,
    isPromptEcho,
    normalizeMimeType,
    syncSongTranscriptionSegments,
    transcribeMedia,
    transcribeMediaBuffer,
};

