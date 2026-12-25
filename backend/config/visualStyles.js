const VISUAL_STYLES = Object.freeze([
  Object.freeze({
    key: 'auto',
    label: 'Auto (AI Picks)',
    theme: 'Auto',
    promptGuidance: '',
  }),
  Object.freeze({
    key: 'anime',
    label: 'Anime',
    theme: 'Anime',
    promptGuidance:
      'High-craft Japanese theatrical anime film still: expressive crisp linework, luminous skies and volumetric light rays, richly painted backgrounds, bold color contrast, and clean focal silhouettes that read clearly behind rhythm-game lanes. Zero embedded text, captions, UI, or watermarks.',
  }),
  Object.freeze({
    key: 'neon-sci-fi',
    label: 'Neon Sci-Fi',
    theme: 'Neon Sci-Fi',
    promptGuidance:
      'Sleek futuristic neon sci-fi cityscape or holographic lightscape: electric cyan, magenta, and violet reflections, volumetric atmospheric haze, crisp architectural geometry, and clean high-contrast silhouettes that read clearly behind rhythm-game lanes. Zero embedded text, signage clutter, captions, or watermarks.',
  }),
  Object.freeze({
    key: 'magical-fantasy',
    label: 'Magical Fantasy',
    theme: 'Magical Fantasy',
    promptGuidance:
      'Luminous ethereal fantasy illustration: glowing lanterns, starlight, enchanted botanicals, jewel-toned shadows with warm golden rim lighting, sweeping atmospheric depth, and painterly detail with clean focal composition. Zero embedded text, captions, or watermarks.',
  }),
  Object.freeze({
    key: 'synthwave-glow',
    label: 'Synthwave Glow',
    theme: 'Synthwave Glow',
    promptGuidance:
      'Retro-futuristic synthwave and luminous atmospheric lightscapes: glowing prisms, aurora horizons, deep indigo shadows slashed with magenta, amber, and teal light streaks, high-energy dynamic framing ideal behind rhythm-game lanes. Zero embedded text, captions, or watermarks.',
  }),
  Object.freeze({
    key: 'watercolor-storybook',
    label: 'Watercolor Storybook',
    theme: 'Watercolor Storybook',
    promptGuidance:
      'Hand-painted gouache and watercolor storybook illustration: subtle textured paper grain, warm expressive brushwork, poetic directional light, soft layered washes with an uncluttered focal subject. Zero embedded text, captions, or watermarks.',
  }),
  Object.freeze({
    key: 'cinematic-film',
    label: 'Cinematic Film',
    theme: 'Cinematic Film',
    promptGuidance:
      'Anamorphic 35mm cinema still: deliberate filmic color grading, dramatic natural or practical lighting, shallow depth of field, rich texture, and grounded emotional storytelling. Zero embedded text, subtitles, or watermarks.',
  }),
  Object.freeze({
    key: 'singapore-heritage',
    label: 'Singapore Heritage',
    theme: 'Singapore Heritage',
    promptGuidance:
      'Evocative Singapore heritage and community cinema: authentic local architecture and atmosphere (shophouses, kopitiams, HDB corridors, waterfronts, kampong warmth as fits the song), rich golden-hour or blue-hour lighting, painterly filmic depth. Zero embedded text, subtitles, or watermarks.',
  }),
])

const SCENE_PACING_MODES = Object.freeze([
  Object.freeze({
    key: 'standard',
    label: 'Standard (6–10s)',
    targetDurationCopy: '6–10s per scene (2–4 caption blocks)',
    groupingRules:
      '- FLEXIBLE PACING: Target roughly 6-10 seconds per scene (usually 2-4 caption blocks). Isolate a punchy recurring hook or title refrain as its own ~2-4s scene when natural, and allow up to ~12-14s rather than cutting a phrase in half.',
    isolateEachBlock: false,
  }),
  Object.freeze({
    key: 'dynamic',
    label: 'Dynamic (3–6s)',
    targetDurationCopy: '3–6s per scene (1–2 caption blocks)',
    groupingRules:
      '- FLEXIBLE PACING: Target roughly 3-6 seconds per scene (usually 1-2 caption blocks for crisp, energetic music-video cuts). Isolate recurring hooks and emotional beats as their own scene, and only exceed ~7-8s if needed to keep a single sentence intact.',
    isolateEachBlock: false,
  }),
  Object.freeze({
    key: 'line_by_line',
    label: 'Line-by-Line (1 line / frame)',
    targetDurationCopy: '1 complete lyric line per scene frame',
    groupingRules:
      '- LINE-BY-LINE PACING: Aim for 1 caption block per scene so each complete lyric line gets its own frame (maximum visual rhythm and chorus cache hits). Only merge two consecutive blocks when one is clearly a dangling 1-2 word fragment that cannot stand visually on its own. Keep repeated chorus or refrain lines strictly isolated 1-to-1.',
    isolateEachBlock: true,
  }),
])

