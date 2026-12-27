const { DIFFICULTIES, DIFFICULTY_CONFIG } = require('../config/rhythm')
const { analyzeAudioBeats } = require('./audioBeatAnalysisService')
const { downloadMediaFromUrl } = require('./audioExtractionService')
const { normalizeBeatmap } = require('./beatmapValidator')
const { generateFallbackBeatmap } = require('./fallbackBeatmapGenerator')

const ORIGINAL_HOLD_MIN_MS = 400
const ORIGINAL_HOLD_MAX_MS = 3500
const TAP_LANE_CLEAR_MS = 120

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function percentile(values, ratio) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * ratio)))
  return sorted[idx]
}

function resolveDurationMs(analysis, song) {
  const songMs = Math.round(Number(song?.durationSecs) * 1000)
  if (Number.isInteger(songMs) && songMs >= 1000) return songMs
  const analysisMs = Math.round(Number(analysis?.durationMs))
  if (Number.isInteger(analysisMs) && analysisMs >= 1000) return analysisMs
  return 30000
}

function getEnergyAtMs(analysis, timeMs) {
  const contour = Array.isArray(analysis?.energyContour) ? analysis.energyContour : []
  if (!contour.length) return 0.5
  for (let i = 0; i < contour.length; i += 1) {
    const bin = contour[i]
    if (timeMs >= bin.timeMs && timeMs <= bin.endMs) return bin.energy
  }
  return timeMs < contour[0].timeMs ? contour[0].energy : contour[contour.length - 1].energy
}

function getCentroidAtMs(analysis, timeMs) {
  const contour = Array.isArray(analysis?.energyContour) ? analysis.energyContour : []
  if (contour.length) {
    let bin = contour[contour.length - 1]
    if (timeMs < contour[0].timeMs) {
      bin = contour[0]
    } else {
      for (let i = 0; i < contour.length; i += 1) {
        if (timeMs >= contour[i].timeMs && timeMs <= contour[i].endMs) {
          bin = contour[i]
          break
        }
      }
    }
    if (Number.isFinite(Number(bin?.centroid))) {
      return clamp(Number(bin.centroid), 0, 1)
    }
  }

  const onsets = Array.isArray(analysis?.onsets) ? analysis.onsets : []
  let nearest = null
  let bestDist = 1500
  for (const onset of onsets) {
    if (onset?.synthetic || !Number.isFinite(Number(onset?.centroid))) continue
    const dist = Math.abs(Number(onset.timeMs) - timeMs)
    if (dist <= bestDist) {
      bestDist = dist
      nearest = onset
    }
  }
  return nearest ? clamp(Number(nearest.centroid), 0, 1) : 0.5
}

function filterOnsetsWithSpacing(candidates, minStepMs) {
  const sorted = [...candidates].sort((a, b) => a.timeMs - b.timeMs || a.gridRank - b.gridRank || b.strength - a.strength)
  const picked = []
  for (const onset of sorted) {
    if (!picked.length) {
      picked.push(onset)
      continue
    }
    const last = picked[picked.length - 1]
    if (onset.timeMs - last.timeMs >= minStepMs) {
      picked.push(onset)
      continue
    }
    const onsetPriority = onset.strength - onset.gridRank * 0.08
    const lastPriority = last.strength - last.gridRank * 0.08
    if (onsetPriority > lastPriority) {
      picked[picked.length - 1] = onset
    }
  }
  return picked
}

function buildGridFallbackOnsets(analysis, durationMs, stepBeats = 1, minEnergy = 0.12) {
  const bpm = clamp(Number(analysis?.bpm) || 112, 40, 300)
  const beatMs = 60000 / bpm
  const startOffset = Number(analysis?.beatOffsetMs) || 0
  const downbeatParity = Number(analysis?.downbeatParity) || 0
  const stepMs = beatMs * stepBeats
  const generated = []

  for (let t = startOffset; t < durationMs - 200; t += stepMs) {
    const timeMs = Math.round(t)
    if (timeMs < 150 || timeMs >= durationMs - 150) {
      continue
    }
    const energy = getEnergyAtMs(analysis, timeMs)
    if (energy >= minEnergy) {
      const beatIndex = Math.round((timeMs - startOffset) / beatMs)
      const isWholeBeat = Math.abs((timeMs - startOffset) - beatIndex * beatMs) <= 25
      const isDownbeat = isWholeBeat && ((beatIndex % 2) + 2) % 2 === downbeatParity
      generated.push({
        timeMs,
        rawTimeMs: timeMs,
        strength: Number((0.18 + energy * 0.32).toFixed(3)),
        energy,
        centroid: getCentroidAtMs(analysis, timeMs),
        dominantBand: isDownbeat ? 'low' : 'mid',
        gridRank: isDownbeat ? 0 : (isWholeBeat ? 1 : 2),
        isBigImpact: isDownbeat && energy >= 0.78,
        sustainMs: 0,
        synthetic: true,
      })
    }
  }
  return generated
}

