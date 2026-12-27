const { requestOpenAiJson } = require('./openaiJsonService')
const { generateFallbackSegmentsFromLyrics } = require('./transcriptionService')

const KINETIC_VIBES = Object.freeze(['auto', 'minimal_tiktok', 'hero_3d_edit', 'nightcore_glow'])
const RESOLVED_VIBES = Object.freeze(['minimal_tiktok', 'hero_3d_edit', 'nightcore_glow'])
const KINETIC_MODES = Object.freeze(['phrase_build', 'hero_word', 'hero_3d', 'glitch_cut', 'karaoke_soft'])
const KINETIC_FONTS = Object.freeze(['condensed', 'impact', 'editorial'])
const KINETIC_EMPHASES = Object.freeze(['normal', 'accent', 'climax'])
const KINETIC_VFX = Object.freeze(['glass_shatter', 'invert_flash', 'camera_punch', 'spark_burst', 'shockwave'])
const HEAVY_VFX = new Set(['glass_shatter', 'invert_flash', 'shockwave'])
const AMBIENT_PARTICLES = Object.freeze(['none', 'embers', 'stars', 'rain_streaks', 'petals'])

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const PLACEHOLDER_RE = /^\s*\[[^\]]+\]\s*$/
const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/
const HAN_KANA_RE = /[\u4e00-\u9fff\u3040-\u30ff]/
const HEAVY_VFX_COOLDOWN_MS = 1800

const VIBE_PALETTES = Object.freeze({
  minimal_tiktok: Object.freeze({
    primary: '#ffffff',
    accent: '#ff2d55',
    secondary: '#cbd5e1',
    particleColor: '#e2e8f0',
  }),
  hero_3d_edit: Object.freeze({
    primary: '#f8fafc',
    accent: '#ff2d55',
    secondary: '#fb7185',
    particleColor: '#ff4d8d',
  }),
  nightcore_glow: Object.freeze({
    primary: '#ffffff',
    accent: '#38bdf8',
    secondary: '#c084fc',
    particleColor: '#f472b6',
  }),
})

