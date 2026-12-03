import { memo, useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatTime } from '@/lib/utils'
import type { LogEntry as LogEntryType } from '@/types'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useSettingsStore, type Language } from '@/stores/settingsStore'
import { t, type I18nKey } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useUiStore } from '@/stores/uiStore'

interface LogEntryProps {
  entry: LogEntryType
  defaultCollapsed?: boolean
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

// Hoisted so react-markdown sees stable plugin/component identities and the
// parse is only redone when the markdown source itself changes.
const REMARK_PLUGINS = [remarkGfm]
const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="mb-2 ml-5 list-disc">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2 ml-5 list-decimal">{children}</ol>,
  li: ({ children }) => <li className="mb-1">{children}</li>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-[var(--color-accent)] underline underline-offset-2"
    >
      {children}
    </a>
  ),
  code: ({ className, children }) => {
    const isBlock = className?.startsWith('language-')
    if (isBlock) {
      return (
        <code className="block overflow-x-auto rounded-md bg-[var(--color-bg-tertiary)] px-3 py-2 font-mono text-xs">
          {children}
        </code>
      )
    }
    return (
      <code className="rounded bg-[var(--color-bg-tertiary)] px-1 py-0.5 font-mono text-xs">
        {children}
      </code>
    )
  },
  pre: ({ children }) => <pre className="mb-2">{children}</pre>,
  blockquote: ({ children }) => (
    <blockquote className="mb-2 border-l-2 border-[var(--color-border)] pl-3 text-[var(--color-text-muted)]">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-2 border-[var(--color-border)]" />,
  table: ({ children }) => (
    <div className="mb-2 overflow-x-auto">
      <table className="min-w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="border-b border-[var(--color-border)]">{children}</thead>,
  th: ({ children }) => <th className="px-2 py-1 text-left font-medium text-[var(--color-text-muted)]">{children}</th>,
  td: ({ children }) => <td className="px-2 py-1 align-top">{children}</td>,
}

const MarkdownContent = memo(function MarkdownContent({ content }: { content: string }) {
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
      {content}
    </ReactMarkdown>
  )
})

// Memoised: while a reply streams only the live entry's reference changes, so
// every earlier message skips re-rendering (and re-parsing its markdown).
export const LogEntry = memo(function LogEntry({ entry, defaultCollapsed = false }: LogEntryProps) {
  const lang = useSettingsStore((s) => s.language)
  const [collapsed, setCollapsed] = useState(entry.collapsed ?? defaultCollapsed)

  useEffect(() => {
    setCollapsed(entry.collapsed ?? defaultCollapsed)
  }, [entry.id, entry.collapsed, defaultCollapsed])

  if (entry.type === 'tool_call') {
    return (
      <div className="px-4 py-1.5">
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="flex items-center gap-2 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] transition-colors"
        >
          <span>{collapsed ? '▷' : '▽'}</span>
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
      {entry.type === 'error' && <ErrorActions code={entry.metadata?.error_code} lang={lang} />}
    </div>
  )
})
