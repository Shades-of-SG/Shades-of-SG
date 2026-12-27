const HAN_KANA_RE = /[\u3040-\u30ff\u4e00-\u9fff]/
const CJK_NO_SPACE_CHAR_RE = /[\u3000-\u303f\u3040-\u30ff\u4e00-\u9fff\uff00-\uffef]/

function roundTime(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Number(Math.max(0, num).toFixed(2))
}

function joinBlockTokens(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) return ''
  let result = ''
  for (const raw of tokens) {
    const token = String(raw ?? '').trim()
    if (!token) continue
    if (!result) {
      result = token
      continue
    }
    const prevChar = result[result.length - 1]
    const nextChar = token[0]
    if (CJK_NO_SPACE_CHAR_RE.test(prevChar) && CJK_NO_SPACE_CHAR_RE.test(nextChar)) {
      result += token
    } else {
      result += ` ${token}`
    }
  }
  return result.replace(/\s+([.,!?;:])/g, '$1').trim()
}

function tokenizeBlockText(text) {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return []
  if (!/\s/.test(trimmed) && HAN_KANA_RE.test(trimmed)) {
    return Array.from(trimmed)
  }
  return trimmed.split(/\s+/).filter(Boolean)
}

function getBlockWords(block) {
  const text = String(block?.text ?? block?.lyrics ?? '').trim()
  if (!text) return { words: [], exact: false }

  const tokens = tokenizeBlockText(text)
  const rawWords = Array.isArray(block?.words) ? block.words : null
  const validRawWords =
    rawWords &&
    rawWords.length > 0 &&
    rawWords.every((entry) => (
      String(entry?.word ?? entry?.text ?? '').trim() &&
      Number.isFinite(Number(entry?.start)) &&
      Number.isFinite(Number(entry?.end))
    ))
      ? rawWords.map((entry) => {
          const start = roundTime(entry.start)
          const end = Math.max(start, roundTime(entry.end))
          return { word: String(entry.word ?? entry.text ?? '').trim(), start, end }
        })
      : null

  if (validRawWords) {
    const joinedRaw = joinBlockTokens(validRawWords.map((w) => w.word))
    const joinedMatches = joinedRaw.replace(/\s+/g, ' ').trim() === text.replace(/\s+/g, ' ').trim()
    if (joinedMatches || validRawWords.length === tokens.length) {
      const words = joinedMatches
        ? validRawWords
        : tokens.map((token, idx) => ({
            word: token,
            start: validRawWords[idx].start,
            end: validRawWords[idx].end,
          }))
      return { words, exact: true }
    }
  }

  const blockStart = roundTime(block?.startTime ?? block?.start ?? 0)
  const blockEnd = Math.max(blockStart, roundTime(block?.endTime ?? block?.end ?? blockStart))
  const totalDuration = blockEnd - blockStart
  const weights = tokens.map((token) => Math.max(1, Array.from(token).length))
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

  const leftText = joinBlockTokens(leftWords.map((w) => w.word))
  const rightText = joinBlockTokens(rightWords.map((w) => w.word))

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
  const text = joinBlockTokens([
    firstBlock?.text ?? firstBlock?.lyrics ?? '',
    secondBlock?.text ?? secondBlock?.lyrics ?? '',
  ])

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
  const trimmed = text.trim()
  const nextTokens = tokenizeBlockText(trimmed)
  const updated = {
    ...block,
    text,
    lyrics: text,
  }

  if (Array.isArray(block?.words) && block.words.length > 0) {
    if (nextTokens.length === block.words.length) {
      updated.words = block.words.map((entry, idx) => ({
        ...entry,
        word: nextTokens[idx],
      }))
    } else if (trimmed && !/\s/.test(trimmed) && HAN_KANA_RE.test(trimmed)) {
      const chars = Array.from(trimmed)
      if (chars.length === block.words.length) {
        updated.words = block.words.map((entry, idx) => ({
          ...entry,
          word: chars[idx],
        }))
      } else {
        delete updated.words
      }
    } else {
      delete updated.words
    }
  } else {
    delete updated.words
  }

  return updated
}

export {
  findDefaultSplitIndex,
  getBlockWords,
  joinBlockTokens,
  mergeAdjacentBlocks,
  roundTime,
  splitBlockAtWordIndex,
  tokenizeBlockText,
  updateBlockTextPreservingWords,
}
