import { describe, expect, it } from 'vitest'
import {
  getActiveSceneFrameIndex,
  getUniqueSceneFrameUrls,
  normalizeSceneFrames,
  resolveSceneFrameAspectRatio,
} from './sceneFrames'

describe('sceneFrames utilities', () => {
  it('filters invalid URLs and sorts frames chronologically', () => {
    const normalized = normalizeSceneFrames([
      { id: 'b', sceneSegmentId: 'seg-2', startTime: 8, endTime: 14, imageUrl: ' https://img.example/2.jpg ' },
      { id: 'empty', startTime: 2, endTime: 5, imageUrl: '   ' },
      { id: 'a', sceneSegmentId: 'seg-1', startTime: 0, endTime: 8, imageUrl: 'https://img.example/1.jpg' },
    ])

    expect(normalized).toEqual([
      { id: 'a', sceneSegmentId: 'seg-1', startTime: 0, endTime: 8, imageUrl: 'https://img.example/1.jpg' },
      { id: 'b', sceneSegmentId: 'seg-2', startTime: 8, endTime: 14, imageUrl: 'https://img.example/2.jpg' },
    ])
  })

  it('selects the active frame across boundaries and before the first timestamp', () => {
    const frames = [
      { id: 'f1', startTime: 2, endTime: 6, imageUrl: 'https://img.example/1.jpg' },
      { id: 'f2', startTime: 6, endTime: 12, imageUrl: 'https://img.example/2.jpg' },
      { id: 'f3', startTime: 12, endTime: 20, imageUrl: 'https://img.example/3.jpg' },
    ]

    expect(getActiveSceneFrameIndex([], 5)).toBe(-1)
    expect(getActiveSceneFrameIndex(frames, 0)).toBe(0)
    expect(getActiveSceneFrameIndex(frames, 5.99)).toBe(0)
    expect(getActiveSceneFrameIndex(frames, 6)).toBe(1)
    expect(getActiveSceneFrameIndex(frames, 12.5)).toBe(2)
    expect(getActiveSceneFrameIndex(frames, 30)).toBe(2)
  })

  it('deduplicates repeated chorus URLs in playback order', () => {
    const urls = getUniqueSceneFrameUrls([
      { imageUrl: 'https://img.example/verse.jpg' },
      { imageUrl: 'https://img.example/chorus.jpg' },
      { imageUrl: 'https://img.example/verse2.jpg' },
      { imageUrl: 'https://img.example/chorus.jpg' },
    ])

    expect(urls).toEqual([
      'https://img.example/verse.jpg',
      'https://img.example/chorus.jpg',
      'https://img.example/verse2.jpg',
    ])
  })

  it('resolves aspect ratio from explicit config or natural dimensions', () => {
    expect(resolveSceneFrameAspectRatio('1:1', 1792, 1024)).toBe('1:1')
    expect(resolveSceneFrameAspectRatio('9:16', 1792, 1024)).toBe('9:16')
    expect(resolveSceneFrameAspectRatio(null, 1024, 1024)).toBe('1:1')
    expect(resolveSceneFrameAspectRatio(null, 1024, 1792)).toBe('9:16')
    expect(resolveSceneFrameAspectRatio(null, 1792, 1024)).toBe('16:9')
    expect(resolveSceneFrameAspectRatio('', 0, 0)).toBe('16:9')
  })
})
