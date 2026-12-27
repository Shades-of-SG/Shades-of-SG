const express = require('express');
const fs = require('fs/promises');
const path = require('path');
const { Song } = require('../models');
const { requireCreator } = require('../middleware/auth');
const { isUuid } = require('../middleware/validateUuid');
const {
    extractAudioFromYouTube,
    getAudioExtractionConfigStatus,
} = require('../services/audioExtractionService');
const {
    getTranscriptionConfigStatus,
    transcribeMedia,
    transcribeMediaBuffer,
} = require('../services/transcriptionService');
const { getOpenAiTextConfigStatus } = require('../services/openaiTextClient');
const { formatSongSectionsLyrics, recommendSongSections } = require('../services/songSectionService');
const { hasSongLanguages, resolveDetectedLanguages } = require('../utils/songLanguages');

const router = express.Router();

router.get('/status', (req, res) => {
    res.json({
        ...getTranscriptionConfigStatus(),
        sectionAnalysis: getOpenAiTextConfigStatus(),
        youtubeExtraction: getAudioExtractionConfigStatus(),
    });
});

function resolveTranscriptionLanguages(result) {
    const providedLanguages = Array.isArray(result?.detectedLanguages)
        ? [...new Set(result.detectedLanguages.map((item) => String(item || '').trim()).filter(Boolean))]
        : [];
    const providedOtherLanguages = Array.isArray(result?.detectedOtherLanguages)
        ? [...new Set(result.detectedOtherLanguages.map((item) => String(item || '').trim()).filter(Boolean))]
        : [];
    if (providedLanguages.length > 0 || providedOtherLanguages.length > 0) {
        return {
            languages: providedLanguages,
            otherLanguages: providedOtherLanguages,
            rawLanguage: result?.detectedLanguage || providedLanguages[0] || providedOtherLanguages[0] || null,
        };
    }
    return resolveDetectedLanguages({
        whisperLanguage: result?.detectedLanguage,
        lyrics: result?.lyrics || result?.rawLyrics || '',
    });
}

function buildMissingLanguageUpdates(song, detected) {
    if (!song || hasSongLanguages(song)) return null;
    if (!detected?.languages?.length && !detected?.otherLanguages?.length) return null;
    return {
        languages: detected.languages,
        otherLanguages: detected.otherLanguages,
        ...(!song.language && detected.rawLanguage ? { language: detected.rawLanguage } : {}),
    };
}

async function addSectionRecommendations(result, song = null, languageUpdates = null) {
    if (song?.sectionRecommendationsConfirmedAt && Array.isArray(song.sectionRecommendations)) {
        const lyrics = formatSongSectionsLyrics(song.sectionRecommendations);
        await song.update({
            rawLyrics: lyrics,
            transcriptionSegments: result.segments,
            ...(languageUpdates || {}),
        });
        return {
            ...result,
            lyrics,
            sectionRecommendations: song.sectionRecommendations,
            sectionRecommendationsConfirmedAt: song.sectionRecommendationsConfirmedAt,
        };
    }

    const sectionRecommendations = await recommendSongSections({
        durationSecs: song?.durationSecs,
        segments: result.segments || [],
    });
    const lyrics = formatSongSectionsLyrics(sectionRecommendations);
    if (song) {
        await song.update({
            rawLyrics: lyrics,
            sectionRecommendations,
            sectionRecommendationsConfirmedAt: null,
            transcriptionSegments: result.segments,
            ...(languageUpdates || {}),
        });
    }
    return { ...result, lyrics, sectionRecommendations, sectionRecommendationsConfirmedAt: null };
}

router.post('/lyrics', requireCreator, async (req, res, next) => {
    try {
        const { fileName, includeSectionRecommendations, mediaBase64, mimeType, referenceLyrics, songId, youtubeUrl } = req.body;
        let ownedSong = null;
        if (songId) {
            if (!isUuid(songId)) return res.status(400).json({ message: 'Song ID must be a valid UUID.' });
            ownedSong = await Song.findOne({ where: { creatorId: req.authUserRecord.id, id: songId } });
            if (!ownedSong) return res.status(404).json({ message: 'Song not found.' });
        }
        const finalize = async (result) => {
            const detected = resolveTranscriptionLanguages(result);
            const enriched = {
                ...result,
                detectedLanguage: detected.rawLanguage,
                detectedLanguages: detected.languages,
                detectedOtherLanguages: detected.otherLanguages,
            };
            const languageUpdates = buildMissingLanguageUpdates(ownedSong, detected);
            if (includeSectionRecommendations === true) {
                return addSectionRecommendations(enriched, ownedSong, languageUpdates);
            }
            if (ownedSong && languageUpdates) {
                await ownedSong.update(languageUpdates);
            }
            return enriched;
        };

        if (youtubeUrl && !mediaBase64) {
            const extractedAudio = await extractAudioFromYouTube(youtubeUrl);

            try {
                const mediaBuffer = await fs.readFile(extractedAudio.filePath);
                const result = await transcribeMediaBuffer({
                    fileName: extractedAudio.fileName,
                    maxDurationSecs: ownedSong?.durationSecs || null,
                    mediaBuffer,
                    mimeType: extractedAudio.mimeType,
                    ...(referenceLyrics ? { referenceLyrics } : {}),
                });

                return res.json({
                    ...await finalize(result),
                    source: 'youtube',
                });
            } finally {
                await extractedAudio.cleanup();
            }
        }

        if (songId && !mediaBase64) {
            const mediaUrl = ownedSong.videoUrl || ownedSong.audioUrl;
            if (!mediaUrl) return res.status(400).json({ message: 'Upload song media before extracting lyrics.' });

            const url = new URL(mediaUrl);
            if (url.protocol !== 'https:' || url.hostname !== 'res.cloudinary.com') {
                return res.status(400).json({ message: 'Saved media must be hosted on Cloudinary before transcription.' });
            }

            const mediaResponse = await fetch(mediaUrl);
            if (!mediaResponse.ok) {
                const error = new Error('Unable to download the saved media for transcription.');
                error.status = 502;
                throw error;
            }
            const mediaBuffer = Buffer.from(await mediaResponse.arrayBuffer());
            const result = await transcribeMediaBuffer({
                fileName: path.basename(url.pathname) || 'uploaded-media.mp4',
                maxDurationSecs: ownedSong?.durationSecs || null,
                mediaBuffer,
                mimeType: mediaResponse.headers.get('content-type')?.split(';')[0] || 'video/mp4',
                ...(referenceLyrics ? { referenceLyrics } : {}),
            });
            return res.json({ ...await finalize(result), source: 'saved-media' });
        }

        const result = await transcribeMedia({
            fileName,
            mediaBase64,
            mimeType,
            ...(referenceLyrics ? { referenceLyrics } : {}),
        });
        return res.json(await finalize(result));
    } catch (error) {
        return next(error);
    }
});

module.exports = router;
