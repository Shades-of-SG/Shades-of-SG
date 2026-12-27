const PLACEHOLDER_RE = /^\s*\[[^\]]+\]\s*$/
const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/
const HAN_KANA_RE = /[\u4e00-\u9fff\u3040-\u30ff]/
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const HEAVY_VFX = new Set(['glass_shatter', 'invert_flash', 'shockwave'])
const HEAVY_VFX_COOLDOWN_MS = 1800
const INTER_WORD_GRACE_MS = 180

const DEFAULT_PALETTE = Object.freeze({
  primary: '#f8fafc',
  accent: '#ff2d55',
  secondary: '#38bdf8',
  particleColor: '#ff4d8d',
})

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'from', 'i', 'im', "i'm",
  'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'so', 'that', 'the', 'this', 'to', 'we',
  'with', 'you', 'your',
])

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

function isPlaceholder(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return true
  return PLACEHOLDER_RE.test(trimmed)
}

function fnv1a32(str, seed) {
  let h = seed >>> 0
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export function computeTranscriptHash(segments) {
  const items = parseArray(segments)
  const normalized = []

  for (const seg of items) {
    const text = String(seg?.text ?? seg?.lyrics ?? '').trim().replace(/\s+/g, ' ')
    if (isPlaceholder(text)) continue
    const rawStart = Number(seg?.start ?? seg?.startTime)
    const rawEnd = Number(seg?.end ?? seg?.endTime)
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawStart < 0 || rawEnd < rawStart) continue
    normalized.push({
      startMs: Math.round(rawStart * 1000),
      endMs: Math.round(rawEnd * 1000),
      text,
    })
  }

  if (normalized.length === 0) return ''

  normalized.sort((a, b) => (a.startMs - b.startMs) || (a.endMs - b.endMs))
  const canonical = normalized.map((line) => `${line.startMs}:${line.endMs}:${line.text}`).join('\n')
  return fnv1a32(canonical, 0x811c9dc5) + fnv1a32(canonical, 0x9e3779b9)
}

export function tokenizeLineText(text) {
  const cleaned = String(text || '').trim().replace(/\s+/g, ' ')
  if (!cleaned) return []
  if (/\s/.test(cleaned)) {
    const rawTokens = cleaned.split(/\s+/).filter(Boolean)
    const tokens = []
    for (const token of rawTokens) {
      if (HAN_KANA_RE.test(token)) {
        const chars = Array.from(token)
        if (chars.length > 4) {
          for (let i = 0; i < chars.length; i += 2) {
            tokens.push(chars.slice(i, i + 2).join(''))
          }
          continue
        }
      }
      tokens.push(token)
    }
    return tokens
  }
  if (CJK_RE.test(cleaned)) {
    const chars = Array.from(cleaned)
    if (chars.length <= 4) return chars
    const clusters = []
    for (let i = 0; i < chars.length; i += 2) {
      clusters.push(chars.slice(i, i + 2).join(''))
    }
    return clusters
  }
  return [cleaned]
}

function normalizeLyricKey(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\[.*?\]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function sanitizeColor(value, fallback = null) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : fallback
}

