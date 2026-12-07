/* ── Pipeline stages ───────────────────────────── */

export type PipelineStage = 'modules' | 'research' | 'plan' | 'experiment' | 'result'
export type AppMode = 'normal' | 'project'
export type AgentProfile = 'engineer' | 'research' | 'team'
export type ContractVersion = 1 | 2

/* ── Experiment status ──────────────────────────── */

export type ExperimentStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

/* ── Experiment result ─────────────────────────── */

export interface ExperimentResult {
  metrics?: Record<string, unknown>
  findings?: string
  artifacts?: string[]
}

/* ── Training / execution progress ─────────────── */

export interface ExperimentProgress {
  epoch?: number
  total_epochs?: number
  current_metric?: string
  current_value?: number | string
}

export interface ExperimentIsolationTest {
  control?: string
  treatment?: string
  isolated_variable?: string
  result?: string
}

export interface ExperimentPostMortem {
  residual_analysis?: string
  implementation_fidelity?: string
  five_whys?: string[]
}

export interface ExperimentEvidenceRef {
  ref_id?: string
  relevance?: string
  metric_key?: string
  artifact?: string
  [key: string]: unknown
}

export interface ExperimentSnapshot {
  title?: string
  question?: string
  hypothesis?: string
  prediction?: string
  method?: string
  results?: ExperimentResult
  conclusion?: string
  next?: string
  commit?: string
  theoretical_proof?: string
  isolation_test?: ExperimentIsolationTest
  post_mortem?: ExperimentPostMortem
  evidence_refs?: Array<ExperimentEvidenceRef | string>
  capturedAt?: string
  source?: string
}

/* ── Single experiment ─────────────────────────── */

export interface Experiment {
  id: string
  /** Stable UI id is namespaced; these retain the Run-local identity. */
  experiment_id?: string
  workflow_run_id?: string
  workflow_run_label?: string
  title: string
  status: ExperimentStatus
  question?: string
  hypothesis?: string
  prediction?: string
  method?: string
  results?: ExperimentResult
  conclusion?: string
  next?: string
  commit?: string
  theoretical_proof?: string
  isolation_test?: ExperimentIsolationTest
  post_mortem?: ExperimentPostMortem
  evidence_refs?: Array<ExperimentEvidenceRef | string>
  progress?: ExperimentProgress
  parent?: string
  snapshot?: ExperimentSnapshot
  /** Non-blocking guardrail warnings surfaced as a marker after the title. */
  guard_warnings?: string[]
}

/* ── Research data (literature & references) ───── */

export interface Reference {
  id: string
  title: string
  authors?: string
  year?: string
  source?: string
  venue?: string
  url?: string
  doi?: string
  summary?: string
  relevance?: string
}

export interface ResearchData {
  references: Reference[]
  notes: string[]
  survey?: string
}

/* ── Interactive plan mode ─────────────────────── */

export type PlanPhase = 'questions' | 'draft' | 'approved'
export type PlanQuestionKind = 'single' | 'multi' | 'text'

export interface PlanQuestion {
  id: string
  prompt: string
  kind: PlanQuestionKind
  options?: string[]
  rationale?: string
}

export interface PlanDraftExperiment {
  title: string
  hypothesis?: string
  method?: string
}

export interface PlanDraft {
  summary?: string
  experiments: PlanDraftExperiment[]
}

export interface PlanData {
  phase: PlanPhase
  questions: PlanQuestion[]
  answers: Record<string, string | string[]>
  draft?: PlanDraft
  feedback?: string
  updatedAt?: string
}

/* ── Plan revision audit (ReAct adaptive replanning) ── */

export type PlanRevisionAction = 'add' | 'skip' | 'remove' | 'reprioritize'

export interface PlanRevision {
  action: PlanRevisionAction
  target?: string
  rationale?: string
  sourceExperiment?: string
  at?: string
}

/* ── Final result / deliverable ────────────────── */

