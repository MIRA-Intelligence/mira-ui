import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectDesktopTray } from './desktopTray'
import type { TrayCommand, TrayRequest, TrayState } from '@/lib/desktopTray'
import { trayPreferences } from '@/lib/desktopTray'
import { useSettingsStore } from '@/stores/settingsStore'
import { useChatStore } from '@/stores/chatStore'
import { useAgentStore } from '@/stores/agentStore'
import { useProjectStore } from '@/stores/projectStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import { usePrivacyStore } from '@/stores/privacyStore'
import { useOutboundConfirmStore } from '@/stores/outboundConfirmStore'
import { useGlobalVoiceStore } from '@/stores/globalVoiceStore'
import { installLocalStorage } from '@/test/localStorage'
import type { ProjectTask, WorkflowSnapshot, WsResponse } from '@/types'

const fake = vi.hoisted(() => ({
  send: vi.fn(), reveal: vi.fn(async () => {}), reply: vi.fn(), message: (_m: WsResponse) => {},
}))
vi.mock('./websocket', () => ({ wsClient: {
  connected: true, send: fake.send,
  onMessage: (fn: typeof fake.message) => { fake.message = fn; return vi.fn() },
} }))

let snapshot: TrayState
let receive: (request: TrayRequest) => void
let dispose: (() => void) | undefined
const action = (command: TrayCommand, scope = snapshot.scope) => receive({ requestId: 1, scope, command })
const reset = [useChatStore, useSettingsStore, useAgentStore, usePrivacyStore, useProjectStore, useWorkflowStore,
  useOutboundConfirmStore, useGlobalVoiceStore].map(store => {
  const initial = store.getState()
  return () => (store.setState as (v: unknown, replace: true) => void)(initial, true)
})
beforeEach(() => {
  installLocalStorage()
  reset.forEach(fn => fn())
  window.electronAPI = {
    platform: 'win32', revealMainWindow: fake.reveal, replyTray: fake.reply,
    updateTray: (value: TrayState) => { snapshot = value },
    onTrayCommand: (cb: typeof receive) => { receive = cb; return vi.fn() },
  } as never
  useSettingsStore.setState({ deploymentMode: 'localBundle', globalVoiceEnabled: false })
  useChatStore.setState({ workspaceKey: 'test' })
  useAgentStore.setState({ connected: true, turnEventsSupported: true })
  dispose = connectDesktopTray()
})
afterEach(() => { dispose?.(); delete window.electronAPI })

it('migrates only pre-existing voice users to close-to-background and respects separate saved options', () => {
  expect(trayPreferences(null, false)).toMatchObject({ visible: true, background: false })
  expect(trayPreferences(null, true).background).toBe(true)
  expect(trayPreferences({ background: false, visible: false }, true)).toMatchObject({ visible: false, background: false })
})

it('sends one new chat without voice, preserves selection and opens only the matching result', () => {
  const id = useChatStore.getState().createChat()
  action({ type: 'send', text: '  test  ' })
  expect(fake.send).toHaveBeenCalledOnce()
  const frame = fake.send.mock.calls[0][0]
  expect(frame).toMatchObject({ content: 'test', loop_mode: 'normal' })
  expect(useChatStore.getState().activeChatId).toBe(id)
  expect(snapshot.last).toBe(id)
  expect(snapshot.tasks[0]).toMatchObject({ id: frame.session_id, status: 'running', title: 'test' })
  fake.message({ type: 'turn_finished', content: '', session_id: frame.session_id, metadata: { turn_id: 'other' } })
  expect(fake.reveal).not.toHaveBeenCalled()
  fake.message({ type: 'turn_finished', content: '', session_id: frame.session_id, metadata: { turn_id: frame.turn_id } })
  expect(useChatStore.getState().activeChatId).toBe(frame.session_id)
  expect(fake.reveal).toHaveBeenCalledOnce()
})

it('marks a paused model request as waiting and switches back on resume', () => {
  action({ type: 'send', text: 'process' })
  const { session_id, turn_id } = fake.send.mock.calls[0][0]
  const receive = useAgentStore.getState().handleWsMessage
  receive({ type: 'turn_started', session_id, content: '', metadata: { turn_id } })
  const pause: WsResponse = { type: 'progress', session_id, content: '', metadata: {
    turn_id, _activity_ping: true, _activity_phase: 'retry',
    _model_recovery: { paused: true, id: 'wait', model: 'primary' },
  } }
  receive(pause)
  fake.message(pause)
  expect(snapshot.tasks[0].status).toBe('waiting')
  expect(fake.reveal).toHaveBeenCalledOnce()
  receive({ type: 'progress', session_id, content: '', metadata: {
    turn_id, _activity_ping: true, _activity_phase: 'model',
  } })
  expect(snapshot.tasks[0].status).toBe('running')
})

