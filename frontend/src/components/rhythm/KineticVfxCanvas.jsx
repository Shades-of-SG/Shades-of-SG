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

function hexToRgba(hex, alpha) {
  const safeAlpha = Math.max(0, Math.min(1, alpha))
  if (typeof hex === 'string') {
    const clean = hex.trim().replace('#', '')
    if (/^[0-9a-fA-F]{6}$/.test(clean)) {
      const r = parseInt(clean.slice(0, 2), 16)
      const g = parseInt(clean.slice(2, 4), 16)
      const b = parseInt(clean.slice(4, 6), 16)
      return `rgba(${r}, ${g}, ${b}, ${safeAlpha.toFixed(3)})`
    }
    if (/^[0-9a-fA-F]{3}$/.test(clean)) {
      const r = parseInt(clean[0] + clean[0], 16)
      const g = parseInt(clean[1] + clean[1], 16)
      const b = parseInt(clean[2] + clean[2], 16)
      return `rgba(${r}, ${g}, ${b}, ${safeAlpha.toFixed(3)})`
    }
  }
  return `rgba(255, 77, 141, ${safeAlpha.toFixed(3)})`
}

function createAmbientParticles(type, count, width, height) {
  if (type === 'none' || count <= 0) return []
  return Array.from({ length: count }, () => {
    const depth = 0.45 + Math.random() * 0.8
    const baseSize = type === 'stars'
      ? 1.4 + Math.random() * 2.4
      : type === 'petals'
        ? 4.5 + Math.random() * 5.5
        : 2.8 + Math.random() * 5.4
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      depth,
      size: baseSize * depth,
      speedX: (type === 'rain_streaks' ? -40 - Math.random() * 25 : (Math.random() - 0.5) * (type === 'petals' ? 38 : 18)) * depth,
      speedY: (type === 'embers' ? -20 - Math.random() * 40 : type === 'rain_streaks' ? 300 + Math.random() * 190 : type === 'petals' ? 24 + Math.random() * 34 : -4 - Math.random() * 10) * depth,
      phase: Math.random() * Math.PI * 2,
      alpha: (0.18 + Math.random() * 0.42) * (0.55 + depth * 0.45),
    }
  })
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
      radius,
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
    return { segs, life: 0, maxLife: 0.14 }
  })
  return { cracks, shards }
}

function createSparkBurst(originX, originY, color, count) {
  return Array.from({ length: count }, (_, idx) => {
    const angle = (Math.PI * 2 * idx) / count + (Math.random() - 0.5) * 0.25
    const speed = 280 + Math.random() * 500
    return {
      x: originX,
      y: originY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 0,
      maxLife: 0.38 + Math.random() * 0.24,
      color: idx % 2 === 0 ? color : '#f8fafc',
      length: 18 + Math.random() * 30,
    }
  })
}

