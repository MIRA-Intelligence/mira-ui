import { useSyncExternalStore } from 'react'
import type { AppMode } from '@/types'
import { useAccountStore } from './accountStore'
import { useChatStore } from './chatStore'
import { engineProfileKey, useSettingsStore } from './settingsStore'
import { useUiStore } from './uiStore'
import { useTeamServerStore } from './teamServerStore'

// Keep unsent text out of the chat index, history, diagnostics and gateway.
// A structured key also separates a project named "p:run:r" from run r in p.
const PREFIX = 'mira:composer:v1:'
const fallback = new Map<string, string>()
const listeners = new Set<(key: string, value: string, focus: boolean) => void>()

export function draftScope() {
  const { deploymentMode, apiUrl, sshHost, workspacePath } = useSettingsStore.getState()
  const account = useAccountStore.getState()
  const owner = deploymentMode === 'teamServer'
    ? useTeamServerStore.getState().user?.name
    : account.phase === 'signedIn' ? [account.account?.account_base, account.account?.me?.user?.id]
      : account.phase === 'unknown' ? 'pending' : null
  // Local ports (including SSH tunnels) can change on each launch.
  return JSON.stringify([engineProfileKey(deploymentMode, apiUrl, sshHost), useChatStore.getState().workspaceKey || workspacePath?.trim(), owner])
}

function subscribeScope(notify: () => void) {
  const unsubscribe = [useSettingsStore, useChatStore, useAccountStore, useTeamServerStore]
    .map(store => store.subscribe(notify))
  return () => unsubscribe.forEach(stop => stop())
}

export function useDraftScope() {
  return useSyncExternalStore(subscribeScope, draftScope)
}

function sessionPrefix(scope: string, mode: AppMode, id: string) {
  return PREFIX + JSON.stringify([scope, mode, id]) + ':'
}

export function draftKey(scope: string, mode: AppMode, id: string, runId?: string | null) {
  return sessionPrefix(scope, mode, id) + JSON.stringify(runId ?? null)
}

export function readDraft(key: string | null): string {
  if (!key) return ''
  const cached = fallback.get(key)
  if (cached !== undefined) return cached
  try { return localStorage.getItem(key) ?? '' } catch { return '' }
}

export function writeDraft(key: string | null, value: string, focus = false) {
  if (!key) return
  // Write only this conversation, synchronously. Closing immediately after the
  // last keystroke must not depend on an unload handler or a pending timer.
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
    fallback.delete(key)
  } catch {
    // Storage disabled or full. Never revive an earlier saved version.
    if (value && !fallback.has(key)) {
      const zh = useSettingsStore.getState().language === 'zh'
      useUiStore.getState().pushSystemMessage(zh
        ? '无法保存到本机。退出 MIRA 前请复制这份草稿。'
        : 'Unable to save this draft to disk. Copy it before quitting MIRA.', { severity: 'warning' })
    }
    fallback.set(key, value)
    try { localStorage.removeItem(key) } catch { /* unavailable */ }
  }
  for (const listener of listeners) listener(key, value, focus)
}

export function subscribeDrafts(listener: (key: string, value: string, focus: boolean) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// Capture the destination before an upload starts. Its completion can arrive
// after the user has switched chats or typed more into the original composer.
export function appendDraftPrompt(key: string, text: string) {
  const previous = readDraft(key)
  const next = previous ? previous + '\n' + text : text
  writeDraft(key, next, true)
}

function removeMatching(prefix: string) {
  for (const key of fallback.keys()) if (key.startsWith(prefix)) fallback.delete(key)
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) localStorage.removeItem(key)
    }
  } catch { /* storage unavailable */ }
}

export function deleteSessionDrafts(scope: string, mode: AppMode, id: string) {
  if (mode === 'normal') writeDraft(draftKey(scope, mode, id), '')
  else removeMatching(sessionPrefix(scope, mode, id))
}

export function clearComposerDrafts() { removeMatching(PREFIX) }
