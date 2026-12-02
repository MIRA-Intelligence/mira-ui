import { useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatCredits, isWebUrl, type AccountMe, type AccountPlan } from '@/services/account'
import type { Language } from '@/stores/settingsStore'

// Small pieces shared by the account surfaces (top bar menu, Settings,
// Providers, sign-in dialog).

export function accountDisplayName(me: AccountMe, lang: Language): string {
  return me.user.display_name || me.user.email || t('accountMenuLabel', lang)
}

export function formatAccountDate(value: string | null, lang: Language): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}

function initials(me: AccountMe): string {
  const source = (me.user.display_name || me.user.email || '?').trim()
  const words = source.split(/[\s@._-]+/).filter(Boolean)
  const letters = words.length > 1 ? `${words[0][0]}${words[1][0]}` : source.slice(0, 2)
  return letters.toUpperCase()
}

export function AccountAvatar({ me, size = 32, className }: { me: AccountMe; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false)
  const url = me.user.avatar_url
  if (url && isWebUrl(url) && !failed) {
    return (
      <img
        src={url}
        alt=""
        referrerPolicy="no-referrer"
        width={size}
        height={size}
        onError={() => setFailed(true)}
        className={cn('rounded-full object-cover shrink-0', className)}
        style={{ width: size, height: size }}
      />
    )
  }
  return (
    <span
      aria-hidden
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)]/20 text-[var(--color-accent)] font-semibold', className)}
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.38)) }}
    >
      {initials(me)}
    </span>
  )
}

export function PlanBadge({ plan, lang, withPeriod = false }: { plan: AccountPlan; lang: Language; withPeriod?: boolean }) {
  const until = withPeriod ? formatAccountDate(plan.period_end, lang) : null
  return (
    <span className="inline-flex items-center gap-1 shrink-0">
      <span className="rounded px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide bg-[var(--color-accent)]/15 text-[var(--color-accent)]">
        {plan.name}
      </span>
      {until && <span className="text-[11px] text-[var(--color-text-muted)]">{t('accountPlanUntil', lang, { date: until })}</span>}
    </span>
  )
}

// "1,234.56 credits", red while the balance is negative.
export function CreditsAmount({ units, lang, className }: { units: number; lang: Language; className?: string }) {
  return (
    <span className={cn('tabular-nums', units < 0 && 'text-red-400', className)} title={`${units.toLocaleString('en-US')} units`}>
      {t('accountCreditsValue', lang, { amount: formatCredits(units) })}
    </span>
  )
}

export function DebtNotice({ me, lang }: { me: AccountMe; lang: Language }) {
  if (me.balance.debt_units <= 0 && me.balance.units >= 0) return null
  const owed = me.balance.debt_units > 0 ? me.balance.debt_units : -me.balance.units
  return (
    <p role="note" className="text-[11px] leading-relaxed text-[var(--color-notice-text)]">
      {t('accountDebt', lang, { amount: formatCredits(owed) })}
    </p>
  )
}
