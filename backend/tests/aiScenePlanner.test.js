/**
 * Owner: Htet Aung
 * Feature: AI Scene Generation
 */
const { generateScenePlan, buildDeterministicSceneBlocks } = require('../services/aiScenePlanner')

describe('buildDeterministicSceneBlocks', () => {
  it('groups 55 short Whisper segments (~3.27s each) for a 3-minute song into 25-30 scene blocks averaging ~6.5s', () => {
    const rawSegments = []
    let currentTime = 0.0
    for (let i = 1; i <= 55; i++) {
      const duration = 3.27
      const endTime = Number((currentTime + duration).toFixed(2))
      rawSegments.push({
        start: Number(currentTime.toFixed(2)),
        end: endTime,
        text: `Whisper line ${i} of song lyrics`,
      })
      currentTime = endTime
    }

    const blocks = buildDeterministicSceneBlocks(rawSegments)

    expect(blocks.length).toBeGreaterThanOrEqual(25)
    expect(blocks.length).toBeLessThanOrEqual(30)

    for (let i = 0; i < blocks.length - 1; i++) {
      const scene = blocks[i]
      const duration = scene.endTime - scene.startTime
      expect(duration).toBeGreaterThanOrEqual(5.0)
      expect(duration).toBeLessThanOrEqual(8.5)
    }

    expect(blocks[0].startTime).toBe(0.0)
    expect(blocks[blocks.length - 1].endTime).toBeCloseTo(179.85, 1)
  })

  it('locks repeating chorus lines into canonical scene blocks', () => {
    const chorusLines = [
      { start: 30.0, end: 33.2, text: 'Stand up for Singapore' },
      { start: 33.2, end: 36.5, text: 'Do your best for Singapore' },
    ]
    const repeatChorus = [
      { start: 120.0, end: 123.2, text: 'Stand up for Singapore' },
      { start: 123.2, end: 126.5, text: 'Do your best for Singapore' },
    ]

    const segments = [
      { start: 0, end: 6.5, text: 'Intro segment text line' },
      ...chorusLines,
      { start: 40, end: 46.5, text: 'Verse 1 text segment line' },
      ...repeatChorus,
    ]

    const blocks = buildDeterministicSceneBlocks(segments)

    const chorusBlock1 = blocks.find(b => b.lyrics.includes('Stand up for Singapore'))
    const chorusBlock2 = blocks.filter(b => b.lyrics.includes('Stand up for Singapore'))[1]

    expect(chorusBlock1).toBeDefined()
    expect(chorusBlock2).toBeDefined()
    expect(chorusBlock1.lyrics).toBe('Stand up for Singapore Do your best for Singapore')
    expect(chorusBlock2.lyrics).toBe('Stand up for Singapore Do your best for Singapore')
  })

  it('handles empty input gracefully', () => {
    expect(buildDeterministicSceneBlocks([])).toEqual([])
    expect(buildDeterministicSceneBlocks(null)).toEqual([])
  })
})

describe('buildHookAwareSceneBlocks', () => {
  const { buildHookAwareSceneBlocks } = require('../services/aiScenePlanner')

  it('isolates the main hook line into a standalone scene while grouping verse lines into 6-8s blocks', () => {
    const rawSegments = [
      { start: 0.0, end: 3.2, text: 'Raise your head to the skies' },
      { start: 3.2, end: 6.5, text: 'This is how we all begin' },
      { start: 6.5, end: 9.8, text: 'See the fire in your eyes' },
      { start: 9.8, end: 12.5, text: "Cause tomorrow's here today" },
      { start: 12.5, end: 16.0, text: 'Take the world by the hand' },
      { start: 16.0, end: 19.5, text: 'Step into a brand new day' },
      { start: 19.5, end: 22.0, text: "Cause tomorrow's here today" },
    ]

    const blocks = buildHookAwareSceneBlocks(rawSegments, "Cause tomorrow's here today")

    // Verse 1 (lines 1 & 2): 0.0s to 6.5s (6.5s duration)
    expect(blocks[0].startTime).toBe(0.0)
    expect(blocks[0].endTime).toBe(6.5)
    expect(blocks[0].lyrics).toBe('Raise your head to the skies This is how we all begin')

    // Verse 2 (line 3): 6.5s to 9.8s (3.3s duration before isolated hook)
    expect(blocks[1].startTime).toBe(6.5)
    expect(blocks[1].endTime).toBe(9.8)

    // Isolated Hook 1 (line 4): 9.8s to 12.5s (2.7s duration)
    expect(blocks[2].startTime).toBe(9.8)
    expect(blocks[2].endTime).toBe(12.5)
    expect(blocks[2].lyrics).toBe("Cause tomorrow's here today")

    // Verse 3 (lines 5 & 6): 12.5s to 19.5s (7.0s duration)
    expect(blocks[3].startTime).toBe(12.5)
    expect(blocks[3].endTime).toBe(19.5)

    // Isolated Hook 2 (line 7): 19.5s to 22.0s (2.5s duration)
    expect(blocks[4].startTime).toBe(19.5)
    expect(blocks[4].endTime).toBe(22.0)
    expect(blocks[4].lyrics).toBe("Cause tomorrow's here today")
  })

  it('handles empty or missing segments gracefully', () => {
    const { buildHookAwareSceneBlocks } = require('../services/aiScenePlanner')
    expect(buildHookAwareSceneBlocks([])).toEqual([])
    expect(buildHookAwareSceneBlocks(null)).toEqual([])
  })
})

