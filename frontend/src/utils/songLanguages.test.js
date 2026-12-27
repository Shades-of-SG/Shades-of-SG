import { describe, expect, it } from 'vitest'
import { detectLanguagesFromLyrics, resolveSongLanguages } from './songLanguages'

describe('songLanguages utility', () => {
  it('prefers explicit detected arrays when present', () => {
    expect(resolveSongLanguages({
      detectedLanguages: ['Malay'],
      detectedOtherLanguages: ['Hokkien'],
      language: 'English',
      lyrics: 'Walking down the road with you',
    })).toEqual({
      languages: ['Malay'],
      otherLanguages: ['Hokkien'],
      source: 'detected',
    })
  })

  it('maps Whisper language labels and safeguards Japanese Kana against Chinese label', () => {
    expect(resolveSongLanguages({ language: 'english', lyrics: '' })).toEqual({
      languages: ['English'],
      otherLanguages: [],
      source: 'detected',
    })
    expect(resolveSongLanguages({ language: 'chinese', lyrics: '君の名は今日も風の中で響いている' })).toEqual({
      languages: [],
      otherLanguages: ['Japanese'],
      source: 'detected',
    })
  })

  it('merges mixed K-pop/J-pop English, fixes English-intro mislabels, and preserves Latin-script songs', () => {
    expect(resolveSongLanguages({
      language: 'korean',
      lyrics: '오늘도 나는 너를 생각해 yeah baby tonight we are young',
    })).toEqual({
      languages: ['English'],
      otherLanguages: ['Korean'],
      source: 'detected',
    })

    expect(resolveSongLanguages({
      language: 'english',
      lyrics: '오늘도 나는 너를 생각하며 노래해',
    })).toEqual({
      languages: [],
      otherLanguages: ['Korean'],
      source: 'detected',
    })

    expect(resolveSongLanguages({
      language: 'english',
      lyrics: '오늘도 나는 너를 생각해 baby tonight we are young',
    })).toEqual({
      languages: ['English'],
      otherLanguages: ['Korean'],
      source: 'detected',
    })

    expect(resolveSongLanguages({
      language: 'spanish',
      lyrics: 'Despacito quiero respirar tu cuello despacito',
    })).toEqual({
      languages: [],
      otherLanguages: ['Spanish'],
      source: 'detected',
    })

    expect(resolveSongLanguages({
      language: 'malay',
      lyrics: 'Aku selalu cinta dan rindu dalam hati bersama dirimu',
    })).toEqual({
      languages: ['Malay'],
      otherLanguages: [],
      source: 'detected',
    })
  })

  it('detects languages from lyrics across supported scripts and Malay stopwords', () => {
    expect(detectLanguagesFromLyrics('We are walking home together tonight')).toMatchObject({ languages: ['English'], detected: true })
    expect(detectLanguagesFromLyrics('我們一起走過這條熟悉的街道')).toMatchObject({ languages: ['Chinese'], detected: true })
    expect(detectLanguagesFromLyrics('Aku selalu cinta dan rindu dalam hati bersama dirimu')).toMatchObject({ languages: ['Malay'], detected: true })
    expect(detectLanguagesFromLyrics('வானம் முழுவதும் வெளிச்சம் நிறைந்தது')).toMatchObject({ languages: ['Tamil'], detected: true })
    expect(detectLanguagesFromLyrics('君の名は今日も風の中で響いている')).toMatchObject({ otherLanguages: ['Japanese'], detected: true })
    expect(detectLanguagesFromLyrics('오늘도 나는 너를 생각하며 노래해')).toMatchObject({ otherLanguages: ['Korean'], detected: true })
  })

  it('defaults to English for empty or instrumental placeholders when fallbackToEnglish is enabled', () => {
    expect(resolveSongLanguages({ lyrics: '[Instrumental]', fallbackToEnglish: true })).toEqual({
      languages: ['English'],
      otherLanguages: [],
      source: 'default',
    })
    expect(resolveSongLanguages({ lyrics: 'Instrumental / AI Transcribed', fallbackToEnglish: true })).toEqual({
      languages: ['English'],
      otherLanguages: [],
      source: 'default',
    })
    expect(resolveSongLanguages({ lyrics: '', fallbackToEnglish: false })).toEqual({
      languages: [],
      otherLanguages: [],
      source: null,
    })
  })
})
