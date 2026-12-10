import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPanel } from './AgentPanel'
import { formatQuotedPrompt } from './SelectionQuickActions'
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

describe('formatQuotedPrompt', () => {
  it('formats multi-line selections as a Markdown blockquote before the question', () => {
    expect(formatQuotedPrompt('line 1\n\nline 2', 'Why does this happen?')).toBe(
      '> line 1\n>\n> line 2\n\nWhy does this happen?',
    )
  })
})

describe('AgentPanel selection quick actions and context menu', () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: 'zh', sendShortcut: 'enter' })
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

  it('shows floating Ask Mira + Copy bar on text selection and copies to clipboard', async () => {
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
    expect(toolbar).toHaveTextContent('向 Mira 提问')
    expect(toolbar).toHaveTextContent('复制')

    fireEvent.click(screen.getByRole('button', { name: '复制' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('AUC 为 0.912'))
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
    expect(menu).toHaveTextContent('针对选中内容提问')
    expect(menu).toHaveTextContent('复制')

    // Click "针对选中内容提问" -> attaches quote bar, clears browser selection, focuses textarea.
    fireEvent.click(screen.getByRole('menuitem', { name: '针对选中内容提问' }))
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
