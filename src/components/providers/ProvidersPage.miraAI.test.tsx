import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/runtimeConfig', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/runtimeConfig')>()
  return {
    ...actual,
    fetchRuntimeConfig: vi.fn(),
    saveProvidersConfig: vi.fn(),
    fetchProviderModels: vi.fn(),
    testProvider: vi.fn(),
  }
})

vi.mock('@/services/engine', () => ({
  refreshEngineStatus: vi.fn(async () => ({ status: 'compatible', message: '', version: '0.6.0', uptimeSeconds: 1 })),
}))

import { ProvidersPage } from './ProvidersPage'
import { fetchProviderModels, fetchRuntimeConfig, saveProvidersConfig, type RuntimeConfigPayload } from '@/services/runtimeConfig'
import { refreshEngineStatus } from '@/services/engine'
import { t } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useTeamServerStore } from '@/stores/teamServerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'
import { MockMiraAccountEngine, mockRuntimePayload } from '@/test/mockMiraAccountEngine'

const initialUiState = useUiStore.getState()
const initialSettingsState = useSettingsStore.getState()

function payload(provider = 'deepseek', model = 'deepseek/deepseek-chat'): RuntimeConfigPayload {
  const base = mockRuntimePayload(provider, model)
  return {
    ...base,
    providers: {
      ...base.providers,
      mira_ai: { ...base.providers.mira_ai, models: ['mira_ai/deepseek-v3.2', 'mira_ai/qwen3-max'], configured: false },
      deepseek: {
        api_key_configured: true,
        api_key_preview: 'sk...ek',
        api_base: null,
        models: ['deepseek/deepseek-chat'],
        configured: true,
        enabled: true,
        display_name: 'DeepSeek',
        api_key_required: true,
        api_base_required: false,
        default_api_base: null,
        is_oauth: false,
        is_local: false,
      },
    },
  }
}

async function openPage() {
  useUiStore.getState().openProviders()
  render(<ProvidersPage />)
  await screen.findByText(t('providersTitle', 'en'))
  await waitFor(() => expect(fetchRuntimeConfig).toHaveBeenCalled())
}

function rail() {
  return screen.getByPlaceholderText(t('providersSearchPlaceholder', 'en')).parentElement!.parentElement!
}