function buildWordsForLine(seg, startMs, endMs, text) {
  const safeEndMs = Math.max(startMs + 60, endMs)
  const rawWords = parseArray(seg?.words)
  if (rawWords.length > 0) {
    const mapped = []
    let cursorMs = startMs
    for (const item of rawWords) {
      const wordText = String(item?.word ?? item?.text ?? '').trim()
      const rawStart = Number(item?.start)
      const rawEnd = Number(item?.end)
      if (!wordText || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue
      const wStart = Math.max(cursorMs, Math.round(rawStart * 1000))
      const wEnd = Math.max(wStart + 60, Math.round(rawEnd * 1000))
      mapped.push({ text: wordText, startMs: wStart, endMs: wEnd })
      cursorMs = wStart
    }
    if (mapped.length > 0) return mapped
  }

  const tokens = tokenizeLineText(text)
  if (tokens.length === 0) return []
  if (tokens.length === 1) return [{ text: tokens[0], startMs, endMs: safeEndMs }]

  const weights = tokens.map((token) => Math.max(1, Array.from(token).length))
  const totalWeight = weights.reduce((sum, w) => sum + w, 0)
  const totalSpan = safeEndMs - startMs
  let usedWeight = 0
  let prevEnd = startMs

  return tokens.map((token, idx) => {
    const wStart = idx === 0 ? startMs : prevEnd
    usedWeight += weights[idx]
    const rawEnd = idx === tokens.length - 1
      ? safeEndMs
      : Math.round(startMs + totalSpan * (usedWeight / totalWeight))
    const wEnd = Math.max(wStart + 60, rawEnd)
    prevEnd = Math.min(safeEndMs, wEnd)
    return {
      text: token,
      startMs: wStart,
      endMs: idx === tokens.length - 1 ? Math.max(wStart + 60, safeEndMs) : Math.min(safeEndMs, wEnd),
    }
  })
}

function extractLinesFromSegments(rawSegments) {
  const items = parseArray(rawSegments)
  const lines = []

  for (const seg of items) {
    const text = String(seg?.text ?? seg?.lyrics ?? '').trim().replace(/\s+/g, ' ')
    if (isPlaceholder(text)) continue
    const rawStart = Number(seg?.start ?? seg?.startTime)
    const rawEnd = Number(seg?.end ?? seg?.endTime)
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawStart < 0 || rawEnd < rawStart) continue
    const startMs = Math.round(rawStart * 1000)
    const endMs = Math.max(startMs + 60, Math.round(rawEnd * 1000))
    const words = buildWordsForLine(seg, startMs, endMs, text)
    if (words.length === 0) continue
    lines.push({
      startMs,
      endMs: Math.max(endMs, words[words.length - 1].endMs),
      text,
      words,
    })
  }

  lines.sort((a, b) => (a.startMs - b.startMs) || (a.endMs - b.endMs))
  return lines.map((line, lineIndex) => ({ lineIndex, ...line }))
}

function pickClimaxWordIndex(words) {
  if (!Array.isArray(words) || words.length === 0) return -1
  let bestIdx = words.length - 1
  let bestScore = -1
  words.forEach((word, idx) => {
    const clean = normalizeLyricKey(word.text)
    if (!clean) return
    const isStop = STOP_WORDS.has(clean)
    const lenScore = Array.from(clean).length
    const posBonus = idx === words.length - 1 ? 2.5 : idx / words.length
    const score = (isStop ? 0 : lenScore) + posBonus
    if (score > bestScore) {
      bestScore = score
      bestIdx = idx
    }
  })
  return bestIdx
}

function computeLineNoteDensity(line, notes) {
  if (!Array.isArray(notes) || notes.length === 0) return 0
  const spanSecs = Math.max(0.5, (line.endMs - line.startMs) / 1000)
  const count = notes.filter((note) => {
    const start = Number(note?.startMs)
    return Number.isFinite(start) && start >= line.startMs - 200 && start <= line.endMs + 200
  }).length
  return count / spanSecs
}

function enforceHeavyCooldown(cues, durationSecs) {
  const maxHeavy = Math.max(4, Math.min(20, Math.round((Number(durationSecs) || 120) / 10)))
  const slots = []
  cues.forEach((cue, cueIndex) => {
    if (cue.lineVfx && HEAVY_VFX.has(cue.lineVfx)) {
      slots.push({ cueIndex, wordIndex: null, timeMs: cue.startMs })
    }
    cue.words.forEach((word, wordIndex) => {
      if (word.vfx && HEAVY_VFX.has(word.vfx)) {
        slots.push({ cueIndex, wordIndex, timeMs: word.startMs })
      }
    })
  })
  slots.sort((a, b) => a.timeMs - b.timeMs)

  let kept = 0
  let lastMs = -Infinity
  for (const slot of slots) {
    if (kept < maxHeavy && slot.timeMs - lastMs >= HEAVY_VFX_COOLDOWN_MS) {
      kept += 1
      lastMs = slot.timeMs
    } else if (slot.wordIndex === null) {
      cues[slot.cueIndex].lineVfx = null
    } else {
      cues[slot.cueIndex].words[slot.wordIndex].vfx = null
    }
  }
  return cues
}

