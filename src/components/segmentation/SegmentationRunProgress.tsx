import { useEffect, useMemo, useState } from 'react'

import {
  fetchSegmentationRunResults,
  fetchSegmentationRunStatus,
} from '@/services/segmentationWizard'
import type {
  SegmentationRunResults,
  SegmentationRunStatus,
  SegmentationSubmitResponse,
} from '@/types'

const POLL_MS = 3000
const RETRY_MS = 6000
const TERMINAL = new Set(['done', 'failed', 'cancelled'])

function formatDuration(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

function formatVolume(mm3?: number | null): string {
  if (mm3 == null || !Number.isFinite(mm3) || mm3 <= 0) return '—'
  const ml = mm3 / 1000
  if (ml >= 1000) return `${(ml / 1000).toFixed(2)} L`
  return `${Math.round(ml)} mL`
}

function statusLabel(status: string, zh: boolean): string {
  const zhLabels: Record<string, string> = {
    queued: '排队中',
    running: '运行中',
    done: '完成',
    failed: '失败',
    cancelled: '已取消',
  }
  const enLabels: Record<string, string> = {
    queued: 'Queued',
    running: 'Running',
    done: 'Done',
    failed: 'Failed',
    cancelled: 'Cancelled',
  }
  return (zh ? zhLabels : enLabels)[status] ?? status
}

export function SegmentationRunProgress({
  submitted,
  projectDir,
  zh,
  onAskAgent,
  onDismiss,
}: {
  submitted: SegmentationSubmitResponse
  projectDir?: string
  zh: boolean
  onAskAgent?: (prompt: string) => void
  onDismiss?: () => void
}) {
  const L = (cn: string, en: string) => (zh ? cn : en)
  const [status, setStatus] = useState<SegmentationRunStatus | null>(null)
  const [results, setResults] = useState<SegmentationRunResults | null>(null)
  const [error, setError] = useState<string | null>(null)

  const runId = submitted.run_id
  const resolvedProjectDir = submitted.project_dir || projectDir

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined

    const poll = async () => {
      try {
        const next = await fetchSegmentationRunStatus(runId, resolvedProjectDir)
        if (cancelled) return
        setStatus(next)
        setError(null)
        if (TERMINAL.has(next.status)) {
          if (next.status === 'done') {
            try {
              const payload = await fetchSegmentationRunResults(runId, resolvedProjectDir)
              if (!cancelled) setResults(payload)
            } catch (err) {
              if (!cancelled) {
                setError(err instanceof Error ? err.message : String(err))
              }
            }
          }
          return
        }
        timer = window.setTimeout(() => void poll(), POLL_MS)
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        timer = window.setTimeout(() => void poll(), RETRY_MS)
      }
    }

    void poll()
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [runId, resolvedProjectDir])

  const counts = status?.counts ?? {}
  const finished =
    (counts.done ?? 0) + (counts.failed ?? 0) + (counts.cancelled ?? 0) + (counts.interrupted ?? 0)
  // The server includes a derived "total" key; never add it to the per-state sum.
  const total = Number(
    counts.total ??
      finished + (counts.queued ?? 0) + (counts.running ?? 0),
  )
  const percent = total > 0 ? Math.round((finished / total) * 100) : 0
  const runningJob = status?.jobs?.find((job) => job.status === 'running')
  const terminal = status ? TERMINAL.has(status.status) : false
  const failedJobs = (status?.jobs ?? []).filter((job) => job.status === 'failed' || job.status === 'interrupted')

  const volumes = useMemo(() => {
    const rows = results?.subjects[0]?.volumes ?? []
    return [...rows]
      .filter((row) => (row.volume_mm3 ?? 0) > 0)
      .sort((a, b) => (b.volume_mm3 ?? 0) - (a.volume_mm3 ?? 0))
      .slice(0, 6)
  }, [results])
  const maskCount = (results?.subjects ?? []).reduce((sum, item) => sum + (item.masks?.length ?? 0), 0)

  const askPrompt = L(
    `分割任务 ${runId} 已完成。请调用 mcp_segmentation_run_results 读取结果，按器官汇总体积，并指出异常或需要注意的观察。`,
    `Segmentation run ${runId} is complete. Call mcp_segmentation_run_results, summarize organ volumes, and point out anomalies or observations that need attention.`,
  )

  return (
    <div
      className="mt-2 space-y-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)]/60 px-2.5 py-2"
      data-testid="segmentation-run-progress"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
        <span className="font-medium text-[var(--color-text-primary)]">
          {L('已提交分割任务', 'Segmentation run submitted')}
        </span>
        <span className="font-mono text-[var(--color-text-muted)]">{runId}</span>
        <span className="rounded-full border border-[var(--color-border)] px-1.5 py-0.5 text-[10px] text-[var(--color-text-secondary)]">
          {status ? statusLabel(status.status, zh) : L('获取状态…', 'Reading status…')}
        </span>
      </div>

      {!terminal && (
        <div className="space-y-1">
          <div className="h-1.5 overflow-hidden rounded-full bg-[var(--color-bg-tertiary)]">
            <div
              role="progressbar"
              aria-label={L('分割进度', 'Segmentation progress')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-500"
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--color-text-muted)]">
            <span>
              {finished}/{total || submitted.subject_count} {L('个受试者完成', 'subjects finished')}
              {runningJob ? ` · ${runningJob.subject}` : ''}
            </span>
            <span>
              {status?.eta_seconds != null
                ? L(`预计剩余 ${formatDuration(status.eta_seconds)}`, `~${formatDuration(status.eta_seconds)} left`)
                : L('正在准备…', 'Preparing…')}
            </span>
          </div>
        </div>
      )}

      {terminal && status?.status === 'done' && (
        <div className="rounded-md border border-[var(--color-success)]/40 bg-[var(--color-success)]/10 px-2 py-1.5 text-[11px] text-[var(--color-success)]">
          <p className="font-medium">
            ✅ {L('分割完成', 'Segmentation complete')} · {counts.done ?? submitted.subject_count}/{total || submitted.subject_count}{' '}
            {L('个受试者', 'subjects')}
            {status.finished_at && status.created_at
              ? ` · ${formatDuration(status.finished_at - status.created_at)}`
              : ''}
          </p>
          {results && (
            <p className="mt-0.5 text-[var(--color-text-secondary)]">
              {L(
                `读取到 ${results.finished} 个受试者的结果，共 ${maskCount} 个 mask 文件。`,
                `Read results for ${results.finished} subjects; ${maskCount} mask files.`,
              )}
            </p>
          )}
          {volumes.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-[10px] text-[var(--color-text-secondary)]">
                {L('查看主要器官体积', 'Show main organ volumes')}
              </summary>
              <ul className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5">
                {volumes.map((row) => (
                  <li key={row.class} className="flex justify-between gap-2 text-[10px]">
                    <span className="truncate text-[var(--color-text-secondary)]">{row.class}</span>
                    <span className="shrink-0 font-mono">{formatVolume(row.volume_mm3)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {terminal && status?.status === 'failed' && (
        <div className="rounded-md border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-2 py-1.5 text-[11px] text-[var(--color-error)]">
          <p className="font-medium">❌ {L('分割失败', 'Segmentation failed')}</p>
          {failedJobs.slice(0, 3).map((job) => (
            <p key={job.subject} className="mt-0.5 text-[10px]">
              {job.subject}: {job.error ?? job.status}
            </p>
          ))}
        </div>
      )}

      {terminal && status?.status === 'cancelled' && (
        <p className="text-[11px] text-[var(--color-text-muted)]">
          {L('任务已取消。', 'The run was cancelled.')}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-[var(--color-text-muted)]" title={submitted.output_root}>
          {submitted.output_root}
        </span>
        {terminal && status?.status === 'done' && onAskAgent && (
          <button
            type="button"
            onClick={() => onAskAgent(askPrompt)}
            className="rounded-md border border-[var(--color-accent)]/50 px-2 py-0.5 text-[10px] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/10"
          >
            {L('让 Mira 总结', 'Ask Mira to summarise')}
          </button>
        )}
        {onDismiss && (
          <button type="button" onClick={onDismiss} className="text-[10px] text-[var(--color-text-muted)] underline">
            {L('收起', 'Dismiss')}
          </button>
        )}
      </div>

      {error && <p className="text-[10px] text-[var(--color-error)]">{error}</p>}
    </div>
  )
}
