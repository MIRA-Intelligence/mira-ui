import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AccountPanel, usageDayKeys } from './AccountPanel'
import { t } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { MOCK_ACCOUNT_BASE, MockMiraAccountEngine, mockMe } from '@/test/mockMiraAccountEngine'

const initialSettings = useSettingsStore.getState()

describe('usageDayKeys', () => {
  it('lists the days up to the last one, across month ends', () => {
    expect(usageDayKeys('2026-03-02', 4)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02'])
  })
})

describe('AccountPanel', () => {
  let engine: MockMiraAccountEngine

  beforeEach(async () => {
    engine = new MockMiraAccountEngine({ signedIn: true })
    engine.me = mockMe({ plan: { id: 'pro', name: 'Pro', period_end: '2027-01-02T00:00:00Z' } })
    useSettingsStore.setState({ ...initialSettings, language: 'en', deploymentMode: 'localBundle', apiUrl: engine.apiUrl }, true)
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
    useAccountStore.getState().reset()
    await useAccountStore.getState().refresh()
  })

  afterEach(() => {
    useAccountStore.getState().reset()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('shows the profile, plan, balance and 30-day usage', async () => {
    render(<AccountPanel lang="en" />)
    expect(screen.getByText('Ada')).toBeInTheDocument()
    expect(screen.getByText('ada@example.com')).toBeInTheDocument()
    expect(screen.getByText('Pro')).toBeInTheDocument()
    expect(screen.getByText(/until Jan 2, 2027/)).toBeInTheDocument()
    expect(screen.getByText('5,000.00 credits')).toBeInTheDocument()
    expect(screen.queryByText(/Event Pass/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Event Pass/)).not.toBeInTheDocument()

    const usage = screen.getByLabelText(t('accountUsageTitle', 'en'))
    expect(await within(usage).findByText('15 requests · 1,500 tokens · 1.63 credits')).toBeInTheDocument()
    expect(within(usage).getByRole('img', { name: t('accountUsageByDay', 'en') }).children).toHaveLength(30)
    const table = within(usage).getByRole('table')
    expect(within(table).getByText('deepseek-v3.2')).toBeInTheDocument()
    expect(engine.calls('/account/usage?days=30')).toHaveLength(1)
  })

  it('shows a pending balance, never the pass limit, until remaining credits sync', async () => {
    const pass = {
      status: 'active', starts_at: null, ends_at: '2099-10-18T09:30:00Z',
      remaining_units: null, allowed_models: [], cap_units: 7_000_000,
    }
    engine.me.event_passes = [pass]
    await useAccountStore.getState().refresh({ force: true })
    render(<AccountPanel lang="en" />)
    expect(await screen.findByText('Sync pending')).toBeInTheDocument()
    expect(screen.getByText('5,000.00 credits')).toBeInTheDocument()
    expect(screen.getByText(/^Expires /)).toHaveAttribute('datetime', pass.ends_at)
    expect(screen.queryByText('700.00 credits')).toBeNull()
    engine.me.event_passes = [{ ...pass, remaining_units: 250_000 }]
    await act(() => useAccountStore.getState().refresh({ force: true }))
    expect(screen.queryByText('Sync pending')).toBeNull()
    expect(screen.getByText('25.00 credits')).toBeInTheDocument()
    expect(screen.getByText('5,000.00 credits')).toBeInTheDocument()
  })

  it('shows a pending balance, never the pass limit, until remaining credits sync', async () => {
    const pass = {
      status: 'active', starts_at: null, ends_at: '2099-10-18T09:30:00Z',
      remaining_units: null, allowed_models: [], cap_units: 7_000_000,
    }
    engine.me.event_passes = [pass]
    await useAccountStore.getState().refresh({ force: true })
    render(<AccountPanel lang="en" />)
    expect(await screen.findByText('Sync pending')).toBeInTheDocument()
    expect(screen.getByText('5,000.00 credits')).toBeInTheDocument()
    expect(screen.getByText(/^Expires /)).toHaveAttribute('datetime', pass.ends_at)
    expect(screen.queryByText('700.00 credits')).toBeNull()
    engine.me.event_passes = [{ ...pass, remaining_units: 250_000 }]
    await act(() => useAccountStore.getState().refresh({ force: true }))
    expect(screen.queryByText('Sync pending')).toBeNull()
    expect(screen.getByText('25.00 credits')).toBeInTheDocument()
    expect(screen.getByText('5,000.00 credits')).toBeInTheDocument()
  })

  it('warns about debt', () => {
    useAccountStore.setState((state) => ({
      account: { ...state.account!, me: { ...state.account!.me!, balance: { units: -12_345, debt_units: 12_345 } } },
    }))
    render(<AccountPanel lang="en" />)
    expect(screen.getByText('-1.23 credits')).toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent(t('accountDebt', 'en', { amount: '1.23' }))
  })

  it('opens redeem and the account site', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<AccountPanel lang="en" />)
    fireEvent.click(screen.getByRole('button', { name: t('accountRedeem', 'en') }))
    expect(useAccountStore.getState().redeemOpen).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: `${t('accountManage', 'en')} ↗` }))
    expect(open).toHaveBeenCalledWith(`${MOCK_ACCOUNT_BASE}/`, '_blank', 'noopener,noreferrer')
  })

  it('signs out', async () => {
    render(<AccountPanel lang="en" />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('accountSignOut', 'en') })) })
    expect(engine.calls('/account/logout')).toHaveLength(1)
    expect(useAccountStore.getState().phase).toBe('signedOut')
    expect(screen.getByRole('button', { name: t('accountSignInMira', 'en') })).toBeInTheDocument()
  })

  it('runs the sign-in flow in place when signed out', async () => {
    engine.signedIn = false
    engine.pollScript = ['pending']
    vi.spyOn(window, 'open').mockReturnValue(null)
    await useAccountStore.getState().refresh({ force: true })
    render(<AccountPanel lang="en" />)
    expect(screen.getByText(t('accountSignedOutHint', 'en'))).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('accountSignInMira', 'en') })) })
    expect(screen.getByLabelText(t('accountLoginCodeLabel', 'en'))).toHaveTextContent(/^ABCD-/)
    await act(() => useAccountStore.getState().cancelLogin())
  })
})
