import { ServerEditorDialog, draftFromEntry, draftPayload } from './ServerEditorDialog'
import { McpTestLog } from './McpTestLog'
import { McpToolRunner } from './McpToolRunner'
import { useBundleJob, type BundleJobTracker } from './useBundleJob'
import { BundleInstallForm } from './BundleInstallForm'
import { Field, inputClass, parsePairs, primaryButton, secondaryButton, textareaClass } from './McpFormFields'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useConnectedEngine } from '@/hooks/useConnectedEngine'
import { useAgentStore } from '@/stores/agentStore'
import { useUiStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useMcpStore } from '@/stores/mcpStore'
import {
  type LocalizedText,
  type McpCatalogEntry,
  type McpServer,
  type McpServerState,
} from '@/services/mcp'
import { t, type I18nKey } from '@/i18n'
import { cn } from '@/lib/utils'
import { FullScreenPage } from '@/components/layout/FullScreenPage'

type Lang = ReturnType<typeof useSettingsStore.getState>['language']
type Filter = 'all' | 'installed' | 'available'
type Selection = { kind: 'server'; name: string } | { kind: 'catalog'; id: string } | { kind: 'custom' } | { kind: 'bundle' }

/** One tile in the grid: an installed server, a catalog entry that is not installed yet, or both. */
interface Card {
  key: string
  name: string
  icon: string
  author: string
  description: string
  category: string
  server?: McpServer
  entry?: McpCatalogEntry
}

const dangerButton =
  'px-3 h-9 text-sm rounded-lg border border-red-500/40 text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed'

const STATE_STYLE: Record<McpServerState, { key: I18nKey; className: string; dot: string }> = {
  connected: { key: 'mcpStateConnected', className: 'text-[var(--color-success)]', dot: 'bg-[var(--color-success)]' },
  failed: { key: 'mcpStateFailed', className: 'text-red-400', dot: 'bg-red-400' },
  disabled: { key: 'mcpStateDisabled', className: 'text-[var(--color-text-muted)]', dot: 'bg-[var(--color-text-muted)]' },
  idle: { key: 'mcpStateIdle', className: 'text-[var(--color-text-secondary)]', dot: 'bg-[var(--color-accent)]' },
}

const CATEGORY_KEYS: Record<string, I18nKey> = {
  research: 'mcpCategoryResearch',
  web: 'mcpCategoryWeb',
  developer: 'mcpCategoryDeveloper',
  files: 'mcpCategoryFiles',
  data: 'mcpCategoryData',
  knowledge: 'mcpCategoryKnowledge',
  reasoning: 'mcpCategoryReasoning',
  utility: 'mcpCategoryUtility',
}

function localized(text: LocalizedText | null | undefined, lang: Lang): string {
  if (!text) return ''
  return text[lang] || text.en
}

function categoryLabel(category: string, lang: Lang): string {
  const key = CATEGORY_KEYS[category]
  return key ? t(key, lang) : category
}

function buildCards(servers: McpServer[], catalog: McpCatalogEntry[], lang: Lang): Card[] {
  const byId = new Map(catalog.map((entry) => [entry.id, entry]))
  const installedIds = new Set(servers.flatMap((s) => [s.catalog_id, s.name]))
  const installed: Card[] = servers.map((server) => {
    const entry = server.catalog_id ? byId.get(server.catalog_id) : undefined
    return {
      key: `server:${server.name}`,
      name: entry && server.name === entry.id ? entry.name : server.name,
      icon: server.icon || entry?.icon || '',
      author: entry?.author ?? '',
      description: localized(server.description, lang)
        || (server.bundle ? t('mcpFromBundle', lang) : [server.command, ...server.args].join(' ') || server.url),
      category: entry?.category ?? 'custom',
      server,
      entry,
    }
  })
  const available: Card[] = catalog
    .filter((entry) => !installedIds.has(entry.id))
    .map((entry) => ({
      key: `catalog:${entry.id}`,
      name: entry.name,
      icon: entry.icon,
      author: entry.author,
      description: localized(entry.description, lang),
      category: entry.category,
      entry,
    }))
  return [...installed, ...available]
}

