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
- **DeepSeek:** `deepseek-v4-pro` (via `DEFAULT_DEEPSEEK_MODEL` in `backend/services/deepseekClient.js`) or `deepseek-flash`, always passing `thinking: { type: 'disabled' }` on JSON calls. Do NOT reintroduce retired `deepseek-chat` or `deepseek-reasoner`.
- **OpenAI:** `whisper-1` for transcription; `gpt-image-2` primary and `gpt-image-2.5-flare` fallback (`1792x1024`) for image generation. Do NOT reintroduce unavailable `gpt-image-1-mini`.

## Local Tooling Gotchas
- On Windows PowerShell here, `npm.ps1` and `npx.ps1` are blocked by execution policy — use `npm.cmd` and `npx.cmd`.
- Leave untracked local agent skill folders (`.agent/`, `.agents/`, `skills-lock.json`) out of commits unless explicitly requested.
