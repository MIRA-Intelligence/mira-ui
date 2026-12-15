import { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  fetchMeshPeers,
  fetchMeshStatus,
  type MeshPeer,
  type MeshStatus,
} from '@/services/mesh'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAgentStore } from '@/stores/agentStore'
import { cn } from '@/lib/utils'

const POLL_INTERVAL_MS = 10_000

export function MeshPeersChip() {
  const lang = useSettingsStore((s) => s.language)
  const apiUrl = useSettingsStore((s) => s.apiUrl)
  const openSettings = useSettingsStore((s) => s.openSettings)
  const setSettingsTab = useSettingsStore((s) => s.setSettingsTab)
  const wsConnected = useAgentStore((s) => s.connected)

  const [status, setStatus] = useState<MeshStatus | null>(null)
  const [peers, setPeers] = useState<MeshPeer[]>([])
  const [unsupported, setUnsupported] = useState(false)
  const unsupportedRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)

  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const dialogId = useId()
  const zh = lang === 'zh'

  const refresh = useCallback(async () => {
    try {
      const nextStatus = await fetchMeshStatus()
      if (nextStatus === null) {
        unsupportedRef.current = true
        setUnsupported(true)
        setStatus(null)
        setPeers([])
        return
      }
      unsupportedRef.current = false
      setUnsupported(false)
      setStatus(nextStatus)
      if (nextStatus.enabled || nextStatus.hub?.running || nextStatus.peer_count > 0) {
        const peerData = await fetchMeshPeers(true)
        setPeers(peerData.peers)
      } else {
        setPeers([])
      }
    } catch {
      // Keep last known snapshot on transient poll errors.
    }
  }, [])

  useEffect(() => {
    unsupportedRef.current = false
    setUnsupported(false)
  }, [apiUrl, wsConnected])

  useEffect(() => {
    if (!wsConnected || unsupported) return
    void refresh()
    const timer = setInterval(() => {
      if (unsupportedRef.current) return
      void refresh()
    }, POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [wsConnected, apiUrl, unsupported, refresh])

  useEffect(() => {
    if (!open) return
    setLoading(true)
    void refresh().finally(() => setLoading(false))
    closeButton.current?.focus()
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open, refresh])

  if (unsupported || !status) return null
  const active = status.enabled || status.hub?.running || status.remote_peer_count > 0
  if (!active) return null

  const remotePeers = peers.filter((p) => !p.is_self && p.node_id !== status.node_id)
  const remoteCount = remotePeers.length > 0 ? remotePeers.length : status.remote_peer_count
  const dotClass = status.connected
    ? (remoteCount > 0 ? 'bg-emerald-400' : 'bg-sky-400')
    : status.state === 'error'
      ? 'bg-red-400'
      : 'bg-amber-400 animate-pulse'

  const chipLabel = zh
    ? `组网 · ${remoteCount}`
    : `Mesh · ${remoteCount}`
  const titleText = zh
    ? `局域网组网 (${status.state}) · ${remoteCount} 台远端节点在线`
    : `LAN Mesh (${status.state}) · ${remoteCount} remote peer${remoteCount === 1 ? '' : 's'} online`

  return (
    <div ref={root} className="relative flex shrink-0 items-stretch">
      <button
        ref={button}
        type="button"
        title={titleText}
        aria-label={titleText}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => setOpen((v) => !v)}
        data-testid="mesh-peers-chip"
        className="flex items-center gap-1.5 px-2 h-full hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-secondary)] transition-colors cursor-pointer"
      >
        <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', dotClass)} aria-hidden />
        <span className="truncate tabular-nums">{chipLabel}</span>
      </button>

      {open && (
        <section
          id={dialogId}
          role="dialog"
          aria-label={zh ? '局域网组网节点' : 'LAN Mesh Peers'}
          className="fixed bottom-8 right-3 z-50 w-[380px] max-w-[calc(100vw-24px)] max-h-[70vh] overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-xl text-[var(--color-text-primary)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--color-border)] px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className={cn('w-2 h-2 rounded-full shrink-0', dotClass)} aria-hidden />
              <h2 className="text-sm font-medium truncate">
                {zh ? '局域网组网 (LAN Mesh)' : 'LAN Mesh Peers'}
              </h2>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  setLoading(true)
                  void refresh().finally(() => setLoading(false))
                }}
                className="rounded px-2 py-0.5 text-[11px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
              >
                {loading ? '…' : (zh ? '刷新' : 'Refresh')}
              </button>
              <button
                ref={closeButton}
                type="button"
                aria-label={zh ? '关闭节点列表' : 'Close mesh peers'}
                className="rounded px-2 py-0.5 hover:bg-[var(--color-bg-hover)]"
                onClick={() => {
                  setOpen(false)
                  button.current?.focus()
                }}
              >
                ×
              </button>
            </div>
          </div>

          <div className="p-3 space-y-3 text-xs">
            <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2.5 py-2 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">{zh ? '本机节点' : 'This node'}</span>
                <span className="font-mono text-[11px] truncate">{status.node_id}</span>
              </div>
              {status.hub_url && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--color-text-muted)]">Hub</span>
                  <span className="font-mono text-[10px] text-[var(--color-text-secondary)] truncate">
                    {status.hub_url}
                  </span>
                </div>
              )}
              {status.last_error && !status.connected && (
                <p className="text-[11px] text-red-300 break-all">{status.last_error}</p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
                  {zh ? `在线远端节点 (${remotePeers.length})` : `Online Remote Peers (${remotePeers.length})`}
                </span>
              </div>
              {remotePeers.length === 0 ? (
                <p className="rounded-md border border-dashed border-[var(--color-border)] px-3 py-3 text-[11px] text-[var(--color-text-muted)]">
                  {zh
                    ? '当前暂无其他在线节点。可在 Settings → 局域网组网 中生成配对码或加入其他 Hub。'
                    : 'No other peers online yet. Open Settings → LAN Mesh to pair or join a Hub.'}
                </p>
              ) : (
                <ul className="space-y-2">
                  {remotePeers.map((peer) => (
                    <li
                      key={peer.node_id}
                      className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2.5 py-2 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" aria-hidden />
                          <span className="font-medium truncate">{peer.display_name || peer.node_id}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {peer.transport && (
                            <span className="rounded px-1.5 py-0.5 text-[10px] bg-sky-500/15 text-sky-400">
                              {peer.transport === 'relay'
                                ? (peer.e2ee ? 'Relay · E2EE' : 'Relay')
                                : 'LAN'}
                            </span>
                          )}
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[10px]',
                              peer.capabilities.accept_inbound
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-slate-500/15 text-[var(--color-text-muted)]',
                            )}
                          >
                            {peer.capabilities.accept_inbound
                              ? (zh ? '可执行指令' : 'Executable')
                              : (zh ? '仅出站' : 'Outbound only')}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--color-text-muted)]">
                        <span className="font-mono truncate">{peer.node_id}</span>
                        <span className="shrink-0">{peer.capabilities.platform || 'unknown'}</span>
                      </div>
                      {peer.capabilities.tools.length > 0 && (
                        <p className="text-[10px] text-[var(--color-text-muted)] leading-relaxed break-words">
                          {zh ? '可用工具: ' : 'Tools: '}
                          <span className="font-mono">{peer.capabilities.tools.join(', ')}</span>
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex justify-end pt-1 border-t border-[var(--color-border)]">
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  setSettingsTab('mesh')
                  openSettings()
                }}
                className="text-[11px] text-[var(--color-accent)] hover:underline"
              >
                {zh ? '在设置中管理配对与节点 →' : 'Manage LAN Mesh in Settings →'}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  )
}
