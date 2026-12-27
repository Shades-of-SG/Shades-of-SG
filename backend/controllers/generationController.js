const fs = require('fs').promises
const path = require('path')
const { GenerationJob, Song, SceneSegment, GeneratedFrame } = require('../models')
const { generateScenePlan } = require('../services/aiScenePlanner')
const { generateSongCurationDetails } = require('../services/aiCurationPlanner')
const { generateFrames, generateSingleFrame, normalizeCacheKey } = require('../services/frameGenerator')
const { assembleVideo } = require('../services/videoAssembler')
const aiStorageService = require('../services/aiStorageService')
const { extractAudioFromYouTube, downloadMediaFromUrl, validateYoutubeUrl } = require('../services/audioExtractionService')
const { analyzeAudioEnergy } = require('../services/audioEnergyService')
const { transcribeMediaBuffer, syncSongTranscriptionSegments, generateFallbackSegmentsFromLyrics } = require('../services/transcriptionService')
const { requestOpenAiJson } = require('../services/openaiJsonService')
const { resolveVisualStyle, normalizeScenePacing, normalizeVideoAspectRatio } = require('../config/visualStyles')
const {
  findScenarioByTriggerUrl,
  findScenarioByActiveSongId,
  findScenarioByActiveJobId,
  clearDemoScenarioLinksForSong,
  replayDelay,
  runDemoPhase1And2,
  runDemoPhase3To5,
  matchAssistantPreset,
  matchPresetImageForEdit,
} = require('../services/demoScenarioService')
const {
  isInstrumentalPlaceholderText,
  isPlaceholderLyric,
  normalizeBlocks,
  normalizeBlockWords,
  parseJsonArray,
  propagateChorusBlocks,
} = require('../utils/sceneBlocks')
const { hasSongLanguages, resolveDetectedLanguages } = require('../utils/songLanguages')

const activePipelineJobs = new Map()
const jobGenerationOptions = new Map()
const cancelledJobs = new Set()

const completeGeneration = async (jobId) => {
  const job = await GenerationJob.findByPk(jobId)
  if (!job) throw new Error(`Job ${jobId} not found in database.`)
  const song = await Song.findByPk(job.songId)
  if (!song) throw new Error(`Song ${job.songId} not found in database.`)
  if (job.status !== 'PROCESSING' || song.status !== 'GENERATING') {
    throw new Error('Generation was stopped because the creator selected a finished uploaded video.')
  }
  if (!song.videoUrl) throw new Error('Generation cannot complete without a video URL.')

  // Cover Image Fallback: If coverImageUrl is empty, pick the first generated frame from the first SceneSegment
  let coverImageUrl = song.coverImageUrl
  if (!coverImageUrl) {
    const firstSegment = await SceneSegment.findOne({
      where: { songId: song.id },
      order: [['startTime', 'ASC']],
      include: [{
        model: GeneratedFrame,
        as: 'generatedFrames',
        separate: true,
        order: [['frameOrder', 'ASC']],
      }],
    })
    const firstFrameUrl = firstSegment?.generatedFrames?.[0]?.imageUrl
    if (firstFrameUrl) {
      coverImageUrl = firstFrameUrl
    }
  }

  await job.update({ status: 'COMPLETED', errorMessage: null, completedAt: new Date() })
  await song.update({ status: 'READY', ...(coverImageUrl ? { coverImageUrl } : {}) })
  return { job, song }
}

const assertGenerationIsActive = async (jobId) => {
  if (cancelledJobs.has(jobId)) {
    const err = new Error('Generation stopped by creator.')
    err.isCancelled = true
    throw err
  }
  const job = await GenerationJob.findByPk(jobId)
  const song = job ? await Song.findByPk(job.songId) : null
  if (!job || !song || job.status !== 'PROCESSING' || song.status !== 'GENERATING') {
    if (job?.errorMessage === 'Generation stopped by creator.') {
      const err = new Error('Generation stopped by creator.')
      err.isCancelled = true
      throw err
    }
    throw new Error('Generation was stopped because the creator selected a finished uploaded video.')
  }
}

const failGeneration = async (jobId, error) => {
  const job = await GenerationJob.findByPk(jobId)
  if (!job) return null
  if (!(error?.isCancelled && job.status === 'FAILED')) {
    await job.update({ status: 'FAILED', errorMessage: error?.message || String(error || 'Generation failed.') })
  }
  const song = await Song.findByPk(job.songId)
  if (song?.status === 'GENERATING') await song.update({ status: song.videoUrl ? 'READY' : 'DRAFT' })
  return { job, song }
}

const usePlaceholderVideo = async (songId) => {
  const placeholderVideoUrl = process.env.PLACEHOLDER_VIDEO_URL?.trim()
  if (!placeholderVideoUrl) return false
  const song = await Song.findByPk(songId)
  if (!song) throw new Error(`Song ${songId} not found in database.`)
  await song.update({ videoUrl: placeholderVideoUrl, videoPublicId: null })
  return true
}

// ==========================================
// Phase 5: The Cleanup Utility
// ==========================================
const cleanupJobFiles = async (jobId) => {
  const tempDir = path.join(__dirname, '../storage/temp')
  const filesToDelete = [
    `audio_${jobId}.mp3`,
    `${jobId}.srt`,
    `concat_${jobId}.txt`,
    `${jobId}_final.mp4`,
    `${jobId}_audio.mp3`,
    `${jobId}_subs.srt`,
  ]

  console.log(`[Cleanup] Sweeping temp files for Job ${jobId}...`)

  // Try deleting the main files
  await Promise.allSettled(
    filesToDelete.map(async (fileName) => {
      try {
        await fs.unlink(path.join(tempDir, fileName))
        console.log(`[Cleanup] Deleted: ${fileName}`)
      } catch (err) {
        if (err.code !== 'ENOENT')
          console.error(`[Cleanup] Failed to delete ${fileName}:`, err.message)
      }
    })
  )

  // Wipe out any generated frame images (e.g., img_<jobId>_0.jpg or <jobId>_frame_0.jpg)
  try {
    const allFiles = await fs.readdir(tempDir)
    const frameFiles = allFiles.filter(
      (file) =>
        (file.startsWith(`img_${jobId}_`)) ||
        (file.startsWith(`${jobId}_frame_`) && file.endsWith('.jpg'))
    )

    await Promise.allSettled(frameFiles.map((file) => fs.unlink(path.join(tempDir, file))))
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[Cleanup] Could not read temp directory:', err)
  }
}

// ==========================================
// The Express Controllers
// ==========================================

