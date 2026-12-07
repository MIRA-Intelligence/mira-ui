import { useEffect, useState } from 'react'

import { fetchMcpManifest, fetchMcpTools } from '@/services/mcp'
import { useSettingsStore } from '@/stores/settingsStore'
import type { McpServerEntry, McpToolDefinition, McpUiManifest } from '@/types'

function StatusChip({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span
      className={
        ok
          ? 'rounded px-2 py-0.5 text-[10px] font-medium bg-[var(--color-success)]/15 text-[var(--color-success)]'
          : 'rounded px-2 py-0.5 text-[10px] font-medium bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)]'
      }
    >
      {children}
    </span>
  )
}

function connectionInfo(entry: Record<string, unknown>) {
  const transport = String(entry.type ?? (entry.command ? 'stdio' : 'streamableHttp'))
  const command =
    Array.isArray(entry.args) && entry.command
      ? [String(entry.command), ...entry.args.map(String)].join(' ')
      : String(entry.command ?? entry.url ?? '')
  const timeout = entry.toolTimeout ?? entry.tool_timeout
  const env = (entry.env ?? {}) as Record<string, unknown>
  return { transport, command, timeout, envKeys: Object.keys(env) }
}

/**
 * One generic detail surface for every MCP server. It never assumes what a
 * server does: title, description, tools and connection data all come from the
 * server's manifest or entry. The agent is the caller; this page is for
 * inspection and configuration.
 */
