import { deleteSessionDrafts, draftScope } from './composerDrafts'
import { profileForRequest } from '@/lib/profileChoice'
import { create } from 'zustand'
import { isValidAgentProfile, manualProfile, type ManualAgentProfile } from '@/types'
import type {
  ProjectTask, Experiment, ExperimentStatus, PipelineStage,
  NewProjectInput, Stats, TaskPlan, TaskPlanContract, ResearchData, ResultData, AppMode, AgentProfile, ContractVersion,
  PlanData, PlanPhase, PlanQuestion, PlanQuestionKind, PlanDraft, PlanDraftExperiment, PlanRevision,
} from '@/types'
import {
  createRemoteProject,
  deleteProject,
  fetchPlan,
  fetchPlanContract,
  fetchProjects,
  updateProjectDisplayName,
  updateProjectRuntimePreferences,
} from '@/services/api'
import { wsClient } from '@/services/websocket'
import { useWorkflowStore } from '@/stores/workflowStore'
import { newProjectSessionId } from '@/lib/sessions'

async function clearAgentLogs(projectId: string): Promise<void> {
  try {
    const { useAgentStore } = await import('@/stores/agentStore')
    useAgentStore.getState().clearLogs(projectId)
  } catch {
    // Ignore optional log cleanup failures.
  }
}

// Show the streaming/pending indicator for a session after a plan submission,
// so the UI reflects that the agent is working on the answer/decision.
async function markSessionPendingSafe(sessionId: string): Promise<void> {
  try {
    const { useAgentStore } = await import('@/stores/agentStore')
    const agent = useAgentStore.getState()
    if (agent.connected) {
      agent.markSessionPending(sessionId)
    }
  } catch {
    // Ignore optional pending-state failures.
  }
}

interface ProjectState {
  tasks: ProjectTask[]
  appMode: AppMode
  selectedTaskId: string | null
  selectedExpId: string | null
  activeStage: PipelineStage
  agentProfile: AgentProfile
  draftManualProfile?: ManualAgentProfile
  contractVersion: ContractVersion
  mode: 'manual' | 'auto'
  stats: Stats
  projectsLoaded: boolean
  contractsByTask: Record<string, TaskPlanContract>

  setAppMode: (mode: AppMode) => void
  selectTask: (id: string) => void
  selectExperiment: (id: string | null) => void
  setActiveStage: (stage: PipelineStage) => void
  setAgentProfile: (profile: AgentProfile) => void
  setMode: (mode: 'manual' | 'auto') => void
  setContractVersion: (version: ContractVersion) => void
  submitPlanAnswers: (answers: Record<string, string | string[]>) => void
  submitPlanDecision: (decision: 'approve' | 'revise', feedback?: string) => void
  refreshPlan: (projectId: string, options?: RefreshPlanOptions) => Promise<void>
  renameTask: (id: string, label: string) => void
  deleteTask: (id: string, deleteFiles?: boolean) => Promise<boolean>
  duplicateTask: (id: string) => void
  createProject: (input: NewProjectInput) => Promise<string>
  createProjectShell: (displayName: string, options?: Pick<NewProjectInput, 'projectId' | 'projectParentDir' | 'allowExistingDir' | 'vaultConsent' | 'agentProfile'>) => Promise<string>
  loadProjects: (options?: { replaceMissing?: boolean; refreshAll?: boolean }) => Promise<void>
  resetWorkspaceState: () => void
}

interface RefreshPlanOptions {
  enterPlan?: boolean
}

let dupCounter = 0
let workspaceRevision = 0
const pendingProfileWrites = new Map<string, symbol>()

const EXPERIMENT_STATUS_SET: ReadonlySet<ExperimentStatus> = new Set([
  'pending',
  'running',
  'completed',
  'failed',
  'skipped',
])
const MODE_SET = new Set(['manual', 'auto'] as const)
const CONTRACT_VERSION_SET = new Set([1, 2] as const)

function normalizeRunMode(value: unknown, fallback: 'manual' | 'auto' = 'auto'): 'manual' | 'auto' {
  return typeof value === 'string' && MODE_SET.has(value as 'manual' | 'auto')
    ? value as 'manual' | 'auto'
    : fallback
}

function normalizeAgentProfile(value: unknown, fallback: AgentProfile = 'auto'): AgentProfile {
  return isValidAgentProfile(value) ? value : fallback
}

