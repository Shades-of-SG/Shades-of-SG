const mockChatCreate = jest.fn()
const mockImagesGenerate = jest.fn()
const mockCloudinaryUpload = jest.fn()

jest.mock('openai', () => ({
  OpenAI: jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockChatCreate } },
    images: { generate: mockImagesGenerate },
  })),
}))

jest.mock('../config/cloudinary', () => ({
  uploader: {
    upload: (...args) => mockCloudinaryUpload(...args),
  },
}))

jest.mock('../services/aiStorageService', () => ({
  uploadImageFromUrl: jest.fn().mockResolvedValue('https://cdn.example/uploaded.jpg'),
}))

jest.mock('../models', () => ({
  GenerationJob: { findByPk: jest.fn() },
  Song: { findByPk: jest.fn() },
  SceneSegment: {
    destroy: jest.fn().mockResolvedValue(true),
    bulkCreate: jest.fn().mockImplementation((records) => Promise.resolve(records)),
    findAll: jest.fn().mockResolvedValue([]),
  },
  GeneratedFrame: { create: jest.fn().mockResolvedValue({}) },
  Instrument: { findAll: jest.fn().mockResolvedValue([]) },
  TriviaQuestion: {
    destroy: jest.fn().mockResolvedValue(true),
    bulkCreate: jest.fn().mockResolvedValue([]),
  },
  SongInstrument: {
    destroy: jest.fn().mockResolvedValue(true),
    bulkCreate: jest.fn().mockResolvedValue([]),
  },
}))

const {
  resolveVisualStyle,
  normalizeScenePacing,
  normalizeVideoAspectRatio,
  getAspectRatioConfig,
  isHeritageTheme,
} = require('../config/visualStyles')
const { generateScenePlan } = require('../services/aiScenePlanner')
const { generateSingleFrame, normalizeCacheKey } = require('../services/frameGenerator')
const { optimizeImageUrlForAssembly } = require('../services/videoAssembler')
const { generateSongCurationDetails } = require('../services/aiCurationPlanner')
const { resetOpenAiTextClientForTests } = require('../services/openaiTextClient')
const { GenerationJob, Song, SceneSegment, Instrument } = require('../models')

describe('visualStyles config helpers', () => {
  it('resolves presets, legacy names, and custom themes', () => {
    expect(resolveVisualStyle('').key).toBe('auto')
    expect(resolveVisualStyle('Standard').key).toBe('auto')
    expect(resolveVisualStyle('anime').theme).toBe('Anime')
    expect(resolveVisualStyle('Singaporean Heritage').key).toBe('singapore-heritage')
    expect(resolveVisualStyle('Noir Detective')).toMatchObject({
      key: 'custom',
      theme: 'Noir Detective',
    })
  })

  it('normalizes scene pacing values safely', () => {
    expect(normalizeScenePacing('line-by-line')).toBe('line_by_line')
    expect(normalizeScenePacing('line_by_line')).toBe('line_by_line')
    expect(normalizeScenePacing('standard')).toBe('standard')
    expect(normalizeScenePacing('unknown')).toBe('dynamic')
    expect(normalizeScenePacing()).toBe('dynamic')
  })

  it('detects heritage themes without flagging stylized presets', () => {
    expect(isHeritageTheme('Singapore Heritage')).toBe(true)
    expect(isHeritageTheme('National Day Pop')).toBe(true)
    expect(isHeritageTheme('Anime')).toBe(false)
    expect(isHeritageTheme('Neon Sci-Fi')).toBe(false)
  })

  it('normalizes video aspect ratio presets and aliases safely', () => {
    expect(normalizeVideoAspectRatio('1:1')).toBe('1:1')
    expect(normalizeVideoAspectRatio('holobox')).toBe('1:1')
    expect(normalizeVideoAspectRatio('9x16')).toBe('9:16')
    expect(normalizeVideoAspectRatio('widescreen')).toBe('16:9')
    expect(normalizeVideoAspectRatio('unknown')).toBe('16:9')
    expect(normalizeVideoAspectRatio('unknown', null)).toBeNull()
    expect(getAspectRatioConfig('1:1')).toMatchObject({
      key: '1:1',
      imageSize: '1024x1024',
      videoWidth: 720,
      videoHeight: 720,
    })
    expect(getAspectRatioConfig('9:16')).toMatchObject({
      key: '9:16',
      imageSize: '1024x1792',
      videoWidth: 540,
      videoHeight: 960,
    })
  })
})

