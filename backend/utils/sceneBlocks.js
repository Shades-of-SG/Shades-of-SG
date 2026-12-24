/**
 * Shared helpers for normalizing atomic SceneSegment blocks, preserving
 * per-segment timestamps during chorus propagation, and building SRT cues.
 */

function parseJsonArray(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return []
    try {
      const parsed = JSON.parse(trimmed)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

function isPlaceholderLyric(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return true
  return /^\s*\[[^\]]+\]\s*$/.test(trimmed)
}

function isInstrumentalPlaceholderText(text) {
  if (isPlaceholderLyric(text)) return true
  return /^instrumental\s*\/\s*ai\s+transcribed$/i.test(String(text || '').trim())
}

function roundTime(value, fallback = 0) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Number(Math.max(0, num).toFixed(2))
}

function normalizeBlockWords(rawWords, fallbackStart = 0, fallbackEnd = fallbackStart) {
  const parsed = parseJsonArray(rawWords)
  if (parsed.length === 0) return []

  const safeFallbackStart = roundTime(fallbackStart, 0)
  const safeFallbackEnd = Math.max(safeFallbackStart, roundTime(fallbackEnd, safeFallbackStart))

  return parsed
    .map((entry) => {
      const word = String(entry?.word ?? entry?.text ?? '').trim()
      if (!word) return null
      const start = roundTime(entry?.start ?? entry?.startTime, safeFallbackStart)
      const rawEnd = roundTime(entry?.end ?? entry?.endTime, Math.max(start, safeFallbackEnd))
      const end = Math.max(start, rawEnd)
      return { word, start, end }
    })
    .filter(Boolean)
}

function normalizeBlock(raw, fallbackIndex = 0, fallbackStart = 0, fallbackEnd = fallbackStart) {
  const safeFallbackStart = roundTime(fallbackStart, 0)
  const safeFallbackEnd = Math.max(safeFallbackStart, roundTime(fallbackEnd, safeFallbackStart))

  const start = roundTime(raw?.startTime ?? raw?.start, safeFallbackStart)
  const rawEnd = roundTime(raw?.endTime ?? raw?.end, Math.max(start, safeFallbackEnd))
  const end = Math.max(start, rawEnd)
  const text = String(raw?.text ?? raw?.lyrics ?? '').trim()
  const id = String(raw?.id || `block_${fallbackIndex}_${start}_${end}`)
  const words = normalizeBlockWords(raw?.words, start, end)

  return {
    id,
    startTime: start,
    endTime: end,
    text,
    ...(words.length > 0 ? { words } : {}),
  }
}

function normalizeBlocks(rawBlocks, sceneStart = 0, sceneEnd = sceneStart) {
  const parsed = parseJsonArray(rawBlocks)
  if (parsed.length === 0) return []

  const safeSceneStart = roundTime(sceneStart, 0)
  const safeSceneEnd = Math.max(safeSceneStart, roundTime(sceneEnd, safeSceneStart))

  return parsed
    .map((raw, idx) => normalizeBlock(raw, idx, safeSceneStart, safeSceneEnd))
    .sort((a, b) => (a.startTime - b.startTime) || (a.endTime - b.endTime))
}

function deriveBlocksFromLyrics(lyrics, sceneStart = 0, sceneEnd = sceneStart, idPrefix = 'block') {
  const rawLines = String(lyrics || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => !isPlaceholderLyric(line))

  if (rawLines.length === 0) return []

  const safeStart = roundTime(sceneStart, 0)
  const safeEnd = Math.max(safeStart, roundTime(sceneEnd, safeStart))
  const totalDuration = Math.max(0.1, safeEnd - safeStart)
  const lineDuration = totalDuration / rawLines.length
  const finalEnd = roundTime(Math.max(safeStart + 0.1, safeEnd), safeStart + 0.1)

  return rawLines.map((line, idx) => {
    const start = roundTime(safeStart + idx * lineDuration, safeStart)
    const end = idx === rawLines.length - 1
      ? Math.max(start, finalEnd)
      : Math.max(start, roundTime(safeStart + (idx + 1) * lineDuration, start))

    return {
      id: `${idPrefix}_${idx}_${start}`,
      startTime: start,
      endTime: end,
      text: line,
    }
  })
}

function propagateChorusBlocks(siblingSegment, sourceBlocks, updatedLyrics) {
  const siblingStart = roundTime(siblingSegment?.startTime, 0)
  const siblingEnd = Math.max(siblingStart, roundTime(siblingSegment?.endTime, siblingStart))
  const existingSiblingBlocks = normalizeBlocks(siblingSegment?.blocks, siblingStart, siblingEnd)

  const normalizedSourceBlocks = normalizeBlocks(sourceBlocks, 0, 0)
  const sourceTexts = normalizedSourceBlocks.length > 0
    ? normalizedSourceBlocks.map((b) => b.text).filter((t) => !isPlaceholderLyric(t))
    : String(updatedLyrics || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => !isPlaceholderLyric(line))

  if (sourceTexts.length === 0) {
    return []
  }

  if (existingSiblingBlocks.length > 0 && existingSiblingBlocks.length === sourceTexts.length) {
    return existingSiblingBlocks.map((block, idx) => ({
      ...block,
      text: sourceTexts[idx],
    }))
  }

  const prefix = siblingSegment?.id ? `seg_${siblingSegment.id}` : 'seg'
  return deriveBlocksFromLyrics(sourceTexts.join('\n'), siblingStart, siblingEnd, prefix)
}

