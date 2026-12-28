import { useEffect, useState } from 'react'
import { t, type I18nKey } from '@/i18n'
import type { ModelRecovery } from '@/types'
import type { Language } from '@/stores/settingsStore'
import type { TurnActivity } from '@/stores/agentStore'

export const JOB_FRESH_MS = 15_000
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
    case 'receiving': return t('activityReceiving', lang)
    case 'retry': return t('activityRetry', lang)
    case 'tool': return toolLabel(activity.tool, lang)
  }
}

export function formatElapsed(seconds: number, lang: Language) {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (lang === 'zh') return (minutes ? minutes + '分' : '') + rest + '秒'
  return (minutes ? minutes + 'm ' : '') + rest + 's'
}

// Only the visible row and expanded command details need a clock, never the transcript.
export function useActivityTime(enabled = true) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!enabled) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [enabled])
  return now
}

function currentAction(activity: TurnActivity, now: number, lang: Language) {
  const recovery = activity.recovery
  if (recovery?.waiting) return t('recoverySlow', lang)
  if (recovery?.paused) return t('activityPaused', lang)
  if (recovery) {
    const waited = Math.max(0, now - activity.at) / 1000
    const seconds = Math.max(0, Math.ceil((recovery.seconds ?? 0) - waited))
    const attempt = recovery.limit ? [recovery.attempt, recovery.limit].join('/') : String(recovery.attempt)
    return t('recoveryWaiting', lang, { attempt, seconds })
  }
  const job = activity.job
  if (!job) return phaseLabel(activity, lang)
  // Elapsed time alone doesn't confirm a process is still running.
  if (now - activity.at >= JOB_FRESH_MS) return t('activityProcessing', lang)
  if (job.installer) return t('activityInstalling', lang)
  return t(job.foreground ? 'activityExec' : 'activityBackground', lang)
}

export function TurnActivityLine({ lang, activity, label, startedAt, streamingText, expanded, onToggle, onRetryNow }: {
  lang: Language
  activity?: TurnActivity
  label: string
  startedAt?: number
  streamingText: boolean
  expanded: boolean
  onToggle: () => void
  onRetryNow?: () => void
}) {
  const [opened] = useState(Date.now)
  const now = useActivityTime()
  const elapsed = Math.max(0, Math.floor((now - (startedAt ?? opened)) / 1000))
  const action = activity ? currentAction(activity, now, lang)
    : streamingText ? t('activityReceiving', lang) : label
  return (
    <div data-testid="turn-activity" className="mr-auto min-w-0 max-w-full">
      <div data-testid={activity?.job ? 'background-activity' : undefined}
        className="flex min-h-6 min-w-0 items-center gap-1.5 whitespace-nowrap">
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor"
          className="size-4 shrink-0 text-[var(--color-accent)] motion-safe:animate-pulse">
          <path d="M8 0c1.1 5.7 2.3 6.9 8 8-5.7 1.1-6.9 2.3-8 8-1.1-5.7-2.3-6.9-8-8C5.7 6.9 6.9 5.7 8 0Z" />
        </svg>
        <span role="status" className="truncate whitespace-nowrap font-medium text-[var(--color-text-primary)]">{action}</span>
        <span aria-live="off" className="shrink-0 tabular-nums">· {formatElapsed(elapsed, lang)}</span>
        {activity?.recovery && !activity.recovery.paused && onRetryNow && (
          <button type="button" onClick={() => onRetryNow()} title={activity.recovery.model}
            className="shrink-0 rounded py-1 text-[var(--color-accent)] hover:underline">
            {t('recoveryNow', lang)}
          </button>
        )}
        {activity?.job && <>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={onToggle} aria-expanded={expanded}
            className="inline-flex shrink-0 items-center gap-0.5 rounded py-1 text-[var(--color-accent)] hover:underline">
            {t('activityDetails', lang)}
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none"
              className={expanded ? 'rotate-180' : undefined}>
              <path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </>}
      </div>
    </div>
  )
}

export function PausedModelControls({ recovery, lang, onResume, onStop }: {
  recovery: ModelRecovery
  lang: Language
  onResume: (model?: string) => void
  onStop: () => void
}) {
  const secondary = 'rounded-md border border-current px-2.5 py-1.5 hover:bg-[var(--color-bg-primary)]'
  return (
    <div className="mx-4 my-2 shrink-0 rounded-lg bg-[var(--color-bg-tertiary)] p-3 text-xs text-[var(--color-text-primary)]">
      <div className="mb-1 break-all font-medium">{recovery.model}</div>
      <p className="text-[var(--color-text-secondary)]" role="status">
        {t('recoveryPaused', lang)}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="rounded-md bg-[var(--color-accent)] px-2.5 py-1.5 text-white"
          onClick={() => onResume()}>
          {t('recoveryResume', lang)}
        </button>
        {!!recovery.models?.length && (
          <select className={secondary + ' max-w-full bg-[var(--color-bg-secondary)]'}
            aria-label={t('recoverySwitch', lang)} value="" onChange={e => onResume(e.target.value)}>
            <option disabled value="">{t('recoverySwitch', lang)}</option>
            {recovery.models.map(model => <option key={model} value={model}>{model}</option>)}
          </select>
        )}
        <button type="button" className={secondary} onClick={onStop}>{t('recoveryStop', lang)}</button>
      </div>
    </div>
  )
}
