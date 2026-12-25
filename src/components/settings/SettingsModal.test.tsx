import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/desktop', () => ({
  bootstrapLocalEngine: vi.fn(),
  hasDesktopEngineManager: vi.fn().mockReturnValue(false),
  getLocalEngineStatus: vi.fn().mockResolvedValue(null),
  restartLocalEngine: vi.fn(),
  doctorLocalEngine: vi.fn(),
  repairLocalEngineService: vi.fn(),
  startLocalEngine: vi.fn(),
  stopLocalEngine: vi.fn(),
  upgradeLocalEngine: vi.fn(),
}))

vi.mock('@/services/engine', () => ({
  probeEngineCompatibility: vi.fn(),
}))

vi.mock('@/services/runtimeConfig', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/runtimeConfig')>()
  return {
    ...actual,
    fetchRuntimeConfig: vi.fn(),
    saveRuntimeConfig: vi.fn(),
    updateProjectsRoot: vi.fn(),
  }
})

import { SettingsModal } from './SettingsModal'
import { installLocalStorage } from '@/test/localStorage'
import { bootstrapLocalEngine, hasDesktopEngineManager } from '@/services/desktop'
import { probeEngineCompatibility } from '@/services/engine'
import {
  fetchRuntimeConfig,
  updateProjectsRoot,
  type RuntimeConfigPayload,
} from '@/services/runtimeConfig'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useRemoteSshStore } from '@/stores/remoteSshStore'
import { IDLE_REMOTE_SSH_STATUS } from '@/services/remoteSsh'
import { useAccountStore } from '@/stores/accountStore'
import { useGlobalVoiceStore } from '@/stores/globalVoiceStore'

const initialSettingsState = useSettingsStore.getState()
const initialProjectState = useProjectStore.getState()
const initialAgentState = useAgentStore.getState()

