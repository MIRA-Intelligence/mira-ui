import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { wsClient } from '@/services/websocket'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { clearComposerDrafts } from '@/stores/composerDrafts'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSkillPluginsStore } from '@/stores/skillPluginsStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import type { LogEntry, UserInteractionRequest, WorkflowRun, WorkflowSnapshot } from '@/types'
import { AgentPanel } from './AgentPanel'

const initialAgent = useAgentStore.getState()
const initialChat = useChatStore.getState()
const initialProject = useProjectStore.getState()
const initialSettings = useSettingsStore.getState()
const initialSkills = useSkillPluginsStore.getState()
const initialWorkflow = useWorkflowStore.getState()
const sessionId = 'scroll-session'
const entry = (id: string, type: LogEntry['type'] = 'response'): LogEntry => ({
  id, type, content: id, timestamp: '2026-12-25T00:00:00Z', metadata: {},
})
const question: UserInteractionRequest = {
  interaction_id: 'scroll-question', kind: 'question', locale: 'en',
  questions: [{ id: 'q', question: 'Which folder?', kind: 'text', options: [], required: true }],
}

// jsdom has no layout: model browser scroll geometry, including scrollTop's
// upper bound, while rendering the real panel and processing real store events.
function mountStream() {
  render(<AgentPanel />)
  const stream = screen.getByTestId('agent-message-stream')
  const geometry = { height: 2000, top: 1500 }
  Object.defineProperties(stream, {
    clientHeight: { configurable: true, get: () => 500 },
    scrollHeight: { configurable: true, get: () => geometry.height },
    scrollTop: {
      configurable: true, get: () => geometry.top,
      set: (value: number) => { geometry.top = Math.max(0, Math.min(value, geometry.height - 500)) },
    },
  })
  const scrollTo = (top: number) => {
    stream.scrollTop = top
    fireEvent.scroll(stream)
  }
  scrollTo(1500)
  return { stream, geometry, scrollTo }
}

function receive(type: 'stream_delta' | 'stream_end' | 'progress' | 'response', content: string) {
  act(() => {
    useAgentStore.getState().handleWsMessage({ type, content, session_id: sessionId })
    useAgentStore.getState().flushStreamDeltas()
  })
}

