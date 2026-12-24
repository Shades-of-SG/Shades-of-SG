const fs = require('fs')
const { spawn } = require('child_process')
const ffmpegPath = require('ffmpeg-static')
const { isInstrumentalPlaceholderText } = require('../utils/sceneBlocks')

const TARGET_SLICE_SECS = Object.freeze({
  standard: Object.freeze({
    high_energy: 5.5,
    building: 6.0,
    mid_energy: 7.5,
    soft: 9.0,
    fading: 9.0,
  }),
  dynamic: Object.freeze({
    high_energy: 3.5,
    building: 4.5,
    mid_energy: 5.5,
    soft: 7.0,
    fading: 7.0,
  }),
  line_by_line: Object.freeze({
    high_energy: 3.0,
    building: 3.5,
    mid_energy: 4.0,
    soft: 5.5,
    fading: 5.5,
  }),
})

function round2(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Number(Math.max(0, num).toFixed(2))
}

function defaultLabelForRole(role) {
  if (role === 'intro') return '[Instrumental Intro]'
  if (role === 'outro') return '[Instrumental Outro]'
  return '[Instrumental Break]'
}

function average(values) {
  if (!Array.isArray(values) || values.length === 0) return 0
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

/**
 * Decodes an audio/media file to mono 1kHz 16-bit PCM via FFmpeg and computes
 * normalized per-bin RMS energy without buffering the full PCM stream.
 * Returns null gracefully on any failure so generation is never blocked.
 *
 * @param {string} filePath
 * @param {{ binDurationSecs?: number, sampleRate?: number }} [options]
 * @returns {Promise<{ durationSecs: number, binDurationSecs: number, referenceRms: number, bins: Array<{ start: number, end: number, rms: number, energy: number }> } | null>}
 */
function analyzeAudioEnergy(filePath, { binDurationSecs = 1.0, sampleRate = 1000 } = {}) {
  return new Promise((resolve) => {
    if (!filePath || !fs.existsSync(filePath)) {
      console.warn(`[audioEnergyService] Audio file not found for energy analysis: ${filePath}`)
      resolve(null)
      return
    }

    const safeBinSecs = Number.isFinite(binDurationSecs) && binDurationSecs > 0 ? binDurationSecs : 1.0
    const safeSampleRate = Number.isFinite(sampleRate) && sampleRate >= 100 ? Math.round(sampleRate) : 1000
    const samplesPerBin = Math.max(1, Math.round(safeBinSecs * safeSampleRate))

    const rawBins = []
    let binSumSq = 0
    let binCount = 0
    let totalSamples = 0
    let carryByte = null
    let stderr = ''
    let settled = false

    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }

    const flushBin = () => {
      if (binCount === 0) return
      const startSample = totalSamples - binCount
      const start = round2(startSample / safeSampleRate)
      const end = round2(totalSamples / safeSampleRate)
      const rms = Math.sqrt(binSumSq / binCount) / 32768
      rawBins.push({ start, end, rms })
      binSumSq = 0
      binCount = 0
    }

    let child
    try {
      child = spawn(
        ffmpegPath,
        [
          '-i', filePath,
          '-vn',
          '-ac', '1',
          '-ar', String(safeSampleRate),
          '-f', 's16le',
          '-loglevel', 'error',
          'pipe:1',
        ],
        { windowsHide: true }
      )
    } catch (err) {
      console.warn(`[audioEnergyService] Failed to spawn FFmpeg: ${err.message}`)
      finish(null)
      return
    }

    child.stdout.on('data', (chunk) => {
      let buf = chunk
      if (carryByte !== null) {
        buf = Buffer.concat([carryByte, chunk])
        carryByte = null
      }
      if (buf.length === 0) return
      if (buf.length % 2 === 1) {
        carryByte = Buffer.from([buf[buf.length - 1]])
        buf = buf.subarray(0, buf.length - 1)
      }

      for (let offset = 0; offset < buf.length; offset += 2) {
        const sample = buf.readInt16LE(offset)
        binSumSq += sample * sample
        binCount += 1
        totalSamples += 1
        if (binCount >= samplesPerBin) {
          flushBin()
        }
      }
    })

    child.stderr.on('data', (chunk) => {
      if (stderr.length < 1000) stderr += chunk.toString()
    })

    child.on('error', (err) => {
      console.warn(`[audioEnergyService] FFmpeg process error: ${err.message}`)
      finish(null)
    })

    child.on('close', (code) => {
      if (code !== 0) {
        console.warn(`[audioEnergyService] FFmpeg exited with code ${code}: ${stderr.trim()}`)
        finish(null)
        return
      }

      flushBin()

      if (totalSamples === 0 || rawBins.length === 0) {
        console.warn(`[audioEnergyService] No PCM samples decoded from ${filePath}.`)
        finish(null)
        return
      }

      const durationSecs = round2(totalSamples / safeSampleRate)
      const nonSilentRms = rawBins.map((b) => b.rms).filter((r) => r > 0.002).sort((a, b) => a - b)
      let referenceRms = 0
      if (nonSilentRms.length > 0) {
        const p90Idx = Math.min(nonSilentRms.length - 1, Math.floor(nonSilentRms.length * 0.9))
        referenceRms = nonSilentRms[p90Idx]
      } else {
        referenceRms = rawBins.reduce((max, b) => Math.max(max, b.rms), 0)
      }

      const bins = rawBins.map((b) => ({
        start: b.start,
        end: b.end,
        rms: Number(b.rms.toFixed(6)),
        energy: referenceRms > 0 ? Math.min(1, Number((b.rms / referenceRms).toFixed(3))) : 0,
      }))

      finish({
        durationSecs,
        binDurationSecs: safeBinSecs,
        referenceRms: Number(referenceRms.toFixed(6)),
        bins,
      })
    })
  })
}