it('keeps quiet results unread and masks private and hidden titles before IPC', () => {
  action({ type: 'quiet' })
  action({ type: 'send', text: 'sensitive title' })
  const { session_id, turn_id } = fake.send.mock.calls[0][0]
  usePrivacyStore.getState().notePrivate(session_id)
  const end = { type: 'turn_finished', session_id, content: '', metadata: { turn_id } } as WsResponse
  useAgentStore.getState().handleWsMessage(end)
  fake.message(end)
  expect(fake.reveal).not.toHaveBeenCalled()
  expect(snapshot.tasks[0]).toMatchObject({ status: 'done', title: '', unread: true })
  expect(JSON.stringify(snapshot)).not.toContain('sensitive title')
  action({ type: 'open', id: session_id })
  expect(useChatStore.getState().activeChatId).toBe(session_id)
  expect(snapshot.tasks[0].unread).toBe(false)
  useSettingsStore.getState().setTray({ hideTitles: true })
  action({ type: 'send', text: 'another title' })
  expect(snapshot.tasks[0].title).toBe('')
})

it('blocks stale, empty, offline or failed requests without creating phantom chats', () => {
  const scope = snapshot.scope
  useChatStore.getState().loadForWorkspace('other')
  action({ type: 'send', text: 'stale' }, scope)
  action({ type: 'send', text: '  ' })
  useAgentStore.getState().setConnected(false)
  action({ type: 'send', text: 'offline' })
  expect(fake.send).not.toHaveBeenCalled()
  useAgentStore.getState().setConnected(true)
  fake.send.mockImplementationOnce(() => { throw Error('socket closed') })
  action({ type: 'send', text: 'failed' })
  expect(useChatStore.getState().chats).toHaveLength(0)
  expect(fake.reply.mock.calls.map(([r]) => r.ok)).toEqual([false, false, false, false])
})

it('opens the correct project run without granting permission and clears the wait when resolved', () => {
  useProjectStore.setState({ tasks: [{ id: 'P', label: 'Project', experiments: [] } as unknown as ProjectTask] })
  const id = 'P:run:r'
  useAgentStore.getState().addUserInteraction(id, { kind: 'question', interaction_id: 'ask', questions: [] })
  expect(snapshot.tasks[0]).toMatchObject({ id, status: 'waiting', project: true })
  action({ type: 'open', id })
  expect(useProjectStore.getState().selectedTaskId).toBe('P')
  expect(useWorkflowStore.getState().selectedRunByProject.P).toBe('r')
  expect(fake.send).not.toHaveBeenCalled()
  useAgentStore.getState().resolveUserInteraction(id, 'ask')
  expect(snapshot.tasks).toEqual([])
})

it('pauses and resumes the global shortcut without changing tray or voice preferences', () => {
  useSettingsStore.setState({ globalVoiceEnabled: true })
  useGlobalVoiceStore.setState({ registration: { enabled: true } })
  action({ type: 'voice' })
  expect(snapshot).toMatchObject({ visible: true, voice: 'paused' })
  expect(useSettingsStore.getState().globalVoiceEnabled).toBe(true)
  action({ type: 'voice' })
  expect(snapshot.voice).toBe('ready')
  useSettingsStore.getState().setGlobalVoiceEnabled(false)
  expect(snapshot).toMatchObject({ visible: true, voice: 'off' })
})

it('reflects workflow waits and completion even without a streaming agent', () => {
  useProjectStore.setState({ tasks: [{ id: 'P', label: 'Project', experiments: [] } as unknown as ProjectTask] })
  const update = (status: string) => useWorkflowStore.setState({ snapshots: {
    P: { runs: [{ project_id: 'P', run_id: 'R', module_type: 'planning', status }] } as WorkflowSnapshot,
  } })
  update('running')
  expect(snapshot.tasks[0].status).toBe('running')
  update('waiting_input')
  expect(snapshot.tasks[0].status).toBe('waiting')
  action({ type: 'open', id: 'P:run:R' })
  expect(useProjectStore.getState()).toMatchObject({ selectedTaskId: 'P', activeStage: 'plan' })
  expect(useWorkflowStore.getState().selectedRunByProject.P).toBe('R')
  expect(fake.send).not.toHaveBeenCalled()
  update('completed')
  expect(snapshot.tasks[0]).toMatchObject({ id: 'P:run:R', status: 'done', unread: true })
  useAgentStore.getState().handleWsMessage({ type: 'turn_finished', content: '', session_id: 'P',
    metadata: { workflow_run_id: 'R', turn_id: 'last-turn', stop_reason: 'waiting_input' } })
  expect(snapshot.tasks[0]).toMatchObject({ id: 'P:run:R', status: 'done' })
})
