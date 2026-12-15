import { useEffect } from 'react'
import { useAccountStore, usesMiraAI } from '@/stores/accountStore'
import { useAgentStore } from '@/stores/agentStore'
import { useSettingsStore } from '@/stores/settingsStore'

// A turn settles its cost a moment after it finishes; refresh once a burst of
// turns (several sessions, a workflow) has gone quiet.
export const ACCOUNT_TURN_REFRESH_DELAY_MS = 2_000
// Coming back to the app refreshes the balance at most once a minute.
export const ACCOUNT_FOCUS_REFRESH_INTERVAL_MS = 60_000

type TurnEnds = ReturnType<typeof useAgentStore.getState>['lastTurnEndBySession']

function turnFinished(next: TurnEnds, previous: TurnEnds): boolean {
  if (next === previous) return false
  return Object.entries(next).some(([session, end]) => previous[session] !== end)
}

// Keeps the Mira account (sign-in state, balance) current: loaded whenever
// the engine answers, refreshed after Mira AI turns and when the app regains
// focus. Not used in Team server mode.
export function useAccountSync() {
  const deploymentMode = useSettingsStore((s) => s.deploymentMode)
  const apiUrl = useSettingsStore((s) => s.apiUrl)
  const engineStatus = useSettingsStore((s) => s.engineStatus)
  const active = deploymentMode !== 'teamServer'
  // setup_required still means the engine answered /api/config.
  const reachable = engineStatus === 'compatible' || engineStatus === 'setup_required'

  // Another engine has its own account.
  useEffect(() => {
    useAccountStore.getState().reset()
  }, [apiUrl, deploymentMode])

  useEffect(() => {
    if (active && reachable) void useAccountStore.getState().refresh()
  }, [active, reachable, apiUrl])

  useEffect(() => {
    if (!active) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const unsubscribe = useAgentStore.subscribe((state, previous) => {
      if (!turnFinished(state.lastTurnEndBySession, previous.lastTurnEndBySession)) return
      if (useAccountStore.getState().phase !== 'signedIn') return
      if (!usesMiraAI(useSettingsStore.getState().runtimeConfig)) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        void useAccountStore.getState().refresh({ force: true })
      }, ACCOUNT_TURN_REFRESH_DELAY_MS)
    })
    return () => {
      unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [active])

  useEffect(() => {
    if (!active) return
    let attemptedAt = 0
    const onFocus = () => {
      const account = useAccountStore.getState()
      if (account.phase !== 'signedIn' && account.phase !== 'signedOut') return
      if (Date.now() - Math.max(account.refreshedAt, attemptedAt) < ACCOUNT_FOCUS_REFRESH_INTERVAL_MS) return
      attemptedAt = Date.now()
      void account.refresh({ force: true })
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [active])
}
