import { useEffect, useLayoutEffect, useState } from 'react'

import { useProjectStore } from '@/stores/projectStore'
import { useShallow } from 'zustand/react/shallow'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useProfilesStore } from '@/stores/profilesStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import { useUiStore } from '@/stores/uiStore'
import { SessionProfileMenu } from '@/components/profiles/SessionProfileMenu'
import { CustomProfileModal } from '@/components/profiles/CustomProfileModal'
import { useConnectedEngine } from '@/hooks/useConnectedEngine'
import { cn } from '@/lib/utils'
import { isCustomAgentProfile, manualProfile, type AgentProfile, type BuiltinAgentProfile, type PipelineStage } from '@/types'
import { t } from '@/i18n'
import type { I18nKey } from '@/i18n'

// Minimum useful width (px) for the truncated coreQuestion line. If the row
// has less remaining space than this after laying out everything else, the
// coreQuestion is hidden entirely instead of being allowed to overlap the
// stage tabs (issue #20).
const MIN_QUESTION_PX = 140
const MAX_QUESTION_PX = 300
// Visual gap between the fixed-content block and the coreQuestion (matches
// the `pl-3` on the <p>).
const QUESTION_GAP_PX = 12

const STAGES: { key: PipelineStage; icon: string; labelKey: I18nKey }[] = [
  { key: 'modules', icon: '◫', labelKey: 'modules' },
  { key: 'research', icon: '📚', labelKey: 'research' },
  { key: 'experiment', icon: '🔬', labelKey: 'experiment' },
  { key: 'result', icon: '📝', labelKey: 'result' },
]

const BUILTIN_PROFILE_OPTIONS: Array<{ key: BuiltinAgentProfile; labelKey: 'normalMode' | 'engineerMode' | 'researchMode' | 'teamMode' }> = [
  { key: 'normal', labelKey: 'normalMode' },
  { key: 'engineer', labelKey: 'engineerMode' },
  { key: 'research', labelKey: 'researchMode' },
  { key: 'team', labelKey: 'teamMode' },
]

function resetUnavailableProfiles(missing: (profile?: AgentProfile) => boolean) {
  const { chats, setChatProfile } = useChatStore.getState()
  for (const chat of chats) {
    if (missing(chat.agentProfile)) setChatProfile(chat.id, 'research')
  }
  const { agentProfile, tasks } = useProjectStore.getState()
  if (missing(agentProfile) || tasks.some((task) => missing(task.agentProfile))) {
    useProjectStore.setState({
      agentProfile: missing(agentProfile) ? 'research' : agentProfile,
      tasks: tasks.map((task) => missing(task.agentProfile) ? { ...task, agentProfile: 'research' } : task),
    })
  }
}

function projectStreaming(streams: Record<string, boolean>, projectId: string | null) {
  return !!projectId && (streams[projectId] || Object.keys(streams).some(
    (key) => key.startsWith(`${projectId}:run:`) && streams[key],
  ))
}

function stageBadge(task: ReturnType<typeof useProjectStore.getState>['tasks'][0], stage: PipelineStage): string | null {
  if (stage === 'modules') return null
  if (stage === 'research') {
    const count = task.research.references.length
    return count > 0 ? `${count}` : null
  }
  if (stage === 'plan') {
    const phase = task.plan?.phase
    if (phase === 'questions' || phase === 'draft') return '!'
    if (phase === 'approved') return '✓'
    return null
  }
  if (stage === 'experiment') {
    const c = task.experiments.filter((e) => e.status === 'completed' || e.status === 'skipped').length
    const total = task.experiments.length
    return total > 0 ? `${c}/${total}` : null
  }
  if (stage === 'result') {
    const has = task.result?.summary || (task.result?.sections?.length ?? 0) > 0
    return has ? '✓' : null
  }
  return null
}

