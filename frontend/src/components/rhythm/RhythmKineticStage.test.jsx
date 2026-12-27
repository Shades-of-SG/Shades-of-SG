import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RhythmKineticStage from './RhythmKineticStage'

const sampleScript = {
  version: 1,
  vibe: 'hero_3d_edit',
  resolvedVibe: 'hero_3d_edit',
  source: 'AI',
  palette: { primary: '#f8fafc', accent: '#ff2d55', secondary: '#38bdf8', particleColor: '#ff4d8d' },
  ambientParticles: 'embers',
  cues: [
    {
      lineIndex: 0,
      startMs: 1000,
      endMs: 3000,
      mode: 'phrase_build',
      font: 'condensed',
      lineVfx: null,
      words: [
        { text: 'the', startMs: 1000, endMs: 1400, emphasis: 'normal', color: null, vfx: null },
        { text: 'piece', startMs: 1400, endMs: 2100, emphasis: 'normal', color: null, vfx: null },
        { text: 'clarity', startMs: 2100, endMs: 3000, emphasis: 'climax', color: '#ff2d55', vfx: 'glass_shatter' },
      ],
    },
    {
      lineIndex: 1,
      startMs: 3500,
      endMs: 5500,
      mode: 'hero_3d',
      font: 'impact',
      lineVfx: null,
      words: [
        { text: 'RELENTLESSLY', startMs: 3500, endMs: 5500, emphasis: 'climax', color: '#ff2d55', vfx: null },
      ],
    },
    {
      lineIndex: 2,
      startMs: 6000,
      endMs: 7500,
      mode: 'glitch_cut',
      font: 'impact',
      lineVfx: 'invert_flash',
      words: [
        { text: 'DROP', startMs: 6000, endMs: 7500, emphasis: 'climax', color: '#ff2d55', vfx: 'camera_punch' },
      ],
    },
  ],
  vfxEvents: [
    { type: 'glass_shatter', timeMs: 2100, color: '#ff2d55', cueIndex: 0 },
    { type: 'invert_flash', timeMs: 6000, color: '#ff2d55', cueIndex: 2 },
    { type: 'camera_punch', timeMs: 6000, color: '#ff2d55', cueIndex: 2 },
  ],
}

