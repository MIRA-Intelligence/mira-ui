import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { IDLE_REMOTE_SSH_STATUS, tunnelEndpoints } from '@/services/remoteSsh'
import { useRemoteSshStore } from '@/stores/remoteSshStore'
import { useTeamServerStore } from '@/stores/teamServerStore'
import { EnginePrivacySettings } from './EnginePrivacySettings'

const apiA = 'http://engine-a.local/api'
const apiB = 'http://engine-b.local/api'
const initial = useSettingsStore.getState()

function facts(text: string) {
  return Response.json({ content: '', facts: [text] })
}

afterEach(() => {
  useSettingsStore.setState(initial, true)
  useRemoteSshStore.getState().setStatus(IDLE_REMOTE_SSH_STATUS)
  useTeamServerStore.getState().reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('clears the old engine facts, cancels its pending promotion and uses the new endpoint', async () => {
  useSettingsStore.setState({ apiUrl: apiA })
  let finishFirstPromotion!: (value: Response) => void
  const pending = new Promise<Response>((resolve) => { finishFirstPromotion = resolve })
  const requests = vi.fn(async (url: string) => {
    if (url === apiA + '/private-memory') return facts('Fact on A')
    if (url === apiA + '/private-memory/promote') return pending
    if (url === apiB + '/private-memory') return facts('Fact on B')
    if (url === apiB + '/private-memory/promote') return facts('Updated B')
    return new Response(null, { status: 404 })
  })
  const fetchMock = vi.fn((url: string, _options?: RequestInit) => requests(url))
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  render(<EnginePrivacySettings lang="en" page="privacy" />)
  await screen.findByText('Fact on A')
  fireEvent.click(screen.getByRole('button', { name: 'Move to shared memory' }))
  const first = fetchMock.mock.calls.find(([url]) => url === apiA + '/private-memory/promote')
  expect(first?.[1]?.signal?.aborted).toBe(false)

  act(() => useSettingsStore.setState({ apiUrl: apiB }))
  expect(screen.queryByText('Fact on A')).toBeNull()
  expect(first?.[1]?.signal?.aborted).toBe(true)
  await screen.findByText('Fact on B')
  await act(async () => { finishFirstPromotion(facts('Stale response from A')) })
  expect(screen.queryByText('Stale response from A')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Move to shared memory' }))
  await screen.findByText('Updated B')
  const second = fetchMock.mock.calls.filter(([url]) => url === apiB + '/private-memory/promote')
  expect(second.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([{ text: 'Fact on B' }])
})

it('discards a pending directory selection after changing engine', async () => {
  useSettingsStore.setState({ apiUrl: apiA, deploymentMode: 'localBundle' })
  let finishSelection!: (path: string) => void
  const selectDirectory = vi.fn(() => new Promise<string>((resolve) => { finishSelection = resolve }))
  vi.stubGlobal('electronAPI', { selectDirectory })
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith('/vault')) {
      return Response.json({ paths: [], roots: [], allowed_roots: [], platform: 'darwin' })
    }
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<EnginePrivacySettings lang="en" page="vault" />)
  fireEvent.click(await screen.findByRole('button', { name: /Choose/ }))
  expect(selectDirectory).toHaveBeenCalledOnce()

  act(() => useSettingsStore.setState({ apiUrl: apiB, deploymentMode: 'remoteManual' }))
  await screen.findByText(/the computer running MIRA Engine/)
  await act(async () => { finishSelection('/synthetic/notes') })
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toEqual([])
})

it('waits for the selected SSH host to own the forwarded address before showing its controls', async () => {
  const port = 40123
  const { apiUrl } = tunnelEndpoints(port)
  useSettingsStore.setState({ deploymentMode: 'remoteSsh', sshHost: 'first', apiUrl, sshManuallyDisconnected: false })
  const first = { ...IDLE_REMOTE_SSH_STATUS, phase: 'connected' as const, host: 'first', localPort: port }
  const remote = useRemoteSshStore.getState()
  remote.setStatus(first)
  let owner = 'first'
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/private-memory')
    ? facts(owner) : new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', fetchMock)
  render(<EnginePrivacySettings lang="en" page="privacy" />)
  await screen.findByText('first')
  const initialCount = fetchMock.mock.calls.length
  const signal = fetchMock.mock.calls[0][1]?.signal

  act(() => useSettingsStore.setState({ sshHost: 'second' }))
  expect(signal?.aborted).toBe(true)
  expect(screen.queryByText('first')).toBeNull()
  act(() => remote.setStatus({ ...first, host: 'second', phase: 'connecting' }))
  act(() => remote.setStatus({ ...first, host: 'second', localPort: port + 1 }))
  expect(fetchMock).toHaveBeenCalledTimes(initialCount)
  owner = 'second'
  act(() => remote.setStatus({ ...first, host: 'second' }))
  await screen.findByText('second')
  act(() => useSettingsStore.setState({ sshManuallyDisconnected: true }))
  expect(screen.queryByText('second')).toBeNull()
})

it('requires a matching signed-in Team Server account and reloads after the account changes', async () => {
  const origin = 'https://team.example'
  useSettingsStore.setState({ deploymentMode: 'teamServer', apiUrl: origin + '/api', serverUrl: origin })
  const session = useTeamServerStore.getState()
  const alice = { name: 'alice', displayName: 'Alice', roles: ['user'] }
  session.setSignedIn('https://other.example', alice, true)
  const fetchMock = vi.fn(async (url: string) => url.endsWith('/private-memory')
    ? facts(useTeamServerStore.getState().user!.name) : new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', fetchMock)
  render(<EnginePrivacySettings lang="en" page="privacy" />)
  expect(fetchMock).not.toHaveBeenCalled()
  act(() => session.setSignedIn(origin, alice, true))
  await screen.findByText('alice')
  act(() => session.setSignedOut(origin))
  expect(screen.queryByText('alice')).toBeNull()
  act(() => session.setSignedIn(origin, { ...alice, name: 'bob' }, true))
  await screen.findByText('bob')
})
