const fs = require('fs')
const path = require('path')
const axios = require('axios')
const ffmpeg = require('fluent-ffmpeg')
const ffmpegPath = require('ffmpeg-static')

// Tell fluent-ffmpeg where the FFmpeg executable is
ffmpeg.setFfmpegPath(ffmpegPath)

const { GenerationJob, Song, SceneSegment, GeneratedFrame } = require('../models')
const { getAspectRatioConfig } = require('../config/visualStyles')
const aiStorageService = require('./aiStorageService')
const { buildSrtFromSegments } = require('../utils/sceneBlocks')

// --- Helper Functions ---

function optimizeImageUrlForAssembly(url, options = {}) {
  if (typeof url !== 'string') return url
  const match = url.match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(.*)$/i)
  if (!match) return url
  const [, prefix, rest] = match
  if (/^[^/]*w_\d+/i.test(rest)) return url
  const width = Number(options?.width) || 960
  const height = Number(options?.height) || 540
  return `${prefix}w_${width},h_${height},c_fill,f_jpg,q_auto:good/${rest}`
}

/**
 * Downloads a file from a URL to a local destination
 */
async function downloadFile(url, destPath) {
  const response = await axios({
    url,
    method: 'GET',
    responseType: 'stream',
  })

  return new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(destPath)
    response.data.pipe(writer)
    writer.on('finish', resolve)
    writer.on('error', reject)
  })
}

/**
 * Escapes a file path specifically for FFmpeg's subtitles filter
 * (Crucial for Windows paths where C:\ looks like an escape sequence)
 */
function escapePathForFFmpeg(filePath) {
  return String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
}

/**
 * Safely deletes a list of files from the local filesystem
 */
async function cleanupFiles(filePaths) {
  for (const filePath of filePaths) {
    try {
      if (fs.existsSync(filePath)) {
        await fs.promises.unlink(filePath)
      }
    } catch (err) {
      console.error(`Failed to delete temporary file ${filePath}:`, err.message)
    }
  }
}

// --- Main Service Logic ---

/**
 * Assembles a final MP4 video from generated scene images, audio, and lyrics.
 * @param {number|string} jobId - The ID of the GenerationJob
 * @param {number|string} songId - The ID of the corresponding Song
 * @param {boolean|{burnCaptions?: boolean, persistVideoUrl?: boolean, allowCompleted?: boolean, mutateJobStatus?: boolean}} [burnCaptionsOrOptions=false]
 */
