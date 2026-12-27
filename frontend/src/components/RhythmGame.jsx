import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Maximize2, Pause, Play, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { DIFFICULTIES, loadBeatmap } from '../game/beatmapLoader'
import { getHitLineY, getHoldRenderGeometry, getNoteY, HOLOBOX_MEDIA_QUERY } from '../game/rhythmRenderer'
import { createResult, storeResult } from '../game/results'
import { fetchSongDetails } from '../game/songDetailsApi'
import { useAuth } from '../context/AuthContext'
import { hasActiveCreatorAccess } from '../utils/accessStatus'
import { publishBeatmap, saveBeatmapSettings } from '../services/beatmapService'
import { trackAnalyticsEvent } from '../services/analyticsService'
import { storePendingScoreClaim } from '../services/pendingScoreClaim'
import { applyJudgement, calculateWeightedAccuracy, completeHold, createStats } from '../utils/rhythmScoring'
import { getDefaultLengthMode, readLengthModeOverride, SHORT_RUN_FADE_IN_MS, SHORT_RUN_FADE_MS, sliceBeatmapForLength, writeLengthModeOverride } from '../utils/rhythmLength'
import { getNoteProgress, getSongTimeMs, getTimingJudgement, isMissed, JUDGEMENT_WINDOWS } from '../utils/rhythmTiming'
import { resolveKineticLyricsScript } from '../utils/kineticLyricsResolver'
import { getActiveSceneFrameIndex, normalizeSceneFrames } from '../utils/sceneFrames'
import useSceneFramePlayback from '../hooks/useSceneFramePlayback'
import RhythmKineticStage from './rhythm/RhythmKineticStage'

const LANES = [
  { key: 'd', label: 'D', color: '#ff4d8d' },
  { key: 'f', label: 'F', color: '#f59e0b' },
  { key: 'j', label: 'J', color: '#a855f7' },
  { key: 'k', label: 'K', color: '#38bdf8' },
]
const BACKGROUND_MODE_KEY = 'rhythmBackgroundMode'
const LYRIC_FX_MODE_KEY = 'rhythmLyricFxMode'
const LYRIC_FX_MODES = [
  { key: 'full', label: 'Full' },
  { key: 'subtle', label: 'Subtle' },
  { key: 'off', label: 'Off' },
]
const LENGTH_OPTIONS = [
  { key: '30s', label: '30s' },
  { key: 'short', label: '1 Min' },
  { key: 'full', label: 'Full' },
]

function getActiveRunKey(target) {
  if (!target) return ''
  return [
    target.id || '',
    target.difficulty || '',
    target.lengthMode || 'full',
    target.isShortRun ? '1' : '0',
    target.startMs || 0,
    target.effectiveDurationMs || target.durationMs || 0,
    target.notes?.length || 0,
  ].join(':')
}

function getRunStartAudioSecs(sourceBeatmap, effectiveOffsetMs = 0) {
  const startMs = Math.max(0, Number(sourceBeatmap?.startMs) || 0)
  if (startMs <= 0) return 0
  return Math.max(0, (startMs - effectiveOffsetMs) / 1000)
}

function seekMediaElement(mediaEl, targetSecs, seekingRef = null) {
  if (!mediaEl) return
  const safeTarget = Math.max(0, Number(targetSecs) || 0)
  const duration = Number(mediaEl.duration)
  const clamped = Number.isFinite(duration) && duration > 0
    ? Math.min(Math.max(0, duration - 0.1), safeTarget)
    : safeTarget
  if (seekingRef) seekingRef.current = true
  try {
    mediaEl.currentTime = clamped
  } catch {
    // Ignore InvalidStateError when metadata has not finished loading yet.
  }
  if (seekingRef) {
    window.setTimeout(() => { seekingRef.current = false }, 0)
  }
}

function formatSourceLabel(source) {
  if (source === 'AUDIO') return 'Audio Sync'
  if (source === 'AI') return 'AI'
  if (source === 'FALLBACK') return 'Basic'
  if (source === 'MANUAL') return 'Manual'
  return '—'
}

function readReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches)
}

function readInitialLyricFxMode() {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(LYRIC_FX_MODE_KEY) : null
  if (saved === 'full' || saved === 'subtle' || saved === 'off') return saved
  return readReducedMotion() ? 'subtle' : 'full'
}

function getLaneFillColors(lyricFxMode) {
  if (lyricFxMode === 'off') {
    return {
      backdrop: 'rgba(5, 4, 18, 0.8)',
      even: 'rgba(7,8,24,.48)',
      odd: 'rgba(20,12,35,.48)',
    }
  }
  if (lyricFxMode === 'subtle') {
    return {
      backdrop: 'rgba(5, 4, 18, 0.56)',
      even: 'rgba(7, 8, 24, 0.22)',
      odd: 'rgba(20, 12, 35, 0.30)',
    }
  }
  return {
    backdrop: 'rgba(5, 4, 18, 0.42)',
    even: 'rgba(7, 8, 24, 0.16)',
    odd: 'rgba(20, 12, 35, 0.24)',
  }
}

function readHoloboxPortrait() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return Boolean(window.matchMedia(HOLOBOX_MEDIA_QUERY)?.matches)
}

function drawRoundedRect(context, x, y, width, height, radius, { fill, stroke } = {}) {
  const safeRadius = Math.max(0, Math.min(radius, width / 2, height / 2))
  if (context.beginPath && context.moveTo && context.quadraticCurveTo && context.closePath) {
    context.beginPath()
    context.moveTo(x + safeRadius, y)
    context.lineTo(x + width - safeRadius, y)
    context.quadraticCurveTo(x + width, y, x + width, y + safeRadius)
    context.lineTo(x + width, y + height - safeRadius)
    context.quadraticCurveTo(x + width, y + height, x + width - safeRadius, y + height)
    context.lineTo(x + safeRadius, y + height)
    context.quadraticCurveTo(x, y + height, x, y + height - safeRadius)
    context.lineTo(x, y + safeRadius)
    context.quadraticCurveTo(x, y, x + safeRadius, y)
    context.closePath()
    if (fill) {
      context.fillStyle = fill
      context.fill()
    }
    if (stroke) {
      context.strokeStyle = stroke
      context.stroke()
    }
    return
  }
  if (fill) {
    context.fillStyle = fill
    context.fillRect(x, y, width, height)
  }
  if (stroke) {
    context.strokeStyle = stroke
    context.strokeRect(x, y, width, height)
  }
}

function drawUpChevron(context, cx, cy, size) {
  if (!context.beginPath || !context.moveTo || !context.lineTo || !context.stroke) return
  context.beginPath()
  context.moveTo(cx - size, cy + size * 0.45)
  context.lineTo(cx, cy - size * 0.45)
  context.lineTo(cx + size, cy + size * 0.45)
  context.stroke()
}