/**
 * Classifies the normalized loudness/contour of a time window into an energy label.
 *
 * @param {{ bins?: Array<{ start: number, end: number, energy: number }> } | null} profile
 * @param {number} startTime
 * @param {number} endTime
 * @param {'intro' | 'break' | 'outro'} [roleHint='break']
 */
function classifyWindowEnergy(profile, startTime, endTime, roleHint = 'break') {
  const safeRole = roleHint === 'intro' || roleHint === 'outro' ? roleHint : 'break'
  const bins = Array.isArray(profile?.bins) ? profile.bins : []
  const overlapping = bins.filter((bin) => bin.end > startTime && bin.start < endTime)

  if (overlapping.length === 0) {
    return {
      level: 'mid_energy',
      avgEnergy: 0.5,
      peakEnergy: 0.5,
      label: defaultLabelForRole(safeRole),
    }
  }

  const energies = overlapping.map((b) => Number(b.energy) || 0)
  const avgEnergy = Number(average(energies).toFixed(3))
  const peakEnergy = Number(Math.max(...energies).toFixed(3))
  const thirdCount = Math.max(1, Math.floor(energies.length / 3))
  const firstThirdAvg = average(energies.slice(0, thirdCount))
  const lastThirdAvg = average(energies.slice(-thirdCount))
  const delta = lastThirdAvg - firstThirdAvg
  const duration = Math.max(0, endTime - startTime)

  if (avgEnergy >= 0.65 || (peakEnergy >= 0.85 && avgEnergy >= 0.50)) {
    const label = safeRole === 'intro'
      ? '[Instrumental Intro — High Energy]'
      : safeRole === 'outro'
        ? '[Instrumental Outro — High Energy]'
        : '[Instrumental Drop — High Energy]'
    return { level: 'high_energy', avgEnergy, peakEnergy, label }
  }

  if (delta >= 0.16 && lastThirdAvg >= 0.45 && duration >= 3.5) {
    const label = safeRole === 'intro'
      ? '[Instrumental Intro — Building]'
      : '[Instrumental Buildup]'
    return { level: 'building', avgEnergy, peakEnergy, label }
  }

  if (safeRole === 'outro' && (delta <= -0.14 || avgEnergy < 0.38)) {
    return {
      level: 'fading',
      avgEnergy,
      peakEnergy,
      label: '[Instrumental Outro — Soft]',
    }
  }

  if (avgEnergy < 0.38) {
    const label = safeRole === 'intro'
      ? '[Instrumental Intro — Soft]'
      : safeRole === 'outro'
        ? '[Instrumental Outro — Soft]'
        : '[Instrumental Interlude — Soft]'
    return { level: 'soft', avgEnergy, peakEnergy, label }
  }

  return {
    level: 'mid_energy',
    avgEnergy,
    peakEnergy,
    label: defaultLabelForRole(safeRole),
  }
}

function resolveSliceRole(gap, sliceStart, sliceEnd, totalDuration) {
  if (gap.roleHint !== 'full') return gap.roleHint
  const midpoint = (sliceStart + sliceEnd) / 2
  if (totalDuration > 0 && midpoint <= totalDuration * 0.15) return 'intro'
  if (totalDuration > 0 && midpoint >= totalDuration * 0.85) return 'outro'
  return 'break'
}

function sliceGaps(gaps, { pacingTable, energyProfile, effectiveDuration, scale = 1 }) {
  const slots = []
  let slotIndex = 0

  for (const gap of gaps) {
    let cursor = round2(gap.start)
    const gapEnd = round2(gap.end)
    let safety = 0

    while (cursor < gapEnd && safety < 500) {
      safety += 1
      const probeEnd = Math.min(gapEnd, round2(cursor + 4))
      const probeRole = resolveSliceRole(gap, cursor, probeEnd, effectiveDuration)
      const probeInfo = classifyWindowEnergy(energyProfile, cursor, probeEnd, probeRole)
      const baseTarget = pacingTable[probeInfo.level] || pacingTable.mid_energy
      const targetDuration = Math.max(2.0, baseTarget * scale)
      const remaining = gapEnd - cursor

      let sliceEnd
      if (remaining <= targetDuration * 1.45) {
        sliceEnd = gapEnd
      } else {
        sliceEnd = round2(cursor + targetDuration)
      }

      if (sliceEnd <= cursor) break

      const role = resolveSliceRole(gap, cursor, sliceEnd, effectiveDuration)
      const info = classifyWindowEnergy(energyProfile, cursor, sliceEnd, role)

      slots.push({
        kind: 'instrumental',
        id: `inst_${slotIndex}_${cursor}_${sliceEnd}`,
        start: cursor,
        end: sliceEnd,
        startTime: cursor,
        endTime: sliceEnd,
        text: info.label,
        energyLevel: info.level,
        avgEnergy: info.avgEnergy,
        role,
      })

      slotIndex += 1
      cursor = sliceEnd
    }
  }

  return slots
}

