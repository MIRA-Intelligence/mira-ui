import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModelSwitcher } from './ModelSwitcher'
import { StatusBar } from './StatusBar'
import { fetchRuntimeConfig, saveProvidersConfig, type RuntimeConfigPayload, type RuntimeProviderSettings } from '@/services/runtimeConfig'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAccountStore } from '@/stores/accountStore'
import { useUiStore } from '@/stores/uiStore'
import { useRemoteSshStore } from '@/stores/remoteSshStore'
import { IDLE_REMOTE_SSH_STATUS, tunnelEndpoints } from '@/services/remoteSsh'
import type { EngineAccount } from '@/services/account'

vi.mock('@/services/runtimeConfig', async (original) => ({
  ...await original<typeof import('@/services/runtimeConfig')>(),
  fetchRuntimeConfig: vi.fn(),
  saveProvidersConfig: vi.fn(),
}))
vi.mock('@/services/engine', () => ({ refreshEngineStatus: vi.fn().mockResolvedValue(undefined) }))

function provider(name: string, models: string[], extra: Partial<RuntimeProviderSettings> = {}): RuntimeProviderSettings {
  return {
    display_name: name, models, configured: true, enabled: true, api_key_configured: true,
    api_key_preview: null, api_base: null, api_key_required: true, api_base_required: false,
    default_api_base: null, is_oauth: false, is_local: false, ...extra,
  }
}

function payload(): RuntimeConfigPayload {
  return {
    projects_root: '/tmp/mira-model-switch-test', config_path: '/tmp/mira-model-switch-test/config.json', persisted: true,
    runtime: {
      workspace: '/tmp/mira-model-switch-test', provider: 'deepseek', model: 'deepseek/deepseek-chat',
      reasoning_effort: 'medium', temperature: 0.3, max_tool_iterations: 40, auto_max_rounds: 100,
      restrict_to_workspace: true, supervisor_provider: 'custom_ecnu', supervisor_model: 'supervisor',
    },
    providers: {
      deepseek: provider('DeepSeek', ['deepseek/deepseek-chat', 'deepseek/deepseek-reasoner', 'deepseek/deepseek-chat']),
      mira_ai: provider('MIRA AI', ['mira_ai/model-A', 'mira_ai/model-B'], { is_account: true }),
      custom_ecnu: provider('ECNU', ['model-A', 'org/model-B', 'model-C'], { is_custom: true }),
      disabled: provider('Disabled provider', ['hidden-model'], { enabled: false }),
      unconfigured: provider('Unconfigured provider', ['unconfigured-model'], { configured: false }),
      empty: provider('No saved models', []),
    },
  }
}

const settings = useSettingsStore.getState()
const ui = useUiStore.getState()
const account = useAccountStore.getState()
const ssh = useRemoteSshStore.getState()

async function openPicker() {
  fireEvent.click(screen.getByRole('button', { name: /Switch primary model/ }))
  return screen.findByRole('option', { name: 'DeepSeek / deepseek-chat' })
}

