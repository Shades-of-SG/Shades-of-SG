import { describe, expect, it } from 'vitest'
import {
  getDefaultLengthMode,
  isOhAccount,
  SHORT_RUN_FADE_MS,
  SHORT_RUN_TARGET_MS,
  sliceBeatmapForLength,
} from './rhythmLength'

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

  it('passes through short songs (<= 65s) and full-length mode untouched', () => {
    const shortSong = {
      durationMs: 65000,
      notes: [{ id: 'n1', lane: 0, startMs: 1000, type: 'tap' }],
    }
    expect(sliceBeatmapForLength(shortSong, 'short')).toMatchObject({
      effectiveDurationMs: 65000,
      fadeStartMs: null,
      isShortRun: false,
      notes: shortSong.notes,
    })

    const longSong = {
      durationMs: 180000,
      notes: [{ id: 'n1', lane: 0, startMs: 1000, type: 'tap' }, { id: 'n2', lane: 1, startMs: 120000, type: 'tap' }],
    }
    expect(sliceBeatmapForLength(longSong, 'full')).toMatchObject({
      effectiveDurationMs: 180000,
      fadeStartMs: null,
      isShortRun: false,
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
    expect(sliced.notes.map((n) => n.id)).toEqual(['early', 'clamp-hold'])
    expect(sliced.notes[1]).toMatchObject({ type: 'hold', endMs: SHORT_RUN_TARGET_MS, durationMs: 2000 })
    expect(sliced.fadeStartMs).toBeGreaterThanOrEqual(SHORT_RUN_TARGET_MS)
    expect(sliced.effectiveDurationMs).toBe(sliced.fadeStartMs + SHORT_RUN_FADE_MS)
  })
})
