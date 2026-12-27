/**
 * Owner: Ferlyn
 * Feature: Song Lifecycle & Publishing
 * Shared Integration: Htet Aung
 */

const fs = require('fs');
const path = require('path');

process.env.DATABASE_URL = '';
const testDatabasePath = path.join(__dirname, 'song-lifecycle.test.sqlite');
process.env.DB_STORAGE = testDatabasePath;

const request = require('supertest');
const app = require('../server');
const { sequelize, GeneratedFrame, GenerationJob, Instrument, SceneSegment, Song, TriviaQuestion, User, UserProfile } = require('../models');
const { completeGeneration, failGeneration, usePlaceholderVideo } = require('../controllers/generationController');
const { createToken, hashPassword } = require('../services/authService');
const aiStorageService = require('../services/aiStorageService');
const audioExtractionService = require('../services/audioExtractionService');
const cloudinaryService = require('../services/cloudinaryService');

let creator;
let creatorToken;
let otherCreator;
let otherToken;

const completeSong = {
    artist: 'Test Artist',
    audioUrl: 'https://media.example/audio.mp3',
    coverImageUrl: 'https://media.example/cover.jpg',
    description: 'A complete cultural description.',
    languages: ['English'],
    rawLyrics: 'Complete lyrics',
    theme: 'Heritage',
    title: 'Complete Song',
    videoUrl: 'https://media.example/temporary-placeholder.mp4',
};

beforeAll(async () => {
    await sequelize.sync({ force: true });
    creator = await User.create({
        email: 'song-creator@example.com', name: 'Song Creator',
        passwordHash: hashPassword('password123'), role: 'CREATOR',
    });
    await UserProfile.create({
        avatarUrl: 'https://media.example/creator-avatar.jpg',
        displayName: 'Song Experience Studio',
        userId: creator.id,
    });
    otherCreator = await User.create({
        email: 'other-creator@example.com', name: 'Other Creator',
        passwordHash: hashPassword('password123'), role: 'CREATOR',
    });
    creatorToken = createToken(creator);
    otherToken = createToken(otherCreator);
});

beforeEach(async () => {
    await GeneratedFrame.destroy({ where: {} });
    await SceneSegment.destroy({ where: {} });
    await GenerationJob.destroy({ where: {} });
    await Song.destroy({ where: {} });
});

afterAll(async () => {
    await sequelize.close();
    if (fs.existsSync(testDatabasePath)) fs.unlinkSync(testDatabasePath);
});

function auth(token) { return { Authorization: `Bearer ${token}` }; }

test('malformed public song IDs return 400 before querying songs', async () => {
    const songLookup = jest.spyOn(Song, 'findOne');
    const response = await request(app).get('/api/songs/song-1');

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Song ID must be a valid UUID.');
    expect(songLookup).not.toHaveBeenCalled();
    songLookup.mockRestore();
});

test('valid missing song UUIDs return 404 after querying songs', async () => {
    const songLookup = jest.spyOn(Song, 'findOne');
    const response = await request(app).get('/api/songs/11111111-1111-4111-8111-111111111111');

    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Song not found.');
    expect(songLookup).toHaveBeenCalled();
    songLookup.mockRestore();
});

test('malformed nested beatmap song IDs return 400 before querying songs', async () => {
    const songLookup = jest.spyOn(Song, 'findByPk');
    const response = await request(app).get('/api/songs/song-1/beatmaps');

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Song ID must be a valid UUID.');
    expect(songLookup).not.toHaveBeenCalled();
    songLookup.mockRestore();
});

test.each(['DRAFT', 'READY'])('%s songs are not publicly visible', async (status) => {
    const song = await Song.create({ creatorId: creator.id, status, title: `${status} Song` });
    const list = await request(app).get('/api/songs');
    const detail = await request(app).get(`/api/songs/${song.id}`);
    expect(list.status).toBe(200);
    expect(list.body.songs).toHaveLength(0);
    expect(detail.status).toBe(404);
});

test('generation completion marks the job COMPLETED and song READY without publishing', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'GENERATING' });
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' });
    await completeGeneration(job.id);
    await Promise.all([song.reload(), job.reload()]);
    expect(job.status).toBe('COMPLETED');
    expect(job.completedAt).toBeTruthy();
    expect(song.status).toBe('READY');
    expect(song.publishedDate).toBeNull();
    expect((await request(app).get(`/api/songs/${song.id}`)).status).toBe(404);
});