const startGeneration = async (req, res, next) => {
  try {
    const { songId, scenePacing, visualStyle, videoAspectRatio } = req.body

    if (!songId) {
      const error = new Error('Song ID is required.')
      error.statusCode = 400
      throw error
    }

    const song = await Song.findOne({ where: { id: songId, creatorId: req.authUserRecord.id } })
    if (!song) {
      const error = new Error('Song not found.')
      error.statusCode = 404
      throw error
    }

    if (!['DRAFT', 'READY'].includes(song.status)) {
      const error = new Error('Only DRAFT or READY songs can start generation.')
      error.statusCode = 409
      throw error
    }

    const missing = []
    if (!song.audioUrl && !song.sourceYoutubeUrl && !song.videoUrl) missing.push('audioUrl')
    if (!song.rawLyrics?.trim()) missing.push('rawLyrics')
    if (missing.length) {
      const error = new Error(`Song is missing generation requirements: ${missing.join(', ')}.`)
      error.statusCode = 400
      throw error
    }

    const activeJob = await GenerationJob.findOne({
      where: { songId, status: ['QUEUED', 'PROCESSING', 'AWAITING_REVIEW'] },
    })
    if (activeJob) {
      const error = new Error('This song already has an active generation job.')
      error.statusCode = 409
      throw error
    }

    const demoScenario = await findScenarioByActiveSongId(song.id)
      || (song.sourceYoutubeUrl ? await findScenarioByTriggerUrl(song.sourceYoutubeUrl) : null)

    if (!demoScenario && !song.audioUrl && !song.videoUrl && song.sourceYoutubeUrl) {
      validateYoutubeUrl(song.sourceYoutubeUrl)
    }

    let job
    try {
      job = await GenerationJob.create({ songId, status: 'QUEUED' })
    } catch (error) {
      if (error.name === 'SequelizeUniqueConstraintError') {
        error.statusCode = 409
        error.message = 'This song already has an active generation job.'
      }
      throw error
    }

    const normalizedPacing = normalizeScenePacing(scenePacing)
    const resolvedStyle = visualStyle ? resolveVisualStyle(visualStyle) : resolveVisualStyle(song.theme)
    const normalizedAspectRatio = normalizeVideoAspectRatio(videoAspectRatio, song.videoAspectRatio || '16:9')
    jobGenerationOptions.set(job.id, { scenePacing: normalizedPacing, visualStyle: resolvedStyle.key, videoAspectRatio: normalizedAspectRatio })

    if (demoScenario) {
      await demoScenario.update({ activeSongId: song.id, activeJobId: job.id })
    }

    await song.update({
      status: 'GENERATING',
      ...(visualStyle ? { theme: resolvedStyle.theme } : {}),
      ...(videoAspectRatio ? { videoAspectRatio: normalizedAspectRatio } : {}),
      ...(song.videoUrl === song.audioUrl ? { videoUrl: null, videoPublicId: null } : {})
    })
    cancelledJobs.delete(job.id)
    if (process.env.NODE_ENV !== 'test') {
      if (demoScenario) {
        runDemoPhase1And2(job.id, demoScenario).catch(console.error)
      } else {
        runGenerationPipeline(job.id).catch(console.error)
      }
    }

    return res.status(202).json({
      success: true,
      data: job,
      job,
    })
  } catch (error) {
    next(error)
  }
}

