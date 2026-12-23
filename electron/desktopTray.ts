import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, screen, Tray } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions, Rectangle } from 'electron'
import path from 'node:path'
import { isMainFrameSender } from './engineToken'
import type { TrayAction, TrayCommand, TrayReply, TrayState } from '../src/lib/desktopTray'

export function panelBounds(anchor: Rectangle, area: Rectangle, height: number): Rectangle {
  const width = Math.min(366, area.width)
  height = Math.min(height, area.height - 12)
  const above = anchor.y + anchor.height / 2 > area.y + area.height / 2
  const x = Math.round(anchor.x + (anchor.width - width) / 2)
  const y = above ? anchor.y - height - 6 : anchor.y + anchor.height + 6
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y + 6, Math.min(y, area.y + area.height - height - 6)),
    width, height,
  }
}

export function trayBadge(state: TrayState) {
  if (state.voice === 'recording') return '#ed3958'
  if (!state.connected) return '#9398a4'
  if (state.tasks.some(t => t.status === 'waiting' || (t.status === 'failed' && t.unread))) return '#ed941b'
  if (state.tasks.some(t => t.status === 'running')) return '#8163ec'
  if (state.tasks.some(t => t.unread)) return '#367fea'
  return ''
}

function icon(badge: string) {
  const image = nativeImage.createFromPath(path.join(app.getAppPath(), 'build', 'icon.png'))
  if (image.isEmpty()) throw new Error('MIRA tray icon missing')
  const size = process.platform === 'darwin' ? 36 : 24
  const bitmap = image.resize({ width: size, height: size }).toBitmap()
  if (badge) {
    const center = size / 5
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const distance = Math.hypot(size - 1 - x - center, y - center)
      if (distance > center) continue
      const color = distance > center - 1.5 ? 0xffffff : parseInt(badge.slice(1), 16)
      bitmap.writeUInt32LE(0xff000000 + color, (y * size + x) * 4)
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: size / 18 })
}