test('publish readiness repairs a completed video generation left in GENERATING', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'GENERATING' });
    await GenerationJob.create({ songId: song.id, status: 'COMPLETED', completedAt: new Date() });

    const response = await request(app)
        .get(`/api/songs/${song.id}/readiness`).set(auth(creatorToken));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ generationStatus: 'COMPLETED', ready: true, songStatus: 'READY' });
    await song.reload();
    expect(song.status).toBe('READY');
    expect(song.publishedDate).toBeNull();
});

test('publish fails and reports missing required data', async () => {
    const song = await Song.create({ creatorId: creator.id, status: 'READY', title: 'Incomplete' });
    await GenerationJob.create({ songId: song.id, status: 'COMPLETED' });
    const response = await request(app)
        .put(`/api/songs/${song.id}/publish`).set(auth(creatorToken));
    expect(response.status).toBe(400);
    expect(response.body.missing).toEqual(expect.arrayContaining([
        'artist', 'description', 'theme', 'languages', 'rawLyrics',
        'coverImageUrl', 'audioUrl', 'videoUrl',
    ]));
    await song.reload();
    expect(song.status).toBe('READY');
});

test('publish succeeds for an owned READY song with complete media', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'READY' });
    await GenerationJob.create({ songId: song.id, status: 'COMPLETED' });
    const response = await request(app)
        .put(`/api/songs/${song.id}/publish`).set(auth(creatorToken));
    expect(response.status).toBe(200);
    expect(response.body.song.status).toBe('PUBLISHED');
    expect(response.body.song.publishedDate).toBeTruthy();
    const publicSongs = (await request(app).get('/api/songs')).body.songs;
    expect(publicSongs.map((item) => item.id)).toContain(song.id);
    expect(publicSongs.find((item) => item.id === song.id).creator).toEqual({
        avatarUrl: 'https://media.example/creator-avatar.jpg',
        displayName: 'Song Experience Studio',
        id: creator.id,
    });
});

test('a complete archived song with an uploaded video can be published directly', async () => {
    const song = await Song.create({
        ...completeSong, creatorId: creator.id, publishedDate: null, status: 'ARCHIVED',
    });

    const response = await request(app)
        .put(`/api/songs/${song.id}/publish`).set(auth(creatorToken));

    expect(response.status).toBe(200);
    expect(response.body.song.status).toBe('PUBLISHED');
    expect(response.body.song.publishedDate).toBeTruthy();
});

test('another creator cannot edit or publish a song they do not own', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'READY' });
    await GenerationJob.create({ songId: song.id, status: 'COMPLETED' });
    const edit = await request(app)
        .put(`/api/songs/${song.id}/metadata`).set(auth(otherToken)).send({ title: 'Stolen' });
    const publish = await request(app)
        .put(`/api/songs/${song.id}/publish`).set(auth(otherToken));
    expect(edit.status).toBe(404);
    expect(publish.status).toBe(404);
    await song.reload();
    expect(song.title).toBe('Complete Song');
    expect(song.status).toBe('READY');
});

test('creator language selections remain editable and persisted while a song is generating', async () => {
    const song = await Song.create({
        ...completeSong, creatorId: creator.id, languages: [], status: 'GENERATING', videoUrl: null,
    });

    const response = await request(app)
        .put(`/api/songs/${song.id}/metadata`).set(auth(creatorToken))
        .send({ languages: ['English', 'Malay'], otherLanguages: ['Hokkien'] });

    expect(response.status).toBe(200);
    expect(response.body.song).toMatchObject({
        languages: ['English', 'Malay'], otherLanguages: ['Hokkien'], status: 'GENERATING',
    });
    await song.reload();
    expect(song.languages).toEqual(['English', 'Malay']);
    expect(song.otherLanguages).toEqual(['Hokkien']);
});

test('unpublish returns a song to READY and removes it from public responses', async () => {
    const song = await Song.create({
        ...completeSong, creatorId: creator.id, status: 'PUBLISHED', publishedDate: new Date(),
    });
    expect((await request(app).get(`/api/songs/${song.id}`)).status).toBe(200);
    const response = await request(app)
        .put(`/api/songs/${song.id}/unpublish`).set(auth(creatorToken));
    expect(response.status).toBe(200);
    expect(response.body.song.status).toBe('READY');
    expect(response.body.song.publishedDate).toBeNull();
    expect((await request(app).get(`/api/songs/${song.id}`)).status).toBe(404);
});

