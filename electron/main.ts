import { registerVoiceShortcut } from './voiceShortcut'
import { registerDesktopTray } from './desktopTray'
import { registerGlobalVoice } from './globalVoice'
import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, net, powerMonitor, safeStorage, shell } from 'electron'
import type { IpcMainInvokeEvent, OpenDialogOptions } from 'electron'
import { LocalEngineManager } from './engine/manager'
import { EngineLoginItem } from './engine/loginItem'
import { getLastDeploymentMode, getSshMiraPath, isDeploymentModeHint, setLastDeploymentMode, setSshMiraPath } from './appState'
import { registerUpdateCheck, scheduleBootCheck } from './updateCheck'
import { isMainFrameSender, readGatewayToken } from './engineToken'
import { RemoteSshManager, defaultRemoteSshDeps, readSshConfigHosts } from './remoteSsh'
import { AskpassService } from './sshAskpass'
import { SshPromptBroker } from './sshPrompt'
import { SESSION_FILE, TEAM_SERVER_CHANNELS, TeamServerManager, registerTeamServerIpc, safeStorageCodec } from './teamServer'
import { initializeDesktopDiagnostics, logDesktopEvent, pruneNativeCrashDumps, recordRendererDiagnostic } from './diagnostics'
import { isExternalWebUrl, urlScheme } from './externalLinks'
import { buildContextMenuTemplate } from './contextMenu'
import { diagnosticLevelFor } from '../src/lib/diagnosticPrivacy'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

const EXPORT_IN_PROGRESS = 'Diagnostic export already in progress'
const STORAGE_UNAVAILABLE = 'Diagnostic storage unavailable'
const miraHome = () => process.env.MIRA_HOME || path.join(app.getPath('home'), '.mira')
const hasSingleInstanceLock = app.requestSingleInstanceLock()
const diagnostics = hasSingleInstanceLock ? initializeDesktopDiagnostics() : null
if (hasSingleInstanceLock) {
  // Listen without suppressing Node's normal fatal exception behavior.
  process.on('uncaughtExceptionMonitor', (error) => {
    logDesktopEvent('process.uncaught_exception', {}, error, 'CRITICAL')
  })
  // Record only: Electron keeps running after a stray rejection (e.g. an
  // external link no installed app can open), and so should the desktop shell.
  process.on('unhandledRejection', (error) => {
    logDesktopEvent('process.unhandled_rejection', {}, error, 'CRITICAL')
  })
  try {
    const pruned = pruneNativeCrashDumps(app.getPath('crashDumps'))
    if (pruned) logDesktopEvent('diagnostics.native_dumps_pruned', { count: pruned })
    crashReporter.start({ uploadToServer: false, globalExtra: { mira_boot_id: diagnostics?.bootId ?? 'unknown' } })
  } catch (error) { logDesktopEvent('crash_reporter.unavailable', {}, error) }
  app.on('child-process-gone', (_event, details) => {
    logDesktopEvent('process.child_gone', { process_type: details.type, reason: details.reason, exit_code: details.exitCode }, undefined, 'ERROR')
  })
  app.on('will-quit', () => diagnostics?.markCleanShutdown())
}
const engineManager = hasSingleInstanceLock ? new LocalEngineManager() : null
let quitting = false
const engineLoginItem = new EngineLoginItem({
  app, supported: () => engineManager?.isUserBundle?.() ?? false,
  executable: () => process.execPath, userData: () => app.getPath('userData'),
})

function refreshEngineLoginSettings() {
  const settings = engineLoginItem.get()
  if (mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('engine:login-settings-changed', settings)
  }
  return settings
}

function showDesktop() {
  if (!mainWindow) createWindow()
  if (mainWindow?.isMinimized()) mainWindow.restore()
  mainWindow?.show()
  mainWindow?.focus()
}

async function setupWindowsEngine(manager: LocalEngineManager) {
  manager.onDesktopState = (state) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('engine:desktop-state', state)
  }
  app.on('before-quit', (event) => {
    if (quitting) return
    quitting = true
    if (manager.desktop.running) {
      event.preventDefault()
      void manager.desktop.stop().then(() => app.quit()).catch(() => {
        quitting = false
        showDesktop()
      })
    }
  })
  try { engineLoginItem.initialize() }
  catch (err) { logDesktopEvent('engine.login_item_failed', {}, err) }
  app.on('browser-window-focus', () => {
    try { refreshEngineLoginSettings() }
    catch (err) { logDesktopEvent('engine.login_item_failed', {}, err) }
  })
}

