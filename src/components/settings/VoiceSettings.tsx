import { useEffect, useState } from 'react'
import { validVoiceCodes, voiceShortcutLabel, type VoiceMode, type VoiceShortcut } from '@/lib/voiceShortcut'
import { cn } from '@/lib/utils'
import { GLOBAL_VOICE_SHORTCUTS, globalVoiceShortcutLabel, type GlobalVoiceShortcut } from '@/lib/globalVoiceShortcut'
import { useGlobalVoiceStore } from '@/stores/globalVoiceStore'

export function VoiceSettings({ mode, shortcut, zh, onMode, onShortcut, globalEnabled, globalShortcut, onGlobalEnabled, onGlobalShortcut }: {
  mode: VoiceMode; shortcut: VoiceShortcut; zh: boolean
  onMode: (mode: VoiceMode) => void; onShortcut: (value: VoiceShortcut) => void
  globalEnabled: boolean; globalShortcut: GlobalVoiceShortcut
  onGlobalEnabled: (value: boolean) => void; onGlobalShortcut: (value: GlobalVoiceShortcut) => void
}) {
  const paused = useGlobalVoiceStore(s => s.paused)
  const registration = useGlobalVoiceStore(s => s.registration)
  const desktop = !!window.electronAPI?.configureGlobalVoice && ['darwin', 'win32'].includes(window.electronAPI.platform)
  const mac = window.electronAPI?.platform === 'darwin'
  const windows = window.electronAPI?.platform === 'win32' || /^Win/i.test(navigator.platform)
  const [permission, setPermission] = useState<'granted' | 'required' | 'unavailable'>('required')
  const [fnAvailable, setFnAvailable] = useState(false)
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.electronAPI?.voiceFnAvailable?.().then(value => { if (active) setFnAvailable(value) }).catch(() => {})
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (!mac || !globalEnabled) return
    let active = true
    const check = () => { void window.electronAPI?.globalVoicePermission?.(false).then(value => { if (active) setPermission(value) }).catch(() => { if (active) setPermission('unavailable') }) }
    check(); window.addEventListener('focus', check)
    return () => { active = false; window.removeEventListener('focus', check) }
  }, [mac, globalEnabled])
  useEffect(() => {
    if (!recording) return
    const down = new Set<string>(), binding = new Set<string>()
    const keyDown = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation()
      if (e.key === 'Escape') { setRecording(false); return }
      if (!e.repeat) { down.add(e.code); binding.add(e.code) }
    }
    const keyUp = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation(); down.delete(e.code)
      if (down.size || !binding.size) return
      const codes = [...binding]
      if (validVoiceCodes(codes)) { onShortcut({ kind: 'custom', codes }); setError(''); setRecording(false) }
      else { setError(zh ? '请选择修饰键、功能键或不占用常用编辑操作的组合键。' : 'Choose a modifier, function key or a combination that preserves common editing shortcuts.'); binding.clear() }
    }
    const blur = () => setRecording(false)
    window.addEventListener('keydown', keyDown, true); window.addEventListener('keyup', keyUp, true); window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', keyDown, true); window.removeEventListener('keyup', keyUp, true); window.removeEventListener('blur', blur) }
  }, [recording, onShortcut, zh])
  return <fieldset className="mt-5 border-t border-[var(--color-border)] pt-4">
    <legend className="float-left mb-2 w-full text-sm font-medium text-[var(--color-text-primary)]">{zh ? '语音发送方式' : 'Voice input mode'}</legend>
    <div className="clear-both grid grid-cols-2 gap-2">
      {(['hold', 'toggle'] as const).map(value => <label key={value} className={cn('flex min-h-[72px] cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm', mode === value ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10' : 'border-[var(--color-border)]')}>
        <span className="min-w-0 flex-1"><span className="block font-medium text-[var(--color-text-primary)]">{value === 'hold' ? zh ? '按住说话' : 'Hold to talk' : zh ? '点击录音' : 'Click to dictate'}</span><span className="mt-1 block text-xs text-[var(--color-text-secondary)]">{value === 'hold' ? zh ? '松开后自动发送' : 'Release to send' : zh ? '文字填入，手动发送' : 'Edit, then send'}</span></span>
        <input type="radio" name="voice-mode" checked={mode === value} onChange={() => { onMode(value); setRecording(false) }} className="accent-[var(--color-accent)]" />
      </label>)}
    </div>
    {mode === 'hold' && <>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <label htmlFor="voice-shortcut" className="mr-auto text-[var(--color-text-primary)]">{zh ? '按住说话快捷键' : 'Hold-to-talk shortcut'}</label>
        <select id="voice-shortcut" value={recording ? 'custom' : shortcut.kind} disabled={recording}
          onChange={e => {
            setError('')
            if (e.target.value === 'custom') setRecording(true)
            else onShortcut({ kind: e.target.value as VoiceShortcut['kind'] })
          }} className="max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1.5 text-[var(--color-text-primary)]">
          <option value="right_option">{voiceShortcutLabel({ kind: 'right_option' }, zh)}{!windows && (zh ? '（推荐）' : ' (recommended)')}</option>
          <option value="f8">F8{windows && (zh ? '（推荐）' : ' (recommended)')}</option>
          <option value="fn" disabled={!fnAvailable}>Fn / 🌐{fnAvailable ? '' : zh ? '（当前环境不可用）' : ' (unavailable here)'}</option>
          <option value="custom">{zh ? '自定义' : 'Custom'}</option><option value="disabled">{zh ? '关闭' : 'Off'}</option>
        </select>
        {(shortcut.kind === 'custom' || recording) && <button type="button" data-recording-shortcut={recording || undefined} onClick={() => setRecording(v => !v)} className="rounded border border-[var(--color-border)] px-2 py-1.5 text-[var(--color-accent)]">
          {recording ? zh ? '请按快捷键… Esc 取消' : 'Press keys… Esc cancels' : voiceShortcutLabel(shortcut, zh)}
        </button>}
      </div>
      <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">{zh ? '仅在 MIRA 前台生效，无需聚焦输入框；按住说话，松开发送，Esc 取消。' : 'Works while MIRA is in front, without focusing the input. Hold to talk, release to send; Esc cancels.'}</p>
      {windows && shortcut.kind === 'right_option' && <p className="mt-1 text-[11px] text-[var(--color-text-secondary)]">{zh ? '部分 Windows 键盘将右 Alt 用作 AltGr，无法触发语音。建议选择 F8 或自定义快捷键。' : 'Some Windows layouts use right Alt as AltGr, which cannot trigger voice input. Choose F8 or a custom shortcut.'}</p>}
      {shortcut.kind === 'fn' && <p className="mt-1 text-[11px] text-[var(--color-text-secondary)]">{zh ? '如果同时打开系统听写或表情面板，请在 macOS 键盘设置中将 Fn / 🌐 设为“不执行任何操作”。' : 'If system dictation or emoji opens too, set Fn / Globe to “Do Nothing” in macOS Keyboard settings.'}</p>}
      {error && <p role="alert" className="mt-1 text-xs text-red-500">{error}</p>}
    </>}
    <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">{zh ? '适用于对话和项目主 Agent；单次最长 5 分钟，按实际识别时长扣除积分。' : 'For chats and project main agents. Up to 5 minutes; credits are charged for processed audio.'}</p>
    <div className="mt-4 border-t border-[var(--color-border)] pt-3">
      <div className="flex items-center justify-between gap-4 text-sm text-[var(--color-text-primary)]">
        <span>{zh ? '全局语音快捷键' : 'Global voice shortcut'}</span>
        <button type="button" role="switch" aria-label={zh ? '全局语音快捷键' : 'Global voice shortcut'} aria-checked={globalEnabled} disabled={!desktop} onClick={() => onGlobalEnabled(!globalEnabled)}
          className={cn('inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors disabled:opacity-50', globalEnabled ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-bg-tertiary)]')}>
          <span className={cn('block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200', globalEnabled ? 'translate-x-5' : 'translate-x-0')} />
        </button>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-[var(--color-text-secondary)]">{desktop
        ? zh ? 'MIRA 在后台时也能使用。按住录音，松开发送到新会话；勿扰模式下完成后不弹窗。' : 'Works while MIRA is in the background. Hold to record, release to send to a new chat. Do not disturb suppresses automatic results.'
        : zh ? '请在 MIRA macOS 或 Windows 桌面端开启全局语音。' : 'Global voice input is available in the MIRA macOS and Windows desktop apps.'}</p>
      {globalEnabled && paused && <button type="button" className="mt-2 text-xs text-[var(--color-accent)]"
        onClick={() => useGlobalVoiceStore.setState({ paused: false })}>
        {zh ? '快捷键已暂停，点击恢复' : 'Shortcut paused. Click to resume.'}
      </button>}
      {globalEnabled && <>
        <div className="mt-2 flex items-center justify-between gap-3 text-xs">
          <label htmlFor="global-voice-shortcut" className="text-[var(--color-text-primary)]">{zh ? '全局快捷键' : 'Global shortcut'}</label>
          <select id="global-voice-shortcut" value={globalShortcut} onChange={event => onGlobalShortcut(event.target.value as GlobalVoiceShortcut)} className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1.5 text-[var(--color-text-primary)]">
            {GLOBAL_VOICE_SHORTCUTS.map(value => <option key={value} value={value}>{globalVoiceShortcutLabel(value)}</option>)}
          </select>
        </div>
        {mac && <div className="mt-2 text-xs text-[var(--color-text-secondary)]">
          <span>{permission === 'granted' ? zh ? '输入监控权限已开启。' : 'Input Monitoring permission granted.' : zh ? '请在系统设置 → 隐私与安全性 → 输入监控中允许 MIRA，按系统提示重启应用。' : 'Allow MIRA in System Settings → Privacy & Security → Input Monitoring. Restart if macOS requests it.'}</span>
          {permission !== 'granted' && <button type="button" className="ml-2 text-[var(--color-accent)]" onClick={() => {
            void window.electronAPI?.globalVoicePermission?.(true).then(setPermission).catch(() => setPermission('unavailable'))
          }}>{zh ? '开启权限' : 'Grant permission'}</button>}
        </div>}
        <p className="mt-2 text-[11px] leading-relaxed text-[var(--color-text-muted)]">{zh ? '需登录 MIRA 且有可用积分。如需关窗后继续使用，请开启后台运行。' : 'Requires a MIRA account and credits. Enable background mode to keep using the shortcut after closing the window.'}</p>
        {registration.error && <p role="alert" className="mt-2 text-xs text-red-500">{registration.error === 'permission_required'
          ? zh ? '需要输入监控权限，授权后重新保存。' : 'Input Monitoring permission is required. Grant it and save again.'
          : zh ? '快捷键不可用或已被占用，请更换后保存。' : 'Shortcut unavailable or already in use. Choose another and save.'}</p>}
      </>}
    </div>
  </fieldset>
}
