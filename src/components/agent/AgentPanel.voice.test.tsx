import { clearComposerDrafts } from '@/stores/composerDrafts'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentPanel } from './AgentPanel'
import { useSettingsStore } from '@/stores/settingsStore'
import { useProjectStore } from '@/stores/projectStore'
import { useChatStore } from '@/stores/chatStore'
import { useAgentStore } from '@/stores/agentStore'
import { useAccountStore } from '@/stores/accountStore'
import { usePrivacyStore } from '@/stores/privacyStore'
import { useSkillPluginsStore } from '@/stores/skillPluginsStore'
import { wsClient } from '@/services/websocket'

const capture = vi.hoisted(() => ({ emit: (_event: any) => {} }))
vi.mock('@/services/speech', () => ({
  speechInputUnavailableReason: () => null,
  SpeechInputUnavailableError: class extends Error {},
  speechUrl: (base: string, scope: string, session: string) => `${base}/${scope}/${session}`,
  speechCapabilities: async () => ({ available: true, price_version: 'test', units_per_minute: 10000 }),
  waitForSpeechSettlement: async () => true,
  SpeechCapture: class {
    constructor(_root: string, emit: (event: any) => void) { capture.emit = emit }
    async start() { capture.emit({ type: 'listening' }) }
    connect() { capture.emit({ type: 'ready' }) }
    stop() {}
    dispose() {}
  },
}))
const initialAgent = useAgentStore.getState()
const initialSettings = useSettingsStore.getState()
const initialProject = useProjectStore.getState()
const initialChat = useChatStore.getState()

beforeEach(() => {
  clearComposerDrafts()
  vi.restoreAllMocks()
  useAgentStore.setState(initialAgent, true)
  useSettingsStore.setState(initialSettings, true)
  useProjectStore.setState(initialProject, true)
  useChatStore.setState(initialChat, true)
  const storage = new Map([['mira:speech:consent', 'test']])
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) })
  useSettingsStore.setState({ language: 'en', voiceMode: 'hold', deploymentMode: 'remoteManual' })
  useProjectStore.setState({ appMode: 'normal', selectedTaskId: 'project', mode: 'manual' })
  useChatStore.setState({ activeChatId: 'one', workspaceKey: 'workspace', chats: [] })
  useAgentStore.setState({ connected: true })
  useAccountStore.setState({ phase: 'signedIn', refresh: vi.fn(async () => {}),
    account: { signed_in: true, stale: false, me: { balance: { units: 10000 } } } as never })
  usePrivacyStore.setState({ privateSessions: {} })
  useSkillPluginsStore.setState({ load: vi.fn(async () => {}), refresh: vi.fn(async () => {}), plugins: [{
    id: 'custom', name: 'Custom', version: '1', description: '', install_path: '/skills',
    source: { type: 'directory', path: '/skills' }, enabled: { global: true, project: null, effective: true }, groups: [],
    skills: [{ id: 'example', name: 'example', path: '/skills/example/SKILL.md', group_ids: [],
      enabled: { global: true, project: null, effective: true } }],
  }] })
})
afterEach(() => vi.unstubAllGlobals())

async function startHold() {
  const mic = screen.getByRole('button', { name: 'Hold to talk' })
  await waitFor(() => expect(mic).toBeEnabled())
  fireEvent.keyDown(mic, { code: 'Space' })
  act(() => capture.emit({ type: 'final', item_id: 'a', text: 'voice only' }))
  return mic
}
function release(mic: HTMLElement) {
  fireEvent.keyUp(mic, { code: 'Space' })
  act(() => capture.emit({ type: 'closed', status: 'completed', cost_units: 100 }))
}

it.each(['normal', 'project'] as const)('sends only the held speech and keeps the draft and selected skill in %s', async appMode => {
  useProjectStore.setState({ appMode })
  const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
  render(<AgentPanel />)
  fireEvent.change(screen.getByTestId('agent-composer-input'), { target: { value: 'unsent original draft' } })
  fireEvent.click(screen.getByRole('button', { name: 'Select a skill for this task' }))
  fireEvent.click(screen.getByRole('button', { name: '$example' }))
  release(await startHold())
  const messages = send.mock.calls.map(([message]) => message).filter(message => message.type === 'message')
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({ content: 'voice only', selected_skill_ids: [], session_id: appMode === 'normal' ? 'one' : 'project' })
  expect(screen.getByTestId('agent-composer-input')).toHaveValue('unsent original draft')
  expect(screen.getByRole('button', { name: '$example ×' })).toBeVisible()
})

it('retains voice in the draft if another turn takes over before release', async () => {
  const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
  useAgentStore.getState().markSessionPending('one', 'original-writer')
  render(<AgentPanel />)
  fireEvent.change(screen.getByTestId('agent-composer-input'), { target: { value: 'draft' } })
  const mic = await startHold()
  act(() => useAgentStore.getState().handleWsMessage({ type: 'turn_started', session_id: 'one', content: '', metadata: { turn_id: 'successor' } }))
  release(mic)
  expect(send.mock.calls.filter(([message]) => message.type === 'message')).toHaveLength(0)
  expect(screen.getByTestId('agent-composer-input')).toHaveValue('draft\nvoice only')
})

it('recovers speech only in the originating conversation after switching away', async () => {
  const send = vi.spyOn(wsClient, 'send').mockImplementation(() => {})
  render(<AgentPanel />)
  fireEvent.change(screen.getByTestId('agent-composer-input'), { target: { value: 'draft' } })
  await startHold()
  const oldEmit = capture.emit
  act(() => useChatStore.setState({ activeChatId: 'two' }))
  expect(screen.getByTestId('agent-composer-input')).toHaveValue('')
  act(() => oldEmit({ type: 'closed', status: 'completed' }))
  expect(send.mock.calls.filter(([message]) => message.type === 'message')).toHaveLength(0)
  act(() => useChatStore.setState({ activeChatId: 'one' }))
  expect(screen.getByTestId('agent-composer-input')).toHaveValue('draft\nvoice only')
  act(() => useSettingsStore.setState({ apiUrl: 'http://different-engine/api' }))
  expect(screen.getByTestId('agent-composer-input')).toHaveValue('')
})
