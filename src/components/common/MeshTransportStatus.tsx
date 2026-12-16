import type { MeshLinkStatus, MeshStatus } from '@/services/mesh'
import { cn } from '@/lib/utils'

// Old engines expose "any connected" and the first LAN or Relay error.
// Neither a configured URL nor a running embedded server proves a LAN connection.
function legacyLan(status: MeshStatus): MeshLinkStatus {
  const { relay, connected, hub_url } = status
  if (!relay || (connected && !relay.connected)) return status
  if (!hub_url) return { connected: false, state: 'not_configured' }
  const error = status.last_error?.trim()
  if (error && error !== relay.last_error?.trim()) {
    return { connected: false, state: 'error', last_error: error }
  }
  return { connected: false, state: relay.connected ? 'unknown' : 'disconnected' }
}

// Engine exceptions can include a full URL with credentials or signed parameters.
export function redactMeshEndpoints(text: string) {
  return text.replace(/\b(?:wss?|https?):\/\/\S+/gi, '…')
}

export function meshTransportStatus(status: MeshStatus, zh: boolean) {
  const offlineLabels: Record<string, string> = {
    connecting: zh ? '连接中' : 'Connecting',
    reconnecting: zh ? '重新连接中' : 'Reconnecting',
    disconnected: zh ? '未连接' : 'Disconnected',
    disabled: zh ? '已禁用' : 'Disabled',
    idle: zh ? '空闲' : 'Idle',
    signed_out: zh ? '未登录' : 'Signed out',
    not_configured: zh ? '未配置' : 'Not configured',
    unknown: zh ? '状态未知' : 'Unknown',
    error: zh ? '连接失败' : 'Connection failed',
  }

  function row(name: string, link?: MeshLinkStatus) {
    const connected = Boolean(link?.connected)
    const error = connected ? '' : redactMeshEndpoints(link?.last_error?.trim() || '')
    const state = link?.state ?? 'unknown'
    const failed = !connected && (Boolean(error) || state === 'error' || state === 'failed')
    const label = connected
      ? (zh ? '已连接' : 'Connected')
      : offlineLabels[state] ?? (failed ? offlineLabels.error : offlineLabels.disconnected)
    return { name, connected, failed, error, label }
  }

  const rows = [
    row(zh ? '局域网 Hub' : 'LAN Hub', status.lan ?? legacyLan(status)),
    row(zh ? '账号中继' : 'Account Relay', status.relay),
  ]
  return { rows, hasError: rows.some((link) => link.failed) }
}

export function MeshTransportStatus({ rows }: Pick<ReturnType<typeof meshTransportStatus>, 'rows'>) {
  return (
    <dl className="space-y-1 text-xs">
      {rows.map(({ name, label, connected, failed, error }) => (
        <div key={name} className="flex justify-between gap-2">
          <dt className="shrink-0 text-[var(--color-text-muted)]">{name}</dt>
          <dd className={cn(
            'min-w-0 text-right',
            connected ? 'text-emerald-400' : failed ? 'text-red-400' : 'text-[var(--color-text-secondary)]',
          )}>
            {label}
            {error && <p className="text-[11px] break-words">{error}</p>}
          </dd>
        </div>
      ))}
    </dl>
  )
}
