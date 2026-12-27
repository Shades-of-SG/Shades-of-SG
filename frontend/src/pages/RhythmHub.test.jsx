import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getBeatmapSummary } from '../services/beatmapService'
import { getPublishedSongs } from '../services/publicSongService'
import { getMyRhythmProgress } from '../services/scoreService'
import RhythmHub from './RhythmHub'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../services/beatmapService', () => ({ getBeatmapSummary: vi.fn() }))
vi.mock('../services/publicSongService', () => ({ getPublishedSongs: vi.fn() }))
vi.mock('../services/scoreService', () => ({ getMyRhythmProgress: vi.fn() }))

const songs = [
  {
    artist: 'The Performers', audioUrl: '/home.mp3', coverImageUrl: '', creator: {
      avatarUrl: '/creator.jpg', displayName: 'Heritage Studio', id: 'creator-1',
    },
    durationSecs: 125, id: 'song-1', languages: ['English'], publishedDate: '2026-06-01',
    rhythmDifficulties: [
      { difficulty: 'HARD', noteCount: 100, status: 'PUBLISHED' },
      { difficulty: 'EASY', noteCount: 40, status: 'PUBLISHED' },
      { difficulty: 'MEDIUM', noteCount: 70, status: 'PUBLISHED' },
    ], theme: 'Heritage', title: 'Home Again',
  },
  {
    artist: 'City Voices', audioUrl: '/city.mp3', coverImageUrl: '/city.jpg', creator: {
      avatarUrl: '', displayName: 'Community Lab', id: 'creator-2',
    },
    durationSecs: 90, id: 'song-2', languages: ['Malay'], publishedDate: '2026-05-01',
    rhythmDifficulties: [{ difficulty: 'HARD', noteCount: 100, status: 'PUBLISHED' }], theme: 'Community', title: 'City Lights',
  },
]

function renderHub() {
  return render(<MemoryRouter><RhythmHub /></MemoryRouter>)
}