test('creator song endpoints return only that creator\'s songs across all lifecycle states', async () => {
    for (const status of ['DRAFT', 'GENERATING', 'READY', 'PUBLISHED', 'ARCHIVED']) {
        await Song.create({ creatorId: creator.id, status, title: status });
    }
    await Song.create({ creatorId: otherCreator.id, status: 'DRAFT', title: 'Other' });
    const response = await request(app).get('/api/songs/creator').set(auth(creatorToken));
    expect(response.status).toBe(200);
    expect(response.body.songs).toHaveLength(5);
    expect(new Set(response.body.songs.map((song) => song.status))).toEqual(
        new Set(['DRAFT', 'GENERATING', 'READY', 'PUBLISHED', 'ARCHIVED'])
    );
    expect(response.body.songs.every((song) => song.creatorId === creator.id)).toBe(true);
});

test('saving a draft with a YouTube link does not extract or upload audio', async () => {
    const extract = jest.spyOn(audioExtractionService, 'extractAudioFromYouTube');
    const upload = jest.spyOn(aiStorageService, 'uploadAudioStream');

    const response = await request(app)
        .post('/api/songs')
        .set(auth(creatorToken))
        .send({
            sourceYoutubeUrl: 'https://www.youtube.com/watch?v=GaMS0F0_xMI',
            title: 'YouTube Draft',
        });

    expect(response.status).toBe(201);
    expect(response.body.song).toMatchObject({
        sourceYoutubeUrl: 'https://www.youtube.com/watch?v=GaMS0F0_xMI',
        status: 'DRAFT',
        title: 'YouTube Draft',
    });
    expect(response.body.song.audioUrl).toBeFalsy();
    expect(extract).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();

    extract.mockRestore();
    upload.mockRestore();
});

test('creator can upload and replace an owned cover image while another creator cannot', async () => {
    const song = await Song.create({ creatorId: creator.id, status: 'DRAFT', title: 'Cover Test' });
    const upload = jest.spyOn(cloudinaryService, 'uploadImageBuffer')
        .mockResolvedValueOnce({ public_id: 'covers/first', secure_url: 'https://media.example/first.jpg' })
        .mockResolvedValueOnce({ public_id: 'covers/second', secure_url: 'https://media.example/second.jpg' });
    const remove = jest.spyOn(cloudinaryService, 'deleteImage').mockResolvedValue({ deleted: true });

    const forbidden = await request(app)
        .post(`/api/songs/${song.id}/cover`).set(auth(otherToken))
        .attach('coverImage', Buffer.from('image'), { contentType: 'image/png', filename: 'cover.png' });
    expect(forbidden.status).toBe(404);
    expect(upload).not.toHaveBeenCalled();

    const first = await request(app)
        .post(`/api/songs/${song.id}/cover`).set(auth(creatorToken))
        .attach('coverImage', Buffer.from('first'), { contentType: 'image/png', filename: 'first.png' });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
        coverImagePublicId: 'covers/first', coverImageUrl: 'https://media.example/first.jpg',
    });

    const second = await request(app)
        .post(`/api/songs/${song.id}/cover`).set(auth(creatorToken))
        .attach('coverImage', Buffer.from('second'), { contentType: 'image/jpeg', filename: 'second.jpg' });
    expect(second.status).toBe(200);
    expect(second.body.coverImagePublicId).toBe('covers/second');
    expect(remove).toHaveBeenCalledWith('covers/first');
    upload.mockRestore();
    remove.mockRestore();
});

