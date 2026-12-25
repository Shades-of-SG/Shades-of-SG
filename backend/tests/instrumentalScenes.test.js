const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const mockChatCreate = jest.fn()
const mockImagesGenerate = jest.fn()
const mockCloudinaryUpload = jest.fn()
const mockDownloadMediaFromUrl = jest.fn()
const mockTranscribeMediaBuffer = jest.fn()

jest.mock('openai', () => ({
  OpenAI: jest.fn().mockImplementation(() => ({
    chat: { completions: { create: (...args) => mockChatCreate(...args) } },
    images: { generate: (...args) => mockImagesGenerate(...args) },
  })),
}))

jest.mock('../config/cloudinary', () => ({
  uploader: {
    upload: (...args) => mockCloudinaryUpload(...args),
  },
}))

jest.mock('../services/audioExtractionService', () => ({
  ...jest.requireActual('../services/audioExtractionService'),
  downloadMediaFromUrl: (...args) => mockDownloadMediaFromUrl(...args),
}))

jest.mock('../services/transcriptionService', () => ({
  ...jest.requireActual('../services/transcriptionService'),
  transcribeMediaBuffer: (...args) => mockTranscribeMediaBuffer(...args),
}))

process.env.DATABASE_URL = ''
const testDatabasePath = path.join(__dirname, 'instrumental-scenes.test.sqlite')
process.env.DB_STORAGE = testDatabasePath

const ffmpegPath = require('ffmpeg-static')
const request = require('supertest')
const app = require('../server')
const { sequelize, GenerationJob, SceneSegment, GeneratedFrame, Song, User } = require('../models')
const { createToken, hashPassword } = require('../services/authService')
const aiStorageService = require('../services/aiStorageService')
const { resetOpenAiTextClientForTests } = require('../services/openaiTextClient')
const {
  analyzeAudioEnergy,
  buildInterleavedTimeline,
} = require('../services/audioEnergyService')
const {
  generateScenePlan,
  validateScenePlanResponse,
} = require('../services/aiScenePlanner')
const { generateFrames } = require('../services/frameGenerator')
const { runGenerationPipeline } = require('../controllers/generationController')

const tempDir = path.join(__dirname, '..', 'storage', 'temp')
const sampleWav = path.join(tempDir, 'test_instrumental_energy.wav')

let creator
let creatorToken
const originalOpenAiKey = process.env.OPENAI_API_KEY

beforeAll(async () => {
  fs.mkdirSync(tempDir, { recursive: true })
  execFileSync(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-filter_complex', '[0:a]volume=0.08[a0];[1:a]volume=0.90[a1];[2:a]volume=0.08[a2];[a0][a1][a2]concat=n=3:v=0:a=1[out]',
    '-map', '[out]',
    '-ar', '16000',
    '-ac', '1',
    sampleWav,
  ])

  await sequelize.sync({ force: true })
  creator = await User.create({
    email: 'instrumental-creator@example.com',
    name: 'Instrumental Creator',
    passwordHash: hashPassword('password123'),
    role: 'CREATOR',
  })
  creatorToken = createToken(creator)
})

beforeEach(async () => {
  jest.clearAllMocks()
  jest.restoreAllMocks()
  mockChatCreate.mockReset()
  mockImagesGenerate.mockReset()
  mockCloudinaryUpload.mockReset()
  mockDownloadMediaFromUrl.mockReset()
  mockTranscribeMediaBuffer.mockReset()
  resetOpenAiTextClientForTests()
  process.env.OPENAI_API_KEY = 'test-key'

  mockCloudinaryUpload.mockImplementation((_uri, _opts, cb) => {
    cb(null, { secure_url: `https://res.cloudinary.com/demo/image/upload/frame-${mockCloudinaryUpload.mock.calls.length}.jpg` })
  })
  mockImagesGenerate.mockImplementation(async () => ({
    data: [{ b64_json: Buffer.from(`img-${mockImagesGenerate.mock.calls.length}`).toString('base64') }],
  }))

  await GeneratedFrame.destroy({ where: {} })
  await SceneSegment.destroy({ where: {} })
  await GenerationJob.destroy({ where: {} })
  await Song.destroy({ where: {} })
})

