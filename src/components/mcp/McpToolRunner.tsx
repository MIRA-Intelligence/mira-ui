import { useEffect, useMemo, useState } from 'react'

import { callMcpTool, fetchMcpTools } from '@/services/mcp'
import { useSettingsStore } from '@/stores/settingsStore'
import type { McpCallResult, McpToolDefinition } from '@/types'

type JsonSchema = Record<string, unknown>

function schemaProps(schema: JsonSchema | undefined): Array<[string, JsonSchema]> {
  const properties = schema?.properties
  if (!properties || typeof properties !== 'object') return []
  return Object.entries(properties as Record<string, JsonSchema>).filter(
    (entry): entry is [string, JsonSchema] => Boolean(entry[1]) && typeof entry[1] === 'object',
  )
}

function requiredKeys(schema: JsonSchema | undefined): Set<string> {
  const required = schema?.required
  return new Set(Array.isArray(required) ? required.filter((item): item is string => typeof item === 'string') : [])
}

function enumValues(field: JsonSchema): string[] {
  const values = (field.enum ?? field.oneOf) as unknown
  if (!Array.isArray(values)) return []
  return values
    .map((item) => (typeof item === 'string' ? item : (item as { const?: string })?.const))
    .filter((item): item is string => typeof item === 'string')
}

function defaultValue(field: JsonSchema): unknown {
  if (field.default !== undefined) return field.default
  const type = field.type
  if (type === 'boolean') return false
  if (type === 'array') return []
  const choices = enumValues(field)
  if (choices.length > 0) return choices[0]
  return ''
}

function parseValue(field: JsonSchema, raw: string, asJson: boolean): unknown {
  if (asJson) return JSON.parse(raw)
  const type = field.type
  if (type === 'integer' || type === 'number') {
    if (raw.trim() === '') return undefined
    const value = Number(raw)
    if (Number.isNaN(value)) throw new Error('not a number')
    return value
  }
  if (type === 'array') {
    return raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
  }
  return raw
}

function defaultsFor(tool: McpToolDefinition | undefined): Record<string, unknown> {
  if (!tool) return {}
  const next: Record<string, unknown> = {}
  for (const [name, field] of schemaProps(tool.input_schema as JsonSchema)) {
    next[name] = defaultValue(field)
  }
  return next
}

function Field({
  name,
  field,
  required,
  value,
  onChange,
}: {
  name: string
  field: JsonSchema
  required: boolean
  value: unknown
  onChange: (value: unknown) => void
}) {
  const choices = enumValues(field)
  const type = String(field.type ?? '')
  const isComplex = type === 'object' || (type === 'array' && field.items && (field.items as JsonSchema)?.type === 'object')
  const label = typeof field.title === 'string' && field.title ? field.title : name
  const help = typeof field.description === 'string' ? field.description : ''

  return (
    <label className="block space-y-1">
      <span className="flex items-baseline gap-1 text-[11px] text-[var(--color-text-secondary)]">
        <span className="font-mono">{label}</span>
        {required && <span className="text-[var(--color-error)]">*</span>}
        <span className="text-[10px] text-[var(--color-text-muted)]">{type}</span>
      </span>
      {help && <span className="block text-[10px] leading-relaxed text-[var(--color-text-muted)]">{help}</span>}
      {choices.length > 0 ? (
        <select
          aria-label={name}
          value={String(value ?? '')}
          onChange={(event) => onChange(event.target.value)}
          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-xs"
        >
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      ) : type === 'boolean' ? (
        <input
          aria-label={name}
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
          className="accent-[var(--color-accent)]"
        />
      ) : isComplex ? (
        <textarea
          aria-label={name}
          value={typeof value === 'string' ? value : JSON.stringify(value ?? (type === 'array' ? [] : {}), null, 2)}
          onChange={(event) => onChange(event.target.value)}
          rows={3}
          spellCheck={false}
          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 font-mono text-[11px]"
        />
      ) : type === 'integer' || type === 'number' ? (
        <input
          aria-label={name}
          type="number"
          value={value === '' || value == null ? '' : String(value)}
          onChange={(event) => onChange(event.target.value === '' ? '' : Number(event.target.value))}
          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-xs"
        />
      ) : (
        <input
          aria-label={name}
          type="text"
          value={
            Array.isArray(value)
              ? value.join(', ')
              : typeof value === 'string'
                ? value
                : value == null
                  ? ''
                  : JSON.stringify(value)
          }
          onChange={(event) => onChange(event.target.value)}
          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-xs"
        />
      )}
    </label>
  )
}

