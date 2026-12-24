-- Owner: Htet Aung
-- Feature area: Open House Instant-Replay Demo Scenarios
-- Purpose: Stores frozen snapshots of completed songs and Shades Assistant presets for instant live replay

CREATE TABLE IF NOT EXISTS public.demo_scenarios (
    id UUID PRIMARY KEY,
    creator_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    trigger_url TEXT NOT NULL,
    normalized_trigger_url TEXT NOT NULL,
    source_song_id UUID NULL REFERENCES public.songs(id) ON DELETE SET NULL,
    active_song_id UUID NULL REFERENCES public.songs(id) ON DELETE SET NULL,
    active_job_id UUID NULL REFERENCES public.generation_jobs(id) ON DELETE SET NULL,
    snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    assistant_presets JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS demo_scenarios_normalized_trigger_url_uidx
    ON public.demo_scenarios (normalized_trigger_url);
CREATE INDEX IF NOT EXISTS demo_scenarios_creator_id_idx
    ON public.demo_scenarios (creator_id);
CREATE INDEX IF NOT EXISTS demo_scenarios_active_song_id_idx
    ON public.demo_scenarios (active_song_id)
    WHERE active_song_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS demo_scenarios_active_job_id_idx
    ON public.demo_scenarios (active_job_id)
    WHERE active_job_id IS NOT NULL;

ALTER TABLE public.demo_scenarios ENABLE ROW LEVEL SECURITY;
