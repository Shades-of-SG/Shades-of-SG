import { useHoloboxPortrait } from '../hooks/useHoloboxPortrait'
import HoloboxExhibitionDeck from './HoloboxExhibitionDeck'

/**
 * Splits 9:16 Holobox portrait screens into a 60% interactive app viewport above
 * and a permanent 40% Open House exhibition deck below. Landscape viewports pass through untouched.
 */
export default function HoloboxExhibitionFrame({ children, content }) {
  const isHoloboxPortrait = useHoloboxPortrait()

  if (!isHoloboxPortrait) {
    return <>{children}</>
  }

  return (
    <div className="holobox-kiosk-shell" data-testid="holobox-kiosk-shell">
      <div className="holobox-app-viewport" data-testid="holobox-app-viewport">
        <div className="holobox-app-scroller" data-holobox-app-scroller="true">
          {children}
        </div>
      </div>
      <HoloboxExhibitionDeck content={content} />
    </div>
  )
}
