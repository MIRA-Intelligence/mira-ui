import type { McpCallResult, McpManifestResponse, McpToolsResponse } from '@/types'
import { useSettingsStore } from '@/stores/settingsStore'

export type McpTransport = 'stdio' | 'sse' | 'streamableHttp' | ''
export type McpServerState = 'connected' | 'failed' | 'disabled' | 'idle'
export type LocalizedText = { en: string; zh: string }

export interface McpCatalogInput {
  key: string
  label: LocalizedText
  required?: boolean
  secret?: boolean
  placeholder?: string
  /** Suggested value used by the install form until the user edits the field. */
  default?: string
}

export interface McpCatalogEntry {
  id: string
  name: string
  author: string
  category: string
  icon: string
  homepage: string
  description: LocalizedText
  transport: 'stdio' | 'http'
  requires: string[]
  /** Launchers in `requires` that the engine cannot find on PATH. */
  missing: string[]
  inputs: McpCatalogInput[]
}

export interface McpServer {
  name: string
  catalog_id: string
  custom_description?: string
  permission?: 'auto' | 'confirm' | 'blocked'
  permission_overrides?: Record<string, 'auto' | 'confirm' | 'blocked'>
  icon: string
  description: LocalizedText | null
  homepage: string
  enabled: boolean
  transport: McpTransport
  command: string
  args: string[]
  url: string
  /** Env and header values can hold secrets, so only their keys are returned. */
  env_keys: string[]
  header_keys: string[]
  tool_timeout: number
  enabled_tools: string[]
  /** Installed from a bundle into the engine's MCP folder; uninstall deletes its files too. */
  bundle?: boolean
  status: { state: McpServerState; tools: string[]; error: string }
}

export interface McpOverview {
  servers: McpServer[]
  catalog: McpCatalogEntry[]
  locked: boolean
}

export interface McpTestProgress {
  stage: 'starting' | 'connecting' | 'uv' | 'initializing' | 'python_downloading' | 'python_downloaded'
    | 'downloading' | 'downloaded' | 'resolved' | 'prepared' | 'installed' | 'list_tools'
  package?: string
  size?: string
  pending?: string
  count?: string
}

export interface McpTestResult {
  ok: boolean
  tools: { name: string; description: string }[]
  error: string
}

export interface McpCustomServer {
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
}

export type McpServerPatch = {
  transport?: McpTransport
  enabled?: boolean
  command?: string
  args?: string[]
  url?: string
  tool_timeout?: number
  /** A null value removes the key. */
  env?: Record<string, string | null>
  headers?: Record<string, string | null>
}

/** How the engine will install a staged bundle (see mira_engine/mcp_hub/bundle.py). */
export interface McpBundlePlan {
  token: string
  name: string
  entry: string
  entry_candidates: string[]
  python: string
  requirements: string
  env: Record<string, string>
  inputs: { key: string; label: string; required: boolean; secret: boolean }[]
  tool_timeout: number
  source: 'manifest' | 'inferred'
  /** Bundled environment/cache files left out when staging. */
  skipped_entries: number
}

export interface McpBundleJob {
  id: string
  name: string
  state: 'running' | 'succeeded' | 'failed'
  log: string[]
  error: string
  test: McpTestResult | null
  overview: McpOverview | null
}

function base(): string {
  return `${useSettingsStore.getState().apiUrl}/mcp`
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  return readJson<T>(await fetch(url, init))
}

