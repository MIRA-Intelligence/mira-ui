import type { I18nKey } from '@/i18n'
import type { RuntimeConfigPayload } from '@/services/runtimeConfig'
import type { LogEntry, TeamMessageKind, TeamSpeaker } from '@/types'

export type TeamAgentRole = 'supervisor' | 'critic' | 'student'

export interface TeamRoleVisual {
  role: TeamAgentRole
  mention: string
  monogram: string
  labelKey: I18nKey
  descKey: I18nKey
  avatarClass: string
  bubbleClass: string
  badgeClass: string
  nameClass: string
}

export const TEAM_ROLE_ORDER: readonly TeamAgentRole[] = ['supervisor', 'critic', 'student']

export const TEAM_ROLE_VISUALS: Record<TeamAgentRole, TeamRoleVisual> = {
  supervisor: {
    role: 'supervisor',
    mention: '@Supervisor',
    monogram: 'S',
    labelKey: 'roleSupervisor',
    descKey: 'roleSupervisorDesc',
    avatarClass: 'bg-indigo-500/18 text-indigo-400 border-indigo-500/35',
    bubbleClass: 'border-[var(--color-border)] bg-[var(--color-bg-secondary)]',
    badgeClass: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/25',
    nameClass: 'text-indigo-400',
  },
  critic: {
    role: 'critic',
    mention: '@Critic',
    monogram: 'C',
    labelKey: 'roleCritic',
    descKey: 'roleCriticDesc',
    avatarClass: 'bg-amber-500/18 text-amber-400 border-amber-500/35',
    bubbleClass: 'border-amber-500/30 bg-amber-500/5',
    badgeClass: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    nameClass: 'text-amber-400',
  },
  student: {
    role: 'student',
    mention: '@Student',
    monogram: 'E',
    labelKey: 'roleStudent',
    descKey: 'roleStudentDesc',
    avatarClass: 'bg-emerald-500/18 text-emerald-400 border-emerald-500/35',
    bubbleClass: 'border-emerald-500/25 bg-emerald-500/5',
    badgeClass: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25',
    nameClass: 'text-emerald-400',
  },
}

export const MESSAGE_KIND_KEYS: Partial<Record<TeamMessageKind, I18nKey>> = {
  critique: 'teamKindCritique',
  task_report: 'teamKindTaskReport',
  question: 'teamKindQuestion',
  answer: 'teamKindAnswer',
  delegation: 'teamKindDelegation',
}

export function extractSpeaker(meta: Record<string, unknown> | undefined): TeamSpeaker | null {
  const raw = meta?.speaker
  if (raw === 'user' || raw === 'supervisor' || raw === 'critic' || raw === 'student') {
    return raw
  }
  return null
}

export function isTeamAgentRole(speaker: TeamSpeaker | null | undefined): speaker is TeamAgentRole {
  return speaker === 'supervisor' || speaker === 'critic' || speaker === 'student'
}

export function extractMessageKind(meta: Record<string, unknown> | undefined): TeamMessageKind | null {
  const raw = meta?.message_kind
  if (
    raw === 'chat'
    || raw === 'critique'
    || raw === 'delegation'
    || raw === 'task_report'
    || raw === 'question'
    || raw === 'answer'
  ) {
    return raw
  }
  return null
}

export function hasTeamSpeakerEntries(entries: readonly LogEntry[]): boolean {
  return entries.some((entry) => {
    const sp = extractSpeaker(entry.metadata)
    return sp === 'supervisor' || sp === 'critic' || sp === 'student'
  })
}

export function resolveRoleModelLabel(
  runtimeConfig: RuntimeConfigPayload | null | undefined,
  role: TeamAgentRole,
): string | null {
  const runtime = runtimeConfig?.runtime
  if (!runtime) return null
  const roleModel = runtime[`${role}_model`]
  if (typeof roleModel === 'string' && roleModel.trim()) return roleModel.trim()
  return typeof runtime.model === 'string' && runtime.model.trim() ? runtime.model.trim() : null
}

export function shortModelName(model: string | null | undefined): string | null {
  if (!model) return null
  const cleaned = model.trim()
  if (!cleaned) return null
  const parts = cleaned.split('/')
  return parts[parts.length - 1] || cleaned
}
