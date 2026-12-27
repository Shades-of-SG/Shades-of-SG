import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { Play, Pause, SkipBack, SkipForward, Maximize, Minimize, Subtitles } from 'lucide-react'
import { getActiveCaptionText, normalizeCaptionSegments } from '../../utils/captions'
import { getActiveSceneFrameIndex, normalizeSceneFrames, resolveSceneFrameAspectRatio } from '../../utils/sceneFrames'
import useSceneFramePlayback from '../../hooks/useSceneFramePlayback'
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
  poster,
  aspectRatio = null,
  onPlay,
  onPause,
}) {
  const mediaRef = useRef(null)
  const wrapperRef = useRef(null)
  const lastFrameIndexRef = useRef(0)

  const [isPlaying, setIsPlaying] = useState(false)
  const [hasStarted, setHasStarted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [detectedAspectRatio, setDetectedAspectRatio] = useState(null)
  const [showCaptions, setShowCaptions] = useState(true)
  const [isFullscreen, setIsFullscreen] = useState(false)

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
      if (mediaRef.current && !mediaRef.current.paused) {
        setShowControls(false)
      }
    }, 2500)
  }, [])

  useEffect(() => {
    if (!useSceneFrameMode || !isPlaying) return undefined
    let rafId = null
    const tick = () => {
      const media = mediaRef.current
      if (media && !media.paused) {
        const nextIdx = getActiveSceneFrameIndex(normalizedFrames, media.currentTime)
        if (nextIdx !== lastFrameIndexRef.current) {
          lastFrameIndexRef.current = nextIdx
          setCurrentTime(media.currentTime)
        }
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [useSceneFrameMode, isPlaying, normalizedFrames])

  useEffect(() => {
    if (!isPlaying) {
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current)
      const timer = setTimeout(() => setShowControls(true), 0)
      return () => clearTimeout(timer)
    } else if (isFullscreen) {
      const timer = setTimeout(() => handleMouseMove(), 0)
      return () => clearTimeout(timer)
    }
  }, [isPlaying, isFullscreen, handleMouseMove])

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
    setHasStarted(true)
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
    setHasStarted(true)
    if (useSceneFrameMode) {
      lastFrameIndexRef.current = getActiveSceneFrameIndex(normalizedFrames, nextTime)
      setCurrentTime(nextTime)
    }
  }, [useSceneFrameMode, normalizedFrames])

  const handleSeek = useCallback((e) => {
    const t = Number(e.target.value)
    if (!mediaRef.current || !Number.isFinite(t)) return
    mediaRef.current.currentTime = t
    setHasStarted(true)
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
  }, [togglePlay, handleSkipBack, handleSkipForward, toggleFullscreen])

  // Determine whether controls overlay should be visible
  const controlsVisible = !isFullscreen || showControls
  const cursorStyle = (isFullscreen && !showControls) ? 'none' : 'default'

  return (
    <div
      className="custom-video-player"
      onMouseMove={isFullscreen ? handleMouseMove : undefined}
      onPointerDown={isFullscreen ? handleMouseMove : undefined}
      ref={wrapperRef}
      style={{ cursor: cursorStyle }}
    >
      {/* ── Media Element (full-res scene frames + audio, or video fallback) ── */}
      <div className={`custom-video-player__stage${isFullscreen ? ' is-fullscreen' : ''}`} data-aspect-ratio={effectiveAspectRatio}>
        {useSceneFrameMode ? (
          <>
            <audio
              onEnded={() => {
                setIsPlaying(false)
                setCurrentTime(0)
                lastFrameIndexRef.current = 0
              }}
              onLoadedMetadata={(e) => {
                setDuration(e.currentTarget.duration)
                setCurrentTime(0)
                lastFrameIndexRef.current = 0
              }}
              onPause={() => { setIsPlaying(false); onPause?.() }}
              onPlay={() => { setHasStarted(true); setIsPlaying(true); onPlay?.() }}
              onTimeUpdate={(e) => {
                const nextTime = e.currentTarget.currentTime
                lastFrameIndexRef.current = getActiveSceneFrameIndex(normalizedFrames, nextTime)
                setCurrentTime(nextTime)
              }}
              preload="metadata"
              ref={mediaRef}
              src={audioSrc}
            />
            <div
              className="custom-video-player__frame-stage"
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
            className={`custom-video-player__video${isFullscreen ? ' is-fullscreen' : ''}`}
            data-aspect-ratio={effectiveAspectRatio}
            onClick={togglePlay}
            onEnded={() => { setIsPlaying(false); setCurrentTime(0) }}
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration)
              setCurrentTime(0)
              const { videoWidth, videoHeight } = e.currentTarget
              if (videoWidth > 0 && videoHeight > 0) {
                setDetectedAspectRatio(resolveSceneFrameAspectRatio(null, videoWidth, videoHeight))
              }
            }}
            onPause={() => { setIsPlaying(false); onPause?.() }}
            onPlay={() => { setHasStarted(true); setIsPlaying(true); onPlay?.() }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            playsInline
            poster={poster}
            ref={mediaRef}
            src={src}
          />
        )}

        {/* ── Caption Overlay ── */}
        {showCaptions && activeCaptionText && (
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

        {/* CC Toggle (only if we have caption data) */}
        {hasCaptions && (
          <button
            aria-label={showCaptions ? 'Hide Captions' : 'Show Captions'}
            aria-pressed={showCaptions}
            className={`custom-video-player__btn${showCaptions ? '' : ' is-captions-off'}`}
            onClick={() => setShowCaptions(prev => !prev)}
            title={showCaptions ? 'Hide Captions' : 'Show Captions'}
            type="button"
          >
            <Subtitles size={18} />
          </button>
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
