import { create } from 'zustand'
import { manualProfile, parseModelRecovery, type ManualAgentProfile, type ModelRecovery } from '@/types'
import type { ActiveTurn, LogEntry, TeamSpeaker, TurnEnd, TurnStopReason, UserInteractionRequest, WsResponse } from '@/types'
import { isChatSessionId, isProjectSessionId } from '@/lib/sessions'
import { readJobActivity, type JobActivity } from '@/lib/jobActivity'
import { readDeliveries } from '@/services/deliveries'
import { parseOutboundConfirmRequest, useOutboundConfirmStore } from '@/stores/outboundConfirmStore'
import { isPrivateSession, usePrivacyStore } from '@/stores/privacyStore'
import { useProjectStore } from '@/stores/projectStore'
import { useSkillHistoryStore } from '@/stores/skillHistoryStore'
import { GLOBAL_SKILLS_SESSION_ID, useSkillPluginsStore } from '@/stores/skillPluginsStore'
import { useTokenUsageStore } from '@/stores/tokenUsageStore'

export interface SessionUsage {
  tokensUsed: number
  maxTokens: number | null
  updatedAt: number
}

const WAIT_STATUSES = ['running', 'ok', 'error', 'stopped', 'cancelled', 'unknown'] as const
const WAIT_PHASES = ['starting', 'model', 'tools', 'retrying'] as const

export interface SubagentWait {
  turnId: string | null
  elapsedSeconds: number
  tasks: {
    id: string
    label: string
    status: typeof WAIT_STATUSES[number]
    step: number
    phase: typeof WAIT_PHASES[number]
    tool?: string
  }[]
}

const phases = ['selecting', 'model', 'receiving', 'retry', 'tool'] as const
type ActivityPhase = typeof phases[number]
export interface TurnActivity {
  recovery?: ModelRecovery
  phase: ActivityPhase
  at: number
  tool?: string
  job?: JobActivity
}

interface AgentState {
  activityBySession: Record<string, TurnActivity>
  // Only opaque handles and summary fields. Log text stays in the expanded component.
  finishedJobsBySession: Record<string, JobActivity[]>
  autoBySession: Record<string, ManualAgentProfile>
  lastAutoDecision?: { sessionId: string; profile: ManualAgentProfile }
  rememberAuto: (sessionId: string, profile: unknown, live?: boolean) => void
  logsByProject: Record<string, LogEntry[]>
  // Per-session streaming flag. The engine multiplexes many sessions over one
  // socket, so a single global flag leaks one session's activity into every
  // panel (e.g. a brand-new chat showing "mira is thinking"). Keyed by session.
  streamingBySession: Record<string, boolean>
  /** Wall clock in milliseconds, independent of progress frames and model calls. */
  turnStartedAtBySession: Record<string, number>
  /** Current writer, never an ask, steer or not-yet-started queued message. */
  activeTurnIdBySession: Record<string, string>
  stoppingBySession: Record<string, boolean>
  /** Latest live wait only. Like streaming, each workflow run has its own key. */
  subagentWaitBySession: Record<string, SubagentWait>
  /** Active Team group-chat speaker currently streaming or executing per session. */
  activeSpeakerBySession: Record<string, TeamSpeaker | null>
  // Set once the engine sends turn_started/turn_finished over this socket.
  // (Answering /turns is not enough: a proxy could drop the socket opt-in.)
  // From then on those events alone decide whether a session is working;
  // older engines fall back to inferring it from message types.
  turnEventsSupported: boolean
  // How each conversation's last turn ended, keyed like streamingBySession.
  lastTurnEndBySession: Record<string, TurnEnd>
  connected: boolean
  /** A disconnected engine or workspace can be replaced under the same URL. */
  connectionEpoch: number
  // Cumulative token usage broadcast by the engine via message metadata.
  // Indexed by session id (which the renderer treats as the project id).
  usageBySession: Record<string, SessionUsage>
  /** Inline questions/forms the current turn is blocked on, keyed by session. */
  userInteractionsBySession: Record<string, UserInteractionRequest[]>

  addLog: (projectId: string, entry: LogEntry) => void
  hydrateLogs: (projectId: string, entries: LogEntry[]) => void
  handleWsMessage: (msg: WsResponse) => void
  /** Apply any buffered stream deltas immediately (normally flushed per frame). */
  flushStreamDeltas: () => void
  markSessionPending: (sessionId: string, turnId?: string) => void
  markSessionIdle: (sessionId: string) => void
  markSessionStopping: (sessionId: string) => void
  isSessionStreaming: (sessionId: string | null) => boolean
  syncActiveTurns: (sessionId: string, active: ActiveTurn[]) => void
  setConnected: (v: boolean) => void
  clearLogs: (projectId: string) => void
  resetWorkspaceState: () => void
  getProjectLogs: (projectId: string | null) => LogEntry[]
  getSessionUsage: (sessionId: string | null) => SessionUsage | null
  resetSessionUsage: (sessionId: string) => void
  addUserInteraction: (sessionId: string, request: UserInteractionRequest) => void
  resolveUserInteraction: (sessionId: string, interactionId: string) => void
  clearUserInteractions: (sessionId: string, options?: { keepTaskScoped?: boolean }) => void
}

function readUsageFromMetadata(meta: Record<string, unknown> | undefined):
  | { tokensUsed: number; maxTokens: number | null }
  | null {
  if (!meta) return null
  const raw = meta['tokens_used_session']
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null
  const tokensUsed = Math.floor(raw)
  const maxRaw = meta['max_tokens']
  const maxTokens =
    typeof maxRaw === 'number' && Number.isFinite(maxRaw) && maxRaw > 0
      ? Math.floor(maxRaw)
      : null
  return { tokensUsed, maxTokens }
}

function shouldEnterPlanFromMetadata(meta: Record<string, unknown> | undefined): boolean {
  const phase = meta?._plan_phase
  return phase === 'questions' || phase === 'draft'
}

function isTerminalProgressMessage(msg: WsResponse): boolean {
  if (msg.type !== 'progress') return false
  return msg.content.trim().toLowerCase().startsWith('auto-run stop reason:')
}