describe('ModelSwitcher', () => {
  beforeEach(() => {
    vi.mocked(fetchRuntimeConfig).mockReset().mockResolvedValue(payload())
    vi.mocked(saveProvidersConfig).mockReset().mockImplementation(async (patch) => {
      const data = payload()
      return { ...data, runtime: { ...data.runtime, ...patch.runtime } }
    })
    useSettingsStore.setState({ ...settings, language: 'en', deploymentMode: 'remoteManual',
      apiUrl: 'http://engine.test/api', engineStatus: 'compatible', engineAuthRejected: false,
      runtimeConfig: payload() }, true)
    useUiStore.setState(ui, true)
    useAccountStore.setState({ ...account, account: null }, true)
  })
  afterEach(() => {
    useSettingsStore.setState(settings, true)
    useUiStore.setState(ui, true)
    useAccountStore.setState(account, true)
    useRemoteSshStore.setState(ssh, true)
  })

  it('groups only saved models from enabled, configured providers and highlights the current route', async () => {
    render(<ModelSwitcher />)
    const selected = await openPicker()
    const groups = screen.getAllByRole('group')
    expect(groups.map((group) => group.getAttribute('aria-labelledby') && group.textContent)).toEqual([
      expect.stringContaining('MIRA AI'), expect.stringContaining('DeepSeek'), expect.stringContaining('ECNU'),
    ])
    expect(within(groups[1]).getAllByRole('option')).toHaveLength(2)
    expect(screen.getAllByRole('option')).toHaveLength(7)
    expect(selected).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('option', { name: 'ECNU / model-A' })).toHaveAttribute('aria-selected', 'false')
    expect(screen.queryByText('hidden-model')).not.toBeInTheDocument()
    expect(screen.queryByText('unconfigured-model')).not.toBeInTheDocument()
    expect(fetchRuntimeConfig).toHaveBeenCalledWith('http://engine.test/api', expect.any(AbortSignal))
  })

  it('searches model and custom provider names, with keyboard selection and only a primary route patch', async () => {
    const returned = payload()
    returned.runtime = { ...returned.runtime, provider: 'custom_ecnu', model: 'org/model-B',
      reasoning_effort_options: ['low', 'high'], data_terms: { provider: 'custom_ecnu', training: 'unknown',
        retention_days: null, note: 'ECNU terms', source: '', origin: 'unknown' } }
    vi.mocked(saveProvidersConfig).mockResolvedValue(returned)
    render(<ModelSwitcher />)
    await openPicker()
    const search = screen.getByRole('combobox')
    expect(search).toHaveFocus()
    fireEvent.change(search, { target: { value: 'ecnu' } })
    expect(screen.getAllByRole('option')).toHaveLength(3)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(document.getElementById(search.getAttribute('aria-activedescendant')!)).toHaveTextContent('org/model-B')
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(saveProvidersConfig).toHaveBeenCalledWith({ runtime: { provider: 'custom_ecnu', model: 'org/model-B' } }, 'http://engine.test/api', expect.any(AbortSignal))
    expect(useSettingsStore.getState().runtimeConfig).toEqual(returned)
    expect(screen.getByRole('button', { name: 'Switch primary model: org/model-B' })).toHaveFocus()
  })

  it('keeps same-named models under different providers distinct and prevents duplicate saves', async () => {
    let finish!: (data: RuntimeConfigPayload) => void
    vi.mocked(saveProvidersConfig).mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    render(<ModelSwitcher />)
    await openPicker()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'model-A' } })
    fireEvent.click(screen.getByRole('option', { name: 'ECNU / model-A' }))
    expect(screen.getByRole('option', { name: 'MIRA AI / model-A' })).toBeDisabled()
    fireEvent.click(screen.getByRole('option', { name: 'ECNU / model-A' }))
    expect(saveProvidersConfig).toHaveBeenCalledTimes(1)
    expect(useSettingsStore.getState().runtimeConfig?.runtime.provider).toBe('deepseek')
    await act(async () => finish({ ...payload(), runtime: { ...payload().runtime, provider: 'custom_ecnu', model: 'model-A' } }))
    expect(useSettingsStore.getState().runtimeConfig?.runtime.provider).toBe('custom_ecnu')
  })

  it('does not save when choosing the current model', async () => {
    render(<ModelSwitcher />)
    fireEvent.click(await openPicker())
    expect(saveProvidersConfig).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('preserves the displayed route on save failure and permits retry', async () => {
    vi.mocked(saveProvidersConfig).mockRejectedValueOnce(new Error('offline'))
    render(<ModelSwitcher />)
    await openPicker()
    fireEvent.click(screen.getByRole('option', { name: 'MIRA AI / model-B' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not switch models')
    expect(useSettingsStore.getState().runtimeConfig?.runtime.provider).toBe('deepseek')
    fireEvent.click(screen.getByRole('option', { name: 'MIRA AI / model-B' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(useSettingsStore.getState().runtimeConfig?.runtime.model).toBe('mira_ai/model-B')
  })

  it('does not steal focus if a save finishes after the menu was dismissed', async () => {
    let finish!: (data: RuntimeConfigPayload) => void
    vi.mocked(saveProvidersConfig).mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    render(<><input aria-label="Chat draft" /><ModelSwitcher /></>)
    await openPicker()
    fireEvent.click(screen.getByRole('option', { name: 'MIRA AI / model-B' }))
    const draft = screen.getByRole('textbox', { name: 'Chat draft' })
    act(() => draft.focus())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await act(async () => finish({ ...payload(), runtime: { ...payload().runtime, provider: 'mira_ai', model: 'mira_ai/model-B' } }))
    expect(draft).toHaveFocus()
    expect(useSettingsStore.getState().runtimeConfig?.runtime.model).toBe('mira_ai/model-B')
  })

  it('keeps the status-bar model picker and the data terms shield as separate working controls', async () => {
    const data = payload()
    data.runtime.data_terms = { provider: 'deepseek', training: 'no', retention_days: 0,
      note: 'Data terms', source: '', origin: 'config' }
    useSettingsStore.setState({ runtimeConfig: data })
    render(<StatusBar />)
    await openPicker()
    const badge = screen.getByTestId('data-terms-badge')
    fireEvent.pointerDown(badge)
    fireEvent.click(badge)
    expect(screen.getByTestId('data-terms-popover')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Switch primary model' })).not.toBeInTheDocument()
    await openPicker()
    expect(screen.queryByTestId('data-terms-popover')).not.toBeInTheDocument()
  })

  it('retries failed list reads and aborts a read on dismissal', async () => {
    vi.mocked(fetchRuntimeConfig).mockRejectedValueOnce(new Error('offline'))
    render(<ModelSwitcher />)
    fireEvent.click(screen.getByRole('button', { name: /Switch primary model/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load models')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByRole('option', { name: 'DeepSeek / deepseek-chat' })
    const signal = vi.mocked(fetchRuntimeConfig).mock.calls[1][1]!
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
    expect(signal.aborted).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Switch primary model/ })).toHaveFocus()
  })

  it('offers management for empty lists and a distinct search-empty state', async () => {
    render(<ModelSwitcher />)
    await openPicker()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'no such model' } })
    expect(screen.getByText('No matching models or providers.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Manage models' }))
    expect(useUiStore.getState().providersOpen).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    vi.mocked(fetchRuntimeConfig).mockResolvedValue({ ...payload(), providers: {} })
    fireEvent.click(screen.getByRole('button', { name: /Switch primary model/ }))
    expect(await screen.findByText('No enabled models. Add a model in Manage models.')).toBeInTheDocument()
  })

  it('uses the event account model scope instead of personal saved models, including an empty scope', async () => {
    useAccountStore.setState({ account: { me: { event_model_ids: ['event-model'] } } as EngineAccount })
    render(<ModelSwitcher />)
    await openPicker()
    expect(screen.getByRole('option', { name: 'MIRA AI / event-model' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'MIRA AI / model-A' })).not.toBeInTheDocument()
    act(() => useAccountStore.setState({ account: { me: { event_model_ids: [] } } as unknown as EngineAccount }))
    expect(screen.queryByRole('group', { name: /MIRA AI/ })).not.toBeInTheDocument()
  })

  it('never writes shared team defaults through the quick picker', async () => {
    vi.mocked(fetchRuntimeConfig).mockResolvedValue({ ...payload(), scope: 'team' })
    render(<ModelSwitcher />)
    fireEvent.click(screen.getByRole('button', { name: /Switch primary model/ }))
    expect(await screen.findByText('Use Manage models to edit team defaults.')).toBeInTheDocument()
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(saveProvidersConfig).not.toHaveBeenCalled()
  })

  it('can select from the no-model placeholder and ignores IME confirmation', async () => {
    useSettingsStore.setState({ runtimeConfig: null })
    render(<ModelSwitcher />)
    expect(screen.getByText('No model configured')).toBeInTheDocument()
    await openPicker()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'model-C' } })
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter', isComposing: true })
    expect(saveProvidersConfig).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    await waitFor(() => expect(useSettingsStore.getState().runtimeConfig?.runtime.model).toBe('model-C'))
  })

  it('blocks reads and writes when engine authentication is rejected', () => {
    useSettingsStore.setState({ engineAuthRejected: true })
    render(<ModelSwitcher />)
    fireEvent.click(screen.getByRole('button', { name: /Switch primary model/ }))
    expect(screen.getByText('Connect to MIRA Engine to switch models.')).toBeInTheDocument()
    expect(fetchRuntimeConfig).not.toHaveBeenCalled()
    expect(saveProvidersConfig).not.toHaveBeenCalled()
  })

  it('ignores a stale save after another SSH engine takes the same port', async () => {
    const port = 40123
    const { apiUrl } = tunnelEndpoints(port)
    const first = { ...IDLE_REMOTE_SSH_STATUS, phase: 'connected' as const, host: 'first', localPort: port }
    useRemoteSshStore.getState().setStatus(first)
    useSettingsStore.setState({ deploymentMode: 'remoteSsh', apiUrl, sshHost: 'first', sshManuallyDisconnected: false })
    let finish!: (data: RuntimeConfigPayload) => void
    vi.mocked(saveProvidersConfig).mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    render(<ModelSwitcher />)
    await openPicker()
    fireEvent.click(screen.getByRole('option', { name: 'MIRA AI / model-A' }))
    const signal = vi.mocked(saveProvidersConfig).mock.calls[0][2]!
    const secondConfig = { ...payload(), runtime: { ...payload().runtime, model: 'second-engine-model' } }
    act(() => {
      useSettingsStore.setState({ sshHost: 'second', runtimeConfig: secondConfig })
      useRemoteSshStore.getState().setStatus({ ...first, host: 'second' })
    })
    expect(signal.aborted).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await act(async () => finish({ ...payload(), runtime: { ...payload().runtime, provider: 'mira_ai', model: 'mira_ai/model-A' } }))
    expect(useSettingsStore.getState().runtimeConfig).toEqual(secondConfig)
  })
})