afterAll(async () => {
  if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY
  else process.env.OPENAI_API_KEY = originalOpenAiKey
  await sequelize.close()
  if (fs.existsSync(testDatabasePath)) fs.unlinkSync(testDatabasePath)
  if (fs.existsSync(sampleWav)) fs.unlinkSync(sampleWav)
})

function auth(token) {
  return { Authorization: `Bearer ${token}` }
}

function buildClarityEnergyProfile() {
  const bins = []
  for (let s = 0; s < 140; s += 1) {
    let energy = 0.55
    if (s < 15) energy = 0.22 // soft intro
    else if (s >= 45 && s < 77) energy = 0.92 // high-energy EDM drop
    else if (s >= 110) energy = Math.max(0.12, 0.45 - ((s - 110) / 30) * 0.35) // fading outro
    bins.push({ start: s, end: s + 1, rms: energy * 0.4, energy })
  }
  return { durationSecs: 140, binDurationSecs: 1.0, referenceRms: 0.4, bins }
}

describe('audioEnergyService', () => {
  it('analyzes real FFmpeg WAV energy contrast and returns null gracefully for missing files', async () => {
    const profile = await analyzeAudioEnergy(sampleWav)

    expect(profile).not.toBeNull()
    expect(profile.durationSecs).toBeGreaterThanOrEqual(17.5)
    expect(profile.durationSecs).toBeLessThanOrEqual(18.5)
    expect(profile.bins.length).toBeGreaterThanOrEqual(18)

    const introAvg = profile.bins.slice(0, 6).reduce((s, b) => s + b.energy, 0) / 6
    const dropAvg = profile.bins.slice(6, 12).reduce((s, b) => s + b.energy, 0) / 6
    const outroAvg = profile.bins.slice(12, 18).reduce((s, b) => s + b.energy, 0) / 6

    expect(dropAvg).toBeGreaterThan(introAvg * 2)
    expect(dropAvg).toBeGreaterThan(outroAvg * 2)

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const missing = await analyzeAudioEnergy(path.join(tempDir, 'does-not-exist-12345.wav'))
    warnSpy.mockRestore()
    expect(missing).toBeNull()
  })

  it('slices Clarity-style intro, drop, and outro gaps faster during high-energy drops and enforces budget cap', () => {
    const profile = buildClarityEnergyProfile()
    const vocals = [
      { id: 'v1', start: 15, end: 30, text: 'High dive into frozen waves' },
      { id: 'v2', start: 30, end: 45, text: 'Why are you my clarity' },
      { id: 'v3', start: 77, end: 110, text: 'If our love is tragedy' },
    ]

    const timeline = buildInterleavedTimeline(vocals, {
      durationSecs: 140,
      pacingKey: 'dynamic',
      energyProfile: profile,
    })

    const introSlots = timeline.filter((t) => t.kind === 'instrumental' && t.role === 'intro')
    const dropSlots = timeline.filter((t) => t.kind === 'instrumental' && t.role === 'break')
    const outroSlots = timeline.filter((t) => t.kind === 'instrumental' && t.role === 'outro')

    expect(introSlots.length).toBeGreaterThanOrEqual(2)
    expect(dropSlots.length).toBeGreaterThanOrEqual(7)
    expect(outroSlots.length).toBeGreaterThanOrEqual(4)

    const avgIntroDur = introSlots.reduce((s, x) => s + (x.end - x.start), 0) / introSlots.length
    const avgDropDur = dropSlots.reduce((s, x) => s + (x.end - x.start), 0) / dropSlots.length
    expect(avgDropDur).toBeLessThan(avgIntroDur)
    expect(dropSlots[0].text).toBe('[Instrumental Drop — High Energy]')
    expect(introSlots[0].text).toBe('[Instrumental Intro — Soft]')

    // Pure instrumental track respects budget cap
    const pureBins = Array.from({ length: 240 }, (_, s) => ({
      start: s,
      end: s + 1,
      rms: 0.3,
      energy: 0.85,
    }))
    const pureTimeline = buildInterleavedTimeline([], {
      durationSecs: 240,
      pacingKey: 'line_by_line',
      energyProfile: { durationSecs: 240, binDurationSecs: 1, referenceRms: 0.35, bins: pureBins },
    })
    expect(pureTimeline.length).toBeGreaterThan(0)
    expect(pureTimeline.length).toBeLessThanOrEqual(24)
    expect(pureTimeline[0].start).toBe(0)
    expect(pureTimeline[pureTimeline.length - 1].end).toBe(240)
    expect(pureTimeline.every((t) => t.kind === 'instrumental')).toBe(true)
  })
})

