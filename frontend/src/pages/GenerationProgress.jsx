import { useState, useEffect, useCallback, useRef } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Eye,
  FileText,
  Film,
  GripVertical,
  Headphones,
  Image as ImageIcon,
  Loader2,
  Merge,
  Music2,
  Pencil,
  Plus,
  RefreshCw,
  Repeat,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import CreatorPageShell from '../components/CreatorPageShell'
import GenerationStatusBadge from '../components/GenerationStatusBadge'
import { useAuth } from '../context/AuthContext'
import { cancelGenerationJob, getGenerationJob, retryGenerationJob, confirmGenerationScenes, regenerateScenePrompt, uploadAudio } from '../services/songService'
import {
  findDefaultSplitIndex,
  getBlockWords,
  mergeAdjacentBlocks,
  splitBlockAtWordIndex,
  updateBlockTextPreservingWords,
} from '../utils/blockSplitting'

/*
TODO - Htet

Implement generation status polling.
Implement progress timeline.
Implement logs view.
*/

// ─────────────────────────────────────────
// Scene Block Editor Sub-Component
// ─────────────────────────────────────────

function normalizeSegmentsForEditor(rawSegments) {
  return (Array.isArray(rawSegments) ? rawSegments : []).map((seg, i) => {
    const rawStart = Number(seg?.start ?? seg?.startTime ?? 0)
    const start = Number.isFinite(rawStart) ? rawStart : 0
    const rawEnd = Number(seg?.end ?? seg?.endTime ?? start)
    const end = Number.isFinite(rawEnd) ? Math.max(start, rawEnd) : start
    const text = String(seg?.text ?? seg?.lyrics ?? '').trim()
    return {
      ...seg,
      id: seg?.id || `seg-${i}-${start}-${end}`,
      start,
      end,
      startTime: start,
      endTime: end,
      text,
      _key: `seg-${i}-${start}-${end}`,
    }
  })
}

function enrichPillWords(pill, sourceBlocks = []) {
  if (Array.isArray(pill?.words) && pill.words.length > 0) return pill
  const pStart = Number(pill?.start ?? pill?.startTime ?? 0)
  const pEnd = Number(pill?.end ?? pill?.endTime ?? pStart)
  const match = sourceBlocks.find((b) =>
    (pill?.id && b?.id === pill.id) ||
    (
      Number(b?.startTime ?? b?.start ?? 0) === pStart &&
      Number(b?.endTime ?? b?.end ?? 0) === pEnd
    )
  )
  if (match && Array.isArray(match.words) && match.words.length > 0) {
    return { ...pill, words: match.words }
  }
  return pill
}

function getInstrumentalBadgeLabel(lyrics) {
  const trimmed = String(lyrics || '').trim()
  const match = trimmed.match(/^\[(.+)\]$/)
  return match && match[1].trim() ? match[1].trim() : 'Instrumental / Visual-Only Scene'
}

function findClosestSceneIndex(scenes, seg) {
  const segStart = Number(seg?.start ?? seg?.startTime ?? 0)
  const segEnd = Number(seg?.end ?? seg?.endTime ?? segStart)
  const segMid = (segStart + segEnd) / 2
  let bestIdx = 0
  let bestDistance = Number.POSITIVE_INFINITY

  scenes.forEach((scene, idx) => {
    const distance = segMid < scene.startTime
      ? scene.startTime - segMid
      : segMid > scene.endTime
        ? segMid - scene.endTime
        : 0
    if (distance < bestDistance) {
      bestDistance = distance
      bestIdx = idx
    }
  })

  return bestIdx
}

