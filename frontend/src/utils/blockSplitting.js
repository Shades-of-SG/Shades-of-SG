function roundTime(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Number(Math.max(0, num).toFixed(2))
}

function getBlockWords(block) {
  const text = String(block?.text ?? block?.lyrics ?? '').trim()
  const tokens = text ? text.split(/\s+/).filter(Boolean) : []
  if (tokens.length === 0) return { words: [], exact: false }

  const rawWords = Array.isArray(block?.words) ? block.words : null
  const hasExactWords =
    rawWords &&
    rawWords.length === tokens.length &&
    rawWords.every((entry) => Number.isFinite(Number(entry?.start)) && Number.isFinite(Number(entry?.end)))

  if (hasExactWords) {
    const words = tokens.map((token, idx) => {
      const start = roundTime(rawWords[idx].start)
      const end = Math.max(start, roundTime(rawWords[idx].end))
      return { word: token, start, end }
    })
    return { words, exact: true }
  }

  const blockStart = roundTime(block?.startTime ?? block?.start ?? 0)
  const blockEnd = Math.max(blockStart, roundTime(block?.endTime ?? block?.end ?? blockStart))
  const totalDuration = blockEnd - blockStart
  const weights = tokens.map((token) => Math.max(1, token.length))
  const totalWeight = weights.reduce((sum, w) => sum + w, 0)

  let cursorWeight = 0
  let prevEnd = blockStart

  const words = tokens.map((token, idx) => {
    const start = idx === 0 ? blockStart : prevEnd
    cursorWeight += weights[idx]
    const rawEnd = idx === tokens.length - 1
      ? blockEnd
      : roundTime(blockStart + (totalDuration * (cursorWeight / totalWeight)))
    const end = idx === tokens.length - 1
      ? Math.max(start, blockEnd)
      : Math.min(blockEnd, Math.max(start, rawEnd))
    prevEnd = end
    return { word: token, start, end }
  })

  return { words, exact: false }
}

function findDefaultSplitIndex(words) {
  if (!Array.isArray(words) || words.length < 2) return 0

  let bestGapIndex = -1
  let bestGap = -1

  for (let i = 0; i < words.length - 1; i += 1) {
    const gap = Number(words[i + 1].start) - Number(words[i].end)
    if (gap > bestGap) {
      bestGap = gap
      bestGapIndex = i
    }
  }

  if (bestGap >= 0.15 && bestGapIndex >= 0) {
    return bestGapIndex
  }

  return Math.max(0, Math.floor(words.length / 2) - 1)
}

function splitBlockAtWordIndex(block, splitAfterIndex) {
  const { words, exact } = getBlockWords(block)
  if (
    words.length < 2 ||
    !Number.isInteger(splitAfterIndex) ||
    splitAfterIndex < 0 ||
    splitAfterIndex >= words.length - 1
  ) {
    return null
  }

  const leftWords = words.slice(0, splitAfterIndex + 1)
  const rightWords = words.slice(splitAfterIndex + 1)

  const leftStart = roundTime(leftWords[0].start)
  const rightStart = roundTime(rightWords[0].start)
  const leftEnd = roundTime(
    Math.min(
      Math.max(leftStart, leftWords[leftWords.length - 1].end),
      Math.max(leftStart, rightStart),
    ),
  )
  const rightEnd = roundTime(Math.max(rightStart, rightWords[rightWords.length - 1].end))

  const leftText = leftWords.map((w) => w.word).join(' ').replace(/\s+([.,!?;:])/g, '$1').trim()
  const rightText = rightWords.map((w) => w.word).join(' ').replace(/\s+([.,!?;:])/g, '$1').trim()

  const baseId = String(block?.id || `block_${leftStart}_${rightEnd}`)
  const uniqueSuffix = Math.random().toString(36).slice(2, 7)
  const leftId = `${baseId}_partA_${leftStart}_${leftEnd}_${uniqueSuffix}`
  const rightId = `${baseId}_partB_${rightStart}_${rightEnd}_${uniqueSuffix}`

  const leftBlock = {
    id: leftId,
    _key: leftId,
    start: leftStart,
    end: leftEnd,
    startTime: leftStart,
    endTime: leftEnd,
    text: leftText,
    lyrics: leftText,
    ...(exact ? { words: leftWords } : {}),
  }

  const rightBlock = {
    id: rightId,
    _key: rightId,
    start: rightStart,
    end: rightEnd,
    startTime: rightStart,
    endTime: rightEnd,
    text: rightText,
    lyrics: rightText,
    ...(exact ? { words: rightWords } : {}),
  }

  return [leftBlock, rightBlock]
}

function mergeAdjacentBlocks(firstBlock, secondBlock) {
  const firstStart = roundTime(firstBlock?.startTime ?? firstBlock?.start ?? 0)
  const firstEnd = Math.max(firstStart, roundTime(firstBlock?.endTime ?? firstBlock?.end ?? firstStart))
  const secondStart = roundTime(secondBlock?.startTime ?? secondBlock?.start ?? firstEnd)
  const secondEnd = Math.max(secondStart, roundTime(secondBlock?.endTime ?? secondBlock?.end ?? secondStart))

  const start = Math.min(firstStart, secondStart)
  const end = Math.max(firstEnd, secondEnd)
  const text = [
    String(firstBlock?.text ?? firstBlock?.lyrics ?? '').trim(),
    String(secondBlock?.text ?? secondBlock?.lyrics ?? '').trim(),
  ].filter(Boolean).join(' ')

  const firstWords = getBlockWords(firstBlock)
  const secondWords = getBlockWords(secondBlock)
  const mergedWords = firstWords.exact && secondWords.exact
    ? [...firstWords.words, ...secondWords.words]
    : null

  const id = String(firstBlock?.id || `merged_${start}_${end}`)
  const key = String(firstBlock?._key || id)

  return {
    id,
    _key: key,
    start,
    end,
    startTime: start,
    endTime: end,
    text,
    lyrics: text,
    ...(mergedWords && mergedWords.length > 0 ? { words: mergedWords } : {}),
  }
}

function updateBlockTextPreservingWords(block, nextText) {
  const text = String(nextText ?? '')
  const nextTokens = text.trim() ? text.trim().split(/\s+/).filter(Boolean) : []
  const updated = {
    ...block,
    text,
    lyrics: text,
  }

  if (Array.isArray(block?.words) && nextTokens.length === block.words.length) {
    updated.words = block.words.map((entry, idx) => ({
      ...entry,
      word: nextTokens[idx],
    }))
  } else {
    delete updated.words
  }

  return updated
}

export {
  findDefaultSplitIndex,
  getBlockWords,
  mergeAdjacentBlocks,
  roundTime,
  splitBlockAtWordIndex,
  updateBlockTextPreservingWords,
}
