import { useSettingsStore } from '@/stores/settingsStore'

export interface MeshHubStatus {
  enabled: boolean
  running: boolean
  hub_id?: string
  host?: string
  port?: number
  tls?: boolean
  urls?: string[]
}

export interface MeshLinkStatus {
  connected: boolean
  state: string
  last_error?: string
}

export interface MeshRelayStatus extends MeshLinkStatus {
  auto_join: boolean
  signed_in: boolean
  account_email?: string
  url?: string
  e2ee_required?: boolean
}

export interface MeshStatus {
  enabled: boolean
  node_id: string
  display_name?: string
  connected: boolean
  state: string
  last_error?: string
  hub_url?: string
  allow_inbound_tools: boolean
  allow_vault_access?: boolean
  offline_sandbox_available?: boolean
  exposed_tools: string[]
  peer_count: number
  remote_peer_count: number
  hub: MeshHubStatus
  lan?: MeshLinkStatus
  relay?: MeshRelayStatus
}

export interface MeshPeerCapabilities {
  tools: string[]
  accept_inbound: boolean
  allow_vault?: boolean
  offline_sandbox_available?: boolean
  e2ee_pubkey?: string
  platform: string
  hostname: string
  workspace: string
  sandbox: string
  restrict_to_workspace: boolean
  mira_version: string
  tags: string[]
  max_transfer_mb: number
}

export interface MeshPeer {
  node_id: string
  display_name: string
  is_self?: boolean
  transport?: 'lan' | 'relay'
  e2ee?: boolean
  capabilities: MeshPeerCapabilities
  connected_at: number
  last_seen: number
}

export interface MeshPeersPayload {
  self_node_id: string
  peers: MeshPeer[]
}

export interface MeshPairInfo {
  code: string
  expires_at: number
  ttl_s: number
  hub_id: string
  urls: string[]
  join_command: string
}

export interface MeshPairedNode {
  node_id: string
  display_name: string
  paired_at: number
  last_seen: number
  online: boolean
}

export interface MeshConfigPatch {
  enabled?: boolean
  hub_enabled?: boolean
  hub_host?: string
  hub_port?: number
  allow_inbound_tools?: boolean
  allow_vault_access?: boolean
  account_auto_join?: boolean
  relay_url?: string
  allowed_callers?: string[]
  tags?: string[]
  display_name?: string
}

export interface MeshJoinRequest {
  hub_url: string
  code?: string
  token?: string
  node_id?: string
  display_name?: string
  allow_inbound_tools?: boolean
}

export interface MeshLeaveOptions {
  scope?: 'all' | 'lan'
  forget_credentials?: boolean
}

export interface MeshLeaveResult {
  ok: boolean
  scope: 'all' | 'lan'
  left_hub_url: string
  stopped_hub: boolean
  disconnected_relay: boolean
  credentials_removed: boolean
  status: MeshStatus
}

function getApiUrl(): string {
  return useSettingsStore.getState().apiUrl
}

async function readErrorMessage(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { message?: string; error?: string }
    return data.message || data.error || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

/** Returns null when the connected engine predates LAN Mesh (`/api/mesh/status` -> 404). */
export async function fetchMeshStatus(): Promise<MeshStatus | null> {
  const resp = await fetch(`${getApiUrl()}/mesh/status`)
  if (resp.status === 404) return null
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  return (await resp.json()) as MeshStatus
}

export async function fetchMeshPeers(includeSelf = true): Promise<MeshPeersPayload> {
  const qs = includeSelf ? '' : '?include_self=0'
  const resp = await fetch(`${getApiUrl()}/mesh/peers${qs}`)
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  return (await resp.json()) as MeshPeersPayload
}

export async function updateMeshConfig(patch: MeshConfigPatch): Promise<MeshStatus> {
  const resp = await fetch(`${getApiUrl()}/mesh/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  return (await resp.json()) as MeshStatus
}

export async function createMeshPairCode(ttlS = 300): Promise<MeshPairInfo> {
  const resp = await fetch(`${getApiUrl()}/mesh/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl_s: ttlS }),
  })
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  return (await resp.json()) as MeshPairInfo
}

export async function joinMeshHub(payload: MeshJoinRequest): Promise<{
  ok: boolean
  hub_url: string
  hub_id: string
  node_id: string
  connected: boolean
}> {
  const resp = await fetch(`${getApiUrl()}/mesh/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  return (await resp.json()) as {
    ok: boolean
    hub_url: string
    hub_id: string
    node_id: string
    connected: boolean
  }
}

export async function fetchMeshPairedNodes(): Promise<MeshPairedNode[]> {
  const resp = await fetch(`${getApiUrl()}/mesh/nodes`)
  if (resp.status === 409 || resp.status === 404) return []
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  const data = (await resp.json()) as { nodes?: MeshPairedNode[] }
  return Array.isArray(data.nodes) ? data.nodes : []
}

export async function revokeMeshNode(nodeId: string): Promise<void> {
  const resp = await fetch(`${getApiUrl()}/mesh/nodes/${encodeURIComponent(nodeId)}`, {
    method: 'DELETE',
  })
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
}

export async function leaveMesh(options: MeshLeaveOptions = {}): Promise<MeshLeaveResult> {
  const scope = options.scope ?? 'all'
  const forget_credentials = options.forget_credentials ?? true
  const resp = await fetch(`${getApiUrl()}/mesh/leave`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope, forget_credentials }),
  })
  // Backwards-compatible fallback for older engines predating POST /api/mesh/leave.
  if (resp.status === 404 || resp.status === 405) {
    const status = await updateMeshConfig({
      enabled: false,
      hub_enabled: false,
      ...(scope === 'all' ? { account_auto_join: false } : {}),
    })
    return {
      ok: true,
      scope,
      left_hub_url: '',
      stopped_hub: true,
      disconnected_relay: scope === 'all',
      credentials_removed: false,
      status,
    }
  }
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  return (await resp.json()) as MeshLeaveResult
}
