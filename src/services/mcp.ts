import { useSettingsStore } from '@/stores/settingsStore'
import type { McpCallResult, McpManifestResponse, McpServerEntry, McpServerTestResult, McpToolsResponse } from '@/types'

function baseUrl(): string {
  return useSettingsStore.getState().apiUrl
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init)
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
  return (await resp.json()) as T
}

/**
 * Bundled MCP servers: registration, backend readiness and install state.
 * ``refresh`` forces the engine to rescan the environment instead of answering
 * from its cache — used once an install finishes so the chips flip immediately.
 */
export async function fetchMcpServers(
  refresh = false,
  options?: { status?: boolean },
): Promise<McpServerEntry[]> {
  const params = new URLSearchParams()
  if (refresh) params.set('refresh', '1')
  if (options?.status === false) params.set('status', '0')
  const suffix = params.toString() ? `?${params.toString()}` : ''
  const data = await request<{ servers: McpServerEntry[] }>(`${baseUrl()}/mcp/servers${suffix}`)
  return data.servers ?? []
}

export async function registerMcpServer(name: string, force = false): Promise<{ changed: boolean }> {
  return request(`${baseUrl()}/mcp/servers/${encodeURIComponent(name)}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force }),
  })
}

export async function unregisterMcpServer(name: string): Promise<{ changed: boolean }> {
  return request(`${baseUrl()}/mcp/servers/${encodeURIComponent(name)}/unregister`, { method: 'POST' })
}

/** Edit one server: the full entry for user servers, env/timeout for bundled ones. */
export async function updateMcpServer(
  name: string,
  patch: Record<string, unknown>,
): Promise<{ changed: boolean; entry?: Record<string, unknown> }> {
  return request(`${baseUrl()}/mcp/servers/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force: true, ...patch }),
  })
}

/** Add a user-configured server (stdio, SSE or streamable HTTP). */
export async function createMcpServer(
  draft: Record<string, unknown> & { name: string },
): Promise<{ changed: boolean; entry?: Record<string, unknown> }> {
  return request(`${baseUrl()}/mcp/servers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draft),
  })
}

/** Delete a user-configured server. Bundled servers can only be unregistered. */
export async function deleteMcpServer(name: string): Promise<{ changed: boolean }> {
  return request(`${baseUrl()}/mcp/servers/${encodeURIComponent(name)}`, { method: 'DELETE' })
}

/** Launch the server, list its tools and report — the connection-test button. */
export async function testMcpServer(name: string): Promise<McpServerTestResult> {
  return request<McpServerTestResult>(`${baseUrl()}/mcp/servers/${encodeURIComponent(name)}/test`, {
    method: 'POST',
  })
}


/** Tool definitions (with JSON Schema) for any configured server. */
export async function fetchMcpTools(name: string): Promise<McpToolsResponse> {
  return request(`${baseUrl()}/mcp/servers/${encodeURIComponent(name)}/tools`)
}

/** Optional mira.ui.json: roles, primary fields and bilingual labels. */
export async function fetchMcpManifest(name: string): Promise<McpManifestResponse> {
  return request(`${baseUrl()}/mcp/servers/${encodeURIComponent(name)}/manifest`)
}

/**
 * Call one tool. Tool-level failures come back as a normal payload with
 * ``ok: false`` rather than an HTTP error, so the result is always parsed.
 */
export async function callMcpTool(
  name: string,
  tool: string,
  args: Record<string, unknown>,
  timeout = 120,
): Promise<McpCallResult> {
  const resp = await fetch(
    `${baseUrl()}/mcp/servers/${encodeURIComponent(name)}/tools/${encodeURIComponent(tool)}/call`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: args, timeout }),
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
    `${baseUrl()}/interactions/${encodeURIComponent(interactionId)}/answer`,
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
