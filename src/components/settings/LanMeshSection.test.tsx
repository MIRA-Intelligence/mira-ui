import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LanMeshSection } from './LanMeshSection'
import { useSettingsStore } from '@/stores/settingsStore'

describe('LanMeshSection', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      language: 'en',
      apiUrl: 'http://127.0.0.1:18890/api',
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders nothing on older engines without /api/mesh/status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }))
    const { container } = render(<LanMeshSection lang="en" />)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    expect(container.firstChild).toBeNull()
  })

  it('displays online peers, generates pairing codes, and joins a hub', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/mesh/status')) {
        return new Response(
          JSON.stringify({
            enabled: true,
            node_id: 'laptop-a',
            connected: true,
            state: 'connected',
            hub_url: 'ws://192.168.1.208:18795/mesh/ws',
            allow_inbound_tools: true,
            exposed_tools: ['exec', 'read_file'],
            peer_count: 2,
            remote_peer_count: 1,
            hub: {
              enabled: true,
              running: true,
              hub_id: 'hub-1',
              host: '0.0.0.0',
              port: 18795,
              urls: ['ws://192.168.1.26:18795/mesh/ws'],
            },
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
                node_id: 'macminim1-698b',
                display_name: 'MacMiniM1',
                is_self: false,
                capabilities: {
                  tools: ['exec', 'read_file'],
                  accept_inbound: true,
                  platform: 'Darwin arm64',
                  hostname: 'MacMiniM1',
                  workspace: '/work',
                  sandbox: '',
                  restrict_to_workspace: false,
                  mira_version: '0.5.1',
                  tags: [],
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
      if (url.endsWith('/mesh/nodes')) {
        return new Response(
          JSON.stringify({
            nodes: [{ node_id: 'macminim1-698b', display_name: 'MacMiniM1', paired_at: 1, last_seen: 1, online: true }],
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/mesh/pair') && method === 'POST') {
        return new Response(
          JSON.stringify({
            code: 'ABCD-2345',
            expires_at: 9999999999,
            ttl_s: 300,
            hub_id: 'hub-1',
            urls: ['ws://192.168.1.26:18795/mesh/ws'],
            join_command: 'mira mesh join ws://192.168.1.26:18795/mesh/ws --code ABCD-2345',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/mesh/join') && method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            hub_url: 'ws://192.168.1.208:18795/mesh/ws',
            hub_id: 'hub-remote',
            node_id: 'laptop-a',
            connected: true,
          }),
          { status: 200 },
        )
      }
      return new Response('{}', { status: 200 })
    })

    render(<LanMeshSection lang="en" />)
    expect(await screen.findByText('MacMiniM1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Generate Pair Code' }))
    expect(await screen.findByText('ABCD-2345')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Pair Code'), { target: { value: 'WNEF-HWA7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pair & Join' }))
    expect(await screen.findByText(/Paired and connected/)).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18890/api/mesh/join',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('does not refetch on Hub URL keystrokes or snap back when cleared (PR-17)', async () => {
    let statusCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/mesh/status')) {
        statusCalls += 1
        return new Response(
          JSON.stringify({
            enabled: true,
            node_id: 'laptop-a',
            connected: true,
            state: 'connected',
            hub_url: 'ws://192.168.1.208:18795/mesh/ws',
            allow_inbound_tools: true,
            exposed_tools: ['exec'],
            peer_count: 1,
            remote_peer_count: 0,
            hub: { enabled: false, running: false },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ self_node_id: 'laptop-a', peers: [] }), { status: 200 })
    })

    const { container } = render(<LanMeshSection lang="en" />)
    await waitFor(() => expect(statusCalls).toBe(1))
    const input = container.querySelector<HTMLInputElement>('input[placeholder^="ws://"]')
    expect(input?.value).toBe('ws://192.168.1.208:18795/mesh/ws')

    fireEvent.change(input!, { target: { value: '' } })
    fireEvent.change(input!, { target: { value: 'ws://10.0.0.5:18795/mesh/ws' } })
    expect(input?.value).toBe('ws://10.0.0.5:18795/mesh/ws')
    expect(statusCalls).toBe(1)
  })
})
