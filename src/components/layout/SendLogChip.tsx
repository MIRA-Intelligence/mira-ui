import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { exportSendLog, fetchSendLog, fetchSendLogRecord } from '@/services/api'
import { useSettingsStore } from '@/stores/settingsStore'
import { t } from '@/i18n'
import type { SendLogRecord } from '@/types'

type Lang = ReturnType<typeof useSettingsStore.getState>['language']

const BOUNDARY_DOCS = 'https://github.com/MIRA-Intelligence/mira/blob/dev/docs/data-boundary'

export function boundaryDocUrl(lang: Lang): string {
  return `${BOUNDARY_DOCS}/doctors.${lang === 'zh' ? 'zh' : 'en'}.md`
}

function recordTitle(record: SendLogRecord): string {
  if (record.kind === 'llm') return [record.provider, record.model].filter(Boolean).join(' · ')
  return [record.tool, record.target].filter(Boolean).join(' → ')
}

interface PayloadMessage {
  role: string
  text: string
}

function partText(part: unknown): string {
  if (typeof part === 'string') return part
  if (!part || typeof part !== 'object') return ''
  const item = part as Record<string, unknown>
  if (typeof item.text === 'string') return item.text
  if (typeof item.output === 'string') return item.output
  if (item.type === 'function_call') return `→ ${String(item.name ?? '')}(${String(item.arguments ?? '')})`
  if (item.image_url && typeof item.image_url === 'object') return String((item.image_url as { url?: unknown }).url ?? '')
  if (item.source && typeof item.source === 'object') return String((item.source as { data?: unknown }).data ?? '')
  return ''
}

/** The conversation a request carried, in order; the system prompt first. */
export function payloadMessages(payload: unknown): PayloadMessage[] {
  if (!payload || typeof payload !== 'object') return []
  const body = payload as Record<string, unknown>
  const out: PayloadMessage[] = []
  for (const key of ['system', 'instructions'] as const) {
    const text = Array.isArray(body[key]) ? (body[key] as unknown[]).map(partText).join('\n') : partText(body[key])
    if (text) out.push({ role: 'system', text })
  }
  const list = Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const message = raw as Record<string, unknown>
    const content = message.content
    let text = Array.isArray(content) ? content.map(partText).filter(Boolean).join('\n') : partText(content)
    if (!text && !('role' in message)) text = partText(message)
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
    for (const call of calls) {
      const fn = (call as { function?: { name?: string; arguments?: string } }).function
      if (fn) text += `${text ? '\n' : ''}→ ${fn.name ?? ''}(${fn.arguments ?? ''})`
    }
    const role = typeof message.role === 'string'
      ? message.role
      : message.type === 'function_call_output' ? 'tool' : message.type === 'function_call' ? 'assistant' : 'other'
    out.push({ role, text })
  }
  return out
}

function PayloadView({ payload, lang }: { payload: unknown; lang: Lang }) {
  const messages = payloadMessages(payload)
  const [raw, setRaw] = useState(messages.length === 0)
  return (
    <div data-testid="send-log-payload" className="mt-1 space-y-1">
      {!raw && messages.map((message, index) => (
        <details key={index} open={message.role !== 'system'}
          className="rounded bg-[var(--color-bg-primary)] px-2 py-1 text-[10px]">
          <summary className="cursor-pointer text-[var(--color-text-muted)]">
            {message.role}{message.role === 'system' && ` · ${t('sendLogChars', lang, { count: message.text.length })}`}
          </summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all leading-snug">{message.text}</pre>
        </details>
      ))}
      {raw && (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--color-bg-primary)] p-2 text-[10px] leading-snug">
          {JSON.stringify(payload, null, 2)}
        </pre>
      )}
      {messages.length > 0 && (
        <button type="button" onClick={() => setRaw((value) => !value)}
          className="text-[10px] text-[var(--color-text-muted)] hover:underline">
          {t(raw ? 'sendLogShowMessages' : 'sendLogShowRaw', lang)}
        </button>
      )}
    </div>
  )
}