function SceneBlockEditor({ scenes: initialScenes, segments: initialSegments, songId, jobId, songDurationSecs, token, onConfirmed, onConfirming }) {
  const [editingScenes, setEditingScenes] = useState(() => {
    const segments = normalizeSegmentsForEditor(initialSegments)
    const scenes = initialScenes.map((s, i) => ({
      _key: `scene-${i}-${s.startTime ?? 0}-${s.endTime ?? 0}`,
      startTime: Number(s.startTime ?? 0),
      endTime: Number(s.endTime ?? s.startTime ?? 0),
      lyrics: s.lyrics || '',
      visualPrompt: s.visualPrompt || '',
      blocks: Array.isArray(s.blocks) ? s.blocks : [],
      pills: [],
    }))

    // Assign segments (pills) to scenes based on time overlap during initialization
    if (segments.length > 0 && scenes.length > 0) {
      const assigned = new Set()
      scenes.forEach((scene, sceneIdx) => {
        const sceneOrig = initialScenes[sceneIdx]
        if (Array.isArray(sceneOrig?.blocks) && sceneOrig.blocks.length > 0) {
          const blockIds = new Set(sceneOrig.blocks.map(b => b.id))
          scene.pills = segments
            .filter(seg => {
              if (assigned.has(seg._key)) return false
              if (seg.id && blockIds.has(seg.id)) return true
              const segStart = seg.start ?? seg.startTime ?? 0
              const segEnd = seg.end ?? seg.endTime ?? segStart
              return segStart < scene.endTime && segEnd > scene.startTime
            })
            .map((seg) => enrichPillWords(seg, sceneOrig.blocks))
        } else {
          scene.pills = segments.filter(seg => {
            if (assigned.has(seg._key)) return false
            const segStart = seg.start ?? seg.startTime ?? 0
            const segEnd = seg.end ?? seg.endTime ?? segStart
            return segStart < scene.endTime && segEnd > scene.startTime
          })
        }
        scene.pills.forEach(p => assigned.add(p._key))
      })

      // Attach any unassigned segments to the scene closest in time
      const unassigned = segments.filter(seg => !assigned.has(seg._key))
      if (unassigned.length > 0) {
        unassigned.forEach((seg) => {
          const targetIdx = findClosestSceneIndex(scenes, seg)
          scenes[targetIdx].pills = [...scenes[targetIdx].pills, seg].sort(
            (a, b) => Number(a.start ?? a.startTime ?? 0) - Number(b.start ?? b.startTime ?? 0)
          )
        })
      }
    } else if (scenes.length > 0) {
      scenes.forEach((scene) => {
        if (scene.blocks.length > 0) {
          scene.pills = normalizeSegmentsForEditor(scene.blocks)
        }
      })
    }

    return scenes
  })
  const [editingSegments, setEditingSegments] = useState(() => {
    const allBlocks = initialScenes.flatMap((s) => (Array.isArray(s.blocks) ? s.blocks : []))
    return normalizeSegmentsForEditor(initialSegments).map((seg) => enrichPillWords(seg, allBlocks))
  })
  const [editingPillKey, setEditingPillKey] = useState(null)
  const [editingPillText, setEditingPillText] = useState('')
  const [splittingPillKey, setSplittingPillKey] = useState(null)
  const [splitAfterIndex, setSplitAfterIndex] = useState(0)
  const [regeneratingIdx, setRegeneratingIdx] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [isGeneratingMissing, setIsGeneratingMissing] = useState(false)
  const [dragState, setDragState] = useState(null) // { pillKey, fromSceneIdx }
  const [dropTarget, setDropTarget] = useState(null)
  const [confirmDeleteSceneKey, setConfirmDeleteSceneKey] = useState(null)

  const normalizeKey = (str) => {
    if (!str || typeof str !== 'string') return ''
    return str
      .toLowerCase()
      .replace(/\[.*?\]/g, '')       // Remove bracketed headers like [Chorus] or [Music]
      .replace(/[\r\n]+/g, ' ')
      .replace(/[^a-z0-9\s]/g, '')   // Strip all punctuation and unicode symbols/emojis
      .replace(/\s+/g, ' ')          // Collapse whitespace
      .trim()
  }

  const syncChorusPrompts = useCallback((scenes) => {
    const chorusMap = new Map()
    scenes.forEach(s => {
      const lyrics = (s.pills.map(p => p.text).join(' ') || s.lyrics || '').trim()
      const key = normalizeKey(lyrics)
      if (key && key.length > 0 && s.visualPrompt && s.visualPrompt.trim() && !chorusMap.has(key)) {
        chorusMap.set(key, s.visualPrompt.trim())
      }
    })

    return scenes.map(scene => {
      const lyrics = (scene.pills.map(p => p.text).join(' ') || scene.lyrics || '').trim()
      const key = normalizeKey(lyrics)
      if (key && chorusMap.has(key)) {
        const syncedPrompt = chorusMap.get(key)
        return { ...scene, visualPrompt: syncedPrompt }
      }
      return scene
    })
  }, [])

  // ─── Recalculate scene start/end times from pills ───
  const recalcTimes = useCallback((scenes) => {
    const updated = scenes.map(scene => {
      if (scene.pills.length === 0) return scene
      const starts = scene.pills.map(p => Number(p.start ?? p.startTime ?? 0))
      const ends = scene.pills.map(p => Number(p.end ?? p.endTime ?? p.start ?? p.startTime ?? 0))
      return { ...scene, startTime: Math.min(...starts), endTime: Math.max(...ends) }
    })
    return syncChorusPrompts(updated)
  }, [syncChorusPrompts])

  const movePill = useCallback((pillKey, fromSceneIdx, targetSceneIdx) => {
    if (fromSceneIdx === targetSceneIdx) return
    setEditingScenes(prev => {
      if (targetSceneIdx < 0 || targetSceneIdx >= prev.length) return prev
      const updated = prev.map((scene, idx) => {
        if (idx === fromSceneIdx) {
          return { ...scene, pills: scene.pills.filter(p => p._key !== pillKey) }
        }
        if (idx === targetSceneIdx) {
          const pill = prev[fromSceneIdx].pills.find(p => p._key === pillKey)
          if (!pill) return scene
          // Insert in time order
          const newPills = [...scene.pills, pill].sort(
            (a, b) => Number(a.start ?? a.startTime ?? 0) - Number(b.start ?? b.startTime ?? 0)
          )
          return { ...scene, pills: newPills }
        }
        return scene
      })
      return recalcTimes(updated)
    })
  }, [recalcTimes])

  // ─── Drag Handlers ───
  const handleDragStart = (e, pillKey, sceneIdx) => {
    setDragState({ pillKey, fromSceneIdx: sceneIdx })
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', pillKey)
  }

  const handleDragOver = (e, targetIdx) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDropTarget(targetIdx)
  }

  const handleDragLeave = () => {
    setDropTarget(null)
  }

  const handleDrop = (e, targetSceneIdx) => {
    e.preventDefault()
    setDropTarget(null)
    if (!dragState) return
    const { pillKey, fromSceneIdx } = dragState
    movePill(pillKey, fromSceneIdx, targetSceneIdx)
    setDragState(null)
  }

  // ─── Inline Lyric Editing ───
  const deletePill = (pillKey) => {
    const targetPill = editingScenes
      .flatMap((scene) => scene.pills)
      .find((p) => p._key === pillKey)

    setEditingSegments((prev) =>
      prev.filter(
        (seg) =>
          seg._key !== pillKey &&
          (!targetPill?.id || seg.id !== targetPill.id)
      )
    )

    setEditingScenes((prev) => {
      const updated = prev.map((scene) => ({
        ...scene,
        pills: scene.pills.filter((p) => p._key !== pillKey),
      }))
      return recalcTimes(updated)
    })

    if (editingPillKey === pillKey) {
      setEditingPillKey(null)
      setEditingPillText('')
    }
    if (splittingPillKey === pillKey) {
      setSplittingPillKey(null)
      setSplitAfterIndex(0)
    }
  }

  const startEditPill = (pill) => {
    setSplittingPillKey(null)
    setSplitAfterIndex(0)
    setEditingPillKey(pill._key)
    setEditingPillText(pill.text)
  }

  const saveEditPill = () => {
    const key = editingPillKey
    const newText = editingPillText

    if (!newText.trim()) {
      deletePill(key)
      return
    }

    // Update in segments state (preserve exact word timestamps if word count unchanged)
    setEditingSegments(prev => prev.map(seg =>
      seg._key === key ? updateBlockTextPreservingWords(seg, newText) : seg
    ))

    // Update in scene pills
    setEditingScenes(prev => {
      const updated = prev.map(scene => ({
        ...scene,
        pills: scene.pills.map(p => p._key === key ? updateBlockTextPreservingWords(p, newText) : p)
      }))
      return syncChorusPrompts(updated)
    })

    setEditingPillKey(null)
    setEditingPillText('')
  }

  const cancelEditPill = () => {
    setEditingPillKey(null)
    setEditingPillText('')
  }

  // ─── Block Splitting & Merging ───
  const startSplitPill = (pill) => {
    const { words } = getBlockWords(pill)
    if (words.length < 2) return
    setEditingPillKey(null)
    setEditingPillText('')
    setSplittingPillKey(pill._key)
    setSplitAfterIndex(findDefaultSplitIndex(words))
  }

  const cancelSplitPill = () => {
    setSplittingPillKey(null)
    setSplitAfterIndex(0)
  }

  const confirmSplitPill = (sceneIdx, pillKey, wordIdx) => {
    const targetScene = editingScenes[sceneIdx]
    const targetPill = targetScene?.pills.find((p) => p._key === pillKey)
    if (!targetPill) return

    const splitResult = splitBlockAtWordIndex(targetPill, wordIdx)
    if (!splitResult) return
    const [leftPill, rightPill] = splitResult

    setEditingScenes((prev) => {
      const updated = prev.map((scene, idx) => {
        if (idx !== sceneIdx) return scene
        const pillIdx = scene.pills.findIndex((p) => p._key === pillKey)
        if (pillIdx < 0) return scene
        const nextPills = [...scene.pills]
        nextPills.splice(pillIdx, 1, leftPill, rightPill)
        nextPills.sort((a, b) => Number(a.start ?? a.startTime ?? 0) - Number(b.start ?? b.startTime ?? 0))
        return { ...scene, pills: nextPills }
      })
      return recalcTimes(updated)
    })

    setEditingSegments((prev) => {
      const segIdx = prev.findIndex((seg) => seg._key === pillKey || (targetPill.id && seg.id === targetPill.id))
      const next = [...prev]
      if (segIdx >= 0) {
        next.splice(segIdx, 1, leftPill, rightPill)
      } else {
        next.push(leftPill, rightPill)
      }
      next.sort((a, b) => Number(a.start ?? a.startTime ?? 0) - Number(b.start ?? b.startTime ?? 0))
      return next
    })

    setSplittingPillKey(null)
    setSplitAfterIndex(0)
  }

  const mergePillWithNext = (sceneIdx, pillIdx) => {
    const targetScene = editingScenes[sceneIdx]
    const first = targetScene?.pills[pillIdx]
    const second = targetScene?.pills[pillIdx + 1]
    if (!first || !second) return

    const merged = mergeAdjacentBlocks(first, second)

    setEditingScenes((prev) => {
      const updated = prev.map((scene, idx) => {
        if (idx !== sceneIdx) return scene
        const nextPills = [...scene.pills]
        nextPills.splice(pillIdx, 2, merged)
        return { ...scene, pills: nextPills }
      })
      return recalcTimes(updated)
    })

    setEditingSegments((prev) => {
      const filtered = prev.filter((seg) => seg._key !== second._key && (!second.id || seg.id !== second.id))
      const firstIdx = filtered.findIndex((seg) => seg._key === first._key || (first.id && seg.id === first.id))
      if (firstIdx >= 0) {
        filtered[firstIdx] = merged
      } else {
        filtered.push(merged)
      }
      filtered.sort((a, b) => Number(a.start ?? a.startTime ?? 0) - Number(b.start ?? b.startTime ?? 0))
      return filtered
    })

    if (editingPillKey === first._key || editingPillKey === second._key) {
      setEditingPillKey(null)
      setEditingPillText('')
    }
    if (splittingPillKey === first._key || splittingPillKey === second._key) {
      setSplittingPillKey(null)
      setSplitAfterIndex(0)
    }
  }

  // ─── Visual Prompt Editing ───
  const updatePrompt = (sceneIdx, newPrompt) => {
    setEditingScenes(prev => {
      const targetScene = prev[sceneIdx]
      const targetLyrics = (targetScene.pills.map(p => p.text).join(' ') || targetScene.lyrics || '').trim()
      const targetKey = normalizeKey(targetLyrics)

      return prev.map((s, i) => {
        if (i === sceneIdx) return { ...s, visualPrompt: newPrompt }
        const sLyrics = (s.pills.map(p => p.text).join(' ') || s.lyrics || '').trim()
        if (targetKey && targetKey.length > 0 && normalizeKey(sLyrics) === targetKey) {
          return { ...s, visualPrompt: newPrompt }
        }
        return s
      })
    })
  }

  // ─── Regenerate Single Prompt ───
  const handleRegeneratePrompt = async (sceneIdx) => {
    const scene = editingScenes[sceneIdx]
    const pillLyrics = scene.pills.map(p => p.text).join(' ').trim()
    const lyricsToSend = pillLyrics || scene.lyrics?.trim() || '[Instrumental Visual Scene]'
    const sceneContext = {
      startTime: Number(scene.startTime ?? 0),
      endTime: Number(scene.endTime ?? scene.startTime ?? 0),
      label: scene.lyrics?.trim() || (scene.pills.length === 0 ? '[Instrumental Visual Scene]' : ''),
    }

    setRegeneratingIdx(sceneIdx)
    try {
      const result = await regenerateScenePrompt(songId, lyricsToSend, token, sceneContext)
      updatePrompt(sceneIdx, result.visualPrompt)
    } catch (err) {
      console.error('Regenerate prompt failed:', err)
      alert('Failed to regenerate prompt. Please try again.')
    } finally {
      setRegeneratingIdx(null)
    }
  }

  // ─── Add Scene ───
  const addSceneAfter = (afterIdx) => {
    setEditingScenes(prev => {
      const newScene = {
        _key: `scene-new-${Date.now()}`,
        startTime: afterIdx >= 0 ? prev[afterIdx].endTime : 0,
        endTime: afterIdx >= 0 ? prev[afterIdx].endTime : 0,
        lyrics: '',
        visualPrompt: '',
        pills: [],
      }
      const updated = [...prev]
      updated.splice(afterIdx + 1, 0, newScene)
      return updated
    })
  }

  // ─── Fill Instrumental Gap ───
  const handleFillInstrumentalGap = (afterIdx, gapStart, gapEnd, roleLabel = 'Instrumental Section') => {
    setEditingScenes(prev => {
      const start = Number(gapStart) || 0
      const end = Number(gapEnd) || start
      const gapDuration = Math.max(0, end - start)
      const count = gapDuration >= 10 ? Math.min(8, Math.max(1, Math.round(gapDuration / 5))) : 1
      const step = count > 0 ? gapDuration / count : gapDuration
      const stamp = Date.now()
      const newScenes = Array.from({ length: count }, (_, idx) => {
        const sStart = Number((start + idx * step).toFixed(2))
        const sEnd = idx === count - 1 ? Number(end.toFixed(2)) : Number((start + (idx + 1) * step).toFixed(2))
        return {
          _key: `scene-inst-${stamp}-${idx}`,
          startTime: sStart,
          endTime: Math.max(sStart, sEnd),
          lyrics: `[${roleLabel}]`,
          visualPrompt: '',
          blocks: [],
          pills: [],
        }
      })
      const updated = [...prev]
      updated.splice(afterIdx + 1, 0, ...newScenes)
      return updated
    })
  }

  // ─── Delete Scene (empty or confirmed) ───
  const deleteScene = (sceneIdx) => {
    if (editingScenes.length <= 1) return
    const removed = editingScenes[sceneIdx]
    if (!removed) return

    const removedKeys = new Set(removed.pills.map((p) => p._key))
    const removedIds = new Set(removed.pills.map((p) => p.id).filter(Boolean))
    if (removedKeys.size > 0 || removedIds.size > 0) {
      setEditingSegments((prev) =>
        prev.filter((seg) => !removedKeys.has(seg._key) && (!seg.id || !removedIds.has(seg.id)))
      )
    }

    if (editingPillKey && removedKeys.has(editingPillKey)) {
      setEditingPillKey(null)
      setEditingPillText('')
    }
    if (splittingPillKey && removedKeys.has(splittingPillKey)) {
      setSplittingPillKey(null)
      setSplitAfterIndex(0)
    }

    setEditingScenes((prev) => {
      if (prev.length <= 1) return prev
      const next = prev.filter((_, i) => i !== sceneIdx)
      if (
        sceneIdx === 0 &&
        Number(removed.startTime) === 0 &&
        next[0] &&
        next[0].pills.length === 0 &&
        Number(next[0].startTime) <= Number(removed.endTime) + 0.5
      ) {
        next[0] = { ...next[0], startTime: 0 }
      }
      if (sceneIdx === prev.length - 1 && next.length > 0) {
        const lastIdx = next.length - 1
        if (
          next[lastIdx].pills.length === 0 &&
          Math.abs(Number(removed.startTime) - Number(next[lastIdx].endTime)) <= 0.5
        ) {
          next[lastIdx] = { ...next[lastIdx], endTime: Number(removed.endTime) }
        }
      }
      return next
    })
    setConfirmDeleteSceneKey(null)
  }

  // ─── Confirm & Send ───
  const handleConfirm = async () => {
    const validScenes = editingScenes.filter((scene) => {
      const hasPills = scene.pills.length > 0
      const hasDuration = Number(scene.endTime) > Number(scene.startTime)
      const hasPrompt = Boolean(scene.visualPrompt && scene.visualPrompt.trim())
      const hasLyrics = Boolean(scene.lyrics && scene.lyrics.trim())
      return hasPills || hasDuration || hasPrompt || hasLyrics
    })

    if (validScenes.length === 0) {
      alert('Please keep at least one scene with timing or lyrics before confirming.')
      return
    }

    const hasEmptyPrompt = validScenes.some(s => !s.visualPrompt || !s.visualPrompt.trim())
    setIsGeneratingMissing(hasEmptyPrompt)
    setConfirming(true)
    if (onConfirming) onConfirming(true)
    try {
      const scenesPayload = validScenes.map(scene => {
        const blocks = scene.pills
          .map((p, idx) => {
            const pStart = Number(p.start ?? p.startTime ?? scene.startTime ?? 0)
            const pEnd = Number(p.end ?? p.endTime ?? scene.endTime ?? pStart)
            return {
              id: p.id || `block_${idx}_${pStart}_${pEnd}`,
              startTime: pStart,
              endTime: Math.max(pStart, pEnd),
              text: String(p.text || '').trim(),
              ...(Array.isArray(p.words) && p.words.length > 0 ? { words: p.words } : {}),
            }
          })
          .filter(b => b.text.length > 0)

        return {
          start_time: Number(scene.startTime ?? 0),
          end_time: Math.max(Number(scene.startTime ?? 0), Number(scene.endTime ?? scene.startTime ?? 0)),
          lyrics: blocks.length > 0 ? blocks.map(b => b.text).join('\n') : (scene.lyrics || ''),
          visual_prompt: scene.visualPrompt,
          blocks,
        }
      })

      const segmentsPayload = editingSegments.map(seg => ({
        id: seg.id,
        start: Number(seg.start ?? seg.startTime ?? 0),
        end: Number(seg.end ?? seg.endTime ?? seg.start ?? 0),
        startTime: Number(seg.start ?? seg.startTime ?? 0),
        endTime: Number(seg.end ?? seg.endTime ?? seg.start ?? 0),
        text: seg.text,
        ...(Array.isArray(seg.words) && seg.words.length > 0 ? { words: seg.words } : {}),
      }))

      await confirmGenerationScenes(jobId, scenesPayload, segmentsPayload, token)
      onConfirmed()
    } catch (err) {
      console.error('Confirm scenes failed:', err)
      alert('Failed to confirm scenes. Please try again.')
      if (onConfirming) onConfirming(false)
    } finally {
      setConfirming(false)
      setIsGeneratingMissing(false)
    }
  }

  const formatTime = (secs) => {
    const val = Number(secs) || 0
    const m = Math.floor(val / 60)
    const s = (val % 60).toFixed(2)
    return `${m}:${s.padStart(5, '0')}`
  }

  return (
    <div className="gp-editor-stack" onClick={e => e.stopPropagation()}>
      {/* Header Bar */}
      <div className="gp-editor-bar">
        <div className="gp-editor-bar__meta">
          <Eye aria-hidden="true" className="gp-icon-violet" size={18} />
          <span className="gp-editor-bar__title">Review &amp; Edit Scene Plan</span>
          <span className="gp-scene-count-badge">{editingScenes.length} scenes</span>
        </div>
        <button
          className="gp-confirm-btn gp-confirm-btn--header"
          disabled={confirming || editingScenes.length === 0}
          onClick={handleConfirm}
          type="button"
        >
          {confirming ? (
            <>
              <Loader2 aria-hidden="true" className="gp-spin" size={18} />
              {isGeneratingMissing ? 'Generating missing descriptions & saving...' : 'Submitting scenes...'}
            </>
          ) : (
            <>
              <Check aria-hidden="true" size={18} /> Confirm &amp; Generate Images
            </>
          )}
        </button>
      </div>

      {/* Add Scene / Intro Gap Banner at the top */}
      {editingScenes.length > 0 && editingScenes[0].startTime >= 4.5 && (
        <div className="gp-gap-banner">
          <span className="gp-gap-banner__label">
            <Music2 aria-hidden="true" size={16} /> Instrumental Intro Detected: {formatTime(0)} → {formatTime(editingScenes[0].startTime)} ({Number(editingScenes[0].startTime).toFixed(2)}s)
          </span>
          <button
            className="gp-gap-banner__btn"
            onClick={() => handleFillInstrumentalGap(-1, 0, editingScenes[0].startTime, 'Instrumental Intro')}
            type="button"
          >
            <Plus aria-hidden="true" size={15} /> Fill Intro Gap
          </button>
        </div>
      )}
      <AddSceneButton onClick={() => addSceneAfter(-1)} />

      {/* Scene Blocks */}
      {editingScenes.map((scene, sceneIdx) => (
        <div key={scene._key}>
          <div
            className={`gp-scene-card ${dropTarget === sceneIdx ? 'is-drop-target' : ''}`}
            onDragOver={(e) => handleDragOver(e, sceneIdx)}
            onDragLeave={handleDragLeave}
            onDrop={(e) => handleDrop(e, sceneIdx)}
          >
            {/* Scene Header */}
            <div className="gp-scene-card__header">
              {(() => {
                const currentLyrics = (scene.pills.map(p => p.text).join(' ') || scene.lyrics || '').trim()
                const currentKey = normalizeKey(currentLyrics)
                const isChorusRepeat = currentKey.length > 0 && editingScenes.some((s, idx) => {
                  if (idx === sceneIdx) return false
                  const otherLyrics = (s.pills.map(p => p.text).join(' ') || s.lyrics || '').trim()
                  return normalizeKey(otherLyrics) === currentKey
                })

                return (
                  <div className="gp-scene-card__badges">
                    <strong className="gp-scene-card__label">Scene {sceneIdx + 1}</strong>
                    <span className="gp-time-pill">
                      {Number(scene?.startTime || 0).toFixed(2)}s – {Number(scene?.endTime || 0).toFixed(2)}s
                    </span>
                    {isChorusRepeat && (
                      <span className="gp-chorus-badge">
                        <Repeat aria-hidden="true" size={13} /> Chorus Synced (Reuses Image)
                      </span>
                    )}
                  </div>
                )
              })()}
              {(() => {
                const hasNonEmptyPills = scene.pills.some((p) => String(p.text || '').trim().length > 0)
                if (confirmDeleteSceneKey === scene._key) {
                  return (
                    <div className="gp-delete-confirm-inline">
                      <span className="gp-delete-confirm-inline__label">Remove scene &amp; lyrics?</span>
                      <button
                        className="gp-delete-scene-btn gp-delete-scene-btn--confirm"
                        onClick={() => deleteScene(sceneIdx)}
                        type="button"
                      >
                        Confirm
                      </button>
                      <button
                        className="gp-delete-scene-btn"
                        onClick={() => setConfirmDeleteSceneKey(null)}
                        type="button"
                      >
                        Cancel
                      </button>
                    </div>
                  )
                }
                return (
                  <button
                    className="gp-delete-scene-btn"
                    disabled={editingScenes.length <= 1}
                    onClick={() => {
                      if (hasNonEmptyPills) {
                        setConfirmDeleteSceneKey(scene._key)
                      } else {
                        deleteScene(sceneIdx)
                      }
                    }}
                    title={
                      editingScenes.length <= 1
                        ? 'Keep at least one scene'
                        : hasNonEmptyPills
                          ? 'Delete scene and its lyric blocks'
                          : 'Delete scene'
                    }
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={15} /> Delete
                  </button>
                )
              })()}
            </div>

            {/* Lyric Pills Zone */}
            <div className="gp-pills-zone">
              {scene.pills.length === 0 && (
                <div className="gp-empty-pills">
                  <span className="gp-instrumental-badge">
                    <Music2 aria-hidden="true" size={15} /> {getInstrumentalBadgeLabel(scene.lyrics)}
                  </span>
                  <span className="gp-empty-pills__hint">
                    No lyrics assigned — move lyric blocks here if needed
                  </span>
                </div>
              )}
              {scene.pills.map((pill, pillIdx) => (
                <LyricPill
                  canMergeNext={pillIdx < scene.pills.length - 1}
                  canMoveNext={sceneIdx < editingScenes.length - 1}
                  canMovePrev={sceneIdx > 0}
                  editText={editingPillText}
                  isEditing={editingPillKey === pill._key}
                  isSplitting={splittingPillKey === pill._key}
                  key={pill._key}
                  onCancelEdit={cancelEditPill}
                  onCancelSplit={cancelSplitPill}
                  onChangeEditText={setEditingPillText}
                  onChangeSplitIndex={setSplitAfterIndex}
                  onConfirmSplit={() => confirmSplitPill(sceneIdx, pill._key, splitAfterIndex)}
                  onDeletePill={deletePill}
                  onDragStart={handleDragStart}
                  onMergeNext={() => mergePillWithNext(sceneIdx, pillIdx)}
                  onMoveNext={() => movePill(pill._key, sceneIdx, sceneIdx + 1)}
                  onMovePrev={() => movePill(pill._key, sceneIdx, sceneIdx - 1)}
                  onSaveEdit={saveEditPill}
                  onStartEdit={startEditPill}
                  onStartSplit={startSplitPill}
                  pill={pill}
                  sceneIdx={sceneIdx}
                  splitAfterIndex={splitAfterIndex}
                />
              ))}
            </div>

            {/* Visual Prompt Container */}
            <div className="gp-prompt-box">
              <div className="gp-prompt-box__header">
                <span className="gp-prompt-box__label">Visual Prompt</span>
                <button
                  className="gp-regen-btn"
                  disabled={regeneratingIdx === sceneIdx}
                  onClick={() => handleRegeneratePrompt(sceneIdx)}
                  type="button"
                >
                  {regeneratingIdx === sceneIdx ? (
                    <>
                      <Loader2 aria-hidden="true" className="gp-spin" size={14} /> Regenerating...
                    </>
                  ) : (
                    <>
                      <Sparkles aria-hidden="true" size={14} /> Regenerate
                    </>
                  )}
                </button>
              </div>
              <textarea
                className="custom-scrollbar gp-prompt-textarea"
                onChange={(e) => updatePrompt(sceneIdx, e.target.value)}
                placeholder={
                  scene.pills.length === 0
                    ? "Describe this instrumental visual — or click Regenerate / leave blank to auto-generate in your song's style..."
                    : 'Describe the visual scene for image generation...'
                }
                rows={3}
                value={scene.visualPrompt}
              />
            </div>
          </div>

          {/* Add Scene button & Instrumental Gap banner between scenes */}
          {(() => {
            const nextScene = editingScenes[sceneIdx + 1]
            const hasGap = nextScene && (nextScene.startTime - scene.endTime >= 2.0)
            const gapDuration = hasGap ? Number(nextScene.startTime - scene.endTime).toFixed(2) : 0
            const isOutroGap =
              !nextScene &&
              sceneIdx === editingScenes.length - 1 &&
              Number(songDurationSecs) > 0 &&
              (Number(songDurationSecs) - scene.endTime >= 4.5)
            const outroDuration = isOutroGap
              ? Number(Number(songDurationSecs) - scene.endTime).toFixed(2)
              : 0

            return (
              <>
                {hasGap && (
                  <div className="gp-gap-banner">
                    <span className="gp-gap-banner__label">
                      <Music2 aria-hidden="true" size={16} /> Instrumental Gap Detected: {formatTime(scene.endTime)} → {formatTime(nextScene.startTime)} ({gapDuration}s)
                    </span>
                    <button
                      className="gp-gap-banner__btn"
                      onClick={() => handleFillInstrumentalGap(sceneIdx, scene.endTime, nextScene.startTime, 'Instrumental Section')}
                      type="button"
                    >
                      <Plus aria-hidden="true" size={15} /> Fill Instrumental Gap
                    </button>
                  </div>
                )}
                {isOutroGap && (
                  <div className="gp-gap-banner">
                    <span className="gp-gap-banner__label">
                      <Music2 aria-hidden="true" size={16} /> Instrumental Outro Detected: {formatTime(scene.endTime)} → {formatTime(Number(songDurationSecs))} ({outroDuration}s)
                    </span>
                    <button
                      className="gp-gap-banner__btn"
                      onClick={() => handleFillInstrumentalGap(sceneIdx, scene.endTime, Number(songDurationSecs), 'Instrumental Outro')}
                      type="button"
                    >
                      <Plus aria-hidden="true" size={15} /> Fill Outro Gap
                    </button>
                  </div>
                )}
                <AddSceneButton onClick={() => addSceneAfter(sceneIdx)} />
              </>
            )
          })()}
        </div>
      ))}

      {/* ─── Sticky Bottom CTA Bar (AWAITING_REVIEW) ─── */}
      <div className="gp-review-sticky-bar">
        <div className="gp-review-sticky-bar__copy">
          <p className="gp-review-sticky-bar__title">Ready to generate images?</p>
          <p className="gp-review-sticky-bar__sub">
            Once confirmed, AI will generate frames for each scene. This cannot be undone.
          </p>
        </div>
        <button
          className="gp-confirm-btn gp-confirm-btn--sticky"
          disabled={confirming || editingScenes.length === 0}
          onClick={handleConfirm}
          type="button"
        >
          {confirming ? (
            <>
              <Loader2 aria-hidden="true" className="gp-spin" size={18} />
              {isGeneratingMissing ? 'Generating missing descriptions & saving...' : 'Submitting scenes...'}
            </>
          ) : (
            <>
              <Sparkles aria-hidden="true" size={18} /> Confirm &amp; Generate Images
            </>
          )}
        </button>
      </div>
    </div>
  )
}

