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
    expect(control?.querySelector('span[aria-hidden="true"]')).toHaveTextContent('ultra')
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
    expect(picker).toBeEnabled()
    await act(async () => resolveSave({ ...config, runtime: { ...config.runtime, reasoning_effort: 'high' } }))
    expect(picker).toHaveValue('')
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
    expect(screen.getByText('Mira is thinking...')).toBeInTheDocument()
  })

  it('starts at button height and exposes an upward resize handle', () => {
    render(<AgentPanel />)

    const textarea = screen.getByRole('textbox')
    expect(textarea).toHaveClass('h-10', 'min-h-10')
    expect(textarea).toHaveAttribute('rows', '1')
    expect(screen.getByRole('button', { name: 'Drag upward to expand the input' })).toHaveClass('cursor-ns-resize')
  })

  it('fits wrapped text up to the height limit and shrinks when the message is shortened', () => {
    render(<AgentPanel />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    vi.spyOn(textarea, 'scrollHeight', 'get').mockImplementation(() => textarea.value.length > 20 ? 300 : 40)
    fireEvent.change(textarea, { target: { value: 'one long line that wraps across the composer' } })
    expect(textarea.style.height).toBe('240px')
    fireEvent.change(textarea, { target: { value: 'short' } })
    expect(textarea.style.height).toBe('40px')
  })

  it('fills the Quick Chat composer from a home prompt without sending it', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useProjectStore.setState({ appMode: 'normal' })
    useChatStore.setState({ activeChatId: 'chat-test' })
    useUiStore.setState({ agentDraftPrompt: 'Help outline a research question' })
    render(<AgentPanel />)
    expect(screen.getByRole('textbox')).toHaveValue('Help outline a research question')
    expect(useUiStore.getState().agentDraftPrompt).toBeNull()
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

  it('supports the legacy Shift+Enter send shortcut', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
    useSettingsStore.setState({ sendShortcut: 'shift_enter' })
    render(<AgentPanel />)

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
    render(<AgentPanel />)

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'stop',
      session_id: 'PRJ-0001',
      request_id: expect.any(String),
    }))
    expect(screen.getByRole('button', { name: 'Stopping…' })).toBeDisabled()

    act(() => {
      useAgentStore.getState().handleWsMessage({
        type: 'stop_ack',
        session_id: 'PRJ-0001',
        content: 'Stopped 1 task(s).',
      })
    })
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()
  })

  it('sends selected Skills as structured message metadata', () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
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

    fireEvent.click(screen.getByRole('button', { name: 'Skill' }))
    fireEvent.click(screen.getByRole('button', { name: '$mrstation' }))
    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'analyze this dataset' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message',
      selected_skill_ids: ['mrstation'],
      turn_id: expect.any(String),
    }))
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
      fireEvent.click(screen.getByRole('button', { name: 'Skill' }))
    })

    expect(refresh).toHaveBeenCalledWith('__global__')
    expect(screen.getByRole('button', { name: '$pdf' })).toBeInTheDocument()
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

    const currentStep = screen.getByText('Mira is running: bg({"cmd": "python train.py"})')
    expect(currentStep).toBeInTheDocument()
    expect(currentStep).toHaveClass('truncate', 'whitespace-nowrap')
    expect(screen.queryByText('Mira is thinking...')).toBeNull()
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
            metadata: { _tool_hint: true },
          },
        ],
      },
    })

    render(<AgentPanel />)

    const currentStep = screen.getByText(`Mira is running: ${condensedStep.slice(0, 80)}…`)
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

    expect(screen.getByText('Mira is running: exec("python inspect.py")')).toBeInTheDocument()
    expect(screen.queryByText('Mira is thinking...')).toBeNull()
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

    expect(screen.getByText('Mira is running: write result/exports/presentation.pdf')).toBeInTheDocument()
    expect(screen.queryByText('Mira is thinking...')).toBeNull()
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

    expect(screen.getByRole('button', { name: 'Knowledge' })).toHaveTextContent('1')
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
    vi.restoreAllMocks()
    useAgentStore.setState(initialAgentState, true)
    useProjectStore.setState(initialProjectState, true)
    useWorkflowStore.setState(initialWorkflowState, true)
    useSettingsStore.setState({ language: 'en' })
    useProjectStore.setState({ appMode: 'project', selectedTaskId: 'PRJ-0001', activeStage: 'modules', mode: 'manual', agentProfile: 'research' })
    useAgentStore.setState({ connected: true })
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
