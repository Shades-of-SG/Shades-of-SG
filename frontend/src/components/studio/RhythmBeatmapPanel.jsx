import { Music4, Play, Sparkles, Trash2, Upload, VolumeX, Wand2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deleteBeatmapDraft,
  generateAllBeatmaps,
  generateKineticLyrics,
  getBeatmapOverview,
  publishBeatmap,
  saveBeatmapSettings,
  unpublishBeatmap,
} from '../../services/beatmapService'

const DIFFICULTIES = ['EASY', 'MEDIUM', 'HARD']
const EMPTY = DIFFICULTIES.map((difficulty) => ({ difficulty, bpm: null, draft: null, failed: null, generatedAt: null, generationSource: null, holdNoteCount: 0, isOriginalPace: false, noteCount: 0, offsetMs: 0, published: null, status: 'NOT_CREATED', version: 0 }))
const STATUS_LABELS = { DRAFT: 'Draft', FAILED: 'Failed', GENERATING: 'Generating', NOT_CREATED: 'Not created', PUBLISHED: 'Published' }

function formatSourceLabel(source) {
  if (source === 'AUDIO') return 'Audio Sync'
  if (source === 'AI') return 'AI'
  if (source === 'FALLBACK') return 'Basic'
  if (source === 'MANUAL') return 'Manual'
  return '—'
}

const KINETIC_VIBES = [
  { key: 'auto', label: 'Auto (AI Director)', description: 'Adapts cuts, chrome slams & pacing to the track' },
  { key: 'minimal_tiktok', label: 'Clean Masked Edit', description: 'Editorial masked reveals, focus pulls & exposure hits' },
  { key: 'hero_3d_edit', label: 'Chrome & Impact Edit', description: 'Liquid chrome slams, Z-zooms & refractive glass bursts' },
  { key: 'nightcore_glow', label: 'Hyper Motion Edit', description: 'Rapid kinetic slices, anamorphic flares & bokeh embers' },
]

const VIBE_LABELS = Object.fromEntries(KINETIC_VIBES.map((item) => [item.key, item.label]))

