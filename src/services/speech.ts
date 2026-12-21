import workletUrl from './speech-worklet.js?url'
import { withEngineAuth } from './engineAuth'
export interface SpeechCapabilities {
  available: boolean
  reason: string | null
  units_per_minute: number
  available_units: number
  max_duration_ms: number
  price_version: string
}
export interface SpeechEvent {
  type: string
  session_id?: string
  item_id?: string
  text?: string
  start_ms?: number
  reason?: string
  status?: string
  code?: string
  cost_units?: number
  estimated_cost_units?: number
  audio_ms?: number
}
export function speechUrl(base: string, scope: string, sessionId: string) {
  return (
    `${base}/account/speech` +
    `?${new URLSearchParams({ scope, session_id: sessionId })}`
  )
}
export function speechEndpoint(root: string, path: string) {
  const u = new URL(root)
  u.pathname += path
  return u.toString()
}
export async function speechCapabilities(
  root: string,
  signal?: AbortSignal,
): Promise<SpeechCapabilities> {
  const r = await fetch(speechEndpoint(root, '/capabilities'), { signal })
  if (!r.ok) throw new Error('unavailable')
  return r.json()
}
// A dropped socket can close before the server commits its usage ledger.
// Poll only that speech session, with a bounded lifetime and view cancellation.
export async function waitForSpeechSettlement(root: string, session: string, signal: AbortSignal): Promise<boolean> {
  for (let attempt = 0; attempt < 6 && !signal.aborted; attempt++) {
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
      const timer = setTimeout(finish, 3000)
      signal.addEventListener('abort', finish, { once: true })
    })
    if (signal.aborted) return false
    try {
      const response = await fetch(speechEndpoint(root, `/sessions/${encodeURIComponent(session)}`), { signal })
      if (response.ok && (await response.json()).closed) return true
    } catch { /* Settlement and network recovery may take another attempt. */ }
  }
  return false
}
export function speechInputUnavailableReason():
  | 'insecure_context'
  | 'microphone_unsupported'
  | null {
  if (window.isSecureContext === false) return 'insecure_context'
  if (
    !navigator.mediaDevices?.getUserMedia ||
    typeof AudioContext === 'undefined' ||
    typeof AudioWorkletNode === 'undefined'
  ) return 'microphone_unsupported'
  return null
}
export class SpeechInputUnavailableError extends Error {
  constructor(public readonly code: 'insecure_context' | 'microphone_unsupported') {
    super(code)
    this.name = 'SpeechInputUnavailableError'
  }
}
export class SpeechCapture {
  private stream?: MediaStream
  private context?: AudioContext
  private node?: AudioWorkletNode
  private socket?: WebSocket
  private stopped = false
  private disposed = false
  private timer?: ReturnType<typeof setTimeout>
  private sentMs = 0
  constructor(
    private root: string,
    private onEvent: (e: SpeechEvent) => void,
    private onLevel: (level: number) => void,
  ) {}
  async start() {
    const unavailable = speechInputUnavailableReason()
    if (unavailable) throw new SpeechInputUnavailableError(unavailable)
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
      video: false,
    })
    if (this.disposed || this.stopped) {
      this.onEvent({ type: 'disconnected' })
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    this.stream = stream
    this.context = new AudioContext()
    await this.context.audioWorklet.addModule(workletUrl)
    if (this.disposed) return
    await this.context.resume()
    if (this.disposed) return
    const wsUrl = speechEndpoint(this.root, '/stream').replace(/^http/, 'ws')
    const ws = (this.socket = new WebSocket(withEngineAuth(wsUrl)))
    this.timer = setTimeout(() => this.fail(), 15_000)
    ws.onmessage = (event) => {
      if (this.disposed) return
      let e: SpeechEvent
      try {
        e = JSON.parse(event.data)
      } catch {
        this.fail()
        return
      }
      if (e.type === 'ready') {
        clearTimeout(this.timer)
        if (this.stopped) {
          this.stop()
          return
        }
        const ctx = this.context!
        this.node = new AudioWorkletNode(ctx, 'speech-pcm')
        this.node.port.onmessage = ({
          data,
        }: {
          data: ArrayBuffer | string
        }) => {
          if (data === 'flushed') {
            this.finishStop()
            return
          }
          if (!(data instanceof ArrayBuffer)) return
          if (this.stopped || this.disposed || ws.readyState !== WebSocket.OPEN)
            return
          if (ws.bufferedAmount > 64000) {
            this.fail()
            return
          }
          ws.send(data)
          this.sentMs += data.byteLength / 32
          const samples = new Int16Array(data)
          let sum = 0
          for (const sample of samples) sum += sample * sample
          this.onLevel(Math.min(1, Math.sqrt(sum / samples.length) / 8000))
          this.onEvent({ type: 'captured', audio_ms: this.sentMs })
          if (this.sentMs >= 300000) {
            this.onEvent({ type: 'limit', reason: 'duration_limit' })
            this.stop()
          }
        }
        ctx.createMediaStreamSource(stream).connect(this.node)
        this.node.connect(ctx.destination)
      }
      if (e.type === 'stopping') {
        this.stopCapture()
        this.timer = setTimeout(() => this.fail(), 12_000)
      }
      if (e.type === 'closed') {
        clearTimeout(this.timer)
        this.stopCapture()
      }
      this.onEvent(e)
    }
    ws.onerror = () => this.fail()
    ws.onclose = () => {
      if (!this.disposed) {
        this.stopCapture()
        clearTimeout(this.timer)
        this.onEvent({ type: 'disconnected' })
      }
    }
  }
  private stopCapture() {
    this.stopped = true
    this.stream?.getTracks().forEach((t) => t.stop())
    this.node?.disconnect()
    void this.context?.close().catch(() => {})
  }
  private finishStop(cancel = false) {
    this.stopCapture()
    if (this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify({ type: cancel ? 'cancel' : 'stop' }))
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.fail(), 12_000)
  }
  stop(cancel = false) {
    if (this.disposed) return
    if (this.node && !this.stopped && !cancel) {
      this.node.port.postMessage('flush')
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.finishStop(), 2000)
    } else this.finishStop(cancel)
  }
  private fail() {
    if (this.disposed) return
    this.onEvent({ type: 'error', code: 'speech_unavailable' })
    this.dispose()
    this.onEvent({ type: 'disconnected' })
  }
  dispose() {
    this.disposed = true
    clearTimeout(this.timer)
    this.stopCapture()
    this.socket?.close()
  }
}
