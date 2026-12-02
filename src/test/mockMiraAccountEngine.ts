// In-memory engine implementing the Mira Account routes the desktop UI calls
// (mira-account docs/contract.md §5, under {apiUrl}/account), for tests. Use
// `engine.fetch` as a fetch implementation.
import type { AccountLoginPollStatus, AccountMe } from '@/services/account'
import type { RuntimeConfigPayload } from '@/services/runtimeConfig'

export interface MockAccountRequest {
  method: string
  path: string
  body: unknown
}

export interface MockMiraAccountEngineOptions {
  apiUrl?: string
  enabled?: boolean
  signedIn?: boolean
  // Statuses answered by successive polls; the last one repeats.
  pollScript?: AccountLoginPollStatus[]
  // The engine has no usable provider: sign-in switches to Mira AI.
  setupRequired?: boolean
  // Provider configured before sign-in (when setup is not required).
  provider?: string
}

export const MOCK_ACCOUNT_BASE = 'https://account.mira-intelligence.com'

export function mockMe(overrides: Partial<AccountMe> = {}): AccountMe {
  return {
    user: { id: 'u-1', email: 'ada@example.com', display_name: 'Ada', avatar_url: null },
    plan: { id: 'free', name: 'Free', period_end: null },
    entitlements: { model_tiers: ['free'], rpm: 20, max_concurrency: 2, max_output_tokens: 8192, features: {} },
    balance: { units: 50_000_000, debt_units: 0 },
    recommended_model: 'deepseek-v3.2',
    device: { id: 'd-1', name: "Ada's MacBook", created_at: '2026-12-03T00:00:00Z' },
    ...overrides,
  }
}