test('creator can use an MP4 song-media upload as the finished video and publish it', async () => {
    const { videoUrl, ...songWithoutVideo } = completeSong;
    expect(videoUrl).toBeTruthy();
    const song = await Song.create({ ...songWithoutVideo, creatorId: creator.id, status: 'GENERATING' });
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' });
    const upload = jest.spyOn(aiStorageService, 'uploadAudioStream').mockResolvedValue({
        audioPublicId: 'audio/source-video',
        audioUrl: 'https://media.example/source-video.mp4',
        duration: 42,
    });

    const response = await request(app)
        .post(`/api/songs/${song.id}/audio`).set(auth(creatorToken))
        .attach('audioFile', Buffer.from('mock mp4 content'), { contentType: 'video/mp4', filename: 'source.mp4' });

    expect(response.status).toBe(200);
    expect(upload).toHaveBeenCalledWith(expect.any(Buffer));
    expect(response.body.song).toMatchObject({
        audioFileName: 'source.mp4',
        audioPublicId: 'audio/source-video',
        audioUrl: 'https://media.example/source-video.mp4',
        durationSecs: 42,
        status: 'READY',
        videoPublicId: 'audio/source-video',
        videoUrl: 'https://media.example/source-video.mp4',
    });
    await job.reload();
    expect(job.status).toBe('FAILED');
    const readiness = await request(app).get(`/api/songs/${song.id}/readiness`).set(auth(creatorToken));
    expect(readiness.body).toMatchObject({ missing: [], ready: true, songStatus: 'READY' });
    expect((await request(app).put(`/api/songs/${song.id}/publish`).set(auth(creatorToken))).status).toBe(200);
    upload.mockRestore();
});

test('publish readiness recognizes a previously saved MP4 song-media upload', async () => {
    const song = await Song.create({
        ...completeSong,
        audioFileName: 'previous-upload.mp4',
        audioPublicId: 'audio/previous-upload',
        audioUrl: 'https://media.example/previous-upload.mp4',
        creatorId: creator.id,
        status: 'GENERATING',
        videoUrl: null,
    });
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' });

    const readiness = await request(app).get(`/api/songs/${song.id}/readiness`).set(auth(creatorToken));

    expect(readiness.body).toMatchObject({ missing: [], ready: true, songStatus: 'READY' });
    await Promise.all([song.reload(), job.reload()]);
    expect(song.videoUrl).toBe(song.audioUrl);
    expect(job.status).toBe('FAILED');
});

test('creator can upload a final MP4 video and publish without an AI generation job', async () => {
    const { videoUrl, ...songWithoutVideo } = completeSong;
    expect(videoUrl).toBeTruthy();
    const song = await Song.create({ ...songWithoutVideo, creatorId: creator.id, status: 'DRAFT' });
    const upload = jest.spyOn(aiStorageService, 'uploadVideoStream').mockResolvedValue({
        duration: 42,
        videoPublicId: 'uploaded-videos/final',
        videoUrl: 'https://media.example/final.mp4',
    });

    const response = await request(app)
        .post(`/api/songs/${song.id}/video`).set(auth(creatorToken))
        .attach('videoFile', Buffer.from('mock final video'), { contentType: 'video/mp4', filename: 'final.mp4' });

    expect(response.status).toBe(200);
    expect(response.body.song).toMatchObject({
        durationSecs: 42, status: 'READY', videoPublicId: 'uploaded-videos/final', videoUrl: 'https://media.example/final.mp4',
    });
    expect(await GenerationJob.count({ where: { songId: song.id } })).toBe(0);
    const readiness = await request(app).get(`/api/songs/${song.id}/readiness`).set(auth(creatorToken));
    expect(readiness.body).toMatchObject({ missing: [], ready: true, songStatus: 'READY' });
    expect((await request(app).put(`/api/songs/${song.id}/publish`).set(auth(creatorToken))).status).toBe(200);
    const publishedReadiness = await request(app).get(`/api/songs/${song.id}/readiness`).set(auth(creatorToken));
    expect(publishedReadiness.body).toMatchObject({ missing: [], ready: true, songStatus: 'PUBLISHED' });
    upload.mockRestore();
});

