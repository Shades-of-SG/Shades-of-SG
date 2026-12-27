const {
    alignReferenceLyricsDp,
    alignReferenceLyricsToTimedWords,
    normalizeTokenForMatch,
    parseReferenceLyrics,
    phoneticKey,
    stripLrcTimestamps,
    tokenSimilarity,
} = require('../services/lyricAlignmentService');

const TOMORROWS_HERE_TODAY_LYRICS = `Raise your head to the skies
This is how we all begin
See the fire in your eyes
Feel the yearning deep within

Take a leap and you will fly
With all the wishes that you own
Make your dreams light up the sky
Home is where you're not alone

And our hearts will beat together
Echoing what dreams may come
Walking tall in any weather
Time has come, bang the drum
'Cause tomorrow's here today

Dream away
Take the world by the hand
'Cause tomorrow's here today
Dream away
Come, let's go right away
'Cause tomorrow's here today

Step into a brand new day
To-to-tomorrow's calling out your name

When you know just who you are
You can't stop, you are on fire
Looking up beyond the stars
Fly the flag and raise it higher

And our hearts will beat together
Echoing what dreams may come
Walking tall in any weather
Time has come, bang the drum
'Cause tomorrow's here today

Dream away
Take the world by the hand
'Cause tomorrow's here today
Dream away
Come, let's go right away
'Cause tomorrow's here today

When we run along
And we're standing tall
When we sing our song
No way that we can fall

Be what we want to be
When we make our way
'Til it's plain to see
Tomorrow's here today

Yeah
Take the world by the hand
'Cause tomorrow's here today
Yeah
Come, let's go right away
'Cause tomorrow's here today`;

function buildTimedWordsFromLines(lineSpecs) {
    const words = [];
    for (const spec of lineSpecs) {
        const tokens = spec.text.split(/\s+/).filter(Boolean);
        const step = (spec.end - spec.start) / tokens.length;
        tokens.forEach((word, idx) => {
            const start = Number((spec.start + idx * step).toFixed(2));
            const end = Number((spec.start + (idx + 1) * step).toFixed(2));
            words.push({ word, start, end });
        });
    }
    return words;
}