export function mockRuntimePayload(provider: string, model: string, setupRequired = false): RuntimeConfigPayload {
  return {
    projects_root: '/home/ada/.mira/workspace',
    config_path: '/home/ada/.mira/config.json',
    persisted: true,
    runtime: {
      workspace: '/home/ada/.mira/workspace',
      provider,
      model,
      reasoning_effort: null,
      temperature: null,
      max_tool_iterations: 40,
      auto_max_rounds: 8,
      restrict_to_workspace: false,
      setup_required: setupRequired,
      setup_code: setupRequired ? 'missing_runtime' : null,
    },
    providers: {
      mira_ai: {
        api_key_configured: false,
        api_key_preview: null,
        api_base: null,
        models: ['mira_ai/deepseek-v3.2'],
        configured: provider === 'mira_ai',
        enabled: true,
        display_name: 'Mira AI',
        api_key_required: false,
        api_base_required: false,
        default_api_base: 'https://api.mira-intelligence.com/v1',
        is_oauth: true,
        is_local: false,
        is_account: true,
        managed_by: 'account',
      },
    },
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function error(status: number, code: string, message = code): Response {
  return json(status, { error: { code, message } })
}

export class MockMiraAccountEngine {
  readonly apiUrl: string
  readonly requests: MockAccountRequest[] = []
  enabled: boolean
  signedIn: boolean
  me: AccountMe = mockMe()
  pollScript: AccountLoginPollStatus[]
  setupRequired: boolean
  provider: string
  stale = false
  flows = new Map<string, { userCode: string; polls: number; cancelled: boolean }>()
  redeemed = new Set<string>()
  private nextFlow = 1

  constructor(options: MockMiraAccountEngineOptions = {}) {
    this.apiUrl = options.apiUrl ?? 'http://127.0.0.1:18790/api'
    this.enabled = options.enabled ?? true
    this.signedIn = options.signedIn ?? false
    this.pollScript = options.pollScript ?? ['authorized']
    this.setupRequired = options.setupRequired ?? false
    this.provider = options.provider ?? 'deepseek'
  }

  account() {
    return {
      enabled: this.enabled,
      signed_in: this.signedIn,
      account_base: MOCK_ACCOUNT_BASE,
      me: this.signedIn ? this.me : null,
      stale: this.stale,
      error: null,
    }
  }

  calls(path: string): MockAccountRequest[] {
    return this.requests.filter((request) => request.path === path)
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
    const prefix = new URL(this.apiUrl).pathname
    const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname
    this.requests.push({ method, path: `${path}${url.search}`, body })
    return this.route(method, path, url.searchParams, body ?? {})
  }

  private route(method: string, path: string, query: URLSearchParams, body: Record<string, unknown>): Response {
    if (path === '/account' && method === 'GET') return json(200, this.account())
    if (!this.enabled && path.startsWith('/account/')) return error(403, 'accounts_disabled')
    if (path === '/account/login/start' && method === 'POST') {
      const flowId = `flow-${this.nextFlow++}`
      const userCode = `ABCD-EFG${this.nextFlow}`
      this.flows.set(flowId, { userCode, polls: 0, cancelled: false })
      return json(200, {
        flow_id: flowId,
        user_code: userCode,
        verification_uri: `${MOCK_ACCOUNT_BASE}/device`,
        verification_uri_complete: `${MOCK_ACCOUNT_BASE}/device?code=${userCode}`,
        interval: 5,
        expires_in: 600,
      })
    }
    if (path === '/account/login/poll' && method === 'POST') {
      const flow = this.flows.get(String(body.flow_id))
      if (!flow || flow.cancelled) return error(404, 'unknown_flow')
      const status = this.pollScript[Math.min(flow.polls, this.pollScript.length - 1)]
      flow.polls += 1
      if (status !== 'authorized') return json(200, { status, account: null, runtime_switched: false, runtime: null })
      this.signedIn = true
      const switched = this.setupRequired
      if (switched) {
        this.setupRequired = false
        this.provider = 'mira_ai'
      }
      return json(200, {
        status,
        account: this.account(),
        runtime_switched: switched,
        runtime: switched ? mockRuntimePayload('mira_ai', `mira_ai/${this.me.recommended_model}`) : null,
      })
    }
    if (path === '/account/login/cancel' && method === 'POST') {
      const flow = this.flows.get(String(body.flow_id))
      if (flow) flow.cancelled = true
      return new Response(null, { status: 204 })
    }
    if (path === '/account/logout' && method === 'POST') {
      this.signedIn = false
      return json(200, this.account())
    }
    if (!this.signedIn) return error(409, 'not_signed_in', 'Sign in to Mira first.')
    if (path === '/account/usage' && method === 'GET') {
      const row = { requests: 12, prompt_tokens: 1000, completion_tokens: 500, cached_tokens: 0, cost_units: 12_345 }
      return json(200, {
        days: [{ date: '2026-12-01', ...row }, { date: '2026-12-02', ...row, requests: 3, cost_units: 4_000 }],
        models: [{ model: 'deepseek-v3.2', ...row }],
        totals: { ...row, requests: 15, cost_units: 16_345 },
        days_requested: Number(query.get('days')),
      })
    }
    if (path === '/account/redeem' && method === 'POST') {
      const code = String(body.code)
      if (code === 'MIRA-SLOW') return error(429, 'rate_limited', 'Too many attempts')
      if (this.redeemed.has(code)) return error(409, 'already_redeemed', 'Already redeemed')
      if (code === 'MIRA-GOOD') {
        this.redeemed.add(code)
        this.me = { ...this.me, balance: { units: this.me.balance.units + 1_000_000, debt_units: 0 } }
        return json(200, { kind: 'credits', credits_units: 1_000_000, plan: null, balance: this.me.balance })
      }
      if (code === 'MIRA-PRO') {
        this.redeemed.add(code)
        const plan = { id: 'pro', name: 'Pro', period_end: '2027-01-02T00:00:00Z' }
        this.me = { ...this.me, plan }
        return json(200, { kind: 'plan_days', credits_units: 0, plan: { ...plan, status: 'active' }, balance: this.me.balance })
      }
      return error(400, 'invalid_code', 'Invalid code')
    }
    if (path === '/account/use-mira-ai' && method === 'POST') {
      this.provider = 'mira_ai'
      this.setupRequired = false
      return json(200, mockRuntimePayload('mira_ai', `mira_ai/${typeof body.model === 'string' ? body.model : this.me.recommended_model}`))
    }
    return error(404, 'not_found')
  }
}
