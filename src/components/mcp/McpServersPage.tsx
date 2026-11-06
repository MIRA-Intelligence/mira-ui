import { useCallback, useEffect, useRef, useState } from 'react'

import { ServerEditorDialog, draftFromEntry, draftPayload, emptyServerDraft, type ServerDraft } from './ServerEditorDialog'
import { McpToolRunner } from './McpToolRunner'
import { PathDialog } from '@/components/common/PathPicker'
import { t, type I18nKey } from '@/i18n'
import { cn } from '@/lib/utils'
import {
  createMcpServer,
  deleteMcpServer,
  fetchMcpServers,
  registerMcpServer,
  testMcpServer,
  unregisterMcpServer,
  updateMcpServer,
} from '@/services/mcp'
import { cancelSetup, fetchSetupState, isSetupRunning, startSetup, uninstallSetup } from '@/services/segmentationSetup'
import { useSettingsStore, type Language } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'
import type {
  McpServerEntry,
  SegmentationInstallPlan,
  SegmentationSetupResult,
  SegmentationSetupState,
  SegmentationSetupStatus,
  SegmentationUsage,
} from '@/types'

/** Env keys whose values are filesystem paths get a Browse button. */
const PATH_ENV_KEY = /DIR|PATH|HOME|CACHE/i

const POLL_INTERVAL_MS = 2000
/** The server list stays log-free, so the log tail comes from the setup endpoint. */
const LOG_TAIL = 200

/** A page-level message. "info" is the honest answer for a no-op, not a success. */
type PageNote = { text: string; kind: 'success' | 'info' }

/** Stage label per status token — the engine sends tokens, the UI writes the words. */
const PHASE_LABEL: Record<SegmentationSetupStatus, I18nKey> = {
  idle: 'segmentationInstallIdle',
  pending: 'segmentationInstallPending',
  'creating-venv': 'segmentationInstallCreatingVenv',
  downloading: 'segmentationInstallDownloading',
  installing: 'segmentationInstallInstalling',
  verifying: 'segmentationInstallVerifying',
  done: 'segmentationInstallDone',
  failed: 'segmentationInstallFailed',
  cancelled: 'segmentationInstallCancelled',
}

function gb(bytes?: number | null): string {
  return bytes ? `${(bytes / 2 ** 30).toFixed(1)} GB` : '—'
}

