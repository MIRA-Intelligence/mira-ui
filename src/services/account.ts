// Mira Account through the engine's /api/account routes (mira-account
// docs/contract.md §5). The engine holds the device token and talks to the
// account service; the UI only sees the signed-in profile, never a token.
import { useSettingsStore } from '@/stores/settingsStore'
import type { RuntimeConfigPayload } from './runtimeConfig'

// Credits travel as integer units: 1 积分 = 10,000 units.
export const UNITS_PER_CREDIT = 10_000

export interface AccountBalance {
  // Spendable balance (active grants minus debt); negative while in debt.
  units: number
  debt_units: number
}

export interface AccountUser {
  id: string
  // Null for accounts created through WeChat only.
  email: string | null
  display_name: string | null
  avatar_url: string | null
}

export interface AccountPlan {
  id: string
  name: string
  period_end: string | null
}

export interface AccountEntitlements {
  model_tiers: string[]
  rpm: number | null
  max_concurrency: number | null
  max_output_tokens: number | null
  features: Record<string, unknown>
}

export interface AccountDevice {
  id: string
  name: string
  created_at: string
}

export interface AccountEventPass {
  status: string | null
  starts_at: string | null
  ends_at: string | null
  // Older responses can supply the pass and its models before the balance.
  remaining_units: number | null
  allowed_models: string[]
}

export interface AccountMe {
  user: AccountUser
  plan: AccountPlan
  entitlements: AccountEntitlements
  balance: AccountBalance
  event_passes?: AccountEventPass[]
  // Absent means personal catalog. An empty event catalog must stay empty.
  event_model_ids?: string[]
  recommended_model: string | null
  device: AccountDevice | null
}

export interface EngineAccount {
  // False when the engine's host policy turns Mira accounts off.
  enabled: boolean
  signed_in: boolean
  account_base: string
  me: AccountMe | null
  // The cloud was unreachable and ``me`` comes from the engine's cache.
  stale: boolean
  error: string | null
}

export interface AccountLoginStart {
  flow_id: string
  user_code: string
  verification_uri: string
  verification_uri_complete: string
  interval: number
  expires_in: number
}

export type AccountLoginPollStatus = 'pending' | 'slow_down' | 'expired' | 'denied' | 'authorized'

export interface AccountLoginPoll {
  status: AccountLoginPollStatus
  account: EngineAccount | null
  // The engine switched the runtime to Mira AI because setup was required.
  runtime_switched: boolean
  runtime: RuntimeConfigPayload | null
}

export interface AccountUsageRow {
  requests: number
  prompt_tokens: number
  completion_tokens: number
  cached_tokens: number
  cost_units: number
}

export interface AccountUsage {
  speech?:{recent:Array<{id:string;created_at:string;duration_ms:number;cost_units:number;closed:boolean;device_name:string|null}>;totals:{requests:number;duration_ms:number;cost_units:number}};
  total_cost_units?:number;
  days: Array<AccountUsageRow & { date: string }>
  models: Array<AccountUsageRow & { model: string }>
  totals: AccountUsageRow
}

export interface AccountRedeemResult {
  kind: 'credits' | 'plan_days' | 'event'
  credits_units: number
  event?: AccountEventPass
  plan: (AccountPlan & { status: 'active' | 'scheduled' }) | null
  balance: AccountBalance | null
}

// An account route answered with an error. ``code`` is the contract's
// error code (invalid_code, already_redeemed, rate_limited, not_signed_in,
// ...), ``unsupported`` for engines without account routes, ``network`` when
// the engine could not be reached.
export class AccountApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'AccountApiError'
    this.status = status
    this.code = code
  }
}

function base(): string {
  return `${useSettingsStore.getState().apiUrl}/account`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function optionalNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// Error bodies are {error:{code,message}} from the account service; the
// engine may also answer {error:"text"}.
function readError(status: number, data: unknown): AccountApiError {
  const error = isRecord(data) ? data.error : null
  if (isRecord(error)) {
    const code = str(error.code) ?? `http_${status}`
    return new AccountApiError(status, code, str(error.message) ?? code)
  }
  if (status === 404 && !error) return new AccountApiError(status, 'unsupported', 'Mira accounts are not supported by this engine version.')
  const message = typeof error === 'string' && error ? error : `Request failed (${status})`
  return new AccountApiError(status, `http_${status}`, message)
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  let resp: Response
  try {
    resp = await fetch(`${base()}${path}`, init)
  } catch (err) {
    throw new AccountApiError(0, 'network', err instanceof Error ? err.message : String(err))
  }
  if (resp.status === 204) return null
  let data: unknown = null
  try {
    data = await resp.json()
  } catch {
    // Non-JSON bodies fall through to the status-based error.
  }
  if (!resp.ok) throw readError(resp.status, data)
  return data
}

function post(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

function sanitizeBalance(value: unknown): AccountBalance | null {
  if (!isRecord(value)) return null
  return { units: num(value.units), debt_units: Math.max(0, num(value.debt_units)) }
}

function modelIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && !!id.trim()))] : []
}

