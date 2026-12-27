const fs = require('fs')
const { spawn } = require('child_process')
const ffmpegPath = require('ffmpeg-static')

const SAMPLE_RATE = 22050
const FFT_SIZE = 1024
const HOP_SIZE = 256
const HALF_FFT = FFT_SIZE / 2
const MIN_BPM = 65
const MAX_BPM = 195
const CLAMP_MIN_BPM = 60
const CLAMP_MAX_BPM = 200

const HANN_WINDOW = new Float32Array(FFT_SIZE)
for (let i = 0; i < FFT_SIZE; i += 1) {
  HANN_WINDOW[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)))
}

const BIT_REVERSAL = new Uint16Array(FFT_SIZE)
const FFT_BITS = Math.log2(FFT_SIZE)
for (let i = 0; i < FFT_SIZE; i += 1) {
  let rev = 0
  let x = i
  for (let b = 0; b < FFT_BITS; b += 1) {
    rev = (rev << 1) | (x & 1)
    x >>= 1
  }
  BIT_REVERSAL[i] = rev
}

const COS_TABLE = new Float32Array(HALF_FFT)
const SIN_TABLE = new Float32Array(HALF_FFT)
for (let i = 0; i < HALF_FFT; i += 1) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE
  COS_TABLE[i] = Math.cos(angle)
  SIN_TABLE[i] = Math.sin(angle)
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function round1(value) {
  return Math.round(value * 10) / 10
}

function percentile(values, ratio) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * ratio)))
  return sorted[idx]
}

function fftInPlace(re, im) {
  for (let i = 0; i < FFT_SIZE; i += 1) {
    const j = BIT_REVERSAL[i]
    if (j > i) {
      const tmpRe = re[i]
      re[i] = re[j]
      re[j] = tmpRe
      const tmpIm = im[i]
      im[i] = im[j]
      im[j] = tmpIm
    }
  }

  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1
    const step = FFT_SIZE / size
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let k = 0; k < half; k += 1) {
        const twIdx = k * step
        const cos = COS_TABLE[twIdx]
        const sin = SIN_TABLE[twIdx]
        const even = start + k
        const odd = even + half
        const oddRe = re[odd]
        const oddIm = im[odd]
        const tRe = oddRe * cos - oddIm * sin
        const tIm = oddRe * sin + oddIm * cos
        re[odd] = re[even] - tRe
        im[odd] = im[even] - tIm
        re[even] += tRe
        im[even] += tIm
      }
    }
  }
}

function computeLocalMean(values, radius) {
  const n = values.length
  const prefix = new Float64Array(n + 1)
  for (let i = 0; i < n; i += 1) prefix[i + 1] = prefix[i] + values[i]
  const out = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const lo = Math.max(0, i - radius)
    const hi = Math.min(n - 1, i + radius)
    out[i] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1)
  }
  return out
}

function computeLocalStats(values, radius) {
  const n = values.length
  const sum = new Float64Array(n + 1)
  const sumSq = new Float64Array(n + 1)
  for (let i = 0; i < n; i += 1) {
    const v = values[i]
    sum[i + 1] = sum[i] + v
    sumSq[i + 1] = sumSq[i] + v * v
  }
  const mean = new Float32Array(n)
  const std = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const lo = Math.max(0, i - radius)
    const hi = Math.min(n - 1, i + radius)
    const count = hi - lo + 1
    const m = (sum[hi + 1] - sum[lo]) / count
    const variance = Math.max(0, (sumSq[hi + 1] - sumSq[lo]) / count - m * m)
    mean[i] = m
    std[i] = Math.sqrt(variance)
  }
  return { mean, std }
}

function frameToTimeMs(frameIndex, sampleRate) {
  return Math.round(((frameIndex * HOP_SIZE + FFT_SIZE * 0.45) / sampleRate) * 1000)
}

