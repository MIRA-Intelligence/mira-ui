import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerGlobalVoice } from './globalVoice'
import { GLOBAL_VOICE_SHORTCUTS } from '../src/lib/globalVoiceShortcut'

const f = vi.hoisted(() => ({
  ipc: new Map<string, (...args: any[]) => any>(), events: new Map<string, (...args: any[]) => void>(), shortcuts: new Map<string, () => void>(),
  register: vi.fn(), unregister: vi.fn(), windows: [] as any[], trayDestroy: vi.fn(),
  shell: vi.fn(), trayFails: false,
}))
vi.mock('electron', () => ({
  app: { on: (name: string, cb: () => void) => f.events.set(name, cb), getAppPath: () => '/app' },
  ipcMain: { handle: (name: string, cb: (...args: any[]) => any) => f.ipc.set(name, cb), on: (name: string, cb: (...args: any[]) => any) => f.ipc.set(name, cb) },
  powerMonitor: { on: (name: string, cb: () => void) => f.events.set(name, cb) },
  globalShortcut: { register: f.register, unregister: f.unregister },
  Menu: { buildFromTemplate: (items: unknown[]) => items },
  nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
  Tray: class { constructor() { if (f.trayFails) throw new Error('tray failed') }; setToolTip() {}; on() {}; setContextMenu() {}; destroy = f.trayDestroy },
  shell: { openExternal: f.shell },
  screen: { getCursorScreenPoint: () => ({}), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
  BrowserWindow: class {
    constructor(public options: unknown) { f.windows.push(this) }
    webContents = { isLoading: () => false, setWindowOpenHandler: vi.fn(), on: vi.fn(), executeJavaScript: vi.fn(async () => {}) }
    isDestroyed = () => false; destroy = vi.fn(); hide = vi.fn(); showInactive = vi.fn(); focus = vi.fn()
    setIgnoreMouseEvents() {}; setVisibleOnAllWorkspaces() {}; setPosition() {}; loadURL = vi.fn(async () => {})
  },
}))
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks()
  f.ipc.clear(); f.events.clear(); f.shortcuts.clear(); f.windows = []; f.trayFails = false
  f.register.mockImplementation((key: string, cb: () => void) => { f.shortcuts.set(key, cb); return true })
  f.unregister.mockImplementation((key: string) => f.shortcuts.delete(key))
})
afterEach(() => { f.events.get('will-quit')?.(); vi.useRealTimers() })
function fixture() {
  const keys = { allowed: vi.fn(() => true), resolve: vi.fn(() => 49), held: vi.fn(() => true), request: vi.fn(() => true) }
  const main = { isDestroyed: () => false, isMinimized: () => false, show: vi.fn(), focus: vi.fn(),
    webContents: { mainFrame: {}, isDestroyed: () => false, isLoading: () => false, send: vi.fn(), setBackgroundThrottling: vi.fn() } }
  const state = registerGlobalVoice(() => main as never, () => keys)
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame }
  const configure = (enabled = true, shortcut = GLOBAL_VOICE_SHORTCUTS[0] as string) => f.ipc.get('voice:global-configure')!(event, { enabled, shortcut })
  const hud = (phase: string) => f.ipc.get('voice:global-state')!(event, { phase, elapsedMs: 200, zh: true })
  return { keys, main, state, event, configure, hud }
}
it('registers nothing by default and rejects IPC from another frame or arbitrary accelerators', () => {
  const { event, state, configure } = fixture()
  expect(f.register).not.toHaveBeenCalled()
  expect(f.ipc.get('voice:global-configure')!({ ...event, senderFrame: {} }, { enabled: true, shortcut: GLOBAL_VOICE_SHORTCUTS[0] }).error).toBe('unavailable')
  expect(configure(true, 'Ctrl+A').error).toBe('invalid_shortcut')
  expect(f.register).not.toHaveBeenCalled()
})
it('requires permission without automatically requesting it', async () => {
  const { keys, configure, event } = fixture()
  keys.allowed.mockReturnValue(false)
  expect(configure()).toEqual({ enabled: false, error: 'permission_required' })
  expect(keys.request).not.toHaveBeenCalled()
  expect(await f.ipc.get('voice:global-permission')!(event, true)).toBe('granted')
  expect(keys.request).toHaveBeenCalledOnce()
})
it('reserves the chord, delivers background press/release and removes it on disable', () => {
  const { keys, configure, main, state } = fixture()
  expect(configure()).toEqual({ enabled: true })
  expect(main.webContents.setBackgroundThrottling).toHaveBeenCalledWith(false)
  f.shortcuts.get(GLOBAL_VOICE_SHORTCUTS[0])!()
  expect(main.webContents.send).toHaveBeenCalledWith('voice:global-command', 'start')
  keys.held.mockReturnValue(false); vi.advanceTimersByTime(20)
  expect(main.webContents.send).toHaveBeenLastCalledWith('voice:global-command', 'stop')
  configure(false)
  expect(f.shortcuts.size).toBe(0)
  expect(f.trayDestroy).not.toHaveBeenCalled()
})
it('keeps the working shortcut when another shortcut is occupied', () => {
  const { configure } = fixture()
  configure(); f.register.mockReturnValueOnce(false)
  expect(configure(true, GLOBAL_VOICE_SHORTCUTS[1])).toEqual({ enabled: true, error: 'shortcut_in_use' })
  expect(f.shortcuts.has(GLOBAL_VOICE_SHORTCUTS[0])).toBe(true)
})
it('keeps voice independent of tray availability', () => {
  const { configure, state } = fixture()
  f.trayFails = true
  expect(configure()).toEqual({ enabled: true })
  state.windowClosed()
  expect(f.shortcuts.size).toBe(0)
})
it('shows a non-focusable recording HUD and reserves Escape only during speech', () => {
  const { configure, hud, main } = fixture()
  configure(); hud('recording')
  expect(f.windows[0].options).toMatchObject({ focusable: false, show: false, skipTaskbar: true, webPreferences: { sandbox: true, nodeIntegration: false } })
  expect(f.windows[0].showInactive).toHaveBeenCalled()
  expect(main.focus).not.toHaveBeenCalled()
  expect(f.shortcuts.has('Escape')).toBe(true)
  expect(f.shortcuts.has('CommandOrControl+Shift+Escape')).toBe(true)
  hud('running'); expect(f.shortcuts.has('Escape')).toBe(false)
  vi.advanceTimersByTime(2500); expect(f.windows[0].hide).toHaveBeenCalled()
  configure(false); expect(f.windows[0].destroy).toHaveBeenCalled()
})
it('cancels with the recording modifiers still held and does not send on release', () => {
  const { configure, hud, main, keys } = fixture()
  configure(); f.shortcuts.get(GLOBAL_VOICE_SHORTCUTS[0])!(); hud('recording')
  f.shortcuts.get('CommandOrControl+Shift+Escape')!()
  keys.held.mockReturnValue(false); vi.advanceTimersByTime(40)
  expect(main.webContents.send.mock.calls).toEqual([
    ['voice:global-command', 'start'], ['voice:global-command', 'cancel'],
  ])
})
it('offers Backspace when the OS owns the modified Escape chord, and releases both registrations', () => {
  const { configure, hud, main } = fixture()
  f.register.mockImplementation((key: string, cb: () => void) => {
    if (key === 'CommandOrControl+Shift+Escape') return false
    f.shortcuts.set(key, cb); return true
  })
  configure(); f.shortcuts.get(GLOBAL_VOICE_SHORTCUTS[0])!(); hud('recording')
  expect(f.shortcuts.has('CommandOrControl+Shift+Backspace')).toBe(true)
  expect(f.windows[0].webContents.executeJavaScript.mock.calls.at(-1)[0]).toContain('退格键')
  f.shortcuts.get('CommandOrControl+Shift+Backspace')!()
  expect(main.webContents.send).toHaveBeenLastCalledWith('voice:global-command', 'cancel')
  hud('idle')
  expect(f.shortcuts.has('Escape')).toBe(false)
  expect(f.shortcuts.has('CommandOrControl+Shift+Backspace')).toBe(false)
})
it('cancels on lock, ignores presses while locked and allows a real quit', () => {
  const { configure, main, state } = fixture()
  configure(); f.shortcuts.get(GLOBAL_VOICE_SHORTCUTS[0])!()
  f.events.get('lock-screen')!()
  expect(main.webContents.send).toHaveBeenLastCalledWith('voice:global-command', 'cancel')
  main.webContents.send.mockClear(); f.shortcuts.get(GLOBAL_VOICE_SHORTCUTS[0])!()
  expect(main.webContents.send).not.toHaveBeenCalled()
  f.events.get('before-quit')!(); state.windowClosed(); expect(f.shortcuts.size).toBe(0)
})

