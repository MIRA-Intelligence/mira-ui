import { useEffect, useState } from 'react'
import { EngineSettingStatus } from './EngineSettingStatus'
import { fetchPrivateMemory, promotePrivateFact, type PrivateMemory, type EngineSettingsTarget } from '@/services/api'
import type { Language } from '@/stores/settingsStore'
import { t } from '@/i18n'

/** What private chats taught Mira; only the user can move a fact to the shared memory. */
export function PrivateMemorySection({ lang, engine }: { lang: Language; engine: EngineSettingsTarget }) {
  const [memory, setMemory] = useState<PrivateMemory | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetchPrivateMemory(engine)
      .then((next) => { if (!cancelled) setMemory(next) })
      .catch((err: Error) => { if (!cancelled) setLoadError(err.message) })
    return () => { cancelled = true }
  }, [engine])

  if (!memory) return <EngineSettingStatus lang={lang} feature={t('privateMemoryTitle', lang)} error={loadError} />

  const promote = async (fact: string) => {
    if (!window.confirm(t('privateMemoryPromoteConfirm', lang))) return
    setBusy(true)
    setError(null)
    try {
      setMemory(await promotePrivateFact(engine, fact))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <fieldset>
      <legend className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)] mb-3">
        🔒 {t('privateMemoryTitle', lang)}
      </legend>
      <p className="text-xs text-[var(--color-text-muted)] mb-3 leading-relaxed">{t('privateMemoryHint', lang)}</p>
      {memory.facts.length === 0 ? (
        <p className="text-xs text-[var(--color-text-muted)]">{t('privateMemoryEmpty', lang)}</p>
      ) : (
        <ul className="space-y-1.5 max-h-60 overflow-y-auto">
          {memory.facts.map((fact, index) => (
            <li key={`${index}-${fact}`}
              className="flex items-start justify-between gap-2 rounded border border-[var(--color-border)] px-2.5 py-1.5">
              <span className="text-xs text-[var(--color-text-primary)] break-words">{fact}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void promote(fact)}
                className="shrink-0 text-[10px] text-[var(--color-accent)] hover:underline disabled:opacity-60"
              >
                {t('privateMemoryPromote', lang)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-[var(--color-error-text)] break-words">{error}</p>}
    </fieldset>
  )
}
