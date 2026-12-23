import { createRequire } from 'node:module'
import path from 'node:path'
import { globalVoiceKeySpec, type GlobalVoiceShortcut, type GlobalVoiceCommand } from '../src/lib/globalVoiceShortcut'

export interface VoiceKeyState { allowed(): boolean; request(): boolean; resolve(key: string): number; held(key: number, modifiers: number): boolean }
export function loadVoiceKeyState(): VoiceKeyState {
  return createRequire(__filename)(path.join(__dirname, 'native', 'voice-key-state.node'))
}

/** Poll only during a hold. GlobalShortcut reserves the chord and detects down;
 * native key state detects release even when the main window is hidden. */
export class GlobalVoiceHold {
  private timer?: ReturnType<typeof setInterval>
  private cancelled = false
  constructor(private keys: VoiceKeyState, private emit: (command: GlobalVoiceCommand) => void) {}
  press(shortcut: GlobalVoiceShortcut, suppress = false) {
    if (this.timer) return // OS key repeat
    const spec = globalVoiceKeySpec(shortcut, process.platform === 'darwin')
    if (!spec) return
    let key: number
    try {
      key = this.keys.resolve(spec.key)
      if (key < 0 || !this.keys.allowed() || !this.keys.held(key, spec.modifiers)) return
    } catch { return }
    const started = Date.now()
    this.cancelled = suppress
    this.timer = setInterval(() => {
      try {
        if (!this.keys.allowed()) { this.dispose(); return }
        if (!this.keys.held(key, spec.modifiers)) { this.clear(); if (!this.cancelled) this.emit('stop'); return }
        if (Date.now() - started > 300000 && !this.cancelled) { this.cancelled = true; this.emit('limit') }
      } catch { this.dispose() }
    }, 20)
    if (!suppress) this.emit('start')
  }
  private clear() { clearInterval(this.timer); this.timer = undefined }
  cancel() { if (!this.cancelled) { this.cancelled = true; this.emit('cancel') } }
  dispose() { this.clear(); this.cancelled = true; this.emit('cancel') }
}
