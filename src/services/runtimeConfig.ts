import { useSettingsStore } from '@/stores/settingsStore'
import { localReadDeadline } from '@/lib/localEndpoint'
import { t } from '@/i18n'

export type RuntimeProviderName = string
// Model catalogues can introduce effort values without an Engine or UI release.
export type ReasoningEffort = string | null
export type RuntimeSetupCode = 'missing_runtime' | 'unknown_provider' | 'missing_api_base' | 'missing_api_key'

export interface RuntimeProviderSettings {
  api_key_configured: boolean
  api_key_preview: string | null
  api_base: string | null
  models: string[]
  reasoning_levels?: Record<string, string[]>
  configured: boolean
  enabled: boolean
  display_name: string
  api_key_required: boolean
  api_base_required: boolean
  default_api_base: string | null
  is_oauth: boolean
  is_local: boolean
  // OpenAI-compatible custom provider (``custom`` or ``custom_<id>``). Older
  // engines omit it and support only the single ``custom`` entry.
  is_custom?: boolean
  // Billed by a subscription (Coding Plan, Token Plan, ChatGPT login, ...)
  // rather than pay-as-you-go tokens. Older engines omit it.
  is_subscription?: boolean
  // Team server: the administrators manage this provider (its key stays on
  // Mira Server); the user cannot change it. "account": Mira AI, configured by
  // signing in to a Mira account.
  managed_by?: 'team' | 'account'
  // Mira AI: available through the signed-in Mira account (no API key).
  is_account?: boolean
}

// Team server: what the team settings manage in this engine.
export interface TeamManagedSummary {
  revision: string
  providers: string[]
  model_params: boolean
  defaults: string[]
}

// Updates for one provider. ``null`` deletes an additional custom provider.
export type ProviderUpdate = {
  api_key?: string
  api_base?: string | null
  models?: string[]
  reasoning_levels?: Record<string, string[] | null>
  enabled?: boolean
  name?: string | null
} | null

// ``team`` profile roles bindable to a provider + model on the providers page.
export type TeamRole = 'supervisor' | 'student' | 'critic'
export const TEAM_ROLES: TeamRole[] = ['supervisor', 'student', 'critic']

export interface RuntimeRoleBindings {
  supervisor_provider: string
  supervisor_model: string | null
  student_provider: string
  student_model: string | null
  critic_provider: string
  critic_model: string | null
}

// A user-defined, provider-agnostic per-model parameter rule. ``pattern``
// matches the model name (glob or substring); ``params`` maps request args to
// values, where ``null`` means "drop this parameter".
export type ModelParamValue = number | string | boolean | null
export interface ModelParamRule {
  pattern: string
  params: Record<string, ModelParamValue>
}

export interface ProviderModelDetail {
  id: string
  config_model: string
  display_name?: string
  allowed?: boolean
  tier?: string
  recommended?: boolean
}

export interface ProviderModelsResult {
  provider: string
  api_base: string | null
  models: string[]
  model_details?: ProviderModelDetail[]
  cached: boolean
}

export interface ProviderTestResult {
  catalogue?: ProviderModelsResult
  ok: boolean
  message: string
  model_count?: number
}

export interface DataTerms {
  provider: string
  training: 'no' | 'yes' | 'depends' | 'unknown' | 'local'
  retention_days: number | null
  note: string
  note_zh?: string
  source: string
  verified_at?: string
  provider_name?: string
  origin: 'builtin' | 'config' | 'local' | 'unknown'
}

