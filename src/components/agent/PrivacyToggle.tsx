import { useEffect, useRef, useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { privacyKey, usePrivacyStore } from '@/stores/privacyStore'
import { useSettingsStore } from '@/stores/settingsStore'

/**
 * Makes a chat or project private: the engine then asks before anything leaves
 * the computer. Turning it on is final, so it asks once first.
 */
export function PrivacyToggle({
  sessionId,
  scope,
  lang,
  disabled,
}: {
  sessionId: string | null
  scope: 'project' | 'chat'
  lang: ReturnType<typeof useSettingsStore.getState>['language']
  disabled?: boolean
}) {
  const apiUrl = useSettingsStore((s) => s.apiUrl)
  const key = sessionId ? privacyKey(sessionId, apiUrl) : ''
  const isPrivate = usePrivacyStore((s) => Boolean(key && s.privateSessions[key]))
  const unsupported = usePrivacyStore((s) => Boolean(key && s.unsupported[key]))
  const markPrivate = usePrivacyStore((s) => s.markPrivate)
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setOpen(false)
    setFailed(false)
  }, [sessionId])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  return (
    <div ref={rootRef} className="relative self-end">
      <button
        type="button"
        disabled={!sessionId || disabled}
        onClick={() => {
          if (!isPrivate) setOpen((v) => !v)
        }}
        className={cn(
          'h-10 rounded-lg border px-2 text-sm disabled:opacity-50',
          unsupported
            ? 'cursor-default border-amber-500/60 text-amber-500'
            : isPrivate
              ? 'cursor-default border-emerald-500/50 text-emerald-500'
              : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]',
        )}
        title={unsupported
          ? t('privateSessionUnsupported', lang)
          : isPrivate ? t('privateSessionOn', lang) : t('privateSessionTitle', lang)}
        aria-label={unsupported
          ? t('privateSessionUnsupported', lang)
          : isPrivate ? t('privateSessionOn', lang) : t('privateSession', lang)}
        aria-pressed={isPrivate}
        aria-expanded={isPrivate ? undefined : open}
      >
        <span aria-hidden="true" className="text-base leading-none">{unsupported ? '⚠️' : isPrivate ? '🔒' : '🔓'}</span>
      </button>
      {open && !isPrivate && (
        <div
          role="dialog"
          aria-label={t('privateSessionTitle', lang)}
          className="absolute bottom-12 left-0 z-30 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 shadow-xl"
        >
          <p className="text-xs font-semibold text-[var(--color-text-primary)]">{t('privateSessionTitle', lang)}</p>
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
            {t('privateSessionHint', lang)}
          </p>
          {scope === 'project' && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
              {t('privateSessionProjectHint', lang)}
            </p>
          )}
          {failed && (
            <p role="alert" className="mt-1.5 text-[11px] leading-relaxed text-red-400">
              {t('privateSessionFailed', lang)}
            </p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="h-7 px-3 rounded-md border border-[var(--color-border)] text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
            >
              {t('privateSessionCancel', lang)}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (!sessionId) return
                setBusy(true)
                const ok = await markPrivate(sessionId, scope)
                setBusy(false)
                setFailed(!ok)
                if (ok) setOpen(false)
              }}
              className="h-7 px-3 rounded-md bg-[var(--color-accent)] text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {t('privateSessionEnable', lang)}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
