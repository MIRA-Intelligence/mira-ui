import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  answerInteraction,
  fetchMcpManifest,
  testMcpServer,
} from './mcp'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('mcp service', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('delivers split NDJSON events before the result and decodes split UTF-8', async () => {
    let out!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({ start(controller) { out = controller } })
    const fetchMock = vi.fn().mockResolvedValue(new Response(stream, {
      headers: { 'Content-Type': 'application/x-ndjson' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const received = vi.fn()
    const test = testMcpServer('TotalSegmentator', received)
    const encoder = new TextEncoder()
    out.enqueue(encoder.encode('{"type":"prog'))
    out.enqueue(encoder.encode('ress","stage":"uv"}\n\n{"type":"progress","stage":"initializing"}\n'))
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2))
    expect(received).toHaveBeenCalledWith(expect.objectContaining({ stage: 'uv' }))
    const result = { ok: true, tools: [{ name: 'list', description: '中文' }], error: '' }
    const bytes = encoder.encode(JSON.stringify({ type: 'result', result }))
    const split = bytes.findIndex((v) => v > 127) + 1
    out.enqueue(bytes.slice(0, split))
    out.enqueue(bytes.slice(split))
    out.close()
    await expect(test).resolves.toEqual(result)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', headers: { Accept: 'application/x-ndjson' } })
  })

  it('accepts legacy JSON without restarting a test and preserves HTTP errors', async () => {
    const result = { ok: true, tools: [], error: '' }
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(result))
      .mockResolvedValueOnce(jsonResponse({ error: 'disabled' }, 403))
    vi.stubGlobal('fetch', fetchMock)
    await expect(testMcpServer('time', vi.fn())).resolves.toEqual(result)
    expect(fetchMock).toHaveBeenCalledOnce()
    await expect(testMcpServer('time', vi.fn())).rejects.toThrow('disabled')
  })

  it('reports a truncated test stream instead of claiming success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"type":"progress","stage":"uv"}\n', {
      headers: { 'Content-Type': 'application/x-ndjson' },
    })))
    await expect(testMcpServer('time', vi.fn())).rejects.toThrow(/before a result/)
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