function timeMsToFrame(timeMs, sampleRate) {
  return (timeMs * sampleRate) / 1000 / HOP_SIZE - (FFT_SIZE * 0.45) / HOP_SIZE
}

function maxNearFrame(values, framePos) {
  const center = Math.round(framePos)
  let best = 0
  for (let d = -1; d <= 1; d += 1) {
    const idx = center + d
    if (idx >= 0 && idx < values.length && values[idx] > best) best = values[idx]
  }
  return best
}

function estimateTempoAndGrid(normFlux, durationMs, sampleRate) {
  const n = normFlux.length
  const frameRate = sampleRate / HOP_SIZE
  const minLag = Math.max(2, Math.floor((frameRate * 60) / MAX_BPM))
  const maxLag = Math.ceil((frameRate * 60) / MIN_BPM)

  if (n < minLag + 4) {
    return { bpm: 120, beatOffsetMs: 0, downbeatParity: 0 }
  }

  let totalEnergy = 0
  for (let i = 0; i < n; i += 1) totalEnergy += normFlux[i]
  if (totalEnergy <= 1e-6) {
    return { bpm: 100, beatOffsetMs: 0, downbeatParity: 0 }
  }

  const maxNeededLag = Math.min(n - 2, maxLag * 2)
  const ac = new Float64Array(maxNeededLag + 1)
  for (let lag = Math.max(2, Math.floor(minLag / 2)); lag <= maxNeededLag; lag += 1) {
    let sum = 0
    const count = n - lag
    for (let t = 0; t < count; t += 1) sum += normFlux[t] * normFlux[t + lag]
    ac[lag] = count > 0 ? sum / count : 0
  }

  let bestLag = Math.round((frameRate * 60) / 120)
  let bestScore = -1
  for (let lag = minLag; lag <= Math.min(maxLag, maxNeededLag); lag += 1) {
    const candidateBpm = (frameRate * 60) / lag
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(candidateBpm / 120) / 0.58, 2))
    const dblLag = lag * 2
    const halfLag = Math.round(lag / 2)
    const dbl = dblLag <= maxNeededLag ? ac[dblLag] : 0
    const half = halfLag >= 2 && halfLag <= maxNeededLag ? ac[halfLag] : 0
    const score = (ac[lag] + 0.5 * dbl + 0.35 * half) * prior
    if (score > bestScore) {
      bestScore = score
      bestLag = lag
    }
  }

  // Refine winning lag with parabolic interpolation on raw autocorrelation
  let refinedLag = bestLag
  if (bestLag > 2 && bestLag < maxNeededLag) {
    const y0 = ac[bestLag - 1]
    const y1 = ac[bestLag]
    const y2 = ac[bestLag + 1]
    const denom = 2 * (y0 - 2 * y1 + y2)
    if (Math.abs(denom) > 1e-12) {
      const shift = clamp((y0 - y2) / denom, -0.5, 0.5)
      refinedLag = bestLag + shift
    }
  }

  const bpm = clamp(round1((frameRate * 60) / refinedLag), CLAMP_MIN_BPM, CLAMP_MAX_BPM)
  const beatMs = 60000 / bpm

  let bestOffsetMs = 0
  let bestPhaseScore = -1
  for (let offsetMs = 0; offsetMs < beatMs; offsetMs += 5) {
    let score = 0
    for (let tMs = offsetMs; tMs < durationMs; tMs += beatMs) {
      const fBeat = timeMsToFrame(tMs, sampleRate)
      if (fBeat >= 0 && fBeat < n) score += maxNearFrame(normFlux, fBeat)
      const fHalf = timeMsToFrame(tMs + beatMs * 0.5, sampleRate)
      if (fHalf >= 0 && fHalf < n) score += 0.35 * maxNearFrame(normFlux, fHalf)
    }
    if (score > bestPhaseScore) {
      bestPhaseScore = score
      bestOffsetMs = offsetMs
    }
  }

  // Decide whether even beats (0, 2, ...) or odd beats (1, 3, ...) carry stronger downbeats
  let evenScore = 0
  let oddScore = 0
  let beatIndex = 0
  for (let tMs = bestOffsetMs; tMs < durationMs; tMs += beatMs) {
    const fBeat = timeMsToFrame(tMs, sampleRate)
    const val = fBeat >= 0 && fBeat < n ? maxNearFrame(normFlux, fBeat) : 0
    if (beatIndex % 2 === 0) evenScore += val
    else oddScore += val
    beatIndex += 1
  }

  return {
    bpm,
    beatOffsetMs: Math.round(bestOffsetMs),
    downbeatParity: oddScore > evenScore * 1.05 ? 1 : 0,
  }
}

