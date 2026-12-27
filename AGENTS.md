# Shades of SG — Open House (OH) Workspace Notes

## Scope & Branch
- Active branch: `OH_experiments` (Open House exhibition build only).
- Ignore legacy/old environments and retired deployments.

## Testing Workflow
- The user tests directly on the deployed Vercel app: `https://shades-of-sg-open-house.vercel.app`.
- Do NOT ask the user to edit local `.env` files or run localhost testing unless explicitly requested.
- Never stage, commit, or push any `.env` file (all `.env` files are gitignored).

## Infrastructure (already provisioned & user-managed)
- Do NOT ask the user to re-run migrations, re-seed creator accounts, or share Render/Vercel credentials or URLs unless they ask for help configuring them.
- **Frontend (Vercel):** project `shades-of-sg-open-house` (`https://shades-of-sg-open-house.vercel.app`), deploying from `OH_experiments`.
- **Backend (Render):** Render Web Service (user-managed), deploying `backend/` from `OH_experiments`.
- **Database (Supabase):** project `Shades-of-SG-Open-House` (ref `lyuegfdwcwyfuxrmrvof`, `ap-southeast-1`).
  - All migrations (`001`–`033`, including `AWAITING_REVIEW` status and `scene_segments.blocks`), the 5 Learning Hub instruments, and team `CREATOR` accounts are already set up.
  - Legacy Supabase project `Shades-of-SG` (`kawilmeicguqhdlkbahu`) is inactive/retired — ignore it.

## AI Provider Defaults
- **OpenAI only (`OPENAI_API_KEY`):**
  - Text/JSON: `gpt-6-luna` primary (`OPENAI_TEXT_MODEL`, default in `backend/services/openaiTextClient.js`) and `gpt-6.1-terra` fallback (`OPENAI_TEXT_FALLBACK_MODEL`), via `backend/services/openaiJsonService.js`, passing `reasoning_effort: 'none'` and `max_completion_tokens`. Do NOT reintroduce DeepSeek or deprecated `gpt-4o-mini` / `gpt-5.4-nano`.
  - Audio & Image: `whisper-1` for transcription; `gpt-image-2.6-sunburst` primary and `gpt-image-2.5-sunburst` fallback (`quality: 'high'`, `1792x1024` for 16:9 / `1024x1024` for 1:1 / `1024x1792` for 9:16) for image generation. Do NOT reintroduce deprecated `gpt-image-2` or unavailable `gpt-image-1-mini`.

## Local Tooling Gotchas
- On Windows PowerShell here, `npm.ps1` and `npx.ps1` are blocked by execution policy — use `npm.cmd` and `npx.cmd`.
- Leave untracked local agent skill folders (`.agent/`, `.agents/`, `skills-lock.json`) out of commits unless explicitly requested.
