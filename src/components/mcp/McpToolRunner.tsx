import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'

import { callMcpTool, fetchMcpManifest, fetchMcpTools } from '@/services/mcp'
import { useSettingsStore } from '@/stores/settingsStore'
import type { McpCallResult, McpToolDefinition, McpUiManifest } from '@/types'

import {
  SchemaForm,
  buildArguments,
  defaultsFor,
  type JsonSchema,
} from './SchemaForm'

type ManualCall = {
  tool: McpToolDefinition
  args: Record<string, unknown>
  pending: boolean
  result?: McpCallResult
  error?: string
}

// A long stdio call continues on the engine when the settings dialog is closed.
const useManualCalls = create<Record<string, ManualCall>>(() => ({}))

function forgetFinishedCall(key: string) {
  const calls = useManualCalls.getState()
  if (!calls[key] || calls[key].pending) return
  const { [key]: _finished, ...others } = calls
  useManualCalls.setState(others, true)
}

export function McpToolRunner({ server, onClose }: { server: string; onClose: () => void }) {
  const lang = useSettingsStore((state) => state.language)
  const zh = lang === 'zh'
  const L = (cn: string, en: string) => (zh ? cn : en)

  const [tools, setTools] = useState<McpToolDefinition[]>([])
  const [manifest, setManifest] = useState<McpUiManifest | null>(null)
  const [callTimeout, setCallTimeout] = useState(120)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string>('')
  const [args, setArgs] = useState<Record<string, unknown>>({})
  const [rawMode, setRawMode] = useState(false)
  const [rawText, setRawText] = useState('{}')
  const key = useSettingsStore((state) => JSON.stringify([state.activeEngineKey, state.apiUrl, server]))
  const call = useManualCalls((calls) => calls[key])
  const running = Boolean(call?.pending)
  const result = call?.result
  const [callError, setCallError] = useState<string | null>(null)
  const [showAllFields, setShowAllFields] = useState(false)

  const applyTool = (item: McpToolDefinition | undefined) => {
    const next = defaultsFor(item?.input_schema as JsonSchema | undefined)
    setSelected(item?.name ?? '')
    setArgs(next)
    setRawMode(false)
    setRawText(JSON.stringify(next, null, 2))
    setCallError(null)
  }

  useEffect(() => {
    let cancelled = false
    const previous = useManualCalls.getState()[key]
    setLoading(true)
    setLoadError(null)
    setTools(previous ? [previous.tool] : [])
    setManifest(null)
    applyTool(previous?.tool)
    if (previous) setArgs(previous.args)
    void fetchMcpManifest(server)
      .then((data) => {
        if (!cancelled) setManifest(data.manifest ?? null)
      })
      .catch(() => {
        if (!cancelled) setManifest(null)
      })
    void fetchMcpTools(server)
      .then((data) => {
        if (cancelled) return
        setTools(data.tools ?? [])
        setCallTimeout(data.timeout ?? 120)
        const saved = useManualCalls.getState()[key]
        if (!saved) applyTool(data.tools?.[0])
        else if (!data.tools?.some((item) => item.name === saved.tool.name)) {
          setTools([saved.tool, ...(data.tools ?? [])])
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [server, key])

  const tool = useMemo(() => tools.find((item) => item.name === selected), [tools, selected])
  const schema = (tool?.input_schema ?? {}) as JsonSchema
  const role = useMemo(() => (
    Object.entries(manifest?.roles ?? {}).find(([, value]) => value.tool === selected)
  ), [manifest, selected])
  const primaryFields = role?.[1].primary_fields ?? []
  const toolDescription = (lang === 'zh'
    ? manifest?.tools?.[selected]?.description?.zh
    : manifest?.tools?.[selected]?.description?.en) || tool?.description || ''
  const visibleSchema = useMemo(() => {
    if (showAllFields || primaryFields.length === 0) return schema
    const properties = schema.properties
    if (!properties || typeof properties !== 'object') return schema
    const wanted = new Set(primaryFields)
    return {
      ...schema,
      properties: Object.fromEntries(
        Object.entries(properties as Record<string, unknown>).filter(([name]) => wanted.has(name)),
      ),
      required: Array.isArray(schema.required)
        ? schema.required.filter((name) => typeof name === 'string' && wanted.has(name))
        : schema.required,
    }
  }, [schema, primaryFields, showAllFields])

  useEffect(() => {
    if (!rawMode) setRawText(JSON.stringify(args, null, 2))
  }, [args, rawMode])

  const run = async () => {
    if (!tool || useManualCalls.getState()[key]?.pending) return
    setCallError(null)
    try {
      let payload = args
      if (rawMode) {
        const parsed = JSON.parse(rawText || '{}')
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(L('参数必须是 JSON 对象', 'Arguments must be a JSON object'))
        }
        payload = parsed as Record<string, unknown>
      } else {
        payload = buildArguments(schema, args)
      }
      const confirm = tool.permission === 'confirm'
      if (confirm && !window.confirm(L(`确认运行 ${server} / ${tool.name}？`, `Run ${server} / ${tool.name}?`))) return
      const next: ManualCall = { tool, args: payload, pending: true }
      useManualCalls.setState({ [key]: next })
      try {
        const result = confirm
          ? await callMcpTool(server, tool.name, payload, callTimeout, true)
          : await callMcpTool(server, tool.name, payload, callTimeout)
        useManualCalls.setState({ [key]: { ...next, pending: false, result } })
      } catch (error) {
        useManualCalls.setState({ [key]: { ...next, pending: false, error: error instanceof Error ? error.message : String(error) } })
      }
    } catch (error) {
      setCallError(error instanceof Error ? error.message : String(error))
    }
  }

  const content = result?.content ?? []

  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/55 px-4 py-6">
      <div className="flex h-full w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-3">
          <div className="flex items-baseline gap-2">
            <h2 className="text-sm font-semibold">{L('调用 MCP 工具', 'Run MCP tool')}</h2>
            <span className="font-mono text-[11px] text-[var(--color-text-muted)]">{server}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              forgetFinishedCall(key)
              onClose()
            }}
            aria-label={L('关闭', 'Close')}
            className="rounded-md px-2 py-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
          >
            ×
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[15rem_1fr]">
          <aside className="min-h-0 overflow-y-auto border-r border-[var(--color-border)] p-2">
            {loading && <p className="p-2 text-[11px] text-[var(--color-text-muted)]">{L('加载工具…', 'Loading tools…')}</p>}
            {loadError && <p className="p-2 text-[11px] text-[var(--color-error)]">{loadError}</p>}
            {tools.map((item) => (
              <button
                key={item.name}
                type="button"
                disabled={running}
                onClick={() => {
                  forgetFinishedCall(key)
                  applyTool(item)
                }}
                className={`mb-1 block w-full rounded-lg px-2 py-1.5 text-left ${
                  item.name === selected
                    ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                    : 'hover:bg-[var(--color-bg-hover)]'
                }`}
              >
                {manifest?.tools?.[item.name]?.label && (
                  <span className="block text-[11px] text-[var(--color-text-primary)]">
                    {lang === 'zh'
                      ? manifest.tools[item.name].label?.zh
                      : manifest.tools[item.name].label?.en}
                  </span>
                )}
                <span className="block font-mono text-[11px]">{item.name}</span>
                <span className="block truncate text-[10px] text-[var(--color-text-muted)]">{item.description}</span>
              </button>
            ))}
            {!loading && !loadError && tools.length === 0 && (
              <p className="p-2 text-[11px] text-[var(--color-text-muted)]">{L('没有暴露工具', 'No tools exposed')}</p>
            )}
          </aside>

          <section className="min-h-0 overflow-y-auto p-4 space-y-3">
            {!tool && !loading && (
              <p className="text-[11px] text-[var(--color-text-muted)]">{L('选择左侧的工具', 'Pick a tool on the left')}</p>
            )}
            {tool && (
              <>
                <p className="text-[11px] leading-relaxed text-[var(--color-text-secondary)]">{toolDescription}</p>
                {role && (
                  <div className="flex items-center gap-2">
                    <span className="rounded-full border border-[var(--color-accent)]/40 px-2 py-0.5 text-[10px] text-[var(--color-accent)]">
                      {lang === 'zh' ? '主流程' : 'Primary'}: {role[0]}
                    </span>
                    {primaryFields.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAllFields((current) => !current)}
                        className="text-[10px] text-[var(--color-accent)] underline"
                      >
                        {showAllFields
                          ? (lang === 'zh' ? '只看主字段' : 'Primary fields only')
                          : (lang === 'zh' ? '显示全部字段' : 'Show all fields')}
                      </button>
                    )}
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-medium text-[var(--color-text-secondary)]">{L('参数', 'Arguments')}</h3>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => {
                      if (!rawMode) setRawText(JSON.stringify(args, null, 2))
                      setRawMode((value) => !value)
                    }}
                    className="text-[11px] text-[var(--color-accent)] underline"
                  >
                    {rawMode ? L('表单模式', 'Form mode') : L('JSON 模式', 'JSON mode')}
                  </button>
                </div>

                <fieldset disabled={running} className="min-w-0">
                  {rawMode ? (
                    <textarea
                      value={rawText}
                      onChange={(event) => setRawText(event.target.value)}
                      rows={10}
                      spellCheck={false}
                      className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2 font-mono text-[11px]"
                    />
                  ) : (
                    <SchemaForm
                      schema={visibleSchema}
                      values={args}
                      onChange={(name, value) => setArgs((current) => ({ ...current, [name]: value }))}
                      empty={<p className="text-[11px] text-[var(--color-text-muted)]">{L('该工具不需要参数', 'This tool takes no arguments')}</p>}
                    />
                  )}
                </fieldset>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void run()}
                    disabled={running}
                    className="rounded-md bg-[var(--color-accent)] px-3 py-1 text-xs font-medium text-white disabled:opacity-60"
                  >
                    {running ? L('调用中…', 'Running…') : L('调用', 'Run')}
                  </button>
                  {result?.elapsed_ms != null && (
                    <span className="text-[10px] text-[var(--color-text-muted)]">{result.elapsed_ms} ms</span>
                  )}
                </div>

                {(callError || call?.error) && <p className="text-[11px] text-[var(--color-error)]">{callError || call?.error}</p>}
                {result && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <span className={`text-[11px] font-medium ${result.ok ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'}`}>
                        {result.ok ? L('成功', 'OK') : L('失败', 'Failed')}
                      </span>
                      {result.error && <span className="text-[11px] text-[var(--color-error)]">{result.error}</span>}
                    </div>
                    {content.map((block, index) => {
                      if (block.type === 'text') {
                        return (
                          <pre
                            key={index}
                            className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2 text-[11px]"
                          >
                            {block.text}
                          </pre>
                        )
                      }
                      if (block.type === 'image' && block.data) {
                        return (
                          <img
                            key={index}
                            alt={L('工具返回的图片', 'Image returned by the tool')}
                            src={`data:${block.mime_type ?? 'image/png'};base64,${block.data}`}
                            className="max-h-64 rounded-lg border border-[var(--color-border)]"
                          />
                        )
                      }
                      if (block.type === 'resource_link' || block.type === 'resource') {
                        return (
                          <p key={index} className="break-all rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2 font-mono text-[11px]">
                            {block.uri}
                            {block.text ? `\n${block.text}` : ''}
                          </p>
                        )
                      }
                      return (
                        <pre key={index} className="overflow-auto rounded-lg border border-[var(--color-border)] p-2 text-[11px]">
                          {block.raw ?? JSON.stringify(block)}
                        </pre>
                      )
                    })}
                    {result.structured != null && (
                      <details className="rounded-lg border border-[var(--color-border)] p-2">
                        <summary className="cursor-pointer text-[11px] text-[var(--color-text-secondary)]">
                          {L('结构化结果', 'Structured result')}
                        </summary>
                        <pre className="mt-1 max-h-64 overflow-auto text-[11px]">
                          {JSON.stringify(result.structured, null, 2)}
                        </pre>
                      </details>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
