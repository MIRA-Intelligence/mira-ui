import { useCallback, useEffect, useRef, useState } from 'react'
import type { Language } from '@/stores/settingsStore'
import { t } from '@/i18n'
import { streamQuickAsk, type QuickAskMessage } from '@/services/quickAsk'
import { MarkdownContent } from '@/components/common/MarkdownContent'
import { copyTextToClipboard } from './SelectionQuickActions'

export function buildDefaultExplainPrompt(selectedText: string, lang: Language): string {
  const clean = selectedText.replace(/\s+/g, ' ').trim()
  const snippet = clean.length > 240 ? `${clean.slice(0, 240)}…` : clean
  if (lang === 'zh') {
    return `解释「${snippet}」是什么意思？`
  }
  return `Explain what "${snippet}" means.`
}

interface QuickExplainPopoverProps {
  selectedText: string
  contextExcerpt?: string
  lang: Language
  sensitive?: boolean
  canPromoteToMain?: boolean
  onPromoteToMain?: (selectedText: string) => void
  onClose: () => void
}

export function QuickExplainPopover({
  selectedText,
  contextExcerpt,
  lang,
  sensitive = false,
  canPromoteToMain = true,
  onPromoteToMain,
  onClose,
}: QuickExplainPopoverProps) {
  const [messages, setMessages] = useState<QuickAskMessage[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const runTurn = useCallback(async (nextHistory: QuickAskMessage[]) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setMessages([...nextHistory, { role: 'assistant', content: '' }])
    setError(null)
    setStreaming(true)

    try {
      const result = await streamQuickAsk({
        messages: nextHistory,
        selectedText,
        contextExcerpt,
        lang,
        sensitive,
        signal: controller.signal,
        onDelta: (delta) => {
          if (controller.signal.aborted) return
          setMessages((prev) => {
            if (prev.length === 0) return prev
            const updated = [...prev]
            const last = updated[updated.length - 1]
            if (last.role === 'assistant') {
              updated[updated.length - 1] = { ...last, content: last.content + delta }
            }
            return updated
          })
        },
      })
      if (controller.signal.aborted) return
      setMessages((prev) => {
        if (prev.length === 0) return prev
        const updated = [...prev]
        const last = updated[updated.length - 1]
        if (last.role === 'assistant' && !last.content && result.content) {
          updated[updated.length - 1] = { ...last, content: result.content }
        }
        return updated
      })
    } catch (err) {
      if (controller.signal.aborted) return
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      // Drop empty placeholder assistant bubble on failure.
      setMessages((prev) => {
        const last = prev[prev.length - 1]
        return last?.role === 'assistant' && !last.content ? prev.slice(0, -1) : prev
      })
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setStreaming(false)
      }
    }
  }, [selectedText, contextExcerpt, lang, sensitive])

  // Auto-send the localized explanation prompt as soon as the popover opens
  // (or when the user triggers `?` on a new text selection).
  useEffect(() => {
    setInput('')
    const initialPrompt = buildDefaultExplainPrompt(selectedText, lang)
    void runTurn([{ role: 'user', content: initialPrompt }])
    return () => {
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [selectedText, lang, runTurn])

  // Auto-scroll to bottom as tokens stream in.
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, error])

  // Close on Escape.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        abortRef.current?.abort()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const handleStop = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setStreaming(false)
  }

  const handleSend = async () => {
    const text = input.trim()
    if (!text || streaming) return
    setInput('')
    await runTurn([...messages, { role: 'user', content: text }])
  }

  const handleCopyReply = async (content: string, idx: number) => {
    await copyTextToClipboard(content)
    setCopiedIndex(idx)
    window.setTimeout(() => {
      setCopiedIndex((cur) => (cur === idx ? null : cur))
    }, 1200)
  }

  return (
    <section
      data-testid="quick-explain-popover"
      role="dialog"
      aria-label={t('quickExplainTitle', lang)}
      className="fixed right-4 bottom-16 z-50 flex w-[390px] max-w-[calc(100vw-24px)] max-h-[72vh] flex-col rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-2xl text-[var(--color-text-primary)]"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] px-3.5 py-2.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)]/15 text-[11px] font-bold text-[var(--color-accent)]"
          >
            ?
          </span>
          <h2 className="text-xs font-semibold truncate">{t('quickExplainTitle', lang)}</h2>
          <span className="shrink-0 rounded-full bg-[var(--color-bg-tertiary)] px-2 py-0.5 text-[10px] text-[var(--color-text-muted)]">
            {t('quickExplainIsolatedBadge', lang)}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {canPromoteToMain && onPromoteToMain && (
            <button
              type="button"
              onClick={() => {
                abortRef.current?.abort()
                onPromoteToMain(selectedText)
              }}
              className="cursor-pointer rounded px-2 py-0.5 text-[11px] text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-accent)]"
              title={t('quickExplainMoveToMain', lang)}
            >
              {t('quickExplainMoveToMain', lang)}
            </button>
          )}
          <button
            type="button"
            aria-label={lang === 'zh' ? '关闭' : 'Close'}
            onClick={() => {
              abortRef.current?.abort()
              onClose()
            }}
            className="cursor-pointer rounded px-1.5 py-0.5 text-sm text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
          >
            ×
          </button>
        </div>
      </div>

      {/* Selected snippet strip */}
      <div className="border-b border-[var(--color-border)] bg-[var(--color-bg-primary)]/60 px-3.5 py-2 shrink-0">
        <div
          title={selectedText}
          className="mira-compact-math max-h-20 overflow-y-auto border-l-2 border-[var(--color-accent)] pl-2 text-[11px] leading-relaxed text-[var(--color-text-secondary)]"
        >
          <MarkdownContent content={selectedText} />
        </div>
      </div>

      {/* Ephemeral conversation messages */}
      <div ref={listRef} className="min-h-[96px] flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3 text-xs">
        {messages.map((msg, idx) => (
          <div key={idx} className={msg.role === 'user' ? 'flex justify-end' : 'space-y-1'}>
            {msg.role === 'user' ? (
              <div className="mira-compact-math max-w-[88%] rounded-lg bg-[var(--color-accent)]/15 px-2.5 py-1.5 text-xs leading-relaxed text-[var(--color-text-primary)]">
                <MarkdownContent content={msg.content} />
              </div>
            ) : (
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-3 py-2 text-xs leading-relaxed">
                {msg.content ? (
                  <>
                    <MarkdownContent content={msg.content} />
                    {!streaming && (
                      <div className="mt-1.5 flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handleCopyReply(msg.content, idx)}
                          className="cursor-pointer text-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                        >
                          {copiedIndex === idx ? t('selectionCopied', lang) : t('selectionCopy', lang)}
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[var(--color-text-muted)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-accent)] animate-bounce" />
                    <span>{t('miraThinking', lang)}</span>
                  </span>
                )}
              </div>
            )}
          </div>
        ))}
        {error && (
          <div role="alert" className="rounded-md border border-red-400/30 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-400">
            {error}
          </div>
        )}
      </div>

      {/* Follow-up composer */}
      <div className="border-t border-[var(--color-border)] p-2.5 shrink-0">
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            data-testid="quick-explain-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void handleSend()
              }
            }}
            rows={1}
            disabled={streaming}
            placeholder={t('quickExplainPlaceholder', lang)}
            className="min-w-0 flex-1 resize-none rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2.5 py-1.5 text-xs leading-relaxed text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)] disabled:opacity-60"
          />
          {streaming ? (
            <button
              type="button"
              onClick={handleStop}
              className="h-8 shrink-0 cursor-pointer rounded-lg bg-red-500/15 px-3 text-xs font-medium text-red-400 hover:bg-red-500/25"
            >
              {t('stop', lang)}
            </button>
          ) : (
            <button
              type="button"
              disabled={!input.trim()}
              onClick={() => void handleSend()}
              className="h-8 shrink-0 cursor-pointer rounded-lg bg-[var(--color-accent)] px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
            >
              {t('send', lang)}
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
