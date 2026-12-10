import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SendLogChip, payloadMessages } from './SendLogChip'
import { StatusBar, dataTermsLabel } from './StatusBar'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useProjectStore } from '@/stores/projectStore'
import type { DataTerms, RuntimeConfigPayload } from '@/services/runtimeConfig'
import type { SendLogRecord } from '@/types'

const API = 'http://agent.local/api'
const initialSettings = useSettingsStore.getState()

const llm: SendLogRecord = {
  id: 'r1', time: '2026-11-30T10:00:00+08:00', kind: 'llm', session: 'ui:c1', chat_id: 'c1',
  sensitivity: 'sensitive', provider: 'anthropic', model: 'claude-sonnet', endpoint: 'api.anthropic.com',
  messages: 3, characters: 1200, images: 1, tools: 5, sha256: 'abc', has_payload: true,
}
const blocked: SendLogRecord = {
  id: 'r2', time: '2026-11-30T10:01:00+08:00', kind: 'tool', session: 'ui:c1', chat_id: 'c1',
  sensitivity: 'sensitive', tool: 'web_search', target: 'api.search.example', decision: 'deny',
  reason: 'the user did not allow it', has_payload: true,
}
const normal: SendLogRecord = { ...llm, id: 'r3', sensitivity: 'normal', has_payload: false }

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('SendLogChip', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    useSettingsStore.setState(initialSettings, true)
    useSettingsStore.setState({ language: 'en', deploymentMode: 'remoteManual', apiUrl: API })
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('loads the conversation log only when opened, and shows what was sent', async () => {
    fetchMock.mockResolvedValueOnce(json({ records: [llm, blocked], total: 2, next_offset: null }))
    render(<SendLogChip sessionId="chat:a/b" />)
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Send log' }))
    expect(await screen.findByText('anthropic · claude-sonnet')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(`${API}/sessions/chat%3Aa%2Fb/send-log?offset=0`)
    expect(screen.getByText('web_search → api.search.example')).toBeInTheDocument()
    expect(screen.getByText('Blocked')).toBeInTheDocument()
    expect(screen.getByText(/3 messages · 1200 characters · 1 images/)).toBeInTheDocument()

    fetchMock.mockResolvedValueOnce(json({ ...llm, payload: { messages: [{ role: 'user', content: '患者 张三' }] } }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Show what was sent' })[0])
    const view = await screen.findByTestId('send-log-payload')
    expect(view.textContent).toContain('患者 张三')
    fireEvent.click(screen.getByRole('button', { name: 'Show raw request' }))
    expect(screen.getByTestId('send-log-payload').textContent).toContain('"role": "user"')
    expect(fetchMock).toHaveBeenLastCalledWith(`${API}/sessions/chat%3Aa%2Fb/send-log/r1`)
  })

  it('links to the data-boundary page in the reader\'s language', async () => {
    fetchMock.mockResolvedValueOnce(json({ records: [], total: 0, next_offset: null }))
    useSettingsStore.setState({ language: 'zh' })
    render(<SendLogChip sessionId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: '发送记录' }))
    const link = await screen.findByRole('link', { name: '什么会离开你的电脑、什么不会' })
    expect(link.getAttribute('href')).toMatch(/docs\/data-boundary\/doctors\.zh\.md$/)
  })

  it('says a normal conversation keeps no content', async () => {
    fetchMock.mockResolvedValueOnce(json({ records: [normal], total: 1, next_offset: null }))
    render(<SendLogChip sessionId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send log' }))
    expect(await screen.findByText(/only the size and a fingerprint are kept/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show what was sent' })).toBeNull()
  })

  it('pages, and tells an old engine apart from a failure', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ records: [llm], total: 2, next_offset: 1 }))
      .mockResolvedValueOnce(json({ records: [blocked], total: 2, next_offset: null }))
    render(<SendLogChip sessionId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send log' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('web_search → api.search.example')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenLastCalledWith(`${API}/sessions/c1/send-log?offset=1`)
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('reports an engine without a send log', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'nope' }, 404))
    render(<SendLogChip sessionId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send log' }))
    expect(await screen.findByText(/does not keep a send log yet/)).toBeInTheDocument()
  })

  it('exports this conversation as a file', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ records: [], total: 0, next_offset: null }))
      .mockResolvedValueOnce(new Response('id,time\n', { status: 200 }))
    const createObjectURL = vi.fn(() => 'blob:x')
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(<SendLogChip sessionId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send log' }))
    await screen.findByText('Nothing sent yet.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export CSV' })) })
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(createObjectURL).toHaveBeenCalled()
    expect(fetchMock).toHaveBeenLastCalledWith(`${API}/send-log/export?format=csv&session=c1`)
    click.mockRestore()
  })

  it('closes on Escape', async () => {
    fetchMock.mockResolvedValueOnce(json({ records: [], total: 0, next_offset: null }))
    render(<SendLogChip sessionId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Send log' }))
    await screen.findByRole('dialog')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('payloadMessages', () => {
  it('reads chat completions, with the system prompt first and tool calls spelled out', () => {
    expect(payloadMessages({
      messages: [
        { role: 'system', content: 'You are Mira.' },
        { role: 'user', content: [{ type: 'text', text: '患者 张三' }, { type: 'image_url', image_url: { url: '[image, 10 bytes]' } }] },
        { role: 'assistant', content: null, tool_calls: [{ function: { name: 'web_search', arguments: '{"q":"x"}' } }] },
        { role: 'tool', content: 'result' },
      ],
    })).toEqual([
      { role: 'system', text: 'You are Mira.' },
      { role: 'user', text: '患者 张三\n[image, 10 bytes]' },
      { role: 'assistant', text: '→ web_search({"q":"x"})' },
      { role: 'tool', text: 'result' },
    ])
  })

  it('reads Responses / Codex input and Anthropic system blocks', () => {
    expect(payloadMessages({
      instructions: 'be brief',
      input: [
        { role: 'user', content: [{ type: 'input_text', text: '病历' }] },
        { type: 'function_call', name: 'read_file', arguments: '{}' },
        { type: 'function_call_output', output: 'file text' },
      ],
    })).toEqual([
      { role: 'system', text: 'be brief' },
      { role: 'user', text: '病历' },
      { role: 'assistant', text: '→ read_file({})' },
      { role: 'tool', text: 'file text' },
    ])
    expect(payloadMessages({ system: [{ type: 'text', text: 'sys' }], messages: [] })).toEqual([{ role: 'system', text: 'sys' }])
    expect(payloadMessages({ summary: 'a query' })).toEqual([])
  })
})

describe('data terms badge', () => {
  const terms = (overrides: Partial<DataTerms>): DataTerms => ({
    provider: 'anthropic', training: 'no', retention_days: 30, note: '', source: '', origin: 'builtin', ...overrides,
  })

  it('labels each kind of terms', () => {
    expect(dataTermsLabel(terms({}), 'en')).toBe('No training · kept 30 days')
    expect(dataTermsLabel(terms({ retention_days: 0 }), 'zh')).toBe('不用于训练 · 不保留')
    expect(dataTermsLabel(terms({ retention_days: null }), 'en')).toBe('No training')
    expect(dataTermsLabel(terms({ training: 'local' }), 'zh')).toBe('本地 · 不出内网')
    expect(dataTermsLabel(terms({ training: 'depends' }), 'en')).toBe('Terms depend on your plan')
    expect(dataTermsLabel(terms({ training: 'unknown' }), 'zh')).toBe('条款未知')
    expect(dataTermsLabel(terms({ training: 'yes' }), 'en')).toBe('May be used for training')
  })

  it('shows flat shield icon tones: amber for unknown/depends, rose for yes, emerald for no/local', () => {
    useSettingsStore.setState(initialSettings, true)
    useSettingsStore.setState({
      language: 'en', deploymentMode: 'localBundle', engineStatus: 'compatible', localEnginePhase: 'ready',
      runtimeConfig: {
        runtime: { provider: 'deepseek', model: 'deepseek-chat', data_terms: terms({ provider: 'deepseek', training: 'unknown', retention_days: null }) },
      } as unknown as RuntimeConfigPayload,
    })
    useAgentStore.setState({ connected: true })
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: null })
    const { rerender } = render(<StatusBar />)
    const badge = screen.getByTestId('data-terms-badge')
    expect(badge).toHaveAttribute('aria-label', 'Terms unknown')
    expect(badge).toHaveAttribute('data-terms-tone', 'warn')
    expect(badge.className).toContain('amber')
    expect(badge.textContent).toBe('')

    useSettingsStore.setState({
      runtimeConfig: {
        runtime: { provider: 'deepseek', model: 'deepseek-chat', data_terms: terms({ provider: 'deepseek', training: 'yes', retention_days: null }) },
      } as unknown as RuntimeConfigPayload,
    })
    rerender(<StatusBar />)
    const dangerBadge = screen.getByTestId('data-terms-badge')
    expect(dangerBadge).toHaveAttribute('data-terms-tone', 'danger')
    expect(dangerBadge.className).toContain('rose')
  })

  it('shows no badge for an engine that does not report terms', () => {
    useSettingsStore.setState(initialSettings, true)
    useSettingsStore.setState({
      language: 'en', deploymentMode: 'localBundle', engineStatus: 'compatible', localEnginePhase: 'ready',
      runtimeConfig: { runtime: { provider: 'openai', model: 'gpt-x' } } as unknown as RuntimeConfigPayload,
    })
    render(<StatusBar />)
    expect(screen.getByText('gpt-x')).toBeInTheDocument()
    expect(screen.queryByTestId('data-terms-badge')).toBeNull()
  })

  it('opens a popover directly above the green shield icon with clause details and clickable official https source', () => {
    useSettingsStore.setState(initialSettings, true)
    useSettingsStore.setState({
      language: 'zh', deploymentMode: 'localBundle', engineStatus: 'compatible', localEnginePhase: 'ready',
      runtimeConfig: {
        runtime: {
          provider: 'volcengine',
          model: 'doubao-seed-2.0',
          data_terms: terms({
            provider: 'volcengine',
            provider_name: 'VolcEngine Ark (火山方舟)',
            training: 'no',
            retention_days: 0,
            note: 'No training without separate consent.',
            note_zh: '火山方舟专用条款第 3.7.7 条承诺未经单独同意不用于模型训练；默认零留存。',
            source: 'https://ark.volcengine.com/region:cn-beijing/docs/volcengine-ark-platform-terms',
            verified_at: '2026-12',
            origin: 'builtin',
          }),
        },
      } as unknown as RuntimeConfigPayload,
    })
    useAgentStore.setState({ connected: true })
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: null })
    render(<StatusBar />)

    const badge = screen.getByTestId('data-terms-badge')
    expect(badge).toHaveAttribute('aria-label', '不用于训练 · 不保留')
    expect(badge).toHaveAttribute('data-terms-tone', 'safe')
    expect(badge.className).toContain('emerald')
    expect(screen.queryByTestId('data-terms-popover')).toBeNull()

    fireEvent.click(badge)
    const popover = screen.getByTestId('data-terms-popover')
    expect(popover).toHaveTextContent('不用于训练 · 不保留')
    expect(popover).toHaveTextContent('火山方舟专用条款第 3.7.7 条')
    expect(popover).toHaveTextContent('2026-12')

    const link = screen.getByTestId('data-terms-source-link') as HTMLAnchorElement
    expect(link.href).toBe('https://ark.volcengine.com/region:cn-beijing/docs/volcengine-ark-platform-terms')
    expect(link.target).toBe('_blank')
    expect(link.rel).toContain('noopener')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('data-terms-popover')).toBeNull()
  })

  it('omits non-https source links in the popover', () => {
    useSettingsStore.setState(initialSettings, true)
    useSettingsStore.setState({
      language: 'en', deploymentMode: 'localBundle', engineStatus: 'compatible', localEnginePhase: 'ready',
      runtimeConfig: {
        runtime: {
          provider: 'custom',
          model: 'm1',
          data_terms: terms({
            provider: 'custom',
            training: 'unknown',
            retention_days: null,
            note: 'Custom note',
            source: 'javascript:alert(1)',
            origin: 'config',
          }),
        },
      } as unknown as RuntimeConfigPayload,
    })
    render(<StatusBar />)
    fireEvent.click(screen.getByTestId('data-terms-badge'))
    expect(screen.getByTestId('data-terms-popover')).toHaveTextContent('Custom note')
    expect(screen.queryByTestId('data-terms-source-link')).toBeNull()
  })
})
