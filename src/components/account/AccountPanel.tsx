import { useEffect, useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { accountSiteUrl, fetchAccountUsage, formatCredits, openAccountPage, type AccountUsage, type AccountUsageRow } from '@/services/account'
import { formatTokens } from '@/services/teamUsage'
import { useAccountStore } from '@/stores/accountStore'
import type { Language } from '@/stores/settingsStore'
import { accountDisplayName, AccountAvatar, BalanceNotes, CreditsAmount, PlanBadge, useCreditBalances } from './AccountBits'
import { MiraLoginFlow } from './MiraLoginFlow'

export const ACCOUNT_USAGE_DAYS = 30

// Settings → Account: who is signed in, plan, 积分 balance, 30-day usage,
// redeem, manage on the web and sign out. Signed out it runs the sign-in
// flow in place.
export function AccountPanel({ lang }: { lang: Language }) {
  const phase = useAccountStore((s) => s.phase)
  const account = useAccountStore((s) => s.account)
  const openRedeem = useAccountStore((s) => s.openRedeem)
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)

  useEffect(() => {
    void useAccountStore.getState().refresh()
  }, [])

  const me = phase === 'signedIn' ? account?.me ?? null : null
  const balances = useCreditBalances(me?.event_passes, lang)

  if (!me || !account) {
    return (
      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-4 py-4 space-y-3">
        <p className="text-[11px] text-[var(--color-text-muted)] leading-relaxed">{t('accountSignedOutHint', lang)}</p>
        <MiraLoginFlow lang={lang} />
      </div>
    )
  }

  const signOut = async () => {
    setSigningOut(true)
    setSignOutError(null)
    try {
      if (!(await useAccountStore.getState().logout())) setSignOutError(useAccountStore.getState().actionError)
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] divide-y divide-[var(--color-border)]">
      <div className="flex items-center gap-3 px-4 py-3">
        <AccountAvatar me={me} size={40} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-[var(--color-text-primary)] truncate">{accountDisplayName(me, lang)}</p>
          {me.user.email && me.user.email !== accountDisplayName(me, lang) && (
            <p className="text-[11px] text-[var(--color-text-muted)] truncate">{me.user.email}</p>
          )}
        </div>
        <PlanBadge plan={me.plan} lang={lang} withPeriod />
      </div>

      <div className="px-4 py-3 space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] text-[var(--color-text-muted)]">{balances.label}</p>
            <CreditsAmount units={me.balance.units} lang={lang} className="text-lg font-semibold text-[var(--color-text-primary)]" />
          </div>
          <SmallAction onClick={openRedeem}>{t('accountRedeem', lang)}</SmallAction>
        </div>
        <BalanceNotes me={me} passes={balances.active} lang={lang} />
        {account.stale && <p className="text-[11px] text-[var(--color-notice-text)]">{t('accountStale', lang)}</p>}
      </div>

      <AccountUsagePanel lang={lang} />

      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <button
          type="button"
          onClick={() => openAccountPage(accountSiteUrl(account))}
          className="text-xs text-[var(--color-accent)] hover:underline"
        >
          {t('accountManage', lang)} ↗
        </button>
        <div className="flex items-center gap-2">
          {signOutError && <span className="text-[11px] text-red-400">{signOutError}</span>}
          <SmallAction disabled={signingOut} onClick={() => void signOut()} muted>{t('accountSignOut', lang)}</SmallAction>
        </div>
      </div>
    </div>
  )
}

// YYYY-MM-DD of the last ``count`` days ending ``end`` (usage day buckets
// follow the Asia/Shanghai calendar day).
export function usageDayKeys(end: string, count: number): string[] {
  const [year, month, day] = end.split('-').map(Number)
  const keys: string[] = []
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    keys.push(new Date(Date.UTC(year, month - 1, day - offset)).toISOString().slice(0, 10))
  }
  return keys
}

function shanghaiToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

function tokensOf(row: AccountUsageRow): number {
  return row.prompt_tokens + row.completion_tokens
}

function AccountUsagePanel({ lang }: { lang: Language }) {
  const [usage, setUsage] = useState<AccountUsage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const balance = useAccountStore((s) => s.account?.me?.balance.units)

  // Again whenever the balance moved (Mira AI turns, a redeem, ...).
  useEffect(() => {
    let cancelled = false
    fetchAccountUsage(ACCOUNT_USAGE_DAYS)
      .then((value) => { if (!cancelled) { setUsage(value); setError(null) } })
      .catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)) })
    return () => { cancelled = true }
  }, [balance])

  return (
    <div className="px-4 py-3 space-y-3" aria-label={t('accountUsageTitle', lang)}>
      {!!usage?.speech?.recent.length && <section><p className="text-xs font-medium">{lang==='zh'?'语音输入':'Voice input'} · {formatCredits(usage.speech.totals.cost_units)}</p><p className="text-[11px] text-[var(--color-text-secondary)]">{lang==='zh'?'总消费':'Total spend'}: {formatCredits(usage.total_cost_units ?? usage.totals.cost_units)}</p><div className="mt-2 max-h-40 space-y-1 overflow-y-auto">{usage.speech.recent.map(row=><div key={row.id} className="flex justify-between gap-2 text-[11px]"><span>{new Date(row.created_at).toLocaleString()} · {row.device_name}</span><span>{Math.ceil(row.duration_ms/1000)}s · {formatCredits(row.cost_units)}{row.closed?'':lang==='zh'?'（结算中）':' (pending)'}</span></div>)}</div></section>}

      <p className="text-xs font-medium text-[var(--color-text-secondary)]">{t('accountUsageTitle', lang)}</p>
      {!usage ? (
        <p className={cn('text-[11px]', error ? 'text-red-400' : 'text-[var(--color-text-muted)]')}>
          {error ? t('accountUsageFailed', lang, { error }) : t('accountUsageLoading', lang)}
        </p>
      ) : usage.totals.requests === 0 && !usage.speech?.recent.length ? (
        <p className="text-[11px] text-[var(--color-text-muted)]">{t('accountUsageEmpty', lang)}</p>
      ) : (
        <>
          <p className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
            {t('accountUsageTotals', lang, {
              requests: usage.totals.requests.toLocaleString('en-US'),
              tokens: formatTokens(tokensOf(usage.totals)),
              credits: formatCredits(usage.totals.cost_units),
            })}
          </p>
          <UsageByDay usage={usage} lang={lang} />
          <UsageByModel usage={usage} lang={lang} />
        </>
      )}
    </div>
  )
}

