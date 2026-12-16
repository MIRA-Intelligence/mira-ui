import { useEffect, useId, useRef, useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { accountSiteUrl, formatCredits, openAccountPage } from '@/services/account'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { accountDisplayName, AccountAvatar, BalanceNotes, CreditsAmount, PlanBadge, useCreditBalances } from './AccountBits'

// Top-bar Mira account menu: avatar with the 积分 balance, opening a card
// with the plan, Redeem, Settings → Account and Sign out. Signed out it is a
// small "Sign in" button. Hidden in Team server mode and when the engine has
// accounts off (or predates them).
export function AccountMenu() {
  const lang = useSettingsStore((s) => s.language)
  const deploymentMode = useSettingsStore((s) => s.deploymentMode)
  const openSettings = useSettingsStore((s) => s.openSettings)
  const phase = useAccountStore((s) => s.phase)
  const account = useAccountStore((s) => s.account)
  const me = phase === 'signedIn' ? account?.me : null
  const balances = useCreditBalances(me?.event_passes, lang)
  const openSignIn = useAccountStore((s) => s.openSignIn)
  const openRedeem = useAccountStore((s) => s.openRedeem)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); button.current?.focus() }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  if (deploymentMode === 'teamServer') return null

  if (phase === 'signedOut') {
    return (
      <button
        type="button"
        onClick={openSignIn}
        data-drag-region="no-drag"
        title={t('accountSignedOutHint', lang)}
        className="h-8 px-3 rounded-full border border-[var(--color-border)] text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] transition-colors"
      >
        {t('accountSignIn', lang)}
      </button>
    )
  }

  if (!me || !account) return null
  const name = accountDisplayName(me, lang)
  const regular = t('accountCreditsValue', lang, { amount: formatCredits(me.balance.units) })

  const run = (action: () => void) => () => {
    setOpen(false)
    action()
  }

  const signOut = async () => {
    setBusy(true)
    try {
      await useAccountStore.getState().logout()
    } finally {
      setBusy(false)
      setOpen(false)
    }
  }

  return (
    <div ref={root} className="relative" data-drag-region="no-drag">
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('accountMenuLabel', lang)}
        title={[name, `${balances.label}: ${regular}`, balances.compact].filter(Boolean).join(' · ')}
        onClick={() => setOpen((value) => !value)}
        className="flex h-8 items-center gap-2 rounded-full pl-1 pr-3 hover:bg-[var(--color-bg-hover)] transition-colors"
      >
        <AccountAvatar me={me} size={24} />
        <span className={cn('text-xs tabular-nums text-[var(--color-text-secondary)]', me.balance.units < 0 && 'text-red-400')}>
          {formatCredits(me.balance.units)}
        </span>
        {balances.compact && <span className="text-xs tabular-nums text-[var(--color-accent)]">{balances.compact}</span>}
      </button>
      {open && (
        <section
          id={menuId}
          role="dialog"
          aria-label={t('accountMenuLabel', lang)}
          className="absolute right-0 top-full z-50 mt-2 w-[280px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-xl text-[var(--color-text-primary)]"
        >
          <div className="flex items-center gap-2.5 px-3 py-3 border-b border-[var(--color-border)]">
            <AccountAvatar me={me} size={32} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium truncate">{name}</p>
              {me.user.email && me.user.email !== name && <p className="text-[11px] text-[var(--color-text-muted)] truncate">{me.user.email}</p>}
            </div>
            <PlanBadge plan={me.plan} lang={lang} />
          </div>
          <div className="px-3 py-2 space-y-1 border-b border-[var(--color-border)]">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="text-[var(--color-text-muted)]">{balances.label}</span>
              <CreditsAmount units={me.balance.units} lang={lang} className="font-medium" />
            </div>
            <BalanceNotes me={me} passes={balances.active} lang={lang} />
            {account.stale && <p className="text-[11px] text-[var(--color-notice-text)]">{t('accountStale', lang)}</p>}
          </div>
          <div className="py-1 text-xs">
            <MenuItem onClick={run(openRedeem)}>{t('accountRedeem', lang)}</MenuItem>
            <MenuItem onClick={run(openSettings)}>{t('accountOpenSettings', lang)}</MenuItem>
            <MenuItem onClick={run(() => openAccountPage(accountSiteUrl(account)))}>{t('accountManage', lang)} ↗</MenuItem>
            <MenuItem disabled={busy} onClick={() => void signOut()}>{t('accountSignOut', lang)}</MenuItem>
          </div>
        </section>
      )}
    </div>
  )
}

function MenuItem({ children, disabled, onClick }: { children: React.ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'block w-full px-3 py-1.5 text-left text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]',
        disabled && 'opacity-60 cursor-not-allowed',
      )}
    >
      {children}
    </button>
  )
}
