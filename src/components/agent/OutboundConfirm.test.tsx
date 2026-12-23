import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentPanel } from './AgentPanel'
import { OutboundConfirmDialog } from './OutboundConfirmDialog'
import { wsClient } from '@/services/websocket'
import { useAgentStore } from '@/stores/agentStore'
import { useOutboundConfirmStore } from '@/stores/outboundConfirmStore'
import { isPrivateSession, usePrivacyStore } from '@/stores/privacyStore'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { installLocalStorage } from '@/test/localStorage'

const initialAgentState = useAgentStore.getState()
const initialProjectState = useProjectStore.getState()
const initialSettingsState = useSettingsStore.getState()

const request = {
  type: 'outbound_confirm_request' as const,
  content: '',
  session_id: 'PRJ-0001',
  confirmation_id: 'c1',
  tool: 'web_search',
  kind: 'network' as const,
  target: 'api.tavily.com',
  summary: 'BRCA1 variant c.68_69delAG',
  attachments: [],
  expires_at: Date.now() + 60_000,
}

beforeEach(() => {
  vi.restoreAllMocks()
  installLocalStorage()
  useAgentStore.setState(initialAgentState, true)
  useProjectStore.setState(initialProjectState, true)
  useSettingsStore.setState({ ...initialSettingsState, language: 'en' }, true)
  useOutboundConfirmStore.setState({ queue: [] })
  usePrivacyStore.setState({ privateSessions: {}, unsupported: {} })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('outbound confirmation', () => {
  it('asks differently when a private session writes outside its folder', () => {
    render(<OutboundConfirmDialog />)
    act(() => useAgentStore.getState().handleWsMessage({
      ...request, confirmation_id: 'w1', tool: 'write_file', kind: 'write', target: '/shared/summary.md',
    }))
    expect(screen.getByText(/Write outside the private folder/)).toBeInTheDocument()
    expect(screen.getByText('/shared/summary.md')).toBeInTheDocument()
  })

  it('warns that a remote MCP server is a third party', () => {
    render(<OutboundConfirmDialog />)
    act(() => useAgentStore.getState().handleWsMessage({
      ...request, confirmation_id: 'm1', tool: 'mcp_tissue_load', kind: 'mcp',
      target: 'https://paper2agent-tissue-mcp.hf.space/mcp',
    }))
    expect(screen.getByText(/remote MCP server, run by a third party/)).toBeInTheDocument()
    expect(screen.getByText('https://paper2agent-tissue-mcp.hf.space/mcp')).toBeInTheDocument()
  })

  it('asks whether to run a command outside the sandbox', () => {
    const respond = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    render(<OutboundConfirmDialog />)
    act(() => useAgentStore.getState().handleWsMessage({
      ...request, confirmation_id: 'u1', tool: 'exec', kind: 'unsandboxed', target: 'outside the sandbox',
      summary: 'curl https://pypi.org\n--- output in the sandbox ---\nCould not resolve host',
    }))
    expect(screen.getByText(/Run this command outside the sandbox/)).toBeInTheDocument()
    expect(screen.getByText(/Could not resolve host/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Give up' }))
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ confirmation_id: 'u1', decision: 'deny' }))
  })

  it('queues the engine request and shows what would be sent', () => {
    render(<OutboundConfirmDialog />)
    expect(screen.queryByRole('alertdialog')).toBeNull()

    act(() => useAgentStore.getState().handleWsMessage(request))

    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('web_search')).toBeInTheDocument()
    expect(screen.getByText('api.tavily.com')).toBeInTheDocument()
    expect(screen.getByText('BRCA1 variant c.68_69delAG')).toBeInTheDocument()
    // Not a chat entry.
    expect(useAgentStore.getState().logsByProject['PRJ-0001']).toBeUndefined()
  })

  it.each([
    ['Allow once', 'allow'],
    ['Deny', 'deny'],
  ])('answers %s', (label, decision) => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    render(<OutboundConfirmDialog />)
    act(() => useAgentStore.getState().handleWsMessage(request))

    fireEvent.click(screen.getByRole('button', { name: label }))

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'outbound_confirm_response',
      session_id: 'PRJ-0001',
      confirmation_id: 'c1',
      decision,
    }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('treats Escape as deny', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    render(<OutboundConfirmDialog />)
    act(() => useAgentStore.getState().handleWsMessage(request))

    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({ decision: 'deny' }))
  })

  it('drops an expired request without answering', () => {
    vi.useFakeTimers()
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    render(<OutboundConfirmDialog />)
    act(() => useAgentStore.getState().handleWsMessage({ ...request, expires_at: Date.now() + 2_000 }))
    expect(screen.getByText('Denied automatically in 2s')).toBeInTheDocument()

    act(() => { vi.advanceTimersByTime(3_000) })

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(sendSpy).not.toHaveBeenCalled()
  })
})

