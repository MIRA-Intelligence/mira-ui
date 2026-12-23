import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentPanel } from './AgentPanel'
import { wsClient } from '@/services/websocket'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTeamServerStore } from '@/stores/teamServerStore'
import { useAccountStore } from '@/stores/accountStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import { clearComposerDrafts, deleteSessionDrafts, draftKey, draftScope, readDraft, writeDraft } from '@/stores/composerDrafts'
import { installLocalStorage } from '@/test/localStorage'

const input = () => screen.getByTestId('agent-composer-input')
const type = (value: string) => fireEvent.change(input(), { target: { value } })
const chat = (id: string | null) => act(() => useChatStore.setState({ activeChatId: id }))
const key = (id: string) => draftKey(draftScope(), 'normal', id)
const text = '  第一行\nsecond line 👩‍💻  '

beforeEach(() => {
  installLocalStorage()
  useChatStore.setState({ workspaceKey: '/w', activeChatId: 'one' })
  useProjectStore.setState({ appMode: 'normal', selectedTaskId: 'one' })
  useSettingsStore.setState({ deploymentMode: 'localBundle', apiUrl: 'http://localhost:1234/api' })
  useAgentStore.setState({ connected: true })
  vi.spyOn(wsClient, 'send').mockImplementation(() => {})
})

afterEach(() => {
  clearComposerDrafts()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const store of [useAgentStore, useChatStore, useProjectStore, useSettingsStore, useTeamServerStore, useAccountStore, useWorkflowStore]) {
    ;(store.setState as (state: unknown, replace: true) => void)(store.getInitialState(), true)
  }
})

it('stores verbatim text on the last edit and clears only the sent or erased conversation', () => {
  const panel = render(<AgentPanel />)
  type(text)
  expect(localStorage.getItem(key('one'))).toBe(text)
  chat('two')
  expect(input()).toHaveValue('')
  type('other')
  panel.unmount()
  render(<AgentPanel />)
  expect(input()).toHaveValue('other')
  chat(null)
  expect(input()).toHaveValue('')
  expect(input()).toBeDisabled()
  chat('one')
  expect(input()).toHaveValue(text)
  expect(vi.mocked(wsClient.send).mock.calls.filter(([m]) => m.type === 'message')).toHaveLength(0)
  fireEvent.click(screen.getByTestId('agent-send'))
  expect(input()).toHaveValue('')
  expect(localStorage.getItem(key('one'))).toBeNull()
  chat('two')
  expect(input()).toHaveValue('other')
  type('')
  expect(localStorage.getItem(key('two'))).toBeNull()
  chat('one')
  expect(input()).toHaveValue('')
})

it('separates Quick Chat, project, each run and a project containing the run delimiter', () => {
  render(<AgentPanel />)
  type('chat')
  act(() => useProjectStore.setState({ appMode: 'project' }))
  expect(input()).toHaveValue('')
  type('project')
  const select = (id?: string) => act(() => useWorkflowStore.setState({ selectedRunByProject: id ? { one: id } : {} }))
  select('a')
  expect(input()).toHaveValue('')
  type('run a')
  select('b')
  expect(input()).toHaveValue('')
  type('run b')
  select('a')
  expect(input()).toHaveValue('run a')
  select()
  expect(input()).toHaveValue('project')
  act(() => useProjectStore.setState({ selectedTaskId: 'one:run:a' }))
  expect(input()).toHaveValue('')
  act(() => useProjectStore.setState({ appMode: 'normal' }))
  expect(input()).toHaveValue('chat')
})

it('separates workspaces, SSH hosts and accounts while allowing port changes', () => {
  render(<AgentPanel />)
  type(text)
  act(() => useSettingsStore.setState({ apiUrl: 'http://localhost:5432/api' }))
  expect(input()).toHaveValue(text)
  act(() => useChatStore.setState({ workspaceKey: '/other' }))
  expect(input()).toHaveValue('')
  act(() => useChatStore.setState({ workspaceKey: '/w' }))
  expect(input()).toHaveValue(text)
  const login = (id: string) => act(() => useAccountStore.setState({
    phase: 'signedIn', account: { me: { user: { id }, balance: { units: 0 } } } as never,
  }))
  login('alice')
  expect(input()).toHaveValue('')
  type('alice')
  login('bob')
  expect(input()).toHaveValue('')
  login('alice')
  expect(input()).toHaveValue('alice')
  act(() => useSettingsStore.setState({ deploymentMode: 'remoteSsh', sshHost: 'a' }))
  expect(input()).toHaveValue('')
  type('ssh a')
  act(() => useSettingsStore.setState({ sshHost: 'b' }))
  expect(input()).toHaveValue('')
  act(() => useSettingsStore.setState({ sshHost: 'a', apiUrl: 'http://localhost:2234/api' }))
  expect(input()).toHaveValue('ssh a')
  act(() => useSettingsStore.setState({ deploymentMode: 'teamServer', apiUrl: 'https://team.example/api' }))
  const team = (name: string) => act(() => useTeamServerStore.setState({ user: { name, displayName: name, roles: [] } }))
  team('alice')
  expect(input()).toHaveValue('')
  type('team')
  team('bob')
  expect(input()).toHaveValue('')
  team('alice')
  expect(input()).toHaveValue('team')
})

it('retains rejected sends without recording a phantom turn', () => {
  render(<AgentPanel />)
  type(text)
  vi.mocked(wsClient.send).mockReturnValue(false)
  fireEvent.click(screen.getByTestId('agent-send'))
  expect(input()).toHaveValue(text)
  expect(localStorage.getItem(key('one'))).toBe(text)
  expect(useAgentStore.getState().isSessionStreaming('one')).toBe(false)
})

it('falls back to memory on quota errors and removes stale disk text', () => {
  writeDraft(key('one'), 'old')
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
  render(<AgentPanel />)
  type(text)
  expect(localStorage.getItem(key('one'))).toBeNull()
  chat('two')
  expect(input()).toHaveValue('')
  chat('one')
  expect(input()).toHaveValue(text)
})

it('deleting a project removes all its runs and leaves similar IDs and chats alone', () => {
  const scope = draftScope()
  const project = draftKey(scope, 'project', 'one')
  const run = draftKey(scope, 'project', 'one', 'test')
  const other = draftKey(scope, 'project', 'one:run:test')
  for (const k of [project, run, other, key('one')]) writeDraft(k, text)
  deleteSessionDrafts(scope, 'project', 'one')
  expect([project, run, other, key('one')].map(readDraft)).toEqual(['', '', text, text])
})
