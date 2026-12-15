import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownContent } from '@/components/common/MarkdownContent'
import { AgentPanel } from '@/components/agent/AgentPanel'
import {
  extractElementTextWithLatex,
  extractSelectionWithLatex,
  installKatexCopyHandler,
} from './katexSelection'
import { useAgentStore } from '@/stores/agentStore'
import { useProjectStore } from '@/stores/projectStore'
import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { wsClient } from '@/services/websocket'

function selectRange(range: Range) {
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

describe('katexSelection utilities', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges()
    vi.restoreAllMocks()
  })

  it('extracts clean $$...$$ LaTeX even when dragging partially inside .katex-html', () => {
    const { container } = render(
      <MarkdownContent content={'MRI 信号方程：\n\\[ S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2} \\]'} />,
    )
    const visualHtml = container.querySelector('.katex-display .katex-html')!
    expect(visualHtml).toBeTruthy()

    const range = document.createRange()
    range.selectNodeContents(visualHtml)
    const selection = selectRange(range)

    expect(extractSelectionWithLatex(selection)).toBe(
      '$$S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}$$',
    )
  })

  it('extracts mixed prose, display math, and inline math into clean readable LaTeX', () => {
    const { container } = render(
      <MarkdownContent
        content={'信号方程如下：\n\n\\[ S \\propto PD\\,(1-e^{-TR/T_1}) \\]\n\n其中 \\(TR\\) 为重复时间，\\(T_1\\) 为纵向弛豫时间。'}
      />,
    )
    const range = document.createRange()
    range.selectNodeContents(container)
    const selection = selectRange(range)

    const extracted = extractSelectionWithLatex(selection)
    expect(extracted).toContain('信号方程如下：')
    expect(extracted).toContain('$$S \\propto PD\\,(1-e^{-TR/T_1})$$')
    expect(extracted).toContain('其中 $TR$ 为重复时间，$T_1$ 为纵向弛豫时间。')
    // Must not duplicate visual glyphs + MathML.
    expect(extracted).not.toContain('PD(1−e')
  })

  it('returns null with onlyIfContainsKatex for ordinary non-math selections', () => {
    const { container } = render(<MarkdownContent content="Ordinary plain text paragraph." />)
    const p = container.querySelector('p')!
    const range = document.createRange()
    range.selectNodeContents(p)
    const selection = selectRange(range)

    expect(extractSelectionWithLatex(selection, { onlyIfContainsKatex: true })).toBeNull()
    expect(extractSelectionWithLatex(selection)).toBe('Ordinary plain text paragraph.')
  })

  it('extracts clean element context excerpts with LaTeX instead of garbled MathML', () => {
    const { container } = render(
      <MarkdownContent content={'这里 \\(TE\\) 和 \\(T_2\\) 控制横向衰减。'} />,
    )
    const p = container.querySelector('p')!
    expect(extractElementTextWithLatex(p)).toBe('这里 $TE$ 和 $T_2$ 控制横向衰减。')
  })

  it('intercepts native copy events on KaTeX formulas and writes clean LaTeX to clipboardData', () => {
    const cleanup = installKatexCopyHandler(document)
    try {
      const { container } = render(
        <MarkdownContent content={'Inline \\(E = mc^2\\) formula.'} />,
      )
      const katexEl = container.querySelector('.katex')!
      const range = document.createRange()
      range.selectNode(katexEl)
      selectRange(range)

      const setData = vi.fn()
      const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(copyEvent, 'clipboardData', {
        value: { setData },
        configurable: true,
      })

      document.dispatchEvent(copyEvent)
      expect(copyEvent.defaultPrevented).toBe(true)
      expect(setData).toHaveBeenCalledWith('text/plain', '$E = mc^2$')
    } finally {
      cleanup()
    }
  })

  it('does not hijack native copy inside editable inputs or textareas', () => {
    const cleanup = installKatexCopyHandler(document)
    try {
      const { container } = render(<textarea defaultValue="raw text" />)
      const ta = container.querySelector('textarea')!
      ta.focus()
      const range = document.createRange()
      range.selectNode(ta)
      selectRange(range)

      const setData = vi.fn()
      const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(copyEvent, 'clipboardData', {
        value: { setData },
        configurable: true,
      })

      document.dispatchEvent(copyEvent)
      expect(copyEvent.defaultPrevented).toBe(false)
      expect(setData).not.toHaveBeenCalled()
    } finally {
      cleanup()
    }
  })
})

