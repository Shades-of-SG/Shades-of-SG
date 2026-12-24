const { DemoScenario, Song, SceneSegment, GeneratedFrame } = require('../models')
const {
  serializeScenarioSummary,
  captureSongAsScenario,
  resetScenarioRun,
  resetAllScenarios,
  addAssistantPreset,
  removeAssistantPreset,
} = require('../services/demoScenarioService')

async function listDemoScenarios(req, res, next) {
  try {
    const creatorId = req.authUserRecord.id
    const [scenarios, songs] = await Promise.all([
      DemoScenario.findAll({
        where: { creatorId },
        order: [['createdAt', 'DESC']],
      }),
      Song.findAll({
        where: { creatorId },
        order: [['updatedAt', 'DESC']],
        include: [{
          model: SceneSegment,
          as: 'sceneSegments',
          attributes: ['id'],
          include: [{
            model: GeneratedFrame,
            as: 'generatedFrames',
            attributes: ['id'],
          }],
        }],
      }),
    ])

    const activeSongIds = new Set(scenarios.map((s) => s.activeSongId).filter(Boolean))
    const eligibleSongs = songs
      .filter((song) => {
        if (!song.audioUrl || activeSongIds.has(song.id)) return false
        const segs = Array.isArray(song.sceneSegments) ? song.sceneSegments : []
        return segs.some((seg) => Array.isArray(seg.generatedFrames) && seg.generatedFrames.length > 0)
      })
      .map((song) => ({
        id: song.id,
        title: song.title,
        artist: song.artist || 'Unknown Artist',
        sourceYoutubeUrl: song.sourceYoutubeUrl || '',
        status: song.status,
        sceneCount: song.sceneSegments.length,
      }))

    return res.json({
      success: true,
      scenarios: scenarios.map(serializeScenarioSummary),
      eligibleSongs,
    })
  } catch (error) {
    return next(error)
  }
}

async function captureScenario(req, res, next) {
  try {
    const { songId, label, triggerUrl } = req.body || {}
    const scenario = await captureSongAsScenario({
      creatorId: req.authUserRecord.id,
      songId,
      label,
      triggerUrl,
    })
    return res.status(201).json({ success: true, scenario })
  } catch (error) {
    return next(error)
  }
}

async function resetScenario(req, res, next) {
  try {
    const scenario = await DemoScenario.findOne({
      where: { id: req.params.id, creatorId: req.authUserRecord.id },
    })
    if (!scenario) {
      return res.status(404).json({ success: false, message: 'Template not found.' })
    }
    await resetScenarioRun(scenario)
    await scenario.reload()
    return res.json({ success: true, scenario: serializeScenarioSummary(scenario) })
  } catch (error) {
    return next(error)
  }
}

async function resetAllDemoScenarios(req, res, next) {
  try {
    const { resetCount } = await resetAllScenarios(req.authUserRecord.id)
    return res.json({ success: true, resetCount })
  } catch (error) {
    return next(error)
  }
}

async function deleteScenario(req, res, next) {
  try {
    const scenario = await DemoScenario.findOne({
      where: { id: req.params.id, creatorId: req.authUserRecord.id },
    })
    if (!scenario) {
      return res.status(404).json({ success: false, message: 'Template not found.' })
    }
    await resetScenarioRun(scenario)
    await scenario.destroy()
    return res.json({ success: true })
  } catch (error) {
    return next(error)
  }
}

async function createPreset(req, res, next) {
  try {
    const scenario = await DemoScenario.findOne({
      where: { id: req.params.id, creatorId: req.authUserRecord.id },
    })
    if (!scenario) {
      return res.status(404).json({ success: false, message: 'Template not found.' })
    }
    const updated = await addAssistantPreset(scenario, req.body || {})
    return res.status(201).json({ success: true, scenario: updated })
  } catch (error) {
    return next(error)
  }
}

async function deletePreset(req, res, next) {
  try {
    const scenario = await DemoScenario.findOne({
      where: { id: req.params.id, creatorId: req.authUserRecord.id },
    })
    if (!scenario) {
      return res.status(404).json({ success: false, message: 'Template not found.' })
    }
    const updated = await removeAssistantPreset(scenario, req.params.presetId)
    return res.json({ success: true, scenario: updated })
  } catch (error) {
    return next(error)
  }
}

module.exports = {
  listDemoScenarios,
  captureScenario,
  resetScenario,
  resetAllDemoScenarios,
  deleteScenario,
  createPreset,
  deletePreset,
}
