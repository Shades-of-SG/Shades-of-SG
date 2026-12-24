import { useEffect, useState } from 'react'
import { Check, Copy, Layers, Loader2, RotateCcw, Sparkles, Trash2, X } from 'lucide-react'
import {
  addDemoAssistantPreset,
  captureDemoScenario,
  deleteDemoAssistantPreset,
  deleteDemoScenario,
  listDemoScenarios,
  resetAllDemoScenarios,
  resetDemoScenario,
} from '../services/demoScenarioService'

function slugifyTitle(title) {
  return String(title || 'song')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'song'
}

export default function DemoTemplatesDrawer({ isOpen, onChanged, onClose, token }) {
  const [scenarios, setScenarios] = useState([])
  const [eligibleSongs, setEligibleSongs] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState('')
  const [copiedId, setCopiedId] = useState('')
  const [expandedPresetId, setExpandedPresetId] = useState('')

  // Capture form state
  const [selectedSongId, setSelectedSongId] = useState('')
  const [label, setLabel] = useState('')
  const [triggerUrl, setTriggerUrl] = useState('')

  // Preset form state (scoped to expanded template)
  const [presetForm, setPresetForm] = useState({
    sceneNumber: '1',
    matchText: '',
    action: 'UPDATE_PROMPT',
    newPrompt: '',
    explanation: '',
  })

  const refresh = async () => {
    setLoading(true)
    setError('')
    try {
      const data = await listDemoScenarios(token)
      const list = Array.isArray(data.scenarios) ? data.scenarios : []
      const songs = Array.isArray(data.eligibleSongs) ? data.eligibleSongs : []
      setScenarios(list)
      setEligibleSongs(songs)
      if (!selectedSongId && songs.length > 0) {
        setSelectedSongId(songs[0].id)
        setLabel(songs[0].title)
        setTriggerUrl(songs[0].sourceYoutubeUrl || `https://youtu.be/demo-${slugifyTitle(songs[0].title)}`)
      }
    } catch (err) {
      setError(err.message || 'Failed to load templates.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!isOpen) return undefined
    let active = true
    const loadTemplates = async () => {
      try {
        const data = await listDemoScenarios(token)
        if (!active) return
        const list = Array.isArray(data.scenarios) ? data.scenarios : []
        const songs = Array.isArray(data.eligibleSongs) ? data.eligibleSongs : []
        setScenarios(list)
        setEligibleSongs(songs)
        setError('')
        if (songs.length > 0) {
          setSelectedSongId((prev) => prev || songs[0].id)
          setLabel((prev) => prev || songs[0].title)
          setTriggerUrl((prev) => prev || songs[0].sourceYoutubeUrl || `https://youtu.be/demo-${slugifyTitle(songs[0].title)}`)
        }
      } catch (err) {
        if (active) setError(err.message || 'Failed to load templates.')
      } finally {
        if (active) setLoading(false)
      }
    }
    loadTemplates()
    return () => { active = false }
  }, [isOpen, token])

  if (!isOpen) return null

  const activeRunCount = scenarios.filter((s) => s.isActive).length

  const handleSongSelect = (songId) => {
    setSelectedSongId(songId)
    const found = eligibleSongs.find((s) => s.id === songId)
    if (found) {
      setLabel(found.title)
      setTriggerUrl(found.sourceYoutubeUrl || `https://youtu.be/demo-${slugifyTitle(found.title)}`)
    }
  }

  const handleCapture = async (e) => {
    e.preventDefault()
    if (!selectedSongId || !triggerUrl.trim()) {
      setError('Select a completed song and enter a trigger URL.')
      return
    }
    setBusyId('capture')
    setError('')
    try {
      await captureDemoScenario(
        {
          songId: selectedSongId,
          label: label.trim(),
          triggerUrl: triggerUrl.trim(),
        },
        token
      )
      setLabel('')
      setTriggerUrl('')
      await refresh()
      onChanged?.()
    } catch (err) {
      setError(err.message || 'Failed to save template.')
    } finally {
      setBusyId('')
    }
  }

  const handleReset = async (scenarioId) => {
    setBusyId(`reset:${scenarioId}`)
    setError('')
    try {
      await resetDemoScenario(scenarioId, token)
      await refresh()
      onChanged?.()
    } catch (err) {
      setError(err.message || 'Failed to reset demo run.')
    } finally {
      setBusyId('')
    }
  }

  const handleResetAll = async () => {
    setBusyId('reset-all')
    setError('')
    try {
      await resetAllDemoScenarios(token)
      await refresh()
      onChanged?.()
    } catch (err) {
      setError(err.message || 'Failed to reset active runs.')
    } finally {
      setBusyId('')
    }
  }

  const handleDelete = async (scenarioId) => {
    setBusyId(`delete:${scenarioId}`)
    setError('')
    try {
      await deleteDemoScenario(scenarioId, token)
      if (expandedPresetId === scenarioId) setExpandedPresetId('')
      await refresh()
      onChanged?.()
    } catch (err) {
      setError(err.message || 'Failed to delete template.')
    } finally {
      setBusyId('')
    }
  }

  const handleCopyUrl = async (scenario) => {
    try {
      await navigator.clipboard?.writeText(scenario.triggerUrl)
      setCopiedId(scenario.id)
      window.setTimeout(() => setCopiedId((prev) => (prev === scenario.id ? '' : prev)), 1800)
    } catch {
      setError('Could not copy URL automatically.')
    }
  }

  const handleAddPreset = async (e, scenarioId) => {
    e.preventDefault()
    if (!presetForm.matchText.trim() || !presetForm.newPrompt.trim()) {
      setError('Enter both a trigger phrase and a new visual prompt.')
      return
    }
    setBusyId(`preset:${scenarioId}`)
    setError('')
    try {
      await addDemoAssistantPreset(
        scenarioId,
        {
          sceneNumber: Number(presetForm.sceneNumber) || 1,
          matchText: presetForm.matchText.trim(),
          action: presetForm.action,
          newPrompt: presetForm.newPrompt.trim(),
          explanation: presetForm.explanation.trim(),
          generateImage: true,
        },
        token
      )
      setPresetForm({
        sceneNumber: '1',
        matchText: '',
        action: 'UPDATE_PROMPT',
        newPrompt: '',
        explanation: '',
      })
      await refresh()
    } catch (err) {
      setError(err.message || 'Failed to generate preset frame.')
    } finally {
      setBusyId('')
    }
  }

  const handleDeletePreset = async (scenarioId, presetId) => {
    setBusyId(`del-preset:${presetId}`)
    setError('')
    try {
      await deleteDemoAssistantPreset(scenarioId, presetId, token)
      await refresh()
    } catch (err) {
      setError(err.message || 'Failed to delete preset.')
    } finally {
      setBusyId('')
    }
  }

  return (
    <div className="dt-drawer-backdrop" onClick={onClose}>
      <aside
        aria-labelledby="demo-templates-title"
        aria-modal="true"
        className="dt-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
      >
        <header className="dt-drawer__header">
          <div className="dt-drawer__title-group">
            <Layers aria-hidden="true" className="gp-icon-violet" size={20} />
            <div>
              <h2 id="demo-templates-title">Saved Templates</h2>
              <p>Freeze completed songs for instant Open House replay.</p>
            </div>
          </div>
          <div className="dt-drawer__header-actions">
            <button
              className="studio-button studio-button--secondary dt-btn"
              disabled={busyId === 'reset-all' || activeRunCount === 0}
              onClick={handleResetAll}
              type="button"
            >
              <RotateCcw aria-hidden="true" size={16} />
              {busyId === 'reset-all' ? 'Resetting...' : 'Reset All'}
            </button>
            <button
              aria-label="Close templates"
              className="dt-drawer__close"
              onClick={onClose}
              type="button"
            >
              <X aria-hidden="true" size={20} />
            </button>
          </div>
        </header>

        <div className="dt-drawer__body">
          {error && (
            <div className="cgj-error" role="alert">
              {error}
            </div>
          )}

          <form className="dt-capture-card" onSubmit={handleCapture}>
            <h3>Save a completed song as a template</h3>
            {eligibleSongs.length === 0 ? (
              <p className="dt-muted">Generate a song with scenes and frames first, then freeze it here.</p>
            ) : (
              <>
                <label className="studio-field">
                  <span>Completed Song</span>
                  <select onChange={(e) => handleSongSelect(e.target.value)} value={selectedSongId}>
                    {eligibleSongs.map((song) => (
                      <option key={song.id} value={song.id}>
                        {song.title} — {song.artist} ({song.sceneCount} scenes)
                      </option>
                    ))}
                  </select>
                </label>
                <div className="dt-capture-grid">
                  <label className="studio-field">
                    <span>Template Label</span>
                    <input
                      onChange={(e) => setLabel(e.target.value)}
                      placeholder="e.g. Starlight Demo"
                      type="text"
                      value={label}
                    />
                  </label>
                  <label className="studio-field">
                    <span>Trigger URL</span>
                    <input
                      onChange={(e) => setTriggerUrl(e.target.value)}
                      placeholder="https://youtu.be/demo-starlight"
                      type="url"
                      value={triggerUrl}
                    />
                  </label>
                </div>
                <button
                  className="studio-button studio-button--primary dt-btn"
                  disabled={busyId === 'capture'}
                  type="submit"
                >
                  {busyId === 'capture' ? (
                    <>
                      <Loader2 aria-hidden="true" className="gp-spin" size={16} /> Saving...
                    </>
                  ) : (
                    'Freeze as Template'
                  )}
                </button>
              </>
            )}
          </form>

          <section aria-label="Saved demo templates" className="dt-list">
            {loading ? (
              <div className="dt-muted">Loading templates...</div>
            ) : scenarios.length === 0 ? (
              <p className="dt-muted">No saved templates yet.</p>
            ) : (
              scenarios.map((scenario) => {
                const isExpanded = expandedPresetId === scenario.id
                const presets = Array.isArray(scenario.assistantPresets) ? scenario.assistantPresets : []

                return (
                  <article className="dt-card" key={scenario.id}>
                    <div className="dt-card__top">
                      <div className="dt-card__heading">
                        <h3>{scenario.label}</h3>
                        <span className={`dt-pill ${scenario.isActive ? 'is-active' : ''}`}>
                          {scenario.isActive ? 'Active Demo Run' : 'Ready'}
                        </span>
                      </div>
                      <p className="dt-card__meta">
                        {scenario.sceneCount} scenes · {scenario.beatmapCount} beatmaps · {presets.length} Assistant preset{presets.length === 1 ? '' : 's'}
                      </p>
                    </div>

                    <div className="dt-url-row">
                      <code className="dt-url-code">{scenario.triggerUrl}</code>
                      <button
                        className="studio-button studio-button--secondary dt-btn"
                        onClick={() => handleCopyUrl(scenario)}
                        type="button"
                      >
                        {copiedId === scenario.id ? (
                          <>
                            <Check aria-hidden="true" size={15} /> Copied!
                          </>
                        ) : (
                          <>
                            <Copy aria-hidden="true" size={15} /> Copy URL
                          </>
                        )}
                      </button>
                    </div>

                    <div className="dt-card__actions">
                      <button
                        className="studio-button studio-button--secondary dt-btn"
                        onClick={() => setExpandedPresetId(isExpanded ? '' : scenario.id)}
                        type="button"
                      >
                        <Sparkles aria-hidden="true" size={15} />
                        Presets ({presets.length})
                      </button>
                      {scenario.isActive && (
                        <button
                          className="studio-button studio-button--secondary dt-btn"
                          disabled={busyId === `reset:${scenario.id}`}
                          onClick={() => handleReset(scenario.id)}
                          type="button"
                        >
                          <RotateCcw aria-hidden="true" size={15} />
                          {busyId === `reset:${scenario.id}` ? 'Resetting...' : 'Reset Run'}
                        </button>
                      )}
                      <button
                        className="studio-button dt-btn dt-btn--danger"
                        disabled={busyId === `delete:${scenario.id}`}
                        onClick={() => handleDelete(scenario.id)}
                        type="button"
                      >
                        <Trash2 aria-hidden="true" size={15} />
                        Delete
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="dt-presets">
                        {presets.length > 0 && (
                          <ul className="dt-preset-list">
                            {presets.map((preset) => (
                              <li className="dt-preset-item" key={preset.id}>
                                {preset.preGeneratedImageUrl ? (
                                  <img
                                    alt={`Scene ${preset.sceneNumber} preset`}
                                    className="dt-preset-thumb"
                                    src={preset.preGeneratedImageUrl}
                                  />
                                ) : (
                                  <div aria-hidden="true" className="dt-preset-thumb dt-preset-thumb--empty">
                                    <Sparkles size={16} />
                                  </div>
                                )}
                                <div className="dt-preset-copy">
                                  <strong>Scene {preset.sceneNumber} · &ldquo;{preset.matchText}&rdquo;</strong>
                                  <span>{preset.newPrompt}</span>
                                </div>
                                <button
                                  aria-label="Remove preset"
                                  className="dt-preset-remove"
                                  disabled={busyId === `del-preset:${preset.id}`}
                                  onClick={() => handleDeletePreset(scenario.id, preset.id)}
                                  type="button"
                                >
                                  <Trash2 aria-hidden="true" size={16} />
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}

                        <form className="dt-preset-form" onSubmit={(e) => handleAddPreset(e, scenario.id)}>
                          <div className="dt-capture-grid">
                            <label className="studio-field">
                              <span>Scene #</span>
                              <input
                                min="1"
                                onChange={(e) => setPresetForm({ ...presetForm, sceneNumber: e.target.value })}
                                type="number"
                                value={presetForm.sceneNumber}
                              />
                            </label>
                            <label className="studio-field">
                              <span>Action</span>
                              <select
                                onChange={(e) => setPresetForm({ ...presetForm, action: e.target.value })}
                                value={presetForm.action}
                              >
                                <option value="UPDATE_PROMPT">Update Scene</option>
                                <option value="PROPAGATE_CHORUS">Propagate Chorus</option>
                              </select>
                            </label>
                          </div>
                          <label className="studio-field">
                            <span>Trigger phrase</span>
                            <input
                              onChange={(e) => setPresetForm({ ...presetForm, matchText: e.target.value })}
                              placeholder="e.g. rainy neon | night street"
                              type="text"
                              value={presetForm.matchText}
                            />
                          </label>
                          <label className="studio-field">
                            <span>New visual prompt</span>
                            <textarea
                              onChange={(e) => setPresetForm({ ...presetForm, newPrompt: e.target.value })}
                              placeholder="Describe the alternate frame to pre-generate once..."
                              rows={2}
                              value={presetForm.newPrompt}
                            />
                          </label>
                          <label className="studio-field">
                            <span>Assistant reply (optional)</span>
                            <input
                              onChange={(e) => setPresetForm({ ...presetForm, explanation: e.target.value })}
                              placeholder="e.g. Transformed Scene 3 into a rainy neon street."
                              type="text"
                              value={presetForm.explanation}
                            />
                          </label>
                          <button
                            className="studio-button studio-button--primary dt-btn"
                            disabled={busyId === `preset:${scenario.id}`}
                            type="submit"
                          >
                            {busyId === `preset:${scenario.id}` ? (
                              <>
                                <Loader2 aria-hidden="true" className="gp-spin" size={16} /> Generating Frame...
                              </>
                            ) : (
                              'Generate Frame & Save Preset'
                            )}
                          </button>
                        </form>
                      </div>
                    )}
                  </article>
                )
              })
            )}
          </section>
        </div>
      </aside>
    </div>
  )
}