test('a standalone MP4 upload supplies playable audio and duration metadata for beatmaps', async () => {
    const song = await Song.create({ creatorId: creator.id, status: 'DRAFT', title: 'Standalone MP4' });
    const upload = jest.spyOn(aiStorageService, 'uploadVideoStream').mockResolvedValue({
        duration: 73,
        videoPublicId: 'uploaded-videos/standalone',
        videoUrl: 'https://media.example/standalone.mp4',
    });

    const response = await request(app)
        .post(`/api/songs/${song.id}/video`).set(auth(creatorToken))
        .attach('videoFile', Buffer.from('standalone video'), { contentType: 'video/mp4', filename: 'standalone.mp4' });

    expect(response.status).toBe(200);
    expect(response.body.song).toMatchObject({
        audioFileName: 'standalone.mp4',
        audioPublicId: 'uploaded-videos/standalone',
        audioUrl: 'https://media.example/standalone.mp4',
        durationSecs: 73,
        status: 'READY',
        videoPublicId: 'uploaded-videos/standalone',
        videoUrl: 'https://media.example/standalone.mp4',
    });
    const beatmap = await request(app)
        .post(`/api/songs/${song.id}/beatmaps/generate`).set(auth(creatorToken))
        .send({ difficulty: 'MEDIUM', mode: 'BASIC' });
    expect(beatmap.status).toBe(201);
    expect(beatmap.body.beatmap).toMatchObject({ difficulty: 'MEDIUM', durationMs: 73000 });
    upload.mockRestore();
});

test('generation start uses an existing Song id and creates no duplicate Song row', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'DRAFT' });
    const before = await Song.count();
    const response = await request(app)
        .post('/api/generation/start').set(auth(creatorToken)).send({ songId: song.id });
    expect(response.status).toBe(202);
    expect(response.body.data.songId).toBe(song.id);
    expect(await Song.count()).toBe(before);
    await song.reload();
    expect(song.status).toBe('GENERATING');
});

test('generation start rejects a non-demo YouTube playlist URL before creating a job', async () => {
    const song = await Song.create({
        creatorId: creator.id,
        rawLyrics: 'Test lyrics',
        sourceYoutubeUrl: 'https://www.youtube.com/playlist?list=PL123456',
        status: 'DRAFT',
        title: 'Playlist Track',
    });

    const response = await request(app)
        .post('/api/generation/start').set(auth(creatorToken)).send({ songId: song.id });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/playlists are not supported/i);
    expect(await GenerationJob.count({ where: { songId: song.id } })).toBe(0);
    await song.reload();
    expect(song.status).toBe('DRAFT');
});

test('duplicate active generation jobs are rejected and retry is allowed only after failure', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'DRAFT' });
    const first = await request(app)
        .post('/api/generation/start').set(auth(creatorToken)).send({ songId: song.id });
    const duplicate = await request(app)
        .post('/api/generation/start').set(auth(creatorToken)).send({ songId: song.id });
    expect(first.status).toBe(202);
    expect(duplicate.status).toBe(409);
    expect(await GenerationJob.count({ where: { songId: song.id } })).toBe(1);

    await failGeneration(first.body.data.id, new Error('Provider unavailable'));
    const retry = await request(app)
        .post('/api/generation/start').set(auth(creatorToken)).send({ songId: song.id });
    expect(retry.status).toBe(202);
    expect(retry.body.data.songId).toBe(song.id);
    expect(await GenerationJob.count({ where: { songId: song.id } })).toBe(2);
    expect(await Song.count()).toBe(1);
});

test('another creator cannot start generation or view an owned generation job', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'DRAFT' });
    const job = await GenerationJob.create({ songId: song.id, status: 'QUEUED' });
    const start = await request(app)
        .post('/api/generation/start').set(auth(otherToken)).send({ songId: song.id });
    const detail = await request(app)
        .get(`/api/generation/${job.id}/status`).set(auth(otherToken));
    const list = await request(app).get('/api/generation').set(auth(otherToken));
    expect(start.status).toBe(404);
    expect(detail.status).toBe(404);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(0);
});

test('failed generation preserves the Song and permits a clean retry state', async () => {
    const song = await Song.create({ ...completeSong, videoUrl: null, creatorId: creator.id, status: 'GENERATING' });
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' });
    await failGeneration(job.id, new Error('Frame provider failed'));
    await Promise.all([song.reload(), job.reload()]);
    expect(job.status).toBe('FAILED');
    expect(job.errorMessage).toBe('Frame provider failed');
    expect(song.status).toBe('DRAFT');
    expect(await Song.findByPk(song.id)).not.toBeNull();
});