const AUTO_STYLE = VISUAL_STYLES[0]
const SINGAPORE_STYLE = VISUAL_STYLES.find((s) => s.key === 'singapore-heritage')
const DEFAULT_PACING_KEY = 'dynamic'

function resolveVisualStyle(input) {
  if (!input || typeof input !== 'string') return AUTO_STYLE
  const trimmed = input.trim()
  if (!trimmed) return AUTO_STYLE

  const lower = trimmed.toLowerCase()
  if (lower === 'auto' || lower === 'standard' || lower === 'default') {
    return AUTO_STYLE
  }
  if (lower === 'singaporean heritage' || lower === 'singapore heritage') {
    return SINGAPORE_STYLE
  }

  const matched = VISUAL_STYLES.find(
    (style) =>
      style.key === lower ||
      style.label.toLowerCase() === lower ||
      style.theme.toLowerCase() === lower
  )
  if (matched) return matched

  return {
    key: 'custom',
    label: trimmed,
    theme: trimmed,
    promptGuidance: `Tailor the visual medium, lighting, color palette, and setting authentically to the theme "${trimmed}" with cohesive cinematic framing and zero embedded text.`,
  }
}

function isHeritageTheme(input) {
  if (!input || typeof input !== 'string') return false
  return /singapore|heritage|national\s+day|kampong|peranakan|folk|traditional/i.test(input)
}

function normalizeScenePacing(input) {
  if (!input || typeof input !== 'string') return DEFAULT_PACING_KEY
  const normalized = input.trim().toLowerCase().replace(/-/g, '_')
  if (normalized === 'line_by_line' || normalized === 'linebyline') return 'line_by_line'
  if (normalized === 'standard') return 'standard'
  return 'dynamic'
}

function getPacingConfig(input) {
  const key = normalizeScenePacing(input)
  return SCENE_PACING_MODES.find((mode) => mode.key === key) || SCENE_PACING_MODES[1]
}

const VIDEO_ASPECT_RATIOS = Object.freeze({
  '1:1': Object.freeze({
    key: '1:1',
    label: 'Holobox Stage (1:1)',
    imageSize: '1024x1024',
    imageWidth: 1024,
    imageHeight: 1024,
    videoWidth: 720,
    videoHeight: 720,
    framingGuidance:
      'Square 1:1 composition tailored for the top-60% Holobox stage (1080x1152 / 15:16): keep the hero subject and key focal lighting centered cleanly with balanced headroom and breathing room around all four edges.',
  }),
  '16:9': Object.freeze({
    key: '16:9',
    label: 'Widescreen (16:9)',
    imageSize: '1792x1024',
    imageWidth: 1792,
    imageHeight: 1024,
    videoWidth: 960,
    videoHeight: 540,
    framingGuidance:
      'Widescreen 16:9 cinematic composition: use sweeping horizontal depth with clear central focal balance.',
  }),
  '9:16': Object.freeze({
    key: '9:16',
    label: 'Vertical (9:16)',
    imageSize: '1024x1792',
    imageWidth: 1024,
    imageHeight: 1792,
    videoWidth: 540,
    videoHeight: 960,
    framingGuidance:
      'Full vertical 9:16 portrait composition: stack strong vertical depth and keep focal subjects centered in the middle third.',
  }),
})

const DEFAULT_ASPECT_RATIO_KEY = '16:9'

function normalizeVideoAspectRatio(input, fallback = DEFAULT_ASPECT_RATIO_KEY) {
  if (input === null || input === undefined) return fallback
  const trimmed = String(input).trim().toLowerCase()
  if (!trimmed) return fallback
  if (trimmed === '1:1' || trimmed === '1x1' || trimmed === 'square' || trimmed === 'holobox') return '1:1'
  if (trimmed === '16:9' || trimmed === '16x9' || trimmed === 'widescreen' || trimmed === 'landscape') return '16:9'
  if (trimmed === '9:16' || trimmed === '9x16' || trimmed === 'vertical' || trimmed === 'portrait') return '9:16'
  return fallback
}

function getAspectRatioConfig(input) {
  const key = normalizeVideoAspectRatio(input, DEFAULT_ASPECT_RATIO_KEY)
  return VIDEO_ASPECT_RATIOS[key] || VIDEO_ASPECT_RATIOS[DEFAULT_ASPECT_RATIO_KEY]
}

module.exports = {
  VISUAL_STYLES,
  SCENE_PACING_MODES,
  VIDEO_ASPECT_RATIOS,
  DEFAULT_PACING_KEY,
  DEFAULT_ASPECT_RATIO_KEY,
  resolveVisualStyle,
  isHeritageTheme,
  normalizeScenePacing,
  getPacingConfig,
  normalizeVideoAspectRatio,
  getAspectRatioConfig,
}