describe('AgentPanel scroll following', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    clearComposerDrafts()
    useAgentStore.setState(initialAgent, true)
    useChatStore.setState({ ...initialChat, activeChatId: sessionId }, true)
    useProjectStore.setState({ ...initialProject, appMode: 'project', selectedTaskId: sessionId }, true)
    useSettingsStore.setState({ ...initialSettings, language: 'en' }, true)
    useSkillPluginsStore.setState(initialSkills, true)
    useWorkflowStore.setState(initialWorkflow, true)
    useAgentStore.setState({
      connected: true,
      logsByProject: { [sessionId]: [entry('Earlier conversation')] },
      streamingBySession: { [sessionId]: true },
    })
    vi.spyOn(wsClient, 'send').mockImplementation(() => {})
  })

  it.each(['normal', 'project'] as const)('keeps history in place throughout a running %s task', (appMode) => {
    useProjectStore.setState({ appMode })
    const { stream, geometry, scrollTo } = mountStream()
    scrollTo(600)

    geometry.height += 100
    receive('stream_delta', 'First tokens')
    expect(stream.scrollTop).toBe(600)
    geometry.height += 100
    receive('stream_delta', ' and more text')
    expect(screen.getByText('First tokens and more text')).toBeInTheDocument()
    expect(stream.scrollTop).toBe(600)
    receive('stream_end', '')
    geometry.height += 100
    receive('progress', 'Checking the files')
    expect(stream.scrollTop).toBe(600)
    geometry.height += 100
    receive('response', 'Task completed')
    act(() => useAgentStore.getState().markSessionIdle(sessionId))
    expect(screen.getByText('Task completed')).toBeInTheDocument()
    expect(stream.scrollTop).toBe(600)
  })

  it('follows new messages and streaming text at the bottom, and resumes after scrolling back down', () => {
    const { stream, geometry, scrollTo } = mountStream()
    geometry.height = 2200
    receive('stream_delta', 'First')
    expect(stream.scrollTop).toBe(1700)
    geometry.height = 2400
    receive('stream_delta', ' second')
    expect(stream.scrollTop).toBe(1900)

    scrollTo(600)
    geometry.height = 2600
    receive('stream_delta', ' third')
    expect(stream.scrollTop).toBe(600)
    scrollTo(2100)
    geometry.height = 2800
    receive('stream_delta', ' fourth')
    expect(stream.scrollTop).toBe(2300)
  })

  it.each(['session', 'engine'] as const)('starts at the latest message after switching %s with identical log lengths', (target) => {
    const { stream, scrollTo } = mountStream()
    scrollTo(600)
    act(() => {
      if (target === 'session') {
        useAgentStore.getState().addLog('another-session', entry('Another conversation'))
        useProjectStore.setState({ selectedTaskId: 'another-session' })
      } else {
        useSettingsStore.setState({ apiUrl: 'http://127.0.0.1:29999' })
      }
    })
    expect(stream.scrollTop).toBe(1500)
  })

  it('follows initially loaded history but preserves the reader position on a history refresh', () => {
    useAgentStore.setState({ logsByProject: {}, streamingBySession: {} })
    const { stream, geometry, scrollTo } = mountStream()
    act(() => useAgentStore.getState().hydrateLogs(sessionId, [entry('Loaded history')]))
    expect(stream.scrollTop).toBe(1500)
    scrollTo(600)
    geometry.height = 2400
    act(() => useAgentStore.getState().hydrateLogs(sessionId, [entry('Loaded history'), entry('More history')]))
    expect(stream.scrollTop).toBe(600)
  })

  it('does not jump to a question arriving together with a new message', () => {
    const { stream, scrollTo } = mountStream()
    scrollTo(600)
    act(() => {
      useAgentStore.getState().addLog(sessionId, entry('A question follows'))
      useAgentStore.getState().addUserInteraction(sessionId, question)
    })
    expect(screen.getByText('Which folder?')).toBeInTheDocument()
    expect(stream.scrollTop).toBe(600)
  })

  it('cancels a pending question scroll when the user scrolls up before the animation frame', () => {
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const { stream, scrollTo } = mountStream()
    act(() => useAgentStore.getState().addUserInteraction(sessionId, question))
    expect(frames.length).toBeGreaterThan(0)
    scrollTo(600)
    act(() => frames.forEach((callback) => callback(0)))
    expect(stream.scrollTop).toBe(600)
  })

  it('does not jump when a workflow begins waiting for confirmation', () => {
    const run: WorkflowRun = {
      schema_version: 1, workflow_contract_version: 1, label: 'Review', revision: 1,
      project_id: sessionId, run_id: 'run-scroll', module_type: 'initiation', status: 'running',
      created_at: '', updated_at: '', module_data: {}, inputs: [], outputs: [],
      attempt: { number: 1 }, attempts: [], conversation_key: `ui:${sessionId}:run:run-scroll`,
      last_project_sequence: 1, last_run_sequence: 1,
    }
    const snapshot = { project_id: sessionId, runs: [run] } as WorkflowSnapshot
    useWorkflowStore.setState({
      snapshots: { [sessionId]: snapshot }, selectedRunByProject: { [sessionId]: run.run_id },
    })
    const { stream, scrollTo } = mountStream()
    scrollTo(600)
    act(() => useWorkflowStore.setState({ snapshots: { [sessionId]: { ...snapshot, runs: [{
      ...run, status: 'waiting_input', module_data: {
        interaction: {
          interaction_id: 'approve-scroll', interaction_type: 'approve_delivery_brief',
          title: 'Confirm the report brief', prompt: 'Review the outline.',
          choices: [{ id: 'approve', label: 'Approve', value: 'approve' }],
          response_schema: { type: 'object', required: ['selection'] },
        },
      },
    }] } } }))
    expect(screen.getByText('Confirm the report brief')).toBeInTheDocument()
    expect(stream.scrollTop).toBe(600)
  })

  it('still reveals the message the user explicitly sends from the composer', () => {
    const { stream, scrollTo } = mountStream()
    scrollTo(600)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Please continue' } })
    fireEvent.click(screen.getByTestId('agent-send'))
    expect(screen.getByText('Please continue')).toBeInTheDocument()
    expect(stream.scrollTop).toBe(1500)
  })
})