async function assembleVideo(jobId, songId, burnCaptionsOrOptions = false) {
  const options = typeof burnCaptionsOrOptions === 'object' && burnCaptionsOrOptions !== null
    ? burnCaptionsOrOptions
    : { burnCaptions: Boolean(burnCaptionsOrOptions) }

  const {
    burnCaptions = false,
    persistVideoUrl = true,
    allowCompleted = false,
    mutateJobStatus = true,
  } = options

  const tempDir = path.join(__dirname, '..', 'storage', 'temp')
  const filesToCleanup = []

  let job

  try {
    // 1. Ensure temp directory exists
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true })
    }

    // 2. Database Fetching
    job = await GenerationJob.findByPk(jobId)
    if (!job) throw new Error(`GenerationJob ${jobId} not found`)
    const isValidStatus = job.status === 'PROCESSING' || (allowCompleted && job.status === 'COMPLETED')
    if (!isValidStatus) {
      throw new Error(`GenerationJob ${jobId} is not in PROCESSING state`)
    }

    const song = await Song.findByPk(songId)
    if (!song) throw new Error(`Song ${songId} not found`)
    const aspectConfig = getAspectRatioConfig(options.videoAspectRatio || song.videoAspectRatio)

    // Audio URL fallback: recover from local temp files if audioUrl is missing
    if (!song.audioUrl) {
      const localCandidates = [
        path.join(tempDir, `audio_${jobId}.mp3`),
        path.join(tempDir, `${jobId}_audio.mp3`),
      ]
      let recoveredPath = null
      for (const candidate of localCandidates) {
        if (fs.existsSync(candidate)) {
          recoveredPath = candidate
          break
        }
      }
      if (recoveredPath) {
        console.log(`[videoAssembler] Recovering audio from local file: ${recoveredPath}`)
        const uploaded = await aiStorageService.uploadAudioStream(fs.createReadStream(recoveredPath))
        await song.update({ audioUrl: uploaded.audioUrl, audioPublicId: uploaded.audioPublicId })
        console.log(`[videoAssembler] Recovered audioUrl: ${uploaded.audioUrl}`)
      }
      if (!song.audioUrl) {
        throw new Error('Audio extraction file is missing. Please retry Phase 1.')
      }
    }

    const segments = await SceneSegment.findAll({
      where: { songId },
      include: [{ model: GeneratedFrame, as: 'generatedFrames' }],
      // Guarantee strict chronological ordering so FFmpeg reads timestamps linearly
      order: [
        ['startTime', 'ASC'],
        ['id', 'ASC']
      ],
    })

    if (!segments || segments.length === 0) {
      throw new Error(`No SceneSegments found for Song ${songId}`)
    }

    // 3. Local File Preparation (Downloading assets)
    // Download MP3
    const localMp3Path = path.join(tempDir, `audio_${jobId}.mp3`)
    filesToCleanup.push(localMp3Path)
    await downloadFile(song.audioUrl, localMp3Path)

    // Download Images & Prepare duration data
    const localImagePaths = []
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]
      
      let segmentImageUrl = segment.imageUrl
      if (!segmentImageUrl && segment.generatedFrames && segment.generatedFrames.length > 0) {
        segmentImageUrl = segment.generatedFrames[0].imageUrl
      }

      if (!segmentImageUrl) {
        console.warn(`[Warning] SceneSegment ${segment.id} is missing an imageUrl. Injecting fallback placeholder.`)
        segmentImageUrl = 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?q=80&w=1024&h=1024&fit=crop'
      }

      const imgPath = path.join(tempDir, `img_${jobId}_${i}.jpg`)
      filesToCleanup.push(imgPath)
      await downloadFile(
        optimizeImageUrlForAssembly(segmentImageUrl, { width: aspectConfig.videoWidth, height: aspectConfig.videoHeight }),
        imgPath,
      )
      localImagePaths.push(imgPath)

      // Calculate duration for this segment using next scene start, song duration, or segment.endTime
      const segStart = Number(segment.startTime) || 0
      if (segments[i + 1]) {
        segment.duration = Math.max(0.1, Number(segments[i + 1].startTime) - segStart)
      } else {
        const songDur = Number(song.durationSecs)
        const segEnd = Number(segment.endTime)
        const targetEnd = Number.isFinite(songDur) && songDur > segStart
          ? songDur
          : Number.isFinite(segEnd) && segEnd > segStart
          ? segEnd
          : segStart + 5
        segment.duration = Math.max(0.5, targetEnd - segStart)
      }
    }

    // 4. SRT Subtitle Generation (atomic timed blocks -> transcriptionSegments -> scene fallback)
    const srtContent = buildSrtFromSegments(segments, song.transcriptionSegments, song.durationSecs)
    const srtPath = path.join(tempDir, `${jobId}.srt`)
    const hasSubtitles = Boolean(burnCaptions && srtContent.trim().length > 0)

    if (hasSubtitles) {
      filesToCleanup.push(srtPath)
      await fs.promises.writeFile(srtPath, srtContent, 'utf8')
    }

    // 5. Create Concat Demuxer File for FFmpeg (To stitch images based on durations)
    const concatPath = path.join(tempDir, `concat_${jobId}.txt`)
    filesToCleanup.push(concatPath)
    let concatContent = ''

    for (let i = 0; i < segments.length; i++) {
      // FFmpeg concat demuxer expects forward slashes
      const safeImgPath = localImagePaths[i].replace(/\\/g, '/')
      
      let displayDuration = segments[i].duration
      if (i === 0 && segments[i].startTime > 0) {
        displayDuration += segments[i].startTime
      }

      concatContent += `file '${safeImgPath}'\n`
      concatContent += `duration ${displayDuration}\n`
    }
    // FFmpeg concat quirk: repeat the last file to ensure the final duration is respected
    concatContent += `file '${localImagePaths[localImagePaths.length - 1].replace(/\\/g, '/')}'\n`
    await fs.promises.writeFile(concatPath, concatContent, 'utf8')

    // 6. FFmpeg Compilation
    const finalMp4Path = path.join(tempDir, `${jobId}_final.mp4`)
    filesToCleanup.push(finalMp4Path)
    const escapedSrtPath = escapePathForFFmpeg(srtPath)

    const filters = [
      `scale=${aspectConfig.videoWidth}:${aspectConfig.videoHeight}:force_original_aspect_ratio=decrease`,
      `pad=${aspectConfig.videoWidth}:${aspectConfig.videoHeight}:(ow-iw)/2:(oh-ih)/2`,
    ]
    if (hasSubtitles) {
      filters.push(`subtitles=filename='${escapedSrtPath}'`)
    }
    filters.push('format=yuv420p')

    const outputOptions = [
      '-filter_threads', '1',
      '-filter_complex_threads', '1',
      '-threads', '1',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-tune', 'stillimage',
      '-crf', '25',
      '-x264-params', 'threads=1:lookahead-threads=1:rc-lookahead=0:bframes=0:ref=1',
      '-r', '10',
      '-vf', filters.join(','),
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      '-max_muxing_queue_size', '256',
      '-shortest',
    ]

    await new Promise((resolve, reject) => {
      ffmpeg()
        .input(concatPath)
        .inputOptions(['-threads', '1', '-f', 'concat', '-safe', '0'])
        .input(localMp3Path)
        .inputOptions(['-threads', '1'])
        // Video Codec, frame rate, pixel format, and burn subtitles conditionally
        .outputOptions(outputOptions)
        .output(finalMp4Path)
        .on('end', () => resolve())
        .on('error', (err) => reject(new Error(`FFmpeg processing failed: ${err.message}`)))
        .run()
    })

    // 7. Storage Handoff (Upload to Cloudinary)
    const uploadResult = await aiStorageService.uploadCompiledVideo(finalMp4Path, jobId)

    // 8. Database Saving. Only persist clean unburned videoUrl onto Song unless explicitly requested.
    if (persistVideoUrl) {
      song.videoUrl = uploadResult
      await song.save()
    }

    // 9. Phase 5: The Cleanup Crew
    await cleanupFiles(filesToCleanup)

    return {
      success: true,
      jobId,
      videoUrl: uploadResult,
      burnCaptions: Boolean(burnCaptions),
    }
  } catch (error) {
    // Graceful Failures (Error Boundary)
    if (job && mutateJobStatus) {
      job.status = 'FAILED'
      job.errorMessage = error.message
      await job
        .save()
        .catch((dbErr) => console.error('Failed to update job status to FAILED:', dbErr))
    }

    // Trigger cleanup immediately on failure
    await cleanupFiles(filesToCleanup)

    // Throw the error up the chain to be caught by the Express controller/global error handler
    throw error
  }
}

module.exports = {
  assembleVideo,
  optimizeImageUrlForAssembly,
}