function windowsEngineMenu(zh: boolean): Electron.MenuItemConstructorOptions[] {
  if (!engineManager?.isUserBundle?.()) return []
  let enabled = false
  try { enabled = refreshEngineLoginSettings().enabled }
  catch (err) { logDesktopEvent('engine.login_item_failed', {}, err) }
  return [
    { id: 'engine-login', label: zh ? '登录 Windows 后启动 MIRA Engine' : 'Start MIRA Engine at login',
      type: 'checkbox', checked: enabled,
      click: (item) => {
        try { engineLoginItem.set(item.checked) }
        catch (err) { logDesktopEvent('engine.login_item_failed', {}, err) }
        finally {
          try { item.checked = refreshEngineLoginSettings().enabled }
          catch (err) { logDesktopEvent('engine.login_item_failed', {}, err) }
        }
      } },
    { label: zh ? '任务完成后退出' : 'Quit when idle', click: () => {
      void engineManager.desktop.stop(true).then(() => app.quit()).catch(() => showDesktop())
    } },
    { type: 'separator' },
  ]
}
let mainWindow: BrowserWindow | null = null
let desktopTray: ReturnType<typeof registerDesktopTray> | undefined
let globalVoice: ReturnType<typeof registerGlobalVoice> | undefined
// Remote-SSH login prompts (password, passphrase, one-time code, unknown host
// key) are shown by the renderer; answers go straight back to ssh.
const sshPrompts = new SshPromptBroker({
  send: (channel, payload) => {
    if (!mainWindow || mainWindow.webContents.isDestroyed()) return false
    mainWindow.webContents.send(channel, payload)
    return true
  },
})
const sshAskpass = new AskpassService({
  helperDir: () => path.join(app.getPath('userData'), 'ssh-askpass'),
  nodePath: process.execPath,
})
const remoteSsh = hasSingleInstanceLock
  ? new RemoteSshManager({
    ...defaultRemoteSshDeps((event, fields) => logDesktopEvent(event, fields, undefined, diagnosticLevelFor(event, fields))),
    openAskpass: (handler) => sshAskpass.open(handler),
    controlDir: () => sshAskpass.controlDir(),
    prompt: (request, signal) => sshPrompts.request(request, signal),
    lastMiraPaths: { get: getSshMiraPath, set: setSshMiraPath },
  })
  : null
// Mira Server sign-in: login and refresh run here so the refresh token never
// reaches the renderer (see teamServer.ts).
const teamServer = hasSingleInstanceLock
  ? new TeamServerManager({
    fetch: (url, init) => net.fetch(url, init),
    storePath: () => path.join(app.getPath('userData'), SESSION_FILE),
    codec: safeStorageCodec(safeStorage),
    log: (event, fields) => logDesktopEvent(event, fields, undefined, diagnosticLevelFor(event, fields)),
  })
  : null

