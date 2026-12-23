import { useEffect, useId, useRef, useState } from 'react'
import type { Language } from '@/stores/settingsStore'
import type { EngineLoginSettings } from '@/types/engineLogin'

export function EngineLoginStartup({ lang }: { lang: Language }) {
  const api = window.electronAPI
  const available = api?.platform === 'win32' && !!api.getEngineLoginSettings && !!api.setEngineLoginSettings
  const [settings, setSettings] = useState<EngineLoginSettings | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const generation = useRef(0)
  const changing = useRef(false)
  const mounted = useRef(false)
  const hint = useId()
  const zh = lang === 'zh'

  useEffect(() => {
    if (!available) return
    mounted.current = true
    const refresh = () => {
      if (changing.current) return
      const token = ++generation.current
      void api.getEngineLoginSettings!().then(value => {
        if (mounted.current && generation.current === token) { setSettings(value); setError(false) }
      }).catch(() => {
        if (mounted.current && generation.current === token) setError(true)
      })
    }
    refresh()
    const unsubscribe = api.onEngineLoginSettings?.(value => {
      if (!mounted.current) return
      ++generation.current
      setSettings(value)
      setError(false)
    })
    window.addEventListener('focus', refresh)
    return () => {
      mounted.current = false
      ++generation.current
      unsubscribe?.()
      window.removeEventListener('focus', refresh)
    }
  }, [api, available])

  const toggle = async () => {
    if (!settings || changing.current) return
    changing.current = true
    ++generation.current
    setPending(true)
    setError(false)
    try {
      const actual = await api!.setEngineLoginSettings!(!settings.enabled)
      if (mounted.current) setSettings(actual)
    } catch {
      if (mounted.current) {
        setError(true)
        // A write may have partly succeeded. Show Windows' actual state.
        try {
          const actual = await api!.getEngineLoginSettings!()
          if (mounted.current) setSettings(actual)
        } catch { /* Keep the last confirmed state. */ }
      }
    } finally {
      changing.current = false
      if (mounted.current) setPending(false)
    }
  }

  if (!available || settings?.supported === false) return null
  return <div className="mb-4 border-b border-[var(--color-border)] pb-4">
    <div className="flex items-center justify-between gap-4">
      <span className="text-sm text-[var(--color-text-primary)]">{zh ? '登录 Windows 后启动 MIRA Engine' : 'Start MIRA Engine when I sign in to Windows'}</span>
      <button type="button" role="switch" aria-checked={settings?.enabled ?? false}
        aria-label={zh ? '登录 Windows 后启动 MIRA Engine' : 'Start MIRA Engine when I sign in to Windows'}
        aria-describedby={hint} aria-busy={pending || (!settings && !error)}
        disabled={pending || !settings} onClick={() => void toggle()}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)] disabled:cursor-wait disabled:opacity-50 ${settings?.enabled ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-border)]'}`}>
        <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${settings?.enabled ? 'translate-x-4' : ''}`} />
      </button>
    </div>
    <p id={hint} className="mt-1 text-xs leading-relaxed text-[var(--color-text-muted)]">{zh
      ? '登录后在后台运行，不弹出主窗口。修改立即保存；关闭不会停止当前任务。'
      : 'Runs in the background without opening a window. Changes save immediately; turning this off keeps current tasks running.'}</p>
    {settings?.blockedBySystem && <p role="status" className="mt-1 text-xs text-[var(--color-notice-text)]">{zh
      ? '此启动项已被 Windows 禁用，可重新开启。'
      : 'Windows has disabled this startup item. Turn it on to enable it again.'}</p>}
    {error && <p role="alert" className="mt-1 text-xs text-[var(--color-error-text)]">{zh
      ? '无法读取或修改启动设置，请重新打开设置后重试。'
      : 'Unable to read or change startup settings. Reopen Settings to try again.'}</p>}
  </div>
}
