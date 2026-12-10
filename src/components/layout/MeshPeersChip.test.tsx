import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MeshPeersChip } from './MeshPeersChip'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAgentStore } from '@/stores/agentStore'

describe('MeshPeersChip', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      language: 'zh',
      apiUrl: 'http://127.0.0.1:18890/api',
      settingsOpen: false,
    })
    useAgentStore.setState({ connected: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('stays hidden when the connected engine returns 404 (no mesh support)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    const { container } = render(<MeshPeersChip />)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    expect(container.firstChild).toBeNull()
  })

  it('shows remote peer count and opens popover with online peers', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/mesh/status')) {
        return new Response(
          JSON.stringify({
            enabled: true,
            node_id: 'laptop-a',
            connected: true,
            state: 'connected',
            hub_url: 'ws://192.168.1.208:18795/mesh/ws',
            allow_inbound_tools: true,
            exposed_tools: ['exec'],
            peer_count: 2,
            remote_peer_count: 1,
            hub: { enabled: false, running: false },
          }),
          { status: 200 },
        )
      }
      if (url.includes('/mesh/peers')) {
        return new Response(
          JSON.stringify({
            self_node_id: 'laptop-a',
            peers: [
              {
                node_id: 'laptop-a',
                display_name: 'Laptop A',
                is_self: true,
                capabilities: {
                  tools: ['exec'],
                  accept_inbound: true,
                  platform: 'Darwin arm64',
                  hostname: 'laptop',
                  workspace: '/tmp',
                  sandbox: '',
                  restrict_to_workspace: false,
                  mira_version: '0.5.1',
                  tags: [],
                  max_transfer_mb: 20,
                },
                connected_at: 1,
                last_seen: 1,
              },
              {
                node_id: 'macminim1-698b',
                display_name: 'MacMiniM1',
                is_self: false,
                capabilities: {
                  tools: ['exec', 'read_file'],
                  accept_inbound: true,
                  platform: 'Darwin arm64',
                  hostname: 'MacMiniM1',
                  workspace: '/Users/cwang/.mira/workspace',
                  sandbox: '',
                  restrict_to_workspace: false,
                  mira_version: '0.5.1',
                  tags: ['mac'],
                  max_transfer_mb: 20,
                },
                connected_at: 1,
                last_seen: 1,
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response('', { status: 404 })
    })

    render(<MeshPeersChip />)
    const chip = await screen.findByTestId('mesh-peers-chip')
    expect(chip.textContent).toContain('1')

    fireEvent.click(chip)
    expect(await screen.findByText('MacMiniM1')).toBeTruthy()
    expect(screen.getByText('macminim1-698b')).toBeTruthy()
    expect(screen.getByText('exec, read_file')).toBeTruthy()
  })

  it('stops 10s polling after receiving 404 from an older engine (PR-17)', async () => {
    vi.useFakeTimers()
    try {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
      render(<MeshPeersChip />)
      await vi.advanceTimersByTimeAsync(10)
      expect(fetchSpy).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(35_000)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
