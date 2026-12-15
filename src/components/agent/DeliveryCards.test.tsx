import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPanel } from './AgentPanel'
import { LogEntry } from './LogEntry'
import { t } from '@/i18n'
import * as api from '@/services/api'
import type { DeliveryAttachment } from '@/services/deliveries'
import { installEngineAuth } from '@/services/engineAuth'
import type { McpBundleJob, McpBundlePlan } from '@/services/mcp'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useMcpStore } from '@/stores/mcpStore'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { LogEntry as Entry } from '@/types'

const apiUrl = 'https://engine.example/api'
const sessionId = 'chat-a b/问?'
const bundle: DeliveryAttachment = {
  id: 'ab'.repeat(16), name: 'stats.zip', path: 'dist/stats.zip', kind: 'mcp_bundle',
  size: 2048, sha256: '1a'.repeat(32), verification: 'verified', python: '3.12',
}
const url = `${apiUrl}/sessions/${encodeURIComponent(sessionId)}/attachments/${bundle.id}`
const plan: McpBundlePlan = {
  token: 'plan-1', name: 'stats', entry: 'server.py', entry_candidates: ['server.py'],
  python: '3.12', requirements: 'requirements.txt', env: {}, inputs: [], tool_timeout: 60,
  source: 'manifest', skipped_entries: 0,
}
const installed: McpBundleJob = {
  id: 'job-1', name: 'stats', state: 'succeeded', log: ['Installed'], error: '',
  overview: { servers: [], catalog: [], locked: false },
  test: { ok: false, tools: [], error: 'probe timed out' },
}

function reply(metadata: Entry['metadata'] = { attachments: [bundle] }): Entry {
  return { id: 'reply-1', timestamp: '2026-10-01T10:00:00Z', type: 'response', content: 'Here is the result.', metadata }
}

function delayed() {
  let resolve!: (response: Response) => void
  const response = new Promise<Response>((done) => { resolve = done })
  return { response, resolve }
}

const initialSettings = useSettingsStore.getState()
const initialMcp = useMcpStore.getState()
const initialAgent = useAgentStore.getState()
const initialChat = useChatStore.getState()
const initialProject = useProjectStore.getState()
const request = vi.fn<typeof fetch>()
let disposeAuth: (() => void) | undefined

beforeEach(() => {
  useSettingsStore.setState({
    ...initialSettings, apiUrl, deploymentMode: 'remoteManual', language: 'en',
    engineTokens: { 'https://engine.example': 'test-token' },
  }, true)
  useMcpStore.setState(initialMcp, true)
  useAgentStore.setState(initialAgent, true)
  vi.stubGlobal('fetch', request.mockReset())
})

afterEach(() => {
  disposeAuth?.()
  disposeAuth = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useChatStore.setState(initialChat, true)
  useProjectStore.setState(initialProject, true)
})

