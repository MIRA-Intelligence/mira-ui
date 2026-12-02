import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/engine', () => ({
  refreshEngineStatus: vi.fn(async () => ({ status: 'compatible', message: '', version: '0.6.0', uptimeSeconds: 1 })),
}))

import { refreshEngineStatus } from '@/services/engine'
import { shouldOfferOnboarding, useAccountStore, usesMiraAI } from './accountStore'
import { useSettingsStore } from './settingsStore'
import { MockMiraAccountEngine, mockRuntimePayload } from '@/test/mockMiraAccountEngine'

const initialSettings = useSettingsStore.getState()

// Let the poll's fetch and the store updates after it settle.
async function flush() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

async function advance(seconds: number) {
  await vi.advanceTimersByTimeAsync(seconds * 1000)
  await flush()
}

describe('accountStore', () => {
  let engine: MockMiraAccountEngine
  let open: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers()
    engine = new MockMiraAccountEngine()
    useSettingsStore.setState({ ...initialSettings, deploymentMode: 'localBundle', apiUrl: engine.apiUrl, runtimeConfig: null }, true)
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
    open = vi.spyOn(window, 'open').mockReturnValue(null)
    useAccountStore.getState().reset()
    useAccountStore.setState({ onboardingDismissed: false })
  })

  afterEach(() => {
    useAccountStore.getState().reset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('loads the phase from the engine', async () => {
    await useAccountStore.getState().refresh()
    expect(useAccountStore.getState().phase).toBe('signedOut')
    engine.signedIn = true
    await useAccountStore.getState().refresh({ force: true })
    expect(useAccountStore.getState().phase).toBe('signedIn')
    expect(useAccountStore.getState().account?.me?.user.email).toBe('ada@example.com')
    engine.enabled = false
    await useAccountStore.getState().refresh({ force: true })
    expect(useAccountStore.getState().phase).toBe('disabled')
  })

  it('treats an engine without account routes as disabled', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    await useAccountStore.getState().refresh()
    expect(useAccountStore.getState().phase).toBe('disabled')
  })

  it('keeps the phase when the engine cannot be reached', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await useAccountStore.getState().refresh({ force: true })
    expect(useAccountStore.getState().phase).toBe('signedIn')
    expect(useAccountStore.getState().error).toContain('Failed to fetch')
  })

  it('does nothing in Team server mode', async () => {
    useSettingsStore.setState({ deploymentMode: 'teamServer' })
    await useAccountStore.getState().refresh()
    expect(engine.requests).toHaveLength(0)
    expect(useAccountStore.getState().phase).toBe('unknown')
  })

  it('opens the browser, polls at the interval and honours slow_down', async () => {
    engine.pollScript = ['pending', 'slow_down', 'pending', 'authorized']
    await useAccountStore.getState().refresh()
    await useAccountStore.getState().startLogin()

    const login = useAccountStore.getState().login
    expect(login?.status).toBe('pending')
    expect(login?.user_code).toMatch(/^ABCD-/)
    expect(open).toHaveBeenCalledWith(login?.verification_uri_complete, '_blank', 'noopener,noreferrer')

    await advance(4.9)
    expect(engine.calls('/account/login/poll')).toHaveLength(0)
    await advance(0.1)
    expect(engine.calls('/account/login/poll')).toHaveLength(1)
    await advance(5)
    expect(useAccountStore.getState().login).toMatchObject({ status: 'slow_down', interval: 10 })
    await advance(5)
    expect(engine.calls('/account/login/poll')).toHaveLength(2)
    await advance(5)
    expect(engine.calls('/account/login/poll')).toHaveLength(3)
    await advance(10)
    expect(engine.calls('/account/login/poll')).toHaveLength(4)
    expect(useAccountStore.getState().login?.status).toBe('authorized')
    expect(useAccountStore.getState().phase).toBe('signedIn')
  })

  it('stops on expired and denied', async () => {
    engine.pollScript = ['expired']
    await useAccountStore.getState().startLogin()
    await advance(5)
    expect(useAccountStore.getState().login?.status).toBe('expired')
    await advance(30)
    expect(engine.calls('/account/login/poll')).toHaveLength(1)

    engine.pollScript = ['denied']
    await useAccountStore.getState().startLogin()
    await advance(5)
    expect(useAccountStore.getState().login?.status).toBe('denied')
    expect(useAccountStore.getState().phase).not.toBe('signedIn')
  })

  it('expires the code on the client when the engine keeps answering pending', async () => {
    engine.pollScript = ['pending']
    await useAccountStore.getState().startLogin()
    await advance(600)
    expect(useAccountStore.getState().login?.status).toBe('expired')
    const flowId = useAccountStore.getState().login?.flow_id
    expect(engine.flows.get(flowId!)?.cancelled).toBe(true)
  })

  it('keeps polling through a transient engine error', async () => {
    engine.pollScript = ['authorized']
    await useAccountStore.getState().startLogin()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await advance(5)
    expect(useAccountStore.getState().login).toMatchObject({ status: 'pending', error: expect.stringContaining('Failed to fetch') })
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
    await advance(5)
    expect(useAccountStore.getState().login?.status).toBe('authorized')
  })

  it('applies the runtime and probes the engine again when sign-in finished setup', async () => {
    engine.setupRequired = true
    await useAccountStore.getState().startLogin()
    await advance(5)
    expect(useSettingsStore.getState().runtimeConfig?.runtime.provider).toBe('mira_ai')
    expect(refreshEngineStatus).toHaveBeenCalledTimes(1)
    expect(useAccountStore.getState().switchOffer).toBe(false)
  })

  it('offers Mira AI when another provider already works', async () => {
    useSettingsStore.setState({ runtimeConfig: mockRuntimePayload('deepseek', 'deepseek-chat') })
    await useAccountStore.getState().startLogin()
    await advance(5)
    expect(useAccountStore.getState().switchOffer).toBe(true)
    expect(refreshEngineStatus).not.toHaveBeenCalled()

    useSettingsStore.setState({ engineStatus: 'compatible' })
    engine.signedIn = false
    expect(await useAccountStore.getState().useMiraAI()).toBe(false)
    expect(useAccountStore.getState().actionError).toBe('Sign in to Mira first.')
    expect(useAccountStore.getState().error).toBeNull()
    engine.signedIn = true
    expect(await useAccountStore.getState().useMiraAI()).toBe(true)
    expect(useAccountStore.getState().actionError).toBeNull()
    expect(useSettingsStore.getState().runtimeConfig?.runtime.model).toBe('mira_ai/deepseek-v3.2')
    expect(useAccountStore.getState().switchOffer).toBe(false)
  })

  it('cancels a pending code and stops polling', async () => {
    engine.pollScript = ['pending']
    await useAccountStore.getState().startLogin()
    const flowId = useAccountStore.getState().login?.flow_id
    await useAccountStore.getState().cancelLogin()
    expect(useAccountStore.getState().login).toBeNull()
    expect(engine.flows.get(flowId!)?.cancelled).toBe(true)
    await advance(30)
    expect(engine.calls('/account/login/poll')).toHaveLength(0)
  })

  it('reports a failed start', async () => {
    engine.enabled = false
    await useAccountStore.getState().startLogin()
    expect(useAccountStore.getState().login).toMatchObject({ status: 'error', error: 'accounts_disabled' })
  })

  it('signs out and re-probes when Mira AI was the provider', async () => {
    engine.signedIn = true
    useSettingsStore.setState({ runtimeConfig: mockRuntimePayload('mira_ai', 'mira_ai/deepseek-v3.2') })
    await useAccountStore.getState().refresh()
    expect(await useAccountStore.getState().logout()).toBe(true)
    expect(useAccountStore.getState().phase).toBe('signedOut')
    expect(useAccountStore.getState().onboardingDismissed).toBe(true)
    expect(refreshEngineStatus).toHaveBeenCalledTimes(1)
  })

  it('redeems codes and reports contract errors', async () => {
    engine.signedIn = true
    await useAccountStore.getState().refresh()
    const store = useAccountStore.getState()

    const ok = await store.redeem(' MIRA-GOOD ')
    expect(ok).toMatchObject({ ok: true, result: { kind: 'credits', credits_units: 1_000_000 } })
    expect(useAccountStore.getState().account?.me?.balance.units).toBe(51_000_000)

    expect(await store.redeem('MIRA-GOOD')).toMatchObject({ ok: false, code: 'already_redeemed' })
    expect(await store.redeem('NOPE')).toMatchObject({ ok: false, code: 'invalid_code' })
    expect(await store.redeem('MIRA-SLOW')).toMatchObject({ ok: false, code: 'rate_limited' })

    const plan = await store.redeem('MIRA-PRO')
    expect(plan).toMatchObject({ ok: true, result: { kind: 'plan_days', plan: { id: 'pro', status: 'active' } } })
    expect(useAccountStore.getState().account?.me?.plan.name).toBe('Pro')
  })

  it('opens the sign-in dialog with a fresh code, and closing it cancels the code', async () => {
    engine.pollScript = ['pending']
    useAccountStore.getState().openSignIn()
    await flush()
    expect(useAccountStore.getState().dialog).toBe('signIn')
    expect(useAccountStore.getState().login?.status).toBe('pending')
    useAccountStore.getState().closeDialog()
    await flush()
    expect(useAccountStore.getState().dialog).toBeNull()
    expect(useAccountStore.getState().login).toBeNull()
    expect(useAccountStore.getState().onboardingDismissed).toBe(false)

    useAccountStore.getState().openDialog('onboarding')
    useAccountStore.getState().closeDialog()
    expect(useAccountStore.getState().onboardingDismissed).toBe(true)
  })

  it('does not show a sign-in finished elsewhere when the dialog opens', async () => {
    await useAccountStore.getState().startLogin()
    await advance(5)
    expect(useAccountStore.getState().login?.status).toBe('authorized')
    useAccountStore.getState().openDialog('onboarding')
    expect(useAccountStore.getState().login).toBeNull()
  })
})

