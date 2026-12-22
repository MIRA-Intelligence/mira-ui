import { useEffect, useRef } from 'react'
import { GlobalVoiceController } from '@/services/globalVoice'
import { useGlobalVoiceStore } from '@/stores/globalVoiceStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'

export function GlobalVoice() {
  const configured = useSettingsStore(s => s.globalVoiceEnabled)
  const paused = useGlobalVoiceStore(s => s.paused)
  const enabled = configured && !paused
  useEffect(() => { if (!configured) useGlobalVoiceStore.setState({ paused: false }) }, [configured])
  const shortcut = useSettingsStore(s => s.globalVoiceShortcut)
  const zh = useSettingsStore(s => s.language) === 'zh'
  const consent = useGlobalVoiceStore(s => s.consent)
  const phase = useGlobalVoiceStore(s => s.phase)
  const elapsedMs = useGlobalVoiceStore(s => s.elapsedMs)
  const controller = useRef<GlobalVoiceController | null>(null)
  useEffect(() => {
    const api = window.electronAPI
    if (!api?.onGlobalVoiceCommand) return
    const current = new GlobalVoiceController()
    controller.current = current
    const off = api.onGlobalVoiceCommand(command => {
      if (command === 'start') current.press()
      else if (command === 'stop') current.release()
      else if (command === 'limit') current.release(true)
      else current.cancel()
    })
    return () => { off(); current.dispose(); controller.current = null }
  }, [])
  useEffect(() => {
    let current = true
    const configure = window.electronAPI?.configureGlobalVoice
    if (!configure) return
    const apply = () => { void configure({ enabled, shortcut }).then(result => {
      if (!current) return
      useGlobalVoiceStore.setState({ registration: result })
      if (result.error) useUiStore.getState().pushSystemMessage(result.error === 'permission_required'
        ? zh ? '全局语音需要输入监控权限，请前往设置 → General 开启。' : 'Global voice needs Input Monitoring permission. Open Settings → General.'
        : zh ? '全局语音快捷键不可用，请在设置中更换或重新尝试。' : 'Global voice shortcut unavailable. Choose another shortcut or retry in Settings.', { severity: 'warning', ttlMs: 8000 })
    }).catch(() => { if (current) useGlobalVoiceStore.setState({ registration: { enabled: false, error: 'unavailable' } }) }) }
    apply()
    const retry = () => { if (enabled && useGlobalVoiceStore.getState().registration.error) apply() }
    window.addEventListener('focus', retry)
    return () => { current = false; window.removeEventListener('focus', retry) }
  }, [enabled, shortcut, zh])
  useEffect(() => { window.electronAPI?.updateGlobalVoiceState?.({ phase, elapsedMs, zh }) }, [phase, elapsedMs, zh])
  if (!consent) return null
  return <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50" onKeyDown={event => { if (event.key === 'Escape') controller.current?.cancel() }}>
    <div role="dialog" aria-modal="true" aria-labelledby="global-voice-consent" className="w-96 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-5 text-sm text-[var(--color-text-primary)] shadow-xl">
      <h2 id="global-voice-consent" className="font-semibold">{zh ? '启用全局语音输入' : 'Enable global voice input'}</h2>
      <p className="mt-3">{zh ? '语音发送至豆包识别，按秒扣除积分。取消仍结算已处理的语音；MIRA 不保存录音。按住快捷键录音，松开后自动发送到新会话。' : 'Audio is sent to Doubao and billed by the second, including processed audio when cancelled. MIRA does not store recordings. Hold the shortcut to record; release to send to a new chat.'}</p>
      <p className="mt-2 text-xs text-[var(--color-text-secondary)]">{(consent.units_per_minute / 10000).toFixed(2)} {zh ? '积分/分钟 · 单次最长 5 分钟' : 'credits/min · Up to 5 minutes'}</p>
      <div className="mt-4 flex justify-end gap-4">
        <button type="button" onClick={() => controller.current?.cancel()}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" autoFocus className="text-[var(--color-accent)]" onClick={() => controller.current?.acceptConsent()}>{zh ? '同意' : 'Agree'}</button>
      </div>
    </div>
  </div>
}
