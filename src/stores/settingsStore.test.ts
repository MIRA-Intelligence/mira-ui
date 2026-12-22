import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSettingsStore } from './settingsStore'
import type { RuntimeConfigPayload } from '@/services/runtimeConfig'

const initialState = useSettingsStore.getState()

function installLocalStorageStub() {
  const entries = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => entries.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      entries.set(key, value)
    }),
    removeItem: vi.fn((key: string) => {
      entries.delete(key)
    }),
  })
}

function runtimePayload(workspace: string, configPath: string): RuntimeConfigPayload {
  return {
    projects_root: workspace,
    config_path: configPath,
    persisted: true,
    runtime: {
      workspace,
      workspace_resolved: workspace,
      provider: 'custom',
      model: 'custom/test',
      reasoning_effort: null,
      temperature: 0.1,
      max_tool_iterations: 200,
      auto_max_rounds: 100,
      restrict_to_workspace: false,
    },
    providers: {},
  }
}

describe('settingsStore', () => {
  beforeEach(() => {
    installLocalStorageStub()
    localStorage.removeItem?.('mira-ui-settings')
    localStorage.removeItem?.('medpilot-ui-settings')
    useSettingsStore.setState(initialState, true)
  })

  afterEach(() => {
    // Avoid leaking the partial localStorage stub into other test files.
    vi.unstubAllGlobals()
  })

  async function restart() {
    vi.resetModules()
    return (await import('./settingsStore')).useSettingsStore.getState()
  }

  it('follows the desktop language across restarts, including after unrelated settings saves', async () => {
    vi.stubGlobal('navigator', { language: 'en-US' })
    vi.stubGlobal('electronAPI', { systemLanguage: 'zh-Hans-CN' })
    const first = await restart()
    expect(first.language).toBe('zh')
    first.setTheme('dark')
    vi.stubGlobal('electronAPI', { systemLanguage: 'en-GB' })
    const next = await restart()
    expect(next.language).toBe('en')
    expect(next.languagePreference).toBe('system')
    expect(next.theme).toBe('dark')
  })

  it.each([['zh-TW', 'zh'], ['zh_HK', 'zh'], ['en-US', 'en'], ['ja-JP', 'en']])(
    'uses browser language %s without a desktop bridge', async (language, expected) => {
      vi.stubGlobal('navigator', { language })
      expect((await restart()).language).toBe(expected)
    },
  )

  it('preserves existing language settings and lets users opt back into system defaults', async () => {
    vi.stubGlobal('electronAPI', { systemLanguage: 'zh-CN' })
    localStorage.setItem('mira-ui-settings', JSON.stringify({ language: 'en' }))
    const legacy = await restart()
    expect(legacy.language).toBe('en')
    legacy.setLanguage('system')
    const automatic = await restart()
    expect(automatic.language).toBe('zh')
    automatic.setLanguage('zh')
    vi.stubGlobal('electronAPI', { systemLanguage: 'en-US' })
    expect((await restart()).language).toBe('zh')
  })

  it('restores the global Auto Profile preference after restart', async () => {
    expect(useSettingsStore.getState().autoProfileEnabled).toBe(true)
    useSettingsStore.getState().setAutoProfileEnabled(false)
    vi.resetModules()
    const { useSettingsStore: restored } = await import('./settingsStore')
    expect(restored.getState().autoProfileEnabled).toBe(false)
  })

  it('defaults to light theme with quiet optional history and prerelease updates off', () => {
    const state = useSettingsStore.getState()

    expect(state.theme).toBe('light')
    expect(state.showToolCallHistory).toBe(false)
    expect(state.receivePrereleases).toBe(false)
    expect(state.sendShortcut).toBe('enter')
    expect(state.voiceMode).toBe('toggle')
    expect(state.voiceShortcut).toEqual({ kind: 'right_option' })
    expect(state.globalVoiceEnabled).toBe(false)
    expect(state.globalVoiceShortcut).toBe('CommandOrControl+Shift+Space')
  })

  it('persists user setting changes to local storage', () => {
    const store = useSettingsStore.getState()

    store.setTheme('dark')
    store.setShowToolCallHistory(true)
    store.setReceivePrereleases(true)
    store.setSendShortcut('shift_enter')
    store.setVoiceMode('hold')
    store.setVoiceShortcut({ kind: 'custom', codes: ['ControlRight', 'Space'] })
    store.setGlobalVoiceEnabled(true)
    store.setGlobalVoiceShortcut('Alt+Shift+Space')

    const persisted = JSON.parse(localStorage.getItem('mira-ui-settings') ?? '{}')
    expect(persisted.theme).toBe('dark')
    expect(persisted.showToolCallHistory).toBe(true)
    expect(persisted.receivePrereleases).toBe(true)
    expect(persisted.sendShortcut).toBe('shift_enter')
    expect(persisted.voiceMode).toBe('hold')
    expect(persisted.voiceShortcut).toEqual({ kind: 'custom', codes: ['ControlRight', 'Space'] })
    expect(persisted.globalVoiceEnabled).toBe(true)
    expect(persisted.globalVoiceShortcut).toBe('Alt+Shift+Space')
  })

  it('restores a custom global shortcut after restart without changing the foreground binding', async () => {
    useSettingsStore.getState().setGlobalVoiceEnabled(true)
    useSettingsStore.getState().setGlobalVoiceShortcut('Control+Shift+K')
    useSettingsStore.getState().setVoiceShortcut({ kind: 'f8' })
    const restored = await restart()
    expect(restored.globalVoiceEnabled).toBe(true)
    expect(restored.globalVoiceShortcut).toBe('Control+Shift+K')
    expect(restored.voiceShortcut).toEqual({ kind: 'f8' })
  })

  it('recovers malformed stored global shortcuts while retaining old preset preferences', async () => {
    localStorage.setItem('mira-ui-settings', JSON.stringify({ globalVoiceShortcut: ['Control', 'K'] }))
    expect((await restart()).globalVoiceShortcut).toBe('CommandOrControl+Shift+Space')
    localStorage.setItem('mira-ui-settings', JSON.stringify({ globalVoiceShortcut: 'Alt+Shift+Space' }))
    expect((await restart()).globalVoiceShortcut).toBe('Alt+Shift+Space')
  })

  it('switches to local bundle mode with fixed localhost endpoints', () => {
    useSettingsStore.getState().setDeploymentMode('localBundle')

    const state = useSettingsStore.getState()
    expect(state.deploymentMode).toBe('localBundle')
    expect(state.apiUrl).toBe('http://127.0.0.1:18790/api')
    expect(state.wsUrl).toBe('ws://127.0.0.1:18790/ws')
  })

  it('does not reset custom remote endpoints when remote mode is reapplied', () => {
    useSettingsStore.getState().setConnectionEndpoints('https://gateway.example/api', 'wss://gateway.example/ws')
    useSettingsStore.getState().setDeploymentMode('remoteManual')

    const state = useSettingsStore.getState()
    expect(state.deploymentMode).toBe('remoteManual')
    expect(state.apiUrl).toBe('https://gateway.example/api')
    expect(state.wsUrl).toBe('wss://gateway.example/ws')
  })

  it('stores local engine bootstrap metadata', () => {
    useSettingsStore.getState().setLocalEngineBootstrap({
      phase: 'ready',
      message: 'Local engine is ready.',
      executablePath: '/tmp/mira-engine',
      version: '0.2.0',
      operation: null,
    })

    const state = useSettingsStore.getState()
    expect(state.localEnginePhase).toBe('ready')
    expect(state.localEngineOperation).toBeNull()
    expect(state.localEngineExecutablePath).toBe('/tmp/mira-engine')
    expect(state.engineVersion).toBe('0.2.0')
    expect(state.engineMessage).toBe('Local engine is ready.')
  })

  it('anchors engine start time from the reported uptime and keeps it stable across probes', () => {
    const before = Date.now()
    useSettingsStore.getState().setEngineBootstrap({
      status: 'compatible',
      message: null,
      version: '0.3.0',
      uptimeSeconds: 120,
    })

    const anchored = useSettingsStore.getState().engineStartedAt
    expect(anchored).not.toBeNull()
    // ~120s ago, allowing for execution time.
    expect(anchored!).toBeLessThanOrEqual(before - 120_000 + 1000)
    expect(anchored!).toBeGreaterThanOrEqual(before - 120_000 - 1000)

    // A subsequent probe with a consistent (slightly later) uptime must not
    // re-anchor, so the top-bar timer stays stable.
    useSettingsStore.getState().setEngineBootstrap({
      status: 'compatible',
      message: null,
      version: '0.3.0',
      uptimeSeconds: 121,
    })
    expect(useSettingsStore.getState().engineStartedAt).toBe(anchored)
  })

  it('clears engine start time when the engine becomes unreachable', () => {
    useSettingsStore.getState().setEngineBootstrap({
      status: 'compatible',
      message: null,
      version: '0.3.0',
      uptimeSeconds: 30,
    })
    expect(useSettingsStore.getState().engineStartedAt).not.toBeNull()

    useSettingsStore.getState().setEngineBootstrap({
      status: 'unreachable',
      message: 'gone',
      version: null,
    })
    expect(useSettingsStore.getState().engineStartedAt).toBeNull()
  })

  it('re-anchors engine start time after a restart resets uptime', () => {
    useSettingsStore.getState().setEngineBootstrap({
      status: 'compatible',
      message: null,
      version: '0.3.0',
      uptimeSeconds: 3600,
    })
    const firstAnchor = useSettingsStore.getState().engineStartedAt

    useSettingsStore.getState().setEngineBootstrap({
      status: 'compatible',
      message: null,
      version: '0.3.0',
      uptimeSeconds: 2,
    })
    const secondAnchor = useSettingsStore.getState().engineStartedAt

    expect(secondAnchor).not.toBe(firstAnchor)
    expect(secondAnchor!).toBeGreaterThan(firstAnchor!)
  })

  it('keeps workspace paths scoped to each engine profile', () => {
    useSettingsStore.getState().setDeploymentMode('localBundle')
    useSettingsStore.getState().setRuntimeConfig(runtimePayload('/local/workspace', '/local/config.json'))

    useSettingsStore.getState().setDeploymentMode('remoteManual')
    useSettingsStore.getState().setConnectionEndpoints('https://remote.example/api', 'wss://remote.example/ws')
    useSettingsStore.getState().setRuntimeConfig(runtimePayload('/remote/workspace', '/remote/config.json'))

    expect(useSettingsStore.getState().workspacePath).toBe('/remote/workspace')

    useSettingsStore.getState().setDeploymentMode('localBundle')
    expect(useSettingsStore.getState().workspacePath).toBe('/local/workspace')

    useSettingsStore.getState().setDeploymentMode('remoteManual')
    const state = useSettingsStore.getState()
    expect(state.apiUrl).toBe('https://remote.example/api')
    expect(state.workspacePath).toBe('/remote/workspace')
  })

  it('updates wsUrl on an existing remoteManual profile when apiUrl is unchanged', () => {
    const store = useSettingsStore.getState()
    store.setDeploymentMode('remoteManual')
    store.setConnectionEndpoints('http://127.0.0.1:18890/api', 'ws://127.0.0.1: 18890/ws')
    store.setRuntimeConfig(runtimePayload('/demo/workspace', '/demo/config.json'))

    store.setConnectionEndpoints('http://127.0.0.1:18890/api', 'ws://127.0.0.1:18890/ws')
    const state = useSettingsStore.getState()
    expect(state.wsUrl).toBe('ws://127.0.0.1:18890/ws')
    expect(state.engineProfiles[state.activeEngineKey]?.wsUrl).toBe('ws://127.0.0.1:18890/ws')
    expect(state.workspacePath).toBe('/demo/workspace')
  })

  it('stores remote engine tokens per origin and clears an auth rejection', () => {
    const store = useSettingsStore.getState()
    store.setEngineAuthRejected(true)
    store.setEngineToken('https://mira.lab.example:18790/api', '  secret-token-0123456789  ')

    const state = useSettingsStore.getState()
    expect(state.engineTokens).toEqual({ 'https://mira.lab.example:18790': 'secret-token-0123456789' })
    expect(state.engineAuthRejected).toBe(false)
    const persisted = JSON.parse(localStorage.getItem('mira-ui-settings') ?? '{}')
    expect(persisted.engineTokens).toEqual({ 'https://mira.lab.example:18790': 'secret-token-0123456789' })

    store.setEngineToken('wss://mira.lab.example:18790/ws', '')
    expect(useSettingsStore.getState().engineTokens).toEqual({})
  })

  it('clears an auth rejection once the engine probes as compatible again', () => {
    useSettingsStore.setState({ engineStatus: 'compatible', engineMessage: null, engineVersion: '1.0.0', engineAuthRejected: true })
    useSettingsStore.getState().setEngineBootstrap({ status: 'compatible', message: null, version: '1.0.0' })
    expect(useSettingsStore.getState().engineAuthRejected).toBe(false)
  })

  it('keys Remote-SSH profiles by host and follows the tunnel endpoint', () => {
    const store = useSettingsStore.getState()
    store.setDeploymentMode('remoteSsh')
    store.setSshHost('lab')
    store.setConnectionEndpoints('http://127.0.0.1:51000/api', 'ws://127.0.0.1:51000/ws')
    store.setRuntimeConfig(runtimePayload('/home/ana/mira', '/home/ana/.mira/config.json'))

    let state = useSettingsStore.getState()
    expect(state.activeEngineKey).toBe('ssh:lab')
    expect(state.engineProfiles['ssh:lab']).toMatchObject({ sshHost: 'lab', apiUrl: 'http://127.0.0.1:51000/api' })

    // A later connection may get another local port; the profile stays the same.
    state.setConnectionEndpoints('http://127.0.0.1:52000/api', 'ws://127.0.0.1:52000/ws')
    state = useSettingsStore.getState()
    expect(state.activeEngineKey).toBe('ssh:lab')
    expect(state.apiUrl).toBe('http://127.0.0.1:52000/api')
    expect(state.workspacePath).toBe('/home/ana/mira')

    // Another host is a separate engine with its own workspace.
    state.setSshHost('ana@gpu02')
    state = useSettingsStore.getState()
    expect(state.activeEngineKey).toBe('ssh:ana@gpu02')
    expect(state.workspacePath).not.toBe('/home/ana/mira')

    state.setSshHost('lab')
    expect(useSettingsStore.getState().workspacePath).toBe('/home/ana/mira')

    // The remote mira command is remembered per host.
    useSettingsStore.getState().setSshMiraCommand(' /opt/mira/bin/mira ')
    useSettingsStore.getState().setSshHost('ana@gpu02')
    expect(useSettingsStore.getState().sshMiraCommand).toBe('')
    useSettingsStore.getState().setSshHost('lab')
    expect(useSettingsStore.getState().sshMiraCommand).toBe('/opt/mira/bin/mira')

    const persisted = JSON.parse(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1])
    expect(persisted.deploymentMode).toBe('remoteSsh')
    expect(persisted.sshHost).toBe('lab')
    expect(persisted.engineProfiles['ssh:lab'].sshHost).toBe('lab')
  })

  it('returns to the last Remote-SSH host when the mode is reselected', () => {
    const store = useSettingsStore.getState()
    store.setDeploymentMode('remoteSsh')
    store.setSshHost('lab')
    store.setDeploymentMode('localBundle')
    useSettingsStore.getState().setDeploymentMode('remoteSsh')
    const state = useSettingsStore.getState()
    expect(state.sshHost).toBe('lab')
    expect(state.activeEngineKey).toBe('ssh:lab')
  })

  it('remembers a manual Remote-SSH disconnect across launches', async () => {
    useSettingsStore.getState().setDeploymentMode('remoteSsh')
    useSettingsStore.getState().setSshHost('lab')
    expect(useSettingsStore.getState().sshManuallyDisconnected).toBe(false)
    useSettingsStore.getState().setSshManuallyDisconnected(true)

    const persisted = JSON.parse(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1])
    expect(persisted.sshManuallyDisconnected).toBe(true)

    vi.resetModules()
    const reloaded = (await import('./settingsStore')).useSettingsStore.getState()
    expect(reloaded).toMatchObject({ deploymentMode: 'remoteSsh', sshHost: 'lab', sshManuallyDisconnected: true })
  })

  describe('Team server mode', () => {
    it('switches to a Mira Server with one profile per origin', () => {
      const store = useSettingsStore.getState()
      store.setTeamServer('https://mira.example.com/')
      const state = useSettingsStore.getState()
      expect(state).toMatchObject({
        deploymentMode: 'teamServer',
        serverUrl: 'https://mira.example.com',
        apiUrl: 'https://mira.example.com/api',
        wsUrl: 'wss://mira.example.com/ws',
        activeEngineKey: 'server:https://mira.example.com',
      })
      expect(state.engineProfiles['server:https://mira.example.com']).toMatchObject({ deploymentMode: 'teamServer', serverUrl: 'https://mira.example.com' })
    })

    it('ignores an invalid or insecure server URL', () => {
      useSettingsStore.getState().setTeamServer('http://mira.example.com')
      expect(useSettingsStore.getState().deploymentMode).not.toBe('teamServer')
    })

    it('keeps each server and the other modes apart when switching', () => {
      const store = useSettingsStore.getState()
      store.setTeamServer('https://a.example.com')
      store.setRuntimeConfig(runtimePayload('/srv/a', '/srv/a/config.json'))
      useSettingsStore.getState().setTeamServer('https://b.example.com')
      expect(useSettingsStore.getState().workspacePath).not.toBe('/srv/a')
      useSettingsStore.getState().setDeploymentMode('localBundle')
      expect(useSettingsStore.getState().apiUrl).toBe('http://127.0.0.1:18790/api')
      useSettingsStore.getState().setDeploymentMode('teamServer')
      expect(useSettingsStore.getState()).toMatchObject({ serverUrl: 'https://b.example.com', apiUrl: 'https://b.example.com/api' })
      useSettingsStore.getState().setTeamServer('https://a.example.com')
      expect(useSettingsStore.getState().workspacePath).toBe('/srv/a')
      // Leaving for a direct URL does not reuse the Mira Server URL as an engine URL.
      useSettingsStore.getState().setDeploymentMode('remoteManual')
      expect(useSettingsStore.getState().apiUrl).not.toContain('a.example.com')
    })

    it('persists the server and user name but no tokens, and restores them at launch', async () => {
      useSettingsStore.getState().setTeamServer('http://127.0.0.1:8080')
      useSettingsStore.getState().setServerUsername(' alice ')
      const raw = vi.mocked(localStorage.setItem).mock.calls.at(-1)![1]
      const persisted = JSON.parse(raw)
      expect(persisted).toMatchObject({ deploymentMode: 'teamServer', serverUrl: 'http://127.0.0.1:8080', serverUsername: 'alice' })
      expect(raw).not.toMatch(/access_token|refresh_token|accessToken|refreshToken|password/i)

      vi.resetModules()
      const reloaded = (await import('./settingsStore')).useSettingsStore.getState()
      // A loopback dev server survives the stale-localhost cleanup.
      expect(reloaded).toMatchObject({
        deploymentMode: 'teamServer',
        serverUrl: 'http://127.0.0.1:8080',
        apiUrl: 'http://127.0.0.1:8080/api',
        wsUrl: 'ws://127.0.0.1:8080/ws',
        activeEngineKey: 'server:http://127.0.0.1:8080',
        serverUsername: 'alice',
      })
    })
  })
})
