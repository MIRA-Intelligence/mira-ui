import { create } from 'zustand'
import { markProjectPrivate } from '@/services/api'
import { useSettingsStore } from '@/stores/settingsStore'

// Sessions the user made private. The engine keeps its own record and never
// lowers it; this copy lets the composer show the lock and send the flag.
// Session ids repeat across engines (local, remote), so each entry is scoped
// to the engine it was made on.
const PRIVATE_SESSIONS_KEY = 'mira:privacy:sessions'

export function privacyKey(sessionId: string, apiUrl = useSettingsStore.getState().apiUrl): string {
  return `${apiUrl}|${sessionId}`
}

function loadPrivateSessions(): Record<string, true> {
  try {
    const raw = localStorage.getItem(PRIVATE_SESSIONS_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed as Record<string, true> : {}
  } catch {
    return {}
  }
}

function savePrivateSessions(value: Record<string, true>) {
  try {
    localStorage.setItem(PRIVATE_SESSIONS_KEY, JSON.stringify(value))
  } catch {
    // The engine still remembers; only the lock icon is lost on reload.
  }
}

interface PrivacyState {
  privateSessions: Record<string, true>
  /** Sessions marked here whose engine does not enforce privacy (too old). */
  unsupported: Record<string, true>
  /** Make a chat or project private; false if the engine refused. There is no way back. */
  markPrivate: (sessionId: string, scope: 'project' | 'chat') => Promise<boolean>
  /** The engine reported this session as private (e.g. after a reload). */
  notePrivate: (sessionId: string) => void
  /** A turn of a session marked private here finished without the engine enforcing it. */
  noteUnsupported: (sessionId: string) => void
}

export const usePrivacyStore = create<PrivacyState>((set, get) => ({
  privateSessions: loadPrivateSessions(),
  unsupported: {},

  markPrivate: async (sessionId, scope) => {
    const apiUrl = useSettingsStore.getState().apiUrl
    if (scope === 'project') {
      // A project is private for all its conversations; only show the lock
      // once the engine has recorded it.
      try {
        await markProjectPrivate(sessionId)
      } catch {
        return false
      }
    }
    if (useSettingsStore.getState().apiUrl !== apiUrl) return false
    get().notePrivate(sessionId)
    return true
  },

  notePrivate: (sessionId) => {
    const key = privacyKey(sessionId)
    if (get().privateSessions[key] && !get().unsupported[key]) return
    set((s) => {
      const privateSessions: Record<string, true> = { ...s.privateSessions, [key]: true }
      savePrivateSessions(privateSessions)
      const unsupported = { ...s.unsupported }
      delete unsupported[key]
      return { privateSessions, unsupported }
    })
  },

  noteUnsupported: (sessionId) => {
    const key = privacyKey(sessionId)
    if (get().unsupported[key]) return
    set((s) => ({ unsupported: { ...s.unsupported, [key]: true } }))
  },
}))

export function isPrivateSession(sessionId: string | null | undefined): boolean {
  return Boolean(sessionId && usePrivacyStore.getState().privateSessions[privacyKey(sessionId)])
}
