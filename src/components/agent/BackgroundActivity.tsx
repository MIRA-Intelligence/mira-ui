import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '@/i18n'
import { formatElapsed, JOB_FRESH_MS, useActivityTime } from './TurnActivity'
import type { CommandOutputRef, JobActivity } from '@/lib/jobActivity'
import { fetchCommandOutput } from '@/services/api'
import { isPrivateSession, usePrivacyStore } from '@/stores/privacyStore'
import type { Language } from '@/stores/settingsStore'

const labels = {
  collecting: ['收集依赖', 'Collecting'], downloading: ['下载中', 'Downloading'],
  downloaded: ['已下载', 'Downloaded'], building: ['构建中', 'Building'], built: ['已构建', 'Built'],
  uninstalling: ['卸载中', 'Uninstalling'], installing: ['安装中', 'Installing'],
  resolved: ['已解析', 'Resolved'], prepared: ['已准备', 'Prepared'], audited: ['已检查', 'Audited'],
  installed: ['已安装', 'Installed'], uninstalled: ['已卸载', 'Uninstalled'],
  retrying: ['正在重试', 'Retrying'], timeout: ['请求超时', 'Request timed out'],
  error: ['安装器报告错误', 'Installer reported an error'],
}

function bytes(value: number | undefined) {
  if (value === undefined) return '—'
  if (value < 1024) return `${value} B`
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`
  return `${(value / 1024 ** 2).toFixed(1)} MiB`
}

function OutputStream({ name, text }: { name: string; text: string }) {
  const box = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text])
  if (!text) return null
  return (
    <div className="mt-1 flex gap-2">
      <div className="py-1 font-mono text-[var(--color-text-muted)]">{name}</div>
      <pre ref={box} aria-label={name} tabIndex={0}
        style={{ maxHeight: 'clamp(3.5rem, calc((var(--command-view-height, 480px) - 11rem) / 2), 8rem)' }}
        onScroll={event => {
          const el = event.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12
        }}
        className="min-w-0 flex-1 select-text overflow-auto overscroll-contain whitespace-pre-wrap break-all rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 font-mono leading-4 text-[var(--color-text-primary)]"
      >{text}</pre>
    </div>
  )
}

type Output = Awaited<ReturnType<typeof fetchCommandOutput>>

// Mounted only while expanded. WebSocket byte counts trigger reads, with at most one
// in flight so that a slow connection can still display intermediate results.
function CommandOutput({ source, revision, zh }: { source: CommandOutputRef; revision: string; zh: boolean }) {
  const [latest, setLatest] = useState<{ revision: string; data?: Output }>()
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [])
  useEffect(() => {
    if (request.current || latest?.revision === revision) return
    const controller = new AbortController()
    request.current = controller
    const timer = window.setTimeout(() => controller.abort(), 6000)
    const complete = (data?: Output) => {
      window.clearTimeout(timer)
      if (request.current !== controller) return
      request.current = null
      setLatest({ revision, data })
    }
    void fetchCommandOutput(source, controller.signal).then(complete, () => complete())
  }, [revision, source, latest])
  if (!latest) return <p>{zh ? '正在读取输出…' : 'Reading output…'}</p>
  if (latest.data === null) return <p>{zh ? '输出已过期或不可用。' : 'Output expired or unavailable.'}</p>
  if (!latest.data) return (
    <button type="button" className="text-[var(--color-accent)]" onClick={() => setLatest(undefined)}>
      {zh ? '读取失败，点击重试' : 'Could not read output. Retry'}
    </button>
  )
  return (
    <div data-testid="command-output" className="mt-2">
      <div className="text-[var(--color-text-muted)]">{zh ? '最近输出 · 已过滤常见凭据' : 'Recent output · Common credentials filtered'}</div>
      <OutputStream name="stdout" text={latest.data.stdout} />
      <OutputStream name="stderr" text={latest.data.stderr} />
    </div>
  )
}

export function BackgroundActivity({ lang, job, at, open, onOpenChange }: {
  lang: Language
  job: JobActivity
  at?: number
  open: boolean
  onOpenChange: (value: boolean) => void
}) {
  const zh = lang === 'zh'
  const finished = job.exitCode !== undefined || job.timedOut
  const privateSession = usePrivacyStore(() => isPrivateSession(job.output?.sessionId))
  const now = useActivityTime(open && !finished)
  if (finished && privateSession) return null
  const age = at === undefined ? 0 : Math.max(0, now - at)
  const remaining = formatElapsed(Math.max(0, job.remaining - Math.floor(age / 1000)), lang)
  const title = job.installer ? (zh ? '安装 Python 库' : 'Python package installation')
    : job.foreground ? (zh ? '执行命令' : 'Command') : (zh ? '后台命令' : 'Background command')
  const events = job.events.map(({ kind, detail }) => {
    const unit = /^\d+$/.test(detail) ? (zh ? ' 个包' : detail === '1' ? ' package' : ' packages') : ''
    return [labels[kind][zh ? 0 : 1], detail + unit].filter(Boolean).join(' ')
  })
  const result = job.timedOut ? (zh ? '已超时' : 'Timed out') : (zh ? '退出码 ' : 'Exit code ') + job.exitCode
  const failed = job.timedOut || job.exitCode !== 0
  const hasBytes = !!(job.stdout || job.stderr)
  return (
    <div className="px-4 py-1 text-xs leading-5 text-[var(--color-text-secondary)]"
      data-testid={finished ? 'command-result' : 'command-details'}>
      {finished && (
        <button type="button" aria-expanded={open} onClick={() => onOpenChange(!open)}
          className="flex max-w-full flex-wrap items-center gap-x-1 rounded py-0.5 hover:text-[var(--color-text-primary)]">
          <span>{title} ·</span>
          <span className={failed ? 'font-medium text-[var(--color-error-text)]' : ''}>{result}</span>
          <span>·</span>
          <span className="text-[var(--color-accent)]">{t('activityDetails', lang)} {open ? '▴' : '▾'}</span>
        </button>
      )}
      {open && (
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 tabular-nums">
          <div className="flex flex-wrap gap-x-3">
            <span className="font-medium text-[var(--color-text-primary)]">
              {zh ? '命令用时 ' : 'Command duration '}{formatElapsed(job.elapsed, lang)}
            </span>
            {!finished && age < JOB_FRESH_MS && (
              <span>{job.foreground
                ? (zh ? '距离命令超时还有 ' : 'Command timeout in ') + remaining
                : zh ? '将在 ' + remaining + '内检查结果' : 'Next check within ' + remaining}</span>
            )}
          </div>
          <div>PID {job.pid}{job.cpu !== undefined && ' · CPU ' + job.cpu.toFixed(2) + ' s'} · stdout {bytes(job.stdout)} · stderr {bytes(job.stderr)}</div>
          {!privateSession && events.length > 0 && (
            <p className="break-all">{zh ? '最近记录' : 'Last event'} · {events[0]}</p>
          )}
          {!privateSession && job.output && hasBytes && (
            <CommandOutput key={job.output.id} source={job.output} revision={[job.stdout, job.stderr, finished].join('/')} zh={zh} />
          )}
          {!privateSession && !job.output && events.length > 1 && (
            <ol className="mt-1 list-inside list-disc break-all">
              {events.slice(1).map((event, i) => <li key={i}>{event}</li>)}
            </ol>
          )}
        </div>
      )}
    </div>
  )
}
