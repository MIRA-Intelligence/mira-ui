import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createMeshPairCode,
  fetchMeshPairedNodes,
  fetchMeshPeers,
  fetchMeshStatus,
  joinMeshHub,
  leaveMesh,
  revokeMeshNode,
  updateMeshConfig,
  type MeshPairedNode,
  type MeshPairInfo,
  type MeshPeer,
  type MeshStatus,
} from '@/services/mesh'
import type { Language } from '@/stores/settingsStore'
import { cn } from '@/lib/utils'

const inputClass =
  'w-full px-3 py-1.5 text-xs rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-accent)]'

/** LAN Mesh management panel inside SettingsModal. Saved immediately against `/api/mesh/*`. */
export function LanMeshSection({ lang }: { lang: Language }) {
  const zh = lang === 'zh'
  const [status, setStatus] = useState<MeshStatus | null>(null)
  const [peers, setPeers] = useState<MeshPeer[]>([])
  const [pairedNodes, setPairedNodes] = useState<MeshPairedNode[]>([])
  const [pairInfo, setPairInfo] = useState<MeshPairInfo | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null)

  // Join another Hub form
  const [joinHubUrl, setJoinHubUrl] = useState('')
  const hubUrlSeededRef = useRef(false)
  const [joinCode, setJoinCode] = useState('')
  const [joinNodeName, setJoinNodeName] = useState('')
  const [joinAllowInbound, setJoinAllowInbound] = useState(true)
  const [copiedCmd, setCopiedCmd] = useState(false)
  const [confirmingLeave, setConfirmingLeave] = useState(false)

  const load = useCallback(async () => {
    try {
      const nextStatus = await fetchMeshStatus()
      if (nextStatus === null) {
        setUnsupported(true)
        setStatus(null)
        return
      }
      setUnsupported(false)
      setStatus(nextStatus)
      if (nextStatus.hub_url && !hubUrlSeededRef.current) {
        hubUrlSeededRef.current = true
        setJoinHubUrl(nextStatus.hub_url)
      }
      const [peerPayload, nodes] = await Promise.all([
        fetchMeshPeers(true).catch(() => ({ self_node_id: nextStatus.node_id, peers: [] })),
        nextStatus.hub?.running ? fetchMeshPairedNodes().catch(() => []) : Promise.resolve([]),
      ])
      setPeers(peerPayload.peers)
      setPairedNodes(nodes)
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : String(err), error: true })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (unsupported || !status) return null

  const applyConfig = async (patch: Parameters<typeof updateMeshConfig>[0]) => {
    setBusy(true)
    setFeedback(null)
    try {
      await updateMeshConfig(patch)
      await load()
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const handleGeneratePair = async () => {
    setBusy(true)
    setFeedback(null)
    setCopiedCmd(false)
    try {
      const info = await createMeshPairCode(300)
      setPairInfo(info)
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const handleJoin = async () => {
    const url = joinHubUrl.trim()
    const code = joinCode.trim()
    if (!url || !code) {
      setFeedback({
        text: zh ? '请填写目标 Hub 地址和配对码。' : 'Enter both Hub URL and pairing code.',
        error: true,
      })
      return
    }
    setBusy(true)
    setFeedback(null)
    try {
      const res = await joinMeshHub({
        hub_url: url,
        code,
        node_id: joinNodeName.trim() || undefined,
        allow_inbound_tools: joinAllowInbound,
      })
      setJoinCode('')
      setFeedback({
        text: zh
          ? `已配对并连接至 ${res.hub_url}（节点 ${res.node_id}）`
          : `Paired and connected to ${res.hub_url} as ${res.node_id}`,
        error: false,
      })
      await load()
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const handleRevoke = async (nodeId: string) => {
    setBusy(true)
    setFeedback(null)
    try {
      await revokeMeshNode(nodeId)
      setFeedback({
        text: zh ? `已吊销节点 ${nodeId}` : `Revoked node ${nodeId}`,
        error: false,
      })
      await load()
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const handleLeave = async (scope: 'all' | 'lan') => {
    setBusy(true)
    setFeedback(null)
    try {
      await leaveMesh({ scope, forget_credentials: true })
      setConfirmingLeave(false)
      setPairInfo(null)
      setJoinCode('')
      setJoinHubUrl('')
      hubUrlSeededRef.current = false
      setFeedback({
        text:
          scope === 'lan'
            ? (zh ? '已退出当前局域网 Hub 并清除本地配对凭据。' : 'Left the LAN Hub and cleared saved pairing credentials.')
            : (zh ? '已离开 Mesh 网络（已断开连接并清除局域网配对凭据）。' : 'Left the Mesh network (disconnected and cleared LAN pairing credentials).'),
        error: false,
      })
      await load()
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const remotePeers = peers.filter((p) => !p.is_self && p.node_id !== status.node_id)
  const inMesh = Boolean(
    status.connected
    || status.enabled
    || status.hub?.running
    || status.hub?.enabled
    || status.hub_url
    || status.relay?.connected,
  )
  const canLeaveLanOnly = Boolean(
    (status.hub_url || status.hub?.running || status.hub?.enabled) && status.relay?.connected,
  )

  return (
    <fieldset data-testid="lan-mesh-section">
      <div className="flex items-center justify-between mb-3">
        <legend className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          {zh ? '局域网组网 (LAN Mesh)' : 'LAN Mesh'}
        </legend>
        <button
          type="button"
          disabled={busy}
          onClick={() => void load()}
          className="text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
        >
          {zh ? '刷新状态' : 'Refresh'}
        </button>
      </div>

      <p className="text-xs text-[var(--color-text-muted)] mb-3 leading-relaxed">
        {zh
          ? '让同一局域网内的多台 Mira 互相配对并双向调用本地工具（适合有网电脑驱动内网无网科研服务器）。改动即时生效。'
          : 'Pair multiple Mira engines on the same LAN to invoke tools bidirectionally (e.g., an internet-connected laptop driving an offline lab server). Changes apply immediately.'}
      </p>

      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-3.5 space-y-4">
        {/* Status summary */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={cn(
                'w-2 h-2 rounded-full shrink-0',
                status.connected
                  ? 'bg-emerald-400'
                  : status.state === 'error'
                    ? 'bg-red-400'
                    : 'bg-slate-500',
              )}
              aria-hidden
            />
            <span className="font-mono text-[var(--color-text-primary)] truncate">{status.node_id}</span>
            <span className="text-[11px] text-[var(--color-text-muted)]">({status.state})</span>
          </div>
          <div className="flex items-center gap-2 min-w-0">
            {status.hub_url && (
              <span className="font-mono text-[10px] text-[var(--color-text-muted)] break-all">
                {status.hub_url}
              </span>
            )}
            {inMesh && !confirmingLeave && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingLeave(true)}
                className="shrink-0 px-2.5 py-1 text-[11px] rounded-md border border-red-400/40 text-red-400 hover:bg-red-500/10 disabled:opacity-40"
              >
                {zh ? '离开网络' : 'Leave Network'}
              </button>
            )}
          </div>
        </div>

        {inMesh && confirmingLeave && (
          <div
            data-testid="mesh-leave-confirm"
            className="rounded-md border border-red-400/40 bg-red-500/5 px-3 py-2.5 text-xs space-y-2"
          >
            <p className="text-[var(--color-text-primary)] leading-relaxed">
              {zh
                ? '确认离开当前 Mesh 网络？将断开连接、关闭本机内嵌 Hub（若已开启）并清除已保存的局域网 Hub 配对凭据。'
                : 'Leave the current Mesh network? This will disconnect, stop any local embedded Hub, and remove saved LAN Hub pairing credentials.'}
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingLeave(false)}
                className="px-2.5 py-1 text-[11px] rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
              >
                {zh ? '取消' : 'Cancel'}
              </button>
              {canLeaveLanOnly && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleLeave('lan')}
                  className="px-2.5 py-1 text-[11px] rounded-md border border-red-400/40 text-red-400 hover:bg-red-500/10 disabled:opacity-40"
                >
                  {zh ? '仅退出局域网 Hub' : 'Leave LAN Hub Only'}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLeave('all')}
                className="px-2.5 py-1 text-[11px] rounded-md bg-red-500 text-white hover:opacity-90 disabled:opacity-40"
              >
                {zh ? '确认离开' : 'Confirm Leave'}
              </button>
            </div>
          </div>
        )}

        {/* Live toggles */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 cursor-pointer">
            <span className="text-xs text-[var(--color-text-primary)]">
              {zh ? '开启本机内嵌 Hub' : 'Embedded Mesh Hub'}
            </span>
            <input
              type="checkbox"
              disabled={busy}
              checked={Boolean(status.hub?.enabled)}
              onChange={(e) => void applyConfig({ hub_enabled: e.target.checked })}
              aria-label={zh ? '开启本机内嵌 Hub' : 'Embedded Mesh Hub'}
            />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 cursor-pointer">
            <span className="text-xs text-[var(--color-text-primary)]">
              {zh ? '允许远端节点调用本机工具' : 'Allow Inbound Tools'}
            </span>
            <input
              type="checkbox"
              disabled={busy}
              checked={Boolean(status.allow_inbound_tools)}
              onChange={(e) => void applyConfig({ allow_inbound_tools: e.target.checked })}
              aria-label={zh ? '允许远端节点调用本机工具' : 'Allow Inbound Tools'}
            />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 cursor-pointer sm:col-span-2">
            <div className="min-w-0">
              <span className="text-xs text-[var(--color-text-primary)] block">
                {zh ? '登录 MIRA 账号自动组网（CVM 中继 · 端到端加密）' : 'MIRA Account Auto-Join (CVM Relay · E2EE)'}
              </span>
              <span className="text-[10px] text-[var(--color-text-muted)] block">
                {status.relay?.signed_in
                  ? (status.relay.connected
                    ? (zh
                      ? `已通过账号中继在线${status.relay.account_email ? ` (${status.relay.account_email})` : ''}，中继仅盲转发密文`
                      : `Connected via account relay${status.relay.account_email ? ` (${status.relay.account_email})` : ''}; relay sees only E2EE ciphertext`)
                    : (zh
                      ? `账号中继状态：${status.relay.state}${status.relay.last_error ? ` (${status.relay.last_error})` : ''}`
                      : `Account relay state: ${status.relay.state}${status.relay.last_error ? ` (${status.relay.last_error})` : ''}`))
                  : (zh
                    ? '登录同一 MIRA Account 的设备跨网自动互联；离线服务器仍可通过下方局域网配对加入'
                    : 'Devices signed into the same MIRA Account auto-connect across networks; offline servers still join via LAN pairing below')}
              </span>
            </div>
            <input
              type="checkbox"
              disabled={busy}
              checked={status.relay ? Boolean(status.relay.auto_join) : true}
              onChange={(e) => void applyConfig({ account_auto_join: e.target.checked })}
              aria-label={zh ? '登录 MIRA 账号自动组网' : 'MIRA Account Auto-Join'}
            />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 cursor-pointer sm:col-span-2">
            <div className="min-w-0">
              <span className="text-xs text-[var(--color-text-primary)] block">
                {zh ? '允许受控远程访问本机 Vault（强制私密对话 + 断网沙箱）' : 'Allow Controlled Remote Vault Access (private + offline sandbox)'}
              </span>
              <span className="text-[10px] text-[var(--color-text-muted)] block">
                {status.offline_sandbox_available === false
                  ? (zh ? '当前主机无可用断网沙箱，Vault 副本分析将被拒绝' : 'No offline OS sandbox available on this host; Vault copy analysis will be blocked')
                  : (zh ? '对端访问本机 Vault 后会自动升级为私密对话，并在本机断网沙箱内隔离执行分析' : 'Peers accessing this Vault auto-upgrade to private and run analysis inside an offline sandbox')}
              </span>
            </div>
            <input
              type="checkbox"
              disabled={busy || !status.allow_inbound_tools}
              checked={Boolean(status.allow_vault_access)}
              onChange={(e) => void applyConfig({ allow_vault_access: e.target.checked })}
              aria-label={zh ? '允许受控远程访问本机 Vault' : 'Allow Controlled Remote Vault Access'}
            />
          </label>
        </div>

        {/* Online peers */}
        <div>
          <p className="text-[11px] font-medium text-[var(--color-text-muted)] mb-1.5">
            {zh
              ? `在线远端节点 (${remotePeers.length})`
              : `Online Remote Peers (${remotePeers.length})`}
          </p>
          {remotePeers.length === 0 ? (
            <p className="text-[11px] text-[var(--color-text-muted)] rounded-md border border-dashed border-[var(--color-border)] px-3 py-2">
              {zh ? '当前没有其他在线节点。' : 'No remote peers connected right now.'}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {remotePeers.map((peer) => (
                <li
                  key={peer.node_id}
                  className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" aria-hidden />
                      <span className="font-medium truncate">{peer.display_name || peer.node_id}</span>
                      <span className="font-mono text-[10px] text-[var(--color-text-muted)] truncate">
                        ({peer.node_id})
                      </span>
                    </div>
                    <span className="text-[10px] text-[var(--color-text-muted)] shrink-0">
                      {peer.capabilities.platform}
                    </span>
                  </div>
                  {peer.capabilities.tools.length > 0 && (
                    <p className="text-[10px] font-mono text-[var(--color-text-muted)] break-words">
                      {peer.capabilities.tools.join(', ')}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Hub pairing & paired nodes (when local hub is running) */}
        {status.hub?.running && (
          <div className="pt-3 border-t border-[var(--color-border)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-[var(--color-text-primary)]">
                  {zh ? '邀请其他机器加入本机 Hub' : 'Pair Another Machine'}
                </p>
                {status.hub.urls && status.hub.urls.length > 0 && (
                  <p className="font-mono text-[10px] text-[var(--color-text-muted)]">
                    {status.hub.urls[0]}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGeneratePair()}
                className="px-3 py-1.5 text-xs rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] hover:bg-[var(--color-bg-hover)] text-[var(--color-text-primary)]"
              >
                {zh ? '生成配对码' : 'Generate Pair Code'}
              </button>
            </div>

            {pairInfo && (
              <div className="rounded-md border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/5 px-3 py-2 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--color-text-muted)]">
                    {zh ? '一次性配对码（5 分钟有效）：' : 'One-time code (5 min):'}
                  </span>
                  <span className="font-mono font-semibold text-sm tracking-wider text-[var(--color-accent)]">
                    {pairInfo.code}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <code className="text-[10px] break-all text-[var(--color-text-secondary)]">
                    {pairInfo.join_command}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(pairInfo.join_command)
                      setCopiedCmd(true)
                    }}
                    className="shrink-0 text-[10px] text-[var(--color-accent)] hover:underline"
                  >
                    {copiedCmd ? (zh ? '已复制' : 'Copied') : (zh ? '复制命令' : 'Copy')}
                  </button>
                </div>
              </div>
            )}

            {pairedNodes.length > 0 && (
              <div>
                <p className="text-[11px] font-medium text-[var(--color-text-muted)] mb-1">
                  {zh ? '已配对节点' : 'Paired Nodes'}
                </p>
                <ul className="space-y-1">
                  {pairedNodes.map((node) => (
                    <li
                      key={node.node_id}
                      className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2.5 py-1.5 text-xs"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={cn(
                            'w-1.5 h-1.5 rounded-full shrink-0',
                            node.online ? 'bg-emerald-400' : 'bg-slate-500',
                          )}
                          aria-hidden
                        />
                        <span className="font-mono truncate">{node.node_id}</span>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRevoke(node.node_id)}
                        className="shrink-0 text-[11px] text-red-400 hover:underline"
                      >
                        {zh ? '吊销' : 'Revoke'}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Join another Hub */}
        <div className="pt-3 border-t border-[var(--color-border)] space-y-2">
          <p className="text-xs font-medium text-[var(--color-text-primary)]">
            {zh ? '加入另一台机器的 Hub' : 'Join Another Hub'}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              value={joinHubUrl}
              onChange={(e) => setJoinHubUrl(e.target.value)}
              placeholder="ws://192.168.1.208:18795/mesh/ws"
              aria-label={zh ? 'Hub 地址' : 'Hub URL'}
              className={inputClass}
            />
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder={zh ? '一次性配对码，如 WNEF-HWA7' : 'Pair code (e.g. WNEF-HWA7)'}
              aria-label={zh ? '配对码' : 'Pair Code'}
              className={inputClass}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <input
                value={joinNodeName}
                onChange={(e) => setJoinNodeName(e.target.value)}
                placeholder={zh ? '本机节点名（可选）' : 'Node ID (optional)'}
                aria-label={zh ? '本机节点名' : 'Node ID'}
                className={cn(inputClass, 'w-40')}
              />
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={joinAllowInbound}
                  onChange={(e) => setJoinAllowInbound(e.target.checked)}
                />
                {zh ? '允许对方调本机工具' : 'Allow inbound'}
              </label>
            </div>
            <button
              type="button"
              disabled={busy || !joinHubUrl.trim() || !joinCode.trim()}
              onClick={() => void handleJoin()}
              className="px-3 py-1.5 text-xs rounded-lg bg-[var(--color-accent)] text-white hover:opacity-90 disabled:opacity-40"
            >
              {zh ? '配对并加入' : 'Pair & Join'}
            </button>
          </div>
        </div>

        {feedback && (
          <p className={cn('text-xs leading-relaxed', feedback.error ? 'text-red-300' : 'text-emerald-400')}>
            {feedback.text}
          </p>
        )}
      </div>
    </fieldset>
  )
}