export function McpPage() {
  const open = useUiStore((s) => s.mcpOpen)
  const close = useUiStore((s) => s.closeMcp)
  const lang = useSettingsStore((s) => s.language)
  const binding = useConnectedEngine()
  useEffect(() => {
    if (binding) return useMcpStore.getState().clearTests
  }, [binding])
  const { servers, catalog, locked, loaded, error, clearError, load } = useMcpStore(
    useShallow((s) => ({
      servers: s.servers,
      catalog: s.catalog,
      locked: s.locked,
      loaded: s.loaded,
      error: s.error,
      clearError: s.clearError,
      load: s.load,
    })),
  )
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Selection | null>(null)

  useEffect(() => {
    if (!open) {
      setSelected(null)
      setFilter('all')
      setQuery('')
    }
  }, [open])

  // Local service restarts can reuse the same URL. Wait for the current engine.
  useEffect(() => {
    if (!open || !binding) return
    clearError()
    const { signal } = binding.engine
    void load(signal)
    // A running service can also reconnect without a desktop bootstrap.
    return useAgentStore.subscribe((state, previous) => {
      if (state.connected && !previous.connected && !signal.aborted) void load(signal)
    })
  }, [open, binding, load, clearError])

  const cards = useMemo(() => buildCards(servers, catalog, lang), [servers, catalog, lang])
  // Each dialog starts without an error left over from an earlier action.
  const openDialog = (next: Selection | null) => {
    clearError()
    setSelected(next)
  }

  const tracker = useBundleJob(binding?.engine.signal)
  const { job, setJob, pollError } = tracker
  const foreground = open && selected?.kind === 'bundle'
  const [notice, setNotice] = useState<{ signal: AbortSignal; text: string } | null>(null)
  const notified = useRef<typeof job>(null)

  useEffect(() => {
    if (!job || !binding || binding.engine.signal.aborted) return
    const { signal } = binding.engine
    if (job.state === 'running' && !pollError) return
    if (job.state === 'succeeded') {
      if (job.overview) useMcpStore.getState().adoptInstalled(job.overview, job.name, job.test)
      setJob(null)
      if (foreground) {
        setFilter('all')
        setQuery('')
        setSelected({ kind: 'server', name: job.name })
        return
      }
      // Other servers may have changed since this snapshot was taken.
      void load(binding.engine.signal)
    }
    if (foreground || notified.current === job) return
    notified.current = job.state === 'succeeded' ? null : job
    const probeFailed = job.test && !job.test.ok
    const text = job.state === 'succeeded'
      ? t('mcpBundleInstalled', lang, { name: job.name }) + (probeFailed ? ' ' + t('mcpBundleProbeFailed', lang) : '')
      : job.name + ' · ' + t(pollError ? 'mcpBundleStatusUnknown' : 'mcpBundleFailed', lang)
    setNotice({ signal, text })
    useUiStore.getState().pushSystemMessage(text, {
      severity: job.state === 'failed' ? 'error' : probeFailed || pollError ? 'warning' : 'success',
      ttlMs: 8000,
    })
  }, [binding, foreground, job, lang, load, pollError, setJob])

  if (!open) return null

  const needle = query.trim().toLowerCase()
  const visible = cards.filter((card) => {
    if (filter === 'installed' && !card.server) return false
    if (filter === 'available' && card.server) return false
    if (!needle) return true
    return [card.name, card.author, card.description, card.category].some((v) => v.toLowerCase().includes(needle))
  })
  const counts: Record<Filter, number> = {
    all: cards.length,
    installed: servers.length,
    available: cards.length - servers.length,
  }

  return (
    <FullScreenPage className="z-[100] bg-[var(--color-bg-primary)]">
      <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-border)] shrink-0">
        <div>
          <h2 className="text-base font-semibold text-[var(--color-text-primary)]">{t('mcpTitle', lang)}</h2>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5">{t('mcpSubtitle', lang)}</p>
        </div>
        <button
          onClick={close}
          aria-label={t('cancel', lang)}
          className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors text-lg leading-none"
        >
          ✕
        </button>
      </div>

      {/* An open dialog shows the error itself; behind its overlay it would be unreadable. */}
      {error && !selected && <ErrorBanner error={error} lang={lang} onClose={clearError} className="mx-6 mt-3" />}
      {notice && notice.signal === binding?.engine.signal && (
        <div role="status" className="mx-6 mt-3 flex justify-between gap-3 text-sm text-[var(--color-text-primary)]">
          <span>{notice.text}</span>
          <button type="button" aria-label={t('cancel', lang)} onClick={() => setNotice(null)}>✕</button>
        </div>
      )}
      {locked && (
        <div className="mx-6 mt-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-4 py-2 text-sm text-[var(--color-text-secondary)]">
          {t('mcpLocked', lang)}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 px-6 py-4 shrink-0">
        <div role="tablist" className="flex rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-0.5">
          {(['all', 'installed', 'available'] as const).map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              onClick={() => setFilter(key)}
              className={cn(
                'px-3 py-1 text-xs rounded-md transition-colors',
                filter === key
                  ? 'bg-[var(--color-bg-hover)] text-[var(--color-text-primary)] font-medium'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)]',
              )}
            >
              {t(key === 'all' ? 'mcpFilterAll' : key === 'installed' ? 'mcpFilterInstalled' : 'mcpFilterAvailable', lang)}
              {loaded && <span className="ml-1.5 text-[10px] opacity-70">{counts[key]}</span>}
            </button>
          ))}
        </div>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('mcpSearch', lang)}
          aria-label={t('mcpSearch', lang)}
          className={cn(inputClass, 'max-w-xs')}
        />
        <div className="flex-1" />
        <button type="button" onClick={() => {
          setNotice(null)
          openDialog({ kind: 'bundle' })
        }} disabled={locked && !job} className={secondaryButton}>
          {job ? t('mcpBundleProgress', lang) : '+ ' + t('mcpAddBundle', lang)}
        </button>
        <button type="button" onClick={() => openDialog({ kind: 'custom' })} disabled={locked} className={secondaryButton}>
          + {t('mcpAddCustom', lang)}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-6 pb-6">
        {!loaded ? (
          <p className="py-12 text-center text-sm text-[var(--color-text-muted)]">{t('loading', lang)}</p>
        ) : visible.length === 0 ? (
          <p className="py-12 text-center text-sm text-[var(--color-text-muted)]">
            {filter === 'installed' && !needle ? t('mcpNoneInstalled', lang) : t('mcpNoMatch', lang)}
          </p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
            {visible.map((card) => (
              <McpCard
                key={card.key}
                card={card}
                lang={lang}
                onOpen={() => openDialog(card.server ? { kind: 'server', name: card.server.name } : { kind: 'catalog', id: card.entry!.id })}
              />
            ))}
          </div>
        )}
      </div>

      {selected && (
        <McpDialog
          binding={binding}
          selection={selected}
          tracker={tracker}
          cards={cards}
          lang={lang}
          locked={locked}
          onClose={() => {
            if (selected.kind === 'bundle' && (job?.state === 'failed' || pollError)) {
              setJob(null)
              tracker.setPollError(null)
            }
            openDialog(null)
          }}
          onSelect={(next) => {
            setFilter('all')
            setQuery('')
            setSelected(next)
          }}
        />
      )}
    </FullScreenPage>
  )
}

