import { describe, expect, it } from 'vitest'
import {
  getActiveCaptionText,
  normalizeCaptionSegments,
  resolveSceneCaption,
} from './captions'

describe('captions utility', () => {
  it('normalizes mixed start/startTime shapes, JSON strings, and drops placeholders', () => {
    const raw = JSON.stringify([
      { startTime: 5.0, endTime: 9.0, lyrics: 'Second line' },
      { start: 0.5, end: 4.5, text: 'First line' },
      { start: 9.0, end: 12.0, text: '[Instrumental Breakdown]' },
    ])

    const normalized = normalizeCaptionSegments(raw)
    expect(normalized).toHaveLength(2)
    expect(normalized[0]).toMatchObject({ start: 0.5, end: 4.5, text: 'First line' })
    expect(normalized[1]).toMatchObject({ start: 5.0, end: 9.0, text: 'Second line' })
  })

  it('prefers the newly starting cue at an exact boundary and prevents stale hold across breaks', () => {
    const segments = [
      { start: 2.0, end: 5.0, text: 'Line one' },
      { start: 5.0, end: 8.0, text: 'Line two' },
      { start: 8.3, end: 11.0, text: 'Line three' },
      { start: 18.0, end: 21.0, text: 'After solo' },
    ]

    expect(getActiveCaptionText(segments, 1.0)).toBe('')
    expect(getActiveCaptionText(segments, 5.0)).toBe('Line two')
    expect(getActiveCaptionText(segments, 8.15)).toBe('Line two')
    expect(getActiveCaptionText(segments, 12.0)).toBe('')
    expect(getActiveCaptionText(segments, 18.5)).toBe('After solo')
  })

  it('resolveSceneCaption does not flash multi-line paragraphs or placeholders during gaps', () => {
    const multiLineFrame = {
      startTime: 0,
      endTime: 10,
      lyrics: 'Line A\nLine B',
      blocks: [],
    }
    const transcriptionSegments = [
      { start: 1.0, end: 4.0, text: 'Line A' },
      { start: 6.0, end: 9.0, text: 'Line B' },
    ]

    expect(resolveSceneCaption(multiLineFrame, transcriptionSegments, 2.5)).toBe('Line A')
    expect(resolveSceneCaption(multiLineFrame, transcriptionSegments, 5.0)).toBe('')
    expect(resolveSceneCaption({ startTime: 0, endTime: 5, lyrics: '[Instrumental Breakdown]', blocks: [] }, [], 2.0)).toBe('')
  })
})
