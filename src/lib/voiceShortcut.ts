export type VoiceMode = 'toggle' | 'hold'
export type VoiceShortcut = { kind: 'right_option' | 'f8' | 'fn' | 'custom' | 'disabled'; codes?: string[] }
export function defaultVoiceShortcut(platform = typeof navigator !== 'undefined' ? navigator.platform : ''): VoiceShortcut {
  // Windows international layouts use right Alt as AltGr for typing.
  return /^Win/i.test(platform) ? { kind: 'f8' } : { kind: 'right_option' }
}
export const DEFAULT_VOICE_SHORTCUT = defaultVoiceShortcut()
const modifier = /^(Control|Alt|Meta|Shift)(Left|Right)$/
const key = /^(Key[A-Z]|Digit[0-9]|Space|F([1-9]|1[0-2]))$/

export function validVoiceCodes(codes: unknown): codes is string[] {
  return Array.isArray(codes) && codes.length > 0 && codes.length <= 3 &&
    new Set(codes).size === codes.length && codes.every(c => typeof c === 'string' && (modifier.test(c) || key.test(c))) &&
    (codes.length === 1 ? modifier.test(codes[0]) || /^F\d+$/.test(codes[0]) : codes.some(c => modifier.test(c))) &&
    // Preserve typing, Escape and the most common application commands.
    !codes.some(c => ['KeyC', 'KeyV', 'KeyX', 'KeyA', 'KeyZ', 'KeyQ', 'KeyW'].includes(c))
}
export function normalizeVoiceShortcut(value: unknown): VoiceShortcut {
  if (!value || typeof value !== 'object') return DEFAULT_VOICE_SHORTCUT
  const v = value as VoiceShortcut
  if (['right_option', 'f8', 'fn', 'disabled'].includes(v.kind)) return { kind: v.kind }
  if (v.kind === 'custom' && validVoiceCodes(v.codes)) return { kind: 'custom', codes: [...v.codes!] }
  return DEFAULT_VOICE_SHORTCUT
}
export function voiceShortcutCodes(shortcut: VoiceShortcut): string[] {
  return shortcut.kind === 'right_option' ? ['AltRight'] : shortcut.kind === 'f8' ? ['F8'] : shortcut.kind === 'fn' ? ['Fn'] : shortcut.kind === 'custom' ? shortcut.codes ?? [] : []
}
export function voiceShortcutLabel(shortcut: VoiceShortcut, zh: boolean): string {
  if (shortcut.kind === 'right_option') {
    const mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)
    return mac ? zh ? '右 Option ⌥' : 'Right Option ⌥' : zh ? '右 Alt' : 'Right Alt'
  }
  if (shortcut.kind === 'f8') return 'F8'
  if (shortcut.kind === 'fn') return 'Fn / 🌐'
  if (shortcut.kind === 'disabled') return zh ? '关闭' : 'Off'
  const names: Record<string, string> = { Control: 'Ctrl', Alt: 'Option / Alt', Meta: '⌘ / Win', Shift: 'Shift' }
  return (shortcut.codes ?? []).map(code => {
    const match = code.match(/^(Control|Alt|Meta|Shift)(Left|Right)$/)
    return match ? `${match[2] === 'Right' ? zh ? '右 ' : 'Right ' : zh ? '左 ' : 'Left '}${names[match[1]]}` : code.replace(/^Key|^Digit/, '')
  }).join(' + ')
}

/** One physical press owns one recording. A chord/blur never becomes a release-to-send. */
export class HoldShortcut {
  private down = new Set<string>()
  private timer?: ReturnType<typeof setTimeout>
  private state: 'idle' | 'pending' | 'held' | 'blocked' = 'idle'
  constructor(private codes: string[], private actions: {
    allowed: () => boolean; start: () => void; finish: () => void; cancel: () => void; interrupt: () => void
  }, private delay = 250) {}
  keyDown(code: string, repeat = false) {
    if (repeat || this.down.has(code)) return
    this.down.add(code)
    if (!this.codes.includes(code)) {
      this.abort(false)
      return
    }
    if (this.state !== 'idle' || !this.codes.length || this.down.size !== this.codes.length || !this.codes.every(c => this.down.has(c))) return
    if (!this.actions.allowed()) { this.state = 'blocked'; return }
    this.state = 'pending'
    this.timer = setTimeout(() => {
      if (this.state !== 'pending') return
      if (!this.actions.allowed()) { this.state = 'blocked'; return }
      this.state = 'held'
      this.actions.start()
    }, this.delay)
  }
  keyUp(code: string) {
    const wasDown = this.down.delete(code)
    if (wasDown && this.codes.includes(code)) {
      clearTimeout(this.timer)
      const send = this.state === 'held'
      this.state = this.down.size ? 'blocked' : 'idle'
      if (send) this.actions.finish()
    }
    if (!this.down.size) this.state = 'idle'
  }
  abort(preserve: boolean) {
    clearTimeout(this.timer)
    const active = this.state === 'held'
    this.state = this.down.size ? 'blocked' : 'idle'
    if (active) (preserve ? this.actions.interrupt : this.actions.cancel)()
  }
  reset() { this.abort(true); this.down.clear(); this.state = 'idle' }
}
