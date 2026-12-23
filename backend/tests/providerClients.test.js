/**
 * Owner: Htet Aung
 * Feature: AI Provider Client Integration
 */

const mockOpenAI = jest.fn((options) => ({ options }));

jest.mock('openai', () => ({ OpenAI: mockOpenAI }));

describe('provider-specific AI clients', () => {
  const originalOpenAIKey = process.env.OPENAI_API_KEY
  const originalOpenAITextModel = process.env.OPENAI_TEXT_MODEL
  const originalOpenAITextFallbackModel = process.env.OPENAI_TEXT_FALLBACK_MODEL

  afterEach(() => {
    jest.resetModules()
    mockOpenAI.mockClear()
    if (originalOpenAIKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalOpenAIKey
    if (originalOpenAITextModel === undefined) delete process.env.OPENAI_TEXT_MODEL; else process.env.OPENAI_TEXT_MODEL = originalOpenAITextModel
    if (originalOpenAITextFallbackModel === undefined) delete process.env.OPENAI_TEXT_FALLBACK_MODEL; else process.env.OPENAI_TEXT_FALLBACK_MODEL = originalOpenAITextFallbackModel
  })

  test('configures OpenAI text client with default gpt-6-luna primary and gpt-6.1-terra fallback', () => {
    process.env.OPENAI_API_KEY = 'openai-test-key'
    delete process.env.OPENAI_TEXT_MODEL
    delete process.env.OPENAI_TEXT_FALLBACK_MODEL
    const { getOpenAiTextClient, getOpenAiTextConfigStatus } = require('../services/openaiTextClient')

    getOpenAiTextClient()
    expect(mockOpenAI).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: 'openai-test-key',
      maxRetries: 0,
    }))
    expect(mockOpenAI.mock.calls[0][0]).not.toHaveProperty('baseURL')
    expect(getOpenAiTextConfigStatus()).toEqual({
      configured: true,
      model: 'gpt-6-luna',
      fallbackModel: 'gpt-6.1-terra',
      provider: 'openai',
    })
  })

  test('honors OPENAI_TEXT_MODEL and OPENAI_TEXT_FALLBACK_MODEL env overrides', () => {
    process.env.OPENAI_API_KEY = 'openai-test-key'
    process.env.OPENAI_TEXT_MODEL = 'custom-primary'
    process.env.OPENAI_TEXT_FALLBACK_MODEL = 'custom-fallback'
    const { getOpenAiTextConfigStatus } = require('../services/openaiTextClient')

    expect(getOpenAiTextConfigStatus()).toEqual({
      configured: true,
      model: 'custom-primary',
      fallbackModel: 'custom-fallback',
      provider: 'openai',
    })
  })

  test('keeps Whisper on the OpenAI default endpoint', () => {
    process.env.OPENAI_API_KEY = 'openai-test-key'
    const { getWhisperClient } = require('../services/whisperClient')

    getWhisperClient()
    expect(mockOpenAI).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'openai-test-key' }))
    expect(mockOpenAI.mock.calls[0][0]).not.toHaveProperty('baseURL')
  })

  test('reports missing OPENAI_API_KEY on both text and Whisper clients', () => {
    delete process.env.OPENAI_API_KEY
    const { getOpenAiTextClient } = require('../services/openaiTextClient')
    const { getWhisperClient } = require('../services/whisperClient')

    expect(() => getOpenAiTextClient()).toThrow('OPENAI_API_KEY')
    expect(() => getWhisperClient()).toThrow('Whisper')
  })
})
