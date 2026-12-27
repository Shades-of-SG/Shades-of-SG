const fs = require('fs');
const { Op, QueryTypes } = require('sequelize');
const { Song, GenerationJob, SceneSegment, GeneratedFrame, Instrument, TriviaQuestion, User, UserProfile, SongBookmark, SongReport, SongInstrument, RhythmBeatmap, sequelize } = require('../models');
const aiStorageService = require('../services/aiStorageService');
const aiCurationPlanner = require('../services/aiCurationPlanner');
const audioExtractionService = require('../services/audioExtractionService');
const cloudinaryService = require('../services/cloudinaryService');
const { writeAudit } = require('../services/auditService');
const { getSongPublishMissing } = require('../services/songPublishingService');
const { formatSongSectionsLyrics } = require('../services/songSectionService');
const { syncSongTranscriptionSegments } = require('../services/transcriptionService');
const { assembleVideo } = require('../services/videoAssembler');
const {
    findScenarioByTriggerUrl,
    resetScenarioRun,
    filterDeletableAssetsForSong,
    clearDemoScenarioLinksForSong,
} = require('../services/demoScenarioService');
const { isPlaceholderLyric, normalizeBlocks, propagateChorusBlocks } = require('../utils/sceneBlocks');
const { paginated, parsePagination } = require('../utils/pagination');
const { normalizeVideoAspectRatio } = require('../config/visualStyles');

const SONG_STATUSES = new Set(['DRAFT', 'GENERATING', 'READY', 'PUBLISHED', 'ARCHIVED']);
const ACTIVE_GENERATION_STATUSES = ['QUEUED', 'PROCESSING'];
const EDITABLE_FIELDS = [
    'title', 'artist', 'description', 'theme', 'languages', 'otherLanguages', 'moodTags',
    'rawLyrics', 'coverImageUrl', 'coverImagePublicId', 'audioUrl', 'audioPublicId',
    'sourceYoutubeUrl', 'videoUrl', 'videoPublicId', 'videoAspectRatio', 'durationSecs', 'transcriptionSegments',
];

function normalizeArray(value) {
    if (value === undefined) return undefined;
    if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch { return null; }
    }
    if (!Array.isArray(value)) return null;
    return [...new Set(value.map((item) => String(item).trim()).filter(Boolean))];
}

function buildSongValues(body, { partial = false } = {}) {
    const values = {};
    for (const field of EDITABLE_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(body, field)) values[field] = body[field];
    }
    // Transitional request aliases used by the existing backend clients.
    if (body.lyrics !== undefined && body.rawLyrics === undefined) values.rawLyrics = body.lyrics;
    if (body.youtubeUrl !== undefined && body.sourceYoutubeUrl === undefined) values.sourceYoutubeUrl = body.youtubeUrl;
    if (body.language !== undefined && body.languages === undefined) values.languages = [body.language];

    for (const field of ['languages', 'otherLanguages', 'moodTags']) {
        if (values[field] !== undefined) values[field] = normalizeArray(values[field]);
        if (values[field] === null) return { error: `${field} must be an array.` };
    }
    if (!partial && !String(values.title || '').trim()) return { error: 'Song title is required.' };
    if (values.title !== undefined) {
        values.title = String(values.title).trim();
        if (!values.title) return { error: 'Song title is required.' };
        if (values.title.length > 255) return { error: 'Song title must be 255 characters or fewer.' };
    }
    if (values.durationSecs !== undefined && values.durationSecs !== null) {
        const duration = Number(values.durationSecs);
        if (!Number.isInteger(duration) || duration < 0) return { error: 'durationSecs must be a non-negative integer.' };
        values.durationSecs = duration;
    }
    if (values.videoAspectRatio !== undefined) {
        if (values.videoAspectRatio === null || String(values.videoAspectRatio).trim() === '') {
            values.videoAspectRatio = null;
        } else {
            const normalizedRatio = normalizeVideoAspectRatio(values.videoAspectRatio, null);
            if (!normalizedRatio) return { error: 'videoAspectRatio must be 1:1, 16:9, or 9:16.' };
            values.videoAspectRatio = normalizedRatio;
        }
    }
    return { values };
}

