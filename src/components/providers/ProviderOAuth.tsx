import { useEffect, useRef, useState } from 'react'
import { PrimaryButton, SecondaryButton } from '@/components/account/MiraLoginFlow'
import type { ConnectedEngine } from '@/hooks/useConnectedEngine'
import { t, type I18nKey } from '@/i18n'
import { isLoopbackHost, isUnencryptedRemoteEndpoint } from '@/lib/connectionSecurity'
import { providerOAuth, validChallenge, type Challenge, type OAuthProvider } from '@/services/providerOAuth'
import { useSettingsStore } from '@/stores/settingsStore'

export function ProviderOAuth({ engine, provider, name }: {
  engine: ConnectedEngine
  provider: OAuthProvider
  name: string
}) {
  const lang = useSettingsStore(s => s.language)
  const mode = useSettingsStore(s => s.deploymentMode)
  const [authorized, setAuthorized] = useState(false)
  const [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState<Challenge | null>(null)
  const [error, setError] = useState<I18nKey | null>(null)
  const [callback, setCallback] = useState('')
  const [copied, setCopied] = useState(false)
  const active = useRef<Challenge | null>(null)
  const mounted = useRef(false)
  const insecure = isUnencryptedRemoteEndpoint(engine.apiUrl)

  function cancel(id: string) {
    if (!engine.signal.aborted) void providerOAuth(engine, provider, 'cancel', { flow_id: id }).catch(() => {})
  }

  function finish(message: I18nKey | null = null) {
    active.current = null
    setFlow(null)
    setCallback('')
    setError(message)
  }

  useEffect(() => {
    mounted.current = true
    let disposed = false
    if (!insecure) {
      providerOAuth(engine, provider, 'status').then(result => {
        if (disposed || engine.signal.aborted || active.current) return
        if (result.status === 'unsupported') setError('providersOauthUpgrade')
        if (result.status === 'authenticated') setAuthorized(true)
      }).catch(() => {}) // A failed status read should not prevent a fresh sign-in.
    }
    return () => {
      disposed = true
      mounted.current = false
      if (active.current) cancel(active.current.flow_id)
      active.current = null
    }
  }, [engine, provider, insecure])

  useEffect(() => {
    if (!flow) return
    let timer: number
    const current = () => active.current === flow && !engine.signal.aborted
    const poll = async () => {
      try {
        const result = await providerOAuth(engine, provider, 'poll', { flow_id: flow.flow_id })
        if (!current()) return
        if (result.status === 'pending') timer = window.setTimeout(poll, 1500)
        else if (result.status === 'authenticated') {
          setAuthorized(true)
          finish()
        } else {
          finish(result.status === 'expired' ? 'providersOauthExpired'
            : result.status === 'denied' ? 'providersOauthDenied' : 'providersOauthFailed')
        }
      } catch {
        if (current()) {
          cancel(flow.flow_id)
          finish('providersOauthFailed')
        }
      }
    }
    timer = window.setTimeout(poll, 1500)
    return () => window.clearTimeout(timer)
  }, [engine, provider, flow])

  async function start() {
    setBusy(true)
    setError(null)
    setCopied(false)
    // Web browsers may block a tab opened after awaiting the Engine. Electron
    // sends the final HTTPS URL directly to the user's default browser.
    let popup: Window | null = null
    try {
      if (!window.electronAPI) popup = window.open('about:blank', '_blank')
      if (popup) popup.opener = null
      const manual = provider === 'openai_codex' && (mode === 'remoteSsh' || mode === 'teamServer'
        || !isLoopbackHost(new URL(engine.apiUrl, window.location.href).hostname))
      const result = await providerOAuth(engine, provider, 'start', { manual })
      if (!mounted.current || engine.signal.aborted || !validChallenge(provider, result)) {
        popup?.close()
        if (result.flow_id) cancel(result.flow_id)
        if (mounted.current && !engine.signal.aborted) {
          setError(result.status === 'unsupported' ? 'providersOauthUpgrade' : 'providersOauthFailed')
        }
        return
      }
      active.current = result
      setFlow(result)
      if (popup && !popup.closed) popup.location.replace(result.url)
      else if (window.electronAPI) window.open(result.url, '_blank', 'noopener,noreferrer')
    } catch {
      popup?.close()
      if (mounted.current && !engine.signal.aborted && !active.current) setError('providersOauthFailed')
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  async function submitCallback(challenge: Challenge) {
    setBusy(true)
    try {
      const result = await providerOAuth(engine, provider, 'callback', {
        flow_id: challenge.flow_id, url: callback.trim(),
      })
      if (active.current !== challenge) return
      setCallback('')
      setError(result.status === 'invalid_callback' ? 'providersOauthInvalid' : null)
    } catch {
      if (active.current === challenge) setError('providersOauthFailed')
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  if (insecure || error === 'providersOauthUpgrade') {
    return <p role="note" className="text-xs text-[var(--color-text-secondary)]">
      {t(insecure ? 'providersOauthSecure' : 'providersOauthUpgrade', lang)}
    </p>
  }
  return (
    <div className="space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-3 text-xs text-[var(--color-text-secondary)]">
      {flow ? (
        <>
          <div role="status" className="flex items-center gap-2">
            <span aria-hidden className="size-3 shrink-0 rounded-full border-2 border-[var(--color-accent)] border-t-transparent motion-safe:animate-spin" />
            {t(flow.user_code ? 'providersOauthDevice' : 'providersOauthWaiting', lang, { provider: name })}
          </div>
          {flow.user_code && <div className="flex items-center gap-3">
            <code className="select-all text-lg font-semibold tracking-wider text-[var(--color-text-primary)]">{flow.user_code}</code>
            <button type="button" className="text-[var(--color-accent)] hover:underline" onClick={async () => {
              try {
                await navigator.clipboard.writeText(flow.user_code)
                if (active.current === flow) setCopied(true)
              } catch { setError('providersOauthCopyFailed') }
            }}>{t(copied ? 'providersOauthCopied' : 'providersOauthCopy', lang)}</button>
          </div>}
          {provider === 'openai_codex' && <details open={flow.manual || undefined}>
            <summary className="cursor-pointer">{t('providersOauthManual', lang)}</summary>
            <p className="my-2">{t('providersOauthManualHint', lang)}</p>
            <div className="flex items-center gap-2">
              <input type="password" autoComplete="off" spellCheck={false}
                className="min-w-0 flex-1 rounded-md border border-[var(--color-border)] bg-transparent px-2 py-1.5"
                aria-label={t('providersOauthCallback', lang)} placeholder="http://localhost:1455/auth/callback?…"
                value={callback} onChange={e => setCallback(e.target.value)} />
              <SecondaryButton disabled={!callback.trim() || busy} onClick={() => void submitCallback(flow)}>
                {t('providersOauthSubmit', lang)}
              </SecondaryButton>
            </div>
          </details>}
          <div className="flex items-center justify-between">
            <a className="text-[var(--color-accent)] hover:underline" href={flow.url} target="_blank" rel="noopener noreferrer">
              {t('providersOauthReopen', lang)} ↗
            </a>
            <SecondaryButton className="py-1 text-xs" onClick={() => { cancel(flow.flow_id); finish() }}>
              {t('cancel', lang)}
            </SecondaryButton>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span role="status" className={authorized ? 'text-[var(--color-success)]' : ''}>
            {authorized ? '✓ ' : ''}{t(authorized ? 'providersOauthReady' : 'providersOauthNote', lang, { provider: name })}
          </span>
          <PrimaryButton disabled={busy} className="shrink-0 px-3 py-1.5 text-xs" onClick={() => void start()}>
            {t(busy ? 'providersOauthOpening' : authorized ? 'providersOauthAgain' : 'providersOauthStart', lang)}
            {!busy && <span aria-hidden> ↗</span>}
          </PrimaryButton>
        </div>
      )}
      {error && <p role="alert" className="text-red-500">{t(error, lang)}</p>}
    </div>
  )
}
