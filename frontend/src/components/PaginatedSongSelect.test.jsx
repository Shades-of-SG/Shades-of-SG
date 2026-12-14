import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PaginatedSongSelect from './PaginatedSongSelect'

vi.mock('../services/reflectionService', () => ({ getReflectionSongs: vi.fn() }))

const songs = [
  { id: 'song-1', title: 'Closer' },
  { id: 'song-2', title: 'Home' },
]

describe('PaginatedSongSelect', () => {
  afterEach(cleanup)

  it('opens a searchable song menu and selects a matching result', () => {
    const onChange = vi.fn()
    render(<PaginatedSongSelect id="reflection-song" initialSongs={songs} label="Song" onChange={onChange} value="song-1" />)

    fireEvent.click(screen.getByRole('combobox', { name: /Song/ }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search song' }), { target: { value: 'Home' } })

    expect(screen.queryByRole('option', { name: 'Closer' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: 'Home' }))
    expect(onChange).toHaveBeenCalledWith('song-2')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('renders a custom picker without native selects when showSearch is false', () => {
    const onChange = vi.fn()
    const { container } = render(
      <PaginatedSongSelect
        allLabel="All songs"
        id="reflection-filter-song"
        initialSongs={songs}
        label="Song"
        onChange={onChange}
        showLoadMore={false}
        showSearch={false}
        value=""
      />,
    )

    expect(container.querySelector('select')).toBeNull()
    const trigger = screen.getByRole('combobox', { name: /Song/ })
    expect(trigger).toHaveTextContent('All songs')

    fireEvent.click(trigger)
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'All songs' })).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByRole('option', { name: 'Home' }))
    expect(onChange).toHaveBeenCalledWith('song-2')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('closes on Escape and restores focus to the trigger', () => {
    render(
      <PaginatedSongSelect
        allLabel="All songs"
        id="reflection-filter-song"
        initialSongs={songs}
        label="Song"
        onChange={vi.fn()}
        showLoadMore={false}
        showSearch={false}
        value="song-1"
      />,
    )

    const trigger = screen.getByRole('combobox', { name: /Song/ })
    fireEvent.click(trigger)
    expect(screen.getByRole('listbox')).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })
})
