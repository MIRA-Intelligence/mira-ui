import { create } from 'zustand'
import {
  AccountApiError,
  cancelAccountLogin,
  fetchAccount,
  logoutAccount,
  openAccountPage,
  pollAccountLogin,
  redeemAccountCode,
  startAccountLogin,
  useMiraAIProvider,
  type AccountLoginPoll,
  type AccountRedeemResult,
  type EngineAccount,
} from '@/services/account'
import { refreshEngineStatus } from '@/services/engine'
import type { RuntimeConfigPayload, RuntimeSetupCode } from '@/services/runtimeConfig'
import { useSettingsStore, type DeploymentMode, type EngineStatus } from './settingsStore'

// Mira Account sign-in state for the renderer. Holds no tokens: the engine
// keeps the device token and answers /api/account with the profile only.

export const MIRA_AI_PROVIDER = 'mira_ai'

// unknown: not loaded yet (or the engine is unreachable); disabled: the host
// policy turns accounts off, or the engine predates them.
export type AccountPhase = 'unknown' | 'signedOut' | 'signedIn' | 'disabled'

export type AccountLoginStatus = 'starting' | 'pending' | 'slow_down' | 'expired' | 'denied' | 'authorized' | 'error'

export interface AccountLoginFlow {
  flow_id: string | null
  user_code: string | null
  verification_uri_complete: string | null
  // Wall-clock ms when the code expires.
  expires_at: number | null
  // Seconds between polls; slow_down adds 5.
  interval: number
  status: AccountLoginStatus
  // Why the flow failed (status 'error'), or the last transient poll error.
  error: string | null
}

// The sign-in modal: 'onboarding' offers Mira sign-in or an own API key
// (first run); 'signIn' goes straight to the code.
export type AccountDialog = 'onboarding' | 'signIn'

export type AccountRedeemOutcome =
  | { ok: true; result: AccountRedeemResult }
  | { ok: false; code: string; message: string }

interface AccountState {
  phase: AccountPhase
  account: EngineAccount | null
  // Why the last refresh failed (engine unreachable) or the engine's own
  // account error (cloud unreachable).
  error: string | null
  // Why the last sign-out or switch to Mira AI failed.
  actionError: string | null
  // Wall-clock ms of the last successful refresh (0 = never).
  refreshedAt: number
  login: AccountLoginFlow | null
  // Signed in while another provider is the primary: offer Mira AI.
  switchOffer: boolean
  dialog: AccountDialog | null
  // The first-run onboarding was closed; not offered again this session.
  onboardingDismissed: boolean
  redeemOpen: boolean

  refresh: (options?: { force?: boolean }) => Promise<void>
  startLogin: () => Promise<void>
  cancelLogin: () => Promise<void>
  reopenBrowser: () => void
  logout: () => Promise<boolean>
  redeem: (code: string) => Promise<AccountRedeemOutcome>
  useMiraAI: (model?: string) => Promise<boolean>
  openDialog: (dialog: AccountDialog) => void
  // Opens the sign-in modal and asks for a code right away.
  openSignIn: () => void
  closeDialog: () => void
  openRedeem: () => void
  closeRedeem: () => void
  dismissSwitchOffer: () => void
  reset: () => void
}

const initial = {
  phase: 'unknown' as AccountPhase,
  account: null,
  error: null,
  actionError: null,
  refreshedAt: 0,
  login: null,
  switchOffer: false,
  dialog: null,
  redeemOpen: false,
}

const SLOW_DOWN_STEP_SECONDS = 5

let pollTimer: ReturnType<typeof setTimeout> | null = null
// Single-flight for plain refreshes; forced ones always go out.
let refreshing: Promise<void> | null = null
// Bumped by reset() so answers from the previous engine are dropped.
let generation = 0

