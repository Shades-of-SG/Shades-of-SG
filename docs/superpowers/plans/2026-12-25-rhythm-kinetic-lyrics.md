# Rhythm Game Kinetic Lyrics & VFX Engine Implementation Plan

**Goal:** Add a live 60fps kinetic lyrics and Canvas 2D VFX stage behind the four Rhythm Game lanes (desktop downscroll & Holobox portrait upscroll), choreographed by an OpenAI Edit Director (`gpt-6-luna` / `gpt-6.1-terra`) with a Studio vibe picker and deterministic client fallback.

**Architecture:** Store validated v1 kinetic choreography JSON on `songs.rhythm_kinetic_lyrics` with a shared dual-seed FNV-1a `transcriptHash` staleness guard. Render 2D/layered-CSS-3D kinetic typography via `motion/react` and Canvas 2D VFX (`glass_shatter`, `invert_flash`, `camera_punch`, `spark_burst`, `shockwave`, ambient particles) behind calibrated translucent lanes using dual-clock sync (raw audio time for lyrics/VFX, beatmap time/hits for ambient pulse).

**Tech Stack:** React 19.2.6, Vite 8, `motion` (`motion/react`), Canvas 2D, Express 5, Sequelize, Postgres/SQLite, OpenAI (`gpt-6-luna` / `gpt-6.1-terra`).

**Spec:** `docs/superpowers/specs/2026-12-25-rhythm-kinetic-lyrics-design.md`

---

- [ ] **Task 1: Database Schema, Migration & Startup Sync**
  - Create `backend/migrations/035_rhythm_kinetic_lyrics.sql`
  - Add `rhythmKineticLyrics` field to `backend/models/Song.js`
  - Add `ensureSongKineticLyricsSchema` in `backend/services/schemaService.js` and invoke in `backend/server.js`
  - Add idempotency test in `backend/tests/schemaService.test.js`
- [ ] **Task 2: Backend AI Kinetic Lyrics Director (`kineticLyricsGenerator.js`)**
  - Implement constants, `computeTranscriptHash`, `normalizeVibe`, `tokenizeLineText`, `extractVocalLines`, `enforceVfxBudget`, `buildFallbackKineticScript`, `summarizeKineticLyrics`, `generateKineticLyrics`
  - Add comprehensive unit tests in `backend/tests/kineticLyrics.test.js`
- [ ] **Task 3: Backend Beatmap Routes, Controller, Preserve-on-Failure & Demo Scenarios**
  - Snapshot and restore `rhythmKineticLyrics` via `cloneDemoKineticLyrics` in `backend/services/demoScenarioService.js`
  - Add `POST /kinetic-lyrics/generate` route and update `listBeatmaps` & `generateAllBeatmaps` in `backend/routes/beatmaps.js` and `backend/controllers/beatmapController.js`
  - Add tests in `backend/tests/beatmaps.test.js` and `backend/tests/demoScenarios.test.js`
- [ ] **Task 4: Frontend Dependencies, Fonts, Song Plumbing & Client Kinetic Resolver**
  - Install `motion` in `frontend/` and add `Anton` + `Oswald` Google Fonts in `frontend/index.html`
  - Forward `transcriptionSegments` and `rhythmKineticLyrics` in `frontend/src/game/songDetailsApi.js`
  - Create `frontend/src/utils/kineticLyricsResolver.js` and unit tests
- [ ] **Task 5: Kinetic Lyric & Canvas VFX Stage Components + RhythmGame Integration**
  - Create `kineticLyrics.css`, `KineticVfxCanvas.jsx`, `KineticLyricStage.jsx`, `RhythmKineticStage.jsx`, and tests
  - Wire dual-clock sync, calibrated translucent lanes, judgement separation, and `Lyric FX: Full | Subtle | Off` toggle into `RhythmGame.jsx`, `App.css`, `holobox-9x16.css`, and `RhythmGame.test.jsx`
- [ ] **Task 6: Studio Vibe Picker & Kinetic Lyric FX Controls**
  - Add `getBeatmapOverview`, `generateKineticLyrics`, and vibe forwarding in `frontend/src/services/beatmapService.js`
  - Add Vibe Picker and Generate/Regenerate Lyric FX UI in `frontend/src/components/studio/RhythmBeatmapPanel.jsx` and `frontend/src/App.css`
  - Update tests in `beatmapService.test.js` and `RhythmBeatmapPanel.test.jsx`
- [ ] **Task 7: Full Verification & Clean Diff Audit**
  - Run backend Jest suite, backend lint, frontend Vitest suite, frontend lint, frontend build, and `git status --short`
