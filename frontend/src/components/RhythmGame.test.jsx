import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import RhythmGame from './RhythmGame'
import { getHitLineY, getHoldRenderGeometry, getNoteY, HOLOBOX_MEDIA_QUERY } from '../game/rhythmRenderer'
import { AuthProvider } from '../context/AuthContext'

const mocks = vi.hoisted(() => ({
  fetchSongDetails: vi.fn(),
  loadBeatmap: vi.fn(),
  publishBeatmap: vi.fn(),
  saveBeatmapSettings: vi.fn(),
}))

vi.mock('../game/songDetailsApi', () => ({ fetchSongDetails: mocks.fetchSongDetails }))
vi.mock('../game/beatmapLoader', () => ({ DIFFICULTIES: ['easy', 'medium', 'hard'], loadBeatmap: mocks.loadBeatmap }))
vi.mock('../services/beatmapService', () => ({ publishBeatmap: mocks.publishBeatmap, saveBeatmapSettings: mocks.saveBeatmapSettings }))

const song = { audioUrl: '/song.mp3', durationSecs: 10, id: 'song-1', title: 'Test Song', videoUrl: '' }
const chart = (difficulty = 'medium', status = 'PUBLISHED') => ({
  difficulty,
  durationMs: 10000,
  generationSource: 'FALLBACK',
  notes: [{ id: `${difficulty}-tap`, lane: 0, startMs: 1000, status: 'pending', type: 'tap' }],
  offsetMs: 0,
  status,
})

function renderGame(entry = '/game/song-1') {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/game/:songId" element={<RhythmGame />} />
          <Route path="/game/:songId/results" element={<p>Results screen</p>} />
          <Route path="/rhythm-game" element={<p>Song selection</p>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  )
}

