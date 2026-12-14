import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import HoloboxExhibitionFrame from './HoloboxExhibitionFrame'
import ScrollToTop from './ScrollToTop'
import { HOLOBOX_EXHIBITION_CONTENT } from '../data/holoboxExhibitionContent'
import { HOLOBOX_MEDIA_QUERY } from '../game/rhythmRenderer'

function stubHoloboxMatchMedia(matchesPortrait) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      matches: query === HOLOBOX_MEDIA_QUERY ? matchesPortrait : false,
      media: query,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  )
}

function renderWithRouter(initialEntry = '/', content = HOLOBOX_EXHIBITION_CONTENT) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <HoloboxExhibitionFrame content={content}>
        <ScrollToTop />
        <Routes>
          <Route element={<main><h1>Landing Content</h1></main>} path="/" />
          <Route element={<main><h1>Songs Content</h1></main>} path="/songs" />
          <Route element={<main><h1>Rhythm Hub Content</h1></main>} path="/rhythm-game" />
          <Route element={<main><h1>Rhythm Gameplay Content</h1></main>} path="/game/:songId" />
        </Routes>
      </HoloboxExhibitionFrame>
    </MemoryRouter>,
  )
}

describe('HoloboxExhibitionFrame', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('passes through children untouched on landscape/desktop viewports', () => {
    stubHoloboxMatchMedia(false)
    renderWithRouter('/')

    expect(screen.getByRole('heading', { level: 1, name: 'Landing Content' })).toBeInTheDocument()
    expect(screen.queryByTestId('holobox-kiosk-shell')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holobox-booth-deck')).not.toBeInTheDocument()
  })

  it('mounts the 60/40 Holobox split with splitter, left attract poster, and right project story in 9:16 portrait mode', () => {
    stubHoloboxMatchMedia(true)
    renderWithRouter('/')

    expect(screen.getByTestId('holobox-kiosk-shell')).toBeInTheDocument()
    expect(screen.getByTestId('holobox-app-viewport')).toBeInTheDocument()
    expect(document.querySelector('[data-holobox-app-scroller="true"]')).toBeInTheDocument()

    const deck = screen.getByRole('complementary', { name: 'Open House exhibition showcase' })
    expect(deck).toBeInTheDocument()
    expect(screen.getByText('Interactive Experience Above')).toBeInTheDocument()

    // Left panel: prizes + Rhythm Game Challenge + CTA
    expect(screen.getByRole('heading', { level: 2, name: 'Play & Win Exciting Prizes' })).toBeInTheDocument()
    expect(screen.getByText('Grand Prize')).toBeInTheDocument()
    expect(screen.getByText('Top Accuracy')).toBeInTheDocument()
    expect(screen.getByText('Booth Keepsake')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Rhythm Game Challenge' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Play Rhythm Challenge' })).toHaveAttribute('href', '/rhythm-game')

    // Right panel: problem statement + 3 chronological milestones + team message
    expect(screen.getByRole('heading', { level: 2, name: 'The Story of Shades of SG' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Why We Built This' })).toBeInTheDocument()
    expect(screen.getByText('01')).toBeInTheDocument()
    expect(screen.getByText('02')).toBeInTheDocument()
    expect(screen.getByText('03')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Our Message' })).toBeInTheDocument()
  })

  it('navigates from the poster CTA to Rhythm Hub and updates CTA to scroll the upper scroller to top', () => {
    stubHoloboxMatchMedia(true)
    renderWithRouter('/')

    fireEvent.click(screen.getByRole('link', { name: 'Play Rhythm Challenge' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Rhythm Hub Content' })).toBeInTheDocument()

    const scroller = document.querySelector('[data-holobox-app-scroller="true"]')
    const scrollSpy = vi.fn()
    scroller.scrollTo = scrollSpy

    const hubCta = screen.getByRole('button', { name: 'Pick a Song Above' })
    fireEvent.click(hubCta)
    expect(scrollSpy).toHaveBeenCalledWith(expect.objectContaining({ left: 0, top: 0 }))
  })

  it('switches to a calm live status indicator during active rhythm gameplay routes', () => {
    stubHoloboxMatchMedia(true)
    renderWithRouter('/game/song-1')

    expect(screen.getByText('Rhythm Challenge Live Above')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Challenge Live Above')
    expect(screen.queryByRole('link', { name: 'Play Rhythm Challenge' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pick a Song Above' })).not.toBeInTheDocument()
  })

  it('resets the inner Holobox app scroller on route navigation via ScrollToTop', () => {
    stubHoloboxMatchMedia(true)
    renderWithRouter('/')

    const scroller = document.querySelector('[data-holobox-app-scroller="true"]')
    const scrollSpy = vi.fn()
    scroller.scrollTo = scrollSpy

    fireEvent.click(screen.getByRole('link', { name: 'Play Rhythm Challenge' }))
    expect(scrollSpy).toHaveBeenCalledWith({ left: 0, top: 0 })
  })

  it('supports dropping in a custom full poster artwork override', () => {
    stubHoloboxMatchMedia(true)
    const customContent = {
      ...HOLOBOX_EXHIBITION_CONTENT,
      poster: {
        ...HOLOBOX_EXHIBITION_CONTENT.poster,
        posterImageAlt: 'Custom Open House Booth Poster',
        posterImageUrl: '/images/custom-poster.png',
      },
    }

    renderWithRouter('/', customContent)

    const posterImg = screen.getByAltText('Custom Open House Booth Poster')
    expect(posterImg).toHaveAttribute('src', '/images/custom-poster.png')
    expect(screen.queryByRole('list', { name: 'Booth prize tiers' })).not.toBeInTheDocument()
  })

  it('preserves accessibility landmark and heading invariants inside the lower booth deck', () => {
    stubHoloboxMatchMedia(true)
    renderWithRouter('/')

    const deck = screen.getByTestId('holobox-booth-deck')
    expect(deck.tagName).toBe('ASIDE')
    expect(deck.querySelector('main')).toBeNull()
    expect(deck.querySelector('h1')).toBeNull()
    expect(deck.querySelector('article')).toBeNull()
  })
})
