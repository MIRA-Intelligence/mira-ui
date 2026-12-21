import { useAccountStore } from '@/stores/accountStore'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useGlobalVoiceStore } from '@/stores/globalVoiceStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'
import { newChatSessionId } from '@/lib/sessions'
import { createUuid } from '@/lib/uuid'
import { profileForRequest } from '@/lib/profileChoice'
import type { WsResponse } from '@/types'
import { wsClient } from './websocket'
import { SpeechCapture, speechCapabilities, speechCaptureActive, speechUrl, waitForSpeechSettlement, type SpeechEvent } from './speech'

const say = (zh: string, en: string) => useSettingsStore.getState().language === 'zh' ? zh : en
const contextKey = () => {
  const settings = useSettingsStore.getState()
  return JSON.stringify([settings.apiUrl, settings.wsUrl, settings.deploymentMode,
    useChatStore.getState().workspaceKey, useAccountStore.getState().phase,
    useAccountStore.getState().account?.me?.user?.id])
}
type Run = {
  id: string; context: string; root: string; abort: AbortController; recorder?: SpeechCapture
  send: boolean; listening: boolean; failed: boolean; text: string; speechSession?: string
  parts: Map<string, { text: string; final: boolean; start: number }>
}

/** Lives above the composer: hiding the window or changing the selected chat does not stop it. */
export class GlobalVoiceController {
  private run: Run | null = null
  private consentContext = ''
  private pending = new Map<string, { context: string; turnId: string }>()
  private unsubscribers: (() => void)[] = []
  private settlements = new Set<AbortController>()
  private disposed = false

  constructor() {
    this.unsubscribers.push(wsClient.onMessage(message => this.onMessage(message)))
    const changed = () => {
      const enabled = useSettingsStore.getState().globalVoiceEnabled
      if (this.run && (!enabled || this.run.context !== contextKey())) this.cancel()
      if (useGlobalVoiceStore.getState().consent && (!enabled || this.consentContext !== contextKey()))
        useGlobalVoiceStore.setState({ consent: null })
      const pendingBefore = this.pending.size
      for (const [id, task] of this.pending) if (task.context !== contextKey()) this.pending.delete(id)
      if (pendingBefore && !this.pending.size && !this.run) this.phase('idle')
    }
    this.unsubscribers.push(useSettingsStore.subscribe(changed), useChatStore.subscribe(changed), useAccountStore.subscribe(changed))
    this.unsubscribers.push(wsClient.onStatus(connected => {
      if (connected || this.disposed) return
      if (this.run) this.fail(this.run, say('连接中断，已识别文字保留为草稿。', 'Connection lost. Recognized text was kept as a draft.'))
      const latest = [...this.pending.keys()].at(-1)
      if (latest) { this.reveal(latest); this.notice(say('连接已断开，请在会话中查看任务状态。', 'Connection lost. Check the task status in the chat.')) }
    }))
  }

  private phase(phase: ReturnType<typeof useGlobalVoiceStore.getState>['phase'], elapsedMs?: number) {
    useGlobalVoiceStore.setState({ phase, ...(elapsedMs !== undefined && { elapsedMs }) })
  }
  private notice(text: string) { useUiStore.getState().pushSystemMessage(text, { severity: 'warning', ttlMs: 8000 }) }
  private reveal(id?: string) {
    if (id && useChatStore.getState().chats.some(chat => chat.id === id)) useChatStore.getState().selectChat(id)
    useSettingsStore.getState().closeSettings()
    void window.electronAPI?.revealGlobalVoice?.().catch(() => {})
  }
  private recover(run: Run) {
    if (!run.text.trim() || run.context !== contextKey()) return
    useChatStore.getState().createChat({ id: run.id })
    useChatStore.getState().touchChat(run.id, run.text)
    useUiStore.getState().setAgentDraftPrompt(run.text)
    this.reveal(run.id)
  }
  private refresh(run: Run, interrupted = false) {
    void useAccountStore.getState().refresh({ force: true }).catch(() => {})
    if (!interrupted || !run.speechSession) return
    const abort = new AbortController()
    this.settlements.add(abort)
    void waitForSpeechSettlement(run.root, run.speechSession, abort.signal).then(closed => {
      if (closed && !abort.signal.aborted) void useAccountStore.getState().refresh({ force: true }).catch(() => {})
    }).finally(() => this.settlements.delete(abort))
  }
  private fail(run: Run, message: string) {
    if (this.run !== run) return
    this.run = null; run.abort.abort(); run.recorder?.dispose()
    this.phase('idle'); this.recover(run); this.notice(message); this.reveal()
    if (run.recorder) this.refresh(run, true)
  }

