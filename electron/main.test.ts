import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const windows: MockBrowserWindow[] = []
  const trays: MockTray[] = []
  class MockTray {
    handlers = new Map<string, (...args: any[]) => void>()
    setImage = vi.fn()
    destroy = vi.fn()
    setToolTip = vi.fn()
    popUpContextMenu = vi.fn()
    on = vi.fn((event: string, handler: (...args: any[]) => void) => this.handlers.set(event, handler))
    constructor() { trays.push(this) }
  }

  class MockBrowserWindow {
    static getAllWindows = vi.fn(() => windows)
    static getFocusedWindow = vi.fn(() => windows.at(-1) ?? null)

    isMinimized = vi.fn(() => true)
    isDestroyed = vi.fn(() => false)
    restore = vi.fn()
    isVisible = vi.fn(() => true)
    hide = vi.fn()
    minimize = vi.fn()
    show = vi.fn()
    focus = vi.fn()
    loadURL = vi.fn()
    loadFile = vi.fn()
    on = vi.fn()
    webContents = {
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
      getURL: vi.fn(() => 'file:///mira/index.html'),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      send: vi.fn(),
      isDestroyed: vi.fn(() => false),
      setBackgroundThrottling: vi.fn(),
    }

    constructor(public options?: { show?: boolean }) {
      windows.push(this)
    }
  }

  return {
    handlers,
    windows,
    trays,
    Tray: MockTray,
    hasLock: true,
    app: {
      requestSingleInstanceLock: vi.fn(() => electronMock.hasLock),
      quit: vi.fn(),
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        const previous = handlers.get(event)
        handlers.set(event, previous ? (...args) => { previous(...args); handler(...args) } : handler)
      }),
      whenReady: vi.fn(() => new Promise<void>(() => {})),
      isReady: vi.fn(() => true),
      getAppPath: vi.fn(() => '/app'),
      getFileIcon: vi.fn(async () => ({})),
      getPreferredSystemLanguages: vi.fn(() => ['zh-Hans-CN']),
      exit: vi.fn(),
    },
    BrowserWindow: MockBrowserWindow,
    dialog: {
      showOpenDialog: vi.fn(),
    },
    ipcMain: {
      handle: vi.fn(),
      on: vi.fn(),
    },
    shell: {
      openExternal: vi.fn(async (_url: string) => {}),
    },
    powerMonitor: {
      on: vi.fn(),
    },
    Menu: {
      setApplicationMenu: vi.fn(),
      buildFromTemplate: vi.fn((items: Array<{ id?: string; checked?: boolean; click?: (...args: any[]) => void }>) => ({ items, getMenuItemById: (id: string) => items.find(item => item.id === id) })),
    },
    net: {
      fetch: vi.fn(),
    },
    safeStorage: {
      isEncryptionAvailable: vi.fn(() => true),
      encryptString: vi.fn((value: string) => Buffer.from(`enc:${value}`)),
      decryptString: vi.fn((value: Buffer) => value.toString().replace(/^enc:/, '')),
    },
  }
})

vi.mock('electron', () => ({
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => false, resize: () => ({ toBitmap: () => Buffer.alloc(36 * 36 * 4) }) }),
    createFromBitmap: vi.fn(),
  },
  app: electronMock.app,
  Tray: electronMock.Tray,
  BrowserWindow: electronMock.BrowserWindow,
  dialog: electronMock.dialog,
  ipcMain: electronMock.ipcMain,
  shell: electronMock.shell,
  powerMonitor: electronMock.powerMonitor,
  Menu: electronMock.Menu,
  net: electronMock.net,
  safeStorage: electronMock.safeStorage,
}))

