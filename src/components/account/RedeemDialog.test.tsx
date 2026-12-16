import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RedeemDialog } from './RedeemDialog'
import { t } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { MockMiraAccountEngine } from '@/test/mockMiraAccountEngine'

const initialSettings = useSettingsStore.getState()

function redeem(code: string) {
  const lang = useSettingsStore.getState().language
  fireEvent.change(screen.getByRole('textbox', { name: t('redeemLabel', lang) }), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: t('redeemSubmit', lang) }))
}

describe('RedeemDialog', () => {
  let engine: MockMiraAccountEngine

  beforeEach(async () => {
    engine = new MockMiraAccountEngine({ signedIn: true })
    useSettingsStore.setState({ ...initialSettings, language: 'en', deploymentMode: 'localBundle', apiUrl: engine.apiUrl }, true)
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
    useAccountStore.getState().reset()
    await useAccountStore.getState().refresh()
    useAccountStore.getState().openRedeem()
  })

  afterEach(() => {
    useAccountStore.getState().reset()
    vi.unstubAllGlobals()
  })

  it('adds credits and shows the new balance', async () => {
    render(<RedeemDialog />)
    redeem('mira-good')
    expect(await screen.findByRole('status')).toHaveTextContent(t('redeemCreditsAdded', 'en', { amount: '100.00' }))
    expect(screen.getByRole('status')).toHaveTextContent('5,100.00 credits')
    expect(engine.calls('/account/redeem')[0].body).toEqual({ code: 'MIRA-GOOD' })
  })

  it('reports a scheduled pass without changing regular credits, even if the account refresh fails', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      kind: 'event', credits_units: 20_000_000, balance: { units: 0, debt_units: 0 },
      event: { status: 'scheduled', starts_at: '2099-04-15T18:00:00Z', allowed_models: ['GLM-5.4', 'C-S-5.5'] },
    })).mockRejectedValueOnce(new TypeError('offline'))
    render(<RedeemDialog />)
    redeem('MIRA-EVENT')
    const notice = await screen.findByRole('status')
    expect(notice).toHaveTextContent('Event Pass scheduled: GLM-5.4, C-S-5.5')
    expect(notice).toHaveTextContent('Starts')
    expect(notice).not.toHaveTextContent(/credits|balance/i)
    expect(useAccountStore.getState().account?.me?.balance.units).toBe(50_000_000)
  })

  it.each([
    [null, '待同步'],
    [123_400, '12.34 积分'],
  ] as const)('only uses remaining event credits (%s) in the redemption notice', async (remaining, text) => {
    useSettingsStore.setState({ language: 'zh' })
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      kind: 'event', credits_units: 20_000_000,
      event: { status: 'active', ends_at: '2099-06-10T12:30:00Z', remaining_units: remaining, cap_units: 20_000_000 },
    }))
    render(<RedeemDialog />)
    redeem('MIRA-EVENT')
    const notice = await screen.findByRole('status')
    expect(notice).toHaveTextContent('活动通行证已兑换')
    expect(notice).toHaveTextContent('限时积分')
    expect(notice).toHaveTextContent(text)
    expect(notice).toHaveTextContent('到期')
    expect(notice).not.toHaveTextContent(/2,000|普通积分|积分余额|切换/)
    expect(engine.calls('/account/use-mira-ai')).toHaveLength(0)
  })

  it('does not expose internal error messages', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      error: { code: 'unknown', message: 'internal details' },
    }, { status: 500 }))
    render(<RedeemDialog />)
    redeem('MIRA-EVENT')
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Please try again later.')
    expect(notice).not.toHaveTextContent('internal details')
  })

  it('shows a plan that was extended', async () => {
    render(<RedeemDialog />)
    redeem('MIRA-PRO')
    expect(await screen.findByRole('status')).toHaveTextContent(/Pro is active until/)
  })

  it.each([
    ['NOPE', 'redeemInvalid'],
    ['MIRA-SLOW', 'redeemRateLimited'],
  ] as const)('explains %s', async (code, key) => {
    render(<RedeemDialog />)
    redeem(code)
    expect(await screen.findByRole('alert')).toHaveTextContent(t(key, 'en'))
  })

  it('explains a code that was already redeemed', async () => {
    render(<RedeemDialog />)
    redeem('MIRA-GOOD')
    await screen.findByRole('status')
    redeem('MIRA-GOOD')
    expect(await screen.findByRole('alert')).toHaveTextContent(t('redeemAlready', 'en'))
  })

  it('asks to sign in first when signed out', async () => {
    engine.signedIn = false
    await act(() => useAccountStore.getState().refresh({ force: true }))
    vi.spyOn(window, 'open').mockReturnValue(null)
    render(<RedeemDialog />)
    expect(screen.getByText(t('redeemNotSignedIn', 'en'))).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: t('accountSignInToMira', 'en') }))
    expect(useAccountStore.getState().redeemOpen).toBe(false)
    expect(useAccountStore.getState().dialog).toBe('signIn')
  })
})