/** Emoji from the catalog, otherwise the server's initial on a colour derived from its name. */
export function McpIcon({ icon, name, size = 'md' }: { icon: string; name: string; size?: 'md' | 'lg' }) {
  const box = size === 'lg' ? 'w-14 h-14 text-3xl rounded-2xl' : 'w-11 h-11 text-2xl rounded-xl'
  if (icon) {
    return (
      <div aria-hidden className={cn(box, 'shrink-0 flex items-center justify-center bg-[var(--color-bg-tertiary)] border border-[var(--color-border)]')}>
        {icon}
      </div>
    )
  }
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) % 360
  return (
    <div
      aria-hidden
      className={cn(box, 'shrink-0 flex items-center justify-center font-semibold text-white')}
      style={{ background: `hsl(${hash} 55% 45%)`, fontSize: size === 'lg' ? 24 : 18 }}
    >
      {(name[0] ?? '?').toUpperCase()}
    </div>
  )
}

function ServerState({ server, lang }: { server: McpServer; lang: Lang }) {
  const result = useMcpStore((s) => s.tests[server.name])
  if (server.catalog_id === 'TotalSegmentator' && server.enabled && result) {
    if (result === 'running') return <span role="status" className="text-xs">{t('mcpTesting', lang)}</span>
    if (result === 'cancelled') return <span className="text-xs">{t('mcpTestCancelled', lang)}</span>
    if (!result.ok) return <StatePill state="failed" lang={lang} />
    // A probe closes its session after listing tools. Only the live engine can report a persistent connection.
    if (server.status.state !== 'connected') {
      return <span className="text-xs text-[var(--color-text-secondary)]">{t('mcpTestPassed', lang)}</span>
    }
  }
  return <StatePill state={server.status.state} lang={lang} />
}

