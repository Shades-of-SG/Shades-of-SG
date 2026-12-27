const { toFile } = require('openai');
const { getWhisperClient } = require('./whisperClient');
const { requestOpenAiJson } = require('./openaiJsonService');
const { alignReferenceLyricsToTimedWords, parseReferenceLyrics } = require('./lyricAlignmentService');
const { resolveDetectedLanguages } = require('../utils/songLanguages');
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

async function transcribeMedia({ fileName, mediaBase64, mimeType, referenceLyrics = null }) {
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

    return transcribeMediaBuffer({ fileName, mediaBuffer, mimeType, referenceLyrics });
}

const AI_BLOCK_CHUNK_THRESHOLD = 220;
const AI_BLOCK_CHUNK_MIN = 150;
const AI_BLOCK_CHUNK_TARGET = 200;
const AI_BLOCK_MAX_WORDS = 14;
const AI_WORD_GAP_MARKER_SECS = 0.35;

function normalizeTimedWords(rawWords, maxDurationSecs = null) {
    if (!Array.isArray(rawWords) || rawWords.length === 0) return [];

    const hasMaxDuration = Number.isFinite(maxDurationSecs) && maxDurationSecs > 0;
    return rawWords
        .map((item) => {
            const word = String(item?.word ?? item?.text ?? '').trim();
            const rawStart = Number(item?.start);
            const rawEnd = Number(item?.end);
            if (!word || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return null;

            let start = Math.max(0, rawStart);
            let end = Math.max(start, rawEnd);
            if (hasMaxDuration) {
                start = Math.min(start, maxDurationSecs);
                end = Math.min(end, maxDurationSecs);
            }

            return { word, start, end };
        })
        .filter(Boolean);
}

const HAN_KANA_RE = /[\u3040-\u30ff\u4e00-\u9fff]/;
const CJK_NO_SPACE_CHAR_RE = /[\u3000-\u303f\u3040-\u30ff\u4e00-\u9fff\uff00-\uffef]/;

function joinLyricTokens(tokens) {
    if (!Array.isArray(tokens) || tokens.length === 0) return '';
    let result = '';
    for (const raw of tokens) {
        const token = String(raw || '').trim();
        if (!token) continue;
        if (!result) {
            result = token;
            continue;
        }
        const prevChar = result[result.length - 1];
        const nextChar = token[0];
        if (CJK_NO_SPACE_CHAR_RE.test(prevChar) && CJK_NO_SPACE_CHAR_RE.test(nextChar)) {
            result += token;
        } else {
            result += ` ${token}`;
        }
    }
    return result.replace(/\s+([.,!?;:])/g, '$1').trim();
}

function expandSegmentsToTimedWords(rawSegments, maxDurationSecs = null) {
    if (!Array.isArray(rawSegments) || rawSegments.length === 0) return [];

    const hasMaxDuration = Number.isFinite(maxDurationSecs) && maxDurationSecs > 0;
    const expanded = [];

    for (const seg of rawSegments) {
        const text = String(seg?.text ?? seg?.lyrics ?? '').trim();
        if (!text) continue;

        let words;
        if (!/\s/.test(text) && HAN_KANA_RE.test(text)) {
            const chars = Array.from(text).filter((ch) => ch.trim().length > 0);
            if (chars.length <= 4) {
                words = chars;
            } else {
                words = [];
                for (let c = 0; c < chars.length; c += 2) {
                    words.push(chars.slice(c, c + 2).join(''));
                }
            }
        } else {
            words = text.split(/\s+/).filter(Boolean);
        }
        if (words.length === 0) continue;

        let start = Math.max(0, Number(seg?.start ?? seg?.startTime) || 0);
        let end = Math.max(start, Number(seg?.end ?? seg?.endTime) || start);
        if (hasMaxDuration) {
            start = Math.min(start, maxDurationSecs);
            end = Math.min(end, maxDurationSecs);
        }
        end = Math.max(start, end);

        const totalDuration = end - start;
        const weights = words.map((w) => Math.max(1, Array.from(w).length));
        const totalWeight = weights.reduce((sum, w) => sum + w, 0);

        let cursorWeight = 0;
        let prevEnd = start;

        for (let i = 0; i < words.length; i += 1) {
            const wStart = i === 0 ? start : prevEnd;
            cursorWeight += weights[i];
            const rawEnd = i === words.length - 1
                ? end
                : start + (totalDuration * (cursorWeight / totalWeight));
            const wEnd = i === words.length - 1
                ? Math.max(wStart, end)
                : Math.min(end, Math.max(wStart, rawEnd));
            prevEnd = wEnd;
            expanded.push({ word: words[i], start: wStart, end: wEnd });
        }
    }

    return expanded;
}

function chunkWordsForAi(words, targetChunkSize = AI_BLOCK_CHUNK_TARGET) {
    if (!Array.isArray(words) || words.length === 0) return [];
    if (words.length <= AI_BLOCK_CHUNK_THRESHOLD) return [words];

    const windows = [];
    let cursor = 0;

    while (cursor < words.length) {
        const remaining = words.length - cursor;
        if (remaining <= AI_BLOCK_CHUNK_THRESHOLD) {
            windows.push(words.slice(cursor));
            break;
        }

        const minSplit = cursor + Math.min(AI_BLOCK_CHUNK_MIN, Math.max(1, targetChunkSize - 1));
        const maxSplit = Math.min(words.length - 1, cursor + AI_BLOCK_CHUNK_THRESHOLD);
        let splitAt = Math.min(maxSplit, cursor + targetChunkSize);
        let largestGap = -1;

        for (let i = minSplit; i < maxSplit; i += 1) {
            const gap = Number(words[i + 1].start) - Number(words[i].end);
            if (gap > largestGap) {
                largestGap = gap;
                splitAt = i + 1;
            }
        }

        if (splitAt <= cursor) splitAt = Math.min(words.length, cursor + targetChunkSize);
        windows.push(words.slice(cursor, splitAt));
        cursor = splitAt;
    }

    return windows;
}

function lyricBlockValidationError(message) {
    const error = new Error(message);
    error.name = 'LyricBlockValidationError';
    return error;
}

function validateSemanticBlockRanges(parsed, wordCount) {
    const rawBlocks = parsed?.blocks;
    if (!Array.isArray(rawBlocks) || rawBlocks.length === 0) {
        throw lyricBlockValidationError('JSON must contain a non-empty "blocks" array.');
    }

    let expectedStart = 0;
    const validated = rawBlocks.map((block, idx) => {
        const startWord = block?.startWord;
        const endWord = block?.endWord;

        if (!Number.isInteger(startWord) || !Number.isInteger(endWord)) {
            throw lyricBlockValidationError(`Block ${idx} must have integer startWord and endWord indices.`);
        }
        if (startWord !== expectedStart) {
            throw lyricBlockValidationError(`Block ${idx} must start at word ${expectedStart}, got ${startWord}.`);
        }
        if (endWord < startWord || endWord >= wordCount) {
            throw lyricBlockValidationError(`Block ${idx} has out-of-range endWord ${endWord} (word count: ${wordCount}).`);
        }
        if (wordCount > AI_BLOCK_MAX_WORDS && (endWord - startWord + 1) > AI_BLOCK_MAX_WORDS) {
            throw lyricBlockValidationError(`Block ${idx} spans ${endWord - startWord + 1} words; maximum is ${AI_BLOCK_MAX_WORDS}.`);
        }

        expectedStart = endWord + 1;
        return { startWord, endWord };
    });

    if (expectedStart !== wordCount) {
        throw lyricBlockValidationError(`Blocks must cover through word ${wordCount - 1}, stopped at ${expectedStart - 1}.`);
    }

    return validated;
}

const BUILTIN_PROPER_NOUNS = new Map([
    ['singapore', 'Singapore'],
    ['singaporean', 'Singaporean'],
    ['singaporeans', 'Singaporeans'],
    ['merlion', 'Merlion'],
    ['sentosa', 'Sentosa'],
    ['changi', 'Changi'],
    ['singlish', 'Singlish'],
]);

const BUILTIN_UPPERCASE_ACRONYMS = new Set([
    'SG',
    'HDB',
    'MRT',
    'LRT',
    'DJ',
    'VIP',
    'TV',
    'USA',
    'NYC',
    'UK',
    'LA',
]);

function capitalizeFirstLetter(text) {
    return String(text || '').replace(/\p{L}/u, (ch) => ch.toUpperCase());
}

function restoreFirstPersonI(word) {
    return String(word || '').replace(
        /^([^\p{L}]*)(i(?:['’](?:m|ll|ve|d(?:['’]ve)?|mma))?)([^\p{L}]*)$/iu,
        (_, prefix, core, suffix) => `${prefix}I${core.slice(1)}${suffix}`,
    );
}

