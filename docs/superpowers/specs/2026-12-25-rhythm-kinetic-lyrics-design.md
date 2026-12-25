# Rhythm Game Kinetic Lyrics & VFX Engine — Design Spec

**Date:** 2026-12-25
**Branch:** `OH_experiments`
**Status:** Draft — Pending User Approval

---

## 1. Intent & Why

Currently, playing the Rhythm Game (`/game/:songId`) displays a heavily dimmed (`rgba(0, 0, 0, 0.7)` overlay + stacked `0.80` and `0.48` lane fills), static 10fps FFmpeg slideshow video behind the four lanes. It feels flat and passive compared to osu! beatmap storyboards or TikTok / Nightcore kinetic lyric edits.

We want the Rhythm Game stage to feel alive and choreographed to the music — mixing:
- **Clean 2D kinetic edits** (centered tall condensed typography building word-by-word and shifting smoothly left as each word lands, plus crisp black/white polarity flashes on beat drops), and
- **High-impact punchy hero / translucent 3D metallic moments** (massive single words like `"WHY" → "ARE" → "YOU" → "MY" →` crimson `"CLARITY"`, translucent 3D beveled letters slamming in like `"RELENT" → "RELENTLESSLY"`, and climactic VFX bursts like a glass shatter on `"clarity"`),

layered over our existing AI image slideshow **without ever obscuring the rhythm notes**.

Display-sized (Holobox 1:1) image/video generation is intentionally deferred to a separate follow-up project so this work upgrades every existing song immediately.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- Deliver a locked 60fps live browser **Kinetic Lyrics & VFX Stage** in `frontend/src/components/RhythmGame.jsx`, working over both the AI music video slideshow and the Purple fallback background.
- Support both **Desktop (16:9 downscroll)** and **Holobox Portrait (9:16 top-60% upscroll)** cleanly with zero visual collisions against notes, receptor bars, or hit judgements.
- Place a creator **Lyric FX Vibe Picker** (`Auto (AI Picks)`, `Minimal TikTok`, `3D Metallic Edit`, `Nightcore Glow`) and **Generate / Regenerate Lyric FX** controls right inside Studio Step 3's **Rhythm Game** card (`frontend/src/components/studio/RhythmBeatmapPanel.jsx`), and auto-generate Lyric FX alongside **Generate All** beatmaps.
- Use `gpt-6-luna` (fallback `gpt-6.1-terra` via `backend/services/openaiJsonService.js`) strictly as an **Edit Director** outputting compact JSON cues referencing real transcript indices — never generating or rewriting lyrics.
- Work immediately on **all existing published songs** via a deterministic client fallback choreographer (handling both Whisper word-level timestamps and older line-only captions).
- Support all Shades of SG languages (**English, Mandarin, Malay, Tamil**) natively via DOM/CSS typography.
- Give players a persistent **`Lyric FX: Full | Subtle | Off`** toggle right in the game's Settings panel.

### Non-Goals
- Exporting or burning kinetic lyrics/VFX into downloadable FFmpeg `.mp4` videos.
- Adding Three.js / WebGL 3D mesh text (`<Text3D>`) or Remotion headless Chromium rendering.
- Changing AI frame/video generation aspect ratios (separate follow-up project).
- Building a manual per-word keyframe timeline editor in Studio (creators steer via the Vibe Picker, regenerate, and test immediately via the existing `Preview` button).

### Anti-Goals
- Notes becoming unreadable during `invert_flash`, giant hero words, or `glass_shatter` bursts.
- Frame drops or touch input lag on the 4K Holobox kiosk touchscreen.
- Breaking or muting audio via CORS-tainted Web Audio `createMediaElementSource` (ambient beat pulses must derive from `beatmap.notes` / `beatmap.bpm` / hits, never requiring `createMediaElementSource`).
- Hallucinated, misspelled, or stale lyrics (every word must come verbatim from the current `transcriptionSegments`).
- Breaking purely instrumental songs (must render ambient beat-reactive Nightcore particles gracefully with no empty lyric frame).

---

## 3. Technical Constraints

