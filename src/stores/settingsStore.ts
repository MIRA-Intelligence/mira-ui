import { trayPreferences, type TrayPreferences } from '@/lib/desktopTray'
import { DEFAULT_GLOBAL_VOICE_SHORTCUT, normalizeGlobalVoiceShortcut, type GlobalVoiceShortcut } from '@/lib/globalVoiceShortcut'
import { create } from 'zustand'
import { DEFAULT_VOICE_SHORTCUT, normalizeVoiceShortcut, type VoiceMode, type VoiceShortcut } from '@/lib/voiceShortcut'
import type { LocalEngineOperation, LocalEnginePhase } from '@/services/desktop'
import type { RuntimeConfigPayload, RuntimeSetupCode } from '@/services/runtimeConfig'
import { serverOrigin, teamServerEndpoints } from '@/lib/teamServerUrl'

export type SettingsTab = 'connection' | 'general' | 'literature' | 'vault' | 'privacy' | 'mesh' | 'account' | 'updates' | 'support'
export type Theme = 'dark' | 'light'
export type Language = 'en' | 'zh'
export type LanguagePreference = Language | 'system'

export function resolveLanguage(preference: LanguagePreference): Language {
  if (preference !== 'system') return preference
  const desktop = typeof window !== 'undefined' && window.electronAPI?.systemLanguage
  const browser = typeof navigator !== 'undefined' && (navigator.language || navigator.languages?.[0])
  return /^zh(?:[-_]|$)/i.test(desktop || browser || '') ? 'zh' : 'en'
}

export type EngineStatus = 'unknown' | 'compatible' | 'incompatible' | 'unreachable' | 'setup_required'
// remoteManual (direct http/ws URLs) is deprecated in favour of remoteSsh.
// teamServer: a Mira Server (sign in; all traffic goes through the server).
export type DeploymentMode = 'localBundle' | 'remoteManual' | 'remoteSsh' | 'teamServer'
export type SendShortcut = 'enter' | 'shift_enter'

export interface EngineProfile {
  key: string
  deploymentMode: DeploymentMode
  apiUrl: string
  wsUrl: string
  // Remote-SSH target (ssh alias or user@host[:port]); null for other modes.
  // The tunnel's local port can change between connections, so Remote-SSH
  // profiles are keyed by host rather than by URL.
  sshHost: string | null
  // Remote path of the mira CLI on that host; '' means `mira` on the PATH.
  sshMiraCommand: string
  // Mira Server origin (https://host[:port]) for teamServer profiles, else null.
  serverUrl: string | null
  workspacePath: string
  runtimeConfig: RuntimeConfigPayload | null
  engineVersion: string | null
  configPath: string | null
  updatedAt: number
}

const GATEWAY_PORT = 18790
const DEFAULT_WORKSPACE_PATH = '~/.mira/workspace'
const LOCAL_ENGINE_HOST = '127.0.0.1'

function localApiUrl(): string {
  return `http://${LOCAL_ENGINE_HOST}:${GATEWAY_PORT}/api`
}

function localWsUrl(): string {
  return `ws://${LOCAL_ENGINE_HOST}:${GATEWAY_PORT}/ws`
}

function defaultRemoteApiUrl(): string {
  const rawHost = typeof window !== 'undefined' ? window.location.hostname : ''
  const host = rawHost && rawHost.trim().length > 0 ? rawHost : '127.0.0.1'
  return `http://${host}:${GATEWAY_PORT}/api`
}