function normalizeLyricWordCasing(rawWord, { isBlockStart = false, isProperNoun = false } = {}) {
    const word = String(rawWord ?? '').trim();
    if (!word) return '';

    if (isProperNoun) {
        return /\p{Lu}/u.test(word) ? word : capitalizeFirstLetter(word);
    }

    const strippedMatch = word.match(/^([^\p{L}]*)([\p{L}]+)((?:['’]s)?)([^\p{L}]*)$/u);
    let result;
    if (strippedMatch && BUILTIN_PROPER_NOUNS.has(strippedMatch[2].toLowerCase())) {
        result = `${strippedMatch[1]}${BUILTIN_PROPER_NOUNS.get(strippedMatch[2].toLowerCase())}${strippedMatch[3].toLowerCase()}${strippedMatch[4]}`;
    } else if (strippedMatch && BUILTIN_UPPERCASE_ACRONYMS.has(strippedMatch[2])) {
        result = `${strippedMatch[1]}${strippedMatch[2]}${strippedMatch[3].toLowerCase()}${strippedMatch[4]}`;
    } else {
        result = restoreFirstPersonI(word.toLowerCase());
    }

    if (isBlockStart && !isProperNoun) {
        const firstLetter = result.match(/\p{L}/u)?.[0];
        if (firstLetter && !/\p{Lu}/u.test(firstLetter)) {
            result = capitalizeFirstLetter(result);
        }
    }

    return result;
}

function normalizeLyricBlockWords(wordSlice, { properNounIndices = null } = {}) {
    if (!Array.isArray(wordSlice) || wordSlice.length === 0) return [];
    const properSet = properNounIndices instanceof Set
        ? properNounIndices
        : new Set(Array.isArray(properNounIndices) ? properNounIndices : []);

    return wordSlice.map((entry, idx) => {
        const isString = typeof entry === 'string';
        const rawWord = isString ? entry : entry?.word ?? entry?.text ?? '';
        const normalized = normalizeLyricWordCasing(rawWord, {
            isBlockStart: idx === 0,
            isProperNoun: properSet.has(idx),
        });
        if (isString) return normalized;
        return { ...entry, word: normalized };
    });
}

function normalizeLyricLineText(text, { properNounIndices = null } = {}) {
    const trimmed = String(text || '').trim();
    if (!trimmed || isPlaceholderLyric(trimmed)) return trimmed;
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    return joinLyricTokens(normalizeLyricBlockWords(tokens, { properNounIndices }));
}

function extractProperNounWordIndices(parsed, wordCount) {
    const raw = parsed?.properNounWords;
    const indices = new Set();
    if (!Array.isArray(raw) || raw.length === 0) return indices;

    for (const item of raw) {
        if (Number.isInteger(item) && item >= 0 && item < wordCount) {
            indices.add(item);
        }
    }

    return indices;
}

function buildBlockFromWordSlice(wordSlice, maxDurationSecs = null, { properNounIndices = null } = {}) {
    const casedSlice = normalizeLyricBlockWords(wordSlice, { properNounIndices });
    const first = casedSlice[0];
    const last = casedSlice[casedSlice.length - 1];
    const hasMaxDuration = Number.isFinite(maxDurationSecs) && maxDurationSecs > 0;
    const maxEndCap = hasMaxDuration ? Number(maxDurationSecs.toFixed(2)) : null;
    const start = Number(first.start.toFixed(2));
    let end = Number(Math.max(first.start + 0.05, last.end).toFixed(2));
    if (maxEndCap !== null) {
        end = Math.min(end, maxEndCap);
    }
    end = Math.max(start, end);
    const words = casedSlice.map((w) => {
        const wStartRaw = Number(w.start.toFixed(2));
        const wStart = maxEndCap !== null ? Math.min(wStartRaw, maxEndCap) : wStartRaw;
        const wEndRaw = Number(Math.max(w.start, w.end).toFixed(2));
        const wEnd = Math.max(wStart, maxEndCap !== null ? Math.min(wEndRaw, maxEndCap) : wEndRaw);
        return { word: w.word, start: wStart, end: wEnd };
    });
    const text = joinLyricTokens(casedSlice.map((w) => w.word));
    return { start, end, text, words };
}

function formatWordsForAi(windowWords) {
    const parts = [];
    for (let i = 0; i < windowWords.length; i += 1) {
        const w = windowWords[i];
        parts.push(`${i}:${w.word}(${w.start.toFixed(2)}-${w.end.toFixed(2)})`);
        if (i < windowWords.length - 1) {
            const gap = windowWords[i + 1].start - w.end;
            if (gap >= AI_WORD_GAP_MARKER_SECS) {
                parts.push(`[gap ${gap.toFixed(2)}s]`);
            }
        }
    }
    return parts.join(' ');
}

async function refineWordsIntoSemanticBlocks(words, { maxDurationSecs = null, client } = {}) {
    const normalizedWords = normalizeTimedWords(words, maxDurationSecs);
    if (normalizedWords.length === 0) return [];

    const totalSpan = normalizedWords[normalizedWords.length - 1].end - normalizedWords[0].start;
    if (normalizedWords.length <= 4 && totalSpan <= 4.5) {
        return [buildBlockFromWordSlice(normalizedWords, maxDurationSecs)];
    }

    const windows = chunkWordsForAi(normalizedWords);
    const system = `You are a music video lyric subtitle editor specializing in natural phrasing for English, Japanese, Korean, Chinese, Malay, Tamil, and mixed-language lyrics.
Partition the supplied numbered lyric words (indices 0 to N-1) into clean, readable subtitle caption blocks.

RULES:
1. Break ONLY at natural grammatical, lyrical, or vocal phrase boundaries (sentences, clauses, breath/pause markers, repeated refrains). Do NOT cut mid-word in Japanese, Chinese, Korean, or any other language; group character-level or chunked CJK tokens into readable phrases.
2. Aim for 3 to 7 words per caption block (short, punchy single-clause lines like "you're feeling kind of down" followed by "from all of this emotions" rather than merging two clauses into 10+ words; hard maximum: 10 words unless a single indivisible phrase requires up to 12; for CJK/Japanese/Chinese chunked tokens, prefer roughly 6-14 characters per block where natural).
3. NEVER strand a dangling subject, verb, article, preposition, or modifier at the end of a block when the rest of its phrase immediately follows (for example, do NOT end a line with "I stop", "your", "what a", "the", "a", "in", "to", "keeping", or "of"). Keep "I stop living in your thoughts" together or break cleanly after a complete clause like "what a sick emotion".
4. Preserve every word in order with exact contiguous full coverage from 0 to N-1: blocks[0].startWord === 0, blocks[k].startWord === blocks[k-1].endWord + 1, and blocks[last].endWord === N-1.
5. Also return "properNounWords": an array of integer word indices (0 to N-1) ONLY for genuine proper nouns (people, places, nationalities, brands, deities, days/months, e.g., Singapore, Merlion, Changi, Tuesday) or genuine acronyms/initialisms (e.g., SG, HDB, MRT, DJ, VIP, NYC). Do NOT include ordinary common words just because Whisper capitalized them (like "My", "Start", "The", "Eternity", "Break", "And"), and do NOT include "I" or its contractions (those are handled automatically). Return [] if there are none.
6. Return ONLY JSON in the shape: {"blocks":[{"startWord":0,"endWord":4},{"startWord":5,"endWord":10}],"properNounWords":[]}.`;

    const allBlocks = [];
    for (const windowWords of windows) {
        const user = `Total words: ${windowWords.length} (valid indices 0 to ${windowWords.length - 1}).
Numbered transcript words with timestamps and audible pauses:
${formatWordsForAi(windowWords)}`;

        const plan = await requestOpenAiJson({
            ...(client ? { client } : {}),
            purpose: 'semantic lyric caption splitting',
            temperature: 0.1,
            maxTokens: 4096,
            system,
            user,
            validate: (parsed) => ({
                blocks: validateSemanticBlockRanges(parsed, windowWords.length),
                properNounWords: extractProperNounWordIndices(parsed, windowWords.length),
            }),
        });

        for (const range of plan.blocks) {
            const localProperNouns = new Set();
            for (let i = range.startWord; i <= range.endWord; i += 1) {
                if (plan.properNounWords.has(i)) {
                    localProperNouns.add(i - range.startWord);
                }
            }
            const block = buildBlockFromWordSlice(
                windowWords.slice(range.startWord, range.endWord + 1),
                maxDurationSecs,
                { properNounIndices: localProperNouns },
            );
            if (block.text) allBlocks.push(block);
        }
    }

    return allBlocks;
}

function buildTimedSegmentsFromWords(rawWords, maxDurationSecs = null) {
    const words = normalizeTimedWords(rawWords, maxDurationSecs)
        .map(({ word, start, end }) => ({ start, end, text: word }));

    if (words.length === 0) return [];

    const segments = [];
    let current = [];

    const flush = () => {
        if (current.length === 0) return;
        const block = buildBlockFromWordSlice(
            current.map((w) => ({ word: w.text, start: w.start, end: w.end })),
            maxDurationSecs,
        );
        if (block.text) segments.push(block);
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
            text: normalizeLyricLineText(words.join(' ')),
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

    const texts = chunks.map((chunk) => normalizeLyricLineText(chunk.join(' ')));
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

const WHISPER_BOILERPLATE_PATTERN = /^(?:thanks?(?:\s+you)?\s+for\s+watching|please\s+subscribe|like\s+and\s+subscribe|subscribe\s+to\s+(?:my|our|the)\s+channel|subtitles?\s+by\b.*|captions?\s+by\b.*|transcribed\s+by\b.*|amara\.org\b.*|ご視聴ありがとうございました|チャンネル登録.*|字幕作成.*|시청해\s*주셔서\s*감사합니다|구독과\s*좋아요.*|mbc\s*뉴스.*|자막\s*제공.*|感谢观看|感謝觀看|请订阅.*|請訂閱.*|字幕由.*)$/i;

function isBoilerplateText(text) {
    const cleaned = String(text || '')
        .normalize('NFKC')
        .trim()
        .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
    if (!cleaned) return false;
    return WHISPER_BOILERPLATE_PATTERN.test(cleaned);
}

function countSegmentWords(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return 0;
    return trimmed.split(/\s+/).filter(Boolean).length;
}

function filterWhisperHallucinations(segments) {
    if (!Array.isArray(segments) || segments.length === 0) return [];

    const len = segments.length;
    const filtered = segments.filter((seg, idx) => {
        const start = Number(seg?.start ?? seg?.startTime ?? 0);
        const end = Math.max(start, Number(seg?.end ?? seg?.endTime ?? start));
        const duration = end - start;
        if (isBoilerplateText(seg?.text ?? seg?.lyrics) && (idx === 0 || idx === len - 1 || duration <= 1.5)) {
            return false;
        }
        return true;
    });

    while (filtered.length > 1) {
        const first = filtered[0];
        const second = filtered[1];
        const firstStart = Number(first?.start ?? first?.startTime ?? 0);
        const firstEnd = Math.max(firstStart, Number(first?.end ?? first?.endTime ?? firstStart));
        const secondStart = Number(second?.start ?? second?.startTime ?? firstEnd);
        if (
            firstStart <= 0.5 &&
            (firstEnd - firstStart) <= 0.35 &&
            countSegmentWords(first?.text ?? first?.lyrics) <= 2 &&
            (secondStart - firstEnd) >= 4.0
        ) {
            filtered.shift();
            continue;
        }
        break;
    }

    while (filtered.length > 1) {
        const last = filtered[filtered.length - 1];
        const prev = filtered[filtered.length - 2];
        const lastStart = Number(last?.start ?? last?.startTime ?? 0);
        const lastEnd = Math.max(lastStart, Number(last?.end ?? last?.endTime ?? lastStart));
        const prevEnd = Number(prev?.end ?? prev?.endTime ?? prev?.start ?? prev?.startTime ?? 0);
        if (
            (lastEnd - lastStart) <= 0.35 &&
            countSegmentWords(last?.text ?? last?.lyrics) <= 3 &&
            (lastStart - prevEnd) >= 4.0
        ) {
            filtered.pop();
            continue;
        }
        break;
    }

    return filtered;
}

function normalizeFallbackSegments(rawSegments, maxDurationSecs = null) {
    if (!Array.isArray(rawSegments)) return [];
    return rawSegments.flatMap((seg) => splitLongFallbackSegment(seg, maxDurationSecs));
}

async function transcribeMediaBuffer({ fileName, mediaBuffer, mimeType, maxDurationSecs = null, referenceLyrics = null, refineBlocksWithAi, aiClient }) {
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
    const normalizedWords = normalizeTimedWords(responseBody.words, audioDuration);
    const timedWords = normalizedWords.length > 0
        ? normalizedWords
        : expandSegmentsToTimedWords(responseBody.segments || [], audioDuration);
    const shouldRefineWithAi = refineBlocksWithAi ?? (process.env.NODE_ENV !== 'test');

    const parsedReference = parseReferenceLyrics(referenceLyrics);
    if (parsedReference.lines.length > 0 && timedWords.length > 0) {
        const filteredRawSegments = Array.isArray(responseBody.segments)
            ? filterWhisperHallucinations(responseBody.segments)
            : [];
        let cleanedTimedWords = timedWords;
        if (normalizedWords.length === 0 && filteredRawSegments.length > 0) {
            cleanedTimedWords = expandSegmentsToTimedWords(filteredRawSegments, audioDuration);
        }

        const aligned = await alignReferenceLyricsToTimedWords(referenceLyrics, cleanedTimedWords, {
            maxDurationSecs: audioDuration,
            allowAi: shouldRefineWithAi && Boolean(process.env.OPENAI_API_KEY),
            aiClient,
        });

        if (aligned.segments.length > 0) {
            const segments = aligned.segments;
            const formattedLyrics = segments
                .map((s) => s.text.trim())
                .filter(Boolean)
                .join('\n');

            const detected = resolveDetectedLanguages({
                whisperLanguage: responseBody.language,
                lyrics: formattedLyrics || rawLyrics,
            });

            console.log(`[Whisper] Aligned reference lyrics for ${fileName}: refLines=${segments.length}, matchedWords=${aligned.stats.matchedRefWords}/${aligned.stats.totalRefWords} (${Math.round(aligned.stats.matchRatio * 100)}%), mode=${aligned.stats.mode}, lang=${detected.rawLanguage || 'unknown'}, duration=${audioDuration ?? 'unknown'}`);

            return {
                lyrics: formattedLyrics,
                rawLyrics,
                segments,
                alignment: aligned.stats,
                detectedLanguage: detected.rawLanguage,
                detectedLanguages: detected.languages,
                detectedOtherLanguages: detected.otherLanguages,
                model: process.env.OPENAI_TRANSCRIPTION_MODEL || DEFAULT_TRANSCRIPTION_MODEL,
            };
        }
    }

    let aiBlocks = null;
    if (shouldRefineWithAi && process.env.OPENAI_API_KEY && timedWords.length > 0) {
        try {
            aiBlocks = await refineWordsIntoSemanticBlocks(timedWords, {
                maxDurationSecs: audioDuration,
                client: aiClient,
            });
        } catch (aiError) {
            console.warn(`[Whisper] Semantic caption refinement failed; falling back to deterministic splitting: ${aiError.message}`);
        }
    }

    const wordSegments = buildTimedSegmentsFromWords(responseBody.words, audioDuration);
    const rawCandidateSegments = aiBlocks && aiBlocks.length > 0
        ? aiBlocks
        : wordSegments.length > 0
            ? wordSegments
            : normalizeFallbackSegments(responseBody.segments || [], audioDuration);
    const segments = filterWhisperHallucinations(rawCandidateSegments);

    if (rawCandidateSegments.length > 0 && segments.length === 0) {
        const error = new Error('No usable vocals were detected. Try a clearer audio track with less silence or instrumental-only content.');
        error.status = 422;
        throw error;
    }

    const formattedLyrics = segments.length > 0
        ? segments
            .map(s => s.text.trim())
            .filter(Boolean)
            .join('\n')
        : formatLyricsDraft(rawLyrics);

    const detected = resolveDetectedLanguages({
        whisperLanguage: responseBody.language,
        lyrics: formattedLyrics || rawLyrics,
    });

    console.log(`[Whisper] Transcribed ${fileName}: words=${Array.isArray(responseBody.words) ? responseBody.words.length : 0}, rawSegments=${Array.isArray(responseBody.segments) ? responseBody.segments.length : 0}, finalBlocks=${segments.length}, mode=${aiBlocks?.length ? 'ai' : 'deterministic'}, lang=${detected.rawLanguage || 'unknown'}, duration=${audioDuration ?? 'unknown'}`);

    return {
        lyrics: formattedLyrics,
        rawLyrics,
        segments,
        detectedLanguage: detected.rawLanguage,
        detectedLanguages: detected.languages,
        detectedOtherLanguages: detected.otherLanguages,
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
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\[.*?\]/g, '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/[^\p{L}\p{M}\p{N}\s]/gu, '')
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
                    ...(b.words?.length ? { words: b.words } : {}),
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
                    ...(m.words?.length ? { words: m.words } : {}),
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
    chunkWordsForAi,
    DEFAULT_TRANSCRIPTION_MODEL,
    expandSegmentsToTimedWords,
    extractProperNounWordIndices,
    filterWhisperHallucinations,
    splitLongFallbackSegment,
    formatLyricsDraft,
    generateFallbackSegmentsFromLyrics,
    getTranscriptionConfigStatus,
    MAX_TRANSCRIPTION_BYTES,
    isPromptEcho,
    joinLyricTokens,
    normalizeLyricBlockWords,
    normalizeLyricLineText,
    normalizeLyricWordCasing,
    normalizeMimeType,
    normalizeTimedWords,
    refineWordsIntoSemanticBlocks,
    syncSongTranscriptionSegments,
    transcribeMedia,
    transcribeMediaBuffer,
    validateSemanticBlockRanges,
};