async function readJson<T>(resp: Response): Promise<T> {
  let data: unknown = null
  try {
    data = await resp.json()
  } catch {
    // Non-JSON error bodies fall through to the status-based message.
  }
  if (!resp.ok) {
    const error = data && typeof data === 'object' ? (data as { error?: unknown }).error : null
    if (resp.status === 404 && !error) throw new Error('MCP servers are not supported by this engine version.')
    throw new Error(typeof error === 'string' ? error : `Request failed (${resp.status})`)
  }
  return data as T
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

function server(name: string): string {
  return `${base()}/servers/${encodeURIComponent(name)}`
}

export function fetchMcpOverview(signal: AbortSignal): Promise<McpOverview> {
  return request(base(), { signal })
}

export function installMcpFromCatalog(catalogId: string, inputs: Record<string, string>, name?: string): Promise<McpOverview> {
  return request(`${base()}/servers`, json('POST', { catalog_id: catalogId, inputs, ...(name ? { name } : {}) }))
}

export function installCustomMcp(name: string, config: McpCustomServer): Promise<McpOverview> {
  return request(`${base()}/servers`, json('POST', { name, server: config }))
}

export function updateMcpServer(name: string, patch: McpServerPatch): Promise<McpOverview> {
  return request(server(name), json('PATCH', patch))
}

export function uninstallMcpServer(name: string): Promise<McpOverview> {
  return request(server(name), { method: 'DELETE' })
}

export async function testMcpServer(
  name: string,
  onProgress?: (event: McpTestProgress) => void,
  signal?: AbortSignal,
): Promise<McpTestResult> {
  const response = await fetch(`${server(name)}/test`, {
    method: 'POST', headers: { Accept: 'application/x-ndjson' }, signal,
  })
  // Older engines answer the same POST with the final JSON result.
  if (!response.ok || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    const result = await readJson<McpTestResult>(response)
    if (typeof result?.ok !== 'boolean') throw new Error('Invalid MCP test response')
    return result
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing MCP test stream')
  const decoder = new TextDecoder()
  let pending = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      const lines = pending.split('\n')
      pending = done ? '' : lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue // heartbeat
        const event = JSON.parse(line) as
          | ({ type: 'progress' } & McpTestProgress)
          | { type: 'result'; result: McpTestResult }
        if (event.type === 'result') return event.result
        if (event.type === 'progress') onProgress?.(event)
      }
      if (done) throw new Error('MCP test connection closed before a result was received')
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export interface McpBundleAttachment {
  session_id: string
  id: string
}

/** Stage an upload, a manually entered engine path, or a session-scoped delivery. */
export function inspectMcpBundle(source: File | string | McpBundleAttachment, signal: AbortSignal): Promise<McpBundlePlan> {
  const url = `${base()}/bundles`
  if (typeof source === 'string') return request(url, { ...json('POST', { path: source }), signal })
  if ('session_id' in source) {
    const { session_id, id } = source
    return request(url, { ...json('POST', { attachment: { session_id, id } }), signal })
  }
  const form = new FormData()
  form.append('file', source)
  return request(url, { method: 'POST', body: form, signal })
}

export function discardMcpBundle(token: string, signal: AbortSignal): Promise<{ ok: boolean }> {
  return request(`${base()}/bundles/${encodeURIComponent(token)}`, { method: 'DELETE', signal })
}

export function installMcpBundle(token: string, body: { name: string; entry: string; env: Record<string, string> }, signal: AbortSignal): Promise<McpBundleJob> {
  return request(`${base()}/bundles/${encodeURIComponent(token)}/install`, { ...json('POST', body), signal })
}

export function fetchMcpBundleJob(id: string, signal: AbortSignal): Promise<McpBundleJob> {
  return request(`${base()}/bundles/jobs/${encodeURIComponent(id)}`, { signal })
}

/** Tool definitions (with JSON Schema) for any configured server. */
export async function fetchMcpTools(name: string, includeDisabled = false): Promise<McpToolsResponse> {
  return request(`${server(name)}/tools${includeDisabled ? '?include_disabled=1' : ''}`)
}

/** Optional mira.ui.json: roles, primary fields and bilingual labels. */
export async function fetchMcpManifest(name: string): Promise<McpManifestResponse> {
  return request(`${server(name)}/manifest`)
}

/**
 * Call one tool. Tool-level failures come back as a normal payload with
 * ``ok: false`` rather than an HTTP error, so the result is always parsed.
 */
export async function callMcpTool(
  name: string,
  tool: string,
  args: Record<string, unknown>,
  timeout?: number,
  confirmed?: boolean,
): Promise<McpCallResult> {
  const resp = await fetch(
    `${server(name)}/tools/${encodeURIComponent(tool)}/call`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: args, timeout, confirmed }),
    },
  )
  const data = (await resp.json().catch(() => null)) as McpCallResult | { error?: string } | null
  if (data && typeof data === 'object' && 'ok' in data) return data as McpCallResult
  throw new Error((data as { error?: string } | null)?.error ?? `HTTP ${resp.status}`)
}

/** Answer a blocking ask_user / MCP form / confirmation. */
export async function answerInteraction(
  interactionId: string,
  response: unknown,
): Promise<void> {
  const resp = await fetch(
    `${useSettingsStore.getState().apiUrl}/interactions/${encodeURIComponent(interactionId)}/answer`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ response }),
    },
  )
  if (!resp.ok) {
    let message = `HTTP ${resp.status}`
    try {
      const data = await resp.json()
      if (typeof data?.error === 'string' && data.error) message = data.error
    } catch {
      // keep the status-based message
    }
    throw new Error(message)
  }
}