function runtimePayload(workspace: string, configPath = `${workspace}/config.json`): RuntimeConfigPayload {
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

function openRemoteSettings(apiUrl: string, wsUrl: string, workspace: string) {
  const store = useSettingsStore.getState()
  store.setDeploymentMode('remoteManual')
  store.setConnectionEndpoints(apiUrl, wsUrl)
  store.setRuntimeConfig(runtimePayload(workspace))
  store.openSettings()
}

describe('SettingsModal remote runtime config', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasDesktopEngineManager).mockReturnValue(false)
    localStorage.removeItem?.('mira-ui-settings')
    localStorage.removeItem?.('medpilot-ui-settings')
    useSettingsStore.setState(initialSettingsState, true)
    useProjectStore.setState(initialProjectState, true)
    useAgentStore.setState(initialAgentState, true)
    useGlobalVoiceStore.setState({ registration: { enabled: false }, shortcutRecording: false, paused: false })
    useProjectStore.setState({
      loadProjects: vi.fn().mockResolvedValue(undefined),
      resetWorkspaceState: vi.fn(),
    })
    useAgentStore.setState({
      resetWorkspaceState: vi.fn(),
    })
    vi.mocked(probeEngineCompatibility).mockResolvedValue({
      status: 'compatible',
      message: 'Engine is compatible.',
      version: '0.3.0',
      uptimeSeconds: null,
    })
  })

  it('previews a manual language and can save Follow system again', () => {
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    const general = () => fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    general()
    expect(screen.getByRole('button', { name: 'Follow system' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: '中文' }))
    expect(useSettingsStore.getState().languagePreference).toBe('system')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(useSettingsStore.getState().language).toBe('zh')
    act(() => useSettingsStore.getState().openSettings())
    fireEvent.click(screen.getByRole('tab', { name: '通用' }))
    fireEvent.click(screen.getByRole('button', { name: '跟随系统' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(useSettingsStore.getState().languagePreference).toBe('system')
    expect(useSettingsStore.getState().language).toBe('en')
  })

  it('saves Auto Profile only on Save and keeps it enabled by default', () => {
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    const general = () => fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    const toggle = () => screen.getByRole('switch', { name: 'Auto Profile' })
    general()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(toggle())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useSettingsStore.getState().autoProfileEnabled).toBe(true)
    act(() => useSettingsStore.getState().openSettings())
    general()
    fireEvent.click(toggle())
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(useSettingsStore.getState().autoProfileEnabled).toBe(false)
    expect(probeEngineCompatibility).not.toHaveBeenCalled()
  })

  it('replays a previously seen Welcome video from Support without account setup', () => {
    const storage = installLocalStorage()
    const history = '{"v0.6.0":true,"v0.7.0":true}'
    storage.set('mira.welcomeVideoSeen', history)
    vi.stubGlobal('electronAPI', { platform: 'darwin' })
    try {
      vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
      openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
      render(<SettingsModal />)
      fireEvent.click(screen.getByRole('tab', { name: 'Support' }))
      const toggle = screen.getByRole('button', { name: 'Meet Mira in 24 seconds' })
      fireEvent.click(toggle)
      fireEvent.ended(screen.getByLabelText('Meet Mira in 24 seconds'))
      expect(screen.getByRole('button', { name: 'Replay' })).toBeEnabled()
      expect(storage.get('mira.welcomeVideoSeen')).toBe(history)
      fireEvent.click(toggle)
      expect(screen.queryByLabelText('Meet Mira in 24 seconds')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps edits while navigating and applies Save or Cancel across tabs', async () => {
    useSettingsStore.setState({ sendShortcut: 'enter' })
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    const tab = (name: string) => screen.getByRole('tab', { name })
    fireEvent.keyDown(tab('Connection'), { key: 'ArrowRight' })
    expect(tab('General')).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Shift+Enter to send' }))
    fireEvent.click(tab('Support'))
    expect(screen.getByRole('button', { name: 'Open feedback form' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Shift+Enter to send' })).toBeNull()
    expect(useSettingsStore.getState().sendShortcut).toBe('enter')
    fireEvent.click(tab('General'))
    expect(screen.getByRole('button', { name: 'Shift+Enter to send' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    act(() => useSettingsStore.getState().openSettings())
    expect(tab('Connection')).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(tab('General'))
    expect(screen.getByRole('button', { name: 'Enter to send' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Shift+Enter to send' }))
    fireEvent.click(tab('Support'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(useSettingsStore.getState().sendShortcut).toBe('shift_enter')
    expect(useSettingsStore.getState().settingsOpen).toBe(false)
    expect(probeEngineCompatibility).not.toHaveBeenCalled()
  })

  it('saves voice mode and shortcut together, and cancels unsaved voice changes', async () => {
    useSettingsStore.setState({ voiceMode: 'toggle', voiceShortcut: { kind: 'right_option' } })
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(screen.getByRole('radio', { name: /Hold to talk/ }))
    fireEvent.change(screen.getByLabelText('Hold-to-talk shortcut'), { target: { value: 'disabled' } })
    expect(useSettingsStore.getState().voiceMode).toBe('toggle')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useSettingsStore.getState().voiceShortcut).toEqual({ kind: 'right_option' })
    act(() => useSettingsStore.getState().openSettings())
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(screen.getByRole('radio', { name: /Hold to talk/ }))
    fireEvent.change(screen.getByLabelText('Hold-to-talk shortcut'), { target: { value: 'disabled' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(useSettingsStore.getState().voiceMode).toBe('hold')
    expect(useSettingsStore.getState().voiceShortcut).toEqual({ kind: 'disabled' })
  })

  it('offers F8 on Windows while explaining why an existing right Alt binding may not work', () => {
    window.electronAPI = { platform: 'win32' } as never
    useSettingsStore.setState({ voiceMode: 'hold', voiceShortcut: { kind: 'right_option' } })
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    expect(screen.getByText(/Some Windows layouts use right Alt as AltGr/)).toBeVisible()
    expect(screen.getByRole('option', { name: 'F8 (recommended)' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Hold-to-talk shortcut'), { target: { value: 'f8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(useSettingsStore.getState().voiceShortcut).toEqual({ kind: 'f8' })
  })

  it('saves tray preferences independently and preserves a simultaneous quiet-mode change', () => {
    const configure = vi.fn()
    window.electronAPI = { platform: 'win32', updateTray: vi.fn(), configureGlobalVoice: configure } as never
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Keep running after closing the main window' }))
    expect(useSettingsStore.getState().tray.background).toBe(false)
    act(() => useSettingsStore.getState().setTray({ quiet: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(useSettingsStore.getState().tray).toMatchObject({ background: true, quiet: true, visible: true })
    expect(configure).not.toHaveBeenCalled()
    delete window.electronAPI
  })

  it('keeps global voice off until Save and registers the selected hold shortcut', async () => {
    const configure = vi.fn().mockResolvedValue({ enabled: true })
    window.electronAPI = { platform: 'win32', configureGlobalVoice: configure } as never
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    const toggle = () => screen.getByRole('switch', { name: 'Global voice shortcut' })
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(toggle())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(configure).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().globalVoiceEnabled).toBe(false)
    act(() => useSettingsStore.getState().openSettings())
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(toggle())
    fireEvent.change(screen.getByLabelText('Global shortcut'), { target: { value: 'Alt+Shift+Space' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(useSettingsStore.getState().settingsOpen).toBe(false))
    expect(configure).toHaveBeenCalledWith({ enabled: true, shortcut: 'Alt+Shift+Space' })
    expect(useSettingsStore.getState().globalVoiceEnabled).toBe(true)
    expect(useSettingsStore.getState().globalVoiceShortcut).toBe('Alt+Shift+Space')
    delete window.electronAPI
  })

  it('leaves settings open and the preference off when registration requires permission', async () => {
    const permission = vi.fn().mockResolvedValue('required')
    window.electronAPI = { platform: 'darwin', globalVoicePermission: permission,
      configureGlobalVoice: vi.fn().mockResolvedValue({ enabled: false, error: 'permission_required' }) } as never
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Global voice shortcut' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByText('Allow MIRA Input Monitoring permission before saving.')).toBeInTheDocument())
    expect(useSettingsStore.getState().globalVoiceEnabled).toBe(false)
    expect(useSettingsStore.getState().settingsOpen).toBe(true)
    expect(permission).not.toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: 'Grant permission' }))
    expect(permission).toHaveBeenCalledWith(true)
    delete window.electronAPI
  })

  it('saves a custom global binding only after successful registration and keeps the old preference on conflict', async () => {
    const configure = vi.fn().mockResolvedValue({ enabled: true, error: 'shortcut_in_use' })
    const edit = vi.fn().mockResolvedValue({ enabled: true })
    window.electronAPI = { platform: 'win32', configureGlobalVoice: configure, setGlobalVoiceShortcutEditing: edit } as never
    useSettingsStore.setState({ globalVoiceEnabled: true })
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.change(screen.getByLabelText('Global shortcut'), { target: { value: 'custom' } })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await screen.findByText('Press keys… Esc cancels')
    fireEvent.keyDown(window, { key: 'F10', code: 'F10' })
    fireEvent.keyUp(window, { key: 'F10', code: 'F10' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
    expect(configure).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(configure).toHaveBeenCalledWith({ enabled: true, shortcut: 'F10' }))
    expect(useSettingsStore.getState().settingsOpen).toBe(true)
    expect(useSettingsStore.getState().globalVoiceShortcut).toBe('CommandOrControl+Shift+Space')
    configure.mockResolvedValue({ enabled: true })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(useSettingsStore.getState().settingsOpen).toBe(false))
    expect(useSettingsStore.getState().globalVoiceShortcut).toBe('F10')
    delete window.electronAPI
  })

  it('blocks saving a foreground/global collision introduced by changing the foreground preset', async () => {
    const configure = vi.fn()
    window.electronAPI = { platform: 'win32', configureGlobalVoice: configure } as never
    useSettingsStore.setState({ globalVoiceEnabled: true, globalVoiceShortcut: 'F8', voiceMode: 'toggle' })
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(screen.getByRole('radio', { name: /Hold to talk/ }))
    fireEvent.change(screen.getByLabelText('Hold-to-talk shortcut'), { target: { value: 'f8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('This matches the foreground voice shortcut. Change one of the two.')
    expect(configure).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().voiceMode).toBe('toggle')
    expect(useSettingsStore.getState().settingsOpen).toBe(true)
    delete window.electronAPI
  })

  it('preserves Vault input and an in-flight write while other tabs are open', async () => {
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/old/workspace'))
    const vault = { paths: [], roots: [], allowed_roots: [], platform: 'linux' }
    let completeWrite!: (response: Response) => void
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).endsWith('/vault')) {
        if (init?.method === 'PUT') return new Promise<Response>((resolve) => { completeWrite = resolve })
        return Response.json(vault)
      }
      return Response.json({})
    })
    try {
      openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
      render(<SettingsModal />)
      const go = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
      expect(fetchMock).not.toHaveBeenCalled()
      go('Vault')
      const path = await screen.findByRole('textbox', { name: /Absolute folder path/ })
      fireEvent.change(path, { target: { value: '/example/notes' } })
      go('Support')
      go('Vault')
      expect(path).toHaveValue('/example/notes')
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
      go('General')
      await act(async () => completeWrite(Response.json({
        ...vault, paths: ['/example/notes'],
        roots: [{ path: '/example/notes', source: '/example/notes', warnings: [] }],
      })))
      go('Vault')
      expect(screen.getByText('/example/notes')).toBeVisible()
      expect(path).toHaveValue('')
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1)
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('loads App Updates once when its desktop tab is first visited', async () => {
    const before = window.electronAPI
    const getAppVersion = vi.fn().mockResolvedValue('1.2.3')
    vi.stubGlobal('electronAPI', { getAppVersion })
    try {
      vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/old/workspace'))
      openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
      render(<SettingsModal />)
      expect(getAppVersion).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('tab', { name: 'App Updates' }))
      expect(await screen.findByText('1.2.3')).toBeVisible()
      fireEvent.click(screen.getByRole('tab', { name: 'Support' }))
      expect(screen.getByText('1.2.3')).not.toBeVisible()
      fireEvent.click(screen.getByRole('tab', { name: 'App Updates' }))
      expect(getAppVersion).toHaveBeenCalledTimes(1)
    } finally {
      vi.stubGlobal('electronAPI', before)
    }
  })

  it('returns to Connection for invalid drafts saved from another tab', async () => {
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/old/workspace'))
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
    fireEvent.change(screen.getByDisplayValue('https://old.example/api'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(screen.getByRole('button', { name: '中文' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: '连接' })).toHaveAttribute('aria-selected', 'true'))
    expect(useSettingsStore.getState().language).toBe('en')
    expect(useSettingsStore.getState().settingsOpen).toBe(true)
  })

  it('does not restart a stopped local engine when opening or saving settings', async () => {
    vi.mocked(fetchRuntimeConfig).mockRejectedValue(new Error('engine offline'))
    useSettingsStore.setState({ deploymentMode: 'localBundle', localEnginePhase: 'idle', settingsOpen: true })
    render(<SettingsModal />)
    await screen.findByText('engine offline')
    expect(bootstrapLocalEngine).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(fetchRuntimeConfig).toHaveBeenCalledTimes(2))
    expect(bootstrapLocalEngine).not.toHaveBeenCalled()
  })

  it('reads workspace from a changed remote endpoint without posting the old workspace', async () => {
    vi.mocked(fetchRuntimeConfig).mockImplementation(async (apiUrl) => {
      if (apiUrl === 'https://new.example/api') {
        return runtimePayload('/new/workspace', '/new/config.json')
      }
      return runtimePayload('/old/workspace', '/old/config.json')
    })
    vi.mocked(updateProjectsRoot).mockResolvedValue(runtimePayload('/should/not/write'))

    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
    })

    fireEvent.change(screen.getByDisplayValue('https://old.example/api'), {
      target: { value: 'https://new.example/api' },
    })
    fireEvent.change(screen.getByDisplayValue('wss://old.example/ws'), {
      target: { value: 'wss://new.example/ws' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(fetchRuntimeConfig).toHaveBeenCalledWith('https://new.example/api')
    })

    expect(updateProjectsRoot).not.toHaveBeenCalled()
    await waitFor(() => {
      const state = useSettingsStore.getState()
      expect(state.apiUrl).toBe('https://new.example/api')
      expect(state.wsUrl).toBe('wss://new.example/ws')
      expect(state.workspacePath).toBe('/new/workspace')
    })
  })

  it('shows only the local response while previewing Local from a saved Team connection', async () => {
    const team = runtimePayload('/srv/team', '/var/lib/mira-server/team-config.json')
    useSettingsStore.setState({
      deploymentMode: 'teamServer', settingsOpen: true, runtimeConfig: team,
      workspacePath: '/srv/team', engineVersion: 'remote-version', serverUrl: 'https://team.example',
    })
    let finish!: (value: RuntimeConfigPayload) => void
    vi.mocked(fetchRuntimeConfig).mockImplementation(async (url) => {
      if (url !== 'http://127.0.0.1:18790/api') return team
      return new Promise((resolve) => { finish = resolve })
    })
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'Local' }))
    expect(screen.queryByText(/team-config.json|remote-version/)).toBeNull()
    expect(screen.queryByDisplayValue('/srv/team')).toBeNull()
    await act(async () => finish(runtimePayload('/local/workspace', '/local/config.json')))
    expect(screen.getByText('Runtime config path: /local/config.json')).toBeVisible()
    expect(useSettingsStore.getState().runtimeConfig).toEqual(team)
    expect(bootstrapLocalEngine).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useSettingsStore.getState().deploymentMode).toBe('teamServer')
  })

  it('ignores a late local response after returning to Team', async ({ onTestFinished }) => {
    vi.stubGlobal('electronAPI', { teamServerSession: vi.fn() })
    onTestFinished(() => { vi.unstubAllGlobals() })
    useSettingsStore.setState({ deploymentMode: 'teamServer', settingsOpen: true, workspacePath: '/team' })
    let finish!: (value: RuntimeConfigPayload) => void
    vi.mocked(fetchRuntimeConfig).mockImplementation(async () => new Promise((resolve) => { finish = resolve }))
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'Local' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Team server' }))
    await act(async () => finish(runtimePayload('/local')))
    expect(screen.getByRole('tab', { name: 'Team server' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByDisplayValue('/local')).toBeNull()
  })

  it.each(['ready', 'error'] as const)('checks the bundle before saving a remote-to-local switch (%s)', async (phase) => {
    const local = 'http://127.0.0.1:18790/api'
    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old')
    vi.mocked(hasDesktopEngineManager).mockReturnValue(true)
    vi.mocked(bootstrapLocalEngine).mockResolvedValue({
      phase, message: 'Bundle check failed', executablePath: null, healthUrl: '', version: null,
      operation: null, serviceInstalled: true, serviceRunning: phase === 'ready', lastCommand: null, error: null,
    })
    vi.mocked(fetchRuntimeConfig).mockImplementation(async (url) => {
      if (url !== local) return runtimePayload('/old')
      if (!vi.mocked(bootstrapLocalEngine).mock.calls.length) throw new Error('Local engine offline')
      return runtimePayload('/local')
    })
    render(<SettingsModal />)
    fireEvent.click(screen.getByRole('tab', { name: 'Local' }))
    await screen.findByText('Local engine offline')
    expect(bootstrapLocalEngine).not.toHaveBeenCalled()
    expect(screen.queryByText(/Runtime config path:/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    if (phase === 'ready') {
      await waitFor(() => expect(useSettingsStore.getState().deploymentMode).toBe('localBundle'))
      expect(useSettingsStore.getState().runtimeConfig?.config_path).toBe('/local/config.json')
    } else {
      await screen.findByText('Bundle check failed')
      expect(useSettingsStore.getState().deploymentMode).toBe('remoteManual')
      expect(useSettingsStore.getState().runtimeConfig?.config_path).toBe('/old/config.json')
    }
    expect(bootstrapLocalEngine).toHaveBeenCalledTimes(1)
    expect(updateProjectsRoot).not.toHaveBeenCalled()
  })

  it('shows one tab per deployment mode and exposes a Manage providers entry', async () => {
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/old/workspace', '/old/config.json'))

    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
    })

    // Deployment modes are tabs; the active one is the saved mode and only its
    // parameters are shown.
    expect(screen.getByRole('tab', { name: /Direct URL/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Local' })).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByRole('tabpanel', { name: /Direct URL/ })).toHaveTextContent('API URL')
    expect(screen.queryByText('Repair service')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Local' }))
    expect(screen.getByRole('tab', { name: 'Local' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Local' })).toHaveTextContent('Phase:')
    expect(screen.getByRole('tabpanel', { name: 'Local' })).not.toHaveTextContent('API URL')
    // Without the desktop bridges (browser build) only Local and Direct URL are
    // offered; the legacy engine maintenance buttons are gone.
    expect(within(screen.getByRole('tablist', { name: 'Deployment mode' })).getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Local', 'Direct URL(deprecated)',
    ])
    for (const legacy of ['Repair service', 'Run doctor', 'Upgrade local engine', 'Refresh config']) {
      expect(screen.queryByRole('button', { name: legacy })).toBeNull()
    }
    // Provider/runtime config is reachable via the Providers page entry point.
    expect(screen.getAllByText('Manage providers').length).toBeGreaterThan(0)
  })

  it('updates the engine workspace only when the workspace field was edited', async () => {
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/old/workspace', '/old/config.json'))
    vi.mocked(updateProjectsRoot).mockImplementation(async (workspace) => (
      runtimePayload(workspace, '/old/config.json')
    ))

    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
    })

    fireEvent.change(screen.getByDisplayValue('/old/workspace'), {
      target: { value: '/changed/workspace' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(updateProjectsRoot).toHaveBeenCalledWith('/changed/workspace', 'https://old.example/api')
    })
    await waitFor(() => {
      expect(useSettingsStore.getState().workspacePath).toBe('/changed/workspace')
    })
  })

  describe('switching workspaces on the connected local engine', () => {
    const originalChats = useChatStore.getState()
    const oldPath = 'C:\\Old'
    const newPath = 'G:\\MIRA_data'

    afterEach(() => useChatStore.setState(originalChats, true))

    async function saveNewPath() {
      vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload(oldPath))
      useSettingsStore.getState().setDeploymentMode('localBundle')
      useSettingsStore.getState().setRuntimeConfig(runtimePayload(oldPath))
      useSettingsStore.setState({ engineStatus: 'compatible', settingsOpen: true })
      useChatStore.setState({ workspaceKey: oldPath, activeChatId: 'old-chat' })
      render(<SettingsModal />)
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
      fireEvent.change(screen.getByDisplayValue(oldPath), { target: { value: newPath } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    }

    it('pauses only for the write and leaves the project refresh to the reconnect', async () => {
      let finish!: (payload: RuntimeConfigPayload) => void
      vi.mocked(updateProjectsRoot).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      await saveNewPath()
      await waitFor(() => expect(useSettingsStore.getState().workspaceSwitching).toBe(true))
      expect(useChatStore.getState().activeChatId).toBe('old-chat')
      expect(useAgentStore.getState().resetWorkspaceState).not.toHaveBeenCalled()
      await act(async () => finish(runtimePayload(newPath)))
      expect(useSettingsStore.getState()).toMatchObject({
        workspacePath: newPath, workspaceSwitching: false, settingsOpen: false,
      })
      expect(useChatStore.getState()).toMatchObject({ workspaceKey: newPath, activeChatId: null })
      expect(useProjectStore.getState().loadProjects).not.toHaveBeenCalled()
      expect(probeEngineCompatibility).not.toHaveBeenCalled()
    })

    it.each([
      [new Error('access denied'), 'access denied'],
      // Electron's AbortSignal.timeout rejects with a TimeoutError in the renderer realm.
      [Object.assign(new Error('timeout'), { name: 'TimeoutError' }), /check the saved path/],
    ] as const)('resumes with the old selection after %s', async (error, message) => {
      vi.mocked(updateProjectsRoot).mockRejectedValueOnce(error)
      await saveNewPath()
      expect(await screen.findByText(message)).toBeInTheDocument()
      expect(useSettingsStore.getState()).toMatchObject({
        workspacePath: oldPath, workspaceSwitching: false, settingsOpen: true,
      })
      expect(useChatStore.getState().activeChatId).toBe('old-chat')
      expect(useAgentStore.getState().resetWorkspaceState).not.toHaveBeenCalled()
      expect(updateProjectsRoot).toHaveBeenCalledOnce()
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    })
  })

  it('warns when a remote engine is reached over plaintext http/ws', async () => {
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/old/workspace', '/old/config.json'))

    openRemoteSettings('http://10.0.0.5:18790/api', 'ws://10.0.0.5:18790/ws', '/old/workspace')
    render(<SettingsModal />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Unencrypted connection')
    expect(alert).toHaveTextContent('ssh -N -L 18791:127.0.0.1:18790 <user>@10.0.0.5')
    expect(alert).toHaveTextContent('http://127.0.0.1:18791/api')
  })

  it('does not warn for TLS endpoints or loopback tunnels', async () => {
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/old/workspace', '/old/config.json'))

    openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
    render(<SettingsModal />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled()
    })
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.change(screen.getByDisplayValue('https://old.example/api'), {
      target: { value: 'http://127.0.0.1:18791/api' },
    })
    fireEvent.change(screen.getByDisplayValue('wss://old.example/ws'), {
      target: { value: 'ws://127.0.0.1:18791/ws' },
    })
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.change(screen.getByDisplayValue('ws://127.0.0.1:18791/ws'), {
      target: { value: 'ws://server.lab.example:18790/ws' },
    })
    expect(screen.getByRole('alert')).toHaveTextContent('<user>@server.lab.example')
  })

  describe('Remote server (SSH)', () => {
    beforeEach(() => {
      useRemoteSshStore.setState({ status: IDLE_REMOTE_SSH_STATUS })
      window.electronAPI = {
        platform: 'darwin',
        remoteSshConnect: vi.fn(async (host: string) => ({ phase: 'connecting' as const, host, localPort: null, version: null, error: null, attempt: 0, miraPath: null })),
        remoteSshDisconnect: vi.fn(async () => IDLE_REMOTE_SSH_STATUS),
        listSshHosts: vi.fn(async () => ['lab', 'gpu02']),
      }
    })
    afterEach(() => { delete window.electronAPI })

    it('switches to an SSH host from ~/.ssh/config without asking for URLs or tokens', async () => {
      vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/old/workspace', '/old/config.json'))
      openRemoteSettings('https://old.example/api', 'wss://old.example/ws', '/old/workspace')
      const { container } = render(<SettingsModal />)
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled())

      fireEvent.click(screen.getByRole('tab', { name: 'Remote server (SSH)' }))
      expect(screen.queryByText('API URL')).toBeNull()
      expect(screen.queryByText('Engine token')).toBeNull()
      await waitFor(() => expect(container.querySelectorAll('#mira-ssh-hosts option')).toHaveLength(2))

      fireEvent.change(screen.getByPlaceholderText('Alias from ~/.ssh/config, or user@host[:port]'), { target: { value: 'lab' } })
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

      const state = useSettingsStore.getState()
      expect(state.deploymentMode).toBe('remoteSsh')
      expect(state.sshHost).toBe('lab')
      expect(state.activeEngineKey).toBe('ssh:lab')
    })

    it('shows connection status and errors for the active host', async () => {
      useSettingsStore.getState().setDeploymentMode('remoteSsh')
      useSettingsStore.getState().setSshHost('lab')
      useRemoteSshStore.setState({ status: {
        phase: 'error', host: 'lab', localPort: null, version: null, attempt: 0, miraPath: null,
        error: { code: 'not_installed', message: 'sh: 1: mira: not found' },
      } })
      useSettingsStore.getState().openSettings()
      render(<SettingsModal />)

      expect(await screen.findByRole('status')).toHaveTextContent('Mira was not found on lab')
      expect(fetchRuntimeConfig).not.toHaveBeenCalled()

      // Point the host at a mira outside the login-shell PATH and retry.
      fireEvent.change(screen.getByPlaceholderText('mira'), { target: { value: '/opt/mira/bin/mira' } })
      fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
      await waitFor(() => expect(window.electronAPI?.remoteSshConnect).toHaveBeenCalledWith('lab', '/opt/mira/bin/mira'))
      expect(useSettingsStore.getState().engineProfiles['ssh:lab'].sshMiraCommand).toBe('/opt/mira/bin/mira')
      expect(await screen.findByRole('status')).toHaveTextContent('Connecting to lab over SSH')

      fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
      expect(window.electronAPI?.remoteSshDisconnect).toHaveBeenCalled()
    })

    it('remembers a manual disconnect until the user connects again', async () => {
      vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/home/ana/mira', '/home/ana/.mira/config.json'))
      useSettingsStore.getState().setDeploymentMode('remoteSsh')
      useSettingsStore.getState().setSshHost('lab')
      useSettingsStore.getState().setSshManuallyDisconnected(false)
      useRemoteSshStore.setState({ status: {
        ...IDLE_REMOTE_SSH_STATUS, phase: 'connected', host: 'lab', localPort: 51000, version: '0.5.0',
      } })
      useSettingsStore.getState().openSettings()
      render(<SettingsModal />)

      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
      await waitFor(() => expect(useSettingsStore.getState().sshManuallyDisconnected).toBe(true))
      expect(window.electronAPI?.remoteSshDisconnect).toHaveBeenCalled()
      await waitFor(() => expect(useSettingsStore.getState().engineStatus).toBe('unreachable'))
      expect(useSettingsStore.getState().connectionMessage).toContain('Disconnected from lab')

      fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
      expect(useSettingsStore.getState().sshManuallyDisconnected).toBe(false)
      await waitFor(() => expect(vi.mocked(window.electronAPI!.remoteSshConnect!).mock.calls.at(-1)?.[0]).toBe('lab'))
    })

    it('focuses the remote mira command when the install dialog asks for a manual path', async () => {
      useSettingsStore.getState().setDeploymentMode('remoteSsh')
      useSettingsStore.getState().setSshHost('lab')
      render(<SettingsModal />)
      act(() => {
        useRemoteSshStore.getState().requestMiraCommandFocus()
        useSettingsStore.getState().openSettings()
      })
      const field = await screen.findByLabelText('Remote mira command')
      await waitFor(() => expect(document.activeElement).toBe(field))
    })

    it('shows which remote mira the connection uses', async () => {
      useSettingsStore.getState().setDeploymentMode('remoteSsh')
      useSettingsStore.getState().setSshHost('lab')
      useRemoteSshStore.setState({ status: {
        ...IDLE_REMOTE_SSH_STATUS, phase: 'connected', host: 'lab', localPort: 51000, version: '0.5.0', miraPath: '/home/ana/.mira/bin/mira',
      } })
      useSettingsStore.getState().openSettings()
      render(<SettingsModal />)
      expect(await screen.findByText('Server mira: /home/ana/.mira/bin/mira')).toBeInTheDocument()
    })

    it('requires a host to save', async () => {
      useSettingsStore.getState().setDeploymentMode('remoteSsh')
      useSettingsStore.getState().setSshHost('')
      useSettingsStore.getState().openSettings()
      render(<SettingsModal />)
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(await screen.findByText('Enter an SSH host in Settings → Connection.')).toBeInTheDocument()
      expect(useSettingsStore.getState().settingsOpen).toBe(true)
    })
  })

  describe('Mira account', () => {
    const refresh = useAccountStore.getState().refresh

    afterEach(() => {
      useAccountStore.setState({ refresh })
      useAccountStore.getState().reset()
    })

    it('shows the Account tab and panel once the engine answered', async () => {
      vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/w'))
      useSettingsStore.setState({ deploymentMode: 'localBundle', settingsOpen: true })
      useAccountStore.setState({ phase: 'signedOut', refresh: vi.fn(async () => {}) })
      render(<SettingsModal />)
      const accountTab = screen.getByRole('tab', { name: 'Account' })
      expect(accountTab).toBeInTheDocument()
      fireEvent.click(accountTab)
      expect(screen.getByRole('button', { name: 'Sign in with Mira (free credits)' })).toBeInTheDocument()
      await waitFor(() => expect(fetchRuntimeConfig).toHaveBeenCalled())
    })

    it.each([
      ['accounts are off', 'localBundle' as const, 'disabled' as const],
      ['the account is not loaded', 'localBundle' as const, 'unknown' as const],
      ['in Team server mode', 'teamServer' as const, 'signedOut' as const],
    ])('hides the Account section when %s', async (_label, deploymentMode, phase) => {
      vi.mocked(fetchRuntimeConfig).mockResolvedValue(runtimePayload('/w'))
      useSettingsStore.setState({ deploymentMode, settingsOpen: true })
      useAccountStore.setState({ phase, refresh: vi.fn(async () => {}) })
      render(<SettingsModal />)
      expect(screen.queryByText('Account')).not.toBeInTheDocument()
      await act(async () => {})
    })
  })
})
