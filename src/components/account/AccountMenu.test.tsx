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
