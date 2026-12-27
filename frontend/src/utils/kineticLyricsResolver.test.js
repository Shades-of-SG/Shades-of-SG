import { describe, expect, it } from 'vitest'
import {
  computeTranscriptHash,
  findActiveCueState,
  resolveKineticLyricsScript,
  tokenizeLineText,
} from './kineticLyricsResolver'

const baseTranscript = [
  {
    start: 1.0,
    end: 3.0,
    text: 'why are you my clarity',
    words: [
      { word: 'why', start: 1.0, end: 1.3 },
      { word: 'are', start: 1.3, end: 1.6 },
      { word: 'you', start: 1.6, end: 1.9 },
      { word: 'my', start: 1.9, end: 2.2 },
      { word: 'clarity', start: 2.2, end: 3.0 },
    ],
  },
  {
    start: 4.0,
    end: 6.0,
    text: 'quiet verse line',
  },
]

describe('kineticLyricsResolver', () => {
  it('passes through stored AI choreography when transcriptHash matches and extracts sorted vfxEvents', () => {
    const hash = computeTranscriptHash(baseTranscript)
    const stored = {
      version: 1,
      vibe: 'hero_3d_edit',
      resolvedVibe: 'hero_3d_edit',
      source: 'AI',
      transcriptHash: hash,
      palette: { primary: '#ffffff', accent: '#ff2d55', secondary: '#38bdf8', particleColor: '#ff4d8d' },
      ambientParticles: 'embers',
      cues: [
        {
          lineIndex: 0,
          startMs: 1000,
          endMs: 3000,
          mode: 'hero_3d',
          font: 'impact',
          lineVfx: 'invert_flash',
          words: [
            { text: 'clarity', startMs: 2200, endMs: 3000, emphasis: 'climax', color: '#ff2d55', vfx: 'glass_shatter' },
          ],
        },
      ],
    }

    const resolved = resolveKineticLyricsScript({
      title: 'Clarity',
      durationSecs: 30,
      transcriptionSegments: baseTranscript,
      rhythmKineticLyrics: stored,
    }, { notes: [] })

    expect(resolved.source).toBe('AI')
    expect(resolved.resolvedVibe).toBe('hero_3d_edit')
    expect(resolved.vfxEvents.map((e) => e.type)).toEqual(['invert_flash', 'glass_shatter'])
    expect(resolved.vfxEvents.map((e) => e.timeMs)).toEqual([1000, 2200])
  })

  it('automatically falls back to fresh current lyrics when stored transcriptHash is stale', () => {
    const staleStored = {
      version: 1,
      vibe: 'hero_3d_edit',
      resolvedVibe: 'hero_3d_edit',
      source: 'AI',
      transcriptHash: '0000000000000000',
      palette: { primary: '#ffffff', accent: '#ff2d55', secondary: '#38bdf8', particleColor: '#ff4d8d' },
      ambientParticles: 'embers',
      cues: [{ lineIndex: 0, startMs: 1000, endMs: 3000, mode: 'hero_3d', font: 'impact', lineVfx: null, words: [{ text: 'OUTDATED', startMs: 1000, endMs: 3000, emphasis: 'normal', color: null, vfx: null }] }],
    }

    const resolved = resolveKineticLyricsScript({
      title: 'Updated Song',
      durationSecs: 30,
      transcriptionSegments: [{ start: 1.0, end: 3.0, text: 'brand new lyric' }],
      rhythmKineticLyrics: staleStored,
    }, { notes: [] })

    expect(resolved.source).toBe('FALLBACK')
    expect(resolved.cues[0].words.map((w) => w.text)).toEqual(['brand', 'new', 'lyric'])
  })

  it('interpolates word timestamps for legacy line-only English and CJK transcripts', () => {
    expect(tokenizeLineText('星河璀璨')).toEqual(['星', '河', '璀', '璨'])
    expect(tokenizeLineText('我们一起唱着歌吧')).toEqual(['我们', '一起', '唱着', '歌吧'])
    expect(tokenizeLineText('君の名は今日も baby tonight')).toEqual(['君の', '名は', '今日', 'も', 'baby', 'tonight'])
    expect(tokenizeLineText('愛してる baby')).toEqual(['愛してる', 'baby'])
    expect(tokenizeLineText('오늘도 나는 너를 생각해 yeah')).toEqual(['오늘도', '나는', '너를', '생각해', 'yeah'])

    const resolved = resolveKineticLyricsScript({
      title: 'Test',
      durationSecs: 20,
      transcriptionSegments: [
        { start: 0, end: 4, text: 'hello world here' },
        { start: 5, end: 9, text: '我们一起唱着歌吧' },
      ],
    }, { notes: [] })

    expect(resolved.cues[0].words.map((w) => w.text)).toEqual(['hello', 'world', 'here'])
    expect(resolved.cues[0].words[0].startMs).toBe(0)
    expect(resolved.cues[0].words[2].endMs).toBe(4000)
    expect(resolved.cues[1].words.map((w) => w.text)).toEqual(['我们', '一起', '唱着', '歌吧'])
  })

  it('elevates high-density beatmap sections to hero_3d/hero_word and enforces 1800ms heavy VFX cooldown', () => {
    const denseNotes = Array.from({ length: 12 }, (_, idx) => ({ startMs: 500 + idx * 180, lane: idx % 4 }))
    const resolved = resolveKineticLyricsScript({
      title: 'Drop Song',
      durationSecs: 30,
      transcriptionSegments: [
        { start: 0.5, end: 2.5, text: 'feel the rhythm now' },
        { start: 2.8, end: 4.5, text: 'second drop right here' },
        { start: 6.0, end: 9.0, text: 'calm verse line' },
      ],
    }, { notes: denseNotes })

    expect(['hero_3d', 'hero_word']).toContain(resolved.cues[0].mode)
    expect(resolved.cues[2].mode).toBe('karaoke_soft')

    const heavyTimes = resolved.vfxEvents
      .filter((e) => ['glass_shatter', 'invert_flash', 'shockwave'].includes(e.type))
      .map((e) => e.timeMs)
    for (let i = 1; i < heavyTimes.length; i += 1) {
      expect(heavyTimes[i] - heavyTimes[i - 1]).toBeGreaterThanOrEqual(1800)
    }
  })

  it('returns empty cues cleanly for instrumental songs', () => {
    const resolved = resolveKineticLyricsScript({
      title: 'Instrumental Jam',
      durationSecs: 60,
      transcriptionSegments: [{ start: 0, end: 10, text: '[Instrumental Intro]' }],
    }, { notes: [] })

    expect(resolved.cues).toEqual([])
    expect(resolved.vfxEvents).toEqual([])
    expect(resolved.ambientParticles).toBe('embers')
  })

  it('findActiveCueState returns cumulative visible words and holds briefly across micro-gaps', () => {
    const resolved = resolveKineticLyricsScript({
      title: 'Clarity',
      durationSecs: 20,
      transcriptionSegments: baseTranscript,
    }, { notes: [] })

    expect(findActiveCueState(resolved.cues, 500).cueIndex).toBe(-1)

    const mid = findActiveCueState(resolved.cues, 1650)
    expect(mid.cueIndex).toBe(0)
    expect(mid.wordIndex).toBe(2)
    expect(mid.visibleWords.map((w) => w.text)).toEqual(['why', 'are', 'you'])
    expect(mid.activeWord.text).toBe('you')

    const grace = findActiveCueState(resolved.cues, 3100)
    expect(grace.cueIndex).toBe(0)
    expect(grace.activeWord.text).toBe('clarity')
  })
})
