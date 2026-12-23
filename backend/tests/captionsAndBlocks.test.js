/**
 * Offline unit + integration tests for the Captions, Atomic Blocks,
 * Chorus Propagation, Export, Reconciliation, and FFmpeg SRT Assembly fixes.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const http = require('http');

process.env.DATABASE_URL = '';
const testDatabasePath = path.join(__dirname, 'captions-and-blocks.test.sqlite');
process.env.DB_STORAGE = testDatabasePath;

const ffmpegPath = require('ffmpeg-static');
const request = require('supertest');
const app = require('../server');
const { sequelize, GenerationJob, SceneSegment, GeneratedFrame, Song, User } = require('../models');
const { createToken, hashPassword } = require('../services/authService');
const aiStorageService = require('../services/aiStorageService');
const { completeGeneration, runGenerationPipeline } = require('../controllers/generationController');
const { assembleVideo, optimizeImageUrlForAssembly } = require('../services/videoAssembler');
const {
  buildSrtFromSegments,
  formatSrtTime,
  normalizeBlocks,
  propagateChorusBlocks,
} = require('../utils/sceneBlocks');

let creator;
let creatorToken;

beforeAll(async () => {
  await sequelize.sync({ force: true });
  creator = await User.create({
    email: 'blocks-creator@example.com',
    name: 'Blocks Creator',
    passwordHash: hashPassword('password123'),
    role: 'CREATOR',
  });
  creatorToken = createToken(creator);
});

beforeEach(async () => {
  jest.restoreAllMocks();
  await GeneratedFrame.destroy({ where: {} });
  await SceneSegment.destroy({ where: {} });
  await GenerationJob.destroy({ where: {} });
  await Song.destroy({ where: {} });
});

afterAll(async () => {
  await sequelize.close();
  if (fs.existsSync(testDatabasePath)) fs.unlinkSync(testDatabasePath);
});

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

describe('sceneBlocks helpers', () => {
  test('normalizeBlocks parses JSON strings, maps start/end aliases, and sorts chronologically', () => {
    const raw = JSON.stringify([
      { start: 8.5, end: 11.2, lyrics: 'Second line' },
      { startTime: 4.0, endTime: 8.5, text: 'First line' },
    ]);

    const result = normalizeBlocks(raw, 4, 12);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ startTime: 4, endTime: 8.5, text: 'First line' });
    expect(result[1]).toMatchObject({ startTime: 8.5, endTime: 11.2, text: 'Second line' });
  });

  test('propagateChorusBlocks updates sibling text while preserving sibling timestamps', () => {
    const sibling = {
      id: 'seg-chorus-2',
      startTime: 105.0,
      endTime: 113.0,
      blocks: [
        { id: 'c2-b1', startTime: 105.0, endTime: 109.0, text: 'Old chorus line one' },
        { id: 'c2-b2', startTime: 109.0, endTime: 113.0, text: 'Old chorus line two' },
      ],
    };
    const sourceBlocks = [
      { id: 'c1-b1', startTime: 30.0, endTime: 34.0, text: 'Fixed chorus line one' },
      { id: 'c1-b2', startTime: 34.0, endTime: 38.0, text: 'Fixed chorus line two' },
    ];

    const propagated = propagateChorusBlocks(sibling, sourceBlocks, 'Fixed chorus line one\nFixed chorus line two');
    expect(propagated).toEqual([
      { id: 'c2-b1', startTime: 105.0, endTime: 109.0, text: 'Fixed chorus line one' },
      { id: 'c2-b2', startTime: 109.0, endTime: 113.0, text: 'Fixed chorus line two' },
    ]);
  });

  test('buildSrtFromSegments preserves intro delay, atomic blocks, instrumental gaps, and handles empty SRT', () => {
    expect(formatSrtTime(12.345)).toBe('00:00:12,345');

    const segments = [
      {
        id: 's1',
        startTime: 12.0,
        endTime: 18.0,
        lyrics: 'First verse line\nSecond verse line',
        blocks: [
          { id: 'b1', startTime: 12.0, endTime: 15.0, text: 'First verse line' },
          { id: 'b2', startTime: 15.0, endTime: 18.0, text: 'Second verse line' },
        ],
      },
      {
        id: 's2',
        startTime: 18.0,
        endTime: 26.0,
        lyrics: '[Instrumental Breakdown]',
        blocks: [],
      },
      {
        id: 's3',
        startTime: 26.0,
        endTime: 31.5,
        lyrics: 'Final refrain',
        blocks: [{ id: 'b3', startTime: 26.0, endTime: 31.5, text: 'Final refrain' }],
      },
    ];

    const srt = buildSrtFromSegments(segments, [], 32);
    expect(srt).toBe([
      '1\n00:00:12,000 --> 00:00:15,000\nFirst verse line',
      '2\n00:00:15,000 --> 00:00:18,000\nSecond verse line',
      '3\n00:00:26,000 --> 00:00:31,500\nFinal refrain',
    ].join('\n\n'));

    const instrumentalOnlySrt = buildSrtFromSegments([
      { id: 'inst', startTime: 0, endTime: 10, lyrics: '[Instrumental Breakdown]', blocks: [] },
    ]);
    expect(instrumentalOnlySrt).toBe('');
  });
});

describe('blocks and captions API lifecycle', () => {
  test('confirmScenes preserves atomic blocks and syncs Song.transcriptionSegments', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Confirm Blocks Song',
      audioUrl: 'https://media.example/audio.mp3',
      rawLyrics: 'Line one\nLine two',
      status: 'GENERATING',
      transcriptionSegments: [
        { id: 'w1', start: 2.0, end: 5.5, text: 'Line one' },
        { id: 'w2', start: 5.5, end: 9.0, text: 'Line two' },
      ],
    });
    const job = await GenerationJob.create({ songId: song.id, status: 'AWAITING_REVIEW' });

    const res = await request(app)
      .post(`/api/generation/${job.id}/confirm-scenes`)
      .set(auth(creatorToken))
      .send({
        scenes: [
          {
            start_time: 2.0,
            end_time: 9.0,
            lyrics: 'Edited one\nLine two',
            visual_prompt: 'Sunset over Marina Bay',
            blocks: [
              { id: 'w1', startTime: 2.0, endTime: 5.5, text: 'Edited one' },
              { id: 'w2', startTime: 5.5, endTime: 9.0, text: 'Line two' },
            ],
          },
        ],
        transcriptionSegments: [
          { id: 'w1', start: 2.0, end: 5.5, text: 'Edited one' },
          { id: 'w2', start: 5.5, end: 9.0, text: 'Line two' },
        ],
      });

    expect(res.status).toBe(200);
    const savedSegments = await SceneSegment.findAll({ where: { songId: song.id } });
    expect(savedSegments).toHaveLength(1);
    expect(savedSegments[0].blocks).toEqual([
      { id: 'w1', startTime: 2.0, endTime: 5.5, text: 'Edited one' },
      { id: 'w2', startTime: 5.5, endTime: 9.0, text: 'Line two' },
    ]);

    await song.reload();
    expect(song.transcriptionSegments).toHaveLength(2);
    expect(song.transcriptionSegments[0]).toMatchObject({ start: 2.0, end: 5.5, text: 'Edited one' });
  });

  test('confirmScenes preserves exact block-level word timestamps on SceneSegment.blocks and Song.transcriptionSegments', async () => {
    const partAWords = [
      { word: "you're", start: 0, end: 0.5 },
      { word: 'feeling', start: 0.5, end: 1.4 },
      { word: 'kind', start: 1.4, end: 2.1 },
      { word: 'of', start: 2.1, end: 2.6 },
      { word: 'down', start: 2.6, end: 3.54 },
    ];
    const partBWords = [
      { word: 'from', start: 3.54, end: 4.1 },
      { word: 'all', start: 4.1, end: 4.6 },
      { word: 'of', start: 4.6, end: 5.0 },
      { word: 'this', start: 5.0, end: 5.8 },
      { word: 'emotions', start: 5.8, end: 7.24 },
    ];

    const song = await Song.create({
      creatorId: creator.id,
      title: 'Word Timing Song',
      audioUrl: 'https://media.example/audio.mp3',
      rawLyrics: "you're feeling kind of down\nfrom all of this emotions",
      status: 'GENERATING',
      transcriptionSegments: [
        { id: 'b0_partA', start: 0, end: 3.54, text: "you're feeling kind of down", words: partAWords },
        { id: 'b0_partB', start: 3.54, end: 7.24, text: 'from all of this emotions', words: partBWords },
      ],
    });
    const job = await GenerationJob.create({ songId: song.id, status: 'AWAITING_REVIEW' });

    const res = await request(app)
      .post(`/api/generation/${job.id}/confirm-scenes`)
      .set(auth(creatorToken))
      .send({
        scenes: [
          {
            start_time: 0,
            end_time: 7.24,
            lyrics: "you're feeling kind of down\nfrom all of this emotions",
            visual_prompt: 'Rain-streaked HDB window at blue hour.',
            blocks: [
              { id: 'b0_partA', startTime: 0, endTime: 3.54, text: "you're feeling kind of down", words: partAWords },
              { id: 'b0_partB', startTime: 3.54, endTime: 7.24, text: 'from all of this emotions', words: partBWords },
            ],
          },
        ],
        transcriptionSegments: [
          { id: 'b0_partA', start: 0, end: 3.54, text: "you're feeling kind of down", words: partAWords },
          { id: 'b0_partB', start: 3.54, end: 7.24, text: 'from all of this emotions', words: partBWords },
        ],
      });

    expect(res.status).toBe(200);
    const savedSegments = await SceneSegment.findAll({ where: { songId: song.id } });
    expect(savedSegments[0].blocks[0].words).toEqual(partAWords);
    expect(savedSegments[0].blocks[1].words).toEqual(partBWords);

    await song.reload();
    expect(song.transcriptionSegments[0].words).toEqual(partAWords);
    expect(song.transcriptionSegments[1].words).toEqual(partBWords);

    const srt = buildSrtFromSegments(savedSegments, song.transcriptionSegments, 7.24);
    expect(srt).toContain('00:00:00,000 --> 00:00:03,540');
    expect(srt).toContain('00:00:03,540 --> 00:00:07,240');
  });

  test('updateSegmentLyrics persists edited blocks without wiping or reverting Whisper timestamps', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Lyrics Edit Song',
      audioUrl: 'https://media.example/audio.mp3',
      status: 'READY',
      transcriptionSegments: [
        { id: 'b1', start: 1.5, end: 4.2, text: 'Old lyric one' },
        { id: 'b2', start: 4.2, end: 8.1, text: 'Old lyric two' },
      ],
    });
    const seg = await SceneSegment.create({
      songId: song.id,
      startTime: 1.5,
      endTime: 8.1,
      lyrics: 'Old lyric one\nOld lyric two',
      visualPrompt: 'A lantern street',
      blocks: [
        { id: 'b1', startTime: 1.5, endTime: 4.2, text: 'Old lyric one' },
        { id: 'b2', startTime: 4.2, endTime: 8.1, text: 'Old lyric two' },
      ],
    });

    const res = await request(app)
      .put(`/api/songs/${song.id}/segment/${seg.id}`)
      .set(auth(creatorToken))
      .send({
        lyrics: 'Fixed lyric one\nOld lyric two',
        blocks: [
          { id: 'b1', startTime: 1.5, endTime: 4.2, text: 'Fixed lyric one' },
          { id: 'b2', startTime: 4.2, endTime: 8.1, text: 'Old lyric two' },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.transcriptionSegments).toHaveLength(2);
    expect(res.body.transcriptionSegments[0]).toMatchObject({
      id: 'b1',
      start: 1.5,
      end: 4.2,
      text: 'Fixed lyric one',
    });

    await seg.reload();
    await song.reload();
    expect(seg.blocks[0].text).toBe('Fixed lyric one');
    expect(song.transcriptionSegments[0].text).toBe('Fixed lyric one');
    expect(song.transcriptionSegments[1].start).toBe(4.2);
  });

  test('editFrameAdvanced skips image regeneration when prompt is unchanged and preserves chorus sibling timestamps', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Chorus Propagation Song',
      audioUrl: 'https://media.example/audio.mp3',
      status: 'READY',
    });

    const chorus1 = await SceneSegment.create({
      songId: song.id,
      startTime: 30.0,
      endTime: 38.0,
      lyrics: 'Stand up for Singapore\nDo your best',
      visualPrompt: 'Fireworks over skyline',
      blocks: [
        { id: 'c1-1', startTime: 30.0, endTime: 34.0, text: 'Stand up for Singapore' },
        { id: 'c1-2', startTime: 34.0, endTime: 38.0, text: 'Do your best' },
      ],
    });
    const chorus2 = await SceneSegment.create({
      songId: song.id,
      startTime: 100.0,
      endTime: 108.0,
      lyrics: 'Stand up for Singapore\nDo your best',
      visualPrompt: 'Fireworks over skyline',
      blocks: [
        { id: 'c2-1', startTime: 100.0, endTime: 104.0, text: 'Stand up for Singapore' },
        { id: 'c2-2', startTime: 104.0, endTime: 108.0, text: 'Do your best' },
      ],
    });
    await GeneratedFrame.create({ sceneSegmentId: chorus1.id, imageUrl: 'https://media.example/chorus.jpg', frameOrder: 0 });
    await GeneratedFrame.create({ sceneSegmentId: chorus2.id, imageUrl: 'https://media.example/chorus.jpg', frameOrder: 0 });

    const res = await request(app)
      .post(`/api/generation/frame/${chorus1.id}/edit-advanced`)
      .set(auth(creatorToken))
      .send({
        visualPrompt: 'Fireworks over skyline',
        lyrics: 'Stand up for Singapore!\nDo your very best',
        blocks: [
          { id: 'c1-1', startTime: 30.0, endTime: 34.0, text: 'Stand up for Singapore!' },
          { id: 'c1-2', startTime: 34.0, endTime: 38.0, text: 'Do your very best' },
        ],
        propagateToChorus: true,
      });

    expect(res.status).toBe(200);
    expect(res.body.updatedScenes).toHaveLength(2);
    expect(res.body.updatedScenes[0].imageUrl).toBe('https://media.example/chorus.jpg');

    await chorus2.reload();
    expect(chorus2.blocks).toEqual([
      { id: 'c2-1', startTime: 100.0, endTime: 104.0, text: 'Stand up for Singapore!' },
      { id: 'c2-2', startTime: 104.0, endTime: 108.0, text: 'Do your very best' },
    ]);

    expect(res.body.transcriptionSegments).toHaveLength(4);
    expect(res.body.transcriptionSegments[2]).toMatchObject({
      start: 100.0,
      end: 104.0,
      text: 'Stand up for Singapore!',
    });
  });

  test('completeGeneration picks cover image from GeneratedFrame and retry preserves <5s hook scenes', async () => {
    const song = await Song.create({
      creatorId: creator.id,
      title: 'Hook & Cover Song',
      audioUrl: 'https://media.example/audio.mp3',
      videoUrl: 'https://media.example/video.mp4',
      status: 'GENERATING',
      transcriptionSegments: [{ start: 0, end: 3.0, text: 'Short hook' }],
    });
    const seg = await SceneSegment.create({
      songId: song.id,
      startTime: 0,
      endTime: 3.0,
      lyrics: 'Short hook',
      visualPrompt: 'Creator-edited hook prompt',
      blocks: [{ id: 'h1', startTime: 0, endTime: 3.0, text: 'Short hook' }],
    });
    await GeneratedFrame.create({
      sceneSegmentId: seg.id,
      imageUrl: 'https://media.example/first-frame.jpg',
      frameOrder: 0,
    });
    const job = await GenerationJob.create({ songId: song.id, status: 'PROCESSING' });

    await completeGeneration(job.id);
    await song.reload();
    expect(song.coverImageUrl).toBe('https://media.example/first-frame.jpg');

    // Reset to PROCESSING to test Phase 2 retry preservation of <5s hook scene
    await song.update({ status: 'GENERATING' });
    await job.update({ status: 'PROCESSING' });
    await runGenerationPipeline(job.id);

    await job.reload();
    const segmentsAfterRetry = await SceneSegment.findAll({ where: { songId: song.id } });
    expect(job.status).toBe('AWAITING_REVIEW');
    expect(segmentsAfterRetry).toHaveLength(1);
    expect(segmentsAfterRetry[0].visualPrompt).toBe('Creator-edited hook prompt');
  });

  test('exportVideo with burnCaptions=true does not overwrite clean Song.videoUrl, and publish reconciles cleanly', async () => {
    const tempDir = path.join(__dirname, '..', 'storage', 'temp');
    fs.mkdirSync(tempDir, { recursive: true });
    const sampleImg = path.join(tempDir, 'test_sample_frame.jpg');
    const sampleWav = path.join(tempDir, 'test_sample_audio.wav');

    execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:d=1', '-frames:v', '1', '-update', '1', sampleImg]);
    execFileSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '1.5', sampleWav]);

    try {
      const song = await Song.create({
        creatorId: creator.id,
        title: 'Export & Reconcile Song',
        artist: 'SG Artist',
        description: 'Heritage song description',
        theme: 'Heritage',
        languages: ['English'],
        rawLyrics: 'Hello Singapore',
        coverImageUrl: 'https://media.example/cover.jpg',
        audioUrl: 'https://media.example/test-audio.wav',
        videoUrl: 'https://media.example/clean-video.mp4',
        durationSecs: 2,
        status: 'READY',
        transcriptionSegments: [{ id: 't1', start: 0.2, end: 1.3, text: 'Hello Singapore' }],
      });
      const seg = await SceneSegment.create({
        songId: song.id,
        startTime: 0,
        endTime: 1.5,
        lyrics: 'Hello Singapore',
        visualPrompt: 'Skyline',
        blocks: [{ id: 't1', startTime: 0.2, endTime: 1.3, text: 'Hello Singapore' }],
      });
      await GeneratedFrame.create({
        sceneSegmentId: seg.id,
        imageUrl: 'https://media.example/test-frame.jpg',
        frameOrder: 0,
      });
      const job = await GenerationJob.create({ songId: song.id, status: 'COMPLETED' });

      const uploadSpy = jest
        .spyOn(aiStorageService, 'uploadCompiledVideo')
        .mockImplementation(async (localFilePath) => {
          const stat = fs.statSync(localFilePath);
          expect(stat.size).toBeGreaterThan(1000);
          return 'https://media.example/exported.mp4';
        });

      const server = http.createServer((req, res) => {
        if (req.url.includes('audio')) {
          res.writeHead(200, { 'Content-Type': 'audio/wav' });
          fs.createReadStream(sampleWav).pipe(res);
        } else {
          res.writeHead(200, { 'Content-Type': 'image/jpeg' });
          fs.createReadStream(sampleImg).pipe(res);
        }
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();

      try {
        await song.update({ audioUrl: `http://127.0.0.1:${port}/audio.wav` });
        await GeneratedFrame.update(
          { imageUrl: `http://127.0.0.1:${port}/frame.jpg` },
          { where: { sceneSegmentId: seg.id } }
        );

        // 1. Export with burnCaptions: true -> returns compiled URL, MUST NOT overwrite clean Song.videoUrl
        uploadSpy.mockResolvedValueOnce('https://media.example/burned-captions.mp4');
        const burnedRes = await request(app)
          .post(`/api/generation/${job.id}/export`)
          .set(auth(creatorToken))
          .send({ burnCaptions: true });

        expect(burnedRes.status).toBe(200);
        expect(burnedRes.body.videoUrl).toBe('https://media.example/burned-captions.mp4');
        await song.reload();
        await job.reload();
        expect(song.videoUrl).toBe('https://media.example/clean-video.mp4');
        expect(job.status).toBe('COMPLETED');

        // 2. Simulate post-edit state (song.videoUrl = null) then publish -> reconcileCompletedGeneration re-assembles cleanly
        await song.update({ videoUrl: null });
        uploadSpy.mockResolvedValueOnce('https://media.example/reconciled-clean.mp4');
        const publishRes = await request(app)
          .put(`/api/songs/${song.id}/publish`)
          .set(auth(creatorToken));

        expect(publishRes.status).toBe(200);
        expect(publishRes.body.song.status).toBe('PUBLISHED');
        expect(publishRes.body.song.videoUrl).toBe('https://media.example/reconciled-clean.mp4');
        await job.reload();
        expect(job.status).toBe('COMPLETED');

        // 3. Verify assembleVideo also succeeds when burnCaptions: true on instrumental-only (empty SRT)
        await seg.update({ lyrics: '[Instrumental Breakdown]', blocks: [] });
        await song.update({ transcriptionSegments: [] });
        uploadSpy.mockResolvedValueOnce('https://media.example/empty-srt.mp4');
        const emptySrtResult = await assembleVideo(job.id, song.id, {
          burnCaptions: true,
          persistVideoUrl: false,
          allowCompleted: true,
          mutateJobStatus: false,
        });
        expect(emptySrtResult.videoUrl).toBe('https://media.example/empty-srt.mp4');
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      if (fs.existsSync(sampleImg)) fs.unlinkSync(sampleImg);
      if (fs.existsSync(sampleWav)) fs.unlinkSync(sampleWav);
    }
  });
});

describe('optimizeImageUrlForAssembly', () => {
  test('injects 720p JPEG Cloudinary transforms when absent and leaves other URLs untouched', () => {
    expect(
      optimizeImageUrlForAssembly('https://res.cloudinary.com/demo/image/upload/v123/shades-of-sg/frames/abc.png')
    ).toBe('https://res.cloudinary.com/demo/image/upload/w_960,h_540,c_fill,f_jpg,q_auto:good/v123/shades-of-sg/frames/abc.png');

    const alreadyTransformed = 'https://res.cloudinary.com/demo/image/upload/w_800,f_jpg/v123/shades-of-sg/frames/abc.png';
    expect(optimizeImageUrlForAssembly(alreadyTransformed)).toBe(alreadyTransformed);

    const localUrl = 'http://127.0.0.1:12345/frame.jpg';
    expect(optimizeImageUrlForAssembly(localUrl)).toBe(localUrl);
  });
});
