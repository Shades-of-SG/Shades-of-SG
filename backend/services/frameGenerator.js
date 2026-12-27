/**
 * backend/services/frameGenerator.js
 * Phase 3 of AI Video Generation Pipeline: Image Generation & Chorus Caching.
 * Orchestrates text-to-image generation for song segments using GPT Image 2.6 Sunburst (primary), GPT Image 2.5 Sunburst (fallback), and Cloudinary.
 */

const { OpenAI } = require('openai')
const { GenerationJob, Song, SceneSegment, GeneratedFrame } = require('../models')
const { getAspectRatioConfig } = require('../config/visualStyles')
const aiStorageService = require('./aiStorageService')
const cloudinary = require('../config/cloudinary')

const DEFAULT_IMAGE_MODEL = 'gpt-image-2.6-sunburst'
const DEFAULT_IMAGE_FALLBACK_MODEL = 'gpt-image-2.5-sunburst'
const DEFAULT_IMAGE_QUALITY = 'high'

// Initialize OpenAI client with explicit API key passing
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })

/**
 * Aggressively normalizes a lyrics string for cache key comparison.
 * Strips section headers like [Chorus], punctuation, and collapses whitespace.
 * Exported so that controllers can derive matching chorus keys post-generation.
 *
 * @param {string} str
 * @returns {string}
 */
function normalizeCacheKey(str) {
  if (!str || typeof str !== 'string') return ''
  return str
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\[.*?\]/g, '')        // Remove section headers like [Chorus]
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, '') // Strip punctuation while preserving Unicode scripts
    .replace(/\s+/g, ' ')           // Collapse extra whitespace
    .trim()
}

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Generates a single image frame from a visual prompt string.
 * Runs GPT Image 2.6 Sunburst first, handles 429 rate limit retries, falls back to GPT Image 2.5 Sunburst, then a static placeholder.
 * Uploads the result to Cloudinary and returns the final secure URL.
 *
 * @param {string} prompt - The visual prompt (max 4000 chars enforced internally).
 * @returns {Promise<string>} The final Cloudinary image URL.
 */
async function generateSingleFrame(prompt, options = {}) {
  const safePrompt = (prompt || 'Cinematic scene').substring(0, 4000)
  const aspectConfig = getAspectRatioConfig(options?.aspectRatio)
  const primaryModel = process.env.OPENAI_IMAGE_MODEL || DEFAULT_IMAGE_MODEL
  const imageQuality = process.env.OPENAI_IMAGE_QUALITY || DEFAULT_IMAGE_QUALITY
  const configuredCompression = Number(process.env.OPENAI_IMAGE_COMPRESSION)
  const outputCompression = Number.isFinite(configuredCompression) && configuredCompression > 0 && configuredCompression <= 100
    ? configuredCompression
    : 95
  let openAiImageUrl

  console.log(`[generateSingleFrame] Calling OpenAI ${primaryModel}...`)

  let attempts = 0
  const maxAttempts = 3

  while (attempts < maxAttempts) {
    try {
      attempts++
      console.log(`[OpenAI] Attempting ${primaryModel} (Attempt ${attempts}/${maxAttempts}) with key prefix: ${process.env.OPENAI_API_KEY?.substring(0, 7)}...`)
      const response = await openai.images.generate({
        model: primaryModel,
        prompt: safePrompt,
        size: aspectConfig.imageSize,
        quality: imageQuality,
        output_format: 'jpeg',
        output_compression: outputCompression,
        n: 1,
      })

      if (response.usage) {
        console.log(`[OpenAI] ${primaryModel} usage (in=${response.usage.input_tokens ?? '?'} out=${response.usage.output_tokens ?? '?'})`)
      }

      if (response.data?.[0]?.b64_json) {
        openAiImageUrl = 'data:image/jpeg;base64,' + response.data[0].b64_json
      } else {
        openAiImageUrl = response.data?.[0]?.url || response.data?.[0]?.image_url || response.data?.[0]?.asset_url || response.data?.[0]?.link
        if (!openAiImageUrl && typeof response.data?.[0] === 'string') openAiImageUrl = response.data[0]
      }
      if (!openAiImageUrl) throw new Error(`Missing image URL in OpenAI response: ${JSON.stringify(response.data)}`)
      break
    } catch (openaiError) {
      const isRateLimit = openaiError.status === 429 ||
                          (openaiError.message && (openaiError.message.includes('429') || openaiError.message.toLowerCase().includes('rate limit')))

      if (isRateLimit && attempts < maxAttempts) {
        const backoffMs = attempts * 20000
        console.warn(`[Rate Limit 429] ${primaryModel} rate limited. Pausing ${backoffMs / 1000}s before retry attempt ${attempts + 1}...`)
        await delay(backoffMs)
        continue
      }

      // Fallback to GPT Image 2.5 Sunburst on primary non-retriable failure
      const fallbackModel = process.env.OPENAI_IMAGE_FALLBACK_MODEL || DEFAULT_IMAGE_FALLBACK_MODEL
      console.warn(`[Fallback] ${primaryModel} failed (${openaiError.message}). Falling back to ${fallbackModel}.`)

      let fallbackPrompt = safePrompt.substring(0, 1000)
      if (openaiError.message?.toLowerCase().includes('safety') || openaiError.message?.toLowerCase().includes('rejected')) {
        console.warn(`[Safety Filter] Triggered! Replacing prompt with safe override.`)
        fallbackPrompt = 'A beautiful, peaceful, abstract cinematic visualization of music and glowing light, safe for all audiences, vibrant colors'
      }

      try {
        const fallbackResponse = await openai.images.generate({
          model: fallbackModel,
          prompt: fallbackPrompt,
          size: aspectConfig.imageSize,
          quality: imageQuality,
          output_format: 'jpeg',
          output_compression: outputCompression,
          n: 1,
        })

        if (fallbackResponse.usage) {
          console.log(`[OpenAI] ${fallbackModel} usage (in=${fallbackResponse.usage.input_tokens ?? '?'} out=${fallbackResponse.usage.output_tokens ?? '?'})`)
        }

        if (fallbackResponse.data?.[0]?.b64_json) {
          openAiImageUrl = 'data:image/jpeg;base64,' + fallbackResponse.data[0].b64_json
        } else {
          openAiImageUrl = fallbackResponse.data?.[0]?.url || fallbackResponse.data?.[0]?.image_url || fallbackResponse.data?.[0]?.asset_url || fallbackResponse.data?.[0]?.link
          if (!openAiImageUrl && typeof fallbackResponse.data?.[0] === 'string') openAiImageUrl = fallbackResponse.data[0]
        }
        if (!openAiImageUrl) throw new Error(`Missing image URL in OpenAI fallback response: ${JSON.stringify(fallbackResponse.data)}`, { cause: openaiError })
      } catch (ultimateError) {
        console.warn(`[Ultimate Fallback] OpenAI failed completely (${ultimateError.message}). Using placeholder image.`)
        openAiImageUrl = 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?q=80&w=1024&h=1024&fit=crop'
      }
      break
    }
  }

  // Cloudinary Handoff
  if (openAiImageUrl && openAiImageUrl.startsWith('data:image/')) {
    const uploadResult = await new Promise((resolve, reject) => {
      cloudinary.uploader.upload(openAiImageUrl, {
        folder: 'shades-of-sg/frames',
        resource_type: 'image',
      }, (error, result) => {
        if (error) reject(new Error(`Cloudinary Data URI Upload Error: ${error.message}`))
        else resolve(result)
      })
    })
    return uploadResult.secure_url
  } else {
    return await aiStorageService.uploadImageFromUrl(openAiImageUrl)
  }
}