const teamServerMock = vi.hoisted(() => ({
  info: vi.fn(async (origin: string) => ({ ok: true, origin })),
  login: vi.fn(async () => ({ ok: true, session: { accessToken: 'access-1', expiresIn: 900, user: { name: 'alice', displayName: 'Alice', roles: ['user'] }, persistent: true } })),
  session: vi.fn(async () => ({ ok: false, code: 'signed_out' })),
  refresh: vi.fn(async () => ({ ok: false, code: 'signed_out' })),
  logout: vi.fn(async () => true),
  onSession: vi.fn(),
  handleResume: vi.fn(),
  dispose: vi.fn(),
}))

vi.mock('./teamServer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./teamServer')>()
  return {
    ...actual,
    TeamServerManager: class { constructor() { return teamServerMock } },
  }
})

const remoteSshMock = vi.hoisted(() => ({
  deps: null as null | {
    prompt?: (request: unknown, signal: AbortSignal) => Promise<string | null>
    lastMiraPaths?: { get: (host: string) => Promise<string | null>; set: (host: string, path: string) => Promise<void> }
  },
  connect: vi.fn(async (host: string) => ({ phase: 'connected', host })),
  disconnect: vi.fn(() => ({ phase: 'idle' })),
  status: vi.fn(() => ({ phase: 'idle' })),
  getToken: vi.fn(() => 'remote-token-0123456789'),
  onStatus: vi.fn(),
  onInstallOutput: vi.fn(),
  installPlan: vi.fn(() => ({ spec: 'mira-engine>=0.4.0rc1', venv: '${MIRA_HOME:-$HOME/.mira}/venv', script: 'set -e', defaultSpec: true })),
  install: vi.fn(async () => ({ ok: true, version: '0.5.0', launcher: null, executable: null })),
  cancelInstall: vi.fn(() => true),
  handleResume: vi.fn(),
  dispose: vi.fn(),
}))

vi.mock('./remoteSsh', () => ({
  RemoteSshManager: class { constructor(deps: typeof remoteSshMock.deps) { remoteSshMock.deps = deps; return remoteSshMock } },
  defaultRemoteSshDeps: vi.fn(() => ({})),
  readSshConfigHosts: vi.fn(async () => ['lab']),
}))

const engineMock = vi.hoisted(() => ({
  userBundle: false,
  isUserBundle: vi.fn(() => engineMock.userBundle),
  bootstrapLocalEngine: vi.fn(async () => ({ phase: 'ready' })),
  desktop: { running: false, stop: vi.fn(async () => {}) },
}))
const loginMock = vi.hoisted(() => ({
  enabled: true, blockedBySystem: false,
  initialize: vi.fn(),
  get: vi.fn(() => ({ supported: engineMock.userBundle, enabled: loginMock.enabled, blockedBySystem: loginMock.blockedBySystem })),
  set: vi.fn((value: unknown) => {
    if (typeof value !== 'boolean') throw new TypeError('Invalid engine login setting')
    loginMock.enabled = value
    return loginMock.get()
  }),
}))
vi.mock('./engine/loginItem', () => ({ EngineLoginItem: class { constructor() { return loginMock } } }))
vi.mock('./engine/manager', () => ({
  LocalEngineManager: class { constructor() { return engineMock } },
}))

vi.mock('./appState', () => ({
  isDeploymentModeHint: (value: unknown) => ['localBundle', 'remoteManual', 'remoteSsh', 'teamServer'].includes(value as string),
  getLastDeploymentMode: vi.fn(),
  setLastDeploymentMode: vi.fn(),
  getSshMiraPath: vi.fn(async () => '/opt/conda/bin/mira'),
  setSshMiraPath: vi.fn(async () => {}),
}))

vi.mock('./updateCheck', () => ({
  registerUpdateCheck: vi.fn(),
  scheduleBootCheck: vi.fn(),
}))

vi.mock('./diagnostics', () => ({
  initializeDesktopDiagnostics: vi.fn(() => ({ bootId: 'test', markCleanShutdown: vi.fn() })),
  logDesktopEvent: vi.fn(),
  recordRendererDiagnostic: vi.fn(),
  pruneNativeCrashDumps: vi.fn(() => 0),
}))

