import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import type { PluggableList } from 'unified'

export const MARKDOWN_REMARK_PLUGINS: PluggableList = [remarkGfm, remarkMath]

export const MARKDOWN_REHYPE_PLUGINS: PluggableList = [
  [rehypeKatex, { throwOnError: false, strict: false }],
]

const LATEX_COMMAND_RE =
  /\\(?:frac|dfrac|tfrac|sqrt|sum|prod|int|oint|lim|propto|approx|equiv|sim|simeq|cong|leq|le|geq|ge|neq|ne|pm|mp|cdot|times|div|partial|nabla|infty|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega|mathrm|mathbf|mathit|mathcal|mathbb|text|operatorname|left|right|begin|end|hat|bar|tilde|vec|overline|underline|overbrace|underbrace|binom|choose|log|ln|exp|sin|cos|tan|arg|min|max|sup|inf)\b/

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && src[i] === '\\'; i--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

function findFenceEnd(src: string, start: number, fenceChar: string, fenceLen: number): number {
  const firstNewline = src.indexOf('\n', start)
  if (firstNewline === -1) return src.length
  let pos = firstNewline + 1
  while (pos < src.length) {
    const lineEnd = src.indexOf('\n', pos)
    const end = lineEnd === -1 ? src.length : lineEnd
    const line = src.slice(pos, end)
    const trimmed = line.replace(/^ {0,3}/, '')
    let count = 0
    while (count < trimmed.length && trimmed[count] === fenceChar) count++
    if (count >= fenceLen && /^[ \t\r]*$/.test(trimmed.slice(count))) {
      return lineEnd === -1 ? src.length : lineEnd + 1
    }
    if (lineEnd === -1) break
    pos = lineEnd + 1
  }
  return src.length
}

function findClosingInlineCode(src: string, openEnd: number, tickCount: number): number {
  let i = openEnd
  while (i < src.length) {
    if (src[i] === '`') {
      let count = 0
      while (i + count < src.length && src[i + count] === '`') count++
      if (count === tickCount) return i + count
      i += count
      continue
    }
    i++
  }
  return -1
}

function findClosingDoubleDollar(src: string, from: number): number {
  let i = from
  while (i < src.length - 1) {
    if (src[i] === '$' && src[i + 1] === '$' && !isEscaped(src, i)) {
      return i
    }
    i++
  }
  return -1
}

function findClosingSingleDollar(src: string, from: number): number {
  let i = from
  while (i < src.length) {
    if (src[i] === '\n' && src[i + 1] === '\n') return -1
    if (src[i] === '$' && !isEscaped(src, i)) {
      if (src[i + 1] === '$') return -1
      return i
    }
    i++
  }
  return -1
}

function findClosingBracketMath(src: string, from: number): number {
  let i = from
  while (i < src.length - 1) {
    // Stop before a fenced code block so unclosed \[ never swallows code.
    if ((i === 0 || src[i - 1] === '\n') && /^ {0,3}(?:`{3,}|~{3,})/.test(src.slice(i, i + 10))) {
      return -1
    }
    if (src[i] === '\\' && src[i + 1] === ']' && !isEscaped(src, i)) {
      return i
    }
    i++
  }
  return -1
}

function findClosingParenMath(src: string, from: number): number {
  let i = from
  while (i < src.length - 1) {
    if (src[i] === '\n' && src[i + 1] === '\n') return -1
    if ((i === 0 || src[i - 1] === '\n') && /^ {0,3}(?:`{3,}|~{3,})/.test(src.slice(i, i + 10))) {
      return -1
    }
    if (src[i] === '\\' && src[i + 1] === ')' && !isEscaped(src, i)) {
      return i
    }
    i++
  }
  return -1
}

function formatDisplayMath(body: string, linePrefix: string, beforeChar: string, afterChar: string): string {
  const trimmed = body.trim()
  if (!trimmed) return ''

  // Preserve blockquote or list-continuation prefixes when \[...\] starts on its own line.
  if (linePrefix) {
    const cleanPrefix = linePrefix.replace(/\r$/, '')
    const bodyLines = trimmed
      .split(/\r?\n/)
      .map((line) => (cleanPrefix.trim().startsWith('>') ? `${cleanPrefix}${line.replace(/^\s*>\s?/, '')}` : `${cleanPrefix}${line}`))
      .join('\n')
    const trail = afterChar && afterChar !== '\n' ? '\n' : ''
    return `$$\n${bodyLines}\n${cleanPrefix}$$${trail}`
  }

  const lead = !beforeChar || beforeChar === '\n' ? '' : '\n\n'
  const trail = !afterChar || afterChar === '\n' ? '' : '\n\n'
  return `${lead}$$\n${trimmed}\n$$${trail}`
}

/**
 * Normalize LaTeX `\[...\]` and `\(...\)` math delimiters (plus standalone
 * multi-line bare `[ ... ]` LaTeX blocks occasionally emitted by LLMs) into
 * `$...$` / `$$...$$` understood by `remark-math`, while strictly preserving
 * fenced code blocks, inline code spans, and existing `$`/`$$` math blocks.
 */