function StatePill({ state, lang }: { state: McpServerState; lang: Lang }) {
  const style = STATE_STYLE[state]
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-[11px]', style.className)}>
      <span className={cn('w-1.5 h-1.5 rounded-full', style.dot)} />
      {t(style.key, lang)}
    </span>
  )
}

/** Remote servers are run by someone else on the internet. */
function isRemote(card: Card): boolean {
  const transport = card.server?.transport ?? card.entry?.transport
  return Boolean(transport) && transport !== 'stdio'
}

function remoteHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function McpCard({ card, lang, onOpen }: { card: Card; lang: Lang; onOpen: () => void }) {
  const missing = !card.server && card.entry ? card.entry.missing : []
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={card.name}
      className="group flex flex-col gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4 text-left transition-colors hover:border-[var(--color-accent)]/60 hover:bg-[var(--color-bg-hover)]/40"
    >
      <div className="flex items-start gap-3 min-w-0">
        <McpIcon icon={card.icon} name={card.name} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-[var(--color-text-primary)] truncate">{card.name}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] truncate">{card.author || t('mcpCustom', lang)}</div>
        </div>
      </div>
      <p className="text-xs leading-5 text-[var(--color-text-secondary)] line-clamp-2 min-h-[2.5rem] break-words">{card.description}</p>
      <div className="flex items-center justify-between gap-2 mt-auto">
        <span className="flex min-w-0 items-center gap-1">
          <span className="rounded-md bg-[var(--color-bg-tertiary)] px-1.5 py-0.5 text-[10px] text-[var(--color-text-muted)]">
            {card.category === 'custom' ? t('mcpCustom', lang) : categoryLabel(card.category, lang)}
          </span>
          {isRemote(card) && (
            <span className="truncate rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-400">{t('mcpRemoteBadge', lang)}</span>
          )}
        </span>
        {card.server ? (
          <ServerState server={card.server} lang={lang} />
        ) : missing.length ? (
          <span className="text-[11px] text-amber-400">{t('mcpNeeds', lang, { tools: missing.join(', ') })}</span>
        ) : (
          <span className="text-[11px] font-medium text-[var(--color-accent)] opacity-80 group-hover:opacity-100">{t('mcpInstall', lang)}</span>
        )}
      </div>
    </button>
  )
}

