import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAgentStore } from './agentStore'
import { useProjectStore } from './projectStore'
import { useSkillPluginsStore } from './skillPluginsStore'

const initialAgentState = useAgentStore.getState()
const initialProjectState = useProjectStore.getState()

describe('agentStore hydrateLogs', () => {
  beforeEach(() => {
    useAgentStore.setState(initialAgentState, true)
  })

  it('hydrates full history when project logs are empty', () => {
    const history = [
      {
        id: 'history-PRJ-0005-0-user',
        timestamp: '2026-04-08T10:00:00.000Z',
        content: 'first question',
        type: 'response' as const,
        metadata: { _user: true },
      },
      {
        id: 'history-PRJ-0005-1-assistant',
        timestamp: '2026-04-08T10:00:03.000Z',
        content: 'first answer',
        type: 'response' as const,
        metadata: {},
      },
    ]

    useAgentStore.getState().hydrateLogs('PRJ-0005', history)
    expect(useAgentStore.getState().logsByProject['PRJ-0005']).toEqual(history)
  })

  it('merges missing history even when recent logs already exist', () => {
    useAgentStore.setState({
      logsByProject: {
        'PRJ-0005': [
          {
            id: 'live-user',
            timestamp: '2026-04-08T10:00:00.000Z',
            content: 'first question',
            type: 'response',
            metadata: { _user: true },
          },
          {
            id: 'live-assistant-latest',
            timestamp: '2026-04-08T10:10:00.000Z',
            content: 'latest response only in memory',
            type: 'response',
            metadata: {},
          },
        ],
      },
    })

    const history = [
      {
        id: 'history-PRJ-0005-0-user',
        timestamp: '2026-04-08T10:00:00.000Z',
        content: 'first question',
        type: 'response' as const,
        metadata: { _user: true },
      },
      {
        id: 'history-PRJ-0005-1-assistant',
        timestamp: '2026-04-08T10:00:03.000Z',
        content: 'first answer',
        type: 'response' as const,
        metadata: {},
      },
    ]

    const store = useAgentStore.getState()
    store.hydrateLogs('PRJ-0005', history)
    store.hydrateLogs('PRJ-0005', history)

    expect(useAgentStore.getState().logsByProject['PRJ-0005']).toEqual([
      history[0],
      history[1],
      {
        id: 'live-assistant-latest',
        timestamp: '2026-04-08T10:10:00.000Z',
        content: 'latest response only in memory',
        type: 'response',
        metadata: {},
      },
    ])
  })

  it('does not duplicate the optimistic initial prompt when server history uses a different timestamp', () => {
    // Optimistic user message added on project creation (client timestamp).
    useAgentStore.setState({
      logsByProject: {
        liqa2: [
          {
            id: 'user-1751386752345',
            timestamp: '2026-07-01T08:19:12.345Z',
            content: 'New research project initialized.\n\n## Research Description\n...',
            type: 'response',
            metadata: { _user: true },
          },
        ],
      },
    })

    // Same message loaded back from the engine with the server timestamp.
    const history = [
      {
        id: 'history-liqa2-0-user',
        timestamp: '2026-07-01T16:19:12',
        content: 'New research project initialized.\n\n## Research Description\n...',
        type: 'response' as const,
        metadata: { _user: true },
      },
    ]

    useAgentStore.getState().hydrateLogs('liqa2', history)

    const logs = useAgentStore.getState().logsByProject['liqa2']
    expect(logs).toHaveLength(1)
    expect(logs[0].id).toBe('history-liqa2-0-user')
  })

  it('keeps genuinely repeated messages in server history', () => {
    const history = [
      {
        id: 'history-PRJ-0007-0-user',
        timestamp: '2026-04-08T10:00:00.000Z',
        content: 'continue',
        type: 'response' as const,
        metadata: { _user: true },
      },
      {
        id: 'history-PRJ-0007-1-user',
        timestamp: '2026-04-08T10:05:00.000Z',
        content: 'continue',
        type: 'response' as const,
        metadata: { _user: true },
      },
    ]

    useAgentStore.getState().hydrateLogs('PRJ-0007', history)
    expect(useAgentStore.getState().logsByProject['PRJ-0007']).toEqual(history)
  })
})

