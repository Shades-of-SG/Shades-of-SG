import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../context/AuthContext'
import GenerationProgress from './GenerationProgress'

function jsonResponse(body, status = 200) {
  return {
    headers: { get: () => 'application/json' },
    json: async () => body,
    ok: status >= 200 && status < 300,
    status,
  }
}

describe('GenerationProgress SceneBlockEditor', () => {
  beforeEach(() => {
    localStorage.setItem('authToken', 'creator-token')
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('edits lyric pills and sends preserved atomic blocks on confirm', async () => {
    let confirmPayload = null

    const mockJob = {
      id: 'job-123',
      songId: 'song-123',
      status: 'AWAITING_REVIEW',
      song: {
        id: 'song-123',
        title: 'Heritage Song',
        artist: 'SG Artist',
        transcriptionSegments: [
          { id: 'seg-1', start: 0, end: 3.5, text: 'First lyric' },
          { id: 'seg-2', start: 3.5, end: 7.0, text: 'Second lyric' },
        ],
        sceneSegments: [
          {
            id: 'scene-1',
            startTime: 0,
            endTime: 7.0,
            lyrics: 'First lyric Second lyric',
            visualPrompt: 'Golden hour skyline over Singapore River',
            blocks: [
              { id: 'seg-1', startTime: 0, endTime: 3.5, text: 'First lyric' },
              { id: 'seg-2', startTime: 3.5, endTime: 7.0, text: 'Second lyric' },
            ],
          },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const target = String(url)
      if (target.includes('/generation/job-123/status')) {
        return jsonResponse({ success: true, data: mockJob })
      }
      if (target.includes('/generation/job-123/confirm-scenes') && options.method === 'POST') {
        confirmPayload = JSON.parse(options.body)
        return jsonResponse({ success: true, data: { jobId: 'job-123', status: 'PROCESSING', scenesConfirmed: 1 } })
      }
      return jsonResponse({ success: true, data: mockJob })
    }))
    vi.stubGlobal('alert', vi.fn())

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-123']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText('First lyric')).toBeInTheDocument()

    // Edit the first pill inline
    const editButtons = screen.getAllByRole('button', { name: 'Edit lyric block' })
    fireEvent.click(editButtons[0])

    const pillInput = screen.getByDisplayValue('First lyric')
    fireEvent.change(pillInput, { target: { value: 'Edited first lyric' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save lyric block' }))

    expect(screen.getByText('Edited first lyric')).toBeInTheDocument()

    // Confirm scenes
    const confirmButtons = screen.getAllByRole('button', { name: /Confirm & Generate Images/i })
    fireEvent.click(confirmButtons[0])

    await waitFor(() => expect(confirmPayload).not.toBeNull())

    expect(confirmPayload.scenes).toHaveLength(1)
    expect(confirmPayload.scenes[0].blocks).toEqual([
      { id: 'seg-1', startTime: 0, endTime: 3.5, text: 'Edited first lyric' },
      { id: 'seg-2', startTime: 3.5, endTime: 7.0, text: 'Second lyric' },
    ])
    expect(confirmPayload.scenes[0].lyrics).toBe('Edited first lyric\nSecond lyric')
    expect(confirmPayload.transcriptionSegments[0].text).toBe('Edited first lyric')
  })

  it('shows accurate failure and skipped states when Phase 1 fails', async () => {
    const mockFailedJob = {
      id: 'job-failed',
      songId: 'song-failed',
      status: 'FAILED',
      errorMessage: 'Unable to run yt-dlp. spawn yt-dlp ENOENT',
      song: {
        id: 'song-failed',
        title: "You'll Be Okay (Luna Test)",
        artist: 'Jasmine Sokko',
        audioUrl: null,
        videoUrl: null,
        transcriptionSegments: null,
        sceneSegments: [],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ success: true, data: mockFailedJob })))

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-failed']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText('Unable to run yt-dlp. spawn yt-dlp ENOENT')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Retry \/ Resume Generation/i })).toBeInTheDocument()
    expect(screen.queryByText('Video is currently processing...')).not.toBeInTheDocument()

    // Expand Phase 1
    fireEvent.click(screen.getByRole('button', { name: /Phase 1: Audio & Lyric Extraction/i }))
    expect(screen.getByText('Audio & Lyric Extraction Failed')).toBeInTheDocument()
    expect(screen.queryByText('Audio & Lyric Extraction Complete')).not.toBeInTheDocument()

    // Expand Phase 2
    fireEvent.click(screen.getByRole('button', { name: /Phase 2: AI Scene Planning/i }))
    expect(screen.getByText('Scene Planning Skipped')).toBeInTheDocument()
    expect(screen.queryByText('Waiting for AI Scene Generation...')).not.toBeInTheDocument()

    // Expand Phase 3
    fireEvent.click(screen.getByRole('button', { name: /Phase 3: Image Generation/i }))
    expect(screen.getByText('Image Generation Skipped')).toBeInTheDocument()
    expect(screen.queryByText('Waiting for scenes before generating frames...')).not.toBeInTheDocument()
  })

  it('splits a lyric block on exact Whisper word timings and merges adjacent blocks back together', async () => {
    let confirmPayload = null
    const allWords = [
      { word: "you're", start: 0, end: 0.5 },
      { word: 'feeling', start: 0.5, end: 1.4 },
      { word: 'kind', start: 1.4, end: 2.1 },
      { word: 'of', start: 2.1, end: 2.6 },
      { word: 'down', start: 2.6, end: 3.54 },
      { word: 'from', start: 3.54, end: 4.1 },
      { word: 'all', start: 4.1, end: 4.6 },
      { word: 'of', start: 4.6, end: 5.0 },
      { word: 'this', start: 5.0, end: 5.8 },
      { word: 'emotions', start: 5.8, end: 7.24 },
    ]

    const mockJob = {
      id: 'job-split',
      songId: 'song-split',
      status: 'AWAITING_REVIEW',
      song: {
        id: 'song-split',
        title: "You'll Be Okay",
        artist: 'SG Artist',
        transcriptionSegments: [
          {
            id: 'seg-0',
            start: 0,
            end: 7.24,
            text: "you're feeling kind of down from all of this emotions",
            words: allWords,
          },
        ],
        sceneSegments: [
          {
            id: 'scene-1',
            startTime: 0,
            endTime: 7.24,
            lyrics: "you're feeling kind of down from all of this emotions",
            visualPrompt: 'Blue hour HDB window with rain reflections.',
            blocks: [
              {
                id: 'seg-0',
                startTime: 0,
                endTime: 7.24,
                text: "you're feeling kind of down from all of this emotions",
                words: allWords,
              },
            ],
          },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const target = String(url)
      if (target.includes('/generation/job-split/status')) {
        return jsonResponse({ success: true, data: mockJob })
      }
      if (target.includes('/generation/job-split/confirm-scenes') && options.method === 'POST') {
        confirmPayload = JSON.parse(options.body)
        return jsonResponse({ success: true, data: { jobId: 'job-split', status: 'PROCESSING', scenesConfirmed: 1 } })
      }
      return jsonResponse({ success: true, data: mockJob })
    }))
    vi.stubGlobal('alert', vi.fn())

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-split']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText("you're feeling kind of down from all of this emotions")).toBeInTheDocument()

    // Open split mode and verify exact word timing badge
    fireEvent.click(screen.getByRole('button', { name: 'Split lyric block' }))
    expect(screen.getByText('Exact word timing')).toBeInTheDocument()

    // Tap "down" as the last word of block 1
    fireEvent.click(screen.getByRole('button', { name: 'down' }))
    expect(screen.getByText('0.00s – 3.54s')).toBeInTheDocument()
    expect(screen.getByText('3.54s – 7.24s')).toBeInTheDocument()

    // Confirm split
    fireEvent.click(screen.getByRole('button', { name: 'Confirm split lyric block' }))
    expect(screen.getByText("you're feeling kind of down")).toBeInTheDocument()
    expect(screen.getByText('from all of this emotions')).toBeInTheDocument()

    // Confirm scenes and verify exact timestamps + sliced word timings are sent
    const confirmButtons = screen.getAllByRole('button', { name: /Confirm & Generate Images/i })
    fireEvent.click(confirmButtons[0])

    await waitFor(() => expect(confirmPayload).not.toBeNull())
    expect(confirmPayload.scenes[0].blocks).toHaveLength(2)
    expect(confirmPayload.scenes[0].blocks[0]).toMatchObject({
      startTime: 0,
      endTime: 3.54,
      text: "you're feeling kind of down",
      words: allWords.slice(0, 5),
    })
    expect(confirmPayload.scenes[0].blocks[1]).toMatchObject({
      startTime: 3.54,
      endTime: 7.24,
      text: 'from all of this emotions',
      words: allWords.slice(5),
    })
    expect(confirmPayload.transcriptionSegments).toHaveLength(2)
    expect(confirmPayload.transcriptionSegments[0].words).toEqual(allWords.slice(0, 5))
    expect(confirmPayload.transcriptionSegments[1].words).toEqual(allWords.slice(5))
  })

  it('merges adjacent lyric blocks inside the same scene', async () => {
    let confirmPayload = null
    const leftWords = [
      { word: "you're", start: 0, end: 0.5 },
      { word: 'feeling', start: 0.5, end: 1.4 },
      { word: 'down', start: 1.4, end: 3.54 },
    ]
    const rightWords = [
      { word: 'from', start: 3.54, end: 4.1 },
      { word: 'emotions', start: 4.1, end: 7.24 },
    ]

    const mockJob = {
      id: 'job-merge',
      songId: 'song-merge',
      status: 'AWAITING_REVIEW',
      song: {
        id: 'song-merge',
        title: "You'll Be Okay",
        artist: 'SG Artist',
        transcriptionSegments: [
          { id: 'b1', start: 0, end: 3.54, text: "you're feeling down", words: leftWords },
          { id: 'b2', start: 3.54, end: 7.24, text: 'from emotions', words: rightWords },
        ],
        sceneSegments: [
          {
            id: 'scene-1',
            startTime: 0,
            endTime: 7.24,
            lyrics: "you're feeling down\nfrom emotions",
            visualPrompt: 'Night skyline.',
            blocks: [
              { id: 'b1', startTime: 0, endTime: 3.54, text: "you're feeling down", words: leftWords },
              { id: 'b2', startTime: 3.54, endTime: 7.24, text: 'from emotions', words: rightWords },
            ],
          },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const target = String(url)
      if (target.includes('/generation/job-merge/status')) {
        return jsonResponse({ success: true, data: mockJob })
      }
      if (target.includes('/generation/job-merge/confirm-scenes') && options.method === 'POST') {
        confirmPayload = JSON.parse(options.body)
        return jsonResponse({ success: true, data: { jobId: 'job-merge', status: 'PROCESSING', scenesConfirmed: 1 } })
      }
      return jsonResponse({ success: true, data: mockJob })
    }))
    vi.stubGlobal('alert', vi.fn())

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-merge']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText("you're feeling down")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Merge with next lyric block' }))
    expect(screen.getByText("you're feeling down from emotions")).toBeInTheDocument()

    const confirmButtons = screen.getAllByRole('button', { name: /Confirm & Generate Images/i })
    fireEvent.click(confirmButtons[0])

    await waitFor(() => expect(confirmPayload).not.toBeNull())
    expect(confirmPayload.scenes[0].blocks).toHaveLength(1)
    expect(confirmPayload.scenes[0].blocks[0]).toMatchObject({
      startTime: 0,
      endTime: 7.24,
      text: "you're feeling down from emotions",
      words: [...leftWords, ...rightWords],
    })
  })

  it('displays descriptive instrumental badges, enables Regenerate with sceneContext, and fills intro/outro gaps without hardcoded Singapore text', async () => {
    let regenPayload = null

    const mockJob = {
      id: 'job-inst',
      songId: 'song-inst',
      status: 'AWAITING_REVIEW',
      song: {
        id: 'song-inst',
        title: 'Clarity',
        artist: 'Zedd',
        durationSecs: 40,
        transcriptionSegments: [
          { id: 'v1', start: 8, end: 14, text: 'If our love is tragedy' },
        ],
        sceneSegments: [
          {
            id: 'scene-v1',
            startTime: 8,
            endTime: 14,
            lyrics: 'If our love is tragedy',
            visualPrompt: 'Glowing skyline prism rain.',
            blocks: [{ id: 'v1', startTime: 8, endTime: 14, text: 'If our love is tragedy' }],
          },
          {
            id: 'scene-drop',
            startTime: 14,
            endTime: 18,
            lyrics: '[Instrumental Drop — High Energy]',
            visualPrompt: 'Explosive cyan shockwave.',
            blocks: [],
          },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const target = String(url)
      if (target.includes('/generation/job-inst/status')) {
        return jsonResponse({ success: true, data: mockJob })
      }
      if (target.includes('/generation/scene/regenerate-prompt') && options.method === 'POST') {
        regenPayload = JSON.parse(options.body)
        return jsonResponse({ success: true, visualPrompt: 'Fresh synthwave laser drop.' })
      }
      return jsonResponse({ success: true, data: mockJob })
    }))
    vi.stubGlobal('alert', vi.fn())

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-inst']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText('Instrumental Drop — High Energy')).toBeInTheDocument()
    expect(screen.getByText(/Instrumental Intro Detected:/i)).toBeInTheDocument()
    expect(screen.getByText(/Instrumental Outro Detected:/i)).toBeInTheDocument()

    // Regenerate works directly on instrumental scene with sceneContext
    const regenButtons = screen.getAllByRole('button', { name: /Regenerate/i })
    fireEvent.click(regenButtons[1])

    await waitFor(() => expect(regenPayload).not.toBeNull())
    expect(regenPayload).toEqual({
      songId: 'song-inst',
      lyrics: '[Instrumental Drop — High Energy]',
      sceneContext: {
        startTime: 14,
        endTime: 18,
        label: '[Instrumental Drop — High Energy]',
      },
    })
    expect(await screen.findByDisplayValue('Fresh synthwave laser drop.')).toBeInTheDocument()

    // Fill intro gap creates blank style-agnostic prompt (no hardcoded Singapore text)
    fireEvent.click(screen.getByRole('button', { name: /Fill Intro Gap/i }))
    expect(screen.queryByText(/Singapore urban landscape/i)).not.toBeInTheDocument()
    expect(screen.getByText('Instrumental Intro')).toBeInTheDocument()
    expect(screen.getAllByPlaceholderText(/Describe this instrumental visual/i).length).toBeGreaterThanOrEqual(1)

    // Fill outro gap (22s = 18 -> 40) subdivides into paced scenes without hardcoded Singapore text
    fireEvent.click(screen.getByRole('button', { name: /Fill Outro Gap/i }))
    expect(screen.getAllByText('Instrumental Outro').length).toBeGreaterThanOrEqual(3)
    expect(screen.queryByText(/Singapore urban landscape/i)).not.toBeInTheDocument()
  })

  it('offers Upload Audio & Resume on a failed job missing audio, uploads audio, retries, and transitions out of FAILED', async () => {
    let audioUploaded = false
    let retried = false

    const mockFailedJob = {
      id: 'job-yt-fail',
      songId: 'song-yt-fail',
      status: 'FAILED',
      errorMessage: 'YouTube blocked audio extraction from this server. Configure fresh YouTube cookies on the backend, then retry, or upload the audio file instead.',
      song: {
        id: 'song-yt-fail',
        title: 'Bad Apple',
        artist: 'Touhou, Cristina Vee',
        audioUrl: null,
        videoUrl: null,
        transcriptionSegments: null,
        sceneSegments: [],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const target = String(url)
      if (target.includes('/songs/song-yt-fail/audio') && options.method === 'POST') {
        audioUploaded = true
        return jsonResponse({
          song: {
            ...mockFailedJob.song,
            audioUrl: 'https://res.cloudinary.com/demo/video/upload/bad-apple.mp4',
            audioFileName: 'bad-apple.m4a',
            durationSecs: 220,
          },
        })
      }
      if (target.includes('/generation/retry/job-yt-fail') && options.method === 'POST') {
        retried = true
        return jsonResponse({ success: true, message: 'Pipeline resumed.', data: { ...mockFailedJob, status: 'PROCESSING', errorMessage: null } })
      }
      if (target.includes('/generation/job-yt-fail/status')) {
        return jsonResponse({
          success: true,
          data: retried
            ? { ...mockFailedJob, status: 'PROCESSING', errorMessage: null, song: { ...mockFailedJob.song, audioUrl: 'https://res.cloudinary.com/demo/video/upload/bad-apple.mp4' } }
            : mockFailedJob,
        })
      }
      return jsonResponse({ success: true, data: mockFailedJob })
    }))

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-yt-fail']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByRole('button', { name: /Upload Audio & Resume/i })).toBeInTheDocument()

    const fileInput = screen.getByLabelText('Upload audio file to resume generation')
    const file = new File(['fake-audio'], 'bad-apple.m4a', { type: 'audio/m4a' })
    fireEvent.change(fileInput, { target: { files: [file] } })

    await waitFor(() => {
      expect(audioUploaded).toBe(true)
      expect(retried).toBe(true)
    })

    expect(await screen.findByText('Video is currently processing...')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Upload Audio & Resume/i })).not.toBeInTheDocument()
  })

  it('hides Upload Audio & Resume when a failed job already has audioUrl', async () => {
    const mockFailedWithAudio = {
      id: 'job-fail-audio',
      songId: 'song-fail-audio',
      status: 'FAILED',
      errorMessage: 'Whisper transcription failed.',
      song: {
        id: 'song-fail-audio',
        title: 'Bad Apple',
        artist: 'Touhou, Cristina Vee',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/bad-apple.mp4',
        videoUrl: null,
        transcriptionSegments: null,
        sceneSegments: [],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ success: true, data: mockFailedWithAudio })))

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-fail-audio']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByRole('button', { name: /Retry \/ Resume Generation/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Upload Audio & Resume/i })).not.toBeInTheDocument()
  })

  it('deletes a lyric pill directly and deletes a pill when saved blank instead of leaving a ghost pill', async () => {
    let confirmPayload = null

    const mockJob = {
      id: 'job-del-pill',
      songId: 'song-del-pill',
      status: 'AWAITING_REVIEW',
      song: {
        id: 'song-del-pill',
        title: 'Bad Apple',
        artist: 'Touhou, Cristina Vee',
        transcriptionSegments: [
          { id: 'seg-1', start: 0, end: 0.16, text: 'You' },
          { id: 'seg-2', start: 30, end: 32.1, text: 'Are haunted on' },
          { id: 'seg-3', start: 32.1, end: 34.2, text: 'Circling with hate' },
        ],
        sceneSegments: [
          {
            id: 'scene-1',
            startTime: 0,
            endTime: 0.16,
            lyrics: 'You',
            visualPrompt: 'Opening silhouette.',
            blocks: [{ id: 'seg-1', startTime: 0, endTime: 0.16, text: 'You' }],
          },
          {
            id: 'scene-2',
            startTime: 30,
            endTime: 34.2,
            lyrics: 'Are haunted on\nCircling with hate',
            visualPrompt: 'Shadow corridor.',
            blocks: [
              { id: 'seg-2', startTime: 30, endTime: 32.1, text: 'Are haunted on' },
              { id: 'seg-3', startTime: 32.1, endTime: 34.2, text: 'Circling with hate' },
            ],
          },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const target = String(url)
      if (target.includes('/generation/job-del-pill/confirm-scenes') && options.method === 'POST') {
        confirmPayload = JSON.parse(options.body)
        return jsonResponse({ success: true, data: { jobId: 'job-del-pill', status: 'PROCESSING', scenesConfirmed: confirmPayload.scenes.length } })
      }
      return jsonResponse({ success: true, data: mockJob })
    }))
    vi.stubGlobal('alert', vi.fn())

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-del-pill']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText('You')).toBeInTheDocument()

    // Clear first pill text to blank and save — should remove the pill rather than leave a ghost pill
    const editButtons = screen.getAllByRole('button', { name: 'Edit lyric block' })
    fireEvent.click(editButtons[0])
    fireEvent.change(screen.getByDisplayValue('You'), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save lyric block' }))
    expect(screen.queryByText('You')).not.toBeInTheDocument()

    // Delete second pill directly using Delete lyric block button
    const deletePillButtons = screen.getAllByRole('button', { name: 'Delete lyric block' })
    fireEvent.click(deletePillButtons[0])
    expect(screen.queryByText('Are haunted on')).not.toBeInTheDocument()
    expect(screen.getByText('Circling with hate')).toBeInTheDocument()

    // Confirm and verify transcriptionSegments only keeps the remaining pill
    const confirmButtons = screen.getAllByRole('button', { name: /Confirm & Generate Images/i })
    fireEvent.click(confirmButtons[0])

    await waitFor(() => expect(confirmPayload).not.toBeNull())
    expect(confirmPayload.transcriptionSegments).toHaveLength(1)
    expect(confirmPayload.transcriptionSegments[0].text).toBe('Circling with hate')
  })

  it('confirms deletion of a non-empty opening scene, drops its transcription entry, and extends adjacent instrumental scene to 0.00s', async () => {
    let confirmPayload = null

    const mockJob = {
      id: 'job-del-scene',
      songId: 'song-del-scene',
      status: 'AWAITING_REVIEW',
      song: {
        id: 'song-del-scene',
        title: 'Bad Apple',
        artist: 'Touhou, Cristina Vee',
        transcriptionSegments: [
          { id: 'seg-1', start: 0, end: 0.16, text: 'You' },
          { id: 'seg-2', start: 30, end: 32.1, text: 'Are haunted on I continue' },
        ],
        sceneSegments: [
          {
            id: 'scene-1',
            startTime: 0,
            endTime: 0.16,
            lyrics: 'You',
            visualPrompt: 'Opening blip.',
            blocks: [{ id: 'seg-1', startTime: 0, endTime: 0.16, text: 'You' }],
          },
          {
            id: 'scene-2',
            startTime: 0.16,
            endTime: 4.66,
            lyrics: '[Instrumental Buildup]',
            visualPrompt: 'Carousel rings.',
            blocks: [],
          },
          {
            id: 'scene-3',
            startTime: 30,
            endTime: 32.1,
            lyrics: 'Are haunted on I continue',
            visualPrompt: 'Shadow corridor.',
            blocks: [{ id: 'seg-2', startTime: 30, endTime: 32.1, text: 'Are haunted on I continue' }],
          },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const target = String(url)
      if (target.includes('/generation/job-del-scene/confirm-scenes') && options.method === 'POST') {
        confirmPayload = JSON.parse(options.body)
        return jsonResponse({ success: true, data: { jobId: 'job-del-scene', status: 'PROCESSING', scenesConfirmed: confirmPayload.scenes.length } })
      }
      return jsonResponse({ success: true, data: mockJob })
    }))
    vi.stubGlobal('alert', vi.fn())

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-del-scene']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText('You')).toBeInTheDocument()

    // Click Delete on Scene 1 — should show inline confirmation because it has a non-empty pill
    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' })
    expect(deleteButtons[0]).not.toBeDisabled()
    fireEvent.click(deleteButtons[0])
    expect(screen.getByText('Remove scene & lyrics?')).toBeInTheDocument()

    // Confirm deletion
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(screen.queryByText('You')).not.toBeInTheDocument()
    expect(screen.getByText('0.00s – 4.66s')).toBeInTheDocument()

    // Submit and verify scene bounds and transcriptionSegments
    const confirmButtons = screen.getAllByRole('button', { name: /Confirm & Generate Images/i })
    fireEvent.click(confirmButtons[0])

    await waitFor(() => expect(confirmPayload).not.toBeNull())
    expect(confirmPayload.scenes).toHaveLength(2)
    expect(confirmPayload.scenes[0].start_time).toBe(0)
    expect(confirmPayload.scenes[0].end_time).toBe(4.66)
    expect(confirmPayload.transcriptionSegments).toHaveLength(1)
    expect(confirmPayload.transcriptionSegments[0].text).toBe('Are haunted on I continue')
  })

  it('shows Stop Generation on a PROCESSING job, confirms inline, cancels via API, and transitions to FAILED', async () => {
    let cancelCalled = false

    const processingJob = {
      id: 'job-proc-1',
      songId: 'song-proc-1',
      status: 'PROCESSING',
      errorMessage: null,
      song: {
        id: 'song-proc-1',
        title: 'Bad Apple',
        artist: 'Touhou, Cristina Vee',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/bad-apple.mp4',
        transcriptionSegments: [{ id: 's1', start: 30, end: 32, text: 'Are haunted on' }],
        sceneSegments: [
          { id: 'sc1', startTime: 30, endTime: 32, lyrics: 'Are haunted on', visualPrompt: 'Carousel corridor.', generatedFrames: [] },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const target = String(url)
      if (target.includes('/generation/job-proc-1/cancel') && options.method === 'POST') {
        cancelCalled = true
        return jsonResponse({
          success: true,
          message: 'Generation stopped.',
          data: { ...processingJob, status: 'FAILED', errorMessage: 'Generation stopped by creator.' },
        })
      }
      return jsonResponse({ success: true, data: processingJob })
    }))

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-proc-1']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    expect(await screen.findByText('Video is currently processing...')).toBeInTheDocument()

    // Click Stop Generation to reveal inline confirmation
    fireEvent.click(screen.getByRole('button', { name: /Stop Generation/i }))
    expect(screen.getByText('Stop this generation?')).toBeInTheDocument()

    // Confirm stop
    fireEvent.click(screen.getByRole('button', { name: /Yes, Stop/i }))

    await waitFor(() => expect(cancelCalled).toBe(true))
    expect(await screen.findByText('Generation stopped by creator.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Retry \/ Resume Generation/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Stop Generation/i })).not.toBeInTheDocument()
  })

  it('expands and collapses all 5 phases via header button and dark-blue backdrop clicks without collapsing on inner content box clicks', async () => {
    const completedJob = {
      id: 'job-completed-phases',
      songId: 'song-completed-phases',
      status: 'COMPLETED',
      song: {
        id: 'song-completed-phases',
        title: 'Bad Apple',
        artist: 'Touhou, Cristina Vee',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/bad-apple.mp4',
        videoUrl: 'https://res.cloudinary.com/demo/video/upload/bad-apple.mp4',
        transcriptionSegments: [{ id: 'seg-1', start: 0, end: 4.66, text: '[Instrumental Buildup]' }],
        sceneSegments: [
          {
            id: 'scene-1',
            startTime: 0,
            endTime: 4.66,
            lyrics: '[Instrumental Buildup]',
            visualPrompt: 'Wide establishing view beneath concentric carousel rings.',
            generatedFrames: [{ id: 'f1', imageUrl: 'https://example.com/frame1.png' }],
          },
          {
            id: 'scene-2',
            startTime: 4.66,
            endTime: 8.16,
            lyrics: '[Instrumental Drop — High Energy]',
            visualPrompt: 'Shockwave bursts across monochrome plain.',
            generatedFrames: [{ id: 'f2', imageUrl: 'https://example.com/frame2.png' }],
          },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ success: true, data: completedJob })))

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-completed-phases']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    await screen.findByText('Your cinematic video has been assembled successfully!')

    const phaseConfigs = [
      { name: /Phase 1: Audio & Lyric Extraction/i, innerSelector: '.gp-phase-outcome', backdropSelector: '.gp-phase-body' },
      { name: /Phase 2: AI Scene Planning/i, innerSelector: '.gp-scene-card', backdropSelector: '.gp-readonly-scenes' },
      { name: /Phase 3: Image Generation/i, innerSelector: '.gp-frame-card', backdropSelector: '.gp-frames-grid' },
      { name: /Phase 4: Video Assembly/i, innerSelector: '.gp-phase-outcome', backdropSelector: '.gp-phase-body' },
      { name: /Phase 5: Cultural Curation & Trivia/i, innerSelector: '.gp-phase-outcome', backdropSelector: '.gp-phase-body' },
    ]

    for (const { name, innerSelector, backdropSelector } of phaseConfigs) {
      const headerBtn = screen.getByRole('button', { name })
      const card = headerBtn.closest('.gp-phase-card')
      expect(headerBtn).toHaveAttribute('aria-expanded', 'false')

      // Expand and collapse back via header button
      fireEvent.click(headerBtn)
      expect(headerBtn).toHaveAttribute('aria-expanded', 'true')
      fireEvent.click(headerBtn)
      expect(headerBtn).toHaveAttribute('aria-expanded', 'false')

      // Expand via clicking outer dark-blue card padding while collapsed
      fireEvent.click(card)
      expect(headerBtn).toHaveAttribute('aria-expanded', 'true')

      // Clicking inside the inner content box keeps it expanded
      const innerBox = card.querySelector(innerSelector)
      expect(innerBox).not.toBeNull()
      fireEvent.click(innerBox)
      expect(headerBtn).toHaveAttribute('aria-expanded', 'true')

      // Phase 2 prompt readonly paragraph stays expanded too
      if (name.test('Phase 2: AI Scene Planning')) {
        const promptReadonly = card.querySelector('.gp-prompt-readonly')
        expect(promptReadonly).not.toBeNull()
        fireEvent.click(promptReadonly)
        expect(headerBtn).toHaveAttribute('aria-expanded', 'true')

        // Dragging/selecting from inside inner content box out onto outer card does not collapse
        fireEvent.mouseDown(innerBox)
        fireEvent.click(card)
        expect(headerBtn).toHaveAttribute('aria-expanded', 'true')
      }

      // Clicking dark-blue backdrop inside the card outside the inner content box collapses it
      const backdrop = card.querySelector(backdropSelector)
      expect(backdrop).not.toBeNull()
      fireEvent.mouseDown(backdrop)
      fireEvent.click(backdrop)
      expect(headerBtn).toHaveAttribute('aria-expanded', 'false')

      // Re-expand and verify clicking outer card padding while expanded also collapses it
      fireEvent.click(headerBtn)
      expect(headerBtn).toHaveAttribute('aria-expanded', 'true')
      fireEvent.mouseDown(card)
      fireEvent.click(card)
      expect(headerBtn).toHaveAttribute('aria-expanded', 'false')
    }
  })

  it('keeps Phase 2 SceneBlockEditor edits intact when collapsing via dark-blue backdrop and ignores clicks on inner editor elements', async () => {
    const mockJob = {
      id: 'job-review-collapse',
      songId: 'song-review-collapse',
      status: 'AWAITING_REVIEW',
      song: {
        id: 'song-review-collapse',
        title: 'Review Song',
        artist: 'SG Artist',
        durationSecs: 30,
        transcriptionSegments: [{ id: 'seg-1', start: 5, end: 10, text: 'Chorus line' }],
        sceneSegments: [
          {
            id: 'scene-1',
            startTime: 5,
            endTime: 10,
            lyrics: 'Chorus line',
            visualPrompt: 'Original prompt text',
            blocks: [{ id: 'seg-1', startTime: 5, endTime: 10, text: 'Chorus line' }],
          },
        ],
      },
    }

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ success: true, data: mockJob })))

    render(
      <MemoryRouter initialEntries={['/creator/generation/job-review-collapse']}>
        <AuthProvider>
          <Routes>
            <Route element={<GenerationProgress />} path="/creator/generation/:id" />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    )

    const textarea = await screen.findByDisplayValue('Original prompt text')
    const headerBtn = screen.getByRole('button', { name: /Phase 2: AI Scene Planning/i })
    const card = headerBtn.closest('.gp-phase-card')
    const body = card.querySelector('.gp-phase-body')

    expect(headerBtn).toHaveAttribute('aria-expanded', 'true')

    // Edit prompt text
    fireEvent.change(textarea, { target: { value: 'Updated unsaved prompt text' } })

    // Clicking inside inner editor boxes and controls does not collapse Phase 2
    for (const selector of ['.gp-scene-card', '.gp-editor-bar', '.gp-gap-banner', '.gp-review-sticky-bar', '.gp-add-scene-btn']) {
      const el = card.querySelector(selector)
      expect(el).not.toBeNull()
      fireEvent.mouseDown(el)
      fireEvent.click(el)
      expect(headerBtn).toHaveAttribute('aria-expanded', 'true')
    }

    // Clicking the dark-blue gap inside .gp-editor-stack collapses Phase 2 and hides the body while keeping state mounted
    const editorStack = card.querySelector('.gp-editor-stack')
    fireEvent.mouseDown(editorStack)
    fireEvent.click(editorStack)
    expect(headerBtn).toHaveAttribute('aria-expanded', 'false')
    expect(body).toHaveAttribute('hidden')

    // Re-expand and confirm unsaved prompt edit is preserved
    fireEvent.click(headerBtn)
    expect(headerBtn).toHaveAttribute('aria-expanded', 'true')
    expect(body).not.toHaveAttribute('hidden')
    expect(screen.getByDisplayValue('Updated unsaved prompt text')).toBeInTheDocument()

    // Clicking the dark-blue .gp-phase-body backdrop also collapses Phase 2
    fireEvent.mouseDown(body)
    fireEvent.click(body)
    expect(headerBtn).toHaveAttribute('aria-expanded', 'false')
    expect(body).toHaveAttribute('hidden')
  })
})