function computeRelativePitches(events) {
  const realVals = events
    .filter((event) => !event.synthetic && Number.isFinite(Number(event.centroid)))
    .map((event) => Number(event.centroid))
  const pool = realVals.length >= 8
    ? realVals
    : events
      .filter((event) => Number.isFinite(Number(event.centroid)))
      .map((event) => Number(event.centroid))
  if (pool.length < 2) return events.map(() => 0.5)

  const sorted = [...pool].sort((a, b) => a - b)
  if (sorted[sorted.length - 1] - sorted[0] < 0.015) {
    return events.map(() => 0.5)
  }

  const n = sorted.length
  return events.map((event) => {
    const c = Number.isFinite(Number(event.centroid)) ? Number(event.centroid) : 0.5
    let lo = 0
    let hi = n
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (sorted[mid] < c) lo = mid + 1
      else hi = mid
    }
    let lo2 = lo
    let hi2 = n
    while (lo2 < hi2) {
      const mid = (lo2 + hi2) >> 1
      if (sorted[mid] <= c) lo2 = mid + 1
      else hi2 = mid
    }
    const avgRank = (lo + Math.max(lo, lo2 - 1)) * 0.5
    return clamp(avgRank / Math.max(1, n - 1), 0, 1)
  })
}

function assignMusicalLanes(events, beatMs, { mode = 'original', beatOffsetMs = 0, downbeatParity = 0 } = {}) {
  const relPitches = computeRelativePitches(events)
  const phraseBeats = mode === 'easy' ? (beatMs < 500 ? 8 : 4) : 4
  const downbeatAnchorMs = beatOffsetMs + (downbeatParity ? beatMs : 0)
  const phraseIdxOf = (t) => Math.floor(
    Math.max(0, Math.floor((t - downbeatAnchorMs + beatMs * 0.25) / beatMs)) / phraseBeats
  )

  let startSide = 0
  if (events.length > 0) {
    const p0 = phraseIdxOf(events[0].timeMs)
    let sum = 0
    let count = 0
    for (let i = 0; i < events.length && phraseIdxOf(events[i].timeMs) === p0; i += 1) {
      sum += relPitches[i]
      count += 1
    }
    startSide = count > 0 && (sum / count) >= 0.5 ? 1 : 0
  }

  const laneAvailableAt = [0, 0, 0, 0]
  let previousLane = -1
  let previousTimeMs = Number.NEGATIVE_INFINITY
  let prevRelPitch = 0.5
  let prevPhraseIndex = -1
  let homeSide = startSide
  let fastStreak = 0
  let rollDir = startSide === 0 ? 1 : -1

  return events.map((event, idx) => {
    const rel = relPitches[idx]
    const pIdx = phraseIdxOf(event.timeMs)
    if (previousLane !== -1 && pIdx !== prevPhraseIndex) {
      homeSide = 1 - homeSide
    }

    const homeLanes = homeSide === 0 ? [0, 1] : [2, 3]
    const homeLane = rel === 0.5
      ? (homeSide === 0 ? homeLanes[0] : homeLanes[1])
      : (rel < 0.5 ? homeLanes[0] : homeLanes[1])
    const soundLane = Math.min(3, Math.floor(rel * 4))
    const dt = event.timeMs - previousTimeMs
    const samePhrase = pIdx === prevPhraseIndex
    const delta = rel - prevRelPitch
    fastStreak = dt < beatMs * 0.62 ? fastStreak + 1 : 0

    let lane
    if (mode === 'easy') {
      if (previousLane === -1) {
        lane = homeLane
      } else if (!samePhrase) {
        lane = dt < beatMs * 2.0 ? (homeSide === 1 ? 2 : 1) : homeLane
      } else {
        lane = homeLane
        if (lane === previousLane) {
          lane = previousLane === homeLanes[0] ? homeLanes[1] : homeLanes[0]
        }
      }
    } else if (previousLane === -1) {
      lane = homeLane
      rollDir = lane <= 1 ? 1 : -1
    } else if (!samePhrase) {
      if (dt < beatMs * 1.15) {
        if (previousLane === 0 && homeLane === 3) lane = 2
        else if (previousLane === 3 && homeLane === 0) lane = 1
        else lane = homeLane
      } else {
        lane = homeLane
      }
      rollDir = homeSide === 0 ? 1 : -1
    } else if ((mode === 'hard' || mode === 'original') && fastStreak >= 3 && dt < beatMs * 0.62) {
      if (previousLane === 0) rollDir = 1
      else if (previousLane === 3) rollDir = -1
      lane = clamp(previousLane + rollDir, 0, 3)
    } else if (Math.abs(delta) >= 0.16) {
      const dir = delta > 0 ? 1 : -1
      if ((previousLane === 0 && dir === -1) || (previousLane === 3 && dir === 1)) {
        lane = previousLane - dir
      } else if (Math.abs(delta) >= 0.52 && Math.abs(soundLane - previousLane) >= 2 && dt >= beatMs * 0.55) {
        lane = clamp(previousLane + dir * 2, 0, 3)
      } else {
        lane = clamp(previousLane + dir, 0, 3)
      }
      rollDir = dir
    } else if (previousLane === homeLanes[0]) {
      lane = homeLanes[1]
    } else if (previousLane === homeLanes[1]) {
      lane = homeLanes[0]
    } else if (dt >= beatMs * 1.1) {
      lane = homeLane
    } else {
      lane = previousLane < homeLanes[0] ? homeLanes[0] : homeLanes[1]
    }

    if (lane === previousLane) {
      if (homeLanes.includes(previousLane)) {
        lane = previousLane === homeLanes[0] ? homeLanes[1] : homeLanes[0]
      } else {
        lane = previousLane < homeLanes[0] ? previousLane + 1 : previousLane - 1
      }
    }

    for (let attempt = 0; attempt < 4 && laneAvailableAt[lane] > event.timeMs; attempt += 1) {
      lane = (lane + 1) % 4
    }

    laneAvailableAt[lane] = event.timeMs + TAP_LANE_CLEAR_MS
    previousLane = lane
    previousTimeMs = event.timeMs
    prevRelPitch = rel
    prevPhraseIndex = pIdx

    return { ...event, lane }
  })
}

