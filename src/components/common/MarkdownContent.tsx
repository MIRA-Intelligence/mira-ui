import { memo, useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { MarkdownImage } from '@/components/markdown/MarkdownImage'
import {
  MARKDOWN_REHYPE_PLUGINS,
  MARKDOWN_REMARK_PLUGINS,
  normalizeMathDelimiters,
} from '@/lib/markdownMath'

const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="mb-2 ml-5 list-disc">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2 ml-5 list-decimal">{children}</ol>,
  li: ({ children }) => <li className="mb-1">{children}</li>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-[var(--color-accent)] underline underline-offset-2"
    >
      {children}
    </a>
  ),
  code: ({ className, children }) => {
    const isBlock = className?.startsWith('language-')
    if (isBlock) {
      return (
        <code className="block overflow-x-auto rounded-md bg-[var(--color-bg-tertiary)] px-3 py-2 font-mono text-xs">
          {children}
        </code>
      )
    }
    return (
      <code className="rounded bg-[var(--color-bg-tertiary)] px-1 py-0.5 font-mono text-xs">
        {children}
      </code>
    )
  },
  pre: ({ children }) => <pre className="mb-2">{children}</pre>,
  blockquote: ({ children }) => (
    <blockquote className="mb-2 border-l-2 border-[var(--color-border)] pl-3 text-[var(--color-text-muted)]">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-2 border-[var(--color-border)]" />,
  img: MarkdownImage,
  table: ({ children }) => (
    <div className="mb-2 overflow-x-auto">
      <table className="min-w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="border-b border-[var(--color-border)]">{children}</thead>,
  th: ({ children }) => <th className="px-2 py-1 text-left font-medium text-[var(--color-text-muted)]">{children}</th>,
  td: ({ children }) => <td className="px-2 py-1 align-top">{children}</td>,
}

export const MarkdownContent = memo(function MarkdownContent({ content }: { content: string }) {
  const normalized = useMemo(() => normalizeMathDelimiters(content), [content])
  return (
    <ReactMarkdown
      remarkPlugins={MARKDOWN_REMARK_PLUGINS}
      rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
      components={MARKDOWN_COMPONENTS}
      skipHtml
    >
      {normalized}
    </ReactMarkdown>
  )
})
