import type { ComponentPropsWithoutRef } from 'react'
import { t } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'

function origin(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * Whether an image source would be fetched from somewhere other than this app
 * or the engine. Loading it would tell that host the page was opened, and a
 * prompt-injected URL could carry chat content in its query string.
 */
export function isRemoteImage(src: string | undefined, apiUrl = useSettingsStore.getState().apiUrl): boolean {
  if (!src) return false
  let url: URL
  try {
    url = new URL(src, window.location.href)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  return url.origin !== window.location.origin && url.origin !== origin(apiUrl)
}

/** Markdown `img`: remote images become a link the user can choose to open. */
export function MarkdownImage({ src, alt, node: _node, ...rest }: ComponentPropsWithoutRef<'img'> & { node?: unknown }) {
  const lang = useSettingsStore((s) => s.language)
  const apiUrl = useSettingsStore((s) => s.apiUrl)
  const source = typeof src === 'string' ? src : undefined
  if (!isRemoteImage(source, apiUrl)) return <img src={source} alt={alt} {...rest} />
  return (
    <a
      href={source}
      target="_blank"
      rel="noreferrer"
      title={t('remoteImageHint', lang, { url: source ?? '' })}
      className="inline-flex items-center gap-1 rounded border border-[var(--color-border)] px-1.5 py-0.5 text-xs text-[var(--color-accent)] underline-offset-2 hover:underline"
    >
      <span aria-hidden>🖼</span>
      {alt || t('remoteImage', lang)}
    </a>
  )
}
