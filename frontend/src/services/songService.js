import { API_URL } from './apiConfig'
import { notifyAuthExpired, } from '../utils/authEvents'

async function request(path, { token, ...options } = {}) {
  const headers = { ...(options.headers || {}) }
  if (token) headers.Authorization = `Bearer ${token}`
  const response = await fetch(`${API_URL}${path}`, { ...options, headers })
  const data = await response.json().catch(() => ({}))
  if (response.status === 401) {
    notifyAuthExpired()
  }
  
  if (!response.ok) {
    const error = new Error(data.message || data.error?.message || 'Song request failed.')
    error.status = response.status
    error.details = data
    throw error
  }
  return data
}

export function getCreatorSong(songId, token) {
  return request(`/songs/creator/${encodeURIComponent(songId)}`, { token }).then((data) => data.song)
}

export function createDraft(values, token, audioFile) {
  if (audioFile) {
    const body = new FormData()
    Object.entries(values).forEach(([key, value]) => {
      body.append(key, Array.isArray(value) ? JSON.stringify(value) : value ?? '')
    })
    body.set('languages', JSON.stringify(values.languages || []))
    body.set('otherLanguages', JSON.stringify(values.otherLanguages || []))
    body.set('moodTags', JSON.stringify(values.moodTags || []))
    body.append('audioFile', audioFile)
    return request('/songs', { body, method: 'POST', token }).then((data) => data.song || data.data)
  }
  return request('/songs', {
    body: JSON.stringify(values),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST', token,
  }).then((data) => data.song || data.data)
}

export function updateDraft(songId, values, token) {
  return request(`/songs/${encodeURIComponent(songId)}/metadata`, {
    body: JSON.stringify(values), headers: { 'Content-Type': 'application/json' }, method: 'PUT', token,
  }).then((data) => data.song)
}

export function uploadCover(songId, file, token) {
  const body = new FormData()
  body.append('coverImage', file)
  return request(`/songs/${encodeURIComponent(songId)}/cover`, { body, method: 'POST', token })
}

export function uploadAudio(songId, file, token) {
  const body = new FormData()
  body.append('audioFile', file)
  return request(`/songs/${encodeURIComponent(songId)}/audio`, { body, method: 'POST', token }).then((data) => data.song)
}

export function uploadVideo(songId, file, token) {
  const body = new FormData()
  body.append('videoFile', file)
  return request(`/songs/${encodeURIComponent(songId)}/video`, { body, method: 'POST', token }).then((data) => data.song)
}

export function getPublishReadiness(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}/readiness`, { token })
}

export function publishSong(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}/publish`, { method: 'PUT', token }).then((data) => data.song)
}

export function startGeneration(songId, token, options = {}) {
  const body = { songId }
  if (options?.visualStyle) body.visualStyle = options.visualStyle
  if (options?.scenePacing) body.scenePacing = options.scenePacing
  if (options?.videoAspectRatio) body.videoAspectRatio = options.videoAspectRatio
  return request('/generation/start', {
    body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, method: 'POST', token,
  }).then((data) => data.data)
}

export function getCreatorSongs(token, filters = {}) {
  if (typeof filters === 'string') filters = { status: filters }
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== '' && value !== undefined && value !== null) params.set(key, value)
  })
  const query = params.toString()
  return request(`/songs/creator${query ? `?${query}` : ''}`, { token }).then((data) => ({
    counts: data.counts || {},
    items: data.items || data.songs || [],
    pagination: data.pagination || { page: 1, totalPages: 1 },
  }))
}

export function getGenerationJobs(token) {
  return request('/generation', { token }).then((data) => data.data)
}

export function getGenerationJob(jobId, token) {
  return request(`/generation/${encodeURIComponent(jobId)}/status`, { token }).then((data) => data.data)
}

export function unpublishSong(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}/unpublish`, { method: 'PUT', token }).then((data) => data.song)
}

export function archiveSong(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}/archive`, { method: 'PUT', token }).then((data) => data.song)
}