// ─── Lyric Pill Atom ───
function LyricPill({
  canMergeNext,
  canMoveNext,
  canMovePrev,
  editText,
  isEditing,
  isSplitting,
  onCancelEdit,
  onCancelSplit,
  onChangeEditText,
  onChangeSplitIndex,
  onConfirmSplit,
  onDeletePill,
  onDragStart,
  onMergeNext,
  onMoveNext,
  onMovePrev,
  onSaveEdit,
  onStartEdit,
  onStartSplit,
  pill,
  sceneIdx,
  splitAfterIndex,
}) {
  const inputRef = useRef(null)
  const { words, exact } = getBlockWords(pill)
  const canSplit = words.length >= 2

  useEffect(() => {
    if (isEditing && inputRef.current) inputRef.current.focus()
  }, [isEditing])

  if (isEditing) {
    return (
      <span className="gp-lyric-pill gp-lyric-pill--editing">
        <input
          className="gp-lyric-pill__input"
          onChange={(e) => onChangeEditText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSaveEdit()
            if (e.key === 'Escape') onCancelEdit()
          }}
          ref={inputRef}
          style={{ width: `${Math.max(editText.length * 8, 120)}px` }}
          value={editText}
        />
        <button aria-label="Save lyric block" className="gp-pill-btn gp-pill-btn--save" onClick={onSaveEdit} type="button">
          <Check aria-hidden="true" size={16} />
        </button>
        <button aria-label="Cancel editing lyric block" className="gp-pill-btn gp-pill-btn--cancel" onClick={onCancelEdit} type="button">
          <X aria-hidden="true" size={16} />
        </button>
      </span>
    )
  }

  if (isSplitting && canSplit) {
    const safeSplitIdx = Math.min(Math.max(0, splitAfterIndex), words.length - 2)
    const splitPreview = splitBlockAtWordIndex(pill, safeSplitIdx)

    return (
      <div className="gp-lyric-pill gp-lyric-pill--splitting">
        <div className="gp-split-header">
          <span className="gp-split-header__hint">Tap the last word of the first block</span>
          <span className={`gp-split-timing-badge ${exact ? 'is-exact' : 'is-estimated'}`}>
            {exact ? 'Exact word timing' : 'Estimated timing'}
          </span>
        </div>

        <div className="gp-split-words" role="group" aria-label="Choose split word">
          {words.map((entry, idx) => (
            <span className="gp-split-word-item" key={`${pill._key}-w-${idx}`}>
              {idx < words.length - 1 ? (
                <button
                  aria-pressed={idx === safeSplitIdx}
                  className={`gp-split-word ${idx <= safeSplitIdx ? 'is-first-half' : 'is-second-half'} ${idx === safeSplitIdx ? 'is-split-point' : ''}`}
                  onClick={() => onChangeSplitIndex(idx)}
                  type="button"
                >
                  {entry.word}
                </button>
              ) : (
                <span className="gp-split-word is-second-half is-last-word">
                  {entry.word}
                </span>
              )}
              {idx === safeSplitIdx && (
                <span aria-hidden="true" className="gp-split-divider">|</span>
              )}
            </span>
          ))}
        </div>

        {splitPreview && (
          <div className="gp-split-preview">
            <div className="gp-split-preview__row">
              <span className="gp-time-pill">
                {splitPreview[0].startTime.toFixed(2)}s – {splitPreview[0].endTime.toFixed(2)}s
              </span>
              <span className="gp-split-preview__text">{splitPreview[0].text}</span>
            </div>
            <div className="gp-split-preview__row">
              <span className="gp-time-pill">
                {splitPreview[1].startTime.toFixed(2)}s – {splitPreview[1].endTime.toFixed(2)}s
              </span>
              <span className="gp-split-preview__text">{splitPreview[1].text}</span>
            </div>
          </div>
        )}

        <div className="gp-split-actions">
          <button
            aria-label="Confirm split lyric block"
            className="gp-pill-btn gp-pill-btn--save gp-split-action-btn"
            onClick={onConfirmSplit}
            type="button"
          >
            <Check aria-hidden="true" size={16} />
            <span>Split Block</span>
          </button>
          <button
            aria-label="Cancel splitting lyric block"
            className="gp-pill-btn gp-pill-btn--cancel gp-split-action-btn"
            onClick={onCancelSplit}
            type="button"
          >
            <X aria-hidden="true" size={16} />
            <span>Cancel</span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <span
      className="gp-lyric-pill"
      draggable
      onDoubleClick={() => onStartEdit(pill)}
      onDragStart={(e) => onDragStart(e, pill._key, sceneIdx)}
      title="Drag or tap arrows to move • Tap scissors to split • Tap pencil to edit"
    >
      <GripVertical aria-hidden="true" className="gp-lyric-pill__grip" size={16} />
      <span className="gp-lyric-pill__text">{pill.text}</span>
      <span className="gp-lyric-pill__actions">
        <button
          aria-label="Move lyric block to previous scene"
          className="gp-pill-btn"
          disabled={!canMovePrev}
          onClick={(e) => { e.stopPropagation(); onMovePrev() }}
          title="Move to previous scene"
          type="button"
        >
          <ArrowUp aria-hidden="true" size={15} />
        </button>
        <button
          aria-label="Move lyric block to next scene"
          className="gp-pill-btn"
          disabled={!canMoveNext}
          onClick={(e) => { e.stopPropagation(); onMoveNext() }}
          title="Move to next scene"
          type="button"
        >
          <ArrowDown aria-hidden="true" size={15} />
        </button>
        <button
          aria-label="Split lyric block"
          className="gp-pill-btn"
          disabled={!canSplit}
          onClick={(e) => { e.stopPropagation(); onStartSplit(pill) }}
          title={canSplit ? 'Split into two caption blocks' : 'Need at least 2 words to split'}
          type="button"
        >
          <Scissors aria-hidden="true" size={15} />
        </button>
        {canMergeNext && (
          <button
            aria-label="Merge with next lyric block"
            className="gp-pill-btn"
            onClick={(e) => { e.stopPropagation(); onMergeNext() }}
            title="Merge with next block in this scene"
            type="button"
          >
            <Merge aria-hidden="true" size={15} />
          </button>
        )}
        <button
          aria-label="Edit lyric block"
          className="gp-pill-btn"
          onClick={(e) => { e.stopPropagation(); onStartEdit(pill) }}
          title="Edit lyric block"
          type="button"
        >
          <Pencil aria-hidden="true" size={15} />
        </button>
        <button
          aria-label="Delete lyric block"
          className="gp-pill-btn gp-pill-btn--danger"
          onClick={(e) => { e.stopPropagation(); onDeletePill(pill._key) }}
          title="Delete lyric block"
          type="button"
        >
          <Trash2 aria-hidden="true" size={15} />
        </button>
      </span>
    </span>
  )
}

