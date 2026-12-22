import workletUrl from './speech-worklet.js?url'
import { withEngineAuth } from './engineAuth'
export interface SpeechCapabilities {
  private_session?: boolean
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
export function speechUrl(base: string, scope: string, sessionId: string, markedPrivate = false) {
  const query = new URLSearchParams({ scope, session_id: sessionId })
  if (markedPrivate) query.set('private', 'true')
  return `${base}/account/speech?${query}`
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
// Mono 16 kHz PCM16. The gateway allows at most 2 s of lead and queues
// 64 kB. Leave room for control messages and jitter when catching up.
const BYTES_PER_MS = 32
const MAX_LEAD_MS = 1600
const CONNECT_TIMEOUT_MS = 15_000
const MAX_CAPTURE_MS = 300_000
let activeCapture: SpeechCapture | null = null
export function speechCaptureActive() { return activeCapture !== null }

export class SpeechCapture {
  private stream?: MediaStream
  private context?: AudioContext
  private node?: AudioWorkletNode
  private socket?: WebSocket
  private state: 'capturing' | 'flushing' | 'draining' | 'ending' | 'disposed' = 'capturing'
  private timer?: ReturnType<typeof setTimeout>
  private flushTimer?: ReturnType<typeof setTimeout>
  private drainTimer?: ReturnType<typeof setTimeout>
  private pending: ArrayBuffer[] = []
  private capturedMs = 0
  private sentMs = 0
  private sentUntil?: number

  constructor(
    private root: string,
    private onEvent: (e: SpeechEvent) => void,
    private onLevel: (level: number) => void,
  ) {}

  // Open only the local microphone. A pointer hold can still be a short tap.
  async start() {
    const unavailable = speechInputUnavailableReason()
    if (unavailable) throw new SpeechInputUnavailableError(unavailable)
    if (activeCapture && activeCapture !== this) throw new Error('A voice recording is already active')
    activeCapture = this
    try {
      const ctx = new AudioContext()
      this.context = ctx
      await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
          video: false,
        }).then(stream => {
          if (this.state === 'capturing') this.stream = stream
          else stream.getTracks().forEach(t => t.stop())
        }),
        ctx.audioWorklet.addModule(workletUrl),
        ctx.resume(),
      ])
      if (!this.stream || this.state !== 'capturing') return
      const node = new AudioWorkletNode(ctx, 'speech-pcm')
      this.node = node
      node.port.onmessage = ({ data }) => {
        if (data === 'flushed' && this.state === 'flushing') {
          this.releaseMic()
          this.state = 'draining'
          this.drain()
        } else if (data instanceof ArrayBuffer) {
          this.capture(data)
        }
      }
      node.onprocessorerror = () => this.fail()
      ctx.createMediaStreamSource(this.stream).connect(node)
      node.connect(ctx.destination)
      this.onEvent({ type: 'listening' })
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  connect() {
    if (this.socket || this.state === 'disposed' || this.state === 'ending') return
    if (!this.node && this.state !== 'draining') return
    let ws: WebSocket
    try {
      const wsUrl = speechEndpoint(this.root, '/stream').replace(/^http/, 'ws')
      ws = new WebSocket(withEngineAuth(wsUrl))
      this.socket = ws
    } catch {
      this.fail()
      return
    }
    this.timer = setTimeout(() => this.fail(), CONNECT_TIMEOUT_MS)
    ws.onmessage = (event) => {
      if (this.state === 'disposed') return
      let e: SpeechEvent
      try {
        e = JSON.parse(event.data)
      } catch {
        this.fail()
        return
      }
      if (e.type === 'ready' && this.sentUntil === undefined && this.state !== 'ending') {
        clearTimeout(this.timer)
        this.sentUntil = performance.now()
        this.drain()
      }
      if (e.type === 'stopping') this.end()
      if (e.type === 'closed') this.dispose()
      this.onEvent(e)
    }
    ws.onerror = () => this.fail()
    ws.onclose = () => {
      if (this.state === 'disposed') return
      this.dispose()
      this.onEvent({ type: 'disconnected' })
    }
  }

  private capture(data: ArrayBuffer) {
    if (this.state !== 'capturing' && this.state !== 'flushing') return
    if (this.capturedMs >= MAX_CAPTURE_MS) return
    this.capturedMs += data.byteLength / BYTES_PER_MS
    if (this.capturedMs - this.sentMs > CONNECT_TIMEOUT_MS + 1000) return this.fail()
    this.pending.push(data)
    const samples = new Int16Array(data)
    let sum = 0
    for (const sample of samples) sum += sample * sample
    this.onLevel(Math.min(1, Math.sqrt(sum / samples.length) / 8000))
    this.onEvent({ type: 'captured', audio_ms: this.capturedMs })
    if (this.capturedMs >= MAX_CAPTURE_MS) {
      this.onEvent({ type: 'limit', reason: 'duration_limit' })
      this.stop()
    }
    this.drain()
  }

  // Live frames and the final partial frame use the same FIFO as the prefix.
  // A release can finish the local flush before the gateway is ready.
  private drain() {
    const ws = this.socket
    if (!ws || this.sentUntil === undefined || this.drainTimer !== undefined) return
    if (this.state === 'disposed' || this.state === 'ending') return
    if (ws.readyState !== WebSocket.OPEN) return this.fail()
    while (this.pending.length) {
      const frame = this.pending[0]
      // Do not accumulate burst credit while the renderer or microphone stalls.
      const duration = frame.byteLength / BYTES_PER_MS
      const now = performance.now()
      const next: number = Math.max(this.sentUntil, now) + duration
      const wait = next - now - MAX_LEAD_MS
      if (wait > 0) {
        this.drainTimer = setTimeout(() => {
          this.drainTimer = undefined
          this.drain()
        }, Math.ceil(wait))
        return
      }
      if (ws.bufferedAmount + frame.byteLength > 64000) return this.fail()
      ws.send(frame)
      this.pending.shift()
      this.sentMs += duration
      this.sentUntil = next
    }
    if (this.state === 'draining') {
      ws.send(JSON.stringify({ type: 'stop' }))
      this.end()
    }
  }

  private releaseMic() {
    clearTimeout(this.flushTimer)
    this.stream?.getTracks().forEach(t => t.stop())
    this.stream = undefined
    if (this.node) {
      this.node.port.onmessage = null
      this.node.onprocessorerror = null
      this.node.disconnect()
      this.node = undefined
    }
    void this.context?.close().catch(() => {})
    this.context = undefined
  }

  private end() {
    this.state = 'ending'
    this.releaseMic()
    this.pending.length = 0
    clearTimeout(this.drainTimer)
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.fail(), 12_000)
  }

  stop(cancel = false) {
    if (this.state === 'disposed') return
    if (cancel) {
      if (this.socket?.readyState === WebSocket.OPEN && this.state !== 'ending')
        this.socket.send(JSON.stringify({ type: 'cancel' }))
      this.dispose()
      return
    }
    if (this.state !== 'capturing') return
    if (!this.node) return this.dispose()
    this.state = 'flushing'
    this.flushTimer = setTimeout(() => this.fail(), 2000)
    this.node.port.postMessage('flush')
  }

  private fail() {
    if (this.state === 'disposed') return
    this.dispose()
    this.onEvent({ type: 'error', code: 'speech_unavailable' })
  }

  dispose() {
    if (activeCapture === this) activeCapture = null
    if (this.state === 'disposed') return
    this.state = 'disposed'
    clearTimeout(this.timer)
    clearTimeout(this.drainTimer)
    this.pending.length = 0
    this.releaseMic()
    this.socket?.close()
  }
}
