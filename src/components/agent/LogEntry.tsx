import { memo, useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatTime } from '@/lib/utils'
import type { LogEntry as LogEntryType } from '@/types'
import { useSettingsStore, type Language } from '@/stores/settingsStore'
import { t, type I18nKey } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useUiStore } from '@/stores/uiStore'
import { MarkdownContent } from '@/components/common/MarkdownContent'
import { readDeliveries, type DeliveryAttachment } from '@/services/deliveries'
import { DeliveryCards } from './DeliveryCards'
import {
  extractMessageKind,
  extractSpeaker,
  isTeamAgentRole,
  MESSAGE_KIND_KEYS,
  shortModelName,
  TEAM_ROLE_VISUALS,
} from './teamRoles'

interface LogEntryProps {
  entry: LogEntryType
  defaultCollapsed?: boolean
  teamMode?: boolean
  sessionId?: string | null
  deliveries?: DeliveryAttachment[]
}

const ERROR_CODE_KEYS: Record<string, I18nKey> = {
  timeout: 'errorTimeout',
  network: 'errorNetwork',
  auth: 'errorAuth',
  rate_limit: 'errorRateLimit',
  context_window: 'errorContextWindow',
  // Mira AI (the engine's Mira account provider).
  credits_exhausted: 'errorCreditsExhausted',
  model_not_allowed: 'errorModelNotAllowed',
  unknown: 'errorUnknown',
}

// Next steps offered under a Mira AI error.
function ErrorActions({ code, lang }: { code: unknown; lang: Language }) {
  const openRedeem = useAccountStore((s) => s.openRedeem)
  const openSettings = useSettingsStore((s) => s.openSettings)
  const openProviders = useUiStore((s) => s.openProviders)
  if (code !== 'credits_exhausted' && code !== 'model_not_allowed') return null
  const button = 'px-2.5 py-1 text-xs rounded-md border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] transition-colors'
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {code === 'credits_exhausted' ? (
        <button type="button" onClick={openRedeem} className={button}>{t('accountRedeem', lang)}</button>
      ) : (
        <button type="button" onClick={openProviders} className={button}>{t('providersTitle', lang)}</button>
      )}
      <button type="button" onClick={openSettings} className={button}>{t('accountTitle', lang)}</button>
    </div>
  )
}

/**
 * Localize a backend error entry from its structured `error_code` metadata,
 * falling back to the server-provided English `content` when the code is
 * absent (older engines) or unrecognized.
 */
function localizeError(entry: LogEntryType, lang: Language): string {
  const code = entry.metadata?.error_code
  if (typeof code !== 'string') return entry.content
  const key = ERROR_CODE_KEYS[code]
  if (!key) return entry.content
  const detail = typeof entry.metadata?.error_detail === 'string' ? entry.metadata.error_detail : ''
  return t(key, lang, { detail })
}