const VIBE_DEFAULT_PARTICLES = Object.freeze({
  minimal_tiktok: 'stars',
  hero_3d_edit: 'embers',
  nightcore_glow: 'embers',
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

function computeTranscriptHash(segments) {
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

function normalizeVibe(value) {
  if (value === null || value === undefined || String(value).trim() === '') return 'auto'
  const normalized = String(value).trim().toLowerCase()
  return KINETIC_VIBES.includes(normalized) ? normalized : null
}

function normalizeEnum(value, allowed, fallback) {
  if (typeof value !== 'string') return fallback
  const lower = value.trim().toLowerCase()
  return allowed.includes(lower) ? lower : fallback
}

function normalizeVfx(value) {
  if (value === null || value === undefined || value === '' || value === 'none') return null
  if (typeof value !== 'string') return null
  const lower = value.trim().toLowerCase()
  return KINETIC_VFX.includes(lower) ? lower : null
}

function normalizeHex(value, fallback = null) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : fallback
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

function tokenizeLineText(text) {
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
    if (mapped.length > 0) {
      return mapped
    }
  }

  const tokens = tokenizeLineText(text)
  if (tokens.length === 0) return []
  if (tokens.length === 1) {
    return [{ text: tokens[0], startMs, endMs: safeEndMs }]
  }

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

function extractVocalLines(song, sceneSegments = null) {
  let rawSegments = parseArray(song?.transcriptionSegments)

  if (rawSegments.length === 0 && Array.isArray(sceneSegments) && sceneSegments.length > 0) {
    const blockList = []
    for (const seg of sceneSegments) {
      const blocks = parseArray(seg?.blocks)
      if (blocks.length > 0) {
        blockList.push(...blocks)
      } else if (seg?.lyrics && !isPlaceholder(seg.lyrics)) {
        blockList.push({
          start: seg.startTime ?? seg.start,
          end: seg.endTime ?? seg.end,
          text: seg.lyrics,
        })
      }
    }
    rawSegments = blockList
  }

  if (rawSegments.length === 0) {
    const rawLyrics = String(song?.rawLyrics || '').trim()
    if (rawLyrics && !isPlaceholder(rawLyrics)) {
      rawSegments = generateFallbackSegmentsFromLyrics(rawLyrics, Number(song?.durationSecs) || 30)
    }
  }

  const lines = []
  for (const seg of rawSegments) {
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

function enforceVfxBudget(cues, durationSecs = 120) {
  const maxHeavy = Math.max(4, Math.min(20, Math.round((Number(durationSecs) || 120) / 10)))
  const slots = []

  cues.forEach((cue, cueIndex) => {
    if (cue.lineVfx && HEAVY_VFX.has(cue.lineVfx)) {
      slots.push({ cueIndex, wordIndex: null, timeMs: cue.startMs })
    }
    (cue.words || []).forEach((word, wordIndex) => {
      if (word.vfx && HEAVY_VFX.has(word.vfx)) {
        slots.push({ cueIndex, wordIndex, timeMs: word.startMs })
      }
    })
  })

  slots.sort((a, b) => a.timeMs - b.timeMs)

  const cloned = cues.map((cue) => ({
    ...cue,
    words: (cue.words || []).map((word) => ({ ...word })),
  }))

  let keptHeavy = 0
  let lastHeavyMs = -Infinity

  for (const slot of slots) {
    const canKeep = keptHeavy < maxHeavy && (slot.timeMs - lastHeavyMs >= HEAVY_VFX_COOLDOWN_MS)
    if (canKeep) {
      keptHeavy += 1
      lastHeavyMs = slot.timeMs
    } else if (slot.wordIndex === null) {
      cloned[slot.cueIndex].lineVfx = null
    } else {
      cloned[slot.cueIndex].words[slot.wordIndex].vfx = null
    }
  }

  return cloned
}

function resolveAutoVibe(song) {
  const tokens = [
    String(song?.theme || ''),
    ...parseArray(song?.moodTags).map((t) => String(t || '')),
  ].join(' ').toLowerCase()

  if (/\b(ballad|acoustic|soft|calm|nostalgic|gentle|piano|lullaby)\b/.test(tokens)) {
    return 'minimal_tiktok'
  }
  if (/\b(rock|metal|trap|dubstep|glitch|drop|intense|dark|rage|epic)\b/.test(tokens)) {
    return 'hero_3d_edit'
  }
  return 'nightcore_glow'
}

function pickPalette(resolvedVibe, rawPalette) {
  const base = VIBE_PALETTES[resolvedVibe] || VIBE_PALETTES.nightcore_glow
  return {
    primary: normalizeHex(rawPalette?.primary, base.primary),
    accent: normalizeHex(rawPalette?.accent, base.accent),
    secondary: normalizeHex(rawPalette?.secondary, base.secondary),
    particleColor: normalizeHex(rawPalette?.particleColor, base.particleColor),
  }
}

function pickDefaultLineStyle(resolvedVibe, index, isChorusOrHook) {
  if (resolvedVibe === 'minimal_tiktok') {
    return isChorusOrHook
      ? { mode: index % 2 === 0 ? 'hero_word' : 'phrase_build', font: 'condensed' }
      : { mode: 'phrase_build', font: 'condensed' }
  }
  if (resolvedVibe === 'hero_3d_edit') {
    return isChorusOrHook
      ? { mode: index % 2 === 0 ? 'hero_3d' : 'hero_word', font: 'impact' }
      : { mode: 'phrase_build', font: 'condensed' }
  }
  return isChorusOrHook
    ? { mode: index % 3 === 0 ? 'glitch_cut' : 'hero_word', font: 'impact' }
    : { mode: index % 4 === 0 ? 'karaoke_soft' : 'phrase_build', font: index % 4 === 0 ? 'editorial' : 'condensed' }
}

function pickClimaxWordIndex(words) {
  if (!Array.isArray(words) || words.length === 0) return -1
  let bestIdx = words.length - 1
  let bestScore = -1
  words.forEach((word, idx) => {
    const clean = normalizeLyricKey(word.text)
    if (!clean) return
    const isStop = STOP_WORDS.has(clean)
    const lengthScore = Array.from(clean).length
    const positionBonus = idx === words.length - 1 ? 2.5 : idx / words.length
    const score = (isStop ? 0 : lengthScore) + positionBonus
    if (score > bestScore) {
      bestScore = score
      bestIdx = idx
    }
  })
  return bestIdx
}

function buildFallbackKineticScript({ song, lines, vibe = 'auto', transcriptHash = '' }) {
  const safeVibe = normalizeVibe(vibe) || 'auto'
  const resolvedVibe = safeVibe === 'auto' ? resolveAutoVibe(song) : safeVibe
  const palette = pickPalette(resolvedVibe, null)
  const ambientParticles = VIBE_DEFAULT_PARTICLES[resolvedVibe] || 'embers'
  const generatedAt = new Date().toISOString()

  if (!Array.isArray(lines) || lines.length === 0) {
    return {
      version: 1,
      vibe: safeVibe,
      resolvedVibe,
      source: 'FALLBACK',
      transcriptHash,
      palette,
      ambientParticles,
      generatedAt,
      cues: [],
    }
  }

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

  const rawCues = lines.map((line, idx) => {
    const key = normalizeLyricKey(line.text)
    const lineWords = key.split(/\s+/).filter(Boolean)
    const isRepeated = key && (lineCounts.get(key) || 0) >= 2
    const containsTitle = titleWords.size > 0 && lineWords.some((w) => titleWords.has(w))
    const isChorusOrHook = Boolean(isRepeated || containsTitle)
    const { mode, font } = pickDefaultLineStyle(resolvedVibe, idx, isChorusOrHook)
    const climaxIdx = isChorusOrHook ? pickClimaxWordIndex(line.words) : -1

    let lineVfx = null
    if (resolvedVibe === 'minimal_tiktok' && isChorusOrHook && idx % 3 === 0) {
      lineVfx = 'invert_flash'
    } else if (resolvedVibe === 'hero_3d_edit' && isChorusOrHook && mode === 'hero_3d') {
      lineVfx = 'camera_punch'
    } else if (resolvedVibe === 'nightcore_glow' && isChorusOrHook && idx % 2 === 0) {
      lineVfx = 'spark_burst'
    }

    const words = line.words.map((word, wIdx) => {
      const isClimax = wIdx === climaxIdx
      let vfx = null
      if (isClimax) {
        if (resolvedVibe === 'hero_3d_edit') vfx = idx % 2 === 0 ? 'glass_shatter' : 'shockwave'
        else if (resolvedVibe === 'nightcore_glow') vfx = idx % 2 === 0 ? 'shockwave' : 'spark_burst'
        else vfx = 'invert_flash'
      }
      return {
        text: word.text,
        startMs: word.startMs,
        endMs: word.endMs,
        emphasis: isClimax ? 'climax' : 'normal',
        color: isClimax ? palette.accent : null,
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

  return {
    version: 1,
    vibe: safeVibe,
    resolvedVibe,
    source: 'FALLBACK',
    transcriptHash,
    palette,
    ambientParticles,
    generatedAt,
    cues: enforceVfxBudget(rawCues, song?.durationSecs),
  }
}

function summarizeKineticLyrics(kineticLyrics, currentSegments = null) {
  if (!kineticLyrics || typeof kineticLyrics !== 'object' || !Array.isArray(kineticLyrics.cues)) {
    return null
  }
  const cueCount = kineticLyrics.cues.length
  let vfxCount = 0
  for (const cue of kineticLyrics.cues) {
    if (cue?.lineVfx) vfxCount += 1
    for (const word of Array.isArray(cue?.words) ? cue.words : []) {
      if (word?.vfx) vfxCount += 1
    }
  }
  const currentHash = currentSegments !== null ? computeTranscriptHash(currentSegments) : ''
  const isStale = Boolean(
    kineticLyrics.transcriptHash && currentHash && kineticLyrics.transcriptHash !== currentHash
  )
  return {
    vibe: normalizeVibe(kineticLyrics.vibe) || 'auto',
    resolvedVibe: normalizeEnum(kineticLyrics.resolvedVibe, RESOLVED_VIBES, 'nightcore_glow'),
    source: kineticLyrics.source === 'AI' ? 'AI' : 'FALLBACK',
    cueCount,
    vfxCount,
    isStale,
    generatedAt: kineticLyrics.generatedAt || null,
  }
}

function validateAndMaterializeDirectives(parsed, { song, lines, vibe, transcriptHash }) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.directives)) {
    const error = new Error('JSON must contain a "directives" array.')
    error.name = 'KineticLyricsValidationError'
    throw error
  }

  const safeVibe = normalizeVibe(vibe) || 'auto'
  const resolvedVibe = safeVibe === 'auto'
    ? normalizeEnum(parsed.resolvedVibe, RESOLVED_VIBES, resolveAutoVibe(song))
    : safeVibe
  const palette = pickPalette(resolvedVibe, parsed.palette)
  const ambientParticles = normalizeEnum(
    parsed.ambientParticles,
    AMBIENT_PARTICLES,
    VIBE_DEFAULT_PARTICLES[resolvedVibe] || 'embers'
  )

  const directiveByLine = new Map()
  for (const item of parsed.directives) {
    if (!Number.isInteger(item?.lineIndex)) continue
    if (item.lineIndex < 0 || item.lineIndex >= lines.length) continue
    directiveByLine.set(item.lineIndex, item)
  }

  const rawCues = lines.map((line, idx) => {
    const directive = directiveByLine.get(line.lineIndex)
    const defaultStyle = pickDefaultLineStyle(resolvedVibe, idx, false)
    const mode = normalizeEnum(directive?.mode, KINETIC_MODES, defaultStyle.mode)
    const font = normalizeEnum(directive?.font, KINETIC_FONTS, defaultStyle.font)
    const lineVfx = normalizeVfx(directive?.lineVfx)

    const overrideByWord = new Map()
    if (Array.isArray(directive?.wordOverrides)) {
      for (const override of directive.wordOverrides) {
        if (!Number.isInteger(override?.wordIndex)) continue
        if (override.wordIndex < 0 || override.wordIndex >= line.words.length) continue
        overrideByWord.set(override.wordIndex, override)
      }
    }

    const words = line.words.map((word, wIdx) => {
      const override = overrideByWord.get(wIdx)
      const emphasis = normalizeEnum(override?.emphasis, KINETIC_EMPHASES, 'normal')
      const color = normalizeHex(override?.color, null)
      const vfx = normalizeVfx(override?.vfx)
      return {
        text: word.text,
        startMs: word.startMs,
        endMs: word.endMs,
        emphasis,
        color,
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

  return {
    version: 1,
    vibe: safeVibe,
    resolvedVibe,
    source: 'AI',
    transcriptHash,
    palette,
    ambientParticles,
    generatedAt: new Date().toISOString(),
    cues: enforceVfxBudget(rawCues, song?.durationSecs),
  }
}

async function generateKineticLyrics(song, { vibe = 'auto', sceneSegments = null, aiClient = null } = {}) {
  const safeVibe = normalizeVibe(vibe) || 'auto'
  const lines = extractVocalLines(song, sceneSegments)
  const sourceForHash = parseArray(song?.transcriptionSegments).length > 0
    ? song.transcriptionSegments
    : lines
  const transcriptHash = computeTranscriptHash(sourceForHash)

  if (lines.length === 0) {
    return {
      kineticLyrics: buildFallbackKineticScript({ song, lines: [], vibe: safeVibe, transcriptHash }),
      fallbackUsed: true,
      aiError: null,
    }
  }

  const system = `You are a modern Alight Motion / music-video kinetic lyric Edit Director.
You receive indexed lyric lines and indexed words with timestamps.
Your job is to return a JSON choreography script that chooses visual presets, cohesive accent color, and sparse optical VFX bursts with strong verse-to-chorus contrast.

STRICT RULES:
1. NEVER rewrite, output, or invent lyric text. Reference ONLY existing integer lineIndex and wordIndex values.
2. Available resolvedVibe values: minimal_tiktok | hero_3d_edit | nightcore_glow.
3. Available mode values: phrase_build | hero_word | hero_3d | glitch_cut | karaoke_soft.
   - phrase_build: crisp condensed masked baseline build-ups with subtle italic serif accent words.
   - hero_word: bold Z-zoom slam single-word impact with anamorphic flare on climax peaks.
   - hero_3d: liquid-chrome / frosted-glass dimensional word slam (best for standout chorus/hook words).
   - glitch_cut: razor-clean horizontal kinetic slice cut with flash beam for sharp drops & transitions.
   - karaoke_soft: depth-of-field blur-to-focus flow for calm verses so chorus drops hit harder.
4. Available font values: condensed | impact | editorial.
5. Available emphasis values: normal | accent | climax.
6. Available vfx / lineVfx values: null | glass_shatter | invert_flash | camera_punch | spark_burst | shockwave.
   - Treat invert_flash as an optical exposure flash, glass_shatter as refractive glass prisms, and save heavy VFX (glass_shatter, invert_flash, shockwave) for genuine emotional/drop peaks — keep at least 1800ms apart.
7. Available ambientParticles values: none | embers | stars | rain_streaks | petals.
8. All colors must be valid 6-digit hex strings (#RRGGBB). Keep the palette restrained and cohesive: crisp luminous primary (#f8fafc or #ffffff) plus ONE disciplined accent color tailored to the song mood.
9. Vibe steering:
   - minimal_tiktok (Clean Masked Edit): mostly phrase_build + karaoke_soft focus flow, editorial italic accents, sparse optical exposure hits (invert_flash) on key drops.
   - hero_3d_edit (Chrome & Impact Edit): liquid chrome hero_3d + Z-slam hero_word on hooks, refractive glass_shatter & camera_punch exposure pulses on peaks, calm karaoke_soft verses for contrast.
   - nightcore_glow (Hyper Motion Edit): kinetic slice glitch_cut + rapid hero_word slams + phrase_build, anamorphic flares, bokeh embers/stars, spark_burst & shockwave.
   - auto (AI Director): pick the best resolvedVibe for the song's theme/mood and sculpt dynamic verse-to-chorus contrast.

Return JSON in this exact shape:
{
  "resolvedVibe": "hero_3d_edit",
  "palette": { "primary": "#f8fafc", "accent": "#ff2d55", "secondary": "#e2e8f0", "particleColor": "#ff4d8d" },
  "ambientParticles": "embers",
  "directives": [
    {
      "lineIndex": 0,
      "mode": "phrase_build",
      "font": "condensed",
      "lineVfx": null,
      "wordOverrides": [
        { "wordIndex": 3, "emphasis": "climax", "color": "#ff2d55", "vfx": "glass_shatter" }
      ]
    }
  ]
}`

  const linesPayload = lines.map((line) => ({
    lineIndex: line.lineIndex,
    startMs: line.startMs,
    endMs: line.endMs,
    words: line.words.map((w, wordIndex) => `${wordIndex}:${w.text}`),
  }))

  const user = JSON.stringify({
    title: song?.title || 'Untitled',
    artist: song?.artist || null,
    theme: song?.theme || null,
    moodTags: parseArray(song?.moodTags),
    requestedVibe: safeVibe,
    durationSecs: Number(song?.durationSecs) || null,
    songSections: parseArray(song?.sectionRecommendations).map((s) => ({
      type: s?.type || null,
      label: s?.label || null,
      startMs: Number.isFinite(Number(s?.startTime)) ? Math.round(Number(s.startTime) * 1000) : null,
      endMs: Number.isFinite(Number(s?.endTime)) ? Math.round(Number(s.endTime) * 1000) : null,
    })),
    lines: linesPayload,
  })

  try {
    const kineticLyrics = await requestOpenAiJson({
      ...(aiClient ? { client: aiClient } : {}),
      purpose: 'rhythm kinetic lyrics choreography',
      system,
      user,
      temperature: 0.35,
      maxTokens: 6144,
      validate: (parsed) => validateAndMaterializeDirectives(parsed, {
        song,
        lines,
        vibe: safeVibe,
        transcriptHash,
      }),
    })
    return { kineticLyrics, fallbackUsed: false, aiError: null }
  } catch (error) {
    const aiError = String(error?.message || error).slice(0, 500)
    console.warn(`[kineticLyricsGenerator] AI choreography failed; falling back to deterministic script: ${aiError}`)
    return {
      kineticLyrics: buildFallbackKineticScript({ song, lines, vibe: safeVibe, transcriptHash }),
      fallbackUsed: true,
      aiError,
    }
  }
}

module.exports = {
  AMBIENT_PARTICLES,
  buildFallbackKineticScript,
  computeTranscriptHash,
  enforceVfxBudget,
  extractVocalLines,
  generateKineticLyrics,
  HEAVY_VFX,
  KINETIC_EMPHASES,
  KINETIC_FONTS,
  KINETIC_MODES,
  KINETIC_VFX,
  KINETIC_VIBES,
  normalizeVibe,
  RESOLVED_VIBES,
  summarizeKineticLyrics,
  tokenizeLineText,
}
