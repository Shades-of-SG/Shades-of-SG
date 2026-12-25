/**
 * Owner: Shared across the whole team
 * Feature: Database Schema Infrastructure
 */
const { Sequelize } = require('sequelize');
const {
    ensureGameScoreSchema,
    ensureGenerationJobSchema,
    ensureSceneSegmentSchema,
    ensureSongKineticLyricsSchema,
    ensureSongVideoAspectRatioSchema,
} = require('../services/schemaService');

let sequelize;

beforeEach(async () => {
    sequelize = new Sequelize({ dialect: 'sqlite', logging: false, storage: ':memory:' });
    await sequelize.query(`
        CREATE TABLE game_scores (
            id TEXT PRIMARY KEY,
            user_id TEXT,
            song_id TEXT NOT NULL,
            score INTEGER NOT NULL DEFAULT 0,
            accuracy DOUBLE,
            difficulty TEXT NOT NULL DEFAULT 'EASY',
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    `);
});

afterEach(async () => sequelize.close());

test('repairs a legacy game_scores table idempotently', async () => {
    await ensureGameScoreSchema(sequelize);
    await ensureGameScoreSchema(sequelize);

    const columns = await sequelize.getQueryInterface().describeTable('game_scores');
    const indexes = await sequelize.getQueryInterface().showIndex('game_scores');

    expect(columns.max_combo).toMatchObject({ allowNull: false });
    expect(columns.rank).toMatchObject({ allowNull: false });
    expect(columns.claim_id).toMatchObject({ allowNull: true });
    expect(indexes.map((index) => index.name)).toContain('game_scores_user_created_at_idx');
    expect(indexes.map((index) => index.name)).toContain('game_scores_claim_id_unique_idx');
});

test('repairs a legacy generation_jobs table idempotently', async () => {
    await sequelize.query(`
        CREATE TABLE generation_jobs (
            id TEXT PRIMARY KEY,
            song_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'QUEUED',
            error_message TEXT,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    `);

    await ensureGenerationJobSchema(sequelize);
    await ensureGenerationJobSchema(sequelize);

    const columns = await sequelize.getQueryInterface().describeTable('generation_jobs');
    expect(columns.started_at).toBeDefined();
    expect(columns.completed_at).toBeDefined();
});

test('repairs a legacy scene_segments table by adding blocks idempotently', async () => {
    await sequelize.query(`
        CREATE TABLE scene_segments (
            id TEXT PRIMARY KEY,
            song_id TEXT NOT NULL,
            start_time DOUBLE NOT NULL,
            end_time DOUBLE NOT NULL,
            lyrics TEXT,
            emotion TEXT,
            visual_prompt TEXT NOT NULL,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    `);

    await ensureSceneSegmentSchema(sequelize);
    await ensureSceneSegmentSchema(sequelize);

    const columns = await sequelize.getQueryInterface().describeTable('scene_segments');
    expect(columns.blocks).toBeDefined();
});

test('repairs a legacy songs table by adding rhythm_kinetic_lyrics idempotently', async () => {
    await sequelize.query(`
        CREATE TABLE songs (
            id TEXT PRIMARY KEY,
            creator_id TEXT NOT NULL,
            title TEXT NOT NULL,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    `);

    await ensureSongKineticLyricsSchema(sequelize);
    await ensureSongKineticLyricsSchema(sequelize);

    const columns = await sequelize.getQueryInterface().describeTable('songs');
    expect(columns.rhythm_kinetic_lyrics).toMatchObject({ allowNull: true });
});

test('repairs a legacy songs table by adding video_aspect_ratio idempotently', async () => {
    await sequelize.query(`
        CREATE TABLE songs (
            id TEXT PRIMARY KEY,
            creator_id TEXT NOT NULL,
            title TEXT NOT NULL,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
    `);

    await ensureSongVideoAspectRatioSchema(sequelize);
    await ensureSongVideoAspectRatioSchema(sequelize);

    const columns = await sequelize.getQueryInterface().describeTable('songs');
    expect(columns.video_aspect_ratio).toMatchObject({ allowNull: true });
});