function isUploadedVideoMedia(song) {
    const candidates = [song.audioFileName, song.audioUrl]
        .filter(Boolean)
        .map((value) => String(value).split(/[?#]/, 1)[0].toLowerCase());
    return candidates.some((value) => value.endsWith('.mp4') || value.endsWith('.webm'));
}

async function useUploadedMediaAsVideo(song) {
    if (!song.audioUrl?.trim() || !isUploadedVideoMedia(song)) return false;
    if (song.videoUrl?.trim() && song.videoUrl !== song.audioUrl) return false;

    const existingJob = await GenerationJob.findOne({
        where: {
            songId: song.id,
            status: ['QUEUED', 'PROCESSING', 'AWAITING_REVIEW', 'COMPLETED']
        }
    });
    if (existingJob) return false;

    await GenerationJob.update({
        status: 'FAILED',
        errorMessage: 'AI generation stopped because the creator chose the uploaded video.',
    }, { where: { songId: song.id, status: ACTIVE_GENERATION_STATUSES } });
    const values = {
        videoPublicId: song.audioPublicId || song.videoPublicId || null,
        videoUrl: song.audioUrl,
    };
    if (song.status === 'GENERATING') values.status = 'READY';
    await song.update(values);
    return true;
}

async function reconcileCompletedGeneration(song, latestJob) {
    if (latestJob?.status === 'COMPLETED') {
        if (!song.videoUrl || song.videoUrl === song.audioUrl) {
            if (!song.audioUrl) return song;
            const segmentWithFrame = await SceneSegment.findOne({
                where: { songId: song.id },
                include: [{ model: GeneratedFrame, as: 'generatedFrames', required: true }],
            });
            if (!segmentWithFrame) return song;
            try {
                console.log(`[reconcileCompletedGeneration] Re-assembling video for completed job ${latestJob.id}...`);
                const assembleResult = await assembleVideo(latestJob.id, song.id, {
                    burnCaptions: false,
                    persistVideoUrl: true,
                    allowCompleted: true,
                    mutateJobStatus: false,
                });
                if (assembleResult?.videoUrl) {
                    await song.update({ videoUrl: assembleResult.videoUrl, status: 'READY' });
                }
            } catch (err) {
                console.error(`[reconcileCompletedGeneration Warning] Failed to assemble video for job ${latestJob.id}:`, err.message);
            }
        } else if (['DRAFT', 'GENERATING'].includes(song.status)) {
            await song.update({ status: 'READY' });
        }
    }
    return song;
}

async function findOwnedSong(req) {
    return Song.findOne({ where: { id: req.params.id, creatorId: req.authUserRecord.id } });
}

function auditSong(req, action, song, metadata = {}) {
    return writeAudit({
        action,
        actorId: req.authUserRecord.id,
        creatorId: song.creatorId,
        entityId: song.id,
        entityType: 'SONG',
        metadata,
        req,
        songId: song.id,
    });
}

function parseMultiValue(rawValue) {
    return String(rawValue || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
}

async function publicSongFacets() {
    const base = "status = 'PUBLISHED' AND creator_id IS NOT NULL AND title <> 'Beatmap Song'";
    const themesQuery = `SELECT DISTINCT theme AS value FROM songs WHERE ${base} AND theme IS NOT NULL AND theme <> '' ORDER BY value`;
    const jsonQuery = (column) => sequelize.getDialect() === 'postgres'
        ? `SELECT DISTINCT entries.value FROM songs, jsonb_array_elements_text(COALESCE(${column}::jsonb, '[]'::jsonb)) AS entries(value) WHERE ${base} ORDER BY entries.value`
        : `SELECT DISTINCT json_each.value AS value FROM songs, json_each(COALESCE(songs.${column}, '[]')) WHERE ${base} ORDER BY value`;
    const languagesQuery = sequelize.getDialect() === 'postgres'
        ? `SELECT DISTINCT value FROM (
            SELECT jsonb_array_elements_text(COALESCE(languages::jsonb, '[]'::jsonb)) AS value FROM songs WHERE ${base}
            UNION
            SELECT jsonb_array_elements_text(COALESCE(other_languages::jsonb, '[]'::jsonb)) AS value FROM songs WHERE ${base}
        ) AS all_languages WHERE value IS NOT NULL AND value <> '' ORDER BY value`
        : `SELECT DISTINCT value FROM (
            SELECT json_each.value AS value FROM songs, json_each(COALESCE(songs.languages, '[]')) WHERE ${base}
            UNION
            SELECT json_each.value AS value FROM songs, json_each(COALESCE(songs.other_languages, '[]')) WHERE ${base}
        ) WHERE value IS NOT NULL AND value <> '' ORDER BY value`;
    const [themes, languages, moods] = await Promise.all([
        sequelize.query(themesQuery, { type: QueryTypes.SELECT }),
        sequelize.query(languagesQuery, { type: QueryTypes.SELECT }),
        sequelize.query(jsonQuery('mood_tags'), { type: QueryTypes.SELECT }),
    ]);
    return {
        themes: themes.map((row) => row.value).filter(Boolean),
        languages: languages.map((row) => row.value).filter(Boolean),
        moods: moods.map((row) => row.value).filter(Boolean),
    };
}

async function listPublicSongs(req, res, next) {
    try {
        const { limit, offset, page } = parsePagination(req.query, { defaultLimit: 12 });
        const where = {
            creatorId: { [Op.ne]: null },
            status: 'PUBLISHED',
            title: { [Op.ne]: 'Beatmap Song' }
        };
        const themes = parseMultiValue(req.query.theme);
        if (themes.length) where.theme = { [Op.in]: themes };
        const search = String(req.query.search || '').trim();
        if (search) {
            const operator = sequelize.getDialect() === 'postgres' ? Op.iLike : Op.like;
            where[Op.or] = [
                { title: { [operator]: `%${search}%` } },
                { artist: { [operator]: `%${search}%` } },
                { '$creator.name$': { [operator]: `%${search}%` } },
                { '$creator.profile.display_name$': { [operator]: `%${search}%` } },
            ];
        }
        const jsonContainsAny = (column, values) => {
            if (!values.length) return null;
            if (sequelize.getDialect() === 'postgres') {
                return {
                    [Op.or]: values.map((value) => sequelize.literal(
                        `COALESCE("Song"."${column}"::jsonb, '[]'::jsonb) @> ${sequelize.escape(JSON.stringify([value]))}::jsonb`
                    )),
                };
            }
            const escaped = values.map((value) => sequelize.escape(String(value).toLowerCase()));
            return sequelize.literal(`EXISTS (SELECT 1 FROM json_each(COALESCE(Song.${column}, '[]')) WHERE lower(json_each.value) IN (${escaped.join(',')}))`);
        };
        const languages = parseMultiValue(req.query.language);
        const moods = parseMultiValue(req.query.mood);
        const extraConditions = [
            languages.length ? {
                [Op.or]: [
                    jsonContainsAny('languages', languages),
                    jsonContainsAny('other_languages', languages),
                ],
            } : null,
            jsonContainsAny('mood_tags', moods),
        ].filter(Boolean);
        const difficulty = String(req.query.difficulty || '').toUpperCase();
        if (difficulty && !['EASY', 'MEDIUM', 'HARD'].includes(difficulty)) return res.status(400).json({ message: 'Invalid rhythm difficulty.' });
        if (req.query.rhythm === 'true' || difficulty) {
            const rhythmCondition = difficulty ? ` AND difficulty = ${sequelize.escape(difficulty)}` : '';
            extraConditions.push(sequelize.literal(`EXISTS (SELECT 1 FROM rhythm_beatmaps WHERE rhythm_beatmaps.song_id = "Song"."id" AND status = 'PUBLISHED'${rhythmCondition})`));
            where.audioUrl = { [Op.ne]: null };
            where.durationSecs = { [Op.gte]: 5 };
        }
        const playStatus = String(req.query.playStatus || '').toLowerCase();
        if (playStatus) {
            if (!req.authUser?.id || !['played', 'unplayed'].includes(playStatus)) return res.status(400).json({ message: 'Invalid played status.' });
            const exists = `EXISTS (SELECT 1 FROM game_scores WHERE game_scores.song_id = "Song"."id" AND game_scores.user_id = ${sequelize.escape(req.authUser.id)})`;
            extraConditions.push(sequelize.literal(playStatus === 'played' ? exists : `NOT ${exists}`));
        }
        if (extraConditions.length) where[Op.and] = extraConditions;
        const sort = String(req.query.sort || 'newest');
        const direction = String(req.query.direction || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
        const orders = {
            artist: [['artist', direction], ['title', 'ASC'], ['id', 'ASC']],
            creator: [[{ model: User, as: 'creator' }, 'name', direction], ['title', 'ASC'], ['id', 'ASC']],
            newest: [['publishedDate', direction], ['id', direction]],
            title: [['title', direction], ['id', direction]],
        };
        if (!orders[sort]) return res.status(400).json({ message: 'Invalid song sort.' });
        const include = [{
            model: User, as: 'creator', attributes: ['id', 'name'], required: true,
            include: [{ model: UserProfile, as: 'profile', attributes: ['avatarUrl', 'displayName'], required: false }],
        }];
        if (req.query.includeRhythm === 'true' || req.query.rhythm === 'true' || difficulty) include.push({
            model: RhythmBeatmap, as: 'rhythmBeatmaps', attributes: ['difficulty', 'status', 'notes', 'isOriginalPace'],
            required: false, separate: true, where: { status: 'PUBLISHED' },
        });
        const { count, rows } = await Song.findAndCountAll({
            where,
            include,
            distinct: true,
            limit,
            offset,
            order: orders[sort],
            subQuery: false,
        });
        const songIds = rows.map((song) => song.id);
        const bookmarkedIds = req.authUser?.id
            ? new Set((await SongBookmark.findAll({ where: { userId: req.authUser.id, songId: songIds }, attributes: ['songId'] }))
                .map((row) => row.songId))
            : new Set();
        const reportedIds = req.authUser?.id
            ? new Set((await SongReport.findAll({ where: { status: 'PENDING', userId: req.authUser.id, songId: songIds }, attributes: ['songId'] }))
                .map((row) => row.songId))
            : new Set();
        const items = rows.map((song) => withPublicCreator(song, bookmarkedIds, reportedIds));
        const facets = page === 1 ? await publicSongFacets() : undefined;
        return res.json({ ...paginated(items, count, page, limit), facets, songs: items });
    } catch (error) { return next(error); }
}

const SCENE_FRAMES_INCLUDE = {
    model: SceneSegment,
    as: 'sceneSegments',
    attributes: ['id', 'startTime', 'endTime'],
    required: false,
    separate: true,
    order: [['startTime', 'ASC'], ['id', 'ASC']],
    include: [{
        model: GeneratedFrame,
        as: 'generatedFrames',
        attributes: ['id', 'imageUrl', 'frameOrder'],
        required: false,
    }],
};

function usesUploadedVideoOverride(song) {
    if (!song) return false;
    const videoPublicId = String(song.videoPublicId || '').toLowerCase();
    const videoUrl = String(song.videoUrl || '').trim();
    const audioUrl = String(song.audioUrl || '').trim();
    if (videoPublicId.includes('uploaded-videos')) return true;
    if (videoUrl.toLowerCase().includes('/uploaded-videos/')) return true;
    if (videoUrl && audioUrl && videoUrl === audioUrl) return true;
    return false;
}

function extractPublicSceneFrames(songValue) {
    if (!songValue || usesUploadedVideoOverride(songValue)) return [];
    if (!Array.isArray(songValue.sceneSegments)) return [];
    const segments = [...songValue.sceneSegments].sort(
        (a, b) => (Number(a.startTime) || 0) - (Number(b.startTime) || 0)
    );
    const frames = [];
    for (const segment of segments) {
        const validFrames = (Array.isArray(segment.generatedFrames) ? segment.generatedFrames : [])
            .filter((frame) => typeof frame?.imageUrl === 'string' && frame.imageUrl.trim().length > 0)
            .sort((a, b) => (Number(a.frameOrder) || 0) - (Number(b.frameOrder) || 0));
        if (validFrames.length === 0) continue;
        const segStart = Number(segment.startTime) || 0;
        const rawEnd = Number(segment.endTime);
        const validEnd = Number.isFinite(rawEnd) && rawEnd > segStart ? rawEnd : segStart;
        if (validFrames.length === 1) {
            frames.push({
                id: validFrames[0].id,
                sceneSegmentId: segment.id,
                startTime: segStart,
                endTime: validEnd,
                imageUrl: validFrames[0].imageUrl.trim(),
            });
        } else {
            const sliceDuration = validEnd > segStart ? (validEnd - segStart) / validFrames.length : 0;
            validFrames.forEach((frame, index) => {
                const startTime = segStart + sliceDuration * index;
                const endTime = index === validFrames.length - 1
                    ? validEnd
                    : segStart + sliceDuration * (index + 1);
                frames.push({
                    id: frame.id,
                    sceneSegmentId: segment.id,
                    startTime,
                    endTime,
                    imageUrl: frame.imageUrl.trim(),
                });
            });
        }
    }
    return frames;
}

function withSceneFrames(value) {
    const sceneFrames = extractPublicSceneFrames(value);
    const next = { ...value, sceneFrames };
    delete next.sceneSegments;
    return next;
}

async function getPublicSong(req, res, next) {
    try {
        let song = await Song.findOne({
            where: { creatorId: { [Op.ne]: null }, id: req.params.id, status: 'PUBLISHED' },
            include: [
                { model: Instrument, as: 'instruments', required: false, through: { attributes: [] } },
                { model: TriviaQuestion, as: 'triviaQuestions', required: false },
                {
                    model: User, as: 'creator', attributes: ['id', 'name'], required: true,
                    include: [{ model: UserProfile, as: 'profile', attributes: ['avatarUrl', 'displayName'], required: false }],
                },
                SCENE_FRAMES_INCLUDE,
            ],
        });
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        return res.json({ song: withSceneFrames(withPublicCreator(song)) });
    } catch (error) { return next(error); }
}

function withPublicCreator(song, bookmarkedIds = new Set(), reportedIds = new Set()) {
    const value = withSectionLyrics(song.get({ plain: true }));
    const creator = value.creator;
    value.creator = creator ? {
        avatarUrl: creator.profile?.avatarUrl || null,
        displayName: creator.profile?.displayName || creator.name,
        id: creator.id,
    } : null;
    value.bookmarked = bookmarkedIds.has(value.id);
    value.reported = reportedIds.has(value.id);
    if (value.rhythmBeatmaps) {
        value.rhythmDifficulties = value.rhythmBeatmaps.map((beatmap) => ({
            difficulty: beatmap.difficulty,
            isOriginalPace: Boolean(beatmap.isOriginalPace),
            noteCount: Array.isArray(beatmap.notes) ? beatmap.notes.length : 0,
            status: beatmap.status,
        }));
        delete value.rhythmBeatmaps;
    }
    return value;
}

function withSectionLyrics(value) {
    if (Array.isArray(value.sectionRecommendations) && value.sectionRecommendations.length) {
        return { ...value, rawLyrics: formatSongSectionsLyrics(value.sectionRecommendations) };
    }
    return value;
}

async function toggleBookmark(req, res, next) {
    try {
        const song = await Song.findOne({ where: { id: req.params.id, status: 'PUBLISHED' } });
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        const bookmarked = Boolean(req.body.bookmarked);
        const userId = req.authUserRecord.id;
        if (bookmarked) {
            await SongBookmark.findOrCreate({ where: { userId, songId: song.id } });
        } else {
            await SongBookmark.destroy({ where: { userId, songId: song.id } });
        }
        return res.json({ bookmarked });
    } catch (error) { return next(error); }
}

const REPORT_REASONS = new Set(['INAPPROPRIATE', 'COPYRIGHT', 'SPAM', 'METADATA', 'OTHER']);

async function reportSong(req, res, next) {
    try {
        const song = await Song.findOne({ where: { id: req.params.id, status: 'PUBLISHED' } });
        if (!song) return res.status(404).json({ message: 'Song not found.' });

        const reason = String(req.body.reason || '').toUpperCase();
        if (!REPORT_REASONS.has(reason)) {
            return res.status(400).json({ message: 'Please choose a valid report reason.' });
        }
        const details = req.body.details ? String(req.body.details).trim().slice(0, 1000) : null;
        const userId = req.authUserRecord.id;

        const existingPending = await SongReport.findOne({ where: { userId, songId: song.id, status: 'PENDING' } });
        if (existingPending) {
            return res.status(409).json({ code: 'ALREADY_REPORTED', message: 'You already have a pending report for this song.' });
        }

        const report = await SongReport.create({ details, reason, songId: song.id, userId });
        return res.status(201).json({ report: { id: report.id, reason: report.reason, status: report.status } });
    } catch (error) { return next(error); }
}

async function listCreatorSongs(req, res, next) {
    try {
        const { limit, offset, page } = parsePagination(req.query, { defaultLimit: 10 });
        const where = { creatorId: req.authUserRecord.id };
        if (req.query.status) {
            const status = String(req.query.status).toUpperCase();
            if (!SONG_STATUSES.has(status)) return res.status(400).json({ message: 'Invalid song status.' });
            where.status = status;
        }
        const search = String(req.query.search || '').trim();
        if (search) where.title = { [sequelize.getDialect() === 'postgres' ? Op.iLike : Op.like]: `%${search}%` };
        const { count, rows } = await Song.findAndCountAll({
            where,
            distinct: true, limit, offset,
            include: [{ model: GenerationJob, as: 'generationJobs', required: false, separate: true, limit: 1, order: [['createdAt', 'DESC'], ['id', 'DESC']] }],
            order: [['updatedAt', 'DESC'], ['id', 'DESC']],
        });
        const items = rows.map(serializeCreatorSong);
        const groupedCounts = await Song.findAll({ attributes: ['status', [sequelize.fn('COUNT', sequelize.col('id')), 'count']], group: ['status'], raw: true, where: { creatorId: req.authUserRecord.id } });
        const counts = Object.fromEntries(groupedCounts.map((row) => [row.status, Number(row.count)]));
        return res.json({ ...paginated(items, count, page, limit), counts: { ...counts, total: groupedCounts.reduce((sum, row) => sum + Number(row.count), 0) }, songs: items });
    } catch (error) { return next(error); }
}

function serializeCreatorSong(song) {
    const value = withSectionLyrics(song.get({ plain: true }));
    const jobs = [...(value.generationJobs || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const latestGenerationJob = jobs[0] || null;
    delete value.generationJobs;
    const missing = getSongPublishMissing(song);
    return { ...value, latestGenerationJob, publishReady: missing.length === 0, publishMissing: missing };
}

async function getCreatorDashboardSummary(req, res, next) {
    try {
        const creatorId = req.authUserRecord.id;
        const statuses = [...SONG_STATUSES];
        const [counts, recentSongs, recentJobs] = await Promise.all([
            Promise.all(statuses.map(async (status) => [status, await Song.count({ where: { creatorId, status } })])),
            Song.findAll({
                where: { creatorId }, limit: 5, order: [['updatedAt', 'DESC']],
                include: [{ model: GenerationJob, as: 'generationJobs', required: false }],
            }),
            GenerationJob.findAll({
                include: [{ model: Song, as: 'song', attributes: ['id', 'title', 'artist'], where: { creatorId } }],
                limit: 5, order: [['createdAt', 'DESC']],
            }),
        ]);
        const byStatus = Object.fromEntries(counts);
        return res.json({
            counts: { total: Object.values(byStatus).reduce((sum, count) => sum + count, 0), ...byStatus },
            recentSongs: recentSongs.map(serializeCreatorSong),
            generationJobs: recentJobs,
            playAnalyticsAvailable: false,
        });
    } catch (error) { return next(error); }
}

async function getCreatorSong(req, res, next) {
    try {
        const song = await Song.findOne({
            where: { id: req.params.id, creatorId: req.authUserRecord.id },
            include: [SCENE_FRAMES_INCLUDE],
        });
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        return res.json({ song: withSceneFrames(withSectionLyrics(song.get({ plain: true }))) });
    } catch (error) { return next(error); }
}

async function createSong(req, res, next) {
    try {
        const parsed = buildSongValues(req.body);
        if (parsed.error) return res.status(400).json({ message: parsed.error });
        let { audioUrl, audioPublicId, durationSecs } = parsed.values;
        let audioFileName = null;
        let uploadedMediaIsVideo = false;
        let matchedScenario = null;
        if (parsed.values.sourceYoutubeUrl && !req.file) {
            matchedScenario = await findScenarioByTriggerUrl(parsed.values.sourceYoutubeUrl);
        }
        if (matchedScenario) {
            await resetScenarioRun(matchedScenario);
            const snapSong = matchedScenario.snapshot?.song || {};
            audioUrl = snapSong.audioUrl || audioUrl;
            audioFileName = snapSong.audioFileName || null;
            audioPublicId = snapSong.audioPublicId || null;
            durationSecs = snapSong.durationSecs || durationSecs;
            const incomingTheme = String(parsed.values.theme || '').trim().toLowerCase();
            if ((!incomingTheme || incomingTheme === 'auto' || incomingTheme === 'standard') && snapSong.theme) {
                parsed.values.theme = snapSong.theme;
            }
            if (snapSong.language && !parsed.values.language) parsed.values.language = snapSong.language;
            if (Array.isArray(snapSong.languages) && snapSong.languages.length > 0 && (!parsed.values.languages || parsed.values.languages.length === 0)) {
                parsed.values.languages = snapSong.languages;
            }
            if (Array.isArray(snapSong.moodTags) && snapSong.moodTags.length > 0 && (!parsed.values.moodTags || parsed.values.moodTags.length === 0)) {
                parsed.values.moodTags = snapSong.moodTags;
            }
            if (!parsed.values.videoAspectRatio && snapSong.videoAspectRatio) {
                parsed.values.videoAspectRatio = snapSong.videoAspectRatio;
            }
            parsed.values.videoUrl = null;
            parsed.values.videoPublicId = null;
            parsed.values.coverImageUrl = null;
            parsed.values.coverImagePublicId = null;
            parsed.values.transcriptionSegments = null;
        } else if (req.file) {
            const uploaded = await aiStorageService.uploadAudioStream(req.file.buffer);
            audioUrl = uploaded.audioUrl;
            audioFileName = req.file.originalname;
            audioPublicId = uploaded.audioPublicId;
            durationSecs = uploaded.duration;
            uploadedMediaIsVideo = ['video/mp4', 'video/webm'].includes(req.file.mimetype);
        }
        const song = await Song.create({
            ...parsed.values, audioFileName, audioUrl, audioPublicId, durationSecs,
            creatorId: req.authUserRecord.id,
            publishedDate: null,
            status: uploadedMediaIsVideo ? 'READY' : 'DRAFT',
            videoPublicId: uploadedMediaIsVideo ? audioPublicId : parsed.values.videoPublicId,
            videoUrl: uploadedMediaIsVideo ? audioUrl : parsed.values.videoUrl,
        });
        if (matchedScenario) {
            await matchedScenario.update({ activeSongId: song.id, activeJobId: null });
        }
        await auditSong(req, 'SONG_CREATED', song);
        return res.status(201).json({ success: true, data: song, song });
    } catch (error) { return next(error); }
}

async function updateSong(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        const parsed = buildSongValues(req.body, { partial: true });
        if (parsed.error) return res.status(400).json({ message: parsed.error });
        await song.update(parsed.values);
        await auditSong(req, 'SONG_METADATA_UPDATED', song, { fields: Object.keys(parsed.values) });
        return res.json({ song });
    } catch (error) { return next(error); }
}

async function publishSong(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        const latestJob = await GenerationJob.findOne({ where: { songId: song.id }, order: [['createdAt', 'DESC']] });
        const usedUploadedMedia = await useUploadedMediaAsVideo(song);
        if (usedUploadedMedia && latestJob) await latestJob.reload();
        await reconcileCompletedGeneration(song, latestJob);
        await song.reload();
        const missing = getSongPublishMissing(song);
        if (missing.length) return res.status(400).json({ message: 'Song is not ready to publish.', missing });
        await song.update({ status: 'PUBLISHED', publishedDate: new Date() });
        await auditSong(req, 'SONG_PUBLISHED', song);
        return res.json({ song });
    } catch (error) { return next(error); }
}

async function getPublishReadiness(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        const latestJob = await GenerationJob.findOne({ where: { songId: song.id }, order: [['createdAt', 'DESC']] });
        const usedUploadedMedia = await useUploadedMediaAsVideo(song);
        if (usedUploadedMedia && latestJob) await latestJob.reload();
        await reconcileCompletedGeneration(song, latestJob);
        await song.reload();
        const missing = getSongPublishMissing(song);
        return res.json({ ready: missing.length === 0, missing, songStatus: song.status, generationStatus: latestJob?.status || null });
    } catch (error) { return next(error); }
}

async function uploadCoverImage(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        if (!req.file) return res.status(400).json({ message: 'Cover image is required.' });
        const previousPublicId = song.coverImagePublicId;
        const uploaded = await cloudinaryService.uploadImageBuffer(req.file.buffer);
        await song.update({ coverImageUrl: uploaded.secure_url, coverImagePublicId: uploaded.public_id });
        await auditSong(req, 'SONG_COVER_UPDATED', song);
        if (previousPublicId && previousPublicId !== uploaded.public_id) {
            await cloudinaryService.deleteImage(previousPublicId).catch((error) => {
                console.error(`Unable to delete replaced cover ${previousPublicId}:`, error.message);
            });
        }
        return res.json({ song, coverImageUrl: song.coverImageUrl, coverImagePublicId: song.coverImagePublicId });
    } catch (error) { return next(error); }
}

async function uploadSongAudio(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        if (!req.file) return res.status(400).json({ message: 'Audio file is required.' });
        const uploaded = await aiStorageService.uploadAudioStream(req.file.buffer);
        const uploadedMediaIsVideo = ['video/mp4', 'video/webm'].includes(req.file.mimetype);
        if (uploadedMediaIsVideo) {
            await GenerationJob.update({
                status: 'FAILED',
                errorMessage: 'AI generation stopped because the creator uploaded a finished video.',
            }, { where: { songId: song.id, status: ACTIVE_GENERATION_STATUSES } });
        }
        await song.update({
            audioFileName: req.file.originalname,
            audioUrl: uploaded.audioUrl,
            audioPublicId: uploaded.audioPublicId,
            durationSecs: uploaded.duration,
            ...(uploadedMediaIsVideo ? {
                status: song.status === 'PUBLISHED' ? 'PUBLISHED' : 'READY',
                videoPublicId: uploaded.audioPublicId,
                videoUrl: uploaded.audioUrl,
            } : {}),
        });
        await auditSong(req, 'SONG_AUDIO_UPDATED', song);
        return res.json({ song });
    } catch (error) { return next(error); }
}

async function uploadSongVideo(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        if (!req.file) return res.status(400).json({ message: 'Choose an MP4 or WebM video to upload.' });
        const previousPublicId = song.videoPublicId;
        const uploaded = await aiStorageService.uploadVideoStream(req.file.buffer);
        const currentDuration = Number(song.durationSecs);
        const uploadedDuration = Number(uploaded.duration);
        const useVideoAsAudio = !song.audioUrl?.trim();
        await GenerationJob.update({
            status: 'FAILED',
            errorMessage: 'AI generation stopped because the creator uploaded a finished video.',
        }, { where: { songId: song.id, status: ACTIVE_GENERATION_STATUSES } });
        await song.update({
            status: song.status === 'PUBLISHED' ? 'PUBLISHED' : 'READY',
            videoPublicId: uploaded.videoPublicId,
            videoUrl: uploaded.videoUrl,
            ...(!Number.isFinite(currentDuration) || currentDuration < 5
                ? { durationSecs: Number.isInteger(uploadedDuration) && uploadedDuration >= 0 ? uploadedDuration : 0 }
                : {}),
            ...(useVideoAsAudio ? {
                audioFileName: req.file.originalname,
                audioPublicId: uploaded.videoPublicId,
                audioUrl: uploaded.videoUrl,
            } : {}),
        });
        await auditSong(req, 'SONG_VIDEO_UPDATED', song);
        if (previousPublicId && previousPublicId !== uploaded.videoPublicId && previousPublicId !== song.audioPublicId) {
            await cloudinaryService.deleteAsset(previousPublicId, 'video').catch((error) => {
                console.error(`Unable to delete replaced video ${previousPublicId}:`, error.message);
            });
        }
        return res.json({ song });
    } catch (error) { return next(error); }
}

async function unpublishSong(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        if (song.status !== 'PUBLISHED') return res.status(409).json({ message: 'Only a published song can be unpublished.' });
        await song.update({ status: 'READY', publishedDate: null });
        await auditSong(req, 'SONG_UNPUBLISHED', song);
        return res.json({ song });
    } catch (error) { return next(error); }
}