describe('Electron single-instance lifecycle', () => {
  let uncaughtListeners: NodeJS.UncaughtExceptionListener[]
  let rejectionListeners: NodeJS.UnhandledRejectionListener[]
  beforeEach(() => {
    uncaughtListeners = process.listeners('uncaughtExceptionMonitor')
    rejectionListeners = process.listeners('unhandledRejection')
    vi.resetModules()
    electronMock.handlers.clear()
    electronMock.windows.length = 0
    electronMock.trays.length = 0
    engineMock.userBundle = false
    engineMock.desktop.running = false
    engineMock.desktop.stop.mockResolvedValue(undefined)
    loginMock.enabled = true
    loginMock.blockedBySystem = false
    electronMock.hasLock = true
    vi.clearAllMocks()
  })
  afterEach(() => {
    for (const listener of process.listeners('uncaughtExceptionMonitor')) if (!uncaughtListeners.includes(listener)) process.removeListener('uncaughtExceptionMonitor',listener)
    for (const listener of process.listeners('unhandledRejection')) if (!rejectionListeners.includes(listener)) process.removeListener('unhandledRejection',listener)
  })

  it('quits before startup when another app instance owns the lock', async () => {
    electronMock.hasLock = false

    await import('./main')

    expect(electronMock.app.requestSingleInstanceLock).toHaveBeenCalledOnce()
    expect(electronMock.app.quit).toHaveBeenCalledOnce()
    expect(electronMock.app.whenReady).not.toHaveBeenCalled()
  })

  it('focuses the existing window when a second launch is attempted', async () => {
    await import('./main')
    const onSecondInstance = electronMock.handlers.get('second-instance')
    expect(onSecondInstance).toBeTypeOf('function')

    onSecondInstance?.()
    expect(electronMock.windows).toHaveLength(1)
    const window = electronMock.windows[0]

    onSecondInstance?.()
    expect(window.restore).toHaveBeenCalledOnce()
    expect(window.show).toHaveBeenCalledOnce()
    expect(window.focus).toHaveBeenCalledOnce()
  })

  it('records renderer termination and unresponsiveness outside the renderer', async () => {
    await import('./main')
    electronMock.handlers.get('second-instance')?.()
    const window = electronMock.windows[0]
    const onGone = window.webContents.on.mock.calls.find(([event])=>event === 'render-process-gone')?.[1]
    onGone?.({}, { reason: 'crashed', exitCode: 11 })
    const { logDesktopEvent } = await import('./diagnostics')
    expect(logDesktopEvent).toHaveBeenCalledWith('renderer.process_gone',expect.objectContaining({ reason: 'crashed', exit_code: 11 }),undefined,'CRITICAL')
    const onHang = window.on.mock.calls.find(([event])=>event === 'unresponsive')?.[1]
    onHang?.()
    expect(logDesktopEvent).toHaveBeenCalledWith('renderer.unresponsive',expect.any(Object),undefined,'ERROR')
  })

  it('keeps running after a stray promise rejection and records it', async () => {
    await import('./main')
    const listener = process.listeners('unhandledRejection').find((item)=>!rejectionListeners.includes(item))
    expect(listener).toBeTypeOf('function')
    listener?.(new Error('no handler for slack://'), Promise.resolve())
    const { logDesktopEvent } = await import('./diagnostics')
    expect(logDesktopEvent).toHaveBeenCalledWith('process.unhandled_rejection',{},expect.any(Error),'CRITICAL')
    expect(electronMock.app.exit).not.toHaveBeenCalled()
  })

  it('handles external links nobody can open without an unhandled rejection', async () => {
    await import('./main')
    electronMock.handlers.get('second-instance')?.()
    const window = electronMock.windows[0]
    electronMock.shell.openExternal.mockRejectedValueOnce(new Error('No application to open URL'))
    const openHandler = window.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as (details: { url: string }) => unknown
    expect(openHandler({ url: 'https://example.com/' })).toEqual({ action: 'deny' })
    await new Promise((resolve)=>setTimeout(resolve,0))
    const { logDesktopEvent } = await import('./diagnostics')
    expect(logDesktopEvent).toHaveBeenCalledWith('shell.open_external_failed',{},expect.any(Error),'WARNING')
  })

  it('opens Mira account pages in the browser and refuses non-web links', async () => {
    await import('./main')
    electronMock.handlers.get('second-instance')?.()
    const window = electronMock.windows[0]
    const openHandler = window.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as (details: { url: string }) => unknown
    expect(openHandler({ url: 'https://account.mira-intelligence.com/device?code=ABCD-EFGH' })).toEqual({ action: 'deny' })
    expect(electronMock.shell.openExternal).toHaveBeenCalledWith('https://account.mira-intelligence.com/device?code=ABCD-EFGH')
    electronMock.shell.openExternal.mockClear()
    for (const url of ['file:///etc/passwd', 'smb://server/share', 'ms-msdt:/id', 'javascript:alert(1)', 'slack://open']) {
      expect(openHandler({ url })).toEqual({ action: 'deny' })
    }
    expect(electronMock.shell.openExternal).not.toHaveBeenCalled()
    const { logDesktopEvent } = await import('./diagnostics')
    expect(logDesktopEvent).toHaveBeenCalledWith('shell.open_external_refused',{ scheme: 'file' },undefined,'WARNING')
  })

  it('restricts local engine and file dialog IPC handlers to the main window top-level frame', async () => {
    const { getLastDeploymentMode } = await import('./appState')
    vi.mocked(getLastDeploymentMode).mockResolvedValue('teamServer')
    electronMock.app.whenReady.mockReturnValueOnce(Promise.resolve())
    Object.assign(electronMock.app, { getPath: vi.fn(() => '/home/test') })
    await import('./main')
    await vi.waitFor(() => expect(electronMock.windows).toHaveLength(1))

    const handlers = new Map(vi.mocked(electronMock.ipcMain.handle).mock.calls as Array<[string, (...args: unknown[]) => unknown]>)
    const window = electronMock.windows[0] as unknown as { webContents: { mainFrame?: object } }
    const mainFrame = {}
    window.webContents.mainFrame = mainFrame
    const subframe = { sender: window.webContents, senderFrame: {} }
    const otherWindow = { sender: {}, senderFrame: mainFrame }

    for (const channel of [
      'engine:bootstrap',
      'engine:login-settings',
      'engine:set-login-settings',
      'engine:bootstrap-state',
      'engine:status',
      'engine:start',
      'engine:stop',
      'engine:restart',
      'engine:doctor',
      'engine:install-service',
      'engine:repair-service',
      'engine:upgrade',
      'engine:set-mode-hint',
      'dialog:select-data-path',
      'project:select-directory',
    ]) {
      await expect(handlers.get(channel)?.(subframe, 'mira-engine')).rejects.toThrow(/Invalid .* sender/)
      await expect(handlers.get(channel)?.(otherWindow, 'mira-engine')).rejects.toThrow(/Invalid .* sender/)
    }
  })

  it('shares Settings and tray changes and refreshes a system disable before showing the menu', async () => {
    engineMock.userBundle = true
    const { getLastDeploymentMode } = await import('./appState')
    vi.mocked(getLastDeploymentMode).mockResolvedValue('remoteManual')
    electronMock.app.whenReady.mockReturnValueOnce(Promise.resolve())
    Object.assign(electronMock.app, { getPath: vi.fn(() => '/home/test') })
    await import('./main')
    await vi.waitFor(() => expect(electronMock.windows).toHaveLength(1))
    const window = electronMock.windows[0] as unknown as { webContents: { mainFrame?: object; send: ReturnType<typeof vi.fn> } }
    window.webContents.mainFrame = {}
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    const handlers = new Map(vi.mocked(electronMock.ipcMain.handle).mock.calls as Array<[string, (...args: unknown[]) => unknown]>)
    const ipcEvents = new Map(vi.mocked(electronMock.ipcMain.on).mock.calls as Array<[string, (...args: unknown[]) => unknown]>)
    ipcEvents.get('tray:state')!(event, { scope: 'local', visible: true, background: true,
      connected: true, voice: 'ready', quiet: false, zh: true, tasks: [] })
    expect(electronMock.trays).toHaveLength(1)
    const openMenu = () => {
      electronMock.trays[0].handlers.get('right-click')!()
      return electronMock.Menu.buildFromTemplate.mock.results.at(-1)!.value
    }
    let menu = openMenu()
    let item = menu.getMenuItemById('engine-login')!
    expect(item.checked).toBe(true)
    await handlers.get('engine:set-login-settings')!(event, false)
    menu = openMenu()
    item = menu.getMenuItemById('engine-login')!
    expect(item.checked).toBe(false)
    expect(window.webContents.send).toHaveBeenLastCalledWith('engine:login-settings-changed', expect.objectContaining({ enabled: false }))
    item.checked = true
    item.click!(item)
    expect(await handlers.get('engine:login-settings')!(event)).toMatchObject({ enabled: true })
    loginMock.enabled = false; loginMock.blockedBySystem = true
    menu = openMenu()
    item = menu.getMenuItemById('engine-login')!
    expect(item.checked).toBe(false)
    expect(electronMock.trays[0].popUpContextMenu).toHaveBeenCalledWith(menu)
    expect(electronMock.trays).toHaveLength(1)
    expect(menu.items).toEqual(expect.arrayContaining([expect.objectContaining({ label: '快速提问' }), expect.objectContaining({ label: '任务完成后退出' })]))
    expect(engineMock.desktop.stop).not.toHaveBeenCalled()
    expect(engineMock.bootstrapLocalEngine).not.toHaveBeenCalled()
    await expect(handlers.get('engine:set-login-settings')!(event, 'yes')).rejects.toThrow('Invalid engine login setting')
  })

  it('prewarms Engine on explicit login startup even after a remote session, without showing the window', async () => {
    engineMock.userBundle = true
    const { getLastDeploymentMode } = await import('./appState')
    vi.mocked(getLastDeploymentMode).mockResolvedValue('remoteManual')
    electronMock.app.whenReady.mockReturnValueOnce(Promise.resolve())
    Object.assign(electronMock.app, { getPath: vi.fn(() => '/home/test') })
    const previous = process.argv
    process.argv = [...previous, '--mira-background']
    try {
      await import('./main')
      await vi.waitFor(() => expect(engineMock.bootstrapLocalEngine).toHaveBeenCalledOnce())
      expect(electronMock.windows[0].options?.show).toBe(false)
    } finally { process.argv = previous }
  })

  it('marks a clean shutdown when Windows ends the session', async () => {
    await import('./main')
    electronMock.handlers.get('second-instance')?.()
    const window = electronMock.windows[0]
    const onSessionEnd = window.on.mock.calls.find(([event])=>event === 'session-end')?.[1]
    expect(onSessionEnd).toBeTypeOf('function')
    onSessionEnd?.()
    const { initializeDesktopDiagnostics } = await import('./diagnostics')
    const diagnostics = vi.mocked(initializeDesktopDiagnostics).mock.results[0]?.value as { markCleanShutdown: () => void }
    expect(diagnostics.markCleanShutdown).toHaveBeenCalled()
  })

  it('serves Remote-SSH IPC only to the main window top-level frame', async () => {
    const { getLastDeploymentMode } = await import('./appState')
    vi.mocked(getLastDeploymentMode).mockResolvedValue('remoteSsh')
    electronMock.app.whenReady.mockReturnValueOnce(Promise.resolve())
    Object.assign(electronMock.app, { getPath: vi.fn(() => '/home/test') })
    await import('./main')
    await vi.waitFor(() => expect(electronMock.windows).toHaveLength(1))

    const handlers = new Map(vi.mocked(electronMock.ipcMain.handle).mock.calls as Array<[string, (...args: unknown[]) => unknown]>)
    const window = electronMock.windows[0] as unknown as { webContents: { mainFrame?: object } }
    const mainFrame = {}
    window.webContents.mainFrame = mainFrame
    const trusted = { sender: window.webContents, senderFrame: mainFrame }
    const subframe = { sender: window.webContents, senderFrame: {} }

    expect(await handlers.get('remote-ssh:connect')?.(trusted, 'lab')).toEqual({ phase: 'connected', host: 'lab' })
    expect(remoteSshMock.connect).toHaveBeenCalledWith('lab', { miraCommand: undefined })
    await handlers.get('remote-ssh:connect')?.(trusted, 'lab', '/opt/mira/bin/mira')
    expect(remoteSshMock.connect).toHaveBeenLastCalledWith('lab', { miraCommand: '/opt/mira/bin/mira' })
    await expect(handlers.get('remote-ssh:connect')?.(trusted, 'lab', 7)).rejects.toThrow('Invalid remote mira command')
    await expect(handlers.get('remote-ssh:connect')?.(subframe, 'lab')).rejects.toThrow('Invalid remote SSH sender')
    await expect(handlers.get('remote-ssh:connect')?.(trusted, 42)).rejects.toThrow('Invalid remote SSH host')
    expect(remoteSshMock.connect).toHaveBeenCalledTimes(2)

    expect(await handlers.get('remote-ssh:token')?.(trusted)).toBe('remote-token-0123456789')
    expect(await handlers.get('remote-ssh:token')?.(subframe)).toBeNull()
    expect(await handlers.get('remote-ssh:hosts')?.(trusted)).toEqual(['lab'])
    expect(await handlers.get('remote-ssh:hosts')?.(subframe)).toEqual([])
    await expect(handlers.get('remote-ssh:disconnect')?.(subframe)).rejects.toThrow()

    // Login prompts reach the renderer and only its main frame may answer.
    const send = (window as unknown as { webContents: { send: ReturnType<typeof vi.fn> } }).webContents.send
    const answer = remoteSshMock.deps!.prompt!({ host: 'lab', kind: 'secret', text: 'Password: ', retry: false }, new AbortController().signal)
    expect(send).toHaveBeenCalledWith('remote-ssh:prompt', { id: expect.any(String), host: 'lab', kind: 'secret', text: 'Password: ', retry: false })
    const promptId = (send.mock.calls.at(-1)![1] as { id: string }).id
    await expect(handlers.get('remote-ssh:prompt-response')?.(subframe, promptId, 'pw')).rejects.toThrow('Invalid remote SSH sender')
    expect(await handlers.get('remote-ssh:prompt-response')?.(trusted, 'other', 'pw')).toBe(false)
    expect(await handlers.get('remote-ssh:prompt-response')?.(trusted, promptId, 'pw')).toBe(true)
    await expect(answer).resolves.toBe('pw')

    // Installing Mira on the server: main frame only, output streamed to it.
    expect(await handlers.get('remote-ssh:install-plan')?.(trusted)).toMatchObject({ spec: 'mira-engine>=0.4.0rc1' })
    await expect(handlers.get('remote-ssh:install')?.(subframe)).rejects.toThrow('Invalid remote SSH sender')
    expect(remoteSshMock.install).not.toHaveBeenCalled()
    expect(await handlers.get('remote-ssh:install')?.(trusted)).toMatchObject({ ok: true })
    await expect(handlers.get('remote-ssh:install-cancel')?.(subframe)).rejects.toThrow('Invalid remote SSH sender')
    expect(await handlers.get('remote-ssh:install-cancel')?.(trusted)).toBe(true)
    const onOutput = remoteSshMock.onInstallOutput.mock.calls[0][0] as (chunk: string) => void
    onOutput('Collecting mira-engine\n')
    expect(send).toHaveBeenCalledWith('remote-ssh:install-output', 'Collecting mira-engine\n')
    // The last working path is kept per host in the app state file.
    expect(await remoteSshMock.deps!.lastMiraPaths!.get('lab')).toBe('/opt/conda/bin/mira')

    const onResume = vi.mocked(electronMock.powerMonitor.on).mock.calls.find(([event]) => event === 'resume')?.[1] as () => void
    onResume()
    expect(remoteSshMock.handleResume).toHaveBeenCalled()
    expect(teamServerMock.handleResume).toHaveBeenCalled()
    electronMock.handlers.get('will-quit')?.()
    expect(remoteSshMock.dispose).toHaveBeenCalled()
    expect(teamServerMock.dispose).toHaveBeenCalled()
  })

  it('serves Team server sign-in only to the main window top-level frame', async () => {
    const { getLastDeploymentMode } = await import('./appState')
    vi.mocked(getLastDeploymentMode).mockResolvedValue('teamServer')
    electronMock.app.whenReady.mockReturnValueOnce(Promise.resolve())
    Object.assign(electronMock.app, { getPath: vi.fn(() => '/home/test') })
    await import('./main')
    await vi.waitFor(() => expect(electronMock.windows).toHaveLength(1))

    const handlers = new Map(vi.mocked(electronMock.ipcMain.handle).mock.calls as Array<[string, (...args: unknown[]) => unknown]>)
    const window = electronMock.windows[0] as unknown as { webContents: { mainFrame?: object; send: ReturnType<typeof vi.fn> } }
    const mainFrame = {}
    window.webContents.mainFrame = mainFrame
    const trusted = { sender: window.webContents, senderFrame: mainFrame }
    const subframe = { sender: window.webContents, senderFrame: {} }
    const otherWindow = { sender: {}, senderFrame: mainFrame }
    const origin = 'https://mira.example.com'

    for (const channel of ['team-server:info', 'team-server:login', 'team-server:session', 'team-server:refresh', 'team-server:logout']) {
      await expect(handlers.get(channel)?.(subframe, origin, 'alice', 'pw')).rejects.toThrow('Invalid team server sender')
      await expect(handlers.get(channel)?.(otherWindow, origin, 'alice', 'pw')).rejects.toThrow('Invalid team server sender')
    }
    expect(teamServerMock.login).not.toHaveBeenCalled()

    expect(await handlers.get('team-server:info')?.(trusted, origin)).toEqual({ ok: true, origin })
    expect(await handlers.get('team-server:login')?.(trusted, origin, ' alice ', 'pw')).toMatchObject({ ok: true })
    expect(teamServerMock.login).toHaveBeenCalledWith(origin, 'alice', 'pw')
    await expect(handlers.get('team-server:login')?.(trusted, origin, 'alice', 42)).rejects.toThrow('Invalid password')
    await expect(handlers.get('team-server:login')?.(trusted, origin, '', 'pw')).rejects.toThrow('Invalid user name')
    await expect(handlers.get('team-server:info')?.(trusted, 7)).rejects.toThrow('Invalid team server URL')
    await handlers.get('team-server:refresh')?.(trusted, origin, 'old-token')
    expect(teamServerMock.refresh).toHaveBeenCalledWith(origin, 'old-token')
    await expect(handlers.get('team-server:refresh')?.(trusted, origin, 5)).rejects.toThrow('Invalid access token')
    expect(await handlers.get('team-server:logout')?.(trusted, origin)).toBe(true)

    // Session changes go to the main window only, and never include a refresh token.
    const onSession = teamServerMock.onSession.mock.calls[0][0] as (event: unknown) => void
    const event = { origin, session: null, reason: 'logout' }
    onSession(event)
    expect(window.webContents.send).toHaveBeenCalledWith('team-server:session-changed', event)

    // Team server mode does not pre-warm the local engine.
    expect(await handlers.get('engine:set-mode-hint')?.(trusted, 'teamServer')).toBe(true)
  })
})
