import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '@/services/api'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useProjectStore } from '@/stores/projectStore'
import { syncTurns, TURN_SYNC_INTERVAL_MS, useTurnSync } from './useTurnSync'

const initialAgentState = useAgentStore.getState()

describe('useTurnSync', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAgentStore.setState(initialAgentState, true)
    useProjectStore.setState({ appMode: 'normal', selectedTaskId: null })
    useChatStore.setState({ activeChatId: 'chat-open' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('asks about every busy session and the open one', async () => {
    const fetchTurns = vi.spyOn(api, 'fetchActiveTurns').mockResolvedValue([])
    useAgentStore.setState({ streamingBySession: { 'PRJ-1:run:r1': true, 'PRJ-2': false } })

    await syncTurns()

    expect(fetchTurns.mock.calls.map((call) => call[0]).sort()).toEqual(['PRJ-1', 'chat-open'])
  })

  it('leaves state alone when the engine cannot answer', async () => {
    vi.spyOn(api, 'fetchActiveTurns').mockResolvedValue(null)
    useAgentStore.setState({ streamingBySession: { 'PRJ-1': true } })

    await syncTurns(['PRJ-1'])

    expect(useAgentStore.getState().streamingBySession['PRJ-1']).toBe(true)
    expect(useAgentStore.getState().turnEventsSupported).toBe(false)
  })

  it('restores a writer when opening a different Quick Chat after reconnect', async () => {
    vi.spyOn(api, 'fetchActiveTurns').mockImplementation(async (id) =>
      id === 'chat-other' ? [{ turn_id: 'writer', workflow_run_id: null }] : [])
    useAgentStore.setState({ connected: true })
    renderHook(() => useTurnSync())
    await act(async () => useChatStore.setState({ activeChatId: 'chat-other' }))
    expect(useAgentStore.getState().activeTurnIdBySession).toEqual({ 'chat-other': 'writer' })
  })

  it('does not allow a delayed poll to overwrite a queued writer’s start', async () => {
    vi.spyOn(api, 'fetchActiveTurns').mockResolvedValue([{ turn_id: 'old', workflow_run_id: null }])
    const pending = syncTurns(['chat-open'])
    useAgentStore.getState().handleWsMessage({
      type: 'turn_started', session_id: 'chat-open', content: '', metadata: { turn_id: 'queued' },
    })
    await pending
    expect(useAgentStore.getState().activeTurnIdBySession['chat-open']).toBe('queued')
  })

  it.each(['reconnect', 'workspace'])('ignores run ownership from a poll started before a %s change', async (change) => {
    vi.spyOn(api, 'fetchActiveTurns').mockResolvedValue([{ turn_id: 'old', workflow_run_id: 'run' }])
    const agent = useAgentStore.getState()
    agent.setConnected(true)
    const pending = syncTurns(['PRJ-1'])
    if (change === 'reconnect') {
      agent.setConnected(false)
      agent.setConnected(true)
    } else {
      agent.resetWorkspaceState()
    }
    await pending
    expect(useAgentStore.getState().activeTurnIdBySession).toEqual({})
    expect(agent.isSessionStreaming('PRJ-1:run:run')).toBe(false)
  })

  it('restores run ownership when opening a different project after reconnect', async () => {
    vi.spyOn(api, 'fetchActiveTurns').mockImplementation(async (id) =>
      id === 'PRJ-2' ? [{ turn_id: 'writer', workflow_run_id: 'r2' }] : [])
    useProjectStore.setState({ appMode: 'project', selectedTaskId: 'PRJ-1' })
    useAgentStore.setState({ connected: true })
    renderHook(() => useTurnSync())
    await act(async () => useProjectStore.setState({ selectedTaskId: 'PRJ-2' }))
    expect(useAgentStore.getState().activeTurnIdBySession).toEqual({ 'PRJ-2:run:r2': 'writer' })
  })

  it.each(['turn_started', 'turn_finished'] as const)('ignores a stale project poll after a run %s', async (type) => {
    vi.spyOn(api, 'fetchActiveTurns').mockResolvedValue([{ turn_id: 'old', workflow_run_id: 'r1' }])
    const pending = syncTurns(['PRJ-1'])
    useAgentStore.getState().handleWsMessage({
      type, session_id: 'PRJ-1', content: '', metadata: { turn_id: 'next', workflow_run_id: 'r1' },
    })
    await pending
    expect(useAgentStore.getState().activeTurnIdBySession['PRJ-1:run:r1']).toBe(type === 'turn_started' ? 'next' : undefined)
  })

  it('syncs on connect and then only while something looks busy', async () => {
    vi.useFakeTimers()
    const fetchTurns = vi.spyOn(api, 'fetchActiveTurns').mockResolvedValue([])
    useAgentStore.setState({ connected: true })

    renderHook(() => useTurnSync())
    expect(fetchTurns).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(TURN_SYNC_INTERVAL_MS)
    expect(fetchTurns).toHaveBeenCalledTimes(1)

    useAgentStore.setState({ streamingBySession: { 'chat-open': true } })
    await vi.advanceTimersByTimeAsync(TURN_SYNC_INTERVAL_MS)
    expect(fetchTurns).toHaveBeenCalledTimes(2)
  })
})