it('shuts down cleanly when Electron has already destroyed the recording HUD', () => {
  const { configure, hud, state } = fixture()
  configure()
  hud('recording')
  const window = f.windows[0]
  window.isDestroyed = () => true
  window.hide.mockImplementation(() => { throw new TypeError('Object has been destroyed') })
  f.events.get('before-quit')!()
  state.windowClosed()
  f.events.get('will-quit')!()
  expect(window.destroy).not.toHaveBeenCalled()
  expect(f.shortcuts.size).toBe(0)
})

it('registers custom keys, handles bare-key cancellation and keeps the old binding on failure', () => {
  const { configure, hud, keys, main } = fixture()
  expect(configure(true, 'F10')).toEqual({ enabled: true })
  f.shortcuts.get('F10')!(); hud('recording')
  expect(f.shortcuts.has('Escape')).toBe(true)
  expect(f.shortcuts.has('F1+Escape')).toBe(false)
  f.shortcuts.get('Escape')!()
  keys.held.mockReturnValue(false); vi.advanceTimersByTime(20)
  expect(main.webContents.send).toHaveBeenLastCalledWith('voice:global-command', 'cancel')
  hud('idle')
  f.register.mockReturnValueOnce(false)
  expect(configure(true, 'Control+Shift+K')).toEqual({ enabled: true, error: 'shortcut_in_use' })
  expect(f.shortcuts.has('F10')).toBe(true)
  expect(configure(true, 'Control+Shift+K')).toEqual({ enabled: true })
  expect(f.shortcuts.has('F10')).toBe(false)
  expect(f.shortcuts.has('Control+Shift+K')).toBe(true)
})
it('rejects reserved IPC input while preserving the working binding, but always permits disabling', () => {
  const { configure } = fixture()
  configure(true, 'F10')
  expect(configure(true, 'CommandOrControl+C')).toEqual({ enabled: true, error: 'reserved_shortcut' })
  expect(configure(true, 'Control+A+B')).toEqual({ enabled: true, error: 'invalid_shortcut' })
  expect(f.shortcuts.has('F10')).toBe(true)
  expect(configure(false, 'malformed')).toEqual({ enabled: false })
  expect(f.shortcuts.size).toBe(0)
})
it('does not register twice when a custom shortcut matches a preset alias', () => {
  const { configure } = fixture()
  configure()
  expect(configure(true, `${process.platform === 'darwin' ? 'Command' : 'Control'}+Shift+Space`)).toEqual({ enabled: true })
  expect(f.register).toHaveBeenCalledOnce()
})
it('unregisters during key recording, rejects other frames and restores the original on cancel', () => {
  const { configure, event, main, keys } = fixture()
  const edit = (value: boolean) => f.ipc.get('voice:global-editing')!(event, value)
  configure(true, 'Control+Shift+K')
  expect(f.ipc.get('voice:global-editing')!({ ...event, senderFrame: {} }, true).error).toBe('unavailable')
  expect(f.shortcuts.has('Control+Shift+K')).toBe(true)
  expect(edit(true)).toEqual({ enabled: false })
  expect(f.shortcuts.size).toBe(0)
  main.webContents.send.mockClear()
  expect(edit(false)).toEqual({ enabled: true })
  f.shortcuts.get('Control+Shift+K')!(); vi.advanceTimersByTime(40)
  expect(main.webContents.send).not.toHaveBeenCalled()
  keys.held.mockReturnValue(false); vi.advanceTimersByTime(20)
  keys.held.mockReturnValue(true); f.shortcuts.get('Control+Shift+K')!()
  expect(main.webContents.send).toHaveBeenLastCalledWith('voice:global-command', 'start')
})
it('reports a shortcut stolen during editing and respects disabling or closing while recording keys', () => {
  const { configure, event, state } = fixture()
  const edit = (value: boolean) => f.ipc.get('voice:global-editing')!(event, value)
  configure(); edit(true); f.register.mockReturnValueOnce(false)
  expect(edit(false)).toEqual({ enabled: false, error: 'shortcut_in_use' })
  configure(); edit(true); configure(false)
  expect(edit(false)).toEqual({ enabled: false })
  expect(f.shortcuts.size).toBe(0)
  configure(); edit(true); state.windowClosed(); edit(false)
  expect(f.shortcuts.size).toBe(0)
})


it('keeps the voice shortcut usable after the Engine supervisor cancels a quit', () => {
  const { configure, main } = fixture()
  configure()
  f.events.get('before-quit')!({ defaultPrevented: true })
  f.shortcuts.get(GLOBAL_VOICE_SHORTCUTS[0])!()
  expect(main.webContents.send).toHaveBeenCalledWith('voice:global-command', 'start')
})
