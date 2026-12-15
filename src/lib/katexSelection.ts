const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TR',
  'UL',
])

const KATEX_BLOCK_ATTR = 'data-mira-katex-block'

function isEditableTarget(node: Node | null): boolean {
  const el = node instanceof Element ? node : node?.parentElement ?? null
  if (!el) return false
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'))
}

function findEnclosingKatex(node: Node | null): Element | null {
  const el = node instanceof Element ? node : node?.parentElement ?? null
  if (!el) return null
  return el.closest('.katex-display') ?? el.closest('.katex')
}

function extractTexAnnotation(el: Element): string | null {
  const annotation = el.querySelector('annotation[encoding="application/x-tex"]')
  const tex = annotation?.textContent?.trim()
  return tex ? tex : null
}

function replaceKatexElements(root: DocumentFragment | Element, doc: Document): boolean {
  let replaced = false

  // 1. Replace display math wrappers first (so inner .katex is handled as block math).
  const displayNodes = Array.from(root.querySelectorAll('.katex-display'))
  for (const node of displayNodes) {
    const tex = extractTexAnnotation(node)
    if (!tex) continue
    const placeholder = doc.createElement('span')
    placeholder.setAttribute(KATEX_BLOCK_ATTR, 'true')
    placeholder.textContent = `$$${tex}$$`
    node.replaceWith(placeholder)
    replaced = true
  }

  // 2. Replace remaining inline .katex nodes.
  const inlineNodes = Array.from(root.querySelectorAll('.katex'))
  for (const node of inlineNodes) {
    const tex = extractTexAnnotation(node)
    if (!tex) continue
    node.replaceWith(doc.createTextNode(`$${tex}$`))
    replaced = true
  }

  // 3. Fallback: handle any partial fragment containing bare .katex-mathml / .katex-html.
  const mathmlNodes = Array.from(root.querySelectorAll('.katex-mathml'))
  for (const node of mathmlNodes) {
    const tex = extractTexAnnotation(node)
    if (!tex) continue
    node.replaceWith(doc.createTextNode(`$${tex}$`))
    replaced = true
  }
  if (replaced) {
    for (const orphanHtml of Array.from(root.querySelectorAll('.katex-html'))) {
      orphanHtml.remove()
    }
  }

  return replaced
}

function serializeNodeToText(root: Node): string {
  const parts: string[] = []

  const appendNewlineIfNeeded = () => {
    if (parts.length === 0) return
    const last = parts[parts.length - 1]
    if (!last.endsWith('\n')) {
      parts.push('\n')
    }
  }

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? ''
      if (value) parts.push(value)
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
      return
    }
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      for (const child of Array.from(node.childNodes)) walk(child)
      return
    }

    const el = node as Element
    const tag = el.tagName
    if (tag === 'BR') {
      parts.push('\n')
      return
    }

    const isBlock = BLOCK_TAGS.has(tag) || el.hasAttribute(KATEX_BLOCK_ATTR)
    if (isBlock) appendNewlineIfNeeded()

    if (tag === 'TD' || tag === 'TH') {
      const prevSibling = el.previousElementSibling
      if (prevSibling && (prevSibling.tagName === 'TD' || prevSibling.tagName === 'TH')) {
        parts.push('\t')
      }
    }

    for (const child of Array.from(el.childNodes)) {
      walk(child)
    }

    if (isBlock) appendNewlineIfNeeded()
  }

  walk(root)
  return parts
    .join('')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractRangeWithLatex(range: Range): { text: string; hasKatex: boolean } | null {
  if (typeof range.cloneRange !== 'function' || typeof range.cloneContents !== 'function') {
    return null
  }

  const startKatex = findEnclosingKatex(range.startContainer)
  const endKatex = findEnclosingKatex(range.endContainer)
  const commonEl =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement

  // Fast exit when the selection clearly does not intersect any KaTeX node.
  if (!startKatex && !endKatex && !commonEl?.querySelector('.katex, .katex-display, .katex-mathml')) {
    return { text: '', hasKatex: false }
  }

  const expanded = range.cloneRange()
  if (startKatex) {
    try {
      expanded.setStartBefore(startKatex)
    } catch {
      // Keep original start boundary if DOM differs.
    }
  }
  if (endKatex) {
    try {
      expanded.setEndAfter(endKatex)
    } catch {
      // Keep original end boundary if DOM differs.
    }
  }

  const doc = range.startContainer.ownerDocument ?? document
  const fragment = expanded.cloneContents()
  const hasKatex = replaceKatexElements(fragment, doc)
  if (!hasKatex) {
    return { text: '', hasKatex: false }
  }

  return {
    text: serializeNodeToText(fragment),
    hasKatex: true,
  }
}

/**
 * Extract plain text from a browser `Selection`, replacing any KaTeX-rendered
 * math formulas with their clean `$...$` / `$$...$$` LaTeX source from
 * `<annotation encoding="application/x-tex">`.
 *
 * When `onlyIfContainsKatex` is true, returns `null` if the selection does not
 * contain any KaTeX nodes (allowing native browser copy behavior to proceed).
 */
export function extractSelectionWithLatex(
  selection: Selection | null,
  options?: { onlyIfContainsKatex?: boolean },
): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return options?.onlyIfContainsKatex ? null : ''
  }

  let anyKatex = false
  const rangeTexts: string[] = []

  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i)
    const extracted = extractRangeWithLatex(range)
    if (extracted?.hasKatex) {
      anyKatex = true
      if (extracted.text) rangeTexts.push(extracted.text)
    } else if (range && typeof range.toString === 'function') {
      const fallback = range.toString()
      if (fallback) rangeTexts.push(fallback)
    }
  }

  if (!anyKatex) {
    return options?.onlyIfContainsKatex ? null : selection.toString()
  }

  return rangeTexts.join('\n').trim()
}

/**
 * Extract readable plain text from an element (such as a surrounding paragraph
 * context excerpt), substituting KaTeX formulas with clean `$...$` / `$$...$$`
 * LaTeX instead of duplicated MathML + visual glyph text.
 */
export function extractElementTextWithLatex(el: Element): string {
  if (!el.querySelector('.katex, .katex-display, .katex-mathml')) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim()
  }
  const clone = el.cloneNode(true) as Element
  const doc = el.ownerDocument ?? document
  replaceKatexElements(clone, doc)
  return serializeNodeToText(clone).replace(/\s+/g, ' ').trim()
}

/**
 * Intercept native Copy (`Cmd+C` / `Ctrl+C`) whenever the user's selection
 * contains rendered KaTeX formulas, placing clean LaTeX (`$...$` / `$$...$$`)
 * into the clipboard instead of garbled MathML + visual HTML spans.
 */
export function installKatexCopyHandler(target: Document = document): () => void {
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return
    const selection = target.defaultView?.getSelection?.() ?? window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
    if (isEditableTarget(selection.anchorNode) || isEditableTarget(selection.focusNode)) return

    const latexText = extractSelectionWithLatex(selection, { onlyIfContainsKatex: true })
    if (!latexText) return

    event.clipboardData.setData('text/plain', latexText)
    event.preventDefault()
  }

  target.addEventListener('copy', onCopy)
  return () => target.removeEventListener('copy', onCopy)
}
