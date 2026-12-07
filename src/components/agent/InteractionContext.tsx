import { MarkdownContent } from '@/components/common/MarkdownContent'
import type { InteractionAttachment } from '@/types'

function safeImageUrl(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
    const parsed = new URL(value, base)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'blob:') {
      return parsed.toString()
    }
  } catch {
    return null
  }
  return null
}

export function InteractionContext({
  context,
  markdown,
  attachments,
  lang,
}: {
  context?: string
  markdown?: string
  attachments?: InteractionAttachment[]
  lang: 'zh' | 'en'
}) {
  const plain = (context ?? '').trim()
  const rich = (markdown ?? '').trim()
  const images = (attachments ?? []).flatMap((item) => {
    if (item.type !== 'image') return []
    const safeUrl = safeImageUrl(item.url)
    return safeUrl ? [{ ...item, safeUrl }] : []
  })

  if (!plain && !rich && images.length === 0) return null

  return (
    <div className="mb-3 space-y-2">
      {plain && (
        <p className="text-[11px] leading-relaxed text-[var(--color-text-secondary)]">{plain}</p>
      )}
      {rich && (
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)]/60 px-3 py-2 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
          <MarkdownContent content={rich} />
        </div>
      )}
      {images.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {images.map((image) => (
            <figure key={`${image.safeUrl}-${image.caption ?? image.alt ?? ''}`} className="min-w-0 overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)]">
              <a href={image.safeUrl} target="_blank" rel="noreferrer" className="block">
                <img
                  src={image.safeUrl}
                  alt={image.alt ?? (lang === 'zh' ? '交互附图' : 'Interaction image')}
                  loading="lazy"
                  className="max-h-56 w-full object-contain"
                />
              </a>
              {image.caption && (
                <figcaption className="border-t border-[var(--color-border)] px-2 py-1 text-[10px] text-[var(--color-text-muted)]">
                  {image.caption}
                </figcaption>
              )}
            </figure>
          ))}
        </div>
      )}
    </div>
  )
}