describe('RhythmKineticStage', () => {
  let callbacks = []

  beforeEach(() => {
    callbacks = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb) => {
      callbacks.push(cb)
      return callbacks.length
    }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      arc: vi.fn(), beginPath: vi.fn(), clearRect: vi.fn(), closePath: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      ellipse: vi.fn(), fill: vi.fn(), fillRect: vi.fn(), lineTo: vi.fn(),
      moveTo: vi.fn(), restore: vi.fn(), rotate: vi.fn(), save: vi.fn(),
      setTransform: vi.fn(), stroke: vi.fn(), translate: vi.fn(),
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    cleanup()
  })

  function flushFrame() {
    const current = callbacks
    callbacks = []
    act(() => {
      current.forEach((cb) => cb(performance.now() + 16))
    })
  }

  it('renders phrase_build cumulative words, hero_3d data-text chunks, cue intensity, and Holobox anchor', () => {
    const audioTimeRef = { current: 500 }
    const { container } = render(
      <RhythmKineticStage
        audioTimeRef={audioTimeRef}
        beatHitPulseRef={{ current: 0 }}
        fxMode="full"
        isHoloboxPortrait
        phase="playing"
        script={sampleScript}
      />,
    )

    const outerStage = container.querySelector('[data-testid="rhythm-kinetic-stage"]')
    expect(outerStage).toHaveAttribute('data-cue-intensity', 'idle')

    audioTimeRef.current = 1500
    flushFrame()
    const stage = container.querySelector('.rhythm-kinetic-lyrics')
    expect(outerStage).toHaveAttribute('data-cue-intensity', 'phrase')
    expect(stage).toHaveAttribute('data-anchor', 'holobox')
    expect(stage).toHaveAttribute('data-mode', 'phrase_build')
    expect(stage.textContent).toContain('the')
    expect(stage.textContent).toContain('piece')
    expect(stage.textContent).not.toContain('clarity')

    audioTimeRef.current = 3800
    flushFrame()
    expect(outerStage).toHaveAttribute('data-cue-intensity', 'hero')
    expect(stage).toHaveAttribute('data-mode', 'hero_3d')
    expect(stage.querySelector('.rk-hero-3d')).toHaveClass('is-long-word')
    const chunks = stage.querySelectorAll('.rk-hero-3d__chunk')
    expect(chunks.length).toBe(2)
    expect(chunks[0].getAttribute('data-text') + chunks[1].getAttribute('data-text')).toBe('RELENTLESSLY')

    audioTimeRef.current = 6050
    flushFrame()
    expect(outerStage).toHaveAttribute('data-cue-intensity', 'hero')
    expect(stage).toHaveAttribute('data-mode', 'glitch_cut')
    const glitchEl = stage.querySelector('.rk-glitch-cut')
    expect(glitchEl).toHaveAttribute('data-text', 'DROP')
    expect(glitchEl.querySelector('.rk-glitch-cut__beam')).toBeInTheDocument()
    expect(glitchEl.textContent).toBe('DROP')
  })

  it('downgrades glitch_cut and suppresses invert_flash and camera_punch in subtle mode', () => {
    const audioTimeRef = { current: 5950 }
    const onCameraPunch = vi.fn()
    const { container } = render(
      <RhythmKineticStage
        audioTimeRef={audioTimeRef}
        beatHitPulseRef={{ current: 0 }}
        fxMode="subtle"
        onCameraPunch={onCameraPunch}
        phase="playing"
        script={sampleScript}
      />,
    )

    flushFrame()
    audioTimeRef.current = 6050
    flushFrame()
    const stage = container.querySelector('.rhythm-kinetic-lyrics')
    expect(stage).toHaveAttribute('data-mode', 'phrase_build')
    expect(stage).toHaveAttribute('data-inverted', 'false')
    expect(onCameraPunch).not.toHaveBeenCalled()
  })

  it('renders nothing when fxMode is off and handles instrumental scripts gracefully', () => {
    const { container, rerender } = render(
      <RhythmKineticStage
        audioTimeRef={{ current: 0 }}
        beatHitPulseRef={{ current: 0 }}
        fxMode="off"
        phase="playing"
        script={sampleScript}
      />,
    )
    expect(container.querySelector('[data-testid="rhythm-kinetic-stage"]')).not.toBeInTheDocument()

    rerender(
      <RhythmKineticStage
        audioTimeRef={{ current: 2000 }}
        beatHitPulseRef={{ current: 0 }}
        fxMode="full"
        phase="playing"
        script={{ ...sampleScript, cues: [], vfxEvents: [] }}
      />,
    )
    expect(container.querySelector('[data-testid="rhythm-kinetic-stage"]')).toBeInTheDocument()
    expect(container.querySelector('.rhythm-kinetic-lyrics')).toHaveAttribute('data-mode', 'idle')
  })

  it('supports player anchor mode and displays the active cue immediately when paused', () => {
    const { container } = render(
      <RhythmKineticStage
        anchorMode="player"
        audioTimeRef={{ current: 3800 }}
        beatHitPulseRef={{ current: 0 }}
        fxMode="full"
        pausedTimeMs={3800}
        phase="paused"
        script={sampleScript}
      />,
    )

    expect(container.querySelector('[data-testid="rhythm-kinetic-stage"]')).toHaveAttribute('data-anchor', 'player')
    const lyrics = container.querySelector('.rhythm-kinetic-lyrics')
    expect(lyrics).toHaveAttribute('data-anchor', 'player')
    expect(lyrics).toHaveAttribute('data-mode', 'hero_3d')
    expect(lyrics.textContent).toContain('RELENTLESSLY')
  })

  it('skips past VFX events when mounted mid-song and resets cleanly on seek', () => {
    const audioTimeRef = { current: 6500 }
    const onCameraPunch = vi.fn()
    render(
      <RhythmKineticStage
        anchorMode="player"
        audioTimeRef={audioTimeRef}
        beatHitPulseRef={{ current: 0 }}
        fxMode="full"
        onCameraPunch={onCameraPunch}
        phase="playing"
        script={sampleScript}
      />,
    )

    flushFrame()
    expect(onCameraPunch).not.toHaveBeenCalled()

    // Seek backward before the 6000ms cue, then play across it
    audioTimeRef.current = 5800
    flushFrame()
    expect(onCameraPunch).not.toHaveBeenCalled()

    audioTimeRef.current = 6050
    flushFrame()
    expect(onCameraPunch).toHaveBeenCalledTimes(1)

    // Scrub forward well past another event without crashing or re-triggering
    audioTimeRef.current = 7200
    flushFrame()
    expect(onCameraPunch).toHaveBeenCalledTimes(1)
  })
})