function sanitizeEventPass(value: Record<string, unknown>): AccountEventPass {
  const remaining = optionalNum(value.remaining_units)
  return {
    status: str(value.status),
    starts_at: str(value.starts_at ?? value.start_at ?? value.valid_from),
    ends_at: str(value.ends_at ?? value.end_at ?? value.expires_at ?? value.valid_until),
    remaining_units: remaining !== null && Number.isSafeInteger(remaining) ? Math.max(0, remaining) : null,
    allowed_models: modelIds(value.allowed_models),
  }
}

export function isActiveEventPass(pass: AccountEventPass, now = Date.now()): boolean {
  return pass.status === 'active' && pass.remaining_units !== 0
    && (!pass.starts_at || Date.parse(pass.starts_at) <= now)
    && (!pass.ends_at || Date.parse(pass.ends_at) > now)
}

function eventCatalog(ids: unknown, passes: AccountEventPass[] | undefined): string[] | undefined {
  if (Array.isArray(ids)) return modelIds(ids)
  // Older services return pass details but no scoped catalog.
  const active = passes?.filter((pass) => isActiveEventPass(pass))
  return active?.length ? [...new Set(active.flatMap((pass) => pass.allowed_models))] : undefined
}

function sanitizePlan(value: unknown): AccountPlan {
  const plan = isRecord(value) ? value : {}
  const id = str(plan.id) ?? 'free'
  return { id, name: str(plan.name) ?? id, period_end: str(plan.period_end) }
}

export function sanitizeMe(value: unknown): AccountMe | null {
  if (!isRecord(value) || !isRecord(value.user)) return null
  const user = value.user
  const entitlements = isRecord(value.entitlements) ? value.entitlements : {}
  const device = isRecord(value.device) ? value.device : null
  const passes = Array.isArray(value.event_passes) ? value.event_passes.filter(isRecord).map(sanitizeEventPass) : undefined
  const eventModels = eventCatalog(value.event_model_ids, passes)
  const recommended = str(value.recommended_model)
  return {
    user: {
      id: str(user.id) ?? '',
      email: str(user.email),
      display_name: str(user.display_name),
      avatar_url: str(user.avatar_url),
    },
    plan: sanitizePlan(value.plan),
    entitlements: {
      model_tiers: Array.isArray(entitlements.model_tiers) ? entitlements.model_tiers.filter((tier): tier is string => typeof tier === 'string') : [],
      rpm: optionalNum(entitlements.rpm),
      max_concurrency: optionalNum(entitlements.max_concurrency),
      max_output_tokens: optionalNum(entitlements.max_output_tokens),
      features: isRecord(entitlements.features) ? entitlements.features : {},
    },
    balance: sanitizeBalance(value.balance) ?? { units: 0, debt_units: 0 },
    ...(passes && { event_passes: passes }),
    ...(eventModels && { event_model_ids: eventModels }),
    recommended_model: eventModels && (!recommended || !eventModels.includes(recommended)) ? eventModels[0] ?? null : recommended,
    device: device ? { id: str(device.id) ?? '', name: str(device.name) ?? '', created_at: str(device.created_at) ?? '' } : null,
  }
}

export function sanitizeEngineAccount(value: unknown): EngineAccount {
  const record = isRecord(value) ? value : {}
  const me = sanitizeMe(record.me)
  return {
    enabled: record.enabled !== false,
    signed_in: record.signed_in === true && me !== null,
    account_base: (str(record.account_base) ?? 'https://account.mira-intelligence.com').replace(/\/+$/, ''),
    me,
    stale: record.stale === true,
    error: str(record.error),
  }
}

function sanitizeUsageRow(value: unknown): AccountUsageRow {
  const row = isRecord(value) ? value : {}
  return {
    requests: num(row.requests),
    prompt_tokens: num(row.prompt_tokens),
    completion_tokens: num(row.completion_tokens),
    cached_tokens: num(row.cached_tokens),
    cost_units: num(row.cost_units),
  }
}

export async function fetchAccount(options?: { refresh?: boolean }): Promise<EngineAccount> {
  return sanitizeEngineAccount(await request(options?.refresh ? '?refresh=1' : ''))
}

export async function startAccountLogin(): Promise<AccountLoginStart> {
  const data = await request('/login/start', post({}))
  const record = isRecord(data) ? data : {}
  const flowId = str(record.flow_id)
  const userCode = str(record.user_code)
  const uri = str(record.verification_uri_complete) ?? str(record.verification_uri)
  if (!flowId || !userCode || !uri) throw new AccountApiError(200, 'invalid_response', 'The engine returned an incomplete sign-in code.')
  return {
    flow_id: flowId,
    user_code: userCode,
    verification_uri: str(record.verification_uri) ?? uri,
    verification_uri_complete: uri,
    interval: Math.max(1, num(record.interval, 5)),
    expires_in: Math.max(1, num(record.expires_in, 600)),
  }
}