export function McpServerDetailDialog({
  server,
  onClose,
  onEdit,
  onDebug,
}: {
  server: McpServerEntry
  onClose: () => void
  onEdit: () => void
  onDebug: () => void
}) {
  const lang = useSettingsStore((state) => state.language)
  const L = (zh: string, en: string) => (lang === 'zh' ? zh : en)

  const [manifest, setManifest] = useState<McpUiManifest | null>(null)
  const [tools, setTools] = useState<McpToolDefinition[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void fetchMcpManifest(server.name)
      .then((data) => {
        if (!cancelled) setManifest(data.manifest ?? null)
      })
      .catch(() => {
        if (!cancelled) setManifest(null)
      })
    void fetchMcpTools(server.name)
      .then((data) => {
        if (!cancelled) setTools(data.tools ?? [])
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [server.name])

  const title = server.title_i18n?.[lang] ?? server.title ?? server.name
  const description = server.description_i18n?.[lang] ?? server.description
  const { transport, command, timeout, envKeys } = connectionInfo(server.entry ?? {})

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 px-4 py-6">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-[var(--color-text-primary)]">{title}</h2>
            <p className="mt-0.5 font-mono text-[11px] text-[var(--color-text-muted)]">
              {server.name} · {transport}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={L('关闭', 'Close')}
            className="rounded-md px-2 py-1 text-lg leading-none text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
          >
            ×
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto space-y-5 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip ok={server.registered}>
              {server.registered ? L('已注册', 'registered') : L('未注册', 'not registered')}
            </StatusChip>
            <StatusChip ok={Boolean(server.available)}>
              {server.status_pending
                ? L('正在检查后端…', 'checking backend…')
                : server.available
                  ? L('后端就绪', 'backend ready')
                  : L('后端未就绪', 'backend not ready')}
            </StatusChip>
            {server.managed && <StatusChip ok>{L('MIRA 托管', 'MIRA-managed')}</StatusChip>}
          </div>

          {description && (
            <p className="text-xs leading-relaxed text-[var(--color-text-secondary)]">{description}</p>
          )}
          {server.summary && (
            <p className="text-[11px] text-[var(--color-text-muted)]">{server.summary}</p>
          )}

          <div className="rounded-lg border border-[var(--color-accent)]/30 bg-[var(--color-accent)]/5 px-4 py-3">
            <p className="text-xs font-medium text-[var(--color-text-primary)]">
              {L('调用方式：由 Agent 在对话中调用', 'Invocation: the agent calls these tools from chat')}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
              {L(
                '这里展示服务器暴露的工具定义，不需要手动运行。需要排查连接或参数时，可以使用「调试调用」。',
                'This page shows the tool definitions the server exposes; you do not need to run them manually. Use “Debug call” only to inspect a connection or arguments.',
              )}
            </p>
          </div>

          <section className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--color-text-primary)]">
                {L('工具', 'Tools')}
              </h3>
              <span className="text-[10px] text-[var(--color-text-muted)]">
                {loading ? L('加载中…', 'loading…') : `${tools.length}`}
              </span>
            </div>
            {error && (
              <p className="rounded border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3 py-2 text-[11px] text-[var(--color-error)]">
                {error}
              </p>
            )}
            {!loading && !error && tools.length === 0 && (
              <p className="text-[11px] text-[var(--color-text-muted)]">
                {L('这个服务器没有暴露工具。', 'This server exposes no tools.')}
              </p>
            )}
            <div className="space-y-1.5">
              {tools.map((tool) => {
                const meta = manifest?.tools?.[tool.name]
                const label = meta?.label?.[lang]
                const text = meta?.description?.[lang] ?? tool.description
                return (
                  <details
                    key={tool.name}
                    className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)]"
                  >
                    <summary className="cursor-pointer list-none px-3 py-2">
                      <div className="flex flex-wrap items-baseline gap-2">
                        {label && <span className="text-xs text-[var(--color-text-primary)]">{label}</span>}
                        <span className="font-mono text-[11px] text-[var(--color-text-secondary)]">{tool.name}</span>
                      </div>
                      {text && <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--color-text-muted)]">{text}</p>}
                    </summary>
                    <pre className="overflow-x-auto border-t border-[var(--color-border)] px-3 py-2 font-mono text-[10px] text-[var(--color-text-muted)]">
                      {JSON.stringify(tool.input_schema ?? {}, null, 2)}
                    </pre>
                  </details>
                )
              })}
            </div>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[var(--color-text-primary)]">
              {L('连接', 'Connection')}
            </h3>
            <div className="grid gap-1 text-[11px] text-[var(--color-text-secondary)]">
              <p>
                <span className="text-[var(--color-text-muted)]">{L('传输', 'Transport')}: </span>
                <span className="font-mono">{transport}</span>
              </p>
              {command && (
                <p className="break-all">
                  <span className="text-[var(--color-text-muted)]">{L('命令', 'Command')}: </span>
                  <span className="font-mono">{command}</span>
                </p>
              )}
              {timeout != null && (
                <p>
                  <span className="text-[var(--color-text-muted)]">{L('超时', 'Timeout')}: </span>
                  <span className="font-mono">{String(timeout)}s</span>
                </p>
              )}
              {server.version && (
                <p>
                  <span className="text-[var(--color-text-muted)]">{L('版本', 'Version')}: </span>
                  <span className="font-mono">{server.version}</span>
                </p>
              )}
              {envKeys.length > 0 && (
                <p className="break-all">
                  <span className="text-[var(--color-text-muted)]">{L('环境变量', 'Environment')}: </span>
                  <span className="font-mono">{envKeys.join(', ')}</span>
                </p>
              )}
            </div>
          </section>

          {(server.warnings ?? []).length > 0 && (
            <section className="space-y-1">
              <h3 className="text-xs font-semibold text-[var(--color-text-primary)]">
                {L('提示', 'Notes')}
              </h3>
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[var(--color-text-muted)]">
                {(server.warnings ?? []).map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--color-border)] px-5 py-3">
          <button
            type="button"
            onClick={onDebug}
            className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
          >
            {L('调试调用', 'Debug call')}
          </button>
          <button
            type="button"
            onClick={onEdit}
            className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
          >
            {L('编辑配置', 'Edit config')}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--color-accent)]/80"
          >
            {L('关闭', 'Close')}
          </button>
        </div>
      </div>
    </div>
  )
}
