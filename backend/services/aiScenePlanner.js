const { Song, GenerationJob, SceneSegment } = require('../models')
const { requestOpenAiJson } = require('./openaiJsonService')

/**
 * Normalizes text for canonical chorus matching and cache key alignment.
 */
function normalizeText(str) {
  if (!str || typeof str !== 'string') return ''
  return str
    .toLowerCase()
    .replace(/\[.*?\]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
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

function buildDefaultVisualPrompt(song, lyrics) {
  const theme = song.theme || 'Singaporean Heritage'
  const lyricSnippet = lyrics ? ` depicting: "${lyrics}"` : ''
  return `Cinematic music video scene${lyricSnippet}. Theme: ${theme}, vibrant cultural atmosphere, dramatic lighting, shot on 35mm lens, 8k resolution.`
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

function validateScenePlanResponse(parsedData, blockCount) {
  const rawScenes = parsedData?.scenes
  if (!Array.isArray(rawScenes) || rawScenes.length === 0) {
    throw scenePlanValidationError('Scene plan JSON must contain a non-empty "scenes" array.')
  }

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

    expectedStart = endBlock + 1
    return { startBlock, endBlock, visualPrompt }
  })

  if (expectedStart !== blockCount) {
    throw scenePlanValidationError(`Scenes must cover through block ${blockCount - 1}, stopped at ${expectedStart - 1}.`)
  }

  return validated
}

async function generateScenePlan(jobId, songId) {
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

    let rawSegments = song.transcriptionSegments || []
    const mainHookString = song.title || ''
    let finalScenes = []

    if (process.env.OPENAI_API_KEY && rawSegments.length > 0) {
      try {
        const systemPrompt = `You are an expert cinematic music video director and lyric editor.
You are provided with ${rawSegments.length} numbered caption blocks (indices 0 to ${rawSegments.length - 1}).
Your job is to BOTH:
1. Group consecutive caption blocks into natural, semantically coherent visual scenes using inclusive index ranges ("startBlock" to "endBlock").
2. Write a detailed, cinematic image generation prompt ("visualPrompt") for each scene based on its grouped lyrics and the song theme.

GROUPING RULES:
- SEMANTIC COMPLETENESS FIRST: NEVER split a sentence, clause, or coupled lyric thought across two scenes, and NEVER attach the start of a new thought (for example, "I stop") onto the end of the previous scene just to pad duration.
- FLEXIBLE PACING: Target roughly 5-12 seconds per scene (usually 1-4 caption blocks). Isolate a punchy recurring hook or title refrain as its own ~2-4s scene when natural, and allow up to ~12-14s rather than cutting a phrase in half.
- EXACT COVERAGE: Every caption block from 0 to ${rawSegments.length - 1} must be covered once in order: scenes[0].startBlock === 0, scenes[k].startBlock === scenes[k - 1].endBlock + 1, and scenes[last].endBlock === ${rawSegments.length - 1}.

HOOK & CHORUS PROMPT REUSE RULE:
- Group repeated chorus/hook blocks identically whenever possible.
- For repeated chorus scenes or repeating isolated hooks, write the detailed visual prompt for the FIRST occurrence, and for subsequent repeats output the EXACT SAME visual prompt with ' Repeat of earlier scene for chorus continuity.' appended to the end.

<project_context>
Theme: ${song.theme || 'Singaporean Heritage'}
Focus: Singapore's rich heritage, community history, and local context.
</project_context>

<output_format>
Return ONLY a JSON object with a "scenes" array:
{
  "scenes": [
    {
      "startBlock": <integer, inclusive start block index>,
      "endBlock": <integer, inclusive end block index>,
      "visualPrompt": "<string, detailed image generation prompt. NO NEWLINES>"
    }
  ]
}
CRITICAL SYNTAX: Never use literal newlines or line breaks inside string values.
Return ONLY raw valid JSON. Do not wrap in markdown or code blocks.
</output_format>`

        const blocksStr = rawSegments.map((b, idx) => {
          const bStart = Number(b.start ?? b.startTime ?? 0)
          const bEnd = Number(b.end ?? b.endTime ?? bStart)
          const bText = (b.text || b.lyrics || '').trim()
          return `Block ${idx} [${bStart.toFixed(2)}s - ${bEnd.toFixed(2)}s]: ${bText}`
        }).join('\n')

        const userMessage = `Title: ${song.title}
Artist: ${song.artist}
Theme: ${song.theme || 'N/A'}
Full Track Lyrics:
${song.rawLyrics || song.lyrics || 'No lyrics provided.'}

Caption Blocks (0 to ${rawSegments.length - 1}):
${blocksStr}`

        const validatedScenes = await requestOpenAiJson({
          purpose: 'scene plan generation',
          system: systemPrompt,
          user: userMessage,
          temperature: 0.2,
          maxTokens: 8192,
          validate: (parsed) => validateScenePlanResponse(parsed, rawSegments.length),
        })

        finalScenes = validatedScenes.map((scene) => {
          const group = rawSegments.slice(scene.startBlock, scene.endBlock + 1)
          const fallbackLyrics = group.map((g) => (g.text || g.lyrics || '').trim()).filter(Boolean).join(' ')
          return {
            ...createSceneFromGroup(group),
            visualPrompt: scene.visualPrompt.trim() || buildDefaultVisualPrompt(song, fallbackLyrics),
          }
        })
        console.log(`[aiScenePlanner] LLM grouped ${rawSegments.length} caption blocks into ${finalScenes.length} semantic scenes.`)
      } catch (llmError) {
        console.warn(`[aiScenePlanner] LLM scene grouping failed. Falling back to hook-aware deterministic blocks:`, llmError.message)
      }
    }

    if (finalScenes.length === 0) {
      const fallbackBlocks = buildHookAwareSceneBlocks(rawSegments, mainHookString)
      console.warn(`[aiScenePlanner] Using deterministic scene block fallback (${fallbackBlocks.length} scenes).`)
      finalScenes = fallbackBlocks.length > 0 ? fallbackBlocks : buildDeterministicSceneBlocks(rawSegments)
    }

    // Map to final SceneSegment model objects
    const sceneRecords = finalScenes.map((scene) => {
      const lyrics = sanitizeLyrics(scene.lyrics || scene.text)
      const st = Number(scene.startTime)
      const et = Number(scene.endTime)
      const sceneStart = isNaN(st) ? 0 : Number(st.toFixed(2))
      const sceneEnd = isNaN(et) ? 0 : Number(et.toFixed(2))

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
        visualPrompt: scene.visualPrompt || buildDefaultVisualPrompt(song, lyrics),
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