function sanitizeNotesForDifficulty(notes, difficulty, durationMs) {
  const config = DIFFICULTY_CONFIG[difficulty]
  const sorted = [...notes]
    .filter((note) => note.startMs >= 0 && note.startMs < durationMs)
    .sort((a, b) => a.startMs - b.startMs || a.lane - b.lane)

  const laneEnds = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY]
  const perTimestamp = new Map()
  let prevTimestamp = Number.NEGATIVE_INFINITY
  const clean = []

  for (const raw of sorted) {
    if (raw.startMs !== prevTimestamp && raw.startMs - prevTimestamp < config.minGapMs) {
      continue
    }
    const simultaneous = perTimestamp.get(raw.startMs) || 0
    if (simultaneous >= config.maxSimultaneous) continue
    if (raw.startMs < laneEnds[raw.lane]) continue

    if (raw.type === 'hold') {
      const endMs = Math.min(durationMs, Math.round(raw.endMs))
      const dur = endMs - raw.startMs
      if (dur >= config.holdMinMs && dur <= config.holdMaxMs) {
        clean.push({ ...raw, endMs, durationMs: dur })
        laneEnds[raw.lane] = endMs
      } else {
        clean.push({ id: raw.id, lane: raw.lane, startMs: raw.startMs, type: 'tap' })
        laneEnds[raw.lane] = raw.startMs + Math.min(config.minGapMs, 120)
      }
    } else {
      clean.push({ id: raw.id, lane: raw.lane, startMs: raw.startMs, type: 'tap' })
      laneEnds[raw.lane] = raw.startMs + Math.min(config.minGapMs, 120)
    }

    perTimestamp.set(raw.startMs, simultaneous + 1)
    prevTimestamp = raw.startMs
  }

  return clean
}

