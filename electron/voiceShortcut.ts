import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import { createRequire } from 'node:module'
import path from 'node:path'
import { isMainFrameSender } from './engineToken'

type NativeVoiceFn = { start: (fn: (event: string) => void) => boolean; stop: () => void }

export function registerVoiceShortcut(
  getMain: () => WebContents | undefined,
  loadNative: () => NativeVoiceFn = () => createRequire(__filename)(path.join(__dirname, 'native', 'voice-fn.node')),
) {
  let native: NativeVoiceFn | null = null
  let available = false
  if (process.platform === 'darwin') {
    try {
      native = loadNative()
      available = native.start(event => {
        const win = BrowserWindow.getFocusedWindow()
        if (win && !win.isDestroyed() && win.webContents === getMain() && ['down', 'up', 'chord', 'blur'].includes(event)) win.webContents.send('voice:fn', event)
      })
    } catch {
      // Web and older/unsupported builds retain right Option and custom bindings.
      available = false
    }
  }
  ipcMain.handle('voice:fn-available', event => isMainFrameSender(event, getMain()) && available)
  app.on('will-quit', () => native?.stop())
}