function McpDialog({
  binding,
  tracker,
  selection,
  cards,
  lang,
  locked,
  onClose,
  onSelect,
}: {
  binding: ReturnType<typeof useConnectedEngine>
  tracker: BundleJobTracker
  selection: Selection
  cards: Card[]
  lang: Lang
  locked: boolean
  onClose: () => void
  onSelect: (selection: Selection) => void
}) {
  const error = useMcpStore((s) => s.error)
  const clearError = useMcpStore((s) => s.clearError)
  let body: ReactNode = null
  let title = t('mcpAddCustom', lang)
  let card: Card | undefined
  if (selection.kind === 'server') card = cards.find((c) => c.server?.name === selection.name)
  if (selection.kind === 'catalog') card = cards.find((c) => c.entry?.id === selection.id && !c.server)
  if (selection.kind === 'custom') {
    body = <CustomServerForm lang={lang} locked={locked} onInstalled={(name) => onSelect({ kind: 'server', name })} />
  } else if (selection.kind === 'bundle') {
    title = t('mcpAddBundle', lang)
    body = binding
      ? <BundleInstallForm
          key={binding.generation}
          engine={binding.engine}
          tracker={tracker}
          lang={lang}
          onInstallError={() => useMcpStore.getState().load(binding.engine.signal)}
          onInstalled={(name) => onSelect({ kind: 'server', name })}
        />
      : <p role="status">{t('settingsConnectEngine', lang)}</p>
  } else if (card?.server) {
    title = card.name
    body = <InstalledServerView card={card} server={card.server} lang={lang} locked={locked} onRemoved={onClose} />
  } else if (card?.entry) {
    title = card.name
    body = <CatalogEntryView card={card} entry={card.entry} lang={lang} locked={locked} onInstalled={(name) => {
      onSelect({ kind: 'server', name })
      // A forwarded URL may have been reused by another engine during installation.
      if (name === 'TotalSegmentator' && binding && !binding.engine.signal.aborted) {
        void useMcpStore.getState().test(name)
      }
    }} />
  } else {
    // The card vanished (e.g. uninstalled elsewhere).
    return null
  }

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-[var(--color-overlay)]" onClick={selection.kind === 'bundle' ? undefined : onClose} />
      <div className="relative w-full max-w-[560px] max-h-[86vh] rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-[var(--color-border)]">
          {card && <McpIcon icon={card.icon} name={card.name} size="lg" />}
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-[var(--color-text-primary)] truncate">{title}</h3>
            {card && (
              <div className="text-xs text-[var(--color-text-muted)] truncate">
                {card.author || t('mcpCustom', lang)}
                {(card.server?.homepage || card.entry?.homepage) && (
                  <>
                    {' · '}
                    <a href={card.server?.homepage || card.entry?.homepage} target="_blank" rel="noreferrer" className="text-[var(--color-accent)] hover:underline">
                      {t('mcpHomepage', lang)}
                    </a>
                  </>
                )}
              </div>
            )}
          </div>
          {selection.kind === 'bundle' && tracker.job?.state === 'running' && !tracker.pollError ? (
            <button type="button" className={secondaryButton} onClick={onClose}>{t('mcpBundleBackground', lang)}</button>
          ) : (
            <button disabled={selection.kind === 'bundle' && tracker.submitting} onClick={onClose} aria-label={t('cancel', lang)} className="self-start text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] text-lg leading-none disabled:opacity-50">✕</button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {error && <ErrorBanner error={error} lang={lang} onClose={clearError} />}
          {body}
        </div>
      </div>
    </div>
  )
}

function ErrorBanner({ error, lang, onClose, className }: { error: string; lang: Lang; onClose: () => void; className?: string }) {
  return (
    <div role="alert" className={cn('flex items-start justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm text-red-300', className)}>
      <span className="break-words min-w-0">{error}</span>
      <button type="button" onClick={onClose} aria-label={t('cancel', lang)} className="leading-none">✕</button>
    </div>
  )
}

function CatalogEntryView({
  card,
  entry,
  lang,
  locked,
  onInstalled,
}: {
  card: Card
  entry: McpCatalogEntry
  lang: Lang
  locked: boolean
  onInstalled: (name: string) => void
}) {
  const install = useMcpStore((s) => s.install)
  const installAndTest = entry.id === 'TotalSegmentator'
  const busy = useMcpStore((s) => s.busy === entry.id)
  const [inputs, setInputs] = useState<Record<string, string>>({})
  // An explicitly cleared field opts out of the catalog default.
  const values = { ...inputs }
  for (const item of entry.inputs) {
    if (item.default) values[item.key] ??= item.default
  }
  const ready = entry.inputs.every((item) => !item.required || values[item.key]?.trim())

  function setInput(key: string, value: string) {
    setInputs((prev) => ({ ...prev, [key]: value }))
  }

  return (
    <>
      <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{card.description}</p>
      <div className="flex flex-wrap gap-2 text-[11px]">
        <span className="rounded-md bg-[var(--color-bg-tertiary)] px-1.5 py-0.5 text-[var(--color-text-muted)]">{categoryLabel(entry.category, lang)}</span>
        <span className="rounded-md bg-[var(--color-bg-tertiary)] px-1.5 py-0.5 text-[var(--color-text-muted)]">
          {entry.transport === 'stdio' ? t('mcpTransportLocal', lang) : t('mcpTransportRemote', lang)}
        </span>
        {entry.requires.map((cmd) => (
          <span key={cmd} className="rounded-md bg-[var(--color-bg-tertiary)] px-1.5 py-0.5 font-mono text-[var(--color-text-muted)]">{cmd}</span>
        ))}
      </div>
      {entry.missing.length > 0 && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          {t('mcpMissingHint', lang, { tools: entry.missing.join(', ') })}
        </p>
      )}
      {entry.inputs.map((item) => {
        const value = inputs[item.key] ?? ''
        const suggestion = value.trim() ? undefined : item.default
        return (
          <Field key={item.key} label={`${localized(item.label, lang)}${item.required ? ' *' : ''}`}>
            <span className="relative block">
              <input
                type={item.secret ? 'password' : 'text'}
                value={value}
                placeholder={item.default ?? item.placeholder}
                onChange={(e) => setInput(item.key, e.target.value)}
                onKeyDown={(e) => {
                  if (!suggestion || e.key !== 'Tab' || e.nativeEvent.isComposing) return
                  if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
                  e.preventDefault()
                  setInput(item.key, suggestion)
                }}
                aria-keyshortcuts={suggestion ? 'Tab' : undefined}
                className={cn(inputClass, suggestion && 'pr-14')}
              />
              {suggestion && (
                <kbd aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded border border-[var(--color-border)] px-1.5 text-xs text-[var(--color-text-secondary)]">
                  Tab
                </kbd>
              )}
            </span>
          </Field>
        )
      })}
      <div className="flex justify-end">
        <button
          type="button"
          disabled={locked || busy || !ready}
          onClick={async () => {
            if (await install(entry.id, values)) onInstalled(entry.id)
          }}
          className={primaryButton}
        >
          {busy ? t('mcpInstalling', lang) : t(installAndTest ? 'mcpInstallAndTest' : 'mcpInstall', lang)}
        </button>
      </div>
    </>
  )
}