function buildNotesFromEvents(events, {
  analysis,
  durationMs,
  difficultyConfig,
  holdMinMs = difficultyConfig.holdMinMs,
  holdMaxMs = difficultyConfig.holdMaxMs,
  allowHolds = true,
  allowChords = false,
  chordMinSpacingMs = 900,
  mode = 'original',
}) {
  const bpm = clamp(Number(analysis?.bpm) || 112, 40, 300)
  const beatMs = 60000 / bpm
  const startOffset = Number(analysis?.beatOffsetMs) || 0

  const validEvents = events
    .map((event) => ({ ...event, timeMs: Math.round(event.timeMs) }))
    .filter((event) => event.timeMs >= 0 && event.timeMs < durationMs - 100)
  const spacedEvents = filterOnsetsWithSpacing(
    validEvents,
    Math.max(difficultyConfig.minGapMs, mode === 'hard' ? 115 : mode === 'medium' ? 210 : mode === 'easy' ? 380 : difficultyConfig.minGapMs)
  )
  const lanedEvents = assignMusicalLanes(spacedEvents, beatMs, {
    mode,
    beatOffsetMs: startOffset,
    downbeatParity: Number(analysis?.downbeatParity) || 0,
  })

  const laneAvailableAt = [0, 0, 0, 0]
  const notes = []
  let lastChordMs = Number.NEGATIVE_INFINITY
  let noteCounter = 1

  for (let i = 0; i < lanedEvents.length; i += 1) {
    const event = lanedEvents[i]
    const startMs = event.timeMs
    let lane = event.lane

    for (let attempt = 0; attempt < 4 && laneAvailableAt[lane] > startMs; attempt += 1) {
      lane = (lane + 1) % 4
    }
    if (laneAvailableAt[lane] > startMs) continue

    const nextSameLane = lanedEvents.find((other, idx) => idx > i && other.lane === lane)
    const nextAnyMs = i + 1 < lanedEvents.length ? lanedEvents[i + 1].timeMs : durationMs
    const maxHoldByLane = (nextSameLane ? nextSameLane.timeMs : durationMs) - 140
    const rawSustainEnd = startMs + Number(event.sustainMs || 0)
    const halfBeatMs = beatMs * 0.5
    const snappedHoldEnd = Math.round((rawSustainEnd - startOffset) / halfBeatMs) * halfBeatMs + startOffset
    const targetEndMs = Math.min(
      durationMs,
      maxHoldByLane,
      startMs + holdMaxMs,
      Math.max(startMs + holdMinMs, Math.round(snappedHoldEnd))
    )

    const shouldHold = allowHolds
      && Number(event.sustainMs) >= Math.max(holdMinMs, 480)
      && targetEndMs - startMs >= holdMinMs
      && targetEndMs <= maxHoldByLane
      && nextAnyMs - startMs >= holdMinMs * 0.65

    if (shouldHold) {
      const endMs = Math.round(targetEndMs)
      notes.push({
        id: `note-${String(noteCounter).padStart(4, '0')}`,
        lane,
        startMs,
        endMs,
        durationMs: endMs - startMs,
        type: 'hold',
      })
      noteCounter += 1
      laneAvailableAt[lane] = endMs + TAP_LANE_CLEAR_MS
    } else {
      notes.push({
        id: `note-${String(noteCounter).padStart(4, '0')}`,
        lane,
        startMs,
        type: 'tap',
      })
      noteCounter += 1
      laneAvailableAt[lane] = startMs + TAP_LANE_CLEAR_MS
    }

    const canChord = allowChords
      && event.isBigImpact
      && (mode === 'hard' ? event.gridRank <= 1 : event.gridRank === 0)
      && startMs - lastChordMs >= chordMinSpacingMs
      && !shouldHold
    if (canChord) {
      const candidatePartner = lane <= 1
        ? [lane + 2, lane === 0 ? 3 : 2]
        : [lane - 2, lane === 2 ? 1 : 0]
      const partnerLane = candidatePartner.find((cand) => laneAvailableAt[cand] <= startMs)
      if (partnerLane !== undefined) {
        notes.push({
          id: `note-${String(noteCounter).padStart(4, '0')}`,
          lane: partnerLane,
          startMs,
          type: 'tap',
        })
        noteCounter += 1
        laneAvailableAt[partnerLane] = startMs + TAP_LANE_CLEAR_MS
        lastChordMs = startMs
      }
    }
  }

  return notes.sort((a, b) => a.startMs - b.startMs || a.lane - b.lane)
}

