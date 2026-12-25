import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as api from '@/services/runtimeConfig'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAgentStore } from '@/stores/agentStore'
import { useReasoningCatalogue } from './useReasoningCatalogue'

function config(base: string, expires = 0): api.RuntimeConfigPayload {
  return {
    providers: { custom: { api_base: base } },
    runtime: {
      provider: 'custom', model: 'alias', reasoning_effort: 'high',
      reasoning_catalogue: { provider: 'custom', expires_at: expires },
      reasoning_effort_options: expires ? ['high'] : [],
    },
  } as unknown as api.RuntimeConfigPayload
}

beforeEach(() => {
  useAgentStore.setState({ connected: true })
  useSettingsStore.setState({ deploymentMode: 'localBundle', apiUrl: 'http://localhost:8888/api', runtimeConfig: config('a') })
  vi.spyOn(api, 'fetchProviderModels').mockResolvedValue({ provider: 'custom', api_base: 'a', cached: false, models: [] })
  vi.spyOn(api, 'fetchRuntimeConfig').mockResolvedValue(config('a', Date.now() / 1000 + 3600))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('refreshes only the selected provider and waits for expiry before the next request', async () => {
  vi.useFakeTimers()
  renderHook(useReasoningCatalogue)
  await act(async () => { await vi.advanceTimersByTimeAsync(5) })
  expect(api.fetchProviderModels).toHaveBeenCalledWith('custom', expect.objectContaining({ signal: expect.any(AbortSignal) }))
  expect(useSettingsStore.getState().runtimeConfig?.runtime.reasoning_effort_options).toEqual(['high'])
  await act(async () => { await vi.advanceTimersByTimeAsync(3599_000) })
  expect(api.fetchProviderModels).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(api.fetchProviderModels).toHaveBeenCalledTimes(2)
})

it('ignores stale results after switching the same provider to a different endpoint', async () => {
  let resolve!: (cfg: api.RuntimeConfigPayload) => void
  vi.mocked(api.fetchRuntimeConfig).mockReturnValueOnce(new Promise(done => { resolve = done }))
  renderHook(useReasoningCatalogue)
  await waitFor(() => expect(api.fetchRuntimeConfig).toHaveBeenCalled())
  const next = config('b', Date.now() / 1000 + 3600)
  act(() => useSettingsStore.setState({ runtimeConfig: next }))
  await act(async () => resolve(config('a', 1)))
  expect(useSettingsStore.getState().runtimeConfig).toBe(next)
})

it('backs off after a failed discovery and does not touch provider-managed team settings', async () => {
  vi.useFakeTimers()
  vi.mocked(api.fetchProviderModels).mockRejectedValue(new Error('offline'))
  renderHook(useReasoningCatalogue)
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(api.fetchProviderModels).toHaveBeenCalledTimes(1)
  act(() => useSettingsStore.setState({ runtimeConfig: { ...config('a'), scope: 'team' } }))
  await act(async () => { await vi.advanceTimersByTimeAsync(3600_000) })
  expect(api.fetchProviderModels).toHaveBeenCalledTimes(1)
})

it('syncs rejected levels from the engine on error without polling the upstream model list', async () => {
  vi.useFakeTimers()
  const fresh = config('a', Date.now() / 1000 + 86400)
  useSettingsStore.setState({ runtimeConfig: fresh })
  vi.mocked(api.fetchRuntimeConfig).mockResolvedValueOnce({
    ...fresh, runtime: { ...fresh.runtime, reasoning_effort_source: 'rejected', reasoning_effort_options: [] },
  }).mockResolvedValue(fresh)
  renderHook(useReasoningCatalogue)
  await act(async () => {
    useAgentStore.setState({ lastTurnEndBySession: { a: { stopReason: 'error', turnId: '1' } } })
  })
  expect(useSettingsStore.getState().runtimeConfig?.runtime.reasoning_effort_options).toEqual([])
  await act(async () => { await vi.advanceTimersByTimeAsync(3600_001) })
  expect(useSettingsStore.getState().runtimeConfig?.runtime.reasoning_effort_options).toEqual(['high'])
  expect(api.fetchProviderModels).not.toHaveBeenCalled()
})
