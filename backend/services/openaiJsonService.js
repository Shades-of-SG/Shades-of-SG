const {
  getOpenAiTextClient,
  getOpenAiTextFallbackModel,
  getOpenAiTextModel,
} = require('./openaiTextClient')

const AUTH_STATUSES = new Set([401, 403])

function structuredError(message, code, cause) {
  const error = new Error(message, cause ? { cause } : undefined)
  error.code = code
  return error
}

function parseJsonResponse(content) {
  const raw = String(content || '').trim()
  if (!raw) throw structuredError('OpenAI returned an empty response.', 'EMPTY_LLM_RESPONSE')

  const unwrapped = raw
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/, '')

  try {
    return JSON.parse(unwrapped)
  } catch (cause) {
    try {
      return JSON.parse(unwrapped.replace(/[\r\n\t]+/g, ' '))
    } catch {
      throw structuredError('OpenAI returned malformed JSON.', 'MALFORMED_LLM_JSON', cause)
    }
  }
}

function isAuthError(error) {
  const status = Number(error?.status || error?.statusCode)
  return AUTH_STATUSES.has(status)
}

function isContentOrValidationError(error) {
  return ['EMPTY_LLM_RESPONSE', 'MALFORMED_LLM_JSON'].includes(error?.code)
    || Boolean(error?.name?.endsWith('ValidationError'))
}

function isProviderFallbackError(error) {
  return !isAuthError(error) && !isContentOrValidationError(error)
}

function isRetryable(error) {
  if (isAuthError(error)) return false
  return isContentOrValidationError(error) || isProviderFallbackError(error)
}

function buildRepairInstruction(error) {
  return `\n\nThe previous response was invalid (${error.message}). Return one corrected, complete JSON object only.`
}

async function requestOpenAiJson({
  client,
  fallbackModel,
  maxTokens = 4096,
  model,
  purpose = 'structured generation',
  system,
  temperature,
  user,
  validate = (value) => value,
}) {
  const activeClient = client || getOpenAiTextClient()
  const primaryModel = model || getOpenAiTextModel()
  const resolvedFallback = fallbackModel !== undefined ? fallbackModel : getOpenAiTextFallbackModel()
  const secondaryModel = resolvedFallback && resolvedFallback !== primaryModel ? resolvedFallback : null

  async function invokeModel(targetModel, userContent) {
    const payload = {
      model: targetModel,
      response_format: { type: 'json_object' },
      reasoning_effort: 'none',
      max_completion_tokens: maxTokens,
      ...(temperature !== undefined ? { temperature } : {}),
      messages: [
        { role: 'system', content: `${system}\nReturn valid JSON only, with no Markdown or commentary.` },
        { role: 'user', content: userContent },
      ],
    }
    const response = await activeClient.chat.completions.create(payload)
    const parsed = validate(parseJsonResponse(response.choices?.[0]?.message?.content))
    const usage = response.usage
    const usageText = usage ? ` (in=${usage.prompt_tokens ?? '?'} out=${usage.completion_tokens ?? '?'})` : ''
    console.log(`[OpenAI] ${purpose} succeeded with ${targetModel}${usageText}`)
    return parsed
  }

  let lastError

  try {
    return await invokeModel(primaryModel, user)
  } catch (firstError) {
    lastError = firstError

    if (!isAuthError(firstError)) {
      if (isContentOrValidationError(firstError)) {
        try {
          return await invokeModel(primaryModel, `${user}${buildRepairInstruction(firstError)}`)
        } catch (secondError) {
          lastError = secondError
          if (!isAuthError(secondError) && secondaryModel) {
            console.warn(`[OpenAI] ${purpose} failed on ${primaryModel} after retry (${secondError.message}); falling back to ${secondaryModel}.`)
            try {
              return await invokeModel(secondaryModel, `${user}${buildRepairInstruction(secondError)}`)
            } catch (fallbackError) {
              lastError = fallbackError
            }
          }
        }
      } else if (secondaryModel && isProviderFallbackError(firstError)) {
        console.warn(`[OpenAI] ${purpose} failed on ${primaryModel} (${firstError.message}); falling back to ${secondaryModel}.`)
        try {
          return await invokeModel(secondaryModel, user)
        } catch (fallbackError) {
          lastError = fallbackError
        }
      }
    }
  }

  const error = structuredError(
    `OpenAI ${purpose} failed: ${lastError?.message || 'Unknown provider error.'}`,
    'OPENAI_GENERATION_FAILED',
    lastError,
  )
  error.status = Number(lastError?.status || lastError?.statusCode) || 502
  throw error
}

module.exports = { isRetryable, parseJsonResponse, requestOpenAiJson }
