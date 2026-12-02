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
  const resp = await fetch(url, init)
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

export function fetchMcpOverview(): Promise<McpOverview> {
  return request(base())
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

export function testMcpServer(name: string): Promise<McpTestResult> {
  return request(`${server(name)}/test`, { method: 'POST' })
}

/** Stage a bundle: an uploaded ZIP, or a folder/.zip path on the engine's machine. */
export function inspectMcpBundle(source: File | string): Promise<McpBundlePlan> {
  if (typeof source === 'string') return request(`${base()}/bundles`, json('POST', { path: source }))
  const form = new FormData()
  form.append('file', source)
  return request(`${base()}/bundles`, { method: 'POST', body: form })
}

export function discardMcpBundle(token: string): Promise<{ ok: boolean }> {
  return request(`${base()}/bundles/${encodeURIComponent(token)}`, { method: 'DELETE' })
}

export function installMcpBundle(token: string, body: { name: string; entry: string; env: Record<string, string> }): Promise<McpBundleJob> {
  return request(`${base()}/bundles/${encodeURIComponent(token)}/install`, json('POST', body))
}

export function fetchMcpBundleJob(id: string): Promise<McpBundleJob> {
  return request(`${base()}/bundles/jobs/${encodeURIComponent(id)}`)
}
