export const LENGTH_MODE_SESSION_KEY = 'rhythmLengthModeOverride'
export const OH_ACCOUNT_EMAIL = 'oh@gmail.com'
export const VALID_LENGTH_MODES = Object.freeze(['30s', 'short', 'full'])
export const SHORT_RUN_TARGET_MS = 58000
export const SHORT_RUN_MIN_SONG_MS = 65000
export const QUICK_RUN_TARGET_MS = 28000
export const QUICK_RUN_MIN_SONG_MS = 35000
export const SHORT_RUN_FADE_MS = 2000
export const SHORT_RUN_FADE_IN_MS = 450
export const FIRST_LINE_LEAD_IN_MS = 1800
export const PEAK_LEAD_IN_MS = 1800
export const NOTE_ENTRY_BUFFER_MS = 1400
const MIN_CLAMPED_HOLD_MS = 400
const MIN_CUT_START_MS = 1000
const PLACEHOLDER_LYRIC_RE = /^\s*\[[^\]]+\]\s*$/
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'from', 'i', 'im', "i'm",
  'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'so', 'that', 'the', 'this', 'to', 'we',
  'with', 'you', 'your',
])

export function isOhAccount(user) {
  return String(user?.email || '').trim().toLowerCase() === OH_ACCOUNT_EMAIL
}

export function getDefaultLengthMode({ user = null, isHoloboxPortrait = false } = {}) {
  return isOhAccount(user) || Boolean(isHoloboxPortrait) ? 'short' : 'full'
}

export function readLengthModeOverride(storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  if (!storage || typeof storage.getItem !== 'function') return null
  const value = storage.getItem(LENGTH_MODE_SESSION_KEY)
  return VALID_LENGTH_MODES.includes(value) ? value : null
}

export function writeLengthModeOverride(mode, storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  if (!storage) return
  if (VALID_LENGTH_MODES.includes(mode)) {
    storage.setItem?.(LENGTH_MODE_SESSION_KEY, mode)
  } else {
    storage.removeItem?.(LENGTH_MODE_SESSION_KEY)
  }
}

export function getLengthModeLabel(mode) {
  if (mode === '30s') return '30s'
  if (mode === 'short') return '1 Min'
  return null
}

function parseArray(raw) {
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

function normalizeLyricKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\[.*?\]/g, '')
    .replace(/[^\p{L}\p{N}\s]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function matchCueMetadata(startMs, cues) {
  if (!Array.isArray(cues) || cues.length === 0) return { mode: null, hasVfx: false }
  let best = null
  let bestDist = 600
  for (const cue of cues) {
    const cueStart = Number(cue?.startMs)
    if (!Number.isFinite(cueStart)) continue
    const dist = Math.abs(cueStart - startMs)
    if (dist <= bestDist) {
      bestDist = dist
      best = cue
    }
  }
  if (!best) return { mode: null, hasVfx: false }
  const hasWordVfx = Array.isArray(best.words) && best.words.some((word) => Boolean(word?.vfx))
  return {
    mode: typeof best.mode === 'string' ? best.mode : null,
    hasVfx: Boolean(best.lineVfx || hasWordVfx),
  }
}

export function extractVocalLines(song, kineticScript = null) {
  const cues = Array.isArray(kineticScript?.cues)
    ? kineticScript.cues
    : (Array.isArray(song?.rhythmKineticLyrics?.cues) ? song.rhythmKineticLyrics.cues : [])

  const segments = parseArray(song?.transcriptionSegments)
  const lines = []
  for (const seg of segments) {
    const text = String(seg?.text ?? seg?.lyrics ?? '').trim().replace(/\s+/g, ' ')
    if (!text || PLACEHOLDER_LYRIC_RE.test(text)) continue
    const rawStart = Number(seg?.start ?? seg?.startTime)
    const rawEnd = Number(seg?.end ?? seg?.endTime)
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawStart < 0 || rawEnd < rawStart) continue
    const startMs = Math.round(rawStart * 1000)
    const endMs = Math.max(startMs, Math.round(rawEnd * 1000))
    const cueMeta = matchCueMetadata(startMs, cues)
    lines.push({ startMs, endMs, text, mode: cueMeta.mode, hasVfx: cueMeta.hasVfx })
  }

  if (lines.length === 0 && cues.length > 0) {
    for (const cue of cues) {
      const wordsText = Array.isArray(cue?.words)
        ? cue.words.map((word) => String(word?.text ?? '').trim()).filter(Boolean).join(' ')
        : ''
      const text = (wordsText || String(cue?.text ?? '').trim()).replace(/\s+/g, ' ')
      if (!text || PLACEHOLDER_LYRIC_RE.test(text)) continue
      const startMs = Number(cue?.startMs)
      const endMs = Number(cue?.endMs)
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs < startMs) continue
      const hasWordVfx = Array.isArray(cue.words) && cue.words.some((word) => Boolean(word?.vfx))
      lines.push({
        startMs: Math.round(startMs),
        endMs: Math.max(Math.round(startMs), Math.round(endMs)),
        text,
        mode: typeof cue.mode === 'string' ? cue.mode : null,
        hasVfx: Boolean(cue.lineVfx || hasWordVfx),
      })
    }
  }

  return lines.sort((a, b) => (a.startMs - b.startMs) || (a.endMs - b.endMs))
}

