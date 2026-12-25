const fs = require('fs')
const path = require('path')

process.env.DATABASE_URL = ''
const databasePath = path.join(__dirname, 'generation-cancel.test.sqlite')
process.env.DB_STORAGE = databasePath
process.env.OPENAI_API_KEY = 'test-key'
process.env.OPENAI_IMAGE_BATCH_COOLDOWN_MS = '0'

const mockImagesGenerate = jest.fn()
const mockCloudinaryUpload = jest.fn()

jest.mock('openai', () => ({
  OpenAI: jest.fn().mockImplementation(() => ({
    images: { generate: mockImagesGenerate },
  })),
}))

jest.mock('../config/cloudinary', () => ({
  uploader: {
    upload: (...args) => mockCloudinaryUpload(...args),
  },
}))

const request = require('supertest')
const app = require('../server')
const { GenerationJob, GeneratedFrame, SceneSegment, Song, User, sequelize } = require('../models')
const { createToken, hashPassword } = require('../services/authService')
const { generateFrames } = require('../services/frameGenerator')

let creatorA
let creatorB
let tokenA
let tokenB

beforeAll(async () => {
  await sequelize.sync({ force: true })
  creatorA = await User.create({
    email: 'cancel-creator-a@example.com',
    name: 'Creator A',
    passwordHash: hashPassword('password123'),
    role: 'CREATOR',
  })
  creatorB = await User.create({
    email: 'cancel-creator-b@example.com',
    name: 'Creator B',
    passwordHash: hashPassword('password123'),
    role: 'CREATOR',
  })
  tokenA = createToken(creatorA)
  tokenB = createToken(creatorB)
})

beforeEach(() => {
  mockImagesGenerate.mockReset()
  mockCloudinaryUpload.mockReset()
})

afterAll(async () => {
  await sequelize.close()
  if (fs.existsSync(databasePath)) fs.unlinkSync(databasePath)
})

