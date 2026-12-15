import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchProjectFilesResult, uploadProjectFiles, validateDataPath } from './api'
import { saveRuntimeConfig } from './runtimeConfig'
import { wsClient } from './websocket'
import { workflowWsClient } from './workflowWebsocket'
import * as engineAuth from './engineAuth'

describe('PR-10 Fetch single-read error body parsing (real Response bodyUsed semantics)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('handles non-JSON 502/503 error responses without throwing body stream already read', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503, headers: { 'Content-Type': 'text/plain' } }))
      .mockResolvedValueOnce(new Response('Upstream HTML Error', { status: 502, headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(new Response('Plain 500 error body', { status: 500, headers: { 'Content-Type': 'text/plain' } }))

    const filesRes = await fetchProjectFilesResult('proj-1')
    expect(filesRes).toEqual({ ok: false, status: 502, error: '<html>502 Bad Gateway</html>' })

    const validateRes = await validateDataPath('/tmp/data')
    expect(validateRes).toEqual({ ok: false, error: 'Service Unavailable' })

    await expect(
      uploadProjectFiles('proj-1', [new File(['abc'], 'a.txt', { type: 'text/plain' })]),
    ).rejects.toThrow('Upstream HTML Error')

    await expect(
      saveRuntimeConfig({
        runtime: {
          workspace: '/tmp',
          provider: 'custom',
          model: 'm',
          reasoning_effort: null,
          temperature: null,
          max_tool_iterations: 100,
          auto_max_rounds: 100,
          restrict_to_workspace: false,
        },
        providers: {},
      }),
    ).rejects.toThrow('Plain 500 error body')
  })
})

class DelayedCloseSocket {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  static instances: DelayedCloseSocket[] = []

  readyState = DelayedCloseSocket.CONNECTING
  url: string
  sent: string[] = []
  closedCount = 0
  onopen: ((ev?: unknown) => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null = null
  onerror: ((ev?: unknown) => void) | null = null

  constructor(url: string) {
    this.url = url
    DelayedCloseSocket.instances.push(this)
  }

  send(frame: string) {
    this.sent.push(frame)
  }

  close() {
    this.closedCount += 1
    this.readyState = DelayedCloseSocket.CLOSED
    // Deliberately do NOT invoke onclose synchronously — caller triggers delayed events.
  }

  emitOpen() {
    this.readyState = DelayedCloseSocket.OPEN
    this.onopen?.({})
  }

  emitClose(code = 1006) {
    this.readyState = DelayedCloseSocket.CLOSED
    this.onclose?.({ code })
  }

  emitError() {
    this.onerror?.({})
  }
}

describe('PR-10 Dual WebSocket stale-socket & token-refresh hardening', () => {
  const originalWebSocket = globalThis.WebSocket

  beforeEach(() => {
    vi.useFakeTimers()
    DelayedCloseSocket.instances = []
    globalThis.WebSocket = DelayedCloseSocket as unknown as typeof WebSocket
  })

  afterEach(() => {
    wsClient.disconnect()
    workflowWsClient.stop()
    globalThis.WebSocket = originalWebSocket
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('ignores delayed close/error callbacks from a previous WebSocketClient socket', () => {
    const statuses: boolean[] = []
    const unsub = wsClient.onStatus((connected) => statuses.push(connected))
    try {
      wsClient.connect()
      const first = DelayedCloseSocket.instances[0]
      first.emitOpen()

      wsClient.disconnect()
      wsClient.connect()
      const second = DelayedCloseSocket.instances[1]
      second.emitOpen()
      expect(wsClient.connected).toBe(true)

      statuses.length = 0
      // Stale callbacks from the first socket arrive late.
      first.emitError()
      first.emitClose(1006)

      expect(second.closedCount).toBe(0)
      expect(wsClient.connected).toBe(true)
      expect(statuses).toEqual([])
      vi.advanceTimersByTime(15_000)
      expect(DelayedCloseSocket.instances).toHaveLength(2)
    } finally {
      unsub()
    }
  })

  it('ignores delayed close/error from a previous WorkflowWebSocketClient socket and refreshes tokens on reconnect', () => {
    const refreshSpy = vi.spyOn(engineAuth, 'refreshManagedEngineTokens').mockResolvedValue(null)

    workflowWsClient.subscribe('proj-a', () => 0)
    const first = DelayedCloseSocket.instances[0]
    first.emitOpen()

    workflowWsClient.stop()
    workflowWsClient.subscribe('proj-b', () => 0)
    const second = DelayedCloseSocket.instances[1]
    second.emitOpen()

    // Stale error/close from first socket must NOT close or null out second socket.
    first.emitError()
    first.emitClose(1006)

    expect(second.closedCount).toBe(0)
    vi.advanceTimersByTime(5_000)
    expect(DelayedCloseSocket.instances).toHaveLength(2)

    // Real close on the active second socket must trigger token refresh + reconnect.
    second.emitClose(1006)
    expect(refreshSpy).toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(DelayedCloseSocket.instances).toHaveLength(3)
  })
})
