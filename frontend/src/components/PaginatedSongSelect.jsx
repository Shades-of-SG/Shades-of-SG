import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { getReflectionSongs } from '../services/reflectionService'

export default function PaginatedSongSelect({
  allLabel = '',
  id,
  initialSongs = [],
  label = 'Song',
  onChange,
  required = false,
  showLoadMore = true,
  showSearch = true,
  value = '',
}) {
  const [songs, setSongs] = useState(initialSongs)
  const [pagination, setPagination] = useState(initialSongs.pagination || { page: 1, hasNextPage: false })
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const generatedId = useId()
  const controlId = id || generatedId
  const requestId = useRef(0)
  const pickerRef = useRef(null)
  const triggerRef = useRef(null)
  const optionsRef = useRef(null)

  useEffect(() => {
    if (search) return
    const timer = window.setTimeout(() => {
      setSongs(initialSongs)
      setPagination(initialSongs.pagination || { page: 1, hasNextPage: false })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [initialSongs, search])

  useEffect(() => {
    if (!search.trim()) return undefined
    const currentRequest = ++requestId.current
    const timer = window.setTimeout(() => {
      setLoading(true); setError('')
      getReflectionSongs({ page: 1, search })
        .then((items) => {
          if (currentRequest !== requestId.current) return
          setSongs(items); setPagination(items.pagination)
        })
        .catch((nextError) => { if (currentRequest === requestId.current) setError(nextError.message) })
        .finally(() => { if (currentRequest === requestId.current) setLoading(false) })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    if (!open) return undefined

    function handlePointerDown(event) {
      if (pickerRef.current && !pickerRef.current.contains(event.target)) {
        setOpen(false)
      }
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  async function loadMore() {
    if (loading || !pagination.hasNextPage) return
    setLoading(true); setError('')
    try {
      const items = await getReflectionSongs({ page: pagination.page + 1, search })
      const known = new Set(songs.map((song) => song.id))
      setSongs((current) => [...current, ...items.filter((song) => !known.has(song.id))])
      setPagination(items.pagination)
    } catch (nextError) { setError(nextError.message) }
    finally { setLoading(false) }
  }

  const optionSongs = showSearch ? songs : initialSongs
  const selectedMissing = Boolean(value && !optionSongs.some((song) => song.id === value))
  const selectedSong = songs.find((song) => song.id === value) || initialSongs.find((song) => song.id === value)
  const visibleSongs = showSearch
    ? songs.filter((song) => !search.trim() || song.title.toLowerCase().includes(search.trim().toLowerCase()))
    : optionSongs
  const displayLabel = selectedSong?.title || (selectedMissing ? 'Selected song' : (allLabel || 'Select a song'))

  function focusOption(targetIndex) {
    const optionButtons = [...(optionsRef.current?.querySelectorAll('[role="option"]') || [])]
    if (!optionButtons.length) return
    const clampedIndex = (targetIndex + optionButtons.length) % optionButtons.length
    optionButtons[clampedIndex]?.focus()
  }

  function selectOption(nextValue) {
    setOpen(false)
    setSearch('')
    triggerRef.current?.focus()
    onChange(nextValue)
  }

  function handleTriggerKeyDown(event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    if (!open) {
      setOpen(true)
      setSearch('')
    }
    window.requestAnimationFrame(() => {
      const optionButtons = [...(optionsRef.current?.querySelectorAll('[role="option"]') || [])]
      if (!optionButtons.length) return
      const selectedIndex = optionButtons.findIndex((button) => button.getAttribute('aria-selected') === 'true')
      if (selectedIndex >= 0) {
        optionButtons[selectedIndex]?.focus()
      } else {
        focusOption(event.key === 'ArrowUp' ? optionButtons.length - 1 : 0)
      }
    })
  }

  function handleOptionKeyDown(event) {
    const optionButtons = [...(optionsRef.current?.querySelectorAll('[role="option"]') || [])]
    const currentIndex = optionButtons.indexOf(event.currentTarget)
    if (currentIndex === -1) return

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusOption(currentIndex + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusOption(currentIndex - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusOption(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusOption(optionButtons.length - 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
  }

  const showEmptyState = visibleSongs.length === 0 && (!allLabel || Boolean(search.trim()))

  return (
    <div
      className={`paginated-song-select paginated-song-picker${open ? ' is-open' : ''}`}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      ref={pickerRef}
    >
      <span className="paginated-song-picker__label" id={`${controlId}-label`}>{label}</span>
      <button
        aria-controls={`${controlId}-options`}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-labelledby={`${controlId}-label ${controlId}`}
        aria-required={required || undefined}
        className="paginated-song-picker__trigger"
        id={controlId}
        onClick={() => {
          setOpen((current) => !current)
          if (!open) setSearch('')
        }}
        onKeyDown={handleTriggerKeyDown}
        ref={triggerRef}
        role="combobox"
        type="button"
      >
        <span>{displayLabel}</span>
        <ChevronDown aria-hidden="true" size={18} />
      </button>
      {open ? (
        <div className="paginated-song-picker__menu">
          {showSearch ? (
            <div className="paginated-song-picker__search">
              <Search aria-hidden="true" size={17} />
              <input
                aria-label={`Search ${label.toLowerCase()}`}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                autoFocus
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setOpen(false)
                    triggerRef.current?.focus()
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    focusOption(0)
                  }
                }}
                placeholder="Search songs"
                spellCheck={false}
                type="search"
                value={search}
              />
            </div>
          ) : null}
          <div
            aria-labelledby={`${controlId}-label`}
            className="paginated-song-picker__options"
            id={`${controlId}-options`}
            ref={optionsRef}
            role="listbox"
          >
            {allLabel && !search.trim() ? (
              <button
                aria-selected={value === ''}
                className={value === '' ? 'is-selected' : ''}
                onClick={() => selectOption('')}
                onKeyDown={handleOptionKeyDown}
                onMouseDown={(event) => event.preventDefault()}
                role="option"
                type="button"
              >
                <span>{allLabel}</span>
                {value === '' ? <Check aria-hidden="true" size={16} /> : null}
              </button>
            ) : null}
            {selectedMissing && !search.trim() ? (
              <button
                aria-selected
                className="is-selected"
                key={`missing:${value}`}
                onClick={() => selectOption(value)}
                onKeyDown={handleOptionKeyDown}
                onMouseDown={(event) => event.preventDefault()}
                role="option"
                type="button"
              >
                <span>Selected song</span>
                <Check aria-hidden="true" size={16} />
              </button>
            ) : null}
            {visibleSongs.map((song) => {
              const isSelected = song.id === value
              return (
                <button
                  aria-selected={isSelected}
                  className={isSelected ? 'is-selected' : ''}
                  key={song.id}
                  onClick={() => selectOption(song.id)}
                  onKeyDown={handleOptionKeyDown}
                  onMouseDown={(event) => event.preventDefault()}
                  role="option"
                  type="button"
                >
                  <span>{song.title}</span>
                  {isSelected ? <Check aria-hidden="true" size={16} /> : null}
                </button>
              )
            })}
            {showEmptyState ? <p>{loading ? 'Searching songs…' : 'No songs found'}</p> : null}
            {showLoadMore && pagination.hasNextPage ? (
              <button
                className="paginated-song-picker__more"
                disabled={loading}
                onClick={loadMore}
                onMouseDown={(event) => event.preventDefault()}
                type="button"
              >
                {loading ? 'Loading songs…' : 'Load more songs'}
              </button>
            ) : null}
          </div>
          {error ? (
            <span className="paginated-song-picker__error" role="alert">
              {error}{' '}
              <button onClick={() => setSearch((current) => `${current} `)} type="button">Retry</button>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