export function PipelineProgress() {
  const {
    tasks,
    appMode,
    selectedTaskId,
    activeStage,
    agentProfile,
    setActiveStage,
    setAgentProfile,
  } = useProjectStore(useShallow((s) => ({
    tasks: s.tasks,
    appMode: s.appMode,
    selectedTaskId: s.selectedTaskId,
    activeStage: s.activeStage,
    agentProfile: s.agentProfile,
    setActiveStage: s.setActiveStage,
    setAgentProfile: s.setAgentProfile,
  })))
  const connected = useAgentStore((s) => s.connected)
  // Profile preferences belong to the project, even when its active writer
  // belongs to a different module than the one currently in view.
  const isStreaming = useAgentStore((s) => projectStreaming(s.streamingBySession, selectedTaskId))
  const workspaceKey = useChatStore((s) => s.workspaceKey)
  const activeChatId = useChatStore((s) => s.activeChatId)
  const chats = useChatStore((s) => s.chats)
  const activeChat = chats.find((chat) => chat.id === activeChatId)
  const draftManualProfile = useProjectStore((s) => s.draftManualProfile)
  const setChatProfile = useChatStore((s) => s.setChatProfile)
  const isChatStreaming = useAgentStore((s) => (activeChatId ? (s.streamingBySession[activeChatId] ?? false) : false))
  const customProfiles = useProfilesStore((s) => s.customProfiles)
  const sessionAuto = useProfilesStore(s => s.sessionAuto)
  const supportsAuto = useProfilesStore((s) => s.supportsAutoProfiles)
  const profilesLoaded = useProfilesStore((s) => s.loaded)
  const loadProfiles = useProfilesStore((s) => s.load)
  const resetProfiles = useProfilesStore((s) => s.reset)
  const openCreateProfileModal = useProfilesStore((s) => s.openCreateModal)
  const openEditProfileModal = useProfilesStore((s) => s.openEditModal)
  const lang = useSettingsStore((s) => s.language)
  const engine = useConnectedEngine()?.engine
  const openSettings = useSettingsStore((s) => s.openSettings)
  const openSkillsPlugins = useUiStore((s) => s.openSkillsPlugins)
  const openProviders = useUiStore((s) => s.openProviders)
  const openMcp = useUiStore((s) => s.openMcp)
  const openKnowledge = useUiStore((s) => s.openKnowledge)

  useLayoutEffect(() => {
    if (engine) return resetProfiles
  }, [engine, workspaceKey, resetProfiles])

  useEffect(() => {
    if (connected && engine) void loadProfiles(engine.signal)
  }, [connected, engine, workspaceKey, loadProfiles])

  // A deletion, an older engine (404), or newly restored history may leave
  // inactive threads or projects referencing a profile that no longer exists.
  // Only reconcile against an authoritative list, never a transient failure.
  useLayoutEffect(() => {
    if (!profilesLoaded || !engine || engine.signal.aborted || customProfiles !== useProfilesStore.getState().customProfiles) return
    const available = new Set(customProfiles.map((item) => item.id))
    resetUnavailableProfiles((id) => isCustomAgentProfile(id) && !available.has(id))
  }, [engine, profilesLoaded, customProfiles, chats, agentProfile, tasks])

  const task = tasks.find((item) => item.id === selectedTaskId)
  const hasRunningExperiment = !!task?.experiments.some((e) => e.status === 'running')

  const isChatMode = appMode === 'normal'
  const selection = isChatMode ? (activeChat?.agentProfile ?? 'auto') : agentProfile
  const automatic = supportsAuto && selection === 'auto'
  const remembered = manualProfile(isChatMode
    ? activeChat?.manualAgentProfile : selectedTaskId ? task?.manualAgentProfile : draftManualProfile)
  const threadId = isChatMode ? activeChatId : selectedTaskId
  const moduleSelected = useWorkflowStore((s) => (
    !isChatMode && !!selectedTaskId && !!s.selectedRunByProject[selectedTaskId]
  ))
  const effective = useAgentStore((s) => {
    if (!threadId || !automatic) return undefined
    // Native modules resolve Auto to Research even when the project chat used Normal.
    if (moduleSelected) return 'research'
    if (sessionAuto) return s.autoBySession[threadId]
    const logs = s.logsByProject[threadId]
    return logs?.[logs.length - 1]?.metadata?.effective_agent_profile
  })
  // Keep Auto checked when the engine changes the active prompt. Never infer a
  // manual selection from prior messages or activate a deleted custom profile.
  const resolved = manualProfile(effective)
  const activeAutoProfile = !resolved || resolved === 'team' ||
    (isCustomAgentProfile(resolved) && !customProfiles.some(p => p.id === resolved && p.description))
    ? 'normal' : resolved
  const currentProfile = !supportsAuto && (selection === 'auto' || selection === 'normal')
    ? 'research' : automatic ? activeAutoProfile : selection
  const restoreProfile = remembered && (!isCustomAgentProfile(remembered)
    || customProfiles.some((p) => p.id === remembered)) ? remembered : activeAutoProfile
  const canSwitchProfile = isChatMode
    ? Boolean(activeChatId) && !isChatStreaming
    : !isStreaming && !hasRunningExperiment

  const selectProfile = (next: AgentProfile) => {
    // Saving a custom profile is asynchronous. Don't activate it in another
    // conversation, or if a writer has started while the save was in flight.
    const project = useProjectStore.getState()
    const chat = useChatStore.getState()
    const streams = useAgentStore.getState().streamingBySession
    if (!canSwitchProfile || project.appMode !== appMode || chat.workspaceKey !== workspaceKey) return
    if (isChatMode) {
      if (!activeChatId || chat.activeChatId !== activeChatId || streams[activeChatId]) return
      setChatProfile(activeChatId, next)
    } else if (project.selectedTaskId === selectedTaskId && !projectStreaming(streams, selectedTaskId)) {
      setAgentProfile(next)
    }
  }

  const handleDeletedProfile = (deletedId: AgentProfile) => {
    // A confirmed deletion is authoritative even if the initial list failed.
    resetUnavailableProfiles((id) => id === deletedId)
    const project = useProjectStore.getState()
    // Reconciliation may already have applied the local fallback. Persist it
    // only for the project from which the active profile was deleted.
    if (!isChatMode && agentProfile === deletedId && project.selectedTaskId === selectedTaskId
      && (project.agentProfile === deletedId || project.agentProfile === 'research')) {
      setAgentProfile('research')
    }
  }

  const agentProfileBar = supportsAuto && sessionAuto ? (
    <SessionProfileMenu
      key={JSON.stringify([workspaceKey, appMode, threadId, moduleSelected])}
      automatic={automatic}
      active={automatic && !resolved ? undefined : manualProfile(currentProfile)}
      restore={restoreProfile}
      disabled={!canSwitchProfile}
      moduleSelected={moduleSelected}
      select={selectProfile}
    />
  ) : (
    <div className="shrink-0 flex items-center gap-2" data-testid="agent-profile-switcher">
      {supportsAuto && (
        <label
          className={cn(
            'inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-[var(--color-text-secondary)]',
            canSwitchProfile ? 'cursor-pointer' : 'cursor-not-allowed opacity-60',
          )}
          title={t('autoProfileHint', lang)}
        >
          <input
            type="checkbox"
            className="h-3.5 w-3.5 cursor-[inherit] accent-[var(--color-accent)]"
            checked={automatic}
            disabled={!canSwitchProfile}
            onChange={(event) => selectProfile(event.target.checked ? 'auto' : restoreProfile)}
          />
          {t('autoProfile', lang)}
        </label>
      )}
      <div
        className={cn(
          'inline-flex items-center rounded-full border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] p-0.5 transition-opacity',
          !canSwitchProfile && 'opacity-60',
        )}
        title={!canSwitchProfile && !isChatMode ? t('profileSwitchManualOnly', lang) : undefined}
      >
        {BUILTIN_PROFILE_OPTIONS.map((profile) => {
          if (!supportsAuto && profile.key === 'normal') return null
          const active = currentProfile === profile.key
          return (
            <button
              key={profile.key}
              type="button"
              data-profile-id={profile.key}
              aria-pressed={active}
              onClick={() => selectProfile(profile.key)}
              disabled={!canSwitchProfile}
              title={profile.key === 'normal' ? t('normalProfileHint', lang)
                : profile.key === 'engineer' ? t('engineerProfileHint', lang)
                : profile.key === 'team' && isChatMode ? t('teamGroupChatHint', lang) : undefined}
              className={cn(
                'relative z-10 px-2.5 py-1 text-xs font-medium rounded-full transition-colors whitespace-nowrap',
                active
                  ? 'bg-[var(--color-accent)]/20 text-[var(--color-text-primary)]'
                  : 'text-[var(--color-text-muted)]',
                canSwitchProfile && !active && 'hover:text-[var(--color-text-secondary)]',
                canSwitchProfile ? 'cursor-pointer' : 'cursor-not-allowed',
              )}
            >
              {t(profile.labelKey, lang)}
            </button>
          )
        })}

        {customProfiles.map((custom) => {
          const active = currentProfile === custom.id
          return (
            <div
              key={custom.id}
              className={cn(
                'group/cp inline-flex items-center rounded-full transition-colors',
                active && 'bg-[var(--color-accent)]/20',
              )}
            >
              <button
                type="button"
                data-profile-id={custom.id}
                aria-pressed={active}
                onClick={() => selectProfile(custom.id)}
                disabled={!canSwitchProfile}
                title={custom.description || custom.name}
                className={cn(
                  'max-w-[112px] truncate py-1 pl-2.5 pr-1 text-xs font-medium rounded-l-full transition-colors',
                  active
                    ? 'text-[var(--color-text-primary)]'
                    : 'text-[var(--color-text-muted)]',
                  canSwitchProfile && !active && 'hover:text-[var(--color-text-secondary)]',
                  canSwitchProfile ? 'cursor-pointer' : 'cursor-not-allowed',
                )}
              >
                {custom.name}
              </button>
              <button
                type="button"
                aria-label={`${t('customProfileEditHint', lang)}: ${custom.name}`}
                title={t('customProfileEditHint', lang)}
                disabled={!canSwitchProfile}
                onClick={() => openEditProfileModal(custom.slug)}
                className={cn(
                  'cursor-pointer rounded-r-full pr-2 pl-0.5 py-1 text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-accent)] transition-opacity',
                  active ? 'opacity-80 hover:opacity-100' : 'opacity-0 group-hover/cp:opacity-100 focus:opacity-100',
                )}
              >
                ✎
              </button>
            </div>
          )
        })}

        <button
          type="button"
          data-testid="add-custom-profile-btn"
          aria-label={t('customProfileAdd', lang)}
          title={t('customProfileAdd', lang)}
          disabled={!canSwitchProfile}
          onClick={openCreateProfileModal}
          className="ml-0.5 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-sm font-medium text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)] transition-colors"
        >
          +
        </button>
      </div>
    </div>
  )

  const toolButtons = (
    <div className="shrink-0 flex items-center gap-1">
      <button
        onClick={openSettings}
        className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] transition-colors"
        aria-label={t('settings', lang)}
        title={t('settings', lang)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
      <button
        onClick={openSkillsPlugins}
        className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] transition-colors"
        aria-label={t('skillsPlugins', lang)}
        title={t('skillsPlugins', lang)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13 2 3 14h9l-1 8 10-12h-9z" />
        </svg>
      </button>
      <button
        onClick={openProviders}
        className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] transition-colors"
        aria-label={t('providers', lang)}
        title={t('providers', lang)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
        </svg>
      </button>
      <button
        onClick={openMcp}
        className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] transition-colors"
        aria-label={t('mcpTitle', lang)}
        title={t('mcpTitle', lang)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 2v6" />
          <path d="M15 2v6" />
          <path d="M6 8h12v4a6 6 0 0 1-12 0z" />
          <path d="M12 18v4" />
        </svg>
      </button>
      <button
        onClick={openKnowledge}
        className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)] transition-colors"
        aria-label={t('knowledgeBases', lang)}
        title={t('knowledgeBases', lang)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
        </svg>
      </button>
    </div>
  )

  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null)
  const [fixedEl, setFixedEl] = useState<HTMLDivElement | null>(null)
  const [questionBudget, setQuestionBudget] = useState<number | null>(null)

  useLayoutEffect(() => {
    if (!containerEl || !fixedEl) return

    const update = () => {
      const containerRect = containerEl.getBoundingClientRect()
      const style = getComputedStyle(containerEl)
      const paddingLeft = parseFloat(style.paddingLeft) || 0
      const paddingRight = parseFloat(style.paddingRight) || 0
      const fixedNaturalWidth = fixedEl.scrollWidth
      const innerWidth = containerRect.width - paddingLeft - paddingRight
      const available = innerWidth - fixedNaturalWidth - QUESTION_GAP_PX
      setQuestionBudget(
        available < MIN_QUESTION_PX
          ? null
          : Math.min(MAX_QUESTION_PX, available),
      )
    }

    update()

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update)
      ro.observe(containerEl)
      ro.observe(fixedEl)
    }
    window.addEventListener('resize', update)

    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [containerEl, fixedEl])

  const modal = (
    <CustomProfileModal
      onActivateProfile={selectProfile}
      onDeletedActiveProfile={handleDeletedProfile}
    />
  )

  // Quick Chat: unified Profile switcher (Team = Team Group Chat) + custom AGENTS.md `+` button.
  if (isChatMode) {
    return (
      <>
        <div className="flex items-center gap-3 py-2 px-6 border-b border-[var(--color-border)] bg-[var(--color-bg-primary)] overflow-x-auto">
          {toolButtons}
          <div className="h-4 w-px bg-[var(--color-border)] shrink-0" />
          {agentProfileBar}
          <div className="h-4 w-px bg-[var(--color-border)] shrink-0" />
          <span className="text-xs text-[var(--color-text-muted)] shrink-0">{t('normalChatTitle', lang)}</span>
        </div>
        {modal}
      </>
    )
  }

  if (!task) {
    return (
      <>
        <div className="flex items-center gap-3 py-2 px-6 border-b border-[var(--color-border)] bg-[var(--color-bg-primary)] overflow-x-auto">
          {toolButtons}
          <div className="h-4 w-px bg-[var(--color-border)] shrink-0" />
          {agentProfileBar}
          <div className="h-4 w-px bg-[var(--color-border)] shrink-0" />
          <span className="text-xs text-[var(--color-text-muted)] shrink-0">{t('noProjectSelected', lang)}</span>
        </div>
        {modal}
      </>
    )
  }

  return (
    <>
      <div
        ref={setContainerEl}
        className="flex items-center py-2 px-6 border-b border-[var(--color-border)] bg-[var(--color-bg-primary)] overflow-x-auto"
      >
        <div ref={setFixedEl} className="flex items-center gap-3 shrink-0">
          {toolButtons}
          <div className="h-4 w-px bg-[var(--color-border)] shrink-0" />
          {agentProfileBar}

          <div className="h-4 w-px bg-[var(--color-border)] shrink-0" />

          {/* Stage tabs — shrink-0 so the buttons keep their natural width and
              never overflow into the coreQuestion area. */}
          <div className="flex items-center gap-0.5 shrink-0">
            {STAGES.map((stage, idx) => {
              const isActive = activeStage === stage.key
              const badge = stageBadge(task, stage.key)

              return (
                <div key={stage.key} className="flex items-center">
                  {idx > 0 && (
                    <div className="w-6 h-px bg-[var(--color-border)] mx-0.5" />
                  )}
                  <button
                    onClick={() => setActiveStage(stage.key)}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-all select-none ${
                      isActive
                        ? 'bg-[var(--color-accent)]/12 text-[var(--color-accent)] ring-1 ring-[var(--color-accent)]/30'
                        : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
                    }`}
                  >
                    <span>{stage.icon}</span>
                    <span>{t(stage.labelKey, lang)}</span>
                    {badge && (
                      <span className={`text-[10px] font-mono px-1 rounded ${
                        isActive
                          ? 'bg-[var(--color-accent)]/20 text-[var(--color-accent)]'
                          : 'bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)]'
                      }`}>
                        {badge}
                      </span>
                    )}
                  </button>
                </div>
              )
            })}
          </div>
          {isStreaming && (
            <div className="shrink-0 flex items-center gap-1.5 px-2 py-1 rounded-full bg-[var(--color-accent)]/8">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-accent)] animate-pulse" />
              <span className="text-[10px] text-[var(--color-accent)] font-medium">{t('working', lang)}</span>
            </div>
          )}
        </div>

        {/* Project question — hidden when the remaining space is below
            MIN_QUESTION_PX so it can never collide with the stage tabs. */}
        {questionBudget !== null && task.coreQuestion && (
          <p
            style={{ maxWidth: questionBudget }}
            className="ml-auto pl-3 text-xs text-[var(--color-text-muted)] truncate min-w-0"
            title={task.coreQuestion}
          >
            {task.coreQuestion}
          </p>
        )}
      </div>
      {modal}
    </>
  )
}
