const fs = require('fs')
const path = require('path')

process.env.DATABASE_URL = ''
const testDatabasePath = path.join(__dirname, 'demo-scenarios.test.sqlite')
process.env.DB_STORAGE = testDatabasePath

const request = require('supertest')
const app = require('../server')
const {
  sequelize,
  User,
  Song,
  GenerationJob,
  SceneSegment,
  GeneratedFrame,
  TriviaQuestion,
  Instrument,
  SongInstrument,
  RhythmBeatmap,
  DemoScenario,
} = require('../models')
const { createToken, hashPassword } = require('../services/authService')
const audioExtractionService = require('../services/audioExtractionService')
const cloudinaryService = require('../services/cloudinaryService')
const frameGenerator = require('../services/frameGenerator')
const videoAssembler = require('../services/videoAssembler')
const kineticLyricsGenerator = require('../services/kineticLyricsGenerator')
const {
  normalizeTriggerUrl,
  runDemoPhase1And2,
  runDemoPhase3To5,
} = require('../services/demoScenarioService')

let creator
let creatorToken
let secondCreator
let secondCreatorToken
let instrument

function auth(token = creatorToken) {
  return { Authorization: `Bearer ${token}` }
}

beforeAll(async () => {
  await sequelize.sync({ force: true })
  creator = await User.create({
    email: 'demo-creator@example.com',
    name: 'Demo Creator',
    passwordHash: hashPassword('password123'),
    role: 'CREATOR',
  })
  creatorToken = createToken(creator)
  secondCreator = await User.create({
    email: 'oh@gmail.com',
    name: 'Open House',
    passwordHash: hashPassword('password123'),
    role: 'CREATOR',
  })
  secondCreatorToken = createToken(secondCreator)
  instrument = await Instrument.create({
    id: '00000000-0000-4000-8000-000000000099',
    name: 'Erhu',
    origin: 'Chinese heritage',
    description: 'Bowed string instrument',
  })
})

beforeEach(async () => {
  jest.restoreAllMocks()
  await DemoScenario.destroy({ where: {} })
  await GeneratedFrame.destroy({ where: {} })
  await SceneSegment.destroy({ where: {} })
  await RhythmBeatmap.destroy({ where: {} })
  await TriviaQuestion.destroy({ where: {} })
  await SongInstrument.destroy({ where: {} })
  await GenerationJob.destroy({ where: {} })
  await Song.destroy({ where: {} })
})

afterAll(async () => {
  await sequelize.close()
  if (fs.existsSync(testDatabasePath)) fs.unlinkSync(testDatabasePath)
})