describe('usesMiraAI', () => {
  it('detects Mira AI as provider, role provider or model prefix', () => {
    expect(usesMiraAI(null)).toBe(false)
    expect(usesMiraAI(mockRuntimePayload('deepseek', 'deepseek-chat'))).toBe(false)
    expect(usesMiraAI(mockRuntimePayload('mira_ai', 'mira_ai/x'))).toBe(true)
    expect(usesMiraAI(mockRuntimePayload('auto', 'mira_ai/x'))).toBe(true)
    const roles = mockRuntimePayload('deepseek', 'deepseek-chat')
    roles.runtime.critic_provider = 'mira_ai'
    expect(usesMiraAI(roles)).toBe(true)
  })
})

describe('shouldOfferOnboarding', () => {
  const base = {
    deploymentMode: 'localBundle' as const,
    engineStatus: 'setup_required' as const,
    setupCode: 'missing_runtime' as const,
    phase: 'signedOut' as const,
    dismissed: false,
  }

  it('offers sign-in when the engine has no usable provider', () => {
    expect(shouldOfferOnboarding(base)).toBe(true)
    expect(shouldOfferOnboarding({ ...base, setupCode: 'missing_api_key' })).toBe(true)
    expect(shouldOfferOnboarding({ ...base, phase: 'signedIn' })).toBe(true)
  })

  it.each([
    ['dismissed', { dismissed: true }],
    ['connected', { engineStatus: 'compatible' as const }],
    ['unreachable', { engineStatus: 'unreachable' as const }],
    ['missing api base', { setupCode: 'missing_api_base' as const }],
    ['unknown provider', { setupCode: 'unknown_provider' as const }],
    ['no setup code', { setupCode: null }],
    ['accounts disabled', { phase: 'disabled' as const }],
    ['account not loaded', { phase: 'unknown' as const }],
    ['team server', { deploymentMode: 'teamServer' as const }],
  ])('not when %s', (_label, patch) => {
    expect(shouldOfferOnboarding({ ...base, ...patch })).toBe(false)
  })
})