test('configured placeholder completion stores temporary video data, sets READY, and never publishes', async () => {
    const previous = process.env.PLACEHOLDER_VIDEO_URL;
    process.env.PLACEHOLDER_VIDEO_URL = 'https://media.example/temporary-generation.mp4';
    const song = await Song.create({ ...completeSong, videoUrl: null, creatorId: creator.id, status: 'GENERATING' });
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' });
    await usePlaceholderVideo(song.id);
    await completeGeneration(job.id);
    await Promise.all([song.reload(), job.reload()]);
    expect(job.status).toBe('COMPLETED');
    expect(song.videoUrl).toBe('https://media.example/temporary-generation.mp4');
    expect(song.videoPublicId).toBeNull();
    expect(song.status).toBe('READY');
    expect(song.publishedDate).toBeNull();
    if (previous === undefined) delete process.env.PLACEHOLDER_VIDEO_URL;
    else process.env.PLACEHOLDER_VIDEO_URL = previous;
});

test('creator dashboard summary returns correct scoped lifecycle counts and recent activity', async () => {
    for (const status of ['DRAFT', 'GENERATING', 'READY', 'PUBLISHED', 'ARCHIVED']) {
        await Song.create({ creatorId: creator.id, status, title: `${status} owned` });
    }
    const otherSong = await Song.create({ creatorId: otherCreator.id, status: 'PUBLISHED', title: 'Other creator' });
    await GenerationJob.create({ songId: otherSong.id, status: 'COMPLETED' });
    const owned = await Song.findOne({ where: { creatorId: creator.id, status: 'GENERATING' } });
    await GenerationJob.create({ songId: owned.id, status: 'PROCESSING' });

    const response = await request(app)
        .get('/api/songs/creator/dashboard/summary').set(auth(creatorToken));
    expect(response.status).toBe(200);
    expect(response.body.counts).toEqual({
        total: 5, DRAFT: 1, GENERATING: 1, READY: 1, PUBLISHED: 1, ARCHIVED: 1,
    });
    expect(response.body.recentSongs).toHaveLength(5);
    expect(response.body.recentSongs.every((song) => song.creatorId === creator.id)).toBe(true);
    expect(response.body.generationJobs).toHaveLength(1);
    expect(response.body.generationJobs[0].song.title).toBe('GENERATING owned');
    expect(response.body.playAnalyticsAvailable).toBe(false);
});

test('archive enforces ownership, removes public visibility, and appears in creator refresh', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'PUBLISHED', publishedDate: new Date() });
    const forbidden = await request(app).put(`/api/songs/${song.id}/archive`).set(auth(otherToken));
    expect(forbidden.status).toBe(404);
    const archived = await request(app).put(`/api/songs/${song.id}/archive`).set(auth(creatorToken));
    expect(archived.status).toBe(200);
    expect(archived.body.song).toMatchObject({ status: 'ARCHIVED', publishedDate: null });
    expect((await request(app).get(`/api/songs/${song.id}`)).status).toBe(404);
    const list = await request(app).get('/api/songs/creator').set(auth(creatorToken));
    expect(list.body.songs.find((item) => item.id === song.id).status).toBe('ARCHIVED');

    const forbiddenRestore = await request(app).put(`/api/songs/${song.id}/unarchive`).set(auth(otherToken));
    expect(forbiddenRestore.status).toBe(404);
    const restored = await request(app).put(`/api/songs/${song.id}/unarchive`).set(auth(creatorToken));
    expect(restored.status).toBe(200);
    expect(restored.body.song).toMatchObject({ status: 'READY', publishedDate: null });
});

test('unarchiving a song without a video restores it as a draft', async () => {
    const song = await Song.create({ creatorId: creator.id, status: 'ARCHIVED', title: 'Archived Draft' });

    const response = await request(app)
        .put(`/api/songs/${song.id}/unarchive`).set(auth(creatorToken));

    expect(response.status).toBe(200);
    expect(response.body.song.status).toBe('DRAFT');
});