export function findFirstLyricLineMs(song, kineticScript = null) {
  const lines = extractVocalLines(song, kineticScript)
  return lines.length > 0 ? lines[0].startMs : null
}

function resolveOneMinStartMs({ beatmap, song = null, kineticScript = null, maxStartMs }) {
  const safeMax = Math.max(0, Number(maxStartMs) || 0)
  let anchorMs = findFirstLyricLineMs(song, kineticScript)

  if (anchorMs === null) {
    const noteStarts = (beatmap?.notes || [])
      .map((note) => Number(note?.startMs))
      .filter((start) => Number.isFinite(start) && start >= 0)
    if (noteStarts.length === 0) return 0
    const earliestNoteMs = Math.min(...noteStarts)
    if (earliestNoteMs - FIRST_LINE_LEAD_IN_MS < MIN_CUT_START_MS) return 0
    anchorMs = earliestNoteMs
  }

  const rawStartMs = Math.max(0, anchorMs - FIRST_LINE_LEAD_IN_MS)
  if (rawStartMs < MIN_CUT_START_MS) return 0
  return Math.min(rawStartMs, safeMax)
}

export function findPeakWindowStartMs({
  beatmap,
  song = null,
  kineticScript = null,
  windowMs = QUICK_RUN_TARGET_MS,
  maxStartMs,
}) {
  const safeMax = Math.max(0, Number(maxStartMs) || 0)
  if (safeMax === 0) return 0

  const vocalLines = extractVocalLines(song, kineticScript)
  const notes = Array.isArray(beatmap?.notes) ? beatmap.notes : []

  const lineCounts = new Map()
  for (const line of vocalLines) {
    const key = normalizeLyricKey(line.text)
    if (key.length >= 6) lineCounts.set(key, (lineCounts.get(key) || 0) + 1)
  }

  const titleWords = normalizeLyricKey(song?.title || '')
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word))

  const lineIsHot = (line) => {
    const key = normalizeLyricKey(line.text)
    const isRepeated = key.length >= 6 && (lineCounts.get(key) || 0) >= 2
    const isTitleHit = titleWords.length > 0 && key.split(/\s+/).some((word) => titleWords.includes(word))
    const isHero = line.mode === 'hero_3d' || line.mode === 'hero_word'
    return isRepeated || isTitleHit || isHero
  }

  const candidates = []
  if (vocalLines.length > 0) {
    for (let i = 0; i < vocalLines.length; i += 1) {
      const line = vocalLines[i]
      const prevLine = i > 0 ? vocalLines[i - 1] : null
      const isPhraseBoundary = i === 0
        || (line.startMs - prevLine.endMs >= 600)
        || (lineIsHot(line) && !lineIsHot(prevLine))
      const rawStart = Math.max(0, line.startMs - PEAK_LEAD_IN_MS)
      const startMs = rawStart < MIN_CUT_START_MS ? 0 : Math.min(rawStart, safeMax)
      const existing = candidates.find((candidate) => Math.abs(candidate.startMs - startMs) <= 500)
      if (existing) {
        existing.isPhraseBoundary = existing.isPhraseBoundary || isPhraseBoundary
        if (startMs < existing.startMs) existing.startMs = startMs
      } else {
        candidates.push({ startMs, isPhraseBoundary })
      }
    }
  } else {
    for (let t = 0; t <= safeMax; t += 2000) {
      candidates.push({ startMs: t, isPhraseBoundary: false })
    }
    if (candidates[candidates.length - 1]?.startMs < safeMax) {
      candidates.push({ startMs: safeMax, isPhraseBoundary: false })
    }
  }

  const scored = []
  for (const candidate of candidates) {
    const { startMs, isPhraseBoundary } = candidate
    const playableStart = startMs > 0 ? startMs + NOTE_ENTRY_BUFFER_MS : 0
    const playableEnd = startMs + windowMs - 1200
    const earlyEnd = Math.min(playableEnd, playableStart + 8000)

    let noteCount = 0
    let earlyNoteCount = 0
    for (const note of notes) {
      const noteStart = Number(note?.startMs)
      if (!Number.isFinite(noteStart)) continue
      if (noteStart >= playableStart && noteStart <= playableEnd) {
        noteCount += 1
        if (noteStart <= earlyEnd) earlyNoteCount += 1
      }
    }
    if (noteCount === 0) continue

    let lyricPeakRaw = 0
    for (const line of vocalLines) {
      if (line.startMs < startMs + 600 || line.startMs > playableEnd) continue
      const key = normalizeLyricKey(line.text)
      lyricPeakRaw += 0.25
      if (key.length >= 6 && (lineCounts.get(key) || 0) >= 2) lyricPeakRaw += 1.0
      if (titleWords.length > 0 && key.split(/\s+/).some((word) => titleWords.includes(word))) {
        lyricPeakRaw += 1.2
      }
      if (line.mode === 'hero_3d') lyricPeakRaw += 1.4
      else if (line.mode === 'hero_word') lyricPeakRaw += 0.9
      if (line.hasVfx) lyricPeakRaw += 0.5
    }

    scored.push({ startMs, isPhraseBoundary, noteCount, earlyNoteCount, lyricPeakRaw })
  }

  if (scored.length === 0) return 0

  const maxNoteCount = Math.max(...scored.map((item) => item.noteCount))
  const maxLyricPeakRaw = Math.max(...scored.map((item) => item.lyricPeakRaw))

  const evaluated = scored.map((item) => {
    const densityRatio = item.noteCount / maxNoteCount
    const earlyRatio = Math.min(1, item.earlyNoteCount / Math.max(1, maxNoteCount * 0.25))
    const lyricRatio = maxLyricPeakRaw > 0 ? item.lyricPeakRaw / maxLyricPeakRaw : 0
    const phraseBonus = item.isPhraseBoundary ? 0.08 : 0
    const score = maxLyricPeakRaw > 0
      ? 0.50 * densityRatio + 0.35 * lyricRatio + 0.10 * earlyRatio + phraseBonus
      : 0.80 * densityRatio + 0.20 * earlyRatio
    return { startMs: item.startMs, score }
  }).sort((a, b) => a.startMs - b.startMs)

  let best = evaluated[0]
  for (let i = 1; i < evaluated.length; i += 1) {
    if (evaluated[i].score > best.score + 0.02) {
      best = evaluated[i]
    }
  }
  return best.startMs
}