export function extractVfxEvents(cues, palette = DEFAULT_PALETTE) {
  const events = []
  for (const cue of Array.isArray(cues) ? cues : []) {
    if (cue?.lineVfx) {
      events.push({
        type: cue.lineVfx,
        timeMs: Number(cue.startMs) || 0,
        color: palette.accent || DEFAULT_PALETTE.accent,
        cueIndex: cue.lineIndex ?? 0,
      })
    }
    for (const word of Array.isArray(cue?.words) ? cue.words : []) {
      if (word?.vfx) {
        events.push({
          type: word.vfx,
          timeMs: Number(word.startMs) || 0,
          color: sanitizeColor(word.color, palette.accent || DEFAULT_PALETTE.accent),
          cueIndex: cue.lineIndex ?? 0,
        })
      }
    }
  }
  events.sort((a, b) => a.timeMs - b.timeMs)
  return events
}

function buildClientFallbackScript(song, beatmap) {
  const lines = extractLinesFromSegments(song?.transcriptionSegments)
  if (lines.length === 0) {
    return {
      version: 1,
      vibe: 'auto',
      resolvedVibe: 'nightcore_glow',
      source: 'FALLBACK',
      palette: { ...DEFAULT_PALETTE },
      ambientParticles: 'embers',
      cues: [],
      vfxEvents: [],
    }
  }

  const notes = Array.isArray(beatmap?.notes) ? beatmap.notes : []
  const densities = lines.map((line) => computeLineNoteDensity(line, notes))
  const nonZeroDensities = densities.filter((d) => d > 0).sort((a, b) => a - b)
  const medianDensity = nonZeroDensities.length > 0
    ? nonZeroDensities[Math.floor(nonZeroDensities.length / 2)]
    : 0
  const hasDensitySpread = nonZeroDensities.length > 0 && densities.some((d) => d < medianDensity)
  const highDensityThreshold = hasDensitySpread
    ? Math.max(medianDensity * 0.9, 0.8)
    : (medianDensity > 0 ? Math.max(medianDensity * 1.15, 0.8) : Infinity)
  const lowDensityThreshold = medianDensity > 0 ? medianDensity * 0.5 : 0

  const lineCounts = new Map()
  for (const line of lines) {
    const key = normalizeLyricKey(line.text)
    if (key) lineCounts.set(key, (lineCounts.get(key) || 0) + 1)
  }

  const titleWords = new Set(
    normalizeLyricKey(song?.title || '')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
  )

  const cues = lines.map((line, idx) => {
    const key = normalizeLyricKey(line.text)
    const isRepeated = key && (lineCounts.get(key) || 0) >= 2
    const containsTitle = titleWords.size > 0 && key.split(/\s+/).some((w) => titleWords.has(w))
    const isHighEnergy = densities[idx] >= highDensityThreshold || isRepeated || containsTitle
    const isLowEnergy = !isHighEnergy && medianDensity > 0 && densities[idx] <= lowDensityThreshold

    let mode = 'phrase_build'
    let font = 'condensed'
    let lineVfx = null
    let climaxIdx = -1

    if (isHighEnergy) {
      mode = idx % 2 === 0 ? 'hero_3d' : 'hero_word'
      font = 'impact'
      climaxIdx = pickClimaxWordIndex(line.words)
      if (idx % 3 === 0) lineVfx = 'invert_flash'
      else if (mode === 'hero_3d') lineVfx = 'camera_punch'
    } else if (isLowEnergy) {
      mode = 'karaoke_soft'
      font = 'editorial'
    }

    const words = line.words.map((word, wIdx) => {
      const isClimax = wIdx === climaxIdx
      const vfx = isClimax ? (idx % 2 === 0 ? 'glass_shatter' : 'spark_burst') : null
      return {
        text: word.text,
        startMs: word.startMs,
        endMs: word.endMs,
        emphasis: isClimax ? 'climax' : 'normal',
        color: isClimax ? DEFAULT_PALETTE.accent : null,
        vfx,
      }
    })

    return {
      lineIndex: line.lineIndex,
      startMs: line.startMs,
      endMs: line.endMs,
      mode,
      font,
      lineVfx,
      words,
    }
  })

  enforceHeavyCooldown(cues, song?.durationSecs)
  return {
    version: 1,
    vibe: 'auto',
    resolvedVibe: 'hero_3d_edit',
    source: 'FALLBACK',
    palette: { ...DEFAULT_PALETTE },
    ambientParticles: 'embers',
    cues,
    vfxEvents: extractVfxEvents(cues, DEFAULT_PALETTE),
  }
}

