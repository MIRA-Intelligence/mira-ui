import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { createDirectory, listDirectory } from '@/services/fs'
import { useSettingsStore } from '@/stores/settingsStore'
import type { FsEntry, FsListing, FsRoot } from '@/types'

/** Paths arrive POSIX from the engine; normalize so prefix checks also work on Windows hosts. */
function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
}

/** Breadcrumb from the root down to the directory currently listed. */
function breadcrumbTrail(listing: FsListing): { name: string; path: string }[] {
  const rootPath = listing.root_path.replace(/[\\/]+$/, '')
  const root = normalizePath(rootPath)
  const current = normalizePath(listing.path)
  const trail = [{ name: '', path: rootPath }]
  if (current === root || !current.startsWith(`${root}/`)) return trail
  const sep = listing.path.includes('\\') && !listing.path.includes('/') ? '\\' : '/'
  let base = rootPath
  for (const name of current.slice(root.length + 1).split('/').filter(Boolean)) {
    base = `${base}${sep}${name}`
    trail.push({ name, path: base })
  }
  return trail
}

function HintBadge({ hint }: { hint: NonNullable<FsEntry['hint']> }) {
  return (
    <span className="px-1 py-[1px] rounded bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)] text-[9px] uppercase tracking-wide">
      {hint}
    </span>
  )
}

export interface PathInputProps {
  value: string
  onChange: (path: string) => void
  root: FsRoot
  /** Where the dialog starts when the typed value is still relative or empty. */
  initialPath?: string
  placeholder?: string
  disabled?: boolean
  /** Applied to the wrapper so a form can size the whole control. */
  className?: string
  onBrowse?: () => void
}

/**
 * Text field plus a "Browse…" button. Typing edits the path directly and Enter
 * commits it; the dialog writes the chosen absolute path back through `onChange`.
 */
export function PathInput({
  value,
  onChange,
  root,
  initialPath,
  placeholder,
  disabled,
  className,
  onBrowse,
}: PathInputProps) {
  const lang = useSettingsStore((s) => s.language)
  const [draft, setDraft] = useState(value)
  const [open, setOpen] = useState(false)

  // Keep the field in sync when the parent replaces the value (e.g. after a pick).
  useEffect(() => {
    setDraft(value)
  }, [value])

  const browse = () => {
    onBrowse?.()
    setOpen(true)
  }

  // An absolute value is what the user is looking at; a relative default should
  // start at the caller's project directory instead of the root.
  const startPath = isAbsolutePath(draft.trim()) ? draft.trim() : initialPath

  return (
    <>
      <div className={cn('flex items-center gap-1.5 min-w-0', className)}>
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              onChange(draft)
            }
          }}
          onBlur={() => {
            if (draft !== value) onChange(draft)
          }}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={placeholder ? `${t('pathDialogTitle', lang)}: ${placeholder}` : t('pathDialogTitle', lang)}
          className="flex-1 min-w-0 rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2 py-1 font-mono disabled:opacity-50"
        />
        <button
          type="button"
          onClick={browse}
          disabled={disabled}
          className="shrink-0 px-2 py-1 rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
        >
          {t('browse', lang)}…
        </button>
      </div>

      <PathDialog
        open={open}
        root={root}
        initialPath={startPath || undefined}
        onSelect={(path) => {
          setDraft(path)
          onChange(path)
          setOpen(false)
        }}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

export interface PathDialogProps {
  open: boolean
  root: FsRoot
  initialPath?: string
  onSelect: (path: string) => void
  onClose: () => void
  selectLabel?: string
  kind?: 'dir' | 'file'
}

/**
 * A Windows-style open dialog: browse the two engine roots or type a path.
 * Service failures stay inside the panel; nothing is thrown to the page.
 */
