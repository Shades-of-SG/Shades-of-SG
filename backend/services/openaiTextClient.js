const { OpenAI } = require('openai')

const DEFAULT_OPENAI_TEXT_MODEL = 'gpt-6-luna'
const DEFAULT_OPENAI_TEXT_FALLBACK_MODEL = 'gpt-6.1-terra'
const DEFAULT_OPENAI_TEXT_TIMEOUT_MS = 45000

let client

function getOpenAiTextModel() {
  return process.env.OPENAI_TEXT_MODEL || DEFAULT_OPENAI_TEXT_MODEL
}

function getOpenAiTextFallbackModel() {
  return process.env.OPENAI_TEXT_FALLBACK_MODEL !== undefined
    ? process.env.OPENAI_TEXT_FALLBACK_MODEL.trim()
    : DEFAULT_OPENAI_TEXT_FALLBACK_MODEL
}

function getOpenAiTextConfigStatus() {
  return {
    configured: Boolean(process.env.OPENAI_API_KEY),
    model: getOpenAiTextModel(),
    fallbackModel: getOpenAiTextFallbackModel() || null,
    provider: 'openai',
  }
}

function getOpenAiTextClient() {
  if (!process.env.OPENAI_API_KEY) {
    const error = new Error('OPENAI_API_KEY is not configured')
    error.status = 503
    throw error
  }

  if (!client) {
    client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      maxRetries: 0,
      timeout: DEFAULT_OPENAI_TEXT_TIMEOUT_MS,
    })
  }

  return client
}

function resetOpenAiTextClientForTests() {
  if (process.env.NODE_ENV === 'test') client = undefined
}

module.exports = {
  DEFAULT_OPENAI_TEXT_FALLBACK_MODEL,
  DEFAULT_OPENAI_TEXT_MODEL,
  DEFAULT_OPENAI_TEXT_TIMEOUT_MS,
  getOpenAiTextClient,
  getOpenAiTextConfigStatus,
  getOpenAiTextFallbackModel,
  getOpenAiTextModel,
  resetOpenAiTextClientForTests,
}
