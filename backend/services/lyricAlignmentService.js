const { requestOpenAiJson } = require('./openaiJsonService');
const { isInstrumentalPlaceholderText, isPlaceholderLyric } = require('../utils/sceneBlocks');

const LRC_TIMESTAMP_RE = /^(?:\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]\s*)+/;
const BARE_SECTION_LABEL_RE = /^(?:(?:pre|post)[\s-]?)?(?:verse|chorus|bridge|intro|outro|hook|refrain|instrumental|interlude|solo|break)(?:\s+\d+)?\s*:$/i;
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const MAX_LINE_TOKENS = 14;
const FULL_DP_CELL_LIMIT = 1_000_000;
const AI_ALIGNMENT_MATCH_THRESHOLD = 0.55;
const AI_WORD_GAP_MARKER_SECS = 0.35;

const WHISPER_BOILERPLATE_PHRASES = [
    /^thanks?(?:\s+you)?\s+for\s+watching$/i,
    /^please\s+subscribe$/i,
    /^like\s+and\s+subscribe$/i,
    /^subscribe\s+to\s+(?:my|our|the)\s+channel$/i,
    /^subtitles?\s+by\b/i,
    /^captions?\s+by\b/i,
    /^transcribed\s+by\b/i,
    /^amara\s*org\b/i,
    /^ご視聴ありがとうございました$/i,
    /^チャンネル登録/i,
    /^字幕作成/i,
    /^시청해\s*주셔서\s*감사합니다$/i,
    /^구독과\s*좋아요/i,
    /^mbc\s*뉴스/i,
    /^자막\s*제공/i,
    /^感谢观看$/i,
    /^感謝觀看$/i,
    /^请订阅/i,
    /^請訂閱/i,
    /^字幕由/i,
];

const EQUIVALENCE_GROUPS = [
    ['cause', 'because', 'cuz', 'cos'],
    ['til', 'till', 'until'],
    ['hear', 'here'],
    ['there', 'their', 'theyre'],
    ['your', 'youre'],
    ['see', 'sea'],
    ['know', 'no'],
    ['new', 'knew'],
    ['right', 'write'],
    ['sun', 'son'],
    ['one', 'won'],
    ['to', 'too', 'two'],
    ['for', 'four'],
    ['by', 'buy'],
    ['our', 'hour'],
    ['cant', 'cannot'],
    ['gonna', 'going'],
    ['wanna', 'want'],
    ['skies', 'sky'],
    ['im', 'i'],
];

const EQUIVALENCE_MAP = new Map();
for (const group of EQUIVALENCE_GROUPS) {
    for (const token of group) {
        if (!EQUIVALENCE_MAP.has(token)) {
            EQUIVALENCE_MAP.set(token, new Set(group));
        } else {
            const set = EQUIVALENCE_MAP.get(token);
            for (const other of group) set.add(other);
        }
    }
}

const OP_NONE = 0;
const OP_SKIP_W = 1;
const OP_SKIP_R = 2;
const OP_MATCH_1_1 = 3;
const OP_MATCH_1_2 = 4;
const OP_MATCH_1_3 = 5;
const OP_MATCH_2_1 = 6;

function stripLrcTimestamps(line) {
    return String(line || '').replace(LRC_TIMESTAMP_RE, '').trim();
}

function normalizeTokenForMatch(token) {
    const cleaned = String(token || '')
        .normalize('NFC')
        .toLowerCase()
        .replace(/[’‘]/g, "'")
        .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
    return cleaned.replace(/[^\p{L}\p{M}\p{N}]/gu, '');
}

function extractHyphenFinalStem(rawToken) {
    const trimmed = String(rawToken || '')
        .normalize('NFC')
        .replace(/[’‘]/g, "'")
        .replace(/^[^\p{L}\p{M}\p{N}-]+|[^\p{L}\p{M}\p{N}-]+$/gu, '');
    if (!trimmed.includes('-')) return null;
    const parts = trimmed.split('-').map((p) => normalizeTokenForMatch(p)).filter(Boolean);
    if (parts.length < 2) return null;
    return parts[parts.length - 1];
}

function phoneticKey(norm) {
    const value = normalizeTokenForMatch(norm);
    if (!value) return '';
    if (CJK_CHAR_RE.test(value)) return value;

    let key = value
        .replace(/ph/g, 'f')
        .replace(/ck/g, 'k')
        .replace(/qu/g, 'kw')
        .replace(/kn/g, 'n')
        .replace(/wr/g, 'r')
        .replace(/gh/g, '')
        .replace(/wh/g, 'w')
        .replace(/c/g, 'k');

    // Collapse duplicate consecutive letters
    key = key.replace(/(.)\1+/g, '$1');

    if (key.length <= 1) return key;
    const first = key[0];
    const rest = key.slice(1).replace(/[aeiouy]/g, '');
    return `${first}${rest}`.replace(/(.)\1+/g, '$1');
}

