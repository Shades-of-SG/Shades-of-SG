import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { FileText, Music2, Square, Trash2, X } from 'lucide-react'
import './CreatorGenerationJobsLyrics.css'
import CreatorPageShell from '../components/CreatorPageShell'
import SectionCard from '../components/SectionCard'
import EmptyState from '../components/EmptyState'
import GenerationStatusBadge from '../components/GenerationStatusBadge'
import DemoTemplatesDrawer from '../components/DemoTemplatesDrawer'
import { useAuth } from '../context/AuthContext'
import { API_URL } from '../services/apiConfig'
import { cancelGenerationJob } from '../services/songService'

const jobFilters = ['All', 'Processing', 'Completed', 'Failed']
const activeStatuses = new Set(['QUEUED', 'PROCESSING'])
const MAX_TITLE_LENGTH = 120
const MAX_ARTIST_LENGTH = 120
const MAX_REFERENCE_LYRICS_LENGTH = 15000
const VISUAL_STYLE_OPTIONS = [
  { value: 'auto', label: 'Auto (AI Picks)', theme: 'Auto', hint: 'AI picks the best art direction and visual theme from the lyrics.' },
  { value: 'anime', label: 'Anime', theme: 'Anime', hint: 'Crisp theatrical anime frames with luminous skies and strong silhouettes.' },
  { value: 'neon-sci-fi', label: 'Neon Sci-Fi', theme: 'Neon Sci-Fi', hint: 'Futuristic neon reflections and atmospheric sci-fi cityscapes.' },
  { value: 'magical-fantasy', label: 'Magical Fantasy', theme: 'Magical Fantasy', hint: 'Starlight, glowing lanterns, and painterly jewel-toned fantasy scenes.' },
  { value: 'synthwave-glow', label: 'Synthwave Glow', theme: 'Synthwave Glow', hint: 'High-contrast prisms, aurora horizons, and bold energy for rhythm lanes.' },
  { value: 'watercolor-storybook', label: 'Watercolor Storybook', theme: 'Watercolor Storybook', hint: 'Hand-painted gouache and watercolor texture with warm poetic lighting.' },
  { value: 'cinematic-film', label: 'Cinematic Film', theme: 'Cinematic Film', hint: 'Anamorphic 35mm cinema stills with rich natural color grading.' },
  { value: 'singapore-heritage', label: 'Singapore Heritage', theme: 'Singapore Heritage', hint: 'Authentic local shophouses, corridors, waterfronts, and community warmth.' },
]
const SCENE_PACING_OPTIONS = [
  { value: 'standard', label: 'Standard (6–10s)', hint: 'Fewer frames, longer holds (~2–4 lyric lines per scene).' },
  { value: 'dynamic', label: 'Dynamic (3–6s)', hint: 'Balanced music-video pacing (~1–2 lyric lines per scene).' },
  { value: 'line_by_line', label: 'Line-by-Line (1 line / frame)', hint: 'One complete lyric line per frame for fastest cuts and stronger chorus cache hits.' },
]
const VIDEO_ASPECT_RATIO_OPTIONS = [
  { value: '1:1', label: 'Holobox Stage (1:1)', hint: '1024×1024 frames → 720×720 video. Matches the top-60% Holobox display (1080×1152, ~6% trim vs ~47% on 16:9).' },
  { value: '16:9', label: 'Widescreen (16:9)', hint: '1792×1024 frames → 960×540 video. Classic desktop and YouTube widescreen framing.' },
  { value: '9:16', label: 'Vertical (9:16)', hint: '1024×1792 frames → 540×960 video. Full-height portrait display framing.' },
]

