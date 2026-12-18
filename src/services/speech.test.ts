import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpeechCapture, speechInputUnavailableReason } from './speech'

afterEach(() => vi.unstubAllGlobals())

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