function classifyGridAlignment(timeMs, beatOffsetMs, beatMs, downbeatParity) {
  const rel = (timeMs - beatOffsetMs) / beatMs
  const nearestBeat = Math.round(rel)
  const beatDist = Math.abs(timeMs - (beatOffsetMs + nearestBeat * beatMs))
  if (beatDist <= 32) {
    const isDownbeat = ((nearestBeat % 2) + 2) % 2 === downbeatParity
    return {
      gridRank: isDownbeat ? 0 : 1,
      gridMs: Math.round(beatOffsetMs + nearestBeat * beatMs),
      distanceMs: beatDist,
    }
  }

  const nearestHalf = Math.round(rel * 2) / 2
  const halfMs = beatOffsetMs + nearestHalf * beatMs
  const halfDist = Math.abs(timeMs - halfMs)
  if (halfDist <= 28) {
    return { gridRank: 2, gridMs: Math.round(halfMs), distanceMs: halfDist }
  }

  const nearestQuarter = Math.round(rel * 4) / 4
  const quarterMs = beatOffsetMs + nearestQuarter * beatMs
  const quarterDist = Math.abs(timeMs - quarterMs)
  if (quarterDist <= 24) {
    return { gridRank: 3, gridMs: Math.round(quarterMs), distanceMs: quarterDist }
  }

  return { gridRank: 4, gridMs: timeMs, distanceMs: beatDist }
}

function getDominantBand(low, mid, highMid, high) {
  let band = 'mid'
  let max = mid
  if (low > max) { band = 'low'; max = low }
  if (highMid > max) { band = 'highMid'; max = highMid }
  if (high > max) { band = 'high' }
  return band
}