describe('private sessions', () => {
  beforeEach(() => {
    useProjectStore.setState({ selectedTaskId: 'PRJ-0001', mode: 'manual', agentProfile: 'research' })
    useAgentStore.setState({ connected: true })
  })

  const send = (text: string) => {
    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: text } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: false })
  }
  const sentMessages = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((call) => call[0] as Record<string, unknown>).filter((p) => p?.type === 'message')

  it('marks a project private after confirming, and every message says so', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    render(<AgentPanel />)

    const standard = screen.getByRole('button', { name: 'Standard', pressed: false })
    expect(standard).toHaveTextContent(/^$/)
    expect(standard).toHaveAttribute('title', 'Standard conversation. Click to make it private.')
    expect(standard).toHaveAccessibleDescription(standard.title)
    send('before')
    fireEvent.click(standard)
    expect(screen.getByText(/cannot be made public again/)).toHaveTextContent('A remote model receives them without a separate prompt.')
    fireEvent.click(screen.getByRole('button', { name: 'Make private' }))
    const privateButton = await screen.findByRole('button', { name: 'Private', pressed: true })
    send('after')

    const sent = sentMessages(sendSpy)
    expect(sent[0].sensitivity).toBeUndefined()
    expect(sent[1].sensitivity).toBe('sensitive')
    const metaCall = fetchSpy.mock.calls.find(([url]) => /\/projects\/PRJ-0001\/meta$/.test(String(url)))
    expect(metaCall).toBeDefined()
    expect(JSON.parse(String((metaCall![1] as RequestInit).body))).toEqual({ sensitivity: 'sensitive' })
    expect(privateButton).toHaveTextContent('Private')
    expect(privateButton.title).toMatch(/Private conversation. Outbound tools require approval/)
    expect(privateButton).toHaveAccessibleDescription(privateButton.title)
    expect(privateButton).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(privateButton)
    expect(screen.queryByText('Make private')).toBeNull()
  })

  it('picks up privacy the engine reports for a session', () => {
    useAgentStore.getState().handleWsMessage({
      type: 'turn_finished', content: '', session_id: 'CHAT-1',
      metadata: { turn_id: 't', stop_reason: 'completed', sensitivity: 'sensitive' },
    })
    expect(isPrivateSession('CHAT-1')).toBe(true)
    const apiUrl = useSettingsStore.getState().apiUrl
    expect(JSON.parse(localStorage.getItem('mira:privacy:sessions') ?? '{}')).toEqual({ [`${apiUrl}|CHAT-1`]: true })
  })

  it('restores the private lock when the engine confirms privacy on rebind', () => {
    usePrivacyStore.getState().noteUnsupported('PRJ-0001')
    render(<AgentPanel />)
    expect(screen.getByRole('button', { name: 'Unavailable', pressed: false })).toBeVisible()
    act(() => useAgentStore.getState().handleWsMessage({
      type: 'session_private', session_id: 'PRJ-0001', content: '',
    }))
    expect(screen.getByRole('button', { name: 'Private', pressed: true })).toBeVisible()
    expect(isPrivateSession('PRJ-0001')).toBe(true)
  })

  it('keeps privacy per engine: the same id on another engine is not private', () => {
    usePrivacyStore.getState().notePrivate('PRJ-0001')
    expect(isPrivateSession('PRJ-0001')).toBe(true)
    useSettingsStore.setState({ apiUrl: 'https://other-engine.example/api' })
    expect(isPrivateSession('PRJ-0001')).toBe(false)
  })

  it('shows no lock when the engine refuses to make the project private', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      /\/meta$/.test(String(url)) ? new Response('at least one of ... is required', { status: 400 }) : new Response('{}'))
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    render(<AgentPanel />)

    fireEvent.click(screen.getByRole('button', { name: 'Standard' }))
    fireEvent.click(screen.getByRole('button', { name: 'Make private' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not make this project private/)
    expect(isPrivateSession('PRJ-0001')).toBe(false)
    send('hello')
    expect(sentMessages(sendSpy)[0].sensitivity).toBeUndefined()
  })

  it('warns when the engine ran a private session as normal (engine too old)', () => {
    usePrivacyStore.getState().notePrivate('PRJ-0001')
    render(<AgentPanel />)
    act(() => useAgentStore.getState().handleWsMessage({
      type: 'turn_finished', content: '', session_id: 'PRJ-0001',
      metadata: { turn_id: 't', stop_reason: 'completed' },
    }))
    const unavailable = screen.getByRole('button', { name: 'Unavailable', pressed: false })
    expect(unavailable).toHaveTextContent(/^$/)
    expect(unavailable.title).toMatch(/does not support private conversations/)
    expect(unavailable).toHaveAccessibleDescription(unavailable.title)
  })
})
