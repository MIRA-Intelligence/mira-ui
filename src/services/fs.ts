import { useSettingsStore } from '@/stores/settingsStore'
import type { FsListing, FsRoot } from '@/types'

export type { FsEntry, FsListing, FsRoot } from '@/types'

function baseUrl(): string {
  return useSettingsStore.getState().apiUrl
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init)
  if (!resp.ok) {
    let message = `HTTP ${resp.status}`
    try {
      const data = await resp.json()
      if (typeof data?.error === 'string' && data.error) message = data.error
    } catch {
      // keep the status-based message
    }
    throw new Error(message)
  }
  return (await resp.json()) as T
}

/**
 * One directory under `root`. A relative `path` resolves against the root; an
 * absolute path must still live inside it (the engine refuses anything else).
 */
export async function listDirectory(params: {
  root: FsRoot
  path?: string
  showHidden?: boolean
  limit?: number
}): Promise<FsListing> {
  const query = new URLSearchParams({ root: params.root })
  if (params.path) query.set('path', params.path)
  if (params.showHidden) query.set('show_hidden', '1')
  if (params.limit != null) query.set('limit', String(params.limit))
  return request<FsListing>(`${baseUrl()}/fs/list?${query.toString()}`)
}

/** Create one visible directory inside `path`. The name must be a single segment. */
export async function createDirectory(params: {
  root: FsRoot
  path: string
  name: string
}): Promise<{ path: string }> {
  return request<{ path: string }>(`${baseUrl()}/fs/mkdir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ root: params.root, path: params.path, name: params.name }),
  })
}
