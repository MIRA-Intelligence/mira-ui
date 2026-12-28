import { VoiceInput, type VoiceInputControls } from './VoiceInput'
import type { VoiceMode } from '@/lib/voiceShortcut'
import { ComposerHints } from './ComposerHints'
import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, type ReactNode } from 'react'
import { useAgentStore, writerTailIndex, type SubagentWait } from '@/stores/agentStore'
import { useProjectStore } from '@/stores/projectStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import { draftKey as composerKey, draftScope, readDraft, subscribeDrafts, useDraftScope, writeDraft } from '@/stores/composerDrafts'
import { useChatStore } from '@/stores/chatStore'
import { useUiStore } from '@/stores/uiStore'
import { useSettingsStore, type Language } from '@/stores/settingsStore'
import { wsClient } from '@/services/websocket'
import { fetchSessionHistory } from '@/services/api'
import { readDeliveries, type DeliveryAttachment } from '@/services/deliveries'
import { useSessionProfile } from '@/hooks/useSessionProfile'
import { useConnectedEngine } from '@/hooks/useConnectedEngine'
import { isAdmin } from '@/lib/teamServerProtocol'
import { useTeamServerStore } from '@/stores/teamServerStore'
import { saveProvidersConfig } from '@/services/runtimeConfig'
import { LogEntry } from './LogEntry'
import { PausedModelControls, toolLabel, TurnActivityLine } from './TurnActivity'
import { BackgroundActivity } from './BackgroundActivity'
import {
  extractSpeaker,
  isTeamAgentRole,
  resolveRoleModelLabel,
  shortModelName,
  TEAM_ROLE_ORDER,
  TEAM_ROLE_VISUALS,
} from './teamRoles'
import { cn, formatTime } from '@/lib/utils'
import type { BusyAction, LogEntry as AgentLogEntry, TurnStopReason, WsMessage } from '@/types'
import { t, type I18nKey } from '@/i18n'
import { GLOBAL_SKILLS_SESSION_ID, useSkillPluginsStore } from '@/stores/skillPluginsStore'
import { useKnowledgeStore } from '@/stores/knowledgeStore'
import { KnowledgePicker } from '@/components/knowledge/KnowledgePicker'
import { PrivacyToggle } from '@/components/agent/PrivacyToggle'
import { isPrivateSession } from '@/stores/privacyStore'
import { PIPELINE_STAGES } from '@/components/workflow/PipelineOverview'
import { WorkflowInteractionPanel } from '@/components/workflow/WorkflowInteractionPanel'
import { UserInteractionPanel } from '@/components/agent/UserInteractionPanel'
import {
  QuotedSelectionBar,
  SelectionContextMenu,
  SelectionFloatingBar,
  copyTextToClipboard,
  formatQuotedPrompt,
  useChatSelectionActions,
  type SelectionPayload,
} from '@/components/agent/SelectionQuickActions'
import { QuickExplainPopover } from '@/components/agent/QuickExplainPopover'
import { buildWorkflowCandidates, resolveWorkflowCandidate } from '@/lib/workflowCandidates'
import type { UserInteractionRequest } from '@/types'

function createClientId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

