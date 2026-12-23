import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/engine', async () => {
  const { useSettingsStore } = await import('@/stores/settingsStore')
  return {
    // The engine is set up after sign-in: the probe now reports compatible.
    refreshEngineStatus: vi.fn(async () => {
      useSettingsStore.getState().setEngineBootstrap({ status: 'compatible', message: null, version: '0.6.0' })
      return { status: 'compatible', message: '', version: '0.6.0', uptimeSeconds: 1 }
    }),
  }
})

import { MiraAccountDialog } from './MiraAccountDialog'
import { MiraSwitchPrompt } from './MiraSwitchPrompt'
import { refreshEngineStatus } from '@/services/engine'
import { t } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'
import { installLocalStorage } from '@/test/localStorage'
import { MockMiraAccountEngine, mockRuntimePayload } from '@/test/mockMiraAccountEngine'

const initialSettings = useSettingsStore.getState()

async function settle(ms = 0) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

describe('MiraAccountDialog', () => {
  let engine: MockMiraAccountEngine

  beforeEach(async () => {
    vi.useFakeTimers()
    engine = new MockMiraAccountEngine({ setupRequired: true })
    useSettingsStore.setState({
      ...initialSettings,
      language: 'en',
      deploymentMode: 'localBundle',
      apiUrl: engine.apiUrl,
      engineStatus: 'setup_required',
      engineSetupCode: 'missing_runtime',
      runtimeConfig: null,
    }, true)
    useUiStore.setState({ providersOpen: false })
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
    vi.spyOn(window, 'open').mockReturnValue(null)
    useAccountStore.getState().reset()
    useAccountStore.setState({ onboardingDismissed: false })
    await useAccountStore.getState().refresh()
  })

  afterEach(() => {
    useAccountStore.getState().reset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('offers Mira sign-in on first run and connects the engine once approved', async () => {
    render(<MiraAccountDialog />)
    expect(screen.getByRole('dialog', { name: t('onboardingTitle', 'en') })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: t('accountSignInMira', 'en') }))
    await settle()
    const code = useAccountStore.getState().login?.user_code
    expect(screen.getByLabelText(t('accountLoginCodeLabel', 'en'))).toHaveTextContent(code!)
    expect(window.open).toHaveBeenCalledWith(expect.stringContaining(`/device?code=${code}`), '_blank', 'noopener,noreferrer')
    expect(screen.getByRole('button', { name: t('accountLoginOpenAgain', 'en') })).toBeInTheDocument()

    await settle(5_000)
    expect(useSettingsStore.getState().runtimeConfig?.runtime.provider).toBe('mira_ai')
    expect(refreshEngineStatus).toHaveBeenCalledTimes(1)
    expect(useSettingsStore.getState().engineStatus).toBe('compatible')
    expect(screen.getByText(`✓ ${t('accountLoginSucceeded', 'en', { name: 'Ada' })}`)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: t('accountDone', 'en') }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows both balances after first-run sign-in without requesting a switch', async () => {
    engine.me.event_passes = [{
      status: 'active', starts_at: null, ends_at: '2099-04-06T20:30:00Z',
      remaining_units: 100_000, allowed_models: ['deepseek-v3.2'],
    }]
    render(<MiraAccountDialog />)
    fireEvent.click(screen.getByRole('button', { name: t('accountSignInMira', 'en') }))
    await settle(5_000)
    const notice = screen.getByRole('status')
    expect(notice).toHaveTextContent('Regular credits: 5,000.00 credits')
    expect(notice).toHaveTextContent('Event Pass credits')
    expect(notice).toHaveTextContent('10.00 credits')
    expect(notice).toHaveTextContent('Expires')
    expect(screen.queryByText(t('accountSwitchTitle', 'en'))).toBeNull()
    expect(engine.calls('/account/use-mira-ai')).toHaveLength(0)
  })

  function configuredDesktop() {
    const storage = installLocalStorage()
    vi.stubGlobal('electronAPI', { platform: 'darwin' })
    useSettingsStore.setState({ engineStatus: 'compatible', engineSetupCode: null })
    return storage
  }

  it.each(['signedIn', 'signedOut', 'disabled'] as const)('shows highlights once without model setup for a configured %s desktop', phase => {
    const storage = configuredDesktop()
    useAccountStore.setState({ phase })
    const first = render(<MiraAccountDialog />)
    const video = screen.getByLabelText('Meet Mira in 24 seconds')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: t('accountSignInMira', 'en') })).toBeNull()
    expect(screen.queryByRole('button', { name: t('onboardingOwnKey', 'en') })).toBeNull()
    fireEvent.timeUpdate(video, { target: { currentTime: 12.3 } })
    expect(screen.getByRole('heading', { name: 'Paper2MCP' })).toBeVisible()
    expect(storage.has('mira.welcomeVideoSeen')).toBe(false)
    fireEvent.ended(video)
    expect(storage.get('mira.welcomeVideoSeen')).toBe('{"v0.7.0":true}')
    expect(screen.queryByText(/connect a model|your own API key/i)).toBeNull()
    expect(screen.getByText('Start a chat or resume your project')).toBeVisible()
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://mira-intelligence.com/academy')
    fireEvent.click(screen.getByRole('button', { name: 'Try it now' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useUiStore.getState().providersOpen).toBe(false)
    first.unmount()
    render(<MiraAccountDialog />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each(['welcomeSkip', 'cancel'] as const)('remembers %s and retains older video tags on upgrade', action => {
    const storage = configuredDesktop()
    storage.set('mira.welcomeVideoSeen', '{"v0.6.0":true}')
    const first = render(<MiraAccountDialog />)
    fireEvent.click(screen.getByRole('button', { name: t(action, 'en') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(JSON.parse(storage.get('mira.welcomeVideoSeen')!)).toEqual({ 'v0.6.0': true, 'v0.7.0': true })
    first.unmount()
    render(<MiraAccountDialog />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('migrates the original seen flag without reopening the same video', () => {
    const storage = configuredDesktop()
    storage.set('mira.welcomeVideoSeen', '1')
    render(<MiraAccountDialog />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(storage.get('mira.welcomeVideoSeen')).toBe('{"v0.7.0":true}')
  })

  it('waits for a ready engine and allows manual playback with reduced motion', () => {
    const storage = configuredDesktop()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    useSettingsStore.setState({ engineStatus: 'unknown', language: 'zh' })
    const first = render(<MiraAccountDialog />)
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => useSettingsStore.setState({ engineStatus: 'compatible' }))
    const player = screen.getByLabelText('24 秒认识 Mira') as HTMLVideoElement
    expect(player).toHaveAttribute('poster')
    expect(player).not.toHaveAttribute('autoplay')
    const play = vi.spyOn(player, 'play').mockResolvedValue()
    fireEvent.click(screen.getByRole('button', { name: '播放' }))
    expect(play).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '开声' }))
    expect(player.muted).toBe(false)
    first.unmount()
    expect(storage.has('mira.welcomeVideoSeen')).toBe(false)
    render(<MiraAccountDialog />)
    fireEvent.error(screen.getByLabelText('24 秒认识 Mira'))
    expect(screen.queryByText(t('onboardingBody', 'zh'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '立即体验' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does not overlap Settings or reopen a video completed there', () => {
    const storage = configuredDesktop()
    useSettingsStore.setState({ settingsOpen: true })
    render(<MiraAccountDialog />)
    expect(screen.queryByRole('dialog')).toBeNull()
    storage.set('mira.welcomeVideoSeen', '{"v0.7.0":true}')
    act(() => useSettingsStore.setState({ settingsOpen: false }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps setup available after an upgrade with a new video and records closing it', () => {
    const storage = installLocalStorage()
    storage.set('mira.welcomeVideoSeen', '{"v0.6.0":true}')
    vi.stubGlobal('electronAPI', { platform: 'win32' })
    render(<MiraAccountDialog />)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByLabelText('Meet Mira in 24 seconds')).toBeVisible()
    expect(screen.getByRole('button', { name: t('onboardingOwnKey', 'en') })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: t('cancel', 'en') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(JSON.parse(storage.get('mira.welcomeVideoSeen')!)).toEqual({ 'v0.6.0': true, 'v0.7.0': true })
  })

  it('keeps desktop setup actionable after skipping and remembers that choice on remount', () => {
    installLocalStorage()
    vi.stubGlobal('electronAPI', { platform: 'win32' })
    const first = render(<MiraAccountDialog />)
    expect(screen.getByLabelText(t('welcomeVideo', 'en'))).toHaveAttribute('autoplay')
    expect(screen.queryByRole('link')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('welcomeSkip', 'en') }))
    expect(screen.queryByLabelText(t('welcomeVideo', 'en'))).toBeNull()
    expect(screen.getByRole('button', { name: t('accountSignInMira', 'en') })).toBeEnabled()
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://mira-intelligence.com/academy')
    first.unmount()
    render(<MiraAccountDialog />)
    expect(screen.queryByLabelText(t('welcomeVideo', 'en'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('onboardingOwnKey', 'en') }))
    expect(useUiStore.getState().providersOpen).toBe(true)
  })

  it('tracks the video, pauses for review and keeps the same setup buttons throughout', () => {
    installLocalStorage()
    vi.stubGlobal('electronAPI', { platform: 'win32' })
    render(<MiraAccountDialog />)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const video = screen.getByLabelText(t('welcomeVideo', 'en')) as HTMLVideoElement
    const pause = vi.spyOn(video, 'pause').mockImplementation(() => {})
    const signIn = screen.getByRole('button', { name: t('accountSignInMira', 'en') })
    const key = screen.getByRole('button', { name: t('onboardingOwnKey', 'en') })
    expect(screen.getByRole('button', { name: 'Review previous section' })).toBeDisabled()

    fireEvent.timeUpdate(video, { target: { currentTime: 12.3 } })
    expect(screen.getByRole('heading', { name: 'Paper2MCP' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Review next section' }))
    expect(pause).toHaveBeenCalled()
    expect(video.currentTime).toBeGreaterThan(14.4)
    expect(video.currentTime).toBeLessThan(16.8)
    expect(screen.getByRole('heading', { name: 'Branch experiments' })).toBeVisible()

    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByRole('heading', { name: 'Paper2MCP' })).toBeVisible()
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowLeft' })
    expect(screen.getByRole('heading', { name: 'Paper2MCP' })).toBeVisible()
    fireEvent.change(screen.getByRole('slider'), { target: { value: '22' } })
    expect(screen.getByRole('button', { name: 'Review next section' })).toBeDisabled()
    expect(screen.getByRole('heading', { name: 'Get started' })).toBeVisible()
    expect(screen.getByRole('button', { name: t('accountSignInMira', 'en') })).toBe(signIn)
    expect(screen.getByRole('button', { name: t('onboardingOwnKey', 'en') })).toBe(key)
    fireEvent.click(key)
    expect(localStorage.getItem('mira.welcomeVideoSeen')).toBe('{"v0.7.0":true}')
    act(() => useSettingsStore.setState({ engineStatus: 'compatible' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useUiStore.getState().providersOpen).toBe(true)
  })

  it('honors reduced motion and shows the Academy link only on the final card', () => {
    installLocalStorage()
    vi.stubGlobal('electronAPI', { platform: 'darwin' })
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const first = render(<MiraAccountDialog />)
    const video = screen.getByLabelText(t('welcomeVideo', 'en'))
    expect(video).not.toHaveAttribute('autoplay')
    fireEvent.timeUpdate(video, { target: { currentTime: 20 } })
    expect(screen.getByRole('link')).toHaveAttribute('target', '_blank')
    fireEvent.timeUpdate(video, { target: { currentTime: 5 } })
    expect(screen.queryByRole('link')).toBeNull()
    fireEvent.ended(video)
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://mira-intelligence.com/academy')
    first.unmount()
    render(<MiraAccountDialog />)
    expect(screen.queryByLabelText(t('welcomeVideo', 'en'))).toBeNull()
  })

  it('keeps sign-in and provider setup available if the desktop video fails', async () => {
    installLocalStorage()
    vi.stubGlobal('electronAPI', { platform: 'darwin' })
    render(<MiraAccountDialog />)
    fireEvent.error(screen.getByLabelText(t('welcomeVideo', 'en')))
    expect(screen.getByRole('button', { name: t('onboardingOwnKey', 'en') })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: t('accountSignInMira', 'en') }))
    await settle()
    expect(screen.getByLabelText(t('accountLoginCodeLabel', 'en'))).toBeInTheDocument()
    expect(screen.queryByRole('img')).toBeNull()
    expect(localStorage.getItem('mira.welcomeVideoSeen')).toBe('{"v0.7.0":true}')
  })

  it('shows when the API key is missing too', () => {
    useSettingsStore.setState({ engineSetupCode: 'missing_api_key' })
    render(<MiraAccountDialog />)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByLabelText(t('welcomeVideo', 'en'))).toBeNull()
  })

  it('sends "use my own API key" to Providers and does not come back this session', () => {
    const { rerender } = render(<MiraAccountDialog />)
    fireEvent.click(screen.getByRole('button', { name: t('onboardingOwnKey', 'en') }))
    expect(useUiStore.getState().providersOpen).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => useSettingsStore.setState({ engineStatus: 'unreachable', engineSetupCode: null }))
    act(() => useSettingsStore.setState({ engineStatus: 'setup_required', engineSetupCode: 'missing_runtime' }))
    rerender(<MiraAccountDialog />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each([
    ['the engine is connected', { engineStatus: 'compatible' as const, engineSetupCode: null }],
    ['only the API base is missing', { engineSetupCode: 'missing_api_base' as const }],
    ['in Team server mode', { deploymentMode: 'teamServer' as const }],
  ])('stays closed when %s', (_label, patch) => {
    useSettingsStore.setState(patch)
    render(<MiraAccountDialog />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('stays closed when the engine has accounts turned off', async () => {
    engine.enabled = false
    await useAccountStore.getState().refresh({ force: true })
    render(<MiraAccountDialog />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('offers Mira AI directly when already signed in', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh({ force: true })
    render(<MiraAccountDialog />)
    fireEvent.click(screen.getByRole('button', { name: t('onboardingUseMiraAI', 'en') }))
    await settle()
    expect(engine.calls('/account/use-mira-ai')).toHaveLength(1)
    expect(useSettingsStore.getState().runtimeConfig?.runtime.provider).toBe('mira_ai')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('goes straight to the code when opened as "Sign in to Mira"', async () => {
    useSettingsStore.setState({ engineStatus: 'compatible', engineSetupCode: null })
    render(<MiraAccountDialog />)
    act(() => useAccountStore.getState().openSignIn())
    await settle()
    expect(screen.getByRole('dialog', { name: t('accountSignInToMira', 'en') })).toBeInTheDocument()
    expect(screen.getByLabelText(t('accountLoginCodeLabel', 'en'))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('onboardingOwnKey', 'en') })).not.toBeInTheDocument()
  })

  it('reports an expired code and gets a new one', async () => {
    engine.pollScript = ['expired']
    render(<MiraAccountDialog />)
    fireEvent.click(screen.getByRole('button', { name: t('accountSignInMira', 'en') }))
    await settle(5_000)
    expect(screen.getByRole('alert')).toHaveTextContent(t('accountLoginExpired', 'en'))
    engine.pollScript = ['pending']
    fireEvent.click(screen.getByRole('button', { name: t('accountLoginRetry', 'en') }))
    await settle()
    expect(engine.calls('/account/login/start')).toHaveLength(2)
    expect(screen.getByLabelText(t('accountLoginCodeLabel', 'en'))).toBeInTheDocument()
  })
})

describe('MiraSwitchPrompt', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useSettingsStore.setState({ ...initialSettings, language: 'en', deploymentMode: 'localBundle', engineStatus: 'compatible', runtimeConfig: mockRuntimePayload('deepseek', 'deepseek-chat') }, true)
    useAccountStore.getState().reset()
  })

  afterEach(() => {
    useAccountStore.getState().reset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('asks to switch after signing in with another provider, and switches', async () => {
    const engine = new MockMiraAccountEngine({ signedIn: true })
    useSettingsStore.setState({ apiUrl: engine.apiUrl })
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
    await useAccountStore.getState().refresh()
    useAccountStore.setState({ switchOffer: true })
    render(<MiraSwitchPrompt />)
    expect(screen.getByRole('dialog', { name: t('accountSwitchTitle', 'en') })).toHaveTextContent('deepseek-v3.2')
    fireEvent.click(screen.getByRole('button', { name: t('accountSwitchConfirm', 'en') }))
    await settle()
    expect(useSettingsStore.getState().runtimeConfig?.runtime.provider).toBe('mira_ai')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('can be dismissed', () => {
    useAccountStore.setState({ phase: 'signedIn', switchOffer: true })
    render(<MiraSwitchPrompt />)
    fireEvent.click(screen.getByRole('button', { name: t('accountSwitchKeep', 'en') }))
    expect(useAccountStore.getState().switchOffer).toBe(false)
  })
})
