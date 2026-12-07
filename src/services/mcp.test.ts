import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  answerInteraction,
  fetchMcpManifest,
  fetchMcpServers,
  registerMcpServer,
  unregisterMcpServer,
} from './mcp'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('mcp service', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('lists the bundled servers', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ servers: [{ name: 'segmentation', ready: false }] }))
    vi.stubGlobal('fetch', fetchMock)

    const servers = await fetchMcpServers()

    expect(servers).toHaveLength(1)
    expect(String(fetchMock.mock.calls[0][0])).toContain('/mcp/servers')
  })

  it('forces an environment rescan when refresh is set', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ servers: [] }))
    vi.stubGlobal('fetch', fetchMock)

    await fetchMcpServers(true)

    expect(String(fetchMock.mock.calls[0][0])).toContain('/mcp/servers?refresh=1')
  })

  it('can ask for cards before the backend status probe', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ servers: [] }))
    vi.stubGlobal('fetch', fetchMock)

    await fetchMcpServers(false, { status: false })

    expect(String(fetchMock.mock.calls[0][0])).toContain('/mcp/servers?status=0')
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

  it('posts register and unregister against the server name', async () => {
    // a fresh Response per call: a body can only be read once
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ changed: true }))
    vi.stubGlobal('fetch', fetchMock)

    await registerMcpServer('segmentation', true)
    await unregisterMcpServer('segmentation')

    expect(String(fetchMock.mock.calls[0][0])).toContain('/mcp/servers/segmentation/register')
    expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('POST')
    expect(String(fetchMock.mock.calls[1][0])).toContain('/mcp/servers/segmentation/unregister')
  })
})
