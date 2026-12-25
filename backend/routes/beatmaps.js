const express = require('express')
const { deleteDraftBeatmap, generateAllBeatmaps, generateKineticLyricsHandler, generateStoredBeatmap, getBeatmap, listBeatmaps, previewBeatmap, publishBeatmap, unpublishBeatmap, updateDraftSettings } = require('../controllers/beatmapController')
const { optionalAuth, requireCreator } = require('../middleware/auth')
const { validateUuidParam } = require('../middleware/validateUuid')

const router = express.Router({ mergeParams: true })
router.use(validateUuidParam('songId', 'Song ID must be a valid UUID.'))
router.get('/', optionalAuth, listBeatmaps)
router.get('/:difficulty/preview', requireCreator, previewBeatmap)
router.get('/:difficulty', optionalAuth, getBeatmap)
router.post('/generate', requireCreator, generateStoredBeatmap)
router.post('/generate-all', requireCreator, generateAllBeatmaps)
router.post('/kinetic-lyrics/generate', requireCreator, generateKineticLyricsHandler)
router.put('/:difficulty/settings', requireCreator, updateDraftSettings)
router.put('/:difficulty/publish', requireCreator, publishBeatmap)
router.put('/:difficulty/unpublish', requireCreator, unpublishBeatmap)
router.delete('/:difficulty/draft', requireCreator, deleteDraftBeatmap)

module.exports = router