function normalizeContractVersion(value: unknown, fallback: ContractVersion = 1): ContractVersion {
  return typeof value === 'number' && CONTRACT_VERSION_SET.has(value as ContractVersion)
    ? value as ContractVersion
    : fallback
}

function safeClone<T>(value: T): T {
  if (value == null) return value
  try {
    return structuredClone(value)
  } catch {
    return JSON.parse(JSON.stringify(value)) as T
  }
}

function normalizeExperimentStatus(value: unknown): ExperimentStatus {
  if (typeof value === 'string' && EXPERIMENT_STATUS_SET.has(value as ExperimentStatus)) {
    return value as ExperimentStatus
  }
  return 'pending'
}

function isProjectFolderId(id: string): boolean {
  return id.trim().length > 0
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function parseExperimentSnapshot(raw: any): Experiment['snapshot'] {
  if (!raw || typeof raw !== 'object') return undefined
  return {
    title: raw.title as string | undefined,
    question: raw.question as string | undefined,
    hypothesis: raw.hypothesis as string | undefined,
    prediction: raw.prediction as string | undefined,
    method: raw.method as string | undefined,
    results: raw.results ? safeClone(raw.results) : undefined,
    conclusion: raw.conclusion as string | undefined,
    next: raw.next as string | undefined,
    commit: raw.commit as string | undefined,
    theoretical_proof: raw.theoretical_proof as string | undefined,
    isolation_test: raw.isolation_test ? safeClone(raw.isolation_test) : undefined,
    post_mortem: raw.post_mortem ? safeClone(raw.post_mortem) : undefined,
    evidence_refs: Array.isArray(raw.evidence_refs) ? safeClone(raw.evidence_refs) : undefined,
    capturedAt: raw.captured_at as string | undefined,
    source: raw.source as string | undefined,
  }
}

function parseExperiment(raw: any, fallbackIdx: number): Experiment {
  return {
    id: (raw.id as string) ?? `Exp${String(fallbackIdx + 1).padStart(3, '0')}`,
    experiment_id: raw.experiment_id,
    workflow_run_id: raw.workflow_run_id,
    workflow_run_label: raw.workflow_run_label,
    title: (raw.title as string) ?? 'Untitled experiment',
    status: normalizeExperimentStatus(raw.status),
    question: raw.question as string | undefined,
    hypothesis: raw.hypothesis as string | undefined,
    prediction: raw.prediction as string | undefined,
    method: raw.method as string | undefined,
    results: raw.results ? safeClone(raw.results) : undefined,
    conclusion: raw.conclusion as string | undefined,
    next: raw.next as string | undefined,
    commit: raw.commit as string | undefined,
    theoretical_proof: raw.theoretical_proof as string | undefined,
    isolation_test: raw.isolation_test ? safeClone(raw.isolation_test) : undefined,
    post_mortem: raw.post_mortem ? safeClone(raw.post_mortem) : undefined,
    evidence_refs: Array.isArray(raw.evidence_refs) ? safeClone(raw.evidence_refs) : undefined,
    progress: raw.progress ? safeClone(raw.progress) : undefined,
    parent: raw.parent as string | undefined,
    snapshot: parseExperimentSnapshot(raw.snapshot),
    guard_warnings: Array.isArray(raw.guard_warnings)
      ? raw.guard_warnings.filter((w: unknown): w is string => typeof w === 'string')
      : undefined,
  }
}

function parseResearch(raw: any): ResearchData {
  if (!raw) return { references: [], notes: [] }
  const refs = Array.isArray(raw.references) ? raw.references.filter(Boolean).map((r: any) => ({
    id: r.id ?? '',
    title: typeof r === 'string' ? r : r.title ?? '',
    authors: r.authors,
    year: r.year,
    venue: r.venue,
    url: r.url,
    source: r.source,
    doi: r.doi,
    summary: r.summary,
    relevance: r.relevance,
  })) : []
  const notes = Array.isArray(raw.notes) ? raw.notes : []
  return { references: refs, notes, survey: raw.survey }
}

function parseRevisions(raw: any): PlanRevision[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const validActions = new Set<PlanRevision['action']>(['add', 'skip', 'remove', 'reprioritize'])
  const out: PlanRevision[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const action = item.action as PlanRevision['action']
    if (!validActions.has(action)) continue
    out.push({
      action,
      target: typeof item.target === 'string' ? item.target : undefined,
      rationale: typeof item.rationale === 'string' ? item.rationale : undefined,
      sourceExperiment: typeof item.source_experiment === 'string' ? item.source_experiment : undefined,
      at: typeof item.at === 'string' ? item.at : undefined,
    })
  }
  return out.length > 0 ? out : undefined
}

function parseResult(raw: any): ResultData {
  if (!raw) return {}
  const sections = Array.isArray(raw.sections) ? raw.sections.filter(Boolean).map((s: any) => ({
    title: s.title ?? '', content: s.content ?? '',
  })) : undefined
  return {
    summary: raw.summary,
    outputPath: raw.output_path,
    outputType: raw.output_type,
    sections,
  }
}

function parsePlan(raw: any): PlanData | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const phaseRaw = raw.phase
  const phase: PlanPhase =
    phaseRaw === 'draft' || phaseRaw === 'approved' || phaseRaw === 'questions'
      ? phaseRaw
      : 'questions'
  const questions: PlanQuestion[] = Array.isArray(raw.questions)
    ? raw.questions
        .map((q: any, i: number): PlanQuestion => {
          const kindRaw = q?.kind
          const kind: PlanQuestionKind =
            kindRaw === 'single' || kindRaw === 'multi' || kindRaw === 'text' ? kindRaw : 'text'
          return {
            id: typeof q?.id === 'string' && q.id.trim() ? q.id : `q${i + 1}`,
            prompt: typeof q?.prompt === 'string' ? q.prompt : '',
            kind,
            options: Array.isArray(q?.options) ? q.options.map((o: any) => String(o)) : undefined,
            rationale: typeof q?.rationale === 'string' ? q.rationale : undefined,
          }
        })
        .filter((q: PlanQuestion) => q.prompt.trim().length > 0)
    : []
  const rawAnswers: Record<string, unknown> =
    raw.answers && typeof raw.answers === 'object' ? raw.answers : {}
  const answers: Record<string, string | string[]> = {}
  for (const question of questions) {
    const value = rawAnswers[question.id]
    if (question.kind === 'multi') {
      const options = new Set(question.options ?? [])
      const selected = Array.isArray(value)
        ? value.map((item) => String(item)).filter((item) => options.has(item))
        : []
      if (selected.length > 0) answers[question.id] = selected
    } else if (typeof value === 'string' && value.trim().length > 0) {
      const trimmed = value.trim()
      if (question.kind !== 'single' || !question.options || question.options.includes(trimmed)) {
        answers[question.id] = trimmed
      }
    }
  }
  let draft: PlanDraft | undefined
  if (typeof raw.draft === 'string' && raw.draft.trim()) {
    draft = { summary: raw.draft, experiments: [] }
  } else if (raw.draft && typeof raw.draft === 'object') {
    const experiments: PlanDraftExperiment[] = Array.isArray(raw.draft.experiments)
      ? raw.draft.experiments
          .map((e: any): PlanDraftExperiment => ({
            title: typeof e?.title === 'string' ? e.title : '',
            hypothesis: typeof e?.hypothesis === 'string' ? e.hypothesis : undefined,
            method: typeof e?.method === 'string' ? e.method : undefined,
          }))
          .filter((e: PlanDraftExperiment) => e.title.trim().length > 0)
      : []
    draft = {
      summary: typeof raw.draft.summary === 'string' ? raw.draft.summary : undefined,
      experiments,
    }
  }
  const hasContent =
    Boolean(phaseRaw) || questions.length > 0 || Boolean(draft) || Object.keys(answers).length > 0
  if (!hasContent) return undefined
  return {
    phase,
    questions,
    answers,
    draft,
    feedback: typeof raw.feedback === 'string' ? raw.feedback : undefined,
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : undefined,
  }
}

