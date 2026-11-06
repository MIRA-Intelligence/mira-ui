import { useMemo, useState } from 'react'

import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { useSettingsStore } from '@/stores/settingsStore'

export type ServerTransport = 'stdio' | 'sse' | 'streamableHttp'
export type ServerPermission = 'auto' | 'confirm' | 'blocked'

export interface ServerDraft {
  name: string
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
  permission: ServerPermission
}

export function emptyServerDraft(): ServerDraft {
  return {
    name: '',
    type: 'stdio',
    command: '',
    args: '',
    env: [['', '']],
    url: '',
    headers: [['', '']],
    timeout: '3600',
    enabledTools: '',
    permission: 'auto',
  }
}

function pairs(value: unknown): [string, string][] {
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
  return {
    name,
    type,
    command: typeof data.command === 'string' ? data.command : '',
    args: args.join('\n'),
    env: pairs(data.env),
    url: typeof data.url === 'string' ? data.url : '',
    headers: pairs(data.headers),
    timeout: String(data.toolTimeout ?? data.tool_timeout ?? 3600),
    enabledTools: enabled.filter((tool) => tool !== '*').join('\n'),
    permission: ['auto', 'confirm', 'blocked'].includes(permission) ? permission : 'auto',
  }
}

/** The payload the engine's create/update endpoint expects. */
export function draftPayload(draft: ServerDraft): Record<string, unknown> {
  const clean = (rows: [string, string][]) =>
    Object.fromEntries(rows.map(([key, value]) => [key.trim(), value]).filter(([key]) => key))
  const enabled = draft.enabledTools
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return {
    type: draft.type,
    command: draft.type === 'stdio' ? draft.command.trim() : '',
    args:
      draft.type === 'stdio'
        ? draft.args.split('\n').map((line) => line.trim()).filter(Boolean)
        : [],
    env: draft.type === 'stdio' ? clean(draft.env) : {},
    url: draft.type === 'stdio' ? '' : draft.url.trim(),
    headers: draft.type === 'stdio' ? {} : clean(draft.headers),
    tool_timeout: Number(draft.timeout) || 3600,
    enabled_tools: enabled.length ? enabled : ['*'],
    permission: draft.permission,
  }
}

export function ServerEditorDialog({
  mode,
  initial,
  busy,
  error,
  onCancel,
  onSave,
}: {
  mode: 'add' | 'edit'
  initial: ServerDraft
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

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 px-4">
      <div className="w-full max-w-xl max-h-[90vh] overflow-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-5 space-y-4">
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
          {mode === 'add' ? t('mcpAddServerTitle', lang) : t('mcpEditServerTitle', lang)}
        </h3>
        {error && (
          <div className="rounded-lg border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3 py-2 text-xs text-[var(--color-error)]">
            {error}
          </div>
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

        {draft.type === 'stdio' ? (
          <>
            <label className="space-y-1 block">
              <span className={labelClass}>{t('mcpCommand', lang)}</span>
              <input
                aria-label={t('mcpCommand', lang)}
                className={inputClass}
                value={draft.command}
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
                    onChange={(event) => setRow('headers', index, event.target.value, value)}
                    placeholder="Authorization"
                  />
                  <input
                    aria-label={t('mcpHeaderValue', lang)}
                    className={inputClass}
                    value={value}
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

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className={labelClass}>{t('mcpToolTimeout', lang)}</span>
            <input
              aria-label={t('mcpToolTimeout', lang)}
              className={inputClass}
              value={draft.timeout}
              onChange={(event) => patch({ timeout: event.target.value })}
              inputMode="numeric"
            />
          </label>
          <label className="space-y-1">
            <span className={labelClass}>{t('mcpEnabledTools', lang)}</span>
            <textarea
              aria-label={t('mcpEnabledTools', lang)}
              className={cn(inputClass, 'h-10 resize-y')}
              value={draft.enabledTools}
              onChange={(event) => patch({ enabledTools: event.target.value })}
              placeholder={t('mcpEnabledToolsHint', lang)}
            />
          </label>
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