describe('aiScenePlanner visual styles & pacing', () => {
  const originalKey = process.env.OPENAI_API_KEY

  beforeEach(() => {
    jest.clearAllMocks()
    resetOpenAiTextClientForTests()
    process.env.OPENAI_API_KEY = 'test-key'
  })

  afterAll(() => {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  })

  it('persists AI-chosen theme in auto mode when song theme is Auto or Standard', async () => {
    const mockUpdate = jest.fn().mockResolvedValue(true)
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-auto', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-auto',
      title: 'Midnight Drift',
      artist: 'Nova',
      theme: 'Auto',
      transcriptionSegments: [{ id: 'b0', start: 0, end: 4, text: 'Racing neon highways in the rain' }],
      update: mockUpdate,
    })
    mockChatCreate.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            chosenTheme: 'Neon Sci-Fi',
            visualStyle: 'Electric cyan and magenta rain-slicked futuristic highways.',
            scenes: [{ startBlock: 0, endBlock: 0, visualPrompt: 'Cyberpunk coupe drifting under glowing holographic arches.' }],
          }),
        },
      }],
    })

    const scenes = await generateScenePlan('job-auto', 'song-auto', { visualStyle: 'auto', scenePacing: 'dynamic' })

    expect(mockUpdate).toHaveBeenCalledWith({ theme: 'Neon Sci-Fi' })
    expect(scenes).toHaveLength(1)
    expect(mockChatCreate.mock.calls[0][0].messages[0].content).not.toContain("Singapore's rich heritage")
  })

  it('injects anime art direction rubric without hardcoded Singapore heritage text', async () => {
    const mockUpdate = jest.fn().mockResolvedValue(true)
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-anime', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-anime',
      title: 'Starlight Promise',
      artist: 'Kira',
      theme: 'Anime',
      transcriptionSegments: [{ id: 'b0', start: 0, end: 3.5, text: 'Lanterns rise into the twilight sky' }],
      update: mockUpdate,
    })
    mockChatCreate.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            chosenTheme: 'Anime',
            visualStyle: 'Theatrical anime dusk palette with crisp linework.',
            scenes: [{ startBlock: 0, endBlock: 0, visualPrompt: 'Anime silhouette beneath drifting sky lanterns.' }],
          }),
        },
      }],
    })

    await generateScenePlan('job-anime', 'song-anime', { visualStyle: 'anime', scenePacing: 'line_by_line', videoAspectRatio: '1:1' })

    const systemContent = mockChatCreate.mock.calls[0][0].messages[0].content
    expect(systemContent).toContain('Japanese theatrical anime film still')
    expect(systemContent).toContain('LINE-BY-LINE PACING')
    expect(systemContent).toContain('Square 1:1 composition')
    expect(systemContent).not.toContain("Singapore's rich heritage")
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('isolates one block per scene in line_by_line deterministic fallback', async () => {
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-lbl', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-lbl',
      title: 'Fast Cuts',
      artist: 'Artist',
      theme: 'Synthwave Glow',
      transcriptionSegments: [
        { id: 'b0', start: 0, end: 2.5, text: 'First lyric line' },
        { id: 'b1', start: 2.5, end: 5.0, text: 'Second lyric line' },
        { id: 'b2', start: 5.0, end: 7.5, text: 'First lyric line' },
      ],
    })
    mockChatCreate.mockRejectedValue(new Error('Provider down'))

    const scenes = await generateScenePlan('job-lbl', 'song-lbl', { scenePacing: 'line_by_line' })

    expect(scenes).toHaveLength(3)
    expect(scenes.map((s) => s.lyrics)).toEqual(['First lyric line', 'Second lyric line', 'First lyric line'])
    expect(scenes[0].visualPrompt).toBe(scenes[2].visualPrompt)
    expect(SceneSegment.bulkCreate).toHaveBeenCalled()
  })
})

