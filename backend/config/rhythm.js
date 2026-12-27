const DIFFICULTY_CONFIG = Object.freeze({
  EASY: { bpm: 96, minGapMs: 260, holdChance: 0.08, holdMinMs: 400, holdMaxMs: 3500, maxSimultaneous: 2 },
  MEDIUM: { bpm: 112, minGapMs: 150, holdChance: 0.15, holdMinMs: 350, holdMaxMs: 3500, maxSimultaneous: 2 },
  HARD: { bpm: 128, minGapMs: 90, holdChance: 0.22, holdMinMs: 300, holdMaxMs: 3500, maxSimultaneous: 2 },
})

const DIFFICULTIES = Object.freeze(Object.keys(DIFFICULTY_CONFIG))
const MAX_NOTES = 10000

module.exports = { DIFFICULTIES, DIFFICULTY_CONFIG, MAX_NOTES }
