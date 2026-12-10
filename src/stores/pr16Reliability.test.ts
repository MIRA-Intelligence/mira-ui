import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from './agentStore'
import { useSettingsStore } from './settingsStore'
import { useSkillPluginsStore } from './skillPluginsStore'
import { getInviteUrl, submitFeedback } from '@/services/feedback'

describe('PR-16 UI store & service reliability', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    useAgentStore.getState().resetWorkspaceState()
  })

  it('stop_ack and clearLogs clean up composite workflow run session keys', () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({
      type: 'stream_delta',
      session_id: 'proj-1',
      content: 'partial',
      metadata: { workflow_run_id: 'run-42' },
    })
    expect(useAgentStore.getState().streamingBySession['proj-1:run:run-42']).toBe(true)

    store.handleWsMessage({
      type: 'stop_ack',
      session_id: 'proj-1',
      content: '',
    })
    expect(useAgentStore.getState().isSessionStreaming('proj-1:run:run-42')).toBe(false)
    expect(
      useAgentStore.getState().logsByProject['proj-1:run:run-42']?.some((e) => e.metadata?._streaming),
    ).toBe(false)

    store.clearLogs('proj-1')
    expect(useAgentStore.getState().logsByProject['proj-1:run:run-42']).toBeUndefined()
  })

  it('stream_reset removes an active streaming entry even after an intervening progress entry', () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({ type: 'stream_delta', session_id: 's1', content: 'draft' })
    store.addLog('s1', { id: 'p1', timestamp: new Date().toISOString(), content: 'tool hint', type: 'progress' })
    store.handleWsMessage({ type: 'stream_reset', session_id: 's1', content: '' })

    const logs = useAgentStore.getState().logsByProject['s1'] ?? []
    expect(logs.some((e) => e.metadata?._streaming)).toBe(false)
    expect(logs.some((e) => e.id === 'p1')).toBe(true)
  })

  it('settingsStore.persist does not throw when localStorage quota is exceeded', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError')
    })
    expect(() => useSettingsStore.getState().setTheme('dark')).not.toThrow()
    expect(useSettingsStore.getState().theme).toBe('dark')
  })

  it('skillPluginsStore.load surfaces fetch failures instead of silently clearing plugins', async () => {
    useSkillPluginsStore.setState({ plugins: [{ id: 'existing' } as never], error: null })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('server down', { status: 500 }))

    await useSkillPluginsStore.getState().load('__global__')
    expect(useSkillPluginsStore.getState().error).toBeTruthy()
    expect(useSkillPluginsStore.getState().plugins).toHaveLength(1)
  })

  it('feedback service never returns a PLACEHOLDER invite URL and sets queued=false when config fetch fails', async () => {
    expect(getInviteUrl()).toBeNull()
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network offline'))
    const outcome = await submitFeedback({
      type: 'bug',
      severity: 'normal',
      title: 'Test',
      body: 'Body',
      contact: null,
      route: '/projects',
      locale: 'en',
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.queued).toBe(false)
  })
})