function UsageByDay({ usage, lang }: { usage: AccountUsage; lang: Language }) {
  const byDate = new Map(usage.days.map((day) => [day.date, day]))
  const latest = usage.days.reduce((max, day) => (day.date > max ? day.date : max), shanghaiToday())
  const keys = usageDayKeys(latest, ACCOUNT_USAGE_DAYS)
  const peak = Math.max(1, ...usage.days.map((day) => day.cost_units))
  return (
    <div>
      <p className="mb-1 text-[10px] uppercase tracking-wider text-[var(--color-text-muted)]">{t('accountUsageByDay', lang)}</p>
      <div role="img" aria-label={t('accountUsageByDay', lang)} className="flex h-14 items-end gap-px">
        {keys.map((key) => {
          const day = byDate.get(key)
          const cost = day?.cost_units ?? 0
          const title = t('accountUsageDayTooltip', lang, {
            date: key,
            credits: formatCredits(cost),
            requests: (day?.requests ?? 0).toLocaleString('en-US'),
          })
          return (
            <div key={key} title={title} className="flex h-full flex-1 items-end">
              <div
                className={cn('w-full rounded-sm', cost > 0 ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-bg-tertiary)]')}
                style={{ height: cost > 0 ? `${Math.max(6, Math.round((cost / peak) * 100))}%` : '2px' }}
              />
            </div>
          )
        })}
      </div>
      <div className="mt-0.5 flex justify-between text-[10px] text-[var(--color-text-muted)] tabular-nums">
        <span>{keys[0].slice(5)}</span>
        <span>{keys[keys.length - 1].slice(5)}</span>
      </div>
    </div>
  )
}

function UsageByModel({ usage, lang }: { usage: AccountUsage; lang: Language }) {
  const models = [...usage.models].sort((a, b) => b.cost_units - a.cost_units)
  const total = Math.max(1, usage.totals.cost_units)
  return (
    <table className="w-full text-[11px]">
      <caption className="mb-1 text-left text-[10px] uppercase tracking-wider text-[var(--color-text-muted)]">{t('accountUsageByModel', lang)}</caption>
      <thead className="text-[var(--color-text-muted)]">
        <tr>
          <th className="py-1 text-left font-medium">{t('accountUsageModel', lang)}</th>
          <th className="py-1 text-right font-medium">{t('accountUsageRequests', lang)}</th>
          <th className="py-1 text-right font-medium">{t('accountUsageTokens', lang)}</th>
          <th className="py-1 pl-3 text-right font-medium">{t('accountUsageCredits', lang)}</th>
        </tr>
      </thead>
      <tbody className="text-[var(--color-text-secondary)]">
        {models.map((row) => (
          <tr key={row.model} className="border-t border-[var(--color-border)]">
            <td className="py-1 pr-2 font-mono truncate max-w-[180px]" title={row.model}>{row.model}</td>
            <td className="py-1 text-right tabular-nums">{row.requests.toLocaleString('en-US')}</td>
            <td className="py-1 text-right tabular-nums" title={tokensOf(row).toLocaleString('en-US')}>{formatTokens(tokensOf(row))}</td>
            <td className="py-1 pl-3 text-right tabular-nums">
              <div className="ml-auto w-[88px] space-y-0.5">
                <div>{formatCredits(row.cost_units)}</div>
                <div className="h-1 rounded-full bg-[var(--color-bg-tertiary)] overflow-hidden">
                  <div className="h-full rounded-full bg-[var(--color-accent)]" style={{ width: `${Math.round((row.cost_units / total) * 100)}%` }} />
                </div>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function SmallAction({ children, disabled, onClick, muted = false }: {
  children: React.ReactNode
  disabled?: boolean
  onClick: () => void
  muted?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'px-3 py-1.5 text-xs rounded-lg border transition-colors',
        disabled
          ? 'opacity-60 cursor-not-allowed border-[var(--color-border)] text-[var(--color-text-muted)]'
          : muted
            ? 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
            : 'border-[var(--color-accent)] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/10',
      )}
    >
      {children}
    </button>
  )
}