describe('lyricAlignmentService', () => {
    test('parseReferenceLyrics strips headers, bare labels, LRC timestamps, and placeholders', () => {
        expect(parseReferenceLyrics('Instrumental / AI Transcribed').lines).toEqual([]);
        expect(parseReferenceLyrics('[Instrumental]').lines).toEqual([]);
        expect(parseReferenceLyrics('').lines).toEqual([]);

        expect(stripLrcTimestamps('[00:12.34] Hello world')).toBe('Hello world');
        expect(stripLrcTimestamps('[01:02.500][02:02.500] Repeat line')).toBe('Repeat line');

        const parsed = parseReferenceLyrics(`
[Verse 1]
[00:04.19] Raise your head to the skies
Chorus:
[00:49.31] 'Cause tomorrow's here today
[Outro]
        `);

        expect(parsed.lines.map((l) => l.text)).toEqual([
            'Raise your head to the skies',
            "'Cause tomorrow's here today",
        ]);
        expect(parsed.totalWords).toBe(10);
        expect(parsed.words.map((w) => w.text)).toEqual([
            'Raise', 'your', 'head', 'to', 'the', 'skies',
            "'Cause", "tomorrow's", 'here', 'today',
        ]);
    });

    test('tokenSimilarity handles exact, homophones, hyphenated stutter stems, and phonetics', () => {
        expect(normalizeTokenForMatch("Tomorrow's")).toBe('tomorrows');
        expect(normalizeTokenForMatch("'Cause")).toBe('cause');
        expect(normalizeTokenForMatch('வானம்')).toBe('வானம்');
        expect(normalizeTokenForMatch('வெளிச்சம்!')).toBe('வெளிச்சம்');
        expect(phoneticKey('phone')).toBe(phoneticKey('fone'));

        expect(tokenSimilarity("tomorrow's", 'tomorrows')).toBe(1);
        expect(tokenSimilarity('here', 'hear')).toBeGreaterThanOrEqual(0.9);
        expect(tokenSimilarity("'Cause", 'because')).toBeGreaterThanOrEqual(0.9);
        expect(tokenSimilarity('yearning', 'learning')).toBeGreaterThanOrEqual(0.8);
        expect(tokenSimilarity("To-to-tomorrow's", "tomorrow's")).toBeGreaterThanOrEqual(0.85);
    });

    test('aligns 1-to-1 fuzzy, 1-to-3 hyphen stutter, and 2-to-1 contraction while preserving creator text', () => {
        const ref = parseReferenceLyrics(
            "Feel the yearning\nTo-to-tomorrow's calling\nYou are on fire\nTomorrow's here today"
        );
        const whisperWords = [
            { word: 'feel', start: 1.0, end: 1.3 },
            { word: 'the', start: 1.32, end: 1.5 },
            { word: 'learning', start: 1.52, end: 2.2 },
            { word: 'To', start: 3.0, end: 3.2 },
            { word: 'to', start: 3.22, end: 3.4 },
            { word: "tomorrow's", start: 3.42, end: 4.1 },
            { word: 'calling', start: 4.12, end: 4.7 },
            { word: "you're", start: 5.5, end: 6.0 },
            { word: 'on', start: 6.02, end: 6.3 },
            { word: 'fire', start: 6.32, end: 6.9 },
            { word: 'tomorrows', start: 7.5, end: 8.1 },
            { word: 'hear', start: 8.12, end: 8.5 },
            { word: 'today', start: 8.52, end: 9.2 },
        ];

        const result = alignReferenceLyricsDp(ref, whisperWords, 10);
        expect(result.stats.matchRatio).toBe(1);
        expect(result.segments.map((s) => s.text)).toEqual([
            'Feel the yearning',
            "To-to-tomorrow's calling",
            'You are on fire',
            "Tomorrow's here today",
        ]);
        expect(result.segments[0].start).toBe(1.0);
        expect(result.segments[0].end).toBe(2.2);
        // 1-to-3 stutter spans all three Whisper tokens
        expect(result.segments[1].words[0]).toEqual({ word: "To-to-tomorrow's", start: 3.0, end: 4.1 });
        // 2-to-1 contraction splits across "you're"
        expect(result.segments[2].words[0].start).toBe(5.5);
        expect(result.segments[2].words[1].end).toBe(6.0);
        expect(result.segments[3].words[1]).toEqual({ word: 'here', start: 8.12, end: 8.5 });
    });

    test('preserves instrumental gaps without stretching neighboring lines across silence', () => {
        const ref = parseReferenceLyrics(
            "Cause tomorrow's here today\nMissed vocal line here\nStep into a brand new day"
        );
        const whisperWords = buildTimedWordsFromLines([
            { start: 64.2, end: 66.8, text: "cause tomorrows here today" },
            { start: 82.6, end: 86.2, text: 'step into a brand new day' },
        ]);

        const result = alignReferenceLyricsDp(ref, whisperWords, 100);
        expect(result.segments[0].start).toBe(64.2);
        expect(result.segments[0].end).toBe(66.8);
        expect(result.segments[2].start).toBe(82.6);
        expect(result.segments[2].end).toBe(86.2);
        // Missed middle line stays compact instead of stretching from 66.8 to 82.6
        const missedDur = result.segments[1].end - result.segments[1].start;
        expect(missedDur).toBeLessThan(3.0);
        expect(result.segments[1].start).toBeGreaterThan(66.8);
        expect(result.segments[1].end).toBeLessThan(82.6);
    });

    test("aligns Tomorrow's Here Today verbatim with simulated mishearings and 4 instrumental breaks", () => {
        const ref = parseReferenceLyrics(TOMORROWS_HERE_TODAY_LYRICS);
        expect(ref.lines).toHaveLength(50);

        const whisperLines = [
            // Intro gap: 0 - 8.48
            { start: 8.48, end: 12.6, text: 'raise your head to the sky' },
            { start: 12.65, end: 15.5, text: 'this is how we all begin' },
            { start: 15.55, end: 20.0, text: 'see the fire in your eyes' },
            { start: 20.05, end: 22.6, text: 'feel the learning deep within' },
            { start: 22.65, end: 26.2, text: 'take a leap and you will fly' },
            { start: 26.25, end: 29.9, text: 'with all the wishes that you own' },
            { start: 30.0, end: 33.7, text: 'make your dreams light up the sky' },
            { start: 33.75, end: 37.4, text: "home is where you're not alone" },
            { start: 37.5, end: 41.4, text: 'and our hearts will beat together' },
            { start: 41.5, end: 44.9, text: 'echoing what dreams may come' },
            { start: 45.0, end: 47.4, text: 'walking tall in any weather' },
            { start: 47.5, end: 49.3, text: 'time has come bang the drum' },
            { start: 49.35, end: 51.9, text: 'because tomorrows hear today' },
            { start: 52.0, end: 54.9, text: 'dream away' },
            { start: 55.0, end: 56.8, text: 'take the world by the hand' },
            { start: 56.85, end: 59.3, text: 'cause tomorrows here today' },
            { start: 59.4, end: 62.3, text: 'dream away' },
            { start: 62.35, end: 64.2, text: "come let's go right away" },
            { start: 64.28, end: 66.9, text: 'cause tomorrows here today' },
            // Instrumental break 1: 66.9 - 82.6
            { start: 82.6, end: 86.2, text: 'step into a brand new day' },
            { start: 86.25, end: 89.5, text: "to to tomorrow's calling out your name" },
            { start: 89.55, end: 93.2, text: 'when you know just who you are' },
            { start: 93.28, end: 97.0, text: "you can't stop you're on fire" },
            { start: 97.05, end: 100.7, text: 'looking up beyond the stars' },
            { start: 100.8, end: 104.4, text: 'fly the flag and raise it higher' },
            { start: 104.45, end: 108.4, text: 'and our hearts will beat together' },
            { start: 108.5, end: 111.9, text: 'echoing what dreams may come' },
            { start: 112.0, end: 114.4, text: 'walking tall in any weather' },
            { start: 114.5, end: 116.4, text: 'time has come bang the drum' },
            { start: 116.45, end: 118.9, text: 'cause tomorrows here today' },
            { start: 118.95, end: 121.9, text: 'dream away' },
            { start: 121.98, end: 123.8, text: 'take the world by the hand' },
            { start: 123.88, end: 126.3, text: 'cause tomorrows here today' },
            { start: 126.4, end: 129.3, text: 'dream away' },
            { start: 129.4, end: 131.2, text: "come let's go right away" },
            { start: 131.25, end: 133.8, text: 'cause tomorrows here today' },
            // Instrumental break 2: 133.8 - 149.1
            { start: 149.1, end: 150.9, text: 'when we run along' },
            { start: 151.0, end: 152.9, text: "and we're standing tall" },
            { start: 153.0, end: 154.5, text: 'when we sing our song' },
            { start: 154.6, end: 156.3, text: 'no way that we can fall' },
            { start: 156.35, end: 158.4, text: 'be what we want to be' },
            { start: 158.45, end: 160.1, text: 'when we make our way' },
            { start: 160.2, end: 161.4, text: "till it's plain to see" },
            { start: 161.45, end: 163.5, text: 'tomorrows here today' },
            { start: 163.6, end: 166.6, text: 'yeah' },
            { start: 166.7, end: 168.4, text: 'take the world by the hand' },
            { start: 168.45, end: 171.0, text: 'cause tomorrows here today' },
            { start: 171.05, end: 174.0, text: 'yeah' },
            { start: 174.05, end: 175.9, text: "come let's go right away" },
            { start: 175.95, end: 178.5, text: 'cause tomorrows here today' },
            // Outro gap: 178.5 - 203.0 + trailing boilerplate
            { start: 201.0, end: 202.2, text: 'Thanks for watching!' },
        ];

        const timedWords = buildTimedWordsFromLines(whisperLines);
        const result = alignReferenceLyricsDp(ref, timedWords, 203);

        expect(result.stats.matchRatio).toBeGreaterThanOrEqual(0.95);
        expect(result.segments).toHaveLength(50);
        expect(result.segments.map((s) => s.text)).toEqual(ref.lines.map((l) => l.text));
        // Intro preserved
        expect(result.segments[0].start).toBeCloseTo(8.48, 1);
        // Break 1 preserved
        expect(result.segments[18].end).toBeCloseTo(66.9, 1);
        expect(result.segments[19].start).toBeCloseTo(82.6, 1);
        // Break 2 preserved
        expect(result.segments[35].end).toBeCloseTo(133.8, 1);
        expect(result.segments[36].start).toBeCloseTo(149.1, 1);
        // Outro preserved (boilerplate trimmed)
        expect(result.segments[49].end).toBeCloseTo(178.5, 1);
        // Exact monotonic timestamps
        for (let i = 0; i < result.segments.length; i += 1) {
            const seg = result.segments[i];
            expect(seg.end).toBeGreaterThanOrEqual(seg.start);
            if (i > 0) expect(seg.start).toBeGreaterThanOrEqual(result.segments[i - 1].end);
            for (const w of seg.words) {
                expect(w.end).toBeGreaterThanOrEqual(w.start);
            }
        }
        // Misheard words replaced by exact official wording
        expect(result.segments[3].text).toBe('Feel the yearning deep within');
        expect(result.segments[12].text).toBe("'Cause tomorrow's here today");
        expect(result.segments[20].text).toBe("To-to-tomorrow's calling out your name");
    });

    test('triggers AI-assisted alignment when DP matchRatio < 0.55 and falls back to DP on failure', async () => {
        const refLyrics = 'Aku selalu rindu kamu\nDalam hati selamanya';
        const garbledWords = [
            { word: 'zebra', start: 2.0, end: 2.5 },
            { word: 'purple', start: 2.55, end: 3.0 },
            { word: 'clock', start: 3.05, end: 3.4 },
            { word: 'orange', start: 3.45, end: 3.8 },
            { word: 'window', start: 4.5, end: 5.0 },
            { word: 'silver', start: 5.05, end: 5.4 },
            { word: 'music', start: 5.45, end: 6.1 },
        ];

        const aiCreate = jest.fn().mockResolvedValue({
            choices: [{
                message: {
                    content: JSON.stringify({
                        lineRanges: [
                            { lineIndex: 0, startWord: 0, endWord: 3 },
                            { lineIndex: 1, startWord: 4, endWord: 6 },
                        ],
                    }),
                },
            }],
        });

        const aiAligned = await alignReferenceLyricsToTimedWords(refLyrics, garbledWords, {
            maxDurationSecs: 10,
            allowAi: true,
            aiClient: { chat: { completions: { create: aiCreate } } },
        });

        expect(aiCreate).toHaveBeenCalledTimes(1);
        expect(aiAligned.stats.mode).toBe('llm_assisted');
        expect(aiAligned.segments.map((s) => s.text)).toEqual([
            'Aku selalu rindu kamu',
            'Dalam hati selamanya',
        ]);
        expect(aiAligned.segments[0].start).toBe(2.0);
        expect(aiAligned.segments[0].end).toBe(3.8);
        expect(aiAligned.segments[1].start).toBe(4.5);
        expect(aiAligned.segments[1].end).toBe(6.1);

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const failingAiCreate = jest.fn().mockRejectedValue(new Error('AI timeout'));
        const fallbackResult = await alignReferenceLyricsToTimedWords(refLyrics, garbledWords, {
            maxDurationSecs: 10,
            allowAi: true,
            aiClient: { chat: { completions: { create: failingAiCreate } } },
        });
        warnSpy.mockRestore();

        expect(fallbackResult.stats.mode).toBe('dp');
        expect(fallbackResult.segments.map((s) => s.text)).toEqual([
            'Aku selalu rindu kamu',
            'Dalam hati selamanya',
        ]);
    });
});