test('delete enforces ownership, deletes the Song, and attempts all Cloudinary cleanup', async () => {
    const cleanup = jest.spyOn(cloudinaryService, 'deleteAsset').mockResolvedValue({ deleted: true });
    const song = await Song.create({
        ...completeSong, creatorId: creator.id, status: 'READY',
        audioPublicId: 'audio/id', coverImagePublicId: 'cover/id', videoPublicId: 'video/id',
    });
    const segment = await require('../models').SceneSegment.create({
        songId: song.id, startTime: 0, endTime: 5, visualPrompt: 'A scene',
    });
    await require('../models').GeneratedFrame.create({
        sceneSegmentId: segment.id, imageUrl: 'https://media.example/frame.jpg', cloudinaryId: 'frame/id',
    });
    const forbidden = await request(app).delete(`/api/songs/${song.id}`).set(auth(otherToken));
    expect(forbidden.status).toBe(404);
    expect(await Song.findByPk(song.id)).not.toBeNull();

    const deleted = await request(app).delete(`/api/songs/${song.id}`).set(auth(creatorToken));
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ deleted: true, id: song.id, cleanupFailures: 0 });
    expect(await Song.findByPk(song.id)).toBeNull();
    expect(cleanup).toHaveBeenCalledWith('cover/id', 'image');
    expect(cleanup).toHaveBeenCalledWith('audio/id', 'video');
    expect(cleanup).toHaveBeenCalledWith('video/id', 'video');
    expect(cleanup).toHaveBeenCalledWith('frame/id', 'image');
    cleanup.mockRestore();
});

test('creator list refresh reflects publish and unpublish mutations', async () => {
    const song = await Song.create({ ...completeSong, creatorId: creator.id, status: 'READY' });
    await GenerationJob.create({ songId: song.id, status: 'COMPLETED' });
    await request(app).put(`/api/songs/${song.id}/publish`).set(auth(creatorToken));
    let list = await request(app).get('/api/songs/creator').set(auth(creatorToken));
    expect(list.body.songs.find((item) => item.id === song.id).status).toBe('PUBLISHED');
    await request(app).put(`/api/songs/${song.id}/unpublish`).set(auth(creatorToken));
    list = await request(app).get('/api/songs/creator').set(auth(creatorToken));
    expect(list.body.songs.find((item) => item.id === song.id).status).toBe('READY');
});

test('public song search and filters return only matching published Songs with public metadata', async () => {
    const matching = await Song.create({
        ...completeSong, creatorId: creator.id, status: 'PUBLISHED', publishedDate: new Date(),
        languages: ['English', 'Malay'], moodTags: ['Hopeful'], theme: 'Community', title: 'River Home',
    });
    await Song.create({ ...completeSong, creatorId: creator.id, status: 'PUBLISHED', title: 'Different Song', languages: ['Tamil'], moodTags: ['Joyful'], theme: 'History' });
    await Song.create({ ...completeSong, creatorId: creator.id, status: 'READY', title: 'River Draft', languages: ['Malay'], moodTags: ['Hopeful'], theme: 'Community' });

    const response = await request(app).get('/api/songs').query({
        search: 'river', language: 'malay', mood: 'hopeful', theme: 'Community',
    });
    expect(response.status).toBe(200);
    expect(response.body.songs.map((song) => song.id)).toEqual([matching.id]);
    expect(response.body.songs[0]).toMatchObject({
        artist: 'Test Artist', coverImageUrl: completeSong.coverImageUrl,
        description: completeSong.description, languages: ['English', 'Malay'], theme: 'Community', title: 'River Home',
    });
});

test('public song detail includes linked instruments and trivia without changing stored records', async () => {
    const song = await Song.create({
        ...completeSong, creatorId: creator.id, status: 'PUBLISHED', publishedDate: new Date(),
    });
    const instrument = await Instrument.create({
        description: 'A linked instrument description.',
        imageUrl: 'https://media.example/instrument.jpg',
        name: 'Linked Instrument',
        origin: 'Singapore',
    });
    await song.addInstrument(instrument);
    const triviaQuestion = await TriviaQuestion.create({
        correctAnswer: 'Linked answer',
        options: ['Linked answer', 'Other answer'],
        prompt: 'Linked question?',
        songId: song.id,
    });

    const response = await request(app).get(`/api/songs/${song.id}`);

    expect(response.status).toBe(200);
    expect(response.body.song.instruments).toEqual([
        expect.objectContaining({
            description: 'A linked instrument description.',
            id: instrument.id,
            imageUrl: 'https://media.example/instrument.jpg',
            name: 'Linked Instrument',
            origin: 'Singapore',
        }),
    ]);
    expect(response.body.song.triviaQuestions).toEqual([
        expect.objectContaining({
            correctAnswer: 'Linked answer',
            id: triviaQuestion.id,
            options: ['Linked answer', 'Other answer'],
            prompt: 'Linked question?',
        }),
    ]);
    expect(await Instrument.count({ where: { id: instrument.id } })).toBe(1);
    expect(await TriviaQuestion.count({ where: { id: triviaQuestion.id } })).toBe(1);
});