async function archiveSong(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        if (song.status === 'GENERATING') return res.status(409).json({ message: 'A generating song cannot be archived.' });
        await song.update({ status: 'ARCHIVED', publishedDate: null });
        await auditSong(req, 'SONG_ARCHIVED', song);
        return res.json({ song });
    } catch (error) { return next(error); }
}

async function unarchiveSong(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        if (song.status !== 'ARCHIVED') return res.status(409).json({ message: 'Only an archived song can be restored.' });
        await song.update({
            status: song.videoUrl?.trim() ? 'READY' : 'DRAFT',
            publishedDate: null,
        });
        await auditSong(req, 'SONG_UNARCHIVED', song);
        return res.json({ song });
    } catch (error) { return next(error); }
}

async function deleteSong(req, res, next) {
    try {
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        const activeJob = await GenerationJob.findOne({ where: { songId: song.id, status: ACTIVE_GENERATION_STATUSES } });
        if (song.status === 'GENERATING' && activeJob) return res.status(409).json({ message: 'A generating song cannot be deleted.' });
        const segments = await SceneSegment.findAll({
            where: { songId: song.id },
            include: [{ model: GeneratedFrame, as: 'generatedFrames', required: false }],
        });
        const assets = [
            [song.coverImagePublicId, 'image'],
            [song.audioPublicId, 'video'],
            [song.videoPublicId, 'video'],
            ...segments.flatMap((segment) => segment.generatedFrames.map((frame) => [frame.cloudinaryId, 'image'])),
        ].filter(([publicId]) => publicId);
        const deletableAssets = await filterDeletableAssetsForSong(song.id, assets);
        await clearDemoScenarioLinksForSong(song.id);
        await auditSong(req, 'SONG_DELETED', song);
        await song.destroy();
        const cleanup = await Promise.allSettled(deletableAssets.map(([publicId, type]) => cloudinaryService.deleteAsset(publicId, type)));
        const cleanupFailures = cleanup.filter((result) => result.status === 'rejected').length;
        return res.json({ deleted: true, id: song.id, cleanupFailures });
    } catch (error) { return next(error); }
}

