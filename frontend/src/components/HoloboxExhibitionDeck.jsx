import { ChevronUp, Gamepad2, Gift, Headphones, Music2, Trophy, Users } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { HOLOBOX_EXHIBITION_CONTENT } from '../data/holoboxExhibitionContent'

const PRIZE_ICONS = {
  gift: Gift,
  headphones: Headphones,
  trophy: Trophy,
}

function scrollAppToTop() {
  const scroller = document.querySelector('[data-holobox-app-scroller]')
  if (!scroller) return

  const reduceMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)')?.matches

  if (typeof scroller.scrollTo === 'function') {
    scroller.scrollTo({ behavior: reduceMotion ? 'auto' : 'smooth', left: 0, top: 0 })
  } else {
    scroller.scrollTop = 0
  }
}

function RhythmHighwayPlaceholderSvg() {
  return (
    <svg
      aria-hidden="true"
      className="holobox-challenge-card__svg"
      fill="none"
      viewBox="0 0 120 140"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect fill="#0a0a1a" height="136" rx="10" stroke="rgba(196, 181, 253, 0.28)" strokeWidth="2" width="116" x="2" y="2" />
      <line stroke="rgba(226, 232, 240, 0.12)" strokeWidth="1" x1="31" x2="31" y1="12" y2="128" />
      <line stroke="rgba(226, 232, 240, 0.12)" strokeWidth="1" x1="60" x2="60" y1="12" y2="128" />
      <line stroke="rgba(226, 232, 240, 0.12)" strokeWidth="1" x1="89" x2="89" y1="12" y2="128" />
      <line stroke="rgba(196, 181, 253, 0.52)" strokeWidth="2" x1="10" x2="110" y1="30" y2="30" />
      <rect fill="#ff4d8d" height="9" rx="4" width="19" x="9" y="54" />
      <rect fill="#f59e0b" height="9" rx="4" width="19" x="36" y="76" />
      <rect fill="#a855f7" height="32" rx="4" width="19" x="65" y="42" />
      <rect fill="#38bdf8" height="9" rx="4" width="19" x="92" y="96" />
      <rect fill="rgba(124, 58, 237, 0.28)" height="12" rx="4" stroke="#8b5cf6" strokeWidth="1.5" width="19" x="9" y="24" />
      <rect fill="rgba(245, 158, 11, 0.2)" height="12" rx="4" stroke="#f59e0b" strokeWidth="1.5" width="19" x="36" y="24" />
      <rect fill="rgba(168, 85, 247, 0.24)" height="12" rx="4" stroke="#a855f7" strokeWidth="1.5" width="19" x="65" y="24" />
      <rect fill="rgba(56, 189, 248, 0.2)" height="12" rx="4" stroke="#38bdf8" strokeWidth="1.5" width="19" x="92" y="24" />
    </svg>
  )
}

/**
 * Permanent lower 40% Open House booth showcase paired beneath the interactive 60% app.
 */