export interface ResultData {
  summary?: string
  outputPath?: string
  outputType?: string
  sections?: ResultSection[]
}

export interface ResultSection {
  title: string
  content: string
}

/* ── Project task (one project = many experiments) ── */

export interface ProjectTask {
  id: string
  label: string
  projectDir?: string
  status: 'in_progress' | 'completed' | 'pending'
  title: string
  coreQuestion?: string
  runMode?: 'manual' | 'auto'
  agentProfile?: AgentProfile
  contractVersion?: ContractVersion
  currentExperiment?: string
  experiments: Experiment[]
  knowledge: string[]
  research: ResearchData
  plan?: PlanData
  revisions?: PlanRevision[]
  result: ResultData
  startedAt: string
}

/* ── Modular workflow v1 ───────────────────────── */

export type WorkflowModuleType = 'initiation' | 'planning' | 'experiment' | 'delivery'
// Workflows a user can start directly; planning is reached only as an upstream module.
export type StartableModuleType = Extract<WorkflowModuleType, 'initiation' | 'experiment' | 'delivery'>
export type WorkflowRunStatus =
  | 'created' | 'queued' | 'running' | 'waiting_input'
  | 'paused' | 'completed' | 'failed' | 'cancelled'

export interface WorkflowRun {
  schema_version: number
  workflow_contract_version: number
  run_id: string
  project_id: string
  module_type: WorkflowModuleType
  label: string
  status: WorkflowRunStatus
  revision: number
  created_at: string
  updated_at: string
  inputs: Array<{ artifact_id: string; expected_type?: string; supported_schema?: string }>
  outputs: string[]
  attempt: {
    current_attempt_id?: string | null
    number: number
    lease_owner?: string | null
    lease_expires_at?: string | null
  }
  attempts: Array<{
    attempt_id: string
    number: number
    lease_owner: string
    started_at: string
    ended_at?: string | null
    outcome: 'running' | 'waiting_input' | 'paused' | 'completed' | 'failed' | 'cancelled'
    resumed_from_checkpoint_id?: string | null
  }>
  pending_control?: 'pause' | 'cancel' | null
  conversation_key: string
  checkpoint_ref?: string | null
  last_project_sequence: number
  last_run_sequence: number
  module_data: Record<string, unknown>
}

export interface WorkflowInteraction {
  interaction_id: string
  interaction_type: string
  title: string
  prompt: string
  response_schema: Record<string, unknown>
  choices: Array<Record<string, unknown>>
  allow_freeform: boolean
  response?: unknown
  resolved_at?: string
  /** Auto-mode experiments: the engine picks `selection` at `deadline_at` unless cancelled. */
  auto_decide?: {
    selection: string
    label?: string
    seconds?: number
    deadline_at?: string
    cancelled_at?: string
  }
  resolved_by?: 'auto'
}

export interface ProjectWorkflow {
  contract_version: number
  status: 'active' | 'archived'
  revision: number
  last_project_sequence: number
  selected_run_id?: string | null
  handoff_policy: {
    mode: 'manual' | 'auto'
    interrupt_grace_seconds: number
    rules: Array<Record<string, unknown>>
  }
}

export interface WorkflowSnapshot {
  workflow_contract_version: number
  project_id: string
  workflow: ProjectWorkflow
  runs: WorkflowRun[]
  project_sequence: number
}

export interface WorkflowArtifact {
  artifact_id: string
  artifact_type: string
  artifact_schema_version: number
  label: string
  media_type: string
  byte_size: number
  sha256: string
  payload_ref: string
  created_at: string
  derived_from: string[]
}

export interface WorkflowEvent {
  message_type: 'workflow_event'
  workflow_contract_version: number
  event_id: string
  project_id: string
  project_sequence: number
  run_id?: string | null
  run_sequence?: number | null
  event_type: string
  occurred_at: string
  project_revision: number
  run_revision?: number | null
  command_id?: string | null
  payload: Record<string, unknown>
}

