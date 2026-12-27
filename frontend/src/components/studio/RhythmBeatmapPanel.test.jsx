import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import RhythmBeatmapPanel from './RhythmBeatmapPanel'

const mocks = vi.hoisted(() => ({
  deleteBeatmapDraft: vi.fn(),
  generateAllBeatmaps: vi.fn(),
  generateKineticLyrics: vi.fn(),
  getBeatmapOverview: vi.fn(),
  publishBeatmap: vi.fn(),
  saveBeatmapSettings: vi.fn(),
  unpublishBeatmap: vi.fn(),
}))
vi.mock('../../services/beatmapService', () => mocks)

const missing = (difficulty) => ({ difficulty, draft: null, failed: null, published: null, status: 'NOT_CREATED' })
const draft = { bpm: 112, generatedAt: '2026-07-12T10:00:00.000Z', generationSource: 'AI', holdNoteCount: 3, noteCount: 24, offsetMs: 25, status: 'DRAFT', version: 2 }
const published = { ...draft, offsetMs: 10, publishedAt: '2026-07-12T11:00:00.000Z', status: 'PUBLISHED', version: 1 }
const failed = { errorMessage: 'Beatmap generation failed. Please retry.', status: 'FAILED', version: 1 }
const row = (overrides = {}) => ({ ...missing('MEDIUM'), ...overrides, difficulty: 'MEDIUM' })
const rows = (medium = row()) => [missing('EASY'), medium, missing('HARD')]
const overview = (beatmaps, kineticLyrics = null) => ({ beatmaps, kineticLyrics })
const renderPanel = (songStatus = 'DRAFT') => render(<MemoryRouter><RhythmBeatmapPanel songId="song-1" songStatus={songStatus} token="creator-token" /></MemoryRouter>)

describe('Studio Rhythm Beatmap panel', () => {
  beforeEach(() => Object.values(mocks).forEach((mock) => mock.mockReset()))
  afterEach(cleanup)

  it('shows optional empty and loading states', async () => {
    let resolveSummary
    mocks.getBeatmapOverview.mockReturnValueOnce(new Promise((resolve) => { resolveSummary = resolve }))
    renderPanel()
    expect(screen.getByText('Loading beatmap status…')).toBeInTheDocument()
    resolveSummary(overview(rows()))
    expect(await screen.findByText('No rhythm game has been created for this song.')).toBeInTheDocument()
  })

  it('shows DRAFT metrics, preview, offset editing, save, and publish', async () => {
    mocks.getBeatmapOverview.mockResolvedValue(overview(rows(row({ ...draft, draft, status: 'DRAFT' }))))
    mocks.saveBeatmapSettings.mockResolvedValue({}); mocks.publishBeatmap.mockResolvedValue({})
    renderPanel()
    expect(await screen.findByText('24')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Preview' })).toHaveAttribute('href', '/game/song-1?difficulty=MEDIUM&preview=1')
    fireEvent.change(screen.getByLabelText('Draft timing offset'), { target: { value: '75' } })
    fireEvent.click(screen.getByRole('button', { name: /save draft settings/i }))
    await waitFor(() => expect(mocks.saveBeatmapSettings).toHaveBeenCalledWith('song-1', 'MEDIUM', 75, 'creator-token'))
    fireEvent.click(screen.getByRole('button', { name: /publish beatmap/i }))
    await waitFor(() => expect(mocks.publishBeatmap).toHaveBeenCalledWith('song-1', 'MEDIUM', 'creator-token'))
  })

  it('shows published and regenerated-draft states while allowing unpublish', async () => {
    mocks.getBeatmapOverview.mockResolvedValue(overview(rows(row({ ...draft, draft, published, status: 'DRAFT' }))))
    mocks.unpublishBeatmap.mockResolvedValue({})
    renderPanel()
    expect(await screen.findByText('Published version remains live')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /unpublish beatmap/i }))
    await waitFor(() => expect(mocks.unpublishBeatmap).toHaveBeenCalled())
  })

  it('explains that a published beatmap stays private until its song is published', async () => {
    mocks.getBeatmapOverview.mockResolvedValue(overview(rows(row({ ...published, published, status: 'PUBLISHED' }))))
    renderPanel('READY')
    expect(await screen.findByText('Published beatmaps remain private until this song is fully published.')).toBeInTheDocument()
  })

  it('shows FAILED feedback and regenerates all difficulties with selected vibe without duplicate controls', async () => {
    let resolveGeneration
    mocks.getBeatmapOverview.mockResolvedValue(overview(rows(row({ failed, status: 'FAILED', ...failed }))))
    mocks.generateAllBeatmaps.mockReturnValueOnce(new Promise((resolve) => { resolveGeneration = resolve }))
    renderPanel()
    expect(await screen.findByText(/Beatmap generation failed/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /generate with ai/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /generate basic beatmap/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /Chrome & Impact Edit/i }))
    const generate = screen.getByRole('button', { name: 'Generate All' })
    fireEvent.click(generate); fireEvent.click(generate)
    expect(mocks.generateAllBeatmaps).toHaveBeenCalledTimes(1)
    expect(mocks.generateAllBeatmaps).toHaveBeenCalledWith('song-1', 'creator-token', 'AI', { vibe: 'hero_3d_edit' })
    expect(screen.getByRole('button', { name: /generating all/i })).toBeDisabled()
    resolveGeneration({})
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate All' })).toBeEnabled())
  })

  it('shows stale Lyric FX notice, regenerates standalone with chosen vibe, and displays preserved warning', async () => {
    mocks.getBeatmapOverview.mockResolvedValue(overview(rows(), {
      vibe: 'hero_3d_edit',
      resolvedVibe: 'hero_3d_edit',
      source: 'AI',
      cueCount: 38,
      vfxCount: 9,
      isStale: true,
    }))
    mocks.generateKineticLyrics.mockResolvedValueOnce({
      preservedExisting: true,
      warning: 'AI regeneration failed; existing AI Lyric FX was preserved.',
    })
    renderPanel()

    expect(await screen.findByText(/AI · Chrome & Impact Edit · 38 cues · 9 VFX/)).toBeInTheDocument()
    expect(screen.getByText(/Lyrics changed — regenerate Lyric FX/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /Hyper Motion Edit/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Lyric FX' }))

    await waitFor(() => expect(mocks.generateKineticLyrics).toHaveBeenCalledWith('song-1', 'creator-token', 'nightcore_glow'))
    expect(await screen.findByText('AI regeneration failed; existing AI Lyric FX was preserved.')).toBeInTheDocument()
  })

  it('displays Audio Sync source label and Original pace badge on the anchor tier', async () => {
    const audioDraft = {
      bpm: 142,
      generatedAt: '2026-07-12T10:00:00.000Z',
      generationSource: 'AUDIO',
      holdNoteCount: 6,
      isOriginalPace: true,
      noteCount: 180,
      offsetMs: 0,
      status: 'DRAFT',
      version: 1,
    }
    mocks.getBeatmapOverview.mockResolvedValue(overview([
      missing('EASY'),
      row({ ...audioDraft, draft: audioDraft, status: 'DRAFT' }),
      missing('HARD'),
    ]))
    renderPanel()

    expect(await screen.findByText('Audio Sync')).toBeInTheDocument()
    expect(screen.getAllByText('Original pace').length).toBeGreaterThanOrEqual(2)
  })
})