export default function CreatorGenerationJobs() {
  const navigate = useNavigate()
  const { token } = useAuth()

  // Dashboard State
  const [jobs, setJobs] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [activeFilter, setActiveFilter] = useState('All')

  // Generation Form State
  const [isCreating, setIsCreating] = useState(false)
  const [isStartingJob, setIsStartingJob] = useState(false)

  // Delete Confirmation State
  const [deleteConfirmJob, setDeleteConfirmJob] = useState(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [stoppingJobId, setStoppingJobId] = useState(null)
  const [showTemplatesDrawer, setShowTemplatesDrawer] = useState(false)

  // Form Choices
  const [mediaSource, setMediaSource] = useState('youtube') // 'youtube' or 'upload'
  const [youtubeLink, setYoutubeLink] = useState('')
  const [audioFile, setAudioFile] = useState(null)
  const [visualStyle, setVisualStyle] = useState('auto')
  const [scenePacing, setScenePacing] = useState('dynamic')
  const [videoAspectRatio, setVideoAspectRatio] = useState('1:1')

  // Track Details
  const [formData, setFormData] = useState({ title: '', artist: '' })
  const [referenceLyrics, setReferenceLyrics] = useState('')
  const [lyricsFileName, setLyricsFileName] = useState('')
  const lyricsFileInputRef = useRef(null)

  const authHeader = token ? { Authorization: `Bearer ${token}` } : {}

  // --- INITIAL FETCH (ESLint Safe) ---
  useEffect(() => {
    let isMounted = true
    const loadInitialJobs = async () => {
      try {
        const response = await fetch(`${API_URL}/generation`, { headers: authHeader })
        const contentType = response.headers.get("content-type")
        if (!contentType || !contentType.includes("application/json")) {
          throw new Error("Server returned an invalid response")
        }
        const json = await response.json()
        if (!response.ok) throw new Error(json.message || `Failed to fetch: ${response.status}`)
        if (json.success && isMounted) setJobs(json.data)
      } catch (err) {
        if (isMounted) setError(err.message)
      } finally {
        if (isMounted) setLoading(false)
      }
    }
    loadInitialJobs()
    return () => { isMounted = false }
  }, [token])

  // --- INTERVAL POLLING FOR PROCESSING/QUEUED JOBS ---
  useEffect(() => {
    if (!jobs.some((job) => activeStatuses.has(job.status))) return undefined
    let isMounted = true
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch(`${API_URL}/generation`, { headers: authHeader })
        const contentType = response.headers.get("content-type")
        if (contentType && contentType.includes("application/json")) {
          const json = await response.json()
          if (response.ok && json.success && isMounted) {
            setJobs(json.data)
          }
        }
      } catch (err) {
        console.warn('Interval refresh failed:', err)
      }
    }, 3000)
    return () => {
      isMounted = false
      window.clearInterval(timer)
    }
  }, [jobs, token])

  // --- MANUAL REFRESH (Triggered after a new job starts) ---
  const refreshJobs = async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await fetch(`${API_URL}/generation`, { headers: authHeader })
      const contentType = response.headers.get("content-type")
      if (!contentType || !contentType.includes("application/json")) {
        throw new Error("Server returned an invalid response")
      }
      const json = await response.json()
      if (!response.ok) throw new Error(json.message || `Failed to fetch: ${response.status}`)
      if (json.success) setJobs(json.data)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleLyricsFileChange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      setReferenceLyrics(String(text || '').slice(0, MAX_REFERENCE_LYRICS_LENGTH))
      setLyricsFileName(file.name)
    } catch {
      alert('Unable to read the selected lyrics file.')
    }
  }

  // --- SUBMIT & GENERATE ---
  const handleStartGeneration = async (e) => {
    e.preventDefault()
    if (!formData.title) return alert("Please provide a Title.")
    if (mediaSource === 'youtube' && !youtubeLink) return alert("Please enter a YouTube link.")
    if (mediaSource === 'upload' && !audioFile) return alert("Please select an audio file.")

    setIsStartingJob(true)
    try {
      const selectedStyle = VISUAL_STYLE_OPTIONS.find((opt) => opt.value === visualStyle) || VISUAL_STYLE_OPTIONS[0]
      const effectiveLyrics = referenceLyrics.trim() || 'Instrumental / AI Transcribed'
      let songData
      if (mediaSource === 'upload' && audioFile) {
        const formDataObj = new FormData()
        formDataObj.append('title', formData.title)
        formDataObj.append('artist', formData.artist || 'Unknown Artist')
        formDataObj.append('lyrics', effectiveLyrics)
        formDataObj.append('theme', selectedStyle.theme)
        formDataObj.append('description', 'AI Generated')
        formDataObj.append('videoAspectRatio', videoAspectRatio)
        formDataObj.append('audioFile', audioFile)

        const songRes = await fetch(`${API_URL}/songs`, {
          method: 'POST',
          headers: authHeader,
          body: formDataObj,
        })
        const songContentType = songRes.headers.get("content-type")
        if (!songContentType || !songContentType.includes("application/json")) {
          throw new Error("Server returned an invalid response when creating song")
        }
        songData = await songRes.json()
        if (!songRes.ok) throw new Error(songData.message || 'Failed to create song record')
      } else {
        const songRes = await fetch(`${API_URL}/songs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeader },
          body: JSON.stringify({
            title: formData.title,
            artist: formData.artist || 'Unknown Artist',
            lyrics: effectiveLyrics,
            theme: selectedStyle.theme,
            description: 'AI Generated',
            videoAspectRatio,
            youtubeUrl: youtubeLink,
          }),
        })
        const songContentType = songRes.headers.get("content-type")
        if (!songContentType || !songContentType.includes("application/json")) {
          throw new Error("Server returned an invalid response when creating song")
        }
        songData = await songRes.json()
        if (!songRes.ok) throw new Error(songData.message || 'Failed to create song record')
      }

      const songId = songData.data?.id || songData.song?.id
      const genRes = await fetch(`${API_URL}/generation/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader },
        body: JSON.stringify({ songId, visualStyle, scenePacing, videoAspectRatio }),
      })
      const genContentType = genRes.headers.get("content-type")
      if (!genContentType || !genContentType.includes("application/json")) {
        throw new Error("Server returned an invalid response when starting generation")
      }
      const genData = await genRes.json()
      if (!genRes.ok) throw new Error(genData.message || 'Failed to start generation pipeline')

      setIsCreating(false)
      setFormData({ title: '', artist: '' })
      setReferenceLyrics('')
      setLyricsFileName('')
      setYoutubeLink('')
      setAudioFile(null)
      setVisualStyle('auto')
      setScenePacing('dynamic')
      setVideoAspectRatio('1:1')

      await refreshJobs()

    } catch (err) {
      alert(err.message)
    } finally {
      setIsStartingJob(false)
    }
  }

  // --- STOP ACTIVE JOB ---
  const handleStopJob = async (job) => {
    setStoppingJobId(job.id)
    try {
      await cancelGenerationJob(job.id, token)
      setJobs((prev) => prev.map((j) => (
        j.id === job.id
          ? { ...j, status: 'FAILED', errorMessage: 'Generation stopped by creator.' }
          : j
      )))
    } catch (err) {
      alert(err.message)
    } finally {
      setStoppingJobId(null)
    }
  }

  // --- DELETE JOB ---
  const handleDeleteJob = async () => {
    if (!deleteConfirmJob) return
    setIsDeleting(true)
    try {
      const response = await fetch(`${API_URL}/generation/${deleteConfirmJob.id}`, {
        method: 'DELETE',
        headers: authHeader,
      })
      const contentType = response.headers.get('content-type')
      if (!contentType || !contentType.includes('application/json')) {
        throw new Error('Server returned an invalid response')
      }
      const json = await response.json()
      if (!response.ok) throw new Error(json.message || `Failed to delete: ${response.status}`)
      setJobs((prev) => prev.filter((j) => j.id !== deleteConfirmJob.id))
      setDeleteConfirmJob(null)
    } catch (err) {
      alert(err.message)
    } finally {
      setIsDeleting(false)
    }
  }

  const filteredJobs = activeFilter === 'All' ? jobs : jobs.filter((job) => job.status.toLowerCase() === activeFilter.toLowerCase())
  const activeJobsCount = jobs.filter((job) => job.status.toLowerCase() === 'processing').length
  const completedJobsCount = jobs.filter((job) => job.status.toLowerCase() === 'completed').length

  return (
    <CreatorPageShell
      actions={
        <div className="cgj-header-actions">
          <button
            className="studio-button studio-button--secondary"
            onClick={() => setShowTemplatesDrawer(true)}
            type="button"
          >
            Templates
          </button>
          <button
            className={`studio-button ${isCreating ? 'studio-button--secondary' : 'studio-button--primary'}`}
            onClick={() => setIsCreating(!isCreating)}
            type="button"
          >
            {isCreating ? 'Cancel' : 'Compile New Video'}
          </button>
        </div>
      }
      breadcrumbs={['Generation Tasks']}
      className="cgj-page"
      description="Monitor and manage your AI video compilation tasks."
      title="Generation Tasks"
    >
      {isCreating && (
        <section className="studio-card studio-form-card cgj-form-card">
          <header className="studio-card__header studio-card__header--spread">
            <div className="studio-card__title">
              <Music2 aria-hidden="true" size={20} />
              <h2>Start New AI Generation</h2>
            </div>
            <p className="cgj-form-subtitle">
              Configure your track details. Submitting initializes audio extraction &amp; automatic Whisper lyric transcription.
            </p>
          </header>

          <div className="studio-form-column">
            {/* 1. Media Source Chips */}
            <div className="studio-field">
              <span>Audio Source</span>
              <div className="cgj-source-row" role="radiogroup" aria-label="Audio Source">
                <label className={`studio-option-chip ${mediaSource === 'youtube' ? 'is-selected' : ''}`}>
                  <input
                    checked={mediaSource === 'youtube'}
                    className="sr-only"
                    name="source"
                    onChange={() => setMediaSource('youtube')}
                    type="radio"
                  />
                  YouTube URL
                </label>
                <label className={`studio-option-chip ${mediaSource === 'upload' ? 'is-selected' : ''}`}>
                  <input
                    checked={mediaSource === 'upload'}
                    className="sr-only"
                    name="source"
                    onChange={() => setMediaSource('upload')}
                    type="radio"
                  />
                  Upload MP3/WAV
                </label>
              </div>
            </div>

            {/* 2. Media Inputs */}
            {mediaSource === 'youtube' ? (
              <label className="studio-field">
                <span>YouTube Link <strong>*</strong></span>
                <input
                  onChange={(e) => setYoutubeLink(e.target.value)}
                  placeholder="Paste YouTube link here..."
                  type="url"
                  value={youtubeLink}
                />
                <p className="cgj-field-hint">
                  Standard videos up to 8 minutes only. Livestreams, premieres, and playlists are not supported.
                </p>
              </label>
            ) : (
              <label className="studio-field">
                <span>Upload Audio File <strong>*</strong></span>
                <input
                  accept="audio/*"
                  className="cgj-file-input"
                  onChange={(e) => setAudioFile(e.target.files[0])}
                  type="file"
                />
              </label>
            )}

            {/* 3. Title and Artist Grid */}
            <div className="studio-form-grid cgj-form-grid">
              <label className="studio-field">
                <span>
                  Title <strong>*</strong>
                </span>
                <div className="studio-input-shell">
                  <input
                    maxLength={MAX_TITLE_LENGTH}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                    placeholder="Song Title"
                    value={formData.title}
                  />
                  <small>{formData.title.length} / {MAX_TITLE_LENGTH}</small>
                </div>
              </label>

              <label className="studio-field">
                <span>Artist</span>
                <div className="studio-input-shell">
                  <input
                    maxLength={MAX_ARTIST_LENGTH}
                    onChange={(e) => setFormData({ ...formData, artist: e.target.value })}
                    placeholder="Artist Name"
                    value={formData.artist}
                  />
                  <small>{formData.artist.length} / {MAX_ARTIST_LENGTH}</small>
                </div>
              </label>
            </div>

            {/* 4. Optional Reference Lyrics */}
            <div className="studio-field">
              <div className="cgj-lyrics-header">
                <label htmlFor="cgj-reference-lyrics">
                  <span>Reference Lyrics (Optional)</span>
                </label>
                <div className="cgj-lyrics-actions">
                  {lyricsFileName && (
                    <span className="cgj-lyrics-file-pill" title={lyricsFileName}>
                      <FileText aria-hidden="true" size={13} />
                      {lyricsFileName}
                    </span>
                  )}
                  <input
                    accept=".txt,.lrc,text/plain"
                    aria-label="Attach lyrics file"
                    className="sr-only"
                    onChange={handleLyricsFileChange}
                    ref={lyricsFileInputRef}
                    type="file"
                  />
                  <button
                    className="cgj-lyrics-action-btn"
                    onClick={() => lyricsFileInputRef.current?.click()}
                    type="button"
                  >
                    <FileText aria-hidden="true" size={14} />
                    Attach .txt / .lrc
                  </button>
                  {referenceLyrics && (
                    <button
                      className="cgj-lyrics-action-btn"
                      onClick={() => {
                        setReferenceLyrics('')
                        setLyricsFileName('')
                      }}
                      type="button"
                    >
                      <X aria-hidden="true" size={14} />
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <textarea
                aria-label="Reference Lyrics"
                className="cgj-lyrics-textarea"
                id="cgj-reference-lyrics"
                maxLength={MAX_REFERENCE_LYRICS_LENGTH}
                onChange={(e) => setReferenceLyrics(e.target.value)}
                placeholder="Optional: paste official lyrics (or attach a .txt / .lrc file) so Whisper locks onto exact wording while syncing vocal timestamps..."
                rows={6}
                value={referenceLyrics}
              />
              <div className="cgj-lyrics-meta">
                <p className="cgj-field-hint">
                  Optional. Whisper still detects exact vocal timestamps from the audio, and your lyrics are aligned directly onto those timings.
                </p>
                <small className="cgj-lyrics-counter">
                  {referenceLyrics.length} / {MAX_REFERENCE_LYRICS_LENGTH}
                </small>
              </div>
            </div>

            {/* 5. Visual Style Chips */}
            <div className="studio-field">
              <span>Visual Style</span>
              <div className="cgj-source-row" role="radiogroup" aria-label="Visual Style">
                {VISUAL_STYLE_OPTIONS.map((option) => (
                  <label
                    className={`studio-option-chip ${visualStyle === option.value ? 'is-selected' : ''}`}
                    key={option.value}
                  >
                    <input
                      checked={visualStyle === option.value}
                      className="sr-only"
                      name="visualStyle"
                      onChange={() => setVisualStyle(option.value)}
                      type="radio"
                      value={option.value}
                    />
                    {option.label}
                  </label>
                ))}
              </div>
              <p className="cgj-field-hint">
                {(VISUAL_STYLE_OPTIONS.find((opt) => opt.value === visualStyle) || VISUAL_STYLE_OPTIONS[0]).hint}
              </p>
            </div>

            {/* 5. Scene Pacing Chips */}
            <div className="studio-field">
              <span>Scene Pacing</span>
              <div className="cgj-source-row" role="radiogroup" aria-label="Scene Pacing">
                {SCENE_PACING_OPTIONS.map((option) => (
                  <label
                    className={`studio-option-chip ${scenePacing === option.value ? 'is-selected' : ''}`}
                    key={option.value}
                  >
                    <input
                      checked={scenePacing === option.value}
                      className="sr-only"
                      name="scenePacing"
                      onChange={() => setScenePacing(option.value)}
                      type="radio"
                      value={option.value}
                    />
                    {option.label}
                  </label>
                ))}
              </div>
              <p className="cgj-field-hint">
                {(SCENE_PACING_OPTIONS.find((opt) => opt.value === scenePacing) || SCENE_PACING_OPTIONS[1]).hint}
              </p>
            </div>

            {/* 6. Video Aspect Ratio Chips */}
            <div className="studio-field">
              <span>Display Format / Aspect Ratio</span>
              <div className="cgj-source-row" role="radiogroup" aria-label="Video Aspect Ratio">
                {VIDEO_ASPECT_RATIO_OPTIONS.map((option) => (
                  <label
                    className={`studio-option-chip ${videoAspectRatio === option.value ? 'is-selected' : ''}`}
                    key={option.value}
                  >
                    <input
                      checked={videoAspectRatio === option.value}
                      className="sr-only"
                      name="videoAspectRatio"
                      onChange={() => setVideoAspectRatio(option.value)}
                      type="radio"
                      value={option.value}
                    />
                    {option.label}
                  </label>
                ))}
              </div>
              <p className="cgj-field-hint">
                {(VIDEO_ASPECT_RATIO_OPTIONS.find((opt) => opt.value === videoAspectRatio) || VIDEO_ASPECT_RATIO_OPTIONS[0]).hint}
              </p>
            </div>

            {/* 8. Generation Trigger */}
            <button
              className="studio-button studio-button--primary cgj-submit-btn"
              disabled={isStartingJob}
              onClick={handleStartGeneration}
              type="button"
            >
              {isStartingJob
                ? (referenceLyrics.trim() ? 'Initializing Track & Syncing Lyrics...' : 'Initializing Track & Lyrics...')
                : (referenceLyrics.trim() ? 'Initialize Track & Sync Lyrics' : 'Initialize Track & Extract Lyrics')}
            </button>
          </div>
        </section>
      )}

      {/* --- DASHBOARD JOBS LIST --- */}
      <section className="stats-grid stats-grid--two-col">
        <SectionCard title="Active Jobs">
          <strong>{loading ? '-' : activeJobsCount}</strong>
          <p>Tasks currently compiling.</p>
        </SectionCard>
        <SectionCard title="Completed">
          <strong>{loading ? '-' : completedJobsCount}</strong>
          <p>Ready for publication.</p>
        </SectionCard>
      </section>

      <div aria-label="Job filters" className="dashboard-filter-bar">
        {jobFilters.map((filter) => (
          <button
            className={`dashboard-filter-pill ${filter === activeFilter ? 'is-selected' : ''}`}
            key={filter}
            onClick={() => setActiveFilter(filter)}
            type="button"
          >
            {filter}
          </button>
        ))}
      </div>

      {loading && <div className="cgj-loading" role="status">Loading generation tasks...</div>}
      {error && <div className="cgj-error" role="alert">Error: {error}</div>}

      {!loading && !error && filteredJobs.length === 0 ? (
        <EmptyState description={`No ${activeFilter.toLowerCase()} tasks found.`} title="No tasks found" />
      ) : (
        <div className="creator-song-browser cgj-browser">
          <div className="creator-song-browser__list">
            {!loading && !error && filteredJobs.map((job) => (
              <div className="dashboard-song-item creator-song-row cgj-job-row" key={job.id}>
                <div className="cgj-job-info">
                  <div aria-hidden="true" className="dashboard-song-art">
                    <Music2 size={22} />
                  </div>
                  <div className="dashboard-song-copy">
                    <h3>{job.song?.title || job.Song?.title || 'Unknown Song'}</h3>
                    <p className="cgj-artist">{job.song?.artist || job.Song?.artist || 'Unknown Artist'}</p>
                    <GenerationStatusBadge status={job.status} />
                    {job.status.toLowerCase() === 'failed' && job.errorMessage && (
                      <p className="cgj-job-error" role="alert">{job.errorMessage}</p>
                    )}
                    {job.status.toLowerCase() === 'processing' && (
                      <div className="dashboard-song-progress cgj-progress">
                        <div className="progress-track"><span style={{ width: `${job.progress || 0}%` }} /></div>
                        <small>{job.progress || 0}%</small>
                      </div>
                    )}
                  </div>
                </div>
                <div className="creator-song-actions cgj-job-actions">
                  {activeStatuses.has(job.status) && (
                    <button
                      aria-label="Stop generation"
                      className="studio-button studio-button--secondary gp-stop-btn"
                      disabled={stoppingJobId === job.id}
                      onClick={() => handleStopJob(job)}
                      type="button"
                    >
                      <Square aria-hidden="true" size={14} />
                      {stoppingJobId === job.id ? 'Stopping...' : 'Stop'}
                    </button>
                  )}
                  <button
                    aria-label="Delete job"
                    className="creator-song-icon-button is-danger"
                    disabled={job.status.toLowerCase() === 'processing'}
                    onClick={() => setDeleteConfirmJob(job)}
                    title={job.status.toLowerCase() === 'processing' ? 'Cannot delete a processing job' : 'Delete job'}
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={18} />
                  </button>
                  <button
                    className="studio-button studio-button--primary"
                    onClick={() => navigate(`/creator/generation/${job.id}`)}
                    type="button"
                  >
                    View Status
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* --- DELETE CONFIRMATION DIALOG --- */}
      {deleteConfirmJob && (
        <div className="rw-modal-backdrop" onClick={() => { if (!isDeleting) setDeleteConfirmJob(null) }}>
          <div
            aria-labelledby="cgj-delete-title"
            aria-modal="true"
            className="rw-modal cgj-delete-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
          >
            <div aria-hidden="true" className="cgj-delete-icon">
              <Trash2 size={28} />
            </div>
            <h2 className="cgj-delete-title" id="cgj-delete-title">Delete this job?</h2>
            <p className="cgj-delete-copy">
              Are you sure you want to permanently delete the generation job for{' '}
              <strong>{deleteConfirmJob.song?.title || deleteConfirmJob.Song?.title || 'this song'}</strong>?
              This will remove all generated scenes and frames. This action cannot be undone.
            </p>
            <div className="cgj-delete-actions">
              <button
                className="studio-button studio-button--secondary cgj-delete-cancel"
                disabled={isDeleting}
                onClick={() => setDeleteConfirmJob(null)}
                type="button"
              >
                Cancel
              </button>
              <button
                className="studio-button cgj-delete-confirm"
                disabled={isDeleting}
                onClick={handleDeleteJob}
                type="button"
              >
                {isDeleting ? 'Deleting...' : 'Delete Job'}
              </button>
            </div>
          </div>
        </div>
      )}

      <DemoTemplatesDrawer
        isOpen={showTemplatesDrawer}
        onChanged={refreshJobs}
        onClose={() => setShowTemplatesDrawer(false)}
        token={token}
      />
    </CreatorPageShell>
  )
}