export type WorkflowSocketMessage = WorkflowEvent | {
  message_type: 'subscribed' | 'snapshot_required' | 'protocol_error' | 'activity'
  project_id?: string
  subscription_id?: string
  watermark?: number
  run_id?: string
  summary?: string
  error?: { code: string; message: string; details?: Record<string, unknown> }
}

/* ── Agent log entry ───────────────────────────── */

export interface LogEntry {
  id: string
  timestamp: string
  content: string
  type: 'response' | 'progress' | 'tool_call' | 'error'
  metadata?: Record<string, unknown>
  collapsed?: boolean
}

/* ── Stats (status bar) ────────────────────────── */

export interface Stats {
  experiments: number
  completed: number
  failed: number
  running: number
}

/* ── task_plan.json — contract between agent & UI ── */

export interface TaskPlan {
  title: string
  core_question?: string
  status: 'in_progress' | 'completed' | 'failed'
  started_at?: string
  current_experiment?: string
  experiments: TaskPlanExperiment[]
  knowledge?: string[]
  research?: {
    references?: Array<{
      id: string; title: string; authors?: string; year?: string
      venue?: string; url?: string; summary?: string; relevance?: string
    }>
    notes?: string[]
    survey?: string
  }
  plan?: {
    phase?: PlanPhase
    updated_at?: string
    questions?: Array<{
      id: string; prompt: string; kind: PlanQuestionKind
      options?: string[]; rationale?: string
    }>
    answers?: Record<string, string | string[]>
    draft?: {
      summary?: string
      experiments?: Array<{ title: string; hypothesis?: string; method?: string }>
    }
    feedback?: string
  }
  revisions?: Array<{
    action?: string
    target?: string
    rationale?: string
    source_experiment?: string
    at?: string
  }>
  result?: {
    summary?: string
    output_path?: string
    output_type?: string
    sections?: Array<{ title: string; content: string }>
  }
}

export interface TaskPlanExperiment {
  id: string
  title: string
  status: string
  question?: string
  hypothesis?: string
  prediction?: string
  method?: string
  results?: {
    metrics?: Record<string, unknown>
    findings?: string
    artifacts?: string[]
  }
  conclusion?: string
  next?: string
  commit?: string
  theoretical_proof?: string
  isolation_test?: ExperimentIsolationTest
  post_mortem?: ExperimentPostMortem
  evidence_refs?: Array<ExperimentEvidenceRef | string>
  progress?: {
    epoch?: number
    total_epochs?: number
    current_metric?: string
    current_value?: number | string
  }
  parent?: string
  snapshot?: {
    title?: string
    question?: string
    hypothesis?: string
    prediction?: string
    method?: string
    results?: {
      metrics?: Record<string, unknown>
      findings?: string
      artifacts?: string[]
    }
    conclusion?: string
    next?: string
    commit?: string
    theoretical_proof?: string
    isolation_test?: ExperimentIsolationTest
    post_mortem?: ExperimentPostMortem
    evidence_refs?: Array<ExperimentEvidenceRef | string>
    captured_at?: string
    source?: string
  }
}

export interface TaskPlanContract {
  profile: AgentProfile
  contract_version: ContractVersion
  required_completed_fields: string[]
  required_falsify_fields: string[]
  falsify_keywords: string[]
}

/* ── New Project creation ────────────────────────── */

export type AutomationGoalOperator = '>' | '>=' | '<' | '<=' | '=='
export type AutomationGoalLogic = 'AND' | 'OR'

export interface AutomationGoal {
  metric: string
  operator: AutomationGoalOperator
  value: number
}

export interface AutomationPolicy {
  logic: AutomationGoalLogic
  goals: AutomationGoal[]
  maxExperiments?: number
  maxTokens?: number
}