export function McpToolRunner({ server, onClose }: { server: string; onClose: () => void }) {
  const lang = useSettingsStore((state) => state.language)
  const zh = lang === 'zh'
  const L = (cn: string, en: string) => (zh ? cn : en)

  const [tools, setTools] = useState<McpToolDefinition[]>([])
  const [callTimeout, setCallTimeout] = useState(120)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string>('')
  const [args, setArgs] = useState<Record<string, unknown>>({})
  const [rawMode, setRawMode] = useState(false)
  const [rawText, setRawText] = useState('{}')
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<McpCallResult | null>(null)
  const [callError, setCallError] = useState<string | null>(null)

  const applyTool = (item: McpToolDefinition | undefined) => {
    const next = defaultsFor(item)
    setSelected(item?.name ?? '')
    setArgs(next)
    setRawMode(false)
    setRawText(JSON.stringify(next, null, 2))
    setResult(null)
    setCallError(null)
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    void fetchMcpTools(server)
      .then((data) => {
        if (cancelled) return
        setTools(data.tools ?? [])
        setCallTimeout(data.timeout ?? 120)
        applyTool(data.tools?.[0])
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
  }, [server])

  const tool = useMemo(() => tools.find((item) => item.name === selected), [tools, selected])
  const schema = (tool?.input_schema ?? {}) as JsonSchema
  const properties = useMemo(() => schemaProps(schema), [schema])
  const required = useMemo(() => requiredKeys(schema), [schema])

  useEffect(() => {
    if (!rawMode) setRawText(JSON.stringify(args, null, 2))
  }, [args, rawMode])

  const run = async () => {
    if (!tool) return
    setRunning(true)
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
        const converted: Record<string, unknown> = {}
        for (const [name, field] of properties) {
          const value = args[name]
          if (value === '' && !required.has(name)) continue
          const isJsonField =
            field.type === 'object' ||
            (field.type === 'array' && (field.items as JsonSchema | undefined)?.type === 'object')
          if (isJsonField && typeof value === 'string') {
            if (value.trim() === '' && !required.has(name)) continue
            converted[name] = parseValue(field, value, true)
          } else if (field.type === 'array' && typeof value === 'string') {
            converted[name] = parseValue(field, value, false)
          } else {
            converted[name] = value
          }
        }
        payload = converted
      }
      setResult(await callMcpTool(server, tool.name, payload, callTimeout))
    } catch (error) {
      setCallError(error instanceof Error ? error.message : String(error))
    } finally {
      setRunning(false)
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
            onClick={onClose}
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
                onClick={() => applyTool(item)}
                className={`mb-1 block w-full rounded-lg px-2 py-1.5 text-left ${
                  item.name === selected
                    ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                    : 'hover:bg-[var(--color-bg-hover)]'
                }`}
              >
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
                <p className="text-[11px] leading-relaxed text-[var(--color-text-secondary)]">{tool.description}</p>
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-medium text-[var(--color-text-secondary)]">{L('参数', 'Arguments')}</h3>
                  <button
                    type="button"
                    onClick={() => {
                      if (!rawMode) setRawText(JSON.stringify(args, null, 2))
                      setRawMode((value) => !value)
                    }}
                    className="text-[11px] text-[var(--color-accent)] underline"
                  >
                    {rawMode ? L('表单模式', 'Form mode') : L('JSON 模式', 'JSON mode')}
                  </button>
                </div>

                {rawMode ? (
                  <textarea
                    value={rawText}
                    onChange={(event) => setRawText(event.target.value)}
                    rows={10}
                    spellCheck={false}
                    className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2 font-mono text-[11px]"
                  />
                ) : properties.length === 0 ? (
                  <p className="text-[11px] text-[var(--color-text-muted)]">{L('该工具不需要参数', 'This tool takes no arguments')}</p>
                ) : (
                  <div className="space-y-2">
                    {properties.map(([name, field]) => (
                      <Field
                        key={name}
                        name={name}
                        field={field}
                        required={required.has(name)}
                        value={args[name]}
                        onChange={(value) => setArgs((current) => ({ ...current, [name]: value }))}
                      />
                    ))}
                  </div>
                )}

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

                {callError && <p className="text-[11px] text-[var(--color-error)]">{callError}</p>}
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