function buildPassThrough(beatmap, durationMs) {
  return {
    ...beatmap,
    startMs: 0,
    effectiveDurationMs: durationMs,
    fadeStartMs: null,
    fadeInEndMs: null,
    isShortRun: false,
    lengthMode: 'full',
    lengthLabel: null,
  }
}

function sliceWindow(beatmap, startMs, targetPlayMs, durationMs) {
  const targetEndMs = Math.min(durationMs - SHORT_RUN_FADE_MS, startMs + targetPlayMs)
  const noteMinStartMs = startMs > 0 ? startMs + NOTE_ENTRY_BUFFER_MS : 0
  const noteMaxStartMs = targetEndMs - 1200
  const slicedNotes = []

  for (const note of beatmap.notes || []) {
    if (note.startMs < noteMinStartMs || note.startMs > noteMaxStartMs) continue
    if (note.type === 'hold' && note.endMs > targetEndMs) {
      const clampedDuration = targetEndMs - note.startMs
      if (clampedDuration >= MIN_CLAMPED_HOLD_MS) {
        slicedNotes.push({
          ...note,
          endMs: targetEndMs,
          durationMs: clampedDuration,
        })
      } else {
        const rest = { ...note }
        delete rest.endMs
        delete rest.durationMs
        slicedNotes.push({ ...rest, type: 'tap' })
      }
    } else {
      slicedNotes.push(note)
    }
  }

  return { slicedNotes, targetEndMs }
}