describe('aiScenePlanner instrumental handling', () => {
  it('validates against mixing vocal and instrumental blocks or merging instrumental blocks', () => {
    const timeline = [
      { kind: 'instrumental', start: 0, end: 5, text: '[Instrumental Intro — Soft]' },
      { kind: 'instrumental', start: 5, end: 10, text: '[Instrumental Intro — Building]' },
      { kind: 'vocal', start: 10, end: 15, text: 'Verse line' },
    ]

    expect(() => validateScenePlanResponse({
      scenes: [
        { startBlock: 0, endBlock: 1, visualPrompt: 'Merged intro.' },
        { startBlock: 2, endBlock: 2, visualPrompt: 'Verse.' },
      ],
    }, 3, timeline)).toThrow(/standalone/i)

    expect(() => validateScenePlanResponse({
      scenes: [
        { startBlock: 0, endBlock: 0, visualPrompt: 'Intro.' },
        { startBlock: 1, endBlock: 2, visualPrompt: 'Mixed.' },
      ],
    }, 3, timeline)).toThrow(/mix vocal and instrumental/i)

    const valid = validateScenePlanResponse({
      scenes: [
        { startBlock: 0, endBlock: 0, visualPrompt: 'Soft intro.' },
        { startBlock: 1, endBlock: 1, visualPrompt: 'Building intro.' },
        { startBlock: 2, endBlock: 2, visualPrompt: 'Verse.' },
      ],
    }, 3, timeline)
    expect(valid).toHaveLength(3)
  })

  it('preserves instrumental labels with empty blocks in LLM scene planning and deterministic fallback', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Clarity Style Test',
      artist: 'DJ Test',
      theme: 'Synthwave Glow',
      durationSecs: 26,
      rawLyrics: 'If our love is tragedy',
      status: 'GENERATING',
      transcriptionSegments: [
        { id: 'v1', start: 8, end: 14, text: 'If our love is tragedy' },
      ],
    })
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' })

    const bins = Array.from({ length: 26 }, (_, s) => ({
      start: s,
      end: s + 1,
      rms: 0.3,
      energy: s < 8 ? 0.25 : s >= 14 ? 0.9 : 0.6,
    }))
    const energyProfile = { durationSecs: 26, binDurationSecs: 1, referenceRms: 0.35, bins }

    const timeline = buildInterleavedTimeline(song.transcriptionSegments, {
      durationSecs: 26,
      pacingKey: 'dynamic',
      energyProfile,
    })

    mockChatCreate.mockResolvedValueOnce({
      choices: [{
        message: {
          content: JSON.stringify({
            chosenTheme: 'Synthwave Glow',
            visualStyle: 'Electric prisms cutting through indigo night sky.',
            scenes: timeline.map((item, idx) => ({
              startBlock: idx,
              endBlock: idx,
              visualPrompt: item.kind === 'instrumental'
                ? `Synthwave instrumental visual beat ${idx}`
                : 'Luminous silhouette suspended beneath neon prism rain.',
            })),
          }),
        },
      }],
    })

    const aiRecords = await generateScenePlan(job.id, song.id, {
      visualStyle: 'synthwave-glow',
      scenePacing: 'dynamic',
      audioEnergyProfile: energyProfile,
    })

    expect(aiRecords.length).toBe(timeline.length)
    expect(aiRecords[0].blocks).toEqual([])
    expect(aiRecords[0].lyrics).toMatch(/^\[Instrumental Intro/)
    const vocalScene = aiRecords.find((r) => r.lyrics === 'If our love is tragedy')
    expect(vocalScene).toBeDefined()
    expect(vocalScene.blocks).toHaveLength(1)
    const lastScene = aiRecords[aiRecords.length - 1]
    expect(lastScene.blocks).toEqual([])
    expect(lastScene.lyrics).toBe('[Instrumental Outro — High Energy]')

    // Pure instrumental deterministic fallback
    const instSong = await Song.create({
      creatorId: creator.id,
      title: 'Pure Inst Fallback',
      artist: 'DJ Test',
      theme: 'Neon Sci-Fi',
      durationSecs: 16,
      rawLyrics: '[Instrumental]',
      status: 'GENERATING',
      transcriptionSegments: [],
    })
    const instJob = await GenerationJob.create({ songId: instSong.id, status: 'PROCESSING' })
    mockChatCreate.mockRejectedValue(new Error('LLM offline'))

    const fallbackRecords = await generateScenePlan(instJob.id, instSong.id, {
      visualStyle: 'neon-sci-fi',
      scenePacing: 'dynamic',
      audioEnergyProfile: {
        durationSecs: 16,
        binDurationSecs: 1,
        referenceRms: 0.4,
        bins: Array.from({ length: 16 }, (_, s) => ({ start: s, end: s + 1, rms: 0.36, energy: 0.9 })),
      },
    })

    expect(fallbackRecords.length).toBeGreaterThanOrEqual(3)
    expect(fallbackRecords.every((r) => r.blocks.length === 0)).toBe(true)
    expect(fallbackRecords.every((r) => /^\[Instrumental/.test(r.lyrics))).toBe(true)
    for (let i = 1; i < fallbackRecords.length; i += 1) {
      expect(fallbackRecords[i].visualPrompt).not.toBe(fallbackRecords[i - 1].visualPrompt)
    }
  })

  it('rejects duplicate prompts within the same consecutive instrumental run while allowing reuse across separate drops', () => {
    const sameRunTimeline = [
      { kind: 'instrumental', start: 0, end: 4, text: '[Instrumental Drop — High Energy]' },
      { kind: 'instrumental', start: 4, end: 8, text: '[Instrumental Drop — High Energy]' },
      { kind: 'instrumental', start: 8, end: 12, text: '[Instrumental Drop — High Energy]' },
    ]

    // Adjacent duplicate (even with continuity suffix) must be rejected
    expect(() => validateScenePlanResponse({
      scenes: [
        { startBlock: 0, endBlock: 0, visualPrompt: 'Towering neon cyclone.' },
        { startBlock: 1, endBlock: 1, visualPrompt: 'Towering neon cyclone. Repeat of earlier scene for chorus continuity.' },
        { startBlock: 2, endBlock: 2, visualPrompt: 'Overhead view of glowing rings.' },
      ],
    }, 3, sameRunTimeline)).toThrow(/consecutive instrumental run/i)

    // Non-adjacent duplicate within the same consecutive run must also be rejected
    expect(() => validateScenePlanResponse({
      scenes: [
        { startBlock: 0, endBlock: 0, visualPrompt: 'Towering neon cyclone.' },
        { startBlock: 1, endBlock: 1, visualPrompt: 'Sweeping close-up through shards.' },
        { startBlock: 2, endBlock: 2, visualPrompt: 'Towering neon cyclone.' },
      ],
    }, 3, sameRunTimeline)).toThrow(/consecutive instrumental run/i)

    // Separate drop after a vocal scene may reuse Drop 1's distinct shot sequence
    const separateDropsTimeline = [
      { kind: 'instrumental', start: 0, end: 4, text: '[Instrumental Drop — High Energy]' },
      { kind: 'instrumental', start: 4, end: 8, text: '[Instrumental Drop — High Energy]' },
      { kind: 'vocal', start: 8, end: 12, text: 'Why are you my clarity' },
      { kind: 'instrumental', start: 12, end: 16, text: '[Instrumental Drop — High Energy]' },
      { kind: 'instrumental', start: 16, end: 20, text: '[Instrumental Drop — High Energy]' },
    ]

    const valid = validateScenePlanResponse({
      scenes: [
        { startBlock: 0, endBlock: 0, visualPrompt: 'Wide eruption of frozen waves.' },
        { startBlock: 1, endBlock: 1, visualPrompt: 'Low-angle orbit through flying glass.' },
        { startBlock: 2, endBlock: 2, visualPrompt: 'Close-up beneath prism light.' },
        { startBlock: 3, endBlock: 3, visualPrompt: 'Wide eruption of frozen waves. Repeat of earlier scene for chorus continuity.' },
        { startBlock: 4, endBlock: 4, visualPrompt: 'Low-angle orbit through flying glass. Repeat of earlier scene for chorus continuity.' },
      ],
    }, 5, separateDropsTimeline)
    expect(valid).toHaveLength(5)
  })

  it('labels multi-shot instrumental runs and retries when the LLM repeats a same-run instrumental prompt', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Clarity Multi-Shot Test',
      artist: 'DJ Test',
      theme: 'Synthwave Glow',
      durationSecs: 20,
      rawLyrics: 'If our love is tragedy',
      status: 'GENERATING',
      transcriptionSegments: [
        { id: 'v1', start: 0, end: 5, text: 'If our love is tragedy' },
      ],
    })
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' })

    const bins = Array.from({ length: 20 }, (_, s) => ({
      start: s,
      end: s + 1,
      rms: 0.35,
      energy: s >= 5 ? 0.92 : 0.55,
    }))
    const energyProfile = { durationSecs: 20, binDurationSecs: 1, referenceRms: 0.4, bins }

    const timeline = buildInterleavedTimeline(song.transcriptionSegments, {
      durationSecs: 20,
      pacingKey: 'dynamic',
      energyProfile,
    })
    const instIndices = timeline
      .map((item, idx) => (item.kind === 'instrumental' ? idx : -1))
      .filter((idx) => idx >= 0)
    expect(instIndices.length).toBeGreaterThanOrEqual(3)

    // First attempt illegally repeats one prompt across consecutive instrumental shots
    mockChatCreate
      .mockResolvedValueOnce({
        choices: [{
          message: {
            content: JSON.stringify({
              chosenTheme: 'Synthwave Glow',
              visualStyle: 'Frozen ocean illuminated by cyan and crimson light.',
              scenes: timeline.map((item, idx) => ({
                startBlock: idx,
                endBlock: idx,
                visualPrompt: item.kind === 'instrumental'
                  ? (idx === instIndices[0]
                    ? 'Towering frozen ocean cyclone erupts upward.'
                    : 'Towering frozen ocean cyclone erupts upward. Repeat of earlier scene for chorus continuity.')
                  : 'Lovers stand on cracked ice under dim cyan sky.',
              })),
            }),
          },
        }],
      })
      // Second attempt (repair retry) returns distinct progression shots
      .mockResolvedValueOnce({
        choices: [{
          message: {
            content: JSON.stringify({
              chosenTheme: 'Synthwave Glow',
              visualStyle: 'Frozen ocean illuminated by cyan and crimson light.',
              scenes: timeline.map((item, idx) => ({
                startBlock: idx,
                endBlock: idx,
                visualPrompt: item.kind === 'instrumental'
                  ? `Distinct instrumental shot ${idx} with unique camera angle and lighting.`
                  : 'Lovers stand on cracked ice under dim cyan sky.',
              })),
            }),
          },
        }],
      })

    const records = await generateScenePlan(job.id, song.id, {
      visualStyle: 'synthwave-glow',
      scenePacing: 'dynamic',
      audioEnergyProfile: energyProfile,
    })

    expect(mockChatCreate).toHaveBeenCalledTimes(2)
    const firstUserPrompt = mockChatCreate.mock.calls[0][0].messages[1].content
    expect(firstUserPrompt).toContain(`shot 1 of ${instIndices.length}`)
    expect(firstUserPrompt).toContain(`shot 2 of ${instIndices.length}`)
    expect(firstUserPrompt).toContain(`shot ${instIndices.length} of ${instIndices.length}`)

    const retryUserPrompt = mockChatCreate.mock.calls[1][0].messages[1].content
    expect(retryUserPrompt).toMatch(/consecutive instrumental run/i)

    const instPrompts = records
      .filter((r) => /^\[Instrumental/.test(r.lyrics))
      .map((r) => r.visualPrompt)
    expect(new Set(instPrompts).size).toBe(instIndices.length)
  })
})