function buildOriginalBeatmap(analysis, song = {}) {
  const durationMs = resolveDurationMs(analysis, song)
  const bpm = clamp(Number(analysis?.bpm) || 112, 40, 300)
  const beatMs = 60000 / bpm
  const onsets = Array.isArray(analysis?.onsets) ? analysis.onsets : []

  let selected = onsets.filter((onset) => {
    if (onset.timeMs >= durationMs - 100) return false
    if (onset.gridRank <= 1 && onset.strength >= 0.22) return true
    if (onset.gridRank === 2 && (onset.strength >= 0.34 || (onset.energy >= 0.62 && onset.strength >= 0.25))) return true
    if (onset.strength >= 0.48) return true
    return false
  })

  const minStepMs = Math.max(130, Math.min(270, Math.round(beatMs * 0.46)))
  selected = filterOnsetsWithSpacing(selected, minStepMs)

  if (selected.length < 6) {
    const gridFill = buildGridFallbackOnsets(analysis, durationMs, 1, 0.12)
    selected = filterOnsetsWithSpacing([...selected, ...gridFill], Math.max(200, Math.round(beatMs * 0.85)))
  }
  if (selected.length === 0) {
    selected = buildGridFallbackOnsets(analysis, durationMs, 1, 0)
  }

  const notes = buildNotesFromEvents(selected, {
    analysis,
    durationMs,
    difficultyConfig: { ...DIFFICULTY_CONFIG.HARD, minGapMs: minStepMs },
    holdMinMs: ORIGINAL_HOLD_MIN_MS,
    holdMaxMs: ORIGINAL_HOLD_MAX_MS,
    allowHolds: true,
    allowChords: true,
    chordMinSpacingMs: Math.round(beatMs * 1.8),
    mode: 'original',
  })

  return {
    bpm,
    offsetMs: 0,
    durationMs,
    notes,
  }
}

function classifyOriginalDifficulty(originalNotes, analysis) {
  const durationMs = Math.max(1000, Number(analysis?.durationMs) || 30000)
  const contour = Array.isArray(analysis?.energyContour) ? analysis.energyContour : []
  let activeMs = 0
  for (const bin of contour) {
    if (Number(bin.energy) > 0.08) activeMs += Math.max(0, Number(bin.endMs) - Number(bin.timeMs))
  }
  const activeSecs = Math.max(Math.max(5, (durationMs / 1000) * 0.5), activeMs / 1000)
  const avgNps = originalNotes.length / activeSecs

  const windowCounts = []
  const sortedStarts = originalNotes.map((n) => n.startMs).sort((a, b) => a - b)
  const windowMs = 4000
  let left = 0
  let right = 0
  for (let start = 0; start < durationMs; start += 1000) {
    const end = start + windowMs
    while (right < sortedStarts.length && sortedStarts[right] < end) right += 1
    while (left < right && sortedStarts[left] < start) left += 1
    if (right - left > 0) windowCounts.push((right - left) / 4)
  }
  const peakNps = windowCounts.length ? percentile(windowCounts, 0.9) : avgNps
  const bpm = clamp(Number(analysis?.bpm) || 112, 40, 300)

  const score = avgNps * 0.55 + peakNps * 0.30 + (bpm / 120) * 0.65
  if (score < 2.05 || (avgNps < 1.55 && bpm < 96)) return 'EASY'
  if (score >= 3.05 || avgNps >= 2.75 || peakNps >= 4.2) return 'HARD'
  return 'MEDIUM'
}

function buildTierEvents(targetDifficulty, analysis, durationMs) {
  const bpm = clamp(Number(analysis?.bpm) || 112, 40, 300)
  const beatMs = 60000 / bpm
  const onsets = (Array.isArray(analysis?.onsets) ? analysis.onsets : [])
    .filter((onset) => onset.timeMs >= 0 && onset.timeMs < durationMs - 100)

  if (targetDifficulty === 'EASY') {
    let easyEvents = onsets.filter((onset) => onset.gridRank <= 1 || onset.strength >= 0.62)
    if (easyEvents.length < 4) {
      easyEvents = [...easyEvents, ...buildGridFallbackOnsets(analysis, durationMs, 1, 0.1)]
    }
    const minStepMs = Math.max(380, Math.round(beatMs * (bpm >= 140 ? 1.35 : 0.92)))
    return { events: filterOnsetsWithSpacing(easyEvents, minStepMs), minStepMs }
  }

  if (targetDifficulty === 'MEDIUM') {
    const mediumEvents = onsets.filter((onset) => (
      onset.gridRank <= 1
      || (onset.gridRank === 2 && (onset.strength >= 0.24 || onset.energy >= 0.45))
      || onset.strength >= 0.36
    ))
    const chorusGrid = buildGridFallbackOnsets(analysis, durationMs, 0.5, 0.48)
    const combined = mediumEvents.length >= 6
      ? [...mediumEvents, ...chorusGrid]
      : [...mediumEvents, ...buildGridFallbackOnsets(analysis, durationMs, 1, 0.1)]
    const minStepMs = Math.max(210, Math.round(beatMs * 0.46))
    return { events: filterOnsetsWithSpacing(combined, minStepMs), minStepMs }
  }

  const hardEvents = onsets.filter((onset) => onset.strength >= 0.15)
  const energyGrid = buildGridFallbackOnsets(analysis, durationMs, 0.5, 0.55)
  const combined = hardEvents.length >= 8
    ? [...hardEvents, ...energyGrid]
    : [...hardEvents, ...buildGridFallbackOnsets(analysis, durationMs, 0.5, 0.1)]
  const minStepMs = Math.max(115, Math.round(beatMs * 0.24))
  return { events: filterOnsetsWithSpacing(combined, minStepMs), minStepMs }
}