export function normalizeMathDelimiters(content: string): string {
  if (!content || (!content.includes('\\') && !content.includes('[') && !content.includes('$$'))) {
    return content
  }

  let out = ''
  let i = 0
  const len = content.length

  while (i < len) {
    const atLineStart = i === 0 || content[i - 1] === '\n'

    // 1. Skip fenced code blocks (``` or ~~~) verbatim.
    if (atLineStart) {
      const fenceMatch = content.slice(i, i + 20).match(/^ {0,3}(`{3,}|~{3,})/)
      if (fenceMatch) {
        const fence = fenceMatch[1]
        const end = findFenceEnd(content, i, fence[0], fence.length)
        out += content.slice(i, end)
        i = end
        continue
      }

      // 1b. Standalone multi-line or single-line bare `[ ... ]` block containing unmistakable LaTeX.
      const bareOpenMatch = content.slice(i).match(/^([ \t]*)\[[ \t]*\r?\n/)
      if (bareOpenMatch) {
        const blockStart = i + bareOpenMatch[0].length
        const rest = content.slice(blockStart)
        const closeMatch = rest.match(/\r?\n[ \t]*\]([ \t]*(?:\r?\n|$))/)
        if (closeMatch && closeMatch.index !== undefined) {
          const body = rest.slice(0, closeMatch.index)
          if (
            !body.includes('```') &&
            !body.includes('~~~') &&
            !body.includes('\n\n') &&
            LATEX_COMMAND_RE.test(body)
          ) {
            const prefix = bareOpenMatch[1]
            const afterCloseIdx = blockStart + closeMatch.index + closeMatch[0].length
            const formatted = formatDisplayMath(body, prefix, content[i - 1] ?? '', content[afterCloseIdx] ?? '')
            out += prefix + formatted + (closeMatch[1].includes('\n') ? '\n' : '')
            i = afterCloseIdx
            continue
          }
        }
      }

      const bareSingleLineMatch = content.slice(i).match(/^([ \t]*)\[([^\n]+)\]([ \t]*(?:\r?\n|$))/)
      if (bareSingleLineMatch) {
        const body = bareSingleLineMatch[2]
        if (!body.includes('`') && !body.includes('](') && LATEX_COMMAND_RE.test(body)) {
          const prefix = bareSingleLineMatch[1]
          const afterCloseIdx = i + bareSingleLineMatch[0].length
          const formatted = formatDisplayMath(body, prefix, content[i - 1] ?? '', content[afterCloseIdx] ?? '')
          out += prefix + formatted + (bareSingleLineMatch[3].includes('\n') ? '\n' : '')
          i = afterCloseIdx
          continue
        }
      }

      // 1c. Standalone single-line `$$ ... $$` on its own line -> multi-line `$$` so remark-math
      // renders it in display mode (`.katex-display`) rather than inline math.
      const singleLineDisplayDollar = content.slice(i).match(/^([ \t]*)\$\$([^\n$]+)\$\$([ \t]*(?:\r?\n|$))/)
      if (singleLineDisplayDollar && singleLineDisplayDollar[2].trim()) {
        const prefix = singleLineDisplayDollar[1]
        const afterCloseIdx = i + singleLineDisplayDollar[0].length
        const formatted = formatDisplayMath(
          singleLineDisplayDollar[2],
          prefix,
          content[i - 1] ?? '',
          content[afterCloseIdx] ?? '',
        )
        out += prefix + formatted + (singleLineDisplayDollar[3].includes('\n') ? '\n' : '')
        i = afterCloseIdx
        continue
      }
    }

    const ch = content[i]

    // 2. Skip inline code spans (`...`) verbatim.
    if (ch === '`') {
      let tickCount = 0
      while (i + tickCount < len && content[i + tickCount] === '`') tickCount++
      const closeEnd = findClosingInlineCode(content, i + tickCount, tickCount)
      if (closeEnd !== -1) {
        out += content.slice(i, closeEnd)
        i = closeEnd
        continue
      }
      out += content.slice(i, i + tickCount)
      i += tickCount
      continue
    }

    // 3. Preserve existing $$...$$ and $...$ math spans verbatim so inner \\ or \[ is untouched.
    if (ch === '$' && !isEscaped(content, i)) {
      if (content[i + 1] === '$') {
        const closeIdx = findClosingDoubleDollar(content, i + 2)
        if (closeIdx !== -1) {
          out += content.slice(i, closeIdx + 2)
          i = closeIdx + 2
          continue
        }
        out += '$$'
        i += 2
        continue
      }
      // Only treat single `$` as a math span when it looks like math (not currency like "$50 ").
      const nextCh = content[i + 1]
      if (nextCh && !/\s/.test(nextCh)) {
        const closeIdx = findClosingSingleDollar(content, i + 1)
        if (closeIdx !== -1 && !/\s/.test(content[closeIdx - 1]) && !/\d/.test(content[closeIdx + 1] ?? '')) {
          out += content.slice(i, closeIdx + 1)
          i = closeIdx + 1
          continue
        }
      }
      out += '$'
      i++
      continue
    }

    // 4. Convert LaTeX \[ ... \] display math and \( ... \) inline math.
    if (ch === '\\' && !isEscaped(content, i)) {
      const next = content[i + 1]
      if (next === '[') {
        const closeIdx = findClosingBracketMath(content, i + 2)
        if (closeIdx !== -1) {
          const body = content.slice(i + 2, closeIdx)
          if (body.trim()) {
            const lineStartIdx = content.lastIndexOf('\n', i - 1) + 1
            const beforeOnLine = content.slice(lineStartIdx, i)
            const linePrefix = /^[ \t>]*(?:>[ \t]*)?$/.test(beforeOnLine) && beforeOnLine.length > 0 ? beforeOnLine : ''
            const formatted = formatDisplayMath(
              body,
              linePrefix,
              content[i - 1] ?? '',
              content[closeIdx + 2] ?? '',
            )
            out += formatted
            i = closeIdx + 2
            continue
          }
        }
      } else if (next === '(') {
        const closeIdx = findClosingParenMath(content, i + 2)
        if (closeIdx !== -1) {
          const body = content.slice(i + 2, closeIdx).trim()
          if (body) {
            out += `$${body}$`
            i = closeIdx + 2
            continue
          }
        }
      }
    }

    out += ch
    i++
  }

  return out
}
