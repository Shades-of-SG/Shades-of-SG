import { useEffect, useRef } from 'react'

function supportsFullCanvas2d(ctx) {
  return Boolean(
    ctx
    && typeof ctx.save === 'function'
    && typeof ctx.restore === 'function'
    && typeof ctx.beginPath === 'function'
    && typeof ctx.moveTo === 'function'
    && typeof ctx.lineTo === 'function'
    && typeof ctx.closePath === 'function'
    && typeof ctx.arc === 'function'
    && typeof ctx.fill === 'function'
    && typeof ctx.stroke === 'function'
    && typeof ctx.translate === 'function'
    && typeof ctx.rotate === 'function',
  )
}

function createAmbientParticles(type, count, width, height) {
  if (type === 'none' || count <= 0) return []
  return Array.from({ length: count }, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    size: type === 'stars' ? 1.2 + Math.random() * 2.2 : type === 'petals' ? 4 + Math.random() * 5 : 1.5 + Math.random() * 2.8,
    speedX: type === 'rain_streaks' ? -40 - Math.random() * 25 : (Math.random() - 0.5) * (type === 'petals' ? 38 : 18),
    speedY: type === 'embers' ? -24 - Math.random() * 44 : type === 'rain_streaks' ? 320 + Math.random() * 190 : type === 'petals' ? 28 + Math.random() * 34 : -4 - Math.random() * 10,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.25 + Math.random() * 0.5,
  }))
}

function createGlassShards(originX, originY, color) {
  const shards = []
  const count = 32
  for (let i = 0; i < count; i += 1) {
    const baseAngle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.22
    const speed = 220 + Math.random() * 560
    const radius = 14 + Math.random() * 38
    const sides = Math.random() > 0.45 ? 3 : 4
    const points = Array.from({ length: sides }, (_, sIdx) => {
      const a = (Math.PI * 2 * sIdx) / sides + (Math.random() - 0.5) * 0.45
      const r = radius * (0.55 + Math.random() * 0.55)
      return { x: Math.cos(a) * r, y: Math.sin(a) * r }
    })
    shards.push({
      x: originX + Math.cos(baseAngle) * (8 + Math.random() * 32),
      y: originY + Math.sin(baseAngle) * (8 + Math.random() * 24),
      vx: Math.cos(baseAngle) * speed,
      vy: Math.sin(baseAngle) * speed - (60 + Math.random() * 90),
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 11,
      points,
      life: 0,
      maxLife: 0.72 + Math.random() * 0.24,
      color: i % 3 === 0 ? color : '#e2e8f0',
    })
  }
  const cracks = Array.from({ length: 5 }, (_, idx) => {
    const angle = (Math.PI * 2 * idx) / 5 + (Math.random() - 0.5) * 0.4
    const segs = []
    let cx = originX
    let cy = originY
    for (let s = 0; s < 3; s += 1) {
      const step = 45 + Math.random() * 75
      const jitter = (Math.random() - 0.5) * 0.35
      cx += Math.cos(angle + jitter) * step
      cy += Math.sin(angle + jitter) * step
      segs.push({ x: cx, y: cy })
    }
    return { segs, life: 0, maxLife: 0.16 }
  })
  return { cracks, shards }
}

function createSparkBurst(originX, originY, color, count) {
  return Array.from({ length: count }, (_, idx) => {
    const angle = (Math.PI * 2 * idx) / count + (Math.random() - 0.5) * 0.25
    const speed = 260 + Math.random() * 480
    return {
      x: originX,
      y: originY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 0,
      maxLife: 0.38 + Math.random() * 0.24,
      color: idx % 2 === 0 ? color : '#ffffff',
      length: 14 + Math.random() * 24,
    }
  })
}

