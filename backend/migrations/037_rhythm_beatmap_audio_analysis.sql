-- Owner: Shared
-- Feature area: Audio-synced rhythm beatmaps
-- Purpose: Adds AUDIO generation source and marks the song's natural original-pace difficulty tier

ALTER TABLE rhythm_beatmaps
  ADD COLUMN IF NOT EXISTS is_original_pace BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE rhythm_beatmaps
  DROP CONSTRAINT IF EXISTS rhythm_beatmaps_generation_source_check;

ALTER TABLE rhythm_beatmaps
  ADD CONSTRAINT rhythm_beatmaps_generation_source_check
  CHECK (generation_source IN ('AUDIO', 'AI', 'FALLBACK', 'MANUAL'));
