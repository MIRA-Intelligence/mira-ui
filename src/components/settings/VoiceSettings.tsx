import { useEffect, useState } from 'react'
import { validVoiceCodes, voiceShortcutLabel, type VoiceMode, type VoiceShortcut } from '@/lib/voiceShortcut'
import { cn } from '@/lib/utils'

export function VoiceSettings({ mode, shortcut, zh, onMode, onShortcut }: {
  mode: VoiceMode; shortcut: VoiceShortcut; zh: boolean
  onMode: (mode: VoiceMode) => void; onShortcut: (value: VoiceShortcut) => void
}) {
  const [fnAvailable, setFnAvailable] = useState(false)
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.electronAPI?.voiceFnAvailable?.().then(value => { if (active) setFnAvailable(value) }).catch(() => {})
    return () => { active = false }
  }, [])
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
          <option value="right_option">{voiceShortcutLabel({ kind: 'right_option' }, zh)}{zh ? '（推荐）' : ' (recommended)'}</option>
          <option value="fn" disabled={!fnAvailable}>Fn / 🌐{fnAvailable ? '' : zh ? '（当前环境不可用）' : ' (unavailable here)'}</option>
          <option value="custom">{zh ? '自定义' : 'Custom'}</option><option value="disabled">{zh ? '关闭' : 'Off'}</option>
        </select>
        {(shortcut.kind === 'custom' || recording) && <button type="button" data-recording-shortcut={recording || undefined} onClick={() => setRecording(v => !v)} className="rounded border border-[var(--color-border)] px-2 py-1.5 text-[var(--color-accent)]">
          {recording ? zh ? '请按快捷键… Esc 取消' : 'Press keys… Esc cancels' : voiceShortcutLabel(shortcut, zh)}
        </button>}
      </div>
      <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">{zh ? '仅在 MIRA 前台生效，无需聚焦输入框；按住说话，松开发送，Esc 取消。' : 'Works while MIRA is in front, without focusing the input. Hold to talk, release to send; Esc cancels.'}</p>
      {shortcut.kind === 'fn' && <p className="mt-1 text-[11px] text-[var(--color-text-secondary)]">{zh ? '如果同时打开系统听写或表情面板，请在 macOS 键盘设置中将 Fn / 🌐 设为“不执行任何操作”。' : 'If system dictation or emoji opens too, set Fn / Globe to “Do Nothing” in macOS Keyboard settings.'}</p>}
      {error && <p role="alert" className="mt-1 text-xs text-red-500">{error}</p>}
    </>}
    <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">{zh ? '适用于对话和项目主 Agent；单次最长 5 分钟，按实际识别时长扣除积分。' : 'For chats and project main agents. Up to 5 minutes; credits are charged for processed audio.'}</p>
  </fieldset>
}