export type LiteratureSource =
  | 'pubmed'
  | 'google_scholar'
  | 'arxiv'
  | 'semantic_scholar'
  | 'crossref'
  | 'europe_pmc'

export interface LiteratureReviewOptions {
  enabled: boolean
  sources: LiteratureSource[]
}

export interface ResearchDirection {
  id: string
  title: string
  rationale: string
  tradeoffs?: string
  next_step?: string
}

export interface LiteratureSearchRecord {
  source: string
  query: string
  status: 'completed' | 'unavailable' | 'failed'
  result_count: number
  evidence_urls: string[]
  detail?: string
  searched_at: string
}

export interface InitiationResearchResult extends ResearchData {
  schema_version: 1
  searches: LiteratureSearchRecord[]
  gaps: string[]
  directions: ResearchDirection[]
  updated_at?: string
}

export interface NewProjectInput {
  allowExistingDir?: boolean
  projectId?: string
  displayName?: string
  projectParentDir?: string
  projectDir?: string
  description: string
  title?: string
  domain?: string
  dataPath?: string
  references?: string
  computeBudget?: string
  literatureReview?: LiteratureReviewOptions
  automationPolicy?: AutomationPolicy
  agentProfile?: AgentProfile
  contractVersion?: ContractVersion
}

/* ── WebSocket protocol ─────────────────────────── */

export interface WsMessage {
  type: 'message' | 'command' | 'set_mode' | 'bind' | 'plan_answer' | 'plan_decision' | 'stop' | 'skill_fallback_response'
  content: string
  session_id: string
  user_id?: string
  media?: string[]
  loop_mode?: AppMode
  mode?: 'manual' | 'auto'
  agent_profile?: AgentProfile
  contract_version?: ContractVersion
  automation_policy?: AutomationPolicy
  allow_result_write?: boolean
  // Opt-in token streaming for this message (defaults on in the UI).
  stream?: boolean
  turn_id?: string
  request_id?: string
  selected_skill_ids?: string[]
  selected_kb_ids?: string[]
  approved?: boolean
  // Interactive plan-mode payloads.
  answers?: Record<string, string | string[]>
  decision?: 'approve' | 'revise'
  feedback?: string
  workflow_run_id?: string
  workflow_module_type?: WorkflowModuleType
}

export interface WsResponse {
  type: 'response' | 'progress' | 'tool_call' | 'error' | 'stream_delta' | 'stream_reset' | 'stream_end' | 'stop_ack' | 'skill_fallback_required' | 'skill_loaded' | 'token_usage' | 'turn_started' | 'turn_finished' | 'segmentation_wizard' | 'user_interaction'
  session_id?: string
  content: string
  media?: string[]
  metadata?: Record<string, unknown>
}

export interface UserQuestionOption {
  label: string
  value: string
  description?: string
}

export interface UserQuestion {
  id: string
  header?: string
  question: string
  kind: 'single' | 'multi' | 'text'
  options: UserQuestionOption[]
  allow_custom?: boolean
  default?: string | string[]
  required?: boolean
}

interface InteractionBase {
  interaction_id: string
  created_at?: number
  locale?: 'zh' | 'en'
  context?: string
  context_markdown?: string
  attachments?: InteractionAttachment[]
}

export interface InteractionImageAttachment {
  type: 'image'
  url: string
  alt?: string
  caption?: string
}

export type InteractionAttachment = InteractionImageAttachment

export interface AskUserInteraction extends InteractionBase {
  kind: 'question'
  questions: UserQuestion[]
}

export interface McpFormInteraction extends InteractionBase {
  kind: 'mcp_form'
  server: string
  tool: string
  title?: string
  description?: string
  schema: Record<string, unknown>
  prefill?: Record<string, unknown>
  annotations?: Record<string, unknown>
}

