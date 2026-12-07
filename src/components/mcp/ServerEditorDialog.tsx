import { useEffect, useMemo, useState } from 'react'

import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { fetchMcpTools } from '@/services/mcp'
import { useSettingsStore } from '@/stores/settingsStore'
import type { McpToolDefinition } from '@/types'

export type ServerTransport = 'stdio' | 'sse' | 'streamableHttp'
export type ServerPermission = 'auto' | 'confirm' | 'blocked'

export interface ServerDraft {
  name: string
  description: string
  type: ServerTransport
  command: string
  /** One argument per line. */
  args: string
  env: [string, string][]
  url: string
  headers: [string, string][]
  timeout: string
  /** One tool name per line; empty means every tool. */
  enabledTools: string
  /** True when every tool is registered (the engine's ``["*"]`` sentinel). */
  allTools: boolean
  permission: ServerPermission
  /** Per-tool policy; a missing key inherits the server-level policy. */
  toolPermissions: Record<string, ServerPermission>
}

export function emptyServerDraft(): ServerDraft {
  return {
    name: '',
    description: '',
    type: 'stdio',
    command: '',
    args: '',
    env: [['', '']],
    url: '',
    headers: [['', '']],
    timeout: '3600',
    enabledTools: '',
    allTools: true,
    permission: 'auto',
    toolPermissions: {},
  }
}

function pairs(value: unknown, storedKeys?: unknown): [string, string][] {
  if (Array.isArray(storedKeys) && storedKeys.length) return storedKeys.map((key) => [String(key), ''])
  if (!value || typeof value !== 'object') return [['', '']]
  const rows = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => typeof item === 'string')
    .map(([key, item]) => [key, String(item)] as [string, string])
  return rows.length ? rows : [['', '']]
}

/** Turn one config entry (as the engine stores it) into the dialog's fields. */
export function draftFromEntry(name: string, entry: Record<string, unknown> | null | undefined): ServerDraft {
  const data = entry ?? {}
  const args = Array.isArray(data.args) ? data.args.map(String) : []
  const enabled = Array.isArray(data.enabledTools)
    ? data.enabledTools.map(String)
    : Array.isArray(data.enabled_tools)
      ? data.enabled_tools.map(String)
      : []
  const type = (data.type as ServerTransport | undefined) ?? (data.command ? 'stdio' : 'streamableHttp')
  const permission = (data.permission as ServerPermission | undefined) ?? 'auto'
  const overrides = data.permissionOverrides ?? data.permission_overrides
  const toolPermissions: Record<string, ServerPermission> = {}
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [tool, policy] of Object.entries(overrides as Record<string, unknown>)) {
      if (policy === 'auto' || policy === 'confirm' || policy === 'blocked') {
        toolPermissions[tool] = policy
      }
    }
  }
  return {
    name,
    description: typeof data.description === 'string' ? data.description : '',
    type,
    command: typeof data.command === 'string' ? data.command : '',
    args: args.join('\n'),
    env: pairs(data.env, data.env_keys),
    url: typeof data.url === 'string' ? data.url : '',
    headers: pairs(data.headers, data.header_keys),
    timeout: String(data.toolTimeout ?? data.tool_timeout ?? 3600),
    enabledTools: enabled.filter((tool) => tool !== '*').join('\n'),
    allTools: (!Array.isArray(data.enabledTools) && !Array.isArray(data.enabled_tools)) || enabled.includes('*'),
    permission: ['auto', 'confirm', 'blocked'].includes(permission) ? permission : 'auto',
    toolPermissions,
  }
}