- **Frontend:** React 19.2.6 + Vite 8 (`frontend/package.json`), deployed on Vercel (`shades-of-sg-open-house`).
- **Backend:** Node 22 + Express 5 + Sequelize (`backend/package.json`, `--max-old-space-size=256`), deployed on Render.
- **Database:** Supabase Postgres (`Shades-of-SG-Open-House`) in production, SQLite in backend tests. Additive schema changes must be auto-ensured at startup in `backend/services/schemaService.js` + documented as an additive migration file (`backend/migrations/035_rhythm_kinetic_lyrics.sql`) so no manual migration step is needed.
- **AI Provider:** OpenAI only via `backend/services/openaiJsonService.js` (`gpt-6-luna` primary, `gpt-6.1-terra` fallback, `reasoning_effort: 'none'`).
- **Open House Demo Scenarios:** Frozen booth scenarios in `backend/services/demoScenarioService.js` must replay without surprise OpenAI latency during live booth demos.

---

## 4. Approaches Considered

1. **Selected — Approach 1: Curated DOM / Layered-CSS 3D (`motion`) Kinetic Lyrics + Canvas 2D VFX + AI Edit Director (`gpt-6-luna`) with Deterministic Auto-Fallback**
   - Uses `motion` (`motion/react`) for spring pop-ins and FLIP `layout` center-aligned word-by-word shift-left reflow, layered CSS 3D beveled/metallic extrusion for bold hero words, and a lightweight Canvas 2D VFX layer for glass shatter, sparks, shockwaves, and polarity flashes.
   - **Tradeoff:** 3D text uses crisp layered CSS extrusion + perspective tilt rather than true rotating WebGL meshes, in exchange for locked 60fps on the 4K Holobox, tiny bundle size, and effortless multilingual support (EN/ZH/MS/TA).
2. **Rejected — Approach 2: Real WebGL 3D (`three` + `@react-three/fiber` v9 + `@react-three/drei` `<Text3D>`)**
   - Heavy bundle (~500KB+) + WebGL GPU contention alongside the 2D rhythm canvas on 4K Holobox screens, and `<Text3D>` requires pre-converted typeface JSON files that break or bloat to megabytes for Mandarin and Tamil lyrics.
