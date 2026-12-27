import { getNoteProgress } from '../utils/rhythmTiming'

export const DOWNSCROLL_HIT_LINE_RATIO = 0.84
export const UPSCROLL_HIT_LINE_RATIO = 0.16
export const HOLOBOX_MEDIA_QUERY = '(orientation: portrait) and (max-aspect-ratio: 3 / 4)'

export function getHitLineY(canvasHeight, direction = 'down') {
  return canvasHeight * (direction === 'up' ? UPSCROLL_HIT_LINE_RATIO : DOWNSCROLL_HIT_LINE_RATIO)
}

export function getNoteY(progress, hitLineY, canvasHeight = 0, direction = 'down') {
  if (direction === 'up') {
    return canvasHeight - progress * (canvasHeight - hitLineY)
  }
  return progress * hitLineY
}

export function getHoldRenderGeometry(note, songTimeMs, difficulty, noteSpeed, hitLineY, options = {}) {
  const { bpm = null, canvasHeight = 0, direction = 'down' } = options
  const headProgress = getNoteProgress(note.startMs, songTimeMs, difficulty, noteSpeed, bpm)
  const tailProgress = getNoteProgress(note.endMs, songTimeMs, difficulty, noteSpeed, bpm)
  const rawHeadY = getNoteY(headProgress, hitLineY, canvasHeight, direction)
  const rawTailY = getNoteY(tailProgress, hitLineY, canvasHeight, direction)
  const headY = note.status === 'holding' ? hitLineY : rawHeadY
  const tailY = note.status === 'holding'
    ? (direction === 'up' ? Math.max(rawTailY, hitLineY) : Math.min(rawTailY, hitLineY))
    : rawTailY

  return {
    bodyHeight: Math.max(16, Math.abs(headY - tailY)),
    headY,
    tailY,
    top: Math.min(headY, tailY),
  }
}