const POLL_STATUSES = new Set<AccountLoginPollStatus>(['pending', 'slow_down', 'expired', 'denied', 'authorized'])

export async function pollAccountLogin(flowId: string): Promise<AccountLoginPoll> {
  const data = await request('/login/poll', post({ flow_id: flowId }))
  const record = isRecord(data) ? data : {}
  const status = POLL_STATUSES.has(record.status as AccountLoginPollStatus) ? record.status as AccountLoginPollStatus : 'pending'
  const runtime = isRecord(record.runtime) && isRecord(record.runtime.runtime) && isRecord(record.runtime.providers)
    ? record.runtime as unknown as RuntimeConfigPayload
    : null
  return {
    status,
    account: isRecord(record.account) ? sanitizeEngineAccount(record.account) : null,
    runtime_switched: record.runtime_switched === true,
    runtime,
  }
}

export async function cancelAccountLogin(flowId: string): Promise<void> {
  await request('/login/cancel', post({ flow_id: flowId }))
}

export async function logoutAccount(): Promise<EngineAccount> {
  return sanitizeEngineAccount(await request('/logout', post({})))
}

export async function fetchAccountUsage(days = 30): Promise<AccountUsage> {
  const data = await request(`/usage?days=${encodeURIComponent(String(days))}`)
  const record = isRecord(data) ? data : {}
  const rows = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : [])
  return {
    days: rows(record.days).map((day) => ({ ...sanitizeUsageRow(day), date: str(day.date) ?? '' })),
    models: rows(record.models).map((model) => ({ ...sanitizeUsageRow(model), model: str(model.model) ?? '?' })),
    totals: sanitizeUsageRow(record.totals),
    ...(isRecord(record.speech) && isRecord(record.speech.totals) ? {speech:{recent:rows(record.speech.recent).map(v=>({id:str(v.id)??'',created_at:str(v.created_at)??'',duration_ms:num(v.duration_ms),cost_units:num(v.cost_units),closed:v.closed===true,device_name:str(v.device_name)})),totals:{requests:num(record.speech.totals.requests),duration_ms:num(record.speech.totals.duration_ms),cost_units:num(record.speech.totals.cost_units)}},total_cost_units:num(record.total_cost_units)}:{}),
  }
}

export async function redeemAccountCode(code: string): Promise<AccountRedeemResult> {
  const data = await request('/redeem', post({ code }))
  const record = isRecord(data) ? data : {}
  // Event redemption confirms the pass, not a change to regular credits.
  // The store refreshes the account immediately after a successful redeem.
  if (record.kind === 'event') {
    return {
      kind: 'event',
      ...(isRecord(record.event) && { event: sanitizeEventPass(record.event) }),
      credits_units: 0,
      plan: null,
      balance: null,
    }
  }
  const plan = isRecord(record.plan)
    ? { ...sanitizePlan(record.plan), status: record.plan.status === 'scheduled' ? 'scheduled' as const : 'active' as const }
    : null
  return {
    kind: record.kind === 'plan_days' ? record.kind : 'credits',
    credits_units: num(record.credits_units),
    plan,
    balance: sanitizeBalance(record.balance),
  }
}

export async function useMiraAIProvider(model?: string): Promise<RuntimeConfigPayload> {
  return await request('/use-mira-ai', post(model ? { model } : {})) as RuntimeConfigPayload
}

// ---------------------------------------------------------------------------
// Display helpers

// Credits with two decimals ("1,234.56"); a non-zero amount that would round
// to zero shows as "<0.01" (or ">-0.01" for a tiny debt).
export function formatCredits(units: number): string {
  if (!Number.isFinite(units) || units === 0) return '0.00'
  const cents = Math.round(Math.abs(units) / (UNITS_PER_CREDIT / 100))
  if (cents === 0) return units > 0 ? '<0.01' : '>-0.01'
  const formatted = (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return units < 0 ? `-${formatted}` : formatted
}

// Only http(s) pages are opened in the browser (account site, device page).
export function isWebUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

// The account site's dashboard ("Manage account").
export function accountSiteUrl(account: Pick<EngineAccount, 'account_base'>, path = '/'): string {
  return `${account.account_base.replace(/\/+$/, '')}${path}`
}

// Opens a web page in the system browser. In the desktop app window.open is
// routed to shell.openExternal by the main process (setWindowOpenHandler).
export function openAccountPage(url: string): boolean {
  if (!isWebUrl(url) || typeof window === 'undefined') return false
  window.open(url, '_blank', 'noopener,noreferrer')
  return true
}
