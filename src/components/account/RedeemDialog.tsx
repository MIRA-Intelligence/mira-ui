import { useEffect, useRef, useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatCredits, type AccountRedeemResult } from '@/services/account'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore, type Language } from '@/stores/settingsStore'
import { CreditsAmount, EventCredits, formatAccountDate, formatPassTime, useCreditBalances } from './AccountBits'
import { PrimaryButton, SecondaryButton } from './MiraLoginFlow'

// Only known redemption errors have user-facing messages.
export function redeemErrorMessage(code: string, lang: Language): string {
  switch (code) {
    case 'invalid_code': return t('redeemInvalid', lang)
    case 'already_redeemed': return t('redeemAlready', lang)
    case 'rate_limited': return t('redeemRateLimited', lang)
    case 'not_signed_in': return t('redeemNotSignedIn', lang)
    default: return t('redeemFailed', lang, { error: lang === 'zh' ? '请稍后重试。' : 'Please try again later.' })
  }
}

export function redeemResultMessage(result: AccountRedeemResult, lang: Language): string {
  if (result.kind === 'event') {
    const start = result.event?.starts_at
    const scheduled = result.event?.status === 'scheduled' || (start && Date.parse(start) > Date.now())
    const title = lang === 'zh'
      ? (scheduled ? '活动通行证已预约' : '活动通行证已兑换')
      : (scheduled ? 'Event Pass scheduled' : 'Event Pass redeemed')
    const models = result.event?.allowed_models.join(', ')
    const message = models ? `${title}: ${models}` : title
    const time = scheduled && start ? formatPassTime(start, lang) : null
    return time ? `${message} · ${lang === 'zh' ? `${time} 生效` : `Starts ${time}`}` : message
  }
  if (result.kind === 'plan_days' && result.plan) {
    return result.plan.status === 'scheduled'
      ? t('redeemPlanScheduled', lang, { plan: result.plan.name })
      : t('redeemPlanActive', lang, { plan: result.plan.name, date: formatAccountDate(result.plan.period_end, lang) ?? '—' })
  }
  return t('redeemCreditsAdded', lang, { amount: formatCredits(result.credits_units) })
}

type Outcome = { ok: true; result: AccountRedeemResult } | { ok: false; text: string }

function RedeemSuccess({ result, lang }: { result: AccountRedeemResult; lang: Language }) {
  const passes = useAccountStore((s) => s.account?.me?.event_passes)
  const balances = useCreditBalances(result.event ? [result.event] : passes, lang)
  return (
    <>
      <p>✓ {redeemResultMessage(result, lang)}</p>
      {result.event && balances.active.length > 0 && <EventCredits pass={result.event} lang={lang} />}
      {result.kind !== 'event' && result.balance && (
        <p className="text-[var(--color-text-secondary)]">
          {balances.label}: <CreditsAmount units={result.balance.units} lang={lang} />
        </p>
      )}
    </>
  )
}

// 兑换码: credits, Event Pass or plan days via the engine's /api/account/redeem.
export function RedeemDialog() {
  const lang = useSettingsStore((s) => s.language)
  const open = useAccountStore((s) => s.redeemOpen)
  const phase = useAccountStore((s) => s.phase)
  const close = useAccountStore((s) => s.closeRedeem)
  const openSignIn = useAccountStore((s) => s.openSignIn)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setCode('')
    setBusy(false)
    setOutcome(null)
    const timer = setTimeout(() => input.current?.focus(), 0)
    return () => clearTimeout(timer)
  }, [open])

  if (!open) return null

  const submit = async () => {
    if (!code.trim() || busy) return
    setBusy(true)
    setOutcome(null)
    try {
      const result = await useAccountStore.getState().redeem(code)
      setOutcome(result.ok ? result : { ok: false, text: redeemErrorMessage(result.code, lang) })
      if (result.ok) setCode('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center">
      <div className="absolute inset-0 bg-[var(--color-overlay)]" />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="mira-redeem-title"
        onKeyDown={(e) => { if (e.key === 'Escape' && !busy) close() }}
        className="relative w-[400px] max-w-[calc(100vw-32px)] rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-2xl"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--color-border)]">
          <h2 id="mira-redeem-title" className="text-base font-semibold text-[var(--color-text-primary)]">{t('redeemTitle', lang)}</h2>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            aria-label={t('cancel', lang)}
            className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors text-lg leading-none"
          >
            ✕
          </button>
        </div>
        {phase !== 'signedIn' ? (
          <div className="px-5 py-5 space-y-3">
            <p className="text-sm text-[var(--color-text-secondary)]">{t('redeemNotSignedIn', lang)}</p>
            <PrimaryButton onClick={() => { close(); openSignIn() }}>{t('accountSignInToMira', lang)}</PrimaryButton>
          </div>
        ) : (
          <form
            className="px-5 py-5 space-y-3"
            onSubmit={(e) => { e.preventDefault(); void submit() }}
          >
            <label htmlFor="mira-redeem-code" className="block text-sm text-[var(--color-text-secondary)]">{t('redeemLabel', lang)}</label>
            <input
              id="mira-redeem-code"
              ref={input}
              value={code}
              // Codes are Crockford base32 (upper case); typing in lower case is fine.
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="MIRA-XXXX-XXXX-XXXX-XXXX"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              className="w-full h-10 bg-[var(--color-input-bg,var(--color-bg-primary))] text-[var(--color-text-primary)] font-mono text-sm rounded-lg px-3 py-2 border border-[var(--color-border)] outline-none focus:border-[var(--color-accent)] transition-colors"
            />
            {outcome && (
              <div role={outcome.ok ? 'status' : 'alert'} className={cn('text-xs leading-relaxed', outcome.ok ? 'text-[var(--color-success)]' : 'text-red-400')}>
                {outcome.ok ? <RedeemSuccess result={outcome.result} lang={lang} /> : outcome.text}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <SecondaryButton disabled={busy} onClick={close}>{t(outcome?.ok ? 'accountDone' : 'cancel', lang)}</SecondaryButton>
              <button
                type="submit"
                disabled={busy || !code.trim()}
                className={cn(
                  'px-4 py-2 text-sm rounded-lg bg-[var(--color-accent)] text-white font-medium transition-colors',
                  busy || !code.trim() ? 'opacity-60 cursor-not-allowed' : 'hover:bg-[var(--color-accent)]/80',
                )}
              >
                {busy ? t('redeemSubmitting', lang) : t('redeemSubmit', lang)}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}