async function extractAudio(req, res, next) {
    let extracted;

    try {
        const youtubeUrl = String(req.body.youtubeUrl || '').trim();

        if (!youtubeUrl) {
            return res.status(400).json({
                message: 'YouTube URL is required.',
            });
        }

        const song = await findOwnedSong(req);

        if (!song) {
            return res.status(404).json({
                message: 'Song not found.',
            });
        }

        extracted =
            await audioExtractionService.extractAudioFromYouTube(
                youtubeUrl
            );

        const uploaded =
            await aiStorageService.uploadAudioStream(
                fs.createReadStream(extracted.filePath)
            );

        const uploadedDuration = Number(uploaded.duration);
        const extractedDuration = Number(extracted.durationSecs);

        const durationSecs =
            Number.isFinite(uploadedDuration) &&
            uploadedDuration > 0
                ? Math.round(uploadedDuration)
                : Number.isFinite(extractedDuration) &&
                    extractedDuration > 0
                  ? Math.round(extractedDuration)
                  : null;

        await song.update({
            audioFileName: extracted.fileName,
            audioPublicId: uploaded.audioPublicId,
            audioUrl: uploaded.audioUrl,
            durationSecs,
            sourceYoutubeUrl: youtubeUrl,
        });

        await auditSong(
            req,
            'SONG_YOUTUBE_AUDIO_IMPORTED',
            song,
            {
                youtubeVideoId: extracted.videoId,
                youtubeTitle: extracted.title,
            }
        );

        return res.json({
            success: true,
            message: 'YouTube audio imported successfully.',
            song,
        });
    } catch (error) {
        return next(error);
    } finally {
        await extracted?.cleanup?.();
    }
}