function deriveTierBeatmap({
  targetDifficulty,
  originalDifficulty,
  originalNotes,
  analysis,
  song = {},
}) {
  const durationMs = resolveDurationMs(analysis, song)
  const bpm = clamp(Number(analysis?.bpm) || 112, 40, 300)
  const beatMs = 60000 / bpm
  const config = DIFFICULTY_CONFIG[targetDifficulty]

  if (targetDifficulty === originalDifficulty) {
    const cleanOriginal = sanitizeNotesForDifficulty(originalNotes, targetDifficulty, durationMs)
    return normalizeBeatmap(
      { difficulty: targetDifficulty, bpm, offsetMs: 0, notes: cleanOriginal },
      { difficulty: targetDifficulty, durationMs }
    )
  }

  const { events } = buildTierEvents(targetDifficulty, analysis, durationMs)
  const notes = sanitizeNotesForDifficulty(
    buildNotesFromEvents(events, {
      analysis,
      durationMs,
      difficultyConfig: config,
      holdMinMs: Math.max(config.holdMinMs, targetDifficulty === 'EASY' ? 500 : config.holdMinMs),
      holdMaxMs: config.holdMaxMs,
      allowHolds: true,
      allowChords: targetDifficulty !== 'EASY',
      chordMinSpacingMs: Math.round(beatMs * (targetDifficulty === 'HARD' ? 1.5 : 3.2)),
      mode: targetDifficulty.toLowerCase(),
    }),
    targetDifficulty,
    durationMs
  )

  return normalizeBeatmap(
    { difficulty: targetDifficulty, bpm, offsetMs: 0, notes },
    { difficulty: targetDifficulty, durationMs }
  )
}

function thinBeatmapNotes(beatmap, targetMaxCount, analysis, durationMs) {
  const startOffset = Number(analysis?.beatOffsetMs) || 0
  const beatMs = 60000 / Math.max(40, Number(beatmap.bpm) || 112)
  const notes = [...beatmap.notes]
  if (notes.length <= targetMaxCount) return beatmap

  const ranked = notes.map((note, idx) => {
    const rel = (note.startMs - startOffset) / beatMs
    const distBeat = Math.abs(rel - Math.round(rel))
    const isEvenBeat = ((Math.round(rel) % 2) + 2) % 2 === (Number(analysis?.downbeatParity) || 0)
    const energy = getEnergyAtMs(analysis, note.startMs)
    const score = (distBeat <= 0.12 ? 2 : 0) + (isEvenBeat ? 1 : 0) + energy + (note.type === 'hold' ? 0.4 : 0)
    return { idx, score }
  }).sort((a, b) => a.score - b.score)

  const dropCount = Math.max(0, notes.length - targetMaxCount)
  const dropped = new Set(ranked.slice(0, dropCount).map((entry) => entry.idx))
  const kept = notes.filter((_, idx) => !dropped.has(idx))
  if (kept.length === 0) return beatmap
  return normalizeBeatmap(
    { difficulty: beatmap.difficulty, bpm: beatmap.bpm, offsetMs: beatmap.offsetMs, notes: kept },
    { difficulty: beatmap.difficulty, durationMs }
  )
}