/** The payload the engine's create/update endpoint expects. */
export function draftPayload(draft: ServerDraft, stored?: { env_keys: string[]; header_keys: string[] }): Record<string, unknown> {
  const clean = (rows: [string, string][]) =>
    Object.fromEntries(rows.map(([key, value]) => [key.trim(), value]).filter(([key]) => key))
  function secretPatch(rows: [string, string][], keys: string[]) {
    const entered = clean(rows)
    const changes: Record<string, string | null> = {}
    for (const key of keys) if (!(key in entered)) changes[key] = null
    for (const [key, value] of Object.entries(entered)) {
      if (value || !keys.includes(key)) changes[key] = value
    }
    return changes
  }
  const enabled = draft.enabledTools
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return {
    description: draft.description.trim(),
    type: draft.type,
    command: draft.type === 'stdio' ? draft.command.trim() : '',
    args:
      draft.type === 'stdio'
        ? draft.args.split('\n').map((line) => line.trim()).filter(Boolean)
        : [],
    env: secretPatch(draft.type === 'stdio' ? draft.env : [], stored?.env_keys ?? []),
    url: draft.type === 'stdio' ? '' : draft.url.trim(),
    headers: secretPatch(draft.type === 'stdio' ? [] : draft.headers, stored?.header_keys ?? []),
    tool_timeout: Number(draft.timeout) || 3600,
    enabled_tools: draft.allTools ? ['*'] : enabled,
    permission: draft.permission,
    permission_overrides: draft.toolPermissions,
  }
}