export interface RuntimeConfigPayload {
  projects_root: string
  config_path: string
  persisted: boolean
  project_location?: {
    mode: 'user_selectable' | 'managed'
    custom_dir_allowed: boolean
    default_parent_dir: string
    workspace_file: string
  }
  runtime: {
    workspace: string
    workspace_resolved?: string
    provider: string
    model: string
    /** What the primary model's provider does with what Mira sends (older engines omit it). */
    data_terms?: DataTerms | null
    reasoning_effort: ReasoningEffort
    reasoning_effort_options?: string[]
    reasoning_effort_source?: 'provider' | 'model' | 'user' | 'inferred' | 'rejected' | 'unknown'
    reasoning_catalogue?: { provider: string; expires_at: number }
    temperature: number | null
    max_tool_iterations: number
    auto_max_rounds: number
    restrict_to_workspace: boolean
    setup_required?: boolean
    setup_message?: string | null
    setup_code?: RuntimeSetupCode | null
    setup_subject?: string | null
    // Present only when connected to a team-profile-capable engine.
    supervisor_provider?: string
    supervisor_model?: string | null
    student_provider?: string
    student_model?: string | null
    critic_provider?: string
    critic_model?: string | null
  }
  providers: Record<string, RuntimeProviderSettings>
  // User-defined per-model parameter rules. Empty when none are configured.
  model_params?: ModelParamRule[]
  // Team server: "team" when an administrator is editing the team settings.
  scope?: 'team'
  // Team server: present in a user's engine when team settings apply.
  team?: TeamManagedSummary
}

function resolveApiUrl(apiUrl?: string): string {
  return apiUrl ?? useSettingsStore.getState().apiUrl
}

async function readRuntimeConfigError(resp: Response, fallback: string): Promise<string> {
  let raw = ''
  try {
    raw = (await resp.text()).trim()
  } catch {
    return fallback
  }
  if (!raw) return fallback
  try {
    const data = JSON.parse(raw) as { error?: unknown } | null
    if (data && typeof data === 'object' && typeof data.error === 'string') {
      return data.error || fallback
    }
    return raw
  } catch {
    return raw
  }
}