describe('generation cancel endpoint and per-chunk halt', () => {
  test('POST /api/generation/:jobId/cancel stops a PROCESSING job, reverts song status, enforces ownership, and rejects non-active jobs', async () => {
    const song = await Song.create({
      creatorId: creatorA.id,
      title: 'Cancelable Song',
      status: 'GENERATING',
    })
    const job = await GenerationJob.create({
      songId: song.id,
      status: 'PROCESSING',
    })

    // Creator B cannot cancel Creator A's job
    const forbidden = await request(app)
      .post(`/api/generation/${job.id}/cancel`)
      .set('Authorization', `Bearer ${tokenB}`)
    expect(forbidden.status).toBe(404)

    // Creator A cancels successfully
    const ok = await request(app)
      .post(`/api/generation/${job.id}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({
      success: true,
      message: 'Generation stopped.',
      data: { id: job.id, status: 'FAILED', errorMessage: 'Generation stopped by creator.' },
    })

    await job.reload()
    await song.reload()
    expect(job.status).toBe('FAILED')
    expect(job.errorMessage).toBe('Generation stopped by creator.')
    expect(song.status).toBe('DRAFT')

    // Reject cancelling a FAILED job
    const alreadyFailed = await request(app)
      .post(`/api/generation/${job.id}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
    expect(alreadyFailed.status).toBe(409)

    // Reject cancelling a COMPLETED job
    const completedSong = await Song.create({
      creatorId: creatorA.id,
      title: 'Done Song',
      status: 'READY',
      videoUrl: 'https://cdn.example/done.mp4',
    })
    const completedJob = await GenerationJob.create({
      songId: completedSong.id,
      status: 'COMPLETED',
    })
    const completedRes = await request(app)
      .post(`/api/generation/${completedJob.id}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
    expect(completedRes.status).toBe(409)

    // Cancelling a job on a song with existing videoUrl restores READY
    const regenSong = await Song.create({
      creatorId: creatorA.id,
      title: 'Regen Song',
      status: 'GENERATING',
      videoUrl: 'https://cdn.example/existing.mp4',
    })
    const regenJob = await GenerationJob.create({
      songId: regenSong.id,
      status: 'QUEUED',
    })
    const regenRes = await request(app)
      .post(`/api/generation/${regenJob.id}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`)
    expect(regenRes.status).toBe(200)
    await regenSong.reload()
    expect(regenSong.status).toBe('READY')
  })

  test('generateFrames halts before next chunk when job is cancelled and preserves stop message', async () => {
    const song = await Song.create({
      creatorId: creatorA.id,
      title: 'Chunk Halt Song',
      status: 'GENERATING',
    })
    const job = await GenerationJob.create({
      songId: song.id,
      status: 'PROCESSING',
    })

    await SceneSegment.bulkCreate([
      { songId: song.id, startTime: 0, endTime: 4, lyrics: 'Line one', visualPrompt: 'Scene one' },
      { songId: song.id, startTime: 4, endTime: 8, lyrics: 'Line two', visualPrompt: 'Scene two' },
      { songId: song.id, startTime: 8, endTime: 12, lyrics: 'Line three', visualPrompt: 'Scene three' },
      { songId: song.id, startTime: 12, endTime: 16, lyrics: 'Line four', visualPrompt: 'Scene four' },
    ])

    let callCount = 0
    mockImagesGenerate.mockImplementation(async () => {
      callCount += 1
      return { data: [{ b64_json: Buffer.from(`img-${callCount}`).toString('base64') }] }
    })

    let uploadedCount = 0
    mockCloudinaryUpload.mockImplementation((_dataUri, _opts, cb) => {
      uploadedCount += 1
      const current = uploadedCount
      const finish = async () => {
        // Flip the job to FAILED as soon as the second frame of chunk 1 uploads
        if (current === 2) {
          await job.update({ status: 'FAILED', errorMessage: 'Generation stopped by creator.' })
        }
        cb(null, { secure_url: `https://cdn.example/frame-${current}.jpg` })
      }
      finish()
    })

    await expect(generateFrames(job.id, song.id)).rejects.toMatchObject({
      isCancelled: true,
      message: 'Generation stopped by creator.',
    })

    // Chunk 2 (scenes 3 and 4) must never call OpenAI
    expect(mockImagesGenerate).toHaveBeenCalledTimes(2)
    expect(await GeneratedFrame.count()).toBe(0)

    await job.reload()
    expect(job.status).toBe('FAILED')
    expect(job.errorMessage).toBe('Generation stopped by creator.')
  })

  test('generateFrames reuses existing frames from earlier cancelled run instead of calling OpenAI again', async () => {
    const song = await Song.create({
      creatorId: creatorA.id,
      title: 'Resume Song',
      status: 'GENERATING',
    })
    const job = await GenerationJob.create({
      songId: song.id,
      status: 'PROCESSING',
    })

    const seg1 = await SceneSegment.create({
      songId: song.id,
      startTime: 0,
      endTime: 4,
      lyrics: 'Alpha line',
      visualPrompt: 'Alpha prompt',
    })
    await GeneratedFrame.create({
      sceneSegmentId: seg1.id,
      imageUrl: 'https://cdn.example/already-generated.jpg',
    })
    const seg2 = await SceneSegment.create({
      songId: song.id,
      startTime: 4,
      endTime: 8,
      lyrics: 'Beta line',
      visualPrompt: 'Beta prompt',
    })

    mockImagesGenerate.mockResolvedValue({
      data: [{ b64_json: Buffer.from('beta').toString('base64') }],
    })
    mockCloudinaryUpload.mockImplementation((_dataUri, _opts, cb) => {
      cb(null, { secure_url: 'https://cdn.example/beta.jpg' })
    })

    await generateFrames(job.id, song.id)

    expect(mockImagesGenerate).toHaveBeenCalledTimes(1)
    const seg1Frames = await GeneratedFrame.findAll({ where: { sceneSegmentId: seg1.id } })
    const seg2Frames = await GeneratedFrame.findAll({ where: { sceneSegmentId: seg2.id } })
    expect(seg1Frames).toHaveLength(1)
    expect(seg1Frames[0].imageUrl).toBe('https://cdn.example/already-generated.jpg')
    expect(seg2Frames).toHaveLength(1)
    expect(seg2Frames[0].imageUrl).toBe('https://cdn.example/beta.jpg')
  })
})