test('single-song public and creator endpoints return ordered sceneFrames and omit sceneSegments', async () => {
    const song = await Song.create({
        ...completeSong,
        creatorId: creator.id,
        publishedDate: new Date(),
        status: 'PUBLISHED',
        videoPublicId: 'shades-of-sg/compiled-videos/export_job_1',
    });
    const lateSegment = await SceneSegment.create({
        endTime: 20,
        songId: song.id,
        startTime: 10,
        visualPrompt: 'Private prompt late',
    });
    const earlySegment = await SceneSegment.create({
        endTime: 10,
        songId: song.id,
        startTime: 0,
        visualPrompt: 'Private prompt early',
    });
    const frameLate = await GeneratedFrame.create({
        frameOrder: 0,
        imageUrl: 'https://media.example/frame-late.jpg',
        sceneSegmentId: lateSegment.id,
    });
    const frameEarlyB = await GeneratedFrame.create({
        frameOrder: 1,
        imageUrl: 'https://media.example/frame-early-b.jpg',
        sceneSegmentId: earlySegment.id,
    });
    const frameEarlyA = await GeneratedFrame.create({
        frameOrder: 0,
        imageUrl: 'https://media.example/frame-early-a.jpg',
        sceneSegmentId: earlySegment.id,
    });

    const expectedFrames = [
        {
            endTime: 5,
            id: frameEarlyA.id,
            imageUrl: 'https://media.example/frame-early-a.jpg',
            sceneSegmentId: earlySegment.id,
            startTime: 0,
        },
        {
            endTime: 10,
            id: frameEarlyB.id,
            imageUrl: 'https://media.example/frame-early-b.jpg',
            sceneSegmentId: earlySegment.id,
            startTime: 5,
        },
        {
            endTime: 20,
            id: frameLate.id,
            imageUrl: 'https://media.example/frame-late.jpg',
            sceneSegmentId: lateSegment.id,
            startTime: 10,
        },
    ];

    const publicRes = await request(app).get(`/api/songs/${song.id}`);
    expect(publicRes.status).toBe(200);
    expect(publicRes.body.song.sceneFrames).toEqual(expectedFrames);
    expect(publicRes.body.song.sceneSegments).toBeUndefined();

    const creatorRes = await request(app).get(`/api/songs/creator/${song.id}`).set(auth(creatorToken));
    expect(creatorRes.status).toBe(200);
    expect(creatorRes.body.song.sceneFrames).toEqual(expectedFrames);
    expect(creatorRes.body.song.sceneSegments).toBeUndefined();
});

test.each([
    ['uploaded-videos publicId', { videoPublicId: 'shades-of-sg/uploaded-videos/override', videoUrl: 'https://media.example/custom.mp4' }],
    ['videoUrl matching audioUrl', { videoPublicId: null, videoUrl: 'https://media.example/shared.mp4', audioUrl: 'https://media.example/shared.mp4' }],
])('single-song endpoints return empty sceneFrames when %s overrides generated visuals', async (_label, overrides) => {
    const song = await Song.create({
        ...completeSong,
        ...overrides,
        creatorId: creator.id,
        publishedDate: new Date(),
        status: 'PUBLISHED',
    });
    const segment = await SceneSegment.create({
        endTime: 10,
        songId: song.id,
        startTime: 0,
        visualPrompt: 'Stale generated scene',
    });
    await GeneratedFrame.create({
        frameOrder: 0,
        imageUrl: 'https://media.example/stale-frame.jpg',
        sceneSegmentId: segment.id,
    });

    const publicRes = await request(app).get(`/api/songs/${song.id}`);
    expect(publicRes.status).toBe(200);
    expect(publicRes.body.song.sceneFrames).toEqual([]);
    expect(publicRes.body.song.sceneSegments).toBeUndefined();

    const creatorRes = await request(app).get(`/api/songs/creator/${song.id}`).set(auth(creatorToken));
    expect(creatorRes.status).toBe(200);
    expect(creatorRes.body.song.sceneFrames).toEqual([]);
    expect(creatorRes.body.song.sceneSegments).toBeUndefined();
});
