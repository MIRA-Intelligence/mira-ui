import { useSettingsStore, type Language } from '@/stores/settingsStore'

export interface QuickAskMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface QuickAskParams {
  messages: QuickAskMessage[]
  selectedText?: string
  contextExcerpt?: string
  lang: Language
  sensitive?: boolean
  signal?: AbortSignal
  onDelta?: (delta: string) => void
}

export interface QuickAskResult {
  content: string
  model?: string
}

function getApiUrl(): string {
  return useSettingsStore.getState().apiUrl
}

/**
 * Run an ephemeral, context-isolated quick-ask turn against `POST /api/chat/quick-ask`.
 * Never writes to main session history, memory, or workspace.
 */
export async function streamQuickAsk(params: QuickAskParams): Promise<QuickAskResult> {
  const resp = await fetch(`${getApiUrl()}/chat/quick-ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: params.messages,
      selected_text: params.selectedText ?? '',
      context_excerpt: params.contextExcerpt ?? '',
      lang: params.lang,
      stream: true,
      ...(params.sensitive ? { sensitivity: 'sensitive' } : {}),
    }),
    signal: params.signal,
  })

  if (!resp.ok) {
    let message = `HTTP ${resp.status}`
    try {
      const data = (await resp.json()) as { error?: string; message?: string }
      message = data.error || data.message || message
    } catch {
      // ignore non-json error body
    }
    if (resp.status === 404) {
      throw new Error(
        params.lang === 'zh'
          ? '当前引擎版本暂不支持侧边快捷解释，请升级 mira-engine。'
          : 'This engine version does not support isolated quick-ask yet; please update mira-engine.',
      )
    }
    throw new Error(message)
  }

  const contentType = resp.headers.get('Content-Type') || ''
  if (!contentType.includes('text/event-stream') || !resp.body) {
    const data = (await resp.json()) as { ok?: boolean; content?: string; error?: string; model?: string }
    if (data.ok === false || data.error) {
      throw new Error(data.error || 'Quick-ask request failed')
    }
    const content = data.content ?? ''
    if (content) params.onDelta?.(content)
    return { content, model: data.model }
  }

  const reader = resp.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let accumulated = ''
  let finalContent = ''
  let model: string | undefined

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''

    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const payloadStr = line.slice(5).trim()
      if (!payloadStr || payloadStr === '[DONE]') continue
      let payload: { delta?: string; done?: boolean; content?: string; error?: string; model?: string }
      try {
        payload = JSON.parse(payloadStr) as typeof payload
      } catch {
        continue
      }
      if (payload.error) {
        throw new Error(payload.error)
      }
      if (typeof payload.delta === 'string' && payload.delta) {
        accumulated += payload.delta
        params.onDelta?.(payload.delta)
      }
      if (payload.done) {
        finalContent = typeof payload.content === 'string' && payload.content ? payload.content : accumulated
        if (typeof payload.model === 'string') model = payload.model
      }
    }
  }

  return { content: finalContent || accumulated, model }
}