describe('RhythmHub', () => {
  beforeEach(() => {
    useAuth.mockReturnValue({ token: null, user: null, userProfile: null })
    getPublishedSongs.mockResolvedValue(songs)
    getBeatmapSummary.mockImplementation((songId) => Promise.resolve(songId === 'song-1' ? [
      { difficulty: 'EASY', published: { noteCount: 40 }, status: 'PUBLISHED' },
      { difficulty: 'MEDIUM', published: { noteCount: 70 }, status: 'PUBLISHED' },
    ] : [{ difficulty: 'HARD', published: { noteCount: 100 }, status: 'PUBLISHED' }]))
    getMyRhythmProgress.mockResolvedValue({ bestScores: [], scores: [] })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('keeps guest play links, distinguishes artist from creator, and filters without exposing scores', async () => {
    renderHub()

    expect(await screen.findByText('Playing as a guest')).toBeInTheDocument()
    expect(screen.getByText(/You can play any song\./)).toHaveTextContent(
      'You can play any song. Log in to save future scores, track personal bests and join the leaderboard.',
    )
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
    expect(screen.queryByText(/scores not saved for guests/i)).not.toBeInTheDocument()
    const home = screen.getByRole('article', { name: 'Home Again' })
    expect(within(home).getByText('The Performers')).toBeInTheDocument()
    expect(within(home).getByRole('link', { name: 'View Heritage Studio’s creator profile' })).toHaveAttribute('href', '/creators/creator-1')
    expect(within(home).getByRole('link', { name: 'Play Home Again on Easy difficulty' })).toHaveAttribute('href', '/game/song-1?difficulty=EASY')
    expect(within(home).getAllByRole('link').filter((link) => link.getAttribute('href')?.startsWith('/game/')).map((link) => link.textContent)).toEqual([
      expect.stringContaining('Easy'),
      expect.stringContaining('Medium'),
      expect.stringContaining('Hard'),
    ])
    expect(within(home).queryByText(/best:/i)).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Search by song title or creator'), { target: { value: 'City Voices' } })
    expect(screen.queryByRole('article', { name: 'Home Again' })).not.toBeInTheDocument()
    expect(screen.getByRole('article', { name: 'City Lights' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Search by song title or creator'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Heritage' } })
    expect(screen.getByRole('article', { name: 'Home Again' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'City Lights' })).not.toBeInTheDocument()
  })

  it('shows real authenticated summary, continue data, and chart-scoped personal bests', async () => {
    useAuth.mockReturnValue({
      token: 'player-token',
      user: { id: 'player-1', role: 'REGISTERED' },
      userProfile: { badges: [{ id: 'badge-1' }, { id: 'badge-2' }], rhythm: { bestLeaderboardRank: { position: 3 } } },
    })
    getMyRhythmProgress.mockResolvedValue({
      bestScores: [{ difficulty: 'EASY', score: 9000, songId: 'song-1' }],
      scores: [{ difficulty: 'EASY', score: 7000, songId: 'song-1' }],
    })

    renderHub()

    expect(await screen.findByRole('article', { name: 'Home Again' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText(/Personal best 9,000/)).toBeInTheDocument())
    expect(screen.getByText('Songs played').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByText('Badges earned').nextElementSibling).toHaveTextContent('2')
    expect(screen.getByText('Best leaderboard rank').nextElementSibling).toHaveTextContent('#3')
    expect(screen.getByText('Best: 9,000')).toBeInTheDocument()
    expect(screen.getAllByText('Not played').length).toBeGreaterThan(0)
    expect(screen.queryByText(/playing as a guest/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/save future scores/i)).not.toBeInTheDocument()
    expect(getMyRhythmProgress).toHaveBeenCalledWith('player-token')
  })

  it('uses safe loading, empty-search, and API-error states', async () => {
    const pending = new Promise(() => {})
    getPublishedSongs.mockReturnValueOnce(pending)
    const view = renderHub()
    expect(screen.getByRole('status')).toHaveTextContent('Loading rhythm games')
    await waitFor(() => expect(getPublishedSongs).toHaveBeenCalled())
    view.unmount()

    getPublishedSongs.mockRejectedValueOnce(new Error('database details should stay private'))
    renderHub()
    expect(await screen.findByRole('alert')).toHaveTextContent('Rhythm games unavailable')
    expect(screen.getByRole('alert')).not.toHaveTextContent('database details')
  })

  it('marks only the original-pace difficulty with the Original pace badge and accessible name', async () => {
    getPublishedSongs.mockResolvedValueOnce([
      {
        artist: 'Touhou, Cristina Vee',
        audioUrl: '/bad-apple.mp3',
        coverImageUrl: '',
        durationSecs: 220,
        id: 'song-bad-apple',
        languages: ['English'],
        publishedDate: '2026-06-02',
        rhythmDifficulties: [
          { difficulty: 'EASY', isOriginalPace: false, noteCount: 340, status: 'PUBLISHED' },
          { difficulty: 'MEDIUM', isOriginalPace: false, noteCount: 480, status: 'PUBLISHED' },
          { difficulty: 'HARD', isOriginalPace: true, noteCount: 668, status: 'PUBLISHED' },
        ],
        theme: 'Anime',
        title: 'Bad Apple',
      },
      {
        artist: 'Zedd',
        audioUrl: '/clarity.mp3',
        coverImageUrl: '',
        durationSecs: 276,
        id: 'song-clarity',
        languages: ['English'],
        publishedDate: '2026-06-01',
        rhythmDifficulties: [
          { difficulty: 'EASY', noteCount: 357, published: { isOriginalPace: false, noteCount: 357 }, status: 'PUBLISHED' },
          { difficulty: 'MEDIUM', noteCount: 573, published: { isOriginalPace: true, noteCount: 573 }, status: 'PUBLISHED' },
          { difficulty: 'HARD', noteCount: 1224, published: { isOriginalPace: false, noteCount: 1224 }, status: 'PUBLISHED' },
        ],
        theme: 'Electronic',
        title: 'Clarity',
      },
    ])

    renderHub()

    const badApple = await screen.findByRole('article', { name: 'Bad Apple' })
    const badAppleEasy = within(badApple).getByRole('link', { name: 'Play Bad Apple on Easy difficulty' })
    const badAppleMedium = within(badApple).getByRole('link', { name: 'Play Bad Apple on Medium difficulty' })
    const badAppleHard = within(badApple).getByRole('link', { name: 'Play Bad Apple on Hard difficulty, Original pace' })
    expect(badAppleEasy).not.toHaveClass('is-original-pace')
    expect(badAppleMedium).not.toHaveClass('is-original-pace')
    expect(badAppleHard).toHaveClass('is-original-pace')
    expect(within(badApple).getAllByText('Original pace')).toHaveLength(1)
    expect(within(badAppleHard).getByText('Original pace')).toBeInTheDocument()

    const clarity = screen.getByRole('article', { name: 'Clarity' })
    const clarityEasy = within(clarity).getByRole('link', { name: 'Play Clarity on Easy difficulty' })
    const clarityMedium = within(clarity).getByRole('link', { name: 'Play Clarity on Medium difficulty, Original pace' })
    const clarityHard = within(clarity).getByRole('link', { name: 'Play Clarity on Hard difficulty' })
    expect(clarityEasy).not.toHaveClass('is-original-pace')
    expect(clarityMedium).toHaveClass('is-original-pace')
    expect(clarityHard).not.toHaveClass('is-original-pace')
    expect(within(clarity).getAllByText('Original pace')).toHaveLength(1)
    expect(within(clarityMedium).getByText('Original pace')).toBeInTheDocument()
  })

  it('includes otherLanguages in language dropdown, filters, and card metadata', async () => {
    getPublishedSongs.mockResolvedValueOnce([
      ...songs,
      {
        artist: 'Aoi',
        audioUrl: '/sakura.mp3',
        coverImageUrl: '',
        durationSecs: 180,
        id: 'song-jp',
        languages: [],
        otherLanguages: ['Japanese'],
        publishedDate: '2026-06-05',
        rhythmDifficulties: [{ difficulty: 'MEDIUM', isOriginalPace: true, noteCount: 120, status: 'PUBLISHED' }],
        theme: 'Anime',
        title: 'Sakura Sky',
      },
      {
        artist: 'Luna',
        audioUrl: '/seoul.mp3',
        coverImageUrl: '',
        durationSecs: 190,
        id: 'song-kpop',
        languages: ['English'],
        otherLanguages: ['Korean'],
        publishedDate: '2026-06-06',
        rhythmDifficulties: [{ difficulty: 'HARD', isOriginalPace: true, noteCount: 200, status: 'PUBLISHED' }],
        theme: 'Pop',
        title: 'Neon Seoul',
      },
    ])

    renderHub()

    const jpArticle = await screen.findByRole('article', { name: 'Sakura Sky' })
    expect(within(jpArticle).getByText('Japanese')).toBeInTheDocument()
    const kpopArticle = screen.getByRole('article', { name: 'Neon Seoul' })
    expect(within(kpopArticle).getByText('English, Korean')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    const langSelect = screen.getByLabelText('Language')
    expect(within(langSelect).getByRole('option', { name: 'Japanese' })).toBeInTheDocument()
    expect(within(langSelect).getByRole('option', { name: 'Korean' })).toBeInTheDocument()

    fireEvent.change(langSelect, { target: { value: 'Korean' } })
    expect(screen.getByRole('article', { name: 'Neon Seoul' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'Sakura Sky' })).not.toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'Home Again' })).not.toBeInTheDocument()
  })
})
