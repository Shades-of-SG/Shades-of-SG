const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const DemoScenario = sequelize.define('DemoScenario', {
    id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
    },
    creatorId: {
        type: DataTypes.UUID,
        allowNull: false,
        field: 'creator_id',
    },
    label: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    triggerUrl: {
        type: DataTypes.TEXT,
        allowNull: false,
        field: 'trigger_url',
    },
    normalizedTriggerUrl: {
        type: DataTypes.TEXT,
        allowNull: false,
        unique: true,
        field: 'normalized_trigger_url',
    },
    sourceSongId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'source_song_id',
    },
    activeSongId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'active_song_id',
    },
    activeJobId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'active_job_id',
    },
    snapshot: {
        type: DataTypes.JSON,
        allowNull: false,
        defaultValue: {},
    },
    assistantPresets: {
        type: DataTypes.JSON,
        allowNull: false,
        defaultValue: [],
        field: 'assistant_presets',
    },
}, {
    tableName: 'demo_scenarios',
    underscored: true,
});

module.exports = DemoScenario;