function InstalledServerView({
  card,
  server,
  lang,
  locked,
  onRemoved,
}: {
  card: Card
  server: McpServer
  lang: Lang
  locked: boolean
  onRemoved: () => void
}) {
  const update = useMcpStore((s) => s.update)
  const uninstall = useMcpStore((s) => s.uninstall)
  const runTest = useMcpStore((s) => s.test)
  const cancelTest = useMcpStore((s) => s.cancelTest)
  const busy = useMcpStore((s) => s.busy === server.name)
  const test = useMcpStore((s) => s.tests[server.name])
  const [editing, setEditing] = useState(false)
  const editError = useMcpStore((s) => s.error)
  const [runnerOpen, setRunnerOpen] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const launch = server.transport === 'stdio' ? [server.command, ...server.args].join(' ') : server.url

  return (
    <>
      {server.description && <p className="text-sm leading-6 text-[var(--color-text-secondary)]">{card.description}</p>}
      <div className="flex items-center justify-between rounded-lg border border-[var(--color-border)] px-3 py-2">
        <div className="space-y-0.5">
          <ServerState server={server} lang={lang} />
          {server.status.state === 'idle' && !(server.catalog_id === 'TotalSegmentator' && test) && <p className="text-[11px] text-[var(--color-text-muted)]">{t('mcpIdleHint', lang)}</p>}
          {server.status.state === 'connected' && !(server.catalog_id === 'TotalSegmentator' && test) && (
            <p className="text-[11px] text-[var(--color-text-muted)]">{t('mcpToolCount', lang, { count: server.status.tools.length })}</p>
          )}
        </div>
        <label className="flex items-center gap-2 text-xs text-[var(--color-text-secondary)]">
          {t('mcpEnabled', lang)}
          <input
            type="checkbox"
            role="switch"
            checked={server.enabled}
            disabled={locked || busy}
            onChange={(e) => void update(server.name, { enabled: e.target.checked })}
            className="accent-[var(--color-accent)] w-4 h-4"
          />
        </label>
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void runTest(server.name)} disabled={locked || busy || !server.enabled || test === 'running'} className={secondaryButton}>
            {test === 'running' ? t('mcpTesting', lang) : t('mcpTest', lang)}
          </button>
          {test === 'running' && (
            <button type="button" onClick={() => cancelTest(server.name)} className={secondaryButton}>
              {t('mcpCancelTest', lang)}
            </button>
          )}
          {test === 'cancelled' && server.catalog_id !== 'TotalSegmentator' && (
            <span role="status" className="text-xs text-[var(--color-text-secondary)]">{t('mcpTestCancelled', lang)}</span>
          )}
        </div>
        {test === 'running' && <p className="text-[11px] text-[var(--color-text-muted)]">{t(server.catalog_id === 'TotalSegmentator' ? 'mcpSegTestingHint' : 'mcpTestingHint', lang)}</p>}
        {test && <McpTestLog name={server.name} lang={lang} running={test === 'running'} />}
        {test && typeof test === 'object' && (
          test.ok ? (
            <div className="rounded-lg border border-[var(--color-border)]">
              <p className="px-3 py-2 text-xs text-[var(--color-success)] border-b border-[var(--color-border)]">
                {t('mcpTestOk', lang, { count: test.tools.length })}
              </p>
              <ul className="max-h-56 overflow-y-auto divide-y divide-[var(--color-border)]">
                {test.tools.map((tool) => (
                  <li key={tool.name} className="px-3 py-1.5">
                    <div className="font-mono text-xs text-[var(--color-text-primary)]">{tool.name}</div>
                    {tool.description && <div className="text-[11px] text-[var(--color-text-muted)] line-clamp-2">{tool.description}</div>}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <pre className="whitespace-pre-wrap break-words rounded-lg bg-red-500/10 px-3 py-2 text-xs text-[var(--color-error-text)]">{test.error}</pre>
          )
        )}
      </div>
      {server.status.error && !(server.catalog_id === 'TotalSegmentator' && test) && (
        <pre className="whitespace-pre-wrap break-words rounded-lg bg-red-500/10 px-3 py-2 text-xs text-[var(--color-error-text)]">{server.status.error}</pre>
      )}
      {server.transport !== 'stdio' ? (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-300">
          {t('mcpRemoteNotice', lang, { host: remoteHost(server.url) })}
        </p>
      ) : (
        <p className="rounded-lg bg-[var(--color-bg-tertiary)] px-3 py-2 text-xs leading-5 text-[var(--color-text-secondary)]">
          🔒 {t(server.bundle ? 'mcpOfflineNotice' : 'mcpLocalNotice', lang)}
        </p>
      )}

      <dl className="space-y-2 text-xs">
        <div>
          <dt className="text-[var(--color-text-muted)]">{server.transport === 'stdio' ? t('mcpCommand', lang) : t('mcpUrl', lang)}</dt>
          <dd className="mt-0.5 font-mono break-all text-[var(--color-text-primary)]">{launch}</dd>
        </div>
        {(server.env_keys.length > 0 || server.header_keys.length > 0) && (
          <div>
            <dt className="text-[var(--color-text-muted)]">{t('mcpSecrets', lang)}</dt>
            <dd className="mt-0.5 flex flex-wrap gap-1">
              {[...server.env_keys, ...server.header_keys].map((key) => (
                <span key={key} className="rounded bg-[var(--color-bg-tertiary)] px-1.5 py-0.5 font-mono text-[var(--color-text-secondary)]">{key}</span>
              ))}
            </dd>
          </div>
        )}
      </dl>

      <div className="space-y-2">
        <button type="button" disabled={locked || busy} onClick={() => setEditing(true)} className={secondaryButton}>
          {t('mcpEditServerTitle', lang)}
        </button>
        {editing && !locked && <ServerEditorDialog mode="edit" busy={busy} error={editError} bundled={server.bundle}
          initial={draftFromEntry(server.name, { ...server, type: server.transport, description: server.custom_description })}
          onCancel={() => setEditing(false)}
          onSave={async (draft) => {
            const { type, ...patch } = draftPayload(draft, server)
            if (await update(server.name, { ...patch, transport: type as McpServer['transport'] })) setEditing(false)
          }} />}
        {runnerOpen && server.enabled && !locked && <McpToolRunner server={server.name} onClose={() => setRunnerOpen(false)} />}
        <button type="button" disabled={locked || !server.enabled} onClick={() => setRunnerOpen(true)} className={secondaryButton}>
          {lang === 'zh' ? '调用 MCP 工具' : 'Run MCP tool'}
        </button>
      </div>

      <div className="flex justify-end gap-2 pt-2 border-t border-[var(--color-border)]">
        {confirmRemove ? (
          <>
            {server.bundle && <p className="mr-auto self-center text-[11px] text-[var(--color-text-muted)]">{t('mcpBundleUninstallHint', lang)}</p>}
            <button type="button" onClick={() => setConfirmRemove(false)} className={secondaryButton}>{t('cancel', lang)}</button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (await uninstall(server.name)) onRemoved()
              }}
              className={dangerButton}
            >
              {t('mcpConfirmUninstall', lang)}
            </button>
          </>
        ) : (
          <button type="button" disabled={locked} onClick={() => setConfirmRemove(true)} className={dangerButton}>
            {t('mcpUninstall', lang)}
          </button>
        )}
      </div>
    </>
  )
}