function formatDate(value) {
  if (!value) return 'Never'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

export default function RhythmBeatmapPanel({ songId, songStatus = 'DRAFT', token }) {
  const [beatmaps, setBeatmaps] = useState(EMPTY)
  const [selectedDifficulty, setSelectedDifficulty] = useState('MEDIUM')
  const [offsets, setOffsets] = useState({})
  const [kineticSummary, setKineticSummary] = useState(null)
  const [selectedVibe, setSelectedVibe] = useState('auto')
  const [kineticWarning, setKineticWarning] = useState('')
  const vibeInitializedRef = useRef(false)
  const [loading, setLoading] = useState(Boolean(songId))
  const [activeRequest, setActiveRequest] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const refresh = useCallback(async (signal) => {
    if (!songId) {
      setBeatmaps(EMPTY)
      setKineticSummary(null)
      setLoading(false)
      return
    }
    const overview = await getBeatmapOverview(songId, { signal, token })
    const rows = Array.isArray(overview) ? overview : (overview?.beatmaps || [])
    const nextKinetic = Array.isArray(overview) ? null : (overview?.kineticLyrics || null)
    const normalized = DIFFICULTIES.map((difficulty) => rows.find((row) => row.difficulty === difficulty) || EMPTY.find((row) => row.difficulty === difficulty))
    setBeatmaps(normalized)
    setKineticSummary(nextKinetic)
    if (!vibeInitializedRef.current && nextKinetic?.vibe) {
      setSelectedVibe(nextKinetic.vibe)
      vibeInitializedRef.current = true
    }
    setOffsets((current) => Object.fromEntries(normalized.map((row) => [row.difficulty, current[row.difficulty] ?? row.draft?.offsetMs ?? 0])))
  }, [songId, token])

  useEffect(() => {
    vibeInitializedRef.current = false
  }, [songId])

  useEffect(() => {
    const controller = new AbortController()
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return undefined
      setLoading(Boolean(songId)); setError(''); return refresh(controller.signal)
    }).catch((nextError) => { if (nextError.name !== 'AbortError') setError(nextError.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [refresh, songId])

  const selected = useMemo(() => beatmaps.find((row) => row.difficulty === selectedDifficulty) || EMPTY[1], [beatmaps, selectedDifficulty])
  const selectedMap = selected.draft || (selected.status === 'FAILED' ? selected.failed : selected.published) || selected.failed || selected
  const busy = Boolean(activeRequest)
  const draftOffset = offsets[selectedDifficulty] ?? selected.draft?.offsetMs ?? 0

  async function perform(label, action, successMessage = 'Beatmap status updated.') {
    if (!songId || busy) return
    setActiveRequest(label); setError(''); setMessage(''); setKineticWarning('')
    try {
      const result = await action()
      await refresh()
      if (result?.preservedExisting && result?.warning) {
        setKineticWarning(result.warning)
      } else {
        setMessage(successMessage)
      }
    } catch (nextError) {
      setError(nextError.message)
      await refresh().catch(() => {})
    } finally {
      setActiveRequest('')
    }
  }

  function saveOffset(offsetMs = draftOffset) {
    return perform(`${selectedDifficulty}:SETTINGS`, () => saveBeatmapSettings(songId, selectedDifficulty, offsetMs, token))
  }

  const kineticStatusLine = useMemo(() => {
    if (!kineticSummary) {
      return 'Auto fallback active until AI Lyric FX is generated.'
    }
    const sourceLabel = kineticSummary.source === 'AI' ? 'AI' : 'Auto fallback'
    const vibeLabel = VIBE_LABELS[kineticSummary.resolvedVibe] || kineticSummary.resolvedVibe || 'Auto'
    return `${sourceLabel} · ${vibeLabel} · ${kineticSummary.cueCount || 0} cues · ${kineticSummary.vfxCount || 0} VFX`
  }, [kineticSummary])

  return (
    <section className="studio-card studio-beatmap-panel" aria-labelledby="rhythm-beatmap-title">
      <header className="studio-card__header studio-card__header--spread">
        <div className="studio-card__title"><Music4 aria-hidden="true" /><div><h2 id="rhythm-beatmap-title">Rhythm Game</h2><p>Analyzes the song&rsquo;s real tempo &amp; beats to generate all 3 synced levels.</p></div></div>
        <button className="studio-button studio-button--secondary" disabled={!songId || busy} onClick={() => perform('ALL', () => generateAllBeatmaps(songId, token, 'AI', { vibe: selectedVibe }))} type="button"><Sparkles aria-hidden="true" /> {activeRequest === 'ALL' ? 'Generating all…' : 'Generate All'}</button>
      </header>

      {!songId ? <p className="studio-beatmap-panel__notice">Save this song draft before creating its optional rhythm game.</p> : null}
      {!loading && songId && beatmaps.every((row) => row.status === 'NOT_CREATED') ? <p className="studio-beatmap-panel__notice">No rhythm game has been created for this song.</p> : null}
      {!loading && beatmaps.some((row) => row.published) && songStatus !== 'PUBLISHED' ? <p className="studio-beatmap-panel__notice">Published beatmaps remain private until this song is fully published.</p> : null}
      {loading ? <p role="status">Loading beatmap status…</p> : null}
      {error ? <div className="studio-beatmap-panel__error" role="alert"><strong>Beatmap action could not be completed.</strong><span>{error}</span></div> : null}
      {kineticWarning ? <p className="studio-beatmap-panel__warning" role="status">{kineticWarning}</p> : null}
      {message ? <p className="studio-beatmap-panel__success" role="status">{message}</p> : null}

      <div className="studio-beatmap-difficulties" aria-label="Beatmap difficulty" role="tablist">
        {beatmaps.map((row) => {
          const status = activeRequest.startsWith(`${row.difficulty}:`) || activeRequest === 'ALL' ? 'GENERATING' : row.status
          const isOriginalPace = Boolean(row.draft?.isOriginalPace ?? row.published?.isOriginalPace ?? row.isOriginalPace)
          return <button aria-selected={selectedDifficulty === row.difficulty} className={selectedDifficulty === row.difficulty ? 'is-selected' : ''} disabled={busy} key={row.difficulty} onClick={() => setSelectedDifficulty(row.difficulty)} role="tab" type="button"><strong>{row.difficulty[0]}{row.difficulty.slice(1).toLowerCase()}</strong><span className={`studio-beatmap-status is-${status.toLowerCase().replace('_', '-')}`}>{STATUS_LABELS[status]}</span>{isOriginalPace ? <span className="studio-beatmap-original-badge">Original pace</span> : null}{row.published && (row.draft || row.failed) ? <small>Published version remains live</small> : null}</button>
        })}
      </div>

      {!loading && <div className="studio-beatmap-detail">
        <div><span>Status</span><strong>{STATUS_LABELS[selected.status]}</strong></div>
        <div><span>Notes</span><strong>{selectedMap.noteCount || 0}</strong></div>
        <div><span>Hold notes</span><strong>{selectedMap.holdNoteCount || 0}</strong></div>
        <div><span>BPM</span><strong>{selectedMap.bpm || '—'}</strong></div>
        <div><span>Source</span><strong>{formatSourceLabel(selectedMap.generationSource)}</strong></div>
        <div><span>Chart role</span><strong>{selectedMap.isOriginalPace ? 'Original pace' : selectedMap.noteCount ? 'Derived tier' : '—'}</strong></div>
        <div><span>Last generated</span><strong>{formatDate(selectedMap.generatedAt)}</strong></div>
      </div>}

      {selected.failed?.errorMessage ? <p className="studio-beatmap-panel__warning">{selected.failed.errorMessage}</p> : null}

      <fieldset className="studio-beatmap-offset" disabled={!selected.draft || busy}>
        <legend>Draft timing</legend>
        <p>Adjust timing if notes appear slightly early or late during preview.</p>
        <label><span>Timing offset</span><output>{draftOffset}ms</output><input aria-label="Draft timing offset" max="500" min="-500" onChange={(event) => setOffsets((current) => ({ ...current, [selectedDifficulty]: Number(event.target.value) }))} step="5" type="range" value={draftOffset} /></label>
        <div><button className="studio-button studio-button--ghost" onClick={() => setOffsets((current) => ({ ...current, [selectedDifficulty]: 0 }))} type="button"><VolumeX aria-hidden="true" /> Reset offset</button><button className="studio-button studio-button--secondary" disabled={draftOffset === selected.draft?.offsetMs} onClick={() => saveOffset()} type="button"><Upload aria-hidden="true" /> Save draft settings</button></div>
      </fieldset>

      <div className="studio-beatmap-actions">
        {(selected.draft || selected.published) ? <Link className="studio-button studio-button--ghost" to={`/game/${encodeURIComponent(songId)}?difficulty=${selectedDifficulty}&preview=1`}><Play aria-hidden="true" /> Preview</Link> : <button className="studio-button studio-button--ghost" disabled type="button"><Play aria-hidden="true" /> Preview</button>}
        {selected.draft ? <button className="studio-button studio-button--primary" disabled={busy} onClick={() => perform(`${selectedDifficulty}:PUBLISH`, () => publishBeatmap(songId, selectedDifficulty, token))} type="button">Publish beatmap</button> : null}
        {selected.published ? <button className="studio-button studio-button--secondary" disabled={busy} onClick={() => perform(`${selectedDifficulty}:UNPUBLISH`, () => unpublishBeatmap(songId, selectedDifficulty, token))} type="button">Unpublish beatmap</button> : null}
        {(selected.draft || selected.failed) ? <button className="studio-button studio-button--danger" disabled={busy} onClick={() => perform(`${selectedDifficulty}:DELETE`, () => deleteBeatmapDraft(songId, selectedDifficulty, token))} type="button"><Trash2 aria-hidden="true" /> Delete draft</button> : null}
      </div>

      <section className="studio-kinetic-section" aria-labelledby="kinetic-lyric-fx-title">
        <div className="studio-kinetic-section__header">
          <div>
            <h3 id="kinetic-lyric-fx-title">Kinetic Lyric FX</h3>
            <p>Choreograph modern kinetic lyric edits &amp; optical effects behind the stage.</p>
          </div>
          <button
            className="studio-button studio-button--secondary"
            disabled={!songId || busy}
            onClick={() => perform(
              'KINETIC',
              () => generateKineticLyrics(songId, token, selectedVibe),
              'Kinetic Lyric FX updated.',
            )}
            type="button"
          >
            <Wand2 aria-hidden="true" />{' '}
            {activeRequest === 'KINETIC'
              ? 'Generating FX…'
              : kineticSummary
                ? 'Regenerate Lyric FX'
                : 'Generate Lyric FX'}
          </button>
        </div>

        <div aria-label="Lyric FX vibe" className="studio-kinetic-vibes" role="radiogroup">
          {KINETIC_VIBES.map((vibe) => {
            const isSelected = selectedVibe === vibe.key
            return (
              <button
                aria-checked={isSelected}
                className={isSelected ? 'is-selected' : ''}
                disabled={busy}
                key={vibe.key}
                onClick={() => setSelectedVibe(vibe.key)}
                role="radio"
                type="button"
              >
                <strong>{vibe.label}</strong>
                <span>{vibe.description}</span>
              </button>
            )
          })}
        </div>

        <div className="studio-kinetic-meta">
          <span>{kineticStatusLine}</span>
          {kineticSummary?.isStale ? (
            <strong className="studio-kinetic-stale">
              Lyrics changed — regenerate Lyric FX to update AI effects.
            </strong>
          ) : null}
        </div>
      </section>
    </section>
  )
}
