const { isInstrumentalPlaceholderText } = require('./sceneBlocks');

const STANDARD_LANGUAGES = ['English', 'Chinese', 'Malay', 'Tamil'];

const NON_LATIN_LANGUAGES = new Set([
    'Chinese', 'Tamil', 'Cantonese', 'Hokkien', 'Japanese', 'Korean',
    'Hindi', 'Thai', 'Arabic', 'Russian',
]);

const STANDARD_LANGUAGE_ALIASES = {
    en: 'English',
    eng: 'English',
    english: 'English',
    zh: 'Chinese',
    zho: 'Chinese',
    chi: 'Chinese',
    cmn: 'Chinese',
    chinese: 'Chinese',
    mandarin: 'Chinese',
    ms: 'Malay',
    msa: 'Malay',
    may: 'Malay',
    zsm: 'Malay',
    malay: 'Malay',
    'bahasa melayu': 'Malay',
    'bahasa malaysia': 'Malay',
    ta: 'Tamil',
    tam: 'Tamil',
    tamil: 'Tamil',
};

const OTHER_LANGUAGE_ALIASES = {
    yue: 'Cantonese',
    cantonese: 'Cantonese',
    nan: 'Hokkien',
    hokkien: 'Hokkien',
    ja: 'Japanese',
    jpn: 'Japanese',
    japanese: 'Japanese',
    ko: 'Korean',
    kor: 'Korean',
    korean: 'Korean',
    id: 'Indonesian',
    ind: 'Indonesian',
    indonesian: 'Indonesian',
    hi: 'Hindi',
    hin: 'Hindi',
    hindi: 'Hindi',
    th: 'Thai',
    tha: 'Thai',
    thai: 'Thai',
    vi: 'Vietnamese',
    vie: 'Vietnamese',
    vietnamese: 'Vietnamese',
    tl: 'Tagalog',
    tgl: 'Tagalog',
    fil: 'Tagalog',
    tagalog: 'Tagalog',
    filipino: 'Tagalog',
    es: 'Spanish',
    spanish: 'Spanish',
    fr: 'French',
    french: 'French',
    de: 'German',
    german: 'German',
    pt: 'Portuguese',
    portuguese: 'Portuguese',
    it: 'Italian',
    italian: 'Italian',
    ar: 'Arabic',
    arabic: 'Arabic',
    ru: 'Russian',
    russian: 'Russian',
};

const IGNORED_LABELS = new Set(['', 'unknown', 'auto', 'none', 'n/a', 'null', 'undefined']);

const MALAY_STOPWORDS = new Set([
    'yang', 'dan', 'tidak', 'aku', 'kamu', 'kita', 'dalam', 'untuk', 'dengan', 'dari',
    'ini', 'itu', 'akan', 'juga', 'hati', 'cinta', 'tiada', 'bila', 'kalau', 'sudah',
    'selalu', 'bersama', 'dirimu', 'kasih', 'rindu',
]);

const ENGLISH_STOPWORDS = new Set([
    'the', 'and', 'you', 'your', 'that', 'with', 'this', 'from', 'have', 'are', 'for',
    'not', 'was', 'but', 'all', 'can', 'her', 'one', 'our', 'out', 'they', 'when',
    'what', 'there', 'will', 'just', 'like', 'know', 'into', "i'm", "you're", "don't",
    "can't",
]);

