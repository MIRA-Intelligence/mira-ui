import { clearComposerDrafts, draftKey, draftScope, readDraft } from '@/stores/composerDrafts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GlobalVoiceController } from './globalVoice'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAccountStore } from '@/stores/accountStore'
import { useChatStore } from '@/stores/chatStore'
import { useAgentStore } from '@/stores/agentStore'
import { useUiStore } from '@/stores/uiStore'
import { useProjectStore } from '@/stores/projectStore'
import { useGlobalVoiceStore } from '@/stores/globalVoiceStore'
import { installLocalStorage } from '@/test/localStorage'
import type { EngineAccount } from './account'
import type { SpeechEvent } from './speech'
import type { WsResponse } from '@/types'

const fake = vi.hoisted(() => ({
  captures: [] as Array<{ emit: (event: SpeechEvent) => void; start: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }>,
  message: (_event: WsResponse) => {}, status: (_connected: boolean) => {},
  cap: vi.fn(), refresh: vi.fn(), send: vi.fn(), reveal: vi.fn(), active: vi.fn(),
  connected: true, delayedMic: false,
}))
vi.mock('./websocket', () => ({ wsClient: {
  get connected() { return fake.connected }, send: fake.send,
  onMessage: (fn: typeof fake.message) => { fake.message = fn; return vi.fn() },
  onStatus: (fn: typeof fake.status) => { fake.status = fn; return vi.fn() },
} }))
vi.mock('./speech', async importOriginal => ({
  ...await importOriginal<typeof import('./speech')>(),
  speechCapabilities: fake.cap, speechCaptureActive: fake.active,
  waitForSpeechSettlement: vi.fn(async () => true),
  SpeechCapture: class {
    constructor(_root: string, public emit: (event: SpeechEvent) => void) { fake.captures.push(this) }
    start = vi.fn(async () => { if (!fake.delayedMic) this.emit({ type: 'listening' }) })
    connect = vi.fn(); stop = vi.fn(); dispose = vi.fn()
  },
}))
const stores = [useSettingsStore, useAccountStore, useChatStore, useAgentStore, useUiStore, useProjectStore, useGlobalVoiceStore] as const
const resetStores = stores.map(store => {
  const initial = store.getState()
  return () => (store.setState as (state: unknown, replace: true) => void)(initial, true)
})
const cap = { available: true, reason: null, available_units: 100000, units_per_minute: 16667, price_version: 'v1', max_duration_ms: 300000 }
let controller: GlobalVoiceController
const tick = async () => { for (let n = 0; n < 8; n++) await Promise.resolve() }
beforeEach(() => {
  clearComposerDrafts()
  resetStores.forEach(reset => reset())
  installLocalStorage()
  localStorage.setItem('mira:speech:consent', 'v1')
  vi.clearAllMocks(); fake.captures = []; fake.connected = true; fake.delayedMic = false
  fake.active.mockReturnValue(false); fake.cap.mockResolvedValue(cap); fake.refresh.mockResolvedValue(undefined); fake.reveal.mockResolvedValue(undefined)
  window.electronAPI = { platform: 'darwin', revealMainWindow: fake.reveal } as never
  useSettingsStore.setState({ globalVoiceEnabled: true, deploymentMode: 'localBundle', apiUrl: 'http://localhost/api', wsUrl: 'ws://localhost/ws' })
  useAccountStore.setState({ phase: 'signedIn', refresh: fake.refresh, openSignIn: vi.fn(), account: {
    enabled: true, signed_in: true, stale: false, me: { user: { id: 'test-user' }, balance: { units: 100000 } },
  } as EngineAccount })
  useChatStore.setState({ workspaceKey: 'test', chats: [], activeChatId: null })
  useAgentStore.setState({ turnEventsSupported: true })
  controller = new GlobalVoiceController()
})
afterEach(() => { controller.dispose(); delete window.electronAPI; vi.useRealTimers(); vi.unstubAllGlobals() })
async function sendSpeech(text = '整理一下今天的工作') {
  controller.press(); await tick()
  const capture = fake.captures.at(-1)!
  capture.emit({ type: 'final', text, item_id: '1' })
  controller.release()
  capture.emit({ type: 'closed', status: 'completed' })
  return fake.send.mock.calls.at(-1)![0]
}
it('creates a new background chat and opens exactly that chat when its task completes', async () => {
  const original = useChatStore.getState().createChat()
  useProjectStore.setState({ appMode: 'project' })
  const message = await sendSpeech()
  expect(message).toMatchObject({ type: 'message', content: '整理一下今天的工作', loop_mode: 'normal' })
  expect(message.session_id).not.toBe(original)
  expect(useChatStore.getState().activeChatId).toBe(original)
  expect(useProjectStore.getState().appMode).toBe('project')
  expect(fake.reveal).not.toHaveBeenCalled()
  fake.message({ type: 'turn_finished', session_id: original } as WsResponse)
  fake.message({ type: 'turn_finished', content: '', session_id: message.session_id, metadata: { turn_id: 'other' } })
  expect(fake.reveal).not.toHaveBeenCalled()
  fake.message({ type: 'turn_finished', content: '', session_id: message.session_id, metadata: { turn_id: message.turn_id } })
  expect(useChatStore.getState().activeChatId).toBe(message.session_id)
  expect(useProjectStore.getState().appMode).toBe('normal')
  expect(fake.reveal).toHaveBeenCalledOnce()
  expect(useGlobalVoiceStore.getState().phase).toBe('idle')
})
it('retains text as a draft after recognition failure and never sends it', async () => {
  controller.press(); await tick()
  fake.captures[0].emit({ type: 'partial', text: '尚未说完' })
  fake.captures[0].emit({ type: 'disconnected' })
  expect(fake.send).not.toHaveBeenCalled()
  expect(readDraft(draftKey(draftScope(), 'normal', useChatStore.getState().activeChatId!))).toBe('尚未说完')
  expect(useChatStore.getState().chats[0].title).toBe('')
  expect(useChatStore.getState().chats).toHaveLength(1)
  expect(fake.captures[0].dispose).toHaveBeenCalled()
})
it('buffers local speech and allows release while capabilities are still loading', async () => {
  let resolve!: (value: typeof cap) => void
  fake.cap.mockReturnValue(new Promise(r => { resolve = r }))
  controller.press(); await tick()
  expect(useGlobalVoiceStore.getState().phase).toBe('recording')
  expect(fake.captures[0].connect).not.toHaveBeenCalled()
  controller.release()
  expect(fake.captures[0].stop).toHaveBeenCalledOnce()
  resolve(cap); await tick()
  expect(fake.captures[0].connect).toHaveBeenCalledOnce()
  fake.captures[0].emit({ type: 'final', text: '快速发言' })
  fake.captures[0].emit({ type: 'closed', status: 'completed' })
  expect(fake.send).toHaveBeenCalledOnce()
})
it('cancels a release before the microphone is ready and ignores late callbacks', async () => {
  fake.delayedMic = true
  controller.press(); controller.release(); await tick()
  fake.captures[0].emit({ type: 'listening' })
  fake.captures[0].emit({ type: 'final', text: 'late' })
  fake.captures[0].emit({ type: 'closed', status: 'completed' })
  expect(fake.captures[0].connect).not.toHaveBeenCalled()
  expect(fake.send).not.toHaveBeenCalled()
  expect(useGlobalVoiceStore.getState().phase).toBe('idle')
})
it.each(['disable', 'engine', 'account'])('cancels capture on %s changes without cross-context sends', async change => {
  controller.press(); await tick()
  if (change === 'disable') useSettingsStore.setState({ globalVoiceEnabled: false })
  if (change === 'engine') useSettingsStore.setState({ apiUrl: 'http://another/api' })
  if (change === 'account') useAccountStore.setState({ phase: 'signedOut' })
  fake.captures[0].emit({ type: 'final', text: 'stale' }); controller.release()
  fake.captures[0].emit({ type: 'closed', status: 'completed' })
  expect(fake.send).not.toHaveBeenCalled()
  expect(fake.captures[0].dispose).toHaveBeenCalled()
})
it.each(['signedOut', 'credits', 'offline', 'busy'])('rejects %s before starting the microphone', async reason => {
  if (reason === 'signedOut') useAccountStore.setState({ phase: 'signedOut' })
  if (reason === 'credits') useAccountStore.getState().account!.me!.balance.units = 0
  if (reason === 'offline') fake.connected = false
  if (reason === 'busy') fake.active.mockReturnValue(true)
  controller.press(); await tick()
  expect(fake.captures).toHaveLength(0)
  expect(fake.send).not.toHaveBeenCalled()
  expect(fake.reveal).toHaveBeenCalled()
})
it('requires consent, and agreeing waits for a new physical press', async () => {
  localStorage.removeItem('mira:speech:consent')
  controller.press(); await tick(); controller.release()
  expect(fake.captures).toHaveLength(0)
  expect(useGlobalVoiceStore.getState().consent).toEqual(cap)
  controller.acceptConsent(); await tick()
  expect(fake.captures).toHaveLength(0)
  expect(localStorage.getItem('mira:speech:consent')).toBe('v1')
  controller.press(); await tick()
  expect(fake.captures).toHaveLength(1)
})
it('discards captured audio if the price changed before authorization', async () => {
  fake.cap.mockResolvedValue({ ...cap, price_version: 'v2' })
  controller.press(); await tick()
  expect(fake.captures[0].dispose).toHaveBeenCalled()
  expect(fake.captures[0].connect).not.toHaveBeenCalled()
  expect(useGlobalVoiceStore.getState().consent?.price_version).toBe('v2')
})
it('opens a pending conversation when the agent needs user confirmation', async () => {
  const message = await sendSpeech()
  fake.message({ type: 'user_interaction', session_id: message.session_id } as WsResponse)
  expect(useChatStore.getState().activeChatId).toBe(message.session_id)
  expect(fake.reveal).toHaveBeenCalledOnce()
})
it('keeps duration-limit text as a draft instead of executing an unfinished instruction', async () => {
  controller.press(); await tick()
  fake.captures[0].emit({ type: 'final', text: '未完成的指令' })
  fake.captures[0].emit({ type: 'limit', reason: 'duration_limit' })
  controller.release(); fake.captures[0].emit({ type: 'closed', status: 'completed' })
  expect(fake.send).not.toHaveBeenCalled()
  expect(readDraft(draftKey(draftScope(), 'normal', useChatStore.getState().activeChatId!))).toBe('未完成的指令')
})

it('does not steal focus or select background voice chats during do not disturb', async () => {
  useSettingsStore.getState().setTray({ quiet: true })
  const original = useChatStore.getState().createChat()
  const message = await sendSpeech()
  for (const type of ['user_interaction', 'outbound_confirm_request', 'turn_finished'] as const) {
    fake.message({ type, content: '', session_id: message.session_id, metadata: { turn_id: message.turn_id } })
  }
  expect(fake.reveal).not.toHaveBeenCalled()
  expect(useChatStore.getState().activeChatId).toBe(original)
  expect(useGlobalVoiceStore.getState().phase).toBe('idle')
})

it('ignores a queued native start while the user is recording a shortcut', async () => {
  useGlobalVoiceStore.setState({ shortcutRecording: true })
  try {
    controller.press(); await tick()
    expect(fake.captures).toHaveLength(0)
    expect(fake.send).not.toHaveBeenCalled()
  } finally { useGlobalVoiceStore.setState({ shortcutRecording: false }) }
})
