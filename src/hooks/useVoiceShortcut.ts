import { useEffect, useRef } from 'react'
import { HoldShortcut, voiceShortcutCodes, type VoiceShortcut } from '@/lib/voiceShortcut'

export function useVoiceShortcut(shortcut: VoiceShortcut, actions: {
  allowed: () => boolean; start: () => void; finish: () => void; cancel: () => void; interrupt: () => void
}) {
  const latest = useRef(actions)
  latest.current = actions
  const codes = voiceShortcutCodes(shortcut).join(',')
  useEffect(() => {
    let composing = false
    const controller = new HoldShortcut(codes ? codes.split(',') : [], {
      allowed: () => !composing && !document.hidden && latest.current.allowed(),
      start: () => latest.current.start(), finish: () => latest.current.finish(),
      cancel: () => latest.current.cancel(), interrupt: () => latest.current.interrupt(),
    })
    const down = (e: KeyboardEvent) => {
      // AltGr is text input on international keyboards, never a voice shortcut.
      if (e.isComposing || e.getModifierState?.('AltGraph')) { controller.abort(false); return }
      controller.keyDown(e.code, e.repeat)
    }
    const up = (e: KeyboardEvent) => controller.keyUp(e.code)
    const blur = () => controller.reset()
    const hidden = () => { if (document.hidden) blur() }
    const pointer = () => controller.abort(false)
    const compositionStart = () => { composing = true; controller.abort(false) }
    const compositionEnd = () => { composing = false }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', blur)
    window.addEventListener('pointerdown', pointer, true)
    document.addEventListener('visibilitychange', hidden)
    document.addEventListener('compositionstart', compositionStart)
    document.addEventListener('compositionend', compositionEnd)
    const offFn = window.electronAPI?.onVoiceFn?.(event => {
      if (event === 'down') controller.keyDown('Fn')
      else if (event === 'up') controller.keyUp('Fn')
      else controller.abort(event === 'blur')
    })
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('visibilitychange', hidden)
      document.removeEventListener('compositionstart', compositionStart)
      document.removeEventListener('compositionend', compositionEnd)
      offFn?.(); controller.reset()
    }
  }, [codes])
}
