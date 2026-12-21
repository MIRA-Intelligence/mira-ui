import { useEffect, useRef, useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { privacyKey, usePrivacyStore } from '@/stores/privacyStore'
import { useSettingsStore } from '@/stores/settingsStore'

const appearance = {
  standard: {
    label: 'standardSession', hint: 'standardSessionHint',
    colors: 'border-[var(--color-border)] bg-[var(--color-bg-primary)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]',
  },
  private: {
    label: 'privateSession', hint: 'privateSessionOn',
    colors: 'cursor-default border-[var(--color-private-bg)] bg-[var(--color-private-bg)] text-[var(--color-private-text)]',
  },
  unavailable: {
    label: 'privacyUnavailable', hint: 'privateSessionUnsupported',
    colors: 'cursor-default border-[var(--color-notice-border)] bg-[var(--color-notice-bg)] text-[var(--color-notice-text)]',
  },
} as const

/** A conversation can be made private once, after confirmation. */
export function PrivacyToggle({
  sessionId,
  scope,
  lang,
  disabled,
  compact = false,
}: {
  sessionId: string | null
  scope: 'project' | 'chat'
  lang: ReturnType<typeof useSettingsStore.getState>['language']
  disabled?: boolean
  compact?: boolean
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
  const state = unsupported ? 'unavailable' : isPrivate ? 'private' : 'standard'
  const { label, hint, colors } = appearance[state]
  const description = t(hint, lang)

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
    <div ref={rootRef} className="relative shrink-0 self-end">
      <button
        type="button"
        disabled={!sessionId || disabled}
        onClick={() => {
          if (!isPrivate) setOpen((v) => !v)
        }}
        className={cn(
          compact ? 'inline-flex h-9 min-w-8 items-center justify-center gap-1 rounded-md px-1' : 'inline-flex size-10 items-center justify-center rounded-lg border',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)] disabled:opacity-50',
          colors,
        )}
        title={description}
        aria-label={t(label, lang)}
        aria-description={description}
        aria-pressed={state === 'private'}
        aria-disabled={isPrivate || undefined}
        aria-haspopup={isPrivate ? undefined : 'dialog'}
        aria-expanded={isPrivate ? undefined : open}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {state === 'unavailable' ? (
            <>
              <path d="M10.3 4.5a2 2 0 0 1 3.4 0l7 12.5a2 2 0 0 1-1.7 3H5a2 2 0 0 1-1.7-3Z" />
              <path d="M12 9v4m0 3h.01" />
            </>
          ) : state === 'private' ? (
            <path fill="currentColor" stroke="none" fillRule="evenodd"
              d="M12 1.5c2.8 2 5.8 3.3 9 4v6c0 5.2-3.9 9-9 11-5.1-2-9-5.8-9-11v-6c3.2-.7 6.2-2 9-4Zm-1.5 12-2.4-2.4-1.5 1.5 3.9 3.9 6.9-7-1.5-1.5Z" />
          ) : (
            <>
              <path d="M12 3 3 7v6c0 4 4 7 9 9 5-2 9-5 9-9V7Z" />
            </>
          )}
        </svg>
        {compact && state === 'private' && <span className="hidden text-[11px] @min-[420px]/composer:inline">{lang === 'zh' ? '私密' : 'Private'}</span>}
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
