import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import type { GlobalVoiceCommand } from '../src/lib/globalVoiceShortcut'

contextBridge.exposeInMainWorld('electronAPI', {
  updateTray: (state: unknown) => ipcRenderer.send('tray:state', state),
  replyTray: (reply: unknown) => ipcRenderer.send('tray:reply', reply),
  onTrayCommand: (listener: (request: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, request: unknown) => listener(request)
    ipcRenderer.on('tray:command', wrapped)
    return () => ipcRenderer.removeListener('tray:command', wrapped)
  },
  configureGlobalVoice: (options: unknown) => ipcRenderer.invoke('voice:global-configure', options),
  setGlobalVoiceShortcutEditing: (editing: boolean) => ipcRenderer.invoke('voice:global-editing', editing),
  updateGlobalVoiceState: (state: unknown) => ipcRenderer.send('voice:global-state', state),
  revealMainWindow: () => ipcRenderer.invoke('window:reveal'),
  globalVoicePermission: (request: boolean) => ipcRenderer.invoke('voice:global-permission', request),
  onGlobalVoiceCommand: (listener: (command: GlobalVoiceCommand) => void) => {
    const wrapped = (_event: IpcRendererEvent, command: unknown) => {
      if (command === 'start' || command === 'stop' || command === 'cancel' || command === 'limit') listener(command)
    }
    ipcRenderer.on('voice:global-command', wrapped)
    return () => ipcRenderer.removeListener('voice:global-command', wrapped)
  },
  voiceFnAvailable: () => ipcRenderer.invoke('voice:fn-available'),
  onVoiceFn: (listener: (event: 'down' | 'up' | 'chord' | 'blur') => void) => {
    const wrapped = (_event: IpcRendererEvent, value: unknown) => {
      if (value === 'down' || value === 'up' || value === 'chord' || value === 'blur') listener(value)
    }
    ipcRenderer.on('voice:fn', wrapped)
    return () => ipcRenderer.removeListener('voice:fn', wrapped)
  },
  platform: process.platform,
  systemLanguage: process.argv.find(arg => arg.startsWith('--mira-system-language='))?.split('=')[1],
  recordDiagnostic: (record: unknown) => ipcRenderer.send('diagnostics:record',record),
  exportDiagnostics: (options?: { includeLocalEngine?: boolean }) => ipcRenderer.invoke('diagnostics:export',options),
  bootstrapLocalEngine: (options?: { force?: boolean }) => ipcRenderer.invoke('engine:bootstrap', options),
  setEngineModeHint: (mode: 'localBundle' | 'remoteManual' | 'remoteSsh' | 'teamServer') => ipcRenderer.invoke('engine:set-mode-hint', mode),
  getBootstrapState: () => ipcRenderer.invoke('engine:bootstrap-state'),
  onDesktopState: (listener: (state: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, state: unknown) => listener(state)
    ipcRenderer.on('engine:desktop-state', wrapped)
    return () => ipcRenderer.removeListener('engine:desktop-state', wrapped)
  },
  getEngineToken: () => ipcRenderer.invoke('engine:gateway-token'),
  remoteSshConnect: (host: string, miraCommand?: string) => ipcRenderer.invoke('remote-ssh:connect', host, miraCommand),
  remoteSshDisconnect: () => ipcRenderer.invoke('remote-ssh:disconnect'),
  remoteSshStatus: () => ipcRenderer.invoke('remote-ssh:status'),
  getRemoteSshToken: () => ipcRenderer.invoke('remote-ssh:token'),
  listSshHosts: () => ipcRenderer.invoke('remote-ssh:hosts'),
  onRemoteSshStatus: (listener: (status: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, status: unknown) => listener(status)
    ipcRenderer.on('remote-ssh:status', wrapped)
    return () => ipcRenderer.removeListener('remote-ssh:status', wrapped)
  },
  onRemoteSshPrompt: (listener: (prompt: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, prompt: unknown) => listener(prompt)
    ipcRenderer.on('remote-ssh:prompt', wrapped)
    return () => ipcRenderer.removeListener('remote-ssh:prompt', wrapped)
  },
  onRemoteSshPromptCancel: (listener: (payload: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload)
    ipcRenderer.on('remote-ssh:prompt-cancel', wrapped)
    return () => ipcRenderer.removeListener('remote-ssh:prompt-cancel', wrapped)
  },
  answerRemoteSshPrompt: (id: string, answer: string | null) => ipcRenderer.invoke('remote-ssh:prompt-response', id, answer),
  getRemoteInstallPlan: () => ipcRenderer.invoke('remote-ssh:install-plan'),
  installRemoteMira: () => ipcRenderer.invoke('remote-ssh:install'),
  cancelRemoteInstall: () => ipcRenderer.invoke('remote-ssh:install-cancel'),
  onRemoteInstallOutput: (listener: (chunk: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, chunk: unknown) => listener(chunk)
    ipcRenderer.on('remote-ssh:install-output', wrapped)
    return () => ipcRenderer.removeListener('remote-ssh:install-output', wrapped)
  },
  // Mira Server sign-in. The main process keeps the refresh token; these
  // return { accessToken, expiresIn, user } or an error code.
  teamServerInfo: (origin: string) => ipcRenderer.invoke('team-server:info', origin),
  teamServerLogin: (origin: string, username: string, password: string) => ipcRenderer.invoke('team-server:login', origin, username, password),
  teamServerSession: (origin: string) => ipcRenderer.invoke('team-server:session', origin),
  teamServerRefresh: (origin: string, rejectedToken?: string | null) => ipcRenderer.invoke('team-server:refresh', origin, rejectedToken ?? null),
  teamServerLogout: (origin: string) => ipcRenderer.invoke('team-server:logout', origin),
  onTeamServerSession: (listener: (event: unknown) => void) => {
    const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload)
    ipcRenderer.on('team-server:session-changed', wrapped)
    return () => ipcRenderer.removeListener('team-server:session-changed', wrapped)
  },
  getEngineLoginSettings: () => ipcRenderer.invoke('engine:login-settings'),
  setEngineLoginSettings: (enabled: boolean) => ipcRenderer.invoke('engine:set-login-settings', enabled),
  onEngineLoginSettings: (listener: (state: import('../src/types/engineLogin').EngineLoginSettings) => void) => {
    const wrapped = (_event: IpcRendererEvent, state: import('../src/types/engineLogin').EngineLoginSettings) => listener(state)
    ipcRenderer.on('engine:login-settings-changed', wrapped)
    return () => ipcRenderer.removeListener('engine:login-settings-changed', wrapped)
  },
  getLocalEngineStatus: () => ipcRenderer.invoke('engine:status'),
  installLocalEngineService: () => ipcRenderer.invoke('engine:install-service'),
  startLocalEngine: () => ipcRenderer.invoke('engine:start'),
  stopLocalEngine: () => ipcRenderer.invoke('engine:stop'),
  restartLocalEngine: () => ipcRenderer.invoke('engine:restart'),
  doctorLocalEngine: () => ipcRenderer.invoke('engine:doctor'),
  upgradeLocalEngine: (packageName = 'mira-engine') => ipcRenderer.invoke('engine:upgrade', packageName),
  repairLocalEngineService: () => ipcRenderer.invoke('engine:repair-service'),
  selectDataPath: (kind: 'file' | 'directory') => ipcRenderer.invoke('dialog:select-data-path', kind),
  selectDirectory: () => ipcRenderer.invoke('project:select-directory'),

  // App auto-update (v1: GitHub-release version-check + open release page).
  getAppVersion: () => ipcRenderer.invoke('update:get-app-version'),
  checkForUpdates: (opts?: { includePrereleases?: boolean; forceRefresh?: boolean }) =>
    ipcRenderer.invoke('update:check', opts),
  openReleasePage: (url: string) => ipcRenderer.invoke('update:open-release', url),
  skipUpdateVersion: (version: string) => ipcRenderer.invoke('update:skip-version', version),
  getSkippedUpdateVersions: () => ipcRenderer.invoke('update:get-skipped-versions'),
  resetSkippedUpdateVersions: () => ipcRenderer.invoke('update:reset-skipped-versions'),
  getAutoUpdateCheck: () => ipcRenderer.invoke('update:get-auto-check'),
  setAutoUpdateCheck: (value: boolean) => ipcRenderer.invoke('update:set-auto-check', value),
  onUpdateAvailable: (
    listener: (info: {
      version: string
      tagName: string
      name: string
      url: string
      publishedAt: string
      isPrerelease: boolean
      notes: string
    }) => void,
  ) => {
    const wrapped = (_event: IpcRendererEvent, info: Parameters<typeof listener>[0]) => listener(info)
    ipcRenderer.on('update:available', wrapped)
    return () => ipcRenderer.removeListener('update:available', wrapped)
  },
})