function hasFinalResultOutput(result: ResultData): boolean {
  const hasOutputPath = typeof result.outputPath === 'string' && result.outputPath.trim().length > 0
  const hasOutputType = typeof result.outputType === 'string' && result.outputType.trim().length > 0
  const hasSummary = typeof result.summary === 'string' && result.summary.trim().length > 0
  const hasSections = Array.isArray(result.sections)
    && result.sections.some((section) => (
      (typeof section.title === 'string' && section.title.trim().length > 0)
      || (typeof section.content === 'string' && section.content.trim().length > 0)
    ))
  return hasOutputPath || hasOutputType || hasSummary || hasSections
}

function deriveTaskStatus(rawStatus: unknown, result: ResultData): ProjectTask['status'] {
  if (hasFinalResultOutput(result)) return 'completed'
  if (rawStatus === 'completed') return 'completed'
  return 'in_progress'
}

// Last plan+contract payload applied per project and the task object it
// produced (see refreshPlan). Skipping is only safe while that exact task
// object is still in the store.
const _lastApplied = new Map<string, { fingerprint: string; task: ProjectTask }>()

function applyPlanToTask(task: ProjectTask, raw: any): ProjectTask {
  const exps: any[] = Array.isArray(raw.experiments) ? raw.experiments : []
  const parsedExperiments = exps.map((e, i) => parseExperiment(e, i))
  const knowledge: string[] = Array.isArray(raw.knowledge) ? raw.knowledge : task.knowledge
  const parsedResult = parseResult(raw.result)

  return {
    ...task,
    status: deriveTaskStatus(raw.status, parsedResult),
    title: raw.title ?? task.title,
    coreQuestion: raw.core_question ?? task.coreQuestion,
    currentExperiment: raw.current_experiment ?? task.currentExperiment,
    startedAt: raw.started_at ?? task.startedAt,
    experiments: parsedExperiments,
    knowledge,
    research: parseResearch(raw.research),
    plan: parsePlan(raw.plan) ?? task.plan,
    revisions: parseRevisions(raw.revisions) ?? task.revisions,
    result: parsedResult,
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function computeStats(tasks: ProjectTask[]): Stats {
  let experiments = 0, completed = 0, failed = 0, running = 0
  for (const t of tasks) {
    for (const e of t.experiments) {
      experiments++
      if (e.status === 'completed') completed++
      else if (e.status === 'failed') failed++
      else if (e.status === 'running') running++
    }
  }
  return { experiments, completed, failed, running }
}

function pickActiveExperimentId(task: ProjectTask | undefined, fallbackId: string | null = null): string | null {
  if (!task) return null

  const running = task.experiments.find((e) => e.status === 'running')?.id
  if (running) return running

  const current = task.experiments.find((e) => e.id === task.currentExperiment)
  if (current && current.status !== 'completed' && current.status !== 'skipped') return current.id

  const pending = task.experiments.find((e) => e.status === 'pending')?.id
  if (pending) return pending

  const experimentIds = new Set(task.experiments.map((e) => e.id))
  if (fallbackId && experimentIds.has(fallbackId)) return fallbackId

  return task.experiments[0]?.id ?? null
}

function resolveSelectedExperimentId(task: ProjectTask | undefined, selectedExpId: string | null): string | null {
  if (!task) return null
  if (selectedExpId === '__knowledge__') return '__knowledge__'
  if (selectedExpId === '__revisions__') return '__revisions__'

  const experimentIds = new Set(task.experiments.map((e) => e.id))
  if (selectedExpId && experimentIds.has(selectedExpId)) return selectedExpId

  return pickActiveExperimentId(task)
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  tasks: [],
  appMode: 'project',
  selectedTaskId: null,
  selectedExpId: null,
  activeStage: 'modules',
  agentProfile: 'auto',
  contractVersion: 1,
  mode: 'auto',
  stats: { experiments: 0, completed: 0, failed: 0, running: 0 },
  projectsLoaded: false,
  contractsByTask: {},

  setAppMode: (appMode) => {
    if (appMode === 'normal') {
      set({
        appMode,
        selectedTaskId: null,
        selectedExpId: null,
        activeStage: 'modules',
      })
      return
    }
    set({ appMode })
  },

  selectTask: (id) => {
    const task = get().tasks.find((t) => t.id === id)
    const activeExp = pickActiveExperimentId(task)
    set({
      appMode: 'project',
      selectedTaskId: id,
      selectedExpId: activeExp,
      activeStage: 'modules',
      mode: normalizeRunMode(task?.runMode, get().mode),
      agentProfile: normalizeAgentProfile(task?.agentProfile),
      draftManualProfile: undefined,
      contractVersion: normalizeContractVersion(task?.contractVersion, get().contractVersion),
    })
  },

  selectExperiment: (id) => {
    const projectId = get().selectedTaskId
    const experiment = get().tasks.find((task) => task.id === projectId)?.experiments.find((item) => item.id === id)
    if (projectId && experiment?.workflow_run_id) {
      if (experiment.experiment_id && experiment.experiment_id !== 'run-summary') {
        useWorkflowStore.getState().selectCandidate(projectId, 'experiment', {
          runId: experiment.workflow_run_id, itemId: experiment.experiment_id,
        })
      } else {
        useWorkflowStore.getState().selectRun(projectId, experiment.workflow_run_id)
      }
    }
    set({ selectedExpId: id, activeStage: 'experiment' })
  },
  setActiveStage: (stage) => set({ activeStage: stage }),
  setAgentProfile: (agentProfile) => {
    const selectedId = get().selectedTaskId
    const previous = get().agentProfile
    const previousTask = get().tasks.find((task) => task.id === selectedId)
    const manualAgentProfile = agentProfile === 'auto'
      ? manualProfile(previous) ?? previousTask?.manualAgentProfile ?? get().draftManualProfile
      : undefined
    if (!selectedId) {
      set({ agentProfile, draftManualProfile: manualAgentProfile })
      return
    }
    set((state) => ({
      agentProfile,
      tasks: state.tasks.map((task) => (
        task.id === selectedId ? { ...task, agentProfile, manualAgentProfile } : task
      )),
    }))
    const write = Symbol()
    pendingProfileWrites.set(selectedId, write)
    void updateProjectRuntimePreferences(selectedId, { agentProfile }).catch(() => {
      if (pendingProfileWrites.get(selectedId) !== write) return
      set((state) => ({
        agentProfile: state.agentProfile === agentProfile && state.selectedTaskId === selectedId
          ? previous
          : state.agentProfile,
        tasks: state.tasks.map((task) => (
          task.id === selectedId && task.agentProfile === agentProfile
            ? { ...task, agentProfile: previousTask?.agentProfile, manualAgentProfile: previousTask?.manualAgentProfile }
            : task
        )),
      }))
    }).finally(() => {
      if (pendingProfileWrites.get(selectedId) === write) pendingProfileWrites.delete(selectedId)
    })
  },
  setMode: (mode) => {
    const selectedId = get().selectedTaskId
    const previous = get().mode
    const prevTaskMode = selectedId
      ? get().tasks.find((task) => task.id === selectedId)?.runMode
      : undefined
    set((state) => ({
      mode,
      tasks: selectedId
        ? state.tasks.map((task) => (
            task.id === selectedId ? { ...task, runMode: mode } : task
          ))
        : state.tasks,
    }))
    if (!selectedId) return
    void updateProjectRuntimePreferences(selectedId, { runMode: mode }).catch(() => {
      set((state) => ({
        mode: state.mode === mode && state.selectedTaskId === selectedId ? previous : state.mode,
        tasks: state.tasks.map((task) => (
          task.id === selectedId && task.runMode === mode
            ? { ...task, runMode: prevTaskMode }
            : task
        )),
      }))
    })
  },
  setContractVersion: (contractVersion) => {
    const selectedId = get().selectedTaskId
    const previous = get().contractVersion
    const prevTaskVersion = selectedId
      ? get().tasks.find((task) => task.id === selectedId)?.contractVersion
      : undefined
    set((state) => ({
      contractVersion,
      tasks: selectedId
        ? state.tasks.map((task) => (
            task.id === selectedId ? { ...task, contractVersion } : task
          ))
        : state.tasks,
    }))
    if (!selectedId) return
    void updateProjectRuntimePreferences(selectedId, { contractVersion }).catch(() => {
      set((state) => ({
        contractVersion: state.contractVersion === contractVersion && state.selectedTaskId === selectedId
          ? previous
          : state.contractVersion,
        tasks: state.tasks.map((task) => (
          task.id === selectedId && task.contractVersion === contractVersion
            ? { ...task, contractVersion: prevTaskVersion }
            : task
        )),
      }))
    })
  },

  renameTask: (id, label) => {
    const nextLabel = label.trim()
    if (!nextLabel) return
    const previousLabel = get().tasks.find((task) => task.id === id)?.label ?? id

    set((state) => ({
      tasks: state.tasks.map((t) => (t.id === id ? { ...t, label: nextLabel } : t)),
    }))

    void updateProjectDisplayName(id, nextLabel)
      .then((savedLabel) => {
        set((state) => ({
          tasks: state.tasks.map((task) => (
            task.id === id ? { ...task, label: savedLabel } : task
          )),
        }))
      })
      .catch(() => {
        set((state) => ({
          tasks: state.tasks.map((task) => (
            task.id === id ? { ...task, label: previousLabel } : task
          )),
        }))
      })
  },

  deleteTask: async (id, deleteFiles = false) => {
    const scope = draftScope()
    await deleteProject(id, { deleteFiles })
    deleteSessionDrafts(scope, 'project', id)
    await clearAgentLogs(id)
    _lastApplied.delete(id)
    useWorkflowStore.getState().removeProject(id)
    const { tasks, selectedTaskId } = get()
    const filtered = tasks.filter((t) => t.id !== id)
    const nextSelectedTaskId = selectedTaskId === id ? (filtered[0]?.id ?? null) : selectedTaskId
    const nextSelectedTask = filtered.find((t) => t.id === nextSelectedTaskId)
    set({
      tasks: filtered,
      appMode: nextSelectedTaskId ? 'project' : get().appMode,
      stats: computeStats(filtered),
      selectedTaskId: nextSelectedTaskId,
      selectedExpId: selectedTaskId === id ? null : get().selectedExpId,
      contractsByTask: Object.fromEntries(
        Object.entries(get().contractsByTask).filter(([taskId]) => taskId !== id),
      ),
      mode: normalizeRunMode(nextSelectedTask?.runMode, get().mode),
      agentProfile: normalizeAgentProfile(nextSelectedTask?.agentProfile),
      contractVersion: normalizeContractVersion(nextSelectedTask?.contractVersion, get().contractVersion),
    })
    return true
  },

  duplicateTask: (id) => {
    const { tasks } = get()
    const source = tasks.find((t) => t.id === id)
    if (!source) return
    void get().createProjectShell(`${source.label} (copy)`, {
      agentProfile: normalizeAgentProfile(source.agentProfile),
    }).catch(() => {
      // Errors are surfaced through createProjectShell / UI notifications; never create phantom client-only tasks.
    })
  },

  resetWorkspaceState: () => {
    workspaceRevision++
    pendingProfileWrites.clear()
    _lastApplied.clear()
    useWorkflowStore.getState().clear()
    set({
      tasks: [],
      agentProfile: 'auto',
      draftManualProfile: undefined,
      selectedTaskId: null,
      selectedExpId: null,
      activeStage: 'modules',
      stats: { experiments: 0, completed: 0, failed: 0, running: 0 },
      projectsLoaded: false,
      contractsByTask: {},
    })
  },

  createProject: async (input) => {
    const current = get()
    const mode = normalizeRunMode(current.mode, 'auto')
    const draft = current.appMode === 'project' && !current.selectedTaskId ? current.agentProfile : 'auto'
    const agentProfile = profileForRequest(normalizeAgentProfile(input.agentProfile ?? draft))
    const contractVersion = normalizeContractVersion(
      input.contractVersion ?? current.contractVersion,
      current.contractVersion,
    )
    const remote = await createRemoteProject({
      projectId: input.projectId,
      displayName: input.displayName ?? input.title,
      projectParentDir: input.projectParentDir,
      projectDir: input.projectDir,
      allowExistingDir: input.allowExistingDir,
      vaultConsent: input.vaultConsent,
      runMode: mode,
      agentProfile,
      contractVersion,
      automationPolicy: input.automationPolicy,
    })
    const id = remote.id
    if (!id) {
      throw new Error('Project creation response did not include an id')
    }
    const label = (remote.display_name && remote.display_name.trim())
      || input.displayName
      || input.title
      || id
    const task: ProjectTask = {
      id,
      label,
      projectDir: remote.project_dir,
      status: 'in_progress',
      title: input.description.slice(0, 120),
      coreQuestion: input.description,
      runMode: mode,
      agentProfile,
      contractVersion,
      experiments: [],
      knowledge: [],
      research: { references: [], notes: [] },
      result: {},
      startedAt: new Date().toISOString(),
    }
    await clearAgentLogs(id)
    set((state) => ({
      tasks: [task, ...state.tasks.filter((existing) => existing.id !== id)],
      appMode: 'project',
      selectedTaskId: id,
      selectedExpId: null,
      activeStage: 'modules',
      mode,
      agentProfile,
      contractVersion,
    }))
    return id
  },

  createProjectShell: async (displayName, options) => get().createProject({
    projectId: options?.projectId ?? newProjectSessionId(),
    projectParentDir: options?.projectParentDir,
    allowExistingDir: options?.allowExistingDir,
    vaultConsent: options?.vaultConsent,
    agentProfile: options?.agentProfile,
    displayName,
    description: '',
  }),

  loadProjects: async (options) => {
    const revision = workspaceRevision
    // A reconnect can read old metadata while the user is switching profiles.
    const stableProfiles = new Map(get().tasks
      .filter((task) => !pendingProfileWrites.has(task.id))
      .map((task) => [task.id, task.agentProfile]))
    const remotes = await fetchProjects()
    if (!remotes || revision !== workspaceRevision) return

    const { appMode, tasks, selectedTaskId } = get()
    const remoteProjectIds = new Set(
      remotes
        .filter((remote) => isProjectFolderId(remote.id))
        .map((remote) => remote.id),
    )
    const keptTasks = tasks.filter((task) => (
      isProjectFolderId(task.id) && (!options?.replaceMissing || remoteProjectIds.has(task.id))
    ))
    const removedTaskIds = options?.replaceMissing
      ? tasks
          .filter((task) => isProjectFolderId(task.id) && !remoteProjectIds.has(task.id))
          .map((task) => task.id)
      : []
    const existingIds = new Set(keptTasks.map((t) => t.id))
    const newTasks: ProjectTask[] = []

    for (const r of remotes) {
      if (!isProjectFolderId(r.id)) continue
      if (existingIds.has(r.id)) continue
      newTasks.push({
        id: r.id,
        label: (r.display_name && r.display_name.trim()) || r.id,
        projectDir: r.project_dir,
        status: r.status === 'completed' ? 'completed' : 'in_progress',
        title: r.title || r.id,
        coreQuestion: r.core_question,
        runMode: normalizeRunMode(r.run_mode, 'auto'),
        agentProfile: normalizeAgentProfile(r.agent_profile),
        manualAgentProfile: manualProfile(r.manual_agent_profile),
        contractVersion: normalizeContractVersion(r.contract_version, 1),
        experiments: [],
        knowledge: [],
        research: { references: [], notes: [] },
        result: {},
        startedAt: r.started_at || new Date().toISOString(),
      })
    }

    const refreshedTasks = keptTasks.map((task) => {
      const remote = remotes.find((item) => item.id === task.id)
      if (!remote) return task
      const displayName = (remote.display_name && remote.display_name.trim()) || task.id
      const status: ProjectTask['status'] = remote.status === 'completed' ? 'completed' : 'in_progress'
      const runMode = normalizeRunMode(remote.run_mode, task.runMode ?? 'auto')
      const profileChanged = !stableProfiles.has(task.id) || stableProfiles.get(task.id) !== task.agentProfile
        || pendingProfileWrites.has(task.id)
      const agentProfile = normalizeAgentProfile(profileChanged ? task.agentProfile : remote.agent_profile ?? task.agentProfile)
      const manualAgentProfile = profileChanged
        ? task.manualAgentProfile : manualProfile(remote.manual_agent_profile)
      const contractVersion = normalizeContractVersion(remote.contract_version, task.contractVersion ?? 1)
      const title = remote.title || task.title
      const coreQuestion = remote.core_question ?? task.coreQuestion
      const startedAt = remote.started_at || task.startedAt
      const projectDir = remote.project_dir ?? task.projectDir
      if (
        task.label === displayName
        && task.status === status
        && task.title === title
        && task.coreQuestion === coreQuestion
        && task.startedAt === startedAt
        && task.projectDir === projectDir
        && task.runMode === runMode
        && task.agentProfile === agentProfile
        && task.manualAgentProfile === manualAgentProfile
        && task.contractVersion === contractVersion
      ) {
        return task
      }
      return {
        ...task,
        label: displayName,
        projectDir,
        status,
        title,
        coreQuestion,
        startedAt,
        runMode,
        agentProfile,
        manualAgentProfile,
        contractVersion,
      }
    })

    const merged = newTasks.length > 0 ? [...refreshedTasks, ...newTasks] : refreshedTasks
    const mergedTaskIds = new Set(merged.map((task) => task.id))
    const nextContractsByTask = Object.fromEntries(
      Object.entries(get().contractsByTask).filter(([taskId]) => mergedTaskIds.has(taskId)),
    )
    const hasSelected = selectedTaskId ? merged.some((task) => task.id === selectedTaskId) : false
    const nextSelectedTaskId = appMode === 'normal'
      ? null
      : hasSelected ? selectedTaskId : (merged[0]?.id ?? null)
    const selectedTask = merged.find((task) => task.id === nextSelectedTaskId) ?? null
    set({
      tasks: merged,
      contractsByTask: nextContractsByTask,
      stats: computeStats(merged),
      projectsLoaded: true,
      appMode,
      selectedTaskId: nextSelectedTaskId,
      selectedExpId: hasSelected ? get().selectedExpId : null,
      mode: normalizeRunMode(selectedTask?.runMode, get().mode),
      agentProfile: selectedTask ? normalizeAgentProfile(selectedTask.agentProfile) : get().agentProfile,
      contractVersion: normalizeContractVersion(selectedTask?.contractVersion, get().contractVersion),
    })

    const tasksToRefresh = options?.refreshAll ? merged : newTasks
    const concurrency = 4
    let cursor = 0
    await Promise.all(
      Array.from({ length: Math.min(concurrency, tasksToRefresh.length) }, async () => {
        while (cursor < tasksToRefresh.length) {
          const task = tasksToRefresh[cursor]
          cursor += 1
          await get().refreshPlan(task.id)
        }
      }),
    )
    await Promise.all(removedTaskIds.map(async (projectId) => {
      _lastApplied.delete(projectId)
      await clearAgentLogs(projectId)
    }))
  },

  submitPlanAnswers: (answers) => {
    const { selectedTaskId, mode, agentProfile } = get()
    if (!selectedTaskId) return
    wsClient.send({
      type: 'plan_answer',
      content: '',
      session_id: selectedTaskId,
      user_id: 'ui_user',
      loop_mode: 'project',
      mode,
      agent_profile: profileForRequest(agentProfile, 'research'),
      answers,
    })
    void markSessionPendingSafe(selectedTaskId)
  },

  submitPlanDecision: (decision, feedback) => {
    const { selectedTaskId, mode, agentProfile } = get()
    if (!selectedTaskId) return
    wsClient.send({
      type: 'plan_decision',
      content: '',
      session_id: selectedTaskId,
      user_id: 'ui_user',
      loop_mode: 'project',
      mode,
      agent_profile: profileForRequest(agentProfile, 'research'),
      decision,
      feedback,
    })
    void markSessionPendingSafe(selectedTaskId)
  },

  refreshPlan: async (projectId: string, options?: RefreshPlanOptions) => {
    const [plan, contract] = await Promise.all([
      fetchPlan(projectId) as Promise<TaskPlan | null>,
      fetchPlanContract(projectId),
    ])
    if (!plan && !contract) return
    // Plans are polled every few seconds while a project runs. When the server
    // payload is byte-identical to the last one applied, skip the store write:
    // otherwise every poll replaces `tasks`/`stats` and re-renders every
    // subscriber for nothing. An explicit enterPlan request still goes through.
    const fingerprint = JSON.stringify([plan, contract])
    const previous = _lastApplied.get(projectId)
    const currentTask = get().tasks.find((t) => t.id === projectId)
    if (
      !options?.enterPlan
      && previous
      && previous.fingerprint === fingerprint
      && currentTask !== undefined
      && currentTask === previous.task
    ) {
      return
    }

    const { tasks, selectedTaskId, contractsByTask } = get()
    const idx = tasks.findIndex((t) => t.id === projectId)
    const nextContracts = contract ? { ...contractsByTask, [projectId]: contract } : contractsByTask
    if (!plan) {
      if (contract) {
        set({ contractsByTask: nextContracts })
      }
      return
    }
    if (idx < 0) {
      if (contract) {
        set({ contractsByTask: nextContracts })
      }
      return
    }

    const updated = [...tasks]
    updated[idx] = applyPlanToTask(tasks[idx], plan)
    _lastApplied.set(projectId, { fingerprint, task: updated[idx] })

    const isSelected = selectedTaskId === projectId
    const applied = updated[idx]
    // Background refreshes preserve the user's current stage. Explicit plan
    // events from the websocket can force-entry so `/plan` immediately reveals
    // the interactive questions/draft even if the user was viewing an experiment.
    const planPhase = applied.plan?.phase
    const currentStage = get().activeStage
    const shouldEnterPlan =
      isSelected &&
      (planPhase === 'questions' || planPhase === 'draft') &&
      (options?.enterPlan === true || currentStage === 'research' || currentStage === 'plan')
    set({
      tasks: updated,
      stats: computeStats(updated),
      contractsByTask: nextContracts,
      ...(isSelected && {
        selectedExpId: resolveSelectedExperimentId(applied, get().selectedExpId),
      }),
      ...(shouldEnterPlan && { activeStage: 'plan' as PipelineStage }),
    })
  },
}))
