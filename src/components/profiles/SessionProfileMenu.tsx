import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { t, type I18nKey } from '@/i18n'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/agentStore'
import { useProfilesStore } from '@/stores/profilesStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { AgentProfile, BuiltinAgentProfile, ManualAgentProfile } from '@/types'

const names: Record<BuiltinAgentProfile, I18nKey> = {
  normal: 'normalMode', engineer: 'engineerMode', research: 'researchMode', team: 'teamMode',
}
const row = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-[var(--color-bg-hover)] focus-visible:outline-[var(--color-accent)]'

export function SessionProfileMenu({ threadId, automatic, active, restore, disabled, moduleSelected, select }: {
  threadId: string | null
  automatic: boolean
  active?: ManualAgentProfile
  restore: ManualAgentProfile
  disabled: boolean
  moduleSelected: boolean
  select: (id: AgentProfile) => void
}) {
  const lang = useSettingsStore(s => s.language)
  const custom = useProfilesStore(s => s.customProfiles)
  const descriptions = useProfilesStore(s => s.builtinDescriptions)
  const [open, setOpen] = useState(false)
  const decision = useAgentStore(s => s.lastAutoDecision)
  const previous = useRef(decision)
  const [burstFor, setBurstFor] = useState<ManualAgentProfile>()
  const burst = automatic && !!burstFor && burstFor === active
  useLayoutEffect(() => {
    // Mounting a different session or restoring a pin is not a new decision.
    if (decision === previous.current) return
    previous.current = decision
    if (!automatic || moduleSelected || !decision || decision.sessionId !== threadId ||
      decision.profile !== active || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    setBurstFor(decision.profile)
  }, [decision, active, automatic, moduleSelected, threadId])
  useLayoutEffect(() => {
    if (!burstFor) return
    if (!burst) { setBurstFor(undefined); return }
    const cleanup = window.setTimeout(() => setBurstFor(undefined), 700)
    return () => window.clearTimeout(cleanup)
  }, [burstFor, burst])
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const id = useId()
  const expanded = open && !disabled
  const options = [
    ...(Object.keys(names) as BuiltinAgentProfile[]).map(key => ({
      id: key, name: t(names[key], lang), description: descriptions[key], slug: '',
    })),
    ...custom,
  ]
  const label = options.find(p => p.id === active)?.name ?? t('profilePending', lang)
  const hint = t(moduleSelected ? 'profileModule' : 'profileFirstTurn', lang)
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!expanded) {
      if (disabled) setOpen(false)
      return
    }
    const panel = popup.current!
    const button = trigger.current!
    function position() {
      const rect = button.getBoundingClientRect()
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8)) + 'px'
      panel.style.top = rect.bottom + 6 + 'px'
      panel.style.maxHeight = Math.max(80, window.innerHeight - rect.bottom - 14) + 'px'
    }
    function dismiss(e: Event) {
      if (!panel.contains(e.target as Node) && !button.contains(e.target as Node)) setOpen(false)
    }
    position()
    panel.querySelector('input')?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [expanded, disabled])

  return (
    <div className="shrink-0" data-testid="agent-profile-switcher">
      <button ref={trigger} type="button" data-testid="profile-trigger"
        data-profile-id={active ?? 'pending'} data-auto={automatic}
        disabled={disabled} aria-expanded={expanded} aria-haspopup="dialog" aria-controls={expanded ? id : undefined}
        title={automatic ? label + ' · ' + hint : label}
        onClick={() => setOpen(!expanded)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) }
          if (e.key === 'Escape') close()
        }}
        className={cn(
          'inline-flex h-[30px] items-center justify-center gap-1.5 rounded-full border px-2.5 text-xs font-medium hover:border-[var(--color-accent)] disabled:cursor-not-allowed',
          !burst && 'disabled:opacity-60',
          lang === 'zh' ? 'w-[127px]' : 'w-[178px]',
          automatic ? 'border-[var(--color-accent)]/30 bg-[var(--color-accent)]/10'
            : 'border-[var(--color-border)] bg-[var(--color-bg-tertiary)]',
        )}>
        <span className={cn('inline-flex shrink-0 items-center gap-1', automatic ? 'text-[var(--profile-auto-text)]' : 'text-[var(--color-text-secondary)]')}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d={automatic ? 'M3 8h17l-4-4M21 16H4l4 4' : 'm15 3 6 6-4 1-5 5-1 5-7-7 5-1 5-5zM8 16l-5 5'} />
          </svg>
          {t(automatic ? 'autoProfile' : 'profilePinned', lang)}
        </span>
        <span aria-hidden="true">·</span>
        <span className="relative min-w-0">
          <span className={cn('block truncate', burst && 'profile-pop')}>{label}</span>
          {burst && <span aria-hidden="true" className="profile-burst" data-testid="profile-burst">
            {Array.from({ length: 10 }, (_, i) => <i key={i} style={{ '--angle': (18 + 36 * i) + 'deg' } as CSSProperties} />)}
          </span>}
        </span>
        <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={cn('shrink-0', expanded && 'rotate-180')}><path d="m6 9 6 6 6-6" /></svg>
      </button>

      {expanded && createPortal(
        <div id={id} ref={popup} role="dialog" aria-labelledby={id + '-auto'} data-testid="profile-menu"
          className="fixed z-50 w-[192px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-1.5 text-xs text-[var(--color-text-primary)] shadow-xl"
          onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}>
          <label className={cn(row, 'cursor-pointer justify-between')}>
            <span className="min-w-0"><span id={id + '-auto'} className="font-semibold">{t('autoProfile', lang)}</span>
              <span className="mt-1 block leading-relaxed text-[var(--color-text-secondary)]" id={id + '-hint'}>{hint}</span>
            </span>
            <input className="peer sr-only" type="checkbox" aria-labelledby={id + '-auto'} aria-describedby={id + '-hint'}
              checked={automatic} onChange={e => { select(e.target.checked ? 'auto' : restore); close() }} />
            <span aria-hidden="true" className={cn(
              'flex h-[18px] w-[30px] shrink-0 items-center rounded-full p-0.5 peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--color-accent)] peer-focus-visible:ring-offset-2',
              automatic ? 'justify-end bg-[var(--color-accent)]' : 'bg-slate-500',
            )}><span className="h-3.5 w-3.5 rounded-full bg-white" /></span>
          </label>
          <div className="mt-1 border-t border-[var(--color-border)] px-2.5 pt-2 pb-1 text-[var(--color-text-secondary)]">{t('profilePin', lang)}</div>
          {options.map(p => (
            <div key={p.id} className="flex items-center">
              <button type="button" data-profile-id={p.id} aria-pressed={!automatic && active === p.id}
                className={cn(row, 'min-w-0 aria-pressed:bg-[var(--color-accent)]/10')}
                title={p.description || p.name}
                onClick={() => { select(p.id); close() }}>
                <span className="truncate">{p.name}</span>
                {(p.id === 'team' || (p.slug && !p.description)) && <span className="shrink-0 text-[11px] text-[var(--color-text-secondary)]">{t('profileManualOnly', lang)}</span>}
                {!automatic && active === p.id && <span className="ml-auto" aria-hidden="true">✓</span>}
              </button>
              {p.slug && <button type="button" className="shrink-0 rounded p-2 hover:bg-[var(--color-bg-hover)]"
                aria-label={t('customProfileEditHint', lang) + ': ' + p.name}
                onClick={() => { close(); useProfilesStore.getState().openEditModal(p.slug) }}>✎</button>}
            </div>
          ))}
          <button type="button" data-testid="add-custom-profile-btn" className={cn(row, 'mt-1 border-t border-[var(--color-border)]')}
            onClick={() => { close(); useProfilesStore.getState().openCreateModal() }}>
            <span aria-hidden="true">＋</span>{t('profileCreate', lang)}
          </button>
        </div>, document.body,
      )}
    </div>
  )
}
