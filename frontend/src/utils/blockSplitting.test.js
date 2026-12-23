import { describe, expect, it } from 'vitest'
import {
  findDefaultSplitIndex,
  getBlockWords,
  mergeAdjacentBlocks,
  splitBlockAtWordIndex,
  updateBlockTextPreservingWords,
} from './blockSplitting'

const sampleWords = [
  { word: "you're", start: 0, end: 0.5 },
  { word: 'feeling', start: 0.5, end: 1.4 },
  { word: 'kind', start: 1.4, end: 2.1 },
  { word: 'of', start: 2.1, end: 2.6 },
  { word: 'down', start: 2.6, end: 3.3 },
  { word: 'from', start: 3.54, end: 4.1 },
  { word: 'all', start: 4.1, end: 4.6 },
  { word: 'of', start: 4.6, end: 5.0 },
  { word: 'this', start: 5.0, end: 5.8 },
  { word: 'emotions', start: 5.8, end: 7.24 },
]

describe('blockSplitting utilities', () => {
  it('picks the largest silence gap >= 0.15s as the default split index', () => {
    expect(findDefaultSplitIndex(sampleWords)).toBe(4)

    const evenWords = sampleWords.map((w, idx) => ({
      ...w,
      start: idx * 0.5,
      end: idx * 0.5 + 0.45,
    }))
    expect(findDefaultSplitIndex(evenWords)).toBe(4)
  })

  it('splits a block using exact Whisper word timestamps and allows splitting again', () => {
    const block = {
      id: 'seg-0',
      startTime: 0,
      endTime: 7.24,
      text: "you're feeling kind of down from all of this emotions",
      words: sampleWords,
    }

    const [left, right] = splitBlockAtWordIndex(block, 4)
    expect(left).toMatchObject({
      startTime: 0,
      endTime: 3.3,
      text: "you're feeling kind of down",
      words: sampleWords.slice(0, 5),
    })
    expect(right).toMatchObject({
      startTime: 3.54,
      endTime: 7.24,
      text: 'from all of this emotions',
      words: sampleWords.slice(5),
    })
    expect(left.id).not.toBe(right.id)

    const [subLeft, subRight] = splitBlockAtWordIndex(right, 1)
    expect(subLeft).toMatchObject({
      startTime: 3.54,
      endTime: 4.6,
      text: 'from all',
      words: sampleWords.slice(5, 7),
    })
    expect(subRight).toMatchObject({
      startTime: 4.6,
      endTime: 7.24,
      text: 'of this emotions',
      words: sampleWords.slice(7),
    })
  })

  it('merges adjacent blocks and preserves concatenated exact word timestamps', () => {
    const first = {
      id: 'seg-0-a',
      startTime: 0,
      endTime: 3.3,
      text: "you're feeling kind of down",
      words: sampleWords.slice(0, 5),
    }
    const second = {
      id: 'seg-0-b',
      startTime: 3.54,
      endTime: 7.24,
      text: 'from all of this emotions',
      words: sampleWords.slice(5),
    }

    const merged = mergeAdjacentBlocks(first, second)
    expect(merged).toMatchObject({
      startTime: 0,
      endTime: 7.24,
      text: "you're feeling kind of down from all of this emotions",
      words: sampleWords,
    })
  })

  it('preserves exact word timestamps on same-word-count typo edits and drops them when word count changes', () => {
    const block = {
      id: 'seg-0',
      startTime: 3.54,
      endTime: 7.24,
      text: 'from all of this emotions',
      words: sampleWords.slice(5),
    }

    const typoFixed = updateBlockTextPreservingWords(block, 'from all of these emotions')
    expect(typoFixed.words).toHaveLength(5)
    expect(typoFixed.words[3]).toEqual({ word: 'these', start: 5.0, end: 5.8 })

    const countChanged = updateBlockTextPreservingWords(block, 'all these emotions')
    expect(countChanged.words).toBeUndefined()
  })

  it('falls back to proportional estimated timings when exact word timestamps are absent', () => {
    const legacyBlock = {
      id: 'legacy-1',
      startTime: 0,
      endTime: 10,
      text: 'hello world again today',
    }

    const info = getBlockWords(legacyBlock)
    expect(info.exact).toBe(false)
    expect(info.words).toHaveLength(4)

    const [left, right] = splitBlockAtWordIndex(legacyBlock, 1)
    expect(left.words).toBeUndefined()
    expect(right.words).toBeUndefined()
    expect(left.startTime).toBe(0)
    expect(right.endTime).toBe(10)
    expect(left.endTime).toBe(right.startTime)
    expect(left.text).toBe('hello world')
    expect(right.text).toBe('again today')
  })
})