/**
 * Interleaves timed vocal transcription blocks with energy-paced instrumental slots
 * covering intros, drops/breaks, outros, and full pure-instrumental tracks.
 */
function buildInterleavedTimeline(
  vocalSegments,
  {
    durationSecs = 0,
    pacingKey = 'dynamic',
    energyProfile = null,
    gapThresholdSecs = 4.5,
    maxInstrumentalSlots = null,
  } = {}
) {
  const cleanVocals = (Array.isArray(vocalSegments) ? vocalSegments : [])
    .map((seg, idx) => {
      const start = round2(seg?.start ?? seg?.startTime ?? 0)
      const end = Math.max(start, round2(seg?.end ?? seg?.endTime ?? start))
      const text = String(seg?.text ?? seg?.lyrics ?? '').trim()
      return {
        ...seg,
        kind: 'vocal',
        id: seg?.id || `block_${idx}_${start}_${end}`,
        start,
        end,
        startTime: start,
        endTime: end,
        text,
      }
    })
    .filter((seg) => seg.text.length > 0 && !isInstrumentalPlaceholderText(seg.text))
    .sort((a, b) => (a.start - b.start) || (a.end - b.end))

  const profileDuration = Number(energyProfile?.durationSecs)
  const configuredDuration = Number(durationSecs)
  const effectiveDuration = Number.isFinite(profileDuration) && profileDuration > 0
    ? profileDuration
    : Number.isFinite(configuredDuration) && configuredDuration > 0
      ? configuredDuration
      : 0

  const gaps = []
  if (cleanVocals.length === 0) {
    if (effectiveDuration > 0) {
      gaps.push({ start: 0, end: round2(effectiveDuration), roleHint: 'full' })
    }
  } else {
    if (cleanVocals[0].start >= gapThresholdSecs) {
      gaps.push({ start: 0, end: cleanVocals[0].start, roleHint: 'intro' })
    }

    let cursorEnd = cleanVocals[0].end
    for (let i = 1; i < cleanVocals.length; i += 1) {
      const current = cleanVocals[i]
      if (current.start - cursorEnd >= gapThresholdSecs) {
        gaps.push({ start: cursorEnd, end: current.start, roleHint: 'break' })
      }
      if (current.end > cursorEnd) {
        cursorEnd = current.end
      }
    }

    if (effectiveDuration > 0 && effectiveDuration - cursorEnd >= gapThresholdSecs) {
      gaps.push({ start: cursorEnd, end: round2(effectiveDuration), roleHint: 'outro' })
    }
  }

  if (gaps.length === 0) {
    return cleanVocals
  }

  const pacingTable = TARGET_SLICE_SECS[pacingKey] || TARGET_SLICE_SECS.dynamic
  const envCap = Number(process.env.MAX_INSTRUMENTAL_SCENES)
  const explicitCap = Number.isFinite(maxInstrumentalSlots) && maxInstrumentalSlots > 0
    ? Math.floor(maxInstrumentalSlots)
    : null
  const defaultCap = Number.isInteger(envCap) && envCap > 0
    ? envCap
    : (cleanVocals.length === 0 ? 24 : 18)
  const budgetCap = explicitCap || defaultCap

  let instrumentalSlots = sliceGaps(gaps, { pacingTable, energyProfile, effectiveDuration, scale: 1 })
  if (instrumentalSlots.length > budgetCap) {
    const scale = instrumentalSlots.length / budgetCap
    instrumentalSlots = sliceGaps(gaps, { pacingTable, energyProfile, effectiveDuration, scale })
    // Guard against rounding nudging 1-2 slots over budget
    let extraScale = scale
    while (instrumentalSlots.length > budgetCap && extraScale < 20) {
      extraScale *= 1.12
      instrumentalSlots = sliceGaps(gaps, { pacingTable, energyProfile, effectiveDuration, scale: extraScale })
    }
  }

  return [...cleanVocals, ...instrumentalSlots].sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start
    if (a.kind !== b.kind) return a.kind === 'instrumental' ? -1 : 1
    return a.end - b.end
  })
}

module.exports = {
  analyzeAudioEnergy,
  classifyWindowEnergy,
  buildInterleavedTimeline,
}