describe('frameGenerator cache isolation for instrumental scenes', () => {
  it('generates distinct images for distinct instrumental prompts while caching repeated drops and vocal choruses', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Cache Key Test',
      artist: 'DJ Test',
      status: 'GENERATING',
    })
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' })

    await SceneSegment.bulkCreate([
      {
        songId: song.id,
        startTime: 0,
        endTime: 4,
        lyrics: '[Instrumental Drop — High Energy]',
        visualPrompt: 'Explosive cyan laser prism cathedral.',
        blocks: [],
      },
      {
        songId: song.id,
        startTime: 4,
        endTime: 8,
        lyrics: '[Instrumental Drop — High Energy]',
        visualPrompt: 'Golden shockwave ripples across midnight ocean.',
        blocks: [],
      },
      {
        songId: song.id,
        startTime: 8,
        endTime: 12,
        lyrics: '[Instrumental Drop — High Energy]',
        visualPrompt: 'Explosive cyan laser prism cathedral. Repeat of earlier scene for chorus continuity.',
        blocks: [],
      },
      {
        songId: song.id,
        startTime: 12,
        endTime: 16,
        lyrics: 'Why are you my clarity',
        visualPrompt: 'Vocal chorus frame A.',
        blocks: [],
      },
      {
        songId: song.id,
        startTime: 16,
        endTime: 20,
        lyrics: 'Why are you my clarity!',
        visualPrompt: 'Vocal chorus frame B.',
        blocks: [],
      },
    ])

    await generateFrames(job.id, song.id)

    // 3 unique calls: prism cathedral, midnight ocean, vocal chorus
    expect(mockImagesGenerate).toHaveBeenCalledTimes(3)

    const savedSegments = await SceneSegment.findAll({
      where: { songId: song.id },
      order: [['startTime', 'ASC']],
      include: [{ model: GeneratedFrame, as: 'generatedFrames' }],
    })
    const urls = savedSegments.map((s) => s.generatedFrames[0]?.imageUrl)
    expect(urls[0]).toBeTruthy()
    expect(urls[1]).toBeTruthy()
    expect(urls[0]).not.toBe(urls[1])
    expect(urls[2]).toBe(urls[0])
    expect(urls[3]).toBe(urls[4])
  })
})