function CustomServerForm({ lang, locked, onInstalled }: { lang: Lang; locked: boolean; onInstalled: (name: string) => void }) {
  const installCustom = useMcpStore((s) => s.installCustom)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'stdio' | 'http'>('stdio')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [url, setUrl] = useState('')
  const [env, setEnv] = useState('')
  const [headers, setHeaders] = useState('')
  const busy = useMcpStore((s) => s.busy === name.trim())
  const ready = name.trim() && (kind === 'stdio' ? command.trim() : url.trim())

  const submit = async () => {
    const config = kind === 'stdio'
      ? {
          command: command.trim(),
          args: args.split('\n').map((a) => a.trim()).filter(Boolean),
          env: parsePairs(env, '='),
        }
      : { url: url.trim(), headers: parsePairs(headers, ':') }
    if (await installCustom(name.trim(), config)) onInstalled(name.trim())
  }

  return (
    <>
      <p className="text-xs text-[var(--color-text-muted)]">{t('mcpCustomHint', lang)}</p>
      <Field label={t('mcpName', lang)}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="paper-tools" className={inputClass} />
      </Field>
      <div role="radiogroup" className="flex gap-4 text-xs text-[var(--color-text-secondary)]">
        {(['stdio', 'http'] as const).map((value) => (
          <label key={value} className="flex items-center gap-1.5">
            <input type="radio" checked={kind === value} onChange={() => setKind(value)} className="accent-[var(--color-accent)]" />
            {value === 'stdio' ? t('mcpTransportLocal', lang) : t('mcpTransportRemote', lang)}
          </label>
        ))}
      </div>
      {kind === 'stdio' ? (
        <>
          <Field label={t('mcpCommand', lang)}>
            <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="uvx" className={inputClass} />
          </Field>
          <Field label={t('mcpArgs', lang)}>
            <textarea value={args} onChange={(e) => setArgs(e.target.value)} rows={3} placeholder="my-mcp-server" className={textareaClass} />
          </Field>
          <Field label={t('mcpEnv', lang)}>
            <textarea value={env} onChange={(e) => setEnv(e.target.value)} rows={2} placeholder="API_KEY=..." className={textareaClass} />
          </Field>
        </>
      ) : (
        <>
          <Field label={t('mcpUrl', lang)}>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" className={inputClass} />
          </Field>
          <Field label={t('mcpHeaders', lang)}>
            <textarea value={headers} onChange={(e) => setHeaders(e.target.value)} rows={2} placeholder="Authorization: Bearer ..." className={textareaClass} />
          </Field>
        </>
      )}
      <div className="flex justify-end">
        <button type="button" disabled={locked || busy || !ready} onClick={() => void submit()} className={primaryButton}>
          {busy ? t('mcpInstalling', lang) : t('mcpInstall', lang)}
        </button>
      </div>
    </>
  )
}
