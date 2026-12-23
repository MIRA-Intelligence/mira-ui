import { beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { panelBounds, registerDesktopTray, trayBadge } from './desktopTray'
import type { TrayState } from '../src/lib/desktopTray'

const f = vi.hoisted(() => ({
  events: new Map<string, (...args: any[]) => void>(),
  ipc: new Map<string, (...args: any[]) => any>(),
  tray: vi.fn(), destroy: vi.fn(),
}))
vi.mock('electron', () => ({
  app: { on: (event: string, cb: () => void) => f.events.set(event, cb), getAppPath: () => '/app' },
  powerMonitor: { on: vi.fn() },
  ipcMain: {
    on: (event: string, cb: (...args: any[]) => any) => f.ipc.set(event, cb),
    handle: (event: string, cb: (...args: any[]) => any) => f.ipc.set(event, cb),
  },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => false, resize: () => ({ toBitmap: () => Buffer.alloc(36 * 36 * 4) }) }),
    createFromBitmap: vi.fn(),
  },
  Tray: class {
    constructor() { f.tray() }
    on = vi.fn()
    setToolTip = vi.fn()
    setImage = vi.fn()
    destroy = f.destroy
  },
}))

const state: TrayState = {
  scope: 'generation', voice: 'off', connected: true, visible: true, background: true, hideTitles: false,
  quiet: false, dark: false, zh: true, seconds: 0, shortcut: '', last: null, tasks: [],
}

beforeEach(() => { f.events.clear(); f.ipc.clear(); vi.clearAllMocks() })

it('anchors to top and bottom bars including a secondary screen with negative coordinates', () => {
  expect(panelBounds({ x: 90, y: 0, width: 20, height: 30 }, { x: 0, y: 30, width: 800, height: 700 }, 310))
    .toEqual({ x: 0, y: 36, width: 366, height: 310 })
  expect(panelBounds({ x: -44, y: 700, width: 24, height: 24 }, { x: -1200, y: 0, width: 1200, height: 700 }, 500))
    .toEqual({ x: -366, y: 194, width: 366, height: 500 })
})

it('prioritizes recording, disconnection, approval, running and unread results', () => {
  const s: TrayState = { ...state, tasks: [{ id: 'x', project: false, title: '', status: 'done', unread: true }] }
  expect(trayBadge(state)).toBe('')
  expect(trayBadge(s)).toBe('#367fea')
  s.tasks.push({ ...s.tasks[0], status: 'running' })
  expect(trayBadge(s)).toBe('#8163ec')
  s.tasks.push({ ...s.tasks[0], status: 'waiting' })
  expect(trayBadge(s)).toBe('#ed941b')
  s.connected = false
  expect(trayBadge(s)).toBe('#9398a4')
  s.voice = 'recording'
  expect(trayBadge(s)).toBe('#ed3958')
})

it('honors close settings with voice off and never intercepts an explicit quit', () => {
  const main = { webContents: { mainFrame: {} }, hide: vi.fn(), minimize: vi.fn() } as unknown as BrowserWindow
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame }
  const tray = registerDesktopTray(() => main, vi.fn())
  const update = f.ipc.get('tray:state')!
  update({ ...event, senderFrame: {} }, state)
  expect(tray.close(main)).toBe(false)
  expect(f.tray).not.toHaveBeenCalled()
  update(event, state)
  expect(f.tray).toHaveBeenCalledOnce()
  expect(tray.close(main)).toBe(true)
  expect(main.hide).toHaveBeenCalledOnce()
  update(event, { ...state, visible: false, background: false, voice: 'ready' })
  expect(tray.close(main)).toBe(false)
  expect(f.destroy).toHaveBeenCalledOnce()
  update(event, state)
  f.events.get('before-quit')!()
  expect(tray.close(main)).toBe(false)
})

it('rejects commands from the main frame impersonating a tray window', async () => {
  const main = { webContents: { mainFrame: {} } } as BrowserWindow
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame }
  registerDesktopTray(() => main, vi.fn())
  f.ipc.get('tray:state')!(event, state)
  expect(await f.ipc.get('tray:action')!(event, state.scope, { type: 'send', text: 'test' })).toBe(false)
})


it('keeps background controls usable while the Engine supervisor defers quitting', () => {
  const main = { webContents: { mainFrame: {} }, hide: vi.fn(), minimize: vi.fn() } as unknown as BrowserWindow
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame }
  const tray = registerDesktopTray(() => main, vi.fn())
  f.ipc.get('tray:state')!(event, state)
  f.events.get('before-quit')!({ defaultPrevented: true })
  expect(tray.close(main)).toBe(true)
  f.events.get('before-quit')!({ defaultPrevented: false })
  expect(tray.close(main)).toBe(false)
})
