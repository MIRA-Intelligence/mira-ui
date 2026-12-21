import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installLocalStorage } from '@/test/localStorage'

import { PipelineProgress } from './PipelineProgress'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useProfilesStore } from '@/stores/profilesStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'

const initialChatState = useChatStore.getState()
const initialAgentState = useAgentStore.getState()
const initialProjectState = useProjectStore.getState()
const initialSettingsState = useSettingsStore.getState()
const initialUiState = useUiStore.getState()

function makeTask(running: boolean) {
  return {
    id: 'PRJ-0001',
    label: 'PRJ-0001',
    status: 'in_progress' as const,
    title: 'Demo task',
    coreQuestion: 'demo',
    currentExperiment: running ? 'Exp001' : 'Exp002',
    experiments: [
      {
        id: 'Exp001',
        title: 'Exp001',
        status: running ? 'running' as const : 'completed' as const,
      },
      {
        id: 'Exp002',
        title: 'Exp002',
        status: 'pending' as const,
      },
    ],
    knowledge: [],
    research: { references: [], notes: [] },
    result: {},
    startedAt: new Date().toISOString(),
  }
}

describe('PipelineProgress agent profile switch', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  beforeEach(() => {
    vi.restoreAllMocks()
    installLocalStorage()
    useProfilesStore.getState().reset()
    useChatStore.setState(initialChatState, true)
    useAgentStore.setState(initialAgentState, true)
    useProjectStore.setState(initialProjectState, true)
    useSettingsStore.setState(initialSettingsState, true)
    useUiStore.setState(initialUiState, true)
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(
      JSON.stringify({ run_mode: 'auto', agent_profile: 'research', contract_version: 1 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )))

    useSettingsStore.setState({ language: 'en' })
  })

  it('allows switching profile in auto mode when idle', () => {
    useProjectStore.setState({
      tasks: [makeTask(false)],
      selectedTaskId: 'PRJ-0001',
      mode: 'auto',
      agentProfile: 'research',
      activeStage: 'research',
    })
    useAgentStore.setState({ streamingBySession: {} })

    render(<PipelineProgress />)

    const engineer = screen.getByRole('button', { name: 'Engineer' })
    expect(engineer).not.toBeDisabled()
    fireEvent.click(engineer)
    expect(useProjectStore.getState().agentProfile).toBe('engineer')
  })

  it('switches to the team (multi-agent) profile when idle', () => {
    useProjectStore.setState({
      tasks: [makeTask(false)],
      selectedTaskId: 'PRJ-0001',
      mode: 'auto',
      agentProfile: 'research',
      activeStage: 'research',
    })
    useAgentStore.setState({ streamingBySession: {} })

    render(<PipelineProgress />)

    fireEvent.click(screen.getByRole('button', { name: 'Team' }))
    expect(useProjectStore.getState().agentProfile).toBe('team')
  })

  it('disables switching profile while a run is active', () => {
    useProjectStore.setState({
      tasks: [makeTask(true)],
      selectedTaskId: 'PRJ-0001',
      mode: 'manual',
      agentProfile: 'research',
      activeStage: 'research',
    })
    useAgentStore.setState({ streamingBySession: { 'PRJ-0001': true } })

    render(<PipelineProgress />)

    const engineer = screen.getByRole('button', { name: 'Engineer' })
    expect(engineer).toBeDisabled()
    fireEvent.click(engineer)
    expect(useProjectStore.getState().agentProfile).toBe('research')
  })

  it('locks the project profile for run-scoped streaming, but not a different project or chat', () => {
    useProjectStore.setState({ tasks: [makeTask(false)], selectedTaskId: 'PRJ-0001' })
    useAgentStore.setState({ streamingBySession: { 'PRJ-0001:run:first': true } })
    render(<PipelineProgress />)
    const team = screen.getByRole('button', { name: 'Team' })
    expect(team).toBeDisabled()
    expect(screen.getByTestId('add-custom-profile-btn')).toBeDisabled()
    expect(screen.getByText('Working...')).toBeVisible()
    act(() => useAgentStore.setState({ streamingBySession: { 'PRJ-0001:run:first': false, 'PRJ-00010:run:first': true, 'chat-a': true } }))
    expect(team).toBeEnabled()
    expect(screen.queryByText('Working...')).toBeNull()
  })

  it.each(['run', 'workspace'])('does not activate a late profile save after a %s change', async (change) => {
    let finish!: (response: Response) => void
    const saving = new Promise<Response>((resolve) => { finish = resolve })
    const profile = { id: 'custom:review', slug: 'review', name: 'Review' }
    vi.mocked(fetch).mockImplementation(async (_, init) => init?.method === 'POST' ? saving : Response.json({ custom: [] }))
    useChatStore.setState({ workspaceKey: 'before' })
    useProjectStore.setState({ tasks: [makeTask(false)], selectedTaskId: 'PRJ-0001', agentProfile: 'team' })
    useAgentStore.setState({ connected: true })
    render(<PipelineProgress />)
    fireEvent.click(screen.getByTestId('add-custom-profile-btn'))
    fireEvent.change(screen.getByTestId('custom-profile-name-input'), { target: { value: profile.name } })
    fireEvent.change(screen.getByTestId('custom-profile-description-input'), { target: { value: 'Review' } })
    fireEvent.click(screen.getByTestId('custom-profile-save-btn'))
    if (change === 'run') {
      act(() => useAgentStore.getState().markSessionPending('PRJ-0001:run:one', 'writer'))
    } else {
      act(() => useChatStore.setState({ workspaceKey: 'after' }))
    }
    await act(async () => finish(Response.json({ profile })))
    expect(useProjectStore.getState().agentProfile).toBe('team')
    expect(useProfilesStore.getState().customProfiles).toHaveLength(change === 'run' ? 1 : 0)
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false)
  })

  it('does not expose experiment acceptance mode globally', () => {
    useProjectStore.setState({
      tasks: [makeTask(false)],
      selectedTaskId: 'PRJ-0001',
      mode: 'auto',
      agentProfile: 'research',
      activeStage: 'research',
    })
    useAgentStore.setState({ streamingBySession: {} })

    render(<PipelineProgress />)

    expect(screen.queryByRole('button', { name: 'Strict' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Compat' })).not.toBeInTheDocument()
  })

  it('does not expose interactive planning as a standalone pipeline stage', () => {
    useProjectStore.setState({
      appMode: 'project',
      tasks: [makeTask(false)],
      selectedTaskId: 'PRJ-0001',
      activeStage: 'modules',
    })

    render(<PipelineProgress />)

    expect(screen.getByRole('button', { name: /Overview/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Plan/ })).not.toBeInTheDocument()
  })

  it('renders the unified profile switcher and custom + button in chat mode', () => {
    useProjectStore.setState({
      appMode: 'normal',
      tasks: [],
      selectedTaskId: null,
      mode: 'manual',
      agentProfile: 'research',
      activeStage: 'research',
    })

    render(<PipelineProgress />)

    expect(screen.getByRole('button', { name: 'Engineer' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Research' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Team' })).toBeInTheDocument()
    expect(screen.getByTestId('add-custom-profile-btn')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Normal' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Auto' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Auto' })).toBeNull()
  })

  it('only bursts on live decisions, never on history restore, pins or repeated deltas', () => {
    useProfilesStore.setState({ sessionAuto: true })
    const id = useChatStore.getState().createChat()
    const { unmount } = render(<PipelineProgress />)
    const burst = () => screen.queryByTestId('profile-burst')
    const stream = () => useAgentStore.getState().handleWsMessage({
      type: 'stream_delta', session_id: id, content: 'ok', metadata: { effective_agent_profile: 'engineer' },
    })
    act(() => useAgentStore.getState().rememberAuto(id, 'normal'))
    expect(burst()).toBeNull()
    vi.useFakeTimers()
    try {
      act(stream)
      expect(burst()).toHaveAttribute('aria-hidden', 'true')
      expect(burst()?.parentElement?.style.getPropertyValue('--profile-duration')).toBe('800ms')
      act(() => vi.advanceTimersByTime(799))
      expect(burst()).not.toBeNull()
      act(() => vi.advanceTimersByTime(60))
      expect(burst()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    act(stream)
    expect(burst()).toBeNull()
    act(() => useChatStore.getState().setChatProfile(id, 'research'))
    act(() => useChatStore.getState().setChatProfile(id, 'auto'))
    expect(burst()).toBeNull()
    unmount()
    useProfilesStore.setState({ sessionAuto: true })
    render(<PipelineProgress />)
    expect(burst()).toBeNull()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    act(() => useAgentStore.getState().rememberAuto(id, 'research', true))
    expect(screen.getByTestId('profile-trigger')).toHaveTextContent('Research')
    expect(burst()).toBeNull()
  })

  it('restores the manual toolbar and keeps resolved and manual profiles independent of run mode', () => {
    useProfilesStore.setState({ sessionAuto: true })
    const id = useChatStore.getState().createChat()
    useAgentStore.getState().rememberAuto(id, 'engineer')
    useProjectStore.setState({ mode: 'auto' })
    render(<PipelineProgress />)
    act(() => useSettingsStore.getState().setAutoProfileEnabled(false))
    expect(screen.queryByTestId('profile-trigger')).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Auto' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Engineer' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Team' }))
    act(() => useSettingsStore.getState().setAutoProfileEnabled(true))
    expect(screen.getByTestId('profile-trigger')).toHaveTextContent('Team')
    expect(screen.getByTestId('profile-trigger')).toHaveAttribute('data-auto', 'false')
    act(() => useSettingsStore.getState().setAutoProfileEnabled(false))
    act(() => { useChatStore.getState().createChat() })
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true')
    expect(useProjectStore.getState().mode).toBe('auto')
  })

  it('replaces Auto with the chosen name and offers only manual changes after the first turn', () => {
    useProjectStore.setState({ appMode: 'normal', mode: 'manual' })
    useProfilesStore.setState({ sessionAuto: true, builtinDescriptions: { engineer: 'Build and test software' } })
    const id = useChatStore.getState().createChat()
    render(<PipelineProgress />)
    const trigger = () => screen.getByTestId('profile-trigger')
    expect(trigger()).toHaveTextContent(/^Auto$/)
    expect(trigger().querySelectorAll('svg')).toHaveLength(1)
    fireEvent.click(trigger())
    expect(screen.getByRole('checkbox', { name: 'Auto' })).toBeChecked()
    fireEvent.click(trigger())
    act(() => useAgentStore.getState().handleWsMessage({
      session_id: id, type: 'stream_delta', content: 'hello', metadata: { effective_agent_profile: 'engineer' },
    }))
    expect(trigger()).toHaveTextContent(/^Engineer$/)
    expect(trigger()).toBeDisabled()
    act(() => useAgentStore.getState().handleWsMessage({ session_id: id, type: 'stream_end', content: '' }))
    act(() => useAgentStore.getState().handleWsMessage({ session_id: id, type: 'progress', content: 'next' }))
    expect(trigger()).toHaveTextContent(/^Engineer$/)
    act(() => useAgentStore.getState().handleWsMessage({ session_id: id, type: 'turn_finished', content: '' }))
    expect(trigger()).toBeEnabled()
    expect(trigger()).toHaveAttribute('title', 'Engineer')
    fireEvent.click(trigger())
    expect(screen.getByRole('dialog', { name: 'Choose a profile' })).toHaveClass('w-[192px]')
    expect(screen.queryByRole('checkbox', { name: 'Auto' })).toBeNull()
    expect(screen.queryByText('Manual only')).toBeNull()
    const chosen = screen.getByTitle('Build and test software')
    expect(chosen).toHaveFocus()
    expect(chosen).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Normal' }))
    expect(trigger()).toHaveTextContent(/^Normal$/)
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    expect(screen.queryByRole('checkbox', { name: 'Auto' })).toBeNull()
    const current = screen.getByRole('button', { name: 'Normal', pressed: true })
    expect(current).toHaveFocus()
    fireEvent.keyDown(current, { key: 'Escape' })
    expect(trigger()).toHaveFocus()
    expect(screen.queryByTestId('profile-menu')).toBeNull()
    act(() => { useChatStore.getState().createChat() })
    expect(trigger()).toHaveTextContent(/^Auto$/)
    act(() => useAgentStore.getState().resetWorkspaceState())
    expect(useAgentStore.getState().autoBySession).toEqual({})
  })

  it('allows returning to Auto before the first message but not after a manual first turn', () => {
    useSettingsStore.setState({ language: 'zh' })
    useProfilesStore.setState({ sessionAuto: true })
    const id = useChatStore.getState().createChat()
    render(<PipelineProgress />)
    const trigger = screen.getByTestId('profile-trigger')
    expect(trigger).toHaveTextContent(/^自动$/)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: '工程' }))
    expect(trigger).toHaveTextContent(/^工程$/)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('checkbox', { name: '自动' }))
    expect(trigger).toHaveTextContent(/^自动$/)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('checkbox', { name: '自动' }))
    expect(trigger).toHaveTextContent(/^工程$/)
    act(() => useAgentStore.getState().hydrateLogs(id, [{
      id: 'first', timestamp: '', type: 'response', content: 'Hello', metadata: { _user: true },
    }]))
    fireEvent.click(trigger)
    expect(screen.queryByRole('checkbox', { name: '自动' })).toBeNull()
    expect(screen.getByRole('button', { name: '工程', pressed: true })).toHaveFocus()
  })

  it('does not flash Normal before selection or offer Auto for a historical conversation', () => {
    useProfilesStore.setState({ sessionAuto: true })
    const id = useChatStore.getState().createChat()
    render(<PipelineProgress />)
    const trigger = screen.getByTestId('profile-trigger')
    act(() => {
      useAgentStore.getState().addLog(id, { id: 'first', type: 'response', timestamp: '', content: 'Hi', metadata: { _user: true } })
      useAgentStore.getState().markSessionPending(id, 'first-turn')
    })
    expect(trigger).toHaveTextContent(/^Auto$/)
    act(() => {
      useAgentStore.getState().markSessionIdle(id)
      useAgentStore.getState().hydrateLogs(id, [{ id: 'reply', type: 'response', timestamp: '', content: 'Hi!' }])
    })
    expect(trigger).toHaveTextContent(/^Normal$/)
    fireEvent.click(trigger)
    expect(screen.queryByRole('checkbox', { name: 'Auto' })).toBeNull()
    fireEvent.click(trigger)
    act(() => useAgentStore.getState().markSessionPending(id, 'next-turn'))
    expect(trigger).toHaveTextContent(/^Normal$/)
  })

  it('shows only Research inside a scientific module and leaves the project conversation new', () => {
    useProfilesStore.setState({ sessionAuto: true })
    useProjectStore.setState({
      appMode: 'project', tasks: [makeTask(false)], selectedTaskId: 'PRJ-0001', agentProfile: 'auto',
    })
    useWorkflowStore.setState({ selectedRunByProject: { 'PRJ-0001': 'module' } })
    render(<PipelineProgress />)
    expect(screen.getByTestId('profile-trigger')).toHaveTextContent(/^Research$/)
    fireEvent.click(screen.getByTestId('profile-trigger'))
    expect(screen.queryByRole('checkbox', { name: 'Auto' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Research', pressed: true })).toHaveFocus()
    act(() => useWorkflowStore.setState({ selectedRunByProject: {} }))
    expect(screen.getByTestId('profile-trigger')).toHaveTextContent(/^Auto$/)
    expect(useProjectStore.getState().agentProfile).toBe('auto')
  })

  it('restores only a valid custom Auto choice and keeps Team manual', () => {
    useProjectStore.setState({ appMode: 'normal' })
    useProfilesStore.setState({ sessionAuto: true, customProfiles: [{
      id: 'custom:review', name: 'Reviewer', description: 'Review studies', slug: 'review',
      path: '', content: 'instructions', created_at: '', updated_at: '',
    }] })
    const id = useChatStore.getState().createChat()
    useAgentStore.getState().rememberAuto(id, 'custom:review')
    render(<PipelineProgress />)
    expect(screen.getByTestId('profile-trigger')).toHaveTextContent(/^Reviewer$/)
    expect(screen.getByTestId('profile-trigger')).toHaveAttribute('title', 'Reviewer')
    expect(screen.queryByTestId('profile-burst')).toBeNull()
    fireEvent.click(screen.getByTestId('profile-trigger'))
    expect(screen.getByRole('button', { name: 'Reviewer', pressed: true })).toHaveFocus()
    expect(screen.queryByRole('checkbox', { name: 'Auto' })).toBeNull()
    fireEvent.click(screen.getByTestId('profile-trigger'))
    act(() => useAgentStore.getState().rememberAuto(id, 'team'))
    expect(screen.getByTestId('profile-trigger')).toHaveTextContent('Reviewer')
    act(() => useProfilesStore.setState({ customProfiles: [] }))
    expect(screen.getByTestId('profile-trigger')).toHaveTextContent('Normal')
  })

  it('keeps Auto selected when a streamed answer uses Research and allows a manual override', () => {
    useProjectStore.setState({ appMode: 'normal', mode: 'manual' })
    const id = useChatStore.getState().createChat()
    render(<PipelineProgress />)
    expect(screen.getByRole('checkbox', { name: 'Auto' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true')
    act(() => useAgentStore.getState().handleWsMessage({
      session_id: id, type: 'stream_delta', content: 'Evidence', metadata: { effective_agent_profile: 'research' },
    }))
    expect(screen.getByRole('checkbox', { name: 'Auto' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Research' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'false')
    expect(useChatStore.getState().chats[0].agentProfile).toBe('auto')
    expect(screen.getByRole('checkbox', { name: 'Auto' })).toBeDisabled()
    act(() => useAgentStore.getState().handleWsMessage({ session_id: id, type: 'stream_end', content: '' }))
    fireEvent.click(screen.getByRole('button', { name: 'Normal' }))
    expect(useChatStore.getState().chats[0].agentProfile).toBe('normal')
    expect(screen.getByRole('checkbox', { name: 'Auto' })).not.toBeChecked()
    expect(useProjectStore.getState().mode).toBe('manual')
  })

  it('displays the scientific profile inside a module without rewriting the project preference', () => {
    useProjectStore.setState({
      appMode: 'project', tasks: [makeTask(false)], selectedTaskId: 'PRJ-0001', agentProfile: 'auto',
    })
    useWorkflowStore.setState({ selectedRunByProject: { 'PRJ-0001': 'module' } })
    render(<PipelineProgress />)
    expect(screen.getByRole('checkbox', { name: 'Auto' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Research' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'false')
    expect(useProjectStore.getState().agentProfile).toBe('auto')
    act(() => useWorkflowStore.setState({ selectedRunByProject: {} }))
  })

  it('keeps Engineer manual and restores it only in the same chat, including after reload', () => {
    const store = useChatStore.getState()
    store.loadForWorkspace('auto-toggle-test')
    const id = store.createChat()
    render(<PipelineProgress />)
    const auto = screen.getByRole('checkbox', { name: 'Auto' })
    const engineer = screen.getByRole('button', { name: 'Engineer' })
    fireEvent.click(engineer)
    expect(auto).not.toBeChecked()
    expect(engineer).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(auto)
    expect(auto).toBeChecked()
    expect(engineer).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true')
    act(() => { store.createChat() })
    fireEvent.click(auto)
    expect(useChatStore.getState().chats[0].agentProfile).toBe('normal')
    act(() => {
      store.loadForWorkspace('other-workspace')
      store.loadForWorkspace('auto-toggle-test')
      store.replaceFromRemote([{ id, title: 'Chat', created_at: '', updated_at: '' }])
      store.selectChat(id)
    })
    expect(auto).toBeChecked()
    expect(useChatStore.getState().chats[0].manualAgentProfile).toBe('engineer')
    fireEvent.click(auto)
    expect(engineer).toHaveAttribute('aria-pressed', 'true')
    expect(useChatStore.getState().chats[0].agentProfile).toBe('engineer')
  })

  it('persists changes to automatic profile selection independently of automatic execution', () => {
    useProjectStore.setState({
      appMode: 'project', tasks: [makeTask(false)], selectedTaskId: 'PRJ-0001',
      agentProfile: 'engineer', mode: 'manual',
    })
    render(<PipelineProgress />)
    const auto = screen.getByRole('checkbox', { name: 'Auto' })
    expect(auto).not.toBeChecked()
    fireEvent.click(auto)
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(auto)
    expect(screen.getByRole('button', { name: 'Engineer' })).toHaveAttribute('aria-pressed', 'true')
    expect(useProjectStore.getState().mode).toBe('manual')
    const writes = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')
    expect(writes.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { agent_profile: 'auto' }, { agent_profile: 'engineer' },
    ])
  })

  it('honors the independent routing capability returned by the profiles API', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      builtin: ['normal', 'engineer', 'research', 'team'], auto_profiles: ['normal', 'research'], custom: [],
    }))
    await useProfilesStore.getState().load()
    expect(useProfilesStore.getState().supportsAutoProfiles).toBe(true)
  })

  it('shows the research fallback on older engines without replacing the saved selection', () => {
    useProfilesStore.setState({ supportsAutoProfiles: false })
    useProjectStore.setState({ appMode: 'normal' })
    const id = useChatStore.getState().createChat()
    render(<PipelineProgress />)
    expect(screen.queryByRole('checkbox', { name: 'Auto' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Research' })).toHaveAttribute('aria-pressed', 'true')
    expect(useChatStore.getState().chats.find(c => c.id === id)?.agentProfile).toBe('auto')
  })
})