describe('agentStore plan refreshes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useAgentStore.setState(initialAgentState, true)
    useProjectStore.setState(initialProjectState, true)
  })

  afterEach(() => {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('forces plan entry when a project response advertises pending questions', () => {
    const refreshPlan = vi.fn().mockResolvedValue(undefined)
    useProjectStore.setState({ refreshPlan })

    useAgentStore.getState().handleWsMessage({
      type: 'response',
      session_id: 'PRJ-0001',
      content: 'Plan questions are ready',
      metadata: { _plan_phase: 'questions' },
    })

    expect(refreshPlan).toHaveBeenCalledWith('PRJ-0001', { enterPlan: true })
  })

  it('refreshes custom project ids from project metadata', () => {
    const refreshPlan = vi.fn().mockResolvedValue(undefined)
    useProjectStore.setState({ refreshPlan })

    useAgentStore.getState().handleWsMessage({
      type: 'response',
      session_id: 'brain-age-inference',
      content: 'Plan questions are ready',
      metadata: { _plan_phase: 'questions', project_id: 'brain-age-inference' },
    })

    expect(refreshPlan).toHaveBeenCalledWith('brain-age-inference', { enterPlan: true })
  })

  it('clears thinking state when auto-run reports a terminal stop reason', () => {
    const refreshPlan = vi.fn().mockResolvedValue(undefined)
    useProjectStore.setState({ refreshPlan })
    const store = useAgentStore.getState()
    store.markSessionPending('PRJ-0001')

    store.handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-0001',
      content: 'auto-run stop reason: queue exhausted, no replan condition met',
    })

    expect(useAgentStore.getState().isSessionStreaming('PRJ-0001')).toBe(false)
    expect(refreshPlan).toHaveBeenCalledWith('PRJ-0001')
  })
})

