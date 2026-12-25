import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateAllBeatmaps, generateBeatmap, generateKineticLyrics, getBeatmap, getBeatmapOverview } from './beatmapService'

const storedBeatmap = { beatmap: { difficulty: 'MEDIUM', durationMs: 10000, generationSource: 'AI', notes: [{ id: 'tap', lane: 0, startMs: 1000, type: 'tap' }] } }

describe('beatmap service boundaries', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('public gameplay only performs a stored PUBLISHED beatmap GET', async () => {
    const fetchMock = vi.fn(async () => ({ json: async () => storedBeatmap, ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await getBeatmap('song-1', 'medium')
    expect(result.generationSource).toBe('AI')
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/songs\/song-1\/beatmaps\/medium$/), { headers: undefined, signal: undefined })
    expect(fetchMock.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true)
  })

  it('generation is a separate authenticated creator POST', async () => {
    const fetchMock = vi.fn(async () => ({ json: async () => ({ beatmap: storedBeatmap.beatmap }), ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    await generateBeatmap('song-1', 'HARD', 'creator-token')
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/songs\/song-1\/beatmaps\/generate$/), expect.objectContaining({ method: 'POST' }))
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer creator-token')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ difficulty: 'HARD', mode: 'AI' })
  })

  it('creator preview uses a distinct authenticated endpoint', async () => {
    const fetchMock = vi.fn(async () => ({ json: async () => storedBeatmap, ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    await getBeatmap('song-1', 'medium', { preview: true, token: 'creator-token' })
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/medium\/preview$/), expect.objectContaining({ headers: { Authorization: 'Bearer creator-token' } }))
  })

  it('fetches beatmap overview with kinetic lyrics summary and posts kinetic generation vibe', async () => {
    const fetchMock = vi.fn(async () => ({
      json: async () => ({
        beatmaps: [],
        kineticLyrics: { vibe: 'hero_3d_edit', resolvedVibe: 'hero_3d_edit', source: 'AI', cueCount: 12, vfxCount: 4, isStale: false },
      }),
      ok: true,
    }))
    vi.stubGlobal('fetch', fetchMock)

    const overview = await getBeatmapOverview('song-1', { token: 'creator-token' })
    expect(overview.kineticLyrics).toMatchObject({ vibe: 'hero_3d_edit', source: 'AI' })

    await generateAllBeatmaps('song-1', 'creator-token', 'AI', { vibe: 'minimal_tiktok' })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ mode: 'AI', vibe: 'minimal_tiktok' })

    await generateKineticLyrics('song-1', 'creator-token', 'nightcore_glow')
    expect(fetchMock.mock.calls[2][0]).toMatch(/\/api\/songs\/song-1\/beatmaps\/kinetic-lyrics\/generate$/)
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ vibe: 'nightcore_glow' })
  })
})
