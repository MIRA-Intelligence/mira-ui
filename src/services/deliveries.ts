import type { ConnectedEngine } from '@/hooks/useConnectedEngine'
import type { LogEntry } from '@/types'

const statuses = ['unverified', 'pending', 'verified', 'failed', 'missing', 'changed'] as const

export interface DeliveryAttachment {
  id: string
  name: string
  path: string
  kind: 'file' | 'mcp_bundle'
  size: number
  sha256: string
  verification: typeof statuses[number]
  python?: string
}

function isAttachment(value: unknown): value is DeliveryAttachment {
  if (!value || typeof value !== 'object') return false
  const a = value as Partial<DeliveryAttachment>
  return typeof a.id === 'string' && /^[a-f0-9]{32}$/.test(a.id)
    && typeof a.sha256 === 'string' && /^[a-f0-9]{64}$/.test(a.sha256)
    && typeof a.name === 'string' && !!a.name.trim() && !/[/\\:\x00-\x1f]/.test(a.name)
    && a.name !== '.' && a.name !== '..'
    && typeof a.path === 'string' && !!a.path.trim() && !/[\\:\x00-\x1f]/.test(a.path)
    && a.path.split('/').every((segment) => !!segment && segment !== '..' && segment !== '.')
    && (a.kind === 'file' || a.kind === 'mcp_bundle')
    && typeof a.size === 'number' && Number.isSafeInteger(a.size) && a.size >= 0
    && a.verification !== undefined && statuses.includes(a.verification)
    && (a.python === undefined || typeof a.python === 'string')
}

/** The set belongs to one pass over one conversation, never to persisted history. */
export function readDeliveries(entry: LogEntry, seen = new Set<string>()): DeliveryAttachment[] {
  const meta = entry.metadata
  if (entry.type !== 'response' || meta?._user || meta?.speaker === 'user' || !Array.isArray(meta?.attachments)) return []
  return meta.attachments.filter((item): item is DeliveryAttachment => {
    if (!isAttachment(item) || seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

// Only the engine binding, enclosing chat and opaque ID can address a file.
// Both requests use the same engine-authenticated fetch as the rest of the UI.
function url(engine: ConnectedEngine, sessionId: string, id: string) {
  return `${engine.apiUrl}/sessions/${encodeURIComponent(sessionId)}/attachments/${id}`
}

export function deliveryFileUrl(engine: ConnectedEngine, sessionId: string, file: DeliveryAttachment) {
  return `${url(engine, sessionId, file.id)}?download=1`
}

export async function bundleContents(engine: ConnectedEngine, sessionId: string, file: DeliveryAttachment) {
  const response = await fetch(`${url(engine, sessionId, file.id)}?contents=1`, { signal: engine.signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const data = await response.json()
  if (!Number.isSafeInteger(data?.total) || !Array.isArray(data?.names)
    || !data.names.every((name: unknown) => typeof name === 'string')) throw new Error('Invalid archive listing')
  return { total: data.total as number, names: data.names.slice(0, 50) as string[] }
}

export async function checkDelivery(engine: ConnectedEngine, sessionId: string, file: DeliveryAttachment):
  Promise<{ verification: DeliveryAttachment['verification']; jobId?: string }> {
  const response = await fetch(url(engine, sessionId, file.id), { signal: engine.signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const current: unknown = await response.json()
  if (!isAttachment(current) || current.id !== file.id) throw new Error('Invalid attachment')
  if (current.kind !== file.kind || current.sha256 !== file.sha256 || current.size !== file.size
      || current.name !== file.name || current.path !== file.path) return { verification: 'changed' }
  // Installation identities are transient and only accepted from a fresh engine check.
  const id = 'install_job_id' in current ? current.install_job_id : undefined
  return {
    verification: current.verification,
    jobId: typeof id === 'string' && /^[0-9a-f]{16}$/.test(id) ? id : undefined,
  }
}

export async function downloadDelivery(engine: ConnectedEngine, sessionId: string, file: DeliveryAttachment) {
  const response = await fetch(deliveryFileUrl(engine, sessionId, file), { signal: engine.signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const blob = await response.blob()
  if (engine.signal.aborted) return
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}