export function resolveKineticLyricsScript(song, beatmap) {
  const stored = song?.rhythmKineticLyrics
  if (stored && typeof stored === 'object' && stored.version === 1 && Array.isArray(stored.cues)) {
    const currentHash = computeTranscriptHash(song?.transcriptionSegments)
    const hashMatches = !stored.transcriptHash || !currentHash || stored.transcriptHash === currentHash
    if (hashMatches) {
      const palette = {
        primary: sanitizeColor(stored.palette?.primary, DEFAULT_PALETTE.primary),
        accent: sanitizeColor(stored.palette?.accent, DEFAULT_PALETTE.accent),
        secondary: sanitizeColor(stored.palette?.secondary, DEFAULT_PALETTE.secondary),
        particleColor: sanitizeColor(stored.palette?.particleColor, DEFAULT_PALETTE.particleColor),
      }
      const cues = stored.cues
      return {
        version: 1,
        vibe: stored.vibe || 'auto',
        resolvedVibe: stored.resolvedVibe || 'nightcore_glow',
        source: stored.source === 'AI' ? 'AI' : 'FALLBACK',
        palette,
        ambientParticles: stored.ambientParticles || 'embers',
        cues,
        vfxEvents: extractVfxEvents(cues, palette),
      }
    }
  }

  return buildClientFallbackScript(song, beatmap)
}

export function findActiveCueState(cues, audioTimeMs) {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(audioTimeMs) || audioTimeMs < 0) {
    return { cueIndex: -1, wordIndex: -1, cue: null, visibleWords: [], activeWord: null }
  }

  let cueIndex = -1
  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i]
    const cueStart = Number(cue?.startMs) || 0
    const nextStart = i < cues.length - 1 ? (Number(cues[i + 1]?.startMs) || Infinity) : Infinity
    const holdEnd = Math.min(nextStart, (Number(cue?.endMs) || cueStart) + INTER_WORD_GRACE_MS)
    if (audioTimeMs >= cueStart && audioTimeMs <= holdEnd) {
      cueIndex = i
      break
    }
  }

  if (cueIndex < 0) {
    return { cueIndex: -1, wordIndex: -1, cue: null, visibleWords: [], activeWord: null }
  }

  const cue = cues[cueIndex]
  const words = Array.isArray(cue?.words) ? cue.words : []
  let wordIndex = -1
  for (let w = 0; w < words.length; w += 1) {
    if (audioTimeMs >= (Number(words[w]?.startMs) || 0)) {
      wordIndex = w
    } else {
      break
    }
  }

  if (wordIndex < 0 && words.length > 0) {
    wordIndex = 0
  }

  const visibleWords = wordIndex >= 0 ? words.slice(0, wordIndex + 1) : []
  const activeWord = wordIndex >= 0 ? words[wordIndex] : null

  return { cueIndex, wordIndex, cue, visibleWords, activeWord }
}
