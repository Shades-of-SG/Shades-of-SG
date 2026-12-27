const fs = require('fs')
const os = require('os')
const path = require('path')
const { analyzeAudioBeats, analyzePcmSamples } = require('../services/audioBeatAnalysisService')

const createdFiles = []

function writeMonoWav(samples, sampleRate = 22050) {
  const numSamples = samples.length
  const byteRate = sampleRate * 2
  const dataSize = numSamples * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(byteRate, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2)
  }
  const filePath = path.join(os.tmpdir(), `shades-beat-test-${Date.now()}-${Math.random().toString(16).slice(2)}.wav`)
  fs.writeFileSync(filePath, buffer)
  createdFiles.push(filePath)
  return filePath
}

function synthesizeClickTrack({ bpm, durationSecs = 16, sampleRate = 22050, silenceRange = null, sustainAtSecs = [] }) {
  const totalSamples = Math.round(durationSecs * sampleRate)
  const samples = new Float32Array(totalSamples)
  const beatSecs = 60 / bpm

  for (let t = 0.5; t < durationSecs - 0.3; t += beatSecs) {
    if (silenceRange && t >= silenceRange[0] && t <= silenceRange[1]) continue
    const startIdx = Math.round(t * sampleRate)
    const isSustain = sustainAtSecs.some((s) => Math.abs(s - t) < 0.05)
    const hitLen = Math.round((isSustain ? 0.95 : 0.09) * sampleRate)
    const beatNum = Math.round((t - 0.5) / beatSecs)
    const freq = beatNum % 2 === 0 ? 110 : 440
    for (let i = 0; i < hitLen && startIdx + i < totalSamples; i += 1) {
      const env = isSustain
        ? Math.min(1, i / (0.005 * sampleRate)) * (i < 0.85 * sampleRate ? 0.82 : Math.max(0, 1 - (i - 0.85 * sampleRate) / (0.1 * sampleRate)))
        : Math.exp(-i / (0.022 * sampleRate))
      const tone = Math.sin((2 * Math.PI * freq * i) / sampleRate)
      const harmonic = 0.4 * Math.sin((2 * Math.PI * freq * 3 * i) / sampleRate)
      samples[startIdx + i] += (tone + harmonic) * env * 0.72
    }
  }
  return samples
}

afterAll(() => {
  for (const file of createdFiles) {
    if (fs.existsSync(file)) fs.unlinkSync(file)
  }
})

test.each([80, 120, 140])('detects %i BPM accurately via FFmpeg WAV decoding with aligned onsets', async (targetBpm) => {
  const samples = synthesizeClickTrack({ bpm: targetBpm, durationSecs: 16 })
  const wavPath = writeMonoWav(samples)
  const analysis = await analyzeAudioBeats(wavPath)

  expect(analysis).not.toBeNull()
  expect(Math.abs(analysis.bpm - targetBpm)).toBeLessThanOrEqual(2)
  expect(analysis.onsets.length).toBeGreaterThan(8)

  const beatMs = 60000 / targetBpm
  const alignedCount = analysis.onsets.filter((onset) => {
    const rel = (onset.timeMs - 500) / beatMs
    const distMs = Math.abs((rel - Math.round(rel)) * beatMs)
    return distMs <= 25
  }).length
  expect(alignedCount / analysis.onsets.length).toBeGreaterThanOrEqual(0.85)
})

test('detects sustained tones and produces zero onsets during pure silence', async () => {
  const samples = synthesizeClickTrack({
    bpm: 120,
    durationSecs: 16,
    silenceRange: [7.0, 10.5],
    sustainAtSecs: [3.0, 12.0],
  })
  const wavPath = writeMonoWav(samples)
  const analysis = await analyzeAudioBeats(wavPath)

  expect(analysis).not.toBeNull()
  const silentOnsets = analysis.onsets.filter((onset) => onset.timeMs > 7400 && onset.timeMs < 10300)
  expect(silentOnsets).toHaveLength(0)

  const sustainHits = analysis.onsets.filter((onset) => Math.abs(onset.timeMs - 3000) < 60 || Math.abs(onset.timeMs - 12000) < 60)
  expect(sustainHits.length).toBeGreaterThanOrEqual(1)
  expect(Math.max(...sustainHits.map((onset) => onset.sustainMs))).toBeGreaterThanOrEqual(450)
})

test('analyzePcmSamples works directly and missing file returns null gracefully', async () => {
  const samples = synthesizeClickTrack({ bpm: 120, durationSecs: 8 })
  const pcmResult = analyzePcmSamples(samples, 22050)
  expect(pcmResult).not.toBeNull()
  expect(Math.abs(pcmResult.bpm - 120)).toBeLessThanOrEqual(2)

  await expect(analyzeAudioBeats('/nonexistent/does-not-exist.wav')).resolves.toBeNull()
})

test('power-weighted spectral centroid separates low and high tones and populates energyContour bins', () => {
  const sampleRate = 22050
  const durationSecs = 8
  const totalSamples = durationSecs * sampleRate
  const samples = new Float32Array(totalSamples)
  const beatSecs = 0.5

  for (let idx = 0; idx < 14; idx += 1) {
    const startIdx = Math.round((0.5 + idx * beatSecs) * sampleRate)
    const freq = idx % 2 === 0 ? 110 : 2200
    const hitLen = Math.round(0.18 * sampleRate)
    for (let i = 0; i < hitLen && startIdx + i < totalSamples; i += 1) {
      const env = Math.exp(-i / (0.06 * sampleRate))
      samples[startIdx + i] += Math.sin((2 * Math.PI * freq * i) / sampleRate) * env * 0.8
    }
  }

  const analysis = analyzePcmSamples(samples, sampleRate)
  expect(analysis).not.toBeNull()
  const lowOnsets = analysis.onsets.filter((onset) => {
    const beatIndex = Math.round((onset.timeMs - 500) / 500)
    return beatIndex >= 0 && beatIndex % 2 === 0
  })
  const highOnsets = analysis.onsets.filter((onset) => {
    const beatIndex = Math.round((onset.timeMs - 500) / 500)
    return beatIndex >= 0 && beatIndex % 2 === 1
  })
  expect(lowOnsets.length).toBeGreaterThanOrEqual(3)
  expect(highOnsets.length).toBeGreaterThanOrEqual(3)
  for (const onset of lowOnsets) expect(onset.centroid).toBeLessThan(0.35)
  for (const onset of highOnsets) expect(onset.centroid).toBeGreaterThan(0.65)

  expect(analysis.energyContour.length).toBeGreaterThan(0)
  for (const bin of analysis.energyContour) {
    expect(Number.isFinite(bin.centroid)).toBe(true)
    expect(bin.centroid).toBeGreaterThanOrEqual(0)
    expect(bin.centroid).toBeLessThanOrEqual(1)
  }
})
