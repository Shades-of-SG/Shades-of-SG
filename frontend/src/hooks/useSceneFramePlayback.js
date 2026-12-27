import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getActiveSceneFrameIndex,
  getUniqueSceneFrameUrls,
  normalizeSceneFrames,
} from '../utils/sceneFrames'

function preloadImageUrl(url, cache) {
  if (!url || cache.has(url) || typeof Image === 'undefined') return
  cache.add(url)
  const img = new Image()
  img.decoding = 'async'
  img.onload = () => {
    img.decode?.().catch(() => {})
  }
  img.src = url
}

export default function useSceneFramePlayback(
  rawFrames,
  currentTimeSecs,
  { enabled = true, overrideUrl = '' } = {},
) {
  const frames = useMemo(() => normalizeSceneFrames(rawFrames), [rawFrames])
  const uniqueUrls = useMemo(() => getUniqueSceneFrameUrls(frames), [frames])
  const activeIndex = useMemo(
    () => getActiveSceneFrameIndex(frames, currentTimeSecs),
    [frames, currentTimeSecs],
  )
  const activeUrl = overrideUrl || (activeIndex >= 0 ? frames[activeIndex].imageUrl : '')
  const framesKey = frames.length
    ? `${frames.length}:${frames[0].id || frames[0].imageUrl}:${frames[frames.length - 1].id || frames[frames.length - 1].imageUrl}`
    : ''

  const [transition, setTransition] = useState(() => ({
    framesKey,
    currentUrl: activeUrl,
    previousUrl: null,
  }))

  if (transition.framesKey !== framesKey) {
    setTransition({ framesKey, currentUrl: activeUrl, previousUrl: null })
  } else if (transition.currentUrl !== activeUrl) {
    setTransition({
      framesKey,
      currentUrl: activeUrl,
      previousUrl: transition.currentUrl || null,
    })
  }

  const preloadedUrlsRef = useRef(new Set())

  useEffect(() => {
    if (!enabled || uniqueUrls.length === 0 || typeof Image === 'undefined') return undefined
    const cache = preloadedUrlsRef.current
    const initial = uniqueUrls.slice(0, 3)
    initial.forEach((url) => preloadImageUrl(url, cache))

    const remaining = uniqueUrls.slice(3)
    if (remaining.length === 0) return undefined

    let cursor = 0
    let timerId = null
    let cancelled = false

    const scheduleNextBatch = () => {
      if (cancelled || cursor >= remaining.length) return
      timerId = window.setTimeout(() => {
        if (cancelled) return
        const batch = remaining.slice(cursor, cursor + 2)
        batch.forEach((url) => preloadImageUrl(url, cache))
        cursor += 2
        scheduleNextBatch()
      }, 150)
    }

    scheduleNextBatch()

    return () => {
      cancelled = true
      if (timerId !== null) window.clearTimeout(timerId)
    }
  }, [enabled, uniqueUrls])

  useEffect(() => {
    if (!enabled || frames.length === 0 || typeof Image === 'undefined') return
    const cache = preloadedUrlsRef.current
    const start = Math.max(0, activeIndex)
    const upcoming = frames.slice(start, start + 3)
    upcoming.forEach((frame) => preloadImageUrl(frame.imageUrl, cache))
  }, [enabled, frames, activeIndex])

  const previousUrl = transition.framesKey === framesKey ? transition.previousUrl : null
  const isTransitioning = Boolean(previousUrl && previousUrl !== activeUrl)

  return {
    frames,
    activeIndex,
    activeUrl,
    previousUrl,
    isTransitioning,
  }
}
