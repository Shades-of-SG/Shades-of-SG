import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
})
