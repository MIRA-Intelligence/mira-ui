import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  answerInteraction,
  fetchMcpManifest,
} from './mcp'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('mcp service', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('loads a server manifest from its own endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true, server: 'segmentation', manifest: null }))
    vi.stubGlobal('fetch', fetchMock)

    await fetchMcpManifest('segmentation')

    expect(String(fetchMock.mock.calls[0][0])).toContain('/mcp/servers/segmentation/manifest')
  })

  it('answers a pending interaction by id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    await answerInteraction('interaction-1', { answers: { q0: 'a' } })

    expect(String(fetchMock.mock.calls[0][0])).toContain('/interactions/interaction-1/answer')
    expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('POST')
    expect((fetchMock.mock.calls[0][1] as RequestInit).body).toBe(
      JSON.stringify({ response: { answers: { q0: 'a' } } }),
    )
  })

})
