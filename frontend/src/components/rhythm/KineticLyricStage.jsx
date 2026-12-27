import { AnimatePresence, LayoutGroup, motion } from 'motion/react'

function splitIntoChunks(wordText) {
  const chars = Array.from(String(wordText || ''))
  if (chars.length < 6) return [String(wordText || '')]
  const splitAt = Math.ceil(chars.length * 0.52)
  return [chars.slice(0, splitAt).join(''), chars.slice(splitAt).join('')]
}

function resolveEffectiveMode(rawMode, fxMode) {
  if (fxMode === 'subtle' && rawMode === 'glitch_cut') return 'phrase_build'
  return rawMode || 'phrase_build'
}

export default function KineticLyricStage({
  activeState,
  anchorMode = null,
  fxMode = 'full',
  isHoloboxPortrait = false,
  isInverted = false,
  palette,
}) {
  const resolvedAnchor = anchorMode || (isHoloboxPortrait ? 'holobox' : 'desktop')
  const cue = activeState?.cue || null
  const cueIndex = activeState?.cueIndex ?? -1
  const wordIndex = activeState?.wordIndex ?? -1
  const visibleWords = activeState?.visibleWords || []
  const activeWord = activeState?.activeWord || null

  const rootStyle = {
    '--rk-primary': palette?.primary || '#f8fafc',
    '--rk-accent': palette?.accent || '#ff2d55',
    '--rk-secondary': palette?.secondary || '#38bdf8',
  }

  const mode = cue ? resolveEffectiveMode(cue.mode, fxMode) : null
  const fontClass = cue?.font === 'impact'
    ? 'rk-font-impact'
    : cue?.font === 'editorial'
      ? 'rk-font-editorial'
      : 'rk-font-condensed'

  const wordColor = activeWord?.color || (activeWord?.emphasis === 'climax' ? palette?.accent : undefined)
  const wordStyle = wordColor ? { '--word-color': wordColor } : undefined

  return (
    <div
      aria-hidden="true"
      className="rhythm-kinetic-lyrics"
      data-anchor={resolvedAnchor}
      data-fx-mode={fxMode}
      data-inverted={isInverted ? 'true' : 'false'}
      data-mode={mode || 'idle'}
      style={rootStyle}
    >
      <AnimatePresence>
        {cue && mode === 'phrase_build' ? (
          <motion.div
            animate={{ opacity: 1 }}
            className={`rk-phrase-build rk-stage-item ${fontClass}`}
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            initial={{ opacity: 0.9 }}
            key={`phrase-${cueIndex}`}
          >
            <LayoutGroup id={`cue-${cueIndex}`}>
              {visibleWords.map((word, idx) => {
                const isEmphasis = word.emphasis === 'accent' || word.emphasis === 'climax'
                const wColor = word.color || (isEmphasis ? palette?.accent : undefined)
                return (
                  <motion.span
                    animate={{
                      opacity: 1,
                      scale: word.emphasis === 'climax' ? 1.12 : 1,
                      y: 0,
                    }}
                    className={`rk-phrase-word ${word.emphasis === 'climax' ? 'is-climax' : word.emphasis === 'accent' ? 'is-accent' : ''}`}
                    initial={fxMode === 'subtle' ? { opacity: 0 } : { opacity: 0, scale: 0.8, y: 10 }}
                    key={`${cueIndex}-${idx}-${word.text}`}
                    layout={fxMode === 'full'}
                    style={wColor ? { '--word-color': wColor } : undefined}
                    transition={
                      fxMode === 'subtle'
                        ? { duration: 0.18 }
                        : { damping: 34, mass: 0.65, stiffness: 520, type: 'spring' }
                    }
                  >
                    {word.text}
                  </motion.span>
                )
              })}
            </LayoutGroup>
          </motion.div>
        ) : null}

        {cue && mode === 'hero_word' && activeWord ? (
          <motion.span
            animate={{ opacity: 1, scale: 1 }}
            className={`rk-hero-word rk-stage-item ${fontClass} ${activeWord.emphasis === 'climax' ? 'is-climax' : ''}`}
            exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.08 } }}
            initial={fxMode === 'subtle' ? { opacity: 0 } : { opacity: 0.2, scale: 1.24 }}
            key={`hero-${cueIndex}-${wordIndex}`}
            style={wordStyle}
            transition={{ damping: 24, mass: 0.6, stiffness: 460, type: 'spring' }}
          >
            {activeWord.text}
          </motion.span>
        ) : null}

        {cue && mode === 'hero_3d' && activeWord ? (
          <div className="rk-hero-3d-wrap rk-stage-item" key={`hero3d-${cueIndex}-${wordIndex}`}>
            <motion.div
              animate={
                fxMode === 'subtle'
                  ? { opacity: 0.8, scale: 1 }
                  : { opacity: 0.88, rotateX: 0, rotateY: 0, scale: 1 }
              }
              className="rk-hero-3d rk-font-impact"
              exit={{ opacity: 0, scale: 0.92, transition: { duration: 0.08 } }}
              initial={
                fxMode === 'subtle'
                  ? { opacity: 0, scale: 1 }
                  : { opacity: 0.15, rotateX: 12, rotateY: -5, scale: 1.22 }
              }
              style={{ '--word-color': wordColor || palette?.accent || '#ff2d55' }}
              transition={{ damping: 22, mass: 0.72, stiffness: 390, type: 'spring' }}
            >
              {splitIntoChunks(activeWord.text).map((chunk, chunkIdx) => (
                <motion.span
                  animate={{ opacity: 1, x: 0 }}
                  className="rk-hero-3d__chunk"
                  data-text={chunk}
                  initial={chunkIdx === 0 || fxMode === 'subtle' ? { opacity: 1, x: 0 } : { opacity: 0, x: 18 }}
                  key={`${chunkIdx}-${chunk}`}
                  transition={{ delay: chunkIdx * 0.08, duration: 0.16, ease: 'easeOut' }}
                >
                  {chunk}
                </motion.span>
              ))}
            </motion.div>
          </div>
        ) : null}

        {cue && mode === 'glitch_cut' && activeWord ? (
          <motion.span
            animate={{ opacity: 1, x: 0 }}
            className="rk-glitch-cut rk-stage-item rk-font-impact"
            data-text={activeWord.text}
            exit={{ opacity: 0, transition: { duration: 0.07 } }}
            initial={{ opacity: 0.35, x: -8 }}
            key={`glitch-${cueIndex}-${wordIndex}`}
            style={wordStyle}
            transition={{ duration: 0.14 }}
          >
            {activeWord.text}
          </motion.span>
        ) : null}

        {cue && mode === 'karaoke_soft' ? (
          <motion.div
            animate={{ opacity: 1 }}
            className={`rk-karaoke-soft rk-stage-item ${fontClass}`}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            initial={{ opacity: 0 }}
            key={`karaoke-${cueIndex}`}
          >
            {(cue.words || []).map((word, idx) => (
              <span
                className={`rk-karaoke-word ${idx <= wordIndex ? 'is-lit' : ''} ${idx === wordIndex ? 'is-current' : ''}`}
                key={`${cueIndex}-${idx}-${word.text}`}
                style={idx === wordIndex && word.color ? { '--word-color': word.color } : undefined}
              >
                {word.text}
              </span>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
