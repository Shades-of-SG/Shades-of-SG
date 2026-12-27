import { useState, useRef, useEffect, useCallback, useMemo, useId } from 'react'
import { Play, Pause, SkipBack, SkipForward, Maximize, Minimize, Subtitles, ChevronUp, Check } from 'lucide-react'
import { getActiveCaptionText, normalizeCaptionSegments } from '../../utils/captions'
import { resolveKineticLyricsScript } from '../../utils/kineticLyricsResolver'
import { getActiveSceneFrameIndex, normalizeSceneFrames, resolveSceneFrameAspectRatio } from '../../utils/sceneFrames'
import useSceneFramePlayback from '../../hooks/useSceneFramePlayback'
import RhythmKineticStage from '../rhythm/RhythmKineticStage'
import './CustomVideoPlayer.css'

/**
 * A reusable video player with custom controls, time-synced captions,
 * and fullscreen support. UI inspired by the VideoEditor's control bar.
 *
 * @param {Object} props
 * @param {string} props.src - Video source URL
 * @param {Array<{start:number, end:number, text:string}>|null} props.transcriptionSegments - Timed captions
 * @param {string} [props.poster] - Poster image URL
 * @param {() => void} [props.onPlay] - Called when video starts playing
 * @param {() => void} [props.onPause] - Called when video pauses
 */