function readMetadataString(meta: Record<string, unknown> | undefined, key: string): string | null {
  const value = meta?.[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

// Pick only display fields from the wire; never retain task results or error details.
function readSubagentWait(raw: unknown, turnId: string | null): SubagentWait | undefined {
  if (!raw || typeof raw !== 'object') return
  const { elapsed_s, tasks } = raw as Record<string, unknown>
  if (typeof elapsed_s !== 'number' || !Number.isFinite(elapsed_s) || elapsed_s < 0 || !Array.isArray(tasks)) return
  const rows: SubagentWait['tasks'] = []
  for (const task of tasks) {
    if (!task || typeof task !== 'object') continue
    const id = readMetadataString(task, 'id')
    const status = WAIT_STATUSES.find((value) => value === task.status)
    const phase = WAIT_PHASES.find((value) => value === task.phase)
    if (!id || !status || !phase || !Number.isInteger(task.step) || task.step < 0) continue
    const tool = status === 'running' && readMetadataString(task, 'tool')
    rows.push({ id, label: readMetadataString(task, 'label') ?? id, status, phase, step: task.step, ...(tool && { tool }) })
  }
  if (rows.length) return { turnId, elapsedSeconds: Math.floor(elapsed_s), tasks: rows }
}

function withoutSession<T>(map: Record<string, T>, key: string, includeRuns = false) {
  if (!includeRuns && !(key in map)) return map
  const next = { ...map }
  delete next[key]
  if (includeRuns) {
    for (const id of Object.keys(next)) {
      if (id.startsWith(`${key}:run:`)) delete next[id]
    }
  }
  return next
}

function resolveProjectRefreshId(msg: WsResponse, sessionId: string): string | null {
  const metadataProjectId = readMetadataString(msg.metadata, 'project_id')
  if (metadataProjectId) return metadataProjectId
  if (isProjectSessionId(sessionId)) return sessionId
  if (sessionId === '_unknown' || isChatSessionId(sessionId)) return null
  if (readMetadataString(msg.metadata, 'project_dir')) return sessionId
  if (shouldEnterPlanFromMetadata(msg.metadata)) return sessionId
  return null
}

let logIdCounter = 0

// Token deltas arrive many times per second. Applying each one as its own
// store update re-renders the conversation once per token, so deltas are
// coalesced per session and flushed once per animation frame. The first
// delta of a reply still applies synchronously so the bubble appears (and the
// thinking dots disappear) the instant the model starts talking.
const STREAM_FLUSH_FALLBACK_MS = 32
const TEAM_SPEAKERS = new Set<TeamSpeaker>(['user', 'supervisor', 'critic', 'student'])

interface PendingDelta {
  content: string
  meta: Record<string, unknown>
}

const _pendingDeltas = new Map<string, PendingDelta>()
let _flushHandle: { kind: 'raf'; id: number } | { kind: 'timeout'; id: ReturnType<typeof setTimeout> } | null = null

function readTeamSpeaker(meta: Record<string, unknown> | undefined): TeamSpeaker | null {
  const raw = meta?.speaker
  return typeof raw === 'string' && TEAM_SPEAKERS.has(raw as TeamSpeaker) ? (raw as TeamSpeaker) : null
}

function extractStreamMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!meta) return {}
  const picked: Record<string, unknown> = {}
  for (const key of ['effective_agent_profile', 'speaker', 'speaker_model', 'message_kind', 'stream_id', 'task_id', 'task_label', 'workflow_run_id', 'workflow_module_type'] as const) {
    if (meta[key] !== undefined && meta[key] !== null) picked[key] = meta[key]
  }
  return picked
}

function sameStreamChannel(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
  if ((a?.speaker ?? null) !== (b?.speaker ?? null)) return false
  // Parallel Student tasks may have the same role and no stream id.
  if (a?.stream_id || b?.stream_id) return a?.stream_id === b?.stream_id
  return (a?.task_id ?? null) === (b?.task_id ?? null)
}

// Some engines omit the role or stream id from the final/reset frame.
function matchesStreamBoundary(entry: LogEntry, meta: Record<string, unknown>): boolean {
  const data = entry.metadata
  if (!data?._streaming) return false
  if (meta.stream_id && data.stream_id !== meta.stream_id) return false
  if (meta.task_id && data.task_id && data.task_id !== meta.task_id) return false
  return !meta.speaker || !data.speaker || data.speaker === meta.speaker
}

// Side exchanges are ordinary visible bubbles, but do not split a live reply
// or replace the current tool/progress entry as the writer's activity.
export function writerTailIndex(list: LogEntry[], from = list.length - 1): number {
  let i = from
  while (i >= 0) {
    const meta = list[i].metadata
    if (meta?._side_reply !== true && !(meta?._user && meta.busy_action)) break
    i--
  }
  return i
}

function liveStreamIndex(list: LogEntry[] | undefined, meta?: Record<string, unknown>): number {
  if (!list) return -1
  // Team speakers can interleave deltas. The matching live bubble isn't
  // necessarily the latest writer entry, even after skipping side replies.
  for (let i = writerTailIndex(list); i >= 0; i--) {
    const entry = list[i]
    if (entry.type === 'response' && entry.metadata?._streaming && sameStreamChannel(entry.metadata, meta)) return i
    if (!meta?.speaker && !meta?.stream_id && !meta?.task_id) break
    if (entry.metadata?._user && !entry.metadata.busy_action) break
  }
  return -1
}

function appendStreamDelta(list: LogEntry[], content: string, meta?: Record<string, unknown>): LogEntry[] {
  const index = liveStreamIndex(list, meta)
  const picked = extractStreamMeta(meta)
  if (index >= 0) {
    const last = list[index]
    const next = list.slice()
    next[index] = { ...last, content: last.content + content, updatedAt: Date.now() }
    return next
  }
  return [
    ...list,
    {
      id: `log-${++logIdCounter}`,
      timestamp: new Date().toISOString(),
      content,
      type: 'response',
      metadata: { ...picked, _streaming: true },
    },
  ]
}

function cancelScheduledFlush() {
  if (!_flushHandle) return
  if (_flushHandle.kind === 'raf') cancelAnimationFrame(_flushHandle.id)
  else clearTimeout(_flushHandle.id)
  _flushHandle = null
}

function scheduleStreamFlush(flush: () => void) {
  if (_flushHandle) return
  if (typeof requestAnimationFrame === 'function') {
    _flushHandle = { kind: 'raf', id: requestAnimationFrame(() => { _flushHandle = null; flush() }) }
  } else {
    _flushHandle = { kind: 'timeout', id: setTimeout(() => { _flushHandle = null; flush() }, STREAM_FLUSH_FALLBACK_MS) }
  }
}

function discardPendingDeltas(sessionId?: string) {
  if (sessionId === undefined) _pendingDeltas.clear()
  else _pendingDeltas.delete(sessionId)
  if (_pendingDeltas.size === 0) cancelScheduledFlush()
}

const PLAN_POLL_INTERVAL = 3000
const PLAN_RESPONSE_REFRESH_DELAYS = [800, 2200] as const
const _pollTimers: Record<string, ReturnType<typeof setInterval>> = {}
const _responseRefreshTimers: Record<string, ReturnType<typeof setTimeout>[]> = {}

function logDedupKey(entry: LogEntry): string {
  return `${entry.timestamp}|${logSoftDedupKey(entry)}`
}

