import { beforeEach, expect, it, vi } from 'vitest'
import { registerVoiceShortcut } from './voiceShortcut'

const fake = vi.hoisted(() => ({
  event: (_event: string) => {},
  start: vi.fn(), stop: vi.fn(), focused: vi.fn(), handle: vi.fn(), on: vi.fn(),
}))
vi.mock('electron', () => ({
  app: { on: fake.on }, ipcMain: { handle: fake.handle }, BrowserWindow: { getFocusedWindow: fake.focused },
}))
beforeEach(() => {
  vi.clearAllMocks()
  fake.start.mockImplementation(callback => { fake.event = callback; return true })
})

it.runIf(process.platform === 'darwin')('forwards only recognized Fn events to the focused main window', () => {
  const main = { mainFrame: {}, send: vi.fn() }
  const other = { mainFrame: {}, send: vi.fn() }
  registerVoiceShortcut(() => main as never, () => ({ start: fake.start, stop: fake.stop }))
  fake.focused.mockReturnValue(null)
  fake.event('down')
  fake.focused.mockReturnValue({ isDestroyed: () => false, webContents: other })
  fake.event('down')
  fake.focused.mockReturnValue({ isDestroyed: () => false, webContents: main })
  fake.event('typed text')
  expect(main.send).not.toHaveBeenCalled()
  expect(other.send).not.toHaveBeenCalled()
  for (const event of ['down', 'up', 'chord', 'blur']) fake.event(event)
  expect(main.send.mock.calls).toEqual(['down', 'up', 'chord', 'blur'].map(event => ['voice:fn', event]))
  const available = fake.handle.mock.calls[0][1]
  expect(available({ sender: main, senderFrame: main.mainFrame })).toBe(true)
  expect(available({ sender: main, senderFrame: {} })).toBe(false)
  expect(available({ sender: other, senderFrame: other.mainFrame })).toBe(false)
  fake.on.mock.calls.find(([event]) => event === 'will-quit')![1]()
  expect(fake.stop).toHaveBeenCalledOnce()
})

it.runIf(process.platform === 'darwin')('reports Fn unavailable if the native module cannot start', () => {
  const main = { mainFrame: {} }
  fake.start.mockImplementation(() => { throw new Error('unsupported native module') })
  expect(() => registerVoiceShortcut(() => main as never, () => ({ start: fake.start, stop: fake.stop }))).not.toThrow()
  expect(fake.handle.mock.calls[0][1]({ sender: main, senderFrame: main.mainFrame })).toBe(false)
})