function stopPolling(): void {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function accountPhaseOf(account: EngineAccount): AccountPhase {
  if (!account.enabled) return 'disabled'
  return account.signed_in ? 'signedIn' : 'signedOut'
}

// Whether a runtime config routes any model call through Mira AI.
export function usesMiraAI(config: RuntimeConfigPayload | null | undefined): boolean {
  const runtime = config?.runtime
  if (!runtime) return false
  const providers = [runtime.provider, runtime.supervisor_provider, runtime.student_provider, runtime.critic_provider]
  return providers.includes(MIRA_AI_PROVIDER) || runtime.model?.startsWith(`${MIRA_AI_PROVIDER}/`) === true
}

// First run: the engine has no usable provider yet. Offered once per session
// while accounts are available; never in Team server mode (Mira Server
// manages the providers there).
export function shouldOfferOnboarding(input: {
  deploymentMode: DeploymentMode
  engineStatus: EngineStatus
  setupCode: RuntimeSetupCode | null
  phase: AccountPhase
  dismissed: boolean
}): boolean {
  if (input.dismissed || input.deploymentMode === 'teamServer') return false
  if (input.engineStatus !== 'setup_required') return false
  if (input.setupCode !== 'missing_runtime' && input.setupCode !== 'missing_api_key') return false
  return input.phase === 'signedOut' || input.phase === 'signedIn'
}

export const useAccountStore = create<AccountState>((set, get) => {
  const setLogin = (patch: Partial<AccountLoginFlow>) => set((state) => (
    state.login ? { login: { ...state.login, ...patch } } : state
  ))

  const isCurrentFlow = (flowId: string) => get().login?.flow_id === flowId

  const schedulePoll = (flowId: string, seconds: number) => {
    stopPolling()
    pollTimer = setTimeout(() => {
      pollTimer = null
      void poll(flowId)
    }, seconds * 1000)
  }

  const adopt = (account: EngineAccount) => set({
    account,
    phase: accountPhaseOf(account),
    error: account.error,
    refreshedAt: Date.now(),
  })

  const authorized = async (result: AccountLoginPoll) => {
    setLogin({ status: 'authorized', error: null })
    let account = result.account
    if (!account) {
      try { account = await fetchAccount({ refresh: true }) } catch { account = null }
    }
    if (account) adopt(account)
    const settings = useSettingsStore.getState()
    if (result.runtime) {
      // Setup was required and the engine switched to Mira AI: probe again so
      // the WebSocket connects.
      settings.setRuntimeConfig(result.runtime)
      try { await refreshEngineStatus() } catch { /* the banner keeps the probe result */ }
    }
    const runtime = result.runtime ?? useSettingsStore.getState().runtimeConfig
    set({ switchOffer: get().phase === 'signedIn' && !result.runtime_switched && !usesMiraAI(runtime) })
  }

  const poll = async (flowId: string) => {
    const flow = get().login
    if (!flow || flow.flow_id !== flowId) return
    if (flow.expires_at !== null && Date.now() >= flow.expires_at) {
      setLogin({ status: 'expired' })
      void cancelAccountLogin(flowId).catch(() => {})
      return
    }
    let result: AccountLoginPoll
    try {
      result = await pollAccountLogin(flowId)
    } catch (err) {
      if (!isCurrentFlow(flowId)) return
      // The engine no longer knows this flow; anything else is retried.
      if (err instanceof AccountApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
        setLogin({ status: 'error', error: message(err) })
        return
      }
      setLogin({ error: message(err) })
      schedulePoll(flowId, get().login?.interval ?? SLOW_DOWN_STEP_SECONDS)
      return
    }
    if (!isCurrentFlow(flowId)) return
    switch (result.status) {
      case 'pending':
        setLogin({ status: 'pending', error: null })
        schedulePoll(flowId, get().login?.interval ?? SLOW_DOWN_STEP_SECONDS)
        return
      case 'slow_down': {
        const interval = (get().login?.interval ?? 0) + SLOW_DOWN_STEP_SECONDS
        setLogin({ status: 'slow_down', interval, error: null })
        schedulePoll(flowId, interval)
        return
      }
      case 'expired':
      case 'denied':
        setLogin({ status: result.status })
        return
      case 'authorized':
        await authorized(result)
    }
  }

  return {
    ...initial,
    onboardingDismissed: false,

    refresh: (options) => {
      if (useSettingsStore.getState().deploymentMode === 'teamServer') return Promise.resolve()
      if (refreshing && !options?.force) return refreshing
      const token = generation
      const pending = (async () => {
        try {
          const account = await fetchAccount({ refresh: options?.force })
          if (token === generation) adopt(account)
        } catch (err) {
          if (token !== generation) return
          if (err instanceof AccountApiError && err.code === 'unsupported') set({ phase: 'disabled', account: null, error: null })
          else set({ error: message(err) })
        }
      })()
      const tracked = pending.finally(() => { if (refreshing === tracked) refreshing = null })
      refreshing = tracked
      return tracked
    },

    startLogin: async () => {
      const current = get().login
      // A code that is still being confirmed is kept (opening the dialog again
      // must not invalidate what the browser shows).
      if (current && (current.status === 'starting'
        || ((current.status === 'pending' || current.status === 'slow_down')
          && (current.expires_at === null || Date.now() < current.expires_at)))) return
      stopPolling()
      const token = generation
      set({
        actionError: null,
        login: { flow_id: null, user_code: null, verification_uri_complete: null, expires_at: null, interval: SLOW_DOWN_STEP_SECONDS, status: 'starting', error: null },
      })
      try {
        const start = await startAccountLogin()
        if (token !== generation || get().login?.status !== 'starting') {
          void cancelAccountLogin(start.flow_id).catch(() => {})
          return
        }
        set({
          login: {
            flow_id: start.flow_id,
            user_code: start.user_code,
            verification_uri_complete: start.verification_uri_complete,
            expires_at: Date.now() + start.expires_in * 1000,
            interval: start.interval,
            status: 'pending',
            error: null,
          },
        })
        openAccountPage(start.verification_uri_complete)
        schedulePoll(start.flow_id, start.interval)
      } catch (err) {
        if (token === generation) setLogin({ status: 'error', error: message(err) })
      }
    },

    cancelLogin: async () => {
      const flowId = get().login?.flow_id
      stopPolling()
      set({ login: null })
      if (flowId) await cancelAccountLogin(flowId).catch(() => {})
    },

    reopenBrowser: () => {
      const uri = get().login?.verification_uri_complete
      if (uri) openAccountPage(uri)
    },

    logout: async () => {
      const wasMiraAI = usesMiraAI(useSettingsStore.getState().runtimeConfig)
      try {
        const account = await logoutAccount()
        stopPolling()
        adopt(account)
        // An explicit sign-out does not bring the first-run dialog back.
        set({ login: null, switchOffer: false, onboardingDismissed: true, actionError: null })
      } catch (err) {
        set({ actionError: message(err) })
        return false
      }
      // Mira AI is no longer configured: let the engine say so.
      if (wasMiraAI) await refreshEngineStatus().catch(() => {})
      return true
    },

    redeem: async (code) => {
      try {
        const result = await redeemAccountCode(code.trim())
        const account = get().account
        if (account?.me) {
          const plan = result.plan && result.plan.status === 'active'
            ? { id: result.plan.id, name: result.plan.name, period_end: result.plan.period_end }
            : account.me.plan
          set({ account: { ...account, me: { ...account.me, balance: result.balance ?? account.me.balance, plan } } })
        }
        void get().refresh({ force: true })
        return { ok: true, result }
      } catch (err) {
        if (err instanceof AccountApiError) return { ok: false, code: err.code, message: err.message }
        return { ok: false, code: 'unknown', message: message(err) }
      }
    },

    useMiraAI: async (model) => {
      try {
        const payload = await useMiraAIProvider(model)
        useSettingsStore.getState().setRuntimeConfig(payload)
        set({ switchOffer: false, actionError: null })
      } catch (err) {
        set({ actionError: message(err) })
        return false
      }
      if (useSettingsStore.getState().engineStatus !== 'compatible') await refreshEngineStatus().catch(() => {})
      return true
    },

    // A finished sign-in (e.g. from Settings) is not shown again.
    openDialog: (dialog) => set((state) => ({ dialog, login: state.login?.status === 'authorized' ? null : state.login })),
    openSignIn: () => {
      set({ dialog: 'signIn' })
      void get().startLogin()
    },
    closeDialog: () => {
      const { dialog, login } = get()
      // Closing while a code is shown gives it up; a finished flow is cleared.
      if (login && login.status !== 'authorized') void get().cancelLogin()
      else if (login) set({ login: null })
      set({ dialog: null, ...(dialog === 'onboarding' ? { onboardingDismissed: true } : {}) })
    },
    openRedeem: () => set({ redeemOpen: true }),
    closeRedeem: () => set({ redeemOpen: false }),
    dismissSwitchOffer: () => set({ switchOffer: false }),
    reset: () => {
      stopPolling()
      generation += 1
      refreshing = null
      set({ ...initial })
    },
  }
})