async function postRuntimeConfig(body: unknown, apiUrl?: string, signal?: AbortSignal): Promise<RuntimeConfigPayload> {
  const resp = await fetch(`${resolveApiUrl(apiUrl)}/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!resp.ok) {
    throw new Error(await readRuntimeConfigError(resp, 'Failed to save runtime config'))
  }
  return await resp.json() as RuntimeConfigPayload
}

export async function fetchRuntimeConfig(apiUrl?: string, signal?: AbortSignal): Promise<RuntimeConfigPayload> {
  const url = resolveApiUrl(apiUrl)
  const deadline = localReadDeadline(url)
  const requestSignal = signal && deadline ? AbortSignal.any([signal, deadline]) : signal ?? deadline
  try {
    const resp = await fetch(`${url}/config`, { signal: requestSignal })
    if (!resp.ok) {
      throw new Error(await resp.text() || 'Failed to fetch runtime config')
    }
    return await resp.json() as RuntimeConfigPayload
  } catch (error) {
    if (deadline?.aborted && !signal?.aborted) {
      throw new Error(t('engineLocalReadTimeout', useSettingsStore.getState().language))
    }
    throw error
  }
}

export async function saveRuntimeConfig(payload: {
  projects_root?: string
  runtime: {
    workspace?: string
    provider: string
    model: string
    reasoning_effort: ReasoningEffort
    temperature: number | null
    max_tool_iterations: number
    auto_max_rounds: number
    restrict_to_workspace: boolean
  }
  providers: Partial<Record<string, { api_key?: string; api_base?: string | null }>>
}, apiUrl?: string): Promise<RuntimeConfigPayload> {
  return postRuntimeConfig(payload, apiUrl)
}

// Persist provider credentials, curated model lists, and team-role bindings
// owned by the Providers page. Only the fields present are written by the
// backend (which diffs against the live config), so callers send just what
// changed.
export async function saveProvidersConfig(payload: {
  runtime?: Partial<{
    provider: string
    model: string
    reasoning_effort: ReasoningEffort
    temperature: number | null
    max_tool_iterations: number
    auto_max_rounds: number
    restrict_to_workspace: boolean
  } & RuntimeRoleBindings>
  providers?: Partial<Record<string, ProviderUpdate>>
  model_params?: ModelParamRule[]
}, apiUrl?: string, signal?: AbortSignal): Promise<RuntimeConfigPayload> {
  return postRuntimeConfig(payload, apiUrl, signal)
}

// Persist the full set of model-parameter rules (replace semantics). The
// backend validates and writes ``providers.model_params`` in config.json.
export async function saveModelParams(
  rules: ModelParamRule[],
  apiUrl?: string,
): Promise<RuntimeConfigPayload> {
  return postRuntimeConfig({ model_params: rules }, apiUrl)
}

// Merge only the capability fields. A slow refresh must not undo an unrelated save or a route switch.
export function mergeReasoning(current: RuntimeConfigPayload | null, fresh: RuntimeConfigPayload) {
  if (!current || current.scope !== fresh.scope || current.runtime.provider !== fresh.runtime.provider ||
      current.runtime.model !== fresh.runtime.model) return current
  const name = fresh.runtime.reasoning_catalogue?.provider ?? fresh.runtime.provider
  if (current.runtime.reasoning_catalogue?.provider !== fresh.runtime.reasoning_catalogue?.provider ||
      current.providers?.[name]?.api_base !== fresh.providers?.[name]?.api_base) return current
  const { reasoning_effort_options, reasoning_effort_source, reasoning_catalogue } = fresh.runtime
  return { ...current, runtime: { ...current.runtime, reasoning_effort_options, reasoning_effort_source, reasoning_catalogue } }
}

export async function fetchProviderModels(
  provider: string,
  options?: { refresh?: boolean; apiUrl?: string; signal?: AbortSignal },
): Promise<ProviderModelsResult> {
  const base = resolveApiUrl(options?.apiUrl)
  const query = options?.refresh ? '?refresh=1' : ''
  const resp = await fetch(`${base}/providers/${encodeURIComponent(provider)}/models${query}`, { signal: options?.signal })
  if (!resp.ok) {
    throw new Error(await readRuntimeConfigError(resp, 'Failed to fetch provider models'))
  }
  return providerModels(provider, await resp.json())
}

function providerModels(provider: string, data: Partial<ProviderModelsResult>): ProviderModelsResult {
  return {
    provider: data.provider ?? provider,
    api_base: data.api_base ?? null,
    models: Array.isArray(data.models) ? data.models : [],
    ...(Array.isArray(data.model_details) ? { model_details: data.model_details } : {}),
    cached: Boolean(data.cached),
  }
}

export async function testProvider(
  provider: string,
  credentials?: { api_key?: string; api_base?: string | null; include_models?: boolean },
  apiUrl?: string,
  signal?: AbortSignal,
): Promise<ProviderTestResult> {
  const resp = await fetch(`${resolveApiUrl(apiUrl)}/providers/${encodeURIComponent(provider)}/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials ?? {}),
    signal,
  })
  if (!resp.ok) {
    throw new Error(await readRuntimeConfigError(resp, 'Failed to test provider'))
  }
  const data = await resp.json() as Partial<ProviderTestResult>
  return {
    ok: Boolean(data.ok),
    message: typeof data.message === 'string' ? data.message : '',
    model_count: typeof data.model_count === 'number' ? data.model_count : undefined,
    ...(data.ok && data.catalogue && Array.isArray(data.catalogue.models)
      ? { catalogue: providerModels(provider, data.catalogue) }
      : {}),
  }
}

export async function updateProjectsRoot(projectsRoot: string, apiUrl?: string): Promise<RuntimeConfigPayload> {
  // Initializing an existing workspace may involve a cross-volume copy.
  // A timeout leaves the result unknown. Never retry this write automatically.
  return postRuntimeConfig({ projects_root: projectsRoot }, apiUrl, AbortSignal.timeout(120_000))
}