export function PathDialog({
  open,
  root,
  initialPath,
  onSelect,
  onClose,
  selectLabel,
  kind = 'dir',
}: PathDialogProps) {
  const lang = useSettingsStore((s) => s.language)
  const [activeRoot, setActiveRoot] = useState<FsRoot>(root)
  const [listing, setListing] = useState<FsListing | null>(null)
  const [typed, setTyped] = useState(initialPath ?? '')
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<FsEntry | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [creatingBusy, setCreatingBusy] = useState(false)
  /** Only the latest navigation may write its result. */
  const requestSeq = useRef(0)

  const load = useCallback(async (targetRoot: FsRoot, path?: string) => {
    const seq = ++requestSeq.current
    setLoading(true)
    setError(null)
    try {
      const next = await listDirectory({ root: targetRoot, path: path?.trim() || undefined, limit: 500 })
      if (seq !== requestSeq.current) return
      setListing(next)
      setTyped(next.path)
      setSelected(null)
    } catch (err) {
      if (seq !== requestSeq.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setActiveRoot(root)
    setFilter('')
    setSelected(null)
    setError(null)
    setCreating(false)
    setNewName('')
    setTyped(initialPath ?? '')
    void load(root, initialPath)
  }, [open, root, initialPath, load])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const entries = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const all = listing?.entries ?? []
    // Keep the engine's order (directories first); only drop non-matches.
    return needle ? all.filter((entry) => entry.name.toLowerCase().includes(needle)) : all
  }, [filter, listing])

  const crumbs = useMemo(() => (listing ? breadcrumbTrail(listing) : []), [listing])

  if (!open) return null

  const rootLabel = (value: FsRoot) => (
    value === 'workspace' ? t('pathRootWorkspace', lang) : t('pathRootMira', lang)
  )

  const switchRoot = (next: FsRoot) => {
    if (next === activeRoot) return
    setActiveRoot(next)
    setFilter('')
    setSelected(null)
    setCreating(false)
    setNewName('')
    setTyped('')
    void load(next)
  }

  const create = async () => {
    const name = newName.trim()
    if (!listing || !name || creatingBusy) return
    setCreatingBusy(true)
    setError(null)
    try {
      await createDirectory({ root: activeRoot, path: listing.path, name })
      setCreating(false)
      setNewName('')
      await load(activeRoot, listing.path)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreatingBusy(false)
    }
  }

  const canSelect = kind === 'file' ? selected?.kind === 'file' : Boolean(listing)
  const choose = () => {
    if (kind === 'file') {
      if (selected?.kind === 'file') onSelect(selected.path)
      return
    }
    // A directory row wins; otherwise picking nothing means "the folder I am in".
    if (selected?.kind === 'dir') onSelect(selected.path)
    else if (listing) onSelect(listing.path)
  }

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('pathDialogTitle', lang)}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-[640px] max-h-[88vh] flex flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-xl overflow-hidden"
      >
        <div className="px-3 py-2 border-b border-[var(--color-border)] shrink-0 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void load(activeRoot, typed)
                }
              }}
              aria-label={t('pathDialogTitle', lang)}
              className="flex-1 min-w-[150px] rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-xs font-mono"
            />
            <button
              type="button"
              onClick={() => void load(activeRoot, typed)}
              disabled={loading}
              className="px-2 py-1 text-xs rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
            >
              {t('pathGo', lang)}
            </button>
            <button
              type="button"
              onClick={() => {
                if (listing?.parent) void load(activeRoot, listing.parent)
              }}
              disabled={loading || !listing?.parent}
              className="px-2 py-1 text-xs rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
            >
              {t('pathUp', lang)}
            </button>
            <div className="flex rounded border border-[var(--color-border)] overflow-hidden">
              {(['workspace', 'mira'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  data-testid={`path-root-${value}`}
                  onClick={() => switchRoot(value)}
                  aria-pressed={activeRoot === value}
                  className={cn(
                    'px-2 py-1 text-[11px]',
                    activeRoot === value
                      ? 'bg-[var(--color-accent)] text-white'
                      : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]',
                  )}
                >
                  {rootLabel(value)}
                </button>
              ))}
            </div>
          </div>

          {crumbs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              {crumbs.map((crumb, index) => (
                <Fragment key={`${crumb.path}-${index}`}>
                  {index > 0 && <span className="text-[var(--color-text-muted)]">/</span>}
                  <button
                    type="button"
                    data-testid={`path-crumb-${index}`}
                    onClick={() => void load(activeRoot, crumb.path)}
                    className={cn(
                      'truncate max-w-[180px]',
                      index === crumbs.length - 1
                        ? 'text-[var(--color-text-primary)] cursor-default'
                        : 'text-[var(--color-accent)] hover:underline',
                    )}
                  >
                    {index === 0 ? rootLabel(activeRoot) : crumb.name}
                  </button>
                </Fragment>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={t('pathFilter', lang)}
              aria-label={t('pathFilter', lang)}
              className="flex-1 min-w-[120px] rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-[11px]"
            />
            <button
              type="button"
              onClick={() => setCreating((value) => !value)}
              disabled={!listing || creatingBusy}
              className="px-2 py-1 text-[11px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
            >
              {t('pathNewFolder', lang)}
            </button>
          </div>

          {creating && (
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void create()
                  } else if (event.key === 'Escape') {
                    event.stopPropagation()
                    setCreating(false)
                    setNewName('')
                  }
                }}
                placeholder={t('pathFolderNamePlaceholder', lang)}
                aria-label={t('pathFolderNamePlaceholder', lang)}
                autoFocus
                className="flex-1 min-w-[120px] rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-[11px] font-mono"
              />
              <button
                type="button"
                onClick={() => void create()}
                disabled={!newName.trim() || creatingBusy}
                className="px-2 py-1 text-[11px] rounded bg-[var(--color-accent)] text-white font-medium hover:opacity-90 disabled:opacity-50"
              >
                {t('pathCreate', lang)}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreating(false)
                  setNewName('')
                }}
                className="px-2 py-1 text-[11px] rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
              >
                {t('cancel', lang)}
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-2 py-1 text-[11px] text-[var(--color-error)] break-words"
            >
              {error}
            </div>
          )}
        </div>

        <div className="flex-1 min-h-[120px] max-h-[48vh] overflow-auto py-1">
          {loading && entries.length === 0 && (
            <p className="px-3 py-2 text-[11px] text-[var(--color-text-muted)]">{t('loading', lang)}</p>
          )}
          {!loading && !error && entries.length === 0 && (
            <p className="px-3 py-2 text-[11px] text-[var(--color-text-muted)]">{t('pathEmpty', lang)}</p>
          )}
          {entries.map((entry) => {
            const selectable = entry.kind === 'dir' || kind === 'file'
            return (
              <button
                key={entry.path}
                type="button"
                data-testid={`fs-entry-${entry.name}`}
                aria-selected={selected?.path === entry.path}
                onClick={() => {
                  if (selectable) setSelected(entry)
                }}
                onDoubleClick={() => {
                  if (entry.kind === 'dir') {
                    setFilter('')
                    void load(activeRoot, entry.path)
                  } else if (kind === 'file') {
                    setSelected(entry)
                  }
                }}
                className={cn(
                  'w-full flex items-center gap-2 px-3 py-1 text-left text-xs',
                  selected?.path === entry.path
                    ? 'bg-[var(--color-accent)]/15 text-[var(--color-text-primary)]'
                    : cn(
                        'hover:bg-[var(--color-bg-hover)]',
                        selectable ? 'text-[var(--color-text-secondary)]' : 'text-[var(--color-text-muted)]',
                      ),
                )}
              >
                <span aria-hidden className="w-3 shrink-0 text-[var(--color-text-muted)]">
                  {entry.kind === 'dir' ? '▸' : '·'}
                </span>
                <span className="truncate font-mono">{entry.name}</span>
                {entry.hint && <HintBadge hint={entry.hint} />}
              </button>
            )
          })}
        </div>

        <div className="flex items-center justify-end gap-2 px-3 py-2 border-t border-[var(--color-border)] shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 text-xs rounded border border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
          >
            {t('cancel', lang)}
          </button>
          <button
            type="button"
            onClick={choose}
            disabled={!canSelect}
            className="px-3 py-1 text-xs rounded bg-[var(--color-accent)] text-white font-medium hover:opacity-90 disabled:opacity-50"
          >
            {selectLabel ?? t('pathSelect', lang)}
          </button>
        </div>
      </div>
    </div>
  )
}
