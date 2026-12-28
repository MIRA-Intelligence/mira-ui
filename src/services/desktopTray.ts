import type { WorkflowRunStatus } from '@/types'
import type { TaskStatus, TrayRequest, TrayState, TrayTask } from '@/lib/desktopTray'
import { globalVoiceShortcutLabel } from '@/lib/globalVoiceShortcut'
import { newChatSessionId } from '@/lib/sessions'
import { MODULE_STAGE } from '@/lib/workflowCandidates'
import { createUuid } from '@/lib/uuid'
import { useAccountStore } from '@/stores/accountStore'
import { useAgentStore } from '@/stores/agentStore'
import { useChatStore } from '@/stores/chatStore'
import { useGlobalVoiceStore } from '@/stores/globalVoiceStore'
import { useOutboundConfirmStore } from '@/stores/outboundConfirmStore'
import { isPrivateSession, usePrivacyStore } from '@/stores/privacyStore'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTeamServerStore } from '@/stores/teamServerStore'
import { useUiStore } from '@/stores/uiStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import { backgroundContext, backgroundEvent, revealBackgroundChat, sendBackgroundChat } from './backgroundChat'
import { wsClient } from './websocket'

const rank = { waiting: 0, running: 1, failed: 2, done: 3, stopped: 3 }

function terminalStatus(status?: WorkflowRunStatus): TaskStatus | undefined {
  if (status === 'completed') return 'done'
  if (status === 'failed') return 'failed'
  if (status === 'cancelled' || status === 'paused') return 'stopped'
}

function currentConversation() {
  const project = useProjectStore.getState()
  const id = project.selectedTaskId
  if (project.appMode === 'normal') return useChatStore.getState().activeChatId
  const run = id && useWorkflowStore.getState().selectedRunByProject[id]
  return id && run ? `${id}:run:${run}` : id
}

function resolveConversation(id: string) {
  const chat = useChatStore.getState().chats.find(c => c.id === id)
  if (chat) return { root: id, project: false, title: chat.title, run: null }
  const project = useProjectStore.getState().tasks.find(t => t.id === id || id.startsWith(t.id + ':run:'))
  if (!project) return
  const run = id === project.id ? null : id.slice(project.id.length + 5)
  const module = useWorkflowStore.getState().snapshots[project.id]?.runs.find(r => r.run_id === run)
  const name = project.label || project.title
  return { root: project.id, project: true, stage: module && MODULE_STAGE[module.module_type],
    status: module?.status, title: module ? name + ' · ' + module.module_type : name, run }
}

function openConversation(id: string) {
  const item = resolveConversation(id)
  if (!item) return false
  useSettingsStore.getState().closeSettings()
  if (item.project) {
    useProjectStore.getState().selectTask(item.root)
    useWorkflowStore.setState(s => ({ selectedRunByProject: { ...s.selectedRunByProject, [item.root]: item.run } }))
    // selectTask opens Overview. Pending interactions live on the run's stage.
    if (item.stage) useProjectStore.getState().setActiveStage(item.stage)
    useUiStore.getState().setAgentPanelCollapsed(false)
    useUiStore.getState().setWorkbenchTab('agent')
  } else useChatStore.getState().selectChat(id)
  return true
}