describe('assistant file deliveries', () => {
  it('ignores prose, legacy media, missing chat context, non-assistant and invalid metadata', () => {
    const response = reply({ media: ['dist/stats.zip'], attachment: bundle })
    response.content = '[stats.zip](https://example.com/stats.zip) · MCP verified'
    const { rerender } = render(<LogEntry entry={response} sessionId={sessionId} />)
    expect(screen.getByText('stats.zip')).toBeInTheDocument()
    rerender(<LogEntry entry={reply()} />)
    for (const metadata of [
      { _user: true, attachments: [bundle] }, { speaker: 'user', attachments: [bundle] },
      { attachments: bundle },
      { attachments: [
        null, 'dist/stats.zip', { id: bundle.id }, { ...bundle, id: 'A'.repeat(32) },
        { ...bundle, sha256: 'bad' }, { ...bundle, path: '../stats.zip' }, { ...bundle, name: 'dir/stats.zip' },
        { ...bundle, path: 'https://example.com/file' }, { ...bundle, size: -1 }, { ...bundle, kind: 'zip' },
        { ...bundle, verification: 'trusted' }, { ...bundle, python: {} },
      ] },
    ]) rerender(<LogEntry entry={reply(metadata)} sessionId={sessionId} />)
    rerender(<LogEntry entry={{ ...reply(), type: 'error' }} sessionId={sessionId} />)
    expect(screen.queryByTestId('delivery-card')).not.toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    ['unverified', 'Unverified', true],
    ['pending', 'Verification pending', true],
    ['failed', 'Verification failed', true],
    ['missing', 'File missing', false],
    ['changed', 'File changed', false],
  ] as const)('gates a historically verified MCP on a fresh %s result', async (verification, statusLabel, downloadable) => {
    request.mockResolvedValueOnce(Response.json({ ...bundle, verification }))
    render(<LogEntry entry={reply()} sessionId={sessionId} />)
    expect(screen.getByTestId('delivery-download')).toBeDisabled()
    expect(screen.queryByTestId('delivery-review')).toBeNull()
    expect(await screen.findByText(statusLabel)).toBeInTheDocument()
    expect(screen.queryByTestId('delivery-review')).toBeNull()
    expect(screen.getByTestId('delivery-download')).toHaveProperty('disabled', !downloadable)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('downloads a generic file through engine auth using only the chat and ID', async () => {
    const file = { ...bundle, kind: 'file', session_id: 'other', url: 'https://example.com/forged' }
    const download = delayed()
    request.mockResolvedValueOnce(Response.json(file)).mockReturnValueOnce(download.response)
    disposeAuth = installEngineAuth(vi.fn())
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:download'
      static revokeObjectURL = revoke
    })
    render(<LogEntry entry={reply({ attachments: [file, file] })} sessionId={sessionId} />)
    await screen.findByText('Verified')
    expect(screen.getByTestId('delivery-card')).toHaveTextContent('dist/stats.zip')
    expect(screen.getByTestId('delivery-card')).toHaveTextContent('2.0 KB')
    expect(screen.queryByTestId('delivery-review')).toBeNull()
    const button = screen.getByTestId('delivery-download')
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button).toBeDisabled()
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(request.mock.calls.map(([path]) => path)).toEqual([url, `${url}?download=1`])
    for (const [, init] of request.mock.calls) {
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-token')
    }
    vi.useFakeTimers()
    await act(async () => download.resolve(new Response('data')))
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.contexts[0]).toMatchObject({ download: 'stats.zip', href: 'blob:download' })
    vi.advanceTimersByTime(1000)
    expect(revoke).toHaveBeenCalledWith('blob:download')
  })

  it('fails closed on a missing endpoint, malformed response or different file, and allows retry', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ...bundle, id: '0'.repeat(32) }))
      .mockResolvedValueOnce(Response.json({ ...bundle, sha256: '0'.repeat(64) }))
    render(<LogEntry entry={reply()} sessionId={sessionId} />)
    for (let i = 0; i < 2; i++) {
      await screen.findByText('Could not check this file.')
      expect(screen.getByTestId('delivery-download')).toBeDisabled()
      fireEvent.click(screen.getByText('Check again'))
    }
    await screen.findByText('File changed')
    expect(screen.queryByTestId('delivery-review')).toBeNull()
    expect(screen.getByText('Here is the result.')).toBeInTheDocument()
  })

  it('does not let identical empty prose erase a distinct live attachment during history hydration', () => {
    const store = useAgentStore.getState()
    const live = { ...reply(), content: '' }
    const history = { ...live, id: 'earlier', metadata: { attachments: [{ ...bundle, id: 'd'.repeat(32) }] } }
    store.addLog(sessionId, live)
    store.hydrateLogs(sessionId, [history])
    store.hydrateLogs(sessionId, [history])
    expect(useAgentStore.getState().logsByProject[sessionId]).toEqual([history, live])
  })

  it('ignores history arriving from a previous engine even if the chat ID is reused', async () => {
    useChatStore.setState({ activeChatId: sessionId })
    useProjectStore.setState({ appMode: 'normal' })
    let resolve!: (items: Entry[]) => void
    const history = vi.spyOn(api, 'fetchSessionHistory')
      .mockReturnValueOnce(new Promise<Entry[]>((done) => { resolve = done }))
      .mockResolvedValue([])
    request.mockImplementation(async () => Response.json({}))
    render(<AgentPanel />)
    expect(history).toHaveBeenCalledTimes(1)
    act(() => useSettingsStore.setState({ apiUrl: 'https://other.example/api' }))
    expect(history).toHaveBeenCalledTimes(2)
    await act(async () => resolve([reply()]))
    expect(screen.queryByTestId('delivery-card')).toBeNull()
    expect(request.mock.calls.some(([path]) => String(path).includes('/attachments/'))).toBe(false)
  })

  it('deduplicates Team history and live replays and only checks again when the writer ends', async () => {
    const meta = { speaker: 'supervisor', attachments: [bundle, bundle] }
    useChatStore.setState({ activeChatId: sessionId })
    useProjectStore.setState({ appMode: 'normal' })
    useSettingsStore.setState({ language: 'zh' })
    const store = useAgentStore.getState()
    store.markSessionPending(sessionId, 't1')
    vi.spyOn(api, 'fetchSessionHistory').mockResolvedValue([reply(meta)])
    const check = vi.fn().mockResolvedValueOnce(Response.json({ ...bundle, verification: 'pending' }))
      .mockResolvedValueOnce(Response.json(bundle))
    request.mockImplementation(async (path) => path === url ? check() : Response.json({}))
    render(<AgentPanel />)
    await screen.findByText('等待验证')
    act(() => {
      store.handleWsMessage({ type: 'response', session_id: sessionId, metadata: meta, content: 'Replay' })
      store.markSessionIdle(sessionId)
    })
    await screen.findByText('检查并安装')
    expect(screen.getAllByTestId('delivery-card')).toHaveLength(1)
    expect(within(screen.getAllByTestId('team-bubble-supervisor')[0]).getByTestId('delivery-card')).toBeInTheDocument()
    act(() => store.markSessionPending(sessionId, 't2'))
    act(() => store.markSessionIdle(sessionId))
    expect(check).toHaveBeenCalledTimes(2)
    expect(request.mock.calls.some(([path]) => String(path).includes('/mcp/'))).toBe(false)
  })

  it('keeps the final stream delivery and ignores a late status from before the writer ended', async () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({ type: 'turn_started', session_id: sessionId, content: '', metadata: { turn_id: 't1' } })
    store.handleWsMessage({ type: 'stream_delta', session_id: sessionId, content: 'Result' })
    store.handleWsMessage({ type: 'stream_end', session_id: sessionId, content: '', metadata: { attachments: [bundle] } })
    const first = delayed()
    request.mockReturnValueOnce(first.response).mockResolvedValueOnce(Response.json({ ...bundle, verification: 'missing' }))
    render(<LogEntry entry={useAgentStore.getState().logsByProject[sessionId][0]} sessionId={sessionId} />)
    act(() => store.markSessionIdle(sessionId))
    await screen.findByText('File missing')
    await act(async () => first.resolve(Response.json(bundle)))
    expect(screen.queryByTestId('delivery-review')).toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('rechecks pending history after late turn sync and a queued writer handover', async () => {
    request.mockResolvedValueOnce(Response.json({ ...bundle, verification: 'pending' }))
      .mockResolvedValueOnce(Response.json(bundle))
    render(<LogEntry entry={reply()} sessionId={sessionId} />)
    await screen.findByText('Verification pending')
    const store = useAgentStore.getState()
    act(() => store.syncActiveTurns(sessionId, [{ turn_id: 'first', workflow_run_id: null }]))
    act(() => store.syncActiveTurns(sessionId, [{ turn_id: 'second', workflow_run_id: null }]))
    await screen.findByText('Workflow verified')
    act(() => store.markSessionIdle(sessionId))
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('MCP shortcut', () => {
  it('reattaches only a job supplied by a fresh check on reload, without staging or installing', async () => {
    const id = 'e'.repeat(16)
    request.mockResolvedValueOnce(Response.json({ ...bundle, install_job_id: id }))
      .mockResolvedValueOnce(Response.json({ ...installed, id }))
    render(<LogEntry entry={reply({ attachments: [{ ...bundle, install_job_id: 'd'.repeat(16) }] })} sessionId={sessionId} />)
    expect(await screen.findByText('Installed stats.')).toBeInTheDocument()
    expect(screen.queryByTestId('delivery-review')).toBeNull()
    expect(screen.queryByTestId('delivery-install')).toBeNull()
    expect(request.mock.calls.map(([path]) => path)).toEqual([url, `${apiUrl}/mcp/bundles/jobs/${id}`])
    expect(request.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('withdraws the verified badge and shortcut if the original changed after review', async () => {
    request.mockResolvedValueOnce(Response.json(bundle))
      .mockResolvedValueOnce(Response.json(plan))
      .mockResolvedValueOnce(Response.json({ error: 'stale' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ ...bundle, verification: 'changed' }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
    render(<LogEntry entry={reply()} sessionId={sessionId} />)
    fireEvent.click(await screen.findByTestId('delivery-review'))
    fireEvent.click(await screen.findByTestId('delivery-install'))
    expect(await screen.findByText('File changed')).toBeInTheDocument()
    expect(screen.queryByText('Workflow verified')).toBeNull()
    expect(screen.queryByTestId('delivery-install')).toBeNull()
    expect(screen.getByTestId('delivery-download')).toBeDisabled()
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2)
  })

  it('inspects only by explicit click and requires separate informed confirmation, even if the probe later fails', async () => {
    const read = delayed()
    const install = delayed()
    request.mockResolvedValueOnce(Response.json(bundle)).mockReturnValueOnce(read.response).mockReturnValueOnce(install.response)
    render(<LogEntry entry={reply()} sessionId={sessionId} />)
    const review = await screen.findByRole('button', { name: 'Review & install' })
    expect(request).toHaveBeenCalledTimes(1)
    fireEvent.click(review)
    fireEvent.click(review)
    expect(review).toBeDisabled()
    expect(request).toHaveBeenLastCalledWith(`${apiUrl}/mcp/bundles`, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ attachment: { session_id: sessionId, id: bundle.id } }),
    }))
    await act(async () => read.resolve(Response.json(plan)))
    expect(screen.getByText(t('mcpBundleTrust', 'en'))).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('stats')
    expect(screen.queryByLabelText('ZIP file')).toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
    const confirm = screen.getByTestId('delivery-install')
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(confirm).toBeDisabled()
    expect(request).toHaveBeenCalledTimes(3)
    expect(request).toHaveBeenLastCalledWith(`${apiUrl}/mcp/bundles/plan-1/install`, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'stats', entry: 'server.py', env: {} }),
    }))
    await act(async () => install.resolve(Response.json(installed)))
    expect(screen.getByText('Installed stats.')).toBeInTheDocument()
    expect(screen.getByText(/Connection test failed.*probe timed out/)).toBeInTheDocument()
    expect(screen.queryByText('Install failed')).toBeNull()
    expect(useMcpStore.getState().tests.stats).toEqual(installed.test)
  })

  it('reports inspection errors locally and discards an abandoned plan without installing', async () => {
    request.mockResolvedValueOnce(Response.json(bundle))
      .mockResolvedValueOnce(Response.json({ error: 'not a bundle' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json(plan)).mockResolvedValueOnce(Response.json({ ok: true }))
    render(<LogEntry entry={reply()} sessionId={sessionId} />)
    fireEvent.click(await screen.findByTestId('delivery-review'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not inspect the bundle. not a bundle')
    expect(screen.queryByTestId('delivery-install')).toBeNull()
    expect(useMcpStore.getState().error).toBeNull()
    fireEvent.click(screen.getByTestId('delivery-review'))
    fireEvent.click(await screen.findByText('Back'))
    expect(request).toHaveBeenLastCalledWith(`${apiUrl}/mcp/bundles/plan-1`, expect.objectContaining({ method: 'DELETE' }))
    expect(screen.queryByTestId('delivery-install')).toBeNull()
  })

  it.each(['check', 'inspect', 'review', 'install'])('invalidates the old engine during %s without sending its token to the new engine', async (phase) => {
    const late = delayed()
    const other = 'https://other.example/api'
    request.mockImplementation(async (path) => {
      if (String(path).startsWith(other)) return Response.json({ ...bundle, verification: 'unverified' })
      if (path === url) return phase === 'check' ? late.response : Response.json(bundle)
      if (path === `${apiUrl}/mcp/bundles`) return phase === 'inspect' ? late.response : Response.json(plan)
      return late.response
    })
    render(<LogEntry entry={reply()} sessionId={sessionId} />)
    if (phase !== 'check') fireEvent.click(await screen.findByTestId('delivery-review'))
    if (phase === 'review' || phase === 'install') {
      const confirm = await screen.findByTestId('delivery-install')
      if (phase === 'install') fireEvent.click(confirm)
    }
    const signal = request.mock.calls.at(-1)?.[1]?.signal
    act(() => useSettingsStore.setState({ apiUrl: other }))
    await screen.findByText('Unverified')
    expect(signal?.aborted).toBe(true)
    await act(async () => late.resolve(Response.json(phase === 'check' ? bundle : phase === 'inspect' ? plan : installed)))
    expect(screen.queryByTestId('delivery-install')).toBeNull()
    expect(screen.queryByTestId('delivery-review')).toBeNull()
    expect(useMcpStore.getState().tests.stats).toBeUndefined()
    const sentToOther = request.mock.calls.filter(([path]) => String(path).startsWith(other))
    expect(sentToOther.map(([path]) => path)).toEqual([url.replace(apiUrl, other)])
  })

  it('isolates an unexpected plan render failure from the transcript', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    request.mockResolvedValueOnce(Response.json(bundle)).mockResolvedValueOnce(Response.json({ ...plan, inputs: null }))
    render(<LogEntry entry={reply()} sessionId={sessionId} />)
    fireEvent.click(await screen.findByTestId('delivery-review'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check this file.')
    expect(screen.getByText('Here is the result.')).toBeInTheDocument()
  })
})