function boostBeatmapNotes(beatmap, targetMinCount, analysis, durationMs) {
  const difficulty = beatmap.difficulty
  const config = DIFFICULTY_CONFIG[difficulty]
  const bpm = Math.max(40, Number(beatmap.bpm) || 112)
  const beatMs = 60000 / bpm
  const startOffset = Number(analysis?.beatOffsetMs) || 0
  const existing = [...beatmap.notes]
  const usedTimestamps = new Map()

  for (const note of existing) {
    usedTimestamps.set(note.startMs, (usedTimestamps.get(note.startMs) || 0) + 1)
  }

  const stepFractions = difficulty === 'HARD' ? [0.5, 0.25] : [0.5, 1]
  let nextId = existing.length + 1

  for (const frac of stepFractions) {
    if (existing.length >= targetMinCount) break
    const stepMs = beatMs * frac
    const candidates = []
    for (let t = startOffset; t < durationMs - 150; t += stepMs) {
      const startMs = Math.round(t)
      if (startMs < 150 || startMs >= durationMs - 150) continue
      if (usedTimestamps.has(startMs)) continue
      candidates.push({ startMs, energy: getEnergyAtMs(analysis, startMs) })
    }
    candidates.sort((a, b) => b.energy - a.energy || a.startMs - b.startMs)

    for (const cand of candidates) {
      if (existing.length >= targetMinCount) break
      const tooClose = existing.some((note) => note.startMs !== cand.startMs && Math.abs(note.startMs - cand.startMs) < config.minGapMs)
      if (tooClose) continue
      const prevLane = existing.reduce((acc, note) => (note.startMs < cand.startMs && note.startMs > acc.t ? { t: note.startMs, lane: note.lane } : acc), { t: -1, lane: -1 }).lane
      const preferred = prevLane === -1 ? 0 : (prevLane + 1) % 4
      let lane = preferred
      let blocked = false
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const candidateLane = (preferred + attempt) % 4
        const overlaps = existing.some((note) => {
          if (note.lane !== candidateLane) return false
          const end = note.type === 'hold' ? note.endMs : note.startMs + Math.min(config.minGapMs, 120)
          return cand.startMs < end && cand.startMs + Math.min(config.minGapMs, 120) > note.startMs
        })
        if (!overlaps) {
          lane = candidateLane
          blocked = false
          break
        }
        blocked = true
      }
      if (blocked) continue
      existing.push({
        id: `note-boost-${String(nextId).padStart(4, '0')}`,
        lane,
        startMs: cand.startMs,
        type: 'tap',
      })
      nextId += 1
      usedTimestamps.set(cand.startMs, 1)
    }
  }

  if (existing.length < targetMinCount && difficulty !== 'EASY') {
    const singles = existing
      .filter((note) => note.type === 'tap' && (usedTimestamps.get(note.startMs) || 0) === 1)
      .sort((a, b) => getEnergyAtMs(analysis, b.startMs) - getEnergyAtMs(analysis, a.startMs))
    for (const note of singles) {
      if (existing.length >= targetMinCount) break
      const partnerLane = note.lane <= 1 ? (note.lane + 2) : (note.lane - 2)
      const overlaps = existing.some((other) => {
        if (other.lane !== partnerLane) return false
        const end = other.type === 'hold' ? other.endMs : other.startMs + Math.min(config.minGapMs, 120)
        return note.startMs < end && note.startMs + Math.min(config.minGapMs, 120) > other.startMs
      })
      if (overlaps) continue
      existing.push({
        id: `note-boost-${String(nextId).padStart(4, '0')}`,
        lane: partnerLane,
        startMs: note.startMs,
        type: 'tap',
      })
      nextId += 1
      usedTimestamps.set(note.startMs, (usedTimestamps.get(note.startMs) || 0) + 1)
    }
  }

  return normalizeBeatmap(
    { difficulty, bpm: beatmap.bpm, offsetMs: beatmap.offsetMs, notes: existing },
    { difficulty, durationMs }
  )
}