export interface ConfirmToolInteraction extends InteractionBase {
  kind: 'confirmation'
  /** Plain fallback heading; prefer ``labels.title`` when the server ships a manifest. */
  title?: string
  /** Prose is rendered by the UI in the user's language, not sent by the engine. */
  question?: string
  server?: string
  tool?: string
  /** Optional manifest labels, so the card follows the user's language. */
  labels?: {
    title?: LocalizedText
    description?: LocalizedText
  }
  /** True when the server marks the tool as destructive. */
  destructive?: boolean
  /** Arguments flattened into labelled rows; raw ``arguments`` stays collapsed. */
  fields?: Array<{
    name: string
    label: string
    value: string
    primary?: boolean
  }>
  arguments?: Record<string, unknown>
}

export type UserInteractionRequest = AskUserInteraction | McpFormInteraction | ConfirmToolInteraction

/** Why the engine ended a turn (turn_finished.metadata.stop_reason). */
export type TurnStopReason =
  | 'completed'
  | 'max_iterations'
  | 'max_tokens'
  | 'waiting_input'
  | 'budget_exceeded'
  | 'stopped'
  | 'error'

export interface TurnEnd {
  turnId: string
  stopReason: TurnStopReason
}

/** A turn the engine is still running (GET /sessions/{id}/turns). */
export interface ActiveTurn {
  turn_id: string
  workflow_run_id: string | null
}

export interface SkillLoadEvent {
  id: string
  loaded_at: string
  skill_name: string
  source: 'manual' | 'auto' | 'recent' | 'always' | 'read_file'
  partial: boolean
  run_id?: string | null
  module_type?: string | null
  turn_id?: string | null
  agent?: string | null
}

export type SkillPluginScope = 'global' | 'project'
export type SkillPluginTargetType = 'group' | 'skill'

export interface SkillPluginToggleState {
  global: boolean
  project: boolean | null
  effective: boolean
  global_explicit?: boolean
  project_explicit?: boolean
}

export interface SkillPluginGroup {
  id: string
  name: string
  skill_ids: string[]
  enabled: SkillPluginToggleState
  customized?: {
    global: boolean
    project: boolean
  }
}

export interface SkillPluginSkill {
  id: string
  name: string
  path: string
  group_ids: string[]
  enabled: SkillPluginToggleState
}

export interface SkillPlugin {
  id: string
  name: string
  version: string
  description: string
  install_path: string
  source: {
    type: string
    path: string
  }
  enabled: SkillPluginToggleState
  groups: SkillPluginGroup[]
  skills: SkillPluginSkill[]
}

export interface ProjectFileInfo {
  name: string
  path: string
  size: number
  mtime: number
  is_dir: boolean
}

/** File row in the explorer: a project file, or a file found by browsing folders. */
export interface ProjectFileEntry extends ProjectFileInfo {
  projectId: string
  projectLabel?: string
  /** Path relative to the project root (used for API calls). */
  relativePath: string
  /** Set for files outside a project (Quick Chat folders); served by the engine's fs endpoint. */
  absolutePath?: string
}

export type FileExplorerScope = 'all' | 'project'

// --- filesystem browsing (workspace / MIRA home) ---

/** The two roots the engine exposes; both are fixed and enforced server-side. */
export type FsRoot = 'workspace' | 'mira'

export interface FsEntry {
  name: string
  path: string
  kind: 'dir' | 'file'
  size: number | null
  /** Cheap "what is this" guess so a data folder is recognisable at a glance. */
  hint: 'dicom' | 'nifti' | 'project' | null
}

export interface FsListing {
  root: FsRoot
  root_path: string
  path: string
  /** Null at the root. */
  parent: string | null
  entries: FsEntry[]
  truncated: boolean
}

// --- segmentation MCP: the tool environment and the server card ---

export interface SegmentationDeviceInfo {
  cuda: boolean
  mps: boolean
  preferred: 'gpu' | 'mps' | 'cpu'
  gpu_name?: string | null
  gpu_vram_bytes?: number | null
  gpu_count?: number
}