function createStreamAnalyzer(sampleRate = SAMPLE_RATE) {
  const safeRate = Number.isFinite(sampleRate) && sampleRate >= 4000 ? Math.round(sampleRate) : SAMPLE_RATE
  const frameBuffer = new Float32Array(FFT_SIZE)
  const re = new Float32Array(FFT_SIZE)
  const im = new Float32Array(FFT_SIZE)
  const prevLogMag = new Float32Array(HALF_FFT)
  const logMag = new Float32Array(HALF_FFT)

  const lowFlux = []
  const midFlux = []
  const highMidFlux = []
  const highFlux = []
  const onsetEnv = []
  const rms = []
  const centroid = []

  const binHz = safeRate / FFT_SIZE
  const lowEnd = Math.min(HALF_FFT - 1, Math.max(2, Math.round(240 / binHz)))
  const midEnd = Math.min(HALF_FFT - 1, Math.max(lowEnd + 1, Math.round(2000 / binHz)))
  const highMidEnd = Math.min(HALF_FFT - 1, Math.max(midEnd + 1, Math.round(5000 / binHz)))
  const highEnd = Math.min(HALF_FFT - 1, Math.max(highMidEnd + 1, Math.round(10000 / binHz)))
  const centStart = Math.min(HALF_FFT - 1, Math.max(1, Math.round(85 / binHz)))
  const centEnd = Math.min(HALF_FFT - 1, Math.max(centStart + 1, Math.round(5400 / binHz)))
  const logCentStart = Math.log(centStart)
  const logCentSpan = Math.max(0.001, Math.log(centEnd) - logCentStart)

  let buffered = 0
  let totalSamples = 0
  let hasPrevFrame = false

  function processFrame() {
    let sumSq = 0
    for (let i = 0; i < FFT_SIZE; i += 1) {
      const sample = frameBuffer[i]
      sumSq += sample * sample
      re[i] = sample * HANN_WINDOW[i]
      im[i] = 0
    }
    const frameRms = Math.sqrt(sumSq / FFT_SIZE)
    fftInPlace(re, im)

    let fLow = 0
    let fMid = 0
    let fHighMid = 0
    let fHigh = 0
    let centWeighted = 0
    let centTotal = 0

    for (let k = 1; k < HALF_FFT; k += 1) {
      const mag = Math.hypot(re[k], im[k]) / FFT_SIZE
      const lm = Math.log1p(10 * mag)
      logMag[k] = lm
      if (hasPrevFrame) {
        const diff = lm - prevLogMag[k]
        if (diff > 0) {
          if (k >= 2 && k <= lowEnd) fLow += diff
          else if (k > lowEnd && k <= midEnd) fMid += diff
          else if (k > midEnd && k <= highMidEnd) fHighMid += diff
          else if (k > highMidEnd && k <= highEnd) fHigh += diff
        }
      }
      if (k >= centStart && k <= centEnd) {
        const power = mag * mag
        centWeighted += power * ((Math.log(k) - logCentStart) / logCentSpan)
        centTotal += power
      }
      prevLogMag[k] = lm
    }

    hasPrevFrame = true
    lowFlux.push(fLow)
    midFlux.push(fMid)
    highMidFlux.push(fHighMid)
    highFlux.push(fHigh)
    onsetEnv.push(0.30 * fLow + 0.35 * fMid + 0.22 * fHighMid + 0.13 * fHigh)
    rms.push(frameRms)
    centroid.push(centTotal > 1e-12 ? clamp(centWeighted / centTotal, 0, 1) : 0.5)
  }

  function pushSample(normalizedSample) {
    frameBuffer[buffered] = normalizedSample
    buffered += 1
    totalSamples += 1
    if (buffered >= FFT_SIZE) {
      processFrame()
      frameBuffer.copyWithin(0, HOP_SIZE)
      buffered = FFT_SIZE - HOP_SIZE
    }
  }

  function pushInt16Chunk(buffer, carryRef) {
    let buf = buffer
    if (carryRef.byte !== null) {
      buf = Buffer.concat([carryRef.byte, buffer])
      carryRef.byte = null
    }
    if (!buf.length) return
    if (buf.length % 2 === 1) {
      carryRef.byte = Buffer.from([buf[buf.length - 1]])
      buf = buf.subarray(0, buf.length - 1)
    }
    for (let offset = 0; offset < buf.length; offset += 2) {
      pushSample(buf.readInt16LE(offset) / 32768)
    }
  }

  function finish() {
    if (totalSamples === 0 || onsetEnv.length === 0) return null
    const durationMs = Math.max(1000, Math.round((totalSamples / safeRate) * 1000))
    const frameCount = onsetEnv.length
    const frameRate = safeRate / HOP_SIZE

    const nonSilentRms = rms.filter((value) => value > 0.002)
    const p90Rms = nonSilentRms.length > 0
      ? percentile(nonSilentRms, 0.9)
      : Math.max(...rms, 0)
    const energy = rms.map((value) => (p90Rms > 0 ? clamp(value / p90Rms, 0, 1) : 0))

    // Subtract local moving mean and half-wave rectify
    const fluxMeanRadius = Math.max(4, Math.round(0.45 * frameRate))
    const localFluxMean = computeLocalMean(onsetEnv, fluxMeanRadius)
    const normFlux = new Float32Array(frameCount)
    for (let t = 0; t < frameCount; t += 1) {
      normFlux[t] = Math.max(0, onsetEnv[t] - localFluxMean[t])
    }

    const { bpm, beatOffsetMs, downbeatParity } = estimateTempoAndGrid(normFlux, durationMs, safeRate)
    const beatMs = 60000 / bpm

    // Adaptive peak picking
    const peakRadius = Math.max(3, Math.round(0.4 * frameRate))
    const { mean: peakMean, std: peakStd } = computeLocalStats(normFlux, peakRadius)
    const rmsGate = p90Rms * 0.035

    const rawPeaks = []
    for (let t = 3; t < frameCount - 3; t += 1) {
      const value = normFlux[t]
      if (value <= 1e-5) continue
      if (rms[t] < rmsGate && rms[Math.min(frameCount - 1, t + 1)] < rmsGate) continue
      const threshold = peakMean[t] + 0.45 * peakStd[t]
      if (value <= threshold) continue
      let isMax = true
      for (let d = -3; d <= 3; d += 1) {
        if (d === 0) continue
        if (normFlux[t + d] > value || (d < 0 && normFlux[t + d] === value)) {
          isMax = false
          break
        }
      }
      if (!isMax) continue
      rawPeaks.push({ frame: t, flux: value })
    }

    const refPeakFlux = percentile(rawPeaks.map((p) => p.flux), 0.95) || 1
    const refLowFlux = percentile(rawPeaks.map((p) => lowFlux[p.frame]), 0.9) || 1
    const refMidFlux = percentile(rawPeaks.map((p) => midFlux[p.frame]), 0.9) || 1
    const refHighFlux = percentile(rawPeaks.map((p) => highFlux[p.frame]), 0.9) || 1

    const peakStrengthByFrame = new Map()
    for (const peak of rawPeaks) {
      const t = peak.frame
      const relFlux = clamp(peak.flux / refPeakFlux, 0, 1)
      const localEnergy = Math.max(energy[t], energy[Math.min(frameCount - 1, t + 1)])
      peakStrengthByFrame.set(t, clamp(0.72 * relFlux + 0.28 * localEnergy, 0, 1))
    }

    const maxSustainFrames = Math.round((2800 / 1000) * frameRate)
    const onsets = []
    for (const peak of rawPeaks) {
      const t = peak.frame
      const rawTimeMs = clamp(frameToTimeMs(t, safeRate), 0, durationMs - 1)
      const strength = peakStrengthByFrame.get(t)
      const alignment = classifyGridAlignment(rawTimeMs, beatOffsetMs, beatMs, downbeatParity)
      const snappedMs = alignment.gridRank <= 3 && alignment.distanceMs <= 28
        ? Math.round(rawTimeMs + (alignment.gridMs - rawTimeMs) * 0.6)
        : rawTimeMs
      const timeMs = clamp(snappedMs, 0, durationMs - 1)

      const localRmsPeak = Math.max(
        rms[t],
        rms[Math.min(frameCount - 1, t + 1)],
        rms[Math.min(frameCount - 1, t + 2)]
      )
      const sustainThreshold = localRmsPeak * 0.55
      let endFrame = t
      for (let k = t + 2; k < Math.min(frameCount, t + maxSustainFrames); k += 1) {
        if (rms[k] < sustainThreshold) break
        const interruptStrength = peakStrengthByFrame.get(k) || 0
        if (interruptStrength >= 0.42) break
        endFrame = k
      }
      const sustainMs = Math.max(0, Math.round(((endFrame - t) * HOP_SIZE * 1000) / safeRate))

      const relLow = lowFlux[t] / refLowFlux
      const relMid = midFlux[t] / refMidFlux
      const relHigh = highFlux[t] / refHighFlux
      const localEnergy = Math.max(energy[t], energy[Math.min(frameCount - 1, t + 1)])
      const isBigImpact = relLow >= 0.65 && (relMid >= 0.55 || relHigh >= 0.55) && localEnergy >= 0.72

      onsets.push({
        timeMs,
        rawTimeMs,
        strength: Number(strength.toFixed(3)),
        energy: Number(localEnergy.toFixed(3)),
        centroid: Number(centroid[t].toFixed(3)),
        dominantBand: getDominantBand(lowFlux[t], midFlux[t], highMidFlux[t], highFlux[t]),
        gridRank: alignment.gridRank,
        isBigImpact,
        sustainMs,
      })
    }

    // Build compact ~0.5s energy contour for density/duration stats
    const binFrames = Math.max(1, Math.round(0.5 * frameRate))
    const energyContour = []
    for (let start = 0; start < frameCount; start += binFrames) {
      const end = Math.min(frameCount, start + binFrames)
      let sum = 0
      let centSum = 0
      for (let i = start; i < end; i += 1) {
        sum += energy[i]
        centSum += centroid[i]
      }
      energyContour.push({
        timeMs: clamp(frameToTimeMs(start, safeRate), 0, durationMs),
        endMs: clamp(frameToTimeMs(end, safeRate), 0, durationMs),
        energy: Number((sum / (end - start)).toFixed(3)),
        centroid: Number((centSum / (end - start)).toFixed(3)),
      })
    }

    return {
      durationMs,
      bpm,
      beatOffsetMs,
      downbeatParity,
      onsets,
      energyContour,
      p90Rms: Number(p90Rms.toFixed(6)),
    }
  }

  return { pushSample, pushInt16Chunk, finish }
}