describe('normalizeCacheKey helper logic', () => {
  const { normalizeCacheKey } = require('../services/frameGenerator')

  it('normalizes lyrics by stripping section headers, line breaks, punctuation, and extra whitespace', () => {
    const chorus1 = '[Chorus]\nStand Up For Singapore, Do Your Best!'
    const chorus2 = 'Stand up for Singapore! do your best'

    expect(normalizeCacheKey(chorus1)).toBe('stand up for singapore do your best')
    expect(normalizeCacheKey(chorus2)).toBe('stand up for singapore do your best')
    expect(normalizeCacheKey(chorus1)).toBe(normalizeCacheKey(chorus2))
  })

  it('keeps distinct mixed-language K-pop/J-pop lyrics separate and preserves pure non-Latin choruses', () => {
    const kpop1 = '오늘도 나는 너를 생각해 yeah'
    const kpop2 = '어둠 속에서 별을 바라봐 yeah'
    expect(normalizeCacheKey(kpop1)).not.toBe(normalizeCacheKey(kpop2))
    expect(normalizeCacheKey(kpop1)).toBe('오늘도 나는 너를 생각해 yeah')

    expect(normalizeCacheKey('[Chorus]\n君の名は今日も風の中で！')).toBe('君の名は今日も風の中で')
    expect(normalizeCacheKey('君の名は今日も風の中で')).toBe('君の名は今日も風の中で')
    expect(normalizeCacheKey('오늘도 나는 너를 생각해')).toBe('오늘도 나는 너를 생각해')
    expect(normalizeCacheKey('我们一起唱着歌！')).toBe('我们一起唱着歌')
    expect(normalizeCacheKey('வானம் முழுவதும் வெளிச்சம்')).toBe('வானம் முழுவதும் வெளிச்சம்')
  })

  it('handles empty or non-string inputs safely', () => {
    expect(normalizeCacheKey(null)).toBe('')
    expect(normalizeCacheKey(undefined)).toBe('')
    expect(normalizeCacheKey('')).toBe('')
  })
})

jest.mock('../models', () => ({
  GenerationJob: {
    findByPk: jest.fn(),
  },
  Song: {
    findByPk: jest.fn(),
  },
  SceneSegment: {
    destroy: jest.fn().mockResolvedValue(true),
    bulkCreate: jest.fn().mockImplementation((records) => Promise.resolve(records)),
  },
}))

jest.mock('openai', () => {
  const mockCreate = jest.fn()
  return {
    OpenAI: jest.fn().mockImplementation(() => ({
      chat: {
        completions: {
          create: mockCreate,
        },
      },
    })),
  }
})