export type SegmentationSetupStatus =
  | 'idle'
  | 'pending'
  | 'creating-venv'
  | 'downloading'
  | 'installing'
  | 'verifying'
  | 'done'
  | 'failed'
  | 'cancelled'

/** Live installer counters. Every field may be null when the engine cannot know it. */
export interface SegmentationSetupProgress {
  /** Same token as ``status`` while the run is live. */
  phase?: string | null
  /** 0..100, monotonic within a run. Null when it cannot be estimated. */
  percent?: number | null
  packages_total?: number | null
  packages_done?: number | null
  bytes_total?: number | null
  bytes_done?: number | null
  elapsed_seconds?: number | null
  eta_seconds?: number | null
}

/** One directory MIRA's own install keeps its files in, with the bytes a removal frees. */
export interface SegmentationUsagePart {
  path?: string | null
  bytes?: number | null
}

/** Sizes inside MIRA's own tool directory — what the uninstall dialog offers. */
export interface SegmentationUsage {
  tool_dir?: string | null
  parts?: Record<string, SegmentationUsagePart | undefined> | null
  /** Freed by default: the tool environment, its commands and the cache. */
  env_bytes?: number | null
  /** Freed only when the user ticks the boxes: weights and the license config. */
  optional_bytes?: number | null
  total_bytes?: number | null
}

/** How the engine would install TotalSegmentator, and where everything lands. */
export interface SegmentationInstallPlan {
  /** null = the host has neither uv nor pip, so the engine cannot install at all. */
  provider: 'uv' | 'pip' | null
  commands?: string[]
  /** The redirect variables that keep the install out of the user's home root. */
  env?: Record<string, string> | null
  note?: string | null
  ready?: boolean
  target?: string | null
  bin_dir?: string | null
  python?: string | null
}

/** Weights and license a fresh install could reuse from a pre-MIRA install. */
export interface SegmentationAdoptable {
  home: string
  weights_dir?: string | null
  datasets?: string[]
  bytes?: number | null
  has_license?: boolean
}

export interface SegmentationSetupState {
  status: SegmentationSetupStatus
  installed: boolean
  /** True when the install lives in MIRA's own tool directory and can be removed again. */
  managed?: boolean
  /** Where the install in use comes from, e.g. "PATH (totalseg_mcp)". */
  source?: string | null
  /** Detected TotalSegmentator version, when the installer reported one. */
  version?: string | null
  venv?: string | null
  /** The directory the installer writes into (MIRA-managed installs). */
  tool_dir?: string | null
  /** Sizes for the uninstall dialog. */
  usage?: SegmentationUsage | null
  /** Repeats the plan's provider/note/env so the page can render without the list. */
  provider?: 'uv' | 'pip' | null
  note?: string | null
  env?: Record<string, string> | null
  /** The commands the installer runs, shown to the user before/while it runs. */
  commands: string[]
  log: string
  pid?: number | null
  started_at?: number | null
  finished_at?: number | null
  error?: string | null
  /** Absent on older engines — the UI falls back to an indeterminate bar. */
  progress?: SegmentationSetupProgress | null
  /** Set on the idle record an uninstall leaves behind. */
  removed?: string[] | null
  removed_weights?: boolean | null
  removed_license?: boolean | null
  seconds?: number | null
}

export interface SegmentationSetupResult {
  started: boolean
  reason?: string
  state: SegmentationSetupState
}

export interface SegmentationUninstallOptions {
  remove_weights?: boolean
  remove_license?: boolean
}

export interface SegmentationUninstallResult {
  ok: boolean
  /** Why nothing was removed, on a refusal (HTTP 409). */
  reason?: string
  removed?: string[]
  warnings?: string[]
  installed?: boolean
  state?: SegmentationSetupState
}

