const VALID_ASPECT_RATIOS = new Set(['1:1', '16:9', '9:16'])

export function normalizeSceneFrames(rawFrames) {
  if (!Array.isArray(rawFrames)) return []
  return rawFrames
    .filter((frame) => typeof frame?.imageUrl === 'string' && frame.imageUrl.trim().length > 0)
    .map((frame, index) => {
      const startTime = Number(frame.startTime)
      const safeStart = Number.isFinite(startTime) ? startTime : 0
      const rawEnd = Number(frame.endTime)
      const endTime = Number.isFinite(rawEnd) && rawEnd >= safeStart ? rawEnd : safeStart
      return {
        id: frame.id ?? `scene-frame-${index}`,
        sceneSegmentId: frame.sceneSegmentId ?? null,
        startTime: safeStart,
        endTime,
        imageUrl: frame.imageUrl.trim(),
      }
    })
    .sort((a, b) => a.startTime - b.startTime)
}

export function getActiveSceneFrameIndex(frames, currentTimeSecs) {
  if (!Array.isArray(frames) || frames.length === 0) return -1
  const time = Number.isFinite(Number(currentTimeSecs)) ? Number(currentTimeSecs) : 0
  for (let i = frames.length - 1; i >= 0; i--) {
    if (time >= frames[i].startTime) return i
  }
  return 0
}

export function getUniqueSceneFrameUrls(frames) {
  if (!Array.isArray(frames) || frames.length === 0) return []
  const seen = new Set()
  const urls = []
  for (const frame of frames) {
    const url = typeof frame?.imageUrl === 'string' ? frame.imageUrl.trim() : ''
    if (!url || seen.has(url)) continue
    seen.add(url)
    urls.push(url)
  }
  return urls
}

export function resolveSceneFrameAspectRatio(explicitAspectRatio, naturalWidth, naturalHeight) {
  const normalized = typeof explicitAspectRatio === 'string' ? explicitAspectRatio.trim() : ''
  if (VALID_ASPECT_RATIOS.has(normalized)) return normalized
  const width = Number(naturalWidth)
  const height = Number(naturalHeight)
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    const ratio = width / height
    if (ratio < 0.78) return '9:16'
    if (ratio <= 1.25) return '1:1'
    return '16:9'
  }
  return '16:9'
}
