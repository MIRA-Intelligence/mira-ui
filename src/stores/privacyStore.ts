import { create } from 'zustand'
import { markProjectPrivate } from '@/services/api'

// Sessions the user made private. The engine keeps its own record and never
// lowers it; this copy lets the composer show the lock and send the flag.
const PRIVATE_SESSIONS_KEY = 'mira:privacy:sessions'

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
  /** Make a chat or project private. There is no way back. */
  markPrivate: (sessionId: string, scope: 'project' | 'chat') => void
  /** The engine reported this session as private (e.g. after a reload). */
  notePrivate: (sessionId: string) => void
}

export const usePrivacyStore = create<PrivacyState>((set, get) => ({
  privateSessions: loadPrivateSessions(),

  markPrivate: (sessionId, scope) => {
    get().notePrivate(sessionId)
    // A project is private for all its conversations; the flag on each
    // message covers the time until the engine has saved it.
    if (scope === 'project') void markProjectPrivate(sessionId).catch(() => undefined)
  },

  notePrivate: (sessionId) => {
    if (get().privateSessions[sessionId]) return
    set((s) => {
      const privateSessions: Record<string, true> = { ...s.privateSessions, [sessionId]: true }
      savePrivateSessions(privateSessions)
      return { privateSessions }
    })
  },
}))

export function isPrivateSession(sessionId: string | null | undefined): boolean {
  return Boolean(sessionId && usePrivacyStore.getState().privateSessions[sessionId])
}
