import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
    fireEvent.change(screen.getByPlaceholderText('Paste YouTube link here...'), {
      target: { value: 'https://www.youtube.com/watch?v=example' },
    })
    fireEvent.change(screen.getByPlaceholderText('Song Title'), { target: { value: 'Starlight Test' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Anime' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Line-by-Line (1 line / frame)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Initialize Track & Extract Lyrics' }))

    await waitFor(() => expect(createdSongPayload).toMatchObject({
      theme: 'Anime',
      title: 'Starlight Test',
      youtubeUrl: 'https://www.youtube.com/watch?v=example',
    }))
    await waitFor(() => expect(startGenerationPayload).toMatchObject({
      songId: 'generated-song',
      visualStyle: 'anime',
      scenePacing: 'line_by_line',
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
})
