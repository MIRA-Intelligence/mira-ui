import { createRequire } from 'node:module'
import path from 'node:path'
import { GLOBAL_VOICE_SHORTCUTS, type GlobalVoiceShortcut, type GlobalVoiceCommand } from '../src/lib/globalVoiceShortcut'

export interface VoiceKeyState { allowed(): boolean; request(): boolean; held(chord: number): boolean }
export function loadVoiceKeyState(): VoiceKeyState {
  return createRequire(__filename)(path.join(__dirname, 'native', 'voice-key-state.node'))
}

/** Poll only during a hold. GlobalShortcut reserves the chord and detects down;
 * native key state detects release even when the main window is hidden. */
export class GlobalVoiceHold {
  private timer?: ReturnType<typeof setInterval>
  private cancelled = false
  constructor(private keys: VoiceKeyState, private emit: (command: GlobalVoiceCommand) => void) {}
  press(shortcut: GlobalVoiceShortcut) {
    if (this.timer) return // OS key repeat
    const chord = GLOBAL_VOICE_SHORTCUTS.indexOf(shortcut)
    try { if (!this.keys.allowed() || !this.keys.held(chord)) return } catch { return }
    const started = Date.now()
    this.cancelled = false
    this.timer = setInterval(() => {
      try {
        if (!this.keys.allowed()) { this.dispose(); return }
        if (!this.keys.held(chord)) { this.clear(); if (!this.cancelled) this.emit('stop'); return }
        if (Date.now() - started > 300000 && !this.cancelled) { this.cancelled = true; this.emit('limit') }
      } catch { this.dispose() }
    }, 20)
    this.emit('start')
  }
  private clear() { clearInterval(this.timer); this.timer = undefined }
  cancel() { if (!this.cancelled) { this.cancelled = true; this.emit('cancel') } }
  dispose() { this.clear(); this.cancelled = true; this.emit('cancel') }
}