export function unarchiveSong(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}/unarchive`, { method: 'PUT', token }).then((data) => data.song)
}

export function deleteSong(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}`, { method: 'DELETE', token })
}

export function getCreatorDashboardSummary(token) {
  return request('/songs/creator/dashboard/summary', { token })
}

export function importYouTubeAudio(songId, youtubeUrl, token) {
  return request(
    `/songs/${encodeURIComponent(songId)}/extract-audio`,
    {
      body: JSON.stringify({ youtubeUrl }),
      headers: {
        'Content-Type': 'application/json',
      },
      method: 'POST',
      token,
    }
  ).then((data) => data.song)
}

export function recommendSongSections(songId, token, { replaceConfirmed = false } = {}) {
  return request(`/songs/${encodeURIComponent(songId)}/sections/recommend`, {
    body: JSON.stringify({ replaceConfirmed }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
    token,
  })
}

export function saveSongSections(songId, sections, token, { confirmed = true } = {}) {
  return request(`/songs/${encodeURIComponent(songId)}/sections`, {
    body: JSON.stringify({ confirmed, sections }),
    headers: { 'Content-Type': 'application/json' },
    method: 'PUT',
    token,
  })
}

export function getSongCuration(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}/curation`, { token }).then((data) => data.data)
}

export function updateSongCuration(songId, curationData, token) {
  return request(`/songs/${encodeURIComponent(songId)}/curation`, {
    body: JSON.stringify(curationData),
    headers: { 'Content-Type': 'application/json' },
    method: 'PUT',
    token,
  }).then((data) => data.data)
}

export function retryGenerationJob(jobId, token) {
  return request(`/generation/retry/${encodeURIComponent(jobId)}`, {
    method: 'POST',
    token,
  })
}

export function cancelGenerationJob(jobId, token) {
  return request(`/generation/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    token,
  })
}

export function generateSongArticle(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}/curation/generate-article`, {
    method: 'POST',
    token,
  }).then((data) => data.data)
}

export function generateSongTrivia(songId, token) {
  return request(`/songs/${encodeURIComponent(songId)}/curation/generate-trivia`, {
    method: 'POST',
    token,
  }).then((data) => data.data)
}

export function confirmScenes(jobId, scenes, transcriptionSegments, token) {
  return request(`/generation/${encodeURIComponent(jobId)}/confirm-scenes`, {
    body: JSON.stringify({ scenes, transcriptionSegments }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
    token,
  })
}

// Named alias for clarity at call sites
export const confirmGenerationScenes = confirmScenes

export function regenerateScenePrompt(songId, lyrics, token, sceneContext = null) {
  return request('/generation/scene/regenerate-prompt', {
    body: JSON.stringify({
      songId,
      lyrics,
      ...(sceneContext ? { sceneContext } : {}),
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
    token,
  })
}

/**
 * POST /api/generation/frame/:sceneId/edit-advanced
 * Edits a SceneSegment's visual prompt and lyrics, regenerates its frame, and
 * optionally propagates the new image + prompt to all matching chorus siblings.
 */
export function editFrameAdvanced(sceneId, payload, token) {
  return request(`/generation/frame/${encodeURIComponent(sceneId)}/edit-advanced`, {
    body: JSON.stringify(payload),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
    token,
  })
}

/**
 * POST /api/generation/job/:jobId/assistant-command
 * Sends a natural language command to the AI Copilot.
 */
export function sendAssistantCommand(jobId, payload, token) {
  return request(`/generation/job/${encodeURIComponent(jobId)}/assistant-command`, {
    body: JSON.stringify(payload),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
    token,
  })
}

/**
 * PUT /api/songs/:songId/segment/:segmentId
 * Updates only the lyrics for a specific SceneSegment without regenerating frames.
 */
export function updateSegmentLyrics(songId, segmentId, lyrics, token, blocks) {
  return request(`/songs/${encodeURIComponent(songId)}/segment/${encodeURIComponent(segmentId)}`, {
    body: JSON.stringify({
      lyrics,
      ...(Array.isArray(blocks) ? { blocks } : {}),
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'PUT',
    token,
  })
}