export default function KineticVfxCanvas({
  anchorMode = null,
  audioTimeRef,
  beatHitPulseRef,
  fxMode = 'full',
  isHoloboxPortrait = false,
  isReducedMotion = false,
  onCameraPunch,
  onInvertFlashChange,
  phase,
  script,
}) {
  const resolvedAnchor = anchorMode || (isHoloboxPortrait ? 'holobox' : 'desktop')
  const canvasRef = useRef(null)
  const stateRef = useRef({
    ambient: [],
    shards: [],
    cracks: [],
    sparks: [],
    shockwaves: [],
    glowPulses: [],
    invertFlashMs: 0,
    lastAudioMs: -1,
    nextEventIdx: 0,
    lastInvertActive: false,
  })
  const callbacksRef = useRef({ onCameraPunch, onInvertFlashChange })

  useEffect(() => {
    callbacksRef.current = { onCameraPunch, onInvertFlashChange }
  }, [onCameraPunch, onInvertFlashChange])

  useEffect(() => {
    const state = stateRef.current
    if (phase === 'ready' || phase === 'finished') {
      state.shards = []
      state.cracks = []
      state.sparks = []
      state.shockwaves = []
      state.glowPulses = []
      state.invertFlashMs = 0
      state.lastAudioMs = -1
      state.nextEventIdx = 0
      if (state.lastInvertActive) {
        state.lastInvertActive = false
        callbacksRef.current.onInvertFlashChange?.(false)
      }
    }
  }, [phase, script])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || fxMode === 'off') return undefined

    const parent = canvas.parentElement
    const ctx = canvas.getContext('2d')
    if (!supportsFullCanvas2d(ctx)) return undefined

    let width = parent?.clientWidth || window.innerWidth || 800
    let height = parent?.clientHeight || window.innerHeight || 600
    const particleType = script?.ambientParticles || 'embers'
    const particleColor = script?.palette?.particleColor || '#ff4d8d'
    const targetCount = isReducedMotion || particleType === 'none'
      ? 0
      : fxMode === 'subtle'
        ? 14
        : 36

    const resize = () => {
      width = parent?.clientWidth || window.innerWidth || 800
      height = parent?.clientHeight || window.innerHeight || 600
      const scale = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.max(1, Math.floor(width * scale))
      canvas.height = Math.max(1, Math.floor(height * scale))
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
    }

    resize()
    stateRef.current.ambient = createAmbientParticles(particleType, targetCount, width, height)

    const observer = typeof ResizeObserver === 'undefined' || !parent
      ? null
      : new ResizeObserver(resize)
    observer?.observe(parent)

    let rafId = null
    let lastFrameTime = performance.now()
    const events = Array.isArray(script?.vfxEvents) ? script.vfxEvents : []

    const drawFrame = (now) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000))
      lastFrameTime = now

      const state = stateRef.current
      const focalX = width * 0.5
      const focalY = height * (resolvedAnchor === 'player' ? 0.5 : resolvedAnchor === 'holobox' ? 0.37 : 0.32)

      ctx.clearRect(0, 0, width, height)

      // Trigger events strictly during active playback
      if (phase === 'playing') {
        const clearActiveBursts = () => {
          state.shards = []
          state.cracks = []
          state.sparks = []
          state.shockwaves = []
          state.glowPulses = []
          state.invertFlashMs = 0
          if (state.lastInvertActive) {
            state.lastInvertActive = false
            callbacksRef.current.onInvertFlashChange?.(false)
          }
        }
        const audioMs = Number(audioTimeRef?.current) || 0
        if (state.lastAudioMs < 0) {
          if (audioMs > 450) {
            state.nextEventIdx = events.findIndex((e) => e.timeMs >= audioMs)
            if (state.nextEventIdx < 0) state.nextEventIdx = events.length
          }
        } else if (audioMs + 150 < state.lastAudioMs || audioMs - state.lastAudioMs > 600) {
          // Audio rewound, restarted, or scrubbed forward
          state.nextEventIdx = events.findIndex((e) => e.timeMs >= audioMs)
          if (state.nextEventIdx < 0) state.nextEventIdx = events.length
          clearActiveBursts()
        }

        while (state.nextEventIdx < events.length && events[state.nextEventIdx].timeMs <= audioMs) {
          const event = events[state.nextEventIdx]
          state.nextEventIdx += 1
          if (state.lastAudioMs >= 0 && audioMs - event.timeMs > 450) continue

          if (event.type === 'glass_shatter') {
            if (fxMode === 'full') {
              const burst = createGlassShards(focalX, focalY, event.color || particleColor)
              state.shards.push(...burst.shards)
              state.cracks.push(...burst.cracks)
              state.glowPulses.push({ life: 0, maxLife: 0.38, color: event.color || particleColor, radius: Math.min(width, height) * 0.42 })
            } else {
              state.glowPulses.push({ life: 0, maxLife: 0.45, color: event.color || particleColor, radius: Math.min(width, height) * 0.32 })
            }
          } else if (event.type === 'invert_flash' && fxMode === 'full') {
            state.invertFlashMs = 240
          } else if (event.type === 'camera_punch' && fxMode === 'full') {
            callbacksRef.current.onCameraPunch?.()
          } else if (event.type === 'spark_burst') {
            state.sparks.push(...createSparkBurst(focalX, focalY, event.color || particleColor, fxMode === 'full' ? 34 : 14))
          } else if (event.type === 'shockwave') {
            const rings = fxMode === 'full' ? 2 : 1
            for (let r = 0; r < rings; r += 1) {
              state.shockwaves.push({
                life: -r * 0.08,
                maxLife: 0.52,
                color: event.color || particleColor,
                maxRadius: Math.min(width, height) * (r === 0 ? 0.52 : 0.38),
              })
            }
          }
        }
        state.lastAudioMs = audioMs
      }

      // Decay beat-hit pulse
      const beatPulse = beatHitPulseRef ? Math.max(0, Number(beatHitPulseRef.current) || 0) : 0
      if (beatHitPulseRef && beatPulse > 0) {
        beatHitPulseRef.current = Math.max(0, beatPulse - dt * 3.8)
      }

      // Invert flash backdrop (strictly behind translucent lane glass)
      if (state.invertFlashMs > 0) {
        state.invertFlashMs = Math.max(0, state.invertFlashMs - dt * 1000)
        const progress = state.invertFlashMs / 240
        ctx.fillStyle = `rgba(248, 250, 252, ${(0.88 * Math.min(1, progress * 1.4)).toFixed(3)})`
        ctx.fillRect(0, 0, width, height)
        if (!state.lastInvertActive) {
          state.lastInvertActive = true
          callbacksRef.current.onInvertFlashChange?.(true)
        }
      } else if (state.lastInvertActive) {
        state.lastInvertActive = false
        callbacksRef.current.onInvertFlashChange?.(false)
      }

      // Ambient particles
      const speedMult = phase === 'playing' ? (1 + beatPulse * 1.35) : 0.25
      for (const p of state.ambient) {
        p.x += (p.speedX + Math.sin(now * 0.001 + p.phase) * (particleType === 'petals' ? 18 : 6)) * dt * speedMult
        p.y += p.speedY * dt * speedMult
        if (p.y < -20) {
          p.y = height + 16
          p.x = Math.random() * width
        } else if (p.y > height + 20) {
          p.y = -16
          p.x = Math.random() * width
        }
        if (p.x < -20) p.x = width + 16
        else if (p.x > width + 20) p.x = -16

        ctx.save()
        ctx.globalAlpha = Math.min(0.95, p.alpha * (0.78 + beatPulse * 0.45))
        if (particleType === 'rain_streaks') {
          ctx.strokeStyle = particleColor
          ctx.lineWidth = 1.25
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(p.x + p.speedX * 0.04, p.y + p.speedY * 0.04)
          ctx.stroke()
        } else if (particleType === 'petals') {
          ctx.fillStyle = particleColor
          ctx.translate(p.x, p.y)
          ctx.rotate(now * 0.0015 + p.phase)
          ctx.beginPath()
          ctx.ellipse(0, 0, p.size, p.size * 0.52, 0, 0, Math.PI * 2)
          ctx.fill()
        } else {
          ctx.fillStyle = particleType === 'stars' ? '#f8fafc' : particleColor
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.size * (1 + beatPulse * 0.28), 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      }

      // Soft radial glow pulses
      state.glowPulses = state.glowPulses.filter((g) => {
        g.life += dt
        if (g.life >= g.maxLife) return false
        const t = g.life / g.maxLife
        const grad = ctx.createRadialGradient(focalX, focalY, 8, focalX, focalY, g.radius * (0.45 + t * 0.65))
        grad.addColorStop(0, `${g.color}55`)
        grad.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.save()
        ctx.globalAlpha = (1 - t) * 0.72
        ctx.fillStyle = grad
        ctx.beginPath()
        ctx.arc(focalX, focalY, g.radius * (0.45 + t * 0.65), 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
        return true
      })

      // Shockwave rings
      state.shockwaves = state.shockwaves.filter((ring) => {
        ring.life += dt
        if (ring.life < 0) return true
        if (ring.life >= ring.maxLife) return false
        const t = ring.life / ring.maxLife
        const eased = 1 - Math.pow(1 - t, 3)
        ctx.save()
        ctx.globalAlpha = (1 - t) * 0.85
        ctx.strokeStyle = ring.color
        ctx.lineWidth = Math.max(1.5, 6 * (1 - t))
        ctx.beginPath()
        ctx.arc(focalX, focalY, 24 + ring.maxRadius * eased, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
        return true
      })

      // Glass fracture lines
      state.cracks = state.cracks.filter((crack) => {
        crack.life += dt
        if (crack.life >= crack.maxLife) return false
        ctx.save()
        ctx.globalAlpha = (1 - crack.life / crack.maxLife) * 0.9
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(focalX, focalY)
        for (const seg of crack.segs) {
          ctx.lineTo(seg.x, seg.y)
        }
        ctx.stroke()
        ctx.restore()
        return true
      })

      // Shattered glass shards
      state.shards = state.shards.filter((s) => {
        s.life += dt
        if (s.life >= s.maxLife) return false
        s.vy += 680 * dt
        s.x += s.vx * dt
        s.y += s.vy * dt
        s.angle += s.spin * dt
        const alpha = Math.pow(1 - s.life / s.maxLife, 1.35)
        ctx.save()
        ctx.translate(s.x, s.y)
        ctx.rotate(s.angle)
        ctx.globalAlpha = alpha * 0.82
        ctx.fillStyle = s.color === '#e2e8f0' ? 'rgba(226, 232, 240, 0.34)' : `${s.color}48`
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 1.4
        ctx.beginPath()
        s.points.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.x, pt.y)
          else ctx.lineTo(pt.x, pt.y)
        })
        ctx.closePath()
        ctx.fill()
        ctx.stroke()
        ctx.restore()
        return true
      })

      // Spark streaks
      state.sparks = state.sparks.filter((sp) => {
        sp.life += dt
        if (sp.life >= sp.maxLife) return false
        sp.x += sp.vx * dt
        sp.y += sp.vy * dt
        sp.vx *= 0.96
        sp.vy *= 0.96
        const mag = Math.hypot(sp.vx, sp.vy) || 1
        const nx = sp.vx / mag
        const ny = sp.vy / mag
        ctx.save()
        ctx.globalAlpha = 1 - sp.life / sp.maxLife
        ctx.strokeStyle = sp.color
        ctx.lineWidth = 2.4
        ctx.beginPath()
        ctx.moveTo(sp.x, sp.y)
        ctx.lineTo(sp.x - nx * sp.length, sp.y - ny * sp.length)
        ctx.stroke()
        ctx.restore()
        return true
      })

      rafId = requestAnimationFrame(drawFrame)
    }

    rafId = requestAnimationFrame(drawFrame)
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      observer?.disconnect()
    }
  }, [audioTimeRef, beatHitPulseRef, fxMode, isReducedMotion, phase, resolvedAnchor, script])

  return (
    <canvas
      aria-hidden="true"
      className="rhythm-kinetic-vfx-canvas"
      ref={canvasRef}
    />
  )
}
