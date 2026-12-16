import { useEffect, useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { useAccountStore } from '@/stores/accountStore'
import type { Language } from '@/stores/settingsStore'
import { accountDisplayName, BalanceNotes, CreditsAmount, useCreditBalances } from './AccountBits'

// Seconds left until ``expiresAt``, ticking once a second while shown.
function useSecondsLeft(expiresAt: number | null): number | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (expiresAt === null) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [expiresAt])
  return expiresAt === null ? null : Math.max(0, Math.ceil((expiresAt - now) / 1000))
}

function formatCountdown(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

// The Mira sign-in steps (RFC 8628 device flow run by the engine): a start
// button, then the code to confirm in the browser while the store polls,
// then the result. Shared by the onboarding / sign-in dialog, Settings and
// the Mira AI provider card; they all show the same flow from the store.
export function MiraLoginFlow({
  lang,
  startLabel,
  onDone,
  className,
}: {
  lang: Language
  // Label of the start button (default: "Sign in with Mira (free credits)").
  startLabel?: string
  // Shown as a "Done" button after a successful sign-in.
  onDone?: () => void
  className?: string
}) {
  const login = useAccountStore((s) => s.login)
  const account = useAccountStore((s) => s.account)
  const switchOffer = useAccountStore((s) => s.switchOffer)
  const startLogin = useAccountStore((s) => s.startLogin)
  const cancelLogin = useAccountStore((s) => s.cancelLogin)
  const reopenBrowser = useAccountStore((s) => s.reopenBrowser)
  const dismissSwitchOffer = useAccountStore((s) => s.dismissSwitchOffer)
  const actionError = useAccountStore((s) => s.actionError)
  const [switching, setSwitching] = useState(false)
  const waiting = login?.status === 'pending' || login?.status === 'slow_down'
  const secondsLeft = useSecondsLeft(waiting ? login.expires_at : null)
  const balances = useCreditBalances(account?.me?.event_passes, lang)

  if (login?.status === 'authorized') {
    const me = account?.me
    const switchToMiraAI = async () => {
      setSwitching(true)
      try {
        await useAccountStore.getState().useMiraAI()
      } finally {
        setSwitching(false)
      }
    }
    return (
      <div className={cn('space-y-3', className)} role="status">
        <p className="text-sm text-[var(--color-success)]">
          ✓ {t('accountLoginSucceeded', lang, { name: me ? accountDisplayName(me, lang) : '' })}
        </p>
        {me && (
          <p className="text-xs text-[var(--color-text-secondary)]">
            {balances.label}: <CreditsAmount units={me.balance.units} lang={lang} className="font-medium" />
          </p>
        )}
        {me && <BalanceNotes me={me} passes={balances.active} lang={lang} />}
        {switchOffer ? (
          <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-3 py-2 space-y-2">
            <p className="text-xs text-[var(--color-text-primary)]">{t('accountSwitchTitle', lang)}</p>
            {actionError && <p className="text-[11px] text-red-400">{t('accountSwitchFailed', lang, { error: actionError })}</p>}
            <div className="flex flex-wrap gap-2">
              <PrimaryButton disabled={switching} onClick={() => void switchToMiraAI()}>{t('accountSwitchConfirm', lang)}</PrimaryButton>
              <SecondaryButton disabled={switching} onClick={dismissSwitchOffer}>{t('accountSwitchKeep', lang)}</SecondaryButton>
            </div>
          </div>
        ) : (
          <p className="text-xs text-[var(--color-text-muted)]">{t('accountLoginReady', lang)}</p>
        )}
        {onDone && (
          <div className="flex justify-end">
            <PrimaryButton onClick={onDone}>{t('accountDone', lang)}</PrimaryButton>
          </div>
        )}
      </div>
    )
  }

  if (login?.status === 'starting') {
    return (
      <div className={cn('space-y-2', className)}>
        <PrimaryButton disabled onClick={() => {}}>{t('accountLoginStarting', lang)}</PrimaryButton>
      </div>
    )
  }

  if (waiting) {
    return (
      <div className={cn('space-y-3', className)}>
        <p className="text-xs text-[var(--color-text-secondary)]">{t('accountLoginConfirmCode', lang)}</p>
        <p
          aria-label={t('accountLoginCodeLabel', lang)}
          className="select-all rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] py-3 text-center font-mono text-2xl font-semibold tracking-[0.25em] text-[var(--color-text-primary)]"
        >
          {login.user_code}
        </p>
        <p className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]" role="status">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400 animate-pulse" aria-hidden />
          <span>{t('accountLoginWaiting', lang)}</span>
          {secondsLeft !== null && (
            <span className="ml-auto tabular-nums">{t('accountLoginExpiresIn', lang, { time: formatCountdown(secondsLeft) })}</span>
          )}
        </p>
        {login.error && <p className="text-[11px] text-[var(--color-notice-text)]">{t('accountLoginRetrying', lang, { error: login.error })}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={reopenBrowser} className="text-xs text-[var(--color-accent)] hover:underline">
            {t('accountLoginOpenAgain', lang)}
          </button>
          <button
            type="button"
            onClick={() => void cancelLogin()}
            className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
          >
            {t('cancel', lang)}
          </button>
        </div>
      </div>
    )
  }

  // Not started yet, or the last attempt ended without signing in.
  const failure = login?.status === 'expired'
    ? t('accountLoginExpired', lang)
    : login?.status === 'denied'
      ? t('accountLoginDenied', lang)
      : login?.status === 'error'
        ? t('accountLoginFailed', lang, { error: login.error ?? '' })
        : null
  return (
    <div className={cn('space-y-2', className)}>
      {failure && <p role="alert" className="text-xs text-red-400">{failure}</p>}
      <PrimaryButton onClick={() => void startLogin()}>
        {failure ? t('accountLoginRetry', lang) : startLabel ?? t('accountSignInMira', lang)}
      </PrimaryButton>
    </div>
  )
}

export function PrimaryButton({ children, disabled, onClick, className }: {
  children: React.ReactNode
  disabled?: boolean
  onClick: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'px-4 py-2 text-sm rounded-lg bg-[var(--color-accent)] text-white font-medium transition-colors',
        disabled ? 'opacity-60 cursor-not-allowed' : 'hover:bg-[var(--color-accent)]/80',
        className,
      )}
    >
      {children}
    </button>
  )
}

export function SecondaryButton({ children, disabled, onClick, className }: {
  children: React.ReactNode
  disabled?: boolean
  onClick: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'px-4 py-2 text-sm rounded-lg border border-[var(--color-border)] text-[var(--color-text-secondary)] transition-colors',
        disabled ? 'opacity-60 cursor-not-allowed' : 'hover:bg-[var(--color-bg-hover)]',
        className,
      )}
    >
      {children}
    </button>
  )
}