  press() {
    if (this.disposed || !useSettingsStore.getState().globalVoiceEnabled) return
    if (useGlobalVoiceStore.getState().consent) { this.reveal(); return }
    if (this.run) return
    void this.start()
  }
  release(limit = false) {
    const run = this.run
    if (!run || run.send) return
    if (limit) run.failed = true
    if (!run.listening || !run.recorder) { this.cancel(); return }
    run.send = true
    this.phase('finishing')
    run.recorder.stop()
  }
  cancel() {
    const run = this.run
    this.run = null
    useGlobalVoiceStore.setState({ consent: null })
    if (run) { run.abort.abort(); run.recorder?.stop(true); run.recorder?.dispose(); if (run.recorder) this.refresh(run, true) }
    this.phase('idle', 0)
  }
  acceptConsent() {
    const cap = useGlobalVoiceStore.getState().consent
    if (!cap || this.consentContext !== contextKey()) { this.cancel(); return }
    try { localStorage.setItem('mira:speech:consent', cap.price_version) } catch {
      this.notice(say('无法保存语音授权，请检查本地存储。', 'Unable to save voice consent. Check local storage.')); return
    }
    useGlobalVoiceStore.setState({ consent: null })
    this.notice(say('已准备好，请按住全局快捷键说话，松开发送。', 'Ready. Hold the global shortcut to talk, then release to send.'))
  }

  private async start() {
    const account = useAccountStore.getState()
    const settings = useSettingsStore.getState()
    if (account.phase !== 'signedIn') {
      this.notice(say('请先登录 MIRA 账户以使用语音输入。', 'Sign in to MIRA to use voice input.'))
      this.reveal(); account.openSignIn(); return
    }
    if (account.account?.stale || settings.deploymentMode === 'teamServer' || !wsClient.connected) {
      this.notice(say('语音输入暂不可用，请检查账户和 Engine 连接。', 'Voice input is unavailable. Check the account and Engine connection.'))
      this.reveal(); return
    }
    if (!(Number(account.account?.me?.balance.units) > 0)) {
      this.notice(say('积分不足，请充值或兑换积分后使用。', 'Insufficient credits. Top up or redeem credits first.'))
      this.reveal(); return
    }
    if (speechCaptureActive()) {
      this.notice(say('请先结束当前录音，再使用全局语音。', 'Finish the current recording before starting global voice input.'))
      this.reveal(); return
    }
    const id = newChatSessionId()
    const run: Run = { id, context: contextKey(), root: speechUrl(settings.apiUrl, 'chat', id),
      abort: new AbortController(), send: false, listening: false, failed: false, text: '', parts: new Map() }
    this.run = run; this.phase('preparing', 0)
    const timeout = setTimeout(() => this.fail(run, say('语音准备超时，请检查麦克风和网络。', 'Voice setup timed out. Check the microphone and network.')), 10000)
    try {
      let version: string | null = null
      try { version = localStorage.getItem('mira:speech:consent') } catch { /* unavailable */ }
      // Capture immediately for returning users, but never upload before the
      // fresh account/price check. Release can flush locally while it is pending.
      if (version) run.recorder = new SpeechCapture(run.root, event => this.onSpeech(run, event), () => {})
      const [cap] = await Promise.all([speechCapabilities(run.root, run.abort.signal), run.recorder?.start()])
      if (this.run !== run || run.context !== contextKey()) return
      if (!cap.available || cap.available_units < Math.ceil(cap.units_per_minute / 60)) {
        throw new Error(cap.reason === 'insufficient_credits' || cap.available_units < Math.ceil(cap.units_per_minute / 60) ? 'credits' : 'unavailable')
      }
      if (version !== cap.price_version) {
        run.recorder?.dispose()
        this.run = null; this.consentContext = run.context
        this.phase('idle'); useGlobalVoiceStore.setState({ consent: cap }); this.reveal(); return
      }
      run.recorder?.connect()
    } catch (error) {
      this.fail(run, error instanceof DOMException && error.name === 'NotAllowedError'
        ? say('麦克风权限被拒绝，请在系统设置中允许 MIRA 使用麦克风。', 'Microphone access was denied. Allow MIRA to use it in system settings.')
        : error instanceof Error && error.message === 'credits'
          ? say('积分不足，请充值后重试。', 'Insufficient credits. Top up and try again.')
          : say('无法启动语音输入，请检查麦克风、账户和网络。', 'Unable to start voice input. Check the microphone, account and network.'))
    } finally { clearTimeout(timeout) }
  }

