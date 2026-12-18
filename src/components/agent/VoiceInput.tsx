import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import {
  isPrivateSession,
  usePrivacyStore,
  privacyKey,
} from '@/stores/privacyStore'
import {
  SpeechCapture,
  SpeechInputUnavailableError,
  speechInputUnavailableReason,
  speechCapabilities,
  speechUrl,
  speechEndpoint,
  type SpeechCapabilities,
  type SpeechEvent,
} from '@/services/speech'

type Props = {
  sessionId: string | null
  scope: 'chat' | 'project'
  disabled?: boolean
  onBusy: (busy: boolean) => void
  onStart: () => void
  onInsert: (text: string) => void
}
export function voiceDisabledReason(
  phase: string,
  stale: boolean,
  balance: number | undefined,
  privateSession: boolean,
  cap: SpeechCapabilities | null,
): string | null {
  if (privateSession) return 'private_session'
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
    '当前会话不允许使用云端语音识别',
    'Cloud speech recognition is unavailable in private sessions',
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
export function VoiceInput({
  sessionId,
  scope,
  disabled,
  onBusy,
  onStart,
  onInsert,
}: Props) {
  const account = useAccountStore((s) => s.account),
    phase = useAccountStore((s) => s.phase),
    refreshed = useAccountStore((s) => s.refreshedAt)
  const base = useSettingsStore((s) => s.apiUrl),
    lang = useSettingsStore((s) => s.language),
    mode = useSettingsStore((s) => s.deploymentMode)
  const privateSession = usePrivacyStore(
    (s) => !!(sessionId && s.privateSessions[privacyKey(sessionId, base)]),
  )
  const zh = lang === 'zh'
  const say = (a: string, b: string) => (zh ? a : b)
  const [listening, setListening] = useState(false)
  const [cap, setCap] = useState<SpeechCapabilities | null>(null),
    [busy, setBusy] = useState(false),
    [consent, setConsent] = useState(false),
    [finishing, setFinishing] = useState(false),
    [parts, setParts] = useState<
      Array<{ id: string; text: string; final: boolean; start: number }>
    >([]),
    [elapsed, setElapsed] = useState(0),
    [level, setLevel] = useState(0),
    [notice, setNotice] = useState(''),
    [recover, setRecover] = useState(false)
  const capture = useRef<SpeechCapture | null>(null),
    generation = useRef(0),
    cancelled = useRef(false),
    completed = useRef(false),
    cloudId = useRef(''),
    textRef = useRef(''),
    partsRef = useRef(parts),
    busyRef = useRef(false),
    id = useId()
  const callbacks = useRef({ onBusy, onStart, onInsert })
  callbacks.current = { onBusy, onStart, onInsert }
  const root = speechUrl(base, scope, sessionId || '')
  useEffect(() => {
    const ac = new AbortController()
    setCap(null)
    if (
      sessionId &&
      phase === 'signedIn' &&
      !privateSession &&
      mode !== 'teamServer'
    )
      void speechCapabilities(root, ac.signal)
        .then((v) => {
          if (!ac.signal.aborted) setCap(v)
        })
        .catch(() => {
          if (!ac.signal.aborted)
            setCap({
              available: false,
              reason: 'unavailable',
            } as SpeechCapabilities)
        })
    return () => ac.abort()
  }, [root, phase, refreshed, privateSession, mode])
  useLayoutEffect(() => {
    generation.current++
    setConsent(false)
    setBusy(false)
    busyRef.current = false
    setRecover(false)
    setParts([])
    setNotice('')
    callbacks.current.onBusy(false)
    return () => {
      generation.current++
      capture.current?.dispose()
      capture.current = null
      callbacks.current.onBusy(false)
    }
  }, [base, sessionId, scope])
  useEffect(() => {
    if (
      busyRef.current &&
      (phase !== 'signedIn' || privateSession || mode === 'teamServer')
    ) {
      cancelled.current = true
      capture.current?.dispose()
      setBusy(false)
      busyRef.current = false
      callbacks.current.onBusy(false)
      setParts([])
    }
  }, [phase, privateSession, mode])
  useLayoutEffect(() => { callbacks.current.onBusy(busy || recover) }, [busy, recover])
  useEffect(() => {
    const stop = () => capture.current?.stop()
    window.addEventListener('pagehide', stop)
    const hidden = () => {
      if (document.hidden && busyRef.current) stop()
    }
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [])
  const reason =
    disabled || !sessionId || mode === 'teamServer'
      ? 'unavailable'
      : voiceDisabledReason(
          phase,
          !!account?.stale,
          account?.me?.balance.units,
          privateSession,
          cap,
        ) ?? speechInputUnavailableReason()
  const hint = reason
    ? (hints[reason] || hints.unavailable)[zh ? 0 : 1]
    : say(
        `语音输入 · ${(cap!.units_per_minute / 10000).toFixed(2)} 积分/分钟`,
        `Voice input · ${(cap!.units_per_minute / 10000).toFixed(2)} credits/min`,
      )
  const start = async () => {
    if (reason || busyRef.current || isPrivateSession(sessionId)) return
    cloudId.current = ''
    setConsent(false)
    setRecover(false)
    setNotice('')
    setParts([])
    partsRef.current = []
    textRef.current = ''
    setElapsed(0)
    setListening(false)
    setFinishing(false)
    cancelled.current = false
    completed.current = false
    setBusy(true)
    busyRef.current = true
    callbacks.current.onBusy(true)
    callbacks.current.onStart()
    const gen = ++generation.current
    capture.current?.dispose()
    const event = (e: SpeechEvent) => {
      if (gen !== generation.current) return
      if (e.session_id) cloudId.current = e.session_id
      if (e.type === 'ready') setListening(true)
      if (e.type === 'segment' || e.type === 'partial' || e.type === 'final') {
        const current = partsRef.current.find((p) => p.id === e.item_id)
        const next = current
          ? { ...current }
          : {
              id: e.item_id || '',
              text: '',
              final: false,
              start: Number.MAX_SAFE_INTEGER,
            }
        if (e.start_ms !== undefined) next.start = e.start_ms
        if (!next.final && e.text !== undefined) {
          next.text = e.text
          next.final = e.type === 'final'
        }
        partsRef.current = [
          ...partsRef.current.filter((p) => p.id !== next.id),
          next,
        ].sort((a, b) => a.start - b.start)
        textRef.current = partsRef.current.map((p) => p.text).join('')
        setParts(partsRef.current)
      }
      if (e.type === 'captured') setElapsed(e.audio_ms || 0)
      if (e.type === 'stopping') setFinishing(true)
      if (e.type === 'error') {
        setNotice(
          say(
            '识别中断，已收到的文字可以保留。',
            'Recognition interrupted. You can keep the received text.',
          ),
        )
        setRecover(true)
      }
      if (e.type === 'closed') {
        completed.current = true
        setBusy(false)
        busyRef.current = false
        callbacks.current.onBusy(false)
        setNotice(
          say(
            `语音输入 · 消耗 ${((e.cost_units || 0) / 10000).toFixed(4)} 积分`,
            `Voice input · ${((e.cost_units || 0) / 10000).toFixed(4)} credits`,
          ),
        )
        if (!cancelled.current) {
          if (e.status === 'completed') {
            if (textRef.current.trim()) callbacks.current.onInsert(textRef.current)
            setParts([])
            setRecover(false)
          } else setRecover(true)
        } else {
          setParts([])
          setRecover(false)
        }
        void useAccountStore.getState().refresh({ force: true })
      }
      if (e.type === 'disconnected' && !completed.current) {
        const session = cloudId.current
        if (session)
          void (async () => {
            for (let attempt = 0; attempt < 6; attempt++) {
              await new Promise((resolve) => setTimeout(resolve, 3000))
              if (gen !== generation.current) return
              try {
                const result = await fetch(
                  speechEndpoint(root, `/sessions/${session}`),
                )
                if (!result.ok) continue
                const row = await result.json()
                if (row.closed) {
                  setNotice(
                    say(
                      `语音输入 · 消耗 ${(row.cost_units / 10000).toFixed(4)} 积分`,
                      `Voice input · ${(row.cost_units / 10000).toFixed(4)} credits`,
                    ),
                  )
                  void useAccountStore.getState().refresh({ force: true })
                  return
                }
              } catch {}
            }
          })()
        setBusy(false)
        busyRef.current = false
        callbacks.current.onBusy(false)
        if (!cancelled.current) {
          setRecover(true)
          setNotice(
            say(
              '连接已结束，请检查并保留已识别文字。',
              'Connection ended. Review and keep the recognized text.',
            ),
          )
        }
        void useAccountStore.getState().refresh({ force: true })
      }
    }
    const recorder = new SpeechCapture(root, event, setLevel)
    capture.current = recorder
    try {
      await recorder.start()
    } catch (err) {
      recorder.dispose()
      if (gen !== generation.current) return
      setBusy(false)
      busyRef.current = false
      callbacks.current.onBusy(false)
      setNotice(
        err instanceof SpeechInputUnavailableError
          ? hints[err.code][zh ? 0 : 1]
          : err instanceof DOMException && err.name === 'NotAllowedError'
            ? say(
                '麦克风权限被拒绝，请在浏览器网站设置和系统设置中允许麦克风访问。',
                'Microphone permission denied. Allow microphone access in your browser site settings and system settings.',
              )
            : say(
                '无法启动语音输入，请检查麦克风和网络。',
                'Unable to start voice input. Check your microphone and network.',
              ),
      )
    }
  }
  return (
    <div className="relative mb-1 mr-1 shrink-0">
      <span
        tabIndex={reason ? 0 : undefined}
        aria-describedby={id}
        title={hint}
        className="group relative inline-flex"
      >
        <button
          type="button"
          disabled={!!reason || busy || recover}
          aria-label={say('语音输入', 'Voice input')}
          aria-describedby={id}
          onClick={() => {
            let approved = false
            try {
              approved =
                localStorage.getItem('mira:speech:consent') ===
                `${cap?.price_version}`
            } catch {}
            if (approved) void start()
            else setConsent(true)
          }}
          className="size-8 rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:text-[var(--color-text-muted)] disabled:opacity-40"
        >
          <svg
            aria-hidden="true"
            className="mx-auto size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" />
          </svg>
        </button>
        <span
          id={id}
          role="tooltip"
          className="pointer-events-none absolute bottom-full right-0 z-40 mb-2 hidden w-56 rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2 text-xs text-[var(--color-text-primary)] shadow group-hover:block group-focus:block group-focus-within:block"
        >
          {hint}
        </span>
      </span>
      {(consent || busy || recover || notice) && (
        <div className="absolute bottom-11 right-0 z-30 w-80 max-w-[75vw] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-xs text-[var(--color-text-primary)] shadow-xl">
          {consent ? (
            <>
              <p>{hint}</p>
              <p className="mt-2">
                {say(
                  '语音会发送至豆包识别，按秒计费。取消输入仍结算已发生的识别费用。Mira 不保存录音。',
                  'Audio is sent to Doubao and billed by the second, including processed audio when cancelled. Mira does not store recordings.',
                )}
              </p>
              <div className="mt-3 flex justify-end gap-3">
                <button onClick={() => setConsent(false)}>
                  {say('取消', 'Cancel')}
                </button>
                <button
                  disabled={!!reason}
                  onClick={() => {
                    try {
                      localStorage.setItem(
                        'mira:speech:consent',
                        `${cap?.price_version}`,
                      )
                    } catch {}
                    void start()
                  }}
                >
                  {say('开始使用', 'Start')}
                </button>
              </div>
            </>
          ) : (
            <>
              {busy && (
                <div className="flex items-center gap-2">
                  <span className="text-red-500">●</span>
                  {finishing
                    ? say('正在完成识别…', 'Finishing…')
                    : listening
                      ? say('正在聆听', 'Listening')
                      : say('正在连接…', 'Connecting…')}{' '}
                  <span>
                    {Math.floor(elapsed / 60000)}:
                    {String(Math.floor(elapsed / 1000) % 60).padStart(2, '0')}
                  </span>
                  <meter
                    aria-label={say('麦克风音量', 'Microphone level')}
                    min={0}
                    max={1}
                    value={level}
                    className="w-12"
                  />
                </div>
              )}
              <div className="my-2 max-h-40 overflow-y-auto whitespace-pre-wrap">
                {parts.map((p) => (
                  <span
                    key={p.id}
                    className={
                      p.final ? '' : 'text-[var(--color-text-secondary)]'
                    }
                  >
                    {p.text}
                  </span>
                ))}
              </div>
              {busy && (
                <p>
                  {say('预计消耗', 'Estimated cost')}:{' '}
                  {(
                    (Math.ceil(elapsed / 1000) * (cap?.units_per_minute || 0)) /
                    60 /
                    10000
                  ).toFixed(4)}{' '}
                  {say('积分', 'credits')}
                </p>
              )}
              {notice && <p role="status">{notice}</p>}
              <div className="mt-3 flex justify-end gap-3">
                {busy ? (
                  <>
                    <button
                      onClick={() => {
                        cancelled.current = true
                        capture.current?.stop(true)
                        setFinishing(true)
                        setParts([])
                      }}
                    >
                      {say('取消', 'Cancel')}
                    </button>
                    <button
                      disabled={finishing}
                      onClick={() => {
                        setFinishing(true)
                        capture.current?.stop()
                      }}
                    >
                      {say('完成', 'Done')}
                    </button>
                  </>
                ) : recover ? (
                  <>
                    <button
                      onClick={() => {
                        setRecover(false)
                        setParts([])
                        setNotice('')
                      }}
                    >
                      {say('丢弃', 'Discard')}
                    </button>
                    <button
                      onClick={() => {
                        if (textRef.current.trim()) callbacks.current.onInsert(textRef.current)
                        setRecover(false)
                        setParts([])
                        setNotice('')
                      }}
                    >
                      {say('保留文字', 'Keep text')}
                    </button>
                  </>
                ) : (
                  <button onClick={() => setNotice('')}>
                    {say('关闭', 'Close')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
