import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  AccountApiError,
  accountSiteUrl,
  fetchAccount,
  fetchAccountUsage,
  formatCredits,
  isWebUrl,
  openAccountPage,
  pollAccountLogin,
  redeemAccountCode,
  sanitizeEngineAccount,
  startAccountLogin,
  useMiraAIProvider,
} from './account'
import { useSettingsStore } from '@/stores/settingsStore'
import { MockMiraAccountEngine } from '@/test/mockMiraAccountEngine'

describe('formatCredits', () => {
  it.each([
    [123_456, '12.35'],
    [50_000_000, '5,000.00'],
    [10_000, '1.00'],
    [0, '0.00'],
    [1, '<0.01'],
    [49, '<0.01'],
    [50, '0.01'],
    [-12_345, '-1.23'],
    [-20, '>-0.01'],
  ])('%i units → %s', (units, expected) => {
    expect(formatCredits(units)).toBe(expected)
  })
})

describe('account links', () => {
  it('only treats http(s) pages as web pages', () => {
    expect(isWebUrl('https://account.mira-intelligence.com/device?code=AB')).toBe(true)
    expect(isWebUrl('http://localhost:3000/')).toBe(true)
    expect(isWebUrl('file:///etc/passwd')).toBe(false)
    expect(isWebUrl('javascript:alert(1)')).toBe(false)
    expect(isWebUrl('not a url')).toBe(false)
  })

  it('builds site URLs from the account base', () => {
    expect(accountSiteUrl({ account_base: 'https://account.mira-intelligence.com/' })).toBe('https://account.mira-intelligence.com/')
    expect(accountSiteUrl({ account_base: 'https://account.mira-intelligence.com' }, '/redeem')).toBe('https://account.mira-intelligence.com/redeem')
  })

  it('opens only web pages', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    expect(openAccountPage('https://account.mira-intelligence.com/')).toBe(true)
    expect(openAccountPage('file:///tmp/x')).toBe(false)
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('https://account.mira-intelligence.com/', '_blank', 'noopener,noreferrer')
  })
})

describe('sanitizeEngineAccount', () => {
  it('fills defaults and refuses a signed-in account without a profile', () => {
    expect(sanitizeEngineAccount({ enabled: true, signed_in: true, me: null })).toEqual({
      enabled: true,
      signed_in: false,
      account_base: 'https://account.mira-intelligence.com',
      me: null,
      stale: false,
      error: null,
    })
    expect(sanitizeEngineAccount({ enabled: false }).enabled).toBe(false)
  })
})

describe('engine account client', () => {
  let engine: MockMiraAccountEngine

  beforeEach(() => {
    engine = new MockMiraAccountEngine()
    useSettingsStore.setState({ apiUrl: engine.apiUrl })
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads the account and bypasses the cache on refresh', async () => {
    engine.signedIn = true
    const account = await fetchAccount({ refresh: true })
    expect(account.signed_in).toBe(true)
    expect(account.me?.user.display_name).toBe('Ada')
    expect(account.me?.balance.units).toBe(50_000_000)
    expect(engine.requests.at(-1)?.path).toBe('/account?refresh=1')
  })

  it('runs the login routes', async () => {
    engine.setupRequired = true
    const start = await startAccountLogin()
    expect(start.user_code).toMatch(/^ABCD-/)
    expect(start.verification_uri_complete).toContain('/device?code=')
    const poll = await pollAccountLogin(start.flow_id)
    expect(poll.status).toBe('authorized')
    expect(poll.runtime_switched).toBe(true)
    expect(poll.runtime?.runtime.provider).toBe('mira_ai')
    expect(poll.account?.signed_in).toBe(true)
  })

  it('reads usage for the requested days', async () => {
    engine.signedIn = true
    const usage = await fetchAccountUsage(30)
    expect(engine.requests.at(-1)?.path).toBe('/account/usage?days=30')
    expect(usage.days).toHaveLength(2)
    expect(usage.models[0].model).toBe('deepseek-v3.2')
    expect(usage.totals.cost_units).toBe(16_345)
  })

  it('surfaces contract error codes', async () => {
    engine.signedIn = true
    await expect(redeemAccountCode('NOPE')).rejects.toMatchObject({ status: 400, code: 'invalid_code' })
    await redeemAccountCode('MIRA-GOOD')
    await expect(redeemAccountCode('MIRA-GOOD')).rejects.toMatchObject({ status: 409, code: 'already_redeemed' })
    await expect(redeemAccountCode('MIRA-SLOW')).rejects.toMatchObject({ status: 429, code: 'rate_limited' })
    engine.signedIn = false
    await expect(useMiraAIProvider()).rejects.toMatchObject({ status: 409, code: 'not_signed_in' })
  })

  it('reports engines without account routes as unsupported', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Not Found', { status: 404 })))
    await expect(fetchAccount()).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('reports an unreachable engine as a network error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const error = await fetchAccount().catch((err: unknown) => err)
    expect(error).toBeInstanceOf(AccountApiError)
    expect(error).toMatchObject({ status: 0, code: 'network' })
  })
})
