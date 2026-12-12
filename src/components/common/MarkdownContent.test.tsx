import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { MarkdownContent } from './MarkdownContent'
import { normalizeMathDelimiters } from '@/lib/markdownMath'

describe('normalizeMathDelimiters', () => {
  it('converts LaTeX \\[...\\] display math and \\(...\\) inline math to $$ and $', () => {
    const input = '信号公式如下：\\[ S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2} \\] 其中 \\(TR\\) 和 \\(T_1\\) 为参数。'
    const normalized = normalizeMathDelimiters(input)
    expect(normalized).toContain('$$\nS \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}\n$$')
    expect(normalized).toContain('$TR$')
    expect(normalized).toContain('$T_1$')
  })

  it('converts standalone multi-line and single-line bare bracket LaTeX blocks emitted by LLMs', () => {
    const multiline = 'Spin-echo signal:\n[\nS \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}\n]\nEnd.'
    expect(normalizeMathDelimiters(multiline)).toContain('$$\nS \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}\n$$')

    const singleLine = 'MRI equation:\n[ S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2} ]\nDone.'
    expect(normalizeMathDelimiters(singleLine)).toContain('$$\nS \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2}\n$$')

    const singleLineDollar = 'Equation:\n$$ E = mc^2 $$\nDone.'
    expect(normalizeMathDelimiters(singleLineDollar)).toContain('$$\nE = mc^2\n$$')
  })

  it('does not convert standalone non-LaTeX bracket lines like [PASS] or [1, 2, 3]', () => {
    const input = '[PASS]\n[1, 2, 3]\n[see notes](https://example.com)\n[link](https://example.com) and [\\alpha]'
    expect(normalizeMathDelimiters(input)).toBe(input)
  })

  it('handles inner square brackets inside standalone LaTeX display lines', () => {
    const input = '[ f(x) = \\sum_{i=1}^n [x_i - \\mu]^2 ]'
    expect(normalizeMathDelimiters(input)).toBe('$$\nf(x) = \\sum_{i=1}^n [x_i - \\mu]^2\n$$')
  })

  it('does not touch fenced code blocks, inline code, links, or JSON arrays', () => {
    const input = [
      'Inline code `\\[a + b\\]` and `\\(x\\)`.',
      '```python',
      'pattern = r"\\(foo\\) \\[bar\\]"',
      'arr = [\n  "\\alpha",\n]',
      '```',
      'A [link](https://example.com) and JSON:',
      '[',
      '  1, 2, 3',
      ']',
    ].join('\n')
    expect(normalizeMathDelimiters(input)).toBe(input)
  })

  it('does not let a single currency $ block subsequent \\(...\\) conversion', () => {
    const input = 'Budget is $50 per scan and \\(TE < T_2\\).'
    expect(normalizeMathDelimiters(input)).toBe('Budget is $50 per scan and $TE < T_2$.')
  })

  it('leaves existing $$...$$ blocks (including aligned linebreaks) untouched', () => {
    const input = '$$\n\\begin{aligned}\na &= b \\\\[4pt]\nc &= d\n\\end{aligned}\n$$'
    expect(normalizeMathDelimiters(input)).toBe(input)
  })

  it('preserves blockquote prefixes for display math', () => {
    const input = '> \\[ E = mc^2 \\]'
    expect(normalizeMathDelimiters(input)).toBe('> $$\n> E = mc^2\n> $$')
  })
})

describe('MarkdownContent math rendering', () => {
  it('renders \\[ S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2} \\] with KaTeX display mode', () => {
    const { container } = render(
      <MarkdownContent content={'MRI 信号方程：\n\\[ S \\propto PD\\,(1-e^{-TR/T_1})\\,e^{-TE/T_2} \\]'} />,
    )
    const display = container.querySelector('.katex-display')
    expect(display).toBeTruthy()
    expect(display?.querySelector('.katex')).toBeTruthy()
    // Should not fall back to CommonMark-unescaped literal brackets or commas.
    expect(container.textContent).not.toContain('PD,(1-e')
    expect(container.textContent).not.toContain('[ S \\propto')
  })

  it('renders inline \\(...\\), $...$, and block $$...$$ formulas via KaTeX', () => {
    const { container } = render(
      <MarkdownContent content={'Inline \\(T_1\\) and $T_2$ with block:\n\n$$\n\\frac{TR}{T_1}\n$$'} />,
    )
    const katexNodes = container.querySelectorAll('.katex')
    expect(katexNodes.length).toBeGreaterThanOrEqual(3)
    expect(container.querySelector('.katex-display')).toBeTruthy()
  })

  it('does not render code block LaTeX as KaTeX', () => {
    const { container } = render(
      <MarkdownContent content={'```tex\n\\[ S \\propto PD \\]\n```\nInline `\\(x^2\\)`'} />,
    )
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.textContent).toContain('\\[ S \\propto PD \\]')
    expect(container.textContent).toContain('\\(x^2\\)')
  })

  it('tolerates incomplete streaming formulas and invalid LaTeX without throwing', () => {
    const { container } = render(
      <MarkdownContent content={'Streaming \\[ S \\propto PD and invalid $\\notarealcommand{1}$'} />,
    )
    expect(container.textContent).toContain('Streaming')
    // Raw HTML remains stripped via skipHtml.
    const { container: xss } = render(<MarkdownContent content={'Safe <script>alert(1)</script> \\(x\\)'} />)
    expect(xss.querySelector('script')).toBeNull()
    expect(xss.querySelector('.katex')).toBeTruthy()
  })
})