describe('RhythmGame controls and lifecycle', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    mocks.fetchSongDetails.mockResolvedValue(song)
    mocks.loadBeatmap.mockImplementation((_song, difficulty, options) => Promise.resolve(chart(difficulty, options?.preview ? 'DRAFT' : 'PUBLISHED')))
    mocks.publishBeatmap.mockResolvedValue({})
    mocks.saveBeatmapSettings.mockResolvedValue({})
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: vi.fn(), createLinearGradient: () => ({ addColorStop: vi.fn() }), fillRect: vi.fn(),
      fillText: vi.fn(), setTransform: vi.fn(), strokeRect: vi.fn(),
    })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    cleanup()
  })

  it('uses accessible exit/fullscreen controls and resets when difficulty changes', async () => {
    renderGame()
    expect(await screen.findByRole('button', { name: 'Exit to rhythm song selection' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enter fullscreen' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Start' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'hard' }))
    await waitFor(() => expect(mocks.loadBeatmap).toHaveBeenLastCalledWith(song, 'hard', expect.objectContaining({ preview: false, signal: expect.any(AbortSignal), token: null })))
    expect(await screen.findByRole('button', { name: 'Start' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'hard' })).toHaveClass('active')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')
  })

  it('anchors an active hold at the hit line for its full remaining duration', () => {
    const geometry = getHoldRenderGeometry({
      endMs: 3000,
      startMs: 1000,
      status: 'holding',
      type: 'hold',
    }, 2000, 'medium', 1, 840)

    expect(geometry.headY).toBe(840)
    expect(geometry.tailY).toBeGreaterThan(0)
    expect(geometry.tailY).toBeLessThan(840)
    expect(geometry.bodyHeight).toBeGreaterThan(16)
  })

  it('completes a hold when the lane remains pressed through the note duration', async () => {
    let nextFrame
    mocks.loadBeatmap.mockResolvedValueOnce({
      ...chart(),
      notes: [{ durationMs: 2000, endMs: 3000, id: 'medium-hold', lane: 0, startMs: 1000, status: 'pending', type: 'hold' }],
    })
    renderGame()
    const start = await screen.findByRole('button', { name: 'Start' })
    const audio = document.querySelector('audio')
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback) => { nextFrame = callback; return 1 }))

    await act(async () => {
      fireEvent.click(start)
      await Promise.resolve()
      vi.advanceTimersByTime(2800)
      await Promise.resolve()
    })
    Object.defineProperty(audio, 'currentTime', { configurable: true, value: 1, writable: true })
    await act(async () => nextFrame?.())
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Lane 1, D' }), { pointerId: 1 })
    expect(screen.getAllByText('PERFECT HOLD').length).toBeGreaterThan(0)

    audio.currentTime = 3
    await act(async () => nextFrame?.())

    expect(screen.getByText('Combo').parentElement.querySelector('.rhythm-stat-value')).toHaveTextContent('1x')
    expect(screen.getByText('Max combo').parentElement.querySelector('.rhythm-stat-value')).toHaveTextContent('1')
    expect(screen.getByText('Misses').parentElement.querySelector('.rhythm-stat-value')).toHaveTextContent('0')
    expect(screen.getAllByText('HOLD COMPLETE').length).toBeGreaterThan(0)
  })

  it('uses the same value class for every live rhythm statistic', async () => {
    renderGame()
    await screen.findByRole('button', { name: 'Start' })

    const values = document.querySelectorAll('.stats-panel .rhythm-stat-value')
    expect(values).toHaveLength(5)
    expect([...values].map((value) => value.parentElement.querySelector('span').textContent)).toEqual([
      'Hit Rate', 'Combo', 'Score', 'Max combo', 'Misses',
    ])
  })

  it('switches between the song video and persistent purple gameplay backgrounds', async () => {
    mocks.fetchSongDetails.mockResolvedValueOnce({ ...song, videoUrl: '/generated-song.mp4' })
    renderGame()

    const videoBackground = await screen.findByRole('button', { name: 'Music video' })
    const purpleBackground = screen.getByRole('button', { name: 'Purple' })
    expect(videoBackground).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('video')).toHaveAttribute('src', '/generated-song.mp4')

    fireEvent.click(purpleBackground)
    expect(purpleBackground).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('video')).not.toBeInTheDocument()
    expect(document.querySelector('main.rhythm-page')).toHaveClass('video-fallback')
    expect(localStorage.getItem('rhythmBackgroundMode')).toBe('purple')

    fireEvent.click(videoBackground)
    expect(videoBackground).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('video')).toHaveAttribute('src', '/generated-song.mp4')
    expect(localStorage.getItem('rhythmBackgroundMode')).toBe('video')
  })

  it('uses purple and disables the video option when a song has no video', async () => {
    renderGame()

    expect(await screen.findByRole('button', { name: 'Purple' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Music video' })).toBeDisabled()
    expect(screen.getByText('Music video unavailable for this song.')).toBeInTheDocument()
    expect(document.querySelector('video')).not.toBeInTheDocument()
  })

  it('coordinates the countdown and automatically pauses on window blur', async () => {
    renderGame()
    const start = await screen.findByRole('button', { name: 'Start' })
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(start)
      await Promise.resolve()
    })
    expect(screen.getByText('3')).toBeInTheDocument()
    await act(async () => {
      vi.advanceTimersByTime(2800)
      await Promise.resolve()
    })
    fireEvent(window, new Event('blur'))
    expect(screen.getByRole('heading', { name: 'Take a breath' })).toBeInTheDocument()
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
  })

  it('waits for the audio to end after the final chart note has passed', async () => {
    let nextFrame
    requestAnimationFrame.mockImplementation((callback) => { nextFrame = callback; return 1 })
    renderGame()
    const start = await screen.findByRole('button', { name: 'Start' })
    await waitFor(() => expect(start).toBeEnabled())
    const audio = document.querySelector('audio')
    vi.useFakeTimers()

    await act(async () => {
      fireEvent.click(start)
      await Promise.resolve()
      vi.advanceTimersByTime(2800)
      await Promise.resolve()
    })
    audio.currentTime = 2
    await act(async () => nextFrame?.())

    expect(screen.queryByText('Results screen')).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.ended(audio)
      await Promise.resolve()
    })
    expect(screen.getByText('Results screen')).toBeInTheDocument()
    expect(localStorage.getItem('rhythmResult:song-1')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('shades-of-sg:pending-rhythm-score-claim'))).toMatchObject({
      difficulty: 'MEDIUM', songId: 'song-1', totalNotes: 1,
    })
  })

  it('uses the requested stored difficulty with authenticated creator preview access', async () => {
    localStorage.setItem('authToken', 'creator-token')
    localStorage.setItem('authUser', JSON.stringify({ id: 'creator-1', role: 'CREATOR' }))
    renderGame('/game/song-1?difficulty=HARD&preview=1')
    await waitFor(() => expect(mocks.fetchSongDetails).toHaveBeenCalledWith('song-1', expect.objectContaining({ preview: true, token: 'creator-token' })))
    expect(mocks.loadBeatmap).toHaveBeenCalledWith(song, 'hard', expect.objectContaining({ preview: true, token: 'creator-token' }))
    expect(await screen.findAllByText('Draft Preview')).not.toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Back to Studio' })).toBeInTheDocument()
  })

  it('shows a clear error and cannot start when no stored READY map exists', async () => {
    mocks.loadBeatmap.mockRejectedValueOnce(new Error('This rhythm game is not available yet.'))
    renderGame()
    expect(await screen.findByRole('alert')).toHaveTextContent('not available yet')
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
  })

  it('offers only visual note speed and volume to players, never timing offset', async () => {
    renderGame()
    await screen.findByRole('button', { name: 'Start' })
    fireEvent.click(screen.getByRole('button', { name: /show details/i }))
    expect(screen.getByLabelText('Visual note speed')).toBeInTheDocument()
    expect(screen.getByLabelText('Game volume')).toBeInTheDocument()
    expect(screen.queryByLabelText(/timing offset/i)).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Visual note speed'), { target: { value: '1.25' } })
    expect(localStorage.getItem('rhythmNoteSpeed')).toBe('1.25')
  })

  it('allows a creator to preview and save a temporary DRAFT offset', async () => {
    localStorage.setItem('authToken', 'creator-token')
    localStorage.setItem('authUser', JSON.stringify({ id: 'creator-1', role: 'CREATOR' }))
    vi.stubGlobal('fetch', vi.fn(async () => ({
      json: async () => ({ profile: { displayName: 'Creator', userId: 'creator-1' } }), ok: true,
    })))
    renderGame('/game/song-1?difficulty=MEDIUM&preview=1')
    const slider = await screen.findByLabelText('Draft preview timing offset')
    fireEvent.change(slider, { target: { value: '100' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Save Offset' }))
    await waitFor(() => expect(mocks.saveBeatmapSettings).toHaveBeenCalledWith('song-1', 'medium', 100, 'creator-token'))
  })

  it('computes bottom-to-top note and hold geometry for upscroll mode', () => {
    const hitLineY = getHitLineY(1000, 'up')
    expect(hitLineY).toBe(160)
    expect(getNoteY(0, hitLineY, 1000, 'up')).toBe(1000)
    expect(getNoteY(1, hitLineY, 1000, 'up')).toBe(160)

    const holdGeometry = getHoldRenderGeometry({
      endMs: 3000,
      startMs: 1000,
      status: 'holding',
      type: 'hold',
    }, 2000, 'medium', 1, hitLineY, { canvasHeight: 1000, direction: 'up' })

    expect(holdGeometry.headY).toBe(160)
    expect(holdGeometry.tailY).toBeGreaterThan(160)
    expect(holdGeometry.tailY).toBeLessThanOrEqual(1000)
    expect(holdGeometry.top).toBe(160)
    expect(holdGeometry.bodyHeight).toBeGreaterThan(16)
  })

  it('uses rising notes and letter-free target receptors in Holobox 9:16 portrait mode', async () => {
    const fillTextSpy = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      beginPath: vi.fn(), clearRect: vi.fn(), closePath: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      fill: vi.fn(), fillRect: vi.fn(), fillText: fillTextSpy,
      lineTo: vi.fn(), moveTo: vi.fn(), quadraticCurveTo: vi.fn(),
      setTransform: vi.fn(), stroke: vi.fn(), strokeRect: vi.fn(),
    })
    vi.stubGlobal('matchMedia', vi.fn((query) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      matches: query === HOLOBOX_MEDIA_QUERY,
      media: query,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    })))

    renderGame()

    expect(await screen.findByText('Tap each lane as notes rise into the top target bar.')).toBeInTheDocument()
    expect(screen.getByLabelText('Rising tap and hold notes')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lane 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lane 4' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Lane 1, D' })).not.toBeInTheDocument()

    const drawnTexts = fillTextSpy.mock.calls.map(([text]) => text)
    expect(drawnTexts).not.toEqual(expect.arrayContaining(['D', 'F', 'J', 'K']))

    fireEvent.click(screen.getByRole('button', { name: /show details/i }))
    expect(screen.getByText(/Touch lanes/)).toBeInTheDocument()
    expect(screen.queryByText(/D F J K/)).not.toBeInTheDocument()

    let nextFrame
    mocks.loadBeatmap.mockResolvedValueOnce({
      ...chart(),
      notes: [{ id: 'portrait-tap', lane: 0, startMs: 1000, status: 'pending', type: 'tap' }],
    })
    cleanup()
    renderGame()
    const start = await screen.findByRole('button', { name: 'Start' })
    const audio = document.querySelector('audio')
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback) => { nextFrame = callback; return 1 }))

    await act(async () => {
      fireEvent.click(start)
      await Promise.resolve()
      vi.advanceTimersByTime(2800)
      await Promise.resolve()
    })
    Object.defineProperty(audio, 'currentTime', { configurable: true, value: 1, writable: true })
    await act(async () => nextFrame?.())
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Lane 1' }), { pointerId: 1 })
    expect(screen.getAllByText('PERFECT').length).toBeGreaterThan(0)
  })

  it('persists Lyric FX mode selection and removes the kinetic stage when Off', async () => {
    renderGame()

    const lyricFxGroup = await screen.findByRole('group', { name: 'Lyric FX' })
    const full = within(lyricFxGroup).getByRole('button', { name: 'Full' })
    const subtle = within(lyricFxGroup).getByRole('button', { name: 'Subtle' })
    const off = within(lyricFxGroup).getByRole('button', { name: 'Off' })

    expect(full).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('rhythm-kinetic-stage')).toBeInTheDocument()

    fireEvent.click(subtle)
    expect(subtle).toHaveAttribute('aria-pressed', 'true')
    expect(localStorage.getItem('rhythmLyricFxMode')).toBe('subtle')
    expect(document.querySelector('main.rhythm-page')).toHaveClass('lyric-fx-subtle')

    fireEvent.click(off)
    expect(off).toHaveAttribute('aria-pressed', 'true')
    expect(localStorage.getItem('rhythmLyricFxMode')).toBe('off')
    expect(screen.queryByTestId('rhythm-kinetic-stage')).not.toBeInTheDocument()
  })

  it('defaults Lyric FX to Subtle when prefers-reduced-motion is enabled', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    })))

    renderGame()

    expect(await screen.findByRole('button', { name: 'Subtle' })).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('main.rhythm-page')).toHaveClass('lyric-fx-subtle')
  })

  it('defaults Length to Full on desktop and 1 Min on Holobox portrait or OH@gmail.com', async () => {
    const longChart = {
      ...chart('medium'),
      durationMs: 180000,
      notes: [
        { id: 'early', lane: 0, startMs: 1000, status: 'pending', type: 'tap' },
        { id: 'late', lane: 1, startMs: 120000, status: 'pending', type: 'tap' },
      ],
    }
    mocks.loadBeatmap.mockResolvedValue(longChart)

    // Desktop guest -> Full
    renderGame()
    const desktopLength = await screen.findByRole('group', { name: 'Length' })
    expect(within(desktopLength).getByRole('button', { name: 'Full' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(desktopLength).getByRole('button', { name: '30s' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(desktopLength).getByRole('button', { name: '1 Min' })).toHaveAttribute('aria-pressed', 'false')
    cleanup()

    // OH@gmail.com -> 1 Min
    localStorage.setItem('authToken', 'oh-token')
    localStorage.setItem('authUser', JSON.stringify({ id: 'oh-1', email: 'OH@gmail.com', role: 'REGISTERED' }))
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ profile: { displayName: 'OH', userId: 'oh-1' } }),
    })))
    renderGame()
    expect(await screen.findByRole('button', { name: '1 Min' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '30s' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('MEDIUM · 1 MIN')).toBeInTheDocument()
    cleanup()

    // Holobox portrait guest -> 1 Min
    localStorage.clear()
    vi.stubGlobal('matchMedia', vi.fn((query) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      matches: query === HOLOBOX_MEDIA_QUERY,
      media: query,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    })))
    renderGame()
    expect(await screen.findByRole('button', { name: '1 Min' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '30s' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('trims 1 Min start before the first vocal line, fades in, tracks progress from 0%, and finishes after ~60s', async () => {
    let nextFrame
    mocks.fetchSongDetails.mockResolvedValueOnce({
      ...song,
      durationSecs: 180,
      transcriptionSegments: [
        { start: 10, end: 14, text: 'First lyric line' },
        { start: 15, end: 19, text: 'Second lyric line' },
      ],
    })
    mocks.loadBeatmap.mockResolvedValueOnce({
      ...chart('medium'),
      bpm: 120,
      durationMs: 180000,
      generationSource: 'AUDIO',
      notes: [
        { id: 'intro', lane: 0, startMs: 4000, status: 'pending', type: 'tap' },
        { id: 'n1', lane: 0, startMs: 10000, status: 'pending', type: 'tap' },
        { id: 'n2', lane: 1, startMs: 120000, status: 'pending', type: 'tap' },
      ],
    })
    renderGame()

    const oneMin = await screen.findByRole('button', { name: '1 Min' })
    await waitFor(() => expect(oneMin).toBeEnabled())
    fireEvent.click(oneMin)
    expect(oneMin).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByText('MEDIUM · 1 MIN')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')

    const audio = document.querySelector('audio')
    await waitFor(() => expect(audio.currentTime).toBeCloseTo(8.2, 2))

    const start = await screen.findByRole('button', { name: 'Start' })
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback) => { nextFrame = callback; return 1 }))

    await act(async () => {
      fireEvent.click(start)
      await Promise.resolve()
      vi.advanceTimersByTime(2800)
      await Promise.resolve()
    })

    expect(audio.currentTime).toBeCloseTo(8.2, 2)
    expect(audio.volume).toBe(0)

    // Mid fade-in ramps volume upward
    audio.currentTime = 8.425
    await act(async () => nextFrame?.())
    expect(audio.volume).toBeCloseTo(0.4, 1)

    // At 60.5s the trimmed 1 Min run (8.2s -> 68.2s) is still playing
    audio.currentTime = 60.5
    await act(async () => nextFrame?.())
    expect(screen.queryByText('Results screen')).not.toBeInTheDocument()

    // Past 68.2s finishes cleanly with only the in-window note
    audio.currentTime = 68.5
    await act(async () => nextFrame?.())
    expect(screen.getByText('Results screen')).toBeInTheDocument()
    expect(JSON.parse(sessionStorage.getItem('shades-of-sg:pending-rhythm-score-claim'))).toMatchObject({
      totalNotes: 1,
    })
  })

  it('jumps to the detected peak chorus window in 30s mode, syncs scene frames, and finishes at the 30s cutoff', async () => {
    let nextFrame
    const peakSong = {
      ...song,
      title: 'City Lights',
      durationSecs: 180,
      sceneFrames: [
        { id: 'f1', sceneSegmentId: 's1', startTime: 0, endTime: 35, imageUrl: 'https://img.example/intro.jpg' },
        { id: 'f2', sceneSegmentId: 's2', startTime: 35, endTime: 90, imageUrl: 'https://img.example/chorus.jpg' },
      ],
      transcriptionSegments: [
        { start: 9, end: 14, text: 'Quiet verse opening line' },
        { start: 40, end: 45, text: 'Under the city lights tonight' },
        { start: 53, end: 59, text: 'Under the city lights tonight' },
      ],
    }
    const peakNotes = [
      { id: 'verse-1', lane: 0, startMs: 9000, status: 'pending', type: 'tap' },
      ...Array.from({ length: 24 }, (_, idx) => ({
        id: `chorus-${idx}`,
        lane: idx % 4,
        startMs: 40000 + idx * 1000,
        status: 'pending',
        type: 'tap',
      })),
    ]
    mocks.fetchSongDetails.mockResolvedValueOnce(peakSong)
    mocks.loadBeatmap.mockResolvedValueOnce({
      ...chart('medium'),
      bpm: 120,
      durationMs: 180000,
      generationSource: 'AUDIO',
      notes: peakNotes,
    })
    renderGame()

    const thirtySec = await screen.findByRole('button', { name: '30s' })
    await waitFor(() => expect(thirtySec).toBeEnabled())
    fireEvent.click(thirtySec)
    expect(thirtySec).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByText('MEDIUM · 30S')).toBeInTheDocument()

    const audio = document.querySelector('audio')
    await waitFor(() => expect(audio.currentTime).toBeCloseTo(38.2, 2))
    expect(screen.getByTestId('rhythm-background-frames').querySelector('.rhythm-background-frame--active'))
      .toHaveAttribute('src', 'https://img.example/chorus.jpg')

    const start = await screen.findByRole('button', { name: 'Start' })
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback) => { nextFrame = callback; return 1 }))

    await act(async () => {
      fireEvent.click(start)
      await Promise.resolve()
      vi.advanceTimersByTime(2800)
      await Promise.resolve()
    })

    audio.currentTime = 68.5
    await act(async () => nextFrame?.())

    expect(screen.getByText('Results screen')).toBeInTheDocument()
    expect(JSON.parse(sessionStorage.getItem('shades-of-sg:pending-rhythm-score-claim'))).toMatchObject({
      totalNotes: 24,
    })
  })

  it('renders full-res scene frame images instead of video when sceneFrames are provided and toggles cleanly', async () => {
    let nextFrame
    const sceneFrames = [
      { id: 'f1', sceneSegmentId: 's1', startTime: 0, endTime: 3, imageUrl: 'https://img.example/bg-1.jpg' },
      { id: 'f2', sceneSegmentId: 's2', startTime: 3, endTime: 10, imageUrl: 'https://img.example/bg-2.jpg' },
    ]
    mocks.fetchSongDetails.mockResolvedValueOnce({ ...song, sceneFrames, videoUrl: '/compiled.mp4' })
    renderGame()

    const videoBackground = await screen.findByRole('button', { name: 'Music video' })
    const purpleBackground = screen.getByRole('button', { name: 'Purple' })
    await waitFor(() => expect(videoBackground).toHaveAttribute('aria-pressed', 'true'))
    expect(document.querySelector('video')).not.toBeInTheDocument()
    expect(screen.getByTestId('rhythm-background-frames').querySelector('.rhythm-background-frame--active'))
      .toHaveAttribute('src', 'https://img.example/bg-1.jpg')

    const start = await screen.findByRole('button', { name: 'Start' })
    const audio = document.querySelector('audio')
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback) => { nextFrame = callback; return 1 }))

    await act(async () => {
      fireEvent.click(start)
      await Promise.resolve()
      vi.advanceTimersByTime(2800)
      await Promise.resolve()
    })

    Object.defineProperty(audio, 'currentTime', { configurable: true, value: 3.5, writable: true })
    await act(async () => nextFrame?.())

    expect(screen.getByTestId('rhythm-background-frames').querySelector('.rhythm-background-frame--active'))
      .toHaveAttribute('src', 'https://img.example/bg-2.jpg')

    fireEvent.click(purpleBackground)
    expect(purpleBackground).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('rhythm-background-frames')).not.toBeInTheDocument()
    expect(document.querySelector('main.rhythm-page')).toHaveClass('video-fallback')

    fireEvent.click(videoBackground)
    expect(videoBackground).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('rhythm-background-frames').querySelector('.rhythm-background-frame--active'))
      .toHaveAttribute('src', 'https://img.example/bg-2.jpg')
  })
})
