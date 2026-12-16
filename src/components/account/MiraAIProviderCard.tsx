import { t } from '@/i18n'
import { accountSiteUrl, openAccountPage } from '@/services/account'
import { useAccountStore } from '@/stores/accountStore'
import type { Language } from '@/stores/settingsStore'
import { accountDisplayName, AccountAvatar, BalanceNotes, CreditsAmount, PlanBadge, useCreditBalances } from './AccountBits'
import { MiraLoginFlow } from './MiraLoginFlow'

// The account part of the Mira AI provider page (in place of an API key):
// signed out, the sign-in flow; signed in, who, plan, balance and Redeem.
export function MiraAIProviderCard({ lang }: { lang: Language }) {
  const phase = useAccountStore((s) => s.phase)
  const account = useAccountStore((s) => s.account)
  const openRedeem = useAccountStore((s) => s.openRedeem)
  const me = phase === 'signedIn' ? account?.me ?? null : null
  const balances = useCreditBalances(me?.event_passes, lang)

  if (phase === 'disabled') {
    return (
      <p role="note" className="rounded-lg border border-[var(--color-notice-border)] bg-[var(--color-notice-bg)] px-3 py-2 text-[11px] text-[var(--color-notice-text)]">
        {t('providersMiraDisabled', lang)}
      </p>
    )
  }

  if (!me || !account) {
    return (
      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-4 py-4 space-y-3">
        <p className="text-xs leading-relaxed text-[var(--color-text-secondary)]">{t('accountSignedOutHint', lang)}</p>
        <MiraLoginFlow lang={lang} />
      </div>
    )
  }

  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] divide-y divide-[var(--color-border)]">
      <div className="flex items-center gap-3 px-4 py-3">
        <AccountAvatar me={me} size={28} />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-[var(--color-text-primary)] truncate">{t('providersMiraSignedInAs', lang, { name: accountDisplayName(me, lang) })}</p>
          {me.user.email && me.user.email !== accountDisplayName(me, lang) && (
            <p className="text-[11px] text-[var(--color-text-muted)] truncate">{me.user.email}</p>
          )}
        </div>
        <PlanBadge plan={me.plan} lang={lang} withPeriod />
      </div>
      <div className="px-4 py-3 space-y-1.5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-[var(--color-text-muted)]">{balances.label}</span>
          <CreditsAmount units={me.balance.units} lang={lang} className="text-sm font-semibold text-[var(--color-text-primary)]" />
          <div className="ml-auto flex items-center gap-3">
            <button
              type="button"
              onClick={() => openAccountPage(accountSiteUrl(account))}
              className="text-[11px] text-[var(--color-accent)] hover:underline"
            >
              {t('accountManage', lang)} ↗
            </button>
            <button
              type="button"
              onClick={openRedeem}
              className="px-3 py-1.5 text-xs rounded-lg border border-[var(--color-accent)] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/10 transition-colors"
            >
              {t('accountRedeem', lang)}
            </button>
          </div>
        </div>
        <BalanceNotes me={me} passes={balances.active} lang={lang} />
        {account.stale && <p className="text-[11px] text-[var(--color-notice-text)]">{t('accountStale', lang)}</p>}
        <p className="text-[11px] text-[var(--color-text-muted)]">{t('providersMiraManaged', lang)}</p>
      </div>
    </div>
  )
}