describe('normalizeTriggerUrl', () => {
  it('normalizes YouTube URL variants and custom demo slugs', () => {
    expect(normalizeTriggerUrl('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('yt:dQw4w9WgXcQ')
    expect(normalizeTriggerUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s')).toBe('yt:dQw4w9WgXcQ')
    expect(normalizeTriggerUrl('https://youtu.be/Demo-Starlight/')).toBe('yt:demo-starlight')
    expect(normalizeTriggerUrl('https://Example.com/demo/one/')).toBe('https://example.com/demo/one')
  })
})

describe('Open House demo scenario lifecycle', () => {
  it('captures, replays through phases, swaps preset frames, clones beatmaps, and resets cleanly', async () => {
    const extractSpy = jest.spyOn(audioExtractionService, 'extractAudioFromYouTube')
    const genFrameSpy = jest.spyOn(frameGenerator, 'generateSingleFrame')
    const assembleSpy = jest.spyOn(videoAssembler, 'assembleVideo')

    // 1. Seed a real completed source song with scenes, frames, trivia, instrument, and 3 beatmaps
    const sourceSong = await Song.create({
      creatorId: creator.id,
      title: 'Starlight Original',
      artist: 'Shades Artist',
      theme: 'Anime',
      description: 'An atmospheric anime-inspired night anthem.',
      aiSummary: 'Full article text.',
      rawLyrics: 'Line one\nLine two',
      transcriptionSegments: [
        { id: 'b0', start: 0, end: 4, text: 'Line one' },
        { id: 'b1', start: 4, end: 8, text: 'Line two' },
      ],
      rhythmKineticLyrics: {
        version: 1,
        vibe: 'hero_3d_edit',
        resolvedVibe: 'hero_3d_edit',
        source: 'AI',
        transcriptHash: 'abc123',
        palette: { primary: '#ffffff', accent: '#ff2d55', secondary: '#fb7185', particleColor: '#ff4d8d' },
        ambientParticles: 'embers',
        generatedAt: '2026-12-25T05:00:00.000Z',
        cues: [{ lineIndex: 0, startMs: 0, endMs: 4000, mode: 'hero_3d', font: 'impact', lineVfx: null, words: [{ text: 'Line', startMs: 0, endMs: 2000, emphasis: 'climax', color: '#ff2d55', vfx: 'glass_shatter' }] }],
      },
      audioUrl: 'https://cdn.example/starlight.mp3',
      videoUrl: 'https://cdn.example/starlight.mp4',
      coverImageUrl: 'https://cdn.example/cover.jpg',
      durationSecs: 60,
      status: 'PUBLISHED',
    })

    const seg1 = await SceneSegment.create({
      songId: sourceSong.id,
      startTime: 0,
      endTime: 4,
      lyrics: 'Line one',
      visualPrompt: 'Anime rooftops at dusk.',
      blocks: [{ id: 'b0', startTime: 0, endTime: 4, text: 'Line one' }],
    })
    const seg2 = await SceneSegment.create({
      songId: sourceSong.id,
      startTime: 4,
      endTime: 8,
      lyrics: 'Line two',
      visualPrompt: 'Train rushing over glowing river.',
      blocks: [{ id: 'b1', startTime: 4, endTime: 8, text: 'Line two' }],
    })
    await GeneratedFrame.bulkCreate([
      { sceneSegmentId: seg1.id, imageUrl: 'https://cdn.example/frame-1.jpg', frameOrder: 0 },
      { sceneSegmentId: seg2.id, imageUrl: 'https://cdn.example/frame-2.jpg', frameOrder: 0 },
    ])
    await TriviaQuestion.create({
      songId: sourceSong.id,
      prompt: 'What mood defines this track?',
      type: 'MULTIPLE_CHOICE',
      options: ['Atmospheric', 'Silent', 'Heavy', 'Acoustic'],
      correctAnswer: 'Atmospheric',
    })
    await SongInstrument.create({ songId: sourceSong.id, instrumentId: instrument.id })
    for (const difficulty of ['EASY', 'MEDIUM', 'HARD']) {
      await RhythmBeatmap.create({
        songId: sourceSong.id,
        difficulty,
        version: 1,
        bpm: 120,
        offsetMs: 0,
        durationMs: 60000,
        notes: [{ timeMs: 1000, lane: 0, type: 'tap' }],
        generationSource: 'AI',
        status: 'PUBLISHED',
      })
    }

    // 2. Capture song as template
    const captureRes = await request(app)
      .post('/api/demo-scenarios/capture')
      .set(auth())
      .send({
        songId: sourceSong.id,
        label: 'Starlight Demo',
        triggerUrl: 'https://youtu.be/demo-starlight',
      })

    expect(captureRes.status).toBe(201)
    expect(captureRes.body.scenario).toMatchObject({
      label: 'Starlight Demo',
      sceneCount: 2,
      beatmapCount: 3,
      isActive: false,
    })
    const scenarioId = captureRes.body.scenario.id

    // Add a Shades Assistant preset using a pre-supplied alternate frame URL
    const presetRes = await request(app)
      .post(`/api/demo-scenarios/${scenarioId}/presets`)
      .set(auth())
      .send({
        sceneNumber: 2,
        matchText: 'rainy neon',
        action: 'UPDATE_PROMPT',
        newPrompt: 'Anime train crossing a rainy neon bridge at midnight.',
        explanation: 'Switched Scene 2 to a rainy neon midnight bridge.',
        preGeneratedImageUrl: 'https://cdn.example/frame-2-neon.jpg',
      })
    expect(presetRes.status).toBe(201)
    expect(presetRes.body.scenario.assistantPresets).toHaveLength(1)

    // 3. Trigger live demo run using equivalent YouTube URL (must skip yt-dlp)
    const createSongRes = await request(app)
      .post('/api/songs')
      .set(auth())
      .send({
        title: 'Starlight Demo Live',
        artist: 'Shades Artist',
        lyrics: 'Instrumental / AI Transcribed',
        theme: 'Auto',
        youtubeUrl: 'https://www.youtube.com/watch?v=demo-starlight',
      })

    expect(createSongRes.status).toBe(201)
    expect(extractSpy).not.toHaveBeenCalled()
    const clonedSongId = createSongRes.body.data.id
    expect(clonedSongId).not.toBe(sourceSong.id)

    const startRes = await request(app)
      .post('/api/generation/start')
      .set(auth())
      .send({ songId: clonedSongId })
    expect(startRes.status).toBe(202)
    const clonedJobId = startRes.body.data.id

    const scenario = await DemoScenario.findByPk(scenarioId)
    expect(scenario.activeSongId).toBe(clonedSongId)
    expect(scenario.activeJobId).toBe(clonedJobId)

    // 4. Replay Phase 1-2 -> AWAITING_REVIEW
    await runDemoPhase1And2(clonedJobId, scenario)
    const pausedJob = await GenerationJob.findByPk(clonedJobId)
    expect(pausedJob.status).toBe('AWAITING_REVIEW')
    const clonedScenes = await SceneSegment.findAll({ where: { songId: clonedSongId }, order: [['startTime', 'ASC']] })
    expect(clonedScenes).toHaveLength(2)

    // 5. Confirm scenes + replay Phase 3-5 -> COMPLETED
    const confirmRes = await request(app)
      .post(`/api/generation/${clonedJobId}/confirm-scenes`)
      .set(auth())
      .send({
        scenes: clonedScenes.map((s) => s.get({ plain: true })),
      })
    expect(confirmRes.status).toBe(200)
    await runDemoPhase3To5(clonedJobId, scenario)

    const doneJob = await GenerationJob.findByPk(clonedJobId)
    const doneSong = await Song.findByPk(clonedSongId)
    expect(doneJob.status).toBe('COMPLETED')
    expect(doneSong.status).toBe('READY')
    expect(doneSong.videoUrl).toBe('https://cdn.example/starlight.mp4')
    expect(await TriviaQuestion.count({ where: { songId: clonedSongId } })).toBe(1)
    expect(await SongInstrument.count({ where: { songId: clonedSongId } })).toBe(1)

    // 6. Shades Assistant preset match + instant editFrameAdvanced swap + instant exportVideo
    const assistantRes = await request(app)
      .post(`/api/generation/job/${clonedJobId}/assistant-command`)
      .set(auth())
      .send({ command: 'Make Scene 2 a rainy neon bridge' })
    expect(assistantRes.status).toBe(200)
    expect(assistantRes.body.demoPresetMatched).toBe(true)
    expect(assistantRes.body.patch.newPrompt).toBe('Anime train crossing a rainy neon bridge at midnight.')

    const targetSceneId = assistantRes.body.patch.targetSceneSegmentIds[0]
    const editRes = await request(app)
      .post(`/api/generation/frame/${targetSceneId}/edit-advanced`)
      .set(auth())
      .send({
        visualPrompt: assistantRes.body.patch.newPrompt,
        lyrics: 'Line two',
        propagateToChorus: false,
      })
    expect(editRes.status).toBe(200)
    expect(genFrameSpy).not.toHaveBeenCalled()
    expect(editRes.body.updatedScenes[0].imageUrl).toBe('https://cdn.example/frame-2-neon.jpg')

    const exportRes = await request(app)
      .post(`/api/generation/${clonedJobId}/export`)
      .set(auth())
      .send({ burnCaptions: false })
    expect(exportRes.status).toBe(200)
    expect(exportRes.body.demoPresetMatched).toBe(true)
    expect(exportRes.body.videoUrl).toBe('https://cdn.example/starlight.mp4')
    expect(assembleSpy).not.toHaveBeenCalled()

    // 7. Instant beatmap & kinetic lyrics cloning for all 3 difficulties (zero OpenAI calls)
    const kineticSpy = jest.spyOn(kineticLyricsGenerator, 'generateKineticLyrics')
    const beatmapsRes = await request(app)
      .post(`/api/songs/${clonedSongId}/beatmaps/generate-all`)
      .set(auth())
      .send({ mode: 'AI' })
    expect(beatmapsRes.status).toBe(201)
    expect(beatmapsRes.body.beatmaps).toHaveLength(3)
    expect(beatmapsRes.body.kineticLyrics).toMatchObject({ vibe: 'hero_3d_edit', source: 'AI', cueCount: 1 })
    expect(kineticSpy).not.toHaveBeenCalled()

    const matchingKineticRes = await request(app)
      .post(`/api/songs/${clonedSongId}/beatmaps/kinetic-lyrics/generate`)
      .set(auth())
      .send({ vibe: 'hero_3d_edit' })
    expect(matchingKineticRes.status).toBe(201)
    expect(matchingKineticRes.body.summary).toMatchObject({ vibe: 'hero_3d_edit', source: 'AI' })
    expect(kineticSpy).not.toHaveBeenCalled()

    // 8. Reset removes cloned song/job/rows without deleting template or source song
    const resetRes = await request(app)
      .post(`/api/demo-scenarios/${scenarioId}/reset`)
      .set(auth())
    expect(resetRes.status).toBe(200)
    expect(resetRes.body.scenario.isActive).toBe(false)
    expect(await Song.findByPk(clonedSongId)).toBeNull()
    expect(await GenerationJob.findByPk(clonedJobId)).toBeNull()
    expect(await Song.findByPk(sourceSong.id)).not.toBeNull()
    expect(await DemoScenario.findByPk(scenarioId)).not.toBeNull()

    // 9. Re-triggering while active auto-resets previous run cleanly
    const run1 = await request(app)
      .post('/api/songs')
      .set(auth())
      .send({ title: 'Run 1', artist: 'A', lyrics: 'L', youtubeUrl: 'https://youtu.be/demo-starlight' })
    const run2 = await request(app)
      .post('/api/songs')
      .set(auth())
      .send({ title: 'Run 2', artist: 'A', lyrics: 'L', youtubeUrl: 'https://youtu.be/demo-starlight' })
    expect(await Song.findByPk(run1.body.data.id)).toBeNull()
    expect(await Song.findByPk(run2.body.data.id)).not.toBeNull()
  })

  it('protects frozen template Cloudinary assets and clears links when deleting source or active songs', async () => {
    const deleteAssetSpy = jest.spyOn(cloudinaryService, 'deleteAsset').mockResolvedValue({ result: 'ok' })

    const sourceSong = await Song.create({
      creatorId: creator.id,
      title: 'Protected Source Song',
      artist: 'Shades Artist',
      audioUrl: 'https://cdn.example/protected/audio.mp3',
      audioPublicId: 'protected/audio',
      videoUrl: 'https://cdn.example/protected/video.mp4',
      videoPublicId: 'protected/video',
      coverImageUrl: 'https://cdn.example/protected/cover.jpg',
      coverImagePublicId: 'protected/cover',
      durationSecs: 45,
      status: 'READY',
    })
    const segment = await SceneSegment.create({
      songId: sourceSong.id,
      startTime: 0,
      endTime: 5,
      lyrics: 'Protected line',
      visualPrompt: 'Glowing skyline',
      blocks: [{ id: 'b0', startTime: 0, endTime: 5, text: 'Protected line' }],
    })
    await GeneratedFrame.create({
      sceneSegmentId: segment.id,
      imageUrl: 'https://cdn.example/protected/frame-0.jpg',
      cloudinaryId: 'protected/frame-0',
      frameOrder: 0,
    })

    const captureRes = await request(app)
      .post('/api/demo-scenarios/capture')
      .set(auth())
      .send({
        songId: sourceSong.id,
        label: 'Protected Template',
        triggerUrl: 'https://youtu.be/demo-protected',
      })
    expect(captureRes.status).toBe(201)
    const scenarioId = captureRes.body.scenario.id

    // Deleting the frozen source song must skip Cloudinary cleanup and null sourceSongId
    const deleteSourceRes = await request(app)
      .delete(`/api/songs/${sourceSong.id}`)
      .set(auth())
    expect(deleteSourceRes.status).toBe(200)
    expect(deleteAssetSpy).not.toHaveBeenCalled()

    const scenarioAfterSourceDelete = await DemoScenario.findByPk(scenarioId)
    expect(scenarioAfterSourceDelete.sourceSongId).toBeNull()

    // Triggering a live replay still works with the frozen audio URL
    const replaySongRes = await request(app)
      .post('/api/songs')
      .set(auth())
      .send({
        title: 'Replay After Source Delete',
        artist: 'Shades Artist',
        lyrics: 'Instrumental / AI Transcribed',
        youtubeUrl: 'https://youtu.be/demo-protected',
      })
    expect(replaySongRes.status).toBe(201)
    const clonedSongId = replaySongRes.body.data.id
    expect(replaySongRes.body.data.audioUrl).toBe('https://cdn.example/protected/audio.mp3')

    const startRes = await request(app)
      .post('/api/generation/start')
      .set(auth())
      .send({ songId: clonedSongId })
    expect(startRes.status).toBe(202)
    const clonedJobId = startRes.body.data.id

    const activeScenario = await DemoScenario.findByPk(scenarioId)
    await runDemoPhase1And2(clonedJobId, activeScenario)
    await runDemoPhase3To5(clonedJobId, activeScenario)

    // Deleting the active demo-run song must also skip Cloudinary cleanup and clear active links
    const deleteActiveRes = await request(app)
      .delete(`/api/songs/${clonedSongId}`)
      .set(auth())
    expect(deleteActiveRes.status).toBe(200)
    expect(deleteAssetSpy).not.toHaveBeenCalled()

    const scenarioAfterActiveDelete = await DemoScenario.findByPk(scenarioId)
    expect(scenarioAfterActiveDelete.activeSongId).toBeNull()
    expect(scenarioAfterActiveDelete.activeJobId).toBeNull()
  })

  it('shares templates across creator accounts for listing, replay, and resetting', async () => {
    const sourceSong = await Song.create({
      creatorId: creator.id,
      title: 'Shared Showcase Song',
      artist: 'Shades Artist',
      audioUrl: 'https://cdn.example/shared/audio.mp3',
      videoUrl: 'https://cdn.example/shared/video.mp4',
      coverImageUrl: 'https://cdn.example/shared/cover.jpg',
      durationSecs: 40,
      status: 'READY',
    })
    const segment = await SceneSegment.create({
      songId: sourceSong.id,
      startTime: 0,
      endTime: 5,
      lyrics: 'Shared line',
      visualPrompt: 'Night market lights',
      blocks: [{ id: 'b0', startTime: 0, endTime: 5, text: 'Shared line' }],
    })
    await GeneratedFrame.create({
      sceneSegmentId: segment.id,
      imageUrl: 'https://cdn.example/shared/frame-0.jpg',
      frameOrder: 0,
    })

    const captureRes = await request(app)
      .post('/api/demo-scenarios/capture')
      .set(auth(creatorToken))
      .send({
        songId: sourceSong.id,
        label: 'Shared Template',
        triggerUrl: 'https://youtu.be/demo-shared',
      })
    expect(captureRes.status).toBe(201)
    const scenarioId = captureRes.body.scenario.id

    // Second creator sees the template, but eligibleSongs remains scoped to their own songs
    const listRes = await request(app)
      .get('/api/demo-scenarios')
      .set(auth(secondCreatorToken))
    expect(listRes.status).toBe(200)
    expect(listRes.body.scenarios).toHaveLength(1)
    expect(listRes.body.scenarios[0].id).toBe(scenarioId)
    expect(listRes.body.eligibleSongs).toHaveLength(0)

    // Second creator can trigger replay and reset via /:id/reset
    const replayRes1 = await request(app)
      .post('/api/songs')
      .set(auth(secondCreatorToken))
      .send({
        title: 'OH Live Replay 1',
        artist: 'Shades Artist',
        lyrics: 'Shared line',
        youtubeUrl: 'https://youtu.be/demo-shared',
      })
    expect(replayRes1.status).toBe(201)
    const clonedSongId1 = replayRes1.body.data.id

    const resetOneRes = await request(app)
      .post(`/api/demo-scenarios/${scenarioId}/reset`)
      .set(auth(secondCreatorToken))
    expect(resetOneRes.status).toBe(200)
    expect(resetOneRes.body.scenario.isActive).toBe(false)
    expect(await Song.findByPk(clonedSongId1)).toBeNull()

    // Second creator can also reset all active runs
    const replayRes2 = await request(app)
      .post('/api/songs')
      .set(auth(secondCreatorToken))
      .send({
        title: 'OH Live Replay 2',
        artist: 'Shades Artist',
        lyrics: 'Shared line',
        youtubeUrl: 'https://youtu.be/demo-shared',
      })
    expect(replayRes2.status).toBe(201)
    const clonedSongId2 = replayRes2.body.data.id

    const resetAllRes = await request(app)
      .post('/api/demo-scenarios/reset-all')
      .set(auth(secondCreatorToken))
    expect(resetAllRes.status).toBe(200)
    expect(resetAllRes.body.resetCount).toBe(1)
    expect(await Song.findByPk(clonedSongId2)).toBeNull()
  })
})
