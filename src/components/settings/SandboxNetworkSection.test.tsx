import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SandboxNetworkSection } from './SandboxNetworkSection'
import { useSettingsStore } from '@/stores/settingsStore'
import type { SandboxAllowlist } from '@/types'

const API = 'http://agent.local/api'
const initialSettings = useSettingsStore.getState()

const status: SandboxAllowlist = {
  hosts: ['mirror.example.org'],
  admin_hosts: ['repo.hospital.example'],
  preset: ['pypi.org', 'github.com'],
  llm_hosts: ['api.openai.com'],
  network: 'proxy',
  network_choices: ['full', 'proxy', 'none'],
  sandbox: 'seatbelt',
}

function json(body: unknown, statusCode = 200) {
  return new Response(JSON.stringify(body), { status: statusCode, headers: { 'Content-Type': 'application/json' } })
}

describe('SandboxNetworkSection', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    useSettingsStore.setState(initialSettings, true)
    useSettingsStore.setState({ language: 'en', apiUrl: API })
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the user, administrator, preset and blocked hosts', async () => {
    fetchMock.mockResolvedValueOnce(json(status))
    render(<SandboxNetworkSection engine={{ apiUrl: API }} lang="en" />)
    expect(await screen.findByText('mirror.example.org')).toBeTruthy()
    expect(screen.getByText('repo.hospital.example')).toBeTruthy()
    expect(screen.getByText('pypi.org, github.com')).toBeTruthy()
    expect(screen.getByText('api.openai.com')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Allowlist only' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByText(/applies only when the sandbox network/)).toBeNull()
    expect(screen.queryByText(/command sandbox is off/)).toBeNull()
  })

  it('adds and removes hosts and switches the network', async () => {
    const puts: unknown[] = []
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json(status)
      const body = JSON.parse(String(init.body))
      puts.push(body)
      return json({ ...status, ...body })
    })
    render(<SandboxNetworkSection engine={{ apiUrl: API }} lang="en" />)
    const input = await screen.findByLabelText(/Host name/)
    fireEvent.change(input, { target: { value: 'cran.example.org' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('cran.example.org')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove mirror.example.org' }))
    await waitFor(() => expect(screen.queryByText('mirror.example.org')).toBeNull())
    fireEvent.click(screen.getByRole('radio', { name: 'No network' }))
    expect(await screen.findByText(/applies only when the sandbox network/)).toBeTruthy()
    expect(puts).toEqual([
      { hosts: ['mirror.example.org', 'cran.example.org'] },
      { hosts: ['cran.example.org'] },
      { network: 'none' },
    ])
  })

  it('shows the engine refusal and the choices the policy locks', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return json({ error: 'x.org/path: give a host name, not a full address' }, 400)
      return json({ ...status, network_choices: ['proxy', 'none'], sandbox: null })
    })
    render(<SandboxNetworkSection engine={{ apiUrl: API }} lang="en" />)
    const full = await screen.findByRole('radio', { name: 'Full network' })
    expect((full as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/set by your administrator/)).toBeTruthy()
    expect(screen.getByText(/command sandbox is off/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Host name/), { target: { value: 'x.org/path' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/give a host name/)
  })

  it('switches the command sandbox and the ask-outside option', async () => {
    const puts: unknown[] = []
    let current: SandboxAllowlist = {
      ...status, sandbox: null, enabled: false, backend: 'seatbelt', available: true, reason: null,
      locked_by_policy: false, ask_outside: true,
    }
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        puts.push(body)
        if ('enabled' in body) current = { ...current, enabled: body.enabled, sandbox: body.enabled ? 'seatbelt' : null }
        if ('askOutside' in body) current = { ...current, ask_outside: body.askOutside }
      }
      return json(current)
    })
    render(<SandboxNetworkSection engine={{ apiUrl: API }} lang="en" />)
    const sandbox = await screen.findByRole('switch', { name: 'Command sandbox' })
    expect(sandbox.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(/in a sandbox \(seatbelt\)/)).toBeTruthy()
    expect(screen.getByText(/command sandbox is off/)).toBeTruthy()
    expect(screen.queryByRole('switch', { name: /run it outside the sandbox/ })).toBeNull()

    fireEvent.click(sandbox)
    await waitFor(() => expect(sandbox.getAttribute('aria-checked')).toBe('true'))
    expect(screen.queryByText(/command sandbox is off/)).toBeNull()
    const ask = screen.getByRole('switch', { name: /run it outside the sandbox/ })
    expect(ask.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(ask)
    await waitFor(() => expect(ask.getAttribute('aria-checked')).toBe('false'))
    expect(puts).toEqual([{ enabled: true }, { askOutside: false }])
  })

  it('cannot switch a sandbox that is unavailable or set by the administrator', async () => {
    fetchMock.mockResolvedValueOnce(json({
      ...status, sandbox: null, enabled: false, backend: 'bwrap', available: false,
      reason: 'bwrap (bubblewrap) is not installed', locked_by_policy: false, ask_outside: true,
    }))
    const { unmount } = render(<SandboxNetworkSection engine={{ apiUrl: API }} lang="zh" />)
    const sandbox = await screen.findByRole('switch', { name: '命令沙箱' })
    expect((sandbox as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('这台电脑上不可用：bwrap (bubblewrap) is not installed')).toBeTruthy()
    unmount()

    fetchMock.mockResolvedValueOnce(json({
      ...status, enabled: true, backend: 'bwrap', available: true, reason: null, locked_by_policy: true, ask_outside: true,
    }))
    render(<SandboxNetworkSection engine={{ apiUrl: API }} lang="en" />)
    const locked = await screen.findByRole('switch', { name: 'Command sandbox' })
    expect((locked as HTMLButtonElement).disabled).toBe(true)
    expect(locked.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('Set by your administrator.')).toBeTruthy()
    // A sandbox the policy requires is never left, so there is nothing to ask.
    expect(screen.queryByRole('switch', { name: /run it outside the sandbox/ })).toBeNull()
  })

  it('renders nothing on an engine without the endpoint', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }))
    const { container } = render(<SandboxNetworkSection engine={{ apiUrl: API }} lang="en" />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container.innerHTML).toBe('')
  })
})
