import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VaultSection } from './VaultSection'
import { useSettingsStore } from '@/stores/settingsStore'
import type { VaultStatus } from '@/types'

const API = 'http://agent.local/api'
const initialSettings = useSettingsStore.getState()

const status: VaultStatus = {
  paths: ['~/Documents/patients'],
  roots: [
    { path: '/home/u/.mira/vault', default: true, exists: true, readable: true, warnings: [], source: null },
    {
      path: '/home/u/Documents/patients', default: false, exists: true, readable: false,
      warnings: ['macos_privacy', 'icloud'], source: '~/Documents/patients',
    },
  ],
  allowed_roots: [],
  platform: 'darwin',
}

function json(body: unknown, statusCode = 200) {
  return new Response(JSON.stringify(body), { status: statusCode, headers: { 'Content-Type': 'application/json' } })
}

describe('VaultSection', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    useSettingsStore.setState(initialSettings, true)
    useSettingsStore.setState({ language: 'en', deploymentMode: 'localBundle', apiUrl: API })
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists the vault folders with their warnings', async () => {
    fetchMock.mockResolvedValueOnce(json(status))
    render(<VaultSection engine={{ apiUrl: API }} lang="en" />)
    expect(await screen.findByText('/home/u/Documents/patients')).toBeTruthy()
    expect(screen.getByText('Default')).toBeTruthy()
    expect(screen.getByText(/macOS has not given Mira access/)).toBeTruthy()
    expect(screen.getByText(/synced by iCloud/)).toBeTruthy()
    expect(screen.queryByText(/the computer running MIRA Engine/)).toBeNull()
  })

  it('adds and removes folders', async () => {
    const puts: unknown[] = []
    const replies = [
      { ...status, paths: [...status.paths, '/data/notes'] },
      { ...status, paths: [], roots: [status.roots[0]] },
    ]
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === `${API}/status`) return json({})
      if (init?.method === 'PUT') {
        puts.push(JSON.parse(String(init.body)))
        return json(replies[puts.length - 1])
      }
      return json(status)
    })
    render(<VaultSection engine={{ apiUrl: API }} lang="en" />)
    await screen.findByText('/home/u/Documents/patients')

    fireEvent.change(screen.getByLabelText(/Absolute folder path/), { target: { value: '/data/notes' } })
    fireEvent.click(screen.getByText('Add'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toEqual({ paths: ['~/Documents/patients', '/data/notes'] })

    await waitFor(() => expect(screen.getByText('Remove')).toBeEnabled())
    fireEvent.click(screen.getByText('Remove'))
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(puts[1]).toEqual({ paths: ['/data/notes'] })
  })

  it('warns when the engine host has no command sandbox', async () => {
    fetchMock.mockImplementation(async (url: string) => url === `${API}/status`
      ? json({ vault_protection: { complete: false, reason: 'Windows has no command sandbox' } })
      : json(status))
    render(<VaultSection engine={{ apiUrl: API }} lang="en" />)
    expect(await screen.findByText(/Vault protection is incomplete on this platform/)).toBeTruthy()
  })

  it('shows why a folder was refused', async () => {
    fetchMock.mockResolvedValueOnce(json(status))
    render(<VaultSection engine={{ apiUrl: API }} lang="en" />)
    await screen.findByText('/home/u/Documents/patients')
    fetchMock.mockResolvedValueOnce(json({ error: '/: a whole disk or home folder cannot be a vault' }, 400))
    fireEvent.change(screen.getByLabelText(/Absolute folder path/), { target: { value: '/' } })
    fireEvent.click(screen.getByText('Add'))
    expect((await screen.findByRole('alert')).textContent).toContain('whole disk')
  })

  it('says the folders are on the engine host when Mira runs remotely', async () => {
    useSettingsStore.setState({ deploymentMode: 'remoteSsh' })
    fetchMock.mockResolvedValueOnce(json(status))
    render(<VaultSection engine={{ apiUrl: API }} lang="en" />)
    expect(await screen.findByText(/the computer running MIRA Engine/)).toBeTruthy()
    expect(screen.queryByText('Choose…')).toBeNull()
  })

  it('explains unavailability for an engine without a vault', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }))
    render(<VaultSection engine={{ apiUrl: API }} lang="en" />)
    expect(await screen.findByText(/This engine does not support/)).toBeInTheDocument()
  })
})
