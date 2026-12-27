jest.mock('../services/openaiJsonService', () => ({
  requestOpenAiJson: jest.fn(),
}))

const { requestOpenAiJson } = require('../services/openaiJsonService')
const {
  buildFallbackKineticScript,
  computeTranscriptHash,
  enforceVfxBudget,
  extractVocalLines,
  generateKineticLyrics,
  normalizeVibe,
  summarizeKineticLyrics,
  tokenizeLineText,
} = require('../services/kineticLyricsGenerator')

const sampleSong = {
  title: 'Clarity',
  artist: 'Zedd',
  theme: 'Synthwave Glow',
  moodTags: ['electronic', 'intense'],
  durationSecs: 40,
  transcriptionSegments: [
    {
      start: 1.0,
      end: 3.5,
      text: 'why are you my clarity?',
      words: [
        { word: 'why', start: 1.0, end: 1.4 },
        { word: 'are', start: 1.4, end: 1.7 },
        { word: 'you', start: 1.7, end: 2.0 },
        { word: 'my', start: 2.0, end: 2.3 },
        { word: 'clarity?', start: 2.3, end: 3.5 },
      ],
    },
    {
      start: 4.0,
      end: 6.2,
      text: 'cause you are the piece',
    },
  ],
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('kineticLyricsGenerator', () => {
  test('computeTranscriptHash is deterministic and changes when lyrics or timing change', () => {
    const h1 = computeTranscriptHash(sampleSong.transcriptionSegments)
    const h2 = computeTranscriptHash([...sampleSong.transcriptionSegments].reverse())
    const h3 = computeTranscriptHash([
      { ...sampleSong.transcriptionSegments[0], text: 'why are you my gravity?' },
      sampleSong.transcriptionSegments[1],
    ])
    const h4 = computeTranscriptHash([
      { ...sampleSong.transcriptionSegments[0], start: 1.2 },
      sampleSong.transcriptionSegments[1],
    ])

    expect(h1).toMatch(/^[0-9a-f]{16}$/)
    expect(h2).toBe(h1)
    expect(h3).not.toBe(h1)
    expect(h4).not.toBe(h1)
    expect(computeTranscriptHash([{ start: 0, end: 4, text: '[Instrumental Intro]' }])).toBe('')
  })

  test('normalizeVibe accepts known vibes and rejects unknown values', () => {
    expect(normalizeVibe(undefined)).toBe('auto')
    expect(normalizeVibe('HERO_3D_EDIT')).toBe('hero_3d_edit')
    expect(normalizeVibe('minimal_tiktok')).toBe('minimal_tiktok')
    expect(normalizeVibe('nightcore_glow')).toBe('nightcore_glow')
    expect(normalizeVibe('bogus_vibe')).toBeNull()
  })

  test('tokenizeLineText handles English spaces and CJK characters without spaces', () => {
    expect(tokenizeLineText('why are you my clarity')).toEqual(['why', 'are', 'you', 'my', 'clarity'])
    expect(tokenizeLineText('星河璀璨')).toEqual(['星', '河', '璀', '璨'])
    expect(tokenizeLineText('我们一起唱着歌吧')).toEqual(['我们', '一起', '唱着', '歌吧'])
    expect(tokenizeLineText('君の名は今日も baby tonight')).toEqual(['君の', '名は', '今日', 'も', 'baby', 'tonight'])
    expect(tokenizeLineText('愛してる baby')).toEqual(['愛してる', 'baby'])
    expect(tokenizeLineText('오늘도 나는 너를 생각해 yeah')).toEqual(['오늘도', '나는', '너를', '생각해', 'yeah'])
  })

  test('extractVocalLines preserves Whisper words and interpolates CJK/line-only segments', () => {
    const lines = extractVocalLines({
      durationSecs: 20,
      transcriptionSegments: [
        ...sampleSong.transcriptionSegments,
        { start: 7.0, end: 9.0, text: '[Instrumental Break]' },
        { start: 10.0, end: 12.0, text: '我们一起唱着歌吧' },
      ],
    })

    expect(lines).toHaveLength(3)
    expect(lines[0].words.map((w) => w.text)).toEqual(['why', 'are', 'you', 'my', 'clarity?'])
    expect(lines[0].words[4].startMs).toBe(2300)
    expect(lines[1].words).toHaveLength(5)
    expect(lines[1].words[0].startMs).toBe(4000)
    expect(lines[1].words[4].endMs).toBe(6200)
    expect(lines[2].words.map((w) => w.text)).toEqual(['我们', '一起', '唱着', '歌吧'])
  })

  test('generateKineticLyrics applies AI directives strictly onto verbatim words and sanitizes enums/colors', async () => {
    requestOpenAiJson.mockImplementationOnce(async ({ validate }) => validate({
      resolvedVibe: 'hero_3d_edit',
      palette: {
        primary: '#ffffff',
        accent: 'not-a-hex',
        secondary: '#38bdf8',
        particleColor: '#ff4d8d',
      },
      ambientParticles: 'lasers',
      directives: [
        {
          lineIndex: 0,
          mode: 'hero_3d',
          font: 'impact',
          lineVfx: 'invert_flash',
          wordOverrides: [
            { wordIndex: 4, text: 'HALLUCINATED', emphasis: 'climax', color: '#ff2d55', vfx: 'glass_shatter' },
            { wordIndex: 99, emphasis: 'climax', color: '#00ff00', vfx: 'shockwave' },
          ],
        },
        {
          lineIndex: 1,
          mode: 'invalid_mode',
          font: 'comic',
          lineVfx: 'explosion',
          wordOverrides: [],
        },
      ],
    }))

    const result = await generateKineticLyrics(sampleSong, { vibe: 'auto' })

    expect(result.fallbackUsed).toBe(false)
    expect(result.aiError).toBeNull()
    expect(result.kineticLyrics.source).toBe('AI')
    expect(result.kineticLyrics.resolvedVibe).toBe('hero_3d_edit')
    expect(result.kineticLyrics.palette.accent).toBe('#ff2d55')
    expect(result.kineticLyrics.ambientParticles).toBe('embers')
    // Verbatim word preserved despite AI attempting to inject text
    expect(result.kineticLyrics.cues[0].words[4]).toMatchObject({
      text: 'clarity?',
      startMs: 2300,
      endMs: 3500,
      emphasis: 'climax',
      color: '#ff2d55',
    })
    // Heavy VFX cooldown (1800ms) keeps lineVfx invert_flash at 1000ms and strips glass_shatter at 2300ms
    expect(result.kineticLyrics.cues[0].lineVfx).toBe('invert_flash')
    expect(result.kineticLyrics.cues[0].words[4].vfx).toBeNull()
    // Invalid enums fall back cleanly
    expect(result.kineticLyrics.cues[1].mode).toBe('phrase_build')
    expect(result.kineticLyrics.cues[1].font).toBe('condensed')
    expect(result.kineticLyrics.cues[1].lineVfx).toBeNull()
  })

  test('enforceVfxBudget enforces 1800ms cooldown and duration-proportional cap', () => {
    const cues = Array.from({ length: 10 }, (_, idx) => ({
      lineIndex: idx,
      startMs: idx * 2000,
      endMs: idx * 2000 + 1500,
      mode: 'hero_word',
      font: 'impact',
      lineVfx: idx === 0 ? 'invert_flash' : null,
      words: [
        {
          text: `w${idx}`,
          startMs: idx * 2000 + (idx === 0 ? 500 : 0),
          endMs: idx * 2000 + 1200,
          emphasis: 'climax',
          color: '#ff2d55',
          vfx: 'glass_shatter',
        },
      ],
    }))

    const budgeted = enforceVfxBudget(cues, 40) // cap = max(4, min(20, 4)) = 4
    let heavyCount = 0
    for (const cue of budgeted) {
      if (cue.lineVfx) heavyCount += 1
      for (const word of cue.words) {
        if (word.vfx) heavyCount += 1
      }
    }
    expect(heavyCount).toBe(4)
    expect(budgeted[0].lineVfx).toBe('invert_flash')
    expect(budgeted[0].words[0].vfx).toBeNull()
  })

  test('instrumental song returns empty cues fallback without invoking OpenAI', async () => {
    const result = await generateKineticLyrics({
      title: 'Night Drift',
      durationSecs: 90,
      rawLyrics: '[Instrumental]',
      transcriptionSegments: [],
    })

    expect(requestOpenAiJson).not.toHaveBeenCalled()
    expect(result.fallbackUsed).toBe(true)
    expect(result.aiError).toBeNull()
    expect(result.kineticLyrics).toMatchObject({
      version: 1,
      source: 'FALLBACK',
      ambientParticles: 'embers',
      cues: [],
    })
  })

  test('OpenAI failure gracefully degrades to deterministic fallback with aiError', async () => {
    requestOpenAiJson.mockRejectedValueOnce(new Error('OpenAI timeout'))
    const result = await generateKineticLyrics(sampleSong, { vibe: 'minimal_tiktok' })

    expect(result.fallbackUsed).toBe(true)
    expect(result.aiError).toContain('OpenAI timeout')
    expect(result.kineticLyrics.source).toBe('FALLBACK')
    expect(result.kineticLyrics.vibe).toBe('minimal_tiktok')
    expect(result.kineticLyrics.resolvedVibe).toBe('minimal_tiktok')
    expect(result.kineticLyrics.cues).toHaveLength(2)
  })

  test('summarizeKineticLyrics counts cues/vfx and detects stale transcript hash', () => {
    const script = buildFallbackKineticScript({
      song: sampleSong,
      lines: extractVocalLines(sampleSong),
      vibe: 'hero_3d_edit',
      transcriptHash: computeTranscriptHash(sampleSong.transcriptionSegments),
    })

    const freshSummary = summarizeKineticLyrics(script, sampleSong.transcriptionSegments)
    expect(freshSummary.isStale).toBe(false)
    expect(freshSummary.cueCount).toBe(2)

    const staleSummary = summarizeKineticLyrics(script, [
      { start: 1.0, end: 3.5, text: 'edited lyric line' },
    ])
    expect(staleSummary.isStale).toBe(true)
    expect(summarizeKineticLyrics(null, [])).toBeNull()
  })
})