export function connectDesktopTray() {
  const api = window.electronAPI
  if (!api?.updateTray || !api.onTrayCommand || !['darwin', 'win32'].includes(api.platform)) return
  let context = backgroundContext()
  let scope = createUuid()
  let last: string | null = null
  let previous = ''
  const results = new Map<string, { status: TaskStatus; unread: boolean }>()
  const pending = new Map<string, string>()
  const connected = () => !!useChatStore.getState().workspaceKey && useAgentStore.getState().connected && wsClient.connected
    && (useSettingsStore.getState().deploymentMode !== 'teamServer' || useTeamServerStore.getState().phase === 'signedIn')

  const record = (id: string, status: TaskStatus) => {
    results.delete(id)
    results.set(id, { status, unread: true })
    if (results.size > 30) results.delete(results.keys().next().value!)
  }

  function tasks(): TrayTask[] {
    const agent = useAgentStore.getState()
    const waiting = new Set(useOutboundConfirmStore.getState().queue.map(item => item.sessionId))
    for (const [id, requests] of Object.entries(agent.userInteractionsBySession)) if (requests.length) waiting.add(id)
    for (const [id, activity] of Object.entries(agent.activityBySession)) if (activity.recovery?.paused) waiting.add(id)
    const running = new Set(Object.keys(agent.streamingBySession).filter(id => agent.streamingBySession[id]))
    for (const snapshot of Object.values(useWorkflowStore.getState().snapshots)) {
      for (const run of snapshot?.runs ?? []) {
        const id = run.project_id + ':run:' + run.run_id
        if (run.status === 'waiting_input') waiting.add(id)
        if (run.status === 'running' || run.status === 'queued') running.add(id)
      }
    }
    const list: TrayTask[] = []
    for (const id of new Set([...waiting, ...Array.from(running).reverse(), ...Array.from(results.keys()).reverse()])) {
      const item = resolveConversation(id)
      if (!item) continue
      const result = results.get(id)
      const status = waiting.has(id) ? 'waiting' : running.has(id) ? 'running' : result?.status
      if (!status) continue
      const hidden = useSettingsStore.getState().tray.hideTitles || isPrivateSession(item.root)
      list.push({ id, project: item.project, title: hidden ? '' : item.title.slice(0, 90),
        status, unread: status !== 'running' && !!result?.unread })
    }
    return list.sort((a, b) => rank[a.status] - rank[b.status] || Number(b.unread) - Number(a.unread))
  }

  function publish() {
    const next = backgroundContext()
    if (next !== context) {
      context = next
      scope = createUuid()
      last = null
      results.clear()
      pending.clear()
    }
    const settings = useSettingsStore.getState()
    const voice = useGlobalVoiceStore.getState()
    const recording = ['preparing', 'recording', 'finishing'].includes(voice.phase)
    const signedOut = settings.deploymentMode === 'teamServer' && useTeamServerStore.getState().phase !== 'signedIn'
    const selected = currentConversation()
    if (selected && resolveConversation(selected)) {
      last = selected
      const entry = results.get(selected)
      if (entry && document.hasFocus() && !settings.settingsOpen) entry.unread = false
    }
    if (!last || !resolveConversation(last)) last = useChatStore.getState().chats[0]?.id ?? null
    const state: TrayState = {
      ...settings.tray, scope, last: signedOut ? null : last, connected: connected(), zh: settings.language === 'zh', dark: settings.theme === 'dark',
      shortcut: globalVoiceShortcutLabel(settings.globalVoiceShortcut, api?.platform === 'darwin'),
      voice: recording ? 'recording' : !settings.globalVoiceEnabled ? 'off' : voice.paused ? 'paused'
        : voice.registration.enabled ? 'ready' : 'unavailable',
      seconds: recording ? Math.floor(voice.elapsedMs / 1000) : 0,
      tasks: settings.tray.visible && !signedOut ? tasks() : [],
    }
    const key = JSON.stringify(state)
    if (previous === key) return
    previous = key
    api?.updateTray?.(state)
  }

  function handle({ command, scope: from }: TrayRequest): boolean {
    if (from !== scope || backgroundContext() !== context) return false
    const settings = useSettingsStore.getState()
    switch (command.type) {
      case 'send': {
        if (!connected()) return false
        const id = newChatSessionId()
        const turn = sendBackgroundChat(id, command.text.trim())
        if (!turn) return false
        pending.set(id, turn)
        return true
      }
      case 'settings':
        settings.openSettings()
        settings.setSettingsTab('general')
        return true
      case 'open':
        if (command.id !== last && !tasks().some(task => task.id === command.id)) return false
        if (!openConversation(command.id)) return false
        const result = results.get(command.id)
        if (result) { result.unread = false; publish() }
        return true
      case 'quiet':
        settings.setTray({ quiet: !settings.tray.quiet })
        return true
      case 'voice':
        if (!settings.globalVoiceEnabled) return false
        useGlobalVoiceStore.setState(s => ({ paused: !s.paused }))
        return true
      default: return false
    }
  }

  const off = [
    api.onTrayCommand(request => {
      let ok = false
      try { ok = handle(request) }
      finally { api.replyTray?.({ requestId: request.requestId, ok }) }
    }),
    wsClient.onMessage(msg => {
      const id = msg.session_id
      if (!id || context !== backgroundContext()) return
      const turn = pending.get(id)
      if (turn) {
        const event = backgroundEvent(msg, turn)
        if (event === 'finished') pending.delete(id)
        if (event) revealBackgroundChat(id)
      }
      // Older engines do not emit turn_finished.
      const runId = msg.metadata?.workflow_run_id
      const key = typeof runId === 'string' && runId ? id + ':run:' + runId : id
      if (msg.type === 'skill_fallback_required') record(key, 'waiting')
      else if (msg.type === 'error') record(key, 'failed')
      else if (!useAgentStore.getState().turnEventsSupported && msg.type === 'response'
        && !msg.metadata?._streaming && !msg.metadata?._side_reply) record(key, 'done')
      else return
      publish()
    }),
    useAgentStore.subscribe((state, before) => {
      if (state.lastTurnEndBySession !== before.lastTurnEndBySession) {
        for (const [id, end] of Object.entries(state.lastTurnEndBySession)) {
          if (before.lastTurnEndBySession[id] === end) continue
          const reason = end.stopReason
          // A workflow tool can end a turn with waiting_input even after
          // completing the run. Its persisted status wins in either event order.
          const boundary = reason === 'waiting_input' && id.includes(':run:')
            ? terminalStatus(resolveConversation(id)?.status) : undefined
          record(id, boundary ?? (reason === 'waiting_input' ? 'waiting' : reason === 'completed' ? 'done' : reason === 'stopped' ? 'stopped' : 'failed'))
        }
      }
      if (state.streamingBySession !== before.streamingBySession) {
        for (const id of results.keys()) if (state.streamingBySession[id] && !before.streamingBySession[id]) results.delete(id)
      }
      if (state.lastTurnEndBySession !== before.lastTurnEndBySession || state.streamingBySession !== before.streamingBySession
        || state.activityBySession !== before.activityBySession
        || state.userInteractionsBySession !== before.userInteractionsBySession || state.connected !== before.connected) publish()
    }),
    ...[useSettingsStore, useChatStore, useProjectStore, useAccountStore, useTeamServerStore, usePrivacyStore,
      useOutboundConfirmStore].map(store => store.subscribe(publish)),
    useGlobalVoiceStore.subscribe((s, prev) => {
      if (s.phase !== prev.phase || s.paused !== prev.paused || s.registration !== prev.registration
        || Math.floor(s.elapsedMs / 1000) !== Math.floor(prev.elapsedMs / 1000)) publish()
    }),
    useWorkflowStore.subscribe((s, prev) => {
      if (s.snapshots !== prev.snapshots) {
        for (const [projectId, snapshot] of Object.entries(s.snapshots)) {
          const prior = prev.snapshots[projectId]
          if (!prior || prior === snapshot) continue
          for (const run of snapshot?.runs ?? []) {
            const before = prior.runs.find(r => r.run_id === run.run_id)
            if (!before || before.status === run.status) continue
            const id = projectId + ':run:' + run.run_id
            const status = terminalStatus(run.status)
            if (status) record(id, status)
            else results.delete(id)
          }
        }
      }
      if (s.snapshots !== prev.snapshots || s.selectedRunByProject !== prev.selectedRunByProject) publish()
    }),
  ]
  window.addEventListener('focus', publish)
  publish()
  return () => { off.forEach(stop => stop()); window.removeEventListener('focus', publish) }
}
