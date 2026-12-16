import { useEffect, useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatCredits, isActiveEventPass, isWebUrl, type AccountEventPass, type AccountMe, type AccountPlan } from '@/services/account'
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
    <span className={cn('tabular-nums', units < 0 && 'text-red-400', className)}>
      {t('accountCreditsValue', lang, { amount: formatCredits(units) })}
    </span>
  )
}

export function formatPassTime(value: string | null, lang: Language): string | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null
  return new Date(value).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

function pendingCredits(lang: Language) {
  return lang === 'zh' ? '待同步' : 'Sync pending'
}

// Re-check the validity window even when a cached profile stays open past expiry.
export function useCreditBalances(passes: AccountEventPass[] = [], lang: Language) {
  const [tick, setTick] = useState(0)
  const now = Date.now()
  let nextChange = Infinity
  for (const pass of passes) {
    if (pass.status !== 'active') continue
    for (const time of [pass.starts_at, pass.ends_at]) {
      const at = time && Date.parse(time)
      if (at && at > now) nextChange = Math.min(nextChange, at)
    }
  }
  useEffect(() => {
    if (!Number.isFinite(nextChange)) return
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(nextChange - Date.now(), 2_147_483_647))
    return () => clearTimeout(timer)
  }, [nextChange, tick])

  const active = passes.filter((pass) => isActiveEventPass(pass, now))
  const label = active.length ? (lang === 'zh' ? '普通积分' : 'Regular credits') : t('accountBalance', lang)
  // Only the compact display combines passes; the details keep each expiry.
  const total = active.reduce<number | null>((sum, pass) =>
    sum === null || pass.remaining_units === null ? null : sum + pass.remaining_units, 0)
  const amount = total === null ? pendingCredits(lang) : formatCredits(total)
  const compact = active.length ? `${lang === 'zh' ? '限时' : 'Event Pass'} ${amount}` : null
  return { label, active, compact }
}

export function EventCredits({ pass, lang }: { pass: AccountEventPass; lang: Language }) {
  const end = formatPassTime(pass.ends_at, lang)
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 text-xs text-[var(--color-text-secondary)]">
      <span className="text-[var(--color-text-muted)]">{lang === 'zh' ? '限时积分' : 'Event Pass credits'}</span>
      {pass.remaining_units === null
        ? <span>{pendingCredits(lang)}</span>
        : <CreditsAmount units={pass.remaining_units} lang={lang} className="font-medium" />}
      {end && (
        <time dateTime={pass.ends_at!} className="text-[11px] text-[var(--color-text-muted)]">
          {lang === 'zh' ? `${end} 到期` : `Expires ${end}`}
        </time>
      )}
    </div>
  )
}

export function BalanceNotes({ me, passes, lang }: { me: AccountMe; passes: AccountEventPass[]; lang: Language }) {
  const owed = me.balance.debt_units > 0 ? me.balance.debt_units : -me.balance.units
  return (
    <>
      {passes.map((pass, i) => <EventCredits key={i} pass={pass} lang={lang} />)}
      {owed > 0 && (
        <p role="note" className="text-[11px] leading-relaxed text-[var(--color-notice-text)]">
          {t('accountDebt', lang, { amount: formatCredits(owed) })}
        </p>
      )}
    </>
  )
}
