import { useEffect, useState } from 'react'
import { fetchSandboxAllowlist, saveSandboxAllowlist } from '@/services/api'
import type { Language } from '@/stores/settingsStore'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { SandboxAllowlist, SandboxNetwork } from '@/types'

const NETWORK_LABELS: Record<SandboxNetwork, Parameters<typeof t>[0]> = {
  full: 'sandboxNetFull',
  proxy: 'sandboxNetProxy',
  none: 'sandboxNetNone',
}

function HostList({ hosts }: { hosts: string[] }) {
  return (
    <p className="text-[11px] font-mono text-[var(--color-text-secondary)] leading-relaxed break-words">
      {hosts.join(', ')}
    </p>
  )
}

/** What sandboxed commands may reach: the network mode and the egress proxy's allowlist. Saved right away. */
export function SandboxNetworkSection({ lang }: { lang: Language }) {
  const [status, setStatus] = useState<SandboxAllowlist | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const [newHost, setNewHost] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetchSandboxAllowlist()
      .then((next) => { if (!cancelled) setStatus(next) })
      .catch((err: Error) => { if (!cancelled) setUnsupported(err.message === 'unsupported') })
    return () => { cancelled = true }
  }, [])

  if (unsupported || !status) return null

  const save = async (update: { hosts?: string[]; network?: SandboxNetwork }) => {
    setBusy(true)
    setError(null)
    try {
      setStatus(await saveSandboxAllowlist(update))
      if (update.hosts) setNewHost('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const add = () => {
    const value = newHost.trim()
    if (value && !status.hosts.includes(value)) void save({ hosts: [...status.hosts, value] })
  }

  const locked = status.network_choices.length < 3

  return (
    <fieldset>
      <legend className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)] mb-3">
        {t('sandboxNetTitle', lang)}
      </legend>
      <p className="text-xs text-[var(--color-text-muted)] mb-3 leading-relaxed">{t('sandboxNetHint', lang)}</p>
      <div role="radiogroup" aria-label={t('sandboxNetTitle', lang)} className="flex gap-2">
        {(['full', 'proxy', 'none'] as const).map((mode) => {
          const allowed = status.network_choices.includes(mode)
          const active = status.network === mode
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={busy || !allowed || active}
              onClick={() => void save({ network: mode })}
              className={cn(
                'flex-1 py-2 text-xs rounded-lg border transition-colors',
                active
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 text-[var(--color-accent)]'
                  : allowed
                    ? 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-text-muted)]'
                    : 'opacity-50 cursor-not-allowed border-[var(--color-border)] text-[var(--color-text-muted)]',
              )}
            >
              {t(NETWORK_LABELS[mode], lang)}
            </button>
          )
        })}
      </div>
      {locked && <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">{t('sandboxNetLocked', lang)}</p>}
      {!status.sandbox && (
        <p role="note" className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
          {t('sandboxNetNoSandbox', lang)}
        </p>
      )}
      {status.network !== 'proxy' && (
        <p className="mt-3 text-[11px] text-[var(--color-text-muted)]">{t('sandboxNetInactive', lang)}</p>
      )}

      <p className="mt-4 mb-1 text-[11px] font-semibold text-[var(--color-text-secondary)]">{t('sandboxNetYourHosts', lang)}</p>
      {status.hosts.length === 0 ? (
        <p className="text-[11px] text-[var(--color-text-muted)]">{t('sandboxNetNoHosts', lang)}</p>
      ) : (
        <ul className="space-y-1">
          {status.hosts.map((host) => (
            <li key={host} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] px-3 py-1.5">
              <span className="text-xs font-mono break-all text-[var(--color-text-primary)]">{host}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void save({ hosts: status.hosts.filter((h) => h !== host) })}
                aria-label={`${t('sandboxNetRemove', lang)} ${host}`}
                className="shrink-0 text-[10px] text-[var(--color-text-muted)] hover:text-red-400"
              >
                {t('sandboxNetRemove', lang)}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex gap-2">
        <input
          value={newHost}
          onChange={(e) => setNewHost(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') add() }}
          placeholder={t('sandboxNetAddPlaceholder', lang)}
          aria-label={t('sandboxNetAddPlaceholder', lang)}
          className="flex-1 h-8 bg-[var(--color-input-bg,var(--color-bg-primary))] text-[var(--color-text-primary)] text-xs rounded-lg px-3 border border-[var(--color-border)] outline-none focus:border-[var(--color-accent)]"
        />
        <button
          type="button"
          disabled={busy || !newHost.trim()}
          onClick={add}
          className={cn(
            'px-3 text-xs rounded-lg border transition-colors',
            busy || !newHost.trim()
              ? 'opacity-60 cursor-not-allowed border-[var(--color-border)] text-[var(--color-text-muted)]'
              : 'border-[var(--color-accent)] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/10',
          )}
        >
          {t('sandboxNetAdd', lang)}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-300 break-words">{error}</p>}

      {status.admin_hosts.length > 0 && (
        <>
          <p className="mt-4 mb-1 text-[11px] font-semibold text-[var(--color-text-secondary)]">{t('sandboxNetAdminHosts', lang)}</p>
          <HostList hosts={status.admin_hosts} />
        </>
      )}
      <p className="mt-4 mb-1 text-[11px] font-semibold text-[var(--color-text-secondary)]">{t('sandboxNetPreset', lang)}</p>
      <HostList hosts={status.preset} />
      <details className="mt-4">
        <summary className="cursor-pointer text-[11px] text-[var(--color-text-muted)] leading-relaxed">
          {t('sandboxNetLlm', lang)}
        </summary>
        <div className="mt-1"><HostList hosts={status.llm_hosts} /></div>
      </details>
    </fieldset>
  )
}