export function isAllowedExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function createWindow() {
  const win = new BrowserWindow({
    show: !(engineManager?.isUserBundle?.() && process.argv.includes('--mira-background')),
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0d1117',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // Pass the user's display language before the first render. Chromium's
      // locale can instead reflect the app bundle or regional formatting.
      additionalArguments: [`--mira-system-language=${app.getPreferredSystemLanguages()[0] || app.getLocale()}`],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })

  const trustedMediaFrame = (url: string) => {
    try {
      const requested = new URL(url)
      const own = new URL(win.webContents.getURL())
      return requested.protocol === own.protocol && requested.host === own.host
        && requested.pathname === own.pathname
    } catch { return false }
  }
  win.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const trusted = contents === win.webContents && details.isMainFrame
      && trustedMediaFrame(details.requestingUrl)
    callback(trusted && (permission === 'clipboard-sanitized-write'
      || (permission === 'media' && 'mediaTypes' in details
        && details.mediaTypes?.includes('audio') === true && !details.mediaTypes?.includes('video'))))
  })
  win.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    contents === win.webContents && details.isMainFrame === true
    && trustedMediaFrame(details.requestingUrl ?? '')
    && (permission === 'clipboard-sanitized-write' || (permission === 'media' && details.mediaType === 'audio')))

  // New windows open in the system browser (Mira account sign-in, docs,
  // artifacts), and only for http(s) pages.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) {
      shell.openExternal(url).catch((error) => logDesktopEvent('shell.open_external_failed', {}, error, 'WARNING'))
    } else {
      logDesktopEvent('shell.open_external_refused', { scheme: urlScheme(url) }, undefined, 'WARNING')
    }
    return { action: 'deny' }
  })
  win.webContents.on('context-menu', (_event, params) => {
    const template = buildContextMenuTemplate(params, {
      copyText: (text) => clipboard.writeText(text),
      openExternal: (url) => {
        shell.openExternal(url).catch((error) => logDesktopEvent('shell.open_external_failed', {}, error, 'WARNING'))
      },
    })
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: win })
    }
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    desktopTray?.reset()
    // A hidden crashed window must remain reachable after its tray disappears.
    if (mainWindow === win && win.isVisible?.() === false) win.show()
    globalVoice?.rendererUnavailable()
    logDesktopEvent('renderer.process_gone', { window_id: win.id, reason: details.reason, exit_code: details.exitCode }, undefined, 'CRITICAL')
  })
  win.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame) logDesktopEvent('renderer.load_failed', { window_id: win.id, code }, undefined, 'ERROR')
  })
  win.on('unresponsive', () => logDesktopEvent('renderer.unresponsive', { window_id: win.id }, undefined, 'ERROR'))
  win.on('responsive', () => logDesktopEvent('renderer.responsive', { window_id: win.id }))
  win.on('session-end', () => diagnostics?.markCleanShutdown())
  // A reloaded renderer has lost its prompt dialog; cancel instead of waiting.
  win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) desktopTray?.reset()
  })
  win.webContents.on('did-start-loading', () => { sshPrompts.cancelAll(); globalVoice?.rendererUnavailable() })

  // Load failures are also reported through did-fail-load; never let the
  // returned promise become an unhandled rejection.
  const loading = process.env.VITE_DEV_SERVER_URL
    ? win.loadURL(process.env.VITE_DEV_SERVER_URL)
    : win.loadFile(path.join(__dirname, '../dist/index.html'))
  void loading?.catch((error) => logDesktopEvent('renderer.load_rejected', { window_id: win.id }, error, 'ERROR'))

  mainWindow = win
  win.on('close', event => {
    if (desktopTray?.close(win)) event.preventDefault()
  })
  win.on('closed', () => {
    if (mainWindow === win) { mainWindow = null; desktopTray?.reset(); globalVoice?.windowClosed() }
  })
}