// Timestamp-independent key. An optimistically-added message (e.g. the initial
// project prompt) carries the client's timestamp, while the same message loaded
// back from server history carries the engine's timestamp. Matching on
// content/type/origin lets us dedupe the two so the prompt is not shown twice.
function logSoftDedupKey(entry: LogEntry): string {
  const fromUser = entry.metadata?._user || entry.metadata?.speaker === 'user' ? 'user' : 'agent'
  const fromAuto = entry.metadata?._auto ? 'auto' : 'manual'
  // Older history may only carry _user for a Team message.
  const speaker = fromUser === 'user' ? 'user' : (entry.metadata?.speaker ?? '')
  // Distinct attachment-only replies can have identical (empty) content.
  const deliveries = entry.metadata?.attachments ? readDeliveries(entry).map((file) => file.id).join(',') : ''
  return `${entry.type}|${fromUser}|${fromAuto}|${speaker}|${deliveries}|${entry.content}`
}

function ensurePlanPolling(projectId: string | null) {
  if (!projectId) return
  if (_pollTimers[projectId]) return
  _pollTimers[projectId] = setInterval(() => {
    useProjectStore.getState().refreshPlan(projectId)
  }, PLAN_POLL_INTERVAL)
}

function stopPlanPolling(projectId: string | null) {
  if (!projectId) return
  const timer = _pollTimers[projectId]
  if (timer) {
    clearInterval(timer)
    delete _pollTimers[projectId]
  }
}

function clearResponseRefreshTimers(projectId: string | null) {
  if (!projectId) return
  const timers = _responseRefreshTimers[projectId]
  if (!timers || timers.length === 0) return
  for (const timer of timers) {
    clearTimeout(timer)
  }
  delete _responseRefreshTimers[projectId]
}

function scheduleResponseRefreshes(projectId: string | null, enterPlan: boolean) {
  if (!projectId) return
  clearResponseRefreshTimers(projectId)
  _responseRefreshTimers[projectId] = PLAN_RESPONSE_REFRESH_DELAYS.map((delayMs) => setTimeout(() => {
    void useProjectStore.getState().refreshPlan(
      projectId,
      enterPlan ? { enterPlan: true } : undefined,
    )
  }, delayMs))
}

const TURN_STOP_REASONS: ReadonlySet<string> = new Set<TurnStopReason>([
  'completed', 'max_iterations', 'max_tokens', 'waiting_input', 'budget_exceeded', 'stopped', 'error',
])

// A turn the engine has not reported yet (message just sent, turn_started in
// flight) must not be cleared by a /turns poll, so recent activity wins.
export const TURN_SYNC_GRACE_MS = 20_000
const _lastActivityAt: Record<string, number> = {}

function noteActivity(conversationId: string) {
  _lastActivityAt[conversationId] = Date.now()
}

function clearStreamingFlags(list: LogEntry[] | undefined): LogEntry[] | undefined {
  if (!list || !list.some((e) => e.metadata?._streaming)) return list
  return list.map((entry) => {
    if (!entry.metadata?._streaming) return entry
    const metadata = { ...entry.metadata }
    delete metadata._streaming
    return { ...entry, metadata }
  })
}

type StreamingState = Pick<AgentState, 'streamingBySession' | 'turnStartedAtBySession'>

// Keep the clock and busy flag together for both lifecycle events and older engines.
// Only a new writer (or a restored turn) supplies an explicit start time.
function setSessionStreaming(
  { streamingBySession, turnStartedAtBySession }: StreamingState,
  id: string,
  streaming: boolean,
  startedAt?: number,
): StreamingState {
  if (streaming) {
    if (!streamingBySession[id]) streamingBySession = { ...streamingBySession, [id]: true }
    if (startedAt !== undefined || turnStartedAtBySession[id] === undefined) {
      turnStartedAtBySession = { ...turnStartedAtBySession, [id]: startedAt ?? Date.now() }
    }
  } else {
    streamingBySession = withoutSession(streamingBySession, id)
    turnStartedAtBySession = withoutSession(turnStartedAtBySession, id)
  }
  return { streamingBySession, turnStartedAtBySession }
}

