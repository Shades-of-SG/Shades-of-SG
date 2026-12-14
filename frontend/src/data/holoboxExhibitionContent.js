/**
 * Swap-ready Open House Holobox 40% booth showcase content.
 *
 * Replace placeholder artwork URLs, prize details, and story copy here
 * without modifying layout components or CSS.
 */
export const HOLOBOX_EXHIBITION_CONTENT = {
  booth: {
    brand: 'Shades of SG',
    edition: '2026 Exhibition',
    eventLabel: 'Open House Showcase',
    footerPrompt: 'Tap the upper screen anytime to explore songs, learn, or play',
  },
  poster: {
    activeRunLabel: 'Challenge Live Above',
    challenge: {
      // Optional drop-in mini-poster artwork inside the challenge card (e.g. '/images/challenge-card.png')
      artworkCaption: 'Poster artwork placeholder',
      artworkUrl: null,
      description: 'Tap along to original Singapore songs and stand a chance to walk away with prizes.',
      heading: 'Rhythm Game Challenge',
    },
    ctaLabel: 'Play Rhythm Challenge',
    onHubCtaLabel: 'Pick a Song Above',
    // Optional drop-in full poster artwork override (e.g. '/images/open-house-poster.png')
    posterImageAlt: 'Shades of SG Open House Rhythm Game Challenge poster',
    posterImageUrl: null,
    prizes: [
      {
        iconKey: 'gift',
        id: 'grand-prize',
        imageUrl: null,
        label: 'Grand Prize',
        status: 'Coming Soon',
      },
      {
        iconKey: 'headphones',
        id: 'top-accuracy',
        imageUrl: null,
        label: 'Top Accuracy',
        status: 'Coming Soon',
      },
      {
        iconKey: 'trophy',
        id: 'booth-keepsake',
        imageUrl: null,
        label: 'Booth Keepsake',
        status: 'Coming Soon',
      },
    ],
    subtitle: 'Take on the Rhythm Game Challenge right here at our booth.',
    title: 'Play & Win Exciting Prizes',
  },
  story: {
    journeyHeading: 'Our Project Journey',
    journeySteps: [
      {
        step: '01',
        summary: 'Gathering stories, traditional instruments, and cultural perspectives across Singapore.',
        title: 'Listening & Heritage Research',
      },
      {
        step: '02',
        summary: 'Building an original song catalogue, heritage vault, reflection wall, and 4-lane rhythm game.',
        title: 'Crafting the Platform',
      },
      {
        step: '03',
        summary: 'Bringing Shades of SG into this booth for visitors to listen, play, and share memories.',
        title: 'Open House Holobox Showcase',
      },
    ],
    statementBody:
      'Singapore holds generations of music and neighbourhood memories that deserve to be heard and felt firsthand. Shades of SG brings local stories, traditional sounds, and interactive rhythm play together in one space.',
    statementHeading: 'Why We Built This',
    // Optional drop-in team photo or project collage (e.g. '/images/team-journey.jpg')
    storyVisualCaption: 'Team & journey visual placeholder',
    storyVisualUrl: null,
    teamMessageBody:
      'Every song carries a neighbourhood, a festival, or a memory worth passing on. Thank you for exploring our journey.',
    teamMessageHeading: 'Our Message',
    title: 'The Story of Shades of SG',
  },
}