export function registerDesktopTray(
  getMain: () => BrowserWindow | null,
  cancelVoice: () => void,
  options: { extraMenu?: (zh: boolean) => MenuItemConstructorOptions[] } = {},
) {
  let state: TrayState | undefined
  let tray: Tray | undefined
  let panel: BrowserWindow | undefined
  let quitting = false
  let locked = false
  let suspended = false
  let ready = false
  let compose = false
  let visible = false
  let blurAt = 0
  let height = 430
  let anchor: Rectangle
  let sequence = 0
  const replies = new Map<number, (ok: boolean) => void>()
  const trusted = (e: IpcMainEvent | IpcMainInvokeEvent) => isMainFrameSender(e, getMain()?.webContents)
  const fromPanel = (e: IpcMainEvent | IpcMainInvokeEvent) => isMainFrameSender(e, panel?.webContents)
  const reveal = () => {
    const win = getMain()
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  function hide() {
    visible = false
    compose = false
    panel?.hide()
  }
  function disposePanel() {
    hide()
    const old = panel
    panel = undefined
    ready = false
    old?.destroy()
    for (const finish of replies.values()) finish(false)
  }
  function removeTray() {
    disposePanel()
    tray?.destroy()
    tray = undefined
  }
  function position() {
    if (panel && anchor) panel.setBounds(panelBounds(anchor, screen.getDisplayMatching(anchor).workArea, height))
  }
  function update() {
    if (!ready || !panel || !state || locked || suspended) return
    panel.webContents.send('tray:update', state, compose)
    compose = false
  }
  function show(focusInput = false) {
    if (!tray || !state || locked || suspended || quitting) return
    const bounds = tray.getBounds()
    anchor = bounds.width ? bounds : { ...screen.getCursorScreenPoint(), width: 1, height: 1 }
    visible = true
    compose = focusInput
    if (!panel) {
      const win = new BrowserWindow({
        width: 366, height, show: false, frame: false, resizable: false, skipTaskbar: true,
        alwaysOnTop: true, transparent: true, hasShadow: true, fullscreenable: false,
        webPreferences: { preload: path.join(__dirname, 'trayPreload.js'), partition: 'mira-tray',
          sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      panel = win
      if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', event => event.preventDefault())
      win.on('blur', () => { if (visible) { blurAt = Date.now(); hide() } })
      win.on('closed', () => { if (panel === win) { panel = undefined; ready = false; visible = false } })
      const failed = () => { if (panel === win) { disposePanel(); reveal() } }
      win.webContents.on('render-process-gone', failed)
      const url = process.env.VITE_DEV_SERVER_URL
      void (url ? win.loadURL(new URL('tray.html', url).href) : win.loadFile(path.join(__dirname, '../dist/tray.html'))).catch(failed)
    }
    position()
    if (ready) { update(); panel.show(); panel.focus() }
  }

  async function dispatch(command: TrayCommand) {
    const win = getMain()
    if (!state || locked || suspended || quitting || !win || win.isDestroyed() || win.webContents.isLoading()) return false
    const requestId = ++sequence
    const ok = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => finish(false), 5000)
      const finish = (success: boolean) => { clearTimeout(timer); replies.delete(requestId); resolve(success) }
      replies.set(requestId, finish)
      win.webContents.send('tray:command', { command, scope: state!.scope, requestId })
    })
    if (ok && (command.type === 'open' || command.type === 'settings')) { hide(); reveal() }
    return ok
  }

  async function quit() {
    if (quitting) return
    const zh = state?.zh
    if (state?.voice === 'recording' || state?.tasks.some(t => t.status === 'running' || t.status === 'waiting')) {
      hide()
      const answer = await dialog.showMessageBox({
        type: 'question', message: zh ? '退出 MIRA 可能中断录音或本地任务。' : 'Quitting MIRA may interrupt recording or local tasks.',
        buttons: zh ? ['取消', '退出 MIRA'] : ['Cancel', 'Quit MIRA'], cancelId: 0, defaultId: 0,
      })
      if (answer.response !== 1) return
    }
    app.quit()
  }

  function menu() {
    if (!tray || !state || locked || suspended) return
    hide()
    const zh = state.zh
    tray.popUpContextMenu(Menu.buildFromTemplate([
      { label: zh ? '打开 MIRA' : 'Open MIRA', click: reveal },
      { label: zh ? '快速提问' : 'Quick question', click: () => show(true) },
      { label: zh ? '勿扰模式' : 'Do not disturb', type: 'checkbox', checked: state.quiet, click: () => void dispatch({ type: 'quiet' }) },
      { type: 'separator' },
      ...(options.extraMenu?.(zh) ?? []),
      { label: zh ? '设置…' : 'Settings…', click: () => void dispatch({ type: 'settings' }) },
      { label: zh ? '退出 MIRA' : 'Quit MIRA', click: () => void quit() },
    ]))
  }

  ipcMain.on('tray:state', (event, next: TrayState) => {
    if (!trusted(event) || !next || typeof next.scope !== 'string' || typeof next.visible !== 'boolean'
      || typeof next.background !== 'boolean' || !Array.isArray(next.tasks) || quitting) return
    const before = state
    if (before && before.scope !== next.scope) disposePanel()
    state = next
    if (!next.visible) { if (tray) removeTray(); return }
    try {
      const badge = trayBadge(next)
      if (!tray) {
        tray = new Tray(icon(badge))
        tray.on('click', () => { if (visible) hide(); else if (Date.now() - blurAt > 180) show() })
        tray.on('right-click', menu)
      } else if (!before || trayBadge(before) !== badge) tray.setImage(icon(badge))
      const waiting = next.tasks.filter(t => t.status === 'waiting').length
      const running = next.tasks.filter(t => t.status === 'running').length
      tray.setToolTip(!next.connected ? (next.zh ? 'MIRA · 已断开' : 'MIRA · Offline')
        : next.zh ? `MIRA · ${waiting} 待确认 · ${running} 进行中` : `MIRA · ${waiting} waiting · ${running} running`)
      update()
    } catch {
      removeTray()
      const win = getMain()
      if (win && !win.isVisible()) reveal()
    }
  })
  ipcMain.on('tray:ready', event => {
    if (!fromPanel(event)) return
    ready = true
    update()
  })
  ipcMain.on('tray:resize', (event, value: number) => {
    if (!fromPanel(event) || !Number.isFinite(value)) return
    height = Math.max(220, Math.min(620, Math.ceil(value)))
    position()
    if (visible && ready && panel && !panel.isVisible()) { panel.show(); panel.focus() }
  })
  ipcMain.on('tray:reply', (event, reply: TrayReply) => {
    if (trusted(event) && reply) replies.get(reply.requestId)?.(reply.ok === true)
  })
  ipcMain.handle('tray:action', async (event, scope: string, action: TrayAction) => {
    if (!fromPanel(event) || !state || state.scope !== scope || !visible || !action || locked || suspended || quitting) return false
    switch (action.type) {
      case 'close': hide(); return true
      case 'main': hide(); reveal(); return true
      case 'quit': await quit(); return true
      case 'cancel': if (state.voice !== 'recording') return false; cancelVoice(); return true
      case 'open':
        if (typeof action.id !== 'string' || (action.id !== state.last && !state.tasks.some(t => t.id === action.id))) return false
        return dispatch({ type: 'open', id: action.id })
      case 'send':
        if (!state.connected || typeof action.text !== 'string' || !action.text.trim() || action.text.length > 16000 || replies.size) return false
        return dispatch({ type: 'send', text: action.text })
      case 'quiet': case 'settings': case 'voice': return dispatch({ type: action.type })
      default: return false
    }
  })
  app.on('before-quit', (event) => { if (!event?.defaultPrevented) quitting = true })
  app.on('will-quit', removeTray)
  powerMonitor.on('lock-screen', () => { locked = true; hide() })
  powerMonitor.on('unlock-screen', () => { locked = false; update() })
  powerMonitor.on('suspend', () => { suspended = true; hide() })
  powerMonitor.on('resume', () => { suspended = false; update() })
  return {
    close(win: BrowserWindow) {
      if (quitting || !state?.background) return false
      if (!tray && process.platform === 'win32') win.minimize()
      else win.hide()
      return true
    },
    reset() { state = undefined; removeTray() },
  }
}
