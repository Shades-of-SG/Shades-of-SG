import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import WaveSurfer from 'wavesurfer.js'
import VideoEditor from './VideoEditor'

const mockWaveSurferInstance = {
  destroy: vi.fn(),
  getCurrentTime: vi.fn(() => 0),
  getDuration: vi.fn(() => 28),
  isPlaying: vi.fn(() => false),
  load: vi.fn(() => Promise.resolve()),
  on: vi.fn(),
  playPause: vi.fn(() => Promise.resolve()),
  seekTo: vi.fn(),
  stop: vi.fn(),
}

vi.mock('wavesurfer.js', () => ({
  default: {
    create: vi.fn(() => mockWaveSurferInstance),
  },
}))

vi.mock('../components/CreatorPageShell', () => ({
  default: ({ children }) => <div>{children}</div>,
}))

describe('VideoEditor audio playback setup', () => {
  const originalScrollIntoView = Element.prototype.scrollIntoView

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.setItem('authToken', 'creator-token')
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    Element.prototype.scrollIntoView = originalScrollIntoView
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('mounts WaveSurfer after loading with the default media element backend and toggles playback', async () => {
    const audioUrl = 'https://res.cloudinary.com/example/video/upload/sample.mp3'

    vi.stubGlobal('fetch', vi.fn(async () => ({
      json: async () => ({
        success: true,
        data: {
          id: 'job-123',
          status: 'COMPLETED',
          song: {
            id: 'song-123',
            title: 'Test Song',
            audioUrl,
            transcriptionSegments: [],
            sceneSegments: [
              {
                id: 'scene-1',
                startTime: 0,
                endTime: 28,
                lyrics: 'Test lyric line',
                visualPrompt: 'Golden hour skyline',
                generatedFrames: [
                  {
                    id: 'frame-1',
                    sceneSegmentId: 'scene-1',
                    frameOrder: 0,
                    imageUrl: 'https://res.cloudinary.com/example/image/upload/frame-1.png',
                  },
                ],
              },
            ],
          },
        },
      }),
      ok: true,
      status: 200,
    })))

    render(
      <MemoryRouter initialEntries={['/creator/editor/job-123']}>
        <Routes>
          <Route element={<VideoEditor />} path="/creator/editor/:id" />
        </Routes>
      </MemoryRouter>
    )

    const playButton = await screen.findByRole('button', { name: 'Play' })

    await waitFor(() => {
      expect(WaveSurfer.create).toHaveBeenCalledTimes(1)
    })

    const options = WaveSurfer.create.mock.calls[0][0]
    expect(options.container).toBeInstanceOf(HTMLElement)
    expect(options.backend).toBeUndefined()
    expect(options.responsive).toBeUndefined()
    expect(mockWaveSurferInstance.load).toHaveBeenCalledWith(audioUrl)

    fireEvent.click(playButton)
    expect(mockWaveSurferInstance.playPause).toHaveBeenCalledTimes(1)
  })
})
