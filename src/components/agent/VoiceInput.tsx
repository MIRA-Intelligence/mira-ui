import { useEffect, useLayoutEffect, useId, useRef, useState, useImperativeHandle, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { useVoiceShortcut } from '@/hooks/useVoiceShortcut'
import { voiceShortcutLabel, type VoiceMode } from '@/lib/voiceShortcut'
import { cn } from '@/lib/utils'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { privacyKey, usePrivacyStore } from '@/stores/privacyStore'
import {
  SpeechCapture,
  SpeechInputUnavailableError,
  speechInputUnavailableReason,
  speechCapabilities,
  speechUrl,
  waitForSpeechSettlement,
  type SpeechCapabilities,
  type SpeechEvent,
} from '@/services/speech'

export type VoiceInputControls = { interrupt: () => void }
type Props = {
  sessionId: string | null
  scope: 'chat' | 'project'
  disabled?: boolean
  onBusy: (busy: boolean) => void
  onStart: (mode: VoiceMode) => void
  onInsert: (text: string) => void
  onPreview?: (text: string) => void
  onCancel?: () => void
  onSend?: (text: string) => boolean | void
  statusTarget?: HTMLElement | null
  controlsRef?: Ref<VoiceInputControls>
  holdActionLabel?: string
}
export function voiceDisabledReason(
  phase: string,
  stale: boolean,
  balance: number | undefined,
  cap: SpeechCapabilities | null,
): string | null {
  if (phase === 'signedOut') return 'not_signed_in'
  if (phase === 'disabled') return 'unavailable'
  if (phase !== 'signedIn') return 'checking'
  if (stale) return 'unavailable'
  if (balance === undefined) return 'checking'
  if (balance <= 0) return 'insufficient_credits'
  if (!cap) return 'checking'
  if (!cap.available) return cap.reason || 'unavailable'
  return balance < Math.ceil(cap.units_per_minute / 60)
    ? 'insufficient_credits'
    : null
}
const hints: Record<string, [string, string]> = {
  insecure_context: [
    '当前页面使用 HTTP，浏览器不允许访问麦克风。请通过 HTTPS 或 localhost 打开 MIRA。',
    'Your browser blocks microphone access on this HTTP page. Open MIRA over HTTPS or localhost.',
  ],
  microphone_unsupported: [
    '当前浏览器不支持语音输入，请使用支持麦克风和 AudioWorklet 的浏览器。',
    'This browser does not support voice input. Use a browser with microphone and AudioWorklet support.',
  ],
  not_signed_in: [
    '请先登录 MIRA 账户以使用语音输入',
    'Sign in to MIRA to use voice input',
  ],
  insufficient_credits: [
    '积分不足，请充值或兑换积分后使用',
    'Insufficient credits. Top up or redeem credits first.',
  ],
  checking: ['正在检查语音输入状态', 'Checking voice input availability'],
  private_session: [
    '请更新 MIRA Engine，以在私密会话中使用语音输入',
    'Update MIRA Engine to use voice input in private sessions',
  ],
  network_disabled: [
    '当前网络策略不允许语音输入',
    'Voice input is blocked by network policy',
  ],
  unavailable: [
    '语音输入暂不可用，请检查账户连接和服务配置',
    'Voice input is unavailable. Check your account connection and service configuration.',
  ],
}
export function VoiceInput({ sessionId, scope, disabled, onBusy, onStart, onInsert, onPreview, onCancel, onSend, statusTarget, controlsRef, holdActionLabel }: Props) {
  const account = useAccountStore(s => s.account)
  const accountPhase = useAccountStore(s => s.phase)
  const refreshed = useAccountStore(s => s.refreshedAt)
  const base = useSettingsStore(s => s.apiUrl)
  const lang = useSettingsStore(s => s.language)
  const deployment = useSettingsStore(s => s.deploymentMode)
  const voiceMode = useSettingsStore(s => s.voiceMode)
  const shortcut = useSettingsStore(s => s.voiceShortcut)
  const zh = lang === 'zh'
  const say = (a: string, b: string) => zh ? a : b
  const [cap, setCap] = useState<SpeechCapabilities | null>(null)
  const [phase, setPhase] = useState<'idle' | 'connecting' | 'recording' | 'finishing'>('idle')
  const [consent, setConsent] = useState(false)
  const [text, setText] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const [notice, setNotice] = useState('')
  const [outside, setOutside] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const id = useId()
  const callbacks = useRef({ onBusy, onStart, onInsert, onPreview, onCancel, onSend })
  callbacks.current = { onBusy, onStart, onInsert, onPreview, onCancel, onSend }
  const run = useRef<{
    generation: number; recorder: SpeechCapture; mode: VoiceMode; listening: boolean; text: string;
    disposition: 'draft' | 'send' | 'discard'; failed: boolean; session: string;
    parts: Map<string, { text: string; final: boolean; start: number }>;
    callbacks: typeof callbacks.current;
  } | null>(null)
  const generation = useRef(0)
  const settlements = useRef(new Set<AbortController>())
  const gesture = useRef<{ kind: 'pointer' | 'space' | 'shortcut'; pointerId?: number; outside?: boolean } | null>(null)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const busy = phase !== 'idle'
  const markedPrivate = usePrivacyStore(s => !!(sessionId && s.privateSessions[privacyKey(sessionId, base)]))
  const root = speechUrl(base, scope, sessionId || '', markedPrivate)
  const privateSession = markedPrivate || !!cap?.private_session
  const consentKey = privateSession ? 'mira:speech:private-consent' : 'mira:speech:consent'
  const reason = disabled || !sessionId || deployment === 'teamServer' ? 'unavailable' :
    voiceDisabledReason(accountPhase, !!account?.stale, account?.me?.balance.units, cap) ?? speechInputUnavailableReason()
  const hint = reason ? (hints[reason] || hints.unavailable)[zh ? 0 : 1] :
    voiceMode === 'hold' ? say(
      `按住${shortcut.kind === 'disabled' ? '麦克风' : voiceShortcutLabel(shortcut, true) + ' 或麦克风'}说话，松开发送；Esc 取消。`,
      `Hold ${shortcut.kind === 'disabled' ? 'the microphone' : voiceShortcutLabel(shortcut, false) + ' or the microphone'} to talk, release to send; Esc cancels.`,
    ) : say('点击开始，再点结束；文字填入输入框后手动发送。', 'Click to start and stop; edit the text, then send.')

  useEffect(() => {
    const ac = new AbortController()
    setCap(null)
    if (sessionId && accountPhase === 'signedIn' && deployment !== 'teamServer') {
      void speechCapabilities(root, ac.signal).then(value => { if (!ac.signal.aborted) setCap(value) })
        .catch(() => { if (!ac.signal.aborted) setCap({ available: false, reason: 'unavailable' } as SpeechCapabilities) })
    }
    return () => ac.abort()
  }, [root, accountPhase, refreshed, deployment, sessionId])

  function resetGesture() {
    if (holdTimer.current) clearTimeout(holdTimer.current)
    holdTimer.current = null
    gesture.current = null
    setOutside(false)
  }
  function refreshBalance(session?: string) {
    void useAccountStore.getState().refresh({ force: true })
    if (!session) return
    const ac = new AbortController()
    settlements.current.add(ac)
    void waitForSpeechSettlement(root, session, ac.signal).then(closed => {
      if (closed && !ac.signal.aborted) void useAccountStore.getState().refresh({ force: true })
    }).finally(() => settlements.current.delete(ac))
  }
  // Dispose immediately on interruption; the server still settles captured audio.
  // Capture-specific callbacks preserve the originating draft on a view switch.
  function interrupt(message = say('录音已停止，已识别文字保留为草稿。', 'Recording stopped. Recognized text was kept as a draft.')) {
    resetGesture()
    const current = run.current
    if (!current) return
    run.current = null
    generation.current++
    current.recorder.stop()
    current.recorder.dispose()
    if (current.text.trim()) current.callbacks.onInsert(current.text)
    else current.callbacks.onCancel?.()
    current.callbacks.onBusy(false)
    setPhase('idle'); setText(''); setNotice(message)
    refreshBalance(current.session)
  }
  function cancel() {
    const shortTap = !!holdTimer.current
    resetGesture()
    const current = run.current
    if (!current) return
    run.current = null
    generation.current++
    current.recorder.stop(true)
    current.recorder.dispose()
    current.callbacks.onCancel?.()
    current.callbacks.onBusy(false)
    setPhase('idle'); setText('')
    if (shortTap) return
    setNotice(say('已取消，本次语音未发送。', 'Cancelled. No voice message was sent.'))
    refreshBalance(current.session)
  }
  useImperativeHandle(controlsRef, () => ({ interrupt }))
  const controls = useRef({ interrupt, cancel })
  controls.current = { interrupt, cancel }
  useLayoutEffect(() => {
    setConsent(false); setNotice(''); setText(''); setPhase('idle')
    return () => {
      controls.current.interrupt()
      settlements.current.forEach(ac => ac.abort())
      settlements.current.clear()
    }
  }, [root, privateSession])
  useEffect(() => {
    if (run.current && (accountPhase !== 'signedIn' || deployment === 'teamServer' || disabled)) controls.current.interrupt()
  }, [accountPhase, deployment, disabled])
  useEffect(() => {
    if (run.current && voiceMode !== run.current.mode) controls.current.interrupt()
  }, [voiceMode])
  useEffect(() => {
    const stop = () => controls.current.interrupt()
    const hidden = () => { if (document.hidden) stop() }
    window.addEventListener('blur', stop)
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('blur', stop); window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [])

  function complete(e: SpeechEvent, current: NonNullable<typeof run.current>) {
    run.current = null // terminal before callbacks: a duplicate close cannot send twice
    current.recorder.dispose()
    resetGesture(); setPhase('idle'); setText('')
    current.callbacks.onBusy(false)
    const transcript = current.text.trim()
    if (current.disposition === 'discard') current.callbacks.onCancel?.()
    else if (transcript) {
      if (current.mode === 'hold' && current.disposition === 'send' && !current.failed && e.status === 'completed' && current.callbacks.onSend) {
        if (current.callbacks.onSend(transcript) === false) {
          current.callbacks.onInsert(transcript)
          setNotice(say('任务状态已变化，文字已保留，请确认后发送。', 'Task state changed. Review the retained draft before sending.'))
          refreshBalance(); return
        }
      } else current.callbacks.onInsert(transcript)
    } else current.callbacks.onCancel?.()
    setNotice(!transcript ? say('未识别到文字，请重试。', 'No text recognized. Please try again.') :
      `${say('语音输入', 'Voice input')} · ${((e.cost_units || 0) / 10000).toFixed(4)} ${say('积分', 'credits')}`)
    refreshBalance()
  }
  async function start() {
    if (reason || run.current) return
    let approved = false
    try { approved = localStorage.getItem(consentKey) === `${cap?.price_version}` } catch { /* storage unavailable */ }
    if (!approved) { resetGesture(); setConsent(true); return }
    const gen = ++generation.current
    const owner = callbacks.current
    const mode = voiceMode
    setNotice(''); setText(''); setElapsed(0); setLevel(0); setPhase('connecting')
    owner.onStart(mode); owner.onBusy(true)
    let streamRoot = root
    if (privateSession) {
      const url = new URL(root)
      url.searchParams.set('private_dictation', 'true')
      streamRoot = url.toString()
    }
    const recorder = new SpeechCapture(streamRoot, event => {
      const current = run.current
      if (!current || gen !== current.generation) return
      if (event.session_id) current.session = event.session_id
      if (event.type === 'listening') {
        current.listening = true
        setPhase('recording')
        if (!holdTimer.current) current.recorder.connect()
      }
      if (['segment', 'partial', 'final'].includes(event.type)) {
        const key = event.item_id || ''
        const previous = current.parts.get(key)
        if (!previous?.final) current.parts.set(key, {
          text: event.text ?? previous?.text ?? '', final: event.type === 'final',
          start: event.start_ms ?? previous?.start ?? Number.MAX_SAFE_INTEGER,
        })
        current.text = [...current.parts.values()].sort((a, b) => a.start - b.start).map(p => p.text).join('')
        setText(current.text)
        if (mode === 'toggle') current.callbacks.onPreview?.(current.text)
      }
      if (event.type === 'captured') {
        setElapsed(event.audio_ms || 0)
        if ((event.audio_ms || 0) >= 300000) { current.disposition = 'draft'; current.failed = true }
      }
      if (event.type === 'limit' || (event.type === 'stopping' && event.reason && !['client_stop', 'completed'].includes(event.reason))) {
        current.disposition = 'draft'; current.failed = true
      }
      if (event.type === 'stopping' || event.type === 'limit') setPhase('finishing')
      if (event.type === 'error') {
        current.failed = true; current.disposition = 'draft'
        controls.current.interrupt(say('识别中断，文字已保留，请检查后发送。', 'Recognition interrupted. Review the retained text before sending.'))
      }
      if (event.type === 'closed') complete(event, current)
      if (event.type === 'disconnected' && run.current) {
        controls.current.interrupt(say('连接已结束，已识别文字保留为草稿。', 'Connection ended. Recognized text was kept as a draft.'))
      }
    }, setLevel)
    run.current = { generation: gen, recorder, mode, listening: false, text: '', disposition: 'draft', failed: false, session: '', parts: new Map(), callbacks: owner }
    try { await recorder.start() } catch (error) {
      if (run.current?.generation !== gen) return
      cancel()
      setNotice(error instanceof SpeechInputUnavailableError ? hints[error.code][zh ? 0 : 1] :
        error instanceof DOMException && error.name === 'NotAllowedError' ?
          say('麦克风权限被拒绝，请检查系统和浏览器权限。', 'Microphone permission denied. Check system and browser permissions.') :
          say('无法启动语音输入，请检查麦克风和网络。', 'Unable to start voice input. Check the microphone and network.'))
    }
  }
  function finish() {
    resetGesture()
    const current = run.current
    if (!current || phase === 'finishing') return
    if (!current.listening) { cancel(); return }
    current.disposition = current.mode === 'hold' && !current.failed ? 'send' : 'draft'
    setPhase('finishing')
    current.recorder.stop()
  }
  const operations = useRef({ finish, cancel })
  operations.current = { finish, cancel }
  useVoiceShortcut(shortcut, {
    allowed: () => voiceMode === 'hold' && !reason && !run.current && !gesture.current && !consent &&
      !useSettingsStore.getState().settingsOpen && !document.querySelector('[role="dialog"],dialog[open],[data-recording-shortcut]') &&
      !document.activeElement?.matches('input,select,[contenteditable="true"],textarea:not([data-testid="agent-composer-input"])') &&
      !!buttonRef.current?.getClientRects().length,
    start: () => { gesture.current = { kind: 'shortcut' }; void start() },
    finish: () => { if (gesture.current?.kind === 'shortcut') finish() },
    cancel: () => { if (gesture.current?.kind === 'shortcut') cancel() },
    interrupt: () => { if (gesture.current?.kind === 'shortcut') interrupt() },
  })
  useEffect(() => {
    const isOutside = (e: PointerEvent) => {
      const r = buttonRef.current?.getBoundingClientRect()
      return !r || e.clientX < r.left - 10 || e.clientX > r.right + 10 || e.clientY < r.top - 10 || e.clientY > r.bottom + 10
    }
    const move = (e: PointerEvent) => {
      if (gesture.current?.kind !== 'pointer' || gesture.current.pointerId !== e.pointerId) return
      gesture.current.outside = isOutside(e); setOutside(gesture.current.outside)
    }
    const up = (e: PointerEvent) => {
      if (gesture.current?.kind !== 'pointer' || gesture.current.pointerId !== e.pointerId) return
      if (holdTimer.current || isOutside(e)) operations.current.cancel()
      else operations.current.finish()
    }
    const pointerCancel = (e: PointerEvent) => {
      if (gesture.current?.pointerId === e.pointerId) controls.current.interrupt()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (run.current || gesture.current)) { e.preventDefault(); operations.current.cancel() }
      else if (gesture.current?.kind === 'space' && e.code !== 'Space') operations.current.cancel()
    }
    const releaseSpace = (e: KeyboardEvent) => {
      if (e.code === 'Space' && gesture.current?.kind === 'space') { e.preventDefault(); operations.current.finish() }
    }
    window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', pointerCancel, true); window.addEventListener('keydown', escape)
    window.addEventListener('keyup', releaseSpace, true)
    return () => {
      window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', pointerCancel, true); window.removeEventListener('keydown', escape)
      window.removeEventListener('keyup', releaseSpace, true)
    }
  }, [])
  const label = busy ? phase === 'finishing' ? say('识别收尾中', 'Finishing') : phase === 'connecting' ? say('正在开启麦克风', 'Starting microphone') :
    voiceMode === 'hold' ? outside ? say('松开取消', 'Release to cancel') : holdActionLabel || say('松开发送', 'Release to send') : say('结束录音', 'Stop recording') :
    voiceMode === 'hold' ? say('按住说话', 'Hold to talk') : say('语音输入', 'Voice input')
  const status = <div className="text-xs text-[var(--color-text-secondary)]">
    {busy && <div className={cn('rounded-t-xl border-b border-[var(--color-border)] px-3 py-2', outside ? 'bg-red-500/10' : 'bg-[var(--color-accent)]/5')}>
      <div className="flex items-center gap-2" role="status">
        <span aria-hidden="true" className={phase === 'recording' ? 'text-red-500' : 'text-[var(--color-accent)]'}>●</span>
        <span>{outside ? say('松开取消', 'Release to cancel') : phase === 'recording' ? say('正在聆听', 'Listening') : phase === 'finishing' ? say('正在完成识别…', 'Finishing recognition…') : say('正在开启麦克风…', 'Starting microphone…')}</span>
        <meter aria-label={say('麦克风音量', 'Microphone level')} min={0} max={1} value={level} className="w-10" />
        <span className="ml-auto whitespace-nowrap tabular-nums">{Math.floor(elapsed / 60000)}:{String(Math.floor(elapsed / 1000) % 60).padStart(2, '0')} / 5:00</span>
        <button type="button" onClick={cancel} className="min-h-6 px-1 underline">{say('取消', 'Cancel')}</button>
      </div>
      {voiceMode === 'hold' && phase !== 'connecting' && <p className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap text-[var(--color-text-primary)]">{text || (phase === 'recording' && say('开始说话…', 'Start speaking…'))}</p>}
    </div>}
    {!busy && notice && <div className="flex items-start gap-2 px-3 pt-2"><p role="status" className="min-w-0 flex-1">{notice}</p><button type="button" aria-label={say('关闭语音提示', 'Dismiss voice notice')} onClick={() => setNotice('')}>×</button></div>}
  </div>
  return <>
    {statusTarget ? createPortal(status, statusTarget) : status}
    <span tabIndex={reason ? 0 : undefined} aria-describedby={id} title={hint} className="group relative inline-flex shrink-0">
      <button ref={buttonRef} type="button" disabled={(!busy && !!reason) || phase === 'finishing'} aria-label={label} aria-pressed={busy} aria-describedby={id}
        onClick={() => { if (voiceMode === 'toggle') { if (run.current) finish(); else void start() } }}
        onPointerDown={e => {
          if (voiceMode !== 'hold' || e.button !== 0 || e.ctrlKey || run.current || gesture.current || reason) return
          e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture?.(e.pointerId)
          gesture.current = { kind: 'pointer', pointerId: e.pointerId }
          // Capture the first syllable immediately, but never upload a short tap.
          holdTimer.current = setTimeout(() => {
            holdTimer.current = null
            if (run.current?.listening) run.current.recorder.connect()
          }, 180)
          void start()
        }}
        onKeyDown={e => {
          if (voiceMode !== 'hold' || e.code !== 'Space' || e.repeat || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || run.current || reason) return
          e.preventDefault(); gesture.current = { kind: 'space' }; void start()
        }}
        onKeyUp={e => { if (e.code === 'Space' && gesture.current?.kind === 'space') { e.preventDefault(); finish() } }}
        className={cn('flex h-11 min-w-[100px] touch-none select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
          busy ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 text-[var(--color-accent)]' : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]', outside && 'border-red-500 text-red-500')}>
        <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          {busy && voiceMode === 'toggle' ? <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /> : <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" /></>}
        </svg><span>{label}</span>
      </button>
      {!busy && <span id={id} role="tooltip" className="pointer-events-none absolute bottom-full right-0 z-40 mb-2 hidden w-64 rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2 text-xs text-[var(--color-text-primary)] shadow group-hover:block group-focus:block group-focus-within:block">{hint}</span>}
    </span>
    {consent && createPortal(<div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4" onKeyDown={e => { if (e.key === 'Escape') setConsent(false) }}>
      <div role="dialog" aria-modal="true" aria-labelledby={`${id}-consent`} className="w-96 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-5 text-sm text-[var(--color-text-primary)] shadow-xl">
        <h2 id={`${id}-consent`} className="font-semibold">{say('启用语音输入', 'Enable voice input')}</h2>
        {privateSession && <p className="mt-3">{say(
          '私密会话也使用云端语音识别。仅发送你录制的音频，不附带会话历史、草稿或文件。',
          'Private conversations also use cloud transcription. The audio you record is sent without chat history, drafts or files.',
        )}</p>}
        <p className="mt-3">{say('语音发送至豆包识别，按秒计费。取消仍结算已处理的语音；Mira 不保存录音。', 'Audio is sent to Doubao and billed by the second, including processed audio when cancelled. Mira does not store recordings.')}</p>
        <p className="mt-2 text-xs text-[var(--color-text-secondary)]">{((cap?.units_per_minute || 0) / 10000).toFixed(2)} {say('积分/分钟 · 单次最长 5 分钟', 'credits/min · Up to 5 minutes')}</p>
        <div className="mt-4 flex justify-end gap-4"><button type="button" onClick={() => setConsent(false)}>{say('取消', 'Cancel')}</button><button type="button" autoFocus disabled={!!reason} className="text-[var(--color-accent)]" onClick={() => {
          try { localStorage.setItem(consentKey, `${cap?.price_version}`) } catch { /* storage unavailable */ }
          setConsent(false); resetGesture(); setNotice(say('已确认，请重新操作麦克风或按住快捷键开始。', 'Confirmed. Use the microphone or hold the shortcut to begin.'))
        }}>{say('同意并启用', 'Agree and enable')}</button></div>
      </div>
    </div>, document.body)}
  </>
}