describe('frameGenerator quality defaults', () => {
  const originalQuality = process.env.OPENAI_IMAGE_QUALITY
  const originalCompression = process.env.OPENAI_IMAGE_COMPRESSION
  const originalModel = process.env.OPENAI_IMAGE_MODEL
  const originalFallbackModel = process.env.OPENAI_IMAGE_FALLBACK_MODEL

  beforeEach(() => {
    jest.clearAllMocks()
    delete process.env.OPENAI_IMAGE_QUALITY
    delete process.env.OPENAI_IMAGE_COMPRESSION
    delete process.env.OPENAI_IMAGE_MODEL
    delete process.env.OPENAI_IMAGE_FALLBACK_MODEL
  })

  afterAll(() => {
    if (originalQuality === undefined) delete process.env.OPENAI_IMAGE_QUALITY
    else process.env.OPENAI_IMAGE_QUALITY = originalQuality
    if (originalCompression === undefined) delete process.env.OPENAI_IMAGE_COMPRESSION
    else process.env.OPENAI_IMAGE_COMPRESSION = originalCompression
    if (originalModel === undefined) delete process.env.OPENAI_IMAGE_MODEL
    else process.env.OPENAI_IMAGE_MODEL = originalModel
    if (originalFallbackModel === undefined) delete process.env.OPENAI_IMAGE_FALLBACK_MODEL
    else process.env.OPENAI_IMAGE_FALLBACK_MODEL = originalFallbackModel
  })

  it('calls gpt-image-2.6-sunburst with high quality, 1792x1024 size, jpeg format, and compression 95', async () => {
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: 'ZmFrZQ==' }] })
    mockCloudinaryUpload.mockImplementation((_dataUri, _opts, cb) => cb(null, { secure_url: 'https://res.cloudinary.com/demo/image.jpg' }))

    const url = await generateSingleFrame('Luminous anime sky over ocean horizon')

    expect(url).toBe('https://res.cloudinary.com/demo/image.jpg')
    expect(mockImagesGenerate).toHaveBeenCalledWith({
      model: 'gpt-image-2.6-sunburst',
      prompt: 'Luminous anime sky over ocean horizon',
      size: '1792x1024',
      quality: 'high',
      output_format: 'jpeg',
      output_compression: 95,
      n: 1,
    })
  })

  it('falls back to gpt-image-2.5-sunburst with matching quality, jpeg format, and compression when primary fails', async () => {
    mockImagesGenerate
      .mockRejectedValueOnce(new Error('Model unavailable'))
      .mockResolvedValueOnce({ data: [{ b64_json: 'ZmFrZQ==' }] })
    mockCloudinaryUpload.mockImplementation((_dataUri, _opts, cb) => cb(null, { secure_url: 'https://res.cloudinary.com/demo/fallback.jpg' }))

    const url = await generateSingleFrame('Luminous anime sky over ocean horizon')

    expect(url).toBe('https://res.cloudinary.com/demo/fallback.jpg')
    expect(mockImagesGenerate).toHaveBeenCalledTimes(2)
    expect(mockImagesGenerate).toHaveBeenNthCalledWith(2, {
      model: 'gpt-image-2.5-sunburst',
      prompt: expect.any(String),
      size: '1792x1024',
      quality: 'high',
      output_format: 'jpeg',
      output_compression: 95,
      n: 1,
    })
    expect(mockCloudinaryUpload).toHaveBeenCalledWith(
      'data:image/jpeg;base64,ZmFrZQ==',
      expect.objectContaining({ folder: 'shades-of-sg/frames', resource_type: 'image' }),
      expect.any(Function),
    )
  })

  it('uses 1024x1024 for 1:1 and 1024x1792 for 9:16 and matches Cloudinary assembly resize', async () => {
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: 'ZmFrZQ==' }] })
    mockCloudinaryUpload.mockImplementation((_dataUri, _opts, cb) => cb(null, { secure_url: 'https://res.cloudinary.com/demo/image.jpg' }))

    await generateSingleFrame('Centered Holobox scene', { aspectRatio: '1:1' })
    expect(mockImagesGenerate).toHaveBeenLastCalledWith(expect.objectContaining({ size: '1024x1024' }))

    await generateSingleFrame('Vertical portrait scene', { aspectRatio: '9:16' })
    expect(mockImagesGenerate).toHaveBeenLastCalledWith(expect.objectContaining({ size: '1024x1792' }))

    expect(
      optimizeImageUrlForAssembly('https://res.cloudinary.com/demo/image/upload/v1/frame.jpg', { width: 720, height: 720 }),
    ).toBe('https://res.cloudinary.com/demo/image/upload/w_720,h_720,c_fill,f_jpg,q_auto:good/v1/frame.jpg')
  })
})

