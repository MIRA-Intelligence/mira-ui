import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpeechCapture, speechInputUnavailableReason, waitForSpeechSettlement } from './speech'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('waits for the server ledger to close after a dropped speech connection', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ closed: false }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ closed: true }) })
  vi.stubGlobal('fetch', fetch)
  const result = waitForSpeechSettlement('http://localhost/api/account/speech?scope=chat', 'session', new AbortController().signal)
  await vi.advanceTimersByTimeAsync(6000)
  expect(await result).toBe(true)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls[0][0]).toBe('http://localhost/api/account/speech/sessions/session?scope=chat')
})

it('bounds settlement retries and cancels them when the view leaves', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn(async () => { throw new Error('offline') })
  vi.stubGlobal('fetch', fetch)
  const result = waitForSpeechSettlement('http://localhost/speech', 'session', new AbortController().signal)
  await vi.advanceTimersByTimeAsync(18000)
  expect(await result).toBe(false)
  expect(fetch).toHaveBeenCalledTimes(6)
  fetch.mockClear()
  const ac = new AbortController()
  const cancelled = waitForSpeechSettlement('http://localhost/speech', 'session', ac.signal)
  ac.abort()
  expect(await cancelled).toBe(false)
  await vi.advanceTimersByTimeAsync(3000)
  expect(fetch).not.toHaveBeenCalled()
})

describe('microphone browser requirements', () => {
  it('rejects insecure origins before asking for microphone access or opening a socket', async () => {
    const getUserMedia = vi.fn()
    const socket = vi.fn()
    vi.stubGlobal('isSecureContext', false)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    vi.stubGlobal('WebSocket', socket)
    const capture = new SpeechCapture('http://192.168.1.26/api/account/speech', vi.fn(), vi.fn())
    await expect(capture.start()).rejects.toMatchObject({ code: 'insecure_context' })
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(socket).not.toHaveBeenCalled()
    capture.dispose()
  })

  it('distinguishes unsupported media APIs from an insecure origin', () => {
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', {})
    expect(speechInputUnavailableReason()).toBe('microphone_unsupported')
  })

  it('allows a secure browser with the required capture APIs', () => {
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } })
    vi.stubGlobal('AudioContext', class {})
    vi.stubGlobal('AudioWorkletNode', class {})
    expect(speechInputUnavailableReason()).toBeNull()
  })
})

