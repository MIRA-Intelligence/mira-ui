import { create } from 'zustand'
import { wsClient } from '@/services/websocket'
import type { WsResponse } from '@/types'

export interface OutboundConfirmRequest {
  id: string
  sessionId: string
  tool: string
  kind: string
  target: string
  summary: string
  attachments: string[]
  expiresAt: number
}

export function parseOutboundConfirmRequest(msg: WsResponse): OutboundConfirmRequest | null {
  if (!msg.confirmation_id || !msg.session_id) return null
  return {
    id: msg.confirmation_id,
    sessionId: msg.session_id,
    tool: msg.tool ?? '',
    kind: msg.kind ?? 'network',
    target: msg.target ?? '',
    summary: msg.summary ?? '',
    attachments: Array.isArray(msg.attachments) ? msg.attachments : [],
    expiresAt: typeof msg.expires_at === 'number' ? msg.expires_at : Date.now() + 120_000,
  }
}

interface OutboundConfirmState {
  queue: OutboundConfirmRequest[]
  push: (request: OutboundConfirmRequest) => void
  /** Answer the engine; anything but an explicit allow is a deny there too. */
  respond: (id: string, allow: boolean) => void
  /** Forget an expired request; the engine has already denied it. */
  expire: (id: string) => void
}

export const useOutboundConfirmStore = create<OutboundConfirmState>((set, get) => ({
  queue: [],

  push: (request) => set((s) => (
    s.queue.some((item) => item.id === request.id) ? s : { queue: [...s.queue, request] }
  )),

  respond: (id, allow) => {
    const request = get().queue.find((item) => item.id === id)
    set((s) => ({ queue: s.queue.filter((item) => item.id !== id) }))
    if (!request) return
    wsClient.send({
      type: 'outbound_confirm_response',
      content: '',
      session_id: request.sessionId,
      confirmation_id: id,
      decision: allow ? 'allow' : 'deny',
    })
  },

  expire: (id) => set((s) => ({ queue: s.queue.filter((item) => item.id !== id) })),
}))