function initializeApp() {
  if (!engineManager || !remoteSsh || !teamServer) return
  // OS shutdown/logoff can end the process without emitting will-quit; Windows
  // reports it per window (session-end), Linux/macOS through powerMonitor.
  powerMonitor.on('shutdown', () => diagnostics?.markCleanShutdown())
  // Remote-SSH: forwarded connections rarely survive sleep; ssh children must
  // not outlive the app.
  powerMonitor.on('resume', () => {
    remoteSsh.handleResume()
    teamServer.handleResume()
  })
  app.on('will-quit', () => {
    remoteSsh.dispose()
    teamServer.dispose()
    sshPrompts.cancelAll()
    void sshAskpass.close()
  })
  remoteSsh.onStatus((status) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('remote-ssh:status', status)
  })
  // Install output (pip/uv progress) goes to the install dialog only; it is
  // not written to the desktop log.
  // Access tokens (never refresh tokens) follow sign-in, refresh and sign-out.
  teamServer.onSession((event) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send(TEAM_SERVER_CHANNELS.changed, event)
  })
  remoteSsh.onInstallOutput((chunk) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('remote-ssh:install-output', chunk)
  })

  const isTrustedMainFrame = (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>) =>
    isMainFrameSender(event, mainWindow?.webContents)
  const requireTrustedMainFrame = (event: IpcMainInvokeEvent, label: string) => {
    if (!isTrustedMainFrame(event)) throw new Error(`Invalid ${label} sender`)
  }

  ipcMain.handle('window:reveal', event => {
    if (!isTrustedMainFrame(event) || !mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  let received = 0
  let dropped = 0
  let bucketStarted = Date.now()
  ipcMain.on('diagnostics:record', (event, payload: unknown) => {
    if (!isTrustedMainFrame(event)) return
    if (Date.now() - bucketStarted >= 1000) {
      if (dropped) logDesktopEvent('diagnostics.renderer_rate_limited', { count: dropped }, undefined, 'WARNING')
      bucketStarted = Date.now(); received = 0; dropped = 0
    }
    if (++received > 60) { dropped += 1; return }
    recordRendererDiagnostic(payload)
  })
  let exportInFlight = false
  const exportFailureMessage = (error: unknown): string => {
    const message = error instanceof Error ? error.message : ''
    if (message === EXPORT_IN_PROGRESS) return 'A diagnostic export is already in progress. / 诊断文件正在导出中，请稍候。'
    if (message === STORAGE_UNAVAILABLE) return 'Diagnostic storage is unavailable on this device. / 本机诊断存储不可用。'
    return 'Could not save the diagnostic file. Please try another location. / 无法保存诊断文件，请换一个位置重试。'
  }
  const exportDesktopDiagnostics = async (includeLocalEngine: boolean): Promise<string | null> => {
    if (!diagnostics) throw new Error(STORAGE_UNAVAILABLE)
    if (exportInFlight) throw new Error(EXPORT_IN_PROGRESS)
    exportInFlight = true
    try {
      const options = {
        title: 'Export MIRA diagnostics', defaultPath: `mira-diagnostics-${Date.now()}.zip`,
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      }
      const selection = mainWindow ? await dialog.showSaveDialog(mainWindow,options) : await dialog.showSaveDialog(options)
      if (selection.canceled || !selection.filePath) return null
      let engine: { path?: string; error?: string } | undefined
      if (includeLocalEngine) {
        try {
          const result = await engineManager.exportDiagnostics()
          const payload = JSON.parse(result.stdout) as { diagnostics_bundle?: string }
          if (typeof payload.diagnostics_bundle !== 'string') throw new Error('No engine bundle')
          const file = await realpath(payload.diagnostics_bundle)
          const root = await realpath(path.join(miraHome(), 'runtime', 'diagnostics'))
          const relative = path.relative(root, file)
          if (relative.startsWith('..') || path.isAbsolute(relative) || !file.endsWith('.zip') || !(await stat(file)).isFile()) throw new Error('Invalid engine bundle')
          engine = { path: file }
        } catch (error) {
          logDesktopEvent('diagnostics.engine_collection_failed', {}, error)
          engine = { error: 'engine_collection_failed' }
        }
      }
      await diagnostics.exportBundle(selection.filePath,engine,app.getPath('crashDumps'))
      shell.showItemInFolder(selection.filePath)
      return selection.filePath
    } finally { exportInFlight = false }
  }
  ipcMain.handle('diagnostics:export', async (event, options?: { includeLocalEngine?: boolean }) => {
    requireTrustedMainFrame(event, 'diagnostic')
    return exportDesktopDiagnostics(options?.includeLocalEngine === true)
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Export diagnostics / 导出诊断文件', click: () => {
      void getLastDeploymentMode().then((mode) => exportDesktopDiagnostics(mode === null || mode === 'localBundle'))
        .catch((error) => {
          logDesktopEvent('diagnostics.export_failed', {}, error)
          dialog.showErrorBox('MIRA diagnostics', exportFailureMessage(error))
        })
    } }] },
  ]))

  ipcMain.handle('engine:bootstrap', async (event, options?: { force?: boolean }) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.bootstrapLocalEngine(options)
  })
  ipcMain.handle('engine:gateway-token', async (event) => (
    isTrustedMainFrame(event) ? (engineManager.isUserBundle?.() ? engineManager.userToken() : readGatewayToken(miraHome())) : null
  ))
  const requireMainFrame = (event: IpcMainInvokeEvent) => {
    requireTrustedMainFrame(event, 'remote SSH')
  }
  ipcMain.handle('remote-ssh:connect', async (event, host: unknown, miraCommand: unknown) => {
    requireMainFrame(event)
    if (typeof host !== 'string') throw new Error('Invalid remote SSH host')
    if (miraCommand !== undefined && miraCommand !== null && typeof miraCommand !== 'string') throw new Error('Invalid remote mira command')
    return remoteSsh.connect(host, { miraCommand })
  })
  ipcMain.handle('remote-ssh:disconnect', async (event) => {
    requireMainFrame(event)
    return remoteSsh.disconnect()
  })
  ipcMain.handle('remote-ssh:status', async (event) => {
    requireMainFrame(event)
    return remoteSsh.status()
  })
  ipcMain.handle('remote-ssh:prompt-response', async (event, id: unknown, answer: unknown) => {
    requireMainFrame(event)
    return sshPrompts.respond(id, answer)
  })
  ipcMain.handle('remote-ssh:install-plan', async (event) => {
    requireMainFrame(event)
    return remoteSsh.installPlan()
  })
  ipcMain.handle('remote-ssh:install', async (event) => {
    requireMainFrame(event)
    return remoteSsh.install()
  })
  ipcMain.handle('remote-ssh:install-cancel', async (event) => {
    requireMainFrame(event)
    return remoteSsh.cancelInstall()
  })
  ipcMain.handle('remote-ssh:token', async (event) => (
    isTrustedMainFrame(event) ? remoteSsh.getToken() : null
  ))
  ipcMain.handle('remote-ssh:hosts', async (event) => (
    isTrustedMainFrame(event) ? readSshConfigHosts(app.getPath('home')) : []
  ))
  registerTeamServerIpc(ipcMain, teamServer, (event) => isTrustedMainFrame(event as IpcMainInvokeEvent))
  ipcMain.handle('engine:login-settings', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return refreshEngineLoginSettings()
  })
  ipcMain.handle('engine:set-login-settings', async (event, enabled: unknown) => {
    requireTrustedMainFrame(event, 'engine')
    try { return engineLoginItem.set(enabled) }
    finally { refreshEngineLoginSettings() }
  })
  ipcMain.handle('engine:bootstrap-state', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.getState()
  })
  ipcMain.handle('engine:status', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.status()
  })
  ipcMain.handle('engine:start', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.start()
  })
  ipcMain.handle('engine:stop', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.stop()
  })
  ipcMain.handle('engine:restart', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.restart()
  })
  ipcMain.handle('engine:doctor', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.doctor()
  })
  ipcMain.handle('engine:install-service', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.installService()
  })
  ipcMain.handle('engine:repair-service', async (event) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.repairLocalEngineService()
  })
  ipcMain.handle('engine:upgrade', async (event, packageName?: unknown) => {
    requireTrustedMainFrame(event, 'engine')
    return engineManager.upgrade(packageName)
  })
  ipcMain.handle('engine:set-mode-hint', async (event, mode: unknown) => {
    requireTrustedMainFrame(event, 'engine')
    if (!isDeploymentModeHint(mode)) return false
    await setLastDeploymentMode(mode)
    return true
  })
  ipcMain.handle('dialog:select-data-path', async (event, kind: 'file' | 'directory') => {
    requireTrustedMainFrame(event, 'dialog')
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow
    const options: OpenDialogOptions = {
      properties: kind === 'directory' ? ['openDirectory'] : ['openFile'],
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  })
  ipcMain.handle('project:select-directory', async (event) => {
    requireTrustedMainFrame(event, 'dialog')
    const options: OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  })
  if (engineManager.isUserBundle?.()) {
    void setupWindowsEngine(engineManager).catch((err) => {
      logDesktopEvent('engine.tray_failed', {}, err)
      mainWindow?.show()
    })
  }
  registerVoiceShortcut(() => mainWindow?.webContents)
  registerUpdateCheck(() => mainWindow)
  // Ordinary launches pre-warm only the last local connection (or first run).
  // Explicit Windows login startup also warms Engine after a remote session;
  // the renderer still selects its connection from the persisted deploymentMode.
  void (async () => {
    const lastMode = await getLastDeploymentMode()
    const loginLaunch = engineManager.isUserBundle?.() && process.argv.includes('--mira-background')
    if (lastMode !== null && lastMode !== 'localBundle' && !loginLaunch) return
    await engineManager.bootstrapLocalEngine().catch((error) => logDesktopEvent('engine.prewarm_failed', {}, error))
  })()
  createWindow()
  globalVoice = registerGlobalVoice(() => mainWindow)
  desktopTray = registerDesktopTray(() => mainWindow, () => globalVoice?.cancel(), { extraMenu: windowsEngineMenu })
  // Renderer carries the "include prereleases" preference; on first boot we
  // default to stable-only and let the renderer re-trigger via IPC after it
  // has hydrated its persisted setting.
  scheduleBootCheck({ includePrereleases: false })
}

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) {
      if (app.isReady()) createWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  app.whenReady().then(initializeApp).catch((error) => {
    logDesktopEvent('app.startup_failed', {}, error, 'CRITICAL')
    app.exit(1)
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('activate', () => {
    if (!mainWindow) createWindow()
    else { mainWindow.show(); mainWindow.focus() }
  })
}