  private onSpeech(run: Run, event: SpeechEvent) {
    if (this.run !== run || run.context !== contextKey()) return
    if (event.session_id) run.speechSession = event.session_id
    if (event.type === 'listening') { run.listening = true; this.phase('recording') }
    if (event.type === 'captured') useGlobalVoiceStore.setState({ elapsedMs: event.audio_ms ?? 0 })
    if (['segment', 'partial', 'final'].includes(event.type)) {
      const key = event.item_id ?? ''
      const previous = run.parts.get(key)
      if (!previous?.final) run.parts.set(key, { text: event.text ?? previous?.text ?? '', final: event.type === 'final', start: event.start_ms ?? previous?.start ?? Number.MAX_SAFE_INTEGER })
      run.text = [...run.parts.values()].sort((a, b) => a.start - b.start).map(part => part.text).join('')
    }
    if (event.type === 'limit' || (event.type === 'stopping' && !['completed', 'client_stop'].includes(event.reason ?? ''))) {
      run.failed = true; this.phase('finishing')
    }
    if (event.type === 'error' || event.type === 'disconnected') {
      this.fail(run, say('语音识别中断，已有文字保留为草稿，请检查后发送。', 'Recognition interrupted. Review the retained draft before sending.'))
    }
    if (event.type !== 'closed') return
    this.run = null; run.recorder?.dispose(); this.refresh(run)
    const text = run.text.trim()
    if (text && run.send && !run.failed && event.status === 'completed' && wsClient.connected && run.context === contextKey()) {
      const turnId = `turn-${createUuid()}`
      useChatStore.getState().createChat({ id: run.id, activate: false })
      useChatStore.getState().touchChat(run.id, text)
      this.pending.set(run.id, { context: run.context, turnId })
      const agent = useAgentStore.getState()
      agent.addLog(run.id, { id: `user-${turnId}`, timestamp: new Date().toISOString(), content: text, type: 'response', metadata: { _user: true } })
      agent.markSessionPending(run.id, turnId)
      wsClient.send({ type: 'message', content: text, session_id: run.id, user_id: 'ui_user', loop_mode: 'normal',
        turn_id: turnId, agent_profile: profileForRequest('auto'), stream: useSettingsStore.getState().streamResponses })
      this.phase('running')
    } else {
      this.phase('idle'); this.recover(run); this.reveal()
      this.notice(text ? say('文字已保留，请确认后发送。', 'Your text was kept as a draft. Review it before sending.')
        : say('未识别到文字，请重试。', 'No text recognized. Please try again.'))
    }
  }

  private onMessage(message: WsResponse) {
    const id = message.session_id
    const task = id ? this.pending.get(id) : undefined
    if (!id || !task || task.context !== contextKey()) return
    const turn = message.metadata?.turn_id
    if (typeof turn === 'string' && turn !== task.turnId) return
    if (['user_interaction', 'outbound_confirm_request', 'skill_fallback_required'].includes(message.type)) this.reveal(id)
    const legacyEnd = !useAgentStore.getState().turnEventsSupported && message.type === 'response' && !message.metadata?._streaming && !message.metadata?._side_reply
    if (message.type === 'turn_finished' || message.type === 'error' || legacyEnd) {
      this.pending.delete(id)
      this.reveal(id)
      if (!this.run && !this.pending.size) this.phase('idle')
    }
  }

  dispose() {
    this.disposed = true
    this.cancel()
    this.unsubscribers.forEach(off => off())
    this.settlements.forEach(abort => abort.abort())
    this.pending.clear()
  }
}
