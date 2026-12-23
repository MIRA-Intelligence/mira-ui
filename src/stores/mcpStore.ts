import { create } from 'zustand'

import {
  fetchMcpOverview,
  installCustomMcp,
  installMcpFromCatalog,
  testMcpServer,
  uninstallMcpServer,
  updateMcpServer,
  type McpCatalogEntry,
  type McpCustomServer,
  type McpOverview,
  type McpServer,
  type McpServerPatch,
  type McpTestProgress,
  type McpTestResult,
} from '@/services/mcp'

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

interface McpState {
  servers: McpServer[]
  catalog: McpCatalogEntry[]
  locked: boolean
  loaded: boolean
  error: string | null
  /** Server or catalog id with a request in flight. */
  busy: string | null
  tests: Record<string, McpTestResult | 'running' | 'cancelled'>
  testLogs: Record<string, { started: number; events: McpTestProgress[] }>
  clearTests: () => void
  cancelTest: (name: string) => void
  clearError: () => void
  load: (signal: AbortSignal) => Promise<void>
  install: (catalogId: string, inputs: Record<string, string>) => Promise<boolean>
  installCustom: (name: string, config: McpCustomServer) => Promise<boolean>
  update: (name: string, patch: McpServerPatch) => Promise<boolean>
  uninstall: (name: string) => Promise<boolean>
  test: (name: string) => Promise<void>
  /** Take over the result of a finished bundle install job. */
  adoptInstalled: (overview: McpOverview, name: string, test: McpTestResult | null) => void
}

export const useMcpStore = create<McpState>((set) => {
  const active = new Map<string, AbortController>()
  const clearTest = (name: string) => {
    active.get(name)?.abort()
    active.delete(name)
    set((s) => {
      const { [name]: _removed, ...tests } = s.tests
      const { [name]: _log, ...testLogs } = s.testLogs
      return { tests, testLogs }
    })
  }

  let overviewVersion = 0

  // Every mutation answers with the full overview, so the page never refetches.
  const mutate = async (key: string, fn: () => Promise<McpOverview>): Promise<boolean> => {
    set({ busy: key, error: null })
    try {
      const overview = await fn()
      overviewVersion++
      set({ ...overview, loaded: true, busy: null })
      return true
    } catch (err) {
      set({ busy: null, error: message(err) })
      return false
    }
  }

  return {
    servers: [],
    catalog: [],
    locked: false,
    loaded: false,
    error: null,
    busy: null,
    tests: {},
    testLogs: {},
    cancelTest: (name) => {
      const controller = active.get(name)
      if (!controller) return
      active.delete(name)
      controller.abort()
      set((s) => ({ tests: { ...s.tests, [name]: 'cancelled' } }))
    },
    clearTests: () => {
      for (const controller of active.values()) controller.abort()
      active.clear()
      set({ tests: {}, testLogs: {} })
    },
    clearError: () => set({ error: null }),

    load: async (signal) => {
      const version = ++overviewVersion
      try {
        const overview = await fetchMcpOverview(signal)
        if (signal.aborted || version !== overviewVersion) return
        set({ ...overview, loaded: true, error: null })
      } catch (err) {
        if (signal.aborted || version !== overviewVersion) return
        set({ loaded: true, error: message(err) })
      }
    },

    install: (catalogId, inputs) => mutate(catalogId, () => installMcpFromCatalog(catalogId, inputs)),
    installCustom: (name, config) => mutate(name, () => installCustomMcp(name, config)),
    update: async (name, patch) => {
      const ok = await mutate(name, () => updateMcpServer(name, patch))
      if (ok) clearTest(name)
      return ok
    },
    uninstall: async (name) => {
      const ok = await mutate(name, () => uninstallMcpServer(name))
      if (ok) clearTest(name)
      return ok
    },

    adoptInstalled: (overview, name, test) => {
      overviewVersion++
      set((s) => ({ ...overview, loaded: true, error: null, tests: test ? { ...s.tests, [name]: test } : s.tests }))
    },

    test: async (name) => {
      if (active.has(name)) return
      const controller = new AbortController()
      active.set(name, controller)
      set((s) => ({
        tests: { ...s.tests, [name]: 'running' },
        testLogs: { ...s.testLogs, [name]: { started: Date.now(), events: [] } },
      }))
      const onProgress = (event: McpTestProgress) => {
        if (active.get(name) !== controller) return
        set((s) => {
          const log = s.testLogs[name]
          const events = [...log.events.slice(-99), event]
          return { testLogs: { ...s.testLogs, [name]: { ...log, events } } }
        })
      }
      let result: McpTestResult
      try {
        result = await testMcpServer(name, onProgress, controller.signal)
      } catch (err) {
        result = { ok: false, tools: [], error: message(err) }
      }
      if (active.get(name) !== controller) return
      active.delete(name)
      set((s) => ({ tests: { ...s.tests, [name]: result } }))
    },
  }
})
