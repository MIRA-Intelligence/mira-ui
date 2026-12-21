import { useEffect, useState } from 'react'
import { t, type I18nKey } from '@/i18n'
import type { Language } from '@/stores/settingsStore'
import type { TurnActivity } from '@/stores/agentStore'
import { cn } from '@/lib/utils'

const QUIET_SECONDS = 15
const operations = new Map<string, I18nKey>([
  ['read_file', 'activityRead'], ['read', 'activityRead'], ['write_file', 'activityWrite'],
  ['edit_file', 'activityWrite'], ['exec', 'activityExec'], ['bg', 'activityExec'],
  ['list_dir', 'activityList'], ['web_search', 'activitySearch'], ['web_fetch', 'activityFetch'],
])

export function toolLabel(tool: string | undefined, lang: Language) {
  return t(operations.get(tool ?? '') ?? 'activityTool', lang)
}

function phaseLabel(activity: TurnActivity, lang: Language) {
  switch (activity.phase) {
    case 'selecting': return t('activitySelecting', lang)
    case 'model': return t('activityModel', lang)
    case 'receiving': return t('activityReceiving', lang, { count: activity.fragments })
    case 'retry': return t('activityRetry', lang)
    case 'tool': return toolLabel(activity.tool, lang)
  }
}

export function TurnActivityLine({ lang, activity, label, updatedAt, streamingText }: {
  lang: Language
  activity?: TurnActivity
  label: string
  updatedAt?: number
  streamingText: boolean
}) {
  // Keep the timer inside this row. A tick must not re-render the transcript.
  const [opened] = useState(Date.now)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const lastUpdate = activity?.at ?? (updatedAt || opened)
  const seconds = Math.max(0, Math.floor((now - lastUpdate) / 1000))
  const quiet = seconds >= QUIET_SECONDS
  // Text already visible in the live bubble is its own activity indicator.
  if (streamingText && !quiet) return null
  const elapsed = t(seconds >= 60 ? 'subagentMinutesSeconds' : 'subagentSeconds', lang, {
    seconds: seconds % 60, minutes: Math.floor(seconds / 60),
  })
  const detail = activity ? phaseLabel(activity, lang) : label
  const step = activity && activity.step > 1 ? t('activityStep', lang, { step: activity.step }) : null

  return (
    <div className="px-4 py-2" role="status" aria-live="polite" data-testid="turn-activity">
      <div className="inline-flex max-w-full min-w-0 items-center gap-2 overflow-hidden rounded-lg bg-[var(--color-bg-tertiary)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)]">
        <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
          {[0, 1, 2].map(i => (
            <span key={i} style={{ animationDelay: String(i * 120) + 'ms' }}
              className={cn('h-1.5 w-1.5 rounded-full', quiet
                ? 'bg-[var(--color-text-muted)]' : 'motion-safe:animate-bounce bg-[var(--color-accent)]')} />
          ))}
        </span>
        {quiet && (
          <span className="shrink-0 whitespace-nowrap font-medium tabular-nums text-[var(--color-text-primary)]">
            {t('activityQuiet', lang, { time: elapsed })}
          </span>
        )}
        {step && !quiet && <span className="shrink-0">{step}</span>}
        {(!quiet || (!streamingText && detail !== t('miraThinking', lang))) && (
          <span className="min-w-0 truncate whitespace-nowrap">
            {quiet ? t('activityLast', lang, { step: detail }) : detail}
          </span>
        )}
      </div>
    </div>
  )
}