/**
 * Generates and stores frames for a specific job sequentially.
 * Uses the Chorus Cache (normalizeCacheKey deduplication) to avoid regenerating
 * identical scenes and reduce API costs.
 *
 * @param {number|string} jobId - The ID of the GenerationJob.
 * @param {number|string} songId - The ID of the song.
 */
async function generateFrames(jobId, songId) {
  let job

  try {
    // 1. Database Fetching & Job Validation
    job = await GenerationJob.findByPk(jobId)

    if (!job) {
      throw new Error(`GenerationJob with ID ${jobId} not found.`)
    }
    if (job.status !== 'PROCESSING') {
      throw new Error(`GenerationJob is not in PROCESSING state. Current state: ${job.status}`)
    }

    const song = typeof Song?.findByPk === 'function' ? await Song.findByPk(songId) : null
    const imageAspectRatio = song?.videoAspectRatio || null

    // Fetch scene segments ordered chronologically (including any existing frames to avoid double-billing on resume)
    // SceneSegment is keyed by songId (not jobId) — use the songId passed from the pipeline
    const segments = await SceneSegment.findAll({
      where: { songId },
      order: [['startTime', 'ASC']],
      include: [{ model: GeneratedFrame, as: 'generatedFrames', required: false }],
    })

    if (!segments || segments.length === 0) {
      throw new Error('No SceneSegments found for this job.')
    }

    // 2. The Chorus Cache (Cost-Saving Logic)
    // Stores generated Cloudinary URLs keyed by normalized lyrics/prompt.
    const imagePromptCache = new Map()

    // Pre-process and deduplicate segments based on the chorus cache key
    const uniqueGenerationTasks = new Map() // Map of cacheKey -> segment
    const segmentToCacheKey = new Map()     // Map of segment.id -> cacheKey

    for (const segment of segments) {
      const normalizedLyricKey = normalizeCacheKey(segment.lyrics)
      const strippedPrompt = String(segment.visualPrompt || '')
        .replace(/\s*repeat of earlier scene for (?:chorus|drop) continuity\.?\s*$/i, '')
      const normalizedPromptKey = normalizeCacheKey(strippedPrompt)
      const cacheKey = normalizedLyricKey || normalizedPromptKey || `segment_${segment.id}`

      segmentToCacheKey.set(segment.id, cacheKey)

      console.log('[Cache Check] Segment ID:', segment.id, '| Key:', cacheKey)

      if (!uniqueGenerationTasks.has(cacheKey)) {
        uniqueGenerationTasks.set(cacheKey, segment)
      } else {
        console.log(`[Cache Hit] Deduplicated segment for generation: "${cacheKey.substring(0, 30)}..."`)
      }
    }

    console.log(`[Frame Generator] Optimization: Found ${uniqueGenerationTasks.size} unique scenes out of ${segments.length} segments.`)

    // 3. Generate unique frames in parallel chunks of 2 to keep heap usage low on Render
    const uniqueSegments = Array.from(uniqueGenerationTasks.values())
    const chunkSize = 2
    const totalChunks = Math.ceil(uniqueSegments.length / chunkSize)
    let completedCount = 0

    for (let i = 0; i < uniqueSegments.length; i += chunkSize) {
      const liveJob = await GenerationJob.findByPk(jobId)
      if (!liveJob || liveJob.status !== 'PROCESSING') {
        console.log(`[Frame Generator] Job ${jobId} halted (status=${liveJob?.status || 'missing'}). Stopping remaining chunks.`)
        const cancelledErr = new Error('Generation stopped by creator.')
        cancelledErr.isCancelled = true
        throw cancelledErr
      }

      const chunkIndex = Math.floor(i / chunkSize)
      const chunk = uniqueSegments.slice(i, i + chunkSize)
      console.log(`[Frame Generator] Processing chunk ${chunkIndex + 1} of ${totalChunks}...`)

      await Promise.all(chunk.map(async (uniqueSegment) => {
        const cacheKey = segmentToCacheKey.get(uniqueSegment.id)
        const matchingSegments = segments.filter(s => segmentToCacheKey.get(s.id) === cacheKey)
        const existingUrl = matchingSegments
          .map((seg) => seg.imageUrl || seg.generatedFrames?.find((f) => f?.imageUrl)?.imageUrl)
          .find(Boolean)

        let finalImageUrl = existingUrl
        if (finalImageUrl) {
          console.log(`[Cache Hit] Reusing existing frame for segment ${uniqueSegment.id}...`)
        } else {
          console.log(`[Cache Miss] Generating new frame for segment ${uniqueSegment.id}...`)
          finalImageUrl = await generateSingleFrame(uniqueSegment.visualPrompt, { aspectRatio: imageAspectRatio })
        }
        imagePromptCache.set(cacheKey, finalImageUrl)

        const postGenJob = await GenerationJob.findByPk(jobId)
        if (!postGenJob || postGenJob.status !== 'PROCESSING') {
          console.log(`[Frame Generator] Job ${jobId} halted before saving frame for segment ${uniqueSegment.id}.`)
          const cancelledErr = new Error('Generation stopped by creator.')
          cancelledErr.isCancelled = true
          throw cancelledErr
        }

        // Persist frame URL incrementally to DB for this segment and any deduplicated chorus siblings lacking one
        for (const seg of matchingSegments) {
          const alreadyHasFrame = Boolean(seg.imageUrl || seg.generatedFrames?.some((f) => f?.imageUrl))
          if (!alreadyHasFrame) {
            await GeneratedFrame.create({
              sceneSegmentId: seg.id,
              imageUrl: finalImageUrl,
            })
          }
          completedCount++
        }
      }))

      console.log(`[Frame Generator] Completed chunk ${chunkIndex + 1} of ${totalChunks} (${completedCount}/${segments.length} segments).`)

      const configuredCooldown = Number(process.env.OPENAI_IMAGE_BATCH_COOLDOWN_MS)
      const batchCooldownMs = Number.isFinite(configuredCooldown) && configuredCooldown >= 0 ? configuredCooldown : 2000
      if (batchCooldownMs > 0 && i + chunk.length < uniqueSegments.length) {
        console.log(`[Frame Generator] Brief cooldown: Pausing ${batchCooldownMs}ms before next batch...`)
        await delay(batchCooldownMs)
      }
    }

    // 5. Phase Complete
    console.log(`[Phase 3 Complete] All frames generated for Job ${jobId} (Song ${songId}).`)
  } catch (error) {
    if (error?.isCancelled) {
      throw error
    }

    // Error Boundary
    console.error(`[Frame Generator Error] Job ${jobId} (Song ${songId}):`, error)

    if (job) {
      await job.update({
        status: 'FAILED',
        errorMessage: error.message || 'An unknown error occurred during frame generation.',
      })
    }

    // Re-throw so the orchestrator can halt the pipeline
    throw error
  }
}

module.exports = {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_IMAGE_FALLBACK_MODEL,
  DEFAULT_IMAGE_QUALITY,
  generateFrames,
  generateSingleFrame,
  normalizeCacheKey,
}
