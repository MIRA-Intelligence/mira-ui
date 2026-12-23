import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EngineLoginStartup } from './EngineLoginStartup'
import type { EngineLoginSettings } from '@/types/engineLogin'

const enabled: EngineLoginSettings = { supported: true, enabled: true, blockedBySystem: false }
const disabled: EngineLoginSettings = { ...enabled, enabled: false }
const original = window.electronAPI
afterEach(() => { window.electronAPI = original })
function bridge(initial = enabled) {
  let changed: ((value: EngineLoginSettings) => void) | undefined
  const unsubscribe = vi.fn()
  const api = {
    platform: 'win32',
    getEngineLoginSettings: vi.fn(async () => initial),
    setEngineLoginSettings: vi.fn(async (value: boolean) => ({ ...enabled, enabled: value })),
    onEngineLoginSettings: vi.fn((fn: typeof changed) => { changed = fn; return unsubscribe }),
  }
  window.electronAPI = api
  return { api, change: (value: EngineLoginSettings) => act(() => changed?.(value)), unsubscribe }
}
async function ready() {
  const toggle = screen.getByRole('switch')
  await waitFor(() => expect(toggle).toBeEnabled())
  return toggle
}

describe('Engine login startup option', () => {
  it('is hidden outside the Windows user bundle', async () => {
    const { api } = bridge({ ...disabled, supported: false })
    const { rerender } = render(<EngineLoginStartup lang="en" />)
    await waitFor(() => expect(screen.queryByRole('switch')).not.toBeInTheDocument())
    window.electronAPI = { ...api, platform: 'darwin' }
    rerender(<EngineLoginStartup lang="en" />)
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })
  it('shows real state and immediately saves a change without starting or stopping Engine', async () => {
    const { api } = bridge()
    render(<EngineLoginStartup lang="zh" />)
    const toggle = await ready()
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
    expect(api.setEngineLoginSettings).toHaveBeenCalledWith(false)
    expect(screen.getByText(/关闭不会停止当前任务/)).toBeInTheDocument()
  })
  it('disables repeated clicks until Windows confirms the new state', async () => {
    const { api } = bridge()
    let resolve!: (value: EngineLoginSettings) => void
    api.setEngineLoginSettings.mockReturnValue(new Promise(r => { resolve = r }))
    render(<EngineLoginStartup lang="en" />)
    const toggle = await ready()
    fireEvent.click(toggle); fireEvent.click(toggle)
    expect(toggle).toBeDisabled()
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await act(async () => resolve(disabled))
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(api.setEngineLoginSettings).toHaveBeenCalledTimes(1)
  })
  it('updates from tray changes and refreshes system changes on focus', async () => {
    const f = bridge()
    const { unmount } = render(<EngineLoginStartup lang="en" />)
    const toggle = await ready()
    f.change(disabled)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    f.api.getEngineLoginSettings.mockResolvedValue({ ...disabled, blockedBySystem: true })
    fireEvent(window, new Event('focus'))
    expect(await screen.findByText(/Windows has disabled/)).toBeInTheDocument()
    unmount()
    expect(f.unsubscribe).toHaveBeenCalledOnce()
  })
  it('keeps the confirmed state and explains a failed write', async () => {
    const { api } = bridge()
    api.setEngineLoginSettings.mockRejectedValue(Error('Denied'))
    render(<EngineLoginStartup lang="en" />)
    const toggle = await ready(); fireEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to read or change')
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(toggle).toHaveAttribute('aria-checked', 'true')
  })
  it('does not let a stale initial read overwrite a newer tray notification', async () => {
    const f = bridge()
    let resolve!: (value: EngineLoginSettings) => void
    f.api.getEngineLoginSettings.mockReturnValue(new Promise(r => { resolve = r }))
    render(<EngineLoginStartup lang="en" />)
    f.change(disabled)
    await act(async () => resolve(enabled))
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  })
})
