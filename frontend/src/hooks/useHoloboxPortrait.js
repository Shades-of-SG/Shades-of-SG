import { useEffect, useState } from 'react'
import { HOLOBOX_MEDIA_QUERY } from '../game/rhythmRenderer'

function readHoloboxPortrait() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return Boolean(window.matchMedia(HOLOBOX_MEDIA_QUERY)?.matches)
}

/**
 * Tracks whether the viewport matches the 9:16 portrait Holobox exhibition display.
 */
export function useHoloboxPortrait() {
  const [isHoloboxPortrait, setIsHoloboxPortrait] = useState(readHoloboxPortrait)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined

    const mediaQuery = window.matchMedia(HOLOBOX_MEDIA_QUERY)
    if (!mediaQuery) return undefined

    const onChange = (event) => setIsHoloboxPortrait(Boolean(event.matches))

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', onChange)
      return () => mediaQuery.removeEventListener('change', onChange)
    }

    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(onChange)
      return () => mediaQuery.removeListener(onChange)
    }

    return undefined
  }, [])

  return isHoloboxPortrait
}
