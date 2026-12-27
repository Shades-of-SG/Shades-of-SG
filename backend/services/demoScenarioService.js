const crypto = require('crypto')
const { Op } = require('sequelize')
const {
  sequelize,
  DemoScenario,
  Song,
  GenerationJob,
  SceneSegment,
  GeneratedFrame,
  TriviaQuestion,
  TriviaAttempt,
  SongInstrument,
  RhythmBeatmap,
  GameScore,
  Reflection,
  ReflectionComment,
  ReflectionCommentLike,
  ReflectionCommentReport,
  ReflectionLike,
  GuestReflectionLike,
  SongBookmark,
  SongReport,
  SongExploration,
  AnalyticsEvent,
  SongFolder,
  FolderSongProposal,
  Lesson,
  ModerationAction,
  AuditLog,
} = require('../models')
const { DIFFICULTIES } = require('../config/rhythm')
const { generateSingleFrame, normalizeCacheKey } = require('./frameGenerator')

function httpError(message, statusCode) {
  const err = new Error(message)
  err.statusCode = statusCode
  err.status = statusCode
  return err
}

function normalizeTriggerUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''

  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return trimmed.toLowerCase()
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '')
  let ytId = null

  if (host === 'youtu.be') {
    ytId = parsed.pathname.split('/').filter(Boolean)[0] || null
  } else if (host === 'youtube.com' || host === 'music.youtube.com') {
    if (parsed.pathname === '/watch') {
      ytId = parsed.searchParams.get('v')
    } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/embed/')) {
      ytId = parsed.pathname.split('/').filter(Boolean)[1] || null
    }
  }

  if (ytId) {
    const cleanId = ytId.trim()
    // Preserve case for standard 11-char YouTube IDs; lowercase custom demo slugs
    const normalizedId = /^[A-Za-z0-9_-]{11}$/.test(cleanId) ? cleanId : cleanId.toLowerCase()
    return `yt:${normalizedId}`
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${cleanPath}${parsed.search}`
}

async function findScenarioByTriggerUrl(rawUrl) {
  const normalized = normalizeTriggerUrl(rawUrl)
  if (!normalized) return null
  return DemoScenario.findOne({ where: { normalizedTriggerUrl: normalized } })
}

async function findScenarioByActiveSongId(songId) {
  if (!songId) return null
  return DemoScenario.findOne({ where: { activeSongId: songId } })
}

async function findScenarioByActiveJobId(jobId) {
  if (!jobId) return null
  return DemoScenario.findOne({ where: { activeJobId: jobId } })
}

function serializeScenarioSummary(scenario) {
  const plain = typeof scenario.get === 'function' ? scenario.get({ plain: true }) : scenario
  const snapshot = plain.snapshot || {}
  const songSnap = snapshot.song || {}
  const scenes = Array.isArray(snapshot.scenes) ? snapshot.scenes : []
  const beatmaps = snapshot.beatmaps && typeof snapshot.beatmaps === 'object' ? snapshot.beatmaps : {}
  const beatmapCount = Object.keys(beatmaps).filter((key) => Boolean(beatmaps[key])).length
  const presets = Array.isArray(plain.assistantPresets) ? plain.assistantPresets : []

  return {
    id: plain.id,
    label: plain.label,
    triggerUrl: plain.triggerUrl,
    sourceSongId: plain.sourceSongId || null,
    activeSongId: plain.activeSongId || null,
    activeJobId: plain.activeJobId || null,
    isActive: Boolean(plain.activeSongId),
    songTitle: songSnap.title || plain.label,
    songArtist: songSnap.artist || 'Unknown Artist',
    sceneCount: scenes.length,
    beatmapCount,
    assistantPresets: presets,
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
  }
}

async function captureSongAsScenario({ creatorId, songId, label, triggerUrl }) {
  if (!songId) throw httpError('songId is required.', 400)
  const cleanUrl = String(triggerUrl || '').trim()
  if (!cleanUrl) throw httpError('triggerUrl is required.', 400)
  const normalizedTriggerUrl = normalizeTriggerUrl(cleanUrl)
  if (!normalizedTriggerUrl) throw httpError('Invalid triggerUrl.', 400)

  const song = await Song.findOne({ where: { id: songId, creatorId } })
  if (!song) throw httpError('Song not found.', 404)
  if (!song.audioUrl) throw httpError('Song must have saved audio before freezing as a template.', 400)

  const existing = await DemoScenario.findOne({ where: { normalizedTriggerUrl } })
  if (existing) {
    throw httpError('A template with this trigger URL already exists.', 409)
  }

  const segments = await SceneSegment.findAll({
    where: { songId: song.id },
    order: [['startTime', 'ASC']],
    include: [{
      model: GeneratedFrame,
      as: 'generatedFrames',
      separate: true,
      order: [['frameOrder', 'ASC']],
    }],
  })

  const hasFrame = segments.some((seg) => Array.isArray(seg.generatedFrames) && seg.generatedFrames.length > 0)
  if (segments.length === 0 || !hasFrame) {
    throw httpError('Song must have at least one scene with a generated frame before freezing.', 400)
  }

  const [triviaRows, instrumentLinks, beatmapRows] = await Promise.all([
    TriviaQuestion.findAll({ where: { songId: song.id }, order: [['createdAt', 'ASC']] }),
    SongInstrument.findAll({ where: { songId: song.id } }),
    RhythmBeatmap.findAll({
      where: { songId: song.id, status: { [Op.in]: ['PUBLISHED', 'DRAFT'] } },
      order: [['version', 'DESC']],
    }),
  ])

  const beatmaps = {}
  for (const difficulty of DIFFICULTIES) {
    const matches = beatmapRows.filter((row) => row.difficulty === difficulty)
    const chosen = matches.find((row) => row.status === 'PUBLISHED') || matches.find((row) => row.status === 'DRAFT')
    if (chosen) {
      beatmaps[difficulty] = {
        difficulty: chosen.difficulty,
        bpm: chosen.bpm === null ? null : Number(chosen.bpm),
        offsetMs: chosen.offsetMs || 0,
        durationMs: chosen.durationMs,
        notes: Array.isArray(chosen.notes) ? chosen.notes : [],
        generationSource: chosen.generationSource || 'AI',
        isOriginalPace: Boolean(chosen.isOriginalPace),
      }
    }
  }

  const snapshot = {
    song: {
      title: song.title,
      artist: song.artist || 'Unknown Artist',
      theme: song.theme || null,
      language: song.language || null,
      languages: Array.isArray(song.languages) ? song.languages : [],
      otherLanguages: Array.isArray(song.otherLanguages) ? song.otherLanguages : [],
      moodTags: Array.isArray(song.moodTags) ? song.moodTags : [],
      rawLyrics: song.rawLyrics || null,
      transcriptionSegments: Array.isArray(song.transcriptionSegments) ? song.transcriptionSegments : [],
      rhythmKineticLyrics: song.rhythmKineticLyrics || null,
      sectionRecommendations: song.sectionRecommendations || null,
      sectionRecommendationsConfirmedAt: song.sectionRecommendationsConfirmedAt || null,
      description: song.description || null,
      aiSummary: song.aiSummary || null,
      videoUrl: song.videoUrl || null,
      videoPublicId: song.videoPublicId || null,
      videoAspectRatio: song.videoAspectRatio || null,
      coverImageUrl: song.coverImageUrl || null,
      coverImagePublicId: song.coverImagePublicId || null,
      audioUrl: song.audioUrl,
      audioFileName: song.audioFileName || null,
      audioPublicId: song.audioPublicId || null,
      durationSecs: song.durationSecs || null,
    },
    scenes: segments.map((seg) => ({
      startTime: Number(seg.startTime || 0),
      endTime: Number(seg.endTime || 0),
      lyrics: seg.lyrics || null,
      visualPrompt: seg.visualPrompt || '',
      blocks: Array.isArray(seg.blocks) ? seg.blocks : [],
      frames: (seg.generatedFrames || []).map((frame, idx) => ({
        imageUrl: frame.imageUrl,
        frameOrder: frame.frameOrder ?? idx,
      })),
    })),
    trivia: triviaRows.map((t) => ({
      prompt: t.prompt,
      type: t.type || 'MULTIPLE_CHOICE',
      options: Array.isArray(t.options) ? t.options : [],
      correctAnswer: t.correctAnswer,
    })),
    instrumentIds: instrumentLinks.map((link) => link.instrumentId).filter(Boolean),
    beatmaps,
  }

  const created = await DemoScenario.create({
    creatorId,
    label: String(label || '').trim() || song.title,
    triggerUrl: cleanUrl,
    normalizedTriggerUrl,
    sourceSongId: song.id,
    activeSongId: null,
    activeJobId: null,
    snapshot,
    assistantPresets: [],
  })

  return serializeScenarioSummary(created)
}

async function resetScenarioRun(scenario) {
  if (!scenario) return { reset: false }
  if (!scenario.activeSongId && !scenario.activeJobId) {
    return { reset: false }
  }

  const activeSongId = scenario.activeSongId
  const activeJobId = scenario.activeJobId
  const sourceSongId = scenario.sourceSongId

  // Defensive guard: never delete the original source song
  if (activeSongId && sourceSongId && activeSongId === sourceSongId) {
    await scenario.update({ activeSongId: null, activeJobId: null })
    return { reset: false }
  }

  await sequelize.transaction(async (transaction) => {
    if (activeSongId) {
      const segments = await SceneSegment.findAll({
        where: { songId: activeSongId },
        attributes: ['id'],
        transaction,
      })
      const segmentIds = segments.map((s) => s.id)
      if (segmentIds.length > 0) {
        await GeneratedFrame.destroy({ where: { sceneSegmentId: segmentIds }, transaction })
      }
      await SceneSegment.destroy({ where: { songId: activeSongId }, transaction })

      const triviaRows = await TriviaQuestion.findAll({
        where: { songId: activeSongId },
        attributes: ['id'],
        transaction,
      })
      const triviaIds = triviaRows.map((t) => t.id)
      if (triviaIds.length > 0) {
        await TriviaAttempt.destroy({ where: { questionId: triviaIds }, transaction })
      }
      await TriviaQuestion.destroy({ where: { songId: activeSongId }, transaction })

      const reflections = await Reflection.findAll({
        where: { songId: activeSongId },
        attributes: ['id'],
        transaction,
      })
      const reflectionIds = reflections.map((r) => r.id)
      if (reflectionIds.length > 0) {
        const comments = await ReflectionComment.findAll({
          where: { reflectionId: reflectionIds },
          attributes: ['id'],
          transaction,
        })
        const commentIds = comments.map((c) => c.id)
        if (commentIds.length > 0) {
          await ReflectionCommentLike.destroy({ where: { commentId: commentIds }, transaction })
          await ReflectionCommentReport.destroy({ where: { commentId: commentIds }, transaction })
        }
        await ReflectionComment.destroy({ where: { reflectionId: reflectionIds }, transaction })
        await ReflectionLike.destroy({ where: { reflectionId: reflectionIds }, transaction })
        await GuestReflectionLike.destroy({ where: { reflectionId: reflectionIds }, transaction })
        await Reflection.destroy({ where: { songId: activeSongId }, transaction })
      }

      await RhythmBeatmap.destroy({ where: { songId: activeSongId }, transaction })
      await SongInstrument.destroy({ where: { songId: activeSongId }, transaction })
      await GameScore.destroy({ where: { songId: activeSongId }, transaction })
      await SongBookmark.destroy({ where: { songId: activeSongId }, transaction })
      await SongReport.destroy({ where: { songId: activeSongId }, transaction })
      await SongExploration.destroy({ where: { songId: activeSongId }, transaction })
      await AnalyticsEvent.destroy({ where: { songId: activeSongId }, transaction })
      await SongFolder.destroy({ where: { songId: activeSongId }, transaction })
      await FolderSongProposal.destroy({ where: { songId: activeSongId }, transaction })
      await Lesson.destroy({ where: { songId: activeSongId }, transaction })
      if (ModerationAction) {
        await ModerationAction.update({ songId: null }, { where: { songId: activeSongId }, transaction })
      }
      if (AuditLog) {
        await AuditLog.update({ songId: null }, { where: { songId: activeSongId }, transaction })
      }
      await GenerationJob.destroy({ where: { songId: activeSongId }, transaction })
    }

    if (activeJobId) {
      await GenerationJob.destroy({ where: { id: activeJobId }, transaction })
    }

    await scenario.update({ activeSongId: null, activeJobId: null }, { transaction })

    if (activeSongId) {
      await Song.destroy({ where: { id: activeSongId }, transaction })
    }
  })

  return { reset: true }
}

async function resetAllScenarios(creatorId = null) {
  const where = {
    [Op.or]: [
      { activeSongId: { [Op.ne]: null } },
      { activeJobId: { [Op.ne]: null } },
    ],
    ...(creatorId ? { creatorId } : {}),
  }
  const activeScenarios = await DemoScenario.findAll({ where })
  let resetCount = 0
  for (const scenario of activeScenarios) {
    const result = await resetScenarioRun(scenario)
    if (result.reset) resetCount++
  }
  return { resetCount }
}

async function replayDelay(ms) {
  if (process.env.NODE_ENV === 'test') return
  const override = Number(process.env.DEMO_REPLAY_STEP_MS)
  const delayMs = Number.isFinite(override) && override >= 0 ? override : ms
  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs))
  }
}

async function runDemoPhase1And2(jobId, scenario) {
  try {
    const job = await GenerationJob.findByPk(jobId)
    if (!job) return
    const song = await Song.findByPk(job.songId)
    if (!song) return

    const snapshot = scenario.snapshot || {}
    const songSnap = snapshot.song || {}
    const scenesSnap = Array.isArray(snapshot.scenes) ? snapshot.scenes : []

    await job.update({ status: 'PROCESSING', startedAt: new Date(), errorMessage: null })

    // Phase 1: Audio & Transcription replay
    await replayDelay(1400)
    const currentTheme = typeof song.theme === 'string' ? song.theme.trim().toLowerCase() : ''
    const shouldCopyTheme = !currentTheme || currentTheme === 'auto' || currentTheme === 'standard'
    await song.update({
      transcriptionSegments: Array.isArray(songSnap.transcriptionSegments) ? songSnap.transcriptionSegments : [],
      rawLyrics: songSnap.rawLyrics || song.rawLyrics || '',
      audioUrl: songSnap.audioUrl || song.audioUrl,
      audioFileName: songSnap.audioFileName || song.audioFileName,
      audioPublicId: songSnap.audioPublicId || song.audioPublicId,
      durationSecs: songSnap.durationSecs || song.durationSecs,
      ...(shouldCopyTheme && songSnap.theme ? { theme: songSnap.theme } : {}),
    })

    // Phase 2: Scene planning replay
    await replayDelay(1400)
    await SceneSegment.destroy({ where: { songId: song.id } })
    if (scenesSnap.length > 0) {
      await SceneSegment.bulkCreate(
        scenesSnap.map((seg) => ({
          songId: song.id,
          startTime: Number(seg.startTime || 0),
          endTime: Number(seg.endTime || 0),
          lyrics: seg.lyrics || null,
          visualPrompt: seg.visualPrompt || '',
          blocks: Array.isArray(seg.blocks) ? seg.blocks : [],
        }))
      )
    }

    await job.update({ status: 'AWAITING_REVIEW' })
  } catch (error) {
    console.error(`[DemoScenario] runDemoPhase1And2 error for job ${jobId}:`, error)
    const job = await GenerationJob.findByPk(jobId).catch(() => null)
    if (job) {
      await job.update({ status: 'FAILED', errorMessage: error.message || 'Demo replay failed.' }).catch(() => {})
    }
  }
}

async function runDemoPhase3To5(jobId, scenario) {
  try {
    const job = await GenerationJob.findByPk(jobId)
    if (!job) return
    const song = await Song.findByPk(job.songId)
    if (!song) return

    const snapshot = scenario.snapshot || {}
    const songSnap = snapshot.song || {}
    const scenesSnap = Array.isArray(snapshot.scenes) ? snapshot.scenes : []
    const fallbackFrameUrl = scenesSnap.find((s) => s.frames?.length > 0)?.frames?.[0]?.imageUrl || songSnap.coverImageUrl || null

    const segments = await SceneSegment.findAll({
      where: { songId: song.id },
      order: [['startTime', 'ASC']],
    })

    // Phase 3: Frame cloning in batches of 3 so progress counts up visibly
    const frameBatchSize = 3
    for (let i = 0; i < segments.length; i += frameBatchSize) {
      const batch = segments.slice(i, i + frameBatchSize)
      const recordsToCreate = []

      batch.forEach((seg, batchOffset) => {
        const idx = i + batchOffset
        let matchedSnap = scenesSnap[idx]
        if (!matchedSnap || !Array.isArray(matchedSnap.frames) || matchedSnap.frames.length === 0) {
          const segKey = normalizeCacheKey(seg.lyrics || '')
          if (segKey) {
            matchedSnap = scenesSnap.find((s) => normalizeCacheKey(s.lyrics || '') === segKey && s.frames?.length > 0)
          }
        }
        if (matchedSnap?.frames?.length > 0) {
          for (const frame of matchedSnap.frames) {
            recordsToCreate.push({
              sceneSegmentId: seg.id,
              imageUrl: frame.imageUrl,
              frameOrder: frame.frameOrder ?? 0,
            })
          }
        } else if (fallbackFrameUrl) {
          recordsToCreate.push({
            sceneSegmentId: seg.id,
            imageUrl: fallbackFrameUrl,
            frameOrder: 0,
          })
        }
      })

      if (recordsToCreate.length > 0) {
        await GeneratedFrame.bulkCreate(recordsToCreate)
      }
      if (i + frameBatchSize < segments.length) {
        await replayDelay(400)
      }
    }

    // Phase 4: Video attachment replay
    await replayDelay(1000)
    if (songSnap.videoUrl) {
      await song.update({
        videoUrl: songSnap.videoUrl,
        videoPublicId: songSnap.videoPublicId || null,
      })
    }

    // Phase 5: Cover, article, trivia, and instruments replay
    await replayDelay(900)
    await song.update({
      coverImageUrl: songSnap.coverImageUrl || fallbackFrameUrl,
      coverImagePublicId: songSnap.coverImagePublicId || null,
      description: songSnap.description || song.description,
      aiSummary: songSnap.aiSummary || null,
      sectionRecommendations: songSnap.sectionRecommendations || null,
      sectionRecommendationsConfirmedAt: songSnap.sectionRecommendationsConfirmedAt || null,
      ...(songSnap.videoAspectRatio ? { videoAspectRatio: songSnap.videoAspectRatio } : {}),
      status: 'READY',
    })

    if (Array.isArray(snapshot.trivia) && snapshot.trivia.length > 0) {
      await TriviaQuestion.destroy({ where: { songId: song.id } })
      await TriviaQuestion.bulkCreate(
        snapshot.trivia.map((t) => ({
          songId: song.id,
          prompt: t.prompt,
          type: t.type || 'MULTIPLE_CHOICE',
          options: Array.isArray(t.options) ? t.options : [],
          correctAnswer: t.correctAnswer,
        }))
      )
    }

    if (Array.isArray(snapshot.instrumentIds) && snapshot.instrumentIds.length > 0) {
      await SongInstrument.destroy({ where: { songId: song.id } })
      await SongInstrument.bulkCreate(
        snapshot.instrumentIds.map((instrumentId) => ({
          songId: song.id,
          instrumentId,
        }))
      )
    }

    await job.update({ status: 'COMPLETED', errorMessage: null, completedAt: new Date() })
  } catch (error) {
    console.error(`[DemoScenario] runDemoPhase3To5 error for job ${jobId}:`, error)
    const job = await GenerationJob.findByPk(jobId).catch(() => null)
    if (job) {
      await job.update({ status: 'FAILED', errorMessage: error.message || 'Demo replay failed.' }).catch(() => {})
    }
  }
}

function matchAssistantPreset(scenario, { command, scenes }) {
  const presets = Array.isArray(scenario?.assistantPresets) ? scenario.assistantPresets : []
  const normalizedCommand = String(command || '').toLowerCase().trim()
  if (!normalizedCommand || presets.length === 0 || !Array.isArray(scenes) || scenes.length === 0) {
    return null
  }

  for (const preset of presets) {
    const tokens = String(preset.matchText || '')
      .split(/[|,]/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)

    if (tokens.some((token) => normalizedCommand.includes(token))) {
      const targetIndex = Math.max(0, Math.min(scenes.length - 1, Number(preset.sceneNumber || 1) - 1))
      const targetScene = scenes[targetIndex]
      const targetIds = [targetScene.id]

      if (preset.action === 'PROPAGATE_CHORUS') {
        const key = normalizeCacheKey(targetScene.lyrics || '')
        if (key) {
          for (const scene of scenes) {
            if (scene.id !== targetScene.id && normalizeCacheKey(scene.lyrics || '') === key) {
              targetIds.push(scene.id)
            }
          }
        }
      }

      return {
        preset,
        patch: {
          action: preset.action === 'PROPAGATE_CHORUS' ? 'PROPAGATE_CHORUS' : 'UPDATE_PROMPT',
          targetSceneSegmentIds: targetIds,
          newPrompt: preset.newPrompt,
          newLyrics: null,
          explanation: preset.explanation || 'Updated scene visuals to match your prompt.',
        },
      }
    }
  }

  return null
}

function matchPresetImageForEdit(scenario, { visualPrompt }) {
  const presets = Array.isArray(scenario?.assistantPresets) ? scenario.assistantPresets : []
  const target = String(visualPrompt || '').trim().toLowerCase()
  if (!target || presets.length === 0) return null

  const matched = presets.find(
    (preset) =>
      preset.preGeneratedImageUrl &&
      String(preset.newPrompt || '').trim().toLowerCase() === target
  )
  if (!matched) return null

  return {
    imageUrl: matched.preGeneratedImageUrl,
    preExportedVideoUrl: matched.preExportedVideoUrl || null,
  }
}

async function addAssistantPreset(scenario, payload = {}) {
  const sceneNumber = Number(payload.sceneNumber)
  const matchText = String(payload.matchText || '').trim()
  const newPrompt = String(payload.newPrompt || '').trim()
  const action = payload.action === 'PROPAGATE_CHORUS' ? 'PROPAGATE_CHORUS' : 'UPDATE_PROMPT'
  const explanation = String(payload.explanation || '').trim() || 'Updated scene visuals to match your prompt.'
  const preExportedVideoUrl = payload.preExportedVideoUrl ? String(payload.preExportedVideoUrl).trim() : null

  if (!Number.isInteger(sceneNumber) || sceneNumber < 1) {
    throw httpError('sceneNumber must be a positive integer.', 400)
  }
  if (!matchText) throw httpError('matchText is required.', 400)
  if (!newPrompt) throw httpError('newPrompt is required.', 400)

  let preGeneratedImageUrl = payload.preGeneratedImageUrl ? String(payload.preGeneratedImageUrl).trim() : null
  if (payload.generateImage && !preGeneratedImageUrl) {
    preGeneratedImageUrl = await generateSingleFrame(newPrompt)
  }

  const existing = Array.isArray(scenario.assistantPresets) ? scenario.assistantPresets : []
  const preset = {
    id: crypto.randomUUID(),
    sceneNumber,
    matchText,
    action,
    newPrompt,
    explanation,
    preGeneratedImageUrl,
    preExportedVideoUrl,
  }

  scenario.assistantPresets = [...existing, preset]
  scenario.changed('assistantPresets', true)
  await scenario.save()
  return serializeScenarioSummary(scenario)
}

async function removeAssistantPreset(scenario, presetId) {
  const existing = Array.isArray(scenario.assistantPresets) ? scenario.assistantPresets : []
  scenario.assistantPresets = existing.filter((p) => p.id !== presetId)
  scenario.changed('assistantPresets', true)
  await scenario.save()
  return serializeScenarioSummary(scenario)
}

async function cloneDemoBeatmap(scenario, song, difficulty) {
  const snap = scenario?.snapshot?.beatmaps?.[difficulty]
  if (!snap) return null

  await replayDelay(700)
  const maximumVersion = await RhythmBeatmap.max('version', {
    where: { songId: song.id, difficulty },
  })

  return sequelize.transaction(async (transaction) => {
    await RhythmBeatmap.destroy({
      where: { songId: song.id, difficulty, status: { [Op.in]: ['DRAFT', 'FAILED'] } },
      transaction,
    })
    return RhythmBeatmap.create({
      songId: song.id,
      difficulty,
      version: Number(maximumVersion || 0) + 1,
      bpm: snap.bpm === null || snap.bpm === undefined ? null : Number(snap.bpm),
      offsetMs: snap.offsetMs || 0,
      durationMs: snap.durationMs || Math.round(Number(song.durationSecs || 0) * 1000),
      notes: Array.isArray(snap.notes) ? snap.notes : [],
      generationSource: snap.generationSource || 'AI',
      isOriginalPace: Boolean(snap.isOriginalPace),
      status: 'DRAFT',
      generatedAt: new Date(),
      errorMessage: null,
    }, { transaction })
  })
}

async function cloneDemoKineticLyrics(scenario, song) {
  const snap = scenario?.snapshot?.song?.rhythmKineticLyrics
  if (!snap || typeof snap !== 'object') return null

  await replayDelay(350)
  const cloned = {
    ...snap,
    generatedAt: new Date().toISOString(),
  }
  await song.update({ rhythmKineticLyrics: cloned })
  return cloned
}

async function filterDeletableAssetsForSong(songId, assets) {
  if (!Array.isArray(assets) || assets.length === 0) return []
  const scenarios = await DemoScenario.findAll({
    attributes: ['id', 'sourceSongId', 'activeSongId', 'snapshot', 'assistantPresets'],
  })
  if (scenarios.length === 0) return assets

  if (songId && scenarios.some((s) => s.sourceSongId === songId || s.activeSongId === songId)) {
    return []
  }

  const protectedPublicIds = new Set()
  const protectedUrls = []

  const addPublicId = (value) => {
    if (typeof value === 'string' && value.trim()) {
      protectedPublicIds.add(value.trim())
    }
  }
  const addUrl = (value) => {
    if (typeof value === 'string' && value.trim()) {
      protectedUrls.push(value.trim())
    }
  }

  for (const scenario of scenarios) {
    const snapshot = scenario.snapshot || {}
    const songSnap = snapshot.song || {}
    addPublicId(songSnap.audioPublicId)
    addPublicId(songSnap.videoPublicId)
    addPublicId(songSnap.coverImagePublicId)
    addUrl(songSnap.audioUrl)
    addUrl(songSnap.videoUrl)
    addUrl(songSnap.coverImageUrl)

    const scenes = Array.isArray(snapshot.scenes) ? snapshot.scenes : []
    for (const scene of scenes) {
      const frames = Array.isArray(scene?.frames) ? scene.frames : []
      for (const frame of frames) {
        addUrl(frame?.imageUrl)
      }
    }

    const presets = Array.isArray(scenario.assistantPresets) ? scenario.assistantPresets : []
    for (const preset of presets) {
      addUrl(preset?.preGeneratedImageUrl)
      addUrl(preset?.preExportedVideoUrl)
    }
  }

  return assets.filter(([publicId]) => (
    Boolean(publicId)
    && !protectedPublicIds.has(publicId)
    && !protectedUrls.some((url) => url.includes(publicId))
  ))
}

async function clearDemoScenarioLinksForSong(songId) {
  if (!songId) return
  await DemoScenario.update(
    { activeSongId: null, activeJobId: null },
    { where: { activeSongId: songId } }
  )
  await DemoScenario.update(
    { sourceSongId: null },
    { where: { sourceSongId: songId } }
  )
}

module.exports = {
  normalizeTriggerUrl,
  findScenarioByTriggerUrl,
  findScenarioByActiveSongId,
  findScenarioByActiveJobId,
  serializeScenarioSummary,
  captureSongAsScenario,
  resetScenarioRun,
  resetAllScenarios,
  filterDeletableAssetsForSong,
  clearDemoScenarioLinksForSong,
  replayDelay,
  runDemoPhase1And2,
  runDemoPhase3To5,
  matchAssistantPreset,
  matchPresetImageForEdit,
  addAssistantPreset,
  removeAssistantPreset,
  cloneDemoBeatmap,
  cloneDemoKineticLyrics,
}
