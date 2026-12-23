import { useEffect, useState } from 'react'
import { voiceShortcutLabel } from '@/lib/voiceShortcut'
import { useSettingsStore } from '@/stores/settingsStore'

/** Idle help rotates without moving the composer or announcing every change. */
export function ComposerHints({ paused = false }: { paused?: boolean }) {
  const lang = useSettingsStore(s => s.language)
  const mode = useSettingsStore(s => s.voiceMode)
  const shortcut = useSettingsStore(s => s.voiceShortcut)
  const sendShortcut = useSettingsStore(s => s.sendShortcut)
  const [index, setIndex] = useState(0)
  const [hovered, setHovered] = useState(false)
  const zh = lang === 'zh'
  const voiceHint = mode === 'hold'
    ? zh
      ? `按住${shortcut.kind === 'disabled' ? '麦克风' : voiceShortcutLabel(shortcut, true)}说话，松开发送；原草稿保留。`
      : `Hold ${shortcut.kind === 'disabled' ? 'the microphone' : voiceShortcutLabel(shortcut, false)} to talk; release to send. Existing draft is kept.`
    : zh ? '点击开始，再点结束；文字可编辑后发送。' : 'Click to start and stop; edit the text, then send.'
  const sendHint = sendShortcut === 'enter'
    ? zh ? 'Enter 发送，Shift + Enter 换行。' : 'Enter to send; Shift + Enter for a new line.'
    : zh ? 'Shift + Enter 发送，Enter 换行。' : 'Shift + Enter to send; Enter for a new line.'
  const hints = [
    voiceHint,
    sendHint,
    zh ? '点击闪电图标选择技能，或输入 $技能名。' : 'Choose a skill with the lightning icon, or type $skill-name.',
    zh ? '按 Esc 取消录音；单次语音最长 5 分钟。' : 'Esc cancels recording. Each recording can last up to 5 minutes.',
    zh ? '拖动输入框右上角，可调整输入区域高度。' : 'Drag the top-right corner to resize the input area.',
  ]
  const count = hints.length

  useEffect(() => setIndex(0), [voiceHint, sendHint, lang])
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const schedule = () => {
      clearInterval(timer)
      if (!paused && !hovered && !document.hidden) {
        timer = setInterval(() => setIndex(value => (value + 1) % count), 8000)
      }
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [paused, hovered, count, voiceHint, sendHint])

  const hint = hints[index]
  return <div className="mt-1.5 h-4 min-w-0 overflow-hidden text-[11px] leading-4 text-[var(--color-text-muted)]"
    data-testid="composer-hint" aria-live="off" title={hint}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
    <span key={hint} className="block truncate motion-safe:animate-[composer-hint-in_250ms_ease-out]">{hint}</span>
  </div>
}
