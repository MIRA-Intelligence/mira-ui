import { appendDraftPrompt, clearComposerDrafts, draftKey, draftScope } from '@/stores/composerDrafts'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentPanel } from './AgentPanel'
import type { RuntimeConfigPayload } from '@/services/runtimeConfig'
import * as runtimeConfig from '@/services/runtimeConfig'
import { IDLE_REMOTE_SSH_STATUS, tunnelEndpoints } from '@/services/remoteSsh'
import { useRemoteSshStore } from '@/stores/remoteSshStore'
import { wsClient } from '@/services/websocket'
import { useAgentStore } from '@/stores/agentStore'
import { useProjectStore } from '@/stores/projectStore'
import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSkillPluginsStore } from '@/stores/skillPluginsStore'
import { useUiStore } from '@/stores/uiStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import { useKnowledgeStore } from '@/stores/knowledgeStore'
import type { WorkflowRun, WorkflowSnapshot } from '@/types'

const initialAgentState = useAgentStore.getState()
const initialProjectState = useProjectStore.getState()
const initialChatState = useChatStore.getState()
const initialSettingsState = useSettingsStore.getState()
const initialSkillPluginsState = useSkillPluginsStore.getState()
const initialUiState = useUiStore.getState()
const initialWorkflowState = useWorkflowStore.getState()