/** Counters the engine may or may not know about. */
function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** mm:ss (h:mm:ss past the hour) — a real install runs for tens of minutes. */
function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  const tail = `${minutes}:${String(rest).padStart(2, '0')}`
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}` : tail
}

function bytesText(bytes: number): string {
  return bytes <= 0 ? '0.0 GB' : gb(bytes)
}

/**
 * The numeric detail line under the bar. Every part is dropped when the engine
 * reports null for it — the line must never read "null" or "NaN".
 */
function progressDetail(state: SegmentationSetupState, lang: Language): string {
  const progress = state.progress ?? {}
  const parts: string[] = []

  const done = numberOrNull(progress.packages_done)
  const total = numberOrNull(progress.packages_total)
  if (done != null && total != null) parts.push(t('segmentationInstallPkgs', lang, { done, total }))
  else if (done != null) parts.push(t('segmentationInstallPkgsDone', lang, { done }))

  const moved = numberOrNull(progress.bytes_done)
  const size = numberOrNull(progress.bytes_total)
  if (moved != null && size != null) parts.push(t('segmentationInstallBytes', lang, { done: bytesText(moved), total: bytesText(size) }))
  else if (size != null) parts.push(bytesText(size))

  const started = numberOrNull(state.started_at)
  const elapsed = numberOrNull(progress.elapsed_seconds) ?? (started != null ? Math.max(0, Date.now() / 1000 - started) : null)
  if (elapsed != null) parts.push(t('segmentationInstallElapsed', lang, { time: duration(elapsed) }))

  const eta = numberOrNull(progress.eta_seconds)
  if (eta != null) parts.push(t('segmentationInstallEta', lang, { time: duration(eta) }))

  return parts.join(' · ')
}

/** One run per start timestamp, so a new install restarts the bar at zero. */
function setupRunKey(state: SegmentationSetupState | null): string {
  if (!state) return 'none'
  const started = numberOrNull(state.started_at)
  if (started != null) return `run-${started}`
  return isSetupRunning(state) ? 'run-open' : `state-${state.status}`
}

/**
 * The freshly polled setup state wins over the list's copy; the list is the
 * fallback while the setup endpoint has not answered yet.
 */
function pickSetupState(
  local: SegmentationSetupState | null,
  fromList: SegmentationSetupState | null,
): SegmentationSetupState | null {
  if (local && isSetupRunning(local)) return local
  if (fromList && isSetupRunning(fromList)) return fromList
  return local ?? fromList
}

/**
 * The sizes for the uninstall dialog. The setup endpoint repeats ``usage``, so a
 * state polled straight from it is enough when the list has not answered yet.
 */
function pickUsage(fromList: SegmentationUsage | null | undefined, fromSetup: SegmentationUsage | null | undefined): SegmentationUsage | null {
  return fromList ?? fromSetup ?? null
}

/** Bytes the default uninstall frees: the tool environment, its commands and the cache. */
function freeBytes(usage: SegmentationUsage | null): number {
  const env = numberOrNull(usage?.env_bytes)
  if (env != null) return env
  const total = numberOrNull(usage?.total_bytes) ?? 0
  const optional = numberOrNull(usage?.optional_bytes) ?? 0
  return Math.max(0, total - optional)
}

/** Bytes the optional tick boxes free: the cached weights (and, with them, the license). */
function optionalBytes(usage: SegmentationUsage | null): number {
  return numberOrNull(usage?.parts?.weights?.bytes) ?? numberOrNull(usage?.optional_bytes) ?? 0
}

function StatusChip({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'px-2 py-0.5 rounded text-[10px] font-medium whitespace-nowrap',
        ok ? 'bg-[var(--color-success)]/15 text-[var(--color-success)]' : 'bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)]',
      )}
    >
      {children}
    </span>
  )
}

/**
 * The install bar. Determinate whenever the engine reports a percent, and a
 * pulsing placeholder on engines that predate ``progress``. The percent is
 * already clamped monotonically by the caller.
 */
function InstallProgress({ state, percent, lang }: { state: SegmentationSetupState; percent: number | null; lang: Language }) {
  const finished = state.status === 'done'
  const determinate = finished || percent != null
  const width = finished ? 100 : Math.max(0, Math.min(100, percent ?? 0))
  const detail = isSetupRunning(state) ? progressDetail(state, lang) : ''
  const version = finished ? state.version : null
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-[var(--color-text-secondary)]">
          {t(PHASE_LABEL[state.status], lang)}
          {version ? ` · ${t('mcpBackendReady', lang, { version })}` : ''}
        </p>
        {determinate && <p className="text-[11px] font-mono text-[var(--color-text-secondary)]">{Math.round(width)}%</p>}
      </div>
      <div className="h-1.5 rounded bg-[var(--color-bg-tertiary)] overflow-hidden">
        {determinate ? (
          <div
            data-testid="mcp-install-bar"
            className={cn('h-full', finished ? 'bg-[var(--color-success)]' : 'bg-[var(--color-accent)]')}
            style={{ width: `${width}%` }}
          />
        ) : (
          <div className="h-full w-1/3 bg-[var(--color-accent)] animate-pulse" />
        )}
      </div>
      {detail && <p className="text-[10px] text-[var(--color-text-muted)]">{detail}</p>}
      <p className="text-[10px] text-[var(--color-text-muted)]">{t('segmentationInstallNote', lang)}</p>
    </div>
  )
}

/**
 * The log tail, collapsed by default so the page stays a form rather than a
 * terminal dump — but opened on failure, where the reason is half the answer.
 */
function InstallLog({ state, lang, open }: { state: SegmentationSetupState; lang: Language; open: boolean }) {
  const log = state.log ?? ''
  const commands = state.commands ?? []
  const toolDir = state.venv ?? state.tool_dir ?? ''
  return (
    <details className="rounded border border-[var(--color-border)] p-2" open={open}>
      <summary className="text-[11px] cursor-pointer text-[var(--color-text-secondary)]">{t('segmentationInstallLog', lang)}</summary>
      <div className="pt-2 space-y-2">
        {toolDir && (
          <p className="text-[10px] text-[var(--color-text-muted)]">
            {t('segmentationInstallVenv', lang)}: <span className="font-mono break-all">{toolDir}</span>
          </p>
        )}
        {commands.length > 0 && (
          <div>
            <p className="text-[10px] text-[var(--color-text-muted)]">{t('segmentationInstallCommands', lang)}</p>
            <ul className="pt-0.5 space-y-0.5">
              {commands.map((command) => (
                <li key={command} className="text-[10px] font-mono break-all text-[var(--color-text-secondary)]">
                  {command}
                </li>
              ))}
            </ul>
          </div>
        )}
        <pre className="max-h-48 overflow-auto rounded border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] p-2 text-[10px] font-mono whitespace-pre-wrap break-all text-[var(--color-text-secondary)]">
          {log.trim() ? log : t('segmentationInstallNoLog', lang)}
        </pre>
      </div>
    </details>
  )
}

/**
 * What an install would do before it starts: the provider, the directory
 * everything lands in and the redirect variables that keep the download out of
 * the user's home root. The variables and the commands stay collapsed — they are
 * there to be verified, not read.
 */
function InstallPlanSummary({ plan, lang }: { plan: SegmentationInstallPlan; lang: Language }) {
  const env = Object.entries(plan.env ?? {})
  const commands = plan.commands ?? []
  return (
    <div className="rounded border border-[var(--color-border)] p-2 space-y-1">
      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-[var(--color-text-secondary)]">
        <p>{t('mcpInstallPlanProvider', lang, { provider: plan.provider ?? '—' })}</p>
        {plan.target && (
          <p className="min-w-0 truncate" title={plan.target}>
            {t('mcpInstallPlanTarget', lang, { path: plan.target })}
          </p>
        )}
      </div>
      {plan.note && <p className="text-[11px] text-[var(--color-text-muted)]">{plan.note}</p>}
      <details>
        <summary className="text-[11px] cursor-pointer text-[var(--color-text-secondary)]">{t('mcpInstallPlan', lang)}</summary>
        <div className="pt-2 space-y-2">
          {env.length > 0 && (
            <div>
              <p className="text-[10px] text-[var(--color-text-muted)]">{t('mcpInstallPlanEnv', lang)}</p>
              <ul className="pt-0.5 space-y-0.5">
                {env.map(([key, value]) => (
                  <li key={key} className="text-[10px] font-mono break-all text-[var(--color-text-secondary)]">
                    {key}={value}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {commands.length > 0 && (
            <div>
              <p className="text-[10px] text-[var(--color-text-muted)]">{t('segmentationInstallCommands', lang)}</p>
              <ul className="pt-0.5 space-y-0.5">
                {commands.map((command) => (
                  <li key={command} className="text-[10px] font-mono break-all text-[var(--color-text-secondary)]">
                    {command}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </details>
    </div>
  )
}

/**
 * The uninstall confirmation. A proper dialog rather than a terminal dump: it
 * deletes directories. Weights and the license stay unless the user asks for
 * them, so the default removes exactly what MIRA installed itself.
 */
function UninstallDialog({
  server,
  usage,
  busy,
  error,
  onConfirm,
  onCancel,
  lang,
}: {
  server: McpServerEntry
  usage: SegmentationUsage | null
  busy: boolean
  error: string | null
  onConfirm: (removeWeights: boolean, removeLicense: boolean) => void
  onCancel: () => void
  lang: Language
}) {
  const [removeWeights, setRemoveWeights] = useState(false)
  const [removeLicense, setRemoveLicense] = useState(false)
  const weightsBytes = optionalBytes(usage)
  const toolDir = usage?.tool_dir ?? server.source ?? '—'
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('mcpUninstallTitle', lang)}
        className="w-[420px] max-w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-5 space-y-3 shadow-xl"
      >
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{t('mcpUninstallTitle', lang)}</h3>
        <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed">
          {t('mcpUninstallSummary', lang, { size: bytesText(freeBytes(usage)), path: toolDir })}
        </p>

        {error && (
          <div className="rounded border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3 py-2 text-[11px] text-[var(--color-error)]">
            {error}
          </div>
        )}

        {weightsBytes > 0 && (
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={removeWeights}
              onChange={(event) => setRemoveWeights(event.target.checked)}
              className="mt-0.5 accent-[var(--color-error)]"
            />
            <span className="text-xs text-[var(--color-text-secondary)] leading-relaxed">
              {t('mcpUninstallWeights', lang, { size: bytesText(weightsBytes) })}
            </span>
          </label>
        )}
        {server.license?.set && (
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={removeLicense}
              onChange={(event) => setRemoveLicense(event.target.checked)}
              className="mt-0.5 accent-[var(--color-error)]"
            />
            <span className="text-xs text-[var(--color-text-secondary)] leading-relaxed">{t('mcpUninstallLicense', lang)}</span>
          </label>
        )}

        <p className="text-[10px] text-[var(--color-text-muted)] leading-relaxed">{t('mcpUninstallOnlyOwn', lang)}</p>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-3 py-1.5 text-xs rounded-md border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
          >
            {t('cancel', lang)}
          </button>
          <button
            type="button"
            onClick={() => onConfirm(removeWeights, removeLicense)}
            disabled={busy}
            className="px-3 py-1.5 text-xs rounded-md bg-[var(--color-error)] text-white font-medium hover:bg-[var(--color-error)]/80 disabled:opacity-60"
          >
            {busy ? t('mcpUninstallBusy', lang) : t('mcpUninstall', lang)}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * MCP servers bundled with the engine. There is exactly one: the segmentation
 * server, which owns the whole TotalSegmentator lifecycle — install the tool
 * environment, report what this machine can do, and remove it again. Everything
 * is editable here — the environment values and the tool timeout are written
 * straight into the engine config.
 */
export function McpServersPage() {
  const lang = useSettingsStore((s) => s.language)
  const open = useUiStore((s) => s.mcpServersOpen)
  const close = useUiStore((s) => s.closeMcpServers)
  const openSegmentationWizard = useUiStore((s) => s.openSegmentationWizard)
  const [servers, setServers] = useState<McpServerEntry[]>([])
  const [setupState, setSetupState] = useState<SegmentationSetupState | null>(null)
  const [setupPercent, setSetupPercent] = useState<number | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<PageNote | null>(null)
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; tools?: string[]; elapsed_ms?: number; error?: string }>>({})
  const [editing, setEditing] = useState<Record<string, { env: [string, string][]; timeout: string }>>({})
  /** The install reuses a pre-MIRA install's weights and license by default. */
  const [reuseExisting, setReuseExisting] = useState(true)
  /** The add/edit dialog; ``mode`` says which. */
  const [editor, setEditor] = useState<{ mode: 'add' | 'edit'; name?: string; draft: ServerDraft } | null>(null)
  const [editorBusy, setEditorBusy] = useState(false)
  const [editorError, setEditorError] = useState<string | null>(null)
  /** The server whose JSON config was just copied. */
  const [copied, setCopied] = useState<string | null>(null)
  /** The server whose uninstall dialog is open, if any. */
  const [uninstallTarget, setUninstallTarget] = useState<string | null>(null)
  const [uninstallError, setUninstallError] = useState<string | null>(null)
  /** The env row whose path picker is open, if any. */
  const [pathPicker, setPathPicker] = useState<{ server: string; index: number; initialPath: string } | null>(null)
  /** The server whose generic tool runner is open, if any. */
  const [toolServer, setToolServer] = useState<string | null>(null)

  /** Highest percent seen in the current run: the bar never walks backwards. */
  const peakRef = useRef<{ run: string; percent: number | null }>({ run: '', percent: null })
  /** True while we have seen a live run — buys one settle fetch after it ends. */
  const polledRef = useRef(false)

  /** Write a picked path into one env row without touching the rest of the draft. */
  const applyPathValue = useCallback((serverName: string, index: number, value: string) => {
    setEditing((current) => {
      const entry = current[serverName]
      const row = entry?.env[index]
      if (!entry || !row) return current
      const rows = [...entry.env]
      rows[index] = [row[0], value]
      return { ...current, [serverName]: { ...entry, env: rows } }
    })
  }, [])
  /** The environment rescan runs once per finished install. */
  const rescanRef = useRef(false)

  const applySetupState = useCallback((next: SegmentationSetupState | null) => {
    const run = setupRunKey(next)
    const previous = peakRef.current.run === run ? peakRef.current.percent : null
    const reported = numberOrNull(next?.progress?.percent)
    const peak = reported == null ? previous : Math.max(previous ?? 0, Math.min(100, Math.max(0, reported)))
    peakRef.current = { run, percent: peak }
    setSetupPercent(peak)
    setSetupState(next)
  }, [])

  const reload = useCallback(async (refresh = false) => {
    try {
      const list = await fetchMcpServers(refresh)
      setServers(list)
      setEditing((current) => {
        const next = { ...current }
        for (const server of list) {
          if (!next[server.name]) {
            const env = (server.entry?.env ?? {}) as Record<string, string>
            next[server.name] = {
              env: Object.entries(env).length ? Object.entries(env) : [['', '']],
              timeout: String(server.entry?.toolTimeout ?? 3600),
            }
          }
        }
        return next
      })
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  /** Read the installer state (and its log tail) straight from the engine. */
  const refreshSetup = useCallback(async () => {
    try {
      applySetupState(await fetchSetupState(LOG_TAIL))
    } catch {
      // no setup endpoint (older engine) or a transient error: the list's
      // install_state is still there to drive what we render
    }
  }, [applySetupState])

  /**
   * After an install or an uninstall both views are stale. The engine caches its
   * capability scan for 600 s, so the list is refetched with ``refresh`` — that
   * is what flips the chips now instead of ten minutes from now.
   */
  const refreshAll = useCallback(async () => {
    await Promise.all([reload(true), refreshSetup()])
  }, [reload, refreshSetup])

  useEffect(() => {
    if (!open) return
    void reload()
    void refreshSetup()
  }, [open, reload, refreshSetup])

  const serverRunning = servers.some((server) => isSetupRunning(server.install_state ?? null))
  const localRunning = isSetupRunning(setupState)
  const running = serverRunning || localRunning

  useEffect(() => {
    if (!open) return
    if (running) {
      polledRef.current = true
      // one interval for the page: the list feeds the chips, the setup state the progress
      const timer = setInterval(() => {
        void reload()
        void refreshSetup()
      }, POLL_INTERVAL_MS)
      return () => clearInterval(timer)
    }
    // the run just ended: fetch once more so done/failed is definitely rendered
    if (polledRef.current) {
      polledRef.current = false
      void refreshSetup()
    }
  }, [open, running, reload, refreshSetup])

  useEffect(() => {
    if (!setupState) return
    if (isSetupRunning(setupState)) {
      rescanRef.current = false
      return
    }
    // the engine caches its environment scan for 600 s — force one rescan so the
    // "backend ready" chip flips as soon as the install lands
    if (setupState.status === 'done' && !rescanRef.current) {
      rescanRef.current = true
      void reload(true)
    }
  }, [setupState, reload])

  if (!open) return null

  const run = async (
    name: string,
    action: () => Promise<unknown>,
    note: PageNote | ((value: unknown) => PageNote | null) | null,
    refresh = false,
  ) => {
    setBusy(name)
    setNote(null)
    try {
      const value = await action()
      // a config change or an install start invalidates the capability scan too
      if (refresh) await refreshAll()
      else await reload()
      setNote(typeof note === 'function' ? note(value) : note)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const startNote = (value: unknown): PageNote => {
    const result = value as SegmentationSetupResult
    if (result?.started) return { text: t('mcpInstallStarted', lang), kind: 'success' }
    const reason = typeof result?.reason === 'string' ? result.reason.trim() : ''
    return {
      text: reason ? t('mcpInstallNotStarted', lang, { reason }) : t('mcpInstallNotStartedShort', lang),
      kind: 'info',
    }
  }

  const cancelNote = (value: unknown): PageNote => {
    const cancelled = Boolean((value as { cancelled?: boolean })?.cancelled)
    return { text: cancelled ? t('mcpInstallCancelled', lang) : t('mcpInstallCancelNoop', lang), kind: 'info' }
  }

  /**
   * The uninstall runs synchronously (a few seconds), so the dialog shows the
   * busy state and stays open on a refusal (409) with the engine's reason in it.
   */
  const confirmUninstall = async (removeWeights: boolean, removeLicense: boolean) => {
    setBusy('uninstall')
    setUninstallError(null)
    setNote(null)
    try {
      const result = await uninstallSetup({ remove_weights: removeWeights, remove_license: removeLicense })
      if (!result.ok) {
        // a 200 that still refused: keep the dialog open and say why
        setUninstallError(result.reason?.trim() || t('mcpUninstallRefused', lang))
        return
      }
      const removed = result.removed ?? []
      const warnings = result.warnings ?? []
      setUninstallTarget(null)
      setNote({
        text: removed.length ? t('mcpUninstallDone', lang, { items: removed.join(', ') }) : t('mcpUninstallNothing', lang),
        kind: removed.length ? 'success' : 'info',
      })
      await refreshAll()
      // a successful reload clears the error slot, so warnings go in after it
      if (warnings.length) setError(warnings.join(' · '))
    } catch (err) {
      setUninstallError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  /** Save the add/edit dialog: create a user server or update an existing one. */
  const saveServer = async (draft: ServerDraft) => {
    if (!editor) return
    setEditorBusy(true)
    setEditorError(null)
    try {
      const payload = draftPayload(draft)
      if (editor.mode === 'edit' && editor.name) {
        await updateMcpServer(editor.name, payload)
      } else {
        await createMcpServer({ name: draft.name.trim(), ...payload })
      }
      setEditor(null)
      setNote({ text: t('mcpSaved', lang), kind: 'success' })
      await reload(true)
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err))
    } finally {
      setEditorBusy(false)
    }
  }

  const removeServer = async (name: string) => {
    if (!window.confirm(t('mcpDeleteServerConfirm', lang, { name }))) return
    try {
      await deleteMcpServer(name)
      setNote({ text: t('mcpDeletedServer', lang, { name }), kind: 'success' })
      await reload(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  /** Copy the standard ``mcpServers`` block, for Claude Desktop / Cursor / VS Code. */
  const copyConfig = async (name: string, entry: Record<string, unknown> | null) => {
    const snippet = { mcpServers: { [name]: entry ?? {} } }
    try {
      await navigator.clipboard.writeText(JSON.stringify(snippet, null, 2))
      setCopied(name)
      window.setTimeout(() => setCopied(null), 2000)
    } catch {
      setError(t('mcpCopyFailed', lang))
    }
  }

  /** One dialog for the page, so a second server could never open two at once. */
  const uninstallServer = servers.find((entry) => entry.name === uninstallTarget) ?? null

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-[var(--color-bg-primary)]">
      <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-border)] shrink-0">
        <div>
          <h2 className="text-base font-semibold text-[var(--color-text-primary)]">{t('mcpServersTitle', lang)}</h2>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5">{t('mcpServersSubtitle', lang)}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEditorError(null)
              setEditor({ mode: 'add', draft: emptyServerDraft() })
            }}
            className="px-3 py-2 text-sm rounded-lg bg-[var(--color-accent)] text-white font-medium hover:bg-[var(--color-accent)]/80"
          >
            {t('mcpAddServer', lang)}
          </button>
          <button
            type="button"
            onClick={close}
            className="px-3 py-2 text-sm rounded-lg border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
          >
            {t('segmentationInstallClose', lang)}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-6 space-y-4">
        {error && (
          <div className="rounded-lg border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-4 py-3 text-sm text-[var(--color-error)]">
            {error}
          </div>
        )}
        {note && (
          <div
            className={cn(
              'rounded-lg border px-4 py-3 text-sm',
              note.kind === 'success'
                ? 'border-[var(--color-success)]/40 bg-[var(--color-success)]/15 text-[var(--color-success)]'
                : 'border-[var(--color-border)] bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)]',
            )}
          >
            {note.text}
          </div>
        )}

        {servers.map((server) => {
          if (server.bundled === false) {
            const tested = testResult[server.name]
            const entry = (server.entry ?? {}) as Record<string, unknown>
            const transport = String(entry.type ?? (entry.command ? 'stdio' : 'streamableHttp'))
            const command = Array.isArray(entry.args) && entry.command
              ? [String(entry.command), ...entry.args.map(String)].join(' ')
              : String(entry.command ?? entry.url ?? '')
            return (
              <div
                key={server.name}
                data-testid="mcp-user-server-card"
                className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4 space-y-3"
              >
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{server.name}</h3>
                      <span className="text-[10px] font-mono text-[var(--color-text-muted)]">{transport}</span>
                      <StatusChip ok>{t('mcpRegistered', lang)}</StatusChip>
                      {tested?.ok && (
                        <span className="text-[10px] text-[var(--color-success)]">
                          {tested.tools?.length ?? 0} {lang === 'zh' ? '个工具' : 'tools'}
                        </span>
                      )}
                    </div>
                    <p className="truncate font-mono text-[11px] text-[var(--color-text-secondary)]" title={command}>{command}</p>
                    {tested && !tested.ok && (
                      <p className="text-[11px] text-[var(--color-error)]">{tested.error ?? t('mcpBackendMissing', lang)}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setToolServer(server.name)}
                      disabled={busy === server.name}
                      className="px-2 py-1 text-[11px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
                    >
                      {lang === 'zh' ? '工具' : 'Tools'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditorError(null)
                        setEditor({ mode: 'edit', name: server.name, draft: draftFromEntry(server.name, entry) })
                      }}
                      className="px-2 py-1 text-[11px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
                    >
                      {t('mcpEditServer', lang)}
                    </button>
                    <details className="relative">
                      <summary className="cursor-pointer list-none rounded border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
                        ⋯
                      </summary>
                      <div className="mt-1 flex flex-col items-stretch gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-1 shadow-lg">
                        <button
                          type="button"
                          onClick={() =>
                            void run(
                              server.name,
                              async () => {
                                const result = await testMcpServer(server.name)
                                setTestResult((current) => ({ ...current, [server.name]: result }))
                                return result
                              },
                              null,
                            )
                          }
                          disabled={busy === server.name}
                          className="whitespace-nowrap px-2 py-1 text-left text-[11px] rounded hover:bg-[var(--color-bg-hover)]"
                        >
                          {t('mcpTestConnection', lang)}
                        </button>
                        <button
                          type="button"
                          onClick={() => void copyConfig(server.name, entry)}
                          className="whitespace-nowrap px-2 py-1 text-left text-[11px] rounded hover:bg-[var(--color-bg-hover)]"
                        >
                          {copied === server.name ? t('mcpCopied', lang) : t('mcpCopyConfig', lang)}
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeServer(server.name)}
                          className="whitespace-nowrap px-2 py-1 text-left text-[11px] rounded text-[var(--color-error)] hover:bg-[var(--color-error)]/10"
                        >
                          {t('mcpDeleteServer', lang)}
                        </button>
                      </div>
                    </details>
                  </div>
                </div>
              </div>
            )
          }
          const install = server.install_state ?? null
          const setup = pickSetupState(setupState, install)
          const running = isSetupRunning(setup)
          const installed = Boolean(install?.installed ?? setupState?.installed)
          const plan = server.install_plan ?? null
          const adoptable = server.adoptable ?? null
          const managed = server.managed === true
          /** The engine found neither uv nor pip: it cannot install, and the note says so. */
          const cannotInstall = plan != null && plan.provider === null
          const draft = editing[server.name] ?? { env: [['', '']] as [string, string][], timeout: '' }
          const result = testResult[server.name]
          return (
            <div
              key={server.name}
              data-testid="mcp-server-card"
              className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4 space-y-3"
            >
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{server.title}</h3>
                    <span className="text-[10px] font-mono text-[var(--color-text-muted)]">{server.name}</span>
                    <span className="text-[10px] font-mono text-[var(--color-text-muted)]">
                      {String((server.entry as Record<string, unknown> | undefined)?.type ?? ((server.entry as Record<string, unknown> | undefined)?.command ? 'stdio' : 'streamableHttp'))}
                    </span>
                    <StatusChip ok={server.registered}>{server.registered ? t('mcpRegistered', lang) : t('mcpNotRegistered', lang)}</StatusChip>
                    <StatusChip ok={Boolean(server.available)}>
                      {server.available
                        ? server.version
                          ? t('mcpBackendReady', lang, { version: server.version })
                          : t('mcpBackendReadyShort', lang)
                        : t('mcpBackendMissing', lang)}
                    </StatusChip>
                    {result?.ok && (
                      <span className="text-[10px] text-[var(--color-success)]">
                        {result.tools?.length ?? 0} {lang === 'zh' ? '个工具' : 'tools'}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--color-text-muted)] leading-relaxed">{server.description}</p>
                  {server.summary && (
                    <p className="text-[11px] text-[var(--color-text-secondary)]">{server.summary}</p>
                  )}
                </div>
                <div className="flex max-w-[36rem] shrink-0 flex-wrap items-center justify-end gap-1.5">
                  {running ? (
                    <button
                      type="button"
                      onClick={() =>
                        void run(
                          server.name,
                          async () => {
                            const cancelled = await cancelSetup()
                            await refreshSetup()
                            return cancelled
                          },
                          cancelNote,
                        )
                      }
                      disabled={busy === server.name}
                      className="px-3 py-1.5 text-xs rounded-lg border border-[var(--color-error)]/40 text-[var(--color-error)] hover:bg-[var(--color-error)]/10 disabled:opacity-60"
                    >
                      {t('segmentationInstallCancel', lang)}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        void run(
                          server.name,
                          async () => {
                            const started = await startSetup(installed, reuseExisting && adoptable !== null)
                            return started
                          },
                          startNote,
                          true,
                        )
                      }
                      disabled={busy === server.name || cannotInstall}
                      title={cannotInstall ? (plan?.note ?? undefined) : undefined}
                      className="px-3 py-1.5 text-xs rounded-lg bg-[var(--color-accent)] text-white font-medium hover:bg-[var(--color-accent)]/80 disabled:opacity-60"
                    >
                      {installed ? t('segmentationInstallReinstall', lang) : t('mcpInstallBackend', lang)}
                    </button>
                  )}
                  {server.name === 'segmentation' && (
                    <button
                      type="button"
                      onClick={() => openSegmentationWizard()}
                      disabled={!installed || running}
                      title={!installed ? t('mcpBackendMissing', lang) : undefined}
                      className="px-3 py-1.5 text-xs rounded-lg border border-[var(--color-accent)]/50 text-[var(--color-accent)] hover:bg-[var(--color-accent)]/10 disabled:opacity-50"
                    >
                      {lang === 'zh' ? '分割向导' : 'Segmentation wizard'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setToolServer(server.name)}
                    disabled={busy === server.name}
                    className="px-3 py-1.5 text-xs rounded-lg border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
                  >
                    {lang === 'zh' ? '工具' : 'Tools'}
                  </button>
                  <details className="relative">
                    <summary className="cursor-pointer list-none rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
                      ⋯
                    </summary>
                    <div className="absolute right-0 z-10 mt-1 flex min-w-[10rem] flex-col gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-1 shadow-lg">
                      <button
                        type="button"
                        onClick={() =>
                          void run(
                            server.name,
                            async () => {
                              const tested = await testMcpServer(server.name)
                              setTestResult((current) => ({ ...current, [server.name]: tested }))
                            },
                            null,
                          )
                        }
                        disabled={busy === server.name}
                        className="whitespace-nowrap rounded px-2 py-1 text-left text-[11px] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
                      >
                        {t('mcpTestConnection', lang)}
                      </button>
                      {server.registered ? (
                        <button
                          type="button"
                          onClick={() => void run(server.name, () => unregisterMcpServer(server.name), { text: t('mcpUnregistered', lang), kind: 'success' })}
                          disabled={busy === server.name}
                          className="whitespace-nowrap rounded px-2 py-1 text-left text-[11px] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
                        >
                          {t('mcpUnregister', lang)}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void run(server.name, () => registerMcpServer(server.name), { text: t('mcpRegisteredNote', lang), kind: 'success' })}
                          disabled={busy === server.name}
                          className="whitespace-nowrap rounded px-2 py-1 text-left text-[11px] text-[var(--color-accent)] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
                        >
                          {t('mcpRegister', lang)}
                        </button>
                      )}
                      {server.managed !== undefined && (
                        <button
                          type="button"
                          onClick={() => {
                            setUninstallError(null)
                            setUninstallTarget(server.name)
                          }}
                          disabled={!managed || running || busy === server.name || busy === 'uninstall'}
                          title={running ? t('mcpUninstallRunning', lang) : managed ? undefined : t('mcpUninstallOutside', lang, { source: server.source ?? '—' })}
                          className="whitespace-nowrap rounded px-2 py-1 text-left text-[11px] hover:bg-[var(--color-bg-hover)] disabled:opacity-60"
                        >
                          {t('mcpUninstall', lang)}
                        </button>
                      )}
                    </div>
                  </details>
                </div>
              </div>

              {setup && (
                <div className="space-y-2">
                  {(running || setup.status === 'done') && (
                    <InstallProgress state={setup} percent={setupPercent} lang={lang} />
                  )}
                  {setup.status === 'failed' && (
                    <div className="rounded-lg border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-4 py-3 text-sm text-[var(--color-error)]">
                      {typeof setup.error === 'string' && setup.error.trim() ? setup.error : t('segmentationInstallFailed', lang)}
                    </div>
                  )}
                  {setup.status === 'cancelled' && (
                    <div className="rounded-lg border border-[var(--color-error)]/30 bg-[var(--color-error)]/5 px-4 py-3 text-sm text-[var(--color-error)]">
                      {t('segmentationInstallCancelled', lang)}
                    </div>
                  )}
                  <InstallLog state={setup} lang={lang} open={setup.status === 'failed' || setup.status === 'cancelled'} />
                </div>
              )}

              {result && (
                <div className="rounded border border-[var(--color-border)] p-2 space-y-1">
                  {result.ok ? (
                    <>
                      <p className="text-[11px] text-[var(--color-success)]">
                        {t('mcpTestOk', lang, { count: result.tools?.length ?? 0, ms: String(result.elapsed_ms ?? 0) })}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {(result.tools ?? []).map((tool) => (
                          <span key={tool} className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)]">
                            {tool}
                          </span>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="text-[11px] text-[var(--color-error)]">{result.error}</p>
                  )}
                </div>
              )}

              {(server.warnings ?? []).length > 0 && (
                <ul className="text-[10px] text-[var(--color-text-muted)] space-y-0.5 list-disc pl-4">
                  {(server.warnings ?? []).map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              )}

              <details className="rounded border border-[var(--color-border)] p-2">
                <summary className="text-[11px] cursor-pointer text-[var(--color-text-secondary)]">{t('mcpDetails', lang)}</summary>
                <div className="pt-2 space-y-3">
                  <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-[11px] text-[var(--color-text-secondary)] sm:grid-cols-3">
                    <p>{t('mcpDevice', lang)}: <b>{server.device?.preferred ?? '—'}</b>{server.device?.gpu_name ? ` · ${server.device.gpu_name} ${gb(server.device.gpu_vram_bytes)}` : ''}</p>
                    <p>{t('mcpCpuRam', lang)}: {server.hardware?.cpu_count ?? '—'} cores · {gb(server.hardware?.ram_bytes ?? (server.hardware?.ram_gb ?? 0) * 2 ** 30)}</p>
                    <p>{t('mcpWeights', lang)}: {server.weights?.tasks_cached ?? 0} · {gb(server.weights?.bytes)}</p>
                    <p>{t('mcpLicense', lang)}: {server.license?.set ? t('mcpLicenseSet', lang, { masked: server.license?.masked ?? '' }) : t('mcpLicenseMissing', lang)}</p>
                    <p>{t('mcpDiskFree', lang)}: {gb(server.disk?.free_bytes)}</p>
                    <p className="truncate" title={server.python ?? ''}>{t('mcpBackendPython', lang)}: {server.python ?? '—'}</p>
                  </div>

                  {!running && (plan || adoptable) && (
                    <div className="space-y-2">
                      {plan && <InstallPlanSummary plan={plan} lang={lang} />}
                      {adoptable && (
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={reuseExisting}
                            onChange={(event) => setReuseExisting(event.target.checked)}
                            className="mt-0.5 accent-[var(--color-accent)]"
                          />
                          <span className="text-[11px] text-[var(--color-text-secondary)] leading-relaxed">
                            {t('mcpAdoptReuse', lang, {
                              path: adoptable.home,
                              size: gb(adoptable.bytes),
                              datasets: t('mcpAdoptDatasets', lang, { count: (adoptable.datasets ?? []).length }),
                            })}
                            {adoptable.has_license && (
                              <span className="block text-[10px] text-[var(--color-text-muted)]">{t('mcpAdoptLicense', lang)}</span>
                            )}
                          </span>
                        </label>
                      )}
                    </div>
                  )}

                  {server.managed === false && (
                    <p className="text-[10px] leading-relaxed text-[var(--color-text-muted)]">
                      {t('mcpUninstallOutside', lang, { source: server.source ?? '—' })}
                    </p>
                  )}

                  <details className="rounded border border-[var(--color-border)] p-2">
                    <summary className="text-[11px] cursor-pointer text-[var(--color-text-secondary)]">{t('mcpAdvanced', lang)}</summary>
                    <div className="pt-2 space-y-2">
                      <p className="text-[10px] text-[var(--color-text-muted)]">{t('mcpEnvHint', lang)}</p>
                      {draft.env.map(([key, value], index) => (
                        <div key={`${server.name}-env-${index}`} className="flex items-center gap-1.5">
                          <input
                            value={key}
                            placeholder="TOTALSEG_HOME_DIR"
                            onChange={(event) =>
                              setEditing((current) => {
                                const next = { ...current }
                                const rows = [...draft.env]
                                rows[index] = [event.target.value, value]
                                next[server.name] = { ...draft, env: rows }
                                return next
                              })
                            }
                            className="w-52 rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2 py-1 text-[11px] font-mono"
                          />
                          <input
                            value={value}
                            placeholder="/path"
                            onChange={(event) =>
                              setEditing((current) => {
                                const next = { ...current }
                                const rows = [...draft.env]
                                rows[index] = [key, event.target.value]
                                next[server.name] = { ...draft, env: rows }
                                return next
                              })
                            }
                            className="flex-1 min-w-0 rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2 py-1 text-[11px] font-mono"
                          />
                          {PATH_ENV_KEY.test(key) && (
                            <button
                              type="button"
                              onClick={() => setPathPicker({ server: server.name, index, initialPath: value })}
                              className="shrink-0 px-2 py-1 text-[11px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
                            >
                              {t('browse', lang)}…
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setEditing((current) => ({
                                ...current,
                                [server.name]: { ...draft, env: draft.env.filter((_, position) => position !== index) },
                              }))
                            }
                            className="px-2 py-1 text-[11px] rounded border border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setEditing((current) => ({ ...current, [server.name]: { ...draft, env: [...draft.env, ['', '']] } }))
                          }
                          className="px-2 py-1 text-[11px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
                        >
                          {t('mcpAddEnv', lang)}
                        </button>
                        <label className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-secondary)]">
                          {t('mcpToolTimeout', lang)}
                          <input
                            value={draft.timeout}
                            onChange={(event) =>
                              setEditing((current) => ({ ...current, [server.name]: { ...draft, timeout: event.target.value.replace(/[^0-9]/g, '') } }))
                            }
                            className="w-20 rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2 py-1 font-mono"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            void run(
                              server.name,
                              () =>
                                updateMcpServer(server.name, {
                                  env: Object.fromEntries(draft.env.filter(([key]) => key.trim())),
                                  tool_timeout: Number(draft.timeout) || undefined,
                                }),
                              { text: t('mcpSaved', lang), kind: 'success' },
                            )
                          }
                          disabled={busy === server.name}
                          className="ml-auto px-3 py-1 text-[11px] rounded-lg bg-[var(--color-accent)] text-white font-medium hover:bg-[var(--color-accent)]/80 disabled:opacity-60"
                        >
                          {t('mcpSaveConfig', lang)}
                        </button>
                      </div>
                      {typeof server.install === 'string' && server.install && (
                        <p className="text-[10px] font-mono break-all text-[var(--color-text-muted)]">{server.install}</p>
                      )}
                    </div>
                  </details>
                </div>
              </details>
            </div>
          )
        })}
      </div>

      {pathPicker && (
        <PathDialog
          open
          root="mira"
          initialPath={pathPicker.initialPath.trim() || undefined}
          onSelect={(path) => {
            applyPathValue(pathPicker.server, pathPicker.index, path)
            setPathPicker(null)
          }}
          onClose={() => setPathPicker(null)}
        />
      )}

      {uninstallServer && (
        <UninstallDialog
          server={uninstallServer}
          usage={pickUsage(uninstallServer.usage, setupState?.usage)}
          busy={busy === 'uninstall'}
          error={uninstallError}
          onConfirm={(removeWeights, removeLicense) => void confirmUninstall(removeWeights, removeLicense)}
          onCancel={() => {
            setUninstallTarget(null)
            setUninstallError(null)
          }}
          lang={lang}
        />
      )}

      {toolServer && <McpToolRunner server={toolServer} onClose={() => setToolServer(null)} />}

      {editor && (
        <ServerEditorDialog
          mode={editor.mode}
          initial={editor.draft}
          busy={editorBusy}
          error={editorError}
          onCancel={() => setEditor(null)}
          onSave={(draft) => void saveServer(draft)}
        />
      )}

    </div>
  )
}
