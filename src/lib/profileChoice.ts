import { useSettingsStore } from '@/stores/settingsStore'
import type { AgentProfile, ManualAgentProfile } from '@/types'

// Resolve at creation/send time, without bulk-editing saved chats or projects.
// Synthetic plan and module turns use Research when they have no manual choice.
export function profileForRequest(profile: AgentProfile, fallback: ManualAgentProfile = 'normal'): AgentProfile {
  return profile === 'auto' && !useSettingsStore.getState().autoProfileEnabled ? fallback : profile
}
