import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ACCOUNT_FOCUS_REFRESH_INTERVAL_MS, ACCOUNT_TURN_REFRESH_DELAY_MS, useAccountSync } from './useAccountSync'
import { useAccountStore } from '@/stores/accountStore'
import { useAgentStore } from '@/stores/agentStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { MockMiraAccountEngine, mockRuntimePayload } from '@/test/mockMiraAccountEngine'

const initialSettings = useSettingsStore.getState()

function finishTurn(session: string, turnId: string) {
  act(() => {
    useAgentStore.setState((state) => ({
      lastTurnEndBySession: { ...state.lastTurnEndBySession, [session]: { turnId, stopReason: 'completed' } },
    }))
  })
}

describe('useAccountSync', () => {
  let engine: MockMiraAccountEngine

  beforeEach(() => {
    vi.useFakeTimers()
    engine = new MockMiraAccountEngine({ signedIn: true })
    useSettingsStore.setState({
      ...initialSettings,
      deploymentMode: 'localBundle',
      apiUrl: engine.apiUrl,
      engineStatus: 'compatible',
      runtimeConfig: mockRuntimePayload('mira_ai', 'mira_ai/deepseek-v3.2'),
    }, true)
    useAgentStore.setState({ lastTurnEndBySession: {} })
    vi.stubGlobal('fetch', vi.fn(engine.fetch))
  })

  afterEach(() => {
    useAccountStore.getState().reset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('loads the account once the engine answers', async () => {
    useSettingsStore.setState({ engineStatus: 'unknown' })
    renderHook(() => useAccountSync())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(engine.calls('/account')).toHaveLength(0)

    act(() => useSettingsStore.setState({ engineStatus: 'setup_required' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(engine.calls('/account')).toHaveLength(1)
    expect(useAccountStore.getState().phase).toBe('signedIn')
  })

  it('refreshes once after a burst of Mira AI turns', async () => {
    renderHook(() => useAccountSync())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    finishTurn('chat-1', 't1')
    finishTurn('chat-2', 't2')
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCOUNT_TURN_REFRESH_DELAY_MS) })
    expect(engine.calls('/account?refresh=1')).toHaveLength(1)

    // A turn that just started (its last end removed) is not a finished turn.
    act(() => useAgentStore.setState({ lastTurnEndBySession: {} }))
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCOUNT_TURN_REFRESH_DELAY_MS) })
    expect(engine.calls('/account?refresh=1')).toHaveLength(1)
  })

  it('does not refresh after turns of another provider', async () => {
    useSettingsStore.setState({ runtimeConfig: mockRuntimePayload('deepseek', 'deepseek-chat') })
    renderHook(() => useAccountSync())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    finishTurn('chat-1', 't1')
    await act(async () => { await vi.advanceTimersByTimeAsync(ACCOUNT_TURN_REFRESH_DELAY_MS) })
    expect(engine.calls('/account?refresh=1')).toHaveLength(0)
  })

  it('refreshes on focus at most once a minute', async () => {
    renderHook(() => useAccountSync())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(engine.calls('/account?refresh=1')).toHaveLength(0)

    await act(async () => { await vi.advanceTimersByTimeAsync(ACCOUNT_FOCUS_REFRESH_INTERVAL_MS) })
    act(() => { window.dispatchEvent(new Event('focus')) })
    act(() => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(engine.calls('/account?refresh=1')).toHaveLength(1)
  })

  it('stays out of Team server mode', async () => {
    useSettingsStore.setState({ deploymentMode: 'teamServer' })
    renderHook(() => useAccountSync())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(engine.requests).toHaveLength(0)
  })
})