describe('agentStore token streaming', () => {
  beforeEach(() => {
    useAgentStore.setState(initialAgentState, true)
  })

  it('accumulates stream deltas into a single growing assistant entry', () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'Hel' })
    // The first token shows synchronously; later ones are coalesced per frame.
    expect(useAgentStore.getState().logsByProject['PRJ-S'][0].content).toBe('Hel')
    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'l' })
    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'o' })
    expect(useAgentStore.getState().logsByProject['PRJ-S'][0].content).toBe('Hel')
    store.flushStreamDeltas()

    const logs = useAgentStore.getState().logsByProject['PRJ-S']
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ type: 'response', content: 'Hello', metadata: { _streaming: true } })
    expect(useAgentStore.getState().isSessionStreaming('PRJ-S')).toBe(true)
  })

  it('withdraws the partial reply on stream_reset and keeps the session busy', () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'half-' })
    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'baked' })
    store.handleWsMessage({ type: 'stream_reset', session_id: 'PRJ-S', content: '' })
    expect(useAgentStore.getState().logsByProject['PRJ-S']).toEqual([])
    expect(useAgentStore.getState().isSessionStreaming('PRJ-S')).toBe(true)

    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'whole reply' })
    store.handleWsMessage({ type: 'stream_end', session_id: 'PRJ-S', content: '' })
    const logs = useAgentStore.getState().logsByProject['PRJ-S']
    expect(logs.map((e) => e.content)).toEqual(['whole reply'])
  })

  it('flushes buffered deltas before a non-delta event for the session', () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'a' })
    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'b' })
    store.handleWsMessage({ type: 'stream_end', session_id: 'PRJ-S', content: '' })
    const logs = useAgentStore.getState().logsByProject['PRJ-S']
    expect(logs).toHaveLength(1)
    expect(logs[0].content).toBe('ab')
    expect(logs[0].metadata?._streaming).toBeUndefined()
  })

  it('finalizes the streamed entry and clears streaming on stream_end', () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: 'done' })
    store.handleWsMessage({ type: 'stream_end', session_id: 'PRJ-S', content: '' })

    const logs = useAgentStore.getState().logsByProject['PRJ-S']
    expect(logs).toHaveLength(1)
    expect(logs[0].content).toBe('done')
    expect(logs[0].metadata?._streaming).toBeUndefined()
    expect(useAgentStore.getState().isSessionStreaming('PRJ-S')).toBe(false)
  })

  it('ignores empty deltas', () => {
    useAgentStore.getState().handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: '' })
    expect(useAgentStore.getState().logsByProject['PRJ-S']).toBeUndefined()
  })

  it('keeps overlapping Team roles separate when the final frame only repeats the speaker or stream id', () => {
    const store = useAgentStore.getState()
    const session_id = 'PRJ-S'
    const key = 'PRJ-S:run:one'
    const base = { session_id, content: '', metadata: { workflow_run_id: 'one' } }
    store.handleWsMessage({ ...base, type: 'stream_delta', content: 'Plan',
      metadata: { ...base.metadata, speaker: 'supervisor', stream_id: 's' } })
    store.handleWsMessage({ ...base, type: 'stream_delta', content: 'Review',
      metadata: { ...base.metadata, speaker: 'critic', stream_id: 'c' } })
    store.handleWsMessage({ ...base, type: 'stream_delta', content: ' updated',
      metadata: { ...base.metadata, speaker: 'supervisor', stream_id: 's' } })
    store.handleWsMessage({ ...base, type: 'stream_end', metadata: { ...base.metadata, speaker: 'supervisor' } })
    expect(store.getProjectLogs(key).map((entry) => entry.content)).toEqual(['Plan updated', 'Review'])
    expect(useAgentStore.getState().activeSpeakerBySession[key]).toBe('critic')
    expect(store.getProjectLogs(key)[0].metadata?._streaming).toBeUndefined()
    expect(store.getProjectLogs(key)[1].metadata).toMatchObject({ speaker: 'critic', _streaming: true })
    expect(store.isSessionStreaming(key)).toBe(true)
    const attachments = [{ id: 'delivery' }]
    store.handleWsMessage({ ...base, type: 'stream_end', metadata: { ...base.metadata, stream_id: 'c', attachments } })
    expect(store.getProjectLogs(key)[1].metadata).toMatchObject({ speaker: 'critic', workflow_run_id: 'one', attachments })
    expect(store.isSessionStreaming(key)).toBe(false)
  })

  it('separates concurrent Student tasks without stream ids and resets only the retrying task', () => {
    const store = useAgentStore.getState()
    const session_id = 'chat-students'
    const delta = (task_id: string, content: string) => store.handleWsMessage({
      type: 'stream_delta', session_id, content, metadata: { task_id, speaker: 'student' },
    })
    delta('a', 'First')
    delta('b', 'Other')
    delta('a', ' result')
    store.handleWsMessage({ type: 'stream_reset', session_id, content: '', metadata: { task_id: 'b' } })
    delta('b', 'Retry')
    store.handleWsMessage({ type: 'stream_end', session_id, content: '', metadata: { task_id: 'a' } })
    expect(store.getProjectLogs(session_id)).toMatchObject([
      { content: 'First result', metadata: { speaker: 'student', task_id: 'a' } },
      { content: 'Retry', metadata: { speaker: 'student', task_id: 'b', _streaming: true } },
    ])
    expect(store.getProjectLogs(session_id)[0].metadata?._streaming).toBeUndefined()
    const attachments = [{ id: 'delivery' }]
    store.handleWsMessage({ type: 'stream_end', session_id, content: '', metadata: { attachments } })
    expect(store.getProjectLogs(session_id)[1].metadata?.attachments).toEqual(attachments)
    expect(store.isSessionStreaming(session_id)).toBe(false)
  })

  it.each(['turn_started', 'poll'])('does not stop the next Team writer restored via %s', (source) => {
    const store = useAgentStore.getState()
    const session_id = 'PRJ-1'
    const key = `${session_id}:run:one`
    const base = { session_id, content: '' }
    const metadata = { turn_id: 'old', workflow_run_id: 'one' }
    store.markSessionPending(`${session_id}:run:other`, 'sibling')
    store.handleWsMessage({ ...base, type: 'turn_started', metadata })
    store.handleWsMessage({ ...base, type: 'stream_delta', content: 'Old', metadata: { ...metadata, speaker: 'critic' } })
    store.markSessionStopping(key)
    if (source === 'turn_started') {
      store.handleWsMessage({ ...base, type: 'turn_started', metadata: { ...metadata, turn_id: 'new' } })
    } else {
      store.syncActiveTurns(session_id, [{ turn_id: 'new', workflow_run_id: 'one' }, { turn_id: 'sibling', workflow_run_id: 'other' }])
    }
    store.handleWsMessage({ ...base, type: 'stop_ack', metadata })
    store.handleWsMessage({ ...base, type: 'stop_ack', metadata: { turn_id: 'old' } })
    expect(useAgentStore.getState().activeTurnIdBySession[key]).toBe('new')
    expect(useAgentStore.getState().stoppingBySession[key]).toBeUndefined()
    expect(useAgentStore.getState().activeSpeakerBySession[key]).toBeUndefined()
    expect(store.getProjectLogs(key)[0].metadata?._streaming).toBeUndefined()
    store.handleWsMessage({ ...base, type: 'stop_ack', metadata: { turn_id: 'new' } })
    expect(store.isSessionStreaming(key)).toBe(false)
    expect(useAgentStore.getState().activeTurnIdBySession).toEqual({ 'PRJ-1:run:other': 'sibling' })
  })

  it('isolates a run stop acknowledgement and retains legacy project-wide stop handling', () => {
    const store = useAgentStore.getState()
    for (const id of ['one', 'two']) {
      store.handleWsMessage({ type: 'turn_started', session_id: 'PRJ-S', content: '',
        metadata: { workflow_run_id: id, turn_id: id } })
      store.handleWsMessage({ type: 'stream_delta', session_id: 'PRJ-S', content: id,
        metadata: { workflow_run_id: id, speaker: 'student' } })
    }
    store.markSessionStopping('PRJ-S:run:one')
    store.handleWsMessage({ type: 'stop_ack', session_id: 'PRJ-S', content: '', metadata: { workflow_run_id: 'one' } })
    expect(useAgentStore.getState().stoppingBySession).toEqual({})
    expect(useAgentStore.getState().activeTurnIdBySession).toEqual({ 'PRJ-S:run:two': 'two' })
    expect(useAgentStore.getState().activeSpeakerBySession).toEqual({ 'PRJ-S:run:two': 'student' })
    expect(store.isSessionStreaming('PRJ-S:run:one')).toBe(false)
    expect(store.isSessionStreaming('PRJ-S:run:two')).toBe(true)
    store.handleWsMessage({ type: 'stop_ack', session_id: 'PRJ-S', content: '' })
    expect(useAgentStore.getState().activeTurnIdBySession).toEqual({})
    expect(store.isSessionStreaming('PRJ-S:run:two')).toBe(false)
  })
})

