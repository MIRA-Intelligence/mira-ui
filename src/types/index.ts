/* ── Pipeline stages ───────────────────────────── */

export type PipelineStage = 'modules' | 'research' | 'plan' | 'experiment' | 'result'
export type AppMode = 'normal' | 'project'
export type BuiltinAgentProfile = 'normal' | 'engineer' | 'research' | 'team'
export type CustomAgentProfile = `custom:${string}`
export type ManualAgentProfile = BuiltinAgentProfile | CustomAgentProfile
// The Engine accepts 'auto' as a routing preference on the existing wire field.
export type AgentProfile = ManualAgentProfile | 'auto'

const CUSTOM_PROFILE_ID_RE = /^custom:[a-z0-9][a-z0-9_-]{0,47}$/

export function isCustomAgentProfile(value: unknown): value is CustomAgentProfile {
  return typeof value === 'string' && CUSTOM_PROFILE_ID_RE.test(value)
}

export function isValidAgentProfile(value: unknown): value is AgentProfile {
  return value === 'auto' || value === 'normal' || value === 'engineer' || value === 'research' || value === 'team' || isCustomAgentProfile(value)
}
export function manualProfile(value: unknown): ManualAgentProfile | undefined {
  return isValidAgentProfile(value) && value !== 'auto' ? value : undefined
}

export type TeamSpeaker = 'user' | 'supervisor' | 'critic' | 'student'
export type TeamMessageKind = 'chat' | 'critique' | 'delegation' | 'task_report' | 'question' | 'answer'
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
  manualAgentProfile?: ManualAgentProfile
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
  has_project_history?: boolean
  has_saved_plan?: boolean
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
  /** Local arrival time of the most recent live text fragment. */
  updatedAt?: number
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
  | `custom_${string}`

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
  vaultConsent?: boolean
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

export type BusyAction = 'steer' | 'queue' | 'interrupt'

export interface WsMessage {
  include_privacy?: boolean
  recovery_id?: string
  model?: string
  type: 'model_recovery' | 'message' | 'command' | 'set_mode' | 'bind' | 'plan_answer' | 'plan_decision' | 'stop' | 'skill_fallback_response' | 'outbound_confirm_response'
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
  // A busy Quick Chat send has its own turn_id; only ask/steer target the writer.
  busy_action?: BusyAction
  target_turn_id?: string
  request_id?: string
  selected_skill_ids?: string[]
  selected_kb_ids?: string[]
  approved?: boolean
  // Interactive plan-mode payloads.
  answers?: Record<string, string | string[]>
  decision?: 'approve' | 'revise' | 'allow' | 'deny'
  // A private session: the engine asks before anything leaves the computer.
  sensitivity?: 'sensitive'
  confirmation_id?: string
  feedback?: string
  workflow_run_id?: string
  workflow_module_type?: WorkflowModuleType
}

export interface WsResponse {
  type: 'response' | 'progress' | 'tool_call' | 'error' | 'stream_delta' | 'stream_reset' | 'stream_end' | 'stop_ack' | 'skill_fallback_required' | 'skill_loaded' | 'token_usage' | 'turn_started' | 'turn_finished' | 'session_private' | 'outbound_confirm_request' | 'user_interaction'
  session_id?: string
  content: string
  media?: string[]
  metadata?: Record<string, unknown>
  // outbound_confirm_request: what a private session wants to send off the computer.
  confirmation_id?: string
  tool?: string
  kind?: 'network' | 'message' | 'mcp' | 'install' | 'write' | 'unsandboxed'
  target?: string
  summary?: string
  attachments?: string[]
  expires_at?: number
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
  workflow_run_id?: string
  interaction_id: string
  created_at?: number
  locale?: 'zh' | 'en'
  context?: string
  context_markdown?: string
  attachments?: InteractionAttachment[]
  /** Present when a Team group-chat role (e.g. Student sub-agent) asks the user. */
  speaker?: TeamSpeaker
  task_id?: string
  task_label?: string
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
  permission?: 'auto' | 'confirm' | 'blocked'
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

export interface ModelRecovery {
  id: string
  model: string
  paused: boolean
  waiting?: boolean
  attempt?: number
  limit?: number | null
  seconds?: number
  models?: string[]
}

export function parseModelRecovery(value: unknown): ModelRecovery | undefined {
  const r = value as Partial<ModelRecovery> | null
  if (!r || typeof r.id !== 'string' || !r.id || typeof r.model !== 'string' || typeof r.paused !== 'boolean') return
  if (r.waiting !== undefined && typeof r.waiting !== 'boolean') return
  if (r.waiting && (r.paused || r.attempt !== undefined || r.models !== undefined)) return
  if (!r.paused && !r.waiting && (typeof r.seconds !== 'number' || !Number.isFinite(r.seconds)
    || !Number.isSafeInteger(r.attempt) || (r.limit != null && !Number.isSafeInteger(r.limit)))) return
  if (r.models !== undefined && (!Array.isArray(r.models) || !r.models.every(m => typeof m === 'string'))) return
  return r as ModelRecovery
}

/** A turn the engine is still running (GET /sessions/{id}/turns). */
export interface ActiveTurn {
  recovery?: ModelRecovery
  turn_id: string
  workflow_run_id: string | null
  /** Unix seconds, when available from the engine. */
  started_at?: number
}

/** One entry of a conversation's send log (发送记录): an LLM request or an outbound tool decision. */
export interface SendLogRecord {
  id: string
  time: string
  kind: 'llm' | 'tool'
  session: string
  chat_id: string
  sensitivity: 'normal' | 'sensitive'
  provider?: string
  model?: string
  endpoint?: string
  messages?: number
  characters?: number
  images?: number
  tools?: number
  sha256?: string
  tool?: string
  target?: string
  decision?: 'allow' | 'confirm' | 'deny'
  reason?: string
  has_payload: boolean
  payload?: unknown
}

export type VaultWarning = 'missing' | 'macos_privacy' | 'permission' | 'icloud' | 'onedrive' | 'policy'

export interface VaultRoot {
  path: string
  default: boolean
  exists: boolean
  readable: boolean
  warnings: VaultWarning[]
  /** The folder as configured; null for the default vault. */
  source: string | null
}

export interface VaultStatus {
  paths: string[]
  roots: VaultRoot[]
  allowed_roots: string[]
  platform: string
}

export type SandboxNetwork = 'full' | 'proxy' | 'none'

/** The hosts commands may reach through the sandbox egress proxy (`sandboxNetwork = "proxy"`). */
export interface SandboxAllowlist {
  hosts: string[]
  admin_hosts: string[]
  preset: string[]
  llm_hosts: string[]
  network: SandboxNetwork
  /** What the host policy leaves to the user; empty when the policy cannot be read. */
  network_choices: SandboxNetwork[]
  sandbox: string | null
  /** The command sandbox switch for normal chats (missing on older engines). */
  enabled?: boolean
  /** The backend the switch uses: seatbelt (macOS) or bwrap (Linux); null where there is none. */
  backend?: string | null
  available?: boolean
  reason?: string | null
  /** The host policy sets the sandbox, so the switch is fixed. */
  locked_by_policy?: boolean
  /** Ask whether to run a command the sandbox stopped outside it. */
  ask_outside?: boolean
}

export interface SendLogPage {
  records: SendLogRecord[]
  total: number
  next_offset: number | null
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

/** One tool as the engine sees it, straight from the MCP `inputSchema`. */
export interface McpToolDefinition {
  name: string
  description: string
  input_schema: Record<string, unknown>
  annotations?: Record<string, unknown>
  permission?: 'auto' | 'confirm' | 'blocked'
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