describe('AgentPanel selection quick actions on KaTeX formulas', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      language: 'zh',
      sendShortcut: 'enter',
      apiUrl: 'http://127.0.0.1:18890/api',
    })
    useProjectStore.setState({ appMode: 'normal', selectedTaskId: null })
    useChatStore.setState({
      activeChatId: 'chat-katex-1',
      chats: [{ id: 'chat-katex-1', title: 'Math', createdAt: 1, updatedAt: 1 }],
    })
    useAgentStore.setState({
      connected: true,
      logsByProject: {
        'chat-katex-1': [
          {
            id: 'msg-math-1',
            type: 'response',
            content: 'MRI 信号方程：\n\\[ S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2} \\]\n其中 \\(T_1\\) 为纵向弛豫时间。',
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
    window.getSelection()?.removeAllRanges()
    vi.restoreAllMocks()
  })

  it('copies and sends clean LaTeX when selecting a rendered KaTeX formula for Copy, ?, and Ask Mira', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/chat/quick-ask')) {
        return new Response(
          JSON.stringify({ ok: true, content: '这是自旋回波 MRI 信号强度公式。' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 200 })
    })
    const wsSendSpy = vi.spyOn(wsClient, 'send').mockImplementation(() => true)

    const { container } = render(<AgentPanel />)
    const visualFormula = container.querySelector('.katex-display .katex-html')!
    expect(visualFormula).toBeTruthy()

    const range = document.createRange()
    range.selectNodeContents(visualFormula)
    Object.defineProperty(range, 'getBoundingClientRect', {
      value: () => ({
        left: 120,
        top: 180,
        right: 360,
        bottom: 210,
        width: 240,
        height: 30,
        x: 120,
        y: 180,
        toJSON: () => ({}),
      }),
      configurable: true,
    })
    Object.defineProperty(range, 'getClientRects', {
      value: () => [],
      configurable: true,
    })
    selectRange(range)

    fireEvent.mouseUp(visualFormula, { button: 0 })
    await screen.findByTestId('selection-floating-bar')

    // 1. Copy button puts clean LaTeX on clipboard.
    fireEvent.click(screen.getByRole('button', { name: '复制' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('$$S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}$$'),
    )

    // 2. Quick explain (?) sends clean LaTeX to /api/chat/quick-ask and renders KaTeX in popover preview.
    fireEvent.click(screen.getByTestId('selection-quick-explain-btn'))
    const popover = await screen.findByTestId('quick-explain-popover')
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    const qaCall = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/chat/quick-ask'))
    expect(qaCall).toBeTruthy()
    const payload = JSON.parse(String((qaCall![1] as RequestInit).body)) as {
      selected_text: string
      messages: Array<{ content: string }>
    }
    expect(payload.selected_text).toBe('$$S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}$$')
    expect(payload.messages[0].content).toContain('$$S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}$$')
    expect(popover.querySelector('.katex')).toBeTruthy()

    // 3. Promote to main chat ("追问主对话") populates QuotedSelectionBar with rendered KaTeX and sends clean Markdown blockquote.
    fireEvent.click(screen.getByRole('button', { name: /主对话/ }))
    const quoteBar = await screen.findByTestId('quoted-selection-bar')
    expect(quoteBar.querySelector('.katex')).toBeTruthy()

    const textarea = screen.getByPlaceholderText('针对选中的内容继续提问…') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '请解释 TR 和 TE 的影响' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })

    expect(wsSendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'message',
        content: '> $$S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}$$\n\n请解释 TR 和 TE 的影响',
      }),
    )
  })
})
