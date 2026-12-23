import { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, screen, shell } from 'electron'
import { isMainFrameSender } from './engineToken'
import { GLOBAL_VOICE_SHORTCUTS, globalVoiceShortcutError, parseGlobalVoiceShortcut, globalVoiceKeySpec, type GlobalVoiceHud, type GlobalVoiceRegistration, type GlobalVoiceShortcut, type GlobalVoiceCommand } from '../src/lib/globalVoiceShortcut'
import { GlobalVoiceHold, loadVoiceKeyState, type VoiceKeyState } from './globalVoiceHold'

export function registerGlobalVoice(getMain: () => BrowserWindow | null, loadKeys: () => VoiceKeyState = loadVoiceKeyState) {
  let keys: VoiceKeyState | undefined
  let hold: GlobalVoiceHold | undefined
  let accelerator: GlobalVoiceShortcut | null = null
  let hud: BrowserWindow | null = null
  let quit = false
  let locked = false
  let suspended = false
  let editing = false
  let beforeEditing: GlobalVoiceShortcut | null = null
  const cancelShortcuts = new Set<string>()
  let cancelKey: 'Escape' | 'Backspace' | null = null
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  let lastHud: GlobalVoiceHud = { phase: 'idle', elapsedMs: 0, zh: true }
  const send = (command: GlobalVoiceCommand) => {
    const win = getMain()
    if (((locked || suspended || quit) && command !== 'cancel') || !win || win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isLoading()) return
    win.webContents.send('voice:global-command', command)
  }
  const releaseEscape = () => {
    for (const shortcut of cancelShortcuts) globalShortcut.unregister(shortcut)
    cancelShortcuts.clear(); cancelKey = null
  }
  const reserveCancel = () => {
    const reserve = (shortcut: string) => {
      if (cancelShortcuts.has(shortcut)) return true
      try {
        if (globalShortcut.register(shortcut, () => hold?.cancel())) { cancelShortcuts.add(shortcut); return true }
      } catch { /* owned by another application or the OS */ }
      return false
    }
    // Plain Escape handles finishing after the recording chord is released.
    reserve('Escape')
    if (!cancelKey && accelerator) {
      const prefix = accelerator.split('+').slice(0, -1).join('+')
      const modifiers = prefix ? `${prefix}+` : ''
      // The recording modifiers remain held. Ctrl+Shift+Escape belongs to
      // Task Manager on Windows, so offer a reservable fallback in the HUD.
      if (reserve(`${modifiers}Escape`)) cancelKey = 'Escape'
      else if (reserve(`${modifiers}Backspace`)) cancelKey = 'Backspace'
    }
  }
  const renderHud = (loaded = false) => {
    if (!hud || hud.isDestroyed() || (!loaded && hud.webContents.isLoading())) return
    const { phase, elapsedMs, zh } = lastHud
    const seconds = Math.floor(elapsedMs / 1000)
    const clock = `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
    const titles = { idle: '', preparing: zh ? '正在准备麦克风…' : 'Preparing microphone…', recording: zh ? `正在聆听 ${clock}` : `Listening ${clock}`, finishing: zh ? '正在识别…' : 'Finishing transcription…', running: zh ? 'MIRA 正在处理任务' : 'MIRA is working' }
    const cancelLabel = cancelKey === 'Escape' ? 'Esc' : zh ? '退格键' : 'Backspace'
    const detail = phase === 'recording'
      ? `${zh ? '松开发送' : 'Release to send'}${cancelKey ? zh ? ` · ${cancelLabel} 取消` : ` · ${cancelLabel} cancels` : ''}`
      : phase === 'running' ? zh ? '任务已发送到新会话' : 'Task sent to a new chat'
      : zh ? '语音将发送到新会话' : 'Your message will start a new chat'
    void hud.webContents.executeJavaScript(`document.getElementById('title').textContent=${JSON.stringify(titles[phase])};document.getElementById('detail').textContent=${JSON.stringify(detail)};document.getElementById('dot').style.background=${JSON.stringify(phase === 'recording' ? '#f87171' : '#a5b4fc')}`).catch(() => {})
  }
  const hideHud = () => {
    clearTimeout(hideTimer)
    // Electron can close the HUD before the main window during app.quit().
    if (hud?.isDestroyed()) hud = null
    hud?.hide()
    releaseEscape()
  }
  const updateHud = (state: GlobalVoiceHud) => {
    lastHud = state
    clearTimeout(hideTimer)
    if (state.phase === 'idle' || !accelerator || locked || suspended) { hideHud(); return }
    if (['preparing', 'recording', 'finishing'].includes(state.phase)) {
      reserveCancel()
    } else releaseEscape()
    if (!hud || hud.isDestroyed()) {
      hud = new BrowserWindow({ width: 390, height: 88, show: false, frame: false, resizable: false,
        focusable: false, skipTaskbar: true, alwaysOnTop: true, backgroundColor: '#161b22',
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } })
      hud.setIgnoreMouseEvents(true)
      hud.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      const own = hud
      own.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      own.webContents.on('will-navigate', event => event.preventDefault())
      own.webContents.on('did-finish-load', () => {
        if (hud !== own || lastHud.phase === 'idle' || !accelerator) return
        renderHud(true); own.showInactive()
      })
      void own.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:0;padding:18px 20px;background:#161b22;color:#f0f3f6;font:14px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}#title{font-weight:600}#detail{margin:9px 0 0 18px;font-size:11px;color:#c2cad4}#dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:10px;background:#a5b4fc}</style></head><body><span id="dot"></span><span id="title">MIRA</span><div id="detail"></div></body></html>`)).catch(() => {})
    }
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    hud.setPosition(Math.round(workArea.x + (workArea.width - 390) / 2), workArea.y + workArea.height - 116)
    renderHud()
    if (!hud.webContents.isLoading()) hud.showInactive()
    if (state.phase === 'running') hideTimer = setTimeout(hideHud, 2500)
  }
  const configure = (enabled: boolean, shortcut: GlobalVoiceShortcut): GlobalVoiceRegistration => {
    if (editing) { beforeEditing = enabled ? shortcut : null; return { enabled: false } }
    if (!enabled) {
      hold?.dispose()
      if (accelerator) globalShortcut.unregister(accelerator)
      accelerator = null; hideHud(); hud?.destroy(); hud = null
      const win = getMain()
      if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(true)
      return { enabled: false }
    }
    try {
      keys ??= loadKeys()
      if (!keys.allowed()) { configure(false, shortcut); return { enabled: false, error: 'permission_required' } }
      const spec = globalVoiceKeySpec(shortcut, process.platform === 'darwin')
      if (!spec || keys.resolve(spec.key) < 0) return { enabled: !!accelerator, error: 'invalid_shortcut' }
      hold ??= new GlobalVoiceHold(keys, send)
      const existing = accelerator && globalVoiceKeySpec(accelerator, process.platform === 'darwin')
      if (existing && existing.key === spec.key && existing.modifiers === spec.modifiers) return { enabled: true }
      if (!globalShortcut.register(shortcut, () => { if (!locked && !suspended && !quit && !editing) hold?.press(shortcut) })) return { enabled: !!accelerator, error: 'shortcut_in_use' }
    } catch { return { enabled: !!accelerator, error: 'unavailable' } }
    if (accelerator) { hold?.dispose(); globalShortcut.unregister(accelerator); releaseEscape() }
    accelerator = shortcut
    const win = getMain()
    if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(false)
    return { enabled: true }
  }
  const trusted = (event: Parameters<typeof isMainFrameSender>[0]) => isMainFrameSender(event, getMain()?.webContents)
  ipcMain.handle('voice:global-configure', (event, options: unknown) => {
    if (!trusted(event) || !options || typeof options !== 'object') return { enabled: false, error: 'unavailable' }
    const value = options as { enabled?: unknown; shortcut?: unknown }
    if (typeof value.enabled !== 'boolean') return { enabled: !!accelerator, error: 'unavailable' }
    // Always allow disabling, including after an invalid persisted preference.
    if (!value.enabled) return configure(false, GLOBAL_VOICE_SHORTCUTS[0])
    const error = globalVoiceShortcutError(value.shortcut, process.platform === 'darwin')
    if (error) return { enabled: !!accelerator, error }
    return configure(true, parseGlobalVoiceShortcut(value.shortcut)!)
  })
  ipcMain.handle('voice:global-editing', (event, value: unknown): GlobalVoiceRegistration => {
    if (!trusted(event) || typeof value !== 'boolean') return { enabled: false, error: 'unavailable' }
    if (value === editing) return { enabled: !!accelerator }
    if (value) {
      beforeEditing = accelerator
      configure(false, GLOBAL_VOICE_SHORTCUTS[0])
      editing = true
      return { enabled: false }
    }
    editing = false
    const previous = beforeEditing
    beforeEditing = null
    const result = configure(!!previous, previous ?? GLOBAL_VOICE_SHORTCUTS[0])
    // Escape/blur may finish editing while the old chord is still physically down.
    if (result.enabled && previous) hold?.press(previous, true)
    return result
  })
  ipcMain.on('voice:global-state', (event, value: GlobalVoiceHud) => {
    if (!trusted(event) || !value || !['idle', 'preparing', 'recording', 'finishing', 'running'].includes(value.phase)) return
    if (typeof value.elapsedMs !== 'number' || !Number.isFinite(value.elapsedMs) || typeof value.zh !== 'boolean') return
    updateHud({ phase: value.phase, elapsedMs: Math.max(0, Math.min(300000, value.elapsedMs)), zh: value.zh })
  })
  ipcMain.handle('voice:global-permission', async (event, request: unknown) => {
    if (!trusted(event) || typeof request !== 'boolean') return 'unavailable'
    try {
      keys ??= loadKeys()
      if (keys.allowed() || (request && keys.request())) return 'granted'
      if (request && process.platform === 'darwin') await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent')
      return 'required'
    } catch { return 'unavailable' }
  })
  app.on('before-quit', (event) => { if (!event?.defaultPrevented) quit = true })
  app.on('will-quit', () => { editing = false; beforeEditing = null; configure(false, GLOBAL_VOICE_SHORTCUTS[0]) })
  powerMonitor.on('lock-screen', () => { hold?.dispose(); locked = true; hideHud() })
  powerMonitor.on('unlock-screen', () => { locked = false })
  powerMonitor.on('suspend', () => { hold?.dispose(); suspended = true; hideHud() })
  powerMonitor.on('resume', () => { suspended = false })
  return {
    cancel: () => hold?.cancel(),
    windowClosed: () => { editing = false; beforeEditing = null; return configure(false, GLOBAL_VOICE_SHORTCUTS[0]) },
    rendererUnavailable: () => { editing = false; beforeEditing = null; hold?.dispose(); hideHud(); lastHud = { ...lastHud, phase: 'idle' } },
  }
}
