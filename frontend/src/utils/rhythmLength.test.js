import { describe, expect, it } from 'vitest'
import {
  FIRST_LINE_LEAD_IN_MS,
  getDefaultLengthMode,
  isOhAccount,
  NOTE_ENTRY_BUFFER_MS,
  QUICK_RUN_TARGET_MS,
  readLengthModeOverride,
  SHORT_RUN_FADE_IN_MS,
  SHORT_RUN_FADE_MS,
  SHORT_RUN_TARGET_MS,
  sliceBeatmapForLength,
  writeLengthModeOverride,
} from './rhythmLength'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  }
}

describe('rhythmLength', () => {
  it('defaults to short for OH@gmail.com (case-insensitive) and Holobox portrait, full otherwise', () => {
    expect(isOhAccount({ email: 'OH@gmail.com' })).toBe(true)
    expect(isOhAccount({ email: 'viewer@example.com' })).toBe(false)
    expect(getDefaultLengthMode({ user: { email: 'OH@gmail.com' }, isHoloboxPortrait: false })).toBe('short')
    expect(getDefaultLengthMode({ user: { email: 'viewer@example.com' }, isHoloboxPortrait: true })).toBe('short')
    expect(getDefaultLengthMode({ user: null, isHoloboxPortrait: true })).toBe('short')
    expect(getDefaultLengthMode({ user: { email: 'viewer@example.com' }, isHoloboxPortrait: false })).toBe('full')
    expect(getDefaultLengthMode({ user: null, isHoloboxPortrait: false })).toBe('full')
  })

  it('persists 30s, short, and full overrides and ignores unknown values', () => {
    const storage = createMemoryStorage()
    for (const mode of ['30s', 'short', 'full']) {
      writeLengthModeOverride(mode, storage)
      expect(readLengthModeOverride(storage)).toBe(mode)
    }
    writeLengthModeOverride('invalid', storage)
    expect(readLengthModeOverride(storage)).toBeNull()
  })

  it('passes through short songs (<= 65s for 1 Min, <= 35s for 30s) and full-length mode untouched', () => {
    const shortSong = {
      durationMs: 65000,
      notes: [{ id: 'n1', lane: 0, startMs: 1000, type: 'tap' }],
    }
    expect(sliceBeatmapForLength(shortSong, 'short')).toMatchObject({
      startMs: 0,
      effectiveDurationMs: 65000,
      fadeStartMs: null,
      fadeInEndMs: null,
      isShortRun: false,
      lengthMode: 'full',
      lengthLabel: null,
      notes: shortSong.notes,
    })

    const veryShortSong = {
      durationMs: 35000,
      notes: [{ id: 'n1', lane: 0, startMs: 1000, type: 'tap' }],
    }
    expect(sliceBeatmapForLength(veryShortSong, '30s')).toMatchObject({
      startMs: 0,
      effectiveDurationMs: 35000,
      fadeStartMs: null,
      fadeInEndMs: null,
      isShortRun: false,
      lengthMode: 'full',
      lengthLabel: null,
      notes: veryShortSong.notes,
    })

    const longSong = {
      durationMs: 180000,
      notes: [{ id: 'n1', lane: 0, startMs: 1000, type: 'tap' }, { id: 'n2', lane: 1, startMs: 120000, type: 'tap' }],
    }
    expect(sliceBeatmapForLength(longSong, 'full')).toMatchObject({
      startMs: 0,
      effectiveDurationMs: 180000,
      fadeStartMs: null,
      fadeInEndMs: null,
      isShortRun: false,
      lengthMode: 'full',
      lengthLabel: null,
      notes: longSong.notes,
    })
  })

  it('slices long songs at ~58s, clamps crossing holds >= 400ms, and converts short crossing holds to taps', () => {
    const beatmap = {
      durationMs: 180000,
      notes: [
        { id: 'early', lane: 0, startMs: 1000, type: 'tap' },
        { id: 'clamp-hold', lane: 1, startMs: 56000, endMs: 59500, durationMs: 3500, type: 'hold' },
        { id: 'late-drop', lane: 2, startMs: 57500, type: 'tap' },
        { id: 'way-late', lane: 3, startMs: 120000, type: 'tap' },
      ],
    }

    const sliced = sliceBeatmapForLength(beatmap, 'short')
    expect(sliced.isShortRun).toBe(true)
    expect(sliced.startMs).toBe(0)
    expect(sliced.fadeInEndMs).toBeNull()
    expect(sliced.lengthLabel).toBe('1 Min')
    expect(sliced.notes.map((n) => n.id)).toEqual(['early', 'clamp-hold'])
    expect(sliced.notes[1]).toMatchObject({ type: 'hold', endMs: SHORT_RUN_TARGET_MS, durationMs: 2000 })
    expect(sliced.fadeStartMs).toBeGreaterThanOrEqual(SHORT_RUN_TARGET_MS)
    expect(sliced.effectiveDurationMs).toBe(sliced.fadeStartMs + SHORT_RUN_FADE_MS)
  })

  it('trims 1 Min start to ~1.8s before the first non-placeholder lyric line and extends the full 60s window', () => {
    const song = {
      title: 'Test Song',
      transcriptionSegments: [
        { start: 0, end: 8, text: '[Instrumental]' },
        { start: 10, end: 14, text: 'First real lyric line' },
        { start: 15, end: 19, text: 'Second lyric line' },
      ],
    }
    const beatmap = {
      durationMs: 180000,
      notes: [
        { id: 'intro', lane: 0, startMs: 5000, type: 'tap' },
        { id: 'too-soon', lane: 1, startMs: 9000, type: 'tap' },
        { id: 'keep-first', lane: 2, startMs: 10000, type: 'tap' },
        { id: 'keep-mid', lane: 3, startMs: 62000, type: 'tap' },
        { id: 'after-cut', lane: 0, startMs: 70000, type: 'tap' },
      ],
    }

    const sliced = sliceBeatmapForLength(beatmap, 'short', { song })
    const expectedStart = 10000 - FIRST_LINE_LEAD_IN_MS
    expect(sliced.startMs).toBe(expectedStart)
    expect(sliced.fadeInEndMs).toBe(expectedStart + SHORT_RUN_FADE_IN_MS)
    expect(sliced.lengthLabel).toBe('1 Min')
    expect(sliced.notes.map((n) => n.id)).toEqual(['keep-first', 'keep-mid'])
    expect(sliced.fadeStartMs).toBe(expectedStart + SHORT_RUN_TARGET_MS)
    expect(sliced.effectiveDurationMs).toBe(expectedStart + SHORT_RUN_TARGET_MS + SHORT_RUN_FADE_MS)

    // 30s intro like Bad Apple
    const longIntroSong = {
      transcriptionSegments: [{ start: 30, end: 32.1, text: 'Opening vocal line' }],
    }
    const longIntroBeatmap = {
      durationMs: 220000,
      notes: [
        { id: 'intro-note', lane: 0, startMs: 15000, type: 'tap' },
        { id: 'vocal-note', lane: 1, startMs: 30000, type: 'tap' },
        { id: 'tail-note', lane: 2, startMs: 80000, type: 'tap' },
      ],
    }
    const longIntroSliced = sliceBeatmapForLength(longIntroBeatmap, 'short', { song: longIntroSong })
    expect(longIntroSliced.startMs).toBe(30000 - FIRST_LINE_LEAD_IN_MS)
    expect(longIntroSliced.notes.map((n) => n.id)).toEqual(['vocal-note', 'tail-note'])
  })

  it('keeps 1 Min start at 0 when the first lyric line is early', () => {
    const song = {
      transcriptionSegments: [{ start: 1.5, end: 4, text: 'Starts right away' }],
    }
    const beatmap = {
      durationMs: 180000,
      notes: [{ id: 'n1', lane: 0, startMs: 1500, type: 'tap' }],
    }

    const sliced = sliceBeatmapForLength(beatmap, 'short', { song })
    expect(sliced.startMs).toBe(0)
    expect(sliced.fadeInEndMs).toBeNull()
  })

  it('falls back to earliest note for 1 Min intro trimming when there are no lyrics', () => {
    const beatmap = {
      durationMs: 180000,
      notes: [
        { id: 'late-first', lane: 0, startMs: 12000, type: 'tap' },
        { id: 'mid', lane: 1, startMs: 40000, type: 'tap' },
      ],
    }

    const sliced = sliceBeatmapForLength(beatmap, 'short')
    expect(sliced.startMs).toBe(12000 - FIRST_LINE_LEAD_IN_MS)
    expect(sliced.notes.map((n) => n.id)).toEqual(['late-first', 'mid'])
  })

  it('auto-detects the peak chorus window for 30s mode using note density, repeated/title lyrics, and hero cues', () => {
    const song = {
      title: 'City Lights',
      transcriptionSegments: [
        { start: 9, end: 14, text: 'Quiet verse opening line' },
        { start: 15, end: 20, text: 'Soft piano carries on' },
        { start: 21, end: 27, text: 'Waiting for the spark' },
        { start: 40, end: 45, text: 'Under the city lights tonight' },
        { start: 46, end: 52, text: 'Dancing till the morning comes' },
        { start: 53, end: 59, text: 'Under the city lights tonight' },
        { start: 60, end: 66, text: 'Dancing till the morning comes' },
        { start: 110, end: 115, text: 'Under the city lights tonight' },
      ],
    }
    const kineticScript = {
      cues: [
        { startMs: 40000, endMs: 45000, mode: 'hero_3d', lineVfx: 'shockwave', words: [] },
        { startMs: 53000, endMs: 59000, mode: 'hero_3d', lineVfx: 'glass_shatter', words: [] },
      ],
    }
    const notes = []
    // Sparse opening verse
    for (let t = 9000; t < 35000; t += 4000) {
      notes.push({ id: `verse-${t}`, lane: 0, startMs: t, type: 'tap' })
    }
    // Dense chorus 40s-70s
    for (let t = 40000; t < 70000; t += 500) {
      notes.push({ id: `chorus-${t}`, lane: (t / 500) % 4, startMs: t, type: 'tap' })
    }
    const beatmap = { durationMs: 180000, notes }

    const sliced = sliceBeatmapForLength(beatmap, '30s', { song, kineticScript })
    expect(sliced.isShortRun).toBe(true)
    expect(sliced.lengthLabel).toBe('30s')
    expect(sliced.lengthMode).toBe('30s')
    expect(sliced.startMs).toBe(40000 - FIRST_LINE_LEAD_IN_MS)
    expect(sliced.fadeInEndMs).toBe(sliced.startMs + SHORT_RUN_FADE_IN_MS)
    expect(sliced.fadeStartMs).toBe(sliced.startMs + QUICK_RUN_TARGET_MS)
    expect(sliced.effectiveDurationMs).toBe(sliced.startMs + QUICK_RUN_TARGET_MS + SHORT_RUN_FADE_MS)
    const targetEndMs = sliced.startMs + QUICK_RUN_TARGET_MS
    expect(sliced.notes.every((n) => n.startMs >= sliced.startMs + NOTE_ENTRY_BUFFER_MS && n.startMs <= targetEndMs - 1200)).toBe(true)
  })

  it('picks the densest mid-song cluster for 30s mode on instrumental songs without lyrics', () => {
    const notes = []
    for (let t = 1000; t < 65000; t += 4000) {
      notes.push({ id: `sparse-${t}`, lane: 0, startMs: t, type: 'tap' })
    }
    for (let t = 70000; t < 100000; t += 400) {
      notes.push({ id: `peak-${t}`, lane: (t / 400) % 4, startMs: t, type: 'tap' })
    }
    const beatmap = { durationMs: 180000, notes }

    const sliced = sliceBeatmapForLength(beatmap, '30s')
    expect(sliced.isShortRun).toBe(true)
    expect(sliced.lengthLabel).toBe('30s')
    expect(sliced.startMs).toBeGreaterThanOrEqual(66000)
    expect(sliced.startMs).toBeLessThanOrEqual(74000)
    expect(sliced.notes.length).toBeGreaterThan(50)
  })
})
