const express = require('express');
const multer = require('multer');
const songController = require('../controllers/songController');
const songSectionsController = require('../controllers/songSectionsController');
const { optionalAuth, requireAuth, requireCreator } = require('../middleware/auth');
const { validateUuidParam } = require('../middleware/validateUuid');

const router = express.Router();
router.param('id', validateUuidParam('id', 'Song ID must be a valid UUID.'));
const SUPPORTED_MEDIA_MIME_TYPES = new Set([
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/m4a',
    'audio/x-m4a',
    'audio/wav',
    'audio/x-wav',
    'audio/webm',
    'video/mp4',
    'video/webm',
]);
const upload = multer({
    storage: multer.memoryStorage(),
    fileFilter(req, file, callback) {
        if (SUPPORTED_MEDIA_MIME_TYPES.has(file.mimetype)) return callback(null, true);
        const error = new Error('Invalid file type. Use MP3, WAV, M4A, WebM, or MP4.');
        error.statusCode = 400;
        return callback(error, false);
    },
    limits: { fileSize: 50 * 1024 * 1024 },
});
const coverUpload = multer({
    storage: multer.memoryStorage(),
    fileFilter(req, file, callback) {
        if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) return callback(null, true);
        const error = new Error('Invalid cover image type. Use JPG, PNG, or WebP.');
        error.statusCode = 400;
        return callback(error, false);
    },
    limits: { fileSize: 10 * 1024 * 1024 },
});
const videoUpload = multer({
    storage: multer.memoryStorage(),
    fileFilter(req, file, callback) {
        if (['video/mp4', 'video/webm'].includes(file.mimetype)) return callback(null, true);
        const error = new Error('Please upload an MP4 or WebM video.');
        error.statusCode = 400;
        return callback(error, false);
    },
    limits: { fileSize: 100 * 1024 * 1024 },
});

router.get('/creator', requireCreator, songController.listCreatorSongs);
router.get('/creator/dashboard/summary', requireCreator, songController.getCreatorDashboardSummary);
router.get('/creator/:id', requireCreator, songController.getCreatorSong);
router.post('/:id/extract-audio', requireCreator, songController.extractAudio);
router.post('/:id/sections/recommend', requireCreator, songSectionsController.recommendSections);
router.put('/:id/sections', requireCreator, songSectionsController.saveSections);
router.post('/', requireCreator, upload.single('audioFile'), songController.createSong);
router.put('/:id/metadata', requireCreator, songController.updateSong);
router.put('/:id', requireCreator, songController.updateSong);
router.post('/:id/audio', requireCreator, upload.single('audioFile'), songController.uploadSongAudio);
router.post('/:id/video', requireCreator, videoUpload.single('videoFile'), songController.uploadSongVideo);
router.post('/:id/cover', requireCreator, coverUpload.single('coverImage'), songController.uploadCoverImage);
router.get('/:id/readiness', requireCreator, songController.getPublishReadiness);
router.get('/:id/curation', requireCreator, songController.getCurationDetails);
router.put('/:id/curation', requireCreator, songController.updateCurationDetails);
router.post('/:id/curation/generate-article', requireCreator, songController.generateArticle);
router.post('/:id/curation/generate-trivia', requireCreator, songController.generateTrivia);
router.put('/:id/publish', requireCreator, songController.publishSong);
router.put('/:id/unpublish', requireCreator, songController.unpublishSong);
router.put('/:id/archive', requireCreator, songController.archiveSong);
router.put('/:id/unarchive', requireCreator, songController.unarchiveSong);
router.put('/:id/segment/:segmentId', requireCreator, songController.updateSegmentLyrics);
router.put('/:id/bookmark', requireAuth, songController.toggleBookmark);
router.post('/:id/report', requireAuth, songController.reportSong);
router.delete('/:id', requireCreator, songController.deleteSong);
router.get('/demo-song', (req, res) => res.json({
    song: {
        id: 'demo-song',
        theme: 'Heritage',
        title: 'Demo Rhythm Track',
        thumbnail_url: '',
        video_url: '/videos/placeholder-generation.mp4',
    },
}));
router.get('/', optionalAuth, songController.listPublicSongs);
router.get('/:id', songController.getPublicSong);

module.exports = router;