describe('agentStore session usage tracking', () => {
  beforeEach(() => {
    useAgentStore.setState(initialAgentState, true)
  })

  it('parses tokens_used_session and max_tokens from progress metadata', () => {
    useAgentStore.getState().markSessionPending('PRJ-A')
    expect(useAgentStore.getState().isSessionStreaming('PRJ-A')).toBe(true)

    useAgentStore.getState().handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-A',
      content: '...',
      metadata: { tokens_used_session: 1500, max_tokens: 50_000 },
    })
    const usage = useAgentStore.getState().getSessionUsage('PRJ-A')
    expect(usage).toMatchObject({ tokensUsed: 1500, maxTokens: 50_000 })
    expect(usage?.updatedAt).toBeGreaterThan(0)
  })

  it('keeps the thinking state until a terminal response arrives', () => {
    const store = useAgentStore.getState()
    store.markSessionPending('PRJ-A')
    expect(useAgentStore.getState().isSessionStreaming('PRJ-A')).toBe(true)

    store.handleWsMessage({
      type: 'tool_call',
      session_id: 'PRJ-A',
      content: 'read_file',
    })
    expect(useAgentStore.getState().isSessionStreaming('PRJ-A')).toBe(true)

    store.handleWsMessage({
      type: 'response',
      session_id: 'PRJ-A',
      content: 'final',
    })
    expect(useAgentStore.getState().isSessionStreaming('PRJ-A')).toBe(false)
  })

  it('uses activity pings for liveness without adding chat log entries', () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-A',
      content: 'Mira is working...',
      metadata: { _activity_ping: true },
    })

    expect(useAgentStore.getState().isSessionStreaming('PRJ-A')).toBe(true)
    expect(useAgentStore.getState().logsByProject['PRJ-A']).toBeUndefined()
  })

  it('overrides earlier usage when a higher cumulative number arrives', () => {
    useAgentStore.getState().handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-A',
      content: 'first',
      metadata: { tokens_used_session: 1500, max_tokens: 50_000 },
    })
    useAgentStore.getState().handleWsMessage({
      type: 'response',
      session_id: 'PRJ-A',
      content: 'final',
      metadata: { tokens_used_session: 2200, max_tokens: 50_000 },
    })
    expect(useAgentStore.getState().getSessionUsage('PRJ-A')).toMatchObject({
      tokensUsed: 2200,
      maxTokens: 50_000,
    })
  })

  it('ignores stale broadcasts that would rewind the cumulative count', () => {
    useAgentStore.getState().handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-B',
      content: 'fresh',
      metadata: { tokens_used_session: 5000, max_tokens: 10_000 },
    })
    useAgentStore.getState().handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-B',
      content: 'stale',
      metadata: { tokens_used_session: 1000, max_tokens: 10_000 },
    })
    expect(useAgentStore.getState().getSessionUsage('PRJ-B')?.tokensUsed).toBe(5000)
  })

  it('updates max_tokens without rewinding tokensUsed when the budget changes mid-session', () => {
    useAgentStore.getState().handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-C',
      content: 'first',
      metadata: { tokens_used_session: 5000, max_tokens: 10_000 },
    })
    useAgentStore.getState().handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-C',
      content: 'budget bumped, stale token count',
      metadata: { tokens_used_session: 4000, max_tokens: 100_000 },
    })
    expect(useAgentStore.getState().getSessionUsage('PRJ-C')).toMatchObject({
      tokensUsed: 5000,
      maxTokens: 100_000,
    })
  })

  it('omits maxTokens when the engine does not advertise a budget', () => {
    useAgentStore.getState().handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-D',
      content: 'no policy',
      metadata: { tokens_used_session: 800 },
    })
    expect(useAgentStore.getState().getSessionUsage('PRJ-D')).toMatchObject({
      tokensUsed: 800,
      maxTokens: null,
    })
  })

  it('ignores malformed metadata so the chip never displays garbage', () => {
    useAgentStore.getState().handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-E',
      content: 'bad',
      metadata: { tokens_used_session: 'lots' as unknown as number },
    })
    expect(useAgentStore.getState().getSessionUsage('PRJ-E')).toBeNull()
  })

  it('drops usage when the project is cleared', () => {
    useAgentStore.getState().handleWsMessage({
      type: 'response',
      session_id: 'PRJ-F',
      content: 'final',
      metadata: { tokens_used_session: 7000 },
    })
    useAgentStore.getState().clearLogs('PRJ-F')
    expect(useAgentStore.getState().getSessionUsage('PRJ-F')).toBeNull()
  })

  it('resetSessionUsage drops a single session without touching others', () => {
    const store = useAgentStore.getState()
    store.handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-G',
      content: '',
      metadata: { tokens_used_session: 100 },
    })
    store.handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-H',
      content: '',
      metadata: { tokens_used_session: 200 },
    })
    useAgentStore.getState().resetSessionUsage('PRJ-G')
    expect(useAgentStore.getState().getSessionUsage('PRJ-G')).toBeNull()
    expect(useAgentStore.getState().getSessionUsage('PRJ-H')?.tokensUsed).toBe(200)
  })

  it('resetWorkspaceState clears workspace-scoped logs and usage without disconnecting', () => {
    const store = useAgentStore.getState()
    store.setConnected(true)
    store.addLog('PRJ-0001', {
      id: 'log-1',
      timestamp: '2026-05-06T00:00:00.000Z',
      content: 'old workspace message',
      type: 'response',
      metadata: {},
    })
    store.handleWsMessage({
      type: 'progress',
      session_id: 'PRJ-0001',
      content: 'old progress',
      metadata: { tokens_used_session: 100 },
    })

    store.resetWorkspaceState()

    expect(useAgentStore.getState().logsByProject).toEqual({})
    expect(useAgentStore.getState().usageBySession).toEqual({})
    expect(useAgentStore.getState().streamingBySession).toEqual({})
    expect(useAgentStore.getState().connected).toBe(true)
  })
})

