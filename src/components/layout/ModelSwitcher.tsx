import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useConnectedEngine, type ConnectedEngine } from '@/hooks/useConnectedEngine'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { refreshEngineStatus } from '@/services/engine'
import { fetchRuntimeConfig, saveProvidersConfig, type RuntimeConfigPayload } from '@/services/runtimeConfig'
import { MIRA_AI_PROVIDER, useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'
import { ProviderIcon } from '@/components/providers/ProviderIcon'

type ModelOption = { provider: string; model: string; label: string; key: string }

function modelLabel(provider: string, model: string) {
  return model.startsWith(`${provider}/`) ? model.slice(provider.length + 1) : model
}

// Saved model lists, not the provider's entire remote catalogue. Event accounts
// use their temporary model scope, just like the Providers page.
function modelGroups(config: RuntimeConfigPayload | null, eventModels?: string[]) {
  return Object.entries(config?.providers ?? {})
    .filter(([id, provider]) => id !== 'auto' && provider.enabled && provider.configured)
    .map(([id, provider]) => ({
      id,
      name: provider.display_name || id,
      models: [...new Set(id === MIRA_AI_PROVIDER && eventModels !== undefined
        ? eventModels.map((model) => `${MIRA_AI_PROVIDER}/${model}`)
        : provider.models)].filter((model) => model.trim()).map((model): ModelOption => ({
        provider: id, model, label: modelLabel(id, model), key: JSON.stringify([id, model]),
      })),
    }))
    .filter((group) => group.models.length > 0)
    .sort((a, b) => Number(b.id === MIRA_AI_PROVIDER) - Number(a.id === MIRA_AI_PROVIDER))
}

export function ModelSwitcher({ onOpen }: { onOpen?: () => void }) {
  const binding = useConnectedEngine()
  return <ModelPicker key={binding?.generation ?? 0} engine={binding?.engine ?? null} onOpen={onOpen} />
}

function ModelPicker({ engine, onOpen }: { engine: ConnectedEngine | null; onOpen?: () => void }) {
  const lang = useSettingsStore((s) => s.language)
  const runtime = useSettingsStore((s) => s.runtimeConfig?.runtime)
  const authRejected = useSettingsStore((s) => s.engineAuthRejected)
  const eventModels = useAccountStore((s) => s.account?.me?.event_model_ids)
  const [open, setOpen] = useState(false)
  const openRef = useRef(open)
  openRef.current = open
  const [config, setConfig] = useState<RuntimeConfigPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [saving, setSaving] = useState<string | null>(null)
  const savingRef = useRef(false)
  const [query, setQuery] = useState('')
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [position, setPosition] = useState({ right: 12, bottom: 30, width: 340, maxHeight: 440 })
  const trigger = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const id = useId()
  const groups = useMemo(() => modelGroups(config, eventModels), [config, eventModels])
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return groups.map((group) => ({ ...group, models: group.models.filter((option) =>
      `${group.name} ${group.id} ${option.model}`.toLocaleLowerCase().includes(needle),
    ) })).filter((group) => group.models.length > 0)
  }, [groups, query])
  const options = filtered.flatMap((group) => group.models)
  const selectedRuntime = config?.runtime ?? runtime
  const selected = groups.flatMap((group) => group.models).filter((option) =>
    option.model === selectedRuntime?.model &&
    (option.provider === selectedRuntime.provider || selectedRuntime.provider === 'auto'),
  )
  const selectedKey = selected.length === 1 ? selected[0].key : null
  const active = options.find((option) => option.key === activeKey)
    ?? options.find((option) => option.key === selectedKey) ?? options[0]
  const activeIndex = options.findIndex((option) => option.key === active?.key)
  const canChoose = Boolean(engine) && !authRejected && !loading && !loadError && config?.scope !== 'team' && !saving

  const close = () => { setOpen(false); trigger.current?.focus() }

  useEffect(() => {
    if (!open || !engine || authRejected) return
    const controller = new AbortController()
    const abort = () => controller.abort()
    engine.signal.addEventListener('abort', abort, { once: true })
    setLoading(true)
    setLoadError(false)
    setConfig(null)
    void fetchRuntimeConfig(engine.apiUrl, controller.signal).then((data) => {
      if (!controller.signal.aborted && !engine.signal.aborted) setConfig(data)
    }).catch(() => {
      if (!controller.signal.aborted && !engine.signal.aborted) setLoadError(true)
    }).finally(() => {
      if (!controller.signal.aborted && !engine.signal.aborted) setLoading(false)
    })
    return () => {
      controller.abort()
      engine.signal.removeEventListener('abort', abort)
    }
  }, [open, engine, authRejected, reload])

  useEffect(() => {
    if (!open) return
    const updatePosition = () => {
      const rect = trigger.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(340, window.innerWidth - 24)
      const bottom = Math.max(30, window.innerHeight - rect.top + 8)
      setPosition({
        width, bottom, right: Math.max(12, Math.min(window.innerWidth - rect.right, window.innerWidth - width - 12)),
        maxHeight: Math.min(440, window.innerHeight - bottom - 12),
      })
    }
    updatePosition()
    search.current?.focus()
    const dismiss = (event: PointerEvent) => {
      if (!popover.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close() }
    }
    const focusOut = (event: FocusEvent) => {
      if (!popover.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    document.addEventListener('focusin', focusOut)
    window.addEventListener('resize', updatePosition)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('focusin', focusOut)
      window.removeEventListener('resize', updatePosition)
    }
  }, [open])

  useEffect(() => {
    if (open && activeIndex >= 0) document.getElementById(`${id}-option-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex, id])

  async function choose(option: ModelOption) {
    if (!engine || engine.signal.aborted || savingRef.current || !canChoose) return
    if (option.key === selectedKey && selectedRuntime?.provider !== 'auto') { close(); return }
    savingRef.current = true
    setSaving(option.key)
    setSaveError(false)
    try {
      const result = await saveProvidersConfig({ runtime: { provider: option.provider, model: option.model } }, engine.apiUrl, engine.signal)
      if (engine.signal.aborted) return
      useSettingsStore.getState().setRuntimeConfig(result)
      setConfig(result)
      // A completed save must not steal focus after the user has moved on.
      if (openRef.current) close()
      if (useSettingsStore.getState().engineStatus === 'setup_required') void refreshEngineStatus().catch(() => {})
    } catch {
      if (!engine.signal.aborted) setSaveError(true)
    } finally {
      if (!engine.signal.aborted) { savingRef.current = false; setSaving(null) }
    }
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !canChoose || options.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActiveKey(options[(activeIndex + step + options.length) % options.length].key)
    } else if (event.key === 'Enter' && active) {
      event.preventDefault()
      void choose(active)
    }
  }

  const currentLabel = runtime?.model || t('noModelConfigured', lang)
  return <>
    <button ref={trigger} type="button" aria-label={`${t('modelSwitchTitle', lang)}: ${currentLabel}`}
      title={t('modelSwitchTitle', lang)} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => {
        if (open) { close(); return }
        onOpen?.()
        setQuery(''); setActiveKey(null); setSaveError(false); setOpen(true)
      }}
      className="inline-flex h-full min-w-0 items-center gap-1 rounded px-1 hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]">
      <span className="truncate">{currentLabel}</span>
      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden className="shrink-0"><path d={open ? 'm4 6 4 4 4-4' : 'm4 10 4-4 4 4'} /></svg>
    </button>
    {open && createPortal(
      <section ref={popover} id={id} role="dialog" aria-label={t('modelSwitchTitle', lang)} style={position}
        className="fixed z-[80] flex flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] text-[var(--color-text-primary)] shadow-xl">
        <div className="flex items-center justify-between px-3 pt-3 pb-2">
          <h2 className="text-xs font-semibold">{t('modelSwitchTitle', lang)}</h2>
          <button type="button" aria-label={t('modelSwitchClose', lang)} onClick={close} className="rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)]">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <div className="relative mx-3 mb-2">
          <svg className="pointer-events-none absolute left-2.5 top-2.5 text-[var(--color-text-muted)]" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></svg>
          <input ref={search} role="combobox" aria-label={t('modelSwitchSearch', lang)} placeholder={t('modelSwitchSearch', lang)}
            aria-controls={`${id}-list`} aria-expanded={open} aria-autocomplete="list"
            aria-activedescendant={canChoose && active ? `${id}-option-${activeIndex}` : undefined}
            value={query} onChange={(event) => { setQuery(event.target.value); setActiveKey(null) }} onKeyDown={onSearchKeyDown}
            className="h-9 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] pr-2 pl-8 text-xs outline-none focus:border-[var(--color-accent)]" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-1.5" role="listbox" id={`${id}-list`} aria-label={t('modelSwitchModels', lang)} aria-busy={loading || Boolean(saving)}>
          {!engine || authRejected ? <p className="p-4 text-xs text-[var(--color-text-muted)]">{t('modelSwitchConnect', lang)}</p>
            : loading ? <p role="status" className="p-4 text-xs text-[var(--color-text-muted)]">{t('modelSwitchLoading', lang)}</p>
              : loadError ? <div role="alert" className="p-4 text-xs text-[var(--color-text-secondary)]">
                {t('modelSwitchLoadFailed', lang)} <button type="button" onClick={() => setReload((value) => value + 1)} className="text-[var(--color-accent)] underline">{t('modelSwitchRetry', lang)}</button>
              </div>
                : config?.scope === 'team' ? <p className="p-4 text-xs text-[var(--color-text-muted)]">{t('modelSwitchTeam', lang)}</p>
                  : options.length === 0 ? <p className="p-4 text-xs text-[var(--color-text-muted)]">{t(groups.length ? 'modelSwitchNoResults' : 'modelSwitchEmpty', lang)}</p>
                    : filtered.map((group, groupIndex) => <div key={group.id} role="group" aria-labelledby={`${id}-group-${groupIndex}`} className="mb-1 last:mb-0">
                      <div id={`${id}-group-${groupIndex}`} className="sticky top-0 flex items-center gap-2 bg-[var(--color-bg-primary)] px-2 py-2 text-[11px] font-medium text-[var(--color-text-muted)]">
                        <ProviderIcon provider={group.id} displayName={group.name} size={16} />
                        <span className="min-w-0 truncate">{group.name}</span><span className="ml-auto text-[10px] font-normal">{group.models.length}</span>
                      </div>
                      {group.models.map((option) => {
                        const index = options.indexOf(option)
                        return <button key={option.key} id={`${id}-option-${index}`} type="button" role="option" tabIndex={-1}
                          aria-selected={option.key === selectedKey} aria-label={`${group.name} / ${option.label}`} disabled={!canChoose}
                          title={option.model} onPointerMove={() => setActiveKey(option.key)} onMouseDown={(event) => event.preventDefault()}
                          onClick={() => void choose(option)} className={cn(
                            'flex w-full items-center gap-2 rounded-lg py-2 pr-2.5 pl-8 text-left text-xs disabled:opacity-50',
                            active?.key === option.key && 'bg-[var(--color-bg-hover)]',
                            option.key === selectedKey && 'font-medium text-[var(--color-accent)]',
                          )}>
                          <span className="min-w-0 flex-1 truncate">{option.label}</span>
                          {saving === option.key ? <span className="text-[10px]">{t('modelSwitchSaving', lang)}</span>
                            : option.key === selectedKey && <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0"><path d="m5 12 4 4L19 6" /></svg>}
                        </button>
                      })}
                    </div>)}
        </div>
        {saveError && <p role="alert" className="px-3 py-2 text-xs text-[var(--color-error-text)]">{t('modelSwitchSaveFailed', lang)}</p>}
        <div className="shrink-0 border-t border-[var(--color-border)] px-3 py-2">
          <p className="mb-1.5 text-[10px] leading-relaxed text-[var(--color-text-muted)]">{t('modelSwitchHint', lang)}</p>
          <button type="button" disabled={Boolean(saving)} onClick={() => { setOpen(false); useUiStore.getState().openProviders() }}
            className="flex w-full items-center justify-between rounded py-1 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] disabled:opacity-50">
            {t('modelSwitchManage', lang)}<span aria-hidden>→</span>
          </button>
        </div>
      </section>, document.body,
    )}
  </>
}
