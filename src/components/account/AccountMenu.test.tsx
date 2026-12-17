import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AccountMenu } from './AccountMenu'
import { t } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { MockMiraAccountEngine } from '@/test/mockMiraAccountEngine'

const initialSettings = useSettingsStore.getState()

describe('AccountMenu', () => {
  let engine: MockMiraAccountEngine

  beforeEach(() => {
    engine = new MockMiraAccountEngine({ signedIn: true, pollScript: ['pending'] })
    useSettingsStore.setState({ ...initialSettings, language: 'en', deploymentMode: 'localBundle', apiUrl: engine.apiUrl }, true)
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
    vi.spyOn(window, 'open').mockReturnValue(null)
    useAccountStore.getState().reset()
  })

  afterEach(async () => {
    await useAccountStore.getState().cancelLogin()
    useAccountStore.getState().reset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('renders nothing until the account is known', () => {
    const { container } = render(<AccountMenu />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the balance and a menu when signed in', async () => {
    await useAccountStore.getState().refresh()
    render(<AccountMenu />)
    const trigger = screen.getByRole('button', { name: t('accountMenuLabel', 'en') })
    expect(trigger).toHaveTextContent('5,000.00')
    expect(trigger).not.toHaveTextContent('Event Pass')
    fireEvent.click(trigger)
    const menu = screen.getByRole('dialog', { name: t('accountMenuLabel', 'en') })
    expect(menu).toHaveTextContent('Ada')
    expect(menu).toHaveTextContent('Free')

    fireEvent.click(screen.getByRole('button', { name: t('accountRedeem', 'en') }))
    expect(useAccountStore.getState().redeemOpen).toBe(true)

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: t('accountOpenSettings', 'en') }))
    expect(useSettingsStore.getState().settingsOpen).toBe(true)

    fireEvent.click(trigger)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('accountSignOut', 'en') })) })
    expect(useAccountStore.getState().phase).toBe('signedOut')
    expect(screen.getByRole('button', { name: t('accountSignIn', 'en') })).toBeInTheDocument()
  })

  it('keeps separate expiries and removes expired credits from an open menu without changing regular credits', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T06:00:00Z'))
    useSettingsStore.setState({ language: 'zh' })
    const pass = {
      status: 'active', allowed_models: [], remaining_units: 25_000,
      starts_at: '2026-12-16T06:00:00Z', ends_at: '2026-12-16T06:01:00Z',
    }
    engine.me.event_passes = [
      pass,
      { ...pass, remaining_units: 10_000, ends_at: '2026-12-16T06:02:00Z' },
      { ...pass, status: 'scheduled' },
      { ...pass, status: 'expired' },
      { ...pass, status: 'exhausted' },
      { ...pass, starts_at: '2026-12-17T06:00:00Z', ends_at: null },
      { ...pass, ends_at: '2026-12-16T06:00:00Z' },
      { ...pass, remaining_units: 0 },
    ]
    await useAccountStore.getState().refresh()
    render(<AccountMenu />)
    const trigger = screen.getByRole('button', { name: t('accountMenuLabel', 'zh') })
    expect(trigger).toHaveAttribute('title', 'Ada · 普通积分: 5,000.00 积分 · 限时 3.50')
    fireEvent.click(trigger)
    const menu = screen.getByRole('dialog')
    expect(menu).toHaveTextContent('普通积分')
    expect(menu).toHaveTextContent('5,000.00 积分')
    expect(screen.getAllByText('限时积分')).toHaveLength(2)
    expect(screen.getAllByText(/到期/)).toHaveLength(2)
    expect(menu).toHaveTextContent('2.50 积分')
    expect(menu).toHaveTextContent('1.00 积分')

    act(() => vi.advanceTimersByTime(60_000))
    expect(trigger).toHaveTextContent('限时 1.00')
    expect(menu).not.toHaveTextContent('2.50 积分')
    act(() => vi.advanceTimersByTime(60_000))
    expect(menu).not.toHaveTextContent(/限时|到期/)
    expect(trigger).not.toHaveTextContent('限时')
    expect(menu).toHaveTextContent('5,000.00 积分')
  })

  it('offers sign-in when signed out', async () => {
    engine.signedIn = false
    await useAccountStore.getState().refresh()
    render(<AccountMenu />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('accountSignIn', 'en') })) })
    expect(useAccountStore.getState().dialog).toBe('signIn')
    expect(engine.calls('/account/login/start')).toHaveLength(1)
  })

  it('is hidden when accounts are off', async () => {
    engine.enabled = false
    await useAccountStore.getState().refresh()
    const { container } = render(<AccountMenu />)
    expect(container).toBeEmptyDOMElement()
  })

  it('is hidden in Team server mode', () => {
    useSettingsStore.setState({ deploymentMode: 'teamServer' })
    useAccountStore.setState({ phase: 'signedOut' })
    const { container } = render(<AccountMenu />)
    expect(container).toBeEmptyDOMElement()
  })
})