describe('AgentPanel keyboard behavior', () => {
  beforeEach(() => {
    clearComposerDrafts()
    vi.restoreAllMocks()
    useAgentStore.setState(initialAgentState, true)
    useProjectStore.setState(initialProjectState, true)
    useChatStore.setState(initialChatState, true)
    useSettingsStore.setState(initialSettingsState, true)
    useSkillPluginsStore.setState(initialSkillPluginsState, true)
    useUiStore.setState(initialUiState, true)
    useWorkflowStore.setState(initialWorkflowState, true)

    useSettingsStore.setState({ language: 'en' })
    useProjectStore.setState({
      selectedTaskId: 'PRJ-0001',
      mode: 'manual',
      agentProfile: 'research',
    })
    useAgentStore.setState({
      connected: true,
      logsByProject: {
        'PRJ-0001': [
          {
            id: 'seed-log',
            timestamp: new Date().toISOString(),
            content: 'history',
            type: 'response',
            metadata: {},
          },
        ],
      },
    })
  })

  it('shows the current route’s effort levels and uses model default for an incompatible preference', () => {
    const setLevels = (options: RuntimeConfigPayload['runtime']['reasoning_effort_options']) =>
      act(() => useSettingsStore.setState({
        runtimeConfig: {
          runtime: { reasoning_effort: 'xhigh', reasoning_effort_options: options },
        } as RuntimeConfigPayload,
      }))
    setLevels(['low', 'medium', 'high', 'xhigh'])
    render(<AgentPanel />)
    const picker = screen.getByRole('combobox', { name: 'Reasoning effort' })
    expect(picker).toHaveValue('xhigh')
    expect(screen.queryByRole('option', { name: 'adaptive' })).toBeNull()
    setLevels(['low', 'high', 'max'])
    expect(picker).toHaveValue('')
    expect(screen.getByRole('option', { name: 'max' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'xhigh' })).toBeNull()
    setLevels([])
    expect(picker).toBeDisabled()
    // Clicking the unavailable thinking effort control gives visible explanation feedback instead of silent no-op.
    const hintButton = screen.getByRole('button', { name: /Reasoning effort/i })
    fireEvent.click(hintButton)
    expect(screen.getByRole('status', { name: 'Reasoning effort' })).toHaveTextContent(/no verified manual effort levels/i)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('status', { name: 'Reasoning effort' })).toBeNull()
    expect(screen.getByRole('option', { name: 'Model default' })).toBeInTheDocument()
    setLevels(undefined)
    expect(picker).toBeDisabled()
    expect(picker).toHaveValue('xhigh')
  })

  it('saves a provider-reported level to the active engine and clears it on Model default', async () => {
    const config = {
      runtime: { reasoning_effort: null, reasoning_effort_options: ['low', 'ultra'], reasoning_effort_source: 'provider' },
    } as RuntimeConfigPayload
    useSettingsStore.setState({ runtimeConfig: config })
    const save = vi.spyOn(runtimeConfig, 'saveProvidersConfig').mockImplementation(async ({ runtime }) => ({
      ...config,
      runtime: { ...config.runtime, reasoning_effort: runtime?.reasoning_effort ?? null },
    }))
    render(<AgentPanel />)
    const picker = screen.getByRole('combobox', { name: 'Reasoning effort' })
    const apiUrl = useSettingsStore.getState().apiUrl
    const control = picker.closest('label')
    expect(control).toHaveAttribute('title', 'Reasoning effort · Model default · Levels reported by the provider for this model.')
    expect(control?.querySelector('span[aria-hidden="true"]')).toBeNull()
    fireEvent.change(picker, { target: { value: 'ultra' } })
    await waitFor(() => expect(picker).toHaveValue('ultra'))
    expect(control).toHaveAttribute('title', expect.stringContaining('Reasoning effort · ultra'))
    expect(control?.querySelector('span[aria-hidden="true"]')).toBeNull()
    expect(save).toHaveBeenNthCalledWith(1, { runtime: { reasoning_effort: 'ultra' } }, apiUrl, expect.any(AbortSignal))
    fireEvent.change(picker, { target: { value: '' } })
    await waitFor(() => expect(picker).toHaveValue(''))
    expect(control?.querySelector('span[aria-hidden="true"]')).toBeNull()
    expect(save).toHaveBeenNthCalledWith(2, { runtime: { reasoning_effort: null } }, apiUrl, expect.any(AbortSignal))
    expect(useSettingsStore.getState().runtimeConfig?.runtime.reasoning_effort).toBeNull()
  })

  it('keeps team-wide effort read-only in the composer', () => {
    useSettingsStore.setState({ runtimeConfig: {
      scope: 'team',
      runtime: { reasoning_effort: 'high', reasoning_effort_options: ['low', 'high'] },
    } as RuntimeConfigPayload })
    const save = vi.spyOn(runtimeConfig, 'saveProvidersConfig')
    render(<AgentPanel />)
    const picker = screen.getByRole('combobox', { name: 'Reasoning effort' })
    expect(picker).toBeDisabled()
    expect(picker.closest('label')?.title).toContain('Change the team default in Providers')
    fireEvent.change(picker, { target: { value: 'low' } })
    expect(save).not.toHaveBeenCalled()
  })

  it('ignores an old effort save after another SSH engine takes the same local port', async () => {
    const port = 40123
    const { apiUrl } = tunnelEndpoints(port)
    const config = { runtime: { model: 'same-model', provider: 'custom', reasoning_effort: null,
      reasoning_effort_options: ['low', 'high'] } } as RuntimeConfigPayload
    const remote = useRemoteSshStore.getState()
    const first = { ...IDLE_REMOTE_SSH_STATUS, phase: 'connected' as const, host: 'first', localPort: port }
    remote.setStatus(first)
    useSettingsStore.setState({ deploymentMode: 'remoteSsh', apiUrl, sshHost: 'first', sshManuallyDisconnected: false, runtimeConfig: config })
    let resolveSave!: (result: RuntimeConfigPayload) => void
    const save = vi.spyOn(runtimeConfig, 'saveProvidersConfig').mockImplementation(
      () => new Promise(resolve => { resolveSave = resolve }),
    )
    render(<AgentPanel />)
    const picker = screen.getByRole('combobox', { name: 'Reasoning effort' })
    fireEvent.change(picker, { target: { value: 'high' } })
    const signal = save.mock.calls[0][2]!
    expect(signal.aborted).toBe(false)
    act(() => {
      useSettingsStore.setState({ sshHost: 'second', runtimeConfig: config })
      remote.setStatus({ ...first, host: 'second' })
    })
    expect(signal.aborted).toBe(true)
    // Engine changes now remount the composer to isolate its draft and capture.
    const newPicker = screen.getByRole('combobox', { name: 'Reasoning effort' })
    expect(newPicker).toBeEnabled()
    await act(async () => resolveSave({ ...config, runtime: { ...config.runtime, reasoning_effort: 'high' } }))
    expect(newPicker).toHaveValue('')
    act(() => remote.setStatus(IDLE_REMOTE_SSH_STATUS))
  })

  it('explains a turn that hit the tool-call limit and offers to continue', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useAgentStore.setState({
      lastTurnEndBySession: { 'PRJ-0001': { turnId: 't1', stopReason: 'max_iterations' } },
    })
    render(<AgentPanel />)

    expect(screen.getByText(/hit the tool-call limit/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    const sent = sendSpy.mock.calls.map((call) => call[0]).filter((p) => p?.type === 'message')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ content: 'Continue from where you stopped.', session_id: 'PRJ-0001' })
  })

  it('shows no notice for ordinary endings or while the next turn runs', () => {
    useAgentStore.setState({
      lastTurnEndBySession: { 'PRJ-0001': { turnId: 't1', stopReason: 'completed' } },
    })
    const { rerender } = render(<AgentPanel />)
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument()

    act(() => useAgentStore.setState({
      lastTurnEndBySession: { 'PRJ-0001': { turnId: 't1', stopReason: 'max_tokens' } },
      streamingBySession: { 'PRJ-0001': true },
    }))
    rerender(<AgentPanel />)
    expect(screen.queryByText(/cut off at the output length limit/)).not.toBeInTheDocument()
  })

  it('reports a budget stop without a continue button', () => {
    useAgentStore.setState({
      lastTurnEndBySession: { 'PRJ-0001': { turnId: 't1', stopReason: 'budget_exceeded' } },
    })
    render(<AgentPanel />)
    expect(screen.getByText(/token budget or round limit/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument()
  })

  it('shows the engine picking the recommended option live, in the UI language', () => {
    useSettingsStore.setState({ language: 'zh' })
    act(() => useAgentStore.getState().handleWsMessage({
      type: 'response',
      session_id: 'PRJ-0001',
      content: 'No answer within 10s, so the recommended option "Small pilot" was selected for "Which cohort?". Continue execution.',
      metadata: {
        _user: true,
        _auto_decided: { label: 'Small pilot', title: 'Which cohort?', selection: 'small', seconds: 10 },
      },
    }))
    render(<AgentPanel />)

    expect(screen.getByText('10 秒内未作答，已自动选择推荐选项「Small pilot」（Which cohort?）并继续。')).toBeInTheDocument()
    expect(screen.queryByText(/No answer within/)).not.toBeInTheDocument()
    expect(screen.getByText('AUTO')).toBeInTheDocument()
    expect(screen.queryByTitle('重发')).not.toBeInTheDocument()
  })

  it('sends on Enter and keeps Shift+Enter for newline by default', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    render(<AgentPanel />)

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'hello world' } })

    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: true })
    let payloads = sendSpy.mock.calls.map((call) => call[0])
    expect(payloads.filter((p) => p?.type === 'message')).toHaveLength(0)

    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: false })
    expect(sendSpy).toHaveBeenCalled()
    payloads = sendSpy.mock.calls.map((call) => call[0])
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'message',
          content: 'hello world',
          session_id: 'PRJ-0001',
        }),
      ]),
    )
    expect((textarea as HTMLTextAreaElement).value).toBe('')
    expect(screen.getByText('Thinking')).toBeInTheDocument()
  })

  it('starts with three lines and exposes an upward resize handle', () => {
    render(<AgentPanel />)

    const textarea = screen.getByRole('textbox')
    expect(textarea).toHaveClass('h-[88px]', 'min-h-[88px]')
    expect(textarea).toHaveAttribute('rows', '3')
    expect(screen.getByRole('button', { name: 'Drag upward to expand the input' })).toHaveClass('cursor-ns-resize')
  })

  it('fits wrapped text up to the height limit and shrinks when the message is shortened', () => {
    render(<AgentPanel />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    vi.spyOn(textarea, 'scrollHeight', 'get').mockImplementation(() => textarea.value.length > 20 ? 300 : 40)
    fireEvent.change(textarea, { target: { value: 'one long line that wraps across the composer' } })
    expect(textarea.style.height).toBe('240px')
    fireEvent.change(textarea, { target: { value: 'short' } })
    expect(textarea.style.height).toBe('88px')
  })

  it('fills the Quick Chat composer from a home prompt without sending it', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: 'chat-test' })
    appendDraftPrompt(draftKey(draftScope(), 'normal', 'chat-test'), 'Help outline a research question')
    render(<AgentPanel />)
    expect(screen.getByRole('textbox')).toHaveValue('Help outline a research question')
    expect(sendSpy.mock.calls.filter(([payload]) => payload.type === 'message')).toHaveLength(0)
  })

  it('renders interaction cards inside the scrollable message stream', () => {
    useAgentStore.getState().addUserInteraction('PRJ-0001', {
      interaction_id: 'int-inline',
      kind: 'question',
      locale: 'en',
      questions: [{
        id: 'task',
        question: 'Which task?',
        kind: 'single',
        options: [{ label: 'MR total', value: 'total_mr' }],
        allow_custom: true,
        required: true,
      }],
    })

    render(<AgentPanel />)

    const stream = screen.getByTestId('agent-message-stream')
    expect(within(stream).getByText('Your input is needed')).toBeInTheDocument()
    expect(within(stream).getByRole('button', { name: /MR total/ })).toBeInTheDocument()
  })

  it('keeps preceding conversation visible when a tall interaction card appears', () => {
    const rect = (top: number): DOMRect => ({
      top,
      bottom: top + 100,
      left: 0,
      right: 400,
      width: 400,
      height: 100,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const testId = this.getAttribute('data-testid')
      if (testId === 'agent-message-stream') return rect(100)
      if (testId === 'interaction-anchor') return rect(900)
      return rect(0)
    })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    render(<AgentPanel />)
    const stream = screen.getByTestId('agent-message-stream')
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 3000 })
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 500 })
    stream.scrollTop = 800

    act(() => {
      useAgentStore.getState().addUserInteraction('PRJ-0001', {
        interaction_id: 'int-anchor',
        kind: 'question',
        locale: 'en',
        questions: [{
          id: 'task',
          question: 'Which task?',
          kind: 'single',
          options: [{ label: 'MR total', value: 'total_mr' }],
          required: true,
        }],
      })
    })

    expect(screen.getByTestId('interaction-anchor')).toBeInTheDocument()
    expect(stream.scrollTop).toBe(1450)
  })

  it('switches one localized primary button between Send and Stop', () => {
    useSettingsStore.setState({ language: 'zh', sendShortcut: 'enter' })
    render(<AgentPanel />)
    const send = screen.getByRole('button', { name: '发送' })
    expect(send.textContent).toBe('')
    expect(send.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(send).toHaveAttribute('title', 'Enter 发送')
    expect(send).toBeDisabled()
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    act(() => useAgentStore.getState().markSessionPending('PRJ-0001', 'writer'))
    expect(screen.getByRole('button', { name: '停止' })).toHaveAttribute('title', '停止当前任务')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'keep this draft' } })
    expect(screen.getByRole('button', { name: '发送' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '停止当前任务' })).toBeEnabled()
  })

  it('supports the legacy Shift+Enter send shortcut', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useSettingsStore.setState({ sendShortcut: 'shift_enter' })
    render(<AgentPanel />)
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('title', 'Shift+Enter to send')

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'legacy shortcut' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: false })
    expect(sendSpy.mock.calls.filter(([payload]) => payload.type === 'message')).toHaveLength(0)
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: true })
    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message',
      content: 'legacy shortcut',
    }))
  })

  it('sends an explicit stop control message and waits for acknowledgement', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useAgentStore.getState().markSessionPending('PRJ-0001', 'writer')
    render(<AgentPanel />)

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'stop',
      session_id: 'PRJ-0001',
      request_id: expect.any(String),
    }))
    expect(screen.getByRole('button', { name: 'Stopping…' })).toBeDisabled()
    expect(screen.getByTestId('agent-stop')).toHaveAttribute('aria-busy', 'true')

    act(() => {
      useAgentStore.getState().handleWsMessage({
        type: 'stop_ack',
        session_id: 'PRJ-0001',
        content: 'Stopped 1 task(s).',
      })
    })
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it.each(['project', 'normal'] as const)('sends selected Skills as structured message metadata in busy %s mode', (appMode) => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useProjectStore.setState({ appMode })
    useChatStore.setState({ activeChatId: 'chat-skills' })
    useAgentStore.getState().markSessionPending(appMode === 'normal' ? 'chat-skills' : 'PRJ-0001', 'writer')
    useSkillPluginsStore.setState({
      load: vi.fn(async () => {}),
      refresh: vi.fn(async () => {}),
      plugins: [{
        id: 'custom',
        name: 'Custom',
        version: '1',
        description: '',
        install_path: '/skills',
        source: { type: 'directory', path: '/skills' },
        enabled: { global: true, project: null, effective: true },
        groups: [],
        skills: [{
          id: 'mrstation',
          name: 'mrstation',
          path: '/skills/mrstation/SKILL.md',
          group_ids: [],
          enabled: { global: true, project: null, effective: true },
        }],
      }],
    })
    render(<AgentPanel />)

    fireEvent.click(screen.getByRole('button', { name: 'Select a skill for this task' }))
    fireEvent.click(screen.getByRole('button', { name: '$mrstation' }))
    if (appMode === 'normal') {
      expect(screen.getByRole('button', { name: 'Steer' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Queue' })).toHaveAttribute('aria-pressed', 'true')
    } else {
      expect(screen.queryByTestId('busy-actions')).toBeNull()
    }
    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'analyze this dataset' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message',
      selected_skill_ids: ['mrstation'],
      turn_id: expect.any(String),
    }))
    const sent = sendSpy.mock.calls.find(([p]) => p.type === 'message')![0]
    expect(sent.busy_action).toBe(appMode === 'normal' ? 'queue' : undefined)
    expect(sent).not.toHaveProperty('target_turn_id')
  })

  it('re-reads the Skill list when the picker opens, so a just-installed Skill is searchable', async () => {
    const installed = {
      id: 'hub-pdf',
      name: 'PDF',
      version: '1',
      description: '',
      install_path: '/skills/hub-pdf',
      source: { type: 'zip', path: '/tmp/pdf.zip' },
      enabled: { global: true, project: null, effective: true },
      groups: [],
      skills: [{
        id: 'pdf',
        name: 'pdf',
        path: '/skills/hub-pdf/SKILL.md',
        group_ids: [],
        enabled: { global: true, project: null, effective: true },
      }],
    }
    const refresh = vi.fn(async () => { useSkillPluginsStore.setState({ plugins: [installed] }) })
    useSkillPluginsStore.setState({ load: vi.fn(async () => {}), refresh, plugins: [] })
    render(<AgentPanel />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Select a skill for this task' }))
    })

    expect(refresh).toHaveBeenCalledWith('__global__')
    expect(screen.getByRole('button', { name: '$pdf' })).toBeInTheDocument()
  })

  it('keeps the original turn running during a soft timeout and offers an explicit retry', () => {
    vi.useFakeTimers()
    try {
      const session_id = 'chat-slow'
      const turn_id = 'slow'
      const recovery = { id: 'alive', paused: false, waiting: true, model: 'main' }
      useProjectStore.setState({ appMode: 'normal' })
      useChatStore.setState({ activeChatId: session_id })
      useSettingsStore.setState({ language: 'zh' })
      const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
      const store = useAgentStore.getState()
      const start = Date.now()
      store.handleWsMessage({ session_id, type: 'turn_started', content: '', metadata: { turn_id } })
      render(<AgentPanel />)
      act(() => vi.advanceTimersByTime(135_000))
      act(() => store.handleWsMessage({
        session_id, type: 'progress', content: '',
        metadata: { turn_id, _activity_ping: true, _activity_phase: 'model', _model_recovery: recovery },
      }))
      const row = screen.getByTestId('turn-activity')
      expect(row).toHaveTextContent('正在等待模型响应· 2分15秒')
      expect(row).not.toHaveTextContent(/重新连接|无新输出|已暂停|NaN/)
      expect(screen.getByTestId('agent-stop')).toBeEnabled()
      expect(screen.queryByText('恢复任务')).toBeNull()
      expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'model_recovery' }))
      act(() => store.setConnected(false))
      act(() => {
        store.setConnected(true)
        store.syncActiveTurns(session_id, [{ turn_id, started_at: start / 1000, workflow_run_id: null, recovery }])
      })
      const restored = screen.getByTestId('turn-activity')
      expect(restored).toHaveTextContent('正在等待模型响应· 2分15秒')
      fireEvent.click(within(restored).getByRole('button', { name: '立即重试' }))
      expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
        type: 'model_recovery', session_id, turn_id, recovery_id: 'alive',
      }))
      act(() => store.handleWsMessage({
        session_id, type: 'progress', content: '',
        metadata: { turn_id, _activity_ping: true, _activity_phase: 'receiving', _activity_fragments: 2 },
      }))
      expect(screen.queryByText('立即重试')).toBeNull()
      expect(screen.queryByText('正在等待模型响应')).toBeNull()
      expect(restored).toHaveTextContent('2分15秒')
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries the failed generation inline and switches model only when paused', () => {
    const session_id = 'chat-recovery'
    const turn_id = 'writer'
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: session_id })
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const store = useAgentStore.getState()
    store.handleWsMessage({ session_id, type: 'turn_started', content: '', metadata: { turn_id } })
    render(<AgentPanel />)
    act(() => store.handleWsMessage({
      session_id, type: 'progress', content: '',
      metadata: { turn_id, _activity_ping: true, _activity_phase: 'retry',
        _model_recovery: { id: 'wait', paused: false, model: 'main', attempt: 2, limit: 5, seconds: 5 } },
    }))
    const row = screen.getByTestId('turn-activity')
    expect(row).toHaveTextContent(/Retry 2\/5 in/)
    expect(within(row).getByRole('button', { name: 'Retry now' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Switch model and resume' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }))
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'model_recovery', session_id, turn_id, recovery_id: 'wait',
    }))
    act(() => store.syncActiveTurns(session_id, [{
      turn_id, workflow_run_id: null, recovery: { id: 'paused', paused: true, model: 'main', models: ['backup'] },
    }]))
    fireEvent.change(screen.getByRole('combobox', { name: 'Switch model and resume' }), { target: { value: 'backup' } })
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'model_recovery', session_id, turn_id, recovery_id: 'paused', model: 'backup',
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Resume task' }))
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ recovery_id: 'paused', model: undefined }))
    act(() => store.handleWsMessage({ session_id, type: 'turn_finished', content: '', metadata: { turn_id } }))
    expect(screen.queryByText('Resume task')).toBeNull()
  })

  it('keeps the turn clock, scroll position and command result while retrying a partial reply', () => {
    vi.useFakeTimers()
    try {
      const session_id = 'chat-retry'
      const turn_id = 'owner'
      useProjectStore.setState({ appMode: 'normal' })
      useChatStore.setState({ activeChatId: session_id })
      useSettingsStore.setState({ language: 'zh' })
      const store = useAgentStore.getState()
      const send = store.handleWsMessage
      const frame = (data: Record<string, unknown>) => act(() => send({
        session_id, type: 'progress', content: '', metadata: { turn_id, _activity_ping: true, ...data },
      }))
      send({ session_id, type: 'turn_started', content: '', metadata: { turn_id } })
      send({ session_id, type: 'response', content: '上一步已完成', metadata: { turn_id } })
      render(<AgentPanel />)
      const row = screen.getByTestId('turn-activity')
      const stream = screen.getByTestId('agent-message-stream')
      Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 2000 })
      Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 320 })
      stream.scrollTop = 550
      fireEvent.scroll(stream)
      act(() => vi.advanceTimersByTime(239_000))
      const job = { pid: 42, installer: true, elapsed_s: 12, remaining_s: 10,
        stdout_bytes: 32, stderr_bytes: 12, output_id: 'e'.repeat(32) }
      frame({ _activity_phase: 'tool', _activity_tool: 'exec', _activity_job: job })
      expect(row).toHaveTextContent('正在安装 Python 库· 3分59秒')
      expect(within(row).getByText('详情')).toBeInTheDocument()
      frame({ _activity_phase: 'tool', _activity_tool: 'exec', _activity_job: { ...job, exit_code: 1 } })
      act(() => {
        send({ session_id, type: 'stream_delta', content: '半段回复', metadata: { turn_id } })
        store.flushStreamDeltas()
      })
      const contents = () => useAgentStore.getState().logsByProject[session_id].map(e => e.content)
      expect(contents()).toContain('半段回复')
      frame({ _activity_phase: 'retry', _model_recovery: {
        id: 'wait', model: 'primary', paused: false, attempt: 2, limit: 5, seconds: 5,
      } })
      expect(within(row).getByText('立即重试')).toBeInTheDocument()
      expect(row).toHaveTextContent('3分59秒')
      act(() => vi.advanceTimersByTime(2000))
      expect(row).toHaveTextContent('3 秒后重新连接')
      expect(row).toHaveTextContent('4分1秒')
      act(() => send({ session_id, type: 'stream_reset', content: '', metadata: { turn_id } }))
      expect(contents()).toEqual(['上一步已完成'])
      frame({ _activity_phase: 'retry', _model_recovery: { id: 'paused', model: 'primary', paused: true } })
      expect(screen.getAllByTestId('turn-activity')).toHaveLength(1)
      expect(row).toHaveTextContent('任务已暂停· 4分1秒')
      expect(screen.getByTestId('command-result')).toHaveTextContent('退出码 1')
      expect(stream.scrollTop).toBe(550)
      expect(stream).not.toHaveTextContent(/无新输出|上次更新|正在执行任务|恢复任务|立即重试/)
      expect(screen.getByRole('button', { name: '恢复任务' })).toBeInTheDocument()
      frame({ _activity_phase: 'model' })
      expect(row).toHaveTextContent('正在思考· 4分1秒')
      expect(screen.queryByRole('button', { name: '恢复任务' })).toBeNull()
      expect(screen.getByTestId('command-result')).toHaveTextContent('退出码 1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('restores the paused writer and its original time together after reconnect', () => {
    vi.useFakeTimers()
    try {
      const session_id = 'chat-reconnected'
      const turn = { turn_id: 'active', workflow_run_id: null, started_at: (Date.now() - 239_000) / 1000 }
      const recovery = { id: 'wait', paused: true, model: 'primary', models: ['backup'] }
      useProjectStore.setState({ appMode: 'normal' })
      useChatStore.setState({ activeChatId: session_id })
      const store = useAgentStore.getState()
      store.markSessionPending(session_id, turn.turn_id)
      render(<AgentPanel />)
      act(() => store.setConnected(false))
      expect(screen.queryByTestId('turn-activity')).toBeNull()
      act(() => {
        store.setConnected(true)
        store.syncActiveTurns(session_id, [{ ...turn, recovery }])
      })
      const row = screen.getByTestId('turn-activity')
      expect(row).toHaveTextContent('Task paused· 3m 59s')
      expect(screen.getByRole('button', { name: 'Resume task' })).toBeInTheDocument()
      act(() => store.syncActiveTurns(session_id, [turn]))
      expect(screen.queryByRole('button', { name: 'Resume task' })).toBeNull()
      expect(row).toHaveTextContent('Thinking· 3m 59s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses one turn clock across actions, five minutes of silence, retries and streamed text', () => {
    vi.useFakeTimers()
    try {
      const session_id = 'chat-activity'
      useProjectStore.setState({ appMode: 'normal' })
      useSettingsStore.setState({ language: 'zh' })
      useChatStore.setState({ activeChatId: session_id })
      const send = useAgentStore.getState().handleWsMessage
      const ping = (phase?: string, id = 'active') => act(() => send({
        session_id, type: 'progress', content: 'not for display',
        metadata: { turn_id: id, _activity_ping: true, _activity_phase: phase,
          _activity_step: 2, _activity_tool: 'read_file', _activity_fragments: 8 },
      }))
      send({ session_id, type: 'turn_started', content: '', metadata: { turn_id: 'active' } })
      render(<AgentPanel />)
      ping('selecting')
      const status = screen.getByTestId('turn-activity')
      expect(status).toHaveTextContent('正在选择模式')
      ping('model')
      expect(status).toHaveTextContent('正在思考· 0秒')
      expect(screen.getByTestId('agent-message-stream')).not.toContainElement(status)
      expect(screen.queryByText('正在执行任务…')).toBeNull()
      expect(within(status).getByRole('status')).toHaveTextContent(/^正在思考$/)
      act(() => vi.advanceTimersByTime(10_000))
      ping()
      ping('tool', 'stale')
      act(() => vi.advanceTimersByTime(290_000))
      expect(status).toHaveTextContent('正在思考· 5分0秒')
      expect(status).not.toHaveTextContent(/无新输出|正在读取文件|not for display|上次更新|第 2 步/)
      expect(useAgentStore.getState().logsByProject[session_id] ?? []).toHaveLength(0)
      ping('tool')
      expect(status).toHaveTextContent('正在读取文件· 5分0秒')
      ping('retry')
      expect(status).toHaveTextContent('正在重试· 5分0秒')
      ping('receiving')
      expect(status).toHaveTextContent('正在生成回复· 5分0秒')
      expect(status).not.toHaveTextContent('片段')
      act(() => send({ session_id, type: 'stream_delta', content: 'Hello' }))
      act(() => vi.advanceTimersByTime(16_000))
      expect(status).toHaveTextContent('正在生成回复· 5分16秒')
      act(() => {
        send({ session_id, type: 'stream_delta', content: '!' })
        useAgentStore.getState().flushStreamDeltas()
      })
      expect(screen.getByTestId('turn-activity')).toHaveTextContent('正在生成回复· 5分16秒')
      act(() => send({ session_id, type: 'turn_finished', content: '', metadata: { turn_id: 'active' } }))
      ping('model')
      expect(screen.queryByTestId('turn-activity')).toBeNull()
      expect(useAgentStore.getState().activityBySession).toEqual({})
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps separate turn times across chat switches and restores the current turn from the engine', () => {
    vi.useFakeTimers()
    try {
      const agent = useAgentStore.getState()
      const session_id = 'chat-a'
      useProjectStore.setState({ appMode: 'normal' })
      useChatStore.setState({ activeChatId: session_id })
      agent.markSessionPending(session_id, 'first')
      render(<AgentPanel />)
      const row = () => screen.getByTestId('turn-activity')
      act(() => vi.advanceTimersByTime(9000))
      act(() => {
        useChatStore.setState({ activeChatId: 'chat-b' })
        agent.markSessionPending('chat-b', 'second')
      })
      expect(row()).toHaveTextContent('Thinking· 0s')
      act(() => vi.advanceTimersByTime(8000))
      act(() => useChatStore.setState({ activeChatId: session_id }))
      expect(row()).toHaveTextContent('Thinking· 17s')
      act(() => agent.setConnected(false))
      expect(screen.queryByTestId('turn-activity')).toBeNull()
      act(() => {
        agent.setConnected(true)
        agent.syncActiveTurns(session_id, [{ turn_id: 'first', workflow_run_id: null, started_at: (Date.now() - 239_000) / 1000 }])
      })
      expect(row()).toHaveTextContent('Thinking· 3m 59s')
      act(() => agent.handleWsMessage({ session_id, type: 'turn_started', content: '', metadata: { turn_id: 'third' } }))
      expect(row()).toHaveTextContent('Thinking· 0s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows current installation events and keeps the job details open without adding log entries', () => {
    const session_id = 'PRJ-0001'
    const writer = { workflow_run_id: 'run', turn_id: 'owner' }
    useSettingsStore.setState({ language: 'zh', showProgressMessages: false, showToolCallHistory: false })
    useWorkflowStore.setState({ selectedRunByProject: { [session_id]: 'run' } })
    const send = useAgentStore.getState().handleWsMessage
    send({ session_id, type: 'turn_started', content: '', metadata: writer })
    const job = {
      pid: 458, installer: true, elapsed_s: 239, remaining_s: 20, quiet_s: 72,
      stdout_bytes: 0, stderr_bytes: 706, cpu_s: 1.42, command: 'private command',
      events: [{ kind: 'downloading', detail: 'numpy (13.2 MiB)' }, { kind: 'resolved', detail: '5' },
        { kind: 'error', detail: 'https://example.com/private' }, { kind: 'unsafe', detail: 'private' }],
    }
    const ping = (value: unknown, extra = {}) => act(() => send({
      session_id, type: 'progress', content: 'private',
      metadata: { ...writer, _activity_ping: true, _activity_phase: 'tool', _activity_tool: 'bg', _activity_job: value, ...extra },
    }))
    render(<AgentPanel />)
    ping(job, { workflow_run_id: 'another' })
    ping(job, { turn_id: 'old' })
    ping({ ...job, pid: -1 })
    expect(screen.queryByTestId('background-activity')).toBeNull()
    ping(job)
    const card = screen.getByTestId('background-activity')
    expect(card).toHaveTextContent('正在安装 Python 库')
    expect(card).not.toHaveTextContent(/private|unsafe|正在执行命令|日志|停止按钮|numpy|PID/)
    expect(screen.queryByTestId('command-details')).toBeNull()
    const toggle = within(card).getByRole('button', { name: '详情' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    const details = screen.getByTestId('command-details')
    expect(details).toHaveTextContent('命令用时 3分59秒')
    expect(details).toHaveTextContent('下载中 numpy (13.2 MiB)')
    expect(details).toHaveTextContent('PID 458 · CPU 1.42 s · stdout 0 B · stderr 706 B')
    expect(details).toHaveTextContent('已解析 5 个包')
    expect(details).not.toHaveTextContent(/private|unsafe|日志更新|停止按钮/)
    ping({ ...job, events: [{ kind: 'retrying' }], quiet_s: 1, elapsed_s: 242 })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(details).toHaveTextContent('正在重试')
    expect(details).toHaveTextContent('命令用时 4分2秒')
    expect(useAgentStore.getState().logsByProject['PRJ-0001:run']).toBeUndefined()
    expect(JSON.stringify(useAgentStore.getState().activityBySession)).not.toContain('private')
    ping({ ...job, output_id: 'e'.repeat(32) }, { sensitivity: 'sensitive' })
    expect(details).not.toHaveTextContent('numpy')
    expect(JSON.stringify(useAgentStore.getState().activityBySession)).not.toContain('e'.repeat(32))
    act(() => send({ session_id, type: 'turn_finished', content: '', metadata: writer }))
    ping(job)
    expect(screen.queryByTestId('background-activity')).toBeNull()
  })

  it('reads both live exec streams on demand and preserves the exit details for the current turn', async () => {
    const session_id = 'PRJ-0001'
    const writer = { workflow_run_id: 'delivery', turn_id: 'owner' }
    const output_id = 'e'.repeat(32)
    useSettingsStore.setState({ language: 'zh' })
    useWorkflowStore.setState({ selectedRunByProject: { [session_id]: 'delivery' }, loadProject: vi.fn() })
    const calls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (!String(url).includes('/command-output?')) return Response.json({})
      calls.push(String(url))
      return Response.json({ stdout: 'live <b>progress</b>', stderr: 'failure ' + calls.length })
    })
    const send = useAgentStore.getState().handleWsMessage
    const ping = (extra = {}) => act(() => send({
      type: 'progress', session_id, content: '', metadata: {
        ...writer, _activity_ping: true, _activity_phase: 'tool', _activity_tool: 'exec',
        _activity_job: { pid: 12, installer: true, elapsed_s: 3, remaining_s: 12,
          stdout_bytes: 20, stderr_bytes: 8, output_id, ...extra },
      },
    }))
    send({ session_id, type: 'turn_started', content: '', metadata: writer })
    render(<AgentPanel />)
    ping()
    expect(calls).toHaveLength(0)
    expect(screen.queryByText(/距离命令超时还有/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '详情' }))
    expect(screen.getByTestId('command-details')).toHaveTextContent('距离命令超时还有')
    expect(await screen.findByLabelText('stdout')).toHaveTextContent('live <b>progress</b>')
    expect(screen.getByLabelText('stdout').querySelector('b')).toBeNull()
    expect(screen.getByLabelText('stderr')).toHaveTextContent('failure 1')
    expect(calls[0]).toContain('/sessions/PRJ-0001/command-output?output_id=' + output_id + '&turn_id=owner&workflow_run_id=delivery')
    ping({ elapsed_s: 4 })
    expect(calls).toHaveLength(1)
    ping({ stderr_bytes: 18 })
    await screen.findByText('failure 2')
    ping({ stderr_bytes: 18, exit_code: 1 })
    act(() => send({ session_id, type: 'turn_finished', content: '', metadata: writer }))
    expect(screen.getByTestId('command-result')).toHaveTextContent('退出码 1')
    await screen.findByText('failure 3')
    expect(JSON.stringify(useAgentStore.getState())).not.toContain('failure 3')
    act(() => send({ session_id, type: 'turn_started', content: '', metadata: { ...writer, turn_id: 'next' } }))
    expect(screen.queryByTestId('command-result')).toBeNull()
    expect(screen.queryByLabelText('stdout')).toBeNull()
  })

  it('keeps a background log expanded across successive waits and stops fetching on close', async () => {
    const session_id = 'chat-bg-output'
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: session_id })
    const send = useAgentStore.getState().handleWsMessage
    let reads = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (!String(url).includes('/command-output?')) return Response.json({})
      return Response.json({ stderr: 'package ' + ++reads })
    })
    const pulse = (size: number) => act(() => send({
      session_id, type: 'progress', content: '', metadata: {
        turn_id: 'w', _activity_ping: true, _activity_phase: 'tool', _activity_tool: 'bg',
        _activity_job: { pid: 22, elapsed_s: 9, remaining_s: 8, installer: true, output_id: 'a'.repeat(32),
          stdout_bytes: 0, stderr_bytes: size },
      },
    }))
    send({ session_id, type: 'turn_started', content: '', metadata: { turn_id: 'w' } })
    render(<AgentPanel />)
    pulse(11)
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    await screen.findByText('package 1')
    act(() => send({session_id, type:'progress', content:'', metadata:{
      turn_id: 'w', _activity_ping: true, _activity_phase: 'model',
    }}))
    expect(screen.queryByTestId('command-output')).toBeNull()
    pulse(22)
    await screen.findByText('package 2')
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    await waitFor(() => expect(screen.queryByTestId('command-output')).toBeNull())
    pulse(33)
    expect(reads).toBe(2)
    act(() => useAgentStore.getState().setConnected(false))
    expect(screen.queryByTestId('background-activity')).toBeNull()
  })

  it('keeps real timeouts and exit codes readable in the three latest results without fetching hidden logs', () => {
    const session_id = 'chat-results'
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: session_id })
    const send = useAgentStore.getState().handleWsMessage
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}))
    send({ session_id, type: 'turn_started', content: '', metadata: { turn_id: 'writer' } })
    render(<AgentPanel />)
    for (const [index, code] of [4, 0, 1, null].entries()) {
      act(() => send({
        session_id, type: 'progress', content: '', metadata: {
          turn_id: 'writer', _activity_ping: true, _activity_phase: 'tool', _activity_tool: 'exec',
          _activity_job: { pid: index + 1, elapsed_s: 120, remaining_s: 0, installer: false,
            output_id: String(index).repeat(32), stderr_bytes: 10, exit_code: code, timed_out: code === null },
        },
      }))
    }
    const results = screen.getAllByTestId('command-result')
    expect(results).toHaveLength(3)
    expect(results[0]).toHaveTextContent('Exit code 0')
    expect(results[1]).toHaveTextContent('Exit code 1')
    expect(results[2]).toHaveTextContent('Timed out')
    expect(screen.queryByTestId('command-output')).toBeNull()
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/command-output?'))).toBe(false)
  })

  it('falls back to a neutral action when job telemetry expires, keeping the same turn clock', () => {
    vi.useFakeTimers()
    try {
      const session_id = 'chat-bg'
      useChatStore.setState({ activeChatId: session_id })
      useProjectStore.setState({ appMode: 'normal' })
      const send = useAgentStore.getState().handleWsMessage
      const job = { pid: 32, installer: false, elapsed_s: 200, remaining_s: 60, stdout_bytes: 0, stderr_bytes: 0 }
      const ping = (extra: object) => act(() => send({
        type: 'progress', session_id, content: '', metadata: { turn_id: 'a', _activity_ping: true, ...extra },
      }))
      const pulse = () => ping({ _activity_phase: 'tool', _activity_tool: 'bg', _activity_job: job })
      send({ session_id, type: 'turn_started', content: '', metadata: { turn_id: 'a' } })
      render(<AgentPanel />)
      pulse()
      const row = screen.getByTestId('background-activity')
      expect(row).toHaveTextContent('Running a background command')
      fireEvent.click(within(row).getByRole('button', { name: 'Details' }))
      expect(screen.getByTestId('command-details')).toHaveTextContent('Command duration 3m 20s')
      act(() => vi.advanceTimersByTime(10_000))
      ping({})
      act(() => vi.advanceTimersByTime(5_000))
      expect(row).toHaveTextContent('Working· 15s')
      expect(screen.getByTestId('command-details')).not.toHaveTextContent(/Next check|No status|no log output|Stop/)
      act(() => vi.advanceTimersByTime(224_000))
      pulse()
      expect(row).toHaveTextContent('Running a background command· 3m 59s')
      expect(screen.getByTestId('command-details')).toHaveTextContent('Next check')
      ping({ _activity_phase: 'model' })
      expect(screen.queryByTestId('background-activity')).toBeNull()
      expect(screen.getByTestId('turn-activity')).toHaveTextContent('Thinking· 3m 59s')
      pulse()
      expect(screen.getByTestId('turn-activity')).toHaveTextContent('Running a background command· 3m 59s')
      act(() => useAgentStore.getState().markSessionStopping(session_id))
      expect(screen.queryByTestId('turn-activity')).toBeNull()
      pulse()
      expect(useAgentStore.getState().activityBySession[session_id]).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps live progress folded until opened, even with expanded history enabled', () => {
    useSettingsStore.setState({ showProgressMessages: true })
    const session_id = 'PRJ-0001'
    const send = useAgentStore.getState().handleWsMessage
    send({ session_id, type: 'turn_started', content: '', metadata: { turn_id: 'current' } })
    send({ session_id, type: 'progress', content: 'Inspecting files' })
    render(<AgentPanel />)
    expect(screen.getAllByText('Inspecting files')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /Progress/i }))
    expect(screen.getAllByText('Inspecting files')).toHaveLength(2)
  })

  it('shows the current tool call in the working indicator while streaming', () => {
    useAgentStore.setState({
      streamingBySession: { 'PRJ-0001': true },
      logsByProject: {
        'PRJ-0001': [
          {
            id: 'user-1',
            timestamp: new Date().toISOString(),
            content: 'do it',
            type: 'response',
            metadata: { _user: true },
          },
          {
            id: 'tool-1',
            timestamp: new Date().toISOString(),
            content: 'bg({"cmd": "python train.py"})',
            type: 'tool_call',
            metadata: {},
          },
        ],
      },
    })

    render(<AgentPanel />)

    const currentStep = screen.getByText('Running a command')
    expect(currentStep).toBeInTheDocument()
    expect(screen.getByRole('status')).not.toHaveTextContent('train.py')
    expect(currentStep).toHaveClass('truncate', 'whitespace-nowrap')
    expect(screen.queryByText('Thinking')).toBeNull()
  })

  it('updates the live wait without tool history and does not revive a timed-out call', () => {
    useSettingsStore.setState({ showToolCallHistory: false, showProgressMessages: false })
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: 'chat-a' })
    const session_id = 'chat-a'
    const send = useAgentStore.getState().handleWsMessage
    const ping = (wait: unknown) => act(() => send({
      type: 'progress', session_id, content: 'private payload',
      metadata: { _activity_ping: true, _progress: true, turn_id: 't', _subagent_wait: wait },
    }))
    const first = { id: 'a', label: 'Cohort', status: 'running', step: 1, phase: 'model' }
    const second = { id: 'b', label: 'Review', status: 'running', step: 2, phase: 'tools', tool: 'search' }
    send({ type: 'turn_started', session_id, content: '', metadata: { turn_id: 't' } })
    send({ type: 'tool_call', session_id, content: 'wait_subagents({"timeout":60})' })
    render(<AgentPanel />)
    expect(screen.getByRole('status')).toHaveTextContent('Thinking')

    ping({ elapsed_s: 0, timeout_s: 60, tasks: [first, second] })
    const status = screen.getByTestId('subagent-wait')
    expect(status).toHaveTextContent('Waiting for subagents · 2/2 left · 0s elapsed')
    expect(status).toHaveTextContent('Step 1 · Calling model')
    expect(status).toHaveTextContent('Step 2 · Running tool search')
    expect(screen.queryByText(/wait_subagents|private payload/)).toBeNull()
    ping({ elapsed_s: 47, timeout_s: 60, tasks: [
      { ...first, status: 'ok', result: 'private result' },
      { ...second, step: 3, phase: 'retrying', tool: undefined },
    ] })
    expect(status).toHaveTextContent('1/2 left · 47s elapsed')
    expect(screen.getByText('Cohort').closest('li')).toHaveTextContent('Completed')
    expect(screen.getByText('Review').closest('li')).toHaveTextContent('Step 3 · Retrying model')
    expect(status).not.toHaveTextContent(/private|search/)
    act(() => useChatStore.setState({ activeChatId: 'chat-b' }))
    expect(screen.queryByText('Review')).toBeNull()
    act(() => useChatStore.setState({ activeChatId: 'chat-a' }))
    expect(screen.getByText('Review')).toBeInTheDocument()
    ping(null)
    expect(screen.getByRole('status')).toHaveTextContent('Thinking')
    expect(screen.queryByText(/wait_subagents|Review/)).toBeNull()
    act(() => send({ type: 'tool_call', session_id, content: 'save()' }))
    expect(screen.getByRole('status')).toHaveTextContent('Running a tool')
  })

  it('localizes running and terminal task states and clears a stale workflow wait summary', () => {
    useSettingsStore.setState({ language: 'zh' })
    useWorkflowStore.setState({
      selectedRunByProject: { 'PRJ-0001': 'run' },
      activityByRun: { run: 'wait_subagents()' },
    })
    const ping = (wait: unknown) => act(() => useAgentStore.getState().handleWsMessage({
      type: 'progress', session_id: 'PRJ-0001', content: '',
      metadata: { workflow_run_id: 'run', _activity_ping: true, _progress: true, turn_id: 't', _subagent_wait: wait },
    }))
    render(<AgentPanel />)
    ping({ elapsed_s: 72, timeout_s: 1800, tasks: [
      { id: 'a', label: '查找', status: 'running', step: 0, phase: 'starting' },
      { id: 'b', label: '校对', status: 'running', step: 4, phase: 'retrying' },
      ...['error', 'cancelled', 'stopped', 'unknown'].map((status) => ({
        id: status, label: status, status, step: 1, phase: 'model', error: 'private error',
      })),
    ] })
    const status = screen.getByTestId('subagent-wait')
    expect(status).toHaveTextContent('等待子代理 · 剩余 2/6 · 已等待 1 分 12 秒')
    expect(status).toHaveTextContent('启动中')
    expect(status).not.toHaveTextContent('第 0 步')
    expect(status).toHaveTextContent('第 4 步 · 正在重试模型调用')
    expect(status).toHaveTextContent(/失败.*已取消.*已停止.*状态未知/)
    expect(status).not.toHaveTextContent(/private|wait_subagents/)
    ping(null)
    expect(screen.getByRole('status')).toHaveTextContent('正在思考')
  })

  it('condenses and truncates a long current step to one line', () => {
    const rawStep = `python(  "${'x'.repeat(100)}"  )\nnext line`
    const condensedStep = rawStep.replace(/\s+/g, ' ').trim()
    useAgentStore.setState({
      streamingBySession: { 'PRJ-0001': true },
      logsByProject: {
        'PRJ-0001': [
          {
            id: 'progress-1',
            timestamp: new Date().toISOString(),
            content: rawStep,
            type: 'progress',
            metadata: {},
          },
        ],
      },
    })

    render(<AgentPanel />)

    const currentStep = screen.getByText(`${condensedStep.slice(0, 80)}…`)
    expect(currentStep).toHaveClass('truncate', 'whitespace-nowrap')
  })

  it('shows the latest valid tool progress in a normal conversation', () => {
    useChatStore.setState({
      chats: [{ id: 'chat-test', title: '', createdAt: 0, updatedAt: 0 }],
      activeChatId: 'chat-test',
      workspaceKey: 'ws',
    })
    useProjectStore.setState({
      appMode: 'normal',
      selectedTaskId: null,
      mode: 'manual',
      agentProfile: 'research',
    })
    useAgentStore.setState({
      streamingBySession: { 'chat-test': true },
      logsByProject: {
        'chat-test': [
          {
            id: 'user-1',
            timestamp: new Date().toISOString(),
            content: 'inspect this',
            type: 'response',
            metadata: { _user: true },
          },
          {
            id: 'progress-1',
            timestamp: new Date().toISOString(),
            content: 'exec("python inspect.py")',
            type: 'progress',
            metadata: { _tool_hint: true },
          },
          {
            id: 'progress-2',
            timestamp: new Date().toISOString(),
            content: '   ',
            type: 'progress',
            metadata: {},
          },
        ],
      },
    })

    render(<AgentPanel />)

    expect(screen.getByText('Running a command')).toBeInTheDocument()
    expect(screen.queryByText('Thinking')).toBeNull()
  })

  it('shows the current ModuleRun activity in the project conversation bubble', () => {
    useProjectStore.setState({
      appMode: 'project',
      activeStage: 'result',
    })
    useWorkflowStore.setState({
      selectedRunByProject: { 'PRJ-0001': 'run-delivery' },
      snapshots: {
        'PRJ-0001': {
          workflow_contract_version: 1,
          project_id: 'PRJ-0001',
          project_sequence: 1,
          workflow: {
            contract_version: 1,
            status: 'active',
            revision: 1,
            last_project_sequence: 1,
            selected_run_id: 'run-delivery',
            handoff_policy: { mode: 'manual', interrupt_grace_seconds: 10, rules: [] },
          },
          runs: [{
            schema_version: 1,
            workflow_contract_version: 1,
            run_id: 'run-delivery',
            project_id: 'PRJ-0001',
            module_type: 'delivery',
            label: 'Delivery 1',
            status: 'running',
            revision: 2,
            created_at: '2026-07-31T00:00:00Z',
            updated_at: '2026-07-31T00:00:01Z',
            inputs: [],
            outputs: [],
            attempt: { number: 1 },
            attempts: [],
            conversation_key: 'ui:PRJ-0001:run:run-delivery',
            last_project_sequence: 1,
            last_run_sequence: 2,
            module_data: {},
          }],
        },
      },
      activityByRun: { 'run-delivery': 'write result/exports/presentation.pdf' },
    })
    useAgentStore.setState({
      streamingBySession: { 'PRJ-0001:run:run-delivery': true },
      logsByProject: {
        'PRJ-0001:run:run-delivery': [{
          id: 'user-run',
          timestamp: new Date().toISOString(),
          content: 'Create the presentation',
          type: 'response',
          metadata: { _user: true },
        }],
      },
    })

    render(<AgentPanel />)

    expect(screen.getByText('write result/exports/presentation.pdf')).toBeInTheDocument()
    expect(screen.queryByText('Thinking')).toBeNull()
  })

  it('sends a concrete profile if Auto is disabled after a session was created', () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
    const id = useChatStore.getState().createChat()
    useSettingsStore.setState({ autoProfileEnabled: false })
    render(<AgentPanel />)
    fireEvent.change(screen.getByTestId('agent-composer-input'), { target: { value: 'First turn' } })
    fireEvent.click(screen.getByTestId('agent-send'))
    expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ session_id: id, agent_profile: 'normal' })
  })

  it('sends a fresh Quick Chat with the Auto default and no previous Team run metadata', () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
    useProjectStore.setState({ agentProfile: 'team' })
    useWorkflowStore.setState({ selectedRunByProject: { 'PRJ-0001': 'previous' } })
    render(<AgentPanel />)
    expect(screen.getByTestId('team-members-bar')).toBeVisible()
    let id!: string
    act(() => { id = useChatStore.getState().createChat() })
    expect(screen.queryByTestId('team-members-bar')).toBeNull()
    fireEvent.change(screen.getByTestId('agent-composer-input'), { target: { value: 'New chat' } })
    fireEvent.click(screen.getByTestId('agent-send'))
    const message = send.mock.calls.at(-1)?.[0]
    expect(message).toMatchObject({ session_id: id, loop_mode: 'normal', agent_profile: 'auto' })
    expect(message).not.toHaveProperty('workflow_run_id')
    expect(message).not.toHaveProperty('mode')
  })

  it('drops stale history and mention drafts when another workspace reuses a chat id', async () => {
    const thread = { id: 'chat-same', title: '', createdAt: 0, updatedAt: 0 }
    useChatStore.setState({ workspaceKey: 'old', activeChatId: thread.id, chats: [{ ...thread, agentProfile: 'team' }] })
    useProjectStore.setState({ appMode: 'normal' })
    let resolveHistory!: (response: Response) => void
    const oldHistory = new Promise<Response>((resolve) => { resolveHistory = resolve })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (!String(url).includes('/chat-same/history')) return Response.json({})
      return useChatStore.getState().workspaceKey === 'old' ? oldHistory : Response.json({ agent_profile: 'engineer', entries: [] })
    })
    render(<AgentPanel />)
    fireEvent.change(screen.getByTestId('agent-composer-input'), { target: { value: '@Cr', selectionStart: 3 } })
    expect(screen.getByRole('listbox')).toBeVisible()
    await act(async () => useChatStore.setState({ workspaceKey: 'new', chats: [thread] }))
    await act(async () => resolveHistory(Response.json({
      agent_profile: 'team',
      entries: [{ id: 'old', timestamp: '', type: 'response', content: 'Old workspace', metadata: { speaker: 'critic' } }],
    })))
    expect(useChatStore.getState().chats[0].agentProfile).toBe('engineer')
    expect(screen.getByTestId('agent-composer-input')).toHaveValue('')
    expect(screen.queryByTestId('team-members-bar')).toBeNull()
    expect(screen.queryByText('Old workspace')).toBeNull()
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('sends quick chat messages on the active chat thread without a project', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useChatStore.setState({
      chats: [{ id: 'chat-test', title: '', createdAt: 0, updatedAt: 0 }],
      activeChatId: 'chat-test',
      workspaceKey: 'ws',
    })
    useProjectStore.setState({
      appMode: 'normal',
      selectedTaskId: null,
      mode: 'manual',
      agentProfile: 'research',
    })
    useAgentStore.setState({ logsByProject: {} })

    render(<AgentPanel />)

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'general question' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: false })

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message',
      content: 'general question',
      session_id: 'chat-test',
      loop_mode: 'normal',
    }))
    const messageCall = sendSpy.mock.calls
      .map((call) => call[0])
      .find((payload) => payload?.type === 'message')
    expect(messageCall).not.toHaveProperty('agent_profile')
    expect(messageCall).not.toHaveProperty('busy_action')
    expect(messageCall).not.toHaveProperty('target_turn_id')
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'stop', turn_id: messageCall!.turn_id }))
  })

  it('defaults to Steer and keeps the writer and wait through instructions and queue acknowledgments', () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const session_id = 'chat-wait'
    useProjectStore.setState({ appMode: 'normal', mode: 'auto' })
    useChatStore.setState({ activeChatId: session_id })
    const receive = useAgentStore.getState().handleWsMessage
    receive({ type: 'turn_started', session_id, content: '', metadata: { turn_id: 'writer' } })
    receive({
      type: 'progress', session_id, content: '',
      metadata: { _activity_ping: true, turn_id: 'writer', _subagent_wait: {
        elapsed_s: 17, tasks: [{ id: 'source', label: 'Select source-backed tools', status: 'error', phase: 'tools', step: 2 }],
      } },
    })
    render(<AgentPanel />)
    expect(screen.getByRole('button', { name: 'Steer' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Queue' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Interrupt' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeVisible()
    const question = '为什么‘Select source-backed tools’失败了？'
    const ids = new Set(['writer'])
    for (const [action, label] of [
      ['steer', 'Steer'], ['queue', 'Queue'],
    ] as const) {
      expect(screen.getByRole('button', { name: 'Steer' })).toHaveAttribute('aria-pressed', 'true')
      fireEvent.click(screen.getByRole('button', { name: label }))
      fireEvent.change(screen.getByRole('textbox'), { target: { value: question } })
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
      const msg = send.mock.calls[send.mock.calls.length - 1][0]
      expect(msg).toMatchObject({ type: 'message', session_id, loop_mode: 'normal', content: question, busy_action: action })
      expect(msg.turn_id).toEqual(expect.any(String))
      expect(ids.has(msg.turn_id!)).toBe(false)
      ids.add(msg.turn_id!)
      if (action === 'queue') expect(msg).not.toHaveProperty('target_turn_id')
      else expect(msg.target_turn_id).toBe('writer')
      expect(screen.getByRole('button', { name: 'Steer' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByRole('button', { name: 'Queue' })).toBeVisible()
      act(() => receive({
        type: 'response', session_id, content: `reply: ${action}`,
        metadata: { _side_reply: true, turn_id: msg.turn_id, busy_action: action, parent_turn_id: 'writer' },
      }))
      expect(screen.getByText(`reply: ${action}`).closest('[data-side-reply]')).toHaveAttribute('data-side-reply', action)
      expect(screen.getByTestId('subagent-wait')).toHaveTextContent('17s elapsed')
      expect(useAgentStore.getState().activeTurnIdBySession[session_id]).toBe('writer')
    }
    expect(send.mock.calls.filter(([msg]) => msg.type === 'message')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'stop', turn_id: 'writer' }))
  })

  it('only interrupts the selected turn on send, then defaults to Steer for the replacement', () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const session_id = 'chat-interrupt'
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: session_id })
    useSettingsStore.setState({ language: 'zh' })
    const receive = useAgentStore.getState().handleWsMessage
    receive({ type: 'turn_started', session_id, content: '', metadata: { turn_id: 'original' } })
    render(<AgentPanel />)
    send.mockClear() // Ignore the initial session bind.
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '改问一个新问题' } })
    fireEvent.click(screen.getByRole('button', { name: '打断' }))
    expect(screen.getByText(/发送时停止当前任务/)).toBeVisible()
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('agent-send'))
    expect(send).toHaveBeenCalledTimes(1)
    const message = send.mock.calls[0][0]
    expect(message).toMatchObject({
      type: 'message', busy_action: 'interrupt', target_turn_id: 'original', content: '改问一个新问题',
    })
    expect(message.turn_id).not.toBe('original')
    expect(screen.getByTestId('agent-stop')).toBeDisabled()
    act(() => {
      receive({ type: 'turn_finished', session_id, content: '', metadata: { turn_id: 'original', stop_reason: 'stopped' } })
      receive({ type: 'turn_started', session_id, content: '', metadata: { turn_id: message.turn_id } })
    })
    expect(screen.getByTestId('agent-stop')).toBeEnabled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'next instruction' } })
    expect(screen.getByRole('button', { name: '调整' })).toHaveAttribute('aria-pressed', 'true')
    expect(useAgentStore.getState().activeTurnIdBySession[session_id]).toBe(message.turn_id)
  })

  it('restores a Team writer, keeps its bubble live and targets a queued task only after it starts', () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const session_id = 'chat-team'
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({
      activeChatId: session_id,
      chats: [{ id: session_id, title: 'Team', createdAt: 0, updatedAt: 0, agentProfile: 'team' }],
    })
    useSettingsStore.setState({ language: 'zh' })
    const store = useAgentStore.getState()
    store.syncActiveTurns(session_id, [{ turn_id: 'restored', workflow_run_id: null }])
    const delta = (content: string) => store.handleWsMessage({
      type: 'stream_delta', session_id, content, metadata: { speaker: 'critic', stream_id: 'draft' },
    })
    delta('Original')
    render(<AgentPanel />)
    const submit = (value: string) => {
      fireEvent.change(screen.getByRole('textbox'), { target: { value } })
      fireEvent.click(screen.getByTestId('agent-send'))
      return send.mock.calls[send.mock.calls.length - 1][0]
    }
    expect(screen.getByRole('button', { name: '调整' })).toHaveAttribute('aria-pressed', 'true')
    expect(submit('@Critic rewrite the results')).toMatchObject({
      busy_action: 'steer', agent_profile: 'team', target_turn_id: 'restored',
    })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Next' } })
    fireEvent.click(screen.getByRole('button', { name: '排队' }))
    const queued = submit('Next')
    expect(queued.busy_action).toBe('queue')
    expect(queued).not.toHaveProperty('target_turn_id')
    act(() => {
      store.handleWsMessage({
        type: 'response', session_id, content: 'Queued.',
        metadata: { _side_reply: true, busy_action: 'queue', turn_id: queued.turn_id, parent_turn_id: 'restored' },
      })
      delta(' reply')
      store.flushStreamDeltas()
    })
    expect(screen.getByTestId('team-bubble-critic')).toHaveTextContent('Original reply')
    expect(screen.getByText('Queued.')).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent('正在生成回复')
    expect(useAgentStore.getState().activeTurnIdBySession[session_id]).toBe('restored')
    act(() => {
      store.handleWsMessage({ type: 'turn_finished', session_id, content: '', metadata: { turn_id: 'restored' } })
      store.handleWsMessage({ type: 'turn_started', session_id, content: '', metadata: { turn_id: queued.turn_id } })
    })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Add a note' } })
    expect(screen.getByRole('button', { name: '调整' })).toHaveAttribute('aria-pressed', 'true')
    expect(submit('Add a note')).toMatchObject({ busy_action: 'steer', target_turn_id: queued.turn_id })
    fireEvent.click(screen.getByTestId('agent-stop'))
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'stop', turn_id: queued.turn_id }))
  })

  it('queues commands explicitly and never targets a side message when the writer is unknown after reconnect', () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const session_id = 'chat-reconnect'
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: session_id })
    const store = useAgentStore.getState()
    store.markSessionPending(session_id, 'old')
    store.setConnected(false)
    store.setConnected(true)
    store.handleWsMessage({ type: 'tool_call', session_id, content: 'source_check()' })
    render(<AgentPanel />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '/help' } })
    expect(screen.getByRole('button', { name: 'Steer' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Queue' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Commands, skills and attachments run as queued tasks')).toBeVisible()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ busy_action: 'queue', content: '/help' }))
    fireEvent.change(input, { target: { value: '/tmp/example.md is missing' } })
    expect(screen.getByRole('button', { name: 'Interrupt' })).toBeDisabled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ busy_action: 'steer' }))
    expect(send.mock.calls.every(([msg]) => msg.target_turn_id === undefined)).toBe(true)
    expect(screen.getByRole('status')).toHaveTextContent('Running a tool')
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'stop', turn_id: undefined }))
  })

  it('promotes a chat into a chosen workflow from the dropdown', () => {
    useChatStore.setState({
      chats: [{ id: 'chat-promote', title: 'MRI study', createdAt: 0, updatedAt: 0 }],
      activeChatId: 'chat-promote',
      workspaceKey: 'ws',
    })
    useProjectStore.setState({ appMode: 'normal', selectedTaskId: null })
    useAgentStore.setState({ logsByProject: { 'chat-promote': [] } })

    render(<AgentPanel />)
    const trigger = screen.getByRole('button', { name: 'Turn into project' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    fireEvent.click(trigger)
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Research'),
      expect.stringContaining('Experiment'),
      expect.stringContaining('Delivery'),
    ])
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(useUiStore.getState().promotion).toBeNull()

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /Experiment/ }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(useUiStore.getState().promotion).toEqual({ chatId: 'chat-promote', moduleType: 'experiment' })
  })

  it('does not show a global AUTO badge without an experiment Run', () => {
    useProjectStore.setState({
      appMode: 'project',
      selectedTaskId: 'PRJ-0001',
      mode: 'auto',
      agentProfile: 'research',
    })

    render(<AgentPanel />)

    expect(screen.queryByText('AUTO')).not.toBeInTheDocument()
  })

  it.each(['auto', 'manual'] as const)('shows the selected experiment mode: %s', (mode) => {
    useProjectStore.setState({ appMode: 'project', selectedTaskId: 'PRJ-0001', mode: mode === 'auto' ? 'manual' : 'auto' })
    useWorkflowStore.setState({
      selectedRunByProject: { 'PRJ-0001': 'experiment-run' },
      snapshots: { 'PRJ-0001': { runs: [{ run_id: 'experiment-run', module_type: 'experiment',
        status: 'running', module_data: { experiment_execution_mode: mode } }] } },
    } as never)
    render(<AgentPanel />)
    expect(screen.getByText(mode.toUpperCase())).toBeInTheDocument()
    expect(screen.queryByText(mode === 'auto' ? 'MANUAL' : 'AUTO')).not.toBeInTheDocument()
  })

  it('hides the AUTO badge in normal mode even when mode is still auto', () => {
    // mode may remain "auto" from a prior project session — the badge must
    // not leak into normal chat where the manual/auto toggle is hidden.
    useProjectStore.setState({
      appMode: 'normal',
      selectedTaskId: null,
      mode: 'auto',
      agentProfile: 'research',
    })
    useAgentStore.setState({ logsByProject: {} })

    render(<AgentPanel />)

    expect(screen.queryByText('AUTO')).not.toBeInTheDocument()
  })
})