// ─── Add Scene Button ───
function AddSceneButton({ onClick }) {
  return (
    <div className="gp-add-scene-row">
      <button className="gp-add-scene-btn" onClick={onClick} type="button">
        <Plus aria-hidden="true" size={16} /> Add Scene
      </button>
    </div>
  )
}


// ─────────────────────────────────────────
// Main Page Component
// ─────────────────────────────────────────

export default function GenerationProgress() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { token } = useAuth()
  
  const [jobData, setJobData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [pollTrigger, setPollTrigger] = useState(0)
  const [uploadingAudio, setUploadingAudio] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [uploadAudioError, setUploadAudioError] = useState('')
  const [confirmingStop, setConfirmingStop] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState('')
  const audioUploadInputRef = useRef(null)
  
  const [isPhase1Expanded, setIsPhase1Expanded] = useState(false)
  const [isPhase2Expanded, setIsPhase2Expanded] = useState(false)
  const [isPhase3Expanded, setIsPhase3Expanded] = useState(false)
  const [isPhase4Expanded, setIsPhase4Expanded] = useState(false)
  const [isPhase5Expanded, setIsPhase5Expanded] = useState(false)

  // Auto-expand Phase 2 when AWAITING_REVIEW is first detected
  const hasAutoExpandedPhase2 = useRef(false)

  useEffect(() => {
    let timeoutId
    let isMounted = true

    const fetchStatus = async () => {
      try {
        const data = await getGenerationJob(id, token)
        if (!isMounted) return

        setJobData(data)
        setError(null)
        // Auto-expand Phase 2 when AWAITING_REVIEW is first detected
        if (data.status === 'AWAITING_REVIEW' && !hasAutoExpandedPhase2.current) {
          hasAutoExpandedPhase2.current = true
          setIsPhase2Expanded(true)
        }
        // Stop polling when complete, failed, or awaiting user review
        if (data.status !== 'COMPLETED' && data.status !== 'FAILED' && data.status !== 'AWAITING_REVIEW') {
          if (isMounted) {
            timeoutId = window.setTimeout(fetchStatus, 3000)
          }
        }
      } catch (err) {
        if (!isMounted) return
        setError(err.message)
      } finally {
        if (isMounted) setLoading(false)
      }
    }

    fetchStatus()

    return () => {
      isMounted = false
      window.clearTimeout(timeoutId)
    }
  }, [id, token, pollTrigger])

  if (loading) {
    return (
      <CreatorPageShell breadcrumbs={['Generation Progress']} className="gp-page" description="Loading..." title="Generation Progress">
        <div className="gp-loading-state">
          <Loader2 aria-hidden="true" className="gp-spin gp-spinner" size={32} />
          <p className="gp-loading-copy">Fetching job details...</p>
        </div>
      </CreatorPageShell>
    )
  }

  if (error) {
    return (
      <CreatorPageShell breadcrumbs={['Generation Progress']} className="gp-page" description="Error loading job." title="Generation Progress">
        <section className="studio-card gp-error-card" role="alert">
          <AlertCircle aria-hidden="true" className="gp-error-icon" size={48} />
          <h2 className="gp-error-title">Unable to Load Job</h2>
          <p className="gp-error-copy">{error}</p>
          <button
            className="studio-button studio-button--secondary gp-error-btn"
            onClick={() => navigate('/creator/generation')}
            type="button"
          >
            Back to Generation Jobs
          </button>
        </section>
      </CreatorPageShell>
    )
  }

  const status = jobData?.status || 'QUEUED'
  const sceneSegments = jobData?.song?.sceneSegments || []
  const isAwaitingReview = status === 'AWAITING_REVIEW'
  const song = jobData?.song
  const hasAudio = Boolean(song?.audioUrl || song?.videoUrl)
  const hasTranscription = Array.isArray(song?.transcriptionSegments) && song.transcriptionSegments.length > 0
  const isInstrumentalTrack = song?.rawLyrics === '[Instrumental]'
  const hasScenes = sceneSegments.length > 0
  const phase1Complete = status === 'COMPLETED' || isAwaitingReview || hasScenes || (hasAudio && (hasTranscription || isInstrumentalTrack))
  const totalFrames = sceneSegments.length
  const generatedFrames = sceneSegments.filter(s => (s.generatedFrames && s.generatedFrames.length > 0) || Boolean(s.imageUrl)).length
  const framesDone = totalFrames > 0 && generatedFrames === totalFrames

  const renderStatusTag = (label, type = 'waiting') => {
    const icons = {
      completed: <CheckCircle aria-hidden="true" size={14} />,
      failed: <AlertCircle aria-hidden="true" size={14} />,
      processing: <Loader2 aria-hidden="true" className="gp-spin" size={14} />,
      review: <Pencil aria-hidden="true" size={14} />,
      waiting: null,
    }
    return (
      <span className={`gp-status-tag gp-status-tag--${type}`}>
        {icons[type]}
        {label}
      </span>
    )
  }

  const getPhaseStatus = (phaseNum) => {
    if (phaseNum === 1) {
      if (phase1Complete) return renderStatusTag('Completed', 'completed')
      if (status === 'FAILED') return renderStatusTag('Failed', 'failed')
      return renderStatusTag('Processing...', 'processing')
    }
    if (phaseNum === 2) {
      if (isAwaitingReview) return renderStatusTag('Awaiting Review', 'review')
      if (hasScenes) return renderStatusTag('Completed', 'completed')
      if (status === 'FAILED') return renderStatusTag(phase1Complete ? 'Failed' : 'Skipped', 'failed')
      if (!phase1Complete) return renderStatusTag('Waiting', 'waiting')
      return renderStatusTag('Processing...', 'processing')
    }
    if (phaseNum === 3) {
      if (isAwaitingReview) return renderStatusTag('Waiting', 'waiting')
      if (framesDone) return renderStatusTag('Completed', 'completed')
      if (status === 'FAILED') return renderStatusTag(hasScenes ? 'Failed' : 'Skipped', 'failed')
      if (hasScenes) return renderStatusTag(`${generatedFrames}/${totalFrames} Frames`, 'processing')
      return renderStatusTag('Waiting', 'waiting')
    }
    if (phaseNum === 4) {
      if (isAwaitingReview) return renderStatusTag('Waiting', 'waiting')
      if (status === 'COMPLETED') return renderStatusTag('Completed', 'completed')
      if (status === 'FAILED') return renderStatusTag(framesDone ? 'Failed' : 'Skipped', 'failed')
      if (framesDone) return renderStatusTag('Stitching...', 'processing')
      return renderStatusTag('Waiting', 'waiting')
    }
    if (phaseNum === 5) {
      if (isAwaitingReview) return renderStatusTag('Waiting', 'waiting')
      if (status === 'COMPLETED') return renderStatusTag('Completed', 'completed')
      if (status === 'FAILED') return renderStatusTag('Skipped', 'failed')
      if (framesDone) return renderStatusTag('Generating...', 'processing')
      return renderStatusTag('Waiting', 'waiting')
    }
    return null
  }

  const handleScenesConfirmed = () => {
    // Smoothly transition: update local state to PROCESSING and restart the polling loop
    setJobData(prev => prev ? { ...prev, status: 'PROCESSING' } : prev)
    setPollTrigger(t => t + 1)
  }

  const handleStopGeneration = async () => {
    setStopError('')
    setStopping(true)
    try {
      await cancelGenerationJob(jobData.id, token)
      setJobData((prev) => prev ? {
        ...prev,
        status: 'FAILED',
        errorMessage: 'Generation stopped by creator.',
      } : prev)
      setConfirmingStop(false)
    } catch (err) {
      console.error('Stop generation failed:', err)
      setStopError(err?.message || 'Failed to stop generation. Please try again.')
    } finally {
      setStopping(false)
    }
  }

  const MAX_UPLOAD_AUDIO_BYTES = 50 * 1024 * 1024

  const handleUploadAudioAndResume = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    if (file.size > MAX_UPLOAD_AUDIO_BYTES) {
      setUploadAudioError('The audio file is too large. Upload a file up to 50MB.')
      return
    }

    setUploadAudioError('')
    setUploadingAudio(true)
    try {
      const targetSongId = jobData?.songId || jobData?.song?.id
      const updatedSong = await uploadAudio(targetSongId, file, token)
      await retryGenerationJob(jobData.id, token)
      setJobData((prev) => prev ? {
        ...prev,
        status: 'PROCESSING',
        errorMessage: null,
        song: {
          ...prev.song,
          audioUrl: updatedSong?.audioUrl || prev.song?.audioUrl,
          audioFileName: updatedSong?.audioFileName || file.name,
          durationSecs: updatedSong?.durationSecs ?? prev.song?.durationSecs,
        },
      } : prev)
      setPollTrigger((t) => t + 1)
    } catch (err) {
      console.error('Upload audio and resume failed:', err)
      setUploadAudioError(err?.message || 'Failed to upload audio and resume generation.')
    } finally {
      setUploadingAudio(false)
    }
  }

  return (
    <CreatorPageShell
      actions={
        <button
          className="studio-button studio-button--secondary"
          onClick={() => navigate('/creator/generation')}
          type="button"
        >
          Back to Jobs
        </button>
      }
      breadcrumbs={['Generation Tasks', 'Progress']}
      className="gp-page"
      description="Monitor the real-time compilation of your AI video."
      title="Generation Progress"
    >
      <div className="gp-project-header">
        <h2 className="gp-project-title">{jobData?.song?.title || 'Unknown Project'}</h2>
        <p className="gp-project-artist">{jobData?.song?.artist || 'Unknown Artist'}</p>
      </div>

      {/* 1. Status Card */}
      <section className="gp-status-card">
        <header className="gp-status-card__header">
          <div className="gp-status-card__title">
            <Clapperboard aria-hidden="true" className="gp-icon-violet" size={22} />
            <h2>Compilation Status</h2>
          </div>
          <GenerationStatusBadge errorMessage={jobData?.errorMessage} status={status} />
        </header>

        <div className="gp-status-card__body">
          {status === 'FAILED' && (
            <div className="gp-failed-box">
              {jobData?.errorMessage && (
                <p className="gp-failed-box__msg">{jobData.errorMessage}</p>
              )}
              <div className="gp-failed-box__actions">
                <button
                  className="studio-button studio-button--primary gp-retry-btn"
                  disabled={retrying || uploadingAudio}
                  onClick={async () => {
                    setUploadAudioError('')
                    setRetrying(true)
                    try {
                      await retryGenerationJob(jobData.id, token)
                      setJobData(prev => prev ? { ...prev, status: 'PROCESSING', errorMessage: null } : prev)
                      setPollTrigger(t => t + 1)
                    } catch (err) {
                      console.error('Retry failed:', err)
                      alert('Failed to retry generation. Please try again.')
                    } finally {
                      setRetrying(false)
                    }
                  }}
                  type="button"
                >
                  <RefreshCw aria-hidden="true" className={retrying ? 'gp-spin' : undefined} size={16} />
                  {retrying ? 'Retrying...' : 'Retry / Resume Generation'}
                </button>
                {!hasAudio && (
                  <>
                    <input
                      accept="audio/*,.mp3,.m4a,.wav,.webm,video/mp4,video/webm"
                      aria-label="Upload audio file to resume generation"
                      className="sr-only"
                      onChange={handleUploadAudioAndResume}
                      ref={audioUploadInputRef}
                      type="file"
                    />
                    <button
                      className="studio-button studio-button--secondary gp-upload-resume-btn"
                      disabled={retrying || uploadingAudio}
                      onClick={() => audioUploadInputRef.current?.click()}
                      type="button"
                    >
                      {uploadingAudio ? (
                        <>
                          <Loader2 aria-hidden="true" className="gp-spin" size={16} />
                          Uploading Audio &amp; Resuming...
                        </>
                      ) : (
                        <>
                          <Upload aria-hidden="true" size={16} />
                          Upload Audio &amp; Resume
                        </>
                      )}
                    </button>
                  </>
                )}
              </div>
              {uploadAudioError && (
                <p className="gp-failed-box__upload-error" role="alert">{uploadAudioError}</p>
              )}
            </div>
          )}

          {isAwaitingReview && (
            <div className="gp-review-banner">
              <Pencil aria-hidden="true" className="gp-review-banner__icon" size={20} />
              <div>
                <p className="gp-review-banner__title">Scene plan is ready for your review</p>
                <p className="gp-review-banner__copy">
                  Expand Phase 2 below to review, edit, and confirm your scenes before image generation begins.
                </p>
              </div>
            </div>
          )}

          {status === 'COMPLETED' ? (
            <div className="gp-completed-box">
              <p className="gp-completed-box__title">
                <Sparkles aria-hidden="true" size={18} />
                Your cinematic video has been assembled successfully!
              </p>
              <div className="gp-completed-box__actions">
                <Link
                  className="studio-button studio-button--primary gp-completed-cta"
                  to={`/creator/editor/${jobData.id}`}
                >
                  Proceed to Video Editor
                </Link>
                <Link
                  className="studio-button studio-button--secondary gp-completed-cta"
                  to={`/creator/curation/${jobData.songId}`}
                >
                  Curate Song Details &amp; Trivia
                </Link>
              </div>
            </div>
          ) : status !== 'FAILED' && !isAwaitingReview ? (
            <div className="gp-processing-box">
              <p className="gp-processing-copy">Video is currently processing...</p>
              {confirmingStop ? (
                <div className="gp-stop-confirm-row">
                  <span className="gp-stop-confirm-row__label">Stop this generation?</span>
                  <button
                    className="studio-button studio-button--primary gp-retry-btn"
                    disabled={stopping}
                    onClick={handleStopGeneration}
                    type="button"
                  >
                    {stopping ? (
                      <>
                        <Loader2 aria-hidden="true" className="gp-spin" size={16} />
                        Stopping...
                      </>
                    ) : (
                      <>
                        <Square aria-hidden="true" size={15} />
                        Yes, Stop
                      </>
                    )}
                  </button>
                  <button
                    className="studio-button studio-button--secondary gp-stop-btn"
                    disabled={stopping}
                    onClick={() => {
                      setConfirmingStop(false)
                      setStopError('')
                    }}
                    type="button"
                  >
                    Keep Running
                  </button>
                </div>
              ) : (
                <button
                  className="studio-button studio-button--secondary gp-stop-btn"
                  onClick={() => {
                    setStopError('')
                    setConfirmingStop(true)
                  }}
                  type="button"
                >
                  <Square aria-hidden="true" size={15} />
                  Stop Generation
                </button>
              )}
              {stopError && (
                <p className="gp-failed-box__upload-error" role="alert">{stopError}</p>
              )}
            </div>
          ) : null}
        </div>
      </section>

      {/* ─── Phases Group Container ─── */}
      <div className="gp-phases-stack">
        {/* Phase 1 Accordion */}
        <section className="studio-card studio-form-card gp-phase-card">
          <header className="studio-card__header studio-card__header--spread gp-phase-card__header">
            <button
              aria-expanded={isPhase1Expanded}
              className="gp-phase-header"
              onClick={() => setIsPhase1Expanded(!isPhase1Expanded)}
              type="button"
            >
              <span className="gp-phase-header__title">
                <Headphones aria-hidden="true" className="gp-icon-violet" size={20} />
                <span>Phase 1: Audio &amp; Lyric Extraction</span>
                {getPhaseStatus(1)}
              </span>
              <span className="gp-phase-header__toggle">
                <span>{isPhase1Expanded ? 'Collapse' : 'Expand'}</span>
                {isPhase1Expanded ? <ChevronDown aria-hidden="true" size={20} /> : <ChevronRight aria-hidden="true" size={20} />}
              </span>
            </button>
          </header>

          {isPhase1Expanded && (
            <div className="gp-phase-body">
              {phase1Complete ? (
                <div className="gp-phase-outcome">
                  <CheckCircle aria-hidden="true" className="gp-outcome-icon is-success" size={32} />
                  <div>
                    <h3 className="gp-outcome-title">Audio &amp; Lyric Extraction Complete</h3>
                    <p className="gp-outcome-copy is-success">
                      {hasTranscription
                        ? 'Audio stream uploaded and timed lyric transcription segments successfully created.'
                        : 'Audio uploaded and analyzed (instrumental track — no vocal captions).'}
                    </p>
                  </div>
                </div>
              ) : status === 'FAILED' ? (
                <div className="gp-phase-outcome">
                  <AlertCircle aria-hidden="true" className="gp-outcome-icon is-error" size={32} />
                  <div>
                    <h3 className="gp-outcome-title">Audio &amp; Lyric Extraction Failed</h3>
                    <p className="gp-outcome-copy is-error">{jobData?.errorMessage || 'Audio extraction or lyric transcription failed before scene planning could start.'}</p>
                  </div>
                </div>
              ) : (
                <div className="gp-phase-waiting">
                  <Loader2 aria-hidden="true" className="gp-spin gp-spinner" size={32} />
                  <p>Extracting audio and transcribing lyrics...</p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Phase 2 Accordion */}
        <section className={`studio-card studio-form-card gp-phase-card ${isAwaitingReview ? 'is-awaiting-review' : ''}`}>
          <header className="studio-card__header studio-card__header--spread gp-phase-card__header">
            <button
              aria-expanded={isPhase2Expanded}
              className="gp-phase-header"
              onClick={() => setIsPhase2Expanded(!isPhase2Expanded)}
              type="button"
            >
              <span className="gp-phase-header__title">
                <FileText aria-hidden="true" className="gp-icon-violet" size={20} />
                <span>Phase 2: AI Scene Planning</span>
                {getPhaseStatus(2)}
              </span>
              <span className="gp-phase-header__toggle">
                <span>{isPhase2Expanded ? 'Collapse' : 'Expand'}</span>
                {isPhase2Expanded ? <ChevronDown aria-hidden="true" size={20} /> : <ChevronRight aria-hidden="true" size={20} />}
              </span>
            </button>
          </header>

          {isPhase2Expanded && (
            <div className="gp-phase-body">
              {/* ─── Scene Block Editor (AWAITING_REVIEW mode) ─── */}
              {isAwaitingReview && sceneSegments.length > 0 ? (
                <SceneBlockEditor
                  jobId={jobData?.id}
                  onConfirmed={handleScenesConfirmed}
                  onConfirming={() => { /* spinner state is managed internally */ }}
                  scenes={sceneSegments}
                  segments={jobData?.song?.transcriptionSegments}
                  songDurationSecs={song?.durationSecs}
                  songId={jobData?.songId || jobData?.song?.id}
                  token={token}
                />
              ) : sceneSegments && sceneSegments.length > 0 ? (
                <div className="gp-readonly-scenes">
                  {sceneSegments.map((segment, idx) => (
                    <div className="gp-scene-card" key={segment.id}>
                      <div className="gp-scene-card__header">
                        <strong className="gp-scene-card__label">Scene {idx + 1}</strong>
                        <span className="gp-time-pill">
                          {Number(segment?.startTime || 0).toFixed(2)}s - {Number(segment?.endTime || 0).toFixed(2)}s
                        </span>
                      </div>

                      {segment.lyrics && (
                        <p className="gp-scene-lyrics">&ldquo;{segment.lyrics}&rdquo;</p>
                      )}

                      <div className="gp-prompt-box">
                        <span className="gp-prompt-box__label gp-prompt-box__label--spaced">Visual Prompt</span>
                        <p className="gp-prompt-readonly">{segment.visualPrompt}</p>
                      </div>
                    </div>
                  ))}
                </div>
              ) : status === 'FAILED' ? (
                <div className="gp-phase-outcome">
                  <AlertCircle aria-hidden="true" className={phase1Complete ? 'gp-outcome-icon is-error' : 'gp-outcome-icon is-warning'} size={32} />
                  <div>
                    <h3 className="gp-outcome-title">{phase1Complete ? 'Scene Planning Failed' : 'Scene Planning Skipped'}</h3>
                    <p className={phase1Complete ? 'gp-outcome-copy is-error' : 'gp-outcome-copy is-warning'}>
                      {phase1Complete
                        ? (jobData?.errorMessage || 'AI scene planning failed. Retry generation to try again.')
                        : 'Pipeline failed during Phase 1 before scene planning could begin.'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="gp-phase-waiting">
                  <Loader2 aria-hidden="true" className="gp-spin gp-spinner" size={32} />
                  <p>Waiting for AI Scene Generation...</p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Phase 3 Accordion */}
        <section className="studio-card studio-form-card gp-phase-card">
          <header className="studio-card__header studio-card__header--spread gp-phase-card__header">
            <button
              aria-expanded={isPhase3Expanded}
              className="gp-phase-header"
              onClick={() => setIsPhase3Expanded(!isPhase3Expanded)}
              type="button"
            >
              <span className="gp-phase-header__title">
                <ImageIcon aria-hidden="true" className="gp-icon-violet" size={20} />
                <span>Phase 3: Image Generation</span>
                {getPhaseStatus(3)}
              </span>
              <span className="gp-phase-header__toggle">
                <span>{isPhase3Expanded ? 'Collapse' : 'Expand'}</span>
                {isPhase3Expanded ? <ChevronDown aria-hidden="true" size={20} /> : <ChevronRight aria-hidden="true" size={20} />}
              </span>
            </button>
          </header>

          {isPhase3Expanded && (
            <div className="gp-phase-body">
              {sceneSegments && sceneSegments.length > 0 ? (
                <div className="gp-frames-grid">
                  {sceneSegments.map((segment, idx) => {
                    const frames = segment.generatedFrames || []
                    return (
                      <div className="gp-frame-card" key={`p3-${segment.id}`}>
                        <div className="gp-frame-card__head">
                          <span className="gp-scene-card__label">SCENE {idx + 1}</span>
                          <span className="gp-frame-count-pill">{frames.length} Frame(s)</span>
                        </div>

                        {frames.length > 0 ? (
                          <div className="gp-frame-card__thumbs">
                            {frames.map(frame => (
                              <div className="gp-frame-thumb" key={frame.id}>
                                <img alt={`Scene ${idx + 1} Frame`} src={frame.imageUrl} />
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="gp-frame-placeholder">
                            {status === 'COMPLETED' || status === 'FAILED' ? (
                              <span>No frames</span>
                            ) : (
                              <>
                                <Loader2 aria-hidden="true" className="gp-spin gp-icon-violet" size={18} />
                                <span>Generating...</span>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : status === 'FAILED' ? (
                <div className="gp-phase-outcome">
                  <AlertCircle aria-hidden="true" className="gp-outcome-icon is-warning" size={32} />
                  <div>
                    <h3 className="gp-outcome-title">Image Generation Skipped</h3>
                    <p className="gp-outcome-copy is-warning">Pipeline failed before scenes were created for image generation.</p>
                  </div>
                </div>
              ) : (
                <div className="gp-phase-waiting">
                  <Loader2 aria-hidden="true" className="gp-spin gp-spinner" size={32} />
                  <p>Waiting for scenes before generating frames...</p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Phase 4 Accordion */}
        <section className="studio-card studio-form-card gp-phase-card">
          <header className="studio-card__header studio-card__header--spread gp-phase-card__header">
            <button
              aria-expanded={isPhase4Expanded}
              className="gp-phase-header"
              onClick={() => setIsPhase4Expanded(!isPhase4Expanded)}
              type="button"
            >
              <span className="gp-phase-header__title">
                <Film aria-hidden="true" className="gp-icon-violet" size={20} />
                <span>Phase 4: Video Assembly</span>
                {getPhaseStatus(4)}
              </span>
              <span className="gp-phase-header__toggle">
                <span>{isPhase4Expanded ? 'Collapse' : 'Expand'}</span>
                {isPhase4Expanded ? <ChevronDown aria-hidden="true" size={20} /> : <ChevronRight aria-hidden="true" size={20} />}
              </span>
            </button>
          </header>

          {isPhase4Expanded && (
            <div className="gp-phase-body">
              {status === 'COMPLETED' ? (
                <div className="gp-phase-outcome">
                  <CheckCircle aria-hidden="true" className="gp-outcome-icon is-success" size={32} />
                  <div>
                    <h3 className="gp-outcome-title">FFmpeg Assembly Complete</h3>
                    <p className="gp-outcome-copy is-success">Video has been successfully stitched and is ready.</p>
                  </div>
                </div>
              ) : status === 'FAILED' ? (
                framesDone ? (
                  <div className="gp-phase-outcome">
                    <AlertCircle aria-hidden="true" className="gp-outcome-icon is-error" size={32} />
                    <div>
                      <h3 className="gp-outcome-title">Assembly Failed</h3>
                      <p className="gp-outcome-copy is-error">There was an error stitching the video.</p>
                    </div>
                  </div>
                ) : (
                  <div className="gp-phase-outcome">
                    <AlertCircle aria-hidden="true" className="gp-outcome-icon is-warning" size={32} />
                    <div>
                      <h3 className="gp-outcome-title">Assembly Skipped</h3>
                      <p className="gp-outcome-copy is-warning">Pipeline failed before video assembly could begin.</p>
                    </div>
                  </div>
                )
              ) : (sceneSegments.length > 0 && sceneSegments.every(seg => (seg.generatedFrames && seg.generatedFrames.length > 0) || Boolean(seg.imageUrl))) ? (
                <div className="gp-phase-waiting">
                  <Loader2 aria-hidden="true" className="gp-spin gp-spinner" size={32} />
                  <p>Stitching MP4 with FFmpeg...</p>
                </div>
              ) : (
                <div className="gp-phase-waiting">
                  <Loader2 aria-hidden="true" className="gp-spin gp-spinner-muted" size={32} />
                  <p>Waiting for image generation to complete...</p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Phase 5 Accordion */}
        <section className="studio-card studio-form-card gp-phase-card">
          <header className="studio-card__header studio-card__header--spread gp-phase-card__header">
            <button
              aria-expanded={isPhase5Expanded}
              className="gp-phase-header"
              onClick={() => setIsPhase5Expanded(!isPhase5Expanded)}
              type="button"
            >
              <span className="gp-phase-header__title">
                <Sparkles aria-hidden="true" className="gp-icon-violet" size={20} />
                <span>Phase 5: Cultural Curation &amp; Trivia</span>
                {getPhaseStatus(5)}
              </span>
              <span className="gp-phase-header__toggle">
                <span>{isPhase5Expanded ? 'Collapse' : 'Expand'}</span>
                {isPhase5Expanded ? <ChevronDown aria-hidden="true" size={20} /> : <ChevronRight aria-hidden="true" size={20} />}
              </span>
            </button>
          </header>

          {isPhase5Expanded && (
            <div className="gp-phase-body">
              {status === 'COMPLETED' ? (
                <div className="gp-phase-outcome">
                  <CheckCircle aria-hidden="true" className="gp-outcome-icon is-success" size={32} />
                  <div>
                    <h3 className="gp-outcome-title">Curation Complete</h3>
                    <p className="gp-outcome-copy is-success">Cultural summary, trivia questions, and instrument matches have been generated.</p>
                  </div>
                </div>
              ) : status === 'FAILED' ? (
                <div className="gp-phase-outcome">
                  <AlertCircle aria-hidden="true" className="gp-outcome-icon is-warning" size={32} />
                  <div>
                    <h3 className="gp-outcome-title">Curation Skipped</h3>
                    <p className="gp-outcome-copy is-warning">Pipeline failed before curation could complete. Retry the generation to generate curation details.</p>
                  </div>
                </div>
              ) : (
                <div className="gp-phase-waiting">
                  <Loader2 aria-hidden="true" className="gp-spin gp-spinner" size={32} />
                  <p>Generating cultural summary, trivia, &amp; instrument matches...</p>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </CreatorPageShell>
  )
}