// Memoised: while a reply streams only the live entry's reference changes, so
// every earlier message skips re-rendering (and re-parsing its markdown).
export const LogEntry = memo(function LogEntry({ entry, defaultCollapsed = false, teamMode = false, sessionId, deliveries }: LogEntryProps) {
  const lang = useSettingsStore((s) => s.language)
  const [collapsed, setCollapsed] = useState(entry.collapsed ?? defaultCollapsed)

  useEffect(() => {
    setCollapsed(entry.collapsed ?? defaultCollapsed)
  }, [entry.id, entry.collapsed, defaultCollapsed])

  const rawSpeaker = extractSpeaker(entry.metadata)
  const roleSpeaker = isTeamAgentRole(rawSpeaker) ? rawSpeaker : (teamMode && entry.type === 'response' ? 'supervisor' : null)
  const roleVisual = roleSpeaker ? TEAM_ROLE_VISUALS[roleSpeaker] : null
  const messageKind = extractMessageKind(entry.metadata)
  const kindLabelKey = messageKind ? MESSAGE_KIND_KEYS[messageKind] : undefined
  const modelLabel = shortModelName(typeof entry.metadata?.speaker_model === 'string' ? entry.metadata.speaker_model : null)
  const taskLabel = typeof entry.metadata?.task_label === 'string' && entry.metadata.task_label.trim()
    ? entry.metadata.task_label.trim()
    : null

  if (entry.type === 'tool_call') {
    return (
      <div className="px-4 py-1.5">
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="flex items-center gap-2 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] transition-colors"
        >
          <span>{collapsed ? '▷' : '▽'}</span>
          {roleVisual && (
            <span className={cn('rounded-full border px-1.5 py-px text-[10px] font-medium', roleVisual.badgeClass)}>
              {t(roleVisual.labelKey, lang)}
            </span>
          )}
          <span>{t('workedForLessThan1s', lang)}</span>
        </button>
        {!collapsed && (
          <div className="mt-1 ml-4 flex items-center gap-2 text-xs">
            <span className="text-[var(--color-text-muted)]">🔧</span>
            <span className="px-2 py-0.5 rounded bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)] font-mono">
              {entry.content}
            </span>
          </div>
        )}
      </div>
    )
  }

  if (entry.type === 'progress') {
    const preview = entry.content.split('\n')[0] || t('progressUpdate', lang)
    return (
      <div className="px-4 py-1.5">
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="w-full text-left flex items-center gap-2 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] transition-colors"
        >
          <span>{collapsed ? '▷' : '▽'}</span>
          {roleVisual && (
            <span className={cn('shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium', roleVisual.badgeClass)}>
              {t(roleVisual.labelKey, lang)}
            </span>
          )}
          <span className="font-mono">{formatTime(entry.timestamp)}</span>
          <span className="uppercase tracking-wide">{t('progress', lang)}</span>
          {collapsed && (
            <span className="truncate">- {preview}</span>
          )}
        </button>
        {!collapsed && (
          <div className="mt-1 ml-4 text-sm leading-relaxed whitespace-pre-wrap text-[var(--color-text-secondary)]">
            {entry.content}
          </div>
        )}
      </div>
    )
  }

  const errorText = entry.type === 'error' ? localizeError(entry, lang) : entry.content
  const files = sessionId && (deliveries ?? readDeliveries(entry))
  const cards = sessionId && files && files.length > 0
    ? <DeliveryCards key={sessionId} sessionId={sessionId} files={files} lang={lang} />
    : null

  if (roleVisual && entry.type !== 'error') {
    return (
      <div
        className="px-4 py-2"
        data-testid={`team-bubble-${roleVisual.role}`}
      >
        <div className="flex items-start gap-2.5 max-w-[92%]">
          <div
            aria-hidden="true"
            className={cn(
              'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold select-none',
              roleVisual.avatarClass,
            )}
          >
            {roleVisual.monogram}
          </div>
          <div className="min-w-0 flex-1">
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              <span className={cn('text-xs font-semibold', roleVisual.nameClass)}>
                {t(roleVisual.labelKey, lang)}
              </span>
              {kindLabelKey && (
                <span className={cn('rounded-full border px-1.5 py-px text-[10px] font-medium leading-tight', roleVisual.badgeClass)}>
                  {t(kindLabelKey, lang)}
                </span>
              )}
              {taskLabel && (
                <span className="max-w-[180px] truncate rounded bg-[var(--color-bg-tertiary)] px-1.5 py-px text-[10px] text-[var(--color-text-muted)]">
                  {taskLabel}
                </span>
              )}
              {modelLabel && (
                <span
                  title={typeof entry.metadata?.speaker_model === 'string' ? entry.metadata.speaker_model : modelLabel}
                  className="max-w-[160px] truncate font-mono text-[10px] text-[var(--color-text-muted)]"
                >
                  {modelLabel}
                </span>
              )}
              <span className="text-[10px] font-mono text-[var(--color-text-muted)]">
                {formatTime(entry.timestamp)}
              </span>
            </div>
            <div
              className={cn(
                'rounded-2xl rounded-tl-sm border px-3.5 py-2.5 text-sm leading-relaxed break-words text-[var(--color-text-primary)]',
                roleVisual.bubbleClass,
              )}
            >
              <MarkdownContent content={entry.content} />
              {cards}
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="px-4 py-2">
      <div className="text-xs text-[var(--color-text-muted)] mb-1 font-mono">
        {formatTime(entry.timestamp)}
      </div>
      <div
        className={cn(
          'text-sm leading-relaxed break-words',
          // Markdown responses manage their own block layout; forcing
          // ``whitespace-pre-wrap`` there turns every soft newline in the
          // source into a hard break and inflates line spacing. Only preserve
          // raw whitespace for plain/error text.
          entry.type !== 'response' && 'whitespace-pre-wrap',
          entry.type === 'error'
            ? 'text-red-400'
            : 'text-[var(--color-text-secondary)]',
        )}
      >
        {entry.type === 'response' ? <MarkdownContent content={entry.content} /> : errorText}
      </div>
      {cards}
      {entry.type === 'error' && <ErrorActions code={entry.metadata?.error_code} lang={lang} />}
    </div>
  )
})
