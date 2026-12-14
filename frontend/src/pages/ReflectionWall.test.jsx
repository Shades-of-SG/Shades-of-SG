import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getReflections, getReflectionComments, getReflectionSongs, likeReflection, unlikeReflection,
} from '../services/reflectionService'
import ReflectionWall from './ReflectionWall'

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ token: null, user: null }) }))
vi.mock('../services/reflectionService', () => ({
  createReflection: vi.fn(), deleteReflection: vi.fn(), getReflections: vi.fn(),
  getReflectionComments: vi.fn(), getReflectionSongs: vi.fn(), likeReflection: vi.fn(),
  unlikeReflection: vi.fn(), updateReflection: vi.fn(),
}))

const reflection = {
  author: null, commentCount: 0, content: 'An anonymous memory.', createdAt: '2026-08-01T08:00:00Z',
  displayName: 'Anonymous', id: 'reflection-1', isAnonymous: true, isLiked: false,
  isOwner: false, likeCount: 4, song: { id: 'song-1', title: 'Home' }, songId: 'song-1', tags: [],
}

describe('ReflectionWall guest likes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getReflections.mockResolvedValue([reflection])
    getReflectionSongs.mockResolvedValue([{ id: 'song-1', title: 'Home' }])
    getReflectionComments.mockResolvedValue([])
    likeReflection.mockResolvedValue({ likeCount: 5, liked: true })
    unlikeReflection.mockResolvedValue({ likeCount: 4, liked: false })
  })

  afterEach(cleanup)

  it('uses custom Song and Sort pickers without native selects or a second song search field', async () => {
    render(<MemoryRouter><ReflectionWall /></MemoryRouter>)

    await screen.findByText('An anonymous memory.')
    const filtersRegion = screen.getByRole('region', { name: 'Reflection filters' })
    expect(filtersRegion.querySelectorAll('select')).toHaveLength(0)
    expect(screen.getByRole('searchbox', { name: 'Search reflections' })).toBeInTheDocument()

    const songTrigger = screen.getByRole('combobox', { name: /Song/ })
    expect(songTrigger).toHaveTextContent('All songs')
    fireEvent.click(songTrigger)

    expect(screen.queryByRole('searchbox', { name: 'Search song' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: 'Home' }))

    expect(songTrigger).toHaveTextContent('Home')
    expect(screen.getByText('1 reflection found')).toBeInTheDocument()
  })

  it('sorts reflections using the custom Sort picker', async () => {
    getReflections.mockResolvedValue([
      reflection,
      {
        ...reflection,
        commentCount: 5,
        content: 'Most discussed memory.',
        createdAt: '2026-07-01T08:00:00Z',
        id: 'reflection-2',
        likeCount: 1,
      },
    ])
    render(<MemoryRouter><ReflectionWall /></MemoryRouter>)

    await screen.findByText('An anonymous memory.')
    expect(screen.getAllByRole('article')[0]).toHaveTextContent('An anonymous memory.')

    const sortTrigger = screen.getByRole('combobox', { name: /Sort/ })
    expect(sortTrigger).toHaveTextContent('Latest')
    fireEvent.click(sortTrigger)

    const listbox = screen.getByRole('listbox', { name: 'Sort' })
    expect(within(listbox).getByRole('option', { name: 'Latest' })).toBeInTheDocument()
    expect(within(listbox).getByRole('option', { name: 'Oldest' })).toBeInTheDocument()
    expect(within(listbox).getByRole('option', { name: 'Most liked' })).toBeInTheDocument()
    expect(within(listbox).getByRole('option', { name: 'Most discussed' })).toBeInTheDocument()

    fireEvent.click(within(listbox).getByRole('option', { name: 'Most discussed' }))
    expect(sortTrigger).toHaveTextContent('Most discussed')
    expect(screen.getAllByRole('article')[0]).toHaveTextContent('Most discussed memory.')
  })

  it('prefills a post-game reflection without filtering the public wall', async () => {
    render(<MemoryRouter initialEntries={['/reflections?song_id=song-1&compose=1']}><ReflectionWall /></MemoryRouter>)

    expect(await screen.findByText('An anonymous memory.')).toBeInTheDocument()
    expect(getReflections).toHaveBeenCalledWith(null, '')
    expect(screen.getByRole('combobox', { name: /Song/ })).toHaveTextContent('All songs')
  })

  it('lets a guest toggle the card heart and keeps an open modal synchronized', async () => {
    render(<MemoryRouter><ReflectionWall /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Like reflection by Anonymous' }))
    await waitFor(() => expect(likeReflection).toHaveBeenCalledWith('reflection-1', null))
    expect(screen.getByRole('button', { name: 'Unlike reflection by Anonymous' })).toHaveTextContent('5')

    fireEvent.click(screen.getByRole('button', { name: 'View discussion' }))
    expect(screen.getByRole('button', { name: 'Unlike reflection, 5 likes' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unlike reflection, 5 likes' }))
    await waitFor(() => expect(unlikeReflection).toHaveBeenCalledWith('reflection-1', null))
    expect(screen.getByRole('button', { name: 'Like reflection by Anonymous' })).toHaveTextContent('4')
    expect(screen.getByRole('button', { name: 'Like reflection, 4 likes' })).toBeInTheDocument()
  })
})
