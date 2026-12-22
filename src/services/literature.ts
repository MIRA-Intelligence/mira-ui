import { useEffect, useState } from 'react'
import { useSettingsStore } from '@/stores/settingsStore'
import type { LiteratureSource } from '@/types'

export const BUILTIN_SOURCES: { key: LiteratureSource; label: string }[] = [
  { key: 'pubmed', label: 'PubMed' },
  { key: 'google_scholar', label: 'Google Scholar' },
  { key: 'arxiv', label: 'arXiv' },
  { key: 'semantic_scholar', label: 'Semantic Scholar' },
  { key: 'crossref', label: 'Crossref' },
  { key: 'europe_pmc', label: 'Europe PMC' },
]

export type SourceKind = 'web' | 'wos' | 'scopus' | 'mcp'
export interface CustomSource {
  key: `custom_${string}`
  label: string
  kind: SourceKind
  domain?: string
  tool?: string
}
interface Catalog {
  sources: CustomSource[]
  tools: { tool: string; server: string; original: string; field: string }[]
  changed?: CustomSource['key']
}
const changedEvent = 'mira-literature-sources-changed'

async function request(base: string, path: string, init: RequestInit): Promise<Catalog> {
  const res = await fetch(`${base}/workflow/v1/literature/sources${path}`, init)
  const data = await res.json()
  if (!res.ok || !Array.isArray(data?.sources) || !Array.isArray(data?.tools)) {
    throw new Error(data?.error || 'unavailable')
  }
  return data
}

export async function saveSource(base: string, key: string | undefined, input: Record<string, string> | null) {
  const result = await request(base, key ? '/' + encodeURIComponent(key) : '', {
    method: !input ? 'DELETE' : key ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: input ? JSON.stringify(input) : undefined,
  })
  window.dispatchEvent(new CustomEvent(changedEvent, { detail: { base, result } }))
  return result.changed
}

export function useLiteratureCatalog(active = true) {
  const base = useSettingsStore((s) => s.apiUrl)
  const [version, setVersion] = useState(0)
  const [catalog, setCatalog] = useState<Catalog>({ sources: [], tools: [] })
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!active) return
    const reload = (e: Event) => {
      const detail = (e as CustomEvent<{ base: string; result: Catalog }>).detail
      if (detail.base === base) {
        setCatalog(detail.result)
        setFailed(false)
        setVersion((n) => n + 1)
      }
    }
    window.addEventListener(changedEvent, reload)
    return () => window.removeEventListener(changedEvent, reload)
  }, [active, base])
  useEffect(() => {
    setCatalog({ sources: [], tools: [] })
    setFailed(false)
  }, [base])
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    request(base, '', { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) {
        setCatalog(value)
        setFailed(false)
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [active, base, version])
  return { ...catalog, base, failed, reload: () => setVersion((n) => n + 1) }
}

export function sourceName(key: string, custom?: Record<string, { label: string }>) {
  return BUILTIN_SOURCES.find((s) => s.key === key)?.label ?? custom?.[key]?.label ?? key
}
