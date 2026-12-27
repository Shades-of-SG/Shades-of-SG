const { Song, GenerationJob, SceneSegment } = require('../models')
const { requestOpenAiJson } = require('./openaiJsonService')
const { resolveVisualStyle, getPacingConfig, getAspectRatioConfig } = require('../config/visualStyles')
const { buildInterleavedTimeline } = require('./audioEnergyService')
const { isInstrumentalPlaceholderText } = require('../utils/sceneBlocks')

/**
 * Normalizes text for canonical chorus matching and cache key alignment.
 */
function normalizeText(str) {
  if (!str || typeof str !== 'string') return ''
  return str
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\[.*?\]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizePromptForDedup(prompt) {
  return normalizeText(
    String(prompt || '').replace(/\s*repeat of earlier scene for (?:chorus|drop) continuity\.?\s*$/i, '')
  )
}

const INSTRUMENTAL_SHOT_PROGRESSION = Object.freeze([
  'wide establishing shot introducing the full environment and atmosphere',
  'dramatic low-angle surge pushing upward toward the focal energy',
  'sweeping lateral tracking close-up cutting through moving particles and light',
  'high-altitude overhead vortex revealing geometric motion trails below',
  'panoramic silhouette climax framed symmetrically with maximum contrast',
  'atmospheric pull-back drifting across lingering reflections and light trails',
])

function annotateInstrumentalRuns(items) {
  if (!Array.isArray(items) || items.length === 0) return []
  const annotated = items.map((item) => ({ ...item }))
  let i = 0
  while (i < annotated.length) {
    if (annotated[i]?.kind !== 'instrumental') {
      i += 1
      continue
    }
    let j = i
    while (j < annotated.length && annotated[j]?.kind === 'instrumental') {
      j += 1
    }
    const runLength = j - i
    for (let k = i; k < j; k += 1) {
      const beatIndex = k - i
      annotated[k].beatIndex = beatIndex
      annotated[k].runIndex = beatIndex + 1
      annotated[k].runLength = runLength
    }
    i = j
  }
  return annotated
}

/**
 * Checks if a transcription segment matches the song's main hook or title.
 */
function isHookSegment(segText, mainHookString) {
  if (!segText || typeof segText !== 'string') return false
  const normSeg = normalizeText(segText)
  if (!normSeg) return false

  if (mainHookString && typeof mainHookString === 'string') {
    const normHook = normalizeText(mainHookString)
    if (normHook) {
      if (normSeg.includes(normHook) || (normHook.length >= 5 && normHook.includes(normSeg))) {
        return true
      }
    }
  }

  return false
}

/**
 * Pre-groups transcription segments into hook-aware scene blocks BEFORE LLM invocation.
 * - Recurring main hook segments are isolated into standalone 2.0s - 4.0s scene blocks.
 * - Non-hook verse segments accumulate into 6.0s - 8.5s scene blocks.
 */
function buildHookAwareSceneBlocks(transcriptionSegments, mainHookString) {
  if (!Array.isArray(transcriptionSegments) || transcriptionSegments.length === 0) {
    return []
  }

  const blocks = []
  let currentGroup = []

  const getStart = (s) => s.start ?? s.startTime ?? 0
  const getEnd = (s) => s.end ?? s.endTime ?? getStart(s)

  for (let i = 0; i < transcriptionSegments.length; i++) {
    const seg = transcriptionSegments[i]
    const segText = seg.text || seg.lyrics || ''

    if (isHookSegment(segText, mainHookString)) {
      if (currentGroup.length > 0) {
        blocks.push(createSceneFromGroup(currentGroup))
        currentGroup = []
      }
      blocks.push(createSceneFromGroup([seg]))
      continue
    }

    if (currentGroup.length === 0) {
      currentGroup.push(seg)
      continue
    }

    const groupStart = getStart(currentGroup[0])
    const groupLastEnd = getEnd(currentGroup[currentGroup.length - 1])
    const currentDuration = groupLastEnd - groupStart
    const segEnd = getEnd(seg)
    const potentialDuration = segEnd - groupStart

    if (potentialDuration > 8.5) {
      blocks.push(createSceneFromGroup(currentGroup))
      currentGroup = [seg]
    } else if (currentDuration >= 6.0) {
      blocks.push(createSceneFromGroup(currentGroup))
      currentGroup = [seg]
    } else {
      currentGroup.push(seg)
    }
  }

  if (currentGroup.length > 0) {
    blocks.push(createSceneFromGroup(currentGroup))
  }

  return blocks
}

/**
 * Deterministically pre-groups transcription segments into 6.0s - 7.5s scene blocks
 * (Hard Max: 8.5s, Hard Min: 5.0s).
 */
function buildDeterministicSceneBlocks(transcriptionSegments) {
  if (!Array.isArray(transcriptionSegments) || transcriptionSegments.length === 0) {
    return []
  }

  const canonicalChorusPatterns = new Map()
  const blocks = []
  let currentGroup = []

  const getStart = (s) => s.start ?? s.startTime ?? 0
  const getEnd = (s) => s.end ?? s.endTime ?? getStart(s)

  for (let i = 0; i < transcriptionSegments.length; i++) {
    const seg = transcriptionSegments[i]

    if (currentGroup.length === 0) {
      currentGroup.push(seg)
      continue
    }

    const groupStart = getStart(currentGroup[0])
    const groupLastEnd = getEnd(currentGroup[currentGroup.length - 1])
    const currentDuration = groupLastEnd - groupStart
    const segEnd = getEnd(seg)
    const potentialDuration = segEnd - groupStart

    if (potentialDuration > 8.5) {
      blocks.push(createSceneFromGroup(currentGroup))
      currentGroup = [seg]
      continue
    }

    const firstLineKey = normalizeText(currentGroup[0].text || currentGroup[0].lyrics || '')
    const knownPattern = canonicalChorusPatterns.get(firstLineKey)

    if (knownPattern && currentGroup.length < knownPattern.length) {
      currentGroup.push(seg)
      if (currentGroup.length === knownPattern.length) {
        blocks.push(createSceneFromGroup(currentGroup))
        currentGroup = []
      }
      continue
    }

    if (currentDuration < 5.0) {
      currentGroup.push(seg)
    } else if (currentDuration < 6.5 && potentialDuration <= 8.5) {
      currentGroup.push(seg)
    } else {
      if (firstLineKey && currentGroup.length > 1 && !canonicalChorusPatterns.has(firstLineKey)) {
        const pattern = currentGroup.map((s) => normalizeText(s.text || s.lyrics || ''))
        canonicalChorusPatterns.set(firstLineKey, pattern)
      }

      blocks.push(createSceneFromGroup(currentGroup))
      currentGroup = [seg]
    }
  }

  if (currentGroup.length > 0) {
    blocks.push(createSceneFromGroup(currentGroup))
  }

  return blocks
}

// Backward compatibility alias for groupSegmentsByTargetDuration
const groupSegmentsByTargetDuration = (segments) => buildDeterministicSceneBlocks(segments)

function createSceneFromGroup(group) {
  const first = group[0]
  const last = group[group.length - 1]
  const startTime = Number((first.start ?? first.startTime ?? 0).toFixed(2))
  const endTime = Number((last.end ?? last.endTime ?? startTime).toFixed(2))

  const lyricsParts = group
    .map((s) => (s.text || s.lyrics || '').trim())
    .filter(Boolean)

  const lyrics = lyricsParts.join(' ').replace(/\s+/g, ' ')

  const promptParts = group
    .map((s) => (s.visualPrompt || s.visual_prompt || '').trim())
    .filter(Boolean)

  const visualPrompt = promptParts.length > 0 ? promptParts.join(' ') : null

  const blocks = group.map((s) => ({
    id: s.id || `block_${s.start ?? s.startTime ?? 0}_${s.end ?? s.endTime ?? 0}`,
    startTime: Number((s.start ?? s.startTime ?? 0).toFixed(2)),
    endTime: Number((s.end ?? s.endTime ?? 0).toFixed(2)),
    text: (s.text || s.lyrics || '').trim(),
    ...(Array.isArray(s.words) && s.words.length > 0 ? { words: s.words } : {}),
  }))

  return {
    startTime,
    endTime,
    lyrics,
    blocks,
    ...(visualPrompt ? { visualPrompt } : {}),
  }
}

function buildDefaultVisualPrompt(song, lyrics, style, instrumentalMeta = null, aspectConfig = null) {
  const theme = style?.theme && style.theme !== 'Auto'
    ? style.theme
    : song.theme && !['auto', 'standard'].includes(song.theme.trim().toLowerCase())
      ? song.theme.trim()
      : 'Cinematic Music Video'
  const styleHint = style?.promptGuidance ? ` Style direction: ${style.promptGuidance}` : ''
  const framingHint = aspectConfig?.framingGuidance ? ` Composition: ${aspectConfig.framingGuidance}` : ''

  if (instrumentalMeta) {
    const level = instrumentalMeta.energyLevel || 'mid_energy'
    const role = instrumentalMeta.role || 'break'
    const beatIndex = Number(instrumentalMeta.beatIndex) || 0
    const shotFraming = INSTRUMENTAL_SHOT_PROGRESSION[beatIndex % INSTRUMENTAL_SHOT_PROGRESSION.length]
    const energyDescription = level === 'high_energy'
      ? 'kinetic explosive lighting, sweeping light trails, high-contrast energy surges, and dynamic wide motion'
      : level === 'building'
        ? 'rising atmospheric tension, converging volumetric rays, expanding perspective, and glowing anticipation'
        : (level === 'soft' || level === 'fading')
          ? 'serene wide establishing lightscape, gentle atmospheric depth, calm reflective tones, and spacious composition'
          : 'evocative rhythmic music-video landscape with expressive lighting and cohesive motion'
    return `Cinematic instrumental ${role} visual scene (${shotFraming}) featuring ${energyDescription}. Theme: ${theme}, cohesive color palette, clean high-contrast composition, zero embedded text.${styleHint}${framingHint}`
  }

  const lyricSnippet = lyrics ? ` depicting: "${lyrics}"` : ''
  return `Cinematic music video scene${lyricSnippet}. Theme: ${theme}, dramatic lighting, cohesive color palette, clean high-contrast composition, zero embedded text.${styleHint}${framingHint}`
}

const sanitizeLyrics = (raw) => {
  if (!raw || typeof raw !== 'string') return null
  const cleaned = raw.replace(/\[.*?\]/g, '').replace(/\s+/g, ' ').trim()
  return cleaned.length > 0 ? cleaned : null
}

function scenePlanValidationError(message) {
  const error = new Error(message)
  error.name = 'ScenePlanValidationError'
  return error
}

function validateScenePlanResponse(parsedData, blockCount, timelineItems = null) {
  const rawScenes = parsedData?.scenes
  if (!Array.isArray(rawScenes) || rawScenes.length === 0) {
    throw scenePlanValidationError('Scene plan JSON must contain a non-empty "scenes" array.')
  }

  const hasTimelineKinds = Array.isArray(timelineItems) && timelineItems.length === blockCount
  const currentInstrumentalRunPrompts = new Set()

  let expectedStart = 0
  const validated = rawScenes.map((scene, idx) => {
    const startBlock = scene?.startBlock
    const endBlock = scene?.endBlock
    const visualPrompt = typeof scene?.visualPrompt === 'string' ? scene.visualPrompt.trim() : ''

    if (!Number.isInteger(startBlock) || !Number.isInteger(endBlock)) {
      throw scenePlanValidationError(`Scene ${idx} must have integer startBlock and endBlock indices.`)
    }
    if (startBlock !== expectedStart) {
      throw scenePlanValidationError(`Scene ${idx} must start at block ${expectedStart}, got ${startBlock}.`)
    }
    if (endBlock < startBlock || endBlock >= blockCount) {
      throw scenePlanValidationError(`Scene ${idx} has out-of-range endBlock ${endBlock} (block count: ${blockCount}).`)
    }
    if (!visualPrompt) {
      throw scenePlanValidationError(`Scene ${idx} must include a non-empty visualPrompt string.`)
    }

    if (hasTimelineKinds) {
      const slice = timelineItems.slice(startBlock, endBlock + 1)
      const hasVocal = slice.some((item) => item?.kind === 'vocal')
      const hasInstrumental = slice.some((item) => item?.kind === 'instrumental')
      if (hasVocal && hasInstrumental) {
        throw scenePlanValidationError(`Scene ${idx} cannot mix vocal and instrumental blocks.`)
      }
      if (hasInstrumental && startBlock !== endBlock) {
        throw scenePlanValidationError(`Scene ${idx} must keep instrumental block ${startBlock} standalone (startBlock === endBlock).`)
      }
      if (hasInstrumental) {
        const dedupKey = normalizePromptForDedup(visualPrompt)
        if (dedupKey && currentInstrumentalRunPrompts.has(dedupKey)) {
          throw scenePlanValidationError(
            `Scene ${idx} repeats an earlier visualPrompt within the same consecutive instrumental run; every consecutive instrumental shot must have a distinct visualPrompt.`
          )
        }
        if (dedupKey) currentInstrumentalRunPrompts.add(dedupKey)
      } else {
        currentInstrumentalRunPrompts.clear()
      }
    }

    expectedStart = endBlock + 1
    return { startBlock, endBlock, visualPrompt }
  })

  if (expectedStart !== blockCount) {
    throw scenePlanValidationError(`Scenes must cover through block ${blockCount - 1}, stopped at ${expectedStart - 1}.`)
  }

  return validated
}

async function generateScenePlan(jobId, songId, options = {}) {
  try {
    const job = await GenerationJob.findByPk(jobId)
    if (!job) {
      throw new Error(`GenerationJob with ID ${jobId} not found.`)
    }
    if (job.status !== 'PROCESSING') {
      throw new Error(`GenerationJob is in state '${job.status}', expected 'PROCESSING'.`)
    }

    const song = await Song.findByPk(songId)
    if (!song) throw new Error(`Song with ID ${songId} not found.`)

    const style = resolveVisualStyle(options.visualStyle || song.theme)
    const pacing = getPacingConfig(options.scenePacing)
    const aspectConfig = getAspectRatioConfig(options.videoAspectRatio || song.videoAspectRatio)
    let rawSegments = song.transcriptionSegments || []
    const timelineItems = annotateInstrumentalRuns(buildInterleavedTimeline(rawSegments, {
      durationSecs: song.durationSecs,
      pacingKey: pacing.key,
      energyProfile: options.audioEnergyProfile || null,
    }))
    const hasVocalItems = timelineItems.some((item) => item.kind === 'vocal')
    const hasInstrumentalItems = timelineItems.some((item) => item.kind === 'instrumental')
    const mainHookString = song.title || ''
    let finalScenes = []
    let chosenThemeFromAi = ''
    let activeStyle = style

    if (process.env.OPENAI_API_KEY && timelineItems.length > 0) {
      try {
        const styleSection = style.key === 'auto'
          ? `ART DIRECTION & THEME (AUTO-SELECT):
- First analyze the song title, artist, and lyrics to pick the single most fitting visual world and art style (for example: "Dreamy Anime", "Neon Sci-Fi", "Magical Fantasy", "Synthwave Glow", "Watercolor Storybook", "Emotional Indie Film", or "Singapore Heritage" ONLY when the lyrics/title genuinely evoke Singapore).
- Output that concise 2-4 word theme name as "chosenTheme".
- Write a 2-3 sentence "visualStyle" bible locking the exact art medium, color palette, lighting, camera/composition feel, and recurring visual motif for the entire video.`
          : `ART DIRECTION & THEME (PRESET: ${style.label}):
- Set "chosenTheme" to "${style.theme}".
- Art-direction rubric for gpt-image-2.6-sunburst: ${style.promptGuidance}
- Write a 2-3 sentence "visualStyle" bible tailored specifically to this song while strictly honoring the "${style.label}" style (medium, color palette, lighting, camera/composition feel, recurring visual motif).`

        const instrumentalSection = hasInstrumentalItems
          ? `\nINSTRUMENTAL SECTIONS (NO LYRICS):
- Keep every [INSTRUMENTAL] block strictly as its own standalone scene (startBlock === endBlock).
- NEVER merge a vocal block and an [INSTRUMENTAL] block into the same scene, and NEVER merge two [INSTRUMENTAL] blocks together.
- Choreograph visual progression matching each slot's energy contour: "soft"/"fading" = calm wide establishing atmosphere; "building" = rising tension, converging light, and anticipation; "high_energy" = kinetic explosive climax, bold color contrast, light trails, and dramatic framing ideal behind rhythm-game lanes.
- MULTI-SHOT VISUAL PROGRESSION: When an instrumental section spans multiple consecutive blocks (labeled "shot 1 of N", "shot 2 of N", ...), EVERY shot in that consecutive run MUST have a genuinely distinct visualPrompt with a different camera angle, framing, focal subject, or motion beat (for example: wide establishing -> explosive low-angle surge -> flying through debris/light -> sweeping overhead orbit -> peak climax burst -> drifting aftermath) while staying cohesive with visualStyle.
- NEVER copy the same visualPrompt or append ' Repeat of earlier scene for chorus continuity.' across consecutive/same-run instrumental blocks.
- Only across SEPARATE drops divided by vocal scenes (e.g., Drop 2 later in the song echoing Drop 1) may you reuse Drop 1's corresponding shot sequence (Drop 2 shot 1 reusing Drop 1 shot 1, Drop 2 shot 2 reusing Drop 1 shot 2, etc.) with ' Repeat of earlier scene for chorus continuity.' appended — never reusing one prompt for multiple shots of the same run.`
          : ''

        const systemPrompt = `You are an expert music video creative director and lyric editor.
You are provided with ${timelineItems.length} numbered timeline blocks (indices 0 to ${timelineItems.length - 1}).
Your job is to:
1. Choose or lock the song's visual theme ("chosenTheme") and cohesive art-direction style bible ("visualStyle").
2. Group consecutive vocal caption blocks into natural, semantically coherent visual scenes using inclusive index ranges ("startBlock" to "endBlock").
3. Write a detailed, cohesive image generation prompt ("visualPrompt") for each scene reflecting BOTH its grouped lyrics/energy AND the song's "visualStyle" (medium, palette, lighting, clean high-contrast framing, zero embedded text/subtitles/watermarks).

${styleSection}

FRAME ASPECT RATIO (${aspectConfig.label}):
- ${aspectConfig.framingGuidance}

GROUPING RULES:
- SEMANTIC COMPLETENESS FIRST: NEVER split a sentence, clause, or coupled lyric thought across two scenes, and NEVER attach the start of a new thought (for example, "I stop") onto the end of the previous scene just to pad duration.
${pacing.groupingRules}
- EXACT COVERAGE: Every block from 0 to ${timelineItems.length - 1} must be covered once in order: scenes[0].startBlock === 0, scenes[k].startBlock === scenes[k - 1].endBlock + 1, and scenes[last].endBlock === ${timelineItems.length - 1}.${instrumentalSection}

HOOK & CHORUS PROMPT REUSE RULE:
- Group repeated chorus/hook blocks identically whenever possible.
- For repeated chorus scenes or repeating isolated hooks, write the detailed visual prompt for the FIRST occurrence, and for subsequent repeats output the EXACT SAME visual prompt with ' Repeat of earlier scene for chorus continuity.' appended to the end.

<output_format>
Return ONLY a JSON object:
{
  "chosenTheme": "<string, concise 2-4 word visual theme name>",
  "visualStyle": "<string, 2-3 sentence song-wide art direction bible. NO NEWLINES>",
  "scenes": [
    {
      "startBlock": <integer, inclusive start block index>,
      "endBlock": <integer, inclusive end block index>,
      "visualPrompt": "<string, detailed image generation prompt incorporating visualStyle. NO NEWLINES>"
    }
  ]
}
CRITICAL SYNTAX: Never use literal newlines or line breaks inside string values.
Return ONLY raw valid JSON. Do not wrap in markdown or code blocks.
</output_format>`

        const blocksStr = timelineItems.map((b, idx) => {
          const bStart = Number(b.start ?? b.startTime ?? 0)
          const bEnd = Number(b.end ?? b.endTime ?? bStart)
          const bText = (b.text || b.lyrics || '').trim()
          if (b.kind === 'instrumental') {
            const pct = Math.round((Number(b.avgEnergy) || 0.5) * 100)
            const shotLabel = b.runLength > 1 ? ` | shot ${b.runIndex} of ${b.runLength}` : ''
            return `Block ${idx} [${bStart.toFixed(2)}s - ${bEnd.toFixed(2)}s] [INSTRUMENTAL | ${b.role || 'break'}${shotLabel} | ${b.energyLevel || 'mid_energy'} (${pct}%)]: ${bText}`
          }
          return `Block ${idx} [${bStart.toFixed(2)}s - ${bEnd.toFixed(2)}s]: ${bText}`
        }).join('\n')

        const rawSongLyrics = song.rawLyrics || song.lyrics || ''
        const lyricsSectionText = !hasVocalItems && isInstrumentalPlaceholderText(rawSongLyrics)
          ? 'Purely instrumental track (no lyrics).'
          : (rawSongLyrics || 'No lyrics provided.')

        const userMessage = `Title: ${song.title}
Artist: ${song.artist}
Requested Style: ${style.key === 'auto' ? 'Auto (choose best fit from song)' : style.label}
Full Track Lyrics:
${lyricsSectionText}

Timeline Blocks (0 to ${timelineItems.length - 1}):
${blocksStr}`

        const validatedScenes = await requestOpenAiJson({
          purpose: 'scene plan generation',
          system: systemPrompt,
          user: userMessage,
          temperature: 0.25,
          maxTokens: 8192,
          validate: (parsed) => {
            const scenes = validateScenePlanResponse(parsed, timelineItems.length, timelineItems)
            return {
              chosenTheme: typeof parsed?.chosenTheme === 'string' ? parsed.chosenTheme.trim() : '',
              visualStyle: typeof parsed?.visualStyle === 'string' ? parsed.visualStyle.trim() : '',
              scenes,
            }
          },
        })

        chosenThemeFromAi = validatedScenes.chosenTheme || ''
        if (chosenThemeFromAi) {
          activeStyle = resolveVisualStyle(chosenThemeFromAi)
        }

        finalScenes = validatedScenes.scenes.map((scene) => {
          const group = timelineItems.slice(scene.startBlock, scene.endBlock + 1)
          if (group[0]?.kind === 'instrumental') {
            const inst = group[0]
            return {
              startTime: inst.start,
              endTime: inst.end,
              lyrics: inst.text,
              blocks: [],
              isInstrumental: true,
              instrumentalLabel: inst.text,
              energyLevel: inst.energyLevel,
              role: inst.role,
              beatIndex: inst.beatIndex,
              visualPrompt: scene.visualPrompt.trim() || buildDefaultVisualPrompt(song, null, activeStyle, inst, aspectConfig),
            }
          }
          const fallbackLyrics = group.map((g) => (g.text || g.lyrics || '').trim()).filter(Boolean).join(' ')
          return {
            ...createSceneFromGroup(group),
            visualPrompt: scene.visualPrompt.trim() || buildDefaultVisualPrompt(song, fallbackLyrics, activeStyle, null, aspectConfig),
          }
        })
        console.log(`[aiScenePlanner] LLM grouped ${timelineItems.length} timeline blocks into ${finalScenes.length} semantic scenes (style=${chosenThemeFromAi || style.theme}, pacing=${pacing.key}, instrumental=${hasInstrumentalItems}).`)
      } catch (llmError) {
        console.warn(`[aiScenePlanner] LLM scene grouping failed. Falling back to deterministic blocks:`, llmError.message)
      }
    }

    const currentSongTheme = typeof song.theme === 'string' ? song.theme.trim().toLowerCase() : ''
    if (
      chosenThemeFromAi &&
      (!currentSongTheme || currentSongTheme === 'auto' || currentSongTheme === 'standard') &&
      typeof song.update === 'function'
    ) {
      await song.update({ theme: chosenThemeFromAi })
    }

    if (finalScenes.length === 0 && timelineItems.length > 0) {
      const fallbackScenes = []
      let vocalRun = []

      const flushVocalRun = () => {
        if (vocalRun.length === 0) return
        if (pacing.isolateEachBlock) {
          fallbackScenes.push(...vocalRun.map((seg) => createSceneFromGroup([seg])))
        } else {
          const grouped = buildHookAwareSceneBlocks(vocalRun, mainHookString)
          fallbackScenes.push(...(grouped.length > 0 ? grouped : buildDeterministicSceneBlocks(vocalRun)))
        }
        vocalRun = []
      }

      for (const item of timelineItems) {
        if (item.kind === 'instrumental') {
          flushVocalRun()
          fallbackScenes.push({
            startTime: item.start,
            endTime: item.end,
            lyrics: item.text,
            blocks: [],
            isInstrumental: true,
            instrumentalLabel: item.text,
            energyLevel: item.energyLevel,
            role: item.role,
            beatIndex: item.beatIndex,
            visualPrompt: buildDefaultVisualPrompt(song, null, activeStyle, item, aspectConfig),
          })
        } else {
          vocalRun.push(item)
        }
      }
      flushVocalRun()

      finalScenes = fallbackScenes
      console.warn(`[aiScenePlanner] Using deterministic fallback (${finalScenes.length} scenes, pacing=${pacing.key}, instrumental=${hasInstrumentalItems}).`)
    }

    // Map to final SceneSegment model objects
    const sceneRecords = finalScenes.map((scene) => {
      const st = Number(scene.startTime)
      const et = Number(scene.endTime)
      const sceneStart = isNaN(st) ? 0 : Number(st.toFixed(2))
      const sceneEnd = isNaN(et) ? 0 : Number(et.toFixed(2))

      if (scene.isInstrumental) {
        return {
          jobId: jobId,
          songId: songId,
          startTime: sceneStart,
          endTime: sceneEnd,
          lyrics: scene.instrumentalLabel || scene.lyrics || '[Instrumental Section]',
          visualPrompt: scene.visualPrompt || buildDefaultVisualPrompt(song, null, activeStyle, scene, aspectConfig),
          blocks: [],
        }
      }

      const lyrics = sanitizeLyrics(scene.lyrics || scene.text)

      let blocks = Array.isArray(scene.blocks) && scene.blocks.length > 0 ? scene.blocks : []
      if (blocks.length === 0) {
        const assignedTranscriptionBlocks = rawSegments.filter(b => {
          const bStart = b.start ?? b.startTime ?? 0
          const bEnd = b.end ?? b.endTime ?? 0
          return bStart < sceneEnd && bEnd > sceneStart
        })
        blocks = assignedTranscriptionBlocks.map(b => ({
          id: b.id || `block_${b.start ?? b.startTime}_${b.end ?? b.endTime}`,
          startTime: Number((b.start ?? b.startTime ?? 0).toFixed(2)),
          endTime: Number((b.end ?? b.endTime ?? 0).toFixed(2)),
          text: (b.text || b.lyrics || '').trim(),
          ...(Array.isArray(b.words) && b.words.length > 0 ? { words: b.words } : {}),
        }))
      }

      return {
        jobId: jobId,
        songId: songId,
        startTime: sceneStart,
        endTime: sceneEnd,
        lyrics: lyrics,
        visualPrompt: scene.visualPrompt || buildDefaultVisualPrompt(song, lyrics, activeStyle, null, aspectConfig),
        blocks: blocks,
      }
    })

    // Chorus / Refrain prompt normalization: ensure identical normalized lyrics share the exact same visual prompt
    const chorusPromptMap = new Map()
    sceneRecords.forEach(seg => {
      const normKey = normalizeText(seg.lyrics)
      if (!normKey) return
      if (!chorusPromptMap.has(normKey)) {
        chorusPromptMap.set(normKey, seg.visualPrompt)
      } else {
        seg.visualPrompt = chorusPromptMap.get(normKey)
      }
    })

    // Wipe out existing SceneSegments for this song to ensure clean state
    await SceneSegment.destroy({ where: { songId: songId } })
    await SceneSegment.bulkCreate(sceneRecords)
    console.log(`[aiScenePlanner] Saved ${sceneRecords.length} scene segments to PostgreSQL for Job ${jobId}.`)
    return sceneRecords
  } catch (error) {
    console.error(`[aiScenePlanner] Critical error during scene generation for Job ${jobId}:`, error)
    try {
      const failedJob = await GenerationJob.findByPk(jobId)
      if (failedJob) {
        failedJob.status = 'FAILED'
        failedJob.errorMessage = error.message.substring(0, 1000)
        await failedJob.save()
      }
    } catch (dbError) {
      console.error(`[aiScenePlanner] Failsafe: Could not update job to FAILED.`, dbError)
    }
    throw error
  }
}

module.exports = {
  generateScenePlan,
  buildHookAwareSceneBlocks,
  buildDeterministicSceneBlocks,
  groupSegmentsByTargetDuration,
  validateScenePlanResponse,
}
