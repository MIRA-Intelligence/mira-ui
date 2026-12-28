import { useAccountStore } from '@/stores/accountStore'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTeamServerStore } from '@/stores/teamServerStore'
import { createUuid } from '@/lib/uuid'
import { profileForRequest } from '@/lib/profileChoice'
import type { WsResponse } from '@/types'
import { wsClient } from './websocket'

// This key stays in the main renderer. The tray gets only a random generation id.
export function backgroundContext() {
  const settings = useSettingsStore.getState()
  const account = useAccountStore.getState()
  const team = settings.deploymentMode === 'teamServer' ? useTeamServerStore.getState() : null
  return JSON.stringify([settings.activeEngineKey, settings.apiUrl, settings.wsUrl, settings.deploymentMode,
    useChatStore.getState().workspaceKey, account.phase, account.account?.me?.user?.id,
    team?.sessionEpoch, team?.phase, team?.user?.name])
}

export function sendBackgroundChat(id: string, text: string) {
  if (!wsClient.connected || !text.trim()) return null
  const turnId = `turn-${createUuid()}`
  try {
    wsClient.send({ type: 'message', content: text, session_id: id, user_id: 'ui_user', loop_mode: 'normal',
      turn_id: turnId, agent_profile: profileForRequest('auto'), stream: useSettingsStore.getState().streamResponses })
  } catch { return null }
  useChatStore.getState().createChat({ id, activate: false })
  useChatStore.getState().touchChat(id, text)
  const agent = useAgentStore.getState()
  agent.addLog(id, { id: `user-${turnId}`, timestamp: new Date().toISOString(), content: text, type: 'response', metadata: { _user: true } })
  agent.markSessionPending(id, turnId)
  return turnId
}

export function backgroundEvent(message: WsResponse, turnId: string) {
  const turn = message.metadata?.turn_id
  if (typeof turn === 'string' && turn !== turnId) return
  if (message.type === 'progress' && (message.metadata?._model_recovery as { paused?: boolean } | undefined)?.paused) return 'waiting'
  if (['user_interaction', 'outbound_confirm_request', 'skill_fallback_required'].includes(message.type)) return 'waiting'
  const legacyEnd = !useAgentStore.getState().turnEventsSupported && message.type === 'response'
    && !message.metadata?._streaming && !message.metadata?._side_reply
  if (message.type === 'turn_finished' || message.type === 'error' || legacyEnd) return 'finished'
}

export function revealBackgroundChat(id: string) {
  const settings = useSettingsStore.getState()
  const chats = useChatStore.getState()
  if (settings.tray.quiet || !chats.chats.some(chat => chat.id === id)) return
  chats.selectChat(id)
  settings.closeSettings()
  void window.electronAPI?.revealMainWindow?.().catch(() => {})
}
