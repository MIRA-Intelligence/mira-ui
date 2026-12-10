import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react'
import type { Language } from '@/stores/settingsStore'
import { t } from '@/i18n'

const MAX_QUOTE_CHARS = 4000

/**
 * Format a quoted text selection + follow-up question as a clean Markdown
 * blockquote followed by the user's prompt.
 */
export function formatQuotedPrompt(quote: string, question: string): string {
  const normalized = quote.replace(/\r\n/g, '\n').trim()
  const clipped = normalized.length > MAX_QUOTE_CHARS
    ? `${normalized.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`
    : normalized
  const quoted = clipped
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
  return `${quoted}\n\n${question.trim()}`
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to execCommand fallback below.
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    textarea.style.pointerEvents = 'none'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

function isEditableElement(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement ?? null
  if (!el) return false
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'))
}

function getSelectionWithin(container: HTMLElement | null): { text: string; rect: DOMRect } | null {
  if (!container) return null
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const text = selection.toString().trim()
  if (!text) return null
  const range = selection.getRangeAt(0)
  const common = range.commonAncestorContainer
  if (!container.contains(common)) return null
  if (isEditableElement(selection.anchorNode) || isEditableElement(selection.focusNode)) return null

  const rect = range.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) {
    const rects = range.getClientRects()
    if (rects.length === 0) return null
    return { text, rect: rects[0] }
  }
  return { text, rect }
}

export interface FloatingSelectionState {
  text: string
  left: number
  top: number
}

export interface ContextMenuSelectionState {
  text: string
  left: number
  top: number
}

export function useChatSelectionActions(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  const [floating, setFloating] = useState<FloatingSelectionState | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuSelectionState | null>(null)

  const dismiss = useCallback(() => {
    setFloating(null)
    setContextMenu(null)
  }, [])

  const clearSelection = useCallback(() => {
    setFloating(null)
    setContextMenu(null)
    try {
      window.getSelection()?.removeAllRanges()
    } catch {
      // Ignore selection cleanup errors in non-standard DOMs.
    }
  }, [])

  const syncFloatingFromSelection = useCallback(() => {
    if (!enabled) {
      setFloating(null)
      return
    }
    const found = getSelectionWithin(containerRef.current)
    if (!found) {
      setFloating(null)
      return
    }
    const vw = window.innerWidth || 1024
    const centerX = found.rect.left + found.rect.width / 2
    const left = Math.max(96, Math.min(centerX, vw - 96))
    const top = Math.max(44, found.rect.top - 10)
    setFloating({ text: found.text, left, top })
  }, [containerRef, enabled])

  useEffect(() => {
    if (!enabled) {
      setFloating(null)
      setContextMenu(null)
      return
    }
    const onPointerUp = (event: MouseEvent) => {
      if (event.button === 2) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-testid="selection-floating-bar"], [data-testid="selection-context-menu"]')) {
        return
      }
      // Wait a tick so the browser finalizes the selection after mouseup/click.
      window.setTimeout(syncFloatingFromSelection, 0)
    }
    const onKeyUp = () => {
      syncFloatingFromSelection()
    }
    const onSelectionChange = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setFloating(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFloating(null)
        setContextMenu(null)
      }
    }
    document.addEventListener('mouseup', onPointerUp)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mouseup', onPointerUp)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [enabled, syncFloatingFromSelection])

  const handleContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!enabled) return
    if (isEditableElement(event.target instanceof Node ? event.target : null)) return
    const found = getSelectionWithin(containerRef.current)
    if (!found) {
      setContextMenu(null)
      return
    }
    event.preventDefault()
    setFloating(null)
    const vw = window.innerWidth || 1024
    const vh = window.innerHeight || 768
    const menuWidth = 210
    const menuHeight = 86
    const left = Math.max(8, Math.min(event.clientX, vw - menuWidth - 8))
    const top = Math.max(8, Math.min(event.clientY, vh - menuHeight - 8))
    setContextMenu({ text: found.text, left, top })
  }, [containerRef, enabled])

  return {
    floating,
    contextMenu,
    handleContextMenu,
    dismiss,
    clearSelection,
  }
}