describe('AgentPanel knowledge bases', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAgentStore.setState(initialAgentState, true)
    useProjectStore.setState(initialProjectState, true)
    useChatStore.setState(initialChatState, true)
    useSettingsStore.setState({ ...initialSettingsState, language: 'en' }, true)
    useUiStore.setState(initialUiState, true)
    useWorkflowStore.setState(initialWorkflowState, true)
    useAgentStore.setState({ connected: true, logsByProject: {} })
    useKnowledgeStore.setState({
      bases: [{ id: 'kb_a', name: 'Specs', description: '', created_at: '', updated_at: '', sources: 1, documents: 1, chunks: 3 }],
      loaded: true,
      loadBases: async () => {},
      loadProjectBases: async () => {},
      chatBases: { 'chat-kb': ['kb_a'] },
      projectBases: { 'PRJ-0001': ['kb_a'] },
    })
  })

  const sentMessage = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((call) => call[0] as Record<string, unknown>).find((p) => p?.type === 'message')

  it('sends the chat selection with Quick Chat messages', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useChatStore.setState({
      chats: [{ id: 'chat-kb', title: '', createdAt: 0, updatedAt: 0 }],
      activeChatId: 'chat-kb',
      workspaceKey: 'ws',
    })
    useProjectStore.setState({ appMode: 'normal', selectedTaskId: null })
    render(<AgentPanel />)

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'what is the latency budget?' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: false })
    expect(sentMessage(sendSpy)).toEqual(expect.objectContaining({ selected_kb_ids: ['kb_a'] }))
  })

  it('leaves project messages to the project attachment', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useProjectStore.setState({ selectedTaskId: 'PRJ-0001', mode: 'manual', agentProfile: 'research' })
    render(<AgentPanel />)

    expect(screen.getByRole('button', { name: 'Knowledge' })).toHaveAttribute('title', 'Knowledge · Specs')
    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'hello' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: false })
    expect(sentMessage(sendSpy)).not.toHaveProperty('selected_kb_ids')
  })
})