describe('aiCurationPlanner adaptive context', () => {
  const originalKey = process.env.OPENAI_API_KEY

  beforeEach(() => {
    jest.clearAllMocks()
    resetOpenAiTextClientForTests()
    process.env.OPENAI_API_KEY = 'test-key'
    Instrument.findAll.mockResolvedValue([
      { id: 'inst-1', name: 'Erhu', origin: 'Chinese heritage', description: 'Two-string fiddle' },
    ])
  })

  afterAll(() => {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  })

  it('uses adaptive music storytelling for non-heritage themes like Anime', async () => {
    Song.findByPk.mockResolvedValue({
      id: 'song-anime-cur',
      title: 'Starlight Promise',
      artist: 'Kira',
      theme: 'Anime',
      description: 'AI Generated',
      rawLyrics: 'Chasing comets past the midnight train',
      update: jest.fn().mockResolvedValue(true),
    })
    mockChatCreate.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            songDescription: 'A soaring anime-inspired anthem about chasing distant dreams.',
            aiSummary: 'Paragraph 1.\n\nParagraph 2.\n\nParagraph 3.',
            culturalSummary: 'An energetic synth-pop story.',
            trivia: [],
            matchedInstrumentIds: ['inst-1'],
          }),
        },
      }],
    })

    await generateSongCurationDetails('song-anime-cur')

    const systemContent = mockChatCreate.mock.calls[0][0].messages[0].content
    expect(systemContent).toContain('Do NOT fabricate Singapore historical or National Day claims')
    expect(systemContent).not.toContain('Singapore culture enthusiasts')
  })

  it('keeps Singapore heritage guidance for Singapore Heritage songs', async () => {
    Song.findByPk.mockResolvedValue({
      id: 'song-sg-cur',
      title: 'Home by the Bay',
      artist: 'Local Band',
      theme: 'Singapore Heritage',
      description: 'AI Generated',
      rawLyrics: 'Walking home along the kampong lane',
      update: jest.fn().mockResolvedValue(true),
    })
    mockChatCreate.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            songDescription: 'A warm tribute to Singapore communities.',
            aiSummary: 'Paragraph 1.\n\nParagraph 2.\n\nParagraph 3.',
            culturalSummary: 'Celebrates Singapore heritage.',
            trivia: [],
            matchedInstrumentIds: ['inst-1'],
          }),
        },
      }],
    })

    await generateSongCurationDetails('song-sg-cur')

    const systemContent = mockChatCreate.mock.calls[0][0].messages[0].content
    expect(systemContent).toContain('Singapore culture enthusiasts')
    expect(systemContent).toContain('Singapore heritage context')
  })
})

describe('multilingual chorus normalization in scene planning and frame caching', () => {
  const originalKey = process.env.OPENAI_API_KEY

  beforeEach(() => {
    jest.clearAllMocks()
    resetOpenAiTextClientForTests()
    process.env.OPENAI_API_KEY = 'test-key'
  })

  afterAll(() => {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalKey
  })

  it('does not collide unrelated mixed K-pop scenes sharing English filler words and deduplicates identical non-Latin choruses', async () => {
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-kpop', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-kpop',
      title: 'Starlight Seoul',
      artist: 'Luna',
      theme: 'Synthwave Glow',
      transcriptionSegments: [
        { id: 'b0', start: 0, end: 4, text: '오늘도 나는 너를 생각해 yeah' },
        { id: 'b1', start: 4, end: 8, text: '어둠 속에서 별을 바라봐 yeah' },
        { id: 'b2', start: 8, end: 12, text: '君の名は今日も風の中で' },
        { id: 'b3', start: 12, end: 16, text: '君の名は今日も風の中で' },
      ],
      update: jest.fn().mockResolvedValue(true),
    })
    mockChatCreate.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            chosenTheme: 'Synthwave Glow',
            visualStyle: 'Neon Seoul night rain with magenta reflections.',
            scenes: [
              { startBlock: 0, endBlock: 0, visualPrompt: 'Warm rooftop daydream under pastel dusk sky.' },
              { startBlock: 1, endBlock: 1, visualPrompt: 'Lonely silhouette gazing at stars from a dark alley.' },
              { startBlock: 2, endBlock: 2, visualPrompt: 'Wind sweeping cherry blossoms across a twilight hill.' },
              { startBlock: 3, endBlock: 3, visualPrompt: 'Different prompt that should unify to first Japanese chorus.' },
            ],
          }),
        },
      }],
    })

    const scenes = await generateScenePlan('job-kpop', 'song-kpop', {
      visualStyle: 'synthwave-glow',
      scenePacing: 'line_by_line',
    })

    expect(scenes).toHaveLength(4)
    expect(scenes[0].visualPrompt).toBe('Warm rooftop daydream under pastel dusk sky.')
    expect(scenes[1].visualPrompt).toBe('Lonely silhouette gazing at stars from a dark alley.')
    expect(scenes[2].visualPrompt).toBe('Wind sweeping cherry blossoms across a twilight hill.')
    expect(scenes[3].visualPrompt).toBe('Wind sweeping cherry blossoms across a twilight hill.')

    expect(normalizeCacheKey(scenes[0].lyrics)).not.toBe(normalizeCacheKey(scenes[1].lyrics))
    expect(normalizeCacheKey(scenes[2].lyrics)).toBe(normalizeCacheKey(scenes[3].lyrics))
  })
})
