import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MeshPeersChip } from '@/components/layout/MeshPeersChip'
import { LanMeshSection } from '@/components/settings/LanMeshSection'
import { useAgentStore } from '@/stores/agentStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { MeshStatus } from '@/services/mesh'

const lan = { connected: false, state: 'error', last_error: 'LAN certificate rejected' }
const relay = {
  auto_join: true, signed_in: true, connected: false, state: 'error',
  last_error: 'Relay timeout', url: 'wss://relay.example/ws?token=relay-secret',
}
const offline: MeshStatus = {
  enabled: true, node_id: 'laptop', connected: false, state: 'error', last_error: lan.last_error,
  hub_url: 'wss://alice:hub-secret@host/mesh/ws?token=token-secret',
  allow_inbound_tools: false, exposed_tools: [], peer_count: 0, remote_peer_count: 0,
  hub: { enabled: true, running: true }, lan, relay,
}
const online = { connected: true, state: 'connected' }

afterEach(() => vi.restoreAllMocks())

describe.each(['MeshPeersChip', 'LanMeshSection'])('%s transport status', (component) => {
  const chip = component === 'MeshPeersChip'
  const lanName = chip ? '局域网 Hub' : 'LAN Hub'
  const relayName = chip ? '账号中继' : 'Account Relay'
  const connected = chip ? '已连接' : 'Connected'

  async function show(status: MeshStatus) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      Response.json(String(input).endsWith('/mesh/status') ? status : { peers: [], nodes: [] }),
    )
    if (chip) {
      useSettingsStore.setState({ language: 'zh' })
      useAgentStore.setState({ connected: true })
      render(<MeshPeersChip />)
      fireEvent.click(await screen.findByTestId('mesh-peers-chip'))
    } else {
      render(<LanMeshSection lang="en" />)
    }
    const refresh = await screen.findByRole('button', { name: chip ? '刷新' : 'Refresh' })
    return {
      lanRow: screen.getByText(lanName).parentElement!,
      relayRow: screen.getByText(relayName).parentElement!,
      refresh,
    }
  }

  it('shows LAN failure while Relay is connected and hides sensitive endpoints', async () => {
    const { lanRow, relayRow } = await show({
      ...offline, ...online,
      lan: { ...lan, last_error: `${lan.last_error} at ${offline.hub_url}` },
      relay: { ...relay, ...online },
    })
    expect(lanRow).toHaveTextContent(lan.last_error)
    expect(relayRow).toHaveTextContent(connected)
    expect(document.body).not.toHaveTextContent(relay.last_error)
    expect(document.body.innerHTML).not.toContain('-secret')
    if (chip) expect(screen.getByTestId('mesh-peers-chip').title).toContain(lan.last_error)
  })

  it('shows Relay failure while LAN is connected', async () => {
    const { lanRow, relayRow } = await show({
      ...offline, ...online, last_error: relay.last_error, lan: { ...lan, ...online },
      relay: { ...relay, state: 'reconnecting', last_error: `${relay.last_error} at ${relay.url}` },
    })
    expect(lanRow).toHaveTextContent(connected)
    expect(relayRow).toHaveTextContent(chip ? '重新连接中' : 'Reconnecting')
    expect(relayRow).toHaveTextContent(relay.last_error)
    expect(document.body).not.toHaveTextContent(lan.last_error)
    expect(document.body.innerHTML).not.toContain('-secret')
  })

  it('shows both failures and clears stale errors on refresh after recovery', async () => {
    const status = { ...offline }
    const { lanRow, relayRow, refresh } = await show(status)
    expect(lanRow).toHaveTextContent(lan.last_error)
    expect(relayRow).toHaveTextContent(relay.last_error)
    Object.assign(status, online, { lan: { ...lan, ...online }, relay: { ...relay, ...online } })
    fireEvent.click(refresh)
    await waitFor(() => expect(lanRow).toHaveTextContent(connected))
    expect(relayRow).toHaveTextContent(connected)
    expect(document.body.innerHTML).not.toContain(lan.last_error)
    expect(document.body.innerHTML).not.toContain(relay.last_error)
  })

  it('does not attribute a legacy Relay error to the configured Hub', async () => {
    const { lanRow, relayRow } = await show({ ...offline, lan: undefined, last_error: relay.last_error })
    expect(lanRow).toHaveTextContent(chip ? '未连接' : 'Disconnected')
    expect(lanRow).not.toHaveTextContent(relay.last_error)
    expect(relayRow).toHaveTextContent(relay.last_error)
  })

  it('does not infer a legacy LAN connection from Relay, the Hub URL or a running server', async () => {
    const { lanRow, relayRow } = await show({
      ...offline, ...online, lan: undefined, last_error: '', relay: { ...relay, ...online },
    })
    expect(lanRow).toHaveTextContent(chip ? '状态未知' : 'Unknown')
    expect(relayRow).toHaveTextContent(connected)
  })

  it('preserves a distinct legacy LAN error even when Relay connects', async () => {
    const { lanRow, relayRow } = await show({
      ...offline, ...online, lan: undefined, relay: { ...relay, ...online },
    })
    expect(lanRow).toHaveTextContent(lan.last_error)
    expect(relayRow).toHaveTextContent(connected)
  })

  it('uses the aggregate error for a LAN-only engine without transport fields', async () => {
    const { lanRow, relayRow } = await show({ ...offline, lan: undefined, relay: undefined })
    expect(lanRow).toHaveTextContent(lan.last_error)
    expect(relayRow).not.toHaveTextContent(lan.last_error)
  })
})