describe('generateScenePlan LLM integration & fallback', () => {
  const { GenerationJob, Song, SceneSegment } = require('../models')
  const { OpenAI } = require('openai')
  const { resetOpenAiTextClientForTests } = require('../services/openaiTextClient')
  const mockOpenAIInstance = new OpenAI()

  const originalOpenAiKey = process.env.OPENAI_API_KEY
  const originalOpenAiTextModel = process.env.OPENAI_TEXT_MODEL
  const originalOpenAiTextFallbackModel = process.env.OPENAI_TEXT_FALLBACK_MODEL

  beforeEach(() => {
    jest.clearAllMocks()
    resetOpenAiTextClientForTests()
    process.env.OPENAI_API_KEY = 'test-key'
    delete process.env.OPENAI_TEXT_MODEL
    delete process.env.OPENAI_TEXT_FALLBACK_MODEL
  })

  afterEach(() => {
    if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalOpenAiKey
    if (originalOpenAiTextModel === undefined) delete process.env.OPENAI_TEXT_MODEL
    else process.env.OPENAI_TEXT_MODEL = originalOpenAiTextModel
    if (originalOpenAiTextFallbackModel === undefined) delete process.env.OPENAI_TEXT_FALLBACK_MODEL
    else process.env.OPENAI_TEXT_FALLBACK_MODEL = originalOpenAiTextFallbackModel
  })

  it('accepts short 2-4s hook scenes and saves chorus prompt repeat annotations when LLM succeeds', async () => {
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-1', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-1',
      title: "Tomorrow's Here Today",
      artist: '53A',
      transcriptionSegments: [
        { start: 0, end: 12.5, text: 'Raise your head to the skies' },
        { start: 12.5, end: 15.5, text: "Cause tomorrow's here today" },
        { start: 15.5, end: 28.0, text: 'Chorus 2 repeat section' },
      ],
    })

    const expectedLlmResponse = {
      scenes: [
        {
          startBlock: 0,
          endBlock: 0,
          visualPrompt: 'A vast sunrise sky over Singapore skyline.',
        },
        {
          startBlock: 1,
          endBlock: 1,
          visualPrompt: 'Close up punchline hook shot of young performers.',
        },
        {
          startBlock: 2,
          endBlock: 2,
          visualPrompt: 'Close up punchline hook shot of young performers. Repeat of earlier scene for chorus continuity.',
        },
      ],
    }

    mockOpenAIInstance.chat.completions.create.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify(expectedLlmResponse) } }],
    })

    const result = await generateScenePlan('job-1', 'song-1')

    expect(result.length).toBe(3)
    // Short 3s hook scene (12.5s - 15.5s) accepted
    expect(result[1].startTime).toBe(12.5)
    expect(result[1].endTime).toBe(15.5)
    expect(result[1].lyrics).toBe("Cause tomorrow's here today")

    // Chorus repeat visual prompt preserved
    expect(result[2].visualPrompt).toContain('Repeat of earlier scene for chorus continuity.')
    expect(SceneSegment.bulkCreate).toHaveBeenCalled()
  })

  it('falls back to buildDeterministicSceneBlocks when LLM fails or returns invalid response', async () => {
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-2', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-2',
      title: 'Fallback Song',
      artist: 'Artist',
      transcriptionSegments: [
        { start: 0, end: 3.5, text: 'Segment 1' },
        { start: 3.5, end: 7.0, text: 'Segment 2' },
      ],
    })

    mockOpenAIInstance.chat.completions.create.mockRejectedValue(new Error('LLM connection error'))

    const result = await generateScenePlan('job-2', 'song-2')

    expect(result.length).toBeGreaterThan(0)
    expect(SceneSegment.bulkCreate).toHaveBeenCalled()
  })

  it('uses gpt-6-luna with reasoning_effort none and max_completion_tokens by default', async () => {
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-3', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-3',
      title: 'OpenAI Default Test',
      artist: 'Artist',
      transcriptionSegments: [
        { start: 0, end: 6.5, text: 'Singapore skyline at dusk' },
      ],
    })

    mockOpenAIInstance.chat.completions.create.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            scenes: [{
              startBlock: 0,
              endBlock: 0,
              visualPrompt: 'Golden sunset reflecting across Marina Bay.',
            }],
          }),
        },
      }],
    })

    await generateScenePlan('job-3', 'song-3')

    expect(mockOpenAIInstance.chat.completions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-6-luna',
        reasoning_effort: 'none',
        max_completion_tokens: 8192,
        response_format: { type: 'json_object' },
      })
    )
    const callArgs = mockOpenAIInstance.chat.completions.create.mock.calls[0][0]
    expect(callArgs).not.toHaveProperty('thinking')
    expect(callArgs).not.toHaveProperty('max_tokens')
  })

  it('falls back from gpt-6-luna to gpt-6.1-terra on 429 rate-limit error', async () => {
    const rateLimitError = new Error('Rate limit exceeded')
    rateLimitError.status = 429

    GenerationJob.findByPk.mockResolvedValue({ id: 'job-4', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-4',
      title: 'OpenAI Fallback Test',
      artist: 'Artist',
      transcriptionSegments: [
        { start: 0, end: 6.5, text: 'Lanterns glowing over Chinatown' },
      ],
    })

    mockOpenAIInstance.chat.completions.create
      .mockRejectedValueOnce(rateLimitError)
      .mockResolvedValueOnce({
        choices: [{
          message: {
            content: JSON.stringify({
              scenes: [{
                startBlock: 0,
                endBlock: 0,
                visualPrompt: 'Warm red lanterns glowing along historic Chinatown streets.',
              }],
            }),
          },
        }],
      })

    const result = await generateScenePlan('job-4', 'song-4')

    expect(mockOpenAIInstance.chat.completions.create).toHaveBeenCalledTimes(2)
    expect(mockOpenAIInstance.chat.completions.create.mock.calls[0][0].model).toBe('gpt-6-luna')
    expect(mockOpenAIInstance.chat.completions.create.mock.calls[1][0].model).toBe('gpt-6.1-terra')
    expect(result[0].visualPrompt).toBe('Warm red lanterns glowing along historic Chinatown streets.')
  })

  it('groups caption blocks semantically using AI startBlock/endBlock ranges and preserves exact atomic blocks', async () => {
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-5', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-5',
      title: "You'll Be Okay",
      artist: 'Artist',
      transcriptionSegments: [
        { id: 'b0', start: 0, end: 3.54, text: "you're feeling kind of down" },
        { id: 'b1', start: 3.54, end: 7.24, text: 'from all of this emotions' },
        { id: 'b2', start: 7.24, end: 10.68, text: "you're keeping inside" },
        { id: 'b3', start: 10.68, end: 16.5, text: 'I stop living in your thoughts' },
        { id: 'b4', start: 16.5, end: 20.4, text: 'what a sick emotion' },
        { id: 'b5', start: 20.4, end: 24.88, text: 'keeping you up yeah' },
        { id: 'b6', start: 24.88, end: 27.36, text: 'so you could be wrong' },
      ],
    })

    mockOpenAIInstance.chat.completions.create.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            scenes: [
              { startBlock: 0, endBlock: 2, visualPrompt: 'Reflective evening room overlooking wet city lights.' },
              { startBlock: 3, endBlock: 5, visualPrompt: 'Restless close-up montage with neon reflections.' },
              { startBlock: 6, endBlock: 6, visualPrompt: 'Soft dawn light breaking through apartment curtains.' },
            ],
          }),
        },
      }],
    })

    const result = await generateScenePlan('job-5', 'song-5')

    expect(result).toHaveLength(3)
    expect(result[0]).toMatchObject({
      startTime: 0,
      endTime: 10.68,
      lyrics: "you're feeling kind of down from all of this emotions you're keeping inside",
    })
    expect(result[0].blocks.map((b) => b.id)).toEqual(['b0', 'b1', 'b2'])

    expect(result[1]).toMatchObject({
      startTime: 10.68,
      endTime: 24.88,
      lyrics: 'I stop living in your thoughts what a sick emotion keeping you up yeah',
    })
    expect(result[1].blocks.map((b) => b.id)).toEqual(['b3', 'b4', 'b5'])

    expect(result[2]).toMatchObject({
      startTime: 24.88,
      endTime: 27.36,
      lyrics: 'so you could be wrong',
    })
    expect(result[2].blocks.map((b) => b.id)).toEqual(['b6'])
  })

  it('retries non-contiguous AI scene ranges and falls back to hook-aware blocks if still invalid', async () => {
    GenerationJob.findByPk.mockResolvedValue({ id: 'job-6', status: 'PROCESSING', save: jest.fn() })
    Song.findByPk.mockResolvedValue({
      id: 'song-6',
      title: 'Repair Test',
      artist: 'Artist',
      transcriptionSegments: [
        { id: 'b0', start: 0, end: 3.5, text: 'First phrase line' },
        { id: 'b1', start: 3.5, end: 7.0, text: 'Second phrase line' },
        { id: 'b2', start: 7.0, end: 11.0, text: 'Third phrase line' },
      ],
    })

    mockOpenAIInstance.chat.completions.create
      .mockResolvedValueOnce({
        choices: [{
          message: {
            content: JSON.stringify({
              scenes: [
                { startBlock: 0, endBlock: 0, visualPrompt: 'Scene one prompt.' },
                { startBlock: 2, endBlock: 2, visualPrompt: 'Skipped block 1.' },
              ],
            }),
          },
        }],
      })
      .mockResolvedValueOnce({
        choices: [{
          message: {
            content: JSON.stringify({
              scenes: [
                { startBlock: 0, endBlock: 1, visualPrompt: 'Merged opening scene.' },
                { startBlock: 2, endBlock: 2, visualPrompt: 'Closing scene.' },
              ],
            }),
          },
        }],
      })

    const repaired = await generateScenePlan('job-6', 'song-6')
    expect(mockOpenAIInstance.chat.completions.create).toHaveBeenCalledTimes(2)
    expect(repaired).toHaveLength(2)
    expect(repaired[0].startTime).toBe(0)
    expect(repaired[0].endTime).toBe(7.0)
    expect(repaired[1].startTime).toBe(7.0)
    expect(repaired[1].endTime).toBe(11.0)

    mockOpenAIInstance.chat.completions.create.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            scenes: [{ startBlock: 0, endBlock: 0, visualPrompt: 'Incomplete coverage.' }],
          }),
        },
      }],
    })

    const fallback = await generateScenePlan('job-6', 'song-6')
    expect(fallback.length).toBeGreaterThan(0)
    expect(fallback[0].startTime).toBe(0)
    expect(fallback[fallback.length - 1].endTime).toBe(11.0)
  })
})