function defaultRemoteWsUrl(): string {
  const rawHost = typeof window !== 'undefined' ? window.location.hostname : ''
  const host = rawHost && rawHost.trim().length > 0 ? rawHost : '127.0.0.1'
  const proto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${host}:${GATEWAY_PORT}/ws`
}

function isDeploymentMode(value: unknown): value is DeploymentMode {
  return value === 'localBundle' || value === 'remoteManual' || value === 'remoteSsh' || value === 'teamServer'
}

// A Team server profile's apiUrl is always <origin>/api.
function teamServerOriginOf(apiUrl: string): string | null {
  try {
    return serverOrigin(new URL(apiUrl).origin)
  } catch {
    return null
  }
}

function teamServerUrls(origin: string | null): { apiUrl: string; wsUrl: string } {
  return origin ? teamServerEndpoints(origin) : { apiUrl: '', wsUrl: '' }
}

function defaultDeploymentMode(): DeploymentMode {
  return typeof window !== 'undefined' && window.electronAPI ? 'localBundle' : 'remoteManual'
}

interface SettingsState {
  activeEngineKey: string
  engineProfiles: Record<string, EngineProfile>
  // Gateway tokens for remote engines, keyed by engine origin (scheme://host:port).
  // The local desktop engine's token is read from disk and never stored here.
  engineTokens: Record<string, string>
  // Set when an engine rejected our token; cleared once a probe succeeds or the token changes.
  engineAuthRejected: boolean
  workspacePath: string
  theme: Theme
  language: Language
  languagePreference: LanguagePreference
  deploymentMode: DeploymentMode
  apiUrl: string
  wsUrl: string
  sshHost: string
  sshMiraCommand: string
  // Set when the user clicks Disconnect, so the app does not log in to the SSH
  // host again on its own (e.g. at the next launch) until they click Connect.
  // Unexpected drops leave it unset and keep reconnecting automatically.
  sshManuallyDisconnected: boolean
  // Team server: the Mira Server origin, and the user name last used to sign
  // in there (to prefill the sign-in dialog). Tokens are never kept here; the
  // main process holds the refresh token and the access token is in memory.
  serverUrl: string
  serverUsername: string
  showProgressMessages: boolean
  showToolCallHistory: boolean
  autoProfileEnabled: boolean
  // Stream assistant replies token-by-token. Default on for responsiveness.
  streamResponses: boolean
  sendShortcut: SendShortcut
  voiceMode: VoiceMode
  voiceShortcut: VoiceShortcut
  tray: TrayPreferences
  setTray: (value: Partial<TrayPreferences>) => void
  globalVoiceEnabled: boolean
  globalVoiceShortcut: GlobalVoiceShortcut
  // Opt-in: when true, the auto-update check considers prereleases (rcN /
  // betaN) alongside stable releases. Defaults to false so casual users only
  // see ".0" upgrades.
  receivePrereleases: boolean
  settingsOpen: boolean
  settingsTab: SettingsTab
  engineStatus: EngineStatus
  engineMessage: string | null
  // Why the engine reported setup_required (missing_runtime, missing_api_key,
  // ...); null in every other state. Drives the first-run onboarding.
  engineSetupCode: RuntimeSetupCode | null
  engineVersion: string | null
  // Wall-clock timestamp (ms) the current engine process booted, derived from
  // the engine's reported uptime. null when no engine is reachable or the
  // engine does not report uptime. Single source of truth for the top-bar timer.
  engineStartedAt: number | null
  connectionMessage: string | null
  localEnginePhase: LocalEnginePhase
  localEngineOperation: LocalEngineOperation
  localEngineExecutablePath: string | null
  runtimeConfig: RuntimeConfigPayload | null
  runtimeConfigLoaded: boolean
  runtimeConfigError: string | null

  setWorkspacePath: (p: string) => void
  setTheme: (t: Theme) => void
  setLanguage: (preference: LanguagePreference) => void
  setDeploymentMode: (mode: DeploymentMode) => void
  setApiUrl: (u: string) => void
  setWsUrl: (u: string) => void
  setConnectionEndpoints: (apiUrl: string, wsUrl: string) => void
  setSshHost: (host: string) => void
  setSshMiraCommand: (command: string) => void
  setSshManuallyDisconnected: (value: boolean) => void
  // Switch to (or between) Team servers in one step.
  setTeamServer: (origin: string) => void
  setServerUsername: (username: string) => void
  setEngineToken: (apiUrl: string, token: string) => void
  setEngineAuthRejected: (rejected: boolean) => void
  setShowProgressMessages: (v: boolean) => void
  setShowToolCallHistory: (v: boolean) => void
  setAutoProfileEnabled: (v: boolean) => void
  setStreamResponses: (v: boolean) => void
  setVoiceMode: (v: VoiceMode) => void
  setVoiceShortcut: (v: VoiceShortcut) => void
  setGlobalVoiceEnabled: (v: boolean) => void
  setGlobalVoiceShortcut: (v: GlobalVoiceShortcut) => void
  setSendShortcut: (v: SendShortcut) => void
  setReceivePrereleases: (v: boolean) => void
  setEngineBootstrap: (payload: {
    status: EngineStatus
    message: string | null
    version?: string | null
    uptimeSeconds?: number | null
    setupCode?: RuntimeSetupCode | null
  }) => void
  setConnectionMessage: (message: string | null) => void
  setLocalEngineBootstrap: (payload: {
    phase: LocalEnginePhase
    message: string | null
    executablePath?: string | null
    version?: string | null
    operation?: LocalEngineOperation
  }) => void
  setRuntimeConfig: (payload: RuntimeConfigPayload | null) => void
  setRuntimeConfigError: (message: string | null) => void
  setRuntimeConfigLoaded: (loaded: boolean) => void
  openSettings: () => void
  setSettingsTab: (tab: SettingsTab) => void
  closeSettings: () => void
}

const STORAGE_KEY = 'mira-ui-settings'
const LEGACY_STORAGE_KEY = 'medpilot-ui-settings'
const DEFAULT_THEME: Theme = 'light'
const DEFAULT_SHOW_TOOL_CALL_HISTORY = false

// One-time migration: copy legacy MedPilot settings into the new MIRA key.
function migrateLegacyStorageKey(): void {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function' || typeof localStorage.setItem !== 'function' || typeof localStorage.removeItem !== 'function') return
    if (localStorage.getItem(STORAGE_KEY)) return
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY)
    if (!legacy) return
    localStorage.setItem(STORAGE_KEY, legacy)
    localStorage.removeItem(LEGACY_STORAGE_KEY)
  } catch { /* ignore */ }
}

migrateLegacyStorageKey()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStaleLocalhost(url: string | undefined): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  } catch { return false }
}

function normalizeEndpoint(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    parsed.search = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return url.trim()
  }
}

export function engineTokenOrigin(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'ws:') parsed.protocol = 'http:'
    else if (parsed.protocol === 'wss:') parsed.protocol = 'https:'
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

function sanitizeEngineTokens(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const tokens: Record<string, string> = {}
  for (const [origin, token] of Object.entries(value)) {
    if (typeof token === 'string' && token.trim() && engineTokenOrigin(origin) === origin) {
      tokens[origin] = token.trim()
    }
  }
  return tokens
}

export function engineProfileKey(mode: DeploymentMode, apiUrl: string, sshHost?: string | null): string {
  if (mode === 'localBundle') return 'localBundle'
  if (mode === 'remoteSsh') return `ssh:${(sshHost ?? '').trim()}`
  if (mode === 'teamServer') return `server:${teamServerOriginOf(apiUrl) ?? ''}`
  return `remote:${normalizeEndpoint(apiUrl)}`
}

function workspaceFromRuntime(payload: RuntimeConfigPayload): string {
  return payload.runtime.workspace || payload.projects_root || DEFAULT_WORKSPACE_PATH
}

function createEngineProfile(input: {
  deploymentMode: DeploymentMode
  apiUrl: string
  wsUrl: string
  sshHost?: string | null
  sshMiraCommand?: string | null
  workspacePath?: string
  runtimeConfig?: RuntimeConfigPayload | null
  engineVersion?: string | null
  configPath?: string | null
}): EngineProfile {
  const sshHost = input.deploymentMode === 'remoteSsh' ? (input.sshHost ?? '').trim() : null
  const key = engineProfileKey(input.deploymentMode, input.apiUrl, sshHost)
  const runtimeConfig = input.runtimeConfig ?? null
  return {
    key,
    deploymentMode: input.deploymentMode,
    apiUrl: input.apiUrl,
    wsUrl: input.wsUrl,
    sshHost,
    sshMiraCommand: input.deploymentMode === 'remoteSsh' ? (input.sshMiraCommand ?? '').trim() : '',
    serverUrl: input.deploymentMode === 'teamServer' ? teamServerOriginOf(input.apiUrl) : null,
    workspacePath: input.workspacePath ?? (runtimeConfig ? workspaceFromRuntime(runtimeConfig) : DEFAULT_WORKSPACE_PATH),
    runtimeConfig,
    engineVersion: input.engineVersion ?? null,
    configPath: input.configPath ?? runtimeConfig?.config_path ?? null,
    updatedAt: Date.now(),
  }
}

function sanitizeEngineProfile(value: unknown): EngineProfile | null {
  if (!isRecord(value)) return null
  const deploymentMode = isDeploymentMode(value.deploymentMode) ? value.deploymentMode : null
  const apiUrl = typeof value.apiUrl === 'string' ? value.apiUrl : null
  const wsUrl = typeof value.wsUrl === 'string' ? value.wsUrl : null
  if (!deploymentMode || !apiUrl || !wsUrl) return null

  const runtimeConfig = isRecord(value.runtimeConfig) ? value.runtimeConfig as unknown as RuntimeConfigPayload : null
  const profile = createEngineProfile({
    deploymentMode,
    apiUrl,
    wsUrl,
    sshHost: typeof value.sshHost === 'string' ? value.sshHost : null,
    sshMiraCommand: typeof value.sshMiraCommand === 'string' ? value.sshMiraCommand : '',
    workspacePath: typeof value.workspacePath === 'string' ? value.workspacePath : undefined,
    runtimeConfig,
    engineVersion: typeof value.engineVersion === 'string' ? value.engineVersion : null,
    configPath: typeof value.configPath === 'string' ? value.configPath : null,
  })
  if (typeof value.key === 'string' && value.key.trim()) {
    profile.key = value.key
  }
  if (typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt)) {
    profile.updatedAt = value.updatedAt
  }
  return profile
}

function currentProfileFromState(state: SettingsState): EngineProfile {
  return createEngineProfile({
    deploymentMode: state.deploymentMode,
    apiUrl: state.apiUrl,
    wsUrl: state.wsUrl,
    sshHost: state.sshHost,
    sshMiraCommand: state.sshMiraCommand,
    workspacePath: state.workspacePath,
    runtimeConfig: state.runtimeConfig,
    engineVersion: state.engineVersion,
    configPath: state.runtimeConfig?.config_path ?? null,
  })
}

function profilesWithCurrent(state: SettingsState): Record<string, EngineProfile> {
  const current = currentProfileFromState(state)
  return {
    ...state.engineProfiles,
    [current.key]: current,
  }
}

function selectProfile(
  profiles: Record<string, EngineProfile>,
  mode: DeploymentMode,
  apiUrl: string,
  wsUrl: string,
  fallbackWorkspace = DEFAULT_WORKSPACE_PATH,
  sshHost?: string | null,
): EngineProfile {
  const key = engineProfileKey(mode, apiUrl, sshHost)
  return profiles[key] ?? createEngineProfile({
    deploymentMode: mode,
    apiUrl,
    wsUrl,
    sshHost,
    workspacePath: fallbackWorkspace,
  })
}

function latestProfileForMode(
  profiles: Record<string, EngineProfile>,
  mode: DeploymentMode,
): EngineProfile | null {
  let latest: EngineProfile | null = null
  for (const profile of Object.values(profiles)) {
    if (profile.deploymentMode !== mode) continue
    if (!latest || profile.updatedAt >= latest.updatedAt) {
      latest = profile
    }
  }
  return latest
}

// Re-anchoring the engine boot timestamp on every probe would make the
// top-bar timer wobble by a second or two due to clock jitter. Only re-anchor
// when we have no anchor yet or when the reported uptime implies a genuinely
// different engine run (e.g. the engine restarted).
const ENGINE_UPTIME_DRIFT_TOLERANCE_MS = 5000

function resolveEngineStartedAt(
  current: number | null,
  status: EngineStatus,
  uptimeSeconds: number | null | undefined,
): number | null {
  if (status === 'unreachable') return null
  if (typeof uptimeSeconds !== 'number' || !Number.isFinite(uptimeSeconds)) return current
  const anchor = Date.now() - uptimeSeconds * 1000
  if (current === null) return anchor
  return Math.abs(anchor - current) > ENGINE_UPTIME_DRIFT_TOLERANCE_MS ? anchor : current
}

function loadPersisted(): Partial<SettingsState> {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') {
      return {}
    }
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return {}
    }

    const sanitized: Partial<SettingsState> = {}

    if (typeof parsed.workspacePath === 'string') {
      sanitized.workspacePath = parsed.workspacePath
    }
    if (typeof parsed.activeEngineKey === 'string') {
      sanitized.activeEngineKey = parsed.activeEngineKey
    }
    if (isRecord(parsed.engineProfiles)) {
      const profiles: Record<string, EngineProfile> = {}
      for (const [key, rawProfile] of Object.entries(parsed.engineProfiles)) {
        const profile = sanitizeEngineProfile(rawProfile)
        if (profile) {
          profiles[key] = profile
        }
      }
      sanitized.engineProfiles = profiles
    }
    sanitized.engineTokens = sanitizeEngineTokens(parsed.engineTokens)
    if (parsed.theme === 'dark' || parsed.theme === 'light') {
      sanitized.theme = parsed.theme
    }
    if (parsed.language === 'en' || parsed.language === 'zh' || parsed.language === 'system') {
      sanitized.languagePreference = parsed.language
    }
    if (isDeploymentMode(parsed.deploymentMode)) {
      sanitized.deploymentMode = parsed.deploymentMode
    }
    if (typeof parsed.sshHost === 'string') {
      sanitized.sshHost = parsed.sshHost
    }
    if (typeof parsed.sshManuallyDisconnected === 'boolean') {
      sanitized.sshManuallyDisconnected = parsed.sshManuallyDisconnected
    }
    if (typeof parsed.serverUrl === 'string') {
      sanitized.serverUrl = serverOrigin(parsed.serverUrl) ?? ''
    }
    if (typeof parsed.serverUsername === 'string') {
      sanitized.serverUsername = parsed.serverUsername.slice(0, 256)
    }

    const apiUrl = typeof parsed.apiUrl === 'string' ? parsed.apiUrl : undefined
    if (apiUrl && !isStaleLocalhost(apiUrl)) {
      sanitized.apiUrl = apiUrl
    }

    const wsUrl = typeof parsed.wsUrl === 'string' ? parsed.wsUrl : undefined
    if (wsUrl && !isStaleLocalhost(wsUrl)) {
      sanitized.wsUrl = wsUrl
    }

    if (typeof parsed.showProgressMessages === 'boolean') {
      sanitized.showProgressMessages = parsed.showProgressMessages
    }
    if (typeof parsed.showToolCallHistory === 'boolean') {
      sanitized.showToolCallHistory = parsed.showToolCallHistory
    }
    if (typeof parsed.autoProfileEnabled === 'boolean') {
      sanitized.autoProfileEnabled = parsed.autoProfileEnabled
    }
    if (typeof parsed.streamResponses === 'boolean') {
      sanitized.streamResponses = parsed.streamResponses
    }
    if (parsed.sendShortcut === 'enter' || parsed.sendShortcut === 'shift_enter') {
      sanitized.sendShortcut = parsed.sendShortcut
    }
    if (parsed.voiceMode === 'hold' || parsed.voiceMode === 'toggle') sanitized.voiceMode = parsed.voiceMode
    if (typeof parsed.globalVoiceEnabled === 'boolean') sanitized.globalVoiceEnabled = parsed.globalVoiceEnabled
    sanitized.tray = trayPreferences(parsed.tray, sanitized.globalVoiceEnabled === true)
    if (parsed.globalVoiceShortcut) sanitized.globalVoiceShortcut = normalizeGlobalVoiceShortcut(parsed.globalVoiceShortcut)
    if (parsed.voiceShortcut) sanitized.voiceShortcut = normalizeVoiceShortcut(parsed.voiceShortcut)
    if (typeof parsed.receivePrereleases === 'boolean') {
      sanitized.receivePrereleases = parsed.receivePrereleases
    }

    return sanitized
  } catch { /* ignore */ }
  return {}
}

function persist(state: SettingsState) {
  if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') {
    return
  }
  const {
    workspacePath,
    activeEngineKey,
    engineTokens,
    theme,
    languagePreference,
    deploymentMode,
    apiUrl,
    wsUrl,
    sshHost,
    sshManuallyDisconnected,
    serverUrl,
    serverUsername,
    showProgressMessages,
    showToolCallHistory,
    autoProfileEnabled,
    streamResponses,
    sendShortcut,
    voiceMode,
    voiceShortcut,
    tray,
    globalVoiceEnabled,
    globalVoiceShortcut,
    receivePrereleases,
  } = state
  const profiles = profilesWithCurrent(state)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      activeEngineKey,
      engineProfiles: profiles,
      engineTokens,
      workspacePath,
      theme,
      language: languagePreference,
      deploymentMode,
      apiUrl,
      wsUrl,
      sshHost,
      sshManuallyDisconnected,
      serverUrl,
      serverUsername,
      showProgressMessages,
      showToolCallHistory,
      autoProfileEnabled,
      streamResponses,
      sendShortcut,
      voiceMode,
      voiceShortcut,
      tray,
      globalVoiceEnabled,
      globalVoiceShortcut,
      receivePrereleases,
    }))
  } catch {
    // Storage quota exceeded or privacy mode — keep in-memory state intact.
  }
}

const saved = loadPersisted()
const initialDeploymentMode = saved.deploymentMode ?? defaultDeploymentMode()
const initialServerUrl = saved.serverUrl ?? ''
const initialApiUrl = initialDeploymentMode === 'localBundle'
  ? localApiUrl()
  : initialDeploymentMode === 'teamServer'
    ? teamServerUrls(serverOrigin(initialServerUrl)).apiUrl
    : saved.apiUrl ?? defaultRemoteApiUrl()
const initialWsUrl = initialDeploymentMode === 'localBundle'
  ? localWsUrl()
  : initialDeploymentMode === 'teamServer'
    ? teamServerUrls(serverOrigin(initialServerUrl)).wsUrl
    : saved.wsUrl ?? defaultRemoteWsUrl()
const initialEngineProfiles = saved.engineProfiles ?? {}
const initialSshHost = saved.sshHost ?? ''
const initialEngineKey = saved.activeEngineKey ?? engineProfileKey(initialDeploymentMode, initialApiUrl, initialSshHost)
const seededInitialProfile = initialEngineProfiles[initialEngineKey]
  ?? createEngineProfile({
    deploymentMode: initialDeploymentMode,
    apiUrl: initialApiUrl,
    wsUrl: initialWsUrl,
    sshHost: initialSshHost,
    workspacePath: saved.workspacePath ?? DEFAULT_WORKSPACE_PATH,
  })

export const useSettingsStore = create<SettingsState>((set, get) => ({
  activeEngineKey: seededInitialProfile.key,
  engineProfiles: {
    ...initialEngineProfiles,
    [seededInitialProfile.key]: seededInitialProfile,
  },
  engineTokens: saved.engineTokens ?? {},
  engineAuthRejected: false,
  workspacePath: seededInitialProfile.workspacePath,
  theme: (saved.theme as Theme) ?? DEFAULT_THEME,
  languagePreference: saved.languagePreference ?? 'system',
  language: resolveLanguage(saved.languagePreference ?? 'system'),
  deploymentMode: initialDeploymentMode,
  apiUrl: seededInitialProfile.apiUrl,
  wsUrl: seededInitialProfile.wsUrl,
  sshHost: seededInitialProfile.sshHost ?? initialSshHost,
  sshMiraCommand: seededInitialProfile.sshMiraCommand,
  sshManuallyDisconnected: saved.sshManuallyDisconnected ?? false,
  serverUrl: initialServerUrl,
  serverUsername: saved.serverUsername ?? '',
  showProgressMessages: saved.showProgressMessages ?? true,
  showToolCallHistory: saved.showToolCallHistory ?? DEFAULT_SHOW_TOOL_CALL_HISTORY,
  autoProfileEnabled: saved.autoProfileEnabled ?? true,
  streamResponses: saved.streamResponses ?? true,
  sendShortcut: saved.sendShortcut ?? 'enter',
  voiceMode: saved.voiceMode ?? 'toggle',
  voiceShortcut: saved.voiceShortcut ?? DEFAULT_VOICE_SHORTCUT,
  tray: saved.tray ?? trayPreferences(null, false),
  setTray: (patch) => { set({ tray: { ...get().tray, ...patch } }); persist(get()) },
  globalVoiceEnabled: saved.globalVoiceEnabled ?? false,
  globalVoiceShortcut: saved.globalVoiceShortcut ?? DEFAULT_GLOBAL_VOICE_SHORTCUT,
  receivePrereleases: saved.receivePrereleases ?? false,
  settingsOpen: false,
  settingsTab: 'connection',
  engineStatus: 'unknown',
  engineMessage: null,
  engineSetupCode: null,
  engineVersion: null,
  engineStartedAt: null,
  connectionMessage: null,
  localEnginePhase: 'idle',
  localEngineOperation: null,
  localEngineExecutablePath: null,
  runtimeConfig: seededInitialProfile.runtimeConfig,
  runtimeConfigLoaded: Boolean(seededInitialProfile.runtimeConfig),
  runtimeConfigError: null,

  setWorkspacePath: (p) => {
    set((state) => {
      const profile = createEngineProfile({
        deploymentMode: state.deploymentMode,
        apiUrl: state.apiUrl,
        wsUrl: state.wsUrl,
        sshHost: state.sshHost,
        sshMiraCommand: state.sshMiraCommand,
        workspacePath: p,
        runtimeConfig: state.runtimeConfig,
        engineVersion: state.engineVersion,
      })
      return {
        workspacePath: p,
        engineProfiles: { ...state.engineProfiles, [profile.key]: profile },
      }
    })
    persist(get())
  },
  setTheme: (t) => { set({ theme: t }); persist(get()); applyTheme(t) },
  setLanguage: (preference) => {
    set({ languagePreference: preference, language: resolveLanguage(preference) })
    persist(get())
  },
  setDeploymentMode: (mode) => {
    set((state) => {
      if (state.deploymentMode === mode) {
        return state
      }
      const profiles = profilesWithCurrent(state)
      if (mode === 'localBundle') {
        const profile = selectProfile(profiles, mode, localApiUrl(), localWsUrl())
        return {
          deploymentMode: mode,
          activeEngineKey: profile.key,
          engineProfiles: { ...profiles, [profile.key]: profile },
          apiUrl: profile.apiUrl,
          wsUrl: profile.wsUrl,
          workspacePath: profile.workspacePath,
          runtimeConfig: profile.runtimeConfig,
          runtimeConfigLoaded: Boolean(profile.runtimeConfig),
        }
      }
      if (mode === 'teamServer') {
        const latestServer = latestProfileForMode(profiles, mode)
        const origin = serverOrigin(state.serverUrl) ?? latestServer?.serverUrl ?? null
        const urls = teamServerUrls(origin)
        const profile = selectProfile(profiles, mode, urls.apiUrl, urls.wsUrl)
        return {
          deploymentMode: mode,
          serverUrl: origin ?? '',
          activeEngineKey: profile.key,
          engineProfiles: { ...profiles, [profile.key]: profile },
          apiUrl: profile.apiUrl,
          wsUrl: profile.wsUrl,
          workspacePath: profile.workspacePath,
          runtimeConfig: profile.runtimeConfig,
          runtimeConfigLoaded: Boolean(profile.runtimeConfig),
        }
      }
      if (mode === 'remoteSsh') {
        const latestSsh = latestProfileForMode(profiles, mode)
        const host = latestSsh?.sshHost ?? state.sshHost
        const profile = selectProfile(profiles, mode, latestSsh?.apiUrl ?? '', latestSsh?.wsUrl ?? '', DEFAULT_WORKSPACE_PATH, host)
        return {
          deploymentMode: mode,
          sshHost: host,
          sshMiraCommand: profile.sshMiraCommand,
          activeEngineKey: profile.key,
          engineProfiles: { ...profiles, [profile.key]: profile },
          apiUrl: profile.apiUrl,
          wsUrl: profile.wsUrl,
          workspacePath: profile.workspacePath,
          runtimeConfig: profile.runtimeConfig,
          runtimeConfigLoaded: Boolean(profile.runtimeConfig),
        }
      }
      const latestRemote = latestProfileForMode(profiles, mode)
      // A Mira Server URL is not an engine URL; do not carry it over.
      const fromServer = state.deploymentMode === 'teamServer'
      const nextApiUrl = fromServer || isStaleLocalhost(state.apiUrl)
        ? latestRemote?.apiUrl ?? defaultRemoteApiUrl()
        : state.apiUrl
      const nextWsUrl = fromServer || isStaleLocalhost(state.wsUrl)
        ? latestRemote?.wsUrl ?? defaultRemoteWsUrl()
        : state.wsUrl
      const profile = profiles[engineProfileKey(mode, nextApiUrl)]
        ?? latestRemote
        ?? selectProfile(profiles, mode, nextApiUrl, nextWsUrl)
      return {
        deploymentMode: mode,
        activeEngineKey: profile.key,
        engineProfiles: { ...profiles, [profile.key]: profile },
        apiUrl: profile.apiUrl,
        wsUrl: profile.wsUrl,
        workspacePath: profile.workspacePath,
        runtimeConfig: profile.runtimeConfig,
        runtimeConfigLoaded: Boolean(profile.runtimeConfig),
      }
    })
    persist(get())
  },
  setApiUrl: (u) => {
    set((state) => {
      const profile = createEngineProfile({
        deploymentMode: state.deploymentMode,
        apiUrl: u,
        wsUrl: state.wsUrl,
        sshHost: state.sshHost,
        sshMiraCommand: state.sshMiraCommand,
        workspacePath: state.workspacePath,
        runtimeConfig: state.runtimeConfig,
        engineVersion: state.engineVersion,
      })
      return {
        apiUrl: u,
        activeEngineKey: profile.key,
        engineProfiles: { ...profilesWithCurrent(state), [profile.key]: profile },
      }
    })
    persist(get())
  },
  setWsUrl: (u) => {
    set((state) => {
      const profile = createEngineProfile({
        deploymentMode: state.deploymentMode,
        apiUrl: state.apiUrl,
        wsUrl: u,
        sshHost: state.sshHost,
        sshMiraCommand: state.sshMiraCommand,
        workspacePath: state.workspacePath,
        runtimeConfig: state.runtimeConfig,
        engineVersion: state.engineVersion,
      })
      return {
        wsUrl: u,
        activeEngineKey: profile.key,
        engineProfiles: { ...profilesWithCurrent(state), [profile.key]: profile },
      }
    })
    persist(get())
  },
  setConnectionEndpoints: (apiUrl, wsUrl) => {
    set((state) => {
      if (state.apiUrl === apiUrl && state.wsUrl === wsUrl) {
        return state
      }
      const profiles = profilesWithCurrent(state)
      const selected = selectProfile(profiles, state.deploymentMode, apiUrl, wsUrl, DEFAULT_WORKSPACE_PATH, state.sshHost)
      // Adopt the caller's updated endpoints even when a profile already exists
      // under the same key (e.g. fixing a typo in wsUrl for remoteManual or a
      // changing local tunnel port for remoteSsh), while keeping its workspace
      // and runtime metadata intact.
      const profile = selected.apiUrl !== apiUrl || selected.wsUrl !== wsUrl
        ? { ...selected, apiUrl, wsUrl, updatedAt: Date.now() }
        : selected
      return {
        apiUrl: profile.apiUrl,
        wsUrl: profile.wsUrl,
        activeEngineKey: profile.key,
        workspacePath: profile.workspacePath,
        runtimeConfig: profile.runtimeConfig,
        runtimeConfigLoaded: Boolean(profile.runtimeConfig),
        engineProfiles: { ...profiles, [profile.key]: profile },
      }
    })
    persist(get())
  },
  setSshHost: (host) => {
    set((state) => {
      const nextHost = host.trim()
      if (state.sshHost === nextHost) return state
      const profiles = profilesWithCurrent(state)
      if (state.deploymentMode !== 'remoteSsh') return { sshHost: nextHost }
      const profile = selectProfile(profiles, 'remoteSsh', '', '', DEFAULT_WORKSPACE_PATH, nextHost)
      return {
        sshHost: nextHost,
        sshMiraCommand: profile.sshMiraCommand,
        activeEngineKey: profile.key,
        engineProfiles: { ...profiles, [profile.key]: profile },
        apiUrl: profile.apiUrl,
        wsUrl: profile.wsUrl,
        workspacePath: profile.workspacePath,
        runtimeConfig: profile.runtimeConfig,
        runtimeConfigLoaded: Boolean(profile.runtimeConfig),
      }
    })
    persist(get())
  },
  setSshMiraCommand: (command) => {
    set((state) => {
      const next = command.trim()
      if (state.sshMiraCommand === next) return state
      const nextState = { ...state, sshMiraCommand: next }
      return { sshMiraCommand: next, engineProfiles: profilesWithCurrent(nextState) }
    })
    persist(get())
  },
  setSshManuallyDisconnected: (value) => {
    if (get().sshManuallyDisconnected === value) return
    set({ sshManuallyDisconnected: value })
    persist(get())
  },
  setTeamServer: (input) => {
    const origin = serverOrigin(input)
    if (!origin) return
    set((state) => {
      if (state.deploymentMode === 'teamServer' && state.serverUrl === origin) return state
      const profiles = profilesWithCurrent(state)
      const urls = teamServerUrls(origin)
      const profile = selectProfile(profiles, 'teamServer', urls.apiUrl, urls.wsUrl)
      return {
        deploymentMode: 'teamServer' as const,
        serverUrl: origin,
        activeEngineKey: profile.key,
        engineProfiles: { ...profiles, [profile.key]: profile },
        apiUrl: profile.apiUrl,
        wsUrl: profile.wsUrl,
        workspacePath: profile.workspacePath,
        runtimeConfig: profile.runtimeConfig,
        runtimeConfigLoaded: Boolean(profile.runtimeConfig),
      }
    })
    persist(get())
  },
  setServerUsername: (username) => {
    const next = username.trim().slice(0, 256)
    if (get().serverUsername === next) return
    set({ serverUsername: next })
    persist(get())
  },
  setEngineToken: (apiUrl, token) => {
    const origin = engineTokenOrigin(apiUrl)
    if (!origin) return
    set((state) => {
      const engineTokens = { ...state.engineTokens }
      const trimmed = token.trim()
      if (trimmed) engineTokens[origin] = trimmed
      else delete engineTokens[origin]
      if (state.engineTokens[origin] === engineTokens[origin]) return state
      return { engineTokens, engineAuthRejected: false }
    })
    persist(get())
  },
  setEngineAuthRejected: (rejected) => set((state) => (
    state.engineAuthRejected === rejected ? state : { engineAuthRejected: rejected }
  )),
  setShowProgressMessages: (v) => { set({ showProgressMessages: v }); persist(get()) },
  setShowToolCallHistory: (v) => { set({ showToolCallHistory: v }); persist(get()) },
  setAutoProfileEnabled: (v) => { set({ autoProfileEnabled: v }); persist(get()) },
  setStreamResponses: (v) => { set({ streamResponses: v }); persist(get()) },
  setGlobalVoiceEnabled: (v) => { set({ globalVoiceEnabled: v }); persist(get()) },
  setGlobalVoiceShortcut: (v) => { set({ globalVoiceShortcut: normalizeGlobalVoiceShortcut(v) }); persist(get()) },
  setVoiceMode: (v) => { set({ voiceMode: v }); persist(get()) },
  setVoiceShortcut: (v) => { set({ voiceShortcut: normalizeVoiceShortcut(v) }); persist(get()) },
  setSendShortcut: (v) => { set({ sendShortcut: v }); persist(get()) },
  setReceivePrereleases: (v) => { set({ receivePrereleases: v }); persist(get()) },
  setEngineBootstrap: ({ status, message, version, uptimeSeconds, setupCode }) => {
    const nextVersion = version ?? null
    const nextSetupCode = status === 'setup_required' ? setupCode ?? null : null
    set((state) => {
      const nextStartedAt = resolveEngineStartedAt(state.engineStartedAt, status, uptimeSeconds)
      if (
        state.engineStatus === status &&
        state.engineMessage === message &&
        state.engineSetupCode === nextSetupCode &&
        state.engineVersion === nextVersion &&
        state.engineStartedAt === nextStartedAt &&
        !(status === 'compatible' && state.engineAuthRejected)
      ) {
        return state
      }
      const nextState = {
        ...state,
        engineStatus: status,
        engineMessage: message,
        engineVersion: nextVersion,
        engineStartedAt: nextStartedAt,
      }
      return {
        engineStatus: status,
        engineMessage: message,
        engineSetupCode: nextSetupCode,
        engineVersion: nextVersion,
        engineStartedAt: nextStartedAt,
        engineProfiles: profilesWithCurrent(nextState),
        ...(status === 'compatible' ? { engineAuthRejected: false } : {}),
      }
    })
  },
  setConnectionMessage: (message) => set((state) => (
    state.connectionMessage === message ? state : { connectionMessage: message }
  )),
  setLocalEngineBootstrap: ({ phase, message, executablePath, version, operation }) => {
    set((state) => {
      const nextState = {
        ...state,
        localEnginePhase: phase,
        localEngineOperation: operation === undefined ? state.localEngineOperation : operation,
        localEngineExecutablePath: executablePath ?? state.localEngineExecutablePath,
        engineMessage: message ?? state.engineMessage,
        engineVersion: version ?? state.engineVersion,
      }
      return {
        localEnginePhase: nextState.localEnginePhase,
        localEngineOperation: nextState.localEngineOperation,
        localEngineExecutablePath: nextState.localEngineExecutablePath,
        engineMessage: nextState.engineMessage,
        engineVersion: nextState.engineVersion,
        engineProfiles: profilesWithCurrent(nextState),
      }
    })
  },
  setRuntimeConfig: (payload) => {
    set((state) => {
      if (!payload) {
        const nextState = { ...state, runtimeConfig: null }
        return {
          runtimeConfig: null,
          engineProfiles: profilesWithCurrent(nextState),
        }
      }
      const workspacePath = workspaceFromRuntime(payload)
      const profile = createEngineProfile({
        deploymentMode: state.deploymentMode,
        apiUrl: state.apiUrl,
        wsUrl: state.wsUrl,
        sshHost: state.sshHost,
        sshMiraCommand: state.sshMiraCommand,
        workspacePath,
        runtimeConfig: payload,
        engineVersion: state.engineVersion,
        configPath: payload.config_path,
      })
      return {
        runtimeConfig: payload,
        workspacePath,
        activeEngineKey: profile.key,
        engineProfiles: { ...state.engineProfiles, [profile.key]: profile },
      }
    })
    persist(get())
  },
  setRuntimeConfigError: (message) => set({ runtimeConfigError: message }),
  setRuntimeConfigLoaded: (loaded) => set({ runtimeConfigLoaded: loaded }),
  openSettings: () => set({ settingsOpen: true, settingsTab: 'connection' }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  closeSettings: () => set({ settingsOpen: false }),
}))

function applyTheme(theme: Theme) {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', theme)
}

// Apply persisted theme on load
applyTheme(useSettingsStore.getState().theme)