describe('agentStore live subagent waits', () => {
  const task = { id: 'a', label: 'Review', status: 'running', phase: 'tools', step: 3, tool: 'search' }
  const snapshot = { elapsed_s: 25, timeout_s: 60, tasks: [{ ...task, result: 'private' }] }
  const ping = (session_id: string, wait: unknown, metadata: Record<string, unknown> = {}) =>
    useAgentStore.getState().handleWsMessage({
      type: 'progress', session_id, content: 'not a log',
      metadata: { _activity_ping: true, _progress: true, turn_id: 't', _subagent_wait: wait, ...metadata },
    })
  const waits = () => useAgentStore.getState().subagentWaitBySession

  beforeEach(() => {
    useAgentStore.setState(initialAgentState, true)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps just the latest safe snapshot through heartbeats, never live or hydrated history', () => {
    const store = useAgentStore.getState()
    ping('chat-a', snapshot)
    ping('chat-a', undefined)
    ping('chat-a', { elapsed_s: 26, tasks: [null, {}] })
    ping('chat-a', null, { turn_id: 'older' })
    expect(waits()['chat-a']).toEqual({ turnId: 't', elapsedSeconds: 25, tasks: [task] })
    ping('chat-a', { ...snapshot, elapsed_s: 36, tasks: [{ ...task, status: 'ok' }] })
    expect(waits()['chat-a']).toMatchObject({ elapsedSeconds: 36, tasks: [{ status: 'ok' }] })
    expect(waits()['chat-a'].tasks[0].tool).toBeUndefined()
    ping('chat-a', null)
    expect(waits()).toEqual({})
    expect(store.isSessionStreaming('chat-a')).toBe(true)
    store.hydrateLogs('chat-a', [{
      id: 'old', type: 'progress', content: 'private', timestamp: '', metadata: { _subagent_wait: snapshot },
    }])
    expect(store.getProjectLogs('chat-a')).toEqual([])
  })

  it('isolates workflow runs and clears their waits on project stop, without touching another chat', () => {
    const store = useAgentStore.getState()
    ping('chat-b', snapshot)
    ping('project', snapshot, { workflow_run_id: 'one' })
    ping('project', snapshot, { workflow_run_id: 'two' })
    ping('project', null, { workflow_run_id: 'one' })
    expect(Object.keys(waits())).toEqual(['chat-b', 'project:run:two'])
    store.markSessionStopping('project')
    ping('project', snapshot, { workflow_run_id: 'two' })
    expect(Object.keys(waits())).toEqual(['chat-b'])
    store.handleWsMessage({ type: 'stop_ack', session_id: 'chat-b', content: '' })
    expect(waits()).toEqual({})
  })

  it.each(['ask', 'steer', 'queue', 'interrupt'])('logs a %s side reply without touching writer status before lifecycle events resume', (busy_action) => {
    vi.useFakeTimers()
    const store = useAgentStore.getState()
    const session_id = 'chat-a'
    store.syncActiveTurns(session_id, [{ turn_id: 't', workflow_run_id: null }])
    store.addUserInteraction(session_id, { kind: 'question', interaction_id: 'pending', questions: [] })
    ping(session_id, snapshot)
    store.handleWsMessage({ type: 'stream_delta', session_id, content: 'A', metadata: { speaker: 'student' } })
    const before = useAgentStore.getState()
    expect(before.turnEventsSupported).toBe(false)
    vi.advanceTimersByTime(30_000)
    const metadata = { _side_reply: true, busy_action, turn_id: 'side', parent_turn_id: 't' }
    store.handleWsMessage({ type: 'response', session_id, content: 'Side answer', metadata })
    const after = useAgentStore.getState()
    expect(after.getProjectLogs(session_id)).toMatchObject([
      { content: 'A', metadata: { speaker: 'student', _streaming: true } },
      { content: 'Side answer', metadata },
    ])
    expect(after.streamingBySession).toBe(before.streamingBySession)
    expect(after.activeTurnIdBySession).toBe(before.activeTurnIdBySession)
    expect(after.subagentWaitBySession).toBe(before.subagentWaitBySession)
    expect(after.activeSpeakerBySession).toBe(before.activeSpeakerBySession)
    expect(after.lastTurnEndBySession).toBe(before.lastTurnEndBySession)
    expect(after.userInteractionsBySession).toBe(before.userInteractionsBySession)
    // Neither a side reply nor its ack extends the writer's /turns grace period.
    store.syncActiveTurns(session_id, [])
    expect(store.isSessionStreaming(session_id)).toBe(false)
    expect(useAgentStore.getState().activeTurnIdBySession).toEqual({})
    expect(waits()).toEqual({})
  })

  it('isolates queued handoff, late replies and cleanup by session', () => {
    const store = useAgentStore.getState()
    const session_id = 'chat-a'
    const writers = () => useAgentStore.getState().activeTurnIdBySession
    store.markSessionPending('chat-b', 'other')
    store.handleWsMessage({ type: 'turn_started', session_id, content: '', metadata: { turn_id: 't' } })
    ping(session_id, snapshot)
    store.syncActiveTurns(session_id, [{ turn_id: 'queued', workflow_run_id: null }])
    ping(session_id, snapshot) // A delayed ping for t cannot reinstate its wait.
    expect(waits()).toEqual({})
    ping(session_id, snapshot, { turn_id: 'queued' })
    store.handleWsMessage({ type: 'turn_finished', session_id, content: '', metadata: { turn_id: 't' } })
    const late = () => store.handleWsMessage({
      type: 'response', session_id, content: 'Late answer',
      metadata: { _side_reply: true, busy_action: 'ask', turn_id: 'old-question', parent_turn_id: 't' },
    })
    late()
    expect(writers()).toEqual({ 'chat-a': 'queued', 'chat-b': 'other' })
    expect(waits()[session_id]?.turnId).toBe('queued')
    store.handleWsMessage({ type: 'turn_finished', session_id, content: '', metadata: { turn_id: 'queued', stop_reason: 'max_tokens' } })
    late()
    expect(writers()).toEqual({ 'chat-b': 'other' })
    expect(store.isSessionStreaming(session_id)).toBe(false)
    expect(useAgentStore.getState().lastTurnEndBySession[session_id]).toEqual({ turnId: 'queued', stopReason: 'max_tokens' })
    store.handleWsMessage({ type: 'stop_ack', session_id: 'chat-b', content: '' })
    expect(writers()).toEqual({})
  })

  it('clears a rejected interrupt only for its own target', () => {
    const store = useAgentStore.getState()
    const session_id = 'chat-a'
    store.markSessionPending(session_id, 'current')
    store.markSessionStopping(session_id)
    const reject = (parent_turn_id: string) => store.handleWsMessage({
      type: 'response', session_id, content: 'Already stopping.',
      metadata: { _side_reply: true, busy_action: 'interrupt', turn_id: 'replacement', parent_turn_id },
    })
    reject('old')
    expect(useAgentStore.getState().stoppingBySession[session_id]).toBe(true)
    reject('current')
    expect(useAgentStore.getState().stoppingBySession[session_id]).toBeUndefined()
    expect(useAgentStore.getState().activeTurnIdBySession[session_id]).toBe('current')
  })

  it('does not freeze a successor when a stale stop targets the previous writer', () => {
    const store = useAgentStore.getState()
    const session_id = 'chat-a'
    store.markSessionPending(session_id, 'new')
    store.markSessionStopping(session_id)
    store.handleWsMessage({
      type: 'response', session_id, content: 'That request is no longer active.',
      metadata: { _side_reply: true, busy_action: 'stop', turn_id: 'old', parent_turn_id: 'new' },
    })
    expect(useAgentStore.getState().stoppingBySession[session_id]).toBeUndefined()
    expect(useAgentStore.getState().activeTurnIdBySession[session_id]).toBe('new')
    expect(store.isSessionStreaming(session_id)).toBe(true)
  })

  it('clears on turn boundaries and ignores late snapshots after turn_finished', () => {
    const store = useAgentStore.getState()
    ping('chat-a', snapshot)
    store.handleWsMessage({ type: 'turn_started', session_id: 'chat-a', content: '', metadata: { turn_id: 'next' } })
    expect(waits()).toEqual({})
    ping('chat-a', snapshot, { turn_id: 'next' })
    expect(waits()['chat-a']).toBeDefined()
    store.handleWsMessage({ type: 'turn_finished', session_id: 'chat-a', content: '', metadata: { turn_id: 'next' } })
    ping('chat-a', snapshot, { turn_id: 'next' })
    expect(waits()).toEqual({})
    expect(store.isSessionStreaming('chat-a')).toBe(false)
  })

  it('drops stale waits on idle, turn reconciliation, history clearing, disconnect and workspace reset', () => {
    vi.useFakeTimers()
    const store = useAgentStore.getState()
    store.setConnected(true)
    ping('chat-a', snapshot)
    store.markSessionIdle('chat-a')
    expect(waits()).toEqual({})
    ping('chat-a', snapshot)
    vi.advanceTimersByTime(30_000)
    store.syncActiveTurns('chat-a', [])
    expect(waits()).toEqual({})
    ping('project', snapshot, { workflow_run_id: 'one' })
    store.clearLogs('project')
    expect(waits()).toEqual({})
    ping('chat-a', snapshot)
    store.setConnected(false)
    expect(waits()).toEqual({})
    ping('chat-a', snapshot)
    store.resetWorkspaceState()
    expect(waits()).toEqual({})
  })
})