describe('generationController pure-instrumental flow & prompt regeneration', () => {
  it('handles Whisper 422 + placeholder lyrics as a pure instrumental and pauses in AWAITING_REVIEW', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Clarity Instrumental',
      artist: 'DJ Test',
      rawLyrics: 'Instrumental / AI Transcribed',
      sourceYoutubeUrl: 'https://www.youtube.com/watch?v=inst1234567',
      audioUrl: 'https://media.example/clarity-inst.mp3',
      status: 'GENERATING',
    })
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' })

    mockDownloadMediaFromUrl.mockResolvedValue({
      filePath: sampleWav,
      fileName: 'test_instrumental_energy.wav',
      mimeType: 'audio/wav',
      cleanup: jest.fn().mockResolvedValue(undefined),
    })
    jest.spyOn(aiStorageService, 'uploadAudioStream').mockResolvedValue({
      audioUrl: 'https://media.example/clarity-inst.mp3',
      audioPublicId: 'audio/clarity-inst',
      duration: 18,
    })
    const noVocalsErr = new Error('No usable vocals were detected.')
    noVocalsErr.status = 422
    mockTranscribeMediaBuffer.mockRejectedValue(noVocalsErr)

    // Let scene planner use deterministic fallback cleanly without depending on LLM slot count
    mockChatCreate.mockRejectedValue(new Error('Skip LLM for fallback verification'))

    await runGenerationPipeline(job.id)

    await job.reload()
    await song.reload()
    const segments = await SceneSegment.findAll({
      where: { songId: song.id },
      order: [['startTime', 'ASC']],
    })

    expect(job.status).toBe('AWAITING_REVIEW')
    expect(song.rawLyrics).toBe('[Instrumental]')
    expect(song.transcriptionSegments).toEqual([])
    expect(segments.length).toBeGreaterThanOrEqual(2)
    expect(segments.every((s) => /^\[Instrumental/.test(s.lyrics))).toBe(true)
    expect(segments.some((s) => s.lyrics.includes('Instrumental / AI Transcribed'))).toBe(false)
    expect(segments.every((s) => s.blocks.length === 0)).toBe(true)
  })

  it('allows POST /api/generation/scene/regenerate-prompt with empty or instrumental lyrics', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Clarity',
      artist: 'Zedd',
      theme: 'Synthwave Glow',
      rawLyrics: '[Instrumental]',
      status: 'GENERATING',
    })

    mockChatCreate.mockResolvedValueOnce({
      choices: [{
        message: {
          content: JSON.stringify({
            visualPrompt: 'Towering magenta and cyan aurora waves surging across a dark prism valley.',
          }),
        },
      }],
    })

    const res = await request(app)
      .post('/api/generation/scene/regenerate-prompt')
      .set(auth(creatorToken))
      .send({
        songId: song.id,
        lyrics: '',
        sceneContext: {
          startTime: 45,
          endTime: 49,
          label: '[Instrumental Drop — High Energy]',
        },
      })

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.visualPrompt).toContain('aurora waves')
    expect(mockChatCreate.mock.calls[0][0].messages[1].content).toContain('[Instrumental Drop — High Energy]')
    expect(mockChatCreate.mock.calls[0][0].messages[1].content).toContain('45.00s - 49.00s')
  })

  it('persists Whisper-detected language when song languages are empty and preserves creator selections', async () => {
    const emptyLangSong = await Song.create({
      creatorId: creator.id,
      title: 'Homeward',
      artist: 'SG Singer',
      languages: [],
      otherLanguages: [],
      sourceYoutubeUrl: 'https://www.youtube.com/watch?v=langempty12',
      audioUrl: 'https://media.example/homeward.mp3',
      status: 'GENERATING',
    })
    const emptyLangJob = await GenerationJob.create({ songId: emptyLangSong.id, status: 'PROCESSING' })

    const chosenLangSong = await Song.create({
      creatorId: creator.id,
      title: 'Rasa Sayang',
      artist: 'SG Choir',
      language: 'Malay',
      languages: ['Malay'],
      otherLanguages: [],
      sourceYoutubeUrl: 'https://www.youtube.com/watch?v=langchosen1',
      audioUrl: 'https://media.example/rasa.mp3',
      status: 'GENERATING',
    })
    const chosenLangJob = await GenerationJob.create({ songId: chosenLangSong.id, status: 'PROCESSING' })

    mockDownloadMediaFromUrl.mockImplementation(async () => ({
      filePath: sampleWav,
      fileName: 'test_instrumental_energy.wav',
      mimeType: 'audio/wav',
      cleanup: jest.fn().mockResolvedValue(undefined),
    }))
    jest.spyOn(aiStorageService, 'uploadAudioStream').mockResolvedValue({
      audioUrl: 'https://media.example/homeward.mp3',
      audioPublicId: 'audio/homeward',
      duration: 18,
    })
    mockTranscribeMediaBuffer.mockResolvedValue({
      detectedLanguage: 'English',
      detectedLanguages: ['English'],
      detectedOtherLanguages: [],
      segments: [{ start: 0, end: 4, text: 'Walking home tonight' }],
    })
    mockChatCreate.mockRejectedValue(new Error('Skip LLM for fallback verification'))

    await runGenerationPipeline(emptyLangJob.id)
    await emptyLangSong.reload()
    expect(emptyLangSong.languages).toEqual(['English'])
    expect(emptyLangSong.language).toBe('English')

    await runGenerationPipeline(chosenLangJob.id)
    await chosenLangSong.reload()
    expect(chosenLangSong.languages).toEqual(['Malay'])
    expect(chosenLangSong.language).toBe('Malay')
  })
})
