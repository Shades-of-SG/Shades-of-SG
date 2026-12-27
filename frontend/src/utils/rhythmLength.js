export const LENGTH_MODE_SESSION_KEY = 'rhythmLengthModeOverride'
export const OH_ACCOUNT_EMAIL = 'oh@gmail.com'
export const SHORT_RUN_TARGET_MS = 58000
export const SHORT_RUN_MIN_SONG_MS = 65000
export const SHORT_RUN_FADE_MS = 2000
const MIN_CLAMPED_HOLD_MS = 400

export function isOhAccount(user) {
  return String(user?.email || '').trim().toLowerCase() === OH_ACCOUNT_EMAIL
}

export function getDefaultLengthMode({ user = null, isHoloboxPortrait = false } = {}) {
  return isOhAccount(user) || Boolean(isHoloboxPortrait) ? 'short' : 'full'
}

export function readLengthModeOverride(storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  if (!storage || typeof storage.getItem !== 'function') return null
  const value = storage.getItem(LENGTH_MODE_SESSION_KEY)
  return value === 'short' || value === 'full' ? value : null
}

export function writeLengthModeOverride(mode, storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  if (!storage) return
  if (mode === 'short' || mode === 'full') {
    storage.setItem?.(LENGTH_MODE_SESSION_KEY, mode)
  } else {
    storage.removeItem?.(LENGTH_MODE_SESSION_KEY)
  }
}

export function sliceBeatmapForLength(beatmap, lengthMode = 'full') {
  if (!beatmap) return null
  const durationMs = Math.max(0, Number(beatmap.durationMs) || 0)
  if (lengthMode !== 'short' || durationMs <= SHORT_RUN_MIN_SONG_MS) {
    return {
      ...beatmap,
      effectiveDurationMs: durationMs,
      fadeStartMs: null,
      isShortRun: false,
    }
  }

  const startCutoffMs = SHORT_RUN_TARGET_MS - 1200
  const slicedNotes = []
  for (const note of beatmap.notes || []) {
    if (note.startMs > startCutoffMs) continue
    if (note.type === 'hold' && note.endMs > SHORT_RUN_TARGET_MS) {
      const clampedDuration = SHORT_RUN_TARGET_MS - note.startMs
      if (clampedDuration >= MIN_CLAMPED_HOLD_MS) {
        slicedNotes.push({
          ...note,
          endMs: SHORT_RUN_TARGET_MS,
          durationMs: clampedDuration,
        })
      } else {
        const rest = { ...note }
        delete rest.endMs
        delete rest.durationMs
        slicedNotes.push({ ...rest, type: 'tap' })
      }
    } else {
      slicedNotes.push(note)
    }
  }

  if (slicedNotes.length === 0) {
    return {
      ...beatmap,
      effectiveDurationMs: durationMs,
      fadeStartMs: null,
      isShortRun: false,
    }
  }

  const lastEndMs = Math.max(...slicedNotes.map((note) => note.endMs || note.startMs))
  const fadeStartMs = Math.max(
    lastEndMs + 400,
    Math.min(SHORT_RUN_TARGET_MS, durationMs - SHORT_RUN_FADE_MS),
  )
  const effectiveDurationMs = Math.min(durationMs, fadeStartMs + SHORT_RUN_FADE_MS)

  return {
    ...beatmap,
    notes: slicedNotes,
    effectiveDurationMs,
    fadeStartMs,
    isShortRun: true,
  }
}
