import { useEffect, useRef, useState } from 'react'
import { t, type I18nKey } from '@/i18n'
import type { McpTestProgress } from '@/services/mcp'
import { useMcpStore } from '@/stores/mcpStore'
import type { Language } from '@/stores/settingsStore'

const stages: Record<McpTestProgress['stage'], I18nKey> = {
  starting: 'mcpLogStart',
  connecting: 'mcpLogConnect',
  uv: 'mcpLogUv',
  initializing: 'mcpLogInitialize',
  python_downloading: 'mcpLogPythonDownload',
  python_downloaded: 'mcpLogPythonReady',
  downloading: 'mcpLogDownload',
  downloaded: 'mcpLogDownloaded',
  resolved: 'mcpLogResolved',
  prepared: 'mcpLogPrepared',
  installed: 'mcpLogInstalled',
  list_tools: 'mcpLogListTools',
}

function formatEvent(event: McpTestProgress, lang: Language) {
  const key = stages[event.stage]
  if (!key) return null
  const message = t(key, lang, { package: event.package ?? '', count: event.count ?? '' })
  return event.size ? `${message} (${event.size})` : message
}

export function McpTestLog({ name, lang, running }: { name: string; lang: Language; running: boolean }) {
  const log = useMcpStore((s) => s.testLogs[name])
  const panel = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])

  useEffect(() => {
    if (panel.current) panel.current.scrollTop = panel.current.scrollHeight
  }, [log?.events])

  if (!log || (!running && !log.events.length)) return null
  const pending = Number(log.events[log.events.length - 1]?.pending ?? 0)
  const elapsed = Math.max(0, Math.floor((now - log.started) / 1000))
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] pb-1.5 text-[var(--color-text-secondary)]">
        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
          {running && <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--color-accent)] motion-safe:animate-pulse" />}
          {t('mcpLogTitle', lang)}
        </span>
        {running && pending > 0 && <span>{t('mcpLogPending', lang, { count: pending })}</span>}
        {running && <span className="tabular-nums">{t('mcpLogElapsed', lang, { seconds: elapsed })}</span>}
      </div>
      <div ref={panel} role="log" aria-label={t('mcpLogTitle', lang)}
        className="mt-1.5 max-h-[7.5rem] overflow-y-auto break-words leading-5 text-[var(--color-text-secondary)]">
        {!log.events.length && t('mcpLogWait', lang)}
        {log.events.map((event, index) => (
          <div key={index} className="last:font-medium last:text-[var(--color-text-primary)]">{formatEvent(event, lang)}</div>
        ))}
      </div>
    </div>
  )
}
