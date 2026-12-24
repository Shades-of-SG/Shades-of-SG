const express = require('express')
const router = express.Router()
const { requireCreator } = require('../middleware/auth')
const {
  listDemoScenarios,
  captureScenario,
  resetScenario,
  resetAllDemoScenarios,
  deleteScenario,
  createPreset,
  deletePreset,
} = require('../controllers/demoScenarioController')

router.get('/', requireCreator, listDemoScenarios)
router.post('/capture', requireCreator, captureScenario)
router.post('/reset-all', requireCreator, resetAllDemoScenarios)
router.post('/:id/reset', requireCreator, resetScenario)
router.delete('/:id', requireCreator, deleteScenario)
router.post('/:id/presets', requireCreator, createPreset)
router.delete('/:id/presets/:presetId', requireCreator, deletePreset)

module.exports = router