export function sliceBeatmapForLength(beatmap, lengthMode = 'full', { song = null, kineticScript = null } = {}) {
  if (!beatmap) return null
  const durationMs = Math.max(0, Number(beatmap.durationMs) || 0)

  const isQuick = lengthMode === '30s'
  const isOneMin = lengthMode === 'short'
  if ((!isQuick && !isOneMin) || durationMs <= (isQuick ? QUICK_RUN_MIN_SONG_MS : SHORT_RUN_MIN_SONG_MS)) {
    return buildPassThrough(beatmap, durationMs)
  }

  const targetPlayMs = isQuick ? QUICK_RUN_TARGET_MS : SHORT_RUN_TARGET_MS
  const maxStartMs = Math.max(0, durationMs - (targetPlayMs + SHORT_RUN_FADE_MS))
  let startMs = isQuick
    ? findPeakWindowStartMs({ beatmap, song, kineticScript, windowMs: targetPlayMs, maxStartMs })
    : resolveOneMinStartMs({ beatmap, song, kineticScript, maxStartMs })

  let { slicedNotes, targetEndMs } = sliceWindow(beatmap, startMs, targetPlayMs, durationMs)

  if (slicedNotes.length === 0 && startMs > 0) {
    startMs = 0
    ;({ slicedNotes, targetEndMs } = sliceWindow(beatmap, 0, targetPlayMs, durationMs))
  }

  if (slicedNotes.length === 0) {
    return buildPassThrough(beatmap, durationMs)
  }

  const lastEndMs = Math.max(...slicedNotes.map((note) => note.endMs || note.startMs))
  const fadeStartMs = Math.max(
    lastEndMs + 400,
    Math.min(targetEndMs, durationMs - SHORT_RUN_FADE_MS),
  )
  const effectiveDurationMs = Math.min(durationMs, fadeStartMs + SHORT_RUN_FADE_MS)
  const fadeInEndMs = startMs > 0 ? Math.min(fadeStartMs, startMs + SHORT_RUN_FADE_IN_MS) : null

  return {
    ...beatmap,
    notes: slicedNotes,
    startMs,
    effectiveDurationMs,
    fadeStartMs,
    fadeInEndMs,
    isShortRun: true,
    lengthMode,
    lengthLabel: getLengthModeLabel(lengthMode),
  }
}