describe('ProvidersPage: Mira AI', () => {
  let engine: MockMiraAccountEngine

  beforeEach(() => {
    engine = new MockMiraAccountEngine({ pollScript: ['pending'] })
    useUiStore.setState(initialUiState, true)
    useSettingsStore.setState({ ...initialSettingsState, language: 'en', deploymentMode: 'localBundle', apiUrl: engine.apiUrl }, true)
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
    vi.spyOn(window, 'open').mockReturnValue(null)
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(payload())
    vi.mocked(saveProvidersConfig).mockImplementation(async () => payload('mira_ai', 'mira_ai/qwen3-max'))
    useAccountStore.getState().reset()
  })

  afterEach(async () => {
    await useAccountStore.getState().cancelLogin()
    useAccountStore.getState().reset()
    useTeamServerStore.setState({ phase: 'signedOut', origin: null, user: null })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('pins Mira AI as the first provider right after Runtime Settings', async () => {
    await openPage()
    const buttons = within(rail()).getAllByRole('button')
    expect(buttons[0]).toHaveTextContent(t('modelParamsNav', 'en'))
    expect(buttons[1]).toHaveTextContent(t('runtimeNav', 'en'))
    expect(buttons[2]).toHaveTextContent('Mira AI')
    expect(buttons[2].closest('.mira-ai-rainbow-frame')).not.toBeNull()
    // Only pinned, not repeated in the provider groups.
    expect(within(rail()).getAllByText('Mira AI')).toHaveLength(1)
    expect(await within(buttons[2]).findByText(t('accountSignIn', 'en'))).toBeInTheDocument()
  })

  it('offers sign-in instead of an API key when signed out', async () => {
    await openPage()
    fireEvent.click(within(rail()).getAllByRole('button')[2])
    expect(await screen.findByText(t('accountSignedOutHint', 'en'))).toBeInTheDocument()
    expect(screen.queryByText(t('providersApiKey', 'en'))).not.toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('accountSignInMira', 'en') })) })
    expect(screen.getByLabelText(t('accountLoginCodeLabel', 'en'))).toBeInTheDocument()
  })

  it('shows the account, balance and models when signed in, and sets a model as primary', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    await openPage()
    fireEvent.click(within(rail()).getAllByRole('button')[2])
    expect(await screen.findByText(t('providersMiraSignedInAs', 'en', { name: 'Ada' }))).toBeInTheDocument()
    expect(within(rail()).getAllByRole('button')[2]).toHaveTextContent('5,000.00 credits')
    expect(screen.getByText('Free')).toBeInTheDocument()
    expect(screen.getAllByText('5,000.00 credits').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: t('accountRedeem', 'en') }))
    expect(useAccountStore.getState().redeemOpen).toBe(true)

    const row = screen.getByText('mira_ai/qwen3-max').closest('li')!
    fireEvent.click(within(row).getByText(t('providersSetDefault', 'en')))
    fireEvent.click(screen.getByText(t('save', 'en')))
    await waitFor(() => expect(saveProvidersConfig).toHaveBeenCalled())
    expect(vi.mocked(saveProvidersConfig).mock.calls.at(-1)![0].runtime).toMatchObject({ provider: 'mira_ai', model: 'mira_ai/qwen3-max' })
  })

  it('keeps regular and Event Pass credits separate on the card and in the rail', async () => {
    engine.signedIn = true
    engine.me = {
      ...engine.me,
      balance: { units: 0, debt_units: 0 },
      event_passes: [{
        status: 'active', starts_at: null, ends_at: '2099-03-15T15:00:00Z',
        remaining_units: 765_400, allowed_models: ['deepseek-v3.2'],
      }],
    }
    await useAccountStore.getState().refresh()
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(payload('mira_ai', 'mira_ai/deepseek-v3.2'))
    await openPage()
    expect(await screen.findByText('Regular credits')).toBeInTheDocument()
    expect(screen.getByText('Event Pass credits')).toBeInTheDocument()
    expect(screen.getByText('76.54 credits')).toBeInTheDocument()
    expect(screen.getByText(/^Expires /)).toHaveAttribute('datetime', '2099-03-15T15:00:00Z')
    const entry = within(rail()).getAllByRole('button')[2]
    expect(entry).toHaveTextContent('0.00 credits')
    expect(entry).toHaveTextContent('Event Pass 76.54')
    expect(screen.getAllByText('0.00 credits')).toHaveLength(2)
    expect(screen.queryByText(/¥|direct limit|reserved for|wallet balance|sub[- ]?key/i)).toBeNull()
    expect(useAccountStore.getState().account?.me?.balance.units).toBe(0)
  })

  it('pins event models above locked results and limits bindings without rewriting personal favorites', async () => {
    engine.signedIn = true
    engine.me = { ...engine.me, event_model_ids: ['event-model'], recommended_model: 'event-model' }
    await useAccountStore.getState().refresh()
    const config = payload('mira_ai', 'mira_ai/event-model')
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(config)
    vi.mocked(fetchProviderModels).mockResolvedValue({
      provider: 'mira_ai', api_base: null, cached: false,
      models: ['mira_ai/a-long-personal-model-name-with-a-suffix', 'mira_ai/event-model', 'mira_ai/stale-personal'],
      model_details: [
        { id: 'stale-personal', config_model: 'mira_ai/stale-personal', allowed: true },
      ],
    })
    await openPage()
    expect(await screen.findByText('mira_ai/event-model', { selector: 'li span' })).toHaveAttribute('title', 'mira_ai/event-model')
    expect(screen.queryByText('mira_ai/qwen3-max')).toBeNull()
    expect(screen.queryByPlaceholderText(t('providersModelPlaceholder', 'en'))).toBeNull()
    const modelPicker = screen.getByRole('combobox', { name: t('providersPrimaryModel', 'en') })
    expect(modelPicker).toHaveAttribute('title', 'mira_ai/event-model')
    expect(within(modelPicker).getAllByRole('option').map((item) => item.textContent)).toEqual(['mira_ai/event-model'])
    fireEvent.click(screen.getByRole('button', { name: t('providersFetchModels', 'en') }))
    const panel = within(await screen.findByRole('region', { name: t('providersFetchedTitle', 'en') }))
    const rows = panel.getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('mira_ai/event-model')
    expect(rows[0]).not.toHaveTextContent(t('providersOutsidePlan', 'en'))
    expect(rows[1]).toHaveTextContent('mira_ai/a-long-personal-model-name-with-a-suffix')
    expect(rows[2]).toHaveTextContent('mira_ai/stale-personal')
    for (const row of rows.slice(1)) {
      expect(row).toHaveTextContent(t('providersOutsidePlan', 'en'))
      expect(within(row).queryByRole('button')).toBeNull()
      const label = within(row).getByText(/^mira_ai\//)
      expect(label).toHaveAttribute('title', label.textContent)
    }
    expect(panel.queryByText(t('providersAddAll', 'en'))).toBeNull()
    fireEvent.click(screen.getByText(t('save', 'en')))
    await waitFor(() => expect(saveProvidersConfig).toHaveBeenCalled())
    expect(vi.mocked(saveProvidersConfig).mock.calls.at(-1)![0].providers?.mira_ai).toBeUndefined()
    engine.me = { ...engine.me, event_model_ids: undefined }
    await act(async () => { await useAccountStore.getState().refresh({ force: true }) })
    expect(await screen.findByText('mira_ai/qwen3-max')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: t('providersFetchedTitle', 'en') })).toBeNull()
  })

  it('keeps both allowed models above an alphabetized catalog from a legacy engine and shows the usable count', async () => {
    engine.signedIn = true
    const ids = ['GLM-4.5-Flash', 'GLM-4V-Flash']
    engine.me = { ...engine.me, event_model_ids: ids, recommended_model: ids[0] }
    await useAccountStore.getState().refresh()
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(payload('mira_ai', `mira_ai/${ids[0]}`))
    const catalog = [...Array.from({ length: 32 }, (_, i) => `A-${i}`), ids[0], 'GLM-4.6', ids[1]]
    vi.mocked(fetchProviderModels).mockResolvedValue({
      provider: 'mira_ai', api_base: null, cached: true,
      models: catalog.map((id) => `mira_ai/${id}`),
      model_details: catalog.map((id) => ({ id, config_model: `mira_ai/${id}`, allowed: ids.includes(id) })),
    })
    await openPage()
    fireEvent.click(await screen.findByRole('button', { name: t('providersFetchModels', 'en') }))
    const panel = within(await screen.findByRole('region', { name: t('providersFetchedTitle', 'en') }))
    const rows = panel.getAllByRole('listitem')
    expect(rows).toHaveLength(35)
    expect(panel.getByText('2/35')).toBeInTheDocument()
    expect(rows[0]).toHaveTextContent('mira_ai/GLM-4.5-Flash')
    expect(rows[1]).toHaveTextContent('mira_ai/GLM-4V-Flash')
    expect(rows.slice(2).every((row) => row.textContent?.includes(t('providersOutsidePlan', 'en')))).toBe(true)
  })

  it('refreshes pass scope on fetch and warns about a saved personal binding without silently changing it', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(payload('mira_ai', 'mira_ai/qwen3-max'))
    vi.mocked(fetchProviderModels).mockResolvedValue({
      provider: 'mira_ai', api_base: null, cached: false, models: ['mira_ai/active', 'mira_ai/qwen3-max'],
    })
    await openPage()
    expect(await screen.findByText('mira_ai/qwen3-max')).toBeInTheDocument()
    engine.me = { ...engine.me, event_model_ids: ['active'] }
    fireEvent.click(screen.getByRole('button', { name: t('providersFetchModels', 'en') }))
    const panel = within(await screen.findByRole('region', { name: t('providersFetchedTitle', 'en') }))
    expect(panel.getByText('mira_ai/active')).toBeInTheDocument()
    expect(panel.getByText('mira_ai/qwen3-max').closest('li')).toHaveTextContent(t('providersOutsidePlan', 'en'))
    expect(screen.getByText(/select an eligible model/)).toBeDisabled()
    expect(saveProvidersConfig).not.toHaveBeenCalled()
  })

  it('opens on Mira AI when it is the primary provider and supports curating candidate models like other providers', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(payload('mira_ai', 'mira_ai/deepseek-v3.2'))
    await openPage()
    expect(await screen.findByText(t('providersMiraSignedInAs', 'en', { name: 'Ada' }))).toBeInTheDocument()
    const row = screen.getByText('mira_ai/qwen3-max').closest('li')!
    expect(within(row).getByText(t('providersRemove', 'en'))).toBeInTheDocument()
    expect(screen.getByPlaceholderText(t('providersModelPlaceholder', 'en'))).toBeInTheDocument()
  })

  it('opens the fetched catalog on the right without auto-adding, and lets the user add allowed models into candidates', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    const config = payload('mira_ai', 'mira_ai/deepseek-v3.2')
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(config)
    await openPage()
    const available = 'mira_ai/new-free-model'
    const locked = 'mira_ai/pro-model'
    vi.mocked(fetchProviderModels).mockResolvedValue({
      provider: 'mira_ai',
      api_base: null,
      models: [locked, available],
      model_details: [
        { id: 'new-free-model', config_model: available, allowed: true },
        { id: 'pro-model', config_model: locked, allowed: false },
      ],
      cached: false,
    })
    fireEvent.click(await screen.findByRole('button', { name: t('providersFetchModels', 'en') }))
    const panel = within(await screen.findByRole('region', { name: t('providersFetchedTitle', 'en') }))
    expect(panel.getAllByRole('listitem')[0]).toHaveTextContent(available)
    expect(panel.getByText(available)).toHaveAttribute('title', available)
    // Fetched models are NOT dumped into the left curated list automatically.
    expect(screen.getAllByText(available)).toHaveLength(1)
    const lockedRow = within(panel.getByText(locked).closest('li')!)
    expect(lockedRow.getByText(t('providersOutsidePlan', 'en'))).toBeInTheDocument()
    expect(lockedRow.queryByRole('button')).toBeNull()
    // Clicking Add moves the allowed model into the left candidate list.
    fireEvent.click(within(panel.getByText(available).closest('li')!).getByRole('button', { name: t('providersAddModel', 'en') }))
    expect(within(panel.getByText(available).closest('li')!).getByText(t('providersAdded', 'en'))).toBeInTheDocument()
    fireEvent.click(screen.getByText(t('save', 'en')))
    await waitFor(() => expect(saveProvidersConfig).toHaveBeenCalled())
    expect(vi.mocked(saveProvidersConfig).mock.calls.at(-1)![0].providers?.mira_ai).toMatchObject({
      models: ['mira_ai/deepseek-v3.2', 'mira_ai/qwen3-max', available],
    })
  })

  it('reads the config again when the engine switches to Mira AI while open', async () => {
    await openPage()
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(payload('mira_ai', 'mira_ai/deepseek-v3.2'))
    act(() => useSettingsStore.getState().setRuntimeConfig(payload('mira_ai', 'mira_ai/deepseek-v3.2')))
    await waitFor(() => expect(fetchRuntimeConfig).toHaveBeenCalledTimes(2))
  })

  it('probes the engine again after saving while setup is required', async () => {
    useSettingsStore.setState({ engineStatus: 'setup_required', engineSetupCode: 'missing_api_key' })
    await openPage()
    fireEvent.click(screen.getByText(t('save', 'en')))
    await waitFor(() => expect(saveProvidersConfig).toHaveBeenCalled())
    await waitFor(() => expect(refreshEngineStatus).toHaveBeenCalledTimes(1))
  })

  it('does not probe again after saving on a connected engine', async () => {
    useSettingsStore.setState({ engineStatus: 'compatible' })
    await openPage()
    fireEvent.click(screen.getByText(t('save', 'en')))
    await waitFor(() => expect(saveProvidersConfig).toHaveBeenCalled())
    expect(refreshEngineStatus).not.toHaveBeenCalled()
  })

  it('is not offered in Team server mode', async () => {
    const origin = 'https://team.example'
    useTeamServerStore.setState({
      phase: 'signedIn',
      origin,
      user: { name: 'ada', displayName: 'Ada', roles: ['user'] },
    })
    useSettingsStore.setState({
      deploymentMode: 'teamServer',
      serverUrl: origin,
      apiUrl: `${origin}/api`,
      wsUrl: 'wss://team.example/ws',
    })
    await openPage()
    expect(screen.queryByText('Mira AI')).not.toBeInTheDocument()
  })

  it('promotes the first added Mira AI model when replacing the fresh bundle setup placeholder', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    const base = mockRuntimePayload('custom', 'custom/mira-ui-bundle-setup')
    const bundleConfig: RuntimeConfigPayload = {
      ...base,
      providers: {
        ...base.providers,
        custom: {
          api_key_configured: false,
          api_key_preview: null,
          api_base: 'http://127.0.0.1:9/v1',
          models: [],
          configured: true,
          enabled: true,
          display_name: 'Custom',
          api_key_required: false,
          api_base_required: true,
          default_api_base: null,
          is_oauth: false,
          is_local: false,
          is_custom: true,
        },
        mira_ai: { ...base.providers.mira_ai, models: [], configured: true, enabled: true },
      },
    }
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(bundleConfig)
    vi.mocked(fetchProviderModels).mockResolvedValue({
      provider: 'mira_ai',
      api_base: null,
      models: ['mira_ai/qwen3-max'],
      model_details: [{ id: 'qwen3-max', config_model: 'mira_ai/qwen3-max', allowed: true }],
      cached: false,
    })
    await openPage()
    fireEvent.click(within(rail()).getAllByRole('button')[2])
    fireEvent.click(await screen.findByRole('button', { name: t('providersFetchModels', 'en') }))
    const panel = within(await screen.findByRole('region', { name: t('providersFetchedTitle', 'en') }))
    fireEvent.click(within(panel.getByText('mira_ai/qwen3-max').closest('li')!).getByRole('button', { name: t('providersAddModel', 'en') }))
    fireEvent.click(screen.getByText(t('save', 'en')))
    await waitFor(() => expect(saveProvidersConfig).toHaveBeenCalled())
    const savedArg = vi.mocked(saveProvidersConfig).mock.calls.at(-1)![0]
    expect(savedArg.runtime).toMatchObject({ provider: 'mira_ai', model: 'mira_ai/qwen3-max' })
    expect(savedArg.providers?.mira_ai?.models).toEqual(['mira_ai/qwen3-max'])
  })

  it('commits a typed model in the manual input when clicking Save directly', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    const config = payload('mira_ai', 'mira_ai/deepseek-v3.2')
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(config)
    await openPage()
    const input = await screen.findByPlaceholderText(t('providersModelPlaceholder', 'en'))
    fireEvent.change(input, { target: { value: 'mira_ai/claude-sonnet-4-6' } })
    fireEvent.click(screen.getByText(t('save', 'en')))
    await waitFor(() => expect(saveProvidersConfig).toHaveBeenCalled())
    expect(vi.mocked(saveProvidersConfig).mock.calls.at(-1)![0].providers?.mira_ai?.models).toEqual([
      'mira_ai/deepseek-v3.2',
      'mira_ai/qwen3-max',
      'mira_ai/claude-sonnet-4-6',
    ])
  })

  it('clears the bundle placeholder model when switching Primary Model provider to Mira AI with no curated models', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    const base = mockRuntimePayload('custom', 'custom/mira-ui-bundle-setup')
    const bundleConfig: RuntimeConfigPayload = {
      ...base,
      providers: {
        ...base.providers,
        custom: {
          api_key_configured: false,
          api_key_preview: null,
          api_base: 'http://127.0.0.1:9/v1',
          models: [],
          configured: true,
          enabled: true,
          display_name: 'Custom',
          api_key_required: false,
          api_base_required: true,
          default_api_base: null,
          is_oauth: false,
          is_local: false,
          is_custom: true,
        },
        mira_ai: { ...base.providers.mira_ai, models: [], configured: true, enabled: true },
      },
    }
    vi.mocked(fetchRuntimeConfig).mockResolvedValue(bundleConfig)
    await openPage()
    const primarySelect = screen.getAllByRole('combobox')[0]
    fireEvent.change(primarySelect, { target: { value: 'mira_ai' } })
    const primaryModelInput = screen.getAllByRole('combobox')[1] as HTMLInputElement
    expect(primaryModelInput.value).toBe('')
  })
})
