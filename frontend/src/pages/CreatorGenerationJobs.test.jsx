import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { AuthProvider } from '../context/AuthContext'
import CreatorGenerationJobs from './CreatorGenerationJobs'

function jsonResponse(body, status = 200) {
  return {
    headers: { get: () => 'application/json' },
    json: async () => body,
    ok: status >= 200 && status < 300,
    status,
  }
}

describe('CreatorGenerationJobs', () => {
  beforeEach(() => {
    localStorage.setItem('authToken', 'creator-token')
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('submits selected visual style and scene pacing when starting generation', async () => {
    let createdSongPayload
    let startGenerationPayload
    const fetchMock = vi.fn(async (url, options = {}) => {
      const path = String(url)
      if (path.endsWith('/songs') && options.method === 'POST') {
        createdSongPayload = JSON.parse(options.body)
        return jsonResponse({ data: { id: 'generated-song' }, success: true }, 201)
      }
      if (path.endsWith('/generation/start') && options.method === 'POST') {
        startGenerationPayload = JSON.parse(options.body)
        return jsonResponse({ data: { id: 'job-1' }, success: true }, 202)
      }
      return jsonResponse({ data: [], success: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('alert', vi.fn())

    render(<MemoryRouter><AuthProvider><CreatorGenerationJobs /></AuthProvider></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Compile New Video' }))
    expect(screen.getByText('Standard videos up to 8 minutes only. Livestreams, premieres, and playlists are not supported.')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('Paste YouTube link here...'), {
      target: { value: 'https://www.youtube.com/watch?v=example' },
    })
    fireEvent.change(screen.getByPlaceholderText('Song Title'), { target: { value: 'Starlight Test' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Anime' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Line-by-Line (1 line / frame)' }))
    expect(screen.getByRole('radio', { name: 'Holobox Stage (1:1)' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: 'Vertical (9:16)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Initialize Track & Extract Lyrics' }))

    await waitFor(() => expect(createdSongPayload).toMatchObject({
      lyrics: 'Instrumental / AI Transcribed',
      theme: 'Anime',
      title: 'Starlight Test',
      videoAspectRatio: '9:16',
      youtubeUrl: 'https://www.youtube.com/watch?v=example',
    }))
    await waitFor(() => expect(startGenerationPayload).toMatchObject({
      songId: 'generated-song',
      visualStyle: 'anime',
      scenePacing: 'line_by_line',
      videoAspectRatio: '9:16',
    }))
  })

  it('submits pasted reference lyrics and switches button label', async () => {
    let createdSongPayload
    const fetchMock = vi.fn(async (url, options = {}) => {
      const path = String(url)
      if (path.endsWith('/songs') && options.method === 'POST') {
        createdSongPayload = JSON.parse(options.body)
        return jsonResponse({ data: { id: 'lyrics-song' }, success: true }, 201)
      }
      if (path.endsWith('/generation/start') && options.method === 'POST') {
        return jsonResponse({ data: { id: 'job-lyrics' }, success: true }, 202)
      }
      return jsonResponse({ data: [], success: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('alert', vi.fn())

    render(<MemoryRouter><AuthProvider><CreatorGenerationJobs /></AuthProvider></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Compile New Video' }))
    fireEvent.change(screen.getByPlaceholderText('Paste YouTube link here...'), {
      target: { value: 'https://youtu.be/QcdZA-sp4QI' },
    })
    fireEvent.change(screen.getByPlaceholderText('Song Title'), { target: { value: "Tomorrow's Here Today" } })
    fireEvent.change(screen.getByLabelText('Reference Lyrics'), {
      target: { value: "Raise your head to the skies\n'Cause tomorrow's here today" },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Initialize Track & Sync Lyrics' }))

    await waitFor(() => expect(createdSongPayload).toMatchObject({
      lyrics: "Raise your head to the skies\n'Cause tomorrow's here today",
      title: "Tomorrow's Here Today",
      youtubeUrl: 'https://youtu.be/QcdZA-sp4QI',
    }))
  })

  it('loads attached .txt lyrics file into textarea and submits it', async () => {
    let createdSongPayload
    const fetchMock = vi.fn(async (url, options = {}) => {
      const path = String(url)
      if (path.endsWith('/songs') && options.method === 'POST') {
        createdSongPayload = JSON.parse(options.body)
        return jsonResponse({ data: { id: 'file-lyrics-song' }, success: true }, 201)
      }
      if (path.endsWith('/generation/start') && options.method === 'POST') {
        return jsonResponse({ data: { id: 'job-file-lyrics' }, success: true }, 202)
      }
      return jsonResponse({ data: [], success: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('alert', vi.fn())

    render(<MemoryRouter><AuthProvider><CreatorGenerationJobs /></AuthProvider></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Compile New Video' }))
    fireEvent.change(screen.getByPlaceholderText('Paste YouTube link here...'), {
      target: { value: 'https://youtu.be/QcdZA-sp4QI' },
    })
    fireEvent.change(screen.getByPlaceholderText('Song Title'), { target: { value: 'File Lyrics Song' } })

    const lyricsFile = new File(["Line one\nLine two"], 'official.txt', { type: 'text/plain' })
    Object.defineProperty(lyricsFile, 'text', { value: async () => "Line one\nLine two" })
    fireEvent.change(screen.getByLabelText('Attach lyrics file'), {
      target: { files: [lyricsFile] },
    })

    await waitFor(() => expect(screen.getByLabelText('Reference Lyrics')).toHaveValue("Line one\nLine two"))
    expect(screen.getByText('official.txt')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Initialize Track & Sync Lyrics' }))
    await waitFor(() => expect(createdSongPayload).toMatchObject({
      lyrics: "Line one\nLine two",
      title: 'File Lyrics Song',
    }))
  })

  it('renders unified Cancel and Delete Job button classes in the delete modal', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      data: [{
        id: 'job-42',
        status: 'COMPLETED',
        song: { title: 'Test Song', artist: 'Test Artist' },
      }],
      success: true,
    }))
    vi.stubGlobal('fetch', fetchMock)

    render(<MemoryRouter><AuthProvider><CreatorGenerationJobs /></AuthProvider></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete job' }))

    const cancelBtn = await screen.findByRole('button', { name: 'Cancel' })
    const deleteBtn = screen.getByRole('button', { name: 'Delete Job' })

    expect(cancelBtn.parentElement).toHaveClass('cgj-delete-actions')
    expect(cancelBtn).toHaveClass('studio-button', 'studio-button--secondary', 'cgj-delete-cancel')
    expect(deleteBtn).toHaveClass('studio-button', 'cgj-delete-confirm')
  })

  it('opens Templates drawer, copies trigger URL, freezes a song, and resets active demo run', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    let scenariosState = [{
      id: 'scen-1',
      label: 'Starlight Demo',
      triggerUrl: 'https://youtu.be/demo-starlight',
      isActive: true,
      sceneCount: 8,
      beatmapCount: 3,
      assistantPresets: [],
    }]
    let capturedPayload
    let resetCalled = false

    const fetchMock = vi.fn(async (url, options = {}) => {
      const path = String(url)
      if (path.endsWith('/demo-scenarios') && (!options.method || options.method === 'GET')) {
        return jsonResponse({
          success: true,
          scenarios: scenariosState,
          eligibleSongs: [{
            id: 'song-ready-1',
            title: 'Neon Drift',
            artist: 'Nova',
            sourceYoutubeUrl: 'https://youtu.be/neon-drift',
            sceneCount: 6,
          }],
        })
      }
      if (path.endsWith('/demo-scenarios/capture') && options.method === 'POST') {
        capturedPayload = JSON.parse(options.body)
        return jsonResponse({ success: true, scenario: { id: 'scen-2', ...capturedPayload } }, 201)
      }
      if (path.endsWith('/demo-scenarios/scen-1/reset') && options.method === 'POST') {
        resetCalled = true
        scenariosState = scenariosState.map((s) => (s.id === 'scen-1' ? { ...s, isActive: false } : s))
        return jsonResponse({ success: true, scenario: scenariosState[0] })
      }
      return jsonResponse({ data: [], success: true })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<MemoryRouter><AuthProvider><CreatorGenerationJobs /></AuthProvider></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Templates' }))

    expect(await screen.findByText('Starlight Demo')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://youtu.be/demo-starlight'))

    fireEvent.click(screen.getByRole('button', { name: 'Freeze as Template' }))
    await waitFor(() => expect(capturedPayload).toMatchObject({
      songId: 'song-ready-1',
      label: 'Neon Drift',
      triggerUrl: 'https://youtu.be/neon-drift',
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Reset Run' }))
    await waitFor(() => expect(resetCalled).toBe(true))
  })

  it('displays the error message on FAILED job rows', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      data: [{
        id: 'job-fail-1',
        status: 'FAILED',
        errorMessage: 'This YouTube video is 2:00:00 long, which exceeds the 8-minute limit. Please choose a shorter track or upload an audio file instead.',
        song: { title: 'Long Mix', artist: 'DJ Test' },
      }],
      success: true,
    }))
    vi.stubGlobal('fetch', fetchMock)

    render(<MemoryRouter><AuthProvider><CreatorGenerationJobs /></AuthProvider></MemoryRouter>)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveClass('cgj-job-error')
    expect(alert).toHaveTextContent('2:00:00')
    expect(alert).toHaveTextContent('8-minute limit')
  })
})