export const useAgentStore = create<AgentState>((set, get) => ({
  autoBySession: {},
  rememberAuto: (id, profile, live = false) => {
    const choice = manualProfile(profile)
    if (!choice || choice === 'team' || get().autoBySession[id] === choice) return
    set(s => ({
      autoBySession: { ...s.autoBySession, [id]: choice },
      // History restores the same badge silently. Repeated stream frames
      // never produce a new decision, even for a multi-step turn.
      lastAutoDecision: live ? { sessionId: id, profile: choice } : s.lastAutoDecision,
    }))
  },
  logsByProject: {},
  streamingBySession: {},
  turnStartedAtBySession: {},
  activeTurnIdBySession: {},
  stoppingBySession: {},
  subagentWaitBySession: {},
  activityBySession: {},
  finishedJobsBySession: {},
  activeSpeakerBySession: {},
  turnEventsSupported: false,
  lastTurnEndBySession: {},
  connected: false,
  connectionEpoch: 0,
  usageBySession: {},
  userInteractionsBySession: {},

  addLog: (projectId, entry) =>
    set((state) => ({
      logsByProject: {
        ...state.logsByProject,
        [projectId]: [...(state.logsByProject[projectId] ?? []), entry],
      },
    })),

  hydrateLogs: (projectId, entries) =>
    set((state) => {
      entries = entries.filter((entry) => entry.metadata?._subagent_wait === undefined && entry.metadata?._activity_job === undefined)
      const pending = _pendingDeltas.get(projectId)
      if (pending) {
        state = { ...state, logsByProject: { ...state.logsByProject, [projectId]: appendStreamDelta(state.logsByProject[projectId] ?? [], pending.content, pending.meta) } }
        discardPendingDeltas(projectId)
      }
      if (entries.length === 0) {
        return state
      }
      const existing = state.logsByProject[projectId] ?? []
      if (existing.length === 0) {
        return {
          logsByProject: {
            ...state.logsByProject,
            [projectId]: entries,
          },
        }
      }
      // Server history is authoritative. Keep every server entry (deduped only
      // on the exact key so genuinely repeated messages survive), then append
      // any live entries the server does not yet know about. Live entries are
      // matched against server history with a timestamp-independent soft key so
      // an optimistic entry (client timestamp) collapses into its persisted
      // server copy (engine timestamp) instead of duplicating.
      const merged: LogEntry[] = []
      const seenExact = new Set<string>()
      const serverSoftKeys = new Set(entries.map(logSoftDedupKey))
      for (const entry of entries) {
        const key = logDedupKey(entry)
        if (seenExact.has(key)) continue
        seenExact.add(key)
        merged.push(entry)
      }
      for (const entry of existing) {
        if (serverSoftKeys.has(logSoftDedupKey(entry))) continue
        const key = logDedupKey(entry)
        if (seenExact.has(key)) continue
        seenExact.add(key)
        merged.push(entry)
      }
      if (
        merged.length === existing.length
        && merged.every((entry, idx) => entry === existing[idx])
      ) {
        return state
      }
      return {
        logsByProject: {
          ...state.logsByProject,
          [projectId]: merged,
        },
      }
    }),

  handleWsMessage: (msg) => {
    // Anything that is not a delta (stream_end, response, stop_ack, ...) must
    // observe every token that preceded it.
    if (msg.type !== 'stream_delta' && _pendingDeltas.size > 0) get().flushStreamDeltas()
    const sessionId = msg.session_id ?? '_unknown'
    if (msg.type === 'session_private') {
      if (msg.session_id) usePrivacyStore.getState().notePrivate(msg.session_id)
      set(state => ({
        activityBySession: withoutSession(state.activityBySession, sessionId, true),
        finishedJobsBySession: withoutSession(state.finishedJobsBySession, sessionId, true),
      }))
      return
    }
    if (msg.type === 'token_usage') {
      if (msg.session_id) useTokenUsageStore.getState().ingest(msg.session_id, msg.metadata?.token_usage)
      return
    }
    if (msg.type === 'skill_loaded') {
      if (msg.session_id) useSkillHistoryStore.getState().ingest(msg.session_id, msg.metadata?.skill_event)
      return
    }
    if (msg.type === 'user_interaction') {
      const request = msg.metadata?.user_interaction
      if (msg.session_id && request && typeof request === 'object') {
        const interaction = request as UserInteractionRequest
        const runId = interaction.workflow_run_id || readMetadataString(msg.metadata, 'workflow_run_id')
        const key = runId ? `${msg.session_id}:run:${runId}` : msg.session_id
        const speaker = interaction.speaker ?? readTeamSpeaker(msg.metadata)
        const taskId = interaction.task_id ?? readMetadataString(msg.metadata, 'task_id')
        const taskLabel = interaction.task_label ?? readMetadataString(msg.metadata, 'task_label')
        get().addUserInteraction(key, {
          ...interaction,
          ...(runId && { workflow_run_id: runId }),
          ...(speaker && { speaker }),
          ...(taskId && { task_id: taskId }),
          ...(taskLabel && { task_label: taskLabel }),
        })
      }
      return
    }
    if (msg.type === 'outbound_confirm_request') {
      const request = parseOutboundConfirmRequest(msg)
      if (request) useOutboundConfirmStore.getState().push(request)
      return
    }
    const workflowRunId = readMetadataString(msg.metadata, 'workflow_run_id')
    if (!workflowRunId && msg.session_id && msg.metadata?.effective_agent_profile && !msg.metadata._plan_event) {
      get().rememberAuto(sessionId, msg.metadata.effective_agent_profile, true)
    }
    let logSessionId = workflowRunId ? `${sessionId}:run:${workflowRunId}` : sessionId
    if (msg.type === 'stop_ack') {
      const turnId = readMetadataString(msg.metadata, 'turn_id')
      if (turnId) {
        const writers = get().activeTurnIdBySession
        if (!workflowRunId) {
          // Older acknowledgements can echo the writer without its run.
          const keys = Object.keys(writers).filter((key) => key === sessionId || key.startsWith(`${sessionId}:run:`))
          const target = keys.find((key) => writers[key] === turnId)
          if (!target && keys.length) return
          if (target) logSessionId = target
        }
        if (writers[logSessionId] && writers[logSessionId] !== turnId) return
      }
    }
    if (msg.type === 'response' && msg.metadata?._side_reply === true) {
      // A side response is transcript-only, even on a reconnected socket
      // where we have not yet seen lifecycle events. It can also arrive late.
      const rejectedInterrupt = msg.metadata.busy_action === 'interrupt'
        && msg.metadata.parent_turn_id === get().activeTurnIdBySession[logSessionId]
      if ((msg.metadata.busy_action === 'stop' || rejectedInterrupt) && get().stoppingBySession[logSessionId]) {
        // A delayed or rejected stop must leave the current writer live.
        set((state) => ({ stoppingBySession: withoutSession(state.stoppingBySession, logSessionId) }))
      }
      get().addLog(logSessionId, {
        id: `log-${++logIdCounter}`,
        timestamp: new Date().toISOString(),
        content: msg.content,
        type: 'response',
        metadata: msg.metadata,
      })
      return
    }
    // Live phases are bound to an admitted writer. Never log these frames,
    // accept late packets for a replacement writer, or revive a stopped turn.
    if (msg.type === 'progress' && msg.metadata?._activity_ping && msg.metadata._activity_phase) {
      const meta = msg.metadata
      const phase = meta._activity_phase
      const turnId = readMetadataString(meta, 'turn_id')
      const state = get()
      if (!turnId || state.activeTurnIdBySession[logSessionId] !== turnId
        || !state.streamingBySession[logSessionId] || state.stoppingBySession[logSessionId]
        || !phases.some(p => p === phase)) return
      const tool = meta._activity_tool
      const job = phase === 'tool' && (tool === 'bg' || tool === 'exec')
        ? readJobActivity(meta._activity_job, tool, { sessionId, turnId, workflowRunId: workflowRunId ?? undefined }) : undefined
      if (meta._activity_job !== undefined && !job) return
      if (job && (isPrivateSession(sessionId) || meta.sensitivity === 'sensitive')) {
        job.output = undefined
        job.events = []
      }
      noteActivity(logSessionId)
      if (job && (job.exitCode !== undefined || job.timedOut)) {
        const recent = state.finishedJobsBySession[logSessionId] ?? []
        set({
          activityBySession: withoutSession(state.activityBySession, logSessionId),
          ...(job.output && { finishedJobsBySession: { ...state.finishedJobsBySession,
            [logSessionId]: [...recent.filter(item => item.output?.id !== job.output?.id), job].slice(-3),
          } }),
        })
        return
      }
      set({ activityBySession: { ...state.activityBySession, [logSessionId]: {
        phase: phase as ActivityPhase, at: Date.now(), tool: readMetadataString(meta, '_activity_tool') ?? undefined,
        ...(job && { job }),
        ...((phase === 'retry' || phase === 'model') && { recovery: parseModelRecovery(meta._model_recovery) }),
      } } })
      return
    }
    noteActivity(logSessionId)

    // A generic heartbeat can interleave with snapshots. Only explicit null
    // ends the wait (including a timeout); the parent turn can still be busy.
    const rawWait = msg.metadata?._subagent_wait
    if (msg.type === 'progress' && rawWait !== undefined) {
      const turnId = readMetadataString(msg.metadata, 'turn_id')
      const wait = readSubagentWait(rawWait, turnId)
      if (rawWait !== null && !wait) return
      set((state) => {
        const waits = state.subagentWaitBySession
        const current = waits[logSessionId]
        const owner = state.activeTurnIdBySession[logSessionId] ?? current?.turnId
        if (owner && turnId && owner !== turnId) return state
        if (!wait) return current ? { subagentWaitBySession: withoutSession(waits, logSessionId) } : state
        if (state.stoppingBySession[sessionId] || state.stoppingBySession[logSessionId]
          || (state.turnEventsSupported && !state.streamingBySession[logSessionId])) return state
        return {
          subagentWaitBySession: { ...waits, [logSessionId]: wait },
          ...setSessionStreaming(state, logSessionId, true),
        }
      })
      return
    }

    if (msg.type === 'turn_started') {
      const turnId = readMetadataString(msg.metadata, 'turn_id')
      get().clearUserInteractions(logSessionId, { keepTaskScoped: true })
      set((state) => {
        const lastTurnEnd = { ...state.lastTurnEndBySession }
        delete lastTurnEnd[logSessionId]
        const writer = state.activeTurnIdBySession[logSessionId]
        const replacing = writer && turnId && writer !== turnId
        const previous = state.logsByProject[logSessionId]
        const cleared = replacing && clearStreamingFlags(previous)
        return {
          turnEventsSupported: true,
          ...(replacing && {
            stoppingBySession: withoutSession(state.stoppingBySession, logSessionId),
            activeSpeakerBySession: withoutSession(state.activeSpeakerBySession, logSessionId),
          }),
          ...(cleared && cleared !== previous && { logsByProject: { ...state.logsByProject, [logSessionId]: cleared } }),
          activeTurnIdBySession: turnId
            ? { ...state.activeTurnIdBySession, [logSessionId]: turnId }
            : withoutSession(state.activeTurnIdBySession, logSessionId),
          lastTurnEndBySession: lastTurnEnd,
          finishedJobsBySession: withoutSession(state.finishedJobsBySession, logSessionId),
          activityBySession: withoutSession(state.activityBySession, logSessionId),
          subagentWaitBySession: withoutSession(state.subagentWaitBySession, logSessionId),
          ...setSessionStreaming(state, logSessionId, true, replacing ? Date.now() : undefined),
        }
      })
      return
    }

    if (msg.type === 'turn_finished') {
      const turnId = readMetadataString(msg.metadata, 'turn_id') ?? ''
      const writer = get().activeTurnIdBySession[logSessionId]
      // A queued writer or a restarted run may already have taken over.
      if (writer && turnId && writer !== turnId) return
      get().clearUserInteractions(logSessionId, { keepTaskScoped: true })
      if (msg.session_id) {
        if (readMetadataString(msg.metadata, 'sensitivity') === 'sensitive') {
          usePrivacyStore.getState().notePrivate(msg.session_id)
        } else if (isPrivateSession(msg.session_id)) {
          // Marked private here, but the engine ran the turn as normal: it
          // predates private sessions, so say so instead of showing a lock.
          usePrivacyStore.getState().noteUnsupported(msg.session_id)
        }
      }
      const rawReason = readMetadataString(msg.metadata, 'stop_reason')
      const stopReason = (rawReason && TURN_STOP_REASONS.has(rawReason) ? rawReason : 'completed') as TurnStopReason
      set((state) => {
        const stopping = { ...state.stoppingBySession }
        delete stopping[sessionId]
        delete stopping[logSessionId]
        const activeSpeakers = { ...state.activeSpeakerBySession }
        delete activeSpeakers[logSessionId]
        const list = state.logsByProject[logSessionId]
        const cleared = clearStreamingFlags(list)
        return {
          turnEventsSupported: true,
          stoppingBySession: stopping,
          activeTurnIdBySession: withoutSession(state.activeTurnIdBySession, logSessionId),
          activityBySession: withoutSession(state.activityBySession, logSessionId),
          subagentWaitBySession: withoutSession(state.subagentWaitBySession, logSessionId),
          activeSpeakerBySession: activeSpeakers,
          ...setSessionStreaming(state, logSessionId, false),
          lastTurnEndBySession: { ...state.lastTurnEndBySession, [logSessionId]: { turnId, stopReason } },
          logsByProject: cleared === list || !cleared
            ? state.logsByProject
            : { ...state.logsByProject, [logSessionId]: cleared },
        }
      })
      stopPlanPolling(resolveProjectRefreshId(msg, sessionId))
      // The turn may have installed a skill (hub_install); keep the composer's list current.
      void useSkillPluginsStore.getState().refresh(GLOBAL_SKILLS_SESSION_ID)
      return
    }

    if (msg.type === 'stop_ack') {
      stopPlanPolling(sessionId)
      clearResponseRefreshTimers(sessionId)
      // Only a legacy acknowledgement without either ID is project-wide.
      const projectWide = !workflowRunId && !readMetadataString(msg.metadata, 'turn_id')
      const prefix = `${logSessionId}:run:`
      set((state) => {
        let streaming = setSessionStreaming(state, logSessionId, false)
        const targetKeys = new Set<string>([logSessionId])
        for (const k of Object.keys(state.streamingBySession)) {
          if (projectWide && k.startsWith(prefix)) {
            targetKeys.add(k)
            streaming = setSessionStreaming(streaming, k, false)
          }
        }
        let nextLogsByProject = state.logsByProject
        for (const key of targetKeys) {
          const list = state.logsByProject[key]
          const cleared = clearStreamingFlags(list)
          if (!cleared || cleared === list) continue
          if (nextLogsByProject === state.logsByProject) {
            nextLogsByProject = { ...state.logsByProject }
          }
          nextLogsByProject[key] = cleared
        }
        return {
          userInteractionsBySession: withoutSession(state.userInteractionsBySession, logSessionId, projectWide),
          stoppingBySession: withoutSession(state.stoppingBySession, logSessionId, projectWide),
          activeTurnIdBySession: withoutSession(state.activeTurnIdBySession, logSessionId, projectWide),
          activityBySession: withoutSession(state.activityBySession, logSessionId, projectWide),
          finishedJobsBySession: withoutSession(state.finishedJobsBySession, logSessionId, projectWide),
          subagentWaitBySession: withoutSession(state.subagentWaitBySession, logSessionId, projectWide),
          activeSpeakerBySession: withoutSession(state.activeSpeakerBySession, logSessionId, projectWide),
          ...streaming,
          logsByProject: nextLogsByProject,
        }
      })
      return
    }

    // Live token streaming: grow a single assistant entry as deltas arrive,
    // then finalize it on stream end. No final `response` is sent while
    // streaming, so this entry is the canonical message until reload.
    if (msg.type === 'stream_delta') {
      if (!msg.content) return
      const streamMeta = extractStreamMeta(msg.metadata)
      const speaker = readTeamSpeaker(msg.metadata)
      const buffered = _pendingDeltas.get(logSessionId)
      if (buffered && !sameStreamChannel(buffered.meta, streamMeta)) {
        // Different speaker or stream_id started before rAF flushed the previous one.
        get().flushStreamDeltas()
      }
      if (!_pendingDeltas.has(logSessionId) && liveStreamIndex(get().logsByProject[logSessionId], streamMeta) < 0) {
        // First token of a reply: show it right away.
        set((state) => ({
          activityBySession: withoutSession(state.activityBySession, logSessionId),
          logsByProject: {
            ...state.logsByProject,
            [logSessionId]: appendStreamDelta(state.logsByProject[logSessionId] ?? [], msg.content, streamMeta),
          },
          ...setSessionStreaming(state, logSessionId, true),
          ...(speaker
            ? { activeSpeakerBySession: { ...state.activeSpeakerBySession, [logSessionId]: speaker } }
            : {}),
        }))
        return
      }
      const existing = _pendingDeltas.get(logSessionId)
      _pendingDeltas.set(logSessionId, {
        content: (existing?.content ?? '') + msg.content,
        meta: existing?.meta ?? streamMeta,
      })
      scheduleStreamFlush(get().flushStreamDeltas)
      return
    }

    // The engine restarted generation (provider retry or model fallback):
    // withdraw the partial reply so the retry does not append to it. The
    // session stays busy, so the thinking indicator comes back.
    if (msg.type === 'stream_reset') {
      discardPendingDeltas(logSessionId)
      const resetMeta = extractStreamMeta(msg.metadata)
      set((state) => {
        const list = state.logsByProject[logSessionId]
        if (!list) return state
        let idx = -1
        for (let i = list.length - 1; i >= 0; i -= 1) {
          if (matchesStreamBoundary(list[i], resetMeta)) {
            idx = i
            break
          }
        }
        if (idx < 0) return state
        const next = [...list.slice(0, idx), ...list.slice(idx + 1)]
        return {
          logsByProject: { ...state.logsByProject, [logSessionId]: next },
          ...setSessionStreaming(state, logSessionId, true),
        }
      })
      return
    }

    if (msg.type === 'stream_end') {
      const endMeta = extractStreamMeta(msg.metadata)
      set((state) => {
        const list = state.logsByProject[logSessionId]
        let nextLogs = state.logsByProject
        const matches = list?.filter((entry) => matchesStreamBoundary(entry, endMeta))
        if (matches?.length) {
          nextLogs = {
            ...state.logsByProject,
            [logSessionId]: list.map((e) => {
              if (!matches.includes(e)) return e
              const meta = { ...e.metadata, ...endMeta }
              // A sole live reply owns a legacy, unlabelled delivery. Don't
              // duplicate a single file across concurrent speakers.
              if (Array.isArray(msg.metadata?.attachments) && (matches.length === 1 || sameStreamChannel(e.metadata, endMeta))) {
                meta.attachments = msg.metadata.attachments
              }
              delete meta._streaming
              return { ...e, metadata: meta }
            }),
          }
        }
        const activeSpeakers = { ...state.activeSpeakerBySession }
        const remaining = nextLogs[logSessionId]?.find((entry) => entry.metadata?._streaming)
        const keepWriter = state.turnEventsSupported || remaining
        if (remaining) activeSpeakers[logSessionId] = readTeamSpeaker(remaining.metadata)
        else delete activeSpeakers[logSessionId]
        return {
          logsByProject: nextLogs,
          activeSpeakerBySession: activeSpeakers,
          // stream_end closes one LLM call, not the turn; with lifecycle events
          // turn_finished decides when the session is idle.
          activeTurnIdBySession: keepWriter
            ? state.activeTurnIdBySession
            : withoutSession(state.activeTurnIdBySession, logSessionId),
          subagentWaitBySession: keepWriter
            ? state.subagentWaitBySession
            : withoutSession(state.subagentWaitBySession, logSessionId),
          ...(!keepWriter && setSessionStreaming(state, logSessionId, false)),
        }
      })
      return
    }

    const statusOnly = msg.metadata?._activity_ping === true
    const entry: LogEntry = {
      id: `log-${++logIdCounter}`,
      timestamp: new Date().toISOString(),
      content: msg.content,
      type: msg.type === 'skill_fallback_required' ? 'response' : msg.type,
      metadata: msg.type === 'skill_fallback_required'
        ? { ...msg.metadata, _skill_fallback_required: true }
        : msg.metadata,
    }

    const usageUpdate = readUsageFromMetadata(msg.metadata)
    const enterPlan = shouldEnterPlanFromMetadata(msg.metadata)
    const projectRefreshId = resolveProjectRefreshId(msg, sessionId)
    const terminalProgress = isTerminalProgressMessage(msg)

    const speaker = readTeamSpeaker(msg.metadata)
    set((state) => {
      const streaming = (msg.type === 'progress' && !terminalProgress) || msg.type === 'tool_call'
      const next: Partial<AgentState> = {
        // Legacy engines only: infer from the message type.
        ...(!state.turnEventsSupported && setSessionStreaming(state, logSessionId, streaming)),
      }
      if (!state.turnEventsSupported && !streaming) {
        next.activeTurnIdBySession = withoutSession(state.activeTurnIdBySession, logSessionId)
      }
      if (terminalProgress || (!state.turnEventsSupported && !streaming)) {
        next.subagentWaitBySession = withoutSession(state.subagentWaitBySession, logSessionId)
      }
      if (speaker && (msg.type === 'progress' || msg.type === 'tool_call')) {
        next.activeSpeakerBySession = { ...state.activeSpeakerBySession, [logSessionId]: speaker }
      }
      if (!statusOnly) {
        if (entry.content.trim()) next.activityBySession = withoutSession(state.activityBySession, logSessionId)
        next.logsByProject = {
          ...state.logsByProject,
          [logSessionId]: [...(state.logsByProject[logSessionId] ?? []), entry],
        }
      }
      if (usageUpdate) {
        const prev = state.usageBySession[sessionId]
        // Token totals only ever go up within a session; ignore stale or
        // out-of-order broadcasts that would make the chip flicker backwards.
        if (!prev || usageUpdate.tokensUsed >= prev.tokensUsed) {
          next.usageBySession = {
            ...state.usageBySession,
            [sessionId]: {
              tokensUsed: usageUpdate.tokensUsed,
              maxTokens: usageUpdate.maxTokens,
              updatedAt: Date.now(),
            },
          }
        } else if (
          prev.maxTokens !== usageUpdate.maxTokens &&
          usageUpdate.maxTokens !== null
        ) {
          // Budget changed mid-session (e.g. user edited the policy);
          // reflect the new ceiling without rewinding the cumulative count.
          next.usageBySession = {
            ...state.usageBySession,
            [sessionId]: {
              ...prev,
              maxTokens: usageUpdate.maxTokens,
              updatedAt: Date.now(),
            },
          }
        }
      }
      return next as AgentState
    })

    if (terminalProgress) {
      stopPlanPolling(projectRefreshId)
      if (projectRefreshId) {
        void useProjectStore.getState().refreshPlan(projectRefreshId)
        scheduleResponseRefreshes(projectRefreshId, false)
      }
    } else if (msg.type === 'progress' || msg.type === 'tool_call') {
      clearResponseRefreshTimers(projectRefreshId)
      ensurePlanPolling(projectRefreshId)
      if (enterPlan && projectRefreshId) {
        void useProjectStore.getState().refreshPlan(projectRefreshId, { enterPlan: true })
      }
    } else if (msg.type === 'response') {
      stopPlanPolling(projectRefreshId)
      if (projectRefreshId) {
        void useProjectStore.getState().refreshPlan(
          projectRefreshId,
          enterPlan ? { enterPlan: true } : undefined,
        )
        scheduleResponseRefreshes(projectRefreshId, enterPlan)
      }
    }
  },

  markSessionPending: (sessionId, turnId) =>
    set((state) => {
      noteActivity(sessionId)
      const next = setSessionStreaming(state, sessionId, true)
      return next.streamingBySession === state.streamingBySession ? state : {
        ...next,
        // Enable immediate Stop before the engine echoes the first turn id.
        ...(turnId && { activeTurnIdBySession: { ...state.activeTurnIdBySession, [sessionId]: turnId } }),
      }
    }),

  markSessionIdle: (sessionId) =>
    set((state) => {
      const next = setSessionStreaming(state, sessionId, false)
      return next.streamingBySession === state.streamingBySession ? state : {
        ...next,
        activeTurnIdBySession: withoutSession(state.activeTurnIdBySession, sessionId),
        stoppingBySession: withoutSession(state.stoppingBySession, sessionId),
        activeSpeakerBySession: withoutSession(state.activeSpeakerBySession, sessionId),
        activityBySession: withoutSession(state.activityBySession, sessionId),
        subagentWaitBySession: withoutSession(state.subagentWaitBySession, sessionId),
      }
    }),

  markSessionStopping: (sessionId) =>
    set((state) => ({
      stoppingBySession: { ...state.stoppingBySession, [sessionId]: true },
      activityBySession: withoutSession(state.activityBySession, sessionId, true),
      finishedJobsBySession: withoutSession(state.finishedJobsBySession, sessionId, true),
      subagentWaitBySession: withoutSession(state.subagentWaitBySession, sessionId, true),
    })),

  isSessionStreaming: (sessionId) => {
    if (!sessionId) return false
    return get().streamingBySession[sessionId] ?? false
  },

  syncActiveTurns: (sessionId, active) =>
    set((state) => {
      const now = Date.now()
      const activeKeys = new Set<string>()
      let streaming: StreamingState = state
      let writers = state.activeTurnIdBySession
      let activity = state.activityBySession
      let results = state.finishedJobsBySession
      let waits = state.subagentWaitBySession
      let stopping = state.stoppingBySession
      let speakers = state.activeSpeakerBySession
      let logs = state.logsByProject
      for (const turn of active) {
        const key = turn.workflow_run_id ? `${sessionId}:run:${turn.workflow_run_id}` : sessionId
        activeKeys.add(key)
        const newWriter = writers[key] !== turn.turn_id
        const pending = !writers[key] ? streaming.turnStartedAtBySession[key] : undefined
        const start = turn.started_at ? Math.min(pending ?? now, turn.started_at * 1000) : pending ?? now
        streaming = setSessionStreaming(streaming, key, true, newWriter ? start : undefined)
        if (newWriter) {
          activity = withoutSession(activity, key)
          results = withoutSession(results, key)
          if (writers[key]) {
            discardPendingDeltas(key)
            stopping = withoutSession(stopping, key)
            speakers = withoutSession(speakers, key)
            const cleared = clearStreamingFlags(logs[key])
            if (cleared && cleared !== logs[key]) logs = { ...logs, [key]: cleared }
          }
          writers = { ...writers, [key]: turn.turn_id }
          if (waits[key]?.turnId && waits[key].turnId !== turn.turn_id) waits = withoutSession(waits, key)
        }
        if (turn.recovery && !stopping[key]) {
          if (activity[key]?.recovery?.id !== turn.recovery.id) {
            activity = { ...activity, [key]: {
              phase: turn.recovery.waiting ? 'model' : 'retry', at: Date.now(), recovery: turn.recovery,
            } }
          }
        } else if (activity[key]?.recovery) {
          activity = withoutSession(activity, key)
        }
      }
      for (const key of Object.keys(streaming.streamingBySession)) {
        if (!streaming.streamingBySession[key] || activeKeys.has(key)) continue
        if (key !== sessionId && !key.startsWith(`${sessionId}:run:`)) continue
        if (now - (_lastActivityAt[key] ?? 0) < TURN_SYNC_GRACE_MS) continue
        streaming = setSessionStreaming(streaming, key, false)
        writers = withoutSession(writers, key)
        waits = withoutSession(waits, key)
        activity = withoutSession(activity, key)
        stopping = withoutSession(stopping, key)
        speakers = withoutSession(speakers, key)
        const cleared = clearStreamingFlags(logs[key])
        if (cleared && cleared !== logs[key]) logs = { ...logs, [key]: cleared }
      }
      return streaming.streamingBySession === state.streamingBySession
        && streaming.turnStartedAtBySession === state.turnStartedAtBySession
        && activity === state.activityBySession
        && writers === state.activeTurnIdBySession ? state : {
        ...streaming, activeTurnIdBySession: writers, subagentWaitBySession: waits,
        activityBySession: activity, finishedJobsBySession: results,
        stoppingBySession: stopping, activeSpeakerBySession: speakers, logsByProject: logs,
      }
    }),

  setConnected: (connected) =>
    set((state) => {
      if (state.connected === connected) return state
      if (!connected) {
        discardPendingDeltas()
        for (const id of Object.keys(_pollTimers)) stopPlanPolling(id)
        for (const id of Object.keys(_responseRefreshTimers)) clearResponseRefreshTimers(id)
        const streamingBySession = Object.fromEntries(
          Object.keys(state.streamingBySession).map((id) => [id, false]),
        ) as Record<string, boolean>
        // The engine may have been replaced while offline; relearn on reconnect.
        return {
          connected, connectionEpoch: state.connectionEpoch + 1, streamingBySession, turnStartedAtBySession: {},
          activeTurnIdBySession: {}, stoppingBySession: {}, activeSpeakerBySession: {},
          activityBySession: {}, finishedJobsBySession: {}, subagentWaitBySession: {}, turnEventsSupported: false,
        }
      }
      return { connected }
    }),

  flushStreamDeltas: () => {
    cancelScheduledFlush()
    if (_pendingDeltas.size === 0) return
    const pending = Array.from(_pendingDeltas.entries())
    _pendingDeltas.clear()
    set((state) => {
      const logsByProject = { ...state.logsByProject }
      let streaming: StreamingState = state
      let activeSpeakerBySession = state.activeSpeakerBySession
      for (const [id, item] of pending) {
        logsByProject[id] = appendStreamDelta(logsByProject[id] ?? [], item.content, item.meta)
        streaming = setSessionStreaming(streaming, id, true)
        const sp = readTeamSpeaker(item.meta)
        if (sp) activeSpeakerBySession = { ...activeSpeakerBySession, [id]: sp }
      }
      return { logsByProject, ...streaming, activeSpeakerBySession }
    })
  },

  clearLogs: (projectId) =>
    set((state) => {
      const prefix = `${projectId}:run:`
      discardPendingDeltas(projectId)
      for (const key of Array.from(_pendingDeltas.keys())) {
        if (key.startsWith(prefix)) discardPendingDeltas(key)
      }
      stopPlanPolling(projectId)
      clearResponseRefreshTimers(projectId)
      const updated = { ...state.logsByProject }
      delete updated[projectId]
      for (const key of Object.keys(updated)) {
        if (key.startsWith(prefix)) delete updated[key]
      }
      const usage = { ...state.usageBySession }
      delete usage[projectId]
      for (const key of Object.keys(usage)) {
        if (key.startsWith(prefix)) delete usage[key]
      }
      const interactions = { ...state.userInteractionsBySession }
      delete interactions[projectId]
      for (const key of Object.keys(interactions)) {
        if (key.startsWith(prefix)) delete interactions[key]
      }
      const stopping = { ...state.stoppingBySession }
      delete stopping[projectId]
      for (const key of Object.keys(stopping)) {
        if (key.startsWith(prefix)) delete stopping[key]
      }
      const activeSpeakers = { ...state.activeSpeakerBySession }
      delete activeSpeakers[projectId]
      for (const key of Object.keys(activeSpeakers)) {
        if (key.startsWith(prefix)) delete activeSpeakers[key]
      }
      let streaming = setSessionStreaming(state, projectId, false)
      for (const key of Object.keys(streaming.streamingBySession)) {
        if (key.startsWith(prefix)) streaming = setSessionStreaming(streaming, key, false)
      }
      const lastTurnEnd = { ...state.lastTurnEndBySession }
      delete lastTurnEnd[projectId]
      for (const key of Object.keys(lastTurnEnd)) {
        if (key.startsWith(prefix)) delete lastTurnEnd[key]
      }
      return {
        lastAutoDecision: state.lastAutoDecision?.sessionId === projectId ? undefined : state.lastAutoDecision,
        autoBySession: withoutSession(state.autoBySession, projectId),
        logsByProject: updated,
        ...streaming,
        activeTurnIdBySession: withoutSession(state.activeTurnIdBySession, projectId, true),
        stoppingBySession: stopping,
        activityBySession: withoutSession(state.activityBySession, projectId, true),
        finishedJobsBySession: withoutSession(state.finishedJobsBySession, projectId, true),
        subagentWaitBySession: withoutSession(state.subagentWaitBySession, projectId, true),
        activeSpeakerBySession: activeSpeakers,
        usageBySession: usage,
        userInteractionsBySession: interactions,
        lastTurnEndBySession: lastTurnEnd,
      }
    }),

  resetWorkspaceState: () => {
    discardPendingDeltas()
    useSkillHistoryStore.getState().reset()
    useTokenUsageStore.getState().reset()
    for (const sessionId of Object.keys(_pollTimers)) {
      stopPlanPolling(sessionId)
    }
    for (const sessionId of Object.keys(_responseRefreshTimers)) {
      clearResponseRefreshTimers(sessionId)
    }
    set({
      connectionEpoch: get().connectionEpoch + 1,
      autoBySession: {},
      lastAutoDecision: undefined,
      logsByProject: {},
      streamingBySession: {},
      turnStartedAtBySession: {},
      activeTurnIdBySession: {},
      stoppingBySession: {},
      activityBySession: {},
      finishedJobsBySession: {},
      subagentWaitBySession: {},
      activeSpeakerBySession: {},
      lastTurnEndBySession: {},
      usageBySession: {},
      userInteractionsBySession: {},
    })
  },

  addUserInteraction: (sessionId, request) =>
    set((state) => {
      const current = state.userInteractionsBySession[sessionId] ?? []
      if (current.some((item) => item.interaction_id === request.interaction_id)) return state
      return {
        userInteractionsBySession: {
          ...state.userInteractionsBySession,
          [sessionId]: [...current, request],
        },
      }
    }),

  resolveUserInteraction: (sessionId, interactionId) =>
    set((state) => {
      const current = state.userInteractionsBySession[sessionId] ?? []
      const next = current.filter((item) => item.interaction_id !== interactionId)
      if (next.length === current.length) return state
      const interactions = { ...state.userInteractionsBySession }
      if (next.length) interactions[sessionId] = next
      else delete interactions[sessionId]
      return { userInteractionsBySession: interactions }
    }),

  clearUserInteractions: (sessionId, options) =>
    set((state) => {
      if (!(sessionId in state.userInteractionsBySession)) return state
      const interactions = { ...state.userInteractionsBySession }
      if (options?.keepTaskScoped) {
        const kept = interactions[sessionId].filter((item) => Boolean(item.task_id))
        if (kept.length === interactions[sessionId].length) return state
        if (kept.length > 0) interactions[sessionId] = kept
        else delete interactions[sessionId]
      } else {
        delete interactions[sessionId]
      }
      return { userInteractionsBySession: interactions }
    }),

  getProjectLogs: (projectId) => {
    if (!projectId) return []
    return get().logsByProject[projectId] ?? []
  },

  getSessionUsage: (sessionId) => {
    if (!sessionId) return null
    return get().usageBySession[sessionId] ?? null
  },

  resetSessionUsage: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.usageBySession)) return state
      const next = { ...state.usageBySession }
      delete next[sessionId]
      return { usageBySession: next }
    }),
}))
