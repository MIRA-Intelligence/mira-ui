import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockElectron = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handlers,
    app: {
      getVersion: vi.fn(() => '0.5.0'),
    },
    ipcMain: {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler)
      }),
    },
    shell: {
      openExternal: vi.fn(async (_url: string) => {}),
    },
  }
})

vi.mock('electron', () => ({
  app: mockElectron.app,
  BrowserWindow: class {},
  ipcMain: mockElectron.ipcMain,
  shell: mockElectron.shell,
}))

vi.mock('./appState', () => ({
  getAutoCheckUpdates: vi.fn(async () => true),
  getSkippedVersions: vi.fn(async () => []),
  setAutoCheckUpdates: vi.fn(async () => {}),
  setSkippedVersions: vi.fn(async () => {}),
}))

import { registerUpdateCheck } from './updateCheck'

describe('updateCheck IPC security', () => {
  const mainFrame = {}
  const mainWebContents = { mainFrame, send: vi.fn() }
  const fakeWindow = { webContents: mainWebContents, isDestroyed: () => false }
  const trusted = { sender: mainWebContents, senderFrame: mainFrame }
  const subframe = { sender: mainWebContents, senderFrame: {} }
  const otherWindow = { sender: {}, senderFrame: mainFrame }

  beforeEach(() => {
    mockElectron.handlers.clear()
    vi.clearAllMocks()
    registerUpdateCheck(() => fakeWindow as never)
  })

  it('allows only https github.com URLs in update:open-release', async () => {
    const openRelease = mockElectron.handlers.get('update:open-release')!

    for (const bad of [
      'file://github.com/etc/passwd',
      'smb://github.com/share/evil.exe',
      'http://github.com/MIRA-Intelligence/mira-ui/releases',
      'https://evil.example/MIRA-Intelligence/mira-ui',
      'javascript:alert(1)',
      123,
    ]) {
      expect(await openRelease(trusted, bad)).toBe(false)
    }
    expect(mockElectron.shell.openExternal).not.toHaveBeenCalled()

    const good = 'https://github.com/MIRA-Intelligence/mira-ui/releases/tag/v0.5.0'
    expect(await openRelease(trusted, good)).toBe(true)
    expect(mockElectron.shell.openExternal).toHaveBeenCalledExactlyOnceWith(good)
  })

  it('rejects update IPC calls from subframes and other windows', async () => {
    for (const channel of [
      'update:check',
      'update:get-app-version',
      'update:open-release',
      'update:skip-version',
      'update:get-skipped-versions',
      'update:reset-skipped-versions',
      'update:get-auto-check',
      'update:set-auto-check',
    ]) {
      const handler = mockElectron.handlers.get(channel)!
      await expect(Promise.resolve().then(() => handler(subframe, 'https://github.com/MIRA-Intelligence/mira-ui'))).rejects.toThrow(/Invalid update sender/)
      await expect(Promise.resolve().then(() => handler(otherWindow, 'https://github.com/MIRA-Intelligence/mira-ui'))).rejects.toThrow(/Invalid update sender/)
    }
    expect(mockElectron.shell.openExternal).not.toHaveBeenCalled()
  })
})