async function getCurationDetails(req, res, next) {
    try {
        const { id } = req.params;
        const song = await Song.findByPk(id, {
            include: [{ model: Instrument, as: 'instruments' }],
        });
        if (!song) return res.status(404).json({ message: 'Song not found.' });

        const triviaQuestions = await TriviaQuestion.findAll({
            where: { songId: id },
            order: [['createdAt', 'ASC']],
        });
        const allInstruments = await Instrument.findAll({
            order: [['name', 'ASC']],
        });

        const latestJob = await GenerationJob.findOne({ where: { songId: id }, order: [['createdAt', 'DESC']] });

        return res.json({
            success: true,
            data: {
                song,
                latestJobId: latestJob?.id || null,
                aiSummary: song.aiSummary || song.description || '',
                description: song.description || '',
                triviaQuestions,
                associatedInstruments: song.instruments || [],
                allInstruments,
            },
        });
    } catch (error) { return next(error); }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isUuid(val) {
    return typeof val === 'string' && UUID_REGEX.test(val);
}

async function updateCurationDetails(req, res, next) {
    try {
        const { id } = req.params;
        const song = await Song.findByPk(id);
        if (!song) return res.status(404).json({ message: 'Song not found.' });

        const { aiSummary, description, triviaQuestions, instrumentIds } = req.body;

        const updatePayload = {};
        if (aiSummary !== undefined) {
            updatePayload.aiSummary = String(aiSummary || '');
        }
        if (description !== undefined) {
            updatePayload.description = String(description || '');
        }
        if (Object.keys(updatePayload).length > 0) {
            await song.update(updatePayload);
        }

        if (Array.isArray(triviaQuestions)) {
            await TriviaQuestion.destroy({ where: { songId: id } });
            const triviaRecords = triviaQuestions.map((q) => ({
                songId: id,
                prompt: q.prompt,
                type: q.type || 'MULTIPLE_CHOICE',
                options: Array.isArray(q.options) ? q.options : [],
                correctAnswer: q.correctAnswer,
            }));
            if (triviaRecords.length > 0) {
                await TriviaQuestion.bulkCreate(triviaRecords);
            }
        }

        const selectedInstruments = instrumentIds !== undefined ? instrumentIds : req.body.selectedInstruments;
        if (selectedInstruments !== undefined && Array.isArray(selectedInstruments)) {
            await SongInstrument.destroy({ where: { songId: id } });
            
            if (selectedInstruments.length > 0) {
                const uuidIds = selectedInstruments.filter(isUuid);
                const nonUuidValues = selectedInstruments.filter(val => !isUuid(val));

                const orConditions = [];
                if (uuidIds.length > 0) {
                    orConditions.push({ id: uuidIds });
                }
                if (nonUuidValues.length > 0) {
                    orConditions.push({ name: nonUuidValues });
                    orConditions.push({ slug: nonUuidValues });
                }

                let instrumentRecords = [];
                if (orConditions.length > 0) {
                    instrumentRecords = await Instrument.findAll({
                        where: {
                            [Op.or]: orConditions
                        }
                    });
                }

                const songInstEntries = instrumentRecords.map((inst) => ({
                    songId: id,
                    instrumentId: inst.id
                }));

                if (songInstEntries.length > 0) {
                    await SongInstrument.bulkCreate(songInstEntries);
                }
            }
        }

        const updatedSong = await Song.findByPk(id, {
            include: [{ model: Instrument, as: 'instruments' }],
        });
        const updatedTrivia = await TriviaQuestion.findAll({
            where: { songId: id },
            order: [['createdAt', 'ASC']],
        });

        const latestJob = await GenerationJob.findOne({ where: { songId: id }, order: [['createdAt', 'DESC']] });

        return res.json({
            success: true,
            data: {
                song: updatedSong,
                latestJobId: latestJob?.id || null,
                aiSummary: updatedSong.aiSummary || updatedSong.description || '',
                description: updatedSong.description,
                triviaQuestions: updatedTrivia,
                associatedInstruments: updatedSong.instruments || [],
            },
        });
    } catch (error) { return next(error); }
}

async function generateArticle(req, res, next) {
    try {
        const { id } = req.params;
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        const result = await aiCurationPlanner.generateSongArticle(id);
        return res.json({ success: true, data: result });
    } catch (error) { return next(error); }
}

async function generateTrivia(req, res, next) {
    try {
        const { id } = req.params;
        const song = await findOwnedSong(req);
        if (!song) return res.status(404).json({ message: 'Song not found.' });
        const result = await aiCurationPlanner.generateSongTrivia(id);
        return res.json({ success: true, data: result });
    } catch (error) { return next(error); }
}

async function updateSegmentLyrics(req, res, next) {
    try {
        const { id: songId, segmentId } = req.params;
        const { lyrics, blocks } = req.body;

        const song = await Song.findOne({
            where: { id: songId, creatorId: req.authUserRecord.id },
        });
        if (!song) {
            const err = new Error('Song not found or unauthorized.');
            err.statusCode = 404;
            throw err;
        }

        const segment = await SceneSegment.findOne({
            where: { id: segmentId, songId },
        });
        if (!segment) {
            const err = new Error('Scene segment not found.');
            err.statusCode = 404;
            throw err;
        }

        if (Array.isArray(blocks)) {
            const normalizedBlocks = normalizeBlocks(blocks, segment.startTime, segment.endTime);
            segment.blocks = normalizedBlocks;
            segment.changed('blocks', true);
            const joinedFromBlocks = normalizedBlocks.map((b) => b.text).filter(Boolean).join('\n');
            segment.lyrics = typeof lyrics === 'string' && lyrics.trim() ? lyrics.trim() : joinedFromBlocks;
        } else if (typeof lyrics === 'string') {
            segment.lyrics = lyrics.trim();
            segment.blocks = propagateChorusBlocks(segment, [], segment.lyrics);
            segment.changed('blocks', true);
        }
        await segment.save();

        // Re-compile rawLyrics on Song & sync transcriptionSegments
        const allSegments = await SceneSegment.findAll({
            where: { songId },
            order: [['startTime', 'ASC']],
        });
        const compiledLyrics = allSegments
            .map((s) => s.lyrics)
            .filter((text) => !isPlaceholderLyric(text))
            .join('\n');
        if (compiledLyrics) {
            song.rawLyrics = compiledLyrics;
            await song.save();
        }
        const transcriptionSegments = await syncSongTranscriptionSegments(songId);

        return res.json({
            success: true,
            segment: {
                id: segment.id,
                lyrics: segment.lyrics,
                blocks: segment.blocks,
                visualPrompt: segment.visualPrompt,
                startTime: segment.startTime,
                endTime: segment.endTime,
            },
            transcriptionSegments,
        });
    } catch (error) { return next(error); }
}

module.exports = {
    archiveSong,
    createSong,
    deleteSong,
    extractAudio,
    generateArticle,
    generateTrivia,
    getCreatorDashboardSummary,
    getCreatorSong,
    getCurationDetails,
    getPublicSong,
    getPublishReadiness,
    listCreatorSongs,
    listPublicSongs,
    publishSong,
    reportSong,
    toggleBookmark,
    unarchiveSong,
    unpublishSong,
    updateCurationDetails,
    updateSegmentLyrics,
    updateSong,
    uploadCoverImage,
    uploadSongAudio,
    uploadSongVideo,
};
