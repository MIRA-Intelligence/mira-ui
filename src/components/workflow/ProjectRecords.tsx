import { useEffect, useRef, useState } from 'react'
import { fetchPlan, fetchSessionHistory } from '@/services/api'
import { useSettingsStore } from '@/stores/settingsStore'
import type { LogEntry, ProjectTask, WorkflowSnapshot } from '@/types'
import { originalProjectContext, type OriginalProjectContext } from './legacyContinuation'

export function ProjectRecords({ task, snapshot, onContinue, onReopen }: {
  task: ProjectTask
  snapshot: WorkflowSnapshot
  onContinue: (context: OriginalProjectContext) => void
  onReopen?: () => void
}) {
  const zh = useSettingsStore((s) => s.language === 'zh')
  const hasHistory = !!snapshot.has_project_history
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<LogEntry[] | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = useRef(0)
  useEffect(() => () => { request.current++ }, [])

  const prepare = async () => {
    if (onReopen) return onReopen()
    const token = ++request.current
    setPreparing(true)
    setFailed(false)
    try {
      const [plan, entries] = await Promise.all([
        snapshot.has_saved_plan ? fetchPlan(task.id) : null,
        hasHistory ? fetchSessionHistory(task.id) : [],
      ])
      if (request.current !== token) return
      const context = originalProjectContext(plan, entries, snapshot.runs, zh)
      if (context) onContinue(context)
      else setFailed(true)
    } catch {
      if (request.current === token) setFailed(true)
    } finally {
      if (request.current === token) setPreparing(false)
    }
  }

  useEffect(() => {
    if (!open || !hasHistory) return
    let cancelled = false
    void fetchSessionHistory(task.id).then((entries) => {
      if (!cancelled) setHistory(entries.filter((entry) => entry.type === 'response'))
    })
    return () => { cancelled = true }
  }, [open, hasHistory, task.id])

  const summary = [task.coreQuestion, task.research.survey, task.plan?.draft?.summary, task.result.summary]
    .filter((item): item is string => typeof item === 'string' && !!item.trim())
  return (
    <div className="min-w-0 flex-1 text-sm text-[var(--color-text-primary)]">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={preparing || snapshot.workflow.status === 'archived'}
          onClick={() => void prepare()}
          className="rounded-lg bg-[var(--color-accent)] px-3 py-2 font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {preparing ? (zh ? '正在读取原项目…' : 'Reading project…') : (zh ? '继续原项目研究' : 'Continue original research')}
        </button>
        <button
          type="button"
          aria-expanded={open}
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 font-medium text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)]"
          onClick={() => { setHistory(null); setOpen(!open) }}
        >
          {open ? (zh ? '收起原项目记录' : 'Hide original records') : (zh ? '查看原项目记录' : 'View original records')}
        </button>
      </div>
      {failed && <p role="alert" className="mt-2 text-xs text-[var(--color-danger)]">
        {zh ? '未能读取原项目资料。请检查项目记录后重试。' : 'Could not load the original project. Check its records and try again.'}
      </p>}
      {open && (
        <section className="mt-2 max-h-72 space-y-3 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--color-border)] p-4">
          <h3 className="font-semibold">{task.title || task.label}</h3>
          {summary.map((text, i) => <p key={i}>{text}</p>)}
          {task.experiments.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium">
                {zh ? '实验记录' : 'Experiments'} ({task.experiments.length})
              </summary>
              {task.experiments.map((entry) => (
                <p key={entry.id} className="mt-2">
                  {entry.experiment_id || entry.id} · {String(entry.title || '')}
                  {entry.conclusion && <span className="block">{String(entry.conclusion)}</span>}
                </p>
              ))}
            </details>
          )}
          {hasHistory && (
            <>
              <h4 className="border-t border-[var(--color-border)] pt-3 font-semibold">{zh ? '原项目对话' : 'Original conversation'}</h4>
              {history === null && <p role="status">{zh ? '正在读取对话…' : 'Loading conversation…'}</p>}
              {history?.length === 0 && <p>{zh ? '未读到消息，请重新展开重试。' : 'No messages loaded. Reopen to retry.'}</p>}
              {history?.map((entry) => (
                <div key={entry.id}>
                  <div className="mb-1 text-xs text-[var(--color-text-secondary)]">
                    {entry.metadata?._user ? (zh ? '你' : 'You') : 'Mira'} · {entry.timestamp}
                  </div>
                  {entry.content}
                </div>
              ))}
            </>
          )}
        </section>
      )}
    </div>
  )
}