describe('speech audio during connection setup', () => {
  function microphone() {
    vi.useFakeTimers()
    const track = { stop: vi.fn() }
    const stream = { getTracks: () => [track] }
    const getUserMedia = vi.fn(async () => stream)
    const port = {
      postMessage: vi.fn(),
      onmessage: null as null | ((event: { data: string | ArrayBuffer }) => void),
    }
    const wire: (ArrayBuffer | string)[] = []
    const socket = {
      readyState: 1, bufferedAmount: 0,
      send: (frame: ArrayBuffer | string) => wire.push(frame),
      close: vi.fn(),
      onmessage: null as null | ((event: { data: string }) => void),
    }
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    vi.stubGlobal('WebSocket', class {
      static OPEN = 1
      constructor() { return socket }
    })
    vi.stubGlobal('AudioContext', class {
      audioWorklet = { addModule: vi.fn() }
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect: vi.fn() } }
    })
    vi.stubGlobal('AudioWorkletNode', class {
      port = port
      connect() {}
      disconnect() {}
    })
    const event = vi.fn()
    const level = vi.fn()
    const capture = new SpeechCapture('http://localhost/api/account/speech', event, level)
    const server = (type: string) => socket.onmessage?.({ data: JSON.stringify({ type }) })
    const frame = (marker: number, ms = 100) => {
      const data = new Int16Array(ms * 16).fill(marker).buffer
      port.onmessage?.({ data })
      return data
    }
    const flush = () => port.onmessage?.({ data: 'flushed' })
    return { capture, port, frame, flush, wire, server, event, level, track, socket }
  }

  it('retains the first frame and partial tail on release before ready, then stops exactly once', async () => {
    const { capture, port, frame, flush, wire, server, event, level, track } = microphone()
    await capture.start()
    expect(event).toHaveBeenCalledWith({ type: 'listening' })
    const first = frame(1234)
    capture.connect()
    const second = frame(5678)
    expect(level).toHaveBeenCalledTimes(2)
    expect(event).toHaveBeenCalledWith({ type: 'captured', audio_ms: 200 })
    capture.stop()
    capture.stop()
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith('flush')
    const tail = frame(321, 31)
    flush()
    expect(track.stop).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(2300)
    expect(wire).toEqual([])
    server('ready')
    server('ready')
    expect(wire).toEqual([first, second, tail, '{"type":"stop"}'])
    expect(level).toHaveBeenCalledTimes(3)
    server('closed')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('flushes and releases the microphone before capabilities finish, then connects and drains the prefix', async () => {
    const { capture, frame, flush, wire, server, track } = microphone()
    await capture.start()
    const first = frame(42)
    capture.stop(); flush()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(wire).toEqual([])
    capture.connect(); server('ready')
    expect(wire).toEqual([first, JSON.stringify({ type: 'stop' })])
    server('closed')
  })

  it('does not leak the shared microphone lease when AudioContext construction fails', async () => {
    const { capture } = microphone()
    vi.stubGlobal('AudioContext', class { constructor() { throw new Error('no audio device') } })
    await expect(capture.start()).rejects.toThrow('no audio device')
    const next = microphone()
    await expect(next.capture.start()).resolves.toBeUndefined()
    next.capture.dispose()
  })

  it('prevents simultaneous composer and global recordings and frees the lease on cancel', async () => {
    const { capture } = microphone()
    await capture.start()
    const other = new SpeechCapture('http://localhost/speech', vi.fn(), vi.fn())
    await expect(other.start()).rejects.toThrow('already active')
    capture.stop(true)
    await expect(other.start()).resolves.toBeUndefined()
    other.dispose()
  })

  it('paces a long prefix below the gateway limits without letting live frames overtake it', async () => {
    const { capture, frame, flush, wire, server } = microphone()
    await capture.start()
    capture.connect()
    const expected = Array.from({ length: 30 }, (_, i) => frame(i))
    vi.advanceTimersByTime(3000)
    server('ready')
    expect(wire.length).toBeGreaterThan(0)
    expect(wire.length * 3200).toBeLessThan(64000)
    expected.push(frame(30))
    capture.stop()
    flush()
    for (let elapsed = 0; elapsed < 3000; elapsed += 100) {
      expect(wire.filter(f => typeof f !== 'string').length * 100).toBeLessThanOrEqual(elapsed + 2000)
      vi.advanceTimersByTime(100)
    }
    expect(wire).toEqual([...expected, '{"type":"stop"}'])
    server('closed')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends live audio immediately and caps the burst even after a renderer stall', async () => {
    const { capture, frame, wire, server } = microphone()
    await capture.start()
    capture.connect()
    server('ready')
    const first = frame(1)
    expect(wire).toEqual([first])
    vi.advanceTimersByTime(2500)
    for (let i = 0; i < 25; i++) frame(i)
    expect((wire.length - 1) * 3200).toBeLessThan(64000)
    vi.advanceTimersByTime(1500)
    expect(wire).toHaveLength(26)
    capture.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['cancel', 'timeout', 'dispose'])('drops unsubmitted audio on %s while waiting for ready', async action => {
    const { capture, frame, flush, wire, server, event, track } = microphone()
    await capture.start()
    capture.connect()
    frame(1)
    capture.stop()
    flush()
    if (action === 'cancel') capture.stop(true)
    if (action === 'timeout') {
      vi.advanceTimersByTime(15_000)
      expect(event).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
    }
    if (action === 'dispose') capture.dispose()
    server('ready')
    vi.advanceTimersByTime(20_000)
    expect(wire).toEqual(action === 'cancel' ? ['{"type":"cancel"}'] : [])
    expect(track.stop).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops a paced drain immediately on a server stop', async () => {
    const { capture, frame, wire, server, track } = microphone()
    await capture.start()
    capture.connect()
    for (let i = 0; i < 25; i++) frame(i)
    server('ready')
    const sent = wire.length
    server('stopping')
    vi.advanceTimersByTime(2000)
    expect(wire).toHaveLength(sent)
    expect(track.stop).toHaveBeenCalledOnce()
    server('closed')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('releases a late permission grant after cancellation without starting to listen', async () => {
    const { capture, event, track, socket } = microphone()
    const started = capture.start()
    capture.stop(true)
    await started
    expect(event).not.toHaveBeenCalled()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(socket.onmessage).toBeNull()
  })
})
