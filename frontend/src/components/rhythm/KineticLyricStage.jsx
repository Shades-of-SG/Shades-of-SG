import { AnimatePresence, LayoutGroup, motion } from 'motion/react'

const EXPO_OUT = [0.16, 1, 0.3, 1]
const IMPACT_OUT = [0.12, 1, 0.24, 1]

function splitIntoChunks(wordText) {
  const chars = Array.from(String(wordText || ''))
  if (chars.length < 6) return [String(wordText || '')]
  const splitAt = Math.ceil(chars.length * 0.52)
  return [chars.slice(0, splitAt).join(''), chars.slice(splitAt).join('')]
}

function isLongText(text, threshold) {
  return Array.from(String(text || '').trim()).length >= threshold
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
  const isSubtle = fxMode === 'subtle'
  const entryTilt = (cueIndex + wordIndex) % 2 === 0 ? -1.8 : 1.8
  const entryX = (cueIndex + wordIndex) % 2 === 0 ? -18 : 18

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
            exit={
              isSubtle
                ? { opacity: 0, transition: { duration: 0.12 } }
                : { opacity: 0, scale: 0.94, filter: 'blur(6px)', transition: { duration: 0.14, ease: 'easeIn' } }
            }
            initial={{ opacity: isSubtle ? 0.6 : 0.92 }}
            key={`phrase-${cueIndex}`}
          >
            <div className="rk-phrase-build__drift">
              <LayoutGroup id={`cue-${cueIndex}`}>
                {visibleWords.map((word, idx) => {
                  const isEmphasis = word.emphasis === 'accent' || word.emphasis === 'climax'
                  const isLatest = idx === visibleWords.length - 1
                  const wColor = word.color || (isEmphasis ? palette?.accent : undefined)
                  return (
                    <motion.span
                      animate={
                        isSubtle
                          ? { opacity: isLatest ? 1 : 0.78 }
                          : {
                              opacity: isLatest ? 1 : 0.78,
                              y: 0,
                              clipPath: 'inset(0 0 0% 0)',
                              filter: 'blur(0px)',
                              scale: word.emphasis === 'climax' ? 1.1 : 1,
                            }
                      }
                      className={`rk-phrase-word ${isLatest ? 'is-latest' : 'is-past'} ${word.emphasis === 'climax' ? 'is-climax' : word.emphasis === 'accent' ? 'is-accent' : ''}`}
                      initial={
                        isSubtle
                          ? { opacity: 0 }
                          : { opacity: 0, y: 20, clipPath: 'inset(0 0 100% 0)', filter: 'blur(7px)' }
                      }
                      key={`${cueIndex}-${idx}-${word.text}`}
                      layout={isSubtle ? false : { duration: 0.22, ease: EXPO_OUT }}
                      style={wColor ? { '--word-color': wColor } : undefined}
                      transition={
                        isSubtle
                          ? { duration: 0.18 }
                          : { duration: 0.26, ease: EXPO_OUT }
                      }
                    >
                      {word.text}
                    </motion.span>
                  )
                })}
              </LayoutGroup>
            </div>
          </motion.div>
        ) : null}

        {cue && mode === 'hero_word' && activeWord ? (
          <motion.span
            animate={
              isSubtle
                ? { opacity: 1 }
                : { opacity: 1, scale: 1, rotate: 0, filter: 'blur(0px)' }
            }
            className={`rk-hero-word rk-stage-item ${fontClass} ${isLongText(activeWord.text, 9) ? 'is-long-word' : ''} ${activeWord.emphasis === 'climax' ? 'is-climax' : ''}`}
            exit={
              isSubtle
                ? { opacity: 0, transition: { duration: 0.1 } }
                : { opacity: 0, scale: 0.9, filter: 'blur(7px)', transition: { duration: 0.11 } }
            }
            initial={
              isSubtle
                ? { opacity: 0 }
                : { opacity: 0.12, scale: 1.46, rotate: entryTilt, filter: 'blur(12px)' }
            }
            key={`hero-${cueIndex}-${wordIndex}`}
            style={wordStyle}
            transition={
              isSubtle
                ? { duration: 0.18 }
                : { duration: 0.24, ease: IMPACT_OUT }
            }
          >
            <span className="rk-hero-word__inner">{activeWord.text}</span>
          </motion.span>
        ) : null}

        {cue && mode === 'hero_3d' && activeWord ? (
          <div
            className="rk-hero-3d-wrap rk-stage-item"
            key={`hero3d-${cueIndex}-${wordIndex}`}
            style={{ '--word-color': wordColor || palette?.accent || '#ff2d55' }}
          >
            <motion.div
              animate={
                isSubtle
                  ? { opacity: 0.84, scale: 1 }
                  : { opacity: 0.96, rotateX: 3, rotateY: 0, scale: 1, filter: 'blur(0px)' }
              }
              className={`rk-hero-3d rk-font-condensed ${isLongText(activeWord.text, 10) ? 'is-long-word' : ''}`}
              exit={
                isSubtle
                  ? { opacity: 0, transition: { duration: 0.1 } }
                  : { opacity: 0, scale: 0.92, filter: 'blur(8px)', transition: { duration: 0.12 } }
              }
              initial={
                isSubtle
                  ? { opacity: 0, scale: 1 }
                  : { opacity: 0.12, rotateX: 20, rotateY: -7, scale: 1.38, filter: 'blur(10px)' }
              }
              style={{ '--word-color': wordColor || palette?.accent || '#ff2d55' }}
              transition={
                isSubtle
                  ? { duration: 0.2 }
                  : { duration: 0.28, ease: IMPACT_OUT }
              }
            >
              <div className="rk-hero-3d__drift">
                {splitIntoChunks(activeWord.text).map((chunk, chunkIdx) => (
                  <motion.span
                    animate={
                      isSubtle
                        ? { opacity: 1 }
                        : { opacity: 1, x: 0, filter: 'blur(0px)' }
                    }
                    className="rk-hero-3d__chunk"
                    data-text={chunk}
                    initial={
                      chunkIdx === 0 || isSubtle
                        ? { opacity: 1, x: 0, filter: 'blur(0px)' }
                        : { opacity: 0, x: 24, filter: 'blur(8px)' }
                    }
                    key={`${chunkIdx}-${chunk}`}
                    transition={{ delay: chunkIdx * 0.07, duration: 0.18, ease: EXPO_OUT }}
                  >
                    {chunk}
                  </motion.span>
                ))}
              </div>
            </motion.div>
          </div>
        ) : null}

        {cue && mode === 'glitch_cut' && activeWord ? (
          <motion.span
            animate={{ opacity: 1, x: 0, scaleX: 1, scaleY: 1, filter: 'blur(0px)' }}
            className={`rk-glitch-cut rk-stage-item rk-font-impact ${isLongText(activeWord.text, 9) ? 'is-long-word' : ''}`}
            data-text={activeWord.text}
            exit={{ opacity: 0, scale: 0.94, filter: 'blur(5px)', transition: { duration: 0.09 } }}
            initial={{ opacity: 0.2, x: entryX, scaleX: 1.15, scaleY: 0.92, filter: 'blur(6px)' }}
            key={`glitch-${cueIndex}-${wordIndex}`}
            style={wordStyle}
            transition={{ duration: 0.18, ease: IMPACT_OUT }}
          >
            <span aria-hidden="true" className="rk-glitch-cut__beam" />
            <span className="rk-glitch-cut__inner">{activeWord.text}</span>
          </motion.span>
        ) : null}

        {cue && mode === 'karaoke_soft' ? (
          <motion.div
            animate={{ opacity: 1 }}
            className={`rk-karaoke-soft rk-stage-item ${fontClass}`}
            exit={{ opacity: 0, transition: { duration: 0.16 } }}
            initial={{ opacity: 0 }}
            key={`karaoke-${cueIndex}`}
            transition={{ duration: 0.16 }}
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
