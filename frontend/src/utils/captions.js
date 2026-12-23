/**
 * Shared caption normalization and time-synced resolution utilities used by
 * VideoEditor and CustomVideoPlayer.
 */

export function parseCaptionArray(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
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

export function isPlaceholderCaption(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return true
  return /^\s*\[[^\]]+\]\s*$/.test(trimmed)
}

export function normalizeCaptionSegments(raw) {
  const items = parseCaptionArray(raw)
  if (items.length === 0) return []

  const normalized = []
  for (let i = 0; i < items.length; i++) {
    const seg = items[i]
    const start = Number(seg?.start ?? seg?.startTime)
    const end = Number(seg?.end ?? seg?.endTime)
    const text = String(seg?.text ?? seg?.lyrics ?? '').trim()

    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    if (start < 0 || end < start) continue
    if (isPlaceholderCaption(text)) continue

    normalized.push({
      id: seg?.id ?? `caption_${i}_${start}_${end}`,
      start,
      end,
      text,
    })
  }

  normalized.sort((a, b) => (a.start - b.start) || (a.end - b.end))
  return normalized
}

export function getActiveCaptionText(rawSegments, currentTime, { microGapTolerance = 0.25 } = {}) {
  if (!Number.isFinite(currentTime) || currentTime < 0) return ''
  const segments = normalizeCaptionSegments(rawSegments)
  if (segments.length === 0) return ''

  let exactMatch = null
  for (const seg of segments) {
    if (currentTime >= seg.start && currentTime <= seg.end) {
      exactMatch = seg
    }
  }
  if (exactMatch) {
    return exactMatch.text
  }

  for (let i = 0; i < segments.length - 1; i++) {
    const prev = segments[i]
    const next = segments[i + 1]
    const gap = next.start - prev.end
    if (
      currentTime > prev.end &&
      currentTime < next.start &&
      gap > 0 &&
      gap <= 0.5 &&
      currentTime - prev.end <= microGapTolerance
    ) {
      return prev.text
    }
  }

  return ''
}

export function resolveSceneCaption(currentFrame, transcriptionSegments, currentTime) {
  if (!Number.isFinite(currentTime) || currentTime < 0) return ''

  const frameBlocks = normalizeCaptionSegments(currentFrame?.blocks)
  if (frameBlocks.length > 0) {
    return getActiveCaptionText(frameBlocks, currentTime)
  }

  const normalizedTranscriptions = normalizeCaptionSegments(transcriptionSegments)
  if (normalizedTranscriptions.length > 0) {
    return getActiveCaptionText(normalizedTranscriptions, currentTime)
  }

  const frameStart = Number(currentFrame?.startTime ?? 0)
  const frameEnd = Number(currentFrame?.endTime ?? Infinity)
  const rawLyrics = String(currentFrame?.lyrics || '').trim()

  if (
    currentFrame &&
    currentTime >= frameStart &&
    currentTime <= frameEnd &&
    !isPlaceholderCaption(rawLyrics) &&
    !rawLyrics.includes('\n')
  ) {
    return rawLyrics
  }

  return ''
}