describe('agentStore turn lifecycle', () => {
  const send = (type: string, metadata: Record<string, unknown> = {}, content = '') =>
    useAgentStore.getState().handleWsMessage({ type, session_id: 'PRJ-1', content, metadata } as never)

  beforeEach(() => {
    useAgentStore.setState(initialAgentState, true)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('stays busy across responses and stream ends until turn_finished', () => {
    send('turn_started', { turn_id: 't1' })
    send('stream_delta', {}, 'Let me check')
    send('stream_end')
    send('response', {}, 'interim answer')
    expect(useAgentStore.getState().streamingBySession['PRJ-1']).toBe(true)

    send('turn_finished', { turn_id: 't1', stop_reason: 'max_iterations' })
    const state = useAgentStore.getState()
    expect(state.streamingBySession['PRJ-1']).toBeUndefined()
    expect(state.lastTurnEndBySession['PRJ-1']).toEqual({ turnId: 't1', stopReason: 'max_iterations' })
  })

  it('times the pending message once, including model restarts and sync, until the writer changes', () => {
    vi.useFakeTimers()
    const started = Date.now()
    const agent = useAgentStore.getState()
    const starts = () => useAgentStore.getState().turnStartedAtBySession
    agent.markSessionPending('PRJ-1', 'first')
    vi.advanceTimersByTime(1_000)
    send('turn_started', { turn_id: 'first' })
    send('stream_delta', {}, 'partial')
    send('stream_reset')
    send('stream_delta', {}, 'retry')
    send('stream_end')
    vi.advanceTimersByTime(30_000)
    agent.syncActiveTurns('PRJ-1', [{ turn_id: 'first', workflow_run_id: null, started_at: (started + 1000) / 1000 }])
    expect(starts()).toEqual({ 'PRJ-1': started })
    send('turn_started', { turn_id: 'next' })
    send('turn_finished', { turn_id: 'first' })
    expect(starts()).toEqual({ 'PRJ-1': started + 31_000 })
    agent.markSessionStopping('PRJ-1')
    send('stop_ack', { turn_id: 'next' })
    expect(starts()).toEqual({})
  })

  it('restores separate run clocks on reconnect and retires missing and replaced turns', () => {
    vi.useFakeTimers()
    const agent = useAgentStore.getState()
    const starts = () => useAgentStore.getState().turnStartedAtBySession
    agent.setConnected(true)
    agent.markSessionPending('chat-other', 'c')
    agent.setConnected(false)
    expect(starts()).toEqual({})
    agent.setConnected(true)
    const now = Date.now()
    const turn = { turn_id: 'a', workflow_run_id: 'r1', started_at: (now - 300_000) / 1000 }
    agent.syncActiveTurns('PRJ-1', [turn,
      { turn_id: 'b', workflow_run_id: 'r2' },
      { turn_id: 'c', workflow_run_id: 'r3', started_at: (now + 300_000) / 1000 },
    ])
    expect(starts()).toEqual({ 'PRJ-1:run:r1': now - 300_000, 'PRJ-1:run:r2': now, 'PRJ-1:run:r3': now })
    vi.advanceTimersByTime(30_000)
    agent.syncActiveTurns('PRJ-1', [turn, { turn_id: 'replacement', workflow_run_id: 'r2' }])
    expect(starts()).toEqual({ 'PRJ-1:run:r1': now - 300_000, 'PRJ-1:run:r2': now + 30_000 })
    agent.clearLogs('PRJ-1')
    expect(starts()).toEqual({})
  })

  it('re-reads the Skill list when a turn finishes, since the turn may have installed one', () => {
    const refresh = vi.fn(async () => {})
    const original = useSkillPluginsStore.getState().refresh
    useSkillPluginsStore.setState({ refresh })
    try {
      send('turn_finished', { turn_id: 't1', stop_reason: 'completed' })
      expect(refresh).toHaveBeenCalledWith('__global__')
    } finally {
      useSkillPluginsStore.setState({ refresh: original })
    }
  })

  it('keys workflow-run turns by run and clears the notice when the next turn starts', () => {
    send('turn_finished', { turn_id: 't1', workflow_run_id: 'run-9', stop_reason: 'max_tokens' })
    expect(useAgentStore.getState().lastTurnEndBySession['PRJ-1:run:run-9']?.stopReason).toBe('max_tokens')

    send('turn_started', { turn_id: 't2', workflow_run_id: 'run-9' })
    const state = useAgentStore.getState()
    expect(state.lastTurnEndBySession['PRJ-1:run:run-9']).toBeUndefined()
    expect(state.streamingBySession['PRJ-1:run:run-9']).toBe(true)
  })

  it('protects a restarted run against a late finish and clears a lost stop via /turns', () => {
    vi.useFakeTimers()
    const key = 'PRJ-1:run:r'
    const meta = { workflow_run_id: 'r', turn_id: 'new' }
    send('turn_started', meta)
    send('stream_delta', { ...meta, speaker: 'critic' }, 'Review')
    send('turn_finished', { ...meta, turn_id: 'old' })
    expect(useAgentStore.getState().activeTurnIdBySession[key]).toBe('new')
    useAgentStore.getState().markSessionStopping(key)
    vi.advanceTimersByTime(30_000)
    useAgentStore.getState().syncActiveTurns('PRJ-1', [])
    const state = useAgentStore.getState()
    expect(state.stoppingBySession[key]).toBeUndefined()
    expect(state.activeSpeakerBySession[key]).toBeUndefined()
    expect(state.logsByProject[key][0].metadata?._streaming).toBeUndefined()
    expect(state.isSessionStreaming(key)).toBe(false)
  })

  it('treats an unknown stop reason as completed', () => {
    send('turn_finished', { turn_id: 't1', stop_reason: 'something_new' })
    expect(useAgentStore.getState().lastTurnEndBySession['PRJ-1']?.stopReason).toBe('completed')
  })

  it('still infers busy state from message types for engines without turn events', () => {
    send('tool_call', {}, 'exec')
    expect(useAgentStore.getState().streamingBySession['PRJ-1']).toBe(true)
    send('response', {}, 'done')
    expect(useAgentStore.getState().streamingBySession['PRJ-1']).toBeUndefined()
  })

  it('syncs with the engine: clears stale turns, keeps fresh ones, restores running runs', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-19T10:00:00Z'))
    send('turn_started', { turn_id: 'old' })
    useAgentStore.getState().markSessionPending('PRJ-2')

    // Just sent: the engine has not reported the turn yet, so keep it.
    useAgentStore.getState().syncActiveTurns('PRJ-2', [])
    expect(useAgentStore.getState().streamingBySession['PRJ-2']).toBe(true)

    vi.setSystemTime(new Date('2026-10-19T10:01:00Z'))
    useAgentStore.getState().syncActiveTurns('PRJ-1', [{ turn_id: 'r', workflow_run_id: 'run-3' }])
    const state = useAgentStore.getState()
    expect(state.streamingBySession['PRJ-1']).toBeUndefined()
    expect(state.streamingBySession['PRJ-1:run:run-3']).toBe(true)
  })

  it('keeps inferring from messages when /turns answers but no turn events arrive', () => {
    useAgentStore.getState().syncActiveTurns('PRJ-1', [])
    expect(useAgentStore.getState().turnEventsSupported).toBe(false)
    send('tool_call', {}, 'exec')
    expect(useAgentStore.getState().streamingBySession['PRJ-1']).toBe(true)
  })

  it('relearns turn-event support after a reconnect', () => {
    send('turn_started', { turn_id: 't1' })
    useAgentStore.getState().setConnected(true)
    useAgentStore.getState().setConnected(false)
    expect(useAgentStore.getState().turnEventsSupported).toBe(false)
  })
})
