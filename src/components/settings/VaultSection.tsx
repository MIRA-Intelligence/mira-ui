import { useEffect, useState } from 'react'
import { EngineSettingStatus } from './EngineSettingStatus'
import { fetchVault, fetchVaultProtection, saveVaultPaths, type VaultProtection, type EngineSettingsTarget } from '@/services/api'
import { useSettingsStore, type Language } from '@/stores/settingsStore'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { VaultRoot, VaultStatus, VaultWarning } from '@/types'

const WARNING_KEYS: Record<VaultWarning, Parameters<typeof t>[0]> = {
  missing: 'vaultWarnMissing',
  macos_privacy: 'vaultWarnMacPrivacy',
  permission: 'vaultWarnPermission',
  icloud: 'vaultWarnICloud',
  onedrive: 'vaultWarnOneDrive',
  policy: 'vaultWarnPolicy',
}

/** Vault folders: private files only the audited vault tool reads. Saved right away. */
export function VaultSection({ lang, engine }: { lang: Language; engine: EngineSettingsTarget }) {
  const deploymentMode = useSettingsStore((s) => s.deploymentMode)
  const [status, setStatus] = useState<VaultStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [newPath, setNewPath] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [protection, setProtection] = useState<VaultProtection | null>(null)
  const remote = deploymentMode !== 'localBundle'

  useEffect(() => {
    let cancelled = false
    fetchVault(engine)
      .then((next) => { if (!cancelled) setStatus(next) })
      .catch((err: Error) => { if (!cancelled) setLoadError(err.message) })
    void fetchVaultProtection(engine).then((next) => { if (!cancelled) setProtection(next) })
    return () => { cancelled = true }
  }, [engine])

  if (!status) return <EngineSettingStatus lang={lang} feature={t('vaultTitle', lang)} error={loadError} />

  const save = async (paths: string[]) => {
    setBusy(true)
    setError(null)
    try {
      setStatus(await saveVaultPaths(engine, paths))
      setNewPath('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const add = (path: string) => {
    const value = path.trim()
    if (value && !status.paths.includes(value)) void save([...status.paths, value])
  }

  const remove = (root: VaultRoot) => {
    void save(status.paths.filter((p) => p !== root.source))
  }

  const choose = async () => {
    const picked = await window.electronAPI?.selectDirectory?.()
    if (picked && !engine.signal?.aborted) add(picked)
  }

  return (
    <fieldset>
      <legend className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)] mb-3">
        {t('vaultTitle', lang)}
      </legend>
      <p className="text-xs text-[var(--color-text-muted)] mb-3 leading-relaxed">{t('vaultHint', lang)}</p>
      {protection && !protection.complete && (
        <p role="note" className="mb-3 rounded-lg border border-[var(--color-notice-border)] bg-[var(--color-notice-bg)] px-3 py-2 text-xs text-[var(--color-notice-text)]">
          {t('vaultProtectionIncomplete', lang)}
        </p>
      )}
      {remote && (
        <p role="note" className="mb-3 rounded-lg border border-[var(--color-notice-border)] bg-[var(--color-notice-bg)] px-3 py-2 text-xs text-[var(--color-notice-text)]">
          {t('vaultRemoteNote', lang)}
        </p>
      )}
      <ul className="space-y-2">
        {status.roots.map((root) => (
          <li key={root.path} className="rounded-lg border border-[var(--color-border)] px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              <span className="text-xs font-mono break-all text-[var(--color-text-primary)]">{root.path}</span>
              {root.default ? (
                <span className="shrink-0 text-[10px] text-[var(--color-text-muted)]">{t('vaultDefault', lang)}</span>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => remove(root)}
                  className="shrink-0 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-error-text)]"
                >
                  {t('vaultRemove', lang)}
                </button>
              )}
            </div>
            {root.warnings.map((warning) => (
              <p key={warning} className="mt-1 text-xs text-[var(--color-notice-text)] leading-relaxed">
                {t(WARNING_KEYS[warning], lang)}
              </p>
            ))}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <input
          value={newPath}
          onChange={(e) => setNewPath(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') add(newPath) }}
          placeholder={t('vaultAddPlaceholder', lang)}
          aria-label={t('vaultAddPlaceholder', lang)}
          className="min-w-0 flex-1 h-8 bg-[var(--color-input-bg,var(--color-bg-primary))] text-[var(--color-text-primary)] text-xs rounded-lg px-3 border border-[var(--color-border)] outline-none focus:border-[var(--color-accent)]"
        />
        {!remote && window.electronAPI?.selectDirectory && (
          <button type="button" disabled={busy} onClick={() => void choose()}
            className="px-3 text-xs rounded-lg border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
            {t('vaultChoose', lang)}
          </button>
        )}
        <button
          type="button"
          disabled={busy || !newPath.trim()}
          onClick={() => add(newPath)}
          className={cn(
            'px-3 text-xs rounded-lg border transition-colors',
            busy || !newPath.trim()
              ? 'opacity-60 cursor-not-allowed border-[var(--color-border)] text-[var(--color-text-muted)]'
              : 'border-[var(--color-accent)] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/10',
          )}
        >
          {t('vaultAdd', lang)}
        </button>
      </div>
      {status.allowed_roots.length > 0 && (
        <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">
          {t('vaultAllowedRoots', lang, { roots: status.allowed_roots.join(', ') })}
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-[var(--color-error-text)] break-words">{error}</p>}
    </fieldset>
  )
}
