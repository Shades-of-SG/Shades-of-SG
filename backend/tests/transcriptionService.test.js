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
    DEFAULT_TRANSCRIPTION_MODEL,
    formatLyricsDraft,
    getTranscriptionConfigStatus,
    isPromptEcho,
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
            { start: 0.42, end: 1.88, text: "You're feeling down." },
            { start: 2.75, end: 4.31, text: 'Stop living in thoughts,' },
            { start: 4.35, end: 4.72, text: 'yeah' },
            { start: 5.55, end: 9.2, text: 'okay' },
        ]);
        expect(result.lyrics).toBe("You're feeling down.\nStop living in thoughts,\nyeah\nokay");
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
        }
        expect(segments.map((s) => s.text).join(' ')).toBe(words.map((w) => w.word).join(' '));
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
        }
        expect(result.segments.map((seg) => seg.text).join(' ')).toBe(
            "you're feeling kind of down from all of this emotions you're keeping inside I stop living in your thoughts what a sick emotion keeping you up yeah so you could be wrong"
        );
    });

    test('buildTimedSegmentsFromWords returns empty array for missing or invalid words', () => {
        expect(buildTimedSegmentsFromWords(null)).toEqual([]);
        expect(buildTimedSegmentsFromWords([])).toEqual([]);
        expect(buildTimedSegmentsFromWords([{ word: '', start: 0, end: 1 }])).toEqual([]);
    });
});
