import { localWsUrl } from '@/lib/localEndpoint'
import { useSettingsStore } from '@/stores/settingsStore'
import { refreshManagedEngineTokens, withEngineAuth } from './engineAuth'
import type { WorkflowSocketMessage } from '@/types'

type Handler = (message: WorkflowSocketMessage) => void
type CursorProvider = () => number

function workflowWsUrl(): string {
  const settings = useSettingsStore.getState()
  const configured = settings.deploymentMode === 'localBundle'
    ? localWsUrl()
    : settings.wsUrl
  try {
    const url = new URL(configured)
    url.pathname = '/ws/workflow/v1'
    url.search = ''
    return url.toString()
  } catch {
    return configured.replace(/\/ws\/?$/, '/ws/workflow/v1')
  }
}

class WorkflowWebSocketClient {
  private socket: WebSocket | null = null
  private connectionGen = 0
  private handlers = new Set<Handler>()
  private projectId: string | null = null
  private cursor: CursorProvider = () => 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectDelay = 1_000
  private enabled = false

  subscribe(projectId: string, cursor: CursorProvider): void {
    this.projectId = projectId
    this.cursor = cursor
    this.enabled = true
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.sendSubscription()
      return
    }
    this.connect()
  }

  stop(): void {
    this.enabled = false
    this.connectionGen += 1
    this.projectId = null
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    if (this.socket) {
      const old = this.socket
      this.socket = null
      old.onopen = null
      old.onmessage = null
      old.onclose = null
      old.onerror = null
      old.close()
    }
  }

  onMessage(handler: Handler): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  private connect(): void {
    if (!this.enabled || !this.projectId) return
    if (this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return
    const generation = ++this.connectionGen
    let socket: WebSocket
    try {
      socket = new WebSocket(withEngineAuth(workflowWsUrl()))
      this.socket = socket
    } catch {
      this.scheduleReconnect()
      return
    }
    const isCurrent = () => this.socket === socket && this.connectionGen === generation

    socket.onopen = () => {
      if (!isCurrent()) return
      this.reconnectDelay = 1_000
      this.sendSubscription()
    }
    socket.onmessage = (event) => {
      if (!isCurrent()) return
      try {
        const message = JSON.parse(event.data) as WorkflowSocketMessage
        this.handlers.forEach((handler) => handler(message))
      } catch {
        this.handlers.forEach((handler) => handler({
          message_type: 'protocol_error',
          error: { code: 'malformed_server_message', message: 'Invalid workflow WebSocket message' },
        }))
      }
    }
    socket.onclose = () => {
      if (!isCurrent()) return
      this.socket = null
      this.scheduleReconnect()
    }
    socket.onerror = () => {
      if (!isCurrent()) return
      socket.close()
    }
  }

  private sendSubscription(): void {
    if (!this.projectId || this.socket?.readyState !== WebSocket.OPEN) return
    this.socket.send(JSON.stringify({
      message_type: 'subscribe',
      workflow_contract_version: 1,
      subscription_id: `ui:${this.projectId}`,
      project_id: this.projectId,
      after_project_sequence: this.cursor(),
      include_transient: true,
    }))
  }

  private scheduleReconnect(): void {
    if (!this.enabled || this.reconnectTimer) return
    void refreshManagedEngineTokens()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.enabled) return
      this.connect()
    }, this.reconnectDelay)
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000)
  }
}

export const workflowWsClient = new WorkflowWebSocketClient()