function formatSrtTime(seconds) {
  const safeSeconds = Math.max(0, Number(seconds) || 0)
  const totalMs = Math.round(safeSeconds * 1000)

  const hours = Math.floor(totalMs / 3600000)
  const minutes = Math.floor((totalMs % 3600000) / 60000)
  const secs = Math.floor((totalMs % 60000) / 1000)
  const ms = totalMs % 1000

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

function buildSrtFromSegments(sceneSegments, songTranscriptionSegments = [], songDurationSecs = null) {
  const segments = Array.isArray(sceneSegments)
    ? [...sceneSegments].sort((a, b) => (Number(a.startTime) - Number(b.startTime)) || String(a.id || '').localeCompare(String(b.id || '')))
    : []

  const parsedSongTranscriptions = parseJsonArray(songTranscriptionSegments)
    .map((raw, idx) => normalizeBlock(raw, idx, 0, 0))
    .filter((seg) => !isPlaceholderLyric(seg.text))

  const cues = []
  const emittedTranscriptKeys = new Set()

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const segStart = roundTime(seg.startTime, 0)
    const segEnd = roundTime(seg.endTime, segStart)

    const blockCues = normalizeBlocks(seg.blocks, segStart, segEnd)
      .filter((b) => !isPlaceholderLyric(b.text))

    if (blockCues.length > 0) {
      for (const block of blockCues) {
        cues.push({
          startTime: block.startTime,
          endTime: Math.max(block.startTime + 0.1, block.endTime),
          text: block.text,
        })
      }
      continue
    }

    const effectiveEnd = segEnd > segStart
      ? segEnd
      : (segments[i + 1] && Number(segments[i + 1].startTime) > segStart
        ? roundTime(segments[i + 1].startTime, segStart)
        : (Number.isFinite(Number(songDurationSecs)) && Number(songDurationSecs) > segStart
          ? roundTime(songDurationSecs, segStart)
          : roundTime(segStart + 5, segStart + 5)))

    const overlappingTranscriptions = parsedSongTranscriptions.filter((t) => {
      const key = `${t.startTime}:${t.endTime}:${t.text}`
      if (emittedTranscriptKeys.has(key)) return false
      return t.startTime < effectiveEnd && t.endTime > segStart
    })

    if (overlappingTranscriptions.length > 0) {
      for (const t of overlappingTranscriptions) {
        const key = `${t.startTime}:${t.endTime}:${t.text}`
        emittedTranscriptKeys.add(key)
        cues.push({
          startTime: t.startTime,
          endTime: Math.max(t.startTime + 0.1, t.endTime),
          text: t.text,
        })
      }
      continue
    }

    const rawLyrics = String(seg.lyrics || '').trim()
    if (!isPlaceholderLyric(rawLyrics)) {
      cues.push({
        startTime: segStart,
        endTime: Math.max(segStart + 0.1, effectiveEnd),
        text: rawLyrics,
      })
    }
  }

  if (cues.length === 0) return ''

  cues.sort((a, b) => (a.startTime - b.startTime) || (a.endTime - b.endTime))

  const nonOverlapping = []
  for (const cue of cues) {
    const startTime = roundTime(cue.startTime, 0)
    const endTime = Math.max(roundTime(startTime + 0.1, startTime + 0.1), roundTime(cue.endTime, startTime + 0.1))

    if (nonOverlapping.length > 0) {
      const prev = nonOverlapping[nonOverlapping.length - 1]
      if (prev.endTime > startTime) {
        if (startTime - prev.startTime >= 0.1) {
          prev.endTime = startTime
        } else {
          const adjustedStart = prev.endTime
          nonOverlapping.push({
            startTime: adjustedStart,
            endTime: Math.max(roundTime(adjustedStart + 0.1, adjustedStart + 0.1), endTime),
            text: cue.text,
          })
          continue
        }
      }
    }

    nonOverlapping.push({
      startTime,
      endTime,
      text: cue.text,
    })
  }

  return nonOverlapping
    .map((cue, idx) => `${idx + 1}\n${formatSrtTime(cue.startTime)} --> ${formatSrtTime(cue.endTime)}\n${cue.text}`)
    .join('\n\n')
    .trim()
}

module.exports = {
  buildSrtFromSegments,
  deriveBlocksFromLyrics,
  formatSrtTime,
  isInstrumentalPlaceholderText,
  isPlaceholderLyric,
  normalizeBlock,
  normalizeBlocks,
  normalizeBlockWords,
  parseJsonArray,
  propagateChorusBlocks,
}
