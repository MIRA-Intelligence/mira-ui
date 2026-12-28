import { useEffect } from 'react'
import { fetchActiveTurns } from '@/services/api'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useProjectStore } from '@/stores/projectStore'

export const TURN_SYNC_INTERVAL_MS = 30_000

/** Sessions worth asking about: every one shown as working, plus the open one. */
function sessionsToSync(): string[] {
  const { streamingBySession } = useAgentStore.getState()
  const ids = new Set(
    Object.keys(streamingBySession)
      .filter((key) => streamingBySession[key])
      .map((key) => key.split(':run:')[0]),
  )
  const { appMode, selectedTaskId } = useProjectStore.getState()
  const open = appMode === 'normal' ? useChatStore.getState().activeChatId : selectedTaskId
  if (open) ids.add(open)
  return [...ids]
}

export async function syncTurns(sessionIds: string[] = sessionsToSync()): Promise<void> {
  await Promise.all(sessionIds.map(async (sessionId) => {
    const before = useAgentStore.getState()
    const active = await fetchActiveTurns(sessionId)
    if (!active) return
    // A delayed poll for the previous writer must not reclaim the session
    // after a queued task has started (or a turn has already finished).
    const current = useAgentStore.getState()
    if (before.connected !== current.connected || before.connectionEpoch !== current.connectionEpoch) return
    // A project poll returns a snapshot of *all* its runs, while writer
    // ownership is keyed by conversation. Reject stale snapshots as a unit.
    const keys = new Set([
      sessionId,
      ...Object.keys(before.activeTurnIdBySession),
      ...Object.keys(current.activeTurnIdBySession),
      ...active.map((turn) => turn.workflow_run_id ? `${sessionId}:run:${turn.workflow_run_id}` : sessionId),
    ])
    for (const key of keys) {
      if (key !== sessionId && !key.startsWith(`${sessionId}:run:`)) continue
      if (before.activeTurnIdBySession[key] !== current.activeTurnIdBySession[key]
        || before.activityBySession[key]?.recovery !== current.activityBySession[key]?.recovery
        || before.lastTurnEndBySession[key] !== current.lastTurnEndBySession[key]) return
    }
    current.syncActiveTurns(sessionId, active)
  }))
}

/**
 * Keeps "thinking" honest against the engine's own record of running turns:
 * on every (re)connect, on opening a chat, and periodically while busy, so a
 * missed turn_finished (dropped socket, engine restart) cannot spin forever.
 */
export function useTurnSync() {
  const connected = useAgentStore((s) => s.connected)
  const isChat = useProjectStore((s) => s.appMode === 'normal')
  const openChat = useChatStore((s) => isChat ? s.activeChatId : null)
  const openProject = useProjectStore((s) => isChat ? null : s.selectedTaskId)

  useEffect(() => {
    if (!connected) return
    void syncTurns()
    const timer = setInterval(() => {
      const { streamingBySession } = useAgentStore.getState()
      if (Object.values(streamingBySession).some(Boolean)) void syncTurns()
    }, TURN_SYNC_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [connected, openChat, openProject])
}