const KANA_REGEX = /[\u3040-\u309F\u30A0-\u30FF]/g;
const HAN_REGEX = /[\u4E00-\u9FFF]/g;
const HANGUL_REGEX = /[\uAC00-\uD7AF\u1100-\u11FF]/g;
const TAMIL_REGEX = /[\u0B80-\u0BFF]/g;
const LATIN_CHAR_REGEX = /[A-Za-z]/g;
const LATIN_WORD_REGEX = /[a-z]+(?:'[a-z]+)?/g;

function countMatches(text, regex) {
    const matches = text.match(regex);
    return matches ? matches.length : 0;
}

function titleCaseLabel(value) {
    return value
        .split(/\s+/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
        .join(' ');
}

function hasSongLanguages(song) {
    return (Array.isArray(song?.languages) && song.languages.length > 0)
        || (Array.isArray(song?.otherLanguages) && song.otherLanguages.length > 0);
}

function mapLanguageLabel(rawLanguage) {
    const normalized = String(rawLanguage || '').trim().toLowerCase().replace(/_/g, '-');
    if (IGNORED_LABELS.has(normalized)) {
        return { languages: [], otherLanguages: [], label: null };
    }

    const baseCode = normalized.split('-')[0];
    const standard = STANDARD_LANGUAGE_ALIASES[normalized] || STANDARD_LANGUAGE_ALIASES[baseCode];
    if (standard) {
        return { languages: [standard], otherLanguages: [], label: standard };
    }

    const other = OTHER_LANGUAGE_ALIASES[normalized] || OTHER_LANGUAGE_ALIASES[baseCode];
    if (other) {
        return { languages: [], otherLanguages: [other], label: other };
    }

    if (/^[a-z][a-z\s-]*$/i.test(normalized)) {
        const displayName = titleCaseLabel(normalized.replace(/-/g, ' '));
        return { languages: [], otherLanguages: [displayName], label: displayName };
    }

    return { languages: [], otherLanguages: [], label: null };
}

function cleanLyricsForDetection(rawLyrics) {
    const trimmed = String(rawLyrics || '').trim();
    if (!trimmed || isInstrumentalPlaceholderText(trimmed)) return '';

    const withoutTags = trimmed.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!withoutTags || isInstrumentalPlaceholderText(withoutTags)) return '';

    return withoutTags;
}

function analyzeLyricsScripts(rawLyrics) {
    const cleaned = cleanLyricsForDetection(rawLyrics);
    if (!cleaned) {
        return {
            languages: [],
            otherLanguages: [],
            detected: false,
            kanaCount: 0,
            hanCount: 0,
            hangulCount: 0,
            tamilCount: 0,
            latinCharCount: 0,
            totalScriptChars: 0,
        };
    }

    const kanaCount = countMatches(cleaned, KANA_REGEX);
    const hanCount = countMatches(cleaned, HAN_REGEX);
    const hangulCount = countMatches(cleaned, HANGUL_REGEX);
    const tamilCount = countMatches(cleaned, TAMIL_REGEX);
    const latinCharCount = countMatches(cleaned, LATIN_CHAR_REGEX);
    const totalScriptChars = kanaCount + hanCount + hangulCount + tamilCount + latinCharCount;

    if (totalScriptChars === 0) {
        return {
            languages: [],
            otherLanguages: [],
            detected: false,
            kanaCount,
            hanCount,
            hangulCount,
            tamilCount,
            latinCharCount,
            totalScriptChars,
        };
    }

    const languages = [];
    const otherLanguages = [];

    if (kanaCount >= 3) {
        otherLanguages.push('Japanese');
    } else if (hanCount >= 4 || (hanCount > 0 && hanCount / totalScriptChars >= 0.15)) {
        languages.push('Chinese');
    }

    if (hangulCount >= 4 || (hangulCount > 0 && hangulCount / totalScriptChars >= 0.15)) {
        otherLanguages.push('Korean');
    }

    if (tamilCount >= 4 || (tamilCount > 0 && tamilCount / totalScriptChars >= 0.15)) {
        languages.push('Tamil');
    }

    const otherScriptMatched = languages.length > 0 || otherLanguages.length > 0;
    const hasSubstantialLatin = (latinCharCount >= 8 && (!otherScriptMatched || latinCharCount / totalScriptChars >= 0.25))
        || (!otherScriptMatched && latinCharCount > 0);

    if (hasSubstantialLatin) {
        const words = cleaned.toLowerCase().match(LATIN_WORD_REGEX) || [];
        let malayHits = 0;
        const malayDistinct = new Set();
        let englishHits = 0;

        for (const word of words) {
            if (MALAY_STOPWORDS.has(word)) {
                malayHits += 1;
                malayDistinct.add(word);
            }
            if (ENGLISH_STOPWORDS.has(word)) {
                englishHits += 1;
            }
        }

        if (malayHits >= 3 && malayDistinct.size >= 2 && malayHits > englishHits * 1.5) {
            languages.push('Malay');
        } else {
            languages.push('English');
        }
    }

    return {
        languages,
        otherLanguages,
        detected: languages.length > 0 || otherLanguages.length > 0,
        kanaCount,
        hanCount,
        hangulCount,
        tamilCount,
        latinCharCount,
        totalScriptChars,
    };
}

function detectLanguagesFromLyrics(rawLyrics) {
    const { languages, otherLanguages, detected } = analyzeLyricsScripts(rawLyrics);
    return { languages, otherLanguages, detected };
}

function mergeMappedWithLyrics(mapped, lyrics) {
    const cleanedLyrics = cleanLyricsForDetection(lyrics);
    if (!cleanedLyrics) {
        return {
            languages: [...mapped.languages],
            otherLanguages: [...mapped.otherLanguages],
            rawLanguage: mapped.label,
        };
    }

    const lyricsInfo = analyzeLyricsScripts(cleanedLyrics);
    const nonLatinFromLyricsStd = lyricsInfo.languages.filter((lang) => NON_LATIN_LANGUAGES.has(lang));
    const nonLatinFromLyricsOther = lyricsInfo.otherLanguages.filter((lang) => NON_LATIN_LANGUAGES.has(lang));
    const hasNonLatinInLyrics = nonLatinFromLyricsStd.length > 0 || nonLatinFromLyricsOther.length > 0;

    let languages = [...mapped.languages];
    let otherLanguages = [...mapped.otherLanguages];
    let rawLanguage = mapped.label;

    if (mapped.label === 'Chinese' && lyricsInfo.kanaCount >= 3) {
        languages = languages.filter((lang) => lang !== 'Chinese');
        if (!otherLanguages.includes('Japanese')) otherLanguages.push('Japanese');
        rawLanguage = 'Japanese';
    }

    if (mapped.label === 'English' && hasNonLatinInLyrics && !lyricsInfo.languages.includes('English')) {
        languages = languages.filter((lang) => lang !== 'English');
        rawLanguage = nonLatinFromLyricsStd[0] || nonLatinFromLyricsOther[0] || rawLanguage;
    }

    for (const lang of nonLatinFromLyricsStd) {
        if (lang === 'Chinese' && rawLanguage === 'Japanese') continue;
        if (!languages.includes(lang)) languages.push(lang);
    }
    for (const lang of nonLatinFromLyricsOther) {
        if (!otherLanguages.includes(lang)) otherLanguages.push(lang);
    }

    if (NON_LATIN_LANGUAGES.has(rawLanguage) && lyricsInfo.languages.includes('English')) {
        if (!languages.includes('English')) languages.push('English');
    }

    return { languages, otherLanguages, rawLanguage };
}

function resolveDetectedLanguages({ whisperLanguage, lyrics, fallbackToEnglish = false } = {}) {
    const mapped = mapLanguageLabel(whisperLanguage);
    if (mapped.languages.length > 0 || mapped.otherLanguages.length > 0) {
        const merged = mergeMappedWithLyrics(mapped, lyrics);
        return {
            languages: merged.languages,
            otherLanguages: merged.otherLanguages,
            rawLanguage: merged.rawLanguage,
            source: 'whisper',
        };
    }

    const fromLyrics = detectLanguagesFromLyrics(lyrics);
    if (fromLyrics.detected) {
        return {
            languages: fromLyrics.languages,
            otherLanguages: fromLyrics.otherLanguages,
            rawLanguage: fromLyrics.languages[0] || fromLyrics.otherLanguages[0] || null,
            source: 'lyrics',
        };
    }

    if (fallbackToEnglish) {
        return {
            languages: ['English'],
            otherLanguages: [],
            rawLanguage: 'English',
            source: 'default',
        };
    }

    return {
        languages: [],
        otherLanguages: [],
        rawLanguage: null,
        source: null,
    };
}

module.exports = {
    STANDARD_LANGUAGES,
    hasSongLanguages,
    mapLanguageLabel,
    detectLanguagesFromLyrics,
    resolveDetectedLanguages,
};
