import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RedeemDialog } from './RedeemDialog'
import { t } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { MockMiraAccountEngine } from '@/test/mockMiraAccountEngine'

const initialSettings = useSettingsStore.getState()

function redeem(code: string) {
  fireEvent.change(screen.getByLabelText(t('redeemLabel', 'en')), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: t('redeemSubmit', 'en') }))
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