function resizeCanvas(canvas) {
  const parent = canvas.parentElement
  const width = parent.clientWidth
  const height = parent.clientHeight
  const scale = window.devicePixelRatio || 1
  canvas.width = Math.floor(width * scale)
  canvas.height = Math.floor(height * scale)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  const context = canvas.getContext('2d')
  context.setTransform(scale, 0, 0, scale, 0, 0)
  return { context, height, width }
}

function drawGame(canvas, notes, songTimeMs, difficulty, pressedLanes, noteSpeed = 1, options = {}) {
  if (!canvas) return
  const { bpm = null, direction = 'down', lyricFxMode = 'full', showKeyLabels = true } = options
  const laneColors = getLaneFillColors(lyricFxMode)
  const { context, height, width } = resizeCanvas(canvas)
  const laneWidth = width / 4
  const hitLineY = getHitLineY(height, direction)
  context.clearRect(0, 0, width, height)
  context.fillStyle = laneColors.backdrop
  context.fillRect(0, 0, width, height)

  const receptorHeight = Math.round(Math.max(50, Math.min(72, height * 0.068)))
  const bandTop = hitLineY - receptorHeight / 2

  if (!showKeyLabels) {
    LANES.forEach((lane, index) => {
      const x = index * laneWidth
      const isPressed = pressedLanes.has(index)
      context.fillStyle = isPressed ? `${lane.color}24` : index % 2 ? laneColors.odd : laneColors.even
      context.fillRect(x, 0, laneWidth, height)
      if (isPressed) {
        const beamHeight = height * 0.36
        const beam = context.createLinearGradient(0, hitLineY, 0, hitLineY + beamHeight)
        beam.addColorStop(0, `${lane.color}48`)
        beam.addColorStop(1, `${lane.color}00`)
        context.fillStyle = beam
        context.fillRect(x, hitLineY, laneWidth, beamHeight)
      }
      context.strokeStyle = 'rgba(255,255,255,.14)'
      context.lineWidth = 1
      context.strokeRect(x, 0, laneWidth, height)
    })

    context.fillStyle = 'rgba(255, 255, 255, 0.045)'
    context.fillRect(0, bandTop, width, receptorHeight)
    context.fillStyle = 'rgba(196, 181, 253, 0.28)'
    context.fillRect(0, bandTop, width, 1)
    context.fillRect(0, bandTop + receptorHeight - 1, width, 1)
    context.fillStyle = 'rgba(255, 255, 255, 0.52)'
    context.fillRect(0, hitLineY - 1, width, 2)

    LANES.forEach((lane, index) => {
      const x = index * laneWidth
      const isPressed = pressedLanes.has(index)
      const padX = x + laneWidth * 0.08
      const padWidth = laneWidth * 0.84
      const padY = bandTop + 5
      const padHeight = receptorHeight - 10

      context.lineWidth = 2.5
      context.shadowBlur = isPressed ? 24 : 0
      context.shadowColor = lane.color
      drawRoundedRect(context, padX, padY, padWidth, padHeight, 12, {
        fill: isPressed ? `${lane.color}e6` : 'rgba(10, 10, 26, 0.78)',
        stroke: isPressed ? '#ffffff' : `${lane.color}c8`,
      })
      context.shadowBlur = 0

      const slotX = x + laneWidth * 0.14
      const slotWidth = laneWidth * 0.72
      const slotHeight = 14
      context.lineWidth = 1.5
      drawRoundedRect(context, slotX, hitLineY - slotHeight / 2, slotWidth, slotHeight, 7, {
        fill: isPressed ? 'rgba(255, 255, 255, 0.92)' : `${lane.color}38`,
        stroke: isPressed ? '#ffffff' : `${lane.color}aa`,
      })

      context.strokeStyle = isPressed ? '#ffffff' : `${lane.color}99`
      context.lineWidth = 2
      drawUpChevron(context, x + laneWidth / 2, bandTop + receptorHeight + 14, Math.min(10, laneWidth * 0.08))
    })
  } else {
    LANES.forEach((lane, index) => {
      const x = index * laneWidth
      context.fillStyle = pressedLanes.has(index) ? `${lane.color}2c` : index % 2 ? laneColors.odd : laneColors.even
      context.fillRect(x, 0, laneWidth, height)
      context.strokeStyle = 'rgba(255,255,255,.14)'
      context.lineWidth = 1
      context.strokeRect(x, 0, laneWidth, height)
      context.fillStyle = pressedLanes.has(index) ? lane.color : 'rgba(255,255,255,.14)'
      context.shadowBlur = pressedLanes.has(index) ? 22 : 0
      context.shadowColor = lane.color
      context.fillRect(x + 9, hitLineY - 8, laneWidth - 18, 58)
      context.shadowBlur = 0
      context.fillStyle = '#fff'
      context.font = '900 24px Inter, sans-serif'
      context.textAlign = 'center'
      context.fillText(lane.label, x + laneWidth / 2, hitLineY + 29)
    })
  }

  for (const note of notes) {
    if (!['pending', 'holding'].includes(note.status)) continue
    const progress = getNoteProgress(note.startMs, songTimeMs, difficulty, noteSpeed, bpm)
    if (note.status !== 'holding' && (progress < -0.1 || progress > 1.22)) continue
    const lane = LANES[note.lane]
    const x = note.lane * laneWidth + laneWidth * 0.1
    const noteWidth = laneWidth * 0.8
    let headY = getNoteY(progress, hitLineY, height, direction)
    if (note.type === 'hold') {
      const geometry = getHoldRenderGeometry(note, songTimeMs, difficulty, noteSpeed, hitLineY, {
        bpm,
        canvasHeight: height,
        direction,
      })
      headY = geometry.headY
      context.fillStyle = `${lane.color}72`
      context.fillRect(x + noteWidth * 0.22, geometry.top, noteWidth * 0.56, geometry.bodyHeight)
      context.strokeStyle = `${lane.color}dd`
      context.lineWidth = 2
      context.strokeRect(x + noteWidth * 0.22, geometry.top, noteWidth * 0.56, geometry.bodyHeight)
      drawRoundedRect(context, x, geometry.tailY - 7, noteWidth, 14, 5, { fill: lane.color })
    }
    const gradient = context.createLinearGradient(x, headY, x + noteWidth, headY)
    gradient.addColorStop(0, '#fff')
    gradient.addColorStop(0.2, lane.color)
    gradient.addColorStop(1, lane.color)
    context.shadowBlur = note.status === 'holding' ? 30 : 18
    context.shadowColor = lane.color
    drawRoundedRect(context, x, headY - 11, noteWidth, 22, 6, { fill: gradient })
    context.shadowBlur = 0
  }
}

