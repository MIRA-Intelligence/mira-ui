import { useSettingsStore } from '@/stores/settingsStore'
import type { CustomAgentProfile } from '@/types'

export interface CustomProfile {
  id: CustomAgentProfile
  slug: string
  name: string
  description: string
  content: string
  path: string
  created_at: string
  updated_at: string
}

export interface ProfilesListPayload {
  builtin: string[]
  auto_profiles?: string[]
  auto_profile_scope?: 'session'
  builtin_descriptions?: Record<string, string>
  custom: CustomProfile[]
  templates: {
    zh: string
    en: string
  }
}

export interface SaveCustomProfileInput {
  name: string
  content: string
  description: string
  slug?: string
}

function getApiUrl(): string {
  return useSettingsStore.getState().apiUrl
}

async function readErrorMessage(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string; message?: string }
    return data.message || data.error || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

/** Returns null when connected to an older engine that predates `/api/profiles`. */
export async function fetchProfiles(): Promise<ProfilesListPayload | null> {
  const resp = await fetch(`${getApiUrl()}/profiles`)
  if (resp.status === 404) return null
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  return (await resp.json()) as ProfilesListPayload
}

export async function createCustomProfile(input: SaveCustomProfileInput): Promise<CustomProfile> {
  const resp = await fetch(`${getApiUrl()}/profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  const data = (await resp.json()) as { profile: CustomProfile }
  return data.profile
}

export async function updateCustomProfile(
  slug: string,
  input: Omit<SaveCustomProfileInput, 'slug'>,
): Promise<CustomProfile> {
  const resp = await fetch(`${getApiUrl()}/profiles/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  const data = (await resp.json()) as { profile: CustomProfile }
  return data.profile
}

export async function deleteCustomProfile(slug: string): Promise<{ ok: boolean; id: CustomAgentProfile }> {
  const resp = await fetch(`${getApiUrl()}/profiles/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
  })
  if (!resp.ok) throw new Error(await readErrorMessage(resp))
  return (await resp.json()) as { ok: boolean; id: CustomAgentProfile }
}