// Condense a log line into a short one-line activity label for the working
// indicator (collapse whitespace, drop trailing noise, cap the length).
function condenseActivity(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

// Older engines send a tool hint instead of a structured activity phase.
// Never copy command arguments or raw paths to the live status line.
function deriveActivityLabel(logs: AgentLogEntry[], lang: Language): string | null {
  for (let i = writerTailIndex(logs); i >= 0; i = writerTailIndex(logs, i - 1)) {
    const entry = logs[i]
    if (entry.type !== 'tool_call' && entry.type !== 'progress') {
      // Reached a finalized response / user message: no active task trailing.
      break
    }
    const raw = (entry.content ?? '').trim()
    if (!raw || /^mira is working(?:\.\.\.)?$/i.test(raw)) continue
    if (WAIT_TOOL.test(raw)) return null
    if (entry.type === 'tool_call' || entry.metadata?._tool_hint) {
      return toolLabel(raw.match(/^\w+/)?.[0], lang)
    }
    return condenseActivity(raw, 80)
  }
  return null
}

function deriveWorkflowActivityLabel(activity: string | undefined): string | null {
  if (!activity) return null
  const normalized = activity.trim()
  if (!normalized || /^mira is working(?:\.\.\.)?$/i.test(normalized)) return null
  return condenseActivity(normalized, 80)
}

const WAIT_TOOL = /\bwait_subagents\b/i
const WAIT_LABELS = {
  starting: 'subagentStarting',
  model: 'subagentModel',
  tools: 'subagentTools',
  retrying: 'subagentRetrying',
  ok: 'completed',
  error: 'failed',
  stopped: 'subagentStopped',
  cancelled: 'subagentCancelled',
  unknown: 'subagentUnknown',
} as const

function SubagentWaitProgress({ wait, lang }: { wait: SubagentWait; lang: Language }) {
  const waiting = wait.tasks.filter((task) => task.status === 'running').length
  const minutes = Math.floor(wait.elapsedSeconds / 60)
  const elapsed = t(minutes ? 'subagentMinutesSeconds' : 'subagentSeconds', lang, {
    minutes, seconds: wait.elapsedSeconds % 60,
  })
  return (
    <div className="px-4 py-2" data-testid="subagent-wait" aria-live="polite">
      <div className="inline-flex max-w-full flex-col gap-1.5 rounded-lg bg-[var(--color-bg-tertiary)] px-3 py-2 text-[var(--color-text-secondary)]">
        <div className="flex items-center gap-2 text-sm tabular-nums">
          {t('subagentWait', lang, { waiting, total: wait.tasks.length, elapsed })}
        </div>
        <ul className="min-w-0 space-y-1 text-xs">
          {wait.tasks.map((task) => {
            const state = task.status === 'running' ? task.phase : task.status
            return (
              <li key={task.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="truncate font-medium" title={task.label}>{task.label}</span>
                <span className={cn(
                  'min-w-0 break-words',
                  state === 'retrying' && 'font-medium text-[var(--color-notice-text)]',
                  state === 'error' && 'font-medium text-[var(--color-error-text)]',
                  state === 'ok' && 'text-[var(--color-success)]',
                  (state === 'cancelled' || state === 'stopped') && 'text-[var(--color-text-muted)]',
                )}>
                  {task.status === 'running' && task.step > 0 && `${t('subagentStep', lang, { step: task.step })} · `}
                  {t(WAIT_LABELS[state], lang)}
                  {task.tool && <span className="font-mono"> {task.tool}</span>}
                </span>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

// The engine answered a form with its recommended choice (auto mode timeout).
function autoDecidedNotice(entry: AgentLogEntry, lang: Language): string | null {
  const notice = entry.metadata?._auto_decided
  if (!notice || typeof notice !== 'object') return null
  const { label, title, seconds } = notice as { label?: unknown; title?: unknown; seconds?: unknown }
  if (typeof label !== 'string') return null
  const wait = typeof seconds === 'number' ? seconds : 10
  const form = typeof title === 'string' && title ? title : null
  if (lang === 'zh') {
    return `${wait} 秒内未作答，已自动选择推荐选项「${label}」${form ? `（${form}）` : ''}并继续。`
  }
  return `No answer within ${wait}s, so the recommended option "${label}" was selected${form ? ` for "${form}"` : ''}.`
}

type RenderItem =
  | { kind: 'entry'; entry: AgentLogEntry; deliveries?: DeliveryAttachment[] }
  | { kind: 'activity_group'; id: string; entries: AgentLogEntry[] }

// Every message of a private session says so; the engine also remembers.
function privacyField(sessionId: string): { sensitivity?: 'sensitive' } {
  return isPrivateSession(sessionId) ? { sensitivity: 'sensitive' } : {}
}

function TeamMembersBar({ lang }: { lang: Language }) {
  const runtimeConfig = useSettingsStore((s) => s.runtimeConfig)
  const openProviders = useUiStore((s) => s.openProviders)

  return (
    <div
      data-testid="team-members-bar"
      className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-bg-secondary)]/50 px-4 py-1.5 text-xs shrink-0"
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
        {TEAM_ROLE_ORDER.map((role) => {
          const visual = TEAM_ROLE_VISUALS[role]
          const fullModel = resolveRoleModelLabel(runtimeConfig, role)
          const modelShort = shortModelName(fullModel)
          return (
            <span
              key={role}
              title={fullModel ? `${t(visual.labelKey, lang)} · ${fullModel}` : t(visual.descKey, lang)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-primary)] pl-1 pr-2 py-0.5 max-w-[220px]"
            >
              <span
                aria-hidden="true"
                className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px] font-semibold', visual.avatarClass)}
              >
                {visual.monogram}
              </span>
              <span className={cn('font-medium shrink-0', visual.nameClass)}>
                {t(visual.labelKey, lang)}
              </span>
              {modelShort && (
                <span className="truncate font-mono text-[10px] text-[var(--color-text-muted)]">
                  {modelShort}
                </span>
              )}
            </span>
          )
        })}
      </div>
      <button
        type="button"
        onClick={openProviders}
        className="shrink-0 text-[11px] text-[var(--color-text-muted)] hover:text-[var(--color-accent)] transition-colors"
      >
        {t('teamChatConfigureModels', lang)}
      </button>
    </div>
  )
}

function activeMentionRange(text: string, cursor: number): { start: number; query: string } | null {
  const prefix = text.slice(0, cursor)
  const match = prefix.match(/(?:^|\s)[@＠]([A-Za-z\u4e00-\u9fff]*)$/)
  if (!match) return null
  const atIndex = prefix.lastIndexOf(match[0].trimStart())
  return atIndex >= 0 ? { start: atIndex, query: match[1] } : null
}

type ComposerMessage = Pick<WsMessage, 'content' | 'selected_skill_ids' | 'media'>
const BUSY_ACTIONS = {
  steer: { label: 'busySteer', hint: 'busySteerHint' },
  queue: { label: 'busyQueue', hint: 'busyQueueHint' },
  interrupt: { label: 'busyInterrupt', hint: 'busyInterruptHint' },
} as const

// Only explicit slash-command syntax and structured payloads require a task.
// Free text (including file paths, quoted text and Team mentions) follows the picker.
function requiresQueue(message: ComposerMessage): boolean {
  return Boolean(message.selected_skill_ids?.length || message.media?.length
    || /^\/[a-z][\w-]*(?:\s|$)/i.test(message.content))
}

function ChatComposer({
  sessionId,
  draftKey,
  turnSessionId,
  activityLine,
  autoRunning = false,
  isStreaming,
  isStopping,
  lang,
  availableSkills,
  knowledgeScope,
  placeholder,
  quotedText,
  onClearQuote,
  teamMentionsEnabled = false,
  onSend,
  onStop,
}: {
  sessionId: string | null
  draftKey: string | null
  turnSessionId: string | null
  activityLine: ReactNode
  autoRunning?: boolean
  placeholder?: string
  knowledgeScope: 'project' | 'chat'
  isStreaming: boolean
  isStopping: boolean
  lang: ReturnType<typeof useSettingsStore.getState>['language']
  availableSkills: string[]
  quotedText?: string | null
  onClearQuote?: () => void
  teamMentionsEnabled?: boolean
  onSend: (message: ComposerMessage, action: BusyAction, target?: string) => boolean | Promise<boolean>
  onStop: () => void
}) {
  const [input, setInputState] = useState(() => readDraft(draftKey))
  const [enqueuing, setEnqueuing] = useState(false)
  const setInput = (value: string) => writeDraft(draftKey, value)
  const voiceControls = useRef<VoiceInputControls | null>(null)
  const [voiceStatusTarget, setVoiceStatusTarget] = useState<HTMLDivElement | null>(null)
  const [moreTools, setMoreTools] = useState(false)
  const toolsRef = useRef<HTMLDivElement>(null)
  const voiceMode = useSettingsStore(s => s.voiceMode)
  const zh = lang === 'zh'
  const taskActive = isStreaming || autoRunning
  const targetTurn = useAgentStore(s => turnSessionId ? s.activeTurnIdBySession[turnSessionId] : undefined)
  const primaryIntent = useRef<{ action: string; turn?: string } | null>(null)
  const [voiceBusy, setVoiceBusy] = useState(false)
  const primary = isStopping ? 'stopping' : taskActive && (!input.trim() || voiceBusy || enqueuing) ? 'stop' : 'send'
  const voiceDraft = useRef({ text: '', start: 0, end: 0, mode: 'toggle' as VoiceMode, turn: undefined as string | undefined, streaming: false, action: 'steer' as BusyAction })
  const [busyAction, setBusyAction] = useState<BusyAction>('steer')
  const busyChat = knowledgeScope === 'chat' && isStreaming && !!sessionId
  const writerId = useAgentStore((s) => busyChat ? s.activeTurnIdBySession[sessionId] : undefined)
  const [selectedSkills, setSelectedSkills] = useState<string[]>([])
  const [skillPickerOpen, setSkillPickerOpen] = useState(false)
  const [skillQuery, setSkillQuery] = useState('')
  const [mentionState, setMentionState] = useState<{ start: number; query: string } | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const manualHeight = useRef(88)
  const resizeDragRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null)
  const sendShortcut = useSettingsStore((s) => s.sendShortcut ?? 'enter')
  const engine = useConnectedEngine()?.engine
  const config = useSettingsStore((s) => s.runtimeConfig)
  const teamServer = useSettingsStore((s) => s.deploymentMode === 'teamServer')
  const admin = useTeamServerStore((s) => isAdmin(s.user))
  const teamScope = config?.scope === 'team' || (teamServer && admin)
  const runtime = config?.runtime
  const effortOptions = runtime?.reasoning_effort_options
  const preference = runtime?.reasoning_effort
  const selectedEffort = effortOptions
    ? effortOptions.find((effort) => effort === preference) ?? ''
    : preference ?? ''
  const effortHint = teamScope ? t('runtimeReasoningTeam', lang)
    : !effortOptions ? t('runtimeReasoningOlderEngine', lang)
    : runtime?.reasoning_effort_source === 'rejected' ? t('runtimeReasoningRejected', lang)
    : runtime?.reasoning_effort_source === 'user' ? t('runtimeReasoningFromUser', lang)
    : runtime?.reasoning_effort_source === 'inferred' ? t('runtimeReasoningInferred', lang)
    : effortOptions.length === 0 ? t('runtimeReasoningUnavailable', lang)
    : runtime?.reasoning_effort_source === 'model' ? t('runtimeReasoningFromModel', lang)
    : runtime?.reasoning_effort_source === 'provider' ? t('runtimeReasoningFromProvider', lang) : undefined
  const effortTitle = [t('runtimeReasoning', lang), selectedEffort || t('runtimeReasoningDefault', lang), effortHint].filter(Boolean).join(' · ')
  const [pendingEffort, setPendingEffort] = useState<AbortSignal | null>(null)
  const savingEffort = pendingEffort != null && pendingEffort === engine?.signal
  const effortDisabled = !engine || teamScope || !effortOptions?.length || savingEffort
  const [effortInfoOpen, setEffortInfoOpen] = useState(false)
  const effortWrapRef = useRef<HTMLDivElement>(null)
  const [effortFailure, setEffortFailure] = useState<{ signal: AbortSignal; message: string } | null>(null)
  const effortError = effortFailure && effortFailure.signal === engine?.signal ? effortFailure.message : ''

  useEffect(() => {
    if (!effortDisabled) setEffortInfoOpen(false)
  }, [effortDisabled])

  useEffect(() => {
    if (!effortInfoOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!effortWrapRef.current?.contains(event.target as Node)) setEffortInfoOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setEffortInfoOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [effortInfoOpen])

  useLayoutEffect(() => subscribeDrafts((key, value, focus) => {
    if (key !== draftKey) return
    setInputState(value)
    if (focus) textareaRef.current?.focus()
  }), [draftKey])

  useEffect(() => {
    setBusyAction('steer')
  }, [sessionId, busyChat, writerId])

  useEffect(() => {
    setMentionState(null)
    setMentionIndex(0)
  }, [teamMentionsEnabled, sessionId])

  // Skills can be installed outside this panel (MIRA Hub via the agent, the
  // settings modal, a copied folder), so re-read the list whenever it opens.
  useEffect(() => {
    if (skillPickerOpen) void useSkillPluginsStore.getState().refresh(GLOBAL_SKILLS_SESSION_ID)
  }, [skillPickerOpen])

  const fitTextarea = useCallback(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = `${manualHeight.current}px`
    if (textarea.value && textarea.scrollHeight > manualHeight.current) {
      textarea.style.height = `${Math.min(textarea.scrollHeight, 240)}px`
    }
  }, [])

  useLayoutEffect(fitTextarea, [input, selectedEffort, fitTextarea])
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea || typeof ResizeObserver === 'undefined') return
    let width = textarea.offsetWidth
    const observer = new ResizeObserver(() => {
      if (textarea.offsetWidth === width) return
      width = textarea.offsetWidth
      fitTextarea()
    })
    observer.observe(textarea)
    return () => observer.disconnect()
  }, [fitTextarea])

  const beginResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    const textarea = textareaRef.current
    if (!textarea) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    resizeDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: textarea.getBoundingClientRect().height || 88,
    }
  }

  const continueResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = resizeDragRef.current
    const textarea = textareaRef.current
    if (!drag || !textarea || drag.pointerId !== event.pointerId) return
    const nextHeight = Math.min(Math.max(drag.startHeight + drag.startY - event.clientY, 88), 240)
    manualHeight.current = nextHeight
    textarea.style.height = `${nextHeight}px`
  }

  const endResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (resizeDragRef.current?.pointerId !== event.pointerId) return
    resizeDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  useEffect(() => {
    if (!moreTools) return
    const pointer = (event: PointerEvent) => { if (!toolsRef.current?.contains(event.target as Node)) setMoreTools(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMoreTools(false) }
    document.addEventListener('pointerdown', pointer); document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', pointer); document.removeEventListener('keydown', escape) }
  }, [moreTools])

  const mentionedSkills = useMemo(() => {
    const available = new Set(availableSkills)
    return Array.from(input.matchAll(/(?:^|\s)\$([A-Za-z0-9][A-Za-z0-9._-]*)/g))
      .map((match) => match[1])
      .filter((name) => available.has(name))
  }, [availableSkills, input])

  const changeEffort = async (value: string) => {
    if (!engine || engine.signal.aborted || teamScope || !runtime) return
    const { apiUrl, signal } = engine
    setPendingEffort(signal)
    setEffortFailure(null)
    try {
      const result = await saveProvidersConfig({ runtime: { reasoning_effort: value || null } }, apiUrl, signal)
      const settings = useSettingsStore.getState()
      const current = settings.runtimeConfig
      if (!signal.aborted && current && current.runtime.provider === result.runtime.provider &&
          current.runtime.model === result.runtime.model && current.runtime.model === runtime.model &&
          current.runtime.provider === runtime.provider) {
        settings.setRuntimeConfig({ ...current, runtime: { ...current.runtime, reasoning_effort: result.runtime.reasoning_effort } })
      }
    } catch (error) {
      if (!signal.aborted) setEffortFailure({ signal, message: String(error) })
    } finally {
      setPendingEffort((pending) => pending === signal ? null : pending)
    }
  }

  useEffect(() => {
    if (quotedText && sessionId) {
      textareaRef.current?.focus()
    }
  }, [quotedText, sessionId])

  const draft = useMemo<ComposerMessage>(() => {
    const text = input.trim()
    return {
      content: text && quotedText ? formatQuotedPrompt(quotedText, text) : text,
      selected_skill_ids: Array.from(new Set([...selectedSkills, ...mentionedSkills])),
    }
  }, [input, quotedText, selectedSkills, mentionedSkills])
  const queueRequired = busyChat && requiresQueue(draft)
  const effectiveAction = queueRequired ? 'queue' : busyAction
  const sendState = useRef({ onSend, isStopping, savingEffort, sessionId })
  sendState.current = { onSend, isStopping, savingEffort, sessionId }
  const stopTask = () => { voiceControls.current?.interrupt(); onStop() }


  const sendCurrent = () => {
    if (voiceBusy || enqueuing) return
    if (!draft.content || !sessionId || isStopping || savingEffort) return
    const accepted = onSend(draft, effectiveAction, writerId)
    if (accepted === false) return
    if (accepted instanceof Promise) {
      // A new workflow must enqueue before dispatch. Keep the draft on
      // failure, and never clear edits made while waiting for the gateway.
      setEnqueuing(true)
      void accepted.then(sent => {
        setEnqueuing(false)
        if (sent && readDraft(draftKey) === input) setInput('')
      })
    } else {
      setInput('')
    }
    setBusyAction('steer')
    manualHeight.current = 88
    setSelectedSkills([])
    onClearQuote?.()
    setMentionState(null)
  }

  const mentionCandidates = useMemo(() => {
    if (!teamMentionsEnabled || !mentionState) return []
    const q = mentionState.query.trim().toLowerCase()
    return TEAM_ROLE_ORDER.map((role) => TEAM_ROLE_VISUALS[role]).filter((visual) => {
      if (!q) return true
      const label = t(visual.labelKey, lang).toLowerCase()
      return visual.role.includes(q) || visual.mention.toLowerCase().includes(q) || label.includes(q)
    })
  }, [teamMentionsEnabled, mentionState, lang])

  const applyMention = (mentionText: string) => {
    if (!mentionState) return
    const cursor = textareaRef.current?.selectionStart ?? input.length
    const before = input.slice(0, mentionState.start)
    const after = input.slice(cursor)
    const inserted = `${mentionText} `
    const next = `${before}${inserted}${after}`
    setInput(next)
    setMentionState(null)
    setMentionIndex(0)
    const nextCursor = before.length + inserted.length
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(nextCursor, nextCursor)
    })
  }

  const filteredSkills = availableSkills
    .filter((name) => !selectedSkills.includes(name))
    .filter((name) => name.toLowerCase().includes(skillQuery.trim().toLowerCase()))
    .slice(0, 12)

  return (
    <div className="shrink-0 border-t border-[var(--color-border)] p-3">
      {(taskActive || isStopping) && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-secondary)]">
        {isStopping || !isStreaming ? (
          <span role="status" className="mr-auto flex items-center gap-1.5">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--color-accent)]" />
            {isStopping ? t('stopping', lang) : zh ? '自动运行中' : 'Automatic run active'}
          </span>
        ) : activityLine}
        {busyChat && <div role="group" aria-label={t('busyAction', lang)} data-testid="busy-actions" className="flex flex-wrap gap-0.5 rounded-lg bg-[var(--color-bg-tertiary)] p-0.5">
          {(['steer', 'queue', 'interrupt'] as const).map(action => <button key={action} type="button" data-busy-action={action}
            aria-pressed={(voiceBusy && voiceMode === 'hold' ? busyAction : effectiveAction) === action}
            disabled={isStopping || voiceBusy || (queueRequired && action !== 'queue') || (action === 'interrupt' && !writerId)}
            title={t(queueRequired && action !== 'queue' ? 'busyQueueRequired' : BUSY_ACTIONS[action].hint, lang)}
            onClick={() => setBusyAction(action)}
            className={cn('rounded-md px-2 py-1 font-medium disabled:opacity-50',
              (voiceBusy && voiceMode === 'hold' ? busyAction : effectiveAction) === action
                ? 'bg-[var(--color-bg-primary)] text-[var(--color-accent)] shadow-sm'
                : 'text-[var(--color-text-secondary)] enabled:hover:bg-[var(--color-bg-hover)]')}>
            {t(BUSY_ACTIONS[action].label, lang)}
          </button>)}
        </div>}
        {taskActive && primary === 'send' && <button type="button" data-testid="agent-stop" onClick={stopTask} className="min-h-7 rounded px-1.5 hover:bg-red-500/10 hover:text-red-500">{t('stopCurrentTask', lang)}</button>}
      </div>}
      {busyChat && !!input.trim() && <p className="mb-2 text-[11px] text-[var(--color-text-muted)]">{t(queueRequired ? 'busyQueueRequired' : BUSY_ACTIONS[effectiveAction].hint, lang)}</p>}
      <div className="@container/composer relative rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] focus-within:border-[var(--color-accent)]">
        {(quotedText || selectedSkills.length > 0) && <div className="border-b border-[var(--color-border)] px-3 pt-2">
      {quotedText && onClearQuote && (
        <QuotedSelectionBar text={quotedText} lang={lang} onClear={voiceBusy ? () => {} : onClearQuote} />
      )}
      {selectedSkills.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {selectedSkills.map((skill) => (
            <button
              key={skill}
              type="button"
              disabled={voiceBusy || isStopping}
              onClick={() => setSelectedSkills((current) => current.filter((item) => item !== skill))}
              className="rounded-full border border-[var(--color-accent)]/30 bg-[var(--color-accent)]/10 px-2 py-0.5 text-[11px] text-[var(--color-accent)]"
              title={t('removeSkill', lang)}
            >
              ${skill} ×
            </button>
          ))}
        </div>
      )}
        </div>}
        <div ref={setVoiceStatusTarget} />
        <div className="relative">
          {mentionCandidates.length > 0 && (
            <div
              role="listbox"
              aria-label={t('teamGroupChat', lang)}
              className="absolute bottom-full left-0 mb-1.5 z-30 w-72 max-w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-1 shadow-xl"
            >
              {mentionCandidates.map((visual, idx) => {
                const roleModel = shortModelName(resolveRoleModelLabel(config, visual.role))
                return (
                  <button
                    key={visual.role}
                    type="button"
                    role="option"
                    aria-selected={idx === mentionIndex}
                    onMouseDown={(e) => {
                      e.preventDefault()
                      applyMention(visual.mention)
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                      idx === mentionIndex
                        ? 'bg-[var(--color-bg-hover)] text-[var(--color-text-primary)]'
                        : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]/70',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold', visual.avatarClass)}
                    >
                      {visual.monogram}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="font-medium text-[var(--color-text-primary)]">{visual.mention}</span>
                        <span className={cn('text-[10px]', visual.nameClass)}>{t(visual.labelKey, lang)}</span>
                      </span>
                      {roleModel && (
                        <span className="block truncate font-mono text-[10px] text-[var(--color-text-muted)]">
                          {roleModel}
                        </span>
                      )}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
          <textarea
            data-testid="agent-composer-input"
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              const val = e.target.value
              setInput(val)
              if (teamMentionsEnabled) {
                const range = activeMentionRange(val, e.target.selectionStart ?? val.length)
                setMentionState(range)
                setMentionIndex(0)
              } else {
                setMentionState(null)
              }
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (mentionCandidates.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setMentionIndex((idx) => (idx + 1) % mentionCandidates.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setMentionIndex((idx) => (idx - 1 + mentionCandidates.length) % mentionCandidates.length)
                  return
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault()
                  applyMention(mentionCandidates[Math.min(mentionIndex, mentionCandidates.length - 1)].mention)
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setMentionState(null)
                  return
                }
              }
              const shouldSend = sendShortcut === 'enter' ? !e.shiftKey : e.shiftKey
              if (e.key === 'Enter' && shouldSend) {
                e.preventDefault()
                sendCurrent()
              }
            }}
            placeholder={sessionId
              ? quotedText
                ? t('selectionQuotedPlaceholder', lang)
                : placeholder ?? t(sendShortcut === 'enter' ? 'typeMessage' : 'typeMessageShiftEnter', lang)
              : t('selectProjectFirst', lang)}
            disabled={!sessionId || isStopping}
            readOnly={voiceBusy}
            rows={3}
            className="block h-[88px] min-h-[88px] max-h-[240px] w-full min-w-0 resize-none overflow-y-auto rounded-lg bg-transparent py-3 pl-3 pr-7 text-sm leading-[22px] text-[var(--color-text-primary)] outline-none placeholder:truncate placeholder:text-[var(--color-text-muted)] disabled:opacity-50"
          />
          <button
            type="button"
            aria-label={t('resizeMessageInput', lang)}
            title={t('resizeMessageInput', lang)}
            disabled={!sessionId || isStopping || voiceBusy}
            onPointerDown={beginResize}
            onPointerMove={continueResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            className="absolute right-0 top-0 size-6 cursor-ns-resize touch-none select-none rounded text-[var(--color-text-muted)] hover:text-[var(--color-accent)] focus-visible:text-[var(--color-accent)] focus-visible:outline-[var(--color-accent)] active:text-[var(--color-accent)] disabled:pointer-events-none disabled:opacity-50"
          >
            <svg aria-hidden="true" viewBox="0 0 14 14" className="pointer-events-none absolute right-1 top-1 size-3.5 overflow-visible" fill="none">
              <path d="M1 0h5a8 8 0 0 1 8 8v3" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="flex min-h-[60px] items-center gap-2 px-2 pb-2 pt-1">
          <div ref={toolsRef} className="flex min-w-0 flex-1 items-center gap-0.5">
        <div className="relative self-end">
          <button
            type="button"
            disabled={!sessionId || isStopping || voiceBusy}
            onClick={() => setSkillPickerOpen((open) => !open)}
            aria-label={t('selectSkill', lang)}
            aria-expanded={skillPickerOpen}
            className="flex size-9 items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
            title={t('selectSkill', lang)}
          >
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M13 2 3 14h9l-1 8 10-12h-9z" />
            </svg>
          </button>
          {skillPickerOpen && (
            <div className="absolute bottom-12 left-0 z-30 w-64 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2 shadow-xl">
              <input
                autoFocus
                value={skillQuery}
                onChange={(event) => setSkillQuery(event.target.value)}
                placeholder={t('searchSkills', lang)}
                className="mb-2 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1.5 text-xs outline-none focus:border-[var(--color-accent)]"
              />
              <div className="max-h-48 overflow-y-auto">
                {filteredSkills.length === 0 ? (
                  <p className="px-2 py-2 text-xs text-[var(--color-text-muted)]">{t('noSkillsFound', lang)}</p>
                ) : filteredSkills.map((skill) => (
                  <button
                    key={skill}
                    type="button"
                    onClick={() => {
                      setSelectedSkills((current) => [...current, skill])
                      setSkillQuery('')
                      setSkillPickerOpen(false)
                    }}
                    className="block w-full truncate rounded px-2 py-1.5 text-left text-xs hover:bg-[var(--color-bg-hover)]"
                  >
                    ${skill}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
            <div className={cn('order-2 @min-[400px]/composer:contents', moreTools ? 'absolute bottom-16 left-2 z-40 flex items-center gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 shadow-xl' : 'hidden')}>
              <KnowledgePicker sessionId={sessionId} scope={knowledgeScope} lang={lang} disabled={isStopping || voiceBusy} compact />
          <div ref={effortWrapRef} className="relative order-4 shrink-0">
            <label
              title={effortTitle}
              className="relative inline-flex size-9 items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] focus-within:ring-1 focus-within:ring-[var(--color-accent)] has-[:disabled]:opacity-50"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className={cn('size-[18px] shrink-0', selectedEffort && 'text-[var(--color-accent)]')} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 17a9 9 0 1 1 18 0M12 14l4-5" />
                <circle cx="12" cy="15" r="1" />
              </svg>
              <select
                aria-label={t('runtimeReasoning', lang)}
                value={selectedEffort}
                disabled={effortDisabled || voiceBusy || isStopping}
                onChange={(event) => void changeEffort(event.target.value)}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:pointer-events-none disabled:cursor-default"
              >
                <option value="">{t('runtimeReasoningDefault', lang)}</option>
                {!effortOptions && preference && <option value={preference}>{preference}</option>}
                {effortOptions?.map((effort) => (
                  <option key={effort} value={effort}>{effort}</option>
                ))}
              </select>
            </label>
            {effortDisabled && !savingEffort && effortHint && (
              <button
                type="button"
                aria-label={effortTitle}
                title={effortTitle}
                aria-expanded={effortInfoOpen}
                onClick={() => setEffortInfoOpen((open) => !open)}
                className="absolute inset-0 h-full w-full cursor-pointer rounded-md bg-transparent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]"
              />
            )}
            {effortInfoOpen && effortHint && (
              <div
                role="status"
                aria-label={t('runtimeReasoning', lang)}
                className="absolute bottom-8 right-0 z-30 w-64 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2 text-xs leading-relaxed text-[var(--color-text-secondary)] shadow-xl"
              >
                <div className="font-medium text-[var(--color-text-primary)]">{t('runtimeReasoning', lang)}</div>
                <p className="mt-1">{effortHint}</p>
              </div>
            )}
          </div>
            </div>
            <div className="order-3"><PrivacyToggle sessionId={sessionId} scope={knowledgeScope} lang={lang} disabled={isStopping || voiceBusy} compact /></div>
            <button type="button" aria-label={zh ? '更多输入选项' : 'More input options'} title={zh ? '知识库与思考强度' : 'Knowledge and reasoning effort'} aria-expanded={moreTools}
              disabled={voiceBusy || isStopping} onClick={() => setMoreTools(v => !v)} className="order-4 h-9 w-8 shrink-0 rounded-md text-lg text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] @min-[400px]/composer:hidden">⋯</button>
          </div>
          <VoiceInput sessionId={sessionId} scope={knowledgeScope} disabled={isStopping || savingEffort}
            statusTarget={voiceStatusTarget} controlsRef={voiceControls} onBusy={setVoiceBusy}
            holdActionLabel={busyChat ? (zh ? { steer: '松开调整', queue: '松开排队', interrupt: '松开打断' } : { steer: 'Release to adjust', queue: 'Release to queue', interrupt: 'Release to interrupt' })[busyAction] : undefined}
            onStart={mode => {
              setSkillPickerOpen(false); setMoreTools(false); setMentionState(null)
              voiceDraft.current = { text: input, start: textareaRef.current?.selectionStart ?? input.length, end: textareaRef.current?.selectionEnd ?? input.length,
                mode, turn: targetTurn, streaming: isStreaming, action: busyAction }
            }}
            onPreview={text => {
              const original = voiceDraft.current
              setInput(original.text.slice(0, original.start) + text + original.text.slice(original.end))
            }}
            onCancel={() => setInput(voiceDraft.current.text)}
            onInsert={text => {
              const original = voiceDraft.current
              const value = original.mode === 'hold' ? original.text + (original.text ? '\n' : '') + text : original.text.slice(0, original.start) + text + original.text.slice(original.end)
              setInput(value)
              requestAnimationFrame(() => {
                if (!textareaRef.current?.isConnected) return
                textareaRef.current.focus()
                const cursor = original.mode === 'hold' ? value.length : original.start + text.length
                textareaRef.current.setSelectionRange(cursor, cursor)
              })
            }}
            onSend={text => {
              const state = sendState.current, original = voiceDraft.current
              const agent = useAgentStore.getState()
              if (!state.sessionId || !turnSessionId || state.isStopping || state.savingEffort ||
                agent.stoppingBySession[turnSessionId] || agent.stoppingBySession[state.sessionId] ||
                agent.activeTurnIdBySession[turnSessionId] !== original.turn || agent.isSessionStreaming(turnSessionId) !== original.streaming) return false
              return state.onSend({ content: text }, original.action, original.turn) !== false
            }} />
          <button type="button" data-testid={primary === 'stop' || primary === 'stopping' ? 'agent-stop' : 'agent-send'}
            aria-label={t(primary === 'send' ? 'send' : primary === 'stopping' ? 'stopping' : 'stop', lang)} aria-busy={isStopping}
            title={t(primary === 'send' ? sendShortcut === 'enter' ? 'enterToSend' : 'shiftEnterToSend' : 'stopCurrentTask', lang)}
            disabled={!sessionId || isStopping || (primary === 'send' && (savingEffort || voiceBusy || !draft.content))}
            onPointerDown={() => { primaryIntent.current = { action: primary, turn: targetTurn } }} onPointerCancel={() => { primaryIntent.current = null }}
            onClick={event => {
              if (event.detail > 1) return
              const intent = primaryIntent.current; primaryIntent.current = null
              if (event.detail && intent && (intent.action !== primary || intent.turn !== targetTurn)) return
              if (primary === 'stop') stopTask(); else if (primary === 'send') sendCurrent()
            }}
            className={cn('grid size-10 shrink-0 place-items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)] disabled:opacity-40',
              primary === 'send' ? 'bg-[var(--color-accent)] text-white enabled:hover:opacity-85' : 'bg-[var(--color-bg-tertiary)] text-[var(--color-text-primary)] enabled:hover:bg-red-500/10')}>
            {primary === 'send' ? <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-7 7 7-7 7 7" /></svg> : isStopping ?
              <span className="size-5 animate-spin rounded-full border-2 border-current border-r-transparent" /> : <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>}
          </button>
        </div>
      </div>
      <ComposerHints paused={voiceBusy || isStopping} />
      {effortError && <p role="alert" className="mt-1 text-xs text-red-400">{effortError}</p>}
    </div>
  )
}

/**
 * Run mode badge, promote-to-workflow menu and session id for the active
 * conversation. The workbench shows these in its tab strip; a standalone
 * AgentPanel shows them in its own header.
 */
export function AgentPanelActions() {
  const lang = useSettingsStore((s) => s.language)
  const appMode = useProjectStore((s) => s.appMode)
  const selectedTaskId = useProjectStore((s) => s.selectedTaskId)
  const selectedWorkflowRun = useWorkflowStore((s) => {
    const runId = selectedTaskId ? s.selectedRunByProject[selectedTaskId] : null
    return selectedTaskId && runId
      ? s.snapshots[selectedTaskId]?.runs.find((run) => run.run_id === runId)
      : undefined
  })
  const activeChatId = useChatStore((s) => s.activeChatId)
  const openPromotion = useUiStore((s) => s.openPromotion)
  const [promoteMenuOpen, setPromoteMenuOpen] = useState(false)
  const isChat = appMode === 'normal'
  const sessionId = isChat ? activeChatId : selectedTaskId
  const experimentMode = appMode === 'project' && selectedWorkflowRun?.module_type === 'experiment'
    ? (selectedWorkflowRun.module_data.experiment_execution_mode === 'manual' ? 'MANUAL' : 'AUTO')
    : null

  return (
    <>
      {experimentMode && (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-success)]/15 text-[var(--color-success)] font-medium">
          {experimentMode}
        </span>
      )}
      {sessionId && isChat && (
        <div
          className="relative ml-auto"
          onKeyDown={(event) => { if (event.key === 'Escape') setPromoteMenuOpen(false) }}
        >
          <button
            onClick={() => setPromoteMenuOpen((open) => !open)}
            title={t('promoteToProjectHint', lang)}
            aria-haspopup="menu"
            aria-expanded={promoteMenuOpen}
            className="flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium text-[var(--color-accent)] border border-[var(--color-accent)]/30 hover:bg-[var(--color-accent)]/10 transition-colors"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="19" x2="12" y2="5" />
              <polyline points="5 12 12 5 19 12" />
            </svg>
            {t('promoteToProject', lang)}
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
          {promoteMenuOpen && (
            <>
              <button
                type="button"
                aria-label={t('cancel', lang)}
                tabIndex={-1}
                className="fixed inset-0 z-10 cursor-default"
                onClick={() => setPromoteMenuOpen(false)}
              />
              <div
                role="menu"
                className="absolute right-0 top-full z-20 mt-1 min-w-[180px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] py-1 shadow-xl"
              >
                {PIPELINE_STAGES.map((stage) => (
                  <button
                    key={stage.moduleType}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPromoteMenuOpen(false)
                      openPromotion(sessionId, stage.moduleType)
                    }}
                    className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-[var(--color-bg-hover)]"
                  >
                    <span aria-hidden="true">{stage.icon}</span>
                    <span className="min-w-0">
                      <span className="block text-xs text-[var(--color-text-primary)]">{lang === 'zh' ? stage.zh : stage.en}</span>
                      <span className="block text-[10px] text-[var(--color-text-muted)]">{lang === 'zh' ? stage.zhHint : stage.enHint}</span>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {sessionId && appMode === 'project' && (
        <span className="ml-auto min-w-0 truncate text-[10px] font-mono text-[var(--color-text-muted)]">
          {sessionId}
        </span>
      )}
    </>
  )
}

const TURN_END_NOTICES: Partial<Record<TurnStopReason, I18nKey>> = {
  max_iterations: 'turnEndMaxIterations',
  max_tokens: 'turnEndMaxTokens',
  budget_exceeded: 'turnEndBudgetExceeded',
}
// Endings the user can resume by just asking Mira to carry on.
const CONTINUABLE: ReadonlySet<TurnStopReason> = new Set(['max_iterations', 'max_tokens'])
const EMPTY_LOGS: AgentLogEntry[] = []
const EMPTY_INTERACTIONS: UserInteractionRequest[] = []
// How close to the bottom (px) the user must be for auto-scroll to keep following.
const SCROLL_STICK_THRESHOLD_PX = 48

/** Explains a turn that ended before the task did; other endings speak for themselves. */
function TurnEndNotice({ reason, lang, onContinue }: {
  reason: TurnStopReason
  lang: Language
  onContinue?: () => void
}) {
  const message = TURN_END_NOTICES[reason]
  if (!message) return null
  return (
    <div className="mx-4 my-2 flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2" role="status">
      <p className="flex-1 text-xs text-[var(--color-text-primary)]">{t(message, lang)}</p>
      {onContinue && CONTINUABLE.has(reason) && (
        <button
          type="button"
          onClick={onContinue}
          className="shrink-0 rounded-md bg-[var(--color-accent)] px-3 py-1 text-xs text-white"
        >
          {t('turnContinue', lang)}
        </button>
      )}
    </div>
  )
}

export function AgentPanel({ showHeader = true }: { showHeader?: boolean }) {
  // Select narrowly: the agent store updates on every streamed token of every
  // session, and subscribing to the whole store re-rendered this panel for all
  // of them (including sessions not shown here).
  const connected = useAgentStore((s) => s.connected)
  const hydrateLogs = useAgentStore((s) => s.hydrateLogs)
  const historyEngine = useConnectedEngine()?.engine
  const showProgressMessages = useSettingsStore((s) => s.showProgressMessages)
  const showToolCallHistory = useSettingsStore((s) => s.showToolCallHistory ?? false)
  const lang = useSettingsStore((s) => s.language)
  const appMode = useProjectStore((s) => s.appMode)
  const selectedTaskId = useProjectStore((s) => s.selectedTaskId)
  const selectedWorkflowRunId = useWorkflowStore((s) => (
    appMode === 'project' && selectedTaskId ? s.selectedRunByProject[selectedTaskId] : null
  ))
  const selectedWorkflowRun = useWorkflowStore((s) => (
    selectedTaskId && selectedWorkflowRunId
      ? s.snapshots[selectedTaskId]?.runs.find((run) => run.run_id === selectedWorkflowRunId)
      : undefined
  ))
  const workflowSnapshot = useWorkflowStore((s) => (
    selectedTaskId ? s.snapshots[selectedTaskId] : undefined
  ))
  const workflowActivity = useWorkflowStore((s) => (
    selectedWorkflowRunId ? s.activityByRun[selectedWorkflowRunId] : undefined
  ))
  const activeStage = useProjectStore((s) => s.activeStage)
  const activeProjectProfile = useProjectStore((s) => s.agentProfile)
  const workspaceKey = useChatStore((s) => s.workspaceKey)
  const scope = useDraftScope()
  const apiUrl = useSettingsStore((s) => s.apiUrl)
  const activeChatId = useChatStore((s) => s.activeChatId)
  const activeChatProfile = useChatStore((s) => (
    s.activeChatId ? s.chats.find((c) => c.id === s.activeChatId)?.agentProfile : undefined
  ))
  const touchChat = useChatStore((s) => s.touchChat)
  const isChat = appMode === 'normal'
  // Historical role labels belong to individual entries, not to the next turn.
  // The active surface is either a research project or a Quick Chat thread.
  const sessionId = isChat ? activeChatId : selectedTaskId
  const { requestProfile: profile } = useSessionProfile(
    sessionId, isChat ? activeChatProfile : activeProjectProfile, !!selectedWorkflowRunId,
  )
  const isTeamProfile = profile === 'team'
  const conversationId = sessionId && !isChat && selectedWorkflowRunId
    ? `${sessionId}:run:${selectedWorkflowRunId}`
    : sessionId
  const viewKey = JSON.stringify([apiUrl, scope, appMode, sessionId, selectedWorkflowRunId])
  // The engine continues a paused/failed Run, answers a pending interaction and
  // reopens a completed Run for revision from a chat message; only a cancelled
  // Run (or none) has nothing to talk to.
  const moduleConversationBlocked = !isChat && activeStage === 'modules' && !!workflowSnapshot && (
    !selectedWorkflowRun || selectedWorkflowRun.status === 'cancelled'
  )
  const composerSessionId = moduleConversationBlocked ? null : sessionId
  const composerPlaceholder = isChat
    ? (isTeamProfile ? t('teamChatMentionHint', lang) : undefined)
    : selectedWorkflowRun?.status === 'completed' ? t('composerRevisePlaceholder', lang)
      : selectedWorkflowRun?.status === 'waiting_input' ? t('composerAnswerPlaceholder', lang)
        : (isTeamProfile ? t('teamChatMentionHint', lang) : undefined)

  const logs = useAgentStore((s) => (conversationId ? s.logsByProject[conversationId] : undefined)) ?? EMPTY_LOGS
  const activeSpeaker = useAgentStore((s) => (
    conversationId ? (s.activeSpeakerBySession[conversationId] ?? null) : null
  ))
  const userInteractions = useAgentStore((s) => (
    conversationId ? s.userInteractionsBySession[conversationId] : undefined
  )) ?? EMPTY_INTERACTIONS
  // Streaming is tracked per session so a different session's activity never
  // lights up this panel (e.g. a freshly created chat).
  const isStreaming = useAgentStore((s) => Boolean(conversationId && s.streamingBySession[conversationId]))
  const isStopping = useAgentStore((s) => Boolean(
    (conversationId && s.stoppingBySession[conversationId]) || (sessionId && s.stoppingBySession[sessionId]),
  ))
  const subagentWait = useAgentStore((s) => (conversationId ? s.subagentWaitBySession[conversationId] : undefined))
  const lastTurnEnd = useAgentStore((s) => (conversationId ? s.lastTurnEndBySession[conversationId] : undefined))
  const skillPlugins = useSkillPluginsStore((s) => s.plugins)
  const loadSkillPlugins = useSkillPluginsStore((s) => s.load)
  const availableSkills = useMemo(() => Array.from(new Set(
    skillPlugins.flatMap((plugin) => plugin.enabled.effective
      ? plugin.skills.filter((skill) => skill.enabled.effective).map((skill) => skill.name)
      : []),
  )).sort(), [skillPlugins])

  useEffect(() => {
    if (connected) void loadSkillPlugins(GLOBAL_SKILLS_SESSION_ID)
  }, [connected, loadSkillPlugins])

  const wasStreaming = useRef(false)
  const prevStreamTarget = useRef<string | null>(null)
  useEffect(() => {
    const targetKey = `${selectedTaskId ?? ''}:${selectedWorkflowRunId ?? ''}`
    if (prevStreamTarget.current !== targetKey) {
      prevStreamTarget.current = targetKey
      wasStreaming.current = isStreaming
      return
    }
    if (
      wasStreaming.current
      && !isStreaming
      && !isChat
      && selectedTaskId
      && selectedWorkflowRunId
    ) {
      void useWorkflowStore.getState().loadProject(selectedTaskId)
    }
    wasStreaming.current = isStreaming
  }, [isChat, isStreaming, selectedTaskId, selectedWorkflowRunId])
  const lastEntry = logs[writerTailIndex(logs)]
  const isStreamingEntryLive = lastEntry?.type === 'response' && lastEntry.metadata?._streaming === true
  const activity = useAgentStore(s => conversationId ? s.activityBySession[conversationId] : undefined)
  const turnStartedAt = useAgentStore(s => conversationId ? s.turnStartedAtBySession[conversationId] : undefined)
  const finishedJobs = useAgentStore(s => conversationId ? s.finishedJobsBySession[conversationId] : undefined)
  const writerId = useAgentStore(s => conversationId ? s.activeTurnIdBySession[conversationId] : undefined)
  // A background process can span multiple model calls to bg(wait).
  const [expandedOutput, setExpandedOutput] = useState<string>()
  useEffect(() => setExpandedOutput(undefined), [viewKey])
  const activityLabel = useMemo(() => {
    if (isTeamProfile && isTeamAgentRole(activeSpeaker)) {
      return t(activeSpeaker === 'student' ? 'teamStudentWorking'
        : activeSpeaker === 'critic' ? 'teamCriticReviewing' : 'teamSpeakerWorking',
      lang, { role: t(TEAM_ROLE_VISUALS[activeSpeaker].labelKey, lang) })
    }
    const current = deriveActivityLabel(logs, lang)
    if (current) return current
    const summary = !isChat ? deriveWorkflowActivityLabel(workflowActivity) : null
    return summary && !WAIT_TOOL.test(summary) ? summary : t('activityModel', lang)
  }, [activeSpeaker, isChat, isTeamProfile, lang, logs, workflowActivity])

  const [collapsedProgressGroups, setCollapsedProgressGroups] = useState<Record<string, boolean>>({})
  const [quotedSelection, setQuotedSelection] = useState<string | null>(null)
  const [quickExplainTarget, setQuickExplainTarget] = useState<SelectionPayload | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const interactionAnchorRef = useRef<HTMLDivElement>(null)
  const selectionActions = useChatSelectionActions(scrollRef, true)

  useEffect(() => {
    setQuotedSelection(null)
    setQuickExplainTarget(null)
    selectionActions.dismiss()
  }, [viewKey, selectionActions.dismiss])

  const handleQuickExplainSelection = useCallback((selection: SelectionPayload) => {
    setQuickExplainTarget(selection)
    selectionActions.clearSelection()
  }, [selectionActions.clearSelection])

  const handleAskSelection = useCallback((selectedText: string) => {
    setQuotedSelection(selectedText)
    selectionActions.clearSelection()
  }, [selectionActions.clearSelection])

  const handleCopySelection = useCallback(async (selectedText: string) => {
    await copyTextToClipboard(selectedText)
  }, [])

  const renderItems = useMemo<RenderItem[]>(() => {
    const items: RenderItem[] = []
    const seenDeliveries = new Set<string>()
    let activityBuffer: AgentLogEntry[] = []

    const flushActivity = () => {
      if (activityBuffer.length === 0) return
      const first = activityBuffer[0]
      items.push({
        kind: 'activity_group',
        id: `activity:${first.id}`,
        entries: activityBuffer,
      })
      activityBuffer = []
    }

    for (const entry of logs) {
      if (!showToolCallHistory && (entry.type === 'tool_call'
        || (entry.type === 'progress' && entry.metadata?._tool_hint && WAIT_TOOL.test(entry.content)))) {
        continue
      }
      if (entry.type === 'progress' || entry.type === 'tool_call') {
        if (activityBuffer.length && extractSpeaker(activityBuffer[0].metadata) !== extractSpeaker(entry.metadata)) {
          flushActivity()
        }
        activityBuffer.push(entry)
        continue
      }
      flushActivity()
      const deliveries = isChat && Array.isArray(entry.metadata?.attachments) && !entry.metadata?._skill_fallback_required
        ? readDeliveries(entry, seenDeliveries)
        : undefined
      items.push({ kind: 'entry', entry, deliveries })
    }
    flushActivity()
    return items
  }, [isChat, logs, showToolCallHistory])

  // Follow the conversation while it grows. Deltas extend the last entry
  // without changing `logs.length`, so key on the tail's content length too;
  // otherwise the reply streams in below the fold and looks stalled. Only
  // stick to the bottom when the user has not scrolled up to read.
  const tailLength = lastEntry?.content.length ?? 0
  // A Run waiting for the user shows its form at the end of the conversation.
  const pendingInteraction = !isChat && selectedWorkflowRun?.status === 'waiting_input'
    ? selectedWorkflowRun.module_data.interaction as { interaction_id?: string; response?: unknown } | undefined
    : undefined
  const pendingInteractionId = pendingInteraction && pendingInteraction.response == null
    ? pendingInteraction.interaction_id ?? null
    : null
  const stickToBottom = useRef(true)
  const commandCards = useRef<HTMLDivElement>(null)
  const showActivity = isStreaming && !isStopping && !subagentWait && !pendingInteractionId && !userInteractions.length
  const recovery = showActivity ? activity?.recovery : undefined
  const resumeModel = recovery && sessionId && writerId
    ? (model?: string) => wsClient.send({
      type: 'model_recovery', content: '', session_id: sessionId,
      turn_id: writerId, recovery_id: recovery.id, model,
    })
    : undefined
  const liveJob = showActivity ? activity?.job : undefined
  const liveId = liveJob && (liveJob.output?.id ?? writerId + ':' + liveJob.pid)
  const liveExpanded = !!liveId && expandedOutput === liveId
  const jobs = liveJob && liveExpanded
    ? [...(finishedJobs ?? []).filter(item => item.output?.id !== liveId), liveJob]
    : finishedJobs
  const showCommands = !pendingInteractionId && !!jobs?.length
  const scrollViewKey = useRef(viewKey)
  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < SCROLL_STICK_THRESHOLD_PX
  }
  useLayoutEffect(() => {
    // Only changing conversations resets the reader's position. Incoming logs,
    // history refreshes and questions must respect an explicit scroll upward.
    scrollViewKey.current = viewKey
    stickToBottom.current = true
  }, [viewKey])
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [
    logs.length,
    tailLength,
    showActivity,
    liveExpanded,
    activity?.job?.pid,
    activity?.job?.events.length,
    finishedJobs,
    subagentWait,
    viewKey,
    pendingInteractionId,
  ])

  // Keep details reachable when the composer leaves little room for the log.
  // The two pipes can grow after the progress event that triggered a read.
  useLayoutEffect(() => {
    const cards = commandCards.current
    const stream = scrollRef.current
    if (!expandedOutput || !showCommands || !cards || !stream || typeof ResizeObserver === 'undefined') return
    const fit = () => {
      cards.style.setProperty('--command-view-height', stream.clientHeight + 'px')
      if (stickToBottom.current) stream.scrollTop = stream.scrollHeight
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(cards)
    observer.observe(stream)
    return () => observer.disconnect()
  }, [expandedOutput, showCommands])
  const interactionKey = userInteractions.map((item) => item.interaction_id).join('|')
  const previousInteractionKey = useRef('')
  useEffect(() => {
    const isNewInteraction = Boolean(interactionKey) && interactionKey !== previousInteractionKey.current
    previousInteractionKey.current = interactionKey
    if (!isNewInteraction || !stickToBottom.current) return
    const frame = requestAnimationFrame(() => {
      // The user may have started reading history since this frame was queued.
      if (!stickToBottom.current) return
      const stream = scrollRef.current
      const anchor = interactionAnchorRef.current
      if (!stream || !anchor) return
      const streamRect = stream.getBoundingClientRect()
      const anchorRect = anchor.getBoundingClientRect()
      // Keep some of the preceding conversation visible above a tall card
      // instead of slamming the stream to the bottom and hiding the context.
      const contextMargin = Math.min(160, stream.clientHeight * 0.3)
      stream.scrollTop = Math.max(
        0,
        stream.scrollTop + anchorRect.top - streamRect.top - contextMargin,
      )
    })
    return () => cancelAnimationFrame(frame)
  }, [interactionKey, viewKey])

  useEffect(() => {
    setCollapsedProgressGroups({})
  }, [showProgressMessages, viewKey])

  useEffect(() => {
    if (!sessionId || !historyEngine) return

    let cancelled = false
    void (async () => {
      const history = await fetchSessionHistory(sessionId, selectedWorkflowRunId ?? undefined, (saved) => {
        // History describes the previous turn. Never undo an explicit selection,
        // including a switch made while this request was in flight.
        if (!isChat || cancelled || historyEngine.signal.aborted) return
        const state = useChatStore.getState()
        if (state.workspaceKey !== workspaceKey || state.activeChatId !== sessionId) return
        const chat = state.chats.find((item) => item.id === sessionId)
        if (chat && !chat.agentProfile) state.setChatProfile(sessionId, saved)
      }, (choice) => {
        if (cancelled || historyEngine.signal.aborted || useChatStore.getState().workspaceKey !== workspaceKey) return
        const agent = useAgentStore.getState()
        if (!agent.autoBySession[sessionId]) agent.rememberAuto(sessionId, choice)
      })
      if (cancelled || historyEngine.signal.aborted || useChatStore.getState().workspaceKey !== workspaceKey || history.length === 0) return
      hydrateLogs(conversationId ?? sessionId, history)
    })()

    return () => {
      cancelled = true
    }
  }, [conversationId, historyEngine, hydrateLogs, isChat, selectedWorkflowRunId, sessionId, workspaceKey])

  useEffect(() => {
    if (!connected || !sessionId) return
    // Re-bind current session after websocket reconnects so progress streaming resumes.
    wsClient.send({
      type: 'bind',
      include_privacy: true,
      content: '',
      session_id: sessionId,
      user_id: 'ui_user',
    })
  }, [connected, sessionId, workspaceKey])

  const handleSend = (message: ComposerMessage, action: BusyAction = 'steer', target?: string) => {
    if (!composerSessionId || !sessionId || !conversationId) return false
    const { content: text, selected_skill_ids: selectedSkills = [] } = message
    const agent = useAgentStore.getState()
    const turnId = createClientId('turn')
    const busyAction = isChat && agent.isSessionStreaming(sessionId)
      ? requiresQueue(message) ? 'queue' : action
      : undefined
    const writerId = agent.activeTurnIdBySession[conversationId]
    // Never retarget a destructive send to a successor that just took over.
    if (action === 'interrupt' && (!target || target !== writerId || busyAction !== 'interrupt')) return false
    const { mode: currentMode } = useProjectStore.getState()
    // Projects keep their knowledge bases server-side; a chat sends its own choice.
    const chatKbIds = isChat ? useKnowledgeStore.getState().chatBases[sessionId] : undefined
    const knowledge = chatKbIds?.length ? { selected_kb_ids: chatKbIds } : {}
    const privacy = privacyField(sessionId)
    const workflowState = useWorkflowStore.getState()
    const workflowRun = selectedWorkflowRun
    // "Polish this one" needs to know which deliverable is selected.
    const candidate = workflowRun && workflowState.snapshots[sessionId]
      ? resolveWorkflowCandidate(
          buildWorkflowCandidates(workflowState.snapshots[sessionId].runs, workflowRun.module_type),
          workflowState.selectedCandidateByProject[sessionId]?.[workflowRun.module_type],
          workflowRun.run_id,
        )
      : null
    const workflowSelection = candidate && candidate.runId === workflowRun?.run_id
      ? { workflow_selection: { run_id: candidate.runId, item_id: candidate.itemId, label: candidate.label, artifact_ids: candidate.artifactIds } }
      : {}
    const outgoing: WsMessage = {
      type: 'message',
      ...message,
      session_id: sessionId,
      user_id: 'ui_user',
      loop_mode: appMode,
      stream: useSettingsStore.getState().streamResponses,
      turn_id: turnId,
      ...(busyAction && { busy_action: busyAction }),
      ...(busyAction && busyAction !== 'queue' && writerId && { target_turn_id: writerId }),
      selected_skill_ids: selectedSkills,
      ...knowledge,
      ...privacy,
      ...(profile && { agent_profile: profile }),
      ...(!isChat && { mode: currentMode }),
      ...(selectedWorkflowRunId && { workflow_run_id: selectedWorkflowRunId }),
      ...(workflowRun && { workflow_module_type: workflowRun.module_type, ...workflowSelection }),
    }
    const dispatch = () => {
      if (draftScope() !== scope) return false
      try {
        if (wsClient.send(outgoing) === false) return false
      } catch {
        return false
      }
      // An explicit send reveals the user's message; an async enqueue for a
      // conversation they have since left must not change the active reader.
      if (scrollViewKey.current === viewKey) stickToBottom.current = true
      if (isChat) touchChat(sessionId, text)
      agent.addLog(conversationId, {
        id: `user-${turnId}`,
        timestamp: new Date().toISOString(),
        content: text,
        type: 'response',
        metadata: {
          _user: true,
          ...(isTeamProfile && { speaker: 'user' }),
          ...(selectedWorkflowRunId && { workflow_run_id: selectedWorkflowRunId }),
          ...(selectedWorkflowRun && { workflow_module_type: selectedWorkflowRun.module_type }),
          ...(busyAction && { busy_action: busyAction, turn_id: turnId }),
        },
      })
      return true
    }
    const enqueue = workflowRun?.status === 'created'
    if (!enqueue && !dispatch()) return false
    // Only writer sends start optimistic work. A queued send takes ownership
    // later, through turn_started (or /turns after reconnect).
    if (!busyAction) {
      agent.markSessionPending(conversationId, turnId)
    } else if (busyAction === 'interrupt') {
      agent.markSessionStopping(conversationId)
    }

    if (enqueue) {
      return workflowState.commandRun(sessionId, workflowRun.run_id, 'enqueue')
        .then(() => {
          const state = useAgentStore.getState()
          // A cancelled enqueue can finish after its replacement has started.
          if (state.activeTurnIdBySession[conversationId] === turnId && !state.stoppingBySession[conversationId]) {
            if (dispatch()) return true
            state.markSessionIdle(conversationId)
          }
          return false
        })
        .catch(() => {
          const state = useAgentStore.getState()
          if (state.activeTurnIdBySession[conversationId] === turnId) state.markSessionIdle(conversationId)
          return false
        })
    }
    return true
  }

  const handleResend = (content: string) => {
    handleSend({ content })
  }

  const handleStop = () => {
    if (!sessionId) return
    useAgentStore.getState().markSessionStopping(conversationId ?? sessionId)

    wsClient.send({
      type: 'stop',
      content: '',
      session_id: sessionId,
      user_id: 'ui_user',
      loop_mode: appMode,
      turn_id: useAgentStore.getState().activeTurnIdBySession[conversationId ?? sessionId],
      ...(selectedWorkflowRunId && { workflow_run_id: selectedWorkflowRunId }),
      request_id: createClientId('stop'),
    })
    if (!isChat && selectedWorkflowRunId) {
      const workflowState = useWorkflowStore.getState()
      const run = workflowState.snapshots[sessionId]?.runs.find((item) => item.run_id === selectedWorkflowRunId)
      if (run?.status === 'running') {
        // The run can finish (or the workspace close) before pause arrives.
        // Only the writer's stop acknowledgement or turn sync ends the wait.
        void workflowState.commandRun(sessionId, run.run_id, 'pause').catch(() => {})
      }
    }
  }

  const handleSkillFallback = (approved: boolean, skillIds: string[]) => {
    if (!sessionId) return
    const turnId = createClientId('turn')
    if (approved) useAgentStore.getState().markSessionPending(conversationId ?? sessionId, turnId)
    wsClient.send({
      type: 'skill_fallback_response',
      content: '',
      session_id: sessionId,
      user_id: 'ui_user',
      loop_mode: appMode,
      approved,
      ...(profile && { agent_profile: profile }),
      ...(selectedWorkflowRunId && { workflow_run_id: selectedWorkflowRunId }),
      ...(selectedWorkflowRun && { workflow_module_type: selectedWorkflowRun.module_type }),
      selected_skill_ids: skillIds,
      turn_id: turnId,
    })
  }

  return (
    <div className="flex flex-col h-full">
      {showHeader && (
        <div className="flex items-center gap-2 px-4 py-2 border-b border-[var(--color-border)] shrink-0">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--color-accent)]">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          <span className="text-xs font-semibold tracking-wide text-[var(--color-text-muted)] uppercase">
            {t('agentChat', lang)}
          </span>
          <span className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-[var(--color-success)]' : 'bg-[var(--color-text-muted)]'}`} />
          <span className="text-[10px] text-[var(--color-text-muted)]">
            {connected ? t('connected', lang) : t('disconnected', lang)}
          </span>
          <AgentPanelActions />
        </div>
      )}

      {isTeamProfile && <TeamMembersBar lang={lang} />}

      {/* Message stream */}
      <div
        ref={scrollRef}
        onScroll={() => {
          handleScroll()
          selectionActions.dismiss()
        }}
        onContextMenu={selectionActions.handleContextMenu}
        data-testid="agent-message-stream"
        className="flex-1 overflow-y-auto min-h-0"
      >
        {renderItems.map((item) => {
          if (item.kind === 'activity_group') {
            const live = isStreaming && item === renderItems.at(-1)
            const collapsed = collapsedProgressGroups[item.id] ?? (live || !showProgressMessages)
            const last = item.entries[item.entries.length - 1]
            const lastLine = last?.content.split('\n')[0] ?? t('progressUpdate', lang)
            const firstTs = item.entries[0]?.timestamp
            const lastTs = last?.timestamp
            const rawGroupSpeaker = extractSpeaker(last?.metadata ?? item.entries[0]?.metadata)
            const groupVisual = isTeamAgentRole(rawGroupSpeaker) ? TEAM_ROLE_VISUALS[rawGroupSpeaker] : null

            return (
              <div key={item.id} className={cn('px-4 py-1.5', groupVisual && 'pl-12')}>
                <button
                  onClick={() => {
                    setCollapsedProgressGroups((prev) => ({
                      ...prev,
                      [item.id]: !collapsed,
                    }))
                  }}
                  className="w-full text-left flex items-center gap-2 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] transition-colors"
                >
                  <span>{collapsed ? '▷' : '▽'}</span>
                  {groupVisual && (
                    <span className={cn('shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium', groupVisual.badgeClass)}>
                      {t(groupVisual.labelKey, lang)}
                    </span>
                  )}
                  <span className="uppercase tracking-wide">{t('progress', lang)}</span>
                  <span className="font-mono">{item.entries.length}</span>
                  {firstTs && (
                    <span className="font-mono">{formatTime(firstTs)}{lastTs && lastTs !== firstTs ? `-${formatTime(lastTs)}` : ''}</span>
                  )}
                  {collapsed && !live && (
                    <span className="truncate">- {last?.type === 'tool_call' ? `🔧 ${lastLine}` : lastLine}</span>
                  )}
                </button>
                {!collapsed && (
                  <div className="mt-1 ml-4 space-y-2">
                    {item.entries.map((entry) => (
                      <div key={entry.id}>
                        <div className="text-xs text-[var(--color-text-muted)] mb-1 font-mono">
                          {formatTime(entry.timestamp)}
                        </div>
                        {entry.type === 'tool_call' ? (
                          <div className="flex items-center gap-2 text-xs">
                            <span className="text-[var(--color-text-muted)]">🔧</span>
                            <span className="px-2 py-0.5 rounded bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)] font-mono">
                              {entry.content}
                            </span>
                          </div>
                        ) : (
                          <div className="text-sm leading-relaxed whitespace-pre-wrap text-[var(--color-text-secondary)]">
                            {entry.content}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          }

          const entry = item.entry
          const isUser = !!entry.metadata?._user || entry.metadata?.speaker === 'user'
          const autoNotice = isUser ? autoDecidedNotice(entry, lang) : null
          const isAutoMsg = !!entry.metadata?._auto || autoNotice !== null
          const requiresSkillFallback = entry.metadata?._skill_fallback_required === true
          if (isUser) {
            if (isTeamProfile || entry.metadata?.speaker === 'user') {
              return (
                <div key={entry.id} className="group/msg px-4 py-2" data-testid="team-bubble-user">
                  <div className="flex items-start justify-end gap-2.5">
                    <div className="min-w-0 max-w-[82%] flex flex-col items-end">
                      <div className="mb-1 flex items-center gap-1.5 text-[10px] text-[var(--color-text-muted)]">
                        <span className="font-mono">{formatTime(entry.timestamp)}</span>
                        <span className="font-semibold text-[var(--color-text-secondary)]">{t('teamChatYou', lang)}</span>
                      </div>
                      <div className={cn(
                        'text-sm rounded-2xl rounded-tr-sm px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap break-words',
                        isAutoMsg
                          ? 'bg-[var(--color-success)]/10 text-[var(--color-text-secondary)] italic'
                          : 'bg-[var(--color-accent)]/15 text-[var(--color-text-primary)]',
                      )}>
                        {isAutoMsg && (
                          <span className="text-[10px] font-semibold text-[var(--color-success)] uppercase mr-1.5 not-italic">AUTO</span>
                        )}
                        {autoNotice ?? entry.content}
                      </div>
                      {autoNotice === null && entry.metadata?._interaction_answer !== true && (
                        <div className="flex justify-end mt-1 mr-0.5 opacity-0 group-hover/msg:opacity-100 transition-opacity">
                          <button
                            onClick={() => handleResend(entry.content)}
                            title={t('resend', lang)}
                            className="p-1 rounded hover:bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors"
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="1 4 1 10 7 10" />
                              <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                            </svg>
                          </button>
                        </div>
                      )}
                    </div>
                    <div
                      aria-hidden="true"
                      className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--color-accent)]/35 bg-[var(--color-accent)]/15 text-[11px] font-semibold text-[var(--color-accent)] select-none"
                    >
                      {lang === 'zh' ? '我' : 'U'}
                    </div>
                  </div>
                </div>
              )
            }
            return (
              <div key={entry.id} className="group/msg px-4 py-2">
                <div className={`text-sm rounded-lg p-2.5 leading-relaxed whitespace-pre-wrap ml-8 ${
                  isAutoMsg
                    ? 'bg-[var(--color-success)]/10 text-[var(--color-text-secondary)] italic'
                    : 'bg-[var(--color-accent)]/15 text-[var(--color-text-primary)]'
                }`}>
                  {isAutoMsg && (
                    <span className="text-[10px] font-semibold text-[var(--color-success)] uppercase mr-1.5 not-italic">AUTO</span>
                  )}
                  {autoNotice ?? entry.content}
                </div>
                {autoNotice === null && entry.metadata?._interaction_answer !== true && <div className="flex justify-end mt-1 mr-0.5 opacity-0 group-hover/msg:opacity-100 transition-opacity">
                  <button
                    onClick={() => handleResend(entry.content)}
                    title={t('resend', lang)}
                    className="p-1 rounded hover:bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="1 4 1 10 7 10" />
                      <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                    </svg>
                  </button>
                </div>}
              </div>
            )
          }
          if (requiresSkillFallback) {
            const rawSkills = entry.metadata?.selected_skill_ids
            const skillIds = Array.isArray(rawSkills)
              ? rawSkills.filter((item): item is string => typeof item === 'string')
              : []
            return (
              <div key={entry.id} className="mx-4 my-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                <p className="whitespace-pre-wrap text-sm text-[var(--color-text-primary)]">{entry.content}</p>
                <p className="mt-2 text-xs text-[var(--color-text-muted)]">{t('skillFallbackPrompt', lang)}</p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleSkillFallback(true, skillIds)}
                    className="rounded-md bg-[var(--color-accent)] px-3 py-1.5 text-xs text-white"
                  >
                    {t('approveFallback', lang)}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSkillFallback(false, skillIds)}
                    className="rounded-md border border-[var(--color-border)] px-3 py-1.5 text-xs"
                  >
                    {t('rejectFallback', lang)}
                  </button>
                </div>
              </div>
            )
          }
          if (entry.metadata?._side_reply === true) {
            // A side answer/ack is not a turn by the Team supervisor.
            return (
              <div key={entry.id} data-side-reply={entry.metadata.busy_action}>
                <LogEntry entry={entry} sessionId={isChat ? activeChatId : null} deliveries={item.deliveries} />
              </div>
            )
          }
          return (
            <LogEntry
              key={entry.id} entry={entry} teamMode={isTeamProfile}
              sessionId={isChat ? activeChatId : null} deliveries={item.deliveries}
            />
          )
        })}

        {pendingInteractionId && selectedTaskId && selectedWorkflowRun && (
          <div className="mx-4 my-2">
            <WorkflowInteractionPanel projectId={selectedTaskId} run={selectedWorkflowRun} />
          </div>
        )}

        {sessionId && conversationId && userInteractions.length > 0 && (
          <div ref={interactionAnchorRef} data-testid="interaction-anchor">
            <UserInteractionPanel
              key={viewKey}
              sessionId={sessionId}
              conversationId={conversationId}
              interactions={userInteractions}
            />
          </div>
        )}


        {!isStreaming && lastTurnEnd && (
          <TurnEndNotice
            reason={lastTurnEnd.stopReason}
            lang={lang}
            onContinue={composerSessionId ? () => handleSend({ content: t('turnContinueMessage', lang) }) : undefined}
          />
        )}

        {subagentWait && <SubagentWaitProgress wait={subagentWait} lang={lang} />}

        {showCommands && <div ref={commandCards}>
          {jobs.map(job => {
            const id = job.output?.id ?? liveId
            return (
              <BackgroundActivity
                key={id}
                lang={lang}
                job={job}
                at={job === liveJob ? activity?.at : undefined}
                open={expandedOutput === id}
                onOpenChange={open => setExpandedOutput(prev => open ? id : prev === id ? undefined : prev)}
              />
            )
          })}
        </div>}

        {logs.length === 0 && !isStreaming && !subagentWait && !pendingInteractionId && !userInteractions.length && (
          <div className="flex flex-col items-center justify-center h-full text-[var(--color-text-muted)] gap-2">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="opacity-30">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            <span className="text-xs">
              {sessionId ? t(isChat ? 'sendNormalMessageToStart' : 'sendMessageToStart', lang) : t('selectProjectFirst', lang)}
            </span>
          </div>
        )}
      </div>

      {selectionActions.floating && !selectionActions.contextMenu && (
        <SelectionFloatingBar
          state={selectionActions.floating}
          canAsk={Boolean(composerSessionId)}
          lang={lang}
          onQuickExplain={handleQuickExplainSelection}
          onAsk={handleAskSelection}
          onCopy={handleCopySelection}
        />
      )}

      {selectionActions.contextMenu && (
        <SelectionContextMenu
          state={selectionActions.contextMenu}
          canAsk={Boolean(composerSessionId)}
          lang={lang}
          onQuickExplain={handleQuickExplainSelection}
          onAsk={handleAskSelection}
          onCopy={handleCopySelection}
          onClose={selectionActions.dismiss}
        />
      )}

      {quickExplainTarget && (
        <QuickExplainPopover
          selectedText={quickExplainTarget.text}
          contextExcerpt={quickExplainTarget.contextExcerpt}
          lang={lang}
          sensitive={Boolean(sessionId && isPrivateSession(sessionId))}
          canPromoteToMain={Boolean(composerSessionId)}
          onPromoteToMain={(text) => {
            setQuickExplainTarget(null)
            setQuotedSelection(text)
          }}
          onClose={() => setQuickExplainTarget(null)}
        />
      )}

      {recovery?.paused && resumeModel && (
        <PausedModelControls
          key={recovery.id}
          lang={lang}
          recovery={recovery}
          onResume={resumeModel}
          onStop={handleStop}
        />
      )}
      <ChatComposer
        key={composerSessionId ? viewKey : 'disabled'}
        draftKey={composerSessionId ? composerKey(scope, appMode, composerSessionId, selectedWorkflowRunId) : null}
        turnSessionId={conversationId}
        activityLine={(
          <TurnActivityLine
            key={writerId}
            lang={lang}
            startedAt={turnStartedAt}
            onRetryNow={resumeModel}
            activity={showActivity ? activity : undefined}
            label={subagentWait ? t('activityCollaborating', lang) : showActivity ? activityLabel : t('activityInput', lang)}
            streamingText={showActivity && isStreamingEntryLive}
            expanded={liveExpanded}
            onToggle={() => {
              if (!liveExpanded) stickToBottom.current = true
              setExpandedOutput(liveExpanded ? undefined : liveId)
            }}
          />
        )}
        autoRunning={selectedWorkflowRun?.status === 'running'}
        sessionId={composerSessionId}
        isStreaming={isStreaming}
        isStopping={isStopping}
        availableSkills={availableSkills}
        knowledgeScope={isChat ? 'chat' : 'project'}
        placeholder={composerPlaceholder}
        quotedText={quotedSelection}
        onClearQuote={() => setQuotedSelection(null)}
        teamMentionsEnabled={isTeamProfile}
        lang={lang}
        onSend={handleSend}
        onStop={handleStop}
      />
    </div>
  )
}