/** One TotalSegmentator option, as returned by ``option_schema()``. */
export interface SegmentationOptionField {
  key: string
  kind: 'task' | 'choice' | 'flag' | 'bool' | 'int' | 'optional-int' | 'class-list' | 'path' | 'string-list'
  group: string
  help: string
  flag?: string
  default?: unknown
  values?: string[]
  min?: number
  max?: number
  freeform?: string
}

export interface SegmentationTaskInfo {
  task: string
  modality?: string | null
  license_required?: boolean
  class_count?: number | null
}

export interface SegmentationOptionsResponse {
  available: boolean
  version?: string | null
  summary?: string
  schema: SegmentationOptionField[]
  defaults: Record<string, unknown>
  tasks: SegmentationTaskInfo[]
  device?: SegmentationDeviceInfo | null
  hardware?: Record<string, unknown> | null
  weights?: Record<string, unknown> | null
  license?: Record<string, unknown> | null
  disk?: Record<string, unknown> | null
  install?: Record<string, unknown> | null
}

export interface SegmentationDiscoveredSubject {
  key: string
  path: string
  kind: 'nifti' | 'dicom-dir' | 'dicom-zip' | string
}

export interface SegmentationDiscoveryResponse {
  input: string
  project_dir?: string | null
  subjects: SegmentationDiscoveredSubject[]
  skipped: string[]
  warnings: string[]
  /** DICOM preparation dry-run, when the input is a directory. */
  prepare?: Record<string, unknown> | null
  prepare_error?: string | null
}

export interface SegmentationPlanResponse {
  run_id: string
  backend?: string
  project_dir: string
  input: string
  output_root: string
  experiment?: string | null
  options?: Record<string, unknown>
  max_parallel?: number
  subject_count: number
  subjects?: string[]
  subjects_preview?: Array<{ subject: string; input: string; output_dir: string }>
  command_preview?: Array<{ subject: string; command: string[] }>
  estimate?: {
    seconds_per_subject_min?: number
    seconds_per_subject_max?: number
    wall_minutes_min?: number
    wall_minutes_max?: number
    disk_bytes?: number
  }
  warnings?: string[]
  task_weights?: Record<string, unknown>
  skipped?: string[]
  dicom_units?: string[]
  [key: string]: unknown
}

/** A wizard open request: from the MCP page (empty) or the agent tool (prefilled). */
export interface SegmentationWizardRequest {
  input?: string
  project_dir?: string | null
  experiment?: string | null
  options?: Record<string, unknown>
  max_parallel?: number
  /** The user's message language, so explanations match the question. */
  locale?: 'zh' | 'en'
  /** The plan_batch payload, when the agent already previewed one. */
  plan?: SegmentationPlanResponse
  /** A run submitted from the full wizard; the inline card resumes its progress. */
  submitted?: SegmentationSubmitResponse
  /** Set by the store so a repeated request re-applies even with equal values. */
  requestedAt: number
}

export interface SegmentationSubmitResponse {
  run_id: string
  project_dir: string
  output_root: string
  subject_count: number
  max_parallel?: number
  runner_pid?: number | null
  estimate?: SegmentationPlanResponse['estimate']
  warnings?: string[]
}

export interface SegmentationRunJob {
  subject: string
  status: string
  pid?: number | null
  exit_code?: number | null
  error?: string | null
  seconds?: number | null
  output_dir?: string | null
}

export interface SegmentationRunStatus {
  run_id: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | string
  backend?: string | null
  input?: string | null
  output_root?: string | null
  experiment?: string | null
  options?: Record<string, unknown> | null
  max_parallel?: number | null
  created_at?: number | null
  finished_at?: number | null
  runner_pid?: number | null
  counts?: Record<string, number>
  seconds_per_subject_median?: number | null
  eta_seconds?: number | null
  jobs?: SegmentationRunJob[]
  jobs_truncated?: boolean
}

export interface SegmentationRunVolume {
  class: string
  volume_mm3?: number | null
  intensity_mean?: number | null
}

export interface SegmentationRunSubjectResult {
  subject: string
  report?: Record<string, unknown> | null
  volumes?: SegmentationRunVolume[]
  masks?: string[]
}

