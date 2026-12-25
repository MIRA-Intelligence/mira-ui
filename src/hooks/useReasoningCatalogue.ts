import { useEffect } from 'react'
import { useConnectedEngine } from './useConnectedEngine'
import { fetchProviderModels, fetchRuntimeConfig, mergeReasoning } from '@/services/runtimeConfig'
import { useAgentStore } from '@/stores/agentStore'
import { useSettingsStore } from '@/stores/settingsStore'

export function useReasoningCatalogue() {
  const engine = useConnectedEngine()?.engine
  const connected = useAgentStore(s => s.connected)
  const config = useSettingsStore(s => s.runtimeConfig)
  const catalogue = config?.scope === 'team' ? undefined : config?.runtime.reasoning_catalogue
  const name = catalogue?.provider
  const base = name && config?.providers[name]?.api_base
  const expires = catalogue?.expires_at
  const model = config?.runtime.model
  const source = config?.scope === 'team' ? undefined : config?.runtime.reasoning_effort_source

  useEffect(() => {
    if (!connected || !engine || (!name && !source)) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const current = () => active && !engine.signal.aborted
    const refresh = async (fetchModels: boolean) => {
      try {
        if (fetchModels && name) await fetchProviderModels(name, engine)
        if (!current()) return
        const fresh = await fetchRuntimeConfig(engine.apiUrl, engine.signal)
        if (!current()) return
        const state = useSettingsStore.getState()
        const updated = mergeReasoning(state.runtimeConfig, fresh)
        if (updated !== state.runtimeConfig) state.setRuntimeConfig(updated)
      } catch {
        // Keep offline matching available and avoid retrying on every message.
        if (fetchModels && current()) timer = setTimeout(() => void refresh(true), 15 * 60_000)
      }
    }
    // The engine checks cache freshness again, including after waking from sleep.
    if (name && expires !== undefined) {
      timer = setTimeout(() => void refresh(true), Math.max(0, expires * 1000 - Date.now() + 1000))
    }
    const restore = source === 'rejected' ? setTimeout(() => void refresh(false), 3600_000) : undefined
    const unsubscribe = useAgentStore.subscribe((state, prev) => {
      if (state.lastTurnEndBySession === prev.lastTurnEndBySession) return
      if (Object.entries(state.lastTurnEndBySession).some(([id, end]) =>
        end?.stopReason === 'error' && end !== prev.lastTurnEndBySession[id])) void refresh(false)
    })
    return () => { active = false; clearTimeout(timer); clearTimeout(restore); unsubscribe() }
  }, [connected, engine, name, base, model, expires, source])
}