function drawAnamorphicFlare(ctx, width, focalX, focalY, color, alpha, scaleX = 1, canLinear = false) {
  const halfSpan = width * 0.52 * scaleX
  const beamHeight = 3.2
  ctx.save()
  if ('globalCompositeOperation' in ctx) ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
  if (canLinear) {
    const grad = ctx.createLinearGradient(focalX - halfSpan, focalY, focalX + halfSpan, focalY)
    grad.addColorStop(0, 'rgba(255, 255, 255, 0)')
    grad.addColorStop(0.28, hexToRgba(color, 0.36))
    grad.addColorStop(0.5, 'rgba(255, 255, 255, 0.96)')
    grad.addColorStop(0.72, hexToRgba(color, 0.36))
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)')
    ctx.fillStyle = grad
  } else {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)'
  }
  ctx.fillRect(focalX - halfSpan, focalY - beamHeight * 0.5, halfSpan * 2, beamHeight)
  ctx.fillRect(focalX - halfSpan * 0.55, focalY - 0.75, halfSpan * 1.1, 1.5)
  ctx.restore()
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
    flares: [],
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
      state.flares = []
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
    const canRadial = typeof ctx.createRadialGradient === 'function'
    const canLinear = typeof ctx.createLinearGradient === 'function'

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
          state.flares = []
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
              state.flares.push({ life: 0, maxLife: 0.26, color: event.color || particleColor })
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

      // Optical exposure flash bloom (strictly behind translucent lane glass)
      if (state.invertFlashMs > 0) {
        state.invertFlashMs = Math.max(0, state.invertFlashMs - dt * 1000)
        const progress = state.invertFlashMs / 240
        const decay = Math.pow(progress, 1.7)
        if (canRadial) {
          const bloomRadius = Math.hypot(width, height) * 0.62
          const flashGrad = ctx.createRadialGradient(focalX, focalY, 0, focalX, focalY, bloomRadius)
          flashGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.72 * decay).toFixed(3)})`)
          flashGrad.addColorStop(0.55, `rgba(241, 245, 249, ${(0.56 * decay).toFixed(3)})`)
          flashGrad.addColorStop(1, `rgba(226, 232, 240, ${(0.34 * decay).toFixed(3)})`)
          ctx.fillStyle = flashGrad
        } else {
          ctx.fillStyle = `rgba(248, 250, 252, ${(0.72 * decay).toFixed(3)})`
        }
        ctx.fillRect(0, 0, width, height)
        drawAnamorphicFlare(ctx, width, focalX, focalY, particleColor, decay * 0.85, 0.7 + (1 - progress) * 0.55, canLinear)
        if (!state.lastInvertActive) {
          state.lastInvertActive = true
          callbacksRef.current.onInvertFlashChange?.(true)
        }
      } else if (state.lastInvertActive) {
        state.lastInvertActive = false
        callbacksRef.current.onInvertFlashChange?.(false)
      }

      // Depth-of-field ambient bokeh particles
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
          const tailX = p.x + p.speedX * 0.055
          const tailY = p.y + p.speedY * 0.055
          if (canLinear) {
            const rainGrad = ctx.createLinearGradient(p.x, p.y, tailX, tailY)
            rainGrad.addColorStop(0, 'rgba(255, 255, 255, 0.85)')
            rainGrad.addColorStop(0.35, hexToRgba(particleColor, 0.55))
            rainGrad.addColorStop(1, 'rgba(255, 255, 255, 0)')
            ctx.strokeStyle = rainGrad
          } else {
            ctx.strokeStyle = particleColor
          }
          ctx.lineWidth = Math.max(0.9, 1.35 * p.depth)
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(tailX, tailY)
          ctx.stroke()
        } else if (particleType === 'petals') {
          ctx.translate(p.x, p.y)
          ctx.rotate(now * 0.0014 + p.phase)
          if (canRadial) {
            const petalGrad = ctx.createRadialGradient(-p.size * 0.25, -p.size * 0.1, 0, 0, 0, p.size)
            petalGrad.addColorStop(0, 'rgba(255, 255, 255, 0.72)')
            petalGrad.addColorStop(0.55, hexToRgba(particleColor, 0.5))
            petalGrad.addColorStop(1, hexToRgba(particleColor, 0))
            ctx.fillStyle = petalGrad
          } else {
            ctx.fillStyle = particleColor
          }
          ctx.beginPath()
          ctx.ellipse(0, 0, p.size, p.size * 0.5, 0, 0, Math.PI * 2)
          ctx.fill()
        } else if (particleType === 'stars') {
          if ('globalCompositeOperation' in ctx) ctx.globalCompositeOperation = 'lighter'
          const r = p.size * (1 + beatPulse * 0.32)
          const twinkle = 0.7 + 0.3 * Math.sin(now * 0.004 + p.phase)
          ctx.globalAlpha = Math.min(0.95, p.alpha * twinkle * (0.85 + beatPulse * 0.4))
          if (canRadial) {
            const starGlow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 2.4)
            starGlow.addColorStop(0, 'rgba(255, 255, 255, 0.92)')
            starGlow.addColorStop(0.35, hexToRgba(particleColor, 0.35))
            starGlow.addColorStop(1, 'rgba(255, 255, 255, 0)')
            ctx.fillStyle = starGlow
            ctx.beginPath()
            ctx.arc(p.x, p.y, r * 2.4, 0, Math.PI * 2)
            ctx.fill()
          } else {
            ctx.fillStyle = '#f8fafc'
            ctx.beginPath()
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
            ctx.fill()
          }
          // Subtle 4-point optical glint
          const arm = r * 2.6
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)'
          ctx.lineWidth = 0.75
          ctx.beginPath()
          ctx.moveTo(p.x - arm, p.y)
          ctx.lineTo(p.x + arm, p.y)
          ctx.moveTo(p.x, p.y - arm)
          ctx.lineTo(p.x, p.y + arm)
          ctx.stroke()
        } else {
          // Soft feathered bokeh embers with additive cinema glow
          if ('globalCompositeOperation' in ctx) ctx.globalCompositeOperation = 'lighter'
          const r = p.size * (1.2 + beatPulse * 0.35)
          if (canRadial) {
            const orbGrad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 1.9)
            orbGrad.addColorStop(0, 'rgba(255, 255, 255, 0.85)')
            orbGrad.addColorStop(0.38, hexToRgba(particleColor, 0.56))
            orbGrad.addColorStop(1, hexToRgba(particleColor, 0))
            ctx.fillStyle = orbGrad
            ctx.beginPath()
            ctx.arc(p.x, p.y, r * 1.9, 0, Math.PI * 2)
            ctx.fill()
          } else {
            ctx.fillStyle = particleColor
            ctx.beginPath()
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
            ctx.fill()
          }
        }
        ctx.restore()
      }

      // Soft additive radial glow pulses
      state.glowPulses = state.glowPulses.filter((g) => {
        g.life += dt
        if (g.life >= g.maxLife) return false
        const t = g.life / g.maxLife
        const rad = g.radius * (0.45 + t * 0.65)
        ctx.save()
        if ('globalCompositeOperation' in ctx) ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = (1 - t) * 0.65
        if (canRadial) {
          const grad = ctx.createRadialGradient(focalX, focalY, 8, focalX, focalY, rad)
          grad.addColorStop(0, hexToRgba(g.color, 0.42))
          grad.addColorStop(0.55, hexToRgba(g.color, 0.14))
          grad.addColorStop(1, 'rgba(0,0,0,0)')
          ctx.fillStyle = grad
        } else {
          ctx.fillStyle = hexToRgba(g.color, 0.3)
        }
        ctx.beginPath()
        ctx.arc(focalX, focalY, rad, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
        return true
      })

      // Brief additive anamorphic flare streaks on glass_shatter
      state.flares = state.flares.filter((f) => {
        f.life += dt
        if (f.life >= f.maxLife) return false
        const t = f.life / f.maxLife
        drawAnamorphicFlare(ctx, width, focalX, focalY, f.color, Math.pow(1 - t, 1.8) * 0.9, 0.55 + t * 0.65, canLinear)
        return true
      })

      // Additive feathered shockwave rings + inner shimmer
      state.shockwaves = state.shockwaves.filter((ring) => {
        ring.life += dt
        if (ring.life < 0) return true
        if (ring.life >= ring.maxLife) return false
        const t = ring.life / ring.maxLife
        const eased = 1 - Math.pow(1 - t, 3)
        const radius = 24 + ring.maxRadius * eased
        ctx.save()
        if ('globalCompositeOperation' in ctx) ctx.globalCompositeOperation = 'lighter'
        if (canRadial) {
          const ringWidth = Math.max(8, 34 * (1 - t))
          const innerR = Math.max(0, radius - ringWidth)
          const outerR = radius + ringWidth * 0.65
          const swGrad = ctx.createRadialGradient(focalX, focalY, innerR, focalX, focalY, outerR)
          swGrad.addColorStop(0, 'rgba(255, 255, 255, 0)')
          swGrad.addColorStop(0.55, hexToRgba(ring.color, 0.42 * (1 - t)))
          swGrad.addColorStop(0.75, `rgba(255, 255, 255, ${(0.55 * (1 - t)).toFixed(3)})`)
          swGrad.addColorStop(1, 'rgba(255, 255, 255, 0)')
          ctx.fillStyle = swGrad
          ctx.beginPath()
          ctx.arc(focalX, focalY, outerR, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.globalAlpha = (1 - t) * 0.68
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
        ctx.lineWidth = Math.max(0.8, 2.2 * (1 - t))
        ctx.beginPath()
        ctx.arc(focalX, focalY, radius * 0.96, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
        return true
      })

      // Fine refractive glass fracture lines (140ms)
      state.cracks = state.cracks.filter((crack) => {
        crack.life += dt
        if (crack.life >= crack.maxLife) return false
        ctx.save()
        if ('globalCompositeOperation' in ctx) ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = (1 - crack.life / crack.maxLife) * 0.78
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'
        ctx.lineWidth = 1.15
        ctx.beginPath()
        ctx.moveTo(focalX, focalY)
        for (const seg of crack.segs) {
          ctx.lineTo(seg.x, seg.y)
        }
        ctx.stroke()
        ctx.restore()
        return true
      })

      // Refractive faceted glass prisms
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
        ctx.globalAlpha = alpha * 0.86
        if (canLinear) {
          const prismGrad = ctx.createLinearGradient(-s.radius, -s.radius, s.radius, s.radius)
          prismGrad.addColorStop(0, 'rgba(255, 255, 255, 0.52)')
          prismGrad.addColorStop(0.5, s.color === '#e2e8f0' ? 'rgba(226, 232, 240, 0.22)' : hexToRgba(s.color, 0.34))
          prismGrad.addColorStop(1, 'rgba(255, 255, 255, 0.08)')
          ctx.fillStyle = prismGrad
        } else {
          ctx.fillStyle = s.color === '#e2e8f0' ? 'rgba(226, 232, 240, 0.28)' : hexToRgba(s.color, 0.32)
        }
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)'
        ctx.lineWidth = 0.85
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

      // Tapered additive light spark streaks
      state.sparks = state.sparks.filter((sp) => {
        sp.life += dt
        if (sp.life >= sp.maxLife) return false
        sp.x += sp.vx * dt
        sp.y += sp.vy * dt
        sp.vx *= 0.94
        sp.vy *= 0.94
        const mag = Math.hypot(sp.vx, sp.vy) || 1
        const nx = sp.vx / mag
        const ny = sp.vy / mag
        const tailX = sp.x - nx * sp.length
        const tailY = sp.y - ny * sp.length
        const alpha = 1 - sp.life / sp.maxLife
        ctx.save()
        if ('globalCompositeOperation' in ctx) ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = alpha
        if (canLinear) {
          const sparkGrad = ctx.createLinearGradient(sp.x, sp.y, tailX, tailY)
          sparkGrad.addColorStop(0, '#ffffff')
          sparkGrad.addColorStop(0.35, hexToRgba(sp.color, 0.85))
          sparkGrad.addColorStop(1, hexToRgba(sp.color, 0))
          ctx.strokeStyle = sparkGrad
        } else {
          ctx.strokeStyle = sp.color
        }
        ctx.lineWidth = Math.max(0.9, 2.4 * alpha)
        ctx.beginPath()
        ctx.moveTo(sp.x, sp.y)
        ctx.lineTo(tailX, tailY)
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
