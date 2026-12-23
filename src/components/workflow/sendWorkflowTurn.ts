import { profileForRequest } from '@/lib/profileChoice'
import { createUuid } from '@/lib/uuid'
import { wsClient } from '@/services/websocket'
import { useAgentStore } from '@/stores/agentStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { AgentProfile, WorkflowModuleType } from '@/types'

// Use the project and profile captured when the action started. The selected
// project may already be different by the time create/submit finishes.
export function sendWorkflowTurn({
  projectId, runId, moduleType, mode, agentProfile, content, interactionAnswer,
}: {
  projectId: string
  runId: string
  moduleType: WorkflowModuleType
  mode: 'manual' | 'auto'
  agentProfile: AgentProfile
  content: string
  interactionAnswer?: string
}) {
  const conversationId = `${projectId}:run:${runId}`
  const turnId = `turn-${createUuid()}`
  const run = { workflow_run_id: runId, workflow_module_type: moduleType }
  const agent = useAgentStore.getState()
  agent.addLog(conversationId, {
    id: `user-${turnId}`,
    timestamp: new Date().toISOString(),
    content: interactionAnswer ?? content,
    type: 'response',
    metadata: {
      _user: true,
      ...(interactionAnswer && { _structured_interaction: true }),
      ...(agentProfile === 'team' && { speaker: 'user' }),
      ...run,
    },
  })
  agent.markSessionPending(conversationId, turnId)
  wsClient.send({
    type: 'message',
    content,
    session_id: projectId,
    user_id: 'ui_user',
    loop_mode: 'project',
    stream: useSettingsStore.getState().streamResponses,
    mode,
    agent_profile: profileForRequest(agentProfile, 'research'),
    turn_id: turnId,
    ...run,
  })
}
