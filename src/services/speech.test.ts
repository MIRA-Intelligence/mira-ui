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