function levenshteinDistance(a, b) {
    if (a === b) return 0;
    const lenA = a.length;
    const lenB = b.length;
    if (lenA === 0) return lenB;
    if (lenB === 0) return lenA;

    let prev = new Uint16Array(lenB + 1);
    let curr = new Uint16Array(lenB + 1);
    for (let j = 0; j <= lenB; j += 1) prev[j] = j;

    for (let i = 1; i <= lenA; i += 1) {
        curr[0] = i;
        const charA = a.charCodeAt(i - 1);
        for (let j = 1; j <= lenB; j += 1) {
            const cost = charA === b.charCodeAt(j - 1) ? 0 : 1;
            const del = prev[j] + 1;
            const ins = curr[j - 1] + 1;
            const sub = prev[j - 1] + cost;
            curr[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
        }
        const tmp = prev;
        prev = curr;
        curr = tmp;
    }

    return prev[lenB];
}

function coreSimilarity(coreA, coreB, phonA, phonB) {
    if (!coreA || !coreB) return 0;
    if (coreA === coreB) return 1.0;

    let best = 0;
    const eqGroup = EQUIVALENCE_MAP.get(coreA);
    if (eqGroup && eqGroup.has(coreB)) {
        best = 0.92;
    }

    const maxLen = Math.max(coreA.length, coreB.length);
    if (maxLen > 0) {
        const levSim = 1 - (levenshteinDistance(coreA, coreB) / maxLen);
        if (levSim > best) best = levSim;
    }

    if (coreA.length >= 2 && coreB.length >= 2 && phonA && phonA === phonB) {
        if (0.78 > best) best = 0.78;
    }

    return best;
}

function tokenSimilarity(rawA, rawB) {
    const coreA = normalizeTokenForMatch(rawA);
    const coreB = normalizeTokenForMatch(rawB);
    if (!coreA || !coreB) return 0;
    if (coreA === coreB) return 1.0;

    const phonA = phoneticKey(coreA);
    const phonB = phoneticKey(coreB);
    let best = coreSimilarity(coreA, coreB, phonA, phonB);

    const stemA = extractHyphenFinalStem(rawA);
    if (stemA && stemA.length >= 2) {
        const stemSim = coreSimilarity(stemA, coreB, phoneticKey(stemA), phonB);
        if (stemSim >= 0.85 && Math.max(0.85, stemSim * 0.96) > best) {
            best = Math.max(0.85, stemSim * 0.96);
        }
    }

    const stemB = extractHyphenFinalStem(rawB);
    if (stemB && stemB.length >= 2) {
        const stemSim = coreSimilarity(coreA, stemB, phonA, phoneticKey(stemB));
        if (stemSim >= 0.85 && Math.max(0.85, stemSim * 0.96) > best) {
            best = Math.max(0.85, stemSim * 0.96);
        }
    }

    return Number(best.toFixed(4));
}

function tokenizeDisplayLine(line) {
    const cleaned = String(line || '').trim().replace(/\s+/g, ' ');
    if (!cleaned) return [];
    if (!/\s/.test(cleaned) && CJK_CHAR_RE.test(cleaned)) {
        return Array.from(cleaned).filter((ch) => ch.trim().length > 0);
    }
    return cleaned.split(/\s+/).filter(Boolean);
}

function splitLongDisplayLine(line) {
    const cleaned = String(line || '').trim().replace(/\s+/g, ' ');
    if (!cleaned) return [];
    if (!/\s/.test(cleaned) && CJK_CHAR_RE.test(cleaned)) {
        return [cleaned];
    }

    const tokens = cleaned.split(/\s+/).filter(Boolean);
    if (tokens.length <= MAX_LINE_TOKENS) {
        return [cleaned];
    }

    const midpoint = Math.floor(tokens.length / 2);
    let splitIdx = -1;
    let bestDistance = Infinity;

    for (let i = 3; i < tokens.length - 3; i += 1) {
        const tok = tokens[i];
        if (/[,;:\u2014\u2013-]$/.test(tok)) {
            const dist = Math.abs((i + 1) - midpoint);
            if (dist < bestDistance) {
                bestDistance = dist;
                splitIdx = i + 1;
            }
        }
    }

    if (splitIdx === -1) {
        splitIdx = midpoint;
    }

    const left = tokens.slice(0, splitIdx).join(' ');
    const right = tokens.slice(splitIdx).join(' ');
    return [...splitLongDisplayLine(left), ...splitLongDisplayLine(right)];
}

function parseReferenceLyrics(rawLyrics) {
    const empty = { lines: [], words: [], totalWords: 0 };
    if (!rawLyrics || typeof rawLyrics !== 'string') return empty;
    const trimmedInput = rawLyrics.trim();
    if (!trimmedInput || isInstrumentalPlaceholderText(trimmedInput)) return empty;

    const rawLines = trimmedInput.split(/\r?\n/);
    const lines = [];
    const words = [];

    for (const rawLine of rawLines) {
        const withoutLrc = stripLrcTimestamps(rawLine);
        if (!withoutLrc) continue;
        if (isPlaceholderLyric(withoutLrc)) continue;
        if (BARE_SECTION_LABEL_RE.test(withoutLrc)) continue;

        const displayChunks = splitLongDisplayLine(withoutLrc);
        for (const text of displayChunks) {
            const tokens = tokenizeDisplayLine(text);
            if (tokens.length === 0) continue;

            const lineIndex = lines.length;
            const startWordIndex = words.length;
            const lineWords = [];

            tokens.forEach((tok, wordInLine) => {
                const norm = normalizeTokenForMatch(tok);
                const entry = {
                    globalIndex: words.length,
                    lineIndex,
                    wordInLine,
                    text: tok,
                    norm,
                    phonetic: phoneticKey(norm),
                };
                words.push(entry);
                lineWords.push(entry);
            });

            lines.push({
                lineIndex,
                text,
                startWordIndex,
                endWordIndex: words.length - 1,
                words: lineWords,
            });
        }
    }

    return {
        lines,
        words,
        totalWords: words.length,
    };
}

function isBoilerplatePhraseText(text) {
    const normalized = String(text || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!normalized) return false;
    return WHISPER_BOILERPLATE_PHRASES.some((re) => re.test(normalized));
}

function filterBoilerplateTimedWords(timedWords) {
    if (!Array.isArray(timedWords) || timedWords.length === 0) return [];
    const cleaned = timedWords
        .map((item) => {
            const word = String(item?.word ?? item?.text ?? '').trim();
            const start = Number(item?.start);
            const end = Number(item?.end);
            if (!word || !Number.isFinite(start) || !Number.isFinite(end)) return null;
            return {
                word,
                start: Math.max(0, start),
                end: Math.max(Math.max(0, start), end),
            };
        })
        .filter(Boolean);

    if (cleaned.length === 0) return [];

    // Trim trailing boilerplate window (up to 6 words)
    let endIdx = cleaned.length;
    for (let windowLen = Math.min(6, endIdx); windowLen >= 2; windowLen -= 1) {
        const tailText = cleaned.slice(endIdx - windowLen, endIdx).map((w) => w.word).join(' ');
        if (isBoilerplatePhraseText(tailText)) {
            endIdx -= windowLen;
            break;
        }
    }

    // Trim leading boilerplate window (up to 6 words)
    let startIdx = 0;
    for (let windowLen = Math.min(6, endIdx - startIdx); windowLen >= 2; windowLen -= 1) {
        const headText = cleaned.slice(startIdx, startIdx + windowLen).map((w) => w.word).join(' ');
        if (isBoilerplatePhraseText(headText)) {
            startIdx += windowLen;
            break;
        }
    }

    return cleaned.slice(startIdx, endIdx);
}

function distributeWordsOverSpan(wordIndices, spanStart, spanEnd, refWords, timings) {
    if (!Array.isArray(wordIndices) || wordIndices.length === 0) return;
    const safeStart = Math.max(0, Number(spanStart) || 0);
    const safeEnd = Math.max(safeStart, Number(spanEnd) || safeStart);
    const totalDuration = Math.max(0, safeEnd - safeStart);

    const weights = wordIndices.map((rIdx) => {
        const text = refWords[rIdx]?.norm || refWords[rIdx]?.text || 'a';
        return Math.max(1, text.length);
    });
    const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;

    let cursorWeight = 0;
    let prevEnd = safeStart;

    for (let k = 0; k < wordIndices.length; k += 1) {
        const rIdx = wordIndices[k];
        const wStart = k === 0 ? safeStart : prevEnd;
        cursorWeight += weights[k];
        const rawEnd = k === wordIndices.length - 1
            ? safeEnd
            : safeStart + (totalDuration * (cursorWeight / totalWeight));
        const wEnd = k === wordIndices.length - 1
            ? Math.max(wStart, safeEnd)
            : Math.min(safeEnd, Math.max(wStart, rawEnd));
        prevEnd = wEnd;
        timings[rIdx] = { start: wStart, end: wEnd };
    }
}

function distributeRangeOverSpan(rStart, rEnd, spanStart, spanEnd, refWords, timings) {
    const indices = [];
    for (let idx = rStart; idx <= rEnd; idx += 1) indices.push(idx);
    distributeWordsOverSpan(indices, spanStart, spanEnd, refWords, timings);
}

function fillMissedRefGap(unmatchedIndices, prevLineIndex, nextLineIndex, gapStart, gapEnd, refWords, timings) {
    if (unmatchedIndices.length === 0) return;
    const safeStart = Math.max(0, gapStart);
    const safeEnd = Math.max(safeStart, gapEnd);
    const gapDuration = safeEnd - safeStart;
    const tightThreshold = Math.max(2.5, unmatchedIndices.length * 0.75);

    if (gapDuration <= tightThreshold) {
        distributeWordsOverSpan(unmatchedIndices, safeStart, safeEnd, refWords, timings);
        return;
    }

    // Large gap (likely an instrumental break): keep partial lines attached to their
    // neighboring anchor edges and never stretch missed lines across the entire silence.
    const prefix = [];
    const suffix = [];
    const middle = [];

    let i = 0;
    while (i < unmatchedIndices.length && prevLineIndex !== null && refWords[unmatchedIndices[i]].lineIndex === prevLineIndex) {
        prefix.push(unmatchedIndices[i]);
        i += 1;
    }

    let j = unmatchedIndices.length - 1;
    while (j >= i && nextLineIndex !== null && refWords[unmatchedIndices[j]].lineIndex === nextLineIndex) {
        suffix.unshift(unmatchedIndices[j]);
        j -= 1;
    }

    for (let k = i; k <= j; k += 1) {
        middle.push(unmatchedIndices[k]);
    }

    let interiorStart = safeStart;
    let interiorEnd = safeEnd;

    if (prefix.length > 0) {
        const available = Math.max(0, interiorEnd - interiorStart);
        const span = Math.min(available, Math.max(0.25, prefix.length * 0.42));
        distributeWordsOverSpan(prefix, interiorStart, interiorStart + span, refWords, timings);
        interiorStart += span;
    }

    if (suffix.length > 0) {
        const available = Math.max(0, interiorEnd - interiorStart);
        const span = Math.min(available, Math.max(0.25, suffix.length * 0.42));
        distributeWordsOverSpan(suffix, interiorEnd - span, interiorEnd, refWords, timings);
        interiorEnd -= span;
    }

    if (middle.length > 0) {
        const lineGroups = [];
        for (const rIdx of middle) {
            const lIdx = refWords[rIdx].lineIndex;
            if (lineGroups.length === 0 || lineGroups[lineGroups.length - 1].lineIndex !== lIdx) {
                lineGroups.push({ lineIndex: lIdx, indices: [rIdx] });
            } else {
                lineGroups[lineGroups.length - 1].indices.push(rIdx);
            }
        }

        const remainingSpan = Math.max(0, interiorEnd - interiorStart);
        const slotWidth = remainingSpan / lineGroups.length;
        const pad = lineGroups.length > 1 ? Math.min(0.4, slotWidth * 0.1) : 0;

        lineGroups.forEach((group, gIdx) => {
            const slotStart = interiorStart + gIdx * slotWidth;
            const slotEnd = slotStart + slotWidth;
            const maxLineSpan = Math.max(0.8, group.indices.length * 0.45);
            const targetSpan = Math.min(Math.max(0, slotWidth - pad * 2), maxLineSpan);
            const center = (slotStart + slotEnd) / 2;
            const lineStart = Math.max(interiorStart, center - targetSpan / 2);
            const lineEnd = Math.min(interiorEnd, lineStart + targetSpan);
            distributeWordsOverSpan(group.indices, lineStart, lineEnd, refWords, timings);
        });
    }
}

function finalizeSegmentsFromTimings(parsedRef, timings, maxDurationSecs = null) {
    const hasMax = Number.isFinite(maxDurationSecs) && maxDurationSecs > 0;
    const cap = hasMax ? Number(maxDurationSecs) : null;
    const totalWords = parsedRef.words.length;

    const clamped = new Array(totalWords);
    let prevEnd = 0;

    for (let idx = 0; idx < totalWords; idx += 1) {
        const raw = timings[idx] || { start: prevEnd, end: prevEnd };
        let start = Math.max(0, Number.isFinite(raw.start) ? raw.start : prevEnd);
        let end = Math.max(start, Number.isFinite(raw.end) ? raw.end : start);

        if (cap !== null) {
            start = Math.min(start, cap);
            end = Math.min(end, cap);
        }

        if (start < prevEnd) {
            start = prevEnd;
        }
        if (end < start) {
            end = start;
        }

        const roundedStart = Number(start.toFixed(2));
        const roundedEnd = Number(Math.max(roundedStart, end).toFixed(2));
        prevEnd = roundedEnd;
        clamped[idx] = {
            word: parsedRef.words[idx].text,
            start: roundedStart,
            end: roundedEnd,
        };
    }

    return parsedRef.lines.map((line) => {
        const lineWords = clamped.slice(line.startWordIndex, line.endWordIndex + 1);
        const start = lineWords[0].start;
        const end = Math.max(start, lineWords[lineWords.length - 1].end);
        return {
            start,
            end,
            text: line.text,
            words: lineWords,
        };
    });
}

function alignReferenceLyricsDp(parsedRef, rawTimedWords, maxDurationSecs = null) {
    const refWords = parsedRef?.words || [];
    const M = refWords.length;
    const W = filterBoilerplateTimedWords(rawTimedWords);
    const N = W.length;

    if (M === 0 || N === 0) {
        return {
            segments: [],
            stats: { totalRefWords: M, matchedRefWords: 0, matchRatio: 0, mode: 'dp' },
        };
    }

    const cols = N + 1;
    const useBand = (M + 1) * (N + 1) > FULL_DP_CELL_LIMIT;
    const halfWidth = Math.max(120, Math.abs(M - N) + 120);
    const bandWidth = useBand ? Math.min(cols, (halfWidth * 2) + 1) : cols;

    // Banded storage: for row i, valid columns are [rowStart(i), rowEnd(i)].
    const rowStarts = new Int32Array(M + 1);
    const rowEnds = new Int32Array(M + 1);
    if (useBand) {
        for (let i = 0; i <= M; i += 1) {
            const center = Math.round((i * N) / M);
            rowStarts[i] = Math.max(0, center - halfWidth);
            rowEnds[i] = Math.min(N, center + halfWidth);
        }
    } else {
        for (let i = 0; i <= M; i += 1) {
            rowStarts[i] = 0;
            rowEnds[i] = N;
        }
    }

    const NEG_INF = -1e9;
    const stride = bandWidth;
    const dp = new Float32Array((M + 1) * stride);
    dp.fill(NEG_INF);
    const bt = new Uint8Array((M + 1) * stride);

    const getOffset = (i, j) => {
        if (j < rowStarts[i] || j > rowEnds[i]) return -1;
        return (i * stride) + (j - rowStarts[i]);
    };

    const getDp = (i, j) => {
        const off = getOffset(i, j);
        return off === -1 ? NEG_INF : dp[off];
    };

    const setDp = (i, j, score, op) => {
        const off = getOffset(i, j);
        if (off === -1) return;
        dp[off] = score;
        bt[off] = op;
    };

    setDp(0, 0, 0, OP_NONE);
    for (let j = 1; j <= Math.min(N, rowEnds[0]); j += 1) {
        setDp(0, j, j * -0.45, OP_SKIP_W);
    }

    const wText = W.map((w) => w.word);

    for (let i = 1; i <= M; i += 1) {
        const rStart = rowStarts[i];
        const rEnd = rowEnds[i];
        const rTok = refWords[i - 1].text;

        for (let j = rStart; j <= rEnd; j += 1) {
            let bestScore = NEG_INF;
            let bestOp = OP_NONE;

            // SKIP_R: skip reference word i-1
            const prevSkipR = getDp(i - 1, j);
            if (prevSkipR > NEG_INF / 2) {
                const s = prevSkipR - 0.55;
                if (s > bestScore) {
                    bestScore = s;
                    bestOp = OP_SKIP_R;
                }
            }

            // SKIP_W: skip Whisper word j-1
            if (j >= 1) {
                const prevSkipW = getDp(i, j - 1);
                if (prevSkipW > NEG_INF / 2) {
                    const s = prevSkipW - 0.45;
                    if (s > bestScore) {
                        bestScore = s;
                        bestOp = OP_SKIP_W;
                    }
                }
            }

            // MATCH_1_1
            if (j >= 1) {
                const prev11 = getDp(i - 1, j - 1);
                if (prev11 > NEG_INF / 2) {
                    const sim = tokenSimilarity(rTok, wText[j - 1]);
                    const delta = sim >= 0.45 ? 2.5 * sim : -1.15;
                    const s = prev11 + delta;
                    if (s > bestScore) {
                        bestScore = s;
                        bestOp = OP_MATCH_1_1;
                    }
                }
            }

            // MATCH_1_2: 1 ref word <-> 2 Whisper words
            if (j >= 2) {
                const prev12 = getDp(i - 1, j - 2);
                if (prev12 > NEG_INF / 2) {
                    const joinedW = `${wText[j - 2]}${wText[j - 1]}`;
                    const sim = tokenSimilarity(rTok, joinedW);
                    if (sim >= 0.62) {
                        const s = prev12 + (2.65 * sim);
                        if (s > bestScore) {
                            bestScore = s;
                            bestOp = OP_MATCH_1_2;
                        }
                    }
                }
            }

            // MATCH_1_3: 1 ref word <-> 3 Whisper words (e.g. To-to-tomorrow's <-> To to tomorrow's)
            if (j >= 3) {
                const prev13 = getDp(i - 1, j - 3);
                if (prev13 > NEG_INF / 2) {
                    const joinedW = `${wText[j - 3]}${wText[j - 2]}${wText[j - 1]}`;
                    const sim = tokenSimilarity(rTok, joinedW);
                    if (sim >= 0.65) {
                        const s = prev13 + (2.8 * sim);
                        if (s > bestScore) {
                            bestScore = s;
                            bestOp = OP_MATCH_1_3;
                        }
                    }
                }
            }

            // MATCH_2_1: 2 ref words <-> 1 Whisper word (e.g. you are <-> you're)
            if (i >= 2 && j >= 1) {
                const prev21 = getDp(i - 2, j - 1);
                if (prev21 > NEG_INF / 2) {
                    const joinedR = `${refWords[i - 2].text}${rTok}`;
                    const sim = tokenSimilarity(joinedR, wText[j - 1]);
                    if (sim >= 0.65) {
                        const s = prev21 + (2.65 * sim);
                        if (s > bestScore) {
                            bestScore = s;
                            bestOp = OP_MATCH_2_1;
                        }
                    }
                }
            }

            setDp(i, j, bestScore, bestOp);
        }
    }

    // Backtrack from (M, N)
    const rawAnchors = [];
    let ci = M;
    let cj = N;
    while (ci > 0 || cj > 0) {
        const off = getOffset(ci, cj);
        const op = off === -1 ? (cj > ci ? OP_SKIP_W : OP_SKIP_R) : bt[off];

        if (op === OP_MATCH_1_1) {
            const sim = tokenSimilarity(refWords[ci - 1].text, wText[cj - 1]);
            if (sim >= 0.45) {
                rawAnchors.push({ rStart: ci - 1, rEnd: ci - 1, wStart: cj - 1, wEnd: cj - 1 });
            }
            ci -= 1;
            cj -= 1;
        } else if (op === OP_MATCH_1_2) {
            rawAnchors.push({ rStart: ci - 1, rEnd: ci - 1, wStart: cj - 2, wEnd: cj - 1 });
            ci -= 1;
            cj -= 2;
        } else if (op === OP_MATCH_1_3) {
            rawAnchors.push({ rStart: ci - 1, rEnd: ci - 1, wStart: cj - 3, wEnd: cj - 1 });
            ci -= 1;
            cj -= 3;
        } else if (op === OP_MATCH_2_1) {
            rawAnchors.push({ rStart: ci - 2, rEnd: ci - 1, wStart: cj - 1, wEnd: cj - 1 });
            ci -= 2;
            cj -= 1;
        } else if (op === OP_SKIP_W) {
            cj -= 1;
        } else if (op === OP_SKIP_R) {
            ci -= 1;
        } else {
            if (ci > 0) ci -= 1;
            else cj -= 1;
        }
    }

    rawAnchors.reverse();

    const timings = new Array(M).fill(null);
    let matchedRefWords = 0;

    for (const anchor of rawAnchors) {
        const spanStart = W[anchor.wStart].start;
        const spanEnd = W[anchor.wEnd].end;
        const rCount = anchor.rEnd - anchor.rStart + 1;
        matchedRefWords += rCount;

        if (rCount === 1) {
            timings[anchor.rStart] = { start: spanStart, end: spanEnd };
        } else {
            distributeRangeOverSpan(anchor.rStart, anchor.rEnd, spanStart, spanEnd, refWords, timings);
        }
    }

    // Reconcile unmatched spans
    if (rawAnchors.length === 0) {
        // No lexical anchors at all: distribute proportionally across entire Whisper vocal span
        distributeRangeOverSpan(0, M - 1, W[0].start, W[N - 1].end, refWords, timings);
    } else {
        // Leading unmatched ref words (before first anchor)
        const firstAnchor = rawAnchors[0];
        if (firstAnchor.rStart > 0) {
            const leadingRef = [];
            for (let r = 0; r < firstAnchor.rStart; r += 1) leadingRef.push(r);
            const anchorStartTime = W[firstAnchor.wStart].start;
            const proximateW = W.slice(0, firstAnchor.wStart).filter((w) => (anchorStartTime - w.end) <= 4.0);

            if (proximateW.length > 0) {
                const spanStart = proximateW[0].start;
                const spanEnd = proximateW[proximateW.length - 1].end;
                if (leadingRef.length === proximateW.length) {
                    leadingRef.forEach((rIdx, k) => {
                        timings[rIdx] = { start: proximateW[k].start, end: proximateW[k].end };
                    });
                } else {
                    distributeWordsOverSpan(leadingRef, spanStart, spanEnd, refWords, timings);
                }
            } else {
                const estSpan = leadingRef.length * 0.42;
                const spanStart = Math.max(0, anchorStartTime - estSpan);
                distributeWordsOverSpan(leadingRef, spanStart, anchorStartTime, refWords, timings);
            }
        }

        // Interior unmatched ref spans between consecutive anchors
        for (let a = 0; a < rawAnchors.length - 1; a += 1) {
            const prevAnchor = rawAnchors[a];
            const nextAnchor = rawAnchors[a + 1];
            if (nextAnchor.rStart <= prevAnchor.rEnd + 1) continue;

            const unmatchedRef = [];
            for (let r = prevAnchor.rEnd + 1; r < nextAnchor.rStart; r += 1) unmatchedRef.push(r);
            const unmatchedW = W.slice(prevAnchor.wEnd + 1, nextAnchor.wStart);

            if (unmatchedW.length > 0) {
                if (unmatchedRef.length === unmatchedW.length) {
                    unmatchedRef.forEach((rIdx, k) => {
                        timings[rIdx] = { start: unmatchedW[k].start, end: unmatchedW[k].end };
                    });
                } else {
                    distributeWordsOverSpan(
                        unmatchedRef,
                        unmatchedW[0].start,
                        unmatchedW[unmatchedW.length - 1].end,
                        refWords,
                        timings,
                    );
                }
            } else {
                fillMissedRefGap(
                    unmatchedRef,
                    refWords[prevAnchor.rEnd].lineIndex,
                    refWords[nextAnchor.rStart].lineIndex,
                    W[prevAnchor.wEnd].end,
                    W[nextAnchor.wStart].start,
                    refWords,
                    timings,
                );
            }
        }

        // Trailing unmatched ref words (after last anchor)
        const lastAnchor = rawAnchors[rawAnchors.length - 1];
        if (lastAnchor.rEnd < M - 1) {
            const trailingRef = [];
            for (let r = lastAnchor.rEnd + 1; r < M; r += 1) trailingRef.push(r);
            const anchorEndTime = W[lastAnchor.wEnd].end;
            const proximateW = W.slice(lastAnchor.wEnd + 1).filter((w) => (w.start - anchorEndTime) <= 4.0);

            if (proximateW.length > 0) {
                const spanStart = proximateW[0].start;
                const spanEnd = proximateW[proximateW.length - 1].end;
                if (trailingRef.length === proximateW.length) {
                    trailingRef.forEach((rIdx, k) => {
                        timings[rIdx] = { start: proximateW[k].start, end: proximateW[k].end };
                    });
                } else {
                    distributeWordsOverSpan(trailingRef, spanStart, spanEnd, refWords, timings);
                }
            } else {
                const hasMax = Number.isFinite(maxDurationSecs) && maxDurationSecs > 0;
                const rawEnd = anchorEndTime + (trailingRef.length * 0.42);
                const spanEnd = hasMax ? Math.min(maxDurationSecs, rawEnd) : rawEnd;
                distributeWordsOverSpan(trailingRef, anchorEndTime, Math.max(anchorEndTime, spanEnd), refWords, timings);
            }
        }
    }

    const segments = finalizeSegmentsFromTimings(parsedRef, timings, maxDurationSecs);
    const matchRatio = M > 0 ? Number((matchedRefWords / M).toFixed(4)) : 0;

    return {
        segments,
        stats: {
            totalRefWords: M,
            matchedRefWords,
            matchRatio,
            mode: 'dp',
        },
    };
}

function formatTimedWordsForAi(words) {
    const parts = [];
    for (let i = 0; i < words.length; i += 1) {
        const w = words[i];
        parts.push(`${i}:${w.word}(${w.start.toFixed(2)}-${w.end.toFixed(2)})`);
        if (i < words.length - 1) {
            const gap = words[i + 1].start - w.end;
            if (gap >= AI_WORD_GAP_MARKER_SECS) {
                parts.push(`[gap ${gap.toFixed(2)}s]`);
            }
        }
    }
    return parts.join(' ');
}

function aiAlignmentValidationError(message) {
    const error = new Error(message);
    error.name = 'LyricAlignmentValidationError';
    return error;
}

function validateAiLineRanges(parsed, lineCount, wordCount) {
    const rawRanges = parsed?.lineRanges;
    if (!Array.isArray(rawRanges) || rawRanges.length !== lineCount) {
        throw aiAlignmentValidationError(`Expected exactly ${lineCount} lineRanges entries, got ${Array.isArray(rawRanges) ? rawRanges.length : 'non-array'}.`);
    }

    let minNextWord = 0;
    return rawRanges.map((entry, idx) => {
        if (!entry || entry.lineIndex !== idx) {
            throw aiAlignmentValidationError(`Entry ${idx} must have lineIndex=${idx}.`);
        }

        const { startWord, endWord } = entry;
        if (startWord === null && endWord === null) {
            return { lineIndex: idx, startWord: null, endWord: null };
        }
        if (!Number.isInteger(startWord) || !Number.isInteger(endWord)) {
            throw aiAlignmentValidationError(`Line ${idx} must have integer startWord/endWord or both null.`);
        }
        if (startWord < minNextWord || endWord < startWord || endWord >= wordCount) {
            throw aiAlignmentValidationError(`Line ${idx} has invalid range [${startWord}, ${endWord}] (min=${minNextWord}, max=${wordCount - 1}).`);
        }
        minNextWord = endWord + 1;
        return { lineIndex: idx, startWord, endWord };
    });
}

async function alignReferenceLyricsWithAi(parsedRef, rawTimedWords, { maxDurationSecs = null, client } = {}) {
    const lines = parsedRef?.lines || [];
    const W = filterBoilerplateTimedWords(rawTimedWords);
    if (lines.length === 0 || W.length === 0) {
        return {
            segments: [],
            stats: { totalRefWords: parsedRef?.totalWords || 0, matchedRefWords: 0, matchRatio: 0, mode: 'llm_assisted' },
        };
    }

    const system = `You are a lyric timing alignment assistant.
You are given:
1. Numbered OFFICIAL reference lyric lines (indices 0 to L-1).
2. Numbered Whisper transcript words with timestamps (indices 0 to N-1), which may contain mishearings, phonetic errors, or non-English errors.

Assign each official reference line to the matching contiguous range of Whisper word indices [startWord, endWord] (inclusive).
RULES:
1. Return exactly L entries in "lineRanges", in order from lineIndex 0 to L-1.
2. Matched ranges must be strictly non-overlapping and non-decreasing (next startWord > previous endWord).
3. If Whisper completely missed a line (no corresponding words), set both startWord and endWord to null.
4. Do NOT rewrite lyrics or invent timestamps.
5. Return ONLY JSON in the shape: {"lineRanges":[{"lineIndex":0,"startWord":0,"endWord":4},{"lineIndex":1,"startWord":null,"endWord":null}]}.`;

    const refLinesText = lines.map((line) => `${line.lineIndex}: ${line.text}`).join('\n');
    const user = `Official reference lines (${lines.length}):
${refLinesText}

Whisper timed words (${W.length}, valid indices 0 to ${W.length - 1}):
${formatTimedWordsForAi(W)}`;

    const lineRanges = await requestOpenAiJson({
        ...(client ? { client } : {}),
        purpose: 'reference lyric timing alignment',
        temperature: 0.1,
        maxTokens: 4096,
        system,
        user,
        validate: (parsed) => validateAiLineRanges(parsed, lines.length, W.length),
    });

    const timings = new Array(parsedRef.totalWords).fill(null);
    let matchedRefWords = 0;

    const matchedLineAnchors = [];
    for (const range of lineRanges) {
        const line = lines[range.lineIndex];
        if (range.startWord === null || range.endWord === null) continue;
        matchedLineAnchors.push({ lineIndex: range.lineIndex, startWord: range.startWord, endWord: range.endWord });

        const localParsed = {
            lines: [{
                lineIndex: 0,
                text: line.text,
                startWordIndex: 0,
                endWordIndex: line.words.length - 1,
                words: line.words.map((w, idx) => ({ ...w, globalIndex: idx, lineIndex: 0, wordInLine: idx })),
            }],
            words: line.words.map((w, idx) => ({ ...w, globalIndex: idx, lineIndex: 0, wordInLine: idx })),
            totalWords: line.words.length,
        };
        const localSlice = W.slice(range.startWord, range.endWord + 1);
        const localAligned = alignReferenceLyricsDp(localParsed, localSlice, maxDurationSecs);
        const localWords = localAligned.segments[0]?.words || [];
        matchedRefWords += line.words.length;

        line.words.forEach((word, k) => {
            if (localWords[k]) {
                timings[word.globalIndex] = { start: localWords[k].start, end: localWords[k].end };
            }
        });
    }

    // Interpolate any null lines cleanly between neighboring matched anchors
    if (matchedLineAnchors.length === 0) {
        distributeRangeOverSpan(0, parsedRef.totalWords - 1, W[0].start, W[W.length - 1].end, parsedRef.words, timings);
    } else {
        const first = matchedLineAnchors[0];
        if (first.lineIndex > 0) {
            const leadingIndices = [];
            for (let li = 0; li < first.lineIndex; li += 1) {
                lines[li].words.forEach((w) => leadingIndices.push(w.globalIndex));
            }
            const anchorStart = W[first.startWord].start;
            const estSpan = Math.min(anchorStart, leadingIndices.length * 0.42);
            distributeWordsOverSpan(leadingIndices, Math.max(0, anchorStart - estSpan), anchorStart, parsedRef.words, timings);
        }

        for (let a = 0; a < matchedLineAnchors.length - 1; a += 1) {
            const prev = matchedLineAnchors[a];
            const next = matchedLineAnchors[a + 1];
            if (next.lineIndex <= prev.lineIndex + 1) continue;
            const missingIndices = [];
            for (let li = prev.lineIndex + 1; li < next.lineIndex; li += 1) {
                lines[li].words.forEach((w) => missingIndices.push(w.globalIndex));
            }
            fillMissedRefGap(
                missingIndices,
                null,
                null,
                W[prev.endWord].end,
                W[next.startWord].start,
                parsedRef.words,
                timings,
            );
        }

        const last = matchedLineAnchors[matchedLineAnchors.length - 1];
        if (last.lineIndex < lines.length - 1) {
            const trailingIndices = [];
            for (let li = last.lineIndex + 1; li < lines.length; li += 1) {
                lines[li].words.forEach((w) => trailingIndices.push(w.globalIndex));
            }
            const anchorEnd = W[last.endWord].end;
            const hasMax = Number.isFinite(maxDurationSecs) && maxDurationSecs > 0;
            const rawEnd = anchorEnd + (trailingIndices.length * 0.42);
            const spanEnd = hasMax ? Math.min(maxDurationSecs, rawEnd) : rawEnd;
            distributeWordsOverSpan(trailingIndices, anchorEnd, Math.max(anchorEnd, spanEnd), parsedRef.words, timings);
        }
    }

    const segments = finalizeSegmentsFromTimings(parsedRef, timings, maxDurationSecs);
    const matchRatio = parsedRef.totalWords > 0
        ? Number((matchedRefWords / parsedRef.totalWords).toFixed(4))
        : 0;

    return {
        segments,
        stats: {
            totalRefWords: parsedRef.totalWords,
            matchedRefWords,
            matchRatio,
            mode: 'llm_assisted',
        },
    };
}

async function alignReferenceLyricsToTimedWords(
    referenceLyrics,
    timedWords,
    { maxDurationSecs = null, allowAi = false, aiClient } = {},
) {
    const parsedRef = parseReferenceLyrics(referenceLyrics);
    if (parsedRef.lines.length === 0 || !Array.isArray(timedWords) || timedWords.length === 0) {
        return {
            segments: [],
            stats: { totalRefWords: parsedRef.totalWords, matchedRefWords: 0, matchRatio: 0, mode: 'none' },
        };
    }

    const dpResult = alignReferenceLyricsDp(parsedRef, timedWords, maxDurationSecs);
    if (dpResult.stats.matchRatio >= AI_ALIGNMENT_MATCH_THRESHOLD || !allowAi) {
        return dpResult;
    }

    try {
        const aiResult = await alignReferenceLyricsWithAi(parsedRef, timedWords, {
            maxDurationSecs,
            client: aiClient,
        });
        if (aiResult.segments.length > 0) {
            return aiResult;
        }
    } catch (aiError) {
        console.warn(`[LyricAlign] AI-assisted alignment failed; keeping DP alignment: ${aiError.message}`);
    }

    return dpResult;
}

module.exports = {
    AI_ALIGNMENT_MATCH_THRESHOLD,
    alignReferenceLyricsDp,
    alignReferenceLyricsToTimedWords,
    alignReferenceLyricsWithAi,
    normalizeTokenForMatch,
    parseReferenceLyrics,
    phoneticKey,
    stripLrcTimestamps,
    tokenSimilarity,
};