function RecordItem({ record, sessionId, lang }: { record: SendLogRecord; sessionId: string; lang: Lang }) {
  const [payload, setPayload] = useState<unknown>(undefined)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const locale = lang === 'zh' ? 'zh-CN' : 'en-US'

  const toggle = async () => {
    if (open) { setOpen(false); return }
    setOpen(true)
    if (payload !== undefined) return
    try {
      setPayload((await fetchSendLogRecord(sessionId, record.id)).payload ?? null)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }

  const denied = record.decision === 'deny'
  return (
    <li className="rounded border border-[var(--color-border)] px-2.5 py-2">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium break-all">{recordTitle(record)}</span>
        <span className={denied ? 'shrink-0 text-[10px] text-red-400' : 'shrink-0 text-[10px] text-[var(--color-text-muted)]'}>
          {record.kind === 'llm'
            ? t('sendLogKindLlm', lang)
            : t(denied ? 'sendLogDenied' : 'sendLogAllowed', lang)}
        </span>
      </div>
      <time className="mt-1 block text-[10px] text-[var(--color-text-muted)]" dateTime={record.time}>
        {new Date(record.time).toLocaleString(locale, { hour12: false })}
      </time>
      {record.kind === 'llm' && (
        <p className="mt-1 text-[10px] text-[var(--color-text-muted)]">
          {t('sendLogStats', lang, {
            messages: record.messages ?? 0,
            characters: record.characters ?? 0,
            images: record.images ?? 0,
          })}
          {record.endpoint && ` · ${record.endpoint}`}
        </p>
      )}
      {record.kind === 'tool' && record.reason && (
        <p className="mt-1 text-[10px] text-[var(--color-text-muted)]">{record.reason}</p>
      )}
      {record.has_payload ? (
        <button type="button" aria-expanded={open} onClick={() => void toggle()}
          className="mt-1 text-[10px] text-[var(--color-accent)] hover:underline">
          {t(open ? 'sendLogHideContent' : 'sendLogShowContent', lang)}
        </button>
      ) : (
        record.kind === 'llm' && (
          <p className="mt-1 text-[10px] text-[var(--color-text-muted)]" title={record.sha256}>
            {t('sendLogNoContent', lang)}
          </p>
        )
      )}
      {open && (
        failed ? (
          <p className="mt-1 text-[10px] text-amber-500">{t('sendLogUnavailable', lang)}</p>
        ) : payload === undefined ? (
          <p className="mt-1 text-[10px] text-[var(--color-text-muted)]">{t('sendLogLoading', lang)}</p>
        ) : (
          <PayloadView payload={payload} lang={lang} />
        )
      )}
    </li>
  )
}

/** 发送记录: everything this conversation sent off the machine (LLM requests, outbound tool calls). */
export function SendLogChip({ sessionId }: { sessionId: string }) {
  const lang = useSettingsStore((s) => s.language)
  const [open, setOpen] = useState(false)
  const [records, setRecords] = useState<SendLogRecord[]>([])
  const [total, setTotal] = useState(0)
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<'unsupported' | 'unavailable' | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const dialogId = useId()

  const load = useCallback(async (offset = 0) => {
    setLoading(true)
    try {
      const page = await fetchSendLog(sessionId, offset)
      setRecords((current) => (offset ? [...current, ...page.records] : page.records))
      setTotal(page.total)
      setNextOffset(page.next_offset)
      setError(null)
    } catch (err) {
      setError(err instanceof Error && err.message === 'unsupported' ? 'unsupported' : 'unavailable')
    } finally {
      setLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); button.current?.focus() }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const download = (format: 'jsonl' | 'csv') => {
    exportSendLog(format, { session: sessionId }).catch(() => setError('unavailable'))
  }

  return (
    <div className="relative min-w-0 shrink-0 flex items-stretch" ref={root}>
      <button ref={button} type="button" aria-label={t('sendLog', lang)}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? dialogId : undefined}
        onClick={() => setOpen((value) => !value)} title={t('sendLogHint', lang)}
        className="flex items-center gap-1.5 px-2 hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]">
        <span aria-hidden className="opacity-70">↗</span>
        <span className="truncate">{t('sendLog', lang)}</span>
      </button>
      {open && (
        <section id={dialogId} role="dialog" aria-label={t('sendLog', lang)}
          className="absolute bottom-full left-0 z-50 mb-2 w-[520px] max-w-[90vw] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-xl text-[var(--color-text-primary)]">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2">
            <h2 className="text-sm font-medium">{t('sendLog', lang)}{total > 0 && <span className="ml-1 text-xs text-[var(--color-text-muted)]">({total})</span>}</h2>
            <div className="flex items-center gap-1 text-[10px]">
              <button type="button" className="rounded border border-[var(--color-border)] px-2 py-0.5 hover:bg-[var(--color-bg-hover)]"
                onClick={() => download('jsonl')}>{t('sendLogExportJsonl', lang)}</button>
              <button type="button" className="rounded border border-[var(--color-border)] px-2 py-0.5 hover:bg-[var(--color-bg-hover)]"
                onClick={() => download('csv')}>{t('sendLogExportCsv', lang)}</button>
              <button type="button" aria-label={t('sendLogClose', lang)} className="rounded px-2 py-0.5 text-sm hover:bg-[var(--color-bg-hover)]"
                onClick={() => { setOpen(false); button.current?.focus() }}>×</button>
            </div>
          </div>
          <p className="px-3 py-2 text-xs text-[var(--color-text-muted)]">
            {t('sendLogNote', lang)}{' '}
            <a href={boundaryDocUrl(lang)} target="_blank" rel="noreferrer" className="text-[var(--color-accent)] hover:underline">
              {t('sendLogBoundaryLink', lang)}
            </a>
          </p>
          <div className="max-h-[min(440px,60vh)] overflow-y-auto px-3 pb-3">
            {error && (
              <div className="mb-2 text-xs text-amber-500">
                {t(error === 'unsupported' ? 'sendLogUnsupported' : 'sendLogUnavailable', lang)}
                {error === 'unavailable' && <button type="button" className="ml-1 underline" onClick={() => void load()}>{t('sendLogRetry', lang)}</button>}
              </div>
            )}
            {!records.length && !error && (
              <p className="py-3 text-xs text-[var(--color-text-muted)]">{t(loading ? 'sendLogLoading' : 'sendLogEmpty', lang)}</p>
            )}
            <ol className="space-y-2">
              {records.map((record) => <RecordItem key={record.id} record={record} sessionId={sessionId} lang={lang} />)}
            </ol>
            {nextOffset != null && (
              <button type="button" disabled={loading} onClick={() => void load(nextOffset)}
                className="mt-3 w-full rounded border border-[var(--color-border)] py-1.5 text-xs disabled:opacity-50">
                {t(loading ? 'sendLogLoading' : 'sendLogMore', lang)}
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
