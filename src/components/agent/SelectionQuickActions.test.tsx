import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPanel } from './AgentPanel'
import { formatQuotedPrompt } from './SelectionQuickActions'
import { buildDefaultExplainPrompt } from './QuickExplainPopover'
import { useAgentStore } from '@/stores/agentStore'
import { useProjectStore } from '@/stores/projectStore'
import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { wsClient } from '@/services/websocket'

function mockWindowSelection(node: Node, text: string) {
  const range = {
    commonAncestorContainer: node,
    getBoundingClientRect: () => ({
      left: 120,
      top: 180,
      right: 260,
      bottom: 200,
      width: 140,
      height: 20,
      x: 120,
      y: 180,
      toJSON: () => ({}),
    }),
    getClientRects: () => [],
  }
  const removeAllRanges = vi.fn()
  vi.spyOn(window, 'getSelection').mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: node,
    focusNode: node,
    toString: () => text,
    getRangeAt: () => range,
    removeAllRanges,
  } as unknown as Selection)
  return { removeAllRanges }
}

describe('formatQuotedPrompt & buildDefaultExplainPrompt', () => {
  it('formats multi-line selections as a Markdown blockquote before the question', () => {
    expect(formatQuotedPrompt('line 1\n\nline 2', 'Why does this happen?')).toBe(
      '> line 1\n>\n> line 2\n\nWhy does this happen?',
    )
  })

  it('builds language-aware default explain prompts', () => {
    expect(buildDefaultExplainPrompt('AUC 0.912', 'zh')).toBe('解释「AUC 0.912」是什么意思？')
    expect(buildDefaultExplainPrompt('AUC 0.912', 'en')).toBe('Explain what "AUC 0.912" means.')
  })
})

describe('AgentPanel selection quick actions, quick-explain popover, and context menu', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      language: 'zh',
      sendShortcut: 'enter',
      apiUrl: 'http://127.0.0.1:18890/api',
    })
    useProjectStore.setState({ appMode: 'normal', selectedTaskId: null })
    useChatStore.setState({
      activeChatId: 'chat-sel-1',
      chats: [{ id: 'chat-sel-1', title: 'Test', createdAt: 1, updatedAt: 1 }],
    })
    useAgentStore.setState({
      connected: true,
      logsByProject: {
        'chat-sel-1': [
          {
            id: 'msg-1',
            type: 'response',
            content: '模型在验证集上的 AUC 为 0.912，显著高于基线。',
            timestamp: new Date().toISOString(),
          },
        ],
      },
      streamingBySession: {},
      stoppingBySession: {},
      lastTurnEndBySession: {},
      userInteractionsBySession: {},
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows three floating options (?, Copy, Ask Mira) on text selection and copies to clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(<AgentPanel />)
    const textNode = screen.getByText(/AUC 为 0.912/)
    mockWindowSelection(textNode, 'AUC 为 0.912')

    fireEvent.mouseUp(textNode, { button: 0 })

    const toolbar = await screen.findByTestId('selection-floating-bar')
    expect(screen.getByTestId('selection-quick-explain-btn')).toHaveTextContent('?')
    expect(toolbar).toHaveTextContent('复制')
    expect(toolbar).toHaveTextContent('向 Mira 提问')

    fireEvent.click(screen.getByRole('button', { name: '复制' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('AUC 为 0.912'))
  })

  it('clicking ? opens isolated side popover with pre-filled localized prompt and answers via /api/chat/quick-ask', async () => {
    const wsSendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => true)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/chat/quick-ask')) {
        return new Response(
          JSON.stringify({ ok: true, content: 'AUC 表示 ROC 曲线下面积，0.912 说明判别性能很好。' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 200 })
    })

    render(<AgentPanel />)
    const textNode = screen.getByText(/AUC 为 0.912/)
    mockWindowSelection(textNode, 'AUC 为 0.912')

    fireEvent.mouseUp(textNode, { button: 0 })
    fireEvent.click(await screen.findByTestId('selection-quick-explain-btn'))

    const popover = await screen.findByTestId('quick-explain-popover')
    const input = screen.getByTestId('quick-explain-input') as HTMLTextAreaElement
    expect(input.value).toBe('解释「AUC 为 0.912」是什么意思？')

    // Press Enter to send inside the isolated side popover.
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByText(/ROC 曲线下面积/)).toBeTruthy()
    expect(popover).toHaveTextContent('不写入主对话')
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:18890/api/chat/quick-ask',
      expect.objectContaining({ method: 'POST' }),
    )
    // Main session WebSocket did NOT send any chat message.
    const chatMessages = wsSendSpy.mock.calls.filter(([msg]) => (msg as { type?: string })?.type === 'message')
    expect(chatMessages).toHaveLength(0)
  })

  it('opens custom right-click menu on selected text, quotes into composer, and sends formatted blockquote', async () => {
    const sendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => true)

    render(<AgentPanel />)
    const stream = screen.getByTestId('agent-message-stream')
    const textNode = screen.getByText(/AUC 为 0.912/)

    // Right-click with no selection does not open custom menu or block default behavior.
    vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: true,
      rangeCount: 0,
      toString: () => '',
    } as unknown as Selection)
    const noSelEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 })
    stream.dispatchEvent(noSelEvent)
    expect(noSelEvent.defaultPrevented).toBe(false)
    expect(screen.queryByTestId('selection-context-menu')).toBeNull()

    // Select text and right-click -> custom context menu opens and prevents default.
    const { removeAllRanges } = mockWindowSelection(textNode, 'AUC 为 0.912')
    const selEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 220, clientY: 240 })
    textNode.dispatchEvent(selEvent)
    expect(selEvent.defaultPrevented).toBe(true)

    const menu = await screen.findByTestId('selection-context-menu')
    expect(menu).toHaveTextContent('快捷解释')
    expect(menu).toHaveTextContent('复制')
    expect(menu).toHaveTextContent('向 Mira 提问')

    // Click "向 Mira 提问" -> attaches quote bar, clears browser selection, focuses textarea.
    fireEvent.click(screen.getByRole('menuitem', { name: '向 Mira 提问' }))
    expect(removeAllRanges).toHaveBeenCalled()
    expect(screen.queryByTestId('selection-context-menu')).toBeNull()

    const quoteBar = await screen.findByTestId('quoted-selection-bar')
    expect(quoteBar).toHaveTextContent('AUC 为 0.912')

    const textarea = screen.getByPlaceholderText('针对选中的内容继续提问…') as HTMLTextAreaElement
    expect(document.activeElement).toBe(textarea)

    fireEvent.change(textarea, { target: { value: '请解释这个指标的置信区间' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })

    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'message',
        content: '> AUC 为 0.912\n\n请解释这个指标的置信区间',
      }),
    )
    expect(screen.queryByTestId('quoted-selection-bar')).toBeNull()
  })
})