function analyzePcmSamples(samples, sampleRate = SAMPLE_RATE) {
  const analyzer = createStreamAnalyzer(sampleRate)
  for (let i = 0; i < samples.length; i += 1) {
    analyzer.pushSample(Number(samples[i]) || 0)
  }
  return analyzer.finish()
}

function analyzeAudioBeats(filePath, { sampleRate = SAMPLE_RATE } = {}) {
  return new Promise((resolve) => {
    if (!filePath || !fs.existsSync(filePath)) {
      console.warn(`[audioBeatAnalysisService] Audio file not found: ${filePath}`)
      resolve(null)
      return
    }

    const safeRate = Number.isFinite(sampleRate) && sampleRate >= 4000 ? Math.round(sampleRate) : SAMPLE_RATE
    const analyzer = createStreamAnalyzer(safeRate)
    const carryRef = { byte: null }
    let stderr = ''
    let settled = false

    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }

    let child
    try {
      child = spawn(
        ffmpegPath,
        [
          '-i', filePath,
          '-vn',
          '-ac', '1',
          '-ar', String(safeRate),
          '-f', 's16le',
          '-loglevel', 'error',
          'pipe:1',
        ],
        { windowsHide: true }
      )
    } catch (err) {
      console.warn(`[audioBeatAnalysisService] Failed to spawn FFmpeg: ${err.message}`)
      finish(null)
      return
    }

    child.stdout.on('data', (chunk) => {
      analyzer.pushInt16Chunk(chunk, carryRef)
    })

    child.stderr.on('data', (chunk) => {
      if (stderr.length < 1000) stderr += chunk.toString()
    })

    child.on('error', (err) => {
      console.warn(`[audioBeatAnalysisService] FFmpeg process error: ${err.message}`)
      finish(null)
    })

    child.on('close', (code) => {
      if (code !== 0) {
        console.warn(`[audioBeatAnalysisService] FFmpeg exited with code ${code}: ${stderr.trim()}`)
        finish(null)
        return
      }
      finish(analyzer.finish())
    })
  })
}

module.exports = {
  SAMPLE_RATE,
  FFT_SIZE,
  HOP_SIZE,
  analyzeAudioBeats,
  analyzePcmSamples,
  createStreamAnalyzer,
  estimateTempoAndGrid,
}
