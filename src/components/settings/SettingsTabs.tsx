import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { useSettingsStore, type Language, type SettingsTab } from '@/stores/settingsStore'

const tabs = [
  ['connection', 'connection'],
  ['general', 'general'],
  ['literature', 'literatureSources'],
  ['vault', 'vaultTitle'],
  ['privacy', 'settingsPrivacy'],
  ['mesh', 'settingsMesh'],
  ['account', 'accountTitle'],
  ['updates', 'appUpdatesTitle'],
  ['support', 'settingsSupport'],
] as const

// Both levels of tabs use automatic activation with the arrow keys.
export function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
  const index = buttons.indexOf(event.target as HTMLButtonElement)
  if (index < 0) return
  let next: number
  switch (event.key) {
    case 'ArrowRight': next = (index + 1) % buttons.length; break
    case 'ArrowLeft': next = (index + buttons.length - 1) % buttons.length; break
    case 'Home': next = 0; break
    case 'End': next = buttons.length - 1; break
    default: return
  }
  event.preventDefault()
  buttons[next].focus()
  buttons[next].click()
}

export function SettingsTabs({ lang, showAccount = true }: { lang: Language; showAccount?: boolean }) {
  const active = useSettingsStore((state) => state.settingsTab)
  const select = useSettingsStore((state) => state.setSettingsTab)
  const nav = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const opener = document.activeElement
    nav.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus() }
  }, [])
  return (
    <div ref={nav} role="tablist" aria-label={t('settings', lang)} onKeyDown={navigateTabs}
      className="flex shrink-0 flex-wrap gap-x-1 border-b border-[var(--color-border)] px-3 sm:px-5">
      {tabs
        .filter(([id]) => (id !== 'updates' || window.electronAPI) && (id !== 'account' || showAccount))
        .map(([id, label]) => (
        <button key={id} id={`settings-tab-${id}`} type="button" role="tab"
          aria-selected={active === id} aria-controls={`settings-panel-${id}`}
          tabIndex={active === id ? 0 : -1} onClick={() => select(id)}
          className={cn('border-b-2 px-2.5 py-2.5 text-sm font-medium focus-visible:outline-offset-[-3px] sm:px-3',
            active === id
              ? 'border-[var(--color-accent)] text-[var(--color-accent)]'
              : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]')}>
          {t(label, lang)}
        </button>
      ))}
    </div>
  )
}

export function SettingsPanel({ id, children }: { id: SettingsTab; children: ReactNode }) {
  const active = useSettingsStore((state) => state.settingsTab === id)
  const [visited, setVisited] = useState(active)
  // Mount on first visit. In-flight operations and unsaved fields survive tab switches.
  useEffect(() => { if (active) setVisited(true) }, [active])
  return (
    <div role="tabpanel" id={`settings-panel-${id}`} aria-labelledby={`settings-tab-${id}`}
      hidden={!active} tabIndex={0}
      className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
      {(active || visited) && children}
    </div>
  )
}
