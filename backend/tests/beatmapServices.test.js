/**
 * Owner: Ferlyn
 * Feature: Rhythm Game Beatmap Services
 */
const { normalizeBeatmap, parseAndNormalizeBeatmap } = require('../services/beatmapValidator')
const { generateFallbackBeatmap } = require('../services/fallbackBeatmapGenerator')
const {
  buildOriginalBeatmap,
  classifyOriginalDifficulty,
  generateBeatmap,
  generateBeatmapSuite,
} = require('../services/beatmapGenerator')

const options = { difficulty: 'MEDIUM', durationMs: 10000 }

function makeSyntheticAnalysis({ bpm, durationMs = 60000, subdivideHalfBeats = false, energy = 0.72 }) {
  const beatMs = 60000 / bpm
  const stepMs = subdivideHalfBeats ? beatMs * 0.5 : beatMs
  const onsets = []
  let idx = 0
  for (let t = 500; t < durationMs - 500; t += stepMs) {
    const isWhole = !subdivideHalfBeats || idx % 2 === 0
    const isDown = isWhole && (subdivideHalfBeats ? idx % 4 === 0 : idx % 2 === 0)
    onsets.push({
      timeMs: Math.round(t),
      rawTimeMs: Math.round(t),
      strength: isDown ? 0.9 : (isWhole ? 0.68 : 0.44),
      energy,
      centroid: 0.15 + ((idx % 4) * 0.23),
      dominantBand: isDown ? 'low' : 'mid',
      gridRank: isDown ? 0 : (isWhole ? 1 : 2),
      isBigImpact: isDown && energy >= 0.72,
      sustainMs: isDown && idx % 8 === 0 ? 750 : 0,
    })
    idx += 1
  }
  const energyContour = []
  for (let t = 0; t < durationMs; t += 500) {
    energyContour.push({ timeMs: t, endMs: Math.min(durationMs, t + 500), energy })
  }
  return {
    durationMs,
    bpm,
    beatOffsetMs: Math.round(500 % beatMs),
    downbeatParity: 0,
    onsets,
    energyContour,
    p90Rms: 0.2,
  }
}

test('normalizes a valid hold note with integer milliseconds', () => {
  const result = normalizeBeatmap({ notes: [{ lane: 2, startMs: 1000, endMs: 2200, type: 'hold' }] }, options)
  expect(result.notes[0]).toMatchObject({ durationMs: 1200, endMs: 2200, lane: 2, type: 'hold' })
})

test.each([
  [[{ lane: 4, startMs: 1000, type: 'tap' }], 'invalid lane'],
  [[{ lane: 0, startMs: -1, type: 'tap' }], 'invalid timestamp'],
  [[{ lane: 0, startMs: 10001, type: 'tap' }], 'invalid timestamp'],
  [[{ lane: 0, startMs: 1000, endMs: 1200, type: 'hold' }], 'invalid hold duration'],
  [[{ lane: 0, startMs: 1000, endMs: 2200, type: 'hold' }, { lane: 0, startMs: 1500, type: 'tap' }], 'Overlapping'],
])('rejects unsafe note data', (notes, message) => {
  expect(() => normalizeBeatmap({ notes }, options)).toThrow(message)
})

test('rejects malformed AI JSON', () => {
  expect(() => parseAndNormalizeBeatmap('{not-json', options)).toThrow('Malformed')
})

test.each([
  [{ difficulty: 'HARD', notes: [{ lane: 0, startMs: 1000, type: 'tap' }] }, 'does not match'],
  [{ bpm: 500, notes: [{ lane: 0, startMs: 1000, type: 'tap' }] }, 'BPM'],
  [{ offsetMs: 9000, notes: [{ lane: 0, startMs: 1000, type: 'tap' }] }, 'offset'],
])('rejects invalid beatmap metadata', (beatmap, message) => {
  expect(() => normalizeBeatmap(beatmap, options)).toThrow(message)
})

test('fallback generation is deterministic and includes valid holds', () => {
  const input = { songId: '2d160809-91e3-41a9-91c1-a260e2593598', difficulty: 'HARD', durationMs: 120000 }
  const first = generateFallbackBeatmap(input)
  const second = generateFallbackBeatmap(input)
  expect(first).toEqual(second)
  expect(first.notes.some((note) => note.type === 'hold')).toBe(true)
})

test('classifies slow, mid, and fast original charts into EASY, MEDIUM, and HARD', () => {
  const slow = makeSyntheticAnalysis({ bpm: 80, energy: 0.4 })
  const mid = makeSyntheticAnalysis({ bpm: 115, energy: 0.65 })
  const fast = makeSyntheticAnalysis({ bpm: 145, subdivideHalfBeats: true, energy: 0.85 })

  expect(classifyOriginalDifficulty(buildOriginalBeatmap(slow, { durationSecs: 60 }).notes, slow)).toBe('EASY')
  expect(classifyOriginalDifficulty(buildOriginalBeatmap(mid, { durationSecs: 60 }).notes, mid)).toBe('MEDIUM')
  expect(classifyOriginalDifficulty(buildOriginalBeatmap(fast, { durationSecs: 60 }).notes, fast)).toBe('HARD')
})

test('generateBeatmapSuite derives 3 tiers on the same real BPM with progressive density', async () => {
  const song = { id: 'audio-suite-song', title: 'Fast Track', durationSecs: 60, audioUrl: 'https://example.com/song.mp3' }
  const fast = makeSyntheticAnalysis({ bpm: 145, subdivideHalfBeats: true, energy: 0.85 })
  const suite = await generateBeatmapSuite(song, { analyzeSongAudio: async () => fast })

  expect(suite.source).toBe('AUDIO')
  expect(suite.bpm).toBe(145)
  expect(suite.originalDifficulty).toBe('HARD')
  expect(suite.beatmaps.EASY.bpm).toBe(145)
  expect(suite.beatmaps.MEDIUM.bpm).toBe(145)
  expect(suite.beatmaps.HARD.bpm).toBe(145)
  expect(suite.beatmaps.EASY.notes.length).toBeLessThan(suite.beatmaps.MEDIUM.notes.length)
  expect(suite.beatmaps.MEDIUM.notes.length).toBeLessThan(suite.beatmaps.HARD.notes.length)

  const single = await generateBeatmap(song, 'HARD', { analyzeSongAudio: async () => fast })
  expect(single.source).toBe('AUDIO')
  expect(single.isOriginalPace).toBe(true)
})

test('missing audioUrl falls back gracefully across all difficulties', async () => {
  const song = { id: 'no-audio-song', title: 'Silent', durationSecs: 30 }
  const generated = await generateBeatmap(song, 'MEDIUM')
  expect(generated.source).toBe('FALLBACK')
  expect(generated.beatmap.notes.length).toBeGreaterThan(0)
  const lastNoteMs = Math.max(...generated.beatmap.notes.map((note) => note.endMs || note.startMs))
  expect(lastNoteMs).toBeGreaterThanOrEqual(27000)
})