export default function HoloboxExhibitionDeck({ content = HOLOBOX_EXHIBITION_CONTENT }) {
  const { pathname } = useLocation()
  const isGameplayRoute = pathname.startsWith('/game/') && !pathname.endsWith('/results')
  const isRhythmHubRoute = pathname === '/rhythm-game'

  const { booth, poster, story } = content

  return (
    <aside
      aria-label="Open House exhibition showcase"
      className="holobox-booth-deck"
      data-testid="holobox-booth-deck"
    >
      <div className="holobox-splitter" role="presentation">
        <span className="holobox-splitter__cue">
          <ChevronUp aria-hidden="true" size={16} />
          <span>{isGameplayRoute ? 'Rhythm Challenge Live Above' : 'Interactive Experience Above'}</span>
        </span>
        <span className="holobox-splitter__identity">
          <span>{booth.brand}</span>
          <span aria-hidden="true" className="holobox-divider-tick" />
          <span>{booth.eventLabel}</span>
        </span>
        <span className="holobox-splitter__badge">{booth.edition}</span>
      </div>

      <div className="holobox-booth-stage">
        <section
          aria-labelledby="holobox-poster-heading"
          className="holobox-booth-card holobox-booth-card--poster"
        >
          <div className="holobox-booth-card__mat">
            {poster.posterImageUrl ? (
              <figure className="holobox-poster-artwork-full">
                <h2 className="visually-hidden" id="holobox-poster-heading">
                  {poster.title}
                </h2>
                <img alt={poster.posterImageAlt} src={poster.posterImageUrl} />
              </figure>
            ) : (
              <>
                <header className="holobox-booth-card__header">
                  <h2 id="holobox-poster-heading">{poster.title}</h2>
                  <p>{poster.subtitle}</p>
                </header>

                <ul aria-label="Booth prize tiers" className="holobox-prize-grid">
                  {poster.prizes.map((prize) => {
                    const Icon = PRIZE_ICONS[prize.iconKey] || Gift
                    return (
                      <li className="holobox-prize-tile" key={prize.id}>
                        <div className="holobox-prize-tile__frame">
                          {prize.imageUrl ? (
                            <img alt={prize.label} src={prize.imageUrl} />
                          ) : (
                            <Icon aria-hidden="true" size={24} />
                          )}
                        </div>
                        <span className="holobox-prize-tile__label">{prize.label}</span>
                        <span className="holobox-prize-tile__status">{prize.status}</span>
                      </li>
                    )
                  })}
                </ul>

                <div className="holobox-challenge-card">
                  <div className="holobox-challenge-card__art">
                    {poster.challenge.artworkUrl ? (
                      <img alt={poster.challenge.heading} src={poster.challenge.artworkUrl} />
                    ) : (
                      <>
                        <RhythmHighwayPlaceholderSvg />
                        <span className="holobox-slot-caption">{poster.challenge.artworkCaption}</span>
                      </>
                    )}
                  </div>
                  <div className="holobox-challenge-card__body">
                    <h3>{poster.challenge.heading}</h3>
                    <p>{poster.challenge.description}</p>
                  </div>
                </div>
              </>
            )}

            <div className="holobox-poster-actions">
              {isGameplayRoute ? (
                <div className="holobox-poster-cta holobox-poster-cta--live" role="status">
                  <Music2 aria-hidden="true" size={20} />
                  <span>{poster.activeRunLabel}</span>
                </div>
              ) : isRhythmHubRoute ? (
                <button className="holobox-poster-cta" onClick={scrollAppToTop} type="button">
                  <Gamepad2 aria-hidden="true" size={20} />
                  <span>{poster.onHubCtaLabel}</span>
                </button>
              ) : (
                <Link className="holobox-poster-cta" to="/rhythm-game">
                  <Gamepad2 aria-hidden="true" size={20} />
                  <span>{poster.ctaLabel}</span>
                </Link>
              )}
            </div>
          </div>
        </section>

        <section
          aria-labelledby="holobox-story-heading"
          className="holobox-booth-card holobox-booth-card--story"
        >
          <div className="holobox-booth-card__mat">
            <header className="holobox-booth-card__header">
              <h2 id="holobox-story-heading">{story.title}</h2>
            </header>

            <div className="holobox-story-statement">
              <h3>{story.statementHeading}</h3>
              <p>{story.statementBody}</p>
            </div>

            <div className="holobox-story-journey">
              <h3>{story.journeyHeading}</h3>
              <ol className="holobox-journey-list">
                {story.journeySteps.map((milestone) => (
                  <li className="holobox-journey-step" key={milestone.step}>
                    <span className="holobox-journey-step__num">{milestone.step}</span>
                    <div className="holobox-journey-step__copy">
                      <strong>{milestone.title}</strong>
                      <p>{milestone.summary}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>

            <div className="holobox-story-message">
              <div className="holobox-story-message__visual">
                {story.storyVisualUrl ? (
                  <img alt={story.teamMessageHeading} src={story.storyVisualUrl} />
                ) : (
                  <>
                    <Users aria-hidden="true" size={22} />
                    <span className="holobox-slot-caption">{story.storyVisualCaption}</span>
                  </>
                )}
              </div>
              <div className="holobox-story-message__body">
                <h3>{story.teamMessageHeading}</h3>
                <p>{story.teamMessageBody}</p>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div className="holobox-booth-footer">
        <span className="holobox-booth-footer__brand">
          <span>{booth.brand}</span>
          <span aria-hidden="true" className="holobox-divider-tick" />
          <span>Open House Booth</span>
        </span>
        <span className="holobox-booth-footer__prompt">{booth.footerPrompt}</span>
      </div>
    </aside>
  )
}