function formatTime(secs) {
  if (!Number.isFinite(secs)) return '0:00'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

export default function CustomVideoPlayer({
  src,
  audioSrc = '',
  sceneFrames = null,
  transcriptionSegments = null,
  kineticLyrics = null,
  songTitle = '',
  songDurationSecs = null,
  poster,
  aspectRatio = null,
  onPlay,
  onPause,
}) {
  const mediaRef = useRef(null)
  const wrapperRef = useRef(null)
  const stageRef = useRef(null)
  const lastFrameIndexRef = useRef(0)
  const audioTimeRef = useRef(0)
  const beatHitPulseRef = useRef(0)
  const punchAnimRef = useRef(null)
  const captionControlRef = useRef(null)
  const captionTriggerRef = useRef(null)
  const captionMenuRef = useRef(null)
  const captionMenuOpenRef = useRef(false)
  const captionMenuId = useId()

  const [isPlaying, setIsPlaying] = useState(false)
  const [hasStarted, setHasStarted] = useState(false)
  const [hasEnded, setHasEnded] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [detectedAspectRatio, setDetectedAspectRatio] = useState(null)
  const [showCaptions, setShowCaptions] = useState(true)
  const [captionStyle, setCaptionStyle] = useState('classic')
  const [isCaptionMenuOpen, setIsCaptionMenuOpen] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isReducedMotion, setIsReducedMotion] = useState(() => (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ))

  const normalizedFrames = useMemo(
    () => normalizeSceneFrames(sceneFrames),
    [sceneFrames]
  )
  const useSceneFrameMode = normalizedFrames.length > 0 && Boolean(audioSrc)
  const { activeIndex, activeUrl, previousUrl, isTransitioning } = useSceneFramePlayback(
    normalizedFrames,
    currentTime,
    { enabled: useSceneFrameMode, overrideUrl: !hasStarted && poster ? poster : '' }
  )

  const effectiveAspectRatio = aspectRatio || detectedAspectRatio || '16:9'

  // Auto-hide controls in fullscreen
  const [showControls, setShowControls] = useState(true)
  const controlsTimeoutRef = useRef(null)

  const normalizedSegments = useMemo(
    () => normalizeCaptionSegments(transcriptionSegments),
    [transcriptionSegments]
  )
  const hasCaptions = normalizedSegments.length > 0

  // Find the active caption for the current playback time
  const activeCaptionText = useMemo(
    () => (hasCaptions ? getActiveCaptionText(normalizedSegments, currentTime) : ''),
    [normalizedSegments, currentTime, hasCaptions]
  )

  const kineticScript = useMemo(() => {
    if (!hasCaptions && !kineticLyrics) return null
    return resolveKineticLyricsScript(
      {
        title: songTitle,
        durationSecs: songDurationSecs || 120,
        transcriptionSegments,
        rhythmKineticLyrics: kineticLyrics,
      },
      null,
    )
  }, [hasCaptions, kineticLyrics, songTitle, songDurationSecs, transcriptionSegments])

  const hasKineticLyrics = Array.isArray(kineticScript?.cues) && kineticScript.cues.length > 0
  const hasAnyCaptions = hasCaptions || hasKineticLyrics
  const effectiveCaptionStyle = !hasCaptions && hasKineticLyrics ? 'kinetic' : captionStyle
  const isKineticActive = showCaptions && effectiveCaptionStyle === 'kinetic' && hasKineticLyrics
  const kineticPhase = isPlaying
    ? 'playing'
    : hasEnded
      ? 'finished'
      : (hasStarted || currentTime > 0)
        ? 'paused'
        : 'ready'

  useEffect(() => {
    captionMenuOpenRef.current = isCaptionMenuOpen
  }, [isCaptionMenuOpen])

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
    if (stageRef.current) {
      stageRef.current.style.setProperty('--stage-scale', '1')
      stageRef.current.style.setProperty('--stage-shake-x', '0px')
      stageRef.current.style.setProperty('--stage-shake-y', '0px')
      stageRef.current.style.setProperty('--stage-filter', 'none')
    }
  }, [])

  const handleCameraPunch = useCallback(() => {
    if (!isKineticActive || isReducedMotion || !stageRef.current) return
    clearStagePunch()
    const startedAt = performance.now()
    const durationMs = 260
    const step = (now) => {
      const el = stageRef.current
      if (!el) {
        punchAnimRef.current = null
        return
      }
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
  }, [clearStagePunch, isKineticActive, isReducedMotion])

  useEffect(() => {
    if (!isKineticActive) clearStagePunch()
  }, [clearStagePunch, isKineticActive])

  useEffect(() => {
    return () => {
      clearStagePunch()
    }
  }, [clearStagePunch])

  const focusMenuOption = useCallback((index = 0) => {
    const options = Array.from(captionMenuRef.current?.querySelectorAll('[role="menuitemradio"]') || [])
    if (options.length === 0) return
    const target = options[((index % options.length) + options.length) % options.length]
    target?.focus({ preventScroll: true })
  }, [])

  const selectCaptionStyle = useCallback((nextStyle) => {
    setCaptionStyle(nextStyle)
    setShowCaptions(true)
    setIsCaptionMenuOpen(false)
    captionTriggerRef.current?.focus({ preventScroll: true })
  }, [])

  const handleCaptionTriggerKeyDown = useCallback((e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setIsCaptionMenuOpen(true)
      const preferredIndex = captionStyle === 'kinetic' ? 1 : 0
      requestAnimationFrame(() => focusMenuOption(preferredIndex))
    }
  }, [captionStyle, focusMenuOption])

  const handleCaptionMenuKeyDown = useCallback((e) => {
    const options = Array.from(captionMenuRef.current?.querySelectorAll('[role="menuitemradio"]') || [])
    const currentIndex = options.indexOf(document.activeElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setIsCaptionMenuOpen(false)
      captionTriggerRef.current?.focus({ preventScroll: true })
    } else if (e.key === 'Tab') {
      setIsCaptionMenuOpen(false)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      focusMenuOption(currentIndex < 0 ? 0 : currentIndex + 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusMenuOption(currentIndex < 0 ? options.length - 1 : currentIndex - 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      focusMenuOption(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      focusMenuOption(options.length - 1)
    }
  }, [focusMenuOption])

  useEffect(() => {
    if (!isCaptionMenuOpen) return undefined
    const handlePointerDown = (event) => {
      if (!captionControlRef.current?.contains(event.target)) {
        setIsCaptionMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [isCaptionMenuOpen])

  // ── Fullscreen handling ──
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement)
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange)
  }, [])

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      wrapperRef.current?.requestFullscreen().catch(err => {
        console.warn('Error attempting to enable fullscreen:', err)
      })
    } else {
      document.exitFullscreen()
    }
  }, [])

  // ── Auto-hide controls in fullscreen ──
  const handleMouseMove = useCallback(() => {
    setShowControls(true)
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current)
    controlsTimeoutRef.current = setTimeout(() => {
      if (mediaRef.current && !mediaRef.current.paused && !captionMenuOpenRef.current) {
        setShowControls(false)
      }
    }, 2500)
  }, [])

  useEffect(() => {
    if ((!useSceneFrameMode && !isKineticActive) || !isPlaying) return undefined
    let rafId = null
    const tick = () => {
      const media = mediaRef.current
      if (media && !media.paused) {
        audioTimeRef.current = (media.currentTime || 0) * 1000
        if (useSceneFrameMode) {
          const nextIdx = getActiveSceneFrameIndex(normalizedFrames, media.currentTime)
          if (nextIdx !== lastFrameIndexRef.current) {
            lastFrameIndexRef.current = nextIdx
            setCurrentTime(media.currentTime)
          }
        }
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [useSceneFrameMode, isKineticActive, isPlaying, normalizedFrames])

  useEffect(() => {
    if (!isPlaying || isCaptionMenuOpen) {
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current)
      const timer = setTimeout(() => setShowControls(true), 0)
      return () => clearTimeout(timer)
    } else if (isFullscreen) {
      const timer = setTimeout(() => handleMouseMove(), 0)
      return () => clearTimeout(timer)
    }
  }, [isPlaying, isFullscreen, isCaptionMenuOpen, handleMouseMove])

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current)
    }
  }, [])

  // ── Playback controls ──
  const togglePlay = useCallback(async () => {
    if (!mediaRef.current) return
    if (!mediaRef.current.paused) {
      mediaRef.current.pause()
    } else {
      try {
        await mediaRef.current.play()
      } catch {
        // play() rejected (e.g. user hasn't interacted with the page yet)
      }
    }
  }, [])

  const handleSkipBack = useCallback(() => {
    if (!mediaRef.current) return
    const nextTime = Math.max(0, mediaRef.current.currentTime - 5)
    mediaRef.current.currentTime = nextTime
    audioTimeRef.current = nextTime * 1000
    setHasStarted(true)
    setHasEnded(false)
    if (useSceneFrameMode) {
      lastFrameIndexRef.current = getActiveSceneFrameIndex(normalizedFrames, nextTime)
      setCurrentTime(nextTime)
    }
  }, [useSceneFrameMode, normalizedFrames])

  const handleSkipForward = useCallback(() => {
    if (!mediaRef.current) return
    const nextTime = Math.min(
      mediaRef.current.duration || 0,
      mediaRef.current.currentTime + 5
    )
    mediaRef.current.currentTime = nextTime
    audioTimeRef.current = nextTime * 1000
    setHasStarted(true)
    setHasEnded(false)
    if (useSceneFrameMode) {
      lastFrameIndexRef.current = getActiveSceneFrameIndex(normalizedFrames, nextTime)
      setCurrentTime(nextTime)
    }
  }, [useSceneFrameMode, normalizedFrames])

  const handleSeek = useCallback((e) => {
    const t = Number(e.target.value)
    if (!mediaRef.current || !Number.isFinite(t)) return
    mediaRef.current.currentTime = t
    audioTimeRef.current = t * 1000
    setHasStarted(true)
    setHasEnded(false)
    if (useSceneFrameMode) {
      lastFrameIndexRef.current = getActiveSceneFrameIndex(normalizedFrames, t)
    }
    setCurrentTime(t)
  }, [useSceneFrameMode, normalizedFrames])

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const handleKeyDown = (e) => {
      const activeEl = document.activeElement
      const isInput =
        activeEl?.tagName === 'INPUT' ||
        activeEl?.tagName === 'TEXTAREA' ||
        activeEl?.isContentEditable ||
        e.target?.tagName === 'INPUT' ||
        e.target?.tagName === 'TEXTAREA' ||
        e.target?.isContentEditable

      if (isInput) return
      if (isCaptionMenuOpen && (e.code === 'Space' || e.code === 'ArrowLeft' || e.code === 'ArrowRight')) return
      if (
        captionControlRef.current?.contains(activeEl)
        && (e.code === 'Space' || e.code === 'ArrowLeft' || e.code === 'ArrowRight')
      ) {
        return
      }

      if (e.code === 'Space') {
        e.preventDefault()
        togglePlay()
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault()
        handleSkipBack()
      } else if (e.code === 'ArrowRight') {
        e.preventDefault()
        handleSkipForward()
      } else if (e.key === 'c' || e.key === 'C') {
        e.preventDefault()
        setShowCaptions((prev) => !prev)
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        toggleFullscreen()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [togglePlay, handleSkipBack, handleSkipForward, toggleFullscreen, isCaptionMenuOpen])

  // Determine whether controls overlay should be visible
  const controlsVisible = !isFullscreen || showControls || isCaptionMenuOpen
  const cursorStyle = (isFullscreen && !showControls && !isCaptionMenuOpen) ? 'none' : 'default'

  return (
    <div
      className="custom-video-player"
      onMouseMove={isFullscreen ? handleMouseMove : undefined}
      onPointerDown={isFullscreen ? handleMouseMove : undefined}
      ref={wrapperRef}
      style={{ cursor: cursorStyle }}
    >
      {/* ── Media Element (full-res scene frames + audio, or video fallback) ── */}
      <div
        className={`custom-video-player__stage${isFullscreen ? ' is-fullscreen' : ''}`}
        data-aspect-ratio={effectiveAspectRatio}
        ref={stageRef}
      >
        {useSceneFrameMode ? (
          <>
            <audio
              onEnded={() => {
                setIsPlaying(false)
                setHasEnded(true)
                setCurrentTime(0)
                audioTimeRef.current = 0
                lastFrameIndexRef.current = 0
                clearStagePunch()
              }}
              onLoadedMetadata={(e) => {
                setDuration(e.currentTarget.duration)
                setCurrentTime(0)
                audioTimeRef.current = 0
                setHasEnded(false)
                lastFrameIndexRef.current = 0
              }}
              onPause={() => { setIsPlaying(false); onPause?.() }}
              onPlay={(e) => {
                audioTimeRef.current = (e.currentTarget.currentTime || 0) * 1000
                setHasStarted(true)
                setHasEnded(false)
                setIsPlaying(true)
                onPlay?.()
              }}
              onTimeUpdate={(e) => {
                const nextTime = e.currentTarget.currentTime
                audioTimeRef.current = nextTime * 1000
                lastFrameIndexRef.current = getActiveSceneFrameIndex(normalizedFrames, nextTime)
                setCurrentTime(nextTime)
              }}
              preload="metadata"
              ref={mediaRef}
              src={audioSrc}
            />
            <div
              className={`custom-video-player__frame-stage${isKineticActive ? ' is-kinetic-active' : ''}`}
              data-testid="scene-frame-stage"
              onClick={togglePlay}
            >
              {previousUrl && previousUrl !== activeUrl && (
                <img
                  alt=""
                  aria-hidden="true"
                  className="custom-video-player__frame-img custom-video-player__frame-img--prev"
                  decoding="async"
                  src={previousUrl}
                />
              )}
              {activeUrl && (
                <img
                  alt="Music video scene"
                  className={`custom-video-player__frame-img custom-video-player__frame-img--active${isTransitioning ? ' is-entering' : ''}`}
                  decoding="async"
                  fetchPriority={activeIndex <= 0 ? 'high' : undefined}
                  key={activeUrl}
                  onLoad={(e) => {
                    if (aspectRatio) return
                    const { naturalWidth, naturalHeight } = e.currentTarget
                    if (naturalWidth > 0 && naturalHeight > 0) {
                      setDetectedAspectRatio(resolveSceneFrameAspectRatio(null, naturalWidth, naturalHeight))
                    }
                  }}
                  src={activeUrl}
                />
              )}
            </div>
          </>
        ) : (
          <video
            className={`custom-video-player__video${isFullscreen ? ' is-fullscreen' : ''}${isKineticActive ? ' is-kinetic-active' : ''}`}
            data-aspect-ratio={effectiveAspectRatio}
            onClick={togglePlay}
            onEnded={() => {
              setIsPlaying(false)
              setHasEnded(true)
              setCurrentTime(0)
              audioTimeRef.current = 0
              clearStagePunch()
            }}
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration)
              setCurrentTime(0)
              audioTimeRef.current = 0
              setHasEnded(false)
              const { videoWidth, videoHeight } = e.currentTarget
              if (videoWidth > 0 && videoHeight > 0) {
                setDetectedAspectRatio(resolveSceneFrameAspectRatio(null, videoWidth, videoHeight))
              }
            }}
            onPause={() => { setIsPlaying(false); onPause?.() }}
            onPlay={(e) => {
              audioTimeRef.current = (e.currentTarget.currentTime || 0) * 1000
              setHasStarted(true)
              setHasEnded(false)
              setIsPlaying(true)
              onPlay?.()
            }}
            onTimeUpdate={(e) => {
              const nextTime = e.currentTarget.currentTime
              audioTimeRef.current = nextTime * 1000
              setCurrentTime(nextTime)
            }}
            playsInline
            poster={poster}
            ref={mediaRef}
            src={src}
          />
        )}

        {/* ── Kinetic Lyrics VFX Stage ── */}
        {isKineticActive && (
          <RhythmKineticStage
            anchorMode="player"
            audioTimeRef={audioTimeRef}
            beatHitPulseRef={beatHitPulseRef}
            fxMode="full"
            isReducedMotion={isReducedMotion}
            onCameraPunch={handleCameraPunch}
            pausedTimeMs={currentTime * 1000}
            phase={kineticPhase}
            script={kineticScript}
          />
        )}

        {/* ── Caption Overlay ── */}
        {showCaptions && effectiveCaptionStyle === 'classic' && activeCaptionText && (
          <div
            className={`custom-video-player__captions${isFullscreen && controlsVisible ? ' is-fullscreen-controls' : ''}`}
            style={{ opacity: controlsVisible || !isFullscreen ? 1 : 0.9 }}
          >
            <p className="custom-video-player__caption-text">
              {activeCaptionText}
            </p>
          </div>
        )}

        {/* ── Fullscreen Toggle (top-right) ── */}
        <button
          aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          className="custom-video-player__fs-toggle"
          onClick={toggleFullscreen}
          style={{
            opacity: controlsVisible ? 1 : 0,
            pointerEvents: controlsVisible ? 'auto' : 'none',
          }}
          title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          type="button"
        >
          {isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
        </button>
      </div>

      {/* ── Controls Bar ── */}
      <div
        className={`custom-video-player__controls${isFullscreen ? ' is-fullscreen' : ''}`}
        style={isFullscreen ? {
          opacity: controlsVisible ? 1 : 0,
          transform: controlsVisible ? 'translateY(0)' : 'translateY(100%)',
          pointerEvents: controlsVisible ? 'auto' : 'none',
        } : undefined}
      >
        {/* Skip Back */}
        <button
          aria-label="Back 5s"
          className="custom-video-player__btn"
          onClick={handleSkipBack}
          title="Back 5s"
          type="button"
        >
          <SkipBack size={18} />
        </button>

        {/* Play / Pause */}
        <button
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="custom-video-player__play"
          onClick={togglePlay}
          title={isPlaying ? 'Pause' : 'Play'}
          type="button"
        >
          {isPlaying ? <Pause size={20} /> : <Play size={20} style={{ marginLeft: '2px' }} />}
        </button>

        {/* Skip Forward */}
        <button
          aria-label="Forward 5s"
          className="custom-video-player__btn"
          onClick={handleSkipForward}
          title="Forward 5s"
          type="button"
        >
          <SkipForward size={18} />
        </button>

        {/* CC Split Toggle & Caption Style Menu */}
        {hasAnyCaptions && (
          <div className="custom-video-player__caption-control" ref={captionControlRef}>
            <div className={`custom-video-player__caption-group${isKineticActive ? ' is-kinetic' : ''}`}>
              <button
                aria-label={showCaptions ? 'Hide Captions' : 'Show Captions'}
                aria-pressed={showCaptions}
                className={`custom-video-player__btn custom-video-player__caption-toggle${showCaptions ? '' : ' is-captions-off'}`}
                onClick={() => setShowCaptions(prev => !prev)}
                title={showCaptions ? 'Hide Captions' : 'Show Captions'}
                type="button"
              >
                <Subtitles size={18} />
              </button>
              {hasCaptions && hasKineticLyrics && (
                <button
                  aria-controls={captionMenuId}
                  aria-expanded={isCaptionMenuOpen}
                  aria-haspopup="menu"
                  aria-label="Caption style"
                  className={`custom-video-player__caption-chevron${isCaptionMenuOpen ? ' is-open' : ''}`}
                  onClick={() => setIsCaptionMenuOpen(prev => !prev)}
                  onKeyDown={handleCaptionTriggerKeyDown}
                  ref={captionTriggerRef}
                  title="Caption style"
                  type="button"
                >
                  <ChevronUp aria-hidden="true" size={14} />
                </button>
              )}
            </div>
            {hasCaptions && hasKineticLyrics && isCaptionMenuOpen && (
              <div
                aria-label="Caption style"
                className="custom-video-player__caption-menu"
                id={captionMenuId}
                onKeyDown={handleCaptionMenuKeyDown}
                ref={captionMenuRef}
                role="menu"
              >
                <div aria-label="Caption style options" role="group">
                  <button
                    aria-checked={captionStyle === 'classic'}
                    className={`custom-video-player__caption-option${captionStyle === 'classic' ? ' is-selected' : ''}`}
                    onClick={() => selectCaptionStyle('classic')}
                    role="menuitemradio"
                    type="button"
                  >
                    <span aria-hidden="true" className="custom-video-player__caption-check">
                      {captionStyle === 'classic' ? <Check size={15} /> : null}
                    </span>
                    <span className="custom-video-player__caption-option-copy">
                      <span className="custom-video-player__caption-option-title">Classic</span>
                      <span className="custom-video-player__caption-option-desc">Standard bottom subtitles</span>
                    </span>
                  </button>
                  <button
                    aria-checked={captionStyle === 'kinetic'}
                    className={`custom-video-player__caption-option${captionStyle === 'kinetic' ? ' is-selected' : ''}`}
                    onClick={() => selectCaptionStyle('kinetic')}
                    role="menuitemradio"
                    type="button"
                  >
                    <span aria-hidden="true" className="custom-video-player__caption-check">
                      {captionStyle === 'kinetic' ? <Check size={15} /> : null}
                    </span>
                    <span className="custom-video-player__caption-option-copy">
                      <span className="custom-video-player__caption-option-title">Kinetic FX</span>
                      <span className="custom-video-player__caption-option-desc">Rhythm-style animated lyrics</span>
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Time */}
        <span className="custom-video-player__time">
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>

        {/* Scrubber Container */}
        <div className="custom-video-player__scrubber-wrap">
          <input
            aria-label="Video progress"
            className="custom-video-scrubber"
            max={duration || 0}
            min="0"
            onChange={handleSeek}
            step="0.1"
            style={{
              background: `linear-gradient(90deg, #7c3aed ${duration ? (currentTime / duration) * 100 : 0}%, rgba(255, 255, 255, 0.2) ${duration ? (currentTime / duration) * 100 : 0}%)`,
            }}
            type="range"
            value={currentTime}
          />
        </div>

        {/* Fullscreen (inline, for non-fullscreen mode) */}
        {!isFullscreen && (
          <button
            aria-label="Fullscreen"
            className="custom-video-player__btn"
            onClick={toggleFullscreen}
            title="Fullscreen"
            type="button"
          >
            <Maximize size={18} />
          </button>
        )}
      </div>
    </div>
  )
}