export default function RhythmGame() {
  const { songId } = useParams()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { token, user } = useAuth()
  const preview = searchParams.get('preview') === '1' && hasActiveCreatorAccess(user) && Boolean(token)
  const requestedDifficulty = String(searchParams.get('difficulty') || '').toLowerCase()
  const canvasRef = useRef(null)
  const audioRef = useRef(null)
  const videoRef = useRef(null)
  const pageRef = useRef(null)
  const animationRef = useRef(null)
  const punchAnimRef = useRef(null)
  const timersRef = useRef([])
  const notesRef = useRef([])
  const statsRef = useRef(createStats())
  const songTimeRef = useRef(0)
  const audioTimeRef = useRef(0)
  const beatHitPulseRef = useRef(0)
  const pressedKeysRef = useRef(new Set())
  const activeHoldsRef = useRef(new Map())
  const finishedRef = useRef(false)
  const judgementTimerRef = useRef(null)
  const seekingRef = useRef(false)
  const sceneFramesRef = useRef([])
  const lastBgFrameIndexRef = useRef(0)
  const [song, setSong] = useState(null)
  const [beatmap, setBeatmap] = useState(null)
  const [difficulty, setDifficulty] = useState(() => DIFFICULTIES.includes(requestedDifficulty) ? requestedDifficulty : 'medium')
  const [loadingState, setLoadingState] = useState('loading')
  const [error, setError] = useState('')
  const [phase, setPhase] = useState('ready')
  const [countdown, setCountdown] = useState(null)
  const [stats, setStats] = useState(createStats())
  const [songTimeMs, setSongTimeMs] = useState(0)
  const [backgroundTimeSecs, setBackgroundTimeSecs] = useState(0)
  const [judgement, setJudgement] = useState('READY')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [noteSpeed, setNoteSpeed] = useState(() => Number(localStorage.getItem('rhythmNoteSpeed') || 1))
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('rhythmVolume') || 0.8))
  const [backgroundMode, setBackgroundMode] = useState(() => localStorage.getItem(BACKGROUND_MODE_KEY) === 'purple' ? 'purple' : 'video')
  const [lyricFxMode, setLyricFxMode] = useState(readInitialLyricFxMode)
  const [lengthOverride, setLengthOverride] = useState(() => readLengthModeOverride())
  const [isReducedMotion, setIsReducedMotion] = useState(readReducedMotion)
  const [previewOffsetMs, setPreviewOffsetMs] = useState(0)
  const [savedPreviewOffsetMs, setSavedPreviewOffsetMs] = useState(0)
  const [previewMessage, setPreviewMessage] = useState('')
  const [previewBusy, setPreviewBusy] = useState(false)
  const [isHoloboxPortrait, setIsHoloboxPortrait] = useState(readHoloboxPortrait)

  const lengthMode = lengthOverride || getDefaultLengthMode({ user, isHoloboxPortrait })
  const kineticScript = useMemo(() => resolveKineticLyricsScript(song, beatmap), [beatmap, song])
  const activeBeatmap = useMemo(
    () => sliceBeatmapForLength(beatmap, lengthMode, { song, kineticScript }),
    [beatmap, kineticScript, lengthMode, song],
  )
  const lengthModeRef = useRef(lengthMode)
  const activeBeatmapRef = useRef(activeBeatmap)
  const appliedRunKeyRef = useRef('')
  const previewOffsetMsRef = useRef(previewOffsetMs)
  const volumeRef = useRef(volume)

  useEffect(() => {
    lengthModeRef.current = lengthMode
  }, [lengthMode])

  useEffect(() => {
    activeBeatmapRef.current = activeBeatmap
  }, [activeBeatmap])

  useEffect(() => {
    previewOffsetMsRef.current = previewOffsetMs
  }, [previewOffsetMs])

  useEffect(() => {
    volumeRef.current = volume
  }, [volume])

  const renderOptions = useMemo(() => ({
    direction: isHoloboxPortrait ? 'up' : 'down',
    lyricFxMode,
    showKeyLabels: !isHoloboxPortrait,
  }), [isHoloboxPortrait, lyricFxMode])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (!motionQuery) return undefined
    const handleMotionChange = (event) => setIsReducedMotion(Boolean(event.matches))
    if (typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', handleMotionChange)
      return () => motionQuery.removeEventListener('change', handleMotionChange)
    }
    motionQuery.addListener?.(handleMotionChange)
    return () => motionQuery.removeListener?.(handleMotionChange)
  }, [])

  const clearStagePunch = useCallback(() => {
    if (punchAnimRef.current !== null) {
      cancelAnimationFrame(punchAnimRef.current)
      punchAnimRef.current = null
    }
    if (pageRef.current) {
      pageRef.current.style.setProperty('--stage-scale', '1')
      pageRef.current.style.setProperty('--stage-shake-x', '0px')
      pageRef.current.style.setProperty('--stage-shake-y', '0px')
      pageRef.current.style.setProperty('--stage-filter', 'none')
    }
  }, [])

  const handleCameraPunch = useCallback(() => {
    if (lyricFxMode !== 'full' || isReducedMotion || !pageRef.current) return
    clearStagePunch()
    const startedAt = performance.now()
    const durationMs = 260
    const step = (now) => {
      const el = pageRef.current
      if (!el) { punchAnimRef.current = null; return }
      const progress = Math.min(1, (now - startedAt) / durationMs)
      const decay = Math.pow(1 - progress, 2.6)
      const scale = 1 + 0.08 * decay
      const exposure = 1 + 0.26 * Math.pow(1 - progress, 3)
      const shakeX = Math.sin(progress * Math.PI * 5) * 6 * decay
      const shakeY = Math.cos(progress * Math.PI * 4) * 3.5 * decay
      el.style.setProperty('--stage-scale', scale.toFixed(4))
      el.style.setProperty('--stage-shake-x', `${shakeX.toFixed(2)}px`)
      el.style.setProperty('--stage-shake-y', `${shakeY.toFixed(2)}px`)
      el.style.setProperty('--stage-filter', `brightness(${exposure.toFixed(3)})`)
      if (progress < 1) punchAnimRef.current = requestAnimationFrame(step)
      else clearStagePunch()
    }
    punchAnimRef.current = requestAnimationFrame(step)
  }, [clearStagePunch, isReducedMotion, lyricFxMode])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const mediaQuery = window.matchMedia(HOLOBOX_MEDIA_QUERY)
    if (!mediaQuery) return undefined

    const handleChange = (event) => {
      setIsHoloboxPortrait(Boolean(event.matches))
    }

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange)
      return () => mediaQuery.removeEventListener('change', handleChange)
    }

    mediaQuery.addListener?.(handleChange)
    return () => mediaQuery.removeListener?.(handleChange)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const stage = canvas?.parentElement
    if (!canvas || !stage) return undefined

    const redraw = () => {
      const pressedLanes = new Set([...pressedKeysRef.current].map((key) => (
        typeof key === 'number' ? key : LANES.findIndex((lane) => lane.key === key)
      )))
      drawGame(canvas, notesRef.current, songTimeRef.current, difficulty, pressedLanes, noteSpeed, {
        ...renderOptions,
        bpm: activeBeatmapRef.current?.bpm ?? null,
      })
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(redraw)

    redraw()
    observer?.observe(stage)
    window.addEventListener('resize', redraw)
    document.addEventListener('fullscreenchange', redraw)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', redraw)
      document.removeEventListener('fullscreenchange', redraw)
    }
  }, [difficulty, noteSpeed, renderOptions])

  const totalNotes = activeBeatmap?.notes.length || 0
  const accuracy = calculateWeightedAccuracy(stats.earnedAccuracyPoints, stats.maximumAccuracyPoints)
  const runStartMs = activeBeatmap?.startMs || 0
  const runEndMs = activeBeatmap?.effectiveDurationMs || activeBeatmap?.durationMs || 1
  const progress = Math.max(0, Math.min(100, ((songTimeMs - runStartMs) / Math.max(runEndMs - runStartMs, 1)) * 100))
  const sceneFrames = useMemo(() => normalizeSceneFrames(song?.sceneFrames), [song?.sceneFrames])
  const hasSceneFrames = sceneFrames.length > 0
  const hasVideoVisuals = hasSceneFrames || Boolean(song?.videoUrl)
  const showVideoBackground = backgroundMode === 'video' && hasVideoVisuals
  const showSceneFrameBackground = showVideoBackground && hasSceneFrames
  const showMp4Background = showVideoBackground && !hasSceneFrames && Boolean(song?.videoUrl)
  const {
    activeUrl: bgActiveUrl,
    previousUrl: bgPreviousUrl,
    isTransitioning: isBgFrameTransitioning,
  } = useSceneFramePlayback(sceneFrames, backgroundTimeSecs, { enabled: showSceneFrameBackground })

  useEffect(() => {
    sceneFramesRef.current = sceneFrames
  }, [sceneFrames])

  const syncStats = useCallback((next) => { statsRef.current = next; setStats(next) }, [])
  const showJudgement = useCallback((label) => {
    clearTimeout(judgementTimerRef.current)
    setJudgement(label)
    judgementTimerRef.current = window.setTimeout(() => setJudgement(''), 650)
  }, [])

  const resetRun = useCallback((sourceBeatmap) => {
    cancelAnimationFrame(animationRef.current)
    timersRef.current.forEach(clearTimeout)
    timersRef.current = []
    audioRef.current?.pause()
    videoRef.current?.pause()
    const startMs = Math.max(0, Number(sourceBeatmap?.startMs) || 0)
    const effectiveOffset = preview ? previewOffsetMsRef.current : (sourceBeatmap?.offsetMs || 0)
    const startSecs = getRunStartAudioSecs(sourceBeatmap, effectiveOffset)
    if (audioRef.current) {
      seekMediaElement(audioRef.current, startSecs, seekingRef)
      audioRef.current.volume = Math.max(0, Math.min(1, volumeRef.current))
    }
    if (videoRef.current) seekMediaElement(videoRef.current, startSecs)
    const freshNotes = (sourceBeatmap?.notes || []).map((note) => ({ ...note, status: 'pending' }))
    appliedRunKeyRef.current = getActiveRunKey(sourceBeatmap)
    notesRef.current = freshNotes
    pressedKeysRef.current.clear()
    activeHoldsRef.current.clear()
    finishedRef.current = false
    songTimeRef.current = startMs
    audioTimeRef.current = startSecs * 1000
    beatHitPulseRef.current = 0
    lastBgFrameIndexRef.current = getActiveSceneFrameIndex(sceneFramesRef.current, startSecs)
    clearStagePunch()
    syncStats(createStats(freshNotes.length))
    setSongTimeMs(startMs)
    setBackgroundTimeSecs(startSecs)
    setCountdown(null)
    setJudgement('READY')
    setPhase('ready')
    drawGame(canvasRef.current, freshNotes, startMs, difficulty, pressedKeysRef.current, noteSpeed, {
      ...renderOptions,
      bpm: sourceBeatmap?.bpm ?? null,
    })
  }, [clearStagePunch, difficulty, noteSpeed, preview, renderOptions, syncStats])

  useEffect(() => {
    const controller = new AbortController()
    fetchSongDetails(songId, { preview, signal: controller.signal, token }).then(async (details) => [details, await loadBeatmap(details, difficulty, { preview, signal: controller.signal, token })])
      .then(([details, nextBeatmap]) => {
        if (controller.signal.aborted) return
        const nextKinetic = resolveKineticLyricsScript(details, nextBeatmap)
        const nextActive = sliceBeatmapForLength(nextBeatmap, lengthModeRef.current, { song: details, kineticScript: nextKinetic })
        sceneFramesRef.current = normalizeSceneFrames(details?.sceneFrames)
        activeBeatmapRef.current = nextActive
        setSong(details)
        setBeatmap(nextBeatmap)
        setPreviewOffsetMs(nextBeatmap.offsetMs || 0)
        setSavedPreviewOffsetMs(nextBeatmap.offsetMs || 0)
        setError('')
        resetRun(nextActive)
        setLoadingState('ready')
      })
      .catch((nextError) => {
        if (!controller.signal.aborted && nextError.name !== 'AbortError') { activeBeatmapRef.current = null; setBeatmap(null); setError(nextError.message); setLoadingState('error'); resetRun(null) }
      })
    return () => controller.abort()
  }, [difficulty, preview, resetRun, songId, token])

  useEffect(() => {
    if (!beatmap || phase !== 'ready' || loadingState !== 'ready') return
    const nextActive = sliceBeatmapForLength(beatmap, lengthMode, { song, kineticScript })
    if (appliedRunKeyRef.current === getActiveRunKey(nextActive)) {
      return
    }
    activeBeatmapRef.current = nextActive
    resetRun(nextActive)
  }, [beatmap, kineticScript, lengthMode, loadingState, phase, resetRun, song])

  const finishGame = useCallback(() => {
    if (finishedRef.current || !totalNotes || statsRef.current.processed < 1) return
    finishedRef.current = true
    cancelAnimationFrame(animationRef.current)
    audioRef.current?.pause()
    videoRef.current?.pause()
    const finalStats = statsRef.current
    const finalAccuracy = calculateWeightedAccuracy(finalStats.earnedAccuracyPoints, finalStats.maximumAccuracyPoints)
    const canonicalSongId = song?.id || songId
    const result = createResult({
      accuracy: finalAccuracy, difficulty, score: finalStats.score, maxCombo: finalStats.maxCombo,
      perfectHits: finalStats.judgements.PERFECT, greatHits: finalStats.judgements.GREAT,
      goodHits: finalStats.judgements.GOOD, badHits: finalStats.judgements.BAD,
      misses: finalStats.judgements.MISS, holdCompletions: finalStats.holdCompletions,
      earlyReleases: finalStats.earlyReleases, processedNotes: finalStats.processed, preview, songId: canonicalSongId, totalNotes,
    })
    if (!preview && token && ['REGISTERED', 'CREATOR'].includes(user?.role)) storeResult(result)
    else if (!preview && !token) storePendingScoreClaim(result)
    if (!preview) trackAnalyticsEvent('RHYTHM_GAME_COMPLETED', {
      metadata: { accuracy: finalAccuracy, difficulty, score: finalStats.score }, songId: canonicalSongId,
    }, token).catch(() => {})
    setPhase('finished')
    navigate(`/game/${encodeURIComponent(canonicalSongId)}/results`, { replace: true, state: { result } })
  }, [difficulty, navigate, preview, song?.id, songId, token, totalNotes, user?.role])

  const finishAtAudioEnd = useCallback(() => {
    notesRef.current = notesRef.current.map((note) => {
      if (note.status === 'pending') {
        statsRef.current = applyJudgement(statsRef.current, 'MISS')
        return { ...note, status: 'missed' }
      } else if (note.status === 'holding') {
        const hold = activeHoldsRef.current.get(note.lane)
        statsRef.current = completeHold(statsRef.current, { startJudgement: hold?.startJudgement || 'MISS', releaseJudgement: 'MISS', sustainedRatio: 1 })
        return { ...note, status: 'missed' }
      }
      return note
    })
    setStats(statsRef.current)
    finishGame()
  }, [finishGame])

  const updateNote = useCallback((id, update) => {
    notesRef.current = notesRef.current.map((note) => note.id === id ? { ...note, ...update } : note)
  }, [])

  const releaseLane = useCallback((laneIndex) => {
    pressedKeysRef.current.delete(laneIndex)
    const hold = activeHoldsRef.current.get(laneIndex)
    if (!hold || phase !== 'playing') return
    const note = notesRef.current.find((item) => item.id === hold.id)
    if (!note) return
    const releaseError = songTimeRef.current - note.endMs
    const early = releaseError < -JUDGEMENT_WINDOWS.BAD
    const releaseJudgement = early ? 'MISS' : getTimingJudgement(releaseError)
    const sustainedRatio = (songTimeRef.current - note.startMs) / note.durationMs
    const next = completeHold(statsRef.current, { startJudgement: hold.startJudgement, releaseJudgement, sustainedRatio })
    syncStats(next)
    activeHoldsRef.current.delete(laneIndex)
    updateNote(note.id, { status: releaseJudgement === 'MISS' || sustainedRatio < 0.85 ? 'missed' : 'hit' })
    showJudgement(early ? 'EARLY RELEASE' : `${releaseJudgement} HOLD`)
  }, [phase, showJudgement, syncStats, updateNote])

  const pressLane = useCallback((laneIndex) => {
    if (phase !== 'playing' || pressedKeysRef.current.has(laneIndex)) return
    pressedKeysRef.current.add(laneIndex)
    if (activeHoldsRef.current.has(laneIndex)) return
    const candidate = notesRef.current
      .filter((note) => note.status === 'pending' && note.lane === laneIndex)
      .map((note) => ({ note, error: songTimeRef.current - note.startMs }))
      .filter(({ error: timingError }) => Math.abs(timingError) <= JUDGEMENT_WINDOWS.BAD)
      .sort((a, b) => Math.abs(a.error) - Math.abs(b.error))[0]
    if (!candidate) return
    const result = getTimingJudgement(candidate.error)
    if (result !== 'MISS') beatHitPulseRef.current = 1
    if (candidate.note.type === 'hold') {
      activeHoldsRef.current.set(laneIndex, { id: candidate.note.id, startJudgement: result })
      updateNote(candidate.note.id, { status: 'holding' })
      showJudgement(`${result} HOLD`)
    } else {
      const next = applyJudgement(statsRef.current, result)
      syncStats(next)
      updateNote(candidate.note.id, { status: 'hit' })
      showJudgement(result)
    }
  }, [phase, showJudgement, syncStats, updateNote])

  useEffect(() => {
    if (phase !== 'playing') return undefined
    function tick() {
      if (!audioRef.current) return
      const effectiveOffset = preview ? previewOffsetMs : (beatmap?.offsetMs || 0)
      audioTimeRef.current = audioRef.current.currentTime * 1000
      const now = getSongTimeMs(audioRef.current.currentTime, effectiveOffset, 0)
      songTimeRef.current = now
      let changed = false
      for (const note of notesRef.current) {
        if (note.status === 'pending' && isMissed(note.startMs, now)) {
          updateNote(note.id, { status: 'missed' })
          syncStats(applyJudgement(statsRef.current, 'MISS'))
          showJudgement('MISS')
          changed = true
        } else if (note.status === 'holding' && now >= note.endMs) {
          const hold = activeHoldsRef.current.get(note.lane)
          const next = completeHold(statsRef.current, { startJudgement: hold?.startJudgement || 'MISS', releaseJudgement: 'PERFECT', sustainedRatio: 1 })
          syncStats(next)
          activeHoldsRef.current.delete(note.lane)
          updateNote(note.id, { status: 'hit' })
          beatHitPulseRef.current = 1
          showJudgement('HOLD COMPLETE')
          changed = true
        }
      }
      const currentActive = activeBeatmapRef.current
      if (currentActive?.isShortRun) {
        if (now >= currentActive.effectiveDurationMs) {
          if (audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, volumeRef.current))
          finishAtAudioEnd()
          return
        }
        if (audioRef.current) {
          let gain = 1
          if (currentActive.fadeInEndMs !== null && now < currentActive.fadeInEndMs) {
            gain = Math.min(gain, Math.max(0, (now - currentActive.startMs) / SHORT_RUN_FADE_IN_MS))
          }
          if (currentActive.fadeStartMs !== null && now >= currentActive.fadeStartMs) {
            gain = Math.min(gain, 1 - Math.min(1, (now - currentActive.fadeStartMs) / SHORT_RUN_FADE_MS))
          }
          audioRef.current.volume = Math.max(0, Math.min(1, volumeRef.current * gain))
        }
      }
      if (changed) setSongTimeMs(now)
      else setSongTimeMs(now)
      drawGame(canvasRef.current, notesRef.current, now, difficulty, new Set([...pressedKeysRef.current].map((key) => typeof key === 'number' ? key : LANES.findIndex((lane) => lane.key === key))), noteSpeed, {
        ...renderOptions,
        bpm: currentActive?.bpm ?? null,
      })
      if (sceneFramesRef.current.length > 0) {
        const nextBgIdx = getActiveSceneFrameIndex(sceneFramesRef.current, audioRef.current.currentTime)
        if (nextBgIdx !== lastBgFrameIndexRef.current) {
          lastBgFrameIndexRef.current = nextBgIdx
          setBackgroundTimeSecs(audioRef.current.currentTime)
        }
      } else if (videoRef.current && Math.abs(videoRef.current.currentTime - audioRef.current.currentTime) > 0.2) {
        videoRef.current.currentTime = audioRef.current.currentTime
      }
      animationRef.current = requestAnimationFrame(tick)
    }
    animationRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(animationRef.current)
  }, [beatmap?.offsetMs, difficulty, finishAtAudioEnd, noteSpeed, phase, preview, previewOffsetMs, renderOptions, showJudgement, syncStats, updateNote])

  const pauseGame = useCallback(() => {
    if (phase !== 'playing') return
    audioRef.current?.pause()
    videoRef.current?.pause()
    cancelAnimationFrame(animationRef.current)
    pressedKeysRef.current.clear()
    setPhase('paused')
  }, [phase])

  const resumeGame = useCallback(async () => {
    if (phase !== 'paused' || !audioRef.current) return
    await audioRef.current.play()
    if (videoRef.current) { videoRef.current.currentTime = audioRef.current.currentTime; videoRef.current.play().catch(() => {}) }
    setPhase('playing')
  }, [phase])

  const handleAudioLoadedMetadata = useCallback(() => {
    const audio = audioRef.current
    if (!audio || (phase !== 'ready' && phase !== 'countdown')) return
    const currentActive = activeBeatmapRef.current
    const effectiveOffset = preview ? previewOffsetMsRef.current : (currentActive?.offsetMs || 0)
    const startSecs = getRunStartAudioSecs(currentActive, effectiveOffset)
    if (startSecs > 0 && Math.abs(audio.currentTime - startSecs) > 0.25) {
      seekMediaElement(audio, startSecs, seekingRef)
      if (videoRef.current) seekMediaElement(videoRef.current, startSecs)
    }
  }, [phase, preview])

  const startPlayback = useCallback(async () => {
    if (!audioRef.current) { setError('This song has no playable audio source.'); return }
    const currentActive = activeBeatmapRef.current
    const startMs = Math.max(0, Number(currentActive?.startMs) || 0)
    const effectiveOffset = preview ? previewOffsetMsRef.current : (currentActive?.offsetMs || 0)
    const startSecs = getRunStartAudioSecs(currentActive, effectiveOffset)
    songTimeRef.current = startMs
    audioTimeRef.current = startSecs * 1000
    seekMediaElement(audioRef.current, startSecs, seekingRef)
    audioRef.current.volume = currentActive?.fadeInEndMs !== null && startMs > 0
      ? 0
      : Math.max(0, Math.min(1, volumeRef.current))
    if (videoRef.current) seekMediaElement(videoRef.current, startSecs)
    try {
      await audioRef.current.play()
      if (startSecs > 0.5 && Math.abs(audioRef.current.currentTime - startSecs) > 0.5) {
        seekMediaElement(audioRef.current, startSecs, seekingRef)
      }
      videoRef.current?.play().catch(() => {})
      setPhase('playing')
    } catch { setError('Playback was blocked. Press Start again to allow audio.'); setPhase('ready') }
  }, [preview])

  const startCountdown = useCallback(async () => {
    if (loadingState !== 'ready' || !beatmap) return
    if (!audioRef.current) { setError('This song has no playable audio source.'); return }
    const startSecs = getRunStartAudioSecs(activeBeatmap, preview ? previewOffsetMs : (beatmap?.offsetMs || 0))
    try {
      audioRef.current.muted = true
      await audioRef.current.play()
      audioRef.current.pause()
      seekMediaElement(audioRef.current, startSecs, seekingRef)
    } catch {
      setError('Playback was blocked. Press Start again to allow audio.')
      return
    } finally {
      if (audioRef.current) audioRef.current.muted = false
    }
    resetRun(activeBeatmap)
    if (!preview) trackAnalyticsEvent('RHYTHM_GAME_STARTED', { metadata: { difficulty }, songId: song?.id || songId }, token).catch(() => {})
    setPhase('countdown')
    const values = ['3', '2', '1', 'Go']
    setCountdown(values[0])
    values.slice(1).forEach((value, index) => timersRef.current.push(window.setTimeout(() => setCountdown(value), (index + 1) * 700)))
    timersRef.current.push(window.setTimeout(() => { setCountdown(null); startPlayback() }, values.length * 700))
  }, [activeBeatmap, beatmap, difficulty, loadingState, preview, previewOffsetMs, resetRun, song?.id, songId, startPlayback, token])

  const requestRestart = useCallback(() => {
    if (phase === 'playing' && !window.confirm('Restart this run? Your current score will be lost.')) return
    resetRun(activeBeatmap)
  }, [activeBeatmap, phase, resetRun])

  const requestExit = useCallback(() => {
    if (phase === 'playing' && !window.confirm('Exit this run? Your current score will be lost.')) return
    navigate(preview ? `/creator/studio/${encodeURIComponent(song?.id || songId)}` : '/rhythm-game')
  }, [navigate, phase, preview, song?.id, songId])

  useEffect(() => {
    function keyDown(event) {
      const key = event.key.toLowerCase()
      const laneIndex = LANES.findIndex((lane) => lane.key === key)
      if (laneIndex >= 0) { event.preventDefault(); if (!event.repeat) pressLane(laneIndex); return }
      if (event.code === 'Space' || event.key === 'Escape') { event.preventDefault(); if (!event.repeat) phase === 'playing' ? pauseGame() : resumeGame(); return }
      if (key === 'r' && !event.repeat && (phase === 'paused' || phase === 'playing')) { event.preventDefault(); requestRestart() }
    }
    function keyUp(event) { const laneIndex = LANES.findIndex((lane) => lane.key === event.key.toLowerCase()); if (laneIndex >= 0) { event.preventDefault(); releaseLane(laneIndex) } }
    function blur() { if (phase === 'playing') pauseGame(); pressedKeysRef.current.clear() }
    function visibilityChange() { if (document.hidden && phase === 'playing') pauseGame() }
    window.addEventListener('keydown', keyDown)
    window.addEventListener('keyup', keyUp)
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', visibilityChange)
    return () => { window.removeEventListener('keydown', keyDown); window.removeEventListener('keyup', keyUp); window.removeEventListener('blur', blur); document.removeEventListener('visibilitychange', visibilityChange) }
  }, [pauseGame, phase, pressLane, releaseLane, requestRestart, resumeGame])

  useEffect(() => () => { cancelAnimationFrame(animationRef.current); clearStagePunch(); timersRef.current.forEach(clearTimeout); clearTimeout(judgementTimerRef.current) }, [clearStagePunch])

  const details = useMemo(() => {
    const sourceText = formatSourceLabel(beatmap?.generationSource)
    const bpmText = beatmap?.bpm ? `${Math.round(beatmap.bpm)} BPM` : null
    const lengthText = activeBeatmap?.lengthLabel || null
    const controlsText = isHoloboxPortrait ? 'Touch lanes' : 'D F J K'
    return [sourceText, bpmText, lengthText, `${totalNotes} notes`, controlsText].filter(Boolean).join(' · ')
  }, [activeBeatmap?.lengthLabel, beatmap, isHoloboxPortrait, totalNotes])

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, volume))
  }, [song, volume])

  useEffect(() => {
    const video = videoRef.current
    const audio = audioRef.current
    if (!showMp4Background || !video || !audio) return
    video.currentTime = audio.currentTime
    if (phase === 'playing') video.play().catch(() => {})
  }, [phase, showMp4Background])

  const selectBackground = useCallback((mode) => {
    setBackgroundMode(mode)
    localStorage.setItem(BACKGROUND_MODE_KEY, mode)
    if (mode === 'video' && audioRef.current) {
      const currentSecs = audioRef.current.currentTime || 0
      lastBgFrameIndexRef.current = getActiveSceneFrameIndex(sceneFramesRef.current, currentSecs)
      setBackgroundTimeSecs(currentSecs)
    }
  }, [])

  const selectLyricFx = useCallback((mode) => {
    setLyricFxMode(mode)
    localStorage.setItem(LYRIC_FX_MODE_KEY, mode)
    if (mode !== 'full') clearStagePunch()
  }, [clearStagePunch])

  const selectLengthMode = useCallback((mode) => {
    writeLengthModeOverride(mode)
    setLengthOverride(mode)
  }, [])

  const protectPlaybackPosition = useCallback(() => {
    const audio = audioRef.current
    if (!audio || phase !== 'playing' || seekingRef.current) return
    const effectiveOffset = preview ? previewOffsetMs : (beatmap?.offsetMs || 0)
    const expectedSeconds = Math.max(0, (songTimeRef.current - effectiveOffset) / 1000)
    if (Math.abs(audio.currentTime - expectedSeconds) <= 0.25) return
    seekingRef.current = true
    audio.currentTime = expectedSeconds
    window.setTimeout(() => { seekingRef.current = false }, 0)
  }, [beatmap?.offsetMs, phase, preview, previewOffsetMs])

  const savePreviewOffset = useCallback(async () => {
    if (!preview || beatmap?.status !== 'DRAFT') return
    setPreviewBusy(true); setPreviewMessage('')
    try { await saveBeatmapSettings(songId, difficulty, previewOffsetMs, token); setSavedPreviewOffsetMs(previewOffsetMs); setPreviewMessage('Draft timing saved.') }
    catch (nextError) { setPreviewMessage(nextError.message) }
    finally { setPreviewBusy(false) }
  }, [beatmap?.status, difficulty, preview, previewOffsetMs, songId, token])

  const publishPreview = useCallback(async () => {
    if (!preview || beatmap?.status !== 'DRAFT') return
    setPreviewBusy(true); setPreviewMessage('')
    try { if (previewOffsetMs !== savedPreviewOffsetMs) await saveBeatmapSettings(songId, difficulty, previewOffsetMs, token); await publishBeatmap(songId, difficulty, token); setBeatmap((current) => ({ ...current, status: 'PUBLISHED', offsetMs: previewOffsetMs })); setPreviewMessage('Beatmap published.') }
    catch (nextError) { setPreviewMessage(nextError.message) }
    finally { setPreviewBusy(false) }
  }, [beatmap?.status, difficulty, preview, previewOffsetMs, savedPreviewOffsetMs, songId, token])

  return (
    <main className={`rhythm-page ${showVideoBackground ? 'has-video-background' : 'video-fallback'} lyric-fx-${lyricFxMode}`} ref={pageRef}>
      {showSceneFrameBackground && (
        <div aria-hidden="true" className="rhythm-background-video rhythm-background-frames" data-testid="rhythm-background-frames">
          {bgPreviousUrl && bgPreviousUrl !== bgActiveUrl && (
            <img alt="" className="rhythm-background-frame rhythm-background-frame--prev" decoding="async" src={bgPreviousUrl} />
          )}
          {bgActiveUrl && (
            <img
              alt=""
              className={`rhythm-background-frame rhythm-background-frame--active${isBgFrameTransitioning ? ' is-entering' : ''}`}
              decoding="async"
              key={bgActiveUrl}
              src={bgActiveUrl}
            />
          )}
        </div>
      )}
      {showMp4Background && <video aria-hidden="true" className="rhythm-background-video" loop muted playsInline ref={videoRef} src={song.videoUrl} />}
      {song?.audioUrl && <audio onEnded={finishAtAudioEnd} onLoadedMetadata={handleAudioLoadedMetadata} onSeeking={protectPlaybackPosition} preload="auto" ref={audioRef} src={song.audioUrl} />}
      <div className="rhythm-video-overlay" />
      {lyricFxMode !== 'off' && (
        <RhythmKineticStage
          audioTimeRef={audioTimeRef}
          beatHitPulseRef={beatHitPulseRef}
          fxMode={lyricFxMode}
          isHoloboxPortrait={isHoloboxPortrait}
          isReducedMotion={isReducedMotion}
          onCameraPunch={handleCameraPunch}
          phase={phase}
          script={kineticScript}
        />
      )}
      <section className="rhythm-shell">
        <nav className="game-top-icons" aria-label="Gameplay navigation">
          <button aria-label={preview ? 'Back to Studio' : 'Exit to rhythm song selection'} data-tooltip={preview ? 'Back to Studio' : 'Exit game'} onClick={requestExit} title={preview ? 'Back to Studio' : 'Exit game'} type="button"><ArrowLeft aria-hidden="true" /><span>{preview ? 'Studio' : 'Exit'}</span></button>
          <button aria-label="Enter fullscreen" data-tooltip="Fullscreen" onClick={() => document.documentElement.requestFullscreen?.()} title="Fullscreen" type="button"><Maximize2 aria-hidden="true" /><span>Fullscreen</span></button>
        </nav>
        <div className="game-layout">
          <aside className="side-panel stats-panel" aria-label="Game stats">
            <p className="panel-kicker">Live performance</p>
            <div><span>Hit Rate</span><strong className="rhythm-stat-value">{accuracy.toFixed(2)}%</strong></div>
            <div><span>Combo</span><strong className="rhythm-stat-value">{stats.combo}<small>x</small></strong></div>
            <div><span>Score</span><strong className="rhythm-stat-value">{stats.score.toLocaleString()}</strong></div>
            <div className="mini-stat"><span>Max combo</span><strong className="rhythm-stat-value">{stats.maxCombo}</strong></div>
            <div className="mini-stat"><span>Misses</span><strong className="rhythm-stat-value">{stats.judgements.MISS}</strong></div>
            <p className="current-summary">{judgement || 'Keep the rhythm'}</p>
          </aside>
          <div className="board-column">
            <section className="canvas-stage" aria-label="Four rhythm lanes">
              <canvas aria-label={isHoloboxPortrait ? 'Rising tap and hold notes' : 'Falling tap and hold notes'} ref={canvasRef} />
              {judgement && phase === 'playing' && <p className={`judgement judgement-${judgement.toLowerCase().replaceAll(' ', '-')}`}>{judgement}</p>}
              <div className="touch-lanes" aria-label="Touch lane controls">{LANES.map((lane, index) => <button aria-label={isHoloboxPortrait ? `Lane ${index + 1}` : `Lane ${index + 1}, ${lane.label}`} key={lane.key} onPointerCancel={() => releaseLane(index)} onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId); pressLane(index) }} onPointerUp={(event) => { event.preventDefault(); releaseLane(index) }} type="button" />)}</div>
            </section>
          </div>
          <aside className="side-panel settings-panel" aria-label="Game controls">
            <p className="panel-kicker">Run controls</p>
            <div className="game-controls">
              <button disabled={phase !== 'playing'} onClick={pauseGame} type="button"><Pause aria-hidden="true" /> Pause</button>
              <button disabled={!beatmap} onClick={requestRestart} type="button"><RotateCcw aria-hidden="true" /> Restart</button>
            </div>
            <p>Difficulty</p>
            <div className="difficulty-control">{DIFFICULTIES.map((level) => <button className={difficulty === level ? 'active' : ''} disabled={!['ready'].includes(phase) || loadingState === 'loading'} key={level} onClick={() => { setLoadingState('loading'); setError(''); setDifficulty(level) }} type="button">{level}</button>)}</div>
            <fieldset className="background-control length-control">
              <legend>Length</legend>
              <div className="background-options length-options">
                {LENGTH_OPTIONS.map((option) => (
                  <button
                    aria-pressed={lengthMode === option.key}
                    className={lengthMode === option.key ? 'is-active' : ''}
                    disabled={!['ready'].includes(phase) || loadingState === 'loading'}
                    key={option.key}
                    onClick={() => selectLengthMode(option.key)}
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="background-control">
              <legend>Background</legend>
              <div className="background-options">
                <button aria-pressed={!showVideoBackground} className={!showVideoBackground ? 'is-active' : ''} onClick={() => selectBackground('purple')} type="button">Purple</button>
                <button aria-pressed={showVideoBackground} className={showVideoBackground ? 'is-active' : ''} disabled={!hasVideoVisuals} onClick={() => selectBackground('video')} title={hasVideoVisuals ? 'Use the song music video as the background' : 'No music video is available for this song'} type="button">Music video</button>
              </div>
              {!hasVideoVisuals && loadingState !== 'loading' ? <small>Music video unavailable for this song.</small> : null}
            </fieldset>
            <fieldset className="background-control lyric-fx-control">
              <legend>Lyric FX</legend>
              <div className="background-options lyric-fx-options">
                {LYRIC_FX_MODES.map((option) => (
                  <button
                    aria-pressed={lyricFxMode === option.key}
                    className={lyricFxMode === option.key ? 'is-active' : ''}
                    key={option.key}
                    onClick={() => selectLyricFx(option.key)}
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <button className="settings-toggle" onClick={() => setDetailsOpen((open) => !open)} type="button"><SlidersHorizontal aria-hidden="true" /> {detailsOpen ? 'Hide details' : 'Show details'}</button>
            {detailsOpen && <div className="settings-details"><span>{details}</span><label>Note speed <output>{noteSpeed.toFixed(2)}x</output><input aria-label="Visual note speed" max="1.5" min="0.75" onChange={(event) => { const value = Number(event.target.value); setNoteSpeed(value); localStorage.setItem('rhythmNoteSpeed', value) }} step="0.05" type="range" value={noteSpeed} /></label><label>Volume <output>{Math.round(volume * 100)}%</output><input aria-label="Game volume" max="1" min="0" onChange={(event) => { const value = Number(event.target.value); setVolume(value); localStorage.setItem('rhythmVolume', value) }} step="0.05" type="range" value={volume} /></label>{!isHoloboxPortrait ? <span>Space / Esc pauses · R restarts</span> : null}</div>}
            {preview && <div className="preview-calibration" aria-label="Draft beatmap controls"><strong>Draft Preview</strong><p>Adjust timing if notes appear slightly early or late during preview.</p><label>Timing offset <output>{previewOffsetMs}ms</output><input aria-label="Draft preview timing offset" disabled={beatmap?.status !== 'DRAFT' || previewBusy} max="500" min="-500" onChange={(event) => setPreviewOffsetMs(Number(event.target.value))} step="5" type="range" value={previewOffsetMs} /></label><div><button disabled={beatmap?.status !== 'DRAFT' || previewBusy || previewOffsetMs === savedPreviewOffsetMs} onClick={savePreviewOffset} type="button">Save Offset</button><button disabled={beatmap?.status !== 'DRAFT' || previewBusy} onClick={publishPreview} type="button">Publish</button></div>{previewMessage && <span role="status">{previewMessage}</span>}</div>}
          </aside>
        </div>
        {error && <p className="game-message" role="alert">{error}</p>}
        {phase === 'ready' && <section className="pregame-overlay"><p className="eyebrow">{loadingState === 'loading' ? 'Loading stored chart' : loadingState === 'error' ? 'Chart unavailable' : preview ? 'Draft Preview' : 'Ready'}</p><h1>{song?.title || 'Rhythm game'}</h1><span>{activeBeatmap?.lengthLabel ? `${difficulty.toUpperCase()} · ${activeBeatmap.lengthLabel.toUpperCase()}` : difficulty.toUpperCase()}</span>{isHoloboxPortrait && loadingState === 'ready' ? <p className="rhythm-holobox-hint">Tap each lane as notes rise into the top target bar.</p> : null}<button className="overlay-start-button" disabled={loadingState !== 'ready'} onClick={startCountdown} type="button"><Play aria-hidden="true" /> Start</button></section>}
        {phase === 'countdown' && <section aria-live="assertive" className="countdown-overlay">{countdown}</section>}
        {phase === 'paused' && <section className="pause-overlay"><p className="eyebrow">Paused</p><h1>Take a breath</h1><p>{isHoloboxPortrait ? 'Tap Resume when you’re ready.' : 'Press Space or Escape to resume.'}</p><div><button onClick={resumeGame} type="button"><Play aria-hidden="true" /> Resume</button><button onClick={requestRestart} type="button"><RotateCcw aria-hidden="true" /> Restart</button></div></section>}
        <div aria-label={`${Math.round(progress)}% through song`} aria-valuemax="100" aria-valuemin="0" aria-valuenow={Math.round(progress)} className="game-progress" role="progressbar"><span style={{ width: `${progress}%` }} /></div>
      </section>
    </main>
  )
}