3. **Rejected — Approach 3: Pure Auto-Reactive Library Only (No AI Director)**
   - Zero AI cost, but cannot understand lyric meaning (cannot know that `"clarity"` should turn crimson and shatter glass while `"the"` shouldn't). Retained inside Approach 1 as the instant fallback for existing songs and error resilience.

---

## 5. Architecture & Detailed Design

### 5.1 Database & Persistence
- **Column:** Add nullable `rhythm_kinetic_lyrics` (`rhythmKineticLyrics`, `DataTypes.JSONB` on Postgres / `DataTypes.JSON` on SQLite) on `songs` (`backend/models/Song.js`).
  - Stored on `Song` (not `RhythmBeatmap`) because Easy, Medium, and Hard difficulties of a song share the same vocals and choreography.
- **Migration & Auto-Sync:**
  - Add `backend/migrations/035_rhythm_kinetic_lyrics.sql` (`ALTER TABLE songs ADD COLUMN IF NOT EXISTS rhythm_kinetic_lyrics JSONB;`).
  - Add `ensureSongKineticLyricsSchema(sequelize)` in `backend/services/schemaService.js` and invoke it during startup in `backend/server.js`.
- **Persistence & Failure Policy *(Builder Call)*:**
  - Uses a single live `songs.rhythm_kinetic_lyrics` column (matching `Song`'s existing `theme` / `videoUrl` / `aiSummary` model without adding a separate kinetic publish step).
  - **Preserve-on-failure guard:** If a song already has `source: 'AI'` choreography and a subsequent OpenAI call fails during regeneration or `Generate All`, **keep the existing `source: 'AI'` choreography intact** instead of overwriting it with `source: 'FALLBACK'`, and surface a clear non-fatal notice (`preservedExisting: true`). Only write `source: 'FALLBACK'` when no prior `source: 'AI'` script exists.
- **Demo Scenarios *(Builder Call)*:**
  - `backend/services/demoScenarioService.js`: snapshot `song.rhythmKineticLyrics` in `captureSongAsScenario`, and add `cloneDemoKineticLyrics(demoScenario, song)` mirroring `cloneDemoBeatmap`.
  - During `POST .../beatmaps/generate-all`, if an active demo scenario contains frozen `rhythmKineticLyrics`, clone it immediately with zero OpenAI call.
  - During standalone `POST .../beatmaps/kinetic-lyrics/generate`, clone the frozen snapshot when `vibe === 'auto'` or matches the snapshot's `vibe`; if the presenter deliberately selects a *different* vibe, call OpenAI live so the Vibe Picker stays interactive.

### 5.2 Kinetic Choreography JSON Schema (`song.rhythmKineticLyrics`)
```json
{
  "version": 1,
  "vibe": "auto",
  "resolvedVibe": "hero_3d_edit",
  "source": "AI",
  "transcriptHash": "a1b2c3d4e5f6...",
  "palette": {
    "primary": "#ffffff",
    "accent": "#ff2d55",
    "secondary": "#38bdf8",
    "particleColor": "#ff4d8d"
  },
  "ambientParticles": "embers",
  "generatedAt": "2026-12-25T06:00:00.000Z",
  "cues": [
    {
      "lineIndex": 0,
      "startMs": 12400,
      "endMs": 15200,
      "mode": "phrase_build",
      "font": "condensed",
      "lineVfx": null,
      "words": [
        { "text": "why", "startMs": 12400, "endMs": 12900, "emphasis": "normal", "color": null, "vfx": null },
        { "text": "clarity?", "startMs": 14100, "endMs": 15200, "emphasis": "climax", "color": "#ff2d55", "vfx": "glass_shatter" }
      ]
    }
  ]
}
```

**Controlled Enums (strictly validated on backend):**
- `vibe`: `'auto' | 'minimal_tiktok' | 'hero_3d_edit' | 'nightcore_glow'`
- `resolvedVibe`: `'minimal_tiktok' | 'hero_3d_edit' | 'nightcore_glow'`
- `source`: `'AI' | 'FALLBACK'`
- `mode`: `'phrase_build' | 'hero_word' | 'hero_3d' | 'glitch_cut' | 'karaoke_soft'`
- `font`: `'condensed' | 'impact' | 'editorial'`
- `emphasis`: `'normal' | 'accent' | 'climax'`
- `vfx` / `lineVfx`: `null | 'glass_shatter' | 'invert_flash' | 'camera_punch' | 'spark_burst' | 'shockwave'`
- `ambientParticles`: `'none' | 'embers' | 'stars' | 'rain_streaks' | 'petals'`

### 5.3 Transcript Staleness Guard *(Builder Call)*
- Compute a deterministic `transcriptHash` (normalized `startMs|endMs|text` over vocal lines) when generating `rhythmKineticLyrics` and store it inside the JSON payload.
- On the frontend (`kineticLyricsResolver.js`), recompute the same hash from `song.transcriptionSegments`. If the hashes mismatch (meaning lyrics were edited after kinetic generation), automatically fall back to fresh deterministic cues derived from the current `transcriptionSegments` so players **never** see outdated or misspelled lyrics.
- In `GET /api/songs/:songId/beatmaps`, include `isStale: boolean` inside the `kineticLyrics` summary so Studio displays a gentle *"Lyrics changed — regenerate Lyric FX to update AI effects"* notice.

### 5.4 AI Edit Director (`backend/services/kineticLyricsGenerator.js`)
1. **Input Preparation:**
   - Extract vocal lines from `song.transcriptionSegments` (fallback: `SceneSegment.blocks`, then `generateFallbackSegmentsFromLyrics(song.rawLyrics, song.durationSecs)`). Strip placeholder instrumental tags (`[Instrumental...]`).
   - If zero vocal lines exist (instrumental track), return a valid instrumental choreography object (`cues: []`, `ambientParticles: 'embers' | 'stars'`, `source: 'FALLBACK'`).
   - Resolve word-level timing for every line: use Whisper's `seg.words` (`{ word, start, end }`) when available; otherwise distribute `[startMs, endMs]` proportionally by character weight across tokens (handling CJK / non-space scripts cleanly by splitting short phrase/character chunks).
2. **LLM Call (`requestOpenAiJson`):**
   - Sends title, artist, theme, moodTags, requested `vibe`, optional `sectionRecommendations`, and indexed lines (`lineIndex`, `startMs`, `endMs`, indexed words `0..W-1`).
   - LLM outputs ONLY: `resolvedVibe`, `palette`, `ambientParticles`, and `directives[]` referencing `lineIndex` + `mode` + `font` + optional `lineVfx` + optional `wordOverrides: [{ wordIndex, emphasis, color, vfx }]`.
3. **Validation & Guardrails:**
   - Maps every directive onto exact verbatim words/timestamps from step 1 (zero hallucinated text).
   - Validates all enums and `#RRGGBB` hex colors.
   - Enforces a VFX pacing budget: minimum `1800ms` cooldown between heavy VFX (`glass_shatter`, `invert_flash`, `shockwave`) and a proportional cap (~18 heavy bursts per 3-minute song) so gameplay never becomes visual spam.
   - Vibe guidance:
     - `minimal_tiktok`: predominantly `phrase_build` + `condensed` font + crisp `invert_flash` on drops, selective `hero_word` on hooks.
     - `hero_3d_edit`: bold `hero_3d` + `hero_word` + `impact` font + metallic accent/climax words + `glass_shatter` / `camera_punch`.
     - `nightcore_glow`: energetic mix of `phrase_build` + `hero_word` + `glitch_cut` + bright `embers`/`stars` + `spark_burst`/`shockwave`.
     - `auto`: AI chooses the best `resolvedVibe` and varies modes across verse / pre-chorus / chorus / drop.

### 5.5 Backend Endpoints (`backend/routes/beatmaps.js` & `backend/controllers/beatmapController.js`)
- `POST /api/songs/:songId/beatmaps/kinetic-lyrics/generate` (`requireCreator`):
  - Body: `{ vibe?: 'auto' | 'minimal_tiktok' | 'hero_3d_edit' | 'nightcore_glow' }`
  - Generates kinetic choreography (respecting Demo Scenario & preserve-on-failure rules), saves to `song.rhythmKineticLyrics`, returns `{ kineticLyrics, summary, fallbackUsed, preservedExisting }`.
- `GET /api/songs/:songId/beatmaps` (`listBeatmaps`):
  - Keeps existing `{ beatmaps }` array unchanged; adds additive `kineticLyrics` summary (`{ vibe, resolvedVibe, source, cueCount, vfxCount, isStale, generatedAt } | null`).
- `POST /api/songs/:songId/beatmaps/generate-all`:
  - Accepts optional `{ mode, vibe = 'auto', generateKineticLyrics = true }`.
  - After generating the beatmaps, generates/updates `song.rhythmKineticLyrics` (non-fatal: failures never fail beatmap generation) and includes additive `kineticLyrics` summary in the response.

### 5.6 Frontend Architecture & Visual Readability

#### Dependencies & Fonts
- Install `motion` in `frontend/package.json` (`motion/react` for `AnimatePresence`, spring physics, and `layout` FLIP smooth word-by-word shift-left reflow).
- Add Google Fonts in `frontend/index.html`: `Oswald:wght@500;600;700` (Clip 1 tall condensed) and `Anton` (Clip 2 massive block display), paired with system CJK / Tamil / Malay fallbacks.

#### Data Plumbing & Client Fallback
- `frontend/src/game/songDetailsApi.js`: forward `transcriptionSegments` and `rhythmKineticLyrics`.
- `frontend/src/utils/kineticLyricsResolver.js`:
  - Uses `song.rhythmKineticLyrics` when valid and `transcriptHash` matches current `transcriptionSegments`.
  - Otherwise runs an instant deterministic choreographer over `song.transcriptionSegments` + `beatmap.notes` density (so every existing published song gets dynamic kinetic lyrics immediately).

#### Dual-Clock Sync *(Builder Call)*
- **Lyric cues & word VFX triggers** sync to **raw audio time** (`audioTimeRef.current = audioRef.current.currentTime * 1000`), staying locked to actual vocals across all difficulties and unaffected when a creator drags the per-difficulty Preview `offsetMs` slider.
- **Beat-reactive ambient particles & subtle background pulse** react to **note hits and `beatmap.bpm` / `songTimeRef.current`**, giving tactile rhythmic feedback without requiring Web Audio `createMediaElementSource`.

#### Layer Stack, Lane Translucency & Judgement Placement *(Builder Call)*
Inside `.rhythm-page`:
- `z-index: 0`: `.rhythm-background-video` (receives smooth ref-driven CSS transforms for `camera_punch` scale/shake and gentle beat pulse — lanes never shake).
- `z-index: 1`: `.rhythm-video-overlay` (`0.48` opacity in `Full`, `0.60` in `Subtle`, `0.70` in `Off`).
- `z-index: 2`: `<RhythmKineticStage />` (`pointer-events: none`, covers full `.rhythm-page` on desktop & Holobox portrait):
  - `KineticVfxCanvas`: single full-stage `<canvas>` driven by a shared RAF callback reading `audioTimeRef.current` directly (zero per-frame React re-renders). Renders `ambientParticles`, `glass_shatter` polygon shards (~850ms radial burst with specular edges + gravity + fade), `invert_flash` (brief 180–320ms polarity flash behind the lane glass), `spark_burst`, and `shockwave`. Pauses cleanly when `phase !== 'playing'` and resets on restart/seek backward.
  - `KineticLyricStage`: DOM overlay powered by `motion/react`. Only updates React state when `(activeCueIndex, activeWordIndex)` changes (~2–4x/sec). Implements `phrase_build`, `hero_word`, `hero_3d` (translucent layered-CSS 3D beveled metallic letters with perspective tilt + progressive chunk slam `RELENT`→`RELENTLESSLY`), `glitch_cut`, and `karaoke_soft`.
- `z-index: 3`: `.rhythm-shell` (stats, controls, and 4-lane `.canvas-stage`).
- **Effective Lane Opacity Fix (`drawGame()` in `RhythmGame.jsx`):**
  - Previously, `drawGame()` stacked a `0.80` base fill plus a `0.48` alternating per-lane coat (~90% opaque). We will calibrate base + lane-tint coats together so **total effective lane translucency** is:
    - `Full`: ~`0.56` total (e.g., base `0.42` + subtle alternating tint `0.24`/`0.16`) — translucent enough for giant lyrics and glass shatter to shine through while keeping bright neon notes razor-sharp even during `invert_flash`.
    - `Subtle`: ~`0.68` total.
    - `Off`: original unchanged (`0.80` + `0.48`).
- **Judgement vs. Lyric Focal Separation:**
  - **Desktop (16:9 downscroll, hit line `84%`):** anchor kinetic lyrics at **`32%` vertical** (upper-center focal stage) and move `.judgement` to **`66%`** (closer to the bottom hit line, matching osu!mania eye focus).
  - **Holobox Portrait (9:16 top-60% upscroll, hit line `16%`):** move `.judgement` to **`32%`** (near the top hit bar) and anchor kinetic lyrics at **`58%` vertical** (lower-center stage, totally clear of both hit bar and judgements).

#### Player Control & `Subtle` Mode Scope *(Builder Call)*
- In `RhythmGame.jsx`'s Settings panel directly below `Background`, add a **`Lyric FX`** segmented control: **`Full` | `Subtle` | `Off`** (persisted in `localStorage` under `rhythmLyricFxMode`; defaults to `subtle` if `prefers-reduced-motion: reduce`, else `full`).
- **`Subtle` mode behavior (vestibular-safe):**
  - Disables `invert_flash`, `camera_punch` (zoom/shake), `glitch_cut` jitter (downgrades to `phrase_build`/`karaoke_soft`), and flying `glass_shatter` shards (downgrades to a soft glow pulse).
  - Keeps clean kinetic typography at gentler opacity (`0.72`), darkened backdrop (`0.60` overlay + `0.68` effective lane glass), and slow sparse particles (or none under `prefers-reduced-motion: reduce`).
- **`Off` mode:** hides `<RhythmKineticStage />` entirely and restores original overlay/lane opacities.

#### Creator Controls (`RhythmBeatmapPanel.jsx`)
- Inside `RhythmBeatmapPanel.jsx` (Studio Step 3), add a **Kinetic Lyric FX** sub-section:
  - 4-option **Vibe Picker**: `Auto (AI Picks)`, `Minimal TikTok`, `3D Metallic Edit`, `Nightcore Glow`.
  - **Generate Lyric FX** / **Regenerate Lyric FX** button (`POST /api/songs/:songId/beatmaps/kinetic-lyrics/generate`).
  - Status line showing current choreography (`AI · 3D Metallic Edit · 38 cues · 9 VFX`, stale warning if lyrics changed, or `Auto fallback active`).
  - Clicking **Generate All** passes the currently selected vibe so beatmaps and AI kinetic lyrics generate together in one click.
  - Existing **Preview** link immediately lets creators test the kinetic stage live in `/game/:songId?difficulty=...&preview=1`.

---

## 6. Left to the Builder

- Exact CSS visual tuning for `hero_3d` metallic extrusion shadow stack/gradient stops, `glitch_cut` clip-path keyframes, and `glass_shatter` polygon count/physics constants.
- Exact heuristic thresholds for the client deterministic fallback choreographer (phrase vs. hero word selection and energy thresholds).
- Specific unit & component tests covering backend validation/VFX cooldown/preserve-on-failure/demo cloning, client `kineticLyricsResolver` + staleness fallback, `RhythmGame` FX mode toggle & dual-clock wiring, and `RhythmBeatmapPanel` vibe picker.