describe('AgentPanel talking to a module Run', () => {
  const makeRun = (status: WorkflowRun['status']): WorkflowRun => ({
    schema_version: 1,
    workflow_contract_version: 1,
    run_id: 'run-init',
    project_id: 'PRJ-0001',
    module_type: 'initiation',
    label: 'Literature review',
    status,
    revision: 3,
    created_at: '2026-10-30T00:00:00Z',
    updated_at: '2026-10-30T00:00:00Z',
    inputs: [],
    outputs: status === 'completed' ? ['artifact-report'] : [],
    attempt: { number: 1 },
    attempts: [],
    conversation_key: 'ui:PRJ-0001:run:run-init',
    last_project_sequence: 3,
    last_run_sequence: 3,
    module_data: {},
  })
  const snapshotOf = (run: WorkflowRun): WorkflowSnapshot => ({
    workflow_contract_version: 1,
    project_id: 'PRJ-0001',
    project_sequence: 3,
    workflow: {
      contract_version: 1,
      status: 'active',
      revision: 3,
      last_project_sequence: 3,
      selected_run_id: run.run_id,
      handoff_policy: { mode: 'manual', interrupt_grace_seconds: 10, rules: [] },
    },
    runs: [run],
  })

  beforeEach(() => {
    clearComposerDrafts()
    vi.restoreAllMocks()
    useAgentStore.setState(initialAgentState, true)
    useProjectStore.setState(initialProjectState, true)
    useWorkflowStore.setState(initialWorkflowState, true)
    useSettingsStore.setState({ language: 'en' })
    useProjectStore.setState({ appMode: 'project', selectedTaskId: 'PRJ-0001', activeStage: 'modules', mode: 'manual', agentProfile: 'research' })
    useAgentStore.setState({ connected: true })
  })

  it.each(['reject', 'edit', 'send'])('only clears dispatched workflow drafts (%s)', async outcome => {
    const run = makeRun('created')
    let finish!: () => void
    const pending = new Promise<void>((resolve, reject) => {
      finish = () => outcome === 'reject' ? reject(new Error('unavailable')) : resolve()
    })
    vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useWorkflowStore.setState({
      snapshots: { [run.project_id]: snapshotOf(run) },
      selectedRunByProject: { [run.project_id]: run.run_id },
      commandRun: vi.fn().mockReturnValue(pending),
    })
    render(<AgentPanel />)
    const input = screen.getByTestId('agent-composer-input')
    fireEvent.change(input, { target: { value: 'original' } })
    fireEvent.click(screen.getByTestId('agent-send'))
    expect(input).toHaveValue('original')
    if (outcome === 'edit') fireEvent.change(input, { target: { value: 'newer' } })
    await act(async () => finish())
    expect(input).toHaveValue(outcome === 'send' ? '' : outcome === 'edit' ? 'newer' : 'original')
  })

  it('keeps Team roles, mentions, questions, and stop ownership scoped to the selected run', () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
    const run = makeRun('paused')
    const other = { ...run, run_id: 'other' }
    const project = run.project_id
    const key = `${project}:run:${run.run_id}`
    useProjectStore.setState({ agentProfile: 'team' })
    useWorkflowStore.setState({
      snapshots: { [project]: { ...snapshotOf(run), runs: [run, other] } },
      selectedRunByProject: { [project]: run.run_id },
    })
    render(<AgentPanel />)
    expect(screen.getByTestId('team-members-bar')).toBeVisible()
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '@St', selectionStart: 3 } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('@Student ')
    fireEvent.change(input, { target: { value: '@Student check the data' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'message', session_id: project, workflow_run_id: run.run_id, workflow_module_type: 'initiation',
      agent_profile: 'team', loop_mode: 'project', content: '@Student check the data',
    }))
    const receive = useAgentStore.getState().handleWsMessage
    const metadata = { workflow_run_id: run.run_id, turn_id: 'writer' }
    act(() => {
      receive({ type: 'turn_started', session_id: project, content: '', metadata })
      receive({ type: 'stream_delta', session_id: project, content: 'Checking', metadata: { ...metadata, speaker: 'student' } })
      receive({ type: 'stream_end', session_id: project, content: '', metadata: { ...metadata, speaker: 'student' } })
      receive({ type: 'user_interaction', session_id: project, content: '', metadata: {
        ...metadata,
        user_interaction: { kind: 'question', interaction_id: 'ask', speaker: 'student', task_id: 'task-1',
          questions: [{ id: 'q', question: 'Which dataset?', kind: 'text', options: [] }] },
      } })
    })
    expect(useAgentStore.getState().logsByProject[key].map((entry) => entry.metadata)).toMatchObject([
      { speaker: 'user', workflow_run_id: run.run_id }, { speaker: 'student', workflow_run_id: run.run_id },
    ])
    expect(screen.getByTestId('team-bubble-student')).toHaveTextContent('Checking')
    expect(screen.getByTestId('ask-user-card')).toHaveTextContent('Which dataset?')
    expect(screen.queryByTestId('busy-actions')).toBeNull()
    fireEvent.change(input, { target: { value: '@Cr', selectionStart: 3 } })
    expect(screen.getByRole('listbox')).toBeVisible()
    act(() => useWorkflowStore.getState().selectRun(project, other.run_id))
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByTestId('team-bubble-student')).toBeNull()
    expect(screen.queryByTestId('ask-user-card')).toBeNull()
    act(() => useWorkflowStore.getState().selectRun(project, run.run_id))
    fireEvent.click(screen.getByTestId('agent-stop'))
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'stop', session_id: project, workflow_run_id: run.run_id, turn_id: 'writer',
    }))
  })

  it('enqueues a created run without losing its custom profile or inheriting Team from history', async () => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const commandRun = vi.fn().mockResolvedValue(undefined)
    const run = makeRun('created')
    useProjectStore.setState({ agentProfile: 'custom:review' })
    useWorkflowStore.setState({
      snapshots: { 'PRJ-0001': snapshotOf(run) }, selectedRunByProject: { 'PRJ-0001': run.run_id }, commandRun,
    })
    useAgentStore.getState().addLog('PRJ-0001:run:run-init', {
      id: 'old', timestamp: '', content: 'Previous proposal', type: 'response', metadata: { speaker: 'supervisor' },
    })
    render(<AgentPanel />)
    expect(screen.queryByTestId('team-members-bar')).toBeNull()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Check this' } })
    fireEvent.click(screen.getByTestId('agent-send'))
    expect(commandRun).toHaveBeenCalledWith('PRJ-0001', run.run_id, 'enqueue')
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message', session_id: 'PRJ-0001', workflow_run_id: run.run_id, workflow_module_type: 'initiation',
      agent_profile: 'custom:review', loop_mode: 'project', content: 'Check this',
    })))
  })

  it.each(['resolve', 'reject'])('ignores a cancelled Team enqueue that later settles (%s) during a new turn', async (result) => {
    const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const run = makeRun('created')
    const key = `${run.project_id}:run:${run.run_id}`
    let finish!: () => void
    const commandRun = vi.fn().mockReturnValue(new Promise<void>((resolve, reject) => {
      finish = () => result === 'resolve' ? resolve() : reject(new Error('cancelled'))
    }))
    useProjectStore.setState({ agentProfile: 'team' })
    useWorkflowStore.setState({
      snapshots: { [run.project_id]: snapshotOf(run) },
      selectedRunByProject: { [run.project_id]: run.run_id }, commandRun,
    })
    render(<AgentPanel />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Cancelled draft' } })
    fireEvent.click(screen.getByTestId('agent-send'))
    const writer = useAgentStore.getState().activeTurnIdBySession[key]
    expect(writer).toEqual(expect.any(String))
    fireEvent.click(screen.getByTestId('agent-stop'))
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'stop', turn_id: writer, workflow_run_id: run.run_id,
    }))
    await act(async () => {
      const store = useAgentStore.getState()
      store.handleWsMessage({ type: 'stop_ack', session_id: run.project_id, content: '', metadata: { workflow_run_id: run.run_id } })
      store.markSessionPending(key, 'new-turn')
      finish()
    })
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'message' }))
    expect(useAgentStore.getState().activeTurnIdBySession[key]).toBe('new-turn')
    expect(useAgentStore.getState().isSessionStreaming(key)).toBe(true)
  })

  it('sends a revision request for a completed Run with the selected deliverable', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const run = makeRun('completed')
    useWorkflowStore.setState({ snapshots: { 'PRJ-0001': snapshotOf(run) }, selectedRunByProject: { 'PRJ-0001': run.run_id } })
    render(<AgentPanel />)

    const textarea = screen.getByPlaceholderText('Ask for changes, e.g. polish the selected deliverable...')
    expect(textarea).not.toBeDisabled()
    fireEvent.change(textarea, { target: { value: 'Polish the summary' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    const sent = sendSpy.mock.calls.map((call) => call[0]).filter((p) => p?.type === 'message')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      content: 'Polish the summary',
      workflow_run_id: 'run-init',
      workflow_selection: { run_id: 'run-init', artifact_ids: ['artifact-report'] },
    })
  })

  it('lets the user reply in the chat while a confirmation is pending', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    const run = makeRun('waiting_input')
    useWorkflowStore.setState({ snapshots: { 'PRJ-0001': snapshotOf(run) }, selectedRunByProject: { 'PRJ-0001': run.run_id } })
    render(<AgentPanel />)

    const textarea = screen.getByPlaceholderText('Reply here, or use the form above...')
    fireEvent.change(textarea, { target: { value: 'Why only PubMed?' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    const sent = sendSpy.mock.calls.map((call) => call[0]).filter((p) => p?.type === 'message')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ content: 'Why only PubMed?', workflow_run_id: 'run-init' })
  })

  it('shows the pending interaction form inside the conversation', () => {
    const run = {
      ...makeRun('waiting_input'),
      module_data: {
        confirmation_policy: { mode: 'required' },
        interaction: {
          interaction_id: 'brief-1',
          interaction_type: 'approve_delivery_brief',
          title: 'Confirm the Exp001 report brief',
          prompt: 'Audience, format and outline.',
          choices: [{ id: 'approve', value: 'approve', label: 'Approve' }, { id: 'revise', value: 'revise', label: 'Revise' }],
          response_schema: { type: 'object', required: ['selection'] },
          allow_freeform: true,
        },
      },
    }
    useWorkflowStore.setState({ snapshots: { 'PRJ-0001': snapshotOf(run) }, selectedRunByProject: { 'PRJ-0001': run.run_id } })
    render(<AgentPanel />)

    expect(screen.getByText('Confirm the Exp001 report brief')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(screen.queryByText('Send a message to start')).not.toBeInTheDocument()
  })

  it('still blocks the composer for a cancelled Run', () => {
    const run = makeRun('cancelled')
    useWorkflowStore.setState({ snapshots: { 'PRJ-0001': snapshotOf(run) }, selectedRunByProject: { 'PRJ-0001': run.run_id } })
    render(<AgentPanel />)
    expect(screen.getByRole('textbox')).toBeDisabled()
  })
})