export interface SegmentationRunResults {
  run_id: string
  output_root: string
  finished: number
  truncated?: boolean
  subjects: SegmentationRunSubjectResult[]
}

/** One tool as the engine sees it, straight from the MCP `inputSchema`. */
export interface McpToolDefinition {
  name: string
  description: string
  input_schema: Record<string, unknown>
  annotations?: Record<string, unknown>
}

export interface McpToolsResponse {
  ok: boolean
  server: string
  transport?: string
  /** The server's configured tool timeout, in seconds. */
  timeout?: number
  tools: McpToolDefinition[]
  error?: string
  elapsed_ms?: number
}

export type LocalizedText = { zh?: string; en?: string }

export interface McpUiRole {
  tool: string
  primary_fields?: string[]
  label?: LocalizedText
}

export interface McpUiToolMeta {
  label?: LocalizedText
  description?: LocalizedText
}

export interface McpUiManifest {
  schema_version?: number
  name?: string
  title?: LocalizedText
  description?: LocalizedText
  roles?: Record<string, McpUiRole>
  tools?: Record<string, McpUiToolMeta>
  task_explanations?: Record<string, LocalizedText>
  regions?: Array<{
    id: string
    label?: LocalizedText
    classes?: string[]
    pattern?: string
  }>
  recommendations?: Array<{ pattern: string; tasks: string[] }>
}

export interface McpManifestResponse {
  ok: boolean
  server: string
  manifest: McpUiManifest | null
  source?: string | null
  error?: string
}

/** Normalized MCP content block; the UI never imports the MCP SDK. */
export interface McpContentBlock {
  type: string
  text?: string
  mime_type?: string | null
  data?: string
  uri?: string
  name?: string
  blob?: string
  raw?: string
}

export interface McpCallResult {
  ok: boolean
  server: string
  tool: string
  is_error: boolean
  content: McpContentBlock[]
  structured?: unknown
  elapsed_ms?: number
  error?: string
}

export interface McpServerEntry {
  name: string
  title: string
  description: string
  /** Optional bilingual title/description from the server's mira.ui.json. */
  title_i18n?: LocalizedText
  description_i18n?: LocalizedText
  /** True for a server the engine ships; false for one the user configured. */
  bundled?: boolean
  /** The copy-pasteable install command for this server, when it needs one. */
  install?: string
  registered: boolean
  ready: boolean
  entry: Record<string, unknown> | null
  /** True while a fast list response has not probed this server's backend yet. */
  status_pending?: boolean
  /** The capability scan: is this server's backend usable on this machine. */
  available?: boolean
  version?: string | null
  python?: string | null
  mcp_command?: string | null
  device?: SegmentationDeviceInfo
  hardware?: { cpu_count?: number; ram_bytes?: number; ram_gb?: number; torch?: string }
  weights?: { dir: string; exists?: boolean; tasks_cached: number; bytes: number }
  license?: { set: boolean; masked?: string | null; config_file?: string }
  disk?: { path?: string; free_bytes?: number; total_bytes?: number }
  summary?: string
  warnings?: string[]
  /** True when the install lives in MIRA's own tool directory and can be removed again. */
  managed?: boolean
  /** Where the install in use comes from, e.g. "PATH (totalseg_mcp)". */
  source?: string | null
  /** Sizes inside MIRA's tool directory, for the uninstall dialog. */
  usage?: SegmentationUsage | null
  /** How the engine would install this server's backend, and where it lands. */
  install_plan?: SegmentationInstallPlan | null
  /** Weights and license a fresh install could reuse from a pre-MIRA install. */
  adoptable?: SegmentationAdoptable | null
  install_state?: SegmentationSetupState
}

export interface McpServerTestResult {
  name: string
  ok: boolean
  tools?: string[]
  elapsed_ms?: number
  error?: string
}
