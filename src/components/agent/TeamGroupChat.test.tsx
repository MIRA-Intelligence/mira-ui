import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentPanel } from './AgentPanel'
import { PipelineProgress } from '@/components/pipeline/PipelineProgress'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { wsClient } from '@/services/websocket'
import type { RuntimeConfigPayload } from '@/services/runtimeConfig'

const initialAgent = useAgentStore.getState()
const initialChat = useChatStore.getState()
const initialProject = useProjectStore.getState()
const initialSettings = useSettingsStore.getState()

describe('Team Multi-Role Group Chat UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
    useAgentStore.setState(initialAgent, true)
    useChatStore.setState(initialChat, true)
    useProjectStore.setState(initialProject, true)
    useSettingsStore.setState({ ...initialSettings, language: 'en' }, true)
    useSettingsStore.setState({
      runtimeConfig: {
        projects_root: '/tmp/ws',
        config_path: '/tmp/config.json',
        persisted: true,
        runtime: {
          workspace: '/tmp/ws',
          provider: 'mira_ai',
          model: 'mira_ai/deepseek-v3.2',
          reasoning_effort: null,
          temperature: 0.1,
          max_tool_iterations: 500,
          auto_max_rounds: 100,
          restrict_to_workspace: false,
          supervisor_provider: 'openai',
          supervisor_model: 'openai/gpt-5.4',
          critic_provider: 'anthropic',
          critic_model: 'anthropic/claude-sonnet-4-6',
          student_provider: 'deepseek',
          student_model: 'deepseek/deepseek-chat',
        },
        providers: {},
      } as RuntimeConfigPayload,
    })
    useAgentStore.setState({ connected: true })
    useProjectStore.setState({ appMode: 'normal', selectedTaskId: null })
    useChatStore.setState({
      workspaceKey: '/tmp/ws',
      chats: [{ id: 'chat-team-1', title: 'Team Chat', createdAt: 1, updatedAt: 1, agentProfile: 'team' }],
      activeChatId: 'chat-team-1',
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('persists Quick Chat agentProfile across remote sync and switches profiles via PipelineProgress', () => {
    render(<PipelineProgress />)
    const teamBtn = screen.getByRole('button', { name: 'Team' })
    expect(teamBtn).toHaveAttribute('aria-pressed', 'true')

    useChatStore.getState().replaceFromRemote([
      { id: 'chat-team-1', title: 'Team Chat', created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' },
    ])
    expect(useChatStore.getState().chats[0].agentProfile).toBe('team')

    fireEvent.click(screen.getByRole('button', { name: 'Research' }))
    expect(useChatStore.getState().chats[0].agentProfile).toBe('research')

    fireEvent.click(screen.getByRole('button', { name: 'Engineer' }))
    expect(useChatStore.getState().chats[0].agentProfile).toBe('engineer')
  })

  it('streams distinct speakers into separate IM bubbles and preserves task-scoped Student questions', () => {
    const store = useAgentStore.getState()
    act(() => {
      store.handleWsMessage({
        type: 'turn_started',
        session_id: 'chat-team-1',
        content: '',
        metadata: { turn_id: 't1' },
      })
      store.handleWsMessage({
        type: 'stream_delta',
        session_id: 'chat-team-1',
        content: 'Let us test the baseline.',
        metadata: { speaker: 'supervisor', speaker_model: 'openai/gpt-5.4', message_kind: 'chat', stream_id: 'sup-1' },
      })
      store.handleWsMessage({
        type: 'stream_end',
        session_id: 'chat-team-1',
        content: '',
        metadata: { speaker: 'supervisor', speaker_model: 'openai/gpt-5.4', message_kind: 'chat', stream_id: 'sup-1' },
      })
      store.handleWsMessage({
        type: 'stream_delta',
        session_id: 'chat-team-1',
        content: 'Check patient-level leakage first.',
        metadata: { speaker: 'critic', speaker_model: 'anthropic/claude-sonnet-4-6', message_kind: 'critique', stream_id: 'cri-1' },
      })
      store.handleWsMessage({
        type: 'stream_end',
        session_id: 'chat-team-1',
        content: '',
        metadata: { speaker: 'critic', speaker_model: 'anthropic/claude-sonnet-4-6', message_kind: 'critique', stream_id: 'cri-1' },
      })
      store.handleWsMessage({
        type: 'user_interaction',
        session_id: 'chat-team-1',
        content: '',
        metadata: {
          user_interaction: {
            kind: 'question',
            interaction_id: 'int-stu-1',
            speaker: 'student',
            task_id: 'task-42',
            task_label: 'Data split',
            questions: [{ id: 'q1', question: 'Use 5-fold or 10-fold?', kind: 'single', options: [{ label: '5-fold', value: '5' }] }],
          },
        },
      })
      store.handleWsMessage({
        type: 'turn_finished',
        session_id: 'chat-team-1',
        content: '',
        metadata: { turn_id: 't1', stop_reason: 'completed' },
      })
    })

    const logs = useAgentStore.getState().logsByProject['chat-team-1']
    expect(logs).toHaveLength(2)
    expect(logs[0].metadata?.speaker).toBe('supervisor')
    expect(logs[1].metadata?.speaker).toBe('critic')
    expect(logs[1].metadata?.message_kind).toBe('critique')
    // Task-scoped Student question survives turn_finished so user can answer async Student tasks
    expect(useAgentStore.getState().userInteractionsBySession['chat-team-1']).toHaveLength(1)

    render(<AgentPanel />)
    expect(screen.getByTestId('team-members-bar')).toBeInTheDocument()
    expect(screen.getByTestId('team-bubble-supervisor')).toHaveTextContent('Let us test the baseline.')
    expect(screen.getByTestId('team-bubble-critic')).toHaveTextContent('Check patient-level leakage first.')
    const askCard = screen.getByTestId('ask-user-card')
    expect(within(askCard).getByText('Student')).toBeInTheDocument()
    expect(within(askCard).getByText('Data split')).toBeInTheDocument()
  })

  it.each(['research', 'engineer', 'custom:review'] as const)('keeps old speaker labels without re-enabling Team after switching to %s', (profile) => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useAgentStore.getState().addLog('chat-team-1', {
      id: 'old', type: 'response', timestamp: '', content: 'Earlier critique', metadata: { speaker: 'critic' },
    })
    useProjectStore.setState({ agentProfile: 'team' })
    render(<AgentPanel />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '@Cr', selectionStart: 3 } })
    expect(screen.getByRole('listbox')).toBeVisible()
    act(() => useChatStore.getState().setChatProfile('chat-team-1', profile))
    expect(screen.queryByTestId('team-members-bar')).toBeNull()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByTestId('team-bubble-critic')).toHaveTextContent('Earlier critique')
    fireEvent.change(input, { target: { value: '@Critic ordinary text' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ agent_profile: profile, loop_mode: 'normal' }))
    expect(useAgentStore.getState().logsByProject['chat-team-1'].at(-1)?.metadata).toEqual({ _user: true })
    expect(screen.queryByTestId('team-bubble-user')).toBeNull()
  })

  it('restores a missing chat profile from history but never overrides a newer choice or another thread', async () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const first = { id: 'chat-team-1', title: '', createdAt: 0, updatedAt: 0 }
    useChatStore.setState({ chats: [first, { ...first, id: 'chat-second' }] })
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { finish = resolve })
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).includes('/chat-team-1/history')) return pending
      if (String(url).includes('/chat-second/history')) return Response.json({ agent_profile: 'custom:reader', entries: [] })
      return Response.json({})
    })
    render(<><PipelineProgress /><AgentPanel /></>)
    fireEvent.click(screen.getByRole('button', { name: 'Engineer' }))
    await act(async () => finish(Response.json({ agent_profile: 'team', entries: [] })))
    expect(screen.getByRole('button', { name: 'Engineer' })).toHaveAttribute('aria-pressed', 'true')
    act(() => useChatStore.getState().selectChat('chat-second'))
    await waitFor(() => expect(useChatStore.getState().chats[1].agentProfile).toBe('custom:reader'))
    expect(screen.queryByTestId('team-members-bar')).toBeNull()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use saved profile' } })
    fireEvent.click(screen.getByTestId('agent-send'))
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      session_id: 'chat-second', agent_profile: 'custom:reader',
    }))
    expect(useChatStore.getState().chats[0].agentProfile).toBe('engineer')
  })

  it('supports @mention autocomplete and sends agent_profile=team in Quick Chat', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    render(<AgentPanel />)

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: '@Cr', selectionStart: 3 } })
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getByText('@Critic')).toBeInTheDocument()

    // Press Enter selects @Critic mention
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
    expect((textarea as HTMLTextAreaElement).value).toBe('@Critic ')

    fireEvent.change(textarea, { target: { value: '@Critic review this plan', selectionStart: 24 } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message',
      content: '@Critic review this plan',
      session_id: 'chat-team-1',
      loop_mode: 'normal',
      agent_profile: 'team',
    }))
    expect(screen.getByTestId('team-bubble-user')).toHaveTextContent('@Critic review this plan')
  })

  it('activates visible TeamMembersBar and @mention autocomplete in Project mode when agentProfile=team', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useProjectStore.setState({
      appMode: 'project',
      selectedTaskId: 'PRJ-TEAM-1',
      agentProfile: 'team',
      mode: 'manual',
    })
    useAgentStore.setState({ logsByProject: { 'PRJ-TEAM-1': [] } })

    render(<AgentPanel />)

    expect(screen.getByTestId('team-members-bar')).toBeInTheDocument()

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: '@St', selectionStart: 3 } })
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getByText('@Student')).toBeInTheDocument()

    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
    expect((textarea as HTMLTextAreaElement).value).toBe('@Student ')

    fireEvent.change(textarea, { target: { value: '@Student run ablation', selectionStart: 21 } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message',
      content: '@Student run ablation',
      session_id: 'PRJ-TEAM-1',
      loop_mode: 'project',
      agent_profile: 'team',
    }))
    expect(screen.getByTestId('team-bubble-user')).toHaveTextContent('@Student run ablation')
  })
})
