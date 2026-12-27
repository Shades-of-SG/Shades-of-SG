/**
 * Owner: Ferlyn
 * Feature: Studio Audio Transcription
 */

const mockWhisperCreate = jest.fn();

jest.mock('../services/whisperClient', () => ({
    getWhisperClient: jest.fn(() => ({
        audio: { transcriptions: { create: mockWhisperCreate } },
    })),
}));

const {
    buildTimedSegmentsFromWords,
    chunkWordsForAi,
    DEFAULT_TRANSCRIPTION_MODEL,
    expandSegmentsToTimedWords,
    extractProperNounWordIndices,
    filterWhisperHallucinations,
    formatLyricsDraft,
    getTranscriptionConfigStatus,
    isPromptEcho,
    joinLyricTokens,
    normalizeLyricBlockWords,
    normalizeLyricLineText,
    normalizeLyricWordCasing,
    transcribeMediaBuffer,
} = require('../services/transcriptionService');

describe('transcription service', () => {
    const originalApiKey = process.env.OPENAI_API_KEY;
    const originalTranscriptionModel = process.env.OPENAI_TRANSCRIPTION_MODEL;

    beforeEach(() => {
        process.env.OPENAI_API_KEY = 'test-key';
        delete process.env.OPENAI_TRANSCRIPTION_MODEL;
        mockWhisperCreate.mockReset();
    });

    afterEach(() => {
        if (originalApiKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = originalApiKey;
        if (originalTranscriptionModel === undefined) delete process.env.OPENAI_TRANSCRIPTION_MODEL;
        else process.env.OPENAI_TRANSCRIPTION_MODEL = originalTranscriptionModel;
    });

    function mockSuccessfulTranscription(responseBody) {
        mockWhisperCreate.mockResolvedValue(responseBody);
    }

    async function transcribeTestAudio() {
        return transcribeMediaBuffer({
            fileName: 'song.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
        });
    }

    test('requests timestamped Whisper segments with the supported SDK shape', async () => {
        mockSuccessfulTranscription({
            text: 'A lyric line',
            segments: [{ end: 1.5, start: 0, text: 'A lyric line' }],
        });

        const result = await transcribeTestAudio();
        const request = mockWhisperCreate.mock.calls[0][0];

        expect(request.model).toBe(DEFAULT_TRANSCRIPTION_MODEL);
        expect(request.response_format).toBe('verbose_json');
        expect(request.timestamp_granularities).toEqual(['word', 'segment']);
        expect(request.prompt).toBeUndefined();
        expect(result.model).toBe(DEFAULT_TRANSCRIPTION_MODEL);
        expect(result.segments).toHaveLength(1);
        expect(getTranscriptionConfigStatus().model).toBe(DEFAULT_TRANSCRIPTION_MODEL);
    });

    test('honors an explicitly configured transcription model', async () => {
        process.env.OPENAI_TRANSCRIPTION_MODEL = 'whisper-1';
        mockSuccessfulTranscription({ text: 'A lyric line', segments: [] });

        const result = await transcribeTestAudio();
        expect(mockWhisperCreate.mock.calls[0][0].model).toBe('whisper-1');
        expect(result.model).toBe('whisper-1');
        expect(result.segments).toEqual([]);
    });

    test('maps provider failures without exposing credentials', async () => {
        mockWhisperCreate.mockRejectedValue(Object.assign(new Error('rate limited'), { status: 429 }));
        await expect(transcribeTestAudio()).rejects.toMatchObject({ message: 'rate limited', status: 429 });
    });

    test('rejects a transcription that only echoes the old prompt', async () => {
        const echoed = Array(4).fill(
            'Preserve repeated choruses, repeated phrases, ad-libs, and line breaks as much as possible.'
        ).join('\n');
        mockSuccessfulTranscription({ text: echoed });

        await expect(transcribeTestAudio()).rejects.toMatchObject({ status: 422 });
        expect(isPromptEcho(echoed)).toBe(true);
    });

    test('preserves legitimate repeated lyric lines', () => {
        const lyrics = ['Stay with me', 'Stay with me', 'Oh, oh', 'Oh, oh', 'We are home'].join('\n');
        expect(isPromptEcho(lyrics)).toBe(false);
        expect(formatLyricsDraft(lyrics)).toBe(lyrics);
    });

    test('builds sub-second phrase segments from Whisper word timestamps split on pauses and punctuation', async () => {
        mockSuccessfulTranscription({
            duration: 9.2,
            text: "You're feeling down. Stop living in thoughts, yeah okay",
            words: [
                { word: "You're", start: 0.42, end: 0.78 },
                { word: 'feeling', start: 0.80, end: 1.24 },
                { word: 'down.', start: 1.26, end: 1.88 },
                { word: 'Stop', start: 2.75, end: 3.12 },
                { word: 'living', start: 3.15, end: 3.55 },
                { word: 'in', start: 3.58, end: 3.74 },
                { word: 'thoughts,', start: 3.76, end: 4.31 },
                { word: 'yeah', start: 4.35, end: 4.72 },
                { word: 'okay', start: 5.55, end: 9.85 },
            ],
            segments: [{ start: 0, end: 10, text: 'coarse integer segment' }],
        });

        const result = await transcribeTestAudio();
        expect(result.segments).toEqual([
            {
                start: 0.42,
                end: 1.88,
                text: "You're feeling down.",
                words: [
                    { word: "You're", start: 0.42, end: 0.78 },
                    { word: 'feeling', start: 0.8, end: 1.24 },
                    { word: 'down.', start: 1.26, end: 1.88 },
                ],
            },
            {
                start: 2.75,
                end: 4.31,
                text: 'Stop living in thoughts,',
                words: [
                    { word: 'Stop', start: 2.75, end: 3.12 },
                    { word: 'living', start: 3.15, end: 3.55 },
                    { word: 'in', start: 3.58, end: 3.74 },
                    { word: 'thoughts,', start: 3.76, end: 4.31 },
                ],
            },
            {
                start: 4.35,
                end: 4.72,
                text: 'Yeah',
                words: [{ word: 'Yeah', start: 4.35, end: 4.72 }],
            },
            {
                start: 5.55,
                end: 9.2,
                text: 'Okay',
                words: [{ word: 'Okay', start: 5.55, end: 9.2 }],
            },
        ]);
        expect(result.lyrics).toBe("You're feeling down.\nStop living in thoughts,\nYeah\nOkay");
    });

    test('splits a continuous unpunctuated vocal run into short blocks suitable for multi-block scenes', async () => {
        const words = [
            { word: 'you', start: 0.30, end: 0.85 },
            { word: 'are', start: 0.88, end: 1.40 },
            { word: 'feeling', start: 1.44, end: 2.10 },
            { word: 'kind', start: 2.12, end: 2.70 },
            { word: 'of', start: 2.72, end: 3.10 },
            { word: 'down', start: 3.12, end: 3.70 },
            { word: 'from', start: 3.74, end: 4.30 },
            { word: 'all', start: 4.35, end: 4.90 },
            { word: 'of', start: 4.92, end: 5.35 },
            { word: 'these', start: 5.38, end: 6.05 },
            { word: 'heavy', start: 6.08, end: 6.80 },
            { word: 'thoughts', start: 6.85, end: 7.55 },
            { word: 'tonight', start: 7.60, end: 9.90 },
        ];

        const segments = buildTimedSegmentsFromWords(words, 9.9);
        expect(segments.length).toBeGreaterThanOrEqual(3);
        expect(segments[0].start).toBe(0.3);
        for (const seg of segments) {
            expect(seg.text.split(/\s+/).length).toBeLessThanOrEqual(7);
            expect(seg.end - seg.start).toBeLessThanOrEqual(3.81);
            expect(seg.text[0]).toBe(seg.text[0].toUpperCase());
        }
        expect(segments.map((s) => s.text).join(' ').toLowerCase()).toBe(words.map((w) => w.word).join(' ').toLowerCase());
    });

    test('falls back cleanly to segment timestamps when Whisper omits words', async () => {
        mockSuccessfulTranscription({
            duration: 6.5,
            text: 'Line one',
            segments: [{ start: 0.25, end: 8.0, text: 'Line one' }],
        });

        const result = await transcribeTestAudio();
        expect(result.segments).toEqual([{ start: 0.25, end: 6.5, text: 'Line one' }]);
    });

    test('splits coarse fallback Whisper segments into short sub-second lyric blocks clamped to duration', async () => {
        mockSuccessfulTranscription({
            text: "you're feeling kind of down from all of this emotions you're keeping inside I stop living in your thoughts what a sick emotion keeping you up yeah so you could be wrong",
            words: [],
            segments: [
                { id: 0, start: 0, end: 11, text: "you're feeling kind of down from all of this emotions you're keeping inside" },
                { id: 1, start: 11, end: 25, text: 'I stop living in your thoughts what a sick emotion keeping you up yeah' },
                { id: 2, start: 25, end: 29, text: 'so you could be wrong' },
            ],
        });

        const result = await transcribeMediaBuffer({
            fileName: 'song.mp3',
            maxDurationSecs: 28,
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
        });

        expect(result.segments.length).toBeGreaterThanOrEqual(6);
        expect(result.segments[0].start).toBe(0);
        expect(result.segments[result.segments.length - 1].end).toBe(28);
        expect(result.segments.some((seg) => !Number.isInteger(seg.end))).toBe(true);
        for (const seg of result.segments) {
            expect(seg.id).toBeUndefined();
            expect(seg.text.split(/\s+/).length).toBeLessThanOrEqual(7);
            expect(seg.end).toBeLessThanOrEqual(28);
            expect(seg.text[0]).toBe(seg.text[0].toUpperCase());
        }
        expect(result.segments.map((seg) => seg.text).join(' ').toLowerCase()).toBe(
            "you're feeling kind of down from all of this emotions you're keeping inside i stop living in your thoughts what a sick emotion keeping you up yeah so you could be wrong"
        );
        expect(result.segments.some((seg) => /\bI\b/.test(seg.text))).toBe(true);
    });

    test('buildTimedSegmentsFromWords returns empty array for missing or invalid words', () => {
        expect(buildTimedSegmentsFromWords(null)).toEqual([]);
        expect(buildTimedSegmentsFromWords([])).toEqual([]);
        expect(buildTimedSegmentsFromWords([{ word: '', start: 0, end: 1 }])).toEqual([]);
    });

    test('uses AI semantic grouping to keep English lyric phrases intact with exact Whisper timestamps', async () => {
        const words = [
            { word: "you're", start: 0.0, end: 0.5 },
            { word: 'feeling', start: 0.5, end: 1.4 },
            { word: 'kind', start: 1.4, end: 2.1 },
            { word: 'of', start: 2.1, end: 2.6 },
            { word: 'down', start: 2.6, end: 3.54 },
            { word: 'from', start: 3.54, end: 4.1 },
            { word: 'all', start: 4.1, end: 4.6 },
            { word: 'of', start: 4.6, end: 5.0 },
            { word: 'this', start: 5.0, end: 5.8 },
            { word: 'emotions', start: 5.8, end: 7.24 },
            { word: "you're", start: 7.24, end: 7.9 },
            { word: 'keeping', start: 7.9, end: 9.0 },
            { word: 'inside', start: 9.0, end: 10.68 },
            { word: 'I', start: 10.68, end: 11.4 },
            { word: 'stop', start: 11.4, end: 12.86 },
            { word: 'living', start: 12.86, end: 13.9 },
            { word: 'in', start: 13.9, end: 14.4 },
            { word: 'your', start: 14.4, end: 15.1 },
            { word: 'thoughts', start: 15.1, end: 16.5 },
            { word: 'what', start: 16.5, end: 17.2 },
            { word: 'a', start: 17.2, end: 17.6 },
            { word: 'sick', start: 17.6, end: 18.7 },
            { word: 'emotion', start: 18.7, end: 20.4 },
            { word: 'keeping', start: 20.4, end: 21.6 },
            { word: 'you', start: 21.6, end: 22.4 },
            { word: 'up', start: 22.4, end: 23.2 },
            { word: 'yeah', start: 23.2, end: 24.88 },
            { word: 'so', start: 24.88, end: 25.3 },
            { word: 'you', start: 25.3, end: 25.8 },
            { word: 'could', start: 25.8, end: 26.3 },
            { word: 'be', start: 26.3, end: 26.8 },
            { word: 'wrong', start: 26.8, end: 27.36 },
        ];

        const aiCreate = jest.fn().mockResolvedValue({
            choices: [{
                message: {
                    content: JSON.stringify({
                        blocks: [
                            { startWord: 0, endWord: 4 },
                            { startWord: 5, endWord: 9 },
                            { startWord: 10, endWord: 12 },
                            { startWord: 13, endWord: 18 },
                            { startWord: 19, endWord: 22 },
                            { startWord: 23, endWord: 26 },
                            { startWord: 27, endWord: 31 },
                        ],
                    }),
                },
            }],
        });

        mockSuccessfulTranscription({
            duration: 28,
            text: words.map((w) => w.word).join(' '),
            words,
            segments: [],
        });

        const result = await transcribeMediaBuffer({
            fileName: 'song.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            maxDurationSecs: 28,
            refineBlocksWithAi: true,
            aiClient: { chat: { completions: { create: aiCreate } } },
        });

        expect(aiCreate).toHaveBeenCalledTimes(1);
        expect(result.segments).toMatchObject([
            { start: 0, end: 3.54, text: "You're feeling kind of down" },
            { start: 3.54, end: 7.24, text: 'From all of this emotions' },
            { start: 7.24, end: 10.68, text: "You're keeping inside" },
            { start: 10.68, end: 16.5, text: 'I stop living in your thoughts' },
            { start: 16.5, end: 20.4, text: 'What a sick emotion' },
            { start: 20.4, end: 24.88, text: 'Keeping you up yeah' },
            { start: 24.88, end: 27.36, text: 'So you could be wrong' },
        ]);
        expect(result.segments[0].words).toEqual([
            { word: "You're", start: 0, end: 0.5 },
            { word: 'feeling', start: 0.5, end: 1.4 },
            { word: 'kind', start: 1.4, end: 2.1 },
            { word: 'of', start: 2.1, end: 2.6 },
            { word: 'down', start: 2.6, end: 3.54 },
        ]);
        expect(result.segments[3].words).toEqual([
            { word: 'I', start: 10.68, end: 11.4 },
            { word: 'stop', start: 11.4, end: 12.86 },
            { word: 'living', start: 12.86, end: 13.9 },
            { word: 'in', start: 13.9, end: 14.4 },
            { word: 'your', start: 14.4, end: 15.1 },
            { word: 'thoughts', start: 15.1, end: 16.5 },
        ]);
    });

    test('retries invalid non-contiguous AI block ranges and falls back cleanly on repeated failure', async () => {
        const words = [
            { word: 'stop', start: 0.0, end: 0.8 },
            { word: 'living', start: 0.8, end: 1.5 },
            { word: 'in', start: 1.5, end: 1.9 },
            { word: 'your', start: 1.9, end: 2.3 },
            { word: 'thoughts', start: 2.3, end: 3.1 },
            { word: 'tonight', start: 3.1, end: 4.9 },
        ];

        mockSuccessfulTranscription({
            duration: 5.0,
            text: words.map((w) => w.word).join(' '),
            words,
            segments: [],
        });

        const repairedAiCreate = jest.fn()
            .mockResolvedValueOnce({
                choices: [{
                    message: {
                        content: JSON.stringify({
                            blocks: [
                                { startWord: 0, endWord: 1 },
                                { startWord: 3, endWord: 5 },
                            ],
                        }),
                    },
                }],
            })
            .mockResolvedValueOnce({
                choices: [{
                    message: {
                        content: JSON.stringify({
                            blocks: [
                                { startWord: 0, endWord: 4 },
                                { startWord: 5, endWord: 5 },
                            ],
                        }),
                    },
                }],
            });

        const repaired = await transcribeMediaBuffer({
            fileName: 'song.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            refineBlocksWithAi: true,
            aiClient: { chat: { completions: { create: repairedAiCreate } } },
        });

        expect(repairedAiCreate).toHaveBeenCalledTimes(2);
        expect(repaired.segments).toEqual([
            {
                start: 0,
                end: 3.1,
                text: 'Stop living in your thoughts',
                words: [
                    { word: 'Stop', start: 0, end: 0.8 },
                    { word: 'living', start: 0.8, end: 1.5 },
                    { word: 'in', start: 1.5, end: 1.9 },
                    { word: 'your', start: 1.9, end: 2.3 },
                    { word: 'thoughts', start: 2.3, end: 3.1 },
                ],
            },
            {
                start: 3.1,
                end: 4.9,
                text: 'Tonight',
                words: [{ word: 'Tonight', start: 3.1, end: 4.9 }],
            },
        ]);

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const failingAiCreate = jest.fn().mockRejectedValue(new Error('OpenAI unavailable'));

        const fallback = await transcribeMediaBuffer({
            fileName: 'song.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            refineBlocksWithAi: true,
            aiClient: { chat: { completions: { create: failingAiCreate } } },
        });

        warnSpy.mockRestore();
        expect(fallback.segments).toEqual(buildTimedSegmentsFromWords(words, 5.0));
    });

    test('expands coarse fallback segments proportionally for AI semantic splitting clamped to duration', async () => {
        const aiCreate = jest.fn().mockResolvedValue({
            choices: [{
                message: {
                    content: JSON.stringify({
                        blocks: [
                            { startWord: 0, endWord: 4 },
                            { startWord: 5, endWord: 10 },
                            { startWord: 11, endWord: 14 },
                        ],
                    }),
                },
            }],
        });

        mockSuccessfulTranscription({
            text: "you're feeling kind of down I stop living in your thoughts what a sick emotion",
            words: [],
            segments: [
                { id: 0, start: 0, end: 11, text: "you're feeling kind of down" },
                { id: 1, start: 11, end: 30, text: 'I stop living in your thoughts what a sick emotion' },
            ],
        });

        const result = await transcribeMediaBuffer({
            fileName: 'song.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            maxDurationSecs: 28,
            refineBlocksWithAi: true,
            aiClient: { chat: { completions: { create: aiCreate } } },
        });

        expect(aiCreate).toHaveBeenCalledTimes(1);
        expect(result.segments).toHaveLength(3);
        expect(result.segments.map((s) => s.text)).toEqual([
            "You're feeling kind of down",
            'I stop living in your thoughts',
            'What a sick emotion',
        ]);
        expect(result.segments[0].start).toBe(0);
        expect(result.segments[0].end).toBe(11);
        expect(result.segments[2].end).toBe(28);
    });

    test('chunkWordsForAi splits long songs at the largest inter-word silence gap', () => {
        const words = Array.from({ length: 260 }, (_, idx) => {
            const gapBonus = idx > 180 ? 1.5 : 0;
            return {
                word: `w${idx}`,
                start: idx * 0.4 + gapBonus,
                end: idx * 0.4 + 0.3 + gapBonus,
            };
        });

        const windows = chunkWordsForAi(words);
        expect(windows).toHaveLength(2);
        expect(windows[0].length).toBe(181);
        expect(windows[1].length).toBe(79);
        expect(windows.flat().length).toBe(260);
    });

    test('returns detected language fields from Whisper response and falls back to lyrics', async () => {
        mockSuccessfulTranscription({
            language: 'english',
            text: 'We are coming home tonight',
            segments: [{ end: 2.0, start: 0, text: 'We are coming home tonight' }],
        });
        expect(await transcribeTestAudio()).toMatchObject({
            detectedLanguage: 'English',
            detectedLanguages: ['English'],
            detectedOtherLanguages: [],
        });

        mockSuccessfulTranscription({
            language: 'chinese',
            text: '我們一起走過這條街道',
            segments: [{ end: 2.0, start: 0, text: '我們一起走過這條街道' }],
        });
        expect(await transcribeTestAudio()).toMatchObject({
            detectedLanguage: 'Chinese',
            detectedLanguages: ['Chinese'],
            detectedOtherLanguages: [],
        });

        mockSuccessfulTranscription({
            language: 'japanese',
            text: '君の名は今日も風の中で響いている',
            segments: [{ end: 2.0, start: 0, text: '君の名は今日も風の中で響いている' }],
        });
        expect(await transcribeTestAudio()).toMatchObject({
            detectedLanguage: 'Japanese',
            detectedLanguages: [],
            detectedOtherLanguages: ['Japanese'],
        });

        mockSuccessfulTranscription({
            text: 'Aku selalu cinta dan rindu dalam hati bersama dirimu',
            segments: [{ end: 2.0, start: 0, text: 'Aku selalu cinta dan rindu dalam hati bersama dirimu' }],
        });
        expect(await transcribeTestAudio()).toMatchObject({
            detectedLanguage: 'Malay',
            detectedLanguages: ['Malay'],
            detectedOtherLanguages: [],
        });
    });

    test('filters isolated leading/trailing Whisper hallucinations while preserving short real lyrics', () => {
        const input = [
            { start: 0, end: 0.16, text: 'You' },
            { start: 30, end: 32.1, text: 'Are haunted on I continue' },
            { start: 42.2, end: 42.94, text: 'Break free' },
            { start: 92.7, end: 93.34, text: 'Am I sad' },
            { start: 207.92, end: 210.04, text: 'And it all would fade to black' },
            { start: 219.74, end: 219.82, text: 'Thanks for watching!' },
        ];

        const filtered = filterWhisperHallucinations(input);
        expect(filtered.map((s) => s.text)).toEqual([
            'Are haunted on I continue',
            'Break free',
            'Am I sad',
            'And it all would fade to black',
        ]);
    });

    test('throws 422 no usable vocals when Whisper returns only boilerplate hallucination', async () => {
        mockSuccessfulTranscription({
            duration: 18,
            text: 'Thanks for watching!',
            segments: [{ start: 17.5, end: 18.0, text: 'Thanks for watching!' }],
        });

        await expect(transcribeTestAudio()).rejects.toMatchObject({
            status: 422,
            message: expect.stringMatching(/no usable vocals/i),
        });
    });

    test('normalizes Whisper phantom mid-line capitals in both AI and deterministic modes', async () => {
        const lines = [
            ['Uncertainty', 'enveloping', 'My', 'mind'],
            ['and', 'my', 'heart', 'Start', 'vanishing'],
            ["I'm", 'slipping', 'through', 'The', 'cracks'],
            ['of', 'a', 'dark', 'Eternity'],
            ['till', 'I', "can't", 'Break', 'free'],
            ['and', 'maybe', "It's", 'a', 'dream'],
        ];

        const words = [];
        const blockRanges = [];
        let cursor = 0;
        for (const line of lines) {
            const startWord = words.length;
            for (const token of line) {
                words.push({ word: token, start: cursor, end: Number((cursor + 0.4).toFixed(2)) });
                cursor = Number((cursor + 0.4).toFixed(2));
            }
            blockRanges.push({ startWord, endWord: words.length - 1 });
            cursor = Number((cursor + 0.8).toFixed(2));
        }

        const expectedTexts = [
            'Uncertainty enveloping my mind',
            'And my heart start vanishing',
            "I'm slipping through the cracks",
            'Of a dark eternity',
            "Till I can't break free",
            "And maybe it's a dream",
        ];

        const aiCreate = jest.fn().mockResolvedValue({
            choices: [{
                message: {
                    content: JSON.stringify({ blocks: blockRanges, properNounWords: [] }),
                },
            }],
        });

        mockSuccessfulTranscription({
            duration: cursor + 1,
            text: words.map((w) => w.word).join(' '),
            words,
            segments: [],
        });

        const aiResult = await transcribeMediaBuffer({
            fileName: 'bad-apple.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            refineBlocksWithAi: true,
            aiClient: { chat: { completions: { create: aiCreate } } },
        });

        expect(aiResult.segments.map((s) => s.text)).toEqual(expectedTexts);
        expect(aiResult.segments[0].words.map((w) => w.word)).toEqual(['Uncertainty', 'enveloping', 'my', 'mind']);
        expect(aiResult.segments[1].words.map((w) => w.word)).toEqual(['And', 'my', 'heart', 'start', 'vanishing']);
        expect(aiResult.segments[2].words.map((w) => w.word)).toEqual(["I'm", 'slipping', 'through', 'the', 'cracks']);
        expect(aiResult.segments[3].words.map((w) => w.word)).toEqual(['Of', 'a', 'dark', 'eternity']);

        const deterministicSegments = buildTimedSegmentsFromWords(words, cursor + 1);
        expect(deterministicSegments.map((s) => s.text)).toEqual(expectedTexts);
        expect(deterministicSegments[4].words.map((w) => w.word)).toEqual(['Till', 'I', "can't", 'break', 'free']);
        expect(deterministicSegments[5].words.map((w) => w.word)).toEqual(['And', 'maybe', "it's", 'a', 'dream']);
    });

    test('preserves LLM-flagged properNounWords and ignores invalid indices or omitted field', async () => {
        const rawWords = [
            'walking', 'past', 'My', 'Singapore', 'Merlion',
            'near', 'The', 'MRT', 'and', "McDonald's", 'at', 'changi',
        ];
        const words = rawWords.map((word, idx) => ({
            word,
            start: Number((idx * 0.4).toFixed(2)),
            end: Number((idx * 0.4 + 0.35).toFixed(2)),
        }));

        mockSuccessfulTranscription({
            duration: 6,
            text: rawWords.join(' '),
            words,
            segments: [],
        });

        const aiCreateWithProperNouns = jest.fn().mockResolvedValue({
            choices: [{
                message: {
                    content: JSON.stringify({
                        blocks: [
                            { startWord: 0, endWord: 4 },
                            { startWord: 5, endWord: 11 },
                        ],
                        properNounWords: [3, 4, 7, 9, 11, -1, 99, 'bad', 3.5],
                    }),
                },
            }],
        });

        const result = await transcribeMediaBuffer({
            fileName: 'sg.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            refineBlocksWithAi: true,
            aiClient: { chat: { completions: { create: aiCreateWithProperNouns } } },
        });

        expect(result.segments.map((s) => s.text)).toEqual([
            'Walking past my Singapore Merlion',
            "Near the MRT and McDonald's at Changi",
        ]);
        expect(result.segments[1].words.map((w) => w.word)).toEqual([
            'Near', 'the', 'MRT', 'and', "McDonald's", 'at', 'Changi',
        ]);

        const extracted = extractProperNounWordIndices({ properNounWords: [0, 2, -1, 5, 'x', null] }, 3);
        expect(Array.from(extracted)).toEqual([0, 2]);
        expect(Array.from(extractProperNounWordIndices({}, 3))).toEqual([]);

        const aiCreateWithoutField = jest.fn().mockResolvedValue({
            choices: [{
                message: {
                    content: JSON.stringify({
                        blocks: [
                            { startWord: 0, endWord: 4 },
                            { startWord: 5, endWord: 11 },
                        ],
                    }),
                },
            }],
        });

        const withoutFieldResult = await transcribeMediaBuffer({
            fileName: 'sg.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            refineBlocksWithAi: true,
            aiClient: { chat: { completions: { create: aiCreateWithoutField } } },
        });

        expect(aiCreateWithoutField).toHaveBeenCalledTimes(1);
        expect(withoutFieldResult.segments.map((s) => s.text)).toEqual([
            'Walking past my Singapore Merlion',
            "Near the MRT and mcdonald's at Changi",
        ]);
    });

    test('handles casing edge cases for I contractions, punctuation, SG builtins, placeholders, and non-Latin scripts', () => {
        expect(normalizeLyricWordCasing('i')).toBe('I');
        expect(normalizeLyricWordCasing("i'm")).toBe("I'm");
        expect(normalizeLyricWordCasing("I'LL")).toBe("I'll");
        expect(normalizeLyricWordCasing("i've")).toBe("I've");
        expect(normalizeLyricWordCasing("i'd")).toBe("I'd");
        expect(normalizeLyricWordCasing("i'mma")).toBe("I'mma");
        expect(normalizeLyricWordCasing('i’m')).toBe('I’m');
        expect(normalizeLyricWordCasing("(i'm")).toBe("(I'm");
        expect(normalizeLyricWordCasing('i?')).toBe('I?');
        expect(normalizeLyricWordCasing("it's")).toBe("it's");
        expect(normalizeLyricWordCasing('if')).toBe('if');
        expect(normalizeLyricWordCasing('in')).toBe('in');
        expect(normalizeLyricWordCasing('is')).toBe('is');
        expect(normalizeLyricWordCasing("singapore's")).toBe("Singapore's");
        expect(normalizeLyricWordCasing('MRT')).toBe('MRT');
        expect(normalizeLyricWordCasing('mrt')).toBe('mrt');
        expect(normalizeLyricWordCasing('iPhone', { isProperNoun: true })).toBe('iPhone');

        expect(normalizeLyricLineText("'cause we both know")).toBe("'Cause we both know");
        expect(normalizeLyricLineText('(oh my heart)')).toBe('(Oh my heart)');
        expect(normalizeLyricLineText('[Instrumental Breakdown]')).toBe('[Instrumental Breakdown]');
        expect(normalizeLyricLineText('我們一起走過這條街道')).toBe('我們一起走過這條街道');
        expect(normalizeLyricLineText('君の名は今日も風の中で響いている')).toBe('君の名は今日も風の中で響いている');
        expect(normalizeLyricLineText('என் நெஞ்சம் பாடுதே')).toBe('என் நெஞ்சம் பாடுதே');
        expect(normalizeLyricLineText('aku selalu cinta Di dalam hati')).toBe('Aku selalu cinta di dalam hati');
        expect(normalizeLyricBlockWords(['a', 'singapore', 'MRT', 'Train'])).toEqual(['A', 'Singapore', 'MRT', 'train']);
    });

    test('aligns referenceLyrics onto Whisper word timings without passing prompt and preserves short lines like Yeah', async () => {
        mockSuccessfulTranscription({
            duration: 20,
            language: 'english',
            text: "because tomorrows hear today yeah take the world",
            words: [
                { word: 'because', start: 1.0, end: 1.4 },
                { word: 'tomorrows', start: 1.42, end: 2.0 },
                { word: 'hear', start: 2.02, end: 2.4 },
                { word: 'today', start: 2.42, end: 3.1 },
                { word: 'yeah', start: 10.0, end: 10.3 },
                { word: 'take', start: 15.0, end: 15.4 },
                { word: 'the', start: 15.42, end: 15.6 },
                { word: 'world', start: 15.62, end: 16.2 },
            ],
            segments: [{ start: 1.0, end: 16.2, text: 'because tomorrows hear today yeah take the world' }],
        });

        const result = await transcribeMediaBuffer({
            fileName: 'ndp.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            maxDurationSecs: 20,
            referenceLyrics: "[Chorus]\n'Cause tomorrow's here today\nYeah\nTake the world",
        });

        const request = mockWhisperCreate.mock.calls[0][0];
        expect(request.prompt).toBeUndefined();
        expect(result.alignment).toMatchObject({
            totalRefWords: 8,
            matchedRefWords: 8,
            matchRatio: 1,
            mode: 'dp',
        });
        expect(result.segments).toEqual([
            {
                start: 1.0,
                end: 3.1,
                text: "'Cause tomorrow's here today",
                words: [
                    { word: "'Cause", start: 1.0, end: 1.4 },
                    { word: "tomorrow's", start: 1.42, end: 2.0 },
                    { word: 'here', start: 2.02, end: 2.4 },
                    { word: 'today', start: 2.42, end: 3.1 },
                ],
            },
            {
                start: 10.0,
                end: 10.3,
                text: 'Yeah',
                words: [{ word: 'Yeah', start: 10.0, end: 10.3 }],
            },
            {
                start: 15.0,
                end: 16.2,
                text: 'Take the world',
                words: [
                    { word: 'Take', start: 15.0, end: 15.4 },
                    { word: 'the', start: 15.42, end: 15.6 },
                    { word: 'world', start: 15.62, end: 16.2 },
                ],
            },
        ]);
        expect(result.lyrics).toBe("'Cause tomorrow's here today\nYeah\nTake the world");
    });

    test('falls back to standard Whisper transcription when referenceLyrics is placeholder text', async () => {
        mockSuccessfulTranscription({
            duration: 5,
            language: 'english',
            text: 'Whisper heard this line',
            words: [
                { word: 'Whisper', start: 0.2, end: 0.7 },
                { word: 'heard', start: 0.72, end: 1.1 },
                { word: 'this', start: 1.12, end: 1.4 },
                { word: 'line', start: 1.42, end: 1.9 },
            ],
            segments: [],
        });

        const result = await transcribeMediaBuffer({
            fileName: 'song.mp3',
            mediaBuffer: Buffer.from('test audio'),
            mimeType: 'audio/mpeg',
            maxDurationSecs: 5,
            referenceLyrics: 'Instrumental / AI Transcribed',
        });

        expect(result.alignment).toBeUndefined();
        expect(result.lyrics).toBe('Whisper heard this line');
    });

    test('joins Japanese tokens without spaces while preserving spaces for mixed Japanese+English and Korean', () => {
        expect(joinLyricTokens(['君', 'の', '名', 'は'])).toBe('君の名は');
        expect(joinLyricTokens(['君', 'の', '名', 'は', 'baby'])).toBe('君の名は baby');
        expect(joinLyricTokens(['오늘도', '나는', '너를', '생각해'])).toBe('오늘도 나는 너를 생각해');

        const wordSegs = buildTimedSegmentsFromWords([
            { word: '君', start: 0.0, end: 0.3 },
            { word: 'の', start: 0.3, end: 0.6 },
            { word: '名', start: 0.6, end: 0.9 },
            { word: 'は', start: 0.9, end: 1.2 },
            { word: 'baby', start: 1.25, end: 1.8 },
        ], 5);
        expect(wordSegs).toHaveLength(1);
        expect(wordSegs[0].text).toBe('君の名は baby');
    });

    test('chunks unspaced Japanese/Chinese segments in expandSegmentsToTimedWords when words are absent', () => {
        const expandedJa = expandSegmentsToTimedWords([
            { start: 0, end: 4, text: '君の名は今日も風の中で' },
        ], 5);
        expect(expandedJa.length).toBeGreaterThan(1);
        expect(expandedJa.map((w) => w.word).join('')).toBe('君の名は今日も風の中で');

        const expandedKo = expandSegmentsToTimedWords([
            { start: 0, end: 4, text: '오늘도 나는 너를 생각해' },
        ], 5);
        expect(expandedKo.map((w) => w.word)).toEqual(['오늘도', '나는', '너를', '생각해']);
    });

    test('filters Japanese, Korean, and Chinese Whisper boilerplate hallucinations', () => {
        const filtered = filterWhisperHallucinations([
            { start: 0.0, end: 2.0, text: 'ご視聴ありがとうございました。' },
            { start: 2.5, end: 6.0, text: '君の名は今日も風の中で' },
            { start: 6.5, end: 8.0, text: '구독과 좋아요 부탁드립니다' },
            { start: 8.5, end: 9.5, text: '感谢观看！' },
        ]);
        expect(filtered.map((s) => s.text)).toEqual(['君の名は今日も風の中で']);
    });
});