export function SelectionFloatingBar({
  state,
  canAsk,
  lang,
  onAsk,
  onCopy,
}: {
  state: FloatingSelectionState
  canAsk: boolean
  lang: Language
  onAsk: (text: string) => void
  onCopy: (text: string) => Promise<void>
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    setCopied(false)
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current)
    }
  }, [state.text])

  const handleCopy = async () => {
    await onCopy(state.text)
    setCopied(true)
    if (timerRef.current != null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopied(false), 1200)
  }

  return (
    <div
      data-testid="selection-floating-bar"
      role="toolbar"
      aria-label={t('selectionAskMira', lang)}
      style={{ left: `${state.left}px`, top: `${state.top}px` }}
      onMouseDown={(e) => e.preventDefault()}
      className="fixed z-50 -translate-x-1/2 -translate-y-full inline-flex items-center gap-0.5 rounded-full border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-1.5 py-1 text-xs shadow-lg"
    >
      {canAsk && (
        <button
          type="button"
          onClick={() => onAsk(state.text)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-accent)]/15 hover:text-[var(--color-accent)] transition-colors"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="15 10 20 15 15 20" />
            <path d="M4 4v7a4 4 0 0 0 4 4h12" />
          </svg>
          <span>{t('selectionAskMira', lang)}</span>
        </button>
      )}
      {canAsk && <span className="h-3.5 w-px bg-[var(--color-border)]" aria-hidden="true" />}
      <button
        type="button"
        onClick={() => void handleCopy()}
        className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] transition-colors"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
        <span>{copied ? t('selectionCopied', lang) : t('selectionCopy', lang)}</span>
      </button>
    </div>
  )
}

export function SelectionContextMenu({
  state,
  canAsk,
  lang,
  onAsk,
  onCopy,
  onClose,
}: {
  state: ContextMenuSelectionState
  canAsk: boolean
  lang: Language
  onAsk: (text: string) => void
  onCopy: (text: string) => Promise<void>
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [onClose])

  return (
    <div
      ref={menuRef}
      data-testid="selection-context-menu"
      role="menu"
      style={{ left: `${state.left}px`, top: `${state.top}px` }}
      onMouseDown={(e) => e.preventDefault()}
      className="fixed z-50 min-w-[196px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] py-1 text-xs shadow-xl"
    >
      {canAsk && (
        <button
          type="button"
          role="menuitem"
          onClick={() => onAsk(state.text)}
          className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-bg-hover)]"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-[var(--color-accent)] shrink-0">
            <polyline points="15 10 20 15 15 20" />
            <path d="M4 4v7a4 4 0 0 0 4 4h12" />
          </svg>
          <span>{t('selectionAskAbout', lang)}</span>
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void onCopy(state.text).finally(onClose)
        }}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
        <span>{t('selectionCopy', lang)}</span>
      </button>
    </div>
  )
}

export function QuotedSelectionBar({
  text,
  lang,
  onClear,
}: {
  text: string
  lang: Language
  onClear: () => void
}) {
  return (
    <div
      data-testid="quoted-selection-bar"
      title={text}
      className="mb-2 flex items-start gap-2 rounded-lg border border-[var(--color-border)] border-l-2 border-l-[var(--color-accent)] bg-[var(--color-bg-secondary)]/80 px-2.5 py-1.5 text-xs"
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="mt-0.5 shrink-0 text-[var(--color-accent)]"
      >
        <polyline points="15 10 20 15 15 20" />
        <path d="M4 4v7a4 4 0 0 0 4 4h12" />
      </svg>
      <p className="min-w-0 flex-1 line-clamp-2 whitespace-pre-wrap break-words leading-relaxed text-[var(--color-text-secondary)]">
        {text}
      </p>
      <button
        type="button"
        onClick={onClear}
        aria-label={t('selectionClearQuote', lang)}
        title={t('selectionClearQuote', lang)}
        className="shrink-0 cursor-pointer rounded p-0.5 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
      >
        ×
      </button>
    </div>
  )
}