const getGenerationStatus = async (req, res, next) => {
  try {
    // Route param is :id (see aiGeneration.js), not :jobId
    const { id } = req.params

    const job = await GenerationJob.findOne({
      where: { id },
      include: [
        {
          model: Song,
          as: 'song',
          where: { creatorId: req.authUserRecord.id },
          include: [
            {
              model: SceneSegment,
              as: 'sceneSegments',
              separate: true,
              order: [['startTime', 'ASC']],
              include: [
                {
                  model: GeneratedFrame,
                  as: 'generatedFrames'
                }
              ]
            }
          ]
        }
      ],
    })

    if (!job) {
      const error = new Error('Generation job not found.')
      error.statusCode = 404
      throw error
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate')
    res.setHeader('Pragma', 'no-cache')
    res.setHeader('Expires', '0')

    return res.json({
      success: true,
      data: job,
    })
  } catch (error) {
    next(error)
  }
}

const getAllJobs = async (req, res, next) => {
  try {
    const jobs = await GenerationJob.findAll({
      include: [{
        model: Song,
        as: 'song',
        attributes: ['id', 'title', 'artist', 'creatorId'],
        where: { creatorId: req.authUserRecord.id },
      }],
      order: [['createdAt', 'DESC']],
    })

    return res.json({
      success: true,
      data: jobs,
    })
  } catch (error) {
    next(error)
  }
}

// ==========================================
// The Background Pipeline
// ==========================================

const runGenerationPipeline = async (jobId) => {
  console.log(`[Background Worker] Starting generation pipeline for Job ID: ${jobId}...`)

  if (activePipelineJobs.has(jobId)) {
    console.log(`[Background Worker] Job ${jobId} is already active in pipeline. Skipping duplicate invocation.`)
    return
  }
  activePipelineJobs.set(jobId, true)

  try {
    const job = await GenerationJob.findByPk(jobId)
    if (!job) throw new Error(`Job ${jobId} not found in database.`)

    const song = await Song.findByPk(job.songId)
    if (!song) throw new Error(`Song ${job.songId} not found.`)

    // Only set to PROCESSING if not already (retry case already sets it)
    if (job.status !== 'PROCESSING') {
      await job.update({ status: 'PROCESSING', startedAt: new Date(), errorMessage: null })
    }

    // ─── Phase 1: Audio & Lyric Extraction (skip if already done) ───
    const hasTranscription = song.transcriptionSegments && song.transcriptionSegments.length > 0
    const isKnownInstrumental = song.rawLyrics === '[Instrumental]' && Array.isArray(song.transcriptionSegments)
    const hasAudio = Boolean(song.audioUrl)
    let audioEnergyProfile = null

    if ((hasTranscription || isKnownInstrumental) && hasAudio) {
      console.log(`[Phase 1: Initialization] Skipped. Audio and transcription state already exist.`)
    } else if ((hasTranscription || isKnownInstrumental) && !hasAudio) {
      // Transcription exists but audio URL is missing — re-extract audio only (skip Whisper)
      console.log(`[Phase 1: Initialization] Re-extracting audio to recover missing audioUrl...`)
      const targetUrl = song.videoUrl || song.sourceYoutubeUrl || 'https://youtu.be/hYIOC3y0tmg'

      let extractedInfo;
      if (/(youtube\.com|youtu\.be)/i.test(targetUrl)) {
        extractedInfo = await extractAudioFromYouTube(targetUrl)
      } else {
        extractedInfo = await downloadMediaFromUrl(targetUrl, jobId)
      }

      try {
        audioEnergyProfile = await analyzeAudioEnergy(extractedInfo.filePath)
        const mediaBuffer = await fs.readFile(extractedInfo.filePath)
        console.log(`[Phase 1: Initialization] Uploading recovered audio to cloud storage...`)
        const uploaded = await aiStorageService.uploadAudioStream(mediaBuffer)
        const resolvedDuration = Number(song.durationSecs)
          || Number(uploaded?.duration)
          || (audioEnergyProfile?.durationSecs > 0 ? Math.round(audioEnergyProfile.durationSecs) : null)
        await song.update({
          audioUrl: uploaded.audioUrl,
          audioPublicId: uploaded.audioPublicId,
          ...(!song.durationSecs && resolvedDuration > 0 ? { durationSecs: resolvedDuration } : {}),
        })
        console.log(`[Phase 1: Initialization] Recovered audioUrl: ${uploaded.audioUrl}`)
      } finally {
        await extractedInfo.cleanup()
      }
    } else {
      console.log(`[Phase 1: Initialization] Audio & Lyric Extraction...`)
      const targetUrl = song.videoUrl || song.audioUrl || song.sourceYoutubeUrl || 'https://youtu.be/hYIOC3y0tmg'

      let extractedInfo;
      if (/(youtube\.com|youtu\.be)/i.test(targetUrl)) {
        console.log(`[Phase 1: Initialization] Extracting YouTube audio from ${targetUrl}...`)
        extractedInfo = await extractAudioFromYouTube(targetUrl)
      } else {
        console.log(`[Phase 1: Initialization] Downloading direct media from ${targetUrl}...`)
        extractedInfo = await downloadMediaFromUrl(targetUrl, jobId)
      }

      try {
        audioEnergyProfile = await analyzeAudioEnergy(extractedInfo.filePath)
        const mediaBuffer = await fs.readFile(extractedInfo.filePath)

        // Upload audio to cloud storage FIRST so audioUrl is always persisted
        console.log(`[Phase 1: Initialization] Uploading audio to cloud storage...`)
        const uploaded = await aiStorageService.uploadAudioStream(mediaBuffer)
        const resolvedDuration = Number(song.durationSecs)
          || Number(uploaded?.duration)
          || (audioEnergyProfile?.durationSecs > 0 ? Math.round(audioEnergyProfile.durationSecs) : null)
        await song.update({
          audioUrl: uploaded.audioUrl,
          audioPublicId: uploaded.audioPublicId,
          ...(!song.durationSecs && resolvedDuration > 0 ? { durationSecs: resolvedDuration } : {}),
        })
        console.log(`[Phase 1: Initialization] Saved audioUrl: ${uploaded.audioUrl}`)

        console.log(`[Phase 1: Initialization] Transcribing audio via Whisper API...`)
        let transcriptionSegments = []
        let extractedLyrics = ''
        let detectedLanguageResult = null
        let treatedAsInstrumental = false
        const existingLyrics = (song.rawLyrics || song.lyrics || '').trim()
        const hasRealLyrics = Boolean(existingLyrics && !isInstrumentalPlaceholderText(existingLyrics))

        try {
          const transcription = await transcribeMediaBuffer({
            fileName: extractedInfo.fileName,
            maxDurationSecs: Number(song.durationSecs) || Number(uploaded?.duration) || (audioEnergyProfile?.durationSecs > 0 ? audioEnergyProfile.durationSecs : null),
            mediaBuffer,
            mimeType: extractedInfo.mimeType,
            referenceLyrics: hasRealLyrics ? existingLyrics : null,
          })
          transcriptionSegments = transcription.segments || []
          extractedLyrics = transcriptionSegments.map(s => s.text || s.lyrics).filter(Boolean).join('\n')
          if (transcriptionSegments.length === 0 && !hasRealLyrics) {
            treatedAsInstrumental = true
          } else {
            const providedLanguages = Array.isArray(transcription.detectedLanguages) ? transcription.detectedLanguages : []
            const providedOtherLanguages = Array.isArray(transcription.detectedOtherLanguages) ? transcription.detectedOtherLanguages : []
            if (providedLanguages.length > 0 || providedOtherLanguages.length > 0) {
              detectedLanguageResult = {
                languages: providedLanguages,
                otherLanguages: providedOtherLanguages,
                rawLanguage: transcription.detectedLanguage || providedLanguages[0] || providedOtherLanguages[0] || null,
              }
            } else {
              detectedLanguageResult = resolveDetectedLanguages({
                whisperLanguage: transcription.detectedLanguage,
                lyrics: extractedLyrics,
              })
            }
            if (transcription.alignment) {
              console.log(`[Phase 1: Initialization] Saved ${transcriptionSegments.length} aligned reference-lyric segments (${transcription.alignment.matchedRefWords}/${transcription.alignment.totalRefWords} words matched, mode=${transcription.alignment.mode}).`)
            } else {
              console.log(`[Phase 1: Initialization] Saved ${transcriptionSegments.length} segments via Whisper API.`)
            }
          }
        } catch (whisperErr) {
          console.warn(`[Phase 1 Warning] Whisper transcription warning: ${whisperErr.message}.`)
          const isNoVocalsError = whisperErr.status === 422 || /no usable vocals/i.test(String(whisperErr.message || ''))
          if (hasRealLyrics) {
            console.log(`[Phase 1 Fallback] Generating timed transcription segments from existing song lyrics...`)
            transcriptionSegments = generateFallbackSegmentsFromLyrics(existingLyrics, resolvedDuration || 30)
            extractedLyrics = existingLyrics
            detectedLanguageResult = resolveDetectedLanguages({ lyrics: extractedLyrics })
          } else if (isNoVocalsError) {
            treatedAsInstrumental = true
          } else {
            throw whisperErr
          }
        }

        if (treatedAsInstrumental) {
          console.log(`[Phase 1: Initialization] No usable vocals detected — treating song ${song.id} as instrumental.`)
          await song.update({
            transcriptionSegments: [],
            rawLyrics: '[Instrumental]',
            lyrics: '[Instrumental]',
          })
        } else {
          await song.reload()
          const shouldSetLanguage = !hasSongLanguages(song)
            && detectedLanguageResult
            && (detectedLanguageResult.languages.length > 0 || detectedLanguageResult.otherLanguages.length > 0)
          await song.update({
            transcriptionSegments,
            ...(extractedLyrics ? {
              lyrics: extractedLyrics,
              rawLyrics: hasRealLyrics ? existingLyrics : extractedLyrics,
            } : {}),
            ...(shouldSetLanguage ? {
              languages: detectedLanguageResult.languages,
              otherLanguages: detectedLanguageResult.otherLanguages,
              ...(!song.language && detectedLanguageResult.rawLanguage ? { language: detectedLanguageResult.rawLanguage } : {}),
            } : {}),
          })
        }
      } finally {
        await extractedInfo.cleanup()
      }
    }
    await assertGenerationIsActive(jobId)

    // ─── Phase 2: Scene Planning (skip if valid scenes already exist) ───
    const existingSegments = await SceneSegment.findAll({ where: { songId: job.songId } })
    if (existingSegments.length > 0) {
      console.log(`[Phase 2] Skipped. ${existingSegments.length} SceneSegments already exist.`)
    } else {
      console.log(`[Phase 2] Generating Scene Plan...`)
      const genOptions = jobGenerationOptions.get(jobId) || {}
      await generateScenePlan(jobId, job.songId, {
        ...genOptions,
        ...(audioEnergyProfile ? { audioEnergyProfile } : {}),
      })
    }
    jobGenerationOptions.delete(jobId)
    await assertGenerationIsActive(jobId)

    // ─── Pipeline Pause: Await Creator Review ───
    console.log(`[Phase 2 → Pause] Scene plan ready. Setting status to AWAITING_REVIEW for Job ${jobId}.`)
    await job.update({ status: 'AWAITING_REVIEW' })
    activePipelineJobs.delete(jobId)
    return

  } catch (error) {
    console.error(`[Generation Pipeline Error] Job ${jobId}:`, error)
    jobGenerationOptions.delete(jobId)
    activePipelineJobs.delete(jobId)

    // ERROR BOUNDARY
    try {
      if (jobId) {
        await failGeneration(jobId, error)
        await cleanupJobFiles(jobId)
      }
    } catch (fallbackError) {
      console.error(`[Fallback Failure] Job ${jobId}:`, fallbackError)
    }
  }
}

// ==========================================
// Phases 3-5: Resumed after scene confirmation
// ==========================================

const resumeFromPhase3 = async (jobId) => {
  console.log(`[Background Worker] Resuming pipeline from Phase 3 for Job ID: ${jobId}...`)

  if (activePipelineJobs.has(jobId)) {
    console.log(`[Background Worker] Job ${jobId} is already active in pipeline. Skipping duplicate invocation.`)
    return
  }
  activePipelineJobs.set(jobId, true)

  try {
    const job = await GenerationJob.findByPk(jobId)
    if (!job) throw new Error(`Job ${jobId} not found in database.`)

    // ─── Phase 3: Frame Generation (skip if all segments have frames) ───
    const allSegments = await SceneSegment.findAll({
      where: { songId: job.songId },
      include: [{ model: GeneratedFrame, as: 'generatedFrames' }],
    })
    const allSegmentsHaveFrames = allSegments.length > 0 && allSegments.every(
      (seg) => seg.imageUrl || (seg.generatedFrames && seg.generatedFrames.length > 0)
    )
    if (allSegmentsHaveFrames) {
      console.log(`[Phase 3] Skipped. All ${allSegments.length} segments already have frames/images.`)
    } else {
      console.log(`[Phase 3] Generating Image Frames...`)
      await generateFrames(jobId, job.songId)
    }
    await assertGenerationIsActive(jobId)

    // ─── Phase 4: Video Assembly ───
    console.log(`[Phase 4] Assembling Video with FFmpeg...`)
    try {
      await assembleVideo(jobId, job.songId)
    } catch (videoError) {
      console.warn(`[Phase 4 Warning] Video assembly failed for Job ${jobId}: ${videoError.message}. Falling back to placeholder video.`)
      await usePlaceholderVideo(job.songId)
    }
    await assertGenerationIsActive(jobId)

    // ─── Phase 5: Cultural Summary, Trivia, & Instruments ───
    console.log(`[Phase 5] Generating Cultural Summary, Trivia, & Instrument Matches...`)
    try {
      await generateSongCurationDetails(job.songId)
      console.log(`[Phase 5] Curation details generated successfully for Song ID: ${job.songId}`)
    } catch (curationError) {
      console.error(`[Phase 5 Warning] Failed to generate curation details for Song ID ${job.songId}:`, curationError.message)
    }
    await assertGenerationIsActive(jobId)

    await completeGeneration(job.id)

    // Run Cleanup on successful completion
    await cleanupJobFiles(jobId)
    console.log(`[Background Worker] Pipeline COMPLETED successfully for Job ID: ${jobId}`)
  } catch (error) {
    console.error(`[Resume Pipeline Error] Job ${jobId}:`, error)

    try {
      if (jobId) {
        await failGeneration(jobId, error)
        await cleanupJobFiles(jobId)
      }
    } catch (fallbackError) {
      console.error(`[Fallback Failure] Job ${jobId}:`, fallbackError)
    }
  } finally {
    activePipelineJobs.delete(jobId)
  }
}

const retryGeneration = async (req, res, next) => {
  try {
    const { jobId } = req.params

    const job = await GenerationJob.findOne({
      where: { id: jobId },
      include: [{
        model: Song,
        as: 'song',
        attributes: ['id', 'creatorId', 'status'],
        where: { creatorId: req.authUserRecord.id },
      }],
    })

    if (!job) {
      const error = new Error('Generation job not found.')
      error.statusCode = 404
      throw error
    }

    if (job.status !== 'FAILED') {
      const error = new Error('Only FAILED jobs can be retried.')
      error.statusCode = 409
      throw error
    }

    // Reset job for retry
    await job.update({ status: 'PROCESSING', errorMessage: null, startedAt: new Date() })

    // Ensure song is in GENERATING state
    const song = await Song.findByPk(job.songId)
    if (song && !['GENERATING'].includes(song.status)) {
      await song.update({
        status: 'GENERATING',
        ...(song.videoUrl === song.audioUrl ? { videoUrl: null, videoPublicId: null } : {})
      })
    }

    // Clear cancellation lock and fire pipeline in background
    cancelledJobs.delete(job.id)
    if (process.env.NODE_ENV !== 'test') runGenerationPipeline(job.id).catch(console.error)

    return res.json({
      success: true,
      message: 'Pipeline resumed.',
      data: job,
    })
  } catch (error) {
    next(error)
  }
}

const cancelGeneration = async (req, res, next) => {
  try {
    const { jobId } = req.params

    const job = await GenerationJob.findOne({
      where: { id: jobId },
      include: [{
        model: Song,
        as: 'song',
        attributes: ['id', 'creatorId', 'status', 'videoUrl'],
        where: { creatorId: req.authUserRecord.id },
      }],
    })

    if (!job) {
      const error = new Error('Generation job not found.')
      error.statusCode = 404
      throw error
    }

    if (!['QUEUED', 'PROCESSING'].includes(job.status)) {
      const error = new Error('Only queued or processing jobs can be stopped.')
      error.statusCode = 409
      throw error
    }

    cancelledJobs.add(job.id)
    activePipelineJobs.delete(job.id)
    jobGenerationOptions.delete(job.id)

    await job.update({ status: 'FAILED', errorMessage: 'Generation stopped by creator.' })

    if (job.song?.status === 'GENERATING') {
      await Song.update(
        { status: job.song.videoUrl ? 'READY' : 'DRAFT' },
        { where: { id: job.songId } },
      )
    }

    return res.json({
      success: true,
      message: 'Generation stopped.',
      data: job,
    })
  } catch (error) {
    next(error)
  }
}

const exportVideo = async (req, res, next) => {
  try {
    const { jobId } = req.params;
    const { burnCaptions = true } = req.body || {};
    const shouldBurnCaptions = Boolean(burnCaptions);
    const job = await GenerationJob.findOne({
      where: { id: jobId },
      include: [{
        model: Song,
        as: 'song',
        attributes: ['id', 'creatorId', 'videoUrl'],
        where: { creatorId: req.authUserRecord.id },
      }],
    });
    if (!job) {
      return res.status(404).json({ success: false, message: 'Job not found' });
    }

    const demoScenario = await findScenarioByActiveJobId(jobId);
    if (demoScenario) {
      await job.update({ status: 'PROCESSING', errorMessage: null, startedAt: new Date() });
      await replayDelay(800);
      const presetVideo = (Array.isArray(demoScenario.assistantPresets) ? demoScenario.assistantPresets : [])
        .find((p) => p.preExportedVideoUrl)?.preExportedVideoUrl || null;
      const finalVideoUrl = presetVideo || job.song?.videoUrl || demoScenario.snapshot?.song?.videoUrl || null;
      if (finalVideoUrl) {
        await Song.update({ videoUrl: finalVideoUrl, status: 'READY' }, { where: { id: job.songId } });
      }
      await job.update({ status: 'COMPLETED', completedAt: new Date() });
      await job.reload();
      return res.status(200).json({
        success: true,
        message: 'Export completed',
        data: job,
        videoUrl: finalVideoUrl,
        demoPresetMatched: true,
      });
    }

    const previousStatus = job.status;
    // Set job back to in progress so the frontend sees it compiling
    await job.update({ status: 'PROCESSING', errorMessage: null, startedAt: new Date() });

    // Wait for the video compilation to finish
    let assembleResult;
    try {
      assembleResult = await assembleVideo(jobId, job.songId, {
        burnCaptions: shouldBurnCaptions,
        persistVideoUrl: !shouldBurnCaptions,
        allowCompleted: true,
        mutateJobStatus: false,
      });
    } catch (err) {
      // Safely revert the job status so it doesn't get stuck in PROCESSING or flip to FAILED
      await job.update({ status: previousStatus === 'PROCESSING' ? 'COMPLETED' : previousStatus });
      throw err;
    }

    if (!shouldBurnCaptions) {
      await Song.update({ videoUrl: assembleResult.videoUrl, status: 'READY' }, { where: { id: job.songId } });
    }
    await job.update({ status: 'COMPLETED', completedAt: new Date() });
    await job.reload();

    return res.status(200).json({
      success: true,
      message: 'Export completed',
      data: job,
      videoUrl: assembleResult.videoUrl,
      burnCaptions: shouldBurnCaptions,
    });
  } catch (error) {
    next(error);
  }
}

const deleteJob = async (req, res, next) => {
  try {
    const { id } = req.params

    const job = await GenerationJob.findOne({
      where: { id },
      include: [{
        model: Song,
        as: 'song',
        attributes: ['id', 'creatorId'],
        where: { creatorId: req.authUserRecord.id },
      }],
    })

    if (!job) {
      const error = new Error('Generation job not found.')
      error.statusCode = 404
      throw error
    }

    if (job.status === 'PROCESSING') {
      const error = new Error('Cannot delete a job that is currently processing.')
      error.statusCode = 409
      throw error
    }

    // Cascade: delete generated frames, then scene segments, then the job itself, then the song
    const segments = await SceneSegment.findAll({ where: { songId: job.songId } })
    const segmentIds = segments.map((s) => s.id)

    if (segmentIds.length > 0) {
      await GeneratedFrame.destroy({ where: { sceneSegmentId: segmentIds } })
    }
    await SceneSegment.destroy({ where: { songId: job.songId } })
    
    // Save songId before destroying the job
    const songIdToDelete = job.songId
    jobGenerationOptions.delete(id)
    const linkedScenario = await findScenarioByActiveJobId(id)
    if (linkedScenario) {
      await linkedScenario.update({ activeSongId: null, activeJobId: null })
    }
    await job.destroy()
    
    // Finally, delete the orphaned song record
    if (songIdToDelete) {
      await clearDemoScenarioLinksForSong(songIdToDelete)
      await Song.destroy({ where: { id: songIdToDelete } })
    }

    // Clean up any leftover temp files
    await cleanupJobFiles(id)

    return res.json({ success: true, message: 'Job deleted.' })
  } catch (error) {
    next(error)
  }
}

const regenerateFrame = async (req, res, next) => {
  try {
    const { frameId } = req.params;
    const { userFeedback } = req.body;

    const frame = await GeneratedFrame.findByPk(frameId, {
      include: [{ model: SceneSegment, as: 'sceneSegment' }]
    });

    if (!frame) return res.status(404).json({ success: false, message: 'Frame not found' });

    const segment = frame.sceneSegment;
    if (!segment) return res.status(404).json({ success: false, message: 'SceneSegment not found' });

    let prompt = segment.visualPrompt || "Cinematic scene";
    if (userFeedback && userFeedback.trim()) {
      prompt = `${prompt}. User instructions to modify this scene: ${userFeedback}`;
    }

    console.log(`[Regenerate] Generating high-quality frame for ${frameId}...`);
    const parentSong = segment.songId ? await Song.findByPk(segment.songId, { attributes: ['id', 'videoAspectRatio'] }) : null;
    const finalImageUrl = await generateSingleFrame(prompt, { aspectRatio: parentSong?.videoAspectRatio });

    frame.imageUrl = finalImageUrl;
    await frame.save();

    if (segment.songId) {
      await Song.update({ videoUrl: null }, { where: { id: segment.songId } });
    }

    return res.json({ success: true, data: frame });
  } catch (error) {
    console.error(`[Regenerate Error]:`, error);
    next(error);
  }
}

// ==========================================
// Scene Approval Endpoints
// ==========================================

const generatePromptForScene = async (song, lyrics) => {
  const style = resolveVisualStyle(song.theme)
  const themeLabel = style.theme && style.theme !== 'Auto' ? style.theme : 'Cinematic Music Video'
  const fallbackPrompt = `Cinematic music video scene${lyrics?.trim() ? ` depicting: "${lyrics.trim()}"` : ''}. Theme: ${themeLabel}, dramatic lighting, cohesive color palette, clean high-contrast composition, zero embedded text.${style.promptGuidance ? ` Style direction: ${style.promptGuidance}` : ''}`

  if (!process.env.OPENAI_API_KEY) {
    return fallbackPrompt
  }

  try {
    const systemPrompt = `You are an expert music video creative director.
Given the song's metadata, visual theme, and lyrics, generate a single detailed visual prompt suitable for image generation.
${style.promptGuidance ? `Style rubric: ${style.promptGuidance}` : ''}
Ensure clean high-contrast composition with zero embedded text, subtitles, or watermarks.
Return ONLY a JSON object: { "visualPrompt": "..." }`

    const userMessage = `Song Title: ${song.title}
Artist: ${song.artist || 'Unknown'}
Theme: ${themeLabel}
Lyrics to visualize:
${(lyrics || '').trim() || 'Instrumental segment'}`

    const parsed = await requestOpenAiJson({
      purpose: 'scene prompt generation',
      system: systemPrompt,
      user: userMessage,
      temperature: 0.7,
      maxTokens: 1024,
    })

    const prompt = parsed?.visualPrompt || parsed?.visual_prompt || ''
    if (prompt && typeof prompt === 'string' && prompt.trim()) {
      return prompt.trim()
    }
  } catch (err) {
    console.warn(`[confirmScenes] Auto-generating missing scene prompt fallback:`, err.message)
  }

  return fallbackPrompt
}

const confirmScenes = async (req, res, next) => {
  try {
    const { id } = req.params
    const { scenes, transcriptionSegments } = req.body

    if (!scenes || !Array.isArray(scenes) || scenes.length === 0) {
      const error = new Error('scenes array is required and must not be empty.')
      error.statusCode = 400
      throw error
    }

    // Fetch job and validate ownership
    const job = await GenerationJob.findOne({
      where: { id },
      include: [{
        model: Song,
        as: 'song',
        where: { creatorId: req.authUserRecord.id },
      }],
    })

    if (!job) {
      const error = new Error('Generation job not found.')
      error.statusCode = 404
      throw error
    }

    if (job.status !== 'AWAITING_REVIEW') {
      const error = new Error('This job is not awaiting scene review.')
      error.statusCode = 409
      throw error
    }

    const song = job.song
    const incomingSegments = parseJsonArray(transcriptionSegments)
      .map((seg, idx) => {
        const start = Number(seg?.start ?? seg?.startTime ?? 0)
        const end = Number(seg?.end ?? seg?.endTime ?? start)
        const text = String(seg?.text ?? seg?.lyrics ?? '').trim()
        const words = normalizeBlockWords(seg?.words, start, end)
        return {
          id: seg?.id || `seg_${idx}_${start}_${end}`,
          start: Number.isFinite(start) ? Number(Math.max(0, start).toFixed(2)) : 0,
          end: Number.isFinite(end) ? Number(Math.max(start, end).toFixed(2)) : 0,
          startTime: Number.isFinite(start) ? Number(Math.max(0, start).toFixed(2)) : 0,
          endTime: Number.isFinite(end) ? Number(Math.max(start, end).toFixed(2)) : 0,
          text,
          lyrics: text,
          ...(words.length > 0 ? { words } : {}),
        }
      })
      .filter((seg) => seg.text.length > 0)

    const existingSongSegments = parseJsonArray(song.transcriptionSegments)
    const fallbackPool = incomingSegments.length > 0 ? incomingSegments : existingSongSegments

    // Schema Alignment: Map camelCase/snake_case fields, preserve atomic blocks, and auto-fill missing prompts
    const mappedScenesRaw = await Promise.all(
      scenes.map(async (s) => {
        const startTime = Number((parseFloat(s.startTime ?? s.start_time ?? 0) || 0).toFixed(2))
        const rawEnd = parseFloat(s.endTime ?? s.end_time ?? startTime)
        const endTime = Number((Number.isFinite(rawEnd) ? Math.max(startTime, rawEnd) : startTime).toFixed(2))

        let blocks = normalizeBlocks(s.blocks, startTime, endTime)
        const rawLyricsInput = String(s.lyrics ?? s.text ?? '').trim()

        if (blocks.length === 0 && fallbackPool.length > 0 && !isPlaceholderLyric(rawLyricsInput)) {
          const overlapping = fallbackPool.filter((seg) => {
            const bStart = Number(seg?.start ?? seg?.startTime ?? 0)
            const bEnd = Number(seg?.end ?? seg?.endTime ?? bStart)
            return bStart < endTime && bEnd > startTime
          })
          blocks = normalizeBlocks(overlapping, startTime, endTime)
        }

        const isCompletelyEmpty =
          !rawLyricsInput &&
          blocks.length === 0 &&
          endTime <= startTime &&
          !(s.visualPrompt || s.visual_prompt || '').trim()

        if (isCompletelyEmpty) return null

        const derivedLyrics = blocks.length > 0
          ? blocks.map((b) => b.text).filter(Boolean).join('\n')
          : rawLyricsInput

        let visualPrompt = s.visualPrompt || s.visual_prompt
        if (!visualPrompt || !visualPrompt.trim()) {
          console.log(`[confirmScenes] Found scene with missing visual prompt. Auto-generating prompt on the fly...`)
          visualPrompt = await generatePromptForScene(song, derivedLyrics)
        }

        return {
          songId: job.songId,
          startTime,
          endTime,
          lyrics: derivedLyrics,
          visualPrompt: visualPrompt || '',
          blocks,
        }
      })
    )

    const mappedScenes = mappedScenesRaw.filter(Boolean)
    if (mappedScenes.length === 0) {
      const error = new Error('At least one valid scene is required.')
      error.statusCode = 400
      throw error
    }

    // Overwrite existing SceneSegment records with the user-approved scenes
    await SceneSegment.destroy({ where: { songId: job.songId } })
    await SceneSegment.bulkCreate(mappedScenes)

    // Update transcription segments if the creator edited them, then sync from SceneSegment.blocks
    if (incomingSegments.length > 0) {
      song.transcriptionSegments = incomingSegments
      song.changed('transcriptionSegments', true)
      await song.save()
    }

    const syncedSegments = await syncSongTranscriptionSegments(job.songId)

    // Compile full updated lyrics string from non-placeholder scenes or synced segments
    const compiledFromScenes = mappedScenes
      .map((s) => s.lyrics)
      .filter((text) => !isPlaceholderLyric(text))
      .join('\n')
    const compiledFromSegments = (syncedSegments || [])
      .map((s) => s.text || s.lyrics)
      .filter((text) => !isPlaceholderLyric(text))
      .join('\n')
    const compiledLyrics = compiledFromScenes || compiledFromSegments

    if (compiledLyrics) {
      song.rawLyrics = compiledLyrics
      await song.save()
    } else if (isInstrumentalPlaceholderText(song.rawLyrics) && song.rawLyrics !== '[Instrumental]') {
      song.rawLyrics = '[Instrumental]'
      await song.save()
    }

    // CLEAR MEMORY LOCK: Delete the job lock before calling background pipeline
    activePipelineJobs.delete(job.id)
    cancelledJobs.delete(job.id)

    // Resume pipeline
    await job.update({ status: 'PROCESSING' })

    // Fire Phases 3-5 asynchronously
    const demoScenario = await findScenarioByActiveJobId(job.id)
    if (process.env.NODE_ENV !== 'test') {
      if (demoScenario) {
        runDemoPhase3To5(job.id, demoScenario).catch(console.error)
      } else {
        resumeFromPhase3(job.id).catch(console.error)
      }
    }

    return res.json({
      success: true,
      message: 'Scenes confirmed. Image generation has resumed.',
      data: { jobId: job.id, status: 'PROCESSING', scenesConfirmed: mappedScenes.length },
    })
  } catch (error) {
    next(error)
  }
}

const regenerateSingleScenePrompt = async (req, res, next) => {
  try {
    const { songId, lyrics, sceneContext } = req.body

    if (!songId) {
      const error = new Error('songId is required.')
      error.statusCode = 400
      throw error
    }

    const song = await Song.findOne({ where: { id: songId, creatorId: req.authUserRecord.id } })
    if (!song) {
      const error = new Error('Song not found.')
      error.statusCode = 404
      throw error
    }

    const style = resolveVisualStyle(song.theme)
    const themeLabel = style.theme && style.theme !== 'Auto' ? style.theme : 'Cinematic Music Video'
    const referenceSegments = await SceneSegment.findAll({
      where: { songId },
      order: [['startTime', 'ASC']],
      limit: 2,
    })
    const styleReferences = referenceSegments
      .map((seg, index) => seg.visualPrompt ? `Ref ${index + 1}: "${seg.visualPrompt.trim()}"` : null)
      .filter(Boolean)
      .join('\n')

    const rawLyrics = typeof lyrics === 'string' ? lyrics.trim() : ''
    const isInstrumental = isInstrumentalPlaceholderText(rawLyrics)
    const contextLabel = typeof sceneContext?.label === 'string' && sceneContext.label.trim()
      ? sceneContext.label.trim()
      : (rawLyrics || '[Instrumental Visual Scene]')
    const timeStart = Number(sceneContext?.startTime)
    const timeEnd = Number(sceneContext?.endTime)
    const hasTiming = Number.isFinite(timeStart) && Number.isFinite(timeEnd) && timeEnd > timeStart
    const timingLine = hasTiming ? `\nTime Window: ${timeStart.toFixed(2)}s - ${timeEnd.toFixed(2)}s` : ''

    const systemPrompt = isInstrumental
      ? `You are an expert music video creative director.
Given the song's metadata, visual style, and an instrumental section cue (no sung lyrics), generate a single detailed visual prompt suitable for image generation.
${style.promptGuidance ? `Style rubric: ${style.promptGuidance}` : ''}
Reflect the section's musical role and energy level vividly (subject, lighting, atmosphere, motion, camera angle), matching the visual art direction of the song's existing scenes (zero embedded text, subtitles, or watermarks).
Return ONLY a JSON object: { "visualPrompt": "..." }`
      : `You are an expert music video creative director.
Given the song's metadata, visual style, and a specific set of lyrics, generate a single detailed visual prompt suitable for image generation.
${style.promptGuidance ? `Style rubric: ${style.promptGuidance}` : ''}
The prompt should vividly describe the subject, lighting, atmosphere, camera angle, and match the visual art direction of the song's existing scenes (zero embedded text, subtitles, or watermarks).
Return ONLY a JSON object: { "visualPrompt": "..." }`

    const userMessage = isInstrumental
      ? `Song Title: ${song.title}
Artist: ${song.artist || 'Unknown'}
Theme: ${themeLabel}${styleReferences ? `\nExisting Scene Style References:\n${styleReferences}` : ''}
Instrumental Cue: ${contextLabel}${timingLine}`
      : `Song Title: ${song.title}
Artist: ${song.artist || 'Unknown'}
Theme: ${themeLabel}${styleReferences ? `\nExisting Scene Style References:\n${styleReferences}` : ''}
Lyrics to visualize:
${rawLyrics}`

    const parsed = await requestOpenAiJson({
      purpose: 'scene prompt regeneration',
      system: systemPrompt,
      user: userMessage,
      temperature: 0.7,
      maxTokens: 1024,
    })

    return res.json({
      success: true,
      visualPrompt: parsed?.visualPrompt || parsed?.visual_prompt || '',
    })
  } catch (error) {
    console.error('[regenerateSingleScenePrompt Error]:', error)
    next(error)
  }
}

// ==========================================
// Post-Generation Advanced Frame Edit
// ==========================================

/**
 * POST /api/generation/frame/:id/edit-advanced
 * Edits the visual prompt and lyrics of a SceneSegment, regenerates its frame image,
 * and optionally propagates the new image + prompt to all matching chorus siblings.
 *
 * Body: { visualPrompt: string, lyrics: string, propagateToChorus: boolean }
 */
const editFrameAdvanced = async (req, res, next) => {
  try {
    const { id } = req.params
    const { visualPrompt, lyrics, propagateToChorus } = req.body

    if (!visualPrompt || typeof visualPrompt !== 'string' || !visualPrompt.trim()) {
      const err = new Error('visualPrompt is required.')
      err.statusCode = 400
      throw err
    }

    // 1. Find the target SceneSegment (and its GeneratedFrames) and verify creator ownership via parent Song
    const segment = await SceneSegment.findByPk(id, {
      include: [
        { model: Song, as: 'song', attributes: ['id', 'creatorId', 'videoAspectRatio'] },
        { model: GeneratedFrame, as: 'generatedFrames', separate: true, order: [['frameOrder', 'ASC']] },
      ],
    })

    if (!segment) {
      const err = new Error('SceneSegment not found.')
      err.statusCode = 404
      throw err
    }

    if (segment.song?.creatorId !== req.authUserRecord.id) {
      const err = new Error('Forbidden: you do not own this scene.')
      err.statusCode = 403
      throw err
    }

    const songId = segment.songId
    const oldPrompt = segment.visualPrompt || ''
    const oldLyrics = segment.lyrics || ''
    const existingImageUrl = segment.generatedFrames?.[0]?.imageUrl || null
    const forceRegenerate = req.body.forceRegenerate === true
    const promptChanged = visualPrompt.trim() !== oldPrompt.trim()
    const shouldRegenerate = promptChanged || forceRegenerate || !existingImageUrl

    // 2. Persist updated lyrics, visualPrompt, and atomic blocks on the target segment
    const updatedLyrics = typeof lyrics === 'string' ? lyrics.trim() : oldLyrics
    const lyricsChanged = updatedLyrics.trim() !== oldLyrics.trim()
    segment.lyrics = updatedLyrics
    segment.visualPrompt = visualPrompt.trim()

    if (Array.isArray(req.body.blocks)) {
      segment.blocks = normalizeBlocks(req.body.blocks, segment.startTime, segment.endTime)
      segment.changed('blocks', true)
    } else if (lyricsChanged) {
      segment.blocks = propagateChorusBlocks(segment, [], updatedLyrics)
      segment.changed('blocks', true)
    }
    await segment.save()

    // 3. Generate image if prompt changed, forced, or missing
    let newImageUrl = existingImageUrl
    if (shouldRegenerate) {
      const demoScenario = await findScenarioByActiveSongId(songId)
      const presetMedia = demoScenario
        ? matchPresetImageForEdit(demoScenario, { visualPrompt: segment.visualPrompt })
        : null

      if (presetMedia?.imageUrl) {
        console.log(`[editFrameAdvanced] Demo preset frame matched for ${id}. Swapping pre-generated frame.`)
        await replayDelay(900)
        newImageUrl = presetMedia.imageUrl
      } else {
        console.log(`[editFrameAdvanced] Visual prompt changed or forced. Generating new frame for ${id}...`)
        newImageUrl = await generateSingleFrame(segment.visualPrompt, { aspectRatio: segment.song?.videoAspectRatio })
      }

      if (segment.generatedFrames && segment.generatedFrames.length > 0) {
        await GeneratedFrame.update(
          { imageUrl: newImageUrl },
          { where: { sceneSegmentId: id } }
        )
      } else {
        await GeneratedFrame.create({
          sceneSegmentId: id,
          imageUrl: newImageUrl,
          frameOrder: 0,
        })
      }
      await Song.update({ videoUrl: null }, { where: { id: songId } })
    } else {
      console.log(`[editFrameAdvanced] Prompt untouched and frame exists. Skipping AI image regeneration.`)
    }

    // 4. Build the list of updated scenes starting with the primary target
    const updatedScenes = [{
      id: segment.id,
      imageUrl: newImageUrl,
      visualPrompt: segment.visualPrompt,
      lyrics: segment.lyrics,
      blocks: segment.blocks,
      startTime: segment.startTime,
      endTime: segment.endTime,
    }]

    // 5. Global Chorus Propagation (preserving each sibling's own timestamps!)
    const allSegments = await SceneSegment.findAll({
      where: { songId },
      order: [['startTime', 'ASC']],
      include: [{
        model: GeneratedFrame,
        as: 'generatedFrames',
        separate: true,
        order: [['frameOrder', 'ASC']],
      }],
    })

    if (propagateToChorus === true) {
      const oldKey = normalizeCacheKey(oldLyrics)
      const newKey = normalizeCacheKey(updatedLyrics)
      console.log(`[editFrameAdvanced] Propagating to chorus siblings with key: "${(oldKey || newKey).substring(0, 40)}..."...`)

      const siblings = allSegments.filter((s) => {
        if (s.id === id) return false
        const sKey = normalizeCacheKey(s.lyrics)
        if (!sKey) return false
        return (oldKey && sKey === oldKey) || (newKey && sKey === newKey)
      })

      for (const sibling of siblings) {
        sibling.visualPrompt = segment.visualPrompt
        if (lyricsChanged || Array.isArray(req.body.blocks)) {
          sibling.lyrics = segment.lyrics
          sibling.blocks = propagateChorusBlocks(sibling, segment.blocks, segment.lyrics)
          sibling.changed('blocks', true)
        }
        await sibling.save()

        const siblingExistingUrl = sibling.generatedFrames?.[0]?.imageUrl || null
        const targetSiblingUrl = newImageUrl || siblingExistingUrl
        if (newImageUrl) {
          if (sibling.generatedFrames && sibling.generatedFrames.length > 0) {
            await GeneratedFrame.update(
              { imageUrl: newImageUrl },
              { where: { sceneSegmentId: sibling.id } }
            )
          } else {
            await GeneratedFrame.create({
              sceneSegmentId: sibling.id,
              imageUrl: newImageUrl,
              frameOrder: 0,
            })
          }
        }

        updatedScenes.push({
          id: sibling.id,
          imageUrl: targetSiblingUrl,
          visualPrompt: sibling.visualPrompt,
          lyrics: sibling.lyrics,
          blocks: sibling.blocks,
          startTime: sibling.startTime,
          endTime: sibling.endTime,
        })
      }

      if (siblings.length > 0 && (newImageUrl || lyricsChanged)) {
        await Song.update({ videoUrl: null }, { where: { id: songId } })
      }
      console.log(`[editFrameAdvanced] Propagated to ${siblings.length} chorus sibling(s).`)
    }

    // 6. Sync song.rawLyrics & song.transcriptionSegments AFTER all segment updates/propagations
    const compiledLyrics = allSegments
      .map((s) => s.lyrics)
      .filter((text) => !isPlaceholderLyric(text))
      .join('\n')
    const song = await Song.findByPk(songId)
    if (song && compiledLyrics) {
      song.rawLyrics = compiledLyrics
      await song.save()
    }
    const syncedTranscriptionSegments = await syncSongTranscriptionSegments(songId)

    return res.json({
      success: true,
      updatedFrameId: id,
      updatedScenes,
      transcriptionSegments: syncedTranscriptionSegments,
    })
  } catch (error) {
    console.error('[editFrameAdvanced Error]:', error)
    next(error)
  }
}

// ==========================================
// AI Copilot: Natural Language Scene Editor
// ==========================================

/**
 * POST /api/generation/job/:jobId/assistant-command
 * Read-only: parses a natural language edit command via OpenAI (gpt-6-luna) and returns
 * a structured JSON patch for the frontend to preview and optionally apply.
 * Does NOT modify any database records.
 *
 * Body: { command: string, activeSceneSegmentId: string | null }
 * Returns: { success: true, patch: { action, targetSceneSegmentIds, newPrompt, newLyrics, explanation } }
 */
const handleAssistantCommand = async (req, res, next) => {
  try {
    const { jobId } = req.params
    const { command, activeSceneSegmentId } = req.body

    if (!command || typeof command !== 'string' || !command.trim()) {
      const err = new Error('command is required.')
      err.statusCode = 400
      throw err
    }

    // 1. Find the target GenerationJob and verify creator ownership via Song
    const job = await GenerationJob.findByPk(jobId, {
      include: [{
        model: Song,
        as: 'song',
        attributes: ['id', 'title', 'artist', 'theme', 'description', 'aiSummary', 'rawLyrics', 'creatorId'],
        where: { creatorId: req.authUserRecord.id },
      }],
    })

    if (!job) {
      const err = new Error('Generation job not found.')
      err.statusCode = 404
      throw err
    }

    const song = job.song

    // 2. Load all SceneSegments as compact scene context for the LLM
    const segments = await SceneSegment.findAll({
      where: { songId: song.id },
      order: [['startTime', 'ASC']],
      attributes: ['id', 'startTime', 'endTime', 'lyrics', 'visualPrompt'],
    })

    const sceneContext = segments.map((s, i) => ({
      id: s.id,
      sceneNumber: i + 1,
      startTime: s.startTime,
      endTime: s.endTime,
      lyrics: s.lyrics || '',
      visualPrompt: (s.visualPrompt || '').substring(0, 200), // truncate for token budget
    }))

    const demoScenario = await findScenarioByActiveJobId(jobId)
    if (demoScenario) {
      const matched = matchAssistantPreset(demoScenario, { command, scenes: segments })
      if (matched) {
        await replayDelay(700)
        return res.json({
          success: true,
          patch: matched.patch,
          demoPresetMatched: true,
        })
      }
    }

    const activeScene = activeSceneSegmentId
      ? sceneContext.find(s => s.id === activeSceneSegmentId) || null
      : null

    // 3. Build prompts
    const style = resolveVisualStyle(song.theme)
    const themeLabel = style.theme && style.theme !== 'Auto' ? style.theme : 'Cinematic Music Video'
    const systemPrompt = `You are Shades Assistant, an AI Video Editor Copilot for a music video creation platform.
You help creators review, critique, answer questions about, and modify their video scene segments using natural language commands.
Preserve the song's established visual style (${themeLabel}${style.promptGuidance ? ` — ${style.promptGuidance}` : ''}) unless the creator explicitly asks to change style.

You will receive:
- Full song context (title, artist, theme, description, lyrics)
- The currently active scene (if any)
- A list of all scene segments with timestamps, lyrics, and visual prompts

Rules for Questions, Critique & Advice ("CHAT_RESPONSE"):
1. If the user asks a question, requests advice, or asks if a scene is good (e.g., "is this a good opening frame?", "what should this frame be?", "does this match the song?"):
   - Set action to "CHAT_RESPONSE".
   - Start immediately with a direct answer (e.g., "Yes — ...", "No — ...", or "Great opening choice — ...").
   - Keep the response SHORT, CONCISE, and PUNCHY (2 to 3 sentences maximum).
   - Reference the specific song theme, lyrics, or description to justify your answer directly.
   - Do NOT write long essays, wordy paragraphs, or generic filler!
   - Set targetSceneSegmentIds to [], newPrompt to null, and newLyrics to null.

Rules for Prompt Modifications ("UPDATE_PROMPT" / "PROPAGATE_CHORUS"):
1. If the user explicitly asks to rewrite, change, or enhance a prompt (e.g. "make this frame more creative", "change Scene 1 to a night shot"):
   - Set action to "UPDATE_PROMPT" or "PROPAGATE_CHORUS".
   - Write a BOLD, VIVID, DISTINCT, and highly creative new visual prompt in "newPrompt" honoring the song's visual style (zero embedded text/watermarks).
   - Provide a 1-sentence explanation of what changed in "explanation".

Rules for Lyric Corrections ("UPDATE_LYRICS"):
1. Provide corrected text in "newLyrics" and 1-sentence explanation in "explanation".

Output STRICTLY valid JSON matching this schema — no markdown, no extra keys:
{
  "action": "CHAT_RESPONSE" | "UPDATE_PROMPT" | "UPDATE_LYRICS" | "PROPAGATE_CHORUS",
  "targetSceneSegmentIds": ["uuid1", "uuid2"],
  "newPrompt": "string or null",
  "newLyrics": "string or null",
  "explanation": "concise 2-3 sentence direct answer/advice OR 1-sentence edit explanation"
}`

    const userMessage = `Song Context:
- Title: "${song.title}"
- Artist: ${song.artist || 'Unknown'}
- Theme: ${themeLabel}
- Visual Style Guidance: ${style.promptGuidance || 'Match the art direction established in existing scene prompts.'}
- Description: ${song.description || 'N/A'}
- Lyrics Excerpt: "${(song.rawLyrics || '').substring(0, 600) || 'N/A'}"

Active Scene: ${activeScene ? `Scene ${activeScene.sceneNumber} (${activeScene.startTime}s–${activeScene.endTime}s): Lyrics: "${activeScene.lyrics}" | Visual Prompt: "${activeScene.visualPrompt}"` : 'None selected'}

All Scenes:
${JSON.stringify(sceneContext, null, 2)}

User Question / Command: "${command.trim()}"`

    // 4. Call OpenAI (gpt-6-luna primary, gpt-6.1-terra fallback)
    console.log(`[Copilot] Sending command: "${command.trim().substring(0, 80)}..."`)

    let patch
    try {
      patch = await requestOpenAiJson({
        purpose: 'video editor copilot',
        system: systemPrompt,
        user: userMessage,
        temperature: 0.4,
        maxTokens: 1024,
      })
    } catch (aiErr) {
      console.error('[Copilot] AI request failed:', aiErr.message)
      const isMalformed = aiErr.cause?.code === 'MALFORMED_LLM_JSON' || aiErr.cause?.code === 'EMPTY_LLM_RESPONSE'
      const err = new Error(
        isMalformed
          ? 'AI returned an unparseable response. Please try rephrasing your command.'
          : aiErr.message,
        { cause: aiErr },
      )
      err.statusCode = aiErr.status || 502
      throw err
    }

    // Validate required patch fields
    const validActions = ['CHAT_RESPONSE', 'UPDATE_PROMPT', 'UPDATE_LYRICS', 'PROPAGATE_CHORUS']
    if (!validActions.includes(patch.action)) {
      patch.action = 'CHAT_RESPONSE'
    }

    if (patch.action === 'CHAT_RESPONSE') {
      patch.targetSceneSegmentIds = []
      patch.newPrompt = null
      patch.newLyrics = null
    } else {
      if (!Array.isArray(patch.targetSceneSegmentIds) || patch.targetSceneSegmentIds.length === 0) {
        patch.targetSceneSegmentIds = activeSceneSegmentId
          ? [activeSceneSegmentId]
          : segments.length > 0 ? [segments[0].id] : []
      }
      const validIds = new Set(segments.map(s => s.id))
      patch.targetSceneSegmentIds = patch.targetSceneSegmentIds.filter(id => validIds.has(id))
      patch.newPrompt = patch.newPrompt || null
      patch.newLyrics = patch.newLyrics || null
    }

    patch.explanation = patch.explanation || 'AI edits ready to apply.'

    console.log(`[Copilot] Patch ready: action=${patch.action}, targets=${patch.targetSceneSegmentIds.length} scene(s)`)

    return res.json({
      success: true,
      patch,
    })
  } catch (error) {
    console.error('[handleAssistantCommand Error]:', error)
    next(error)
  }
}

module.exports = {
  startGeneration,
  getGenerationStatus,
  getAllJobs,
  deleteJob,
  exportVideo,
  regenerateFrame,
  retryGeneration,
  cancelGeneration,
  confirmScenes,
  regenerateSingleScenePrompt,
  editFrameAdvanced,
  handleAssistantCommand,
  runGenerationPipeline,
  resumeFromPhase3,
  completeGeneration,
  failGeneration,
  usePlaceholderVideo,
}
