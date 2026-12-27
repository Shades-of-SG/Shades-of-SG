import { useEffect, useMemo, useRef, useState } from 'react'
import { findActiveCueState } from '../../utils/kineticLyricsResolver'
import KineticLyricStage from './KineticLyricStage'
import KineticVfxCanvas from './KineticVfxCanvas'
import './kineticLyrics.css'

const EMPTY_STATE = { cueIndex: -1, wordIndex: -1, cue: null, visibleWords: [], activeWord: null }

export default function RhythmKineticStage({
  anchorMode = null,
  audioTimeRef,
  beatHitPulseRef,
  fxMode = 'full',
  isHoloboxPortrait = false,
  isReducedMotion = false,
  onCameraPunch,
  pausedTimeMs = null,
  phase = 'ready',
  script,
}) {
  const resolvedAnchor = anchorMode || (isHoloboxPortrait ? 'holobox' : 'desktop')
  const [activeState, setActiveState] = useState(EMPTY_STATE)
  const [isInverted, setIsInverted] = useState(false)
  const lastIndicesRef = useRef({ cueIndex: -1, wordIndex: -1 })

  const pausedState = useMemo(() => {
    if (fxMode === 'off' || phase !== 'paused' || !Number.isFinite(pausedTimeMs)) return null
    return findActiveCueState(script?.cues, pausedTimeMs)
  }, [fxMode, pausedTimeMs, phase, script])

  useEffect(() => {
    if (fxMode === 'off' || phase !== 'playing') {
      if (phase === 'ready' || phase === 'finished') {
        lastIndicesRef.current = { cueIndex: -1, wordIndex: -1 }
      }
      return undefined
    }

    const cues = Array.isArray(script?.cues) ? script.cues : []
    if (cues.length === 0) return undefined

    let rafId = null
    const poll = () => {
      const audioMs = Number(audioTimeRef?.current) || 0
      const next = findActiveCueState(cues, audioMs)
      if (
        next.cueIndex !== lastIndicesRef.current.cueIndex
        || next.wordIndex !== lastIndicesRef.current.wordIndex
      ) {
        lastIndicesRef.current = { cueIndex: next.cueIndex, wordIndex: next.wordIndex }
        setActiveState(next)
      }
      rafId = requestAnimationFrame(poll)
    }

    rafId = requestAnimationFrame(poll)
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [audioTimeRef, fxMode, phase, script])

  if (fxMode === 'off') return null

  const visibleState = phase === 'ready' || phase === 'finished'
    ? EMPTY_STATE
    : phase === 'paused' && pausedState
      ? pausedState
      : activeState

  const rawMode = visibleState?.cue?.mode
  const effectiveMode = rawMode
    ? (fxMode === 'subtle' && rawMode === 'glitch_cut' ? 'phrase_build' : rawMode)
    : null
  const cueIntensity = !effectiveMode
    ? 'idle'
    : (effectiveMode === 'hero_word' || effectiveMode === 'hero_3d' || effectiveMode === 'glitch_cut')
      ? 'hero'
      : 'phrase'

  return (
    <div
      aria-hidden="true"
      className="rhythm-kinetic-stage"
      data-anchor={resolvedAnchor}
      data-cue-intensity={cueIntensity}
      data-testid="rhythm-kinetic-stage"
    >
      <KineticVfxCanvas
        anchorMode={resolvedAnchor}
        audioTimeRef={audioTimeRef}
        beatHitPulseRef={beatHitPulseRef}
        fxMode={fxMode}
        isHoloboxPortrait={isHoloboxPortrait}
        isReducedMotion={isReducedMotion}
        onCameraPunch={onCameraPunch}
        onInvertFlashChange={setIsInverted}
        phase={phase}
        script={script}
      />
      <KineticLyricStage
        activeState={visibleState}
        anchorMode={resolvedAnchor}
        fxMode={fxMode}
        isHoloboxPortrait={isHoloboxPortrait}
        isInverted={fxMode === 'full' && isInverted}
        palette={script?.palette}
      />
    </div>
  )
}
