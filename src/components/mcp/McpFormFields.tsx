import type { ReactNode } from 'react'

export const inputClass =
  'w-full h-9 bg-[var(--color-input-bg,var(--color-bg-primary))] text-[var(--color-text-primary)] text-sm rounded-lg px-3 border border-[var(--color-border)] outline-none focus:border-[var(--color-accent)]'
export const textareaClass =
  'w-full bg-[var(--color-input-bg,var(--color-bg-primary))] text-[var(--color-text-primary)] text-xs font-mono rounded-lg px-3 py-2 border border-[var(--color-border)] outline-none focus:border-[var(--color-accent)]'
export const primaryButton =
  'px-3 h-9 text-sm rounded-lg bg-[var(--color-accent)] text-white font-medium transition-colors hover:bg-[var(--color-accent)]/80 disabled:opacity-50 disabled:cursor-not-allowed'
export const secondaryButton =
  'px-3 h-9 text-sm rounded-lg border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed'

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-[var(--color-text-secondary)]">{label}</span>
      {children}
    </label>
  )
}

/** "KEY=value" (env) or "Key: value" (headers), one per line. */
export function parsePairs(text: string, separator: '=' | ':'): Record<string, string> {
  const pairs: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const at = line.indexOf(separator)
    if (at <= 0) continue
    pairs[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return pairs
}
