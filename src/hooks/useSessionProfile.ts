import { useAgentStore } from '@/stores/agentStore'
import { useProfilesStore } from '@/stores/profilesStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { isCustomAgentProfile, manualProfile, type AgentProfile } from '@/types'

// The picker and the composer must agree even for restored Auto sessions.
export function useSessionProfile(threadId: string | null, selected: AgentProfile | undefined, moduleSelected: boolean) {
  const enabled = useSettingsStore(s => s.autoProfileEnabled)
  const supportsAuto = useProfilesStore(s => s.supportsAutoProfiles)
  const sessionAuto = useProfilesStore(s => s.sessionAuto)
  const custom = useProfilesStore(s => s.customProfiles)
  const effective = useAgentStore(s => {
    if (!threadId || (selected && selected !== 'auto')) return undefined
    if (moduleSelected) return 'research'
    if (sessionAuto) return s.autoBySession[threadId]
    const logs = s.logsByProject[threadId]
    return logs?.[logs.length - 1]?.metadata?.effective_agent_profile
  })
  const resolved = manualProfile(effective)
  const activeAutoProfile = !resolved || resolved === 'team' ||
    (isCustomAgentProfile(resolved) && !custom.some(p => p.id === resolved && p.description))
    ? 'normal' : resolved
  const automatic = enabled && supportsAuto && (selected ?? 'auto') === 'auto'
  const currentProfile = !supportsAuto && (!selected || selected === 'auto' || selected === 'normal')
    ? 'research' : manualProfile(selected) ?? activeAutoProfile
  // Legacy chats can have no preference. While Auto is enabled let the engine
  // restore their profile, rather than overriding it with an explicit default.
  return { enabled, automatic, resolved, currentProfile, activeAutoProfile, requestProfile: enabled ? selected : currentProfile }
}