function ensureProgressiveDensity(beatmaps, originalDifficulty, analysis, durationMs) {
  const result = { ...beatmaps }

  if (originalDifficulty === 'EASY') {
    if (result.MEDIUM.notes.length <= result.EASY.notes.length) {
      result.MEDIUM = boostBeatmapNotes(result.MEDIUM, result.EASY.notes.length + 1, analysis, durationMs)
    }
    if (result.HARD.notes.length <= result.MEDIUM.notes.length) {
      result.HARD = boostBeatmapNotes(result.HARD, result.MEDIUM.notes.length + 1, analysis, durationMs)
    }
  } else if (originalDifficulty === 'MEDIUM') {
    if (result.EASY.notes.length >= result.MEDIUM.notes.length) {
      const cap = Math.max(1, Math.floor(result.MEDIUM.notes.length * 0.78))
      result.EASY = thinBeatmapNotes(result.EASY, cap, analysis, durationMs)
    }
    if (result.HARD.notes.length <= result.MEDIUM.notes.length) {
      result.HARD = boostBeatmapNotes(result.HARD, result.MEDIUM.notes.length + 1, analysis, durationMs)
    }
  } else {
    if (result.MEDIUM.notes.length >= result.HARD.notes.length) {
      const cap = Math.max(2, Math.floor(result.HARD.notes.length * 0.72))
      result.MEDIUM = thinBeatmapNotes(result.MEDIUM, cap, analysis, durationMs)
    }
    if (result.EASY.notes.length >= result.MEDIUM.notes.length) {
      const cap = Math.max(1, Math.floor(result.MEDIUM.notes.length * 0.68))
      result.EASY = thinBeatmapNotes(result.EASY, cap, analysis, durationMs)
    }
  }

  return result
}

async function resolveAudioAnalysis(song, analyzeSongAudio) {
  if (typeof analyzeSongAudio === 'function') {
    return analyzeSongAudio(song)
  }

  const audioUrl = String(song?.audioUrl || '').trim()
  if (!audioUrl) {
    throw new Error('No audio URL is available for audio-synced beatmap analysis.')
  }

  const jobId = `beatmap_${song.id || 'song'}_${Date.now()}`
  const downloaded = await downloadMediaFromUrl(audioUrl, jobId)
  try {
    return await analyzeAudioBeats(downloaded.filePath)
  } finally {
    await downloaded.cleanup()
  }
}

function buildFallbackSuite(song, errorMessage) {
  const durationMs = Math.round(Number(song.durationSecs) * 1000)
  const beatmaps = {}
  for (const difficulty of DIFFICULTIES) {
    beatmaps[difficulty] = generateFallbackBeatmap({
      songId: song.id,
      difficulty,
      durationMs,
      bpm: song.bpm,
    })
  }
  return {
    source: 'FALLBACK',
    bpm: beatmaps.MEDIUM.bpm,
    originalDifficulty: 'MEDIUM',
    aiError: errorMessage ? String(errorMessage).slice(0, 1000) : null,
    beatmaps,
  }
}

async function generateBeatmapSuite(song, { analyzeSongAudio } = {}) {
  try {
    const analysis = await resolveAudioAnalysis(song, analyzeSongAudio)
    if (!analysis || !Number.isFinite(Number(analysis.bpm))) {
      throw new Error('Audio beat analysis returned no usable result.')
    }
    const durationMs = resolveDurationMs(analysis, song)
    const original = buildOriginalBeatmap(analysis, song)
    const originalDifficulty = classifyOriginalDifficulty(original.notes, analysis)

    const rawSuite = {}
    for (const targetDifficulty of DIFFICULTIES) {
      rawSuite[targetDifficulty] = deriveTierBeatmap({
        targetDifficulty,
        originalDifficulty,
        originalNotes: original.notes,
        analysis,
        song,
      })
    }

    const beatmaps = ensureProgressiveDensity(rawSuite, originalDifficulty, analysis, durationMs)
    return {
      source: 'AUDIO',
      bpm: analysis.bpm,
      originalDifficulty,
      aiError: null,
      beatmaps,
    }
  } catch (error) {
    console.warn(`[beatmapGenerator] Audio-synced generation failed for song ${song?.id}: ${error?.message || error}`)
    return buildFallbackSuite(song, error?.message || error)
  }
}

async function generateBeatmap(song, difficulty, options = {}) {
  const normalizedDifficulty = String(difficulty || '').toUpperCase()
  const suite = await generateBeatmapSuite(song, options)
  return {
    beatmap: suite.beatmaps[normalizedDifficulty] || suite.beatmaps.MEDIUM,
    source: suite.source,
    isOriginalPace: suite.originalDifficulty === normalizedDifficulty,
    originalDifficulty: suite.originalDifficulty,
    aiError: suite.aiError,
  }
}

module.exports = {
  assignMusicalLanes,
  buildOriginalBeatmap,
  classifyOriginalDifficulty,
  deriveTierBeatmap,
  ensureProgressiveDensity,
  generateBeatmap,
  generateBeatmapSuite,
}
