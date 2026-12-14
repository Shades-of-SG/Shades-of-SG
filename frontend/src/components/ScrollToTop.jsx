import { useLayoutEffect } from 'react'
import { useLocation } from 'react-router-dom'

export default function ScrollToTop() {
  const location = useLocation()

  useLayoutEffect(() => {
    window.scrollTo({ left: 0, top: 0 })
    const scroller = document.querySelector('[data-holobox-app-scroller]')
    if (scroller && typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ left: 0, top: 0 })
    } else if (scroller) {
      scroller.scrollTop = 0
    }
  }, [location.key])

  return null
}