export function ServerEditorDialog({
  mode,
  initial,
  bundled = false,
  backend,
  busy,
  error,
  onCancel,
  onSave,
}: {
  mode: 'add' | 'edit'
  initial: ServerDraft
  /** Bundled servers keep their engine-managed connection; only env/timeout/policies change. */
  bundled?: boolean
  /** Optional managed backend block; install actions here apply immediately. */
  backend?: React.ReactNode
  busy: boolean
  error: string | null
  onCancel: () => void
  onSave: (draft: ServerDraft) => void
}) {
  const lang = useSettingsStore((s) => s.language)
  const [draft, setDraft] = useState<ServerDraft>(initial)
  const dirty = useMemo(
    () => draft.name.trim().length > 0 && (draft.type === 'stdio' ? draft.command.trim().length > 0 : draft.url.trim().length > 0),
    [draft],
  )

  const patch = (values: Partial<ServerDraft>) => setDraft((current) => ({ ...current, ...values }))
  const setRow = (field: 'env' | 'headers', index: number, key: string, value: string) => {
    setDraft((current) => {
      const rows = [...current[field]]
      rows[index] = [key, value]
      return { ...current, [field]: rows }
    })
  }
  const addRow = (field: 'env' | 'headers') =>
    setDraft((current) => ({ ...current, [field]: [...current[field], ['', '']] }))

  const inputClass =
    'w-full rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1.5 text-xs text-[var(--color-text-primary)] font-mono'
  const labelClass = 'text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]'

  const [tools, setTools] = useState<McpToolDefinition[] | null>(null)
  const [toolsState, setToolsState] = useState<'idle' | 'loading' | 'error'>('idle')

  useEffect(() => {
    if (mode !== 'edit' || !initial.name) return
    let cancelled = false
    setToolsState('loading')
    fetchMcpTools(initial.name, true)
      .then((result) => {
        if (cancelled) return
        if (result.ok) {
          setTools(result.tools ?? [])
          setToolsState('idle')
        } else {
          setTools(null)
          setToolsState('error')
        }
      })
      .catch(() => {
        if (cancelled) return
        setTools(null)
        setToolsState('error')
      })
    return () => {
      cancelled = true
    }
  }, [mode, initial.name])

  const toolNames = (tools ?? []).map((tool) => tool.name)
  const explicitEnabled = draft.enabledTools
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const allEnabled = draft.allTools
  const enabledSet = new Set(allEnabled ? toolNames : explicitEnabled)

  const policyLabel = (policy: ServerPermission) =>
    policy === 'blocked'
      ? lang === 'zh' ? '禁用' : 'Blocked'
      : policy === 'confirm'
        ? lang === 'zh' ? '需确认' : 'Confirm'
        : lang === 'zh' ? '自动' : 'Auto'

  const toggleTool = (name: string, checked: boolean) => {
    const current = allEnabled ? toolNames : explicitEnabled
    const next = checked
      ? Array.from(new Set([...current, name]))
      : current.filter((item) => item !== name)
    const coversAll = toolNames.length > 0 && toolNames.every((item) => next.includes(item))
    const nextPermissions = { ...draft.toolPermissions }
    if (!checked) delete nextPermissions[name]
    patch({
      allTools: coversAll,
      enabledTools: coversAll ? '' : next.join('\n'),
      toolPermissions: nextPermissions,
    })
  }

  const setToolPermission = (name: string, policy: ServerPermission | 'inherit') => {
    const nextPermissions = { ...draft.toolPermissions }
    if (policy === 'inherit') delete nextPermissions[name]
    else nextPermissions[name] = policy
    patch({ toolPermissions: nextPermissions })
  }

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 px-4">
      <div className="w-full max-w-2xl max-h-[90vh] overflow-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-5 space-y-4">
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
          {mode === 'add' ? t('mcpAddServerTitle', lang) : t('mcpEditServerTitle', lang)}
        </h3>
        {error && (
          <div className="rounded-lg border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3 py-2 text-xs text-[var(--color-error)]">
            {error}
          </div>
        )}

        {bundled && (
          <p className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] px-3 py-2 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
            {lang === 'zh'
              ? '连接方式和启动命令由引擎管理。这里可以修改环境变量、工具超时、权限和启用的工具。'
              : 'The connection and launch command are managed by the engine. You can edit environment variables, tool timeout, permissions and enabled tools here.'}
          </p>
        )}

        {backend && (
          <section className="space-y-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3">
            <div>
              <h4 className="text-[11px] font-semibold text-[var(--color-text-primary)]">
                {lang === 'zh' ? '托管后端' : 'Managed backend'}
              </h4>
              <p className="mt-0.5 text-[10px] leading-relaxed text-[var(--color-text-muted)]">
                {lang === 'zh'
                  ? '这个服务器由引擎安装和启动。下面的安装/卸载立即生效，不受「保存」影响。'
                  : 'The engine installs and launches this server. Install/uninstall below apply immediately, independent of Save.'}
              </p>
            </div>
            {backend}
          </section>
        )}

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className={labelClass}>{t('mcpServerName', lang)}</span>
            <input
              aria-label={t('mcpServerName', lang)}
              className={inputClass}
              value={draft.name}
              disabled={mode === 'edit'}
              onChange={(event) => patch({ name: event.target.value })}
              placeholder="filesystem"
            />
          </label>
          <label className="space-y-1">
            <span className={labelClass}>{t('mcpTransport', lang)}</span>
            <select
              aria-label={t('mcpTransport', lang)}
              className={inputClass}
              value={draft.type}
              disabled={bundled}
              onChange={(event) => patch({ type: event.target.value as ServerTransport })}
            >
              <option value="stdio">stdio</option>
              <option value="sse">SSE</option>
              <option value="streamableHttp">streamable HTTP</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className={labelClass}>{lang === 'zh' ? '权限策略' : 'Permission'}</span>
            <select
              aria-label={lang === 'zh' ? '权限策略' : 'Permission'}
              className={inputClass}
              value={draft.permission}
              onChange={(event) => patch({ permission: event.target.value as ServerPermission })}
            >
              <option value="auto">{lang === 'zh' ? '自动执行（破坏性工具仍需确认）' : 'Auto (destructive tools still confirm)'}</option>
              <option value="confirm">{lang === 'zh' ? '每次调用都确认' : 'Confirm every call'}</option>
              <option value="blocked">{lang === 'zh' ? '禁用所有工具' : 'Block all tools'}</option>
            </select>
          </label>
        </div>

        <label className="space-y-1 block">
          <span className={labelClass}>{lang === 'zh' ? '简介' : 'Description'}</span>
          <textarea
            aria-label={lang === 'zh' ? '简介' : 'Description'}
            className={cn(inputClass, 'h-16 resize-y')}
            value={draft.description}
            disabled={bundled}
            onChange={(event) => patch({ description: event.target.value })}
            placeholder={
              lang === 'zh'
                ? '一句话说明这个 MCP 能做什么，例如：读取 DICOM/NIfTI 目录'
                : 'One line describing what this MCP does, e.g. browse DICOM/NIfTI folders'
            }
          />
        </label>

        {draft.type === 'stdio' ? (
          <>
            <label className="space-y-1 block">
              <span className={labelClass}>{t('mcpCommand', lang)}</span>
              <input
                aria-label={t('mcpCommand', lang)}
                className={inputClass}
                value={draft.command}
                disabled={bundled}
                onChange={(event) => patch({ command: event.target.value })}
                placeholder="npx"
              />
            </label>
            <label className="space-y-1 block">
              <span className={labelClass}>{t('mcpArgs', lang)}</span>
              <textarea
                aria-label={t('mcpArgs', lang)}
                className={cn(inputClass, 'h-20 resize-y')}
                value={draft.args}
                disabled={bundled}
                onChange={(event) => patch({ args: event.target.value })}
                placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/home/me/data'}
              />
            </label>
            <div className="space-y-1">
              <span className={labelClass}>{t('mcpEnv', lang)}</span>
              {draft.env.map(([key, value], index) => (
                <div key={index} className="flex gap-2">
                  <input
                    aria-label={t('mcpEnvKey', lang)}
                    className={inputClass}
                    value={key}
                    onChange={(event) => setRow('env', index, event.target.value, value)}
                    placeholder="KEY"
                  />
                  <input
                    aria-label={t('mcpEnvValue', lang)}
                    className={inputClass}
                    value={value}
                    onChange={(event) => setRow('env', index, key, event.target.value)}
                    placeholder="value"
                  />
                </div>
              ))}
              <button type="button" className="text-[11px] text-[var(--color-accent)]" onClick={() => addRow('env')}>
                {t('mcpAddEnv', lang)}
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="space-y-1 block">
              <span className={labelClass}>{t('mcpUrl', lang)}</span>
              <input
                aria-label={t('mcpUrl', lang)}
                className={inputClass}
                value={draft.url}
                disabled={bundled}
                onChange={(event) => patch({ url: event.target.value })}
                placeholder="https://example.com/mcp"
              />
            </label>
            <div className="space-y-1">
              <span className={labelClass}>{t('mcpHeaders', lang)}</span>
              {draft.headers.map(([key, value], index) => (
                <div key={index} className="flex gap-2">
                  <input
                    aria-label={t('mcpHeaderKey', lang)}
                    className={inputClass}
                    value={key}
                    disabled={bundled}
                    onChange={(event) => setRow('headers', index, event.target.value, value)}
                    placeholder="Authorization"
                  />
                  <input
                    aria-label={t('mcpHeaderValue', lang)}
                    className={inputClass}
                    value={value}
                    disabled={bundled}
                    onChange={(event) => setRow('headers', index, key, event.target.value)}
                    placeholder="Bearer …"
                  />
                </div>
              ))}
              <button type="button" className="text-[11px] text-[var(--color-accent)]" onClick={() => addRow('headers')}>
                {t('mcpAddEnv', lang)}
              </button>
            </div>
          </>
        )}

        <label className="block w-40 space-y-1">
          <span className={labelClass}>{t('mcpToolTimeout', lang)}</span>
          <input
            aria-label={t('mcpToolTimeout', lang)}
            className={inputClass}
            value={draft.timeout}
            onChange={(event) => patch({ timeout: event.target.value })}
            inputMode="numeric"
          />
        </label>

        <div className="space-y-2 rounded-lg border border-[var(--color-border)] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className={labelClass}>
              {lang === 'zh' ? '工具与权限' : 'Tools & permissions'}
            </span>
            {toolsState === 'loading' && (
              <span className="text-[10px] text-[var(--color-text-muted)]">
                {lang === 'zh' ? '读取工具…' : 'Loading tools…'}
              </span>
            )}
          </div>
          <p className="text-[10px] text-[var(--color-text-muted)]">
            {lang === 'zh'
              ? '取消勾选即可对 Agent 隐藏该工具；每行可单独设置调用策略，选「默认」表示跟随服务器策略。'
              : 'Unchecking hides a tool from the agent. Each row can override the policy; “Default” follows the server setting.'}
          </p>
          {toolsState === 'loading' ? (
            <p className="py-2 text-[11px] text-[var(--color-text-muted)]">
              {lang === 'zh' ? '正在读取工具清单…' : 'Loading the tool list…'}
            </p>
          ) : mode === 'edit' && tools && tools.length > 0 ? (
            <div className="max-h-64 divide-y divide-[var(--color-border)] overflow-auto">
              {tools.map((tool) => {
                const destructive = tool.annotations?.destructiveHint === true
                const defaultPolicy: ServerPermission = destructive ? 'confirm' : draft.permission
                return (
                  <div
                    key={tool.name}
                    className="flex items-center gap-2 py-1.5"
                    data-testid={`mcp-tool-row-${tool.name}`}
                  >
                    <input
                      type="checkbox"
                      aria-label={tool.name}
                      checked={enabledSet.has(tool.name)}
                      onChange={(event) => toggleTool(tool.name, event.target.checked)}
                    />
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--color-text-primary)]"
                      title={tool.description ?? tool.name}
                    >
                      {tool.name}
                    </span>
                    {destructive && (
                      <span
                        className="shrink-0 rounded border border-amber-500/40 bg-amber-500/10 px-1 text-[9px] text-amber-700 dark:text-amber-300"
                        title={lang === 'zh' ? '该工具声明可能修改数据' : 'Marked as destructive'}
                      >
                        {lang === 'zh' ? '破坏性' : 'destructive'}
                      </span>
                    )}
                    <select
                      aria-label={`${tool.name} permission`}
                      className={cn(inputClass, 'w-36 shrink-0')}
                      value={draft.toolPermissions[tool.name] ?? 'inherit'}
                      onChange={(event) =>
                        setToolPermission(
                          tool.name,
                          event.target.value as ServerPermission | 'inherit',
                        )
                      }
                    >
                      <option value="inherit">
                        {lang === 'zh' ? '默认' : 'Default'}（{policyLabel(defaultPolicy)}）
                      </option>
                      <option value="auto">{lang === 'zh' ? '自动执行' : 'Auto'}</option>
                      <option value="confirm">{lang === 'zh' ? '每次确认' : 'Confirm'}</option>
                      <option value="blocked">{lang === 'zh' ? '禁用' : 'Blocked'}</option>
                    </select>
                  </div>
                )
              })}
            </div>
          ) : (
            <label className="block space-y-1">
              <span className="text-[10px] text-[var(--color-text-muted)]">
                {mode === 'edit'
                  ? lang === 'zh'
                    ? '读不到工具清单，可手动填写：'
                    : 'Tool list unavailable; enter names manually:'
                  : lang === 'zh'
                    ? '保存后可在这里勾选工具；现在可手动填写：'
                    : 'Save the server to pick tools here; for now type names:'}
              </span>
              <textarea
                aria-label={t('mcpEnabledTools', lang)}
                className={cn(inputClass, 'h-16 resize-y')}
                value={draft.enabledTools}
                onChange={(event) =>
                  patch({
                    enabledTools: event.target.value,
                    allTools: event.target.value.trim() === '',
                  })
                }
                placeholder={t('mcpEnabledToolsHint', lang)}
              />
            </label>
          )}
          {toolsState === 'error' && (
            <p className="text-[10px] text-[var(--color-error)]">
              {lang === 'zh'
                ? '无法读取工具清单（服务器可能未运行）。'
                : 'Could not list tools (the server may not be running).'}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-3 py-1.5 text-xs rounded-lg border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
          >
            {t('cancel', lang)}
          </button>
          <button
            type="button"
            onClick={() => onSave(draft)}
            disabled={busy || !dirty}
            className="px-3 py-1.5 text-xs rounded-lg bg-[var(--color-accent)] text-white font-medium hover:bg-[var(--color-accent)]/80 disabled:opacity-60"
          >
            {busy ? t('mcpSaveConfig', lang) : t('mcpSaveServer', lang)}
          </button>
        </div>
      </div>
    </div>
  )
}
