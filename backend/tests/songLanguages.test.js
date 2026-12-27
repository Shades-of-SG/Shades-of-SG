/**
 * Feature: Automatic Song Language Detection & Readiness
 */

const {
    detectLanguagesFromLyrics,
    hasSongLanguages,
    mapLanguageLabel,
    resolveDetectedLanguages,
} = require('../utils/songLanguages');
const { getSongPublishMissing } = require('../services/songPublishingService');

describe('songLanguages utility', () => {
    test('maps standard and common non-standard Whisper language labels', () => {
        expect(mapLanguageLabel('english')).toEqual({ languages: ['English'], otherLanguages: [], label: 'English' });
        expect(mapLanguageLabel('en-US')).toEqual({ languages: ['English'], otherLanguages: [], label: 'English' });
        expect(mapLanguageLabel('zh')).toEqual({ languages: ['Chinese'], otherLanguages: [], label: 'Chinese' });
        expect(mapLanguageLabel('Mandarin')).toEqual({ languages: ['Chinese'], otherLanguages: [], label: 'Chinese' });
        expect(mapLanguageLabel('ms')).toEqual({ languages: ['Malay'], otherLanguages: [], label: 'Malay' });
        expect(mapLanguageLabel('Bahasa Melayu')).toEqual({ languages: ['Malay'], otherLanguages: [], label: 'Malay' });
        expect(mapLanguageLabel('ta')).toEqual({ languages: ['Tamil'], otherLanguages: [], label: 'Tamil' });
        expect(mapLanguageLabel('yue')).toEqual({ languages: [], otherLanguages: ['Cantonese'], label: 'Cantonese' });
        expect(mapLanguageLabel('hokkien')).toEqual({ languages: [], otherLanguages: ['Hokkien'], label: 'Hokkien' });
        expect(mapLanguageLabel('ja')).toEqual({ languages: [], otherLanguages: ['Japanese'], label: 'Japanese' });
        expect(mapLanguageLabel('ko')).toEqual({ languages: [], otherLanguages: ['Korean'], label: 'Korean' });
        expect(mapLanguageLabel('unknown')).toEqual({ languages: [], otherLanguages: [], label: null });
        expect(mapLanguageLabel('')).toEqual({ languages: [], otherLanguages: [], label: null });
    });

    test('detects English, Chinese, Malay, Tamil, Japanese, and Korean from lyrics', () => {
        expect(detectLanguagesFromLyrics('Walking down the street with you in the rain')).toEqual({
            languages: ['English'],
            otherLanguages: [],
            detected: true,
        });
        expect(detectLanguagesFromLyrics('我們一起走過這條熟悉的街道，心中充满希望')).toEqual({
            languages: ['Chinese'],
            otherLanguages: [],
            detected: true,
        });
        expect(detectLanguagesFromLyrics('Aku selalu cinta dan rindu dalam hati bersama dirimu')).toEqual({
            languages: ['Malay'],
            otherLanguages: [],
            detected: true,
        });
        expect(detectLanguagesFromLyrics('வானம் முழுவதும் வெளிச்சம் நிறைந்தது')).toEqual({
            languages: ['Tamil'],
            otherLanguages: [],
            detected: true,
        });
        expect(detectLanguagesFromLyrics('君の名は今日も風の中で響いている')).toEqual({
            languages: [],
            otherLanguages: ['Japanese'],
            detected: true,
        });
        expect(detectLanguagesFromLyrics('오늘도 나는 너를 생각하며 노래해')).toEqual({
            languages: [],
            otherLanguages: ['Korean'],
            detected: true,
        });
    });

    test('ignores instrumental placeholders when detecting from lyrics', () => {
        expect(detectLanguagesFromLyrics('[Instrumental]')).toEqual({
            languages: [],
            otherLanguages: [],
            detected: false,
        });
        expect(detectLanguagesFromLyrics('Instrumental / AI Transcribed')).toEqual({
            languages: [],
            otherLanguages: [],
            detected: false,
        });
        expect(detectLanguagesFromLyrics('[Verse 1]\n[Chorus]')).toEqual({
            languages: [],
            otherLanguages: [],
            detected: false,
        });
    });

    test('resolveDetectedLanguages guards Chinese Whisper mislabel for Japanese Kana lyrics and supports fallbackToEnglish', () => {
        expect(resolveDetectedLanguages({
            whisperLanguage: 'chinese',
            lyrics: '君の名は今日も風の中で響いている',
        })).toEqual({
            languages: [],
            otherLanguages: ['Japanese'],
            rawLanguage: 'Japanese',
            source: 'whisper',
        });

        expect(resolveDetectedLanguages({
            whisperLanguage: 'unknown',
            lyrics: '[Instrumental]',
            fallbackToEnglish: false,
        })).toEqual({
            languages: [],
            otherLanguages: [],
            rawLanguage: null,
            source: null,
        });

        expect(resolveDetectedLanguages({
            whisperLanguage: 'unknown',
            lyrics: '[Instrumental]',
            fallbackToEnglish: true,
        })).toEqual({
            languages: ['English'],
            otherLanguages: [],
            rawLanguage: 'English',
            source: 'default',
        });
    });

    test('handles mixed-language K-pop/J-pop, English-intro mislabels, and leaves Latin-script languages alone', () => {
        expect(resolveDetectedLanguages({
            whisperLanguage: 'korean',
            lyrics: '오늘도 나는 너를 생각해 yeah baby tonight we are young',
        })).toEqual({
            languages: ['English'],
            otherLanguages: ['Korean'],
            rawLanguage: 'Korean',
            source: 'whisper',
        });

        expect(resolveDetectedLanguages({
            whisperLanguage: 'english',
            lyrics: '오늘도 나는 너를 생각하며 노래해',
        })).toEqual({
            languages: [],
            otherLanguages: ['Korean'],
            rawLanguage: 'Korean',
            source: 'whisper',
        });

        expect(resolveDetectedLanguages({
            whisperLanguage: 'english',
            lyrics: '오늘도 나는 너를 생각해 baby tonight we are young',
        })).toEqual({
            languages: ['English'],
            otherLanguages: ['Korean'],
            rawLanguage: 'English',
            source: 'whisper',
        });

        expect(resolveDetectedLanguages({
            whisperLanguage: 'spanish',
            lyrics: 'Despacito quiero respirar tu cuello despacito',
        })).toEqual({
            languages: [],
            otherLanguages: ['Spanish'],
            rawLanguage: 'Spanish',
            source: 'whisper',
        });

        expect(resolveDetectedLanguages({
            whisperLanguage: 'malay',
            lyrics: 'Aku selalu cinta dan rindu dalam hati bersama dirimu',
        })).toEqual({
            languages: ['Malay'],
            otherLanguages: [],
            rawLanguage: 'Malay',
            source: 'whisper',
        });
    });

    test('hasSongLanguages and getSongPublishMissing accept otherLanguages as satisfying languages', () => {
        const baseSong = {
            title: 'Sakura Sky',
            artist: 'Aoi',
            description: 'A song about spring skies.',
            theme: 'Community',
            rawLyrics: 'さくら',
            coverImageUrl: 'https://media.example/cover.jpg',
            audioUrl: 'https://media.example/audio.mp3',
            videoUrl: 'https://media.example/video.mp4',
        };

        expect(hasSongLanguages({ languages: [], otherLanguages: ['Japanese'] })).toBe(true);
        expect(hasSongLanguages({ languages: [], otherLanguages: [] })).toBe(false);
        expect(getSongPublishMissing({ ...baseSong, languages: [], otherLanguages: ['Japanese'] })).toEqual([]);
        expect(getSongPublishMissing({ ...baseSong, languages: [], otherLanguages: [] })).toEqual(['languages']);
    });
});
