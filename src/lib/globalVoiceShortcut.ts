// Indices are shared with electron/native/voice-key-state.cc.
export const GLOBAL_VOICE_SHORTCUTS = ['CommandOrControl+Shift+Space', 'Alt+Shift+Space', 'CommandOrControl+Shift+F9'] as const
export type GlobalVoiceShortcut = typeof GLOBAL_VOICE_SHORTCUTS[number]
export const DEFAULT_GLOBAL_VOICE_SHORTCUT: GlobalVoiceShortcut = GLOBAL_VOICE_SHORTCUTS[0]
export function normalizeGlobalVoiceShortcut(value: unknown): GlobalVoiceShortcut {
  return GLOBAL_VOICE_SHORTCUTS.includes(value as GlobalVoiceShortcut) ? value as GlobalVoiceShortcut : DEFAULT_GLOBAL_VOICE_SHORTCUT
}
export function globalVoiceShortcutLabel(value: GlobalVoiceShortcut, mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)): string {
  return value.replace('CommandOrControl', mac ? '⌘' : 'Ctrl').replace('Alt', mac ? '⌥' : 'Alt').replace('Shift', mac ? '⇧' : 'Shift').replace(/\+/g, ' + ')
}
export type GlobalVoicePhase = 'idle' | 'preparing' | 'recording' | 'finishing' | 'running'
export type GlobalVoiceCommand = 'start' | 'stop' | 'cancel' | 'limit'
export interface GlobalVoiceRegistration { enabled: boolean; error?: 'shortcut_in_use' | 'permission_required' | 'unavailable' }
export interface GlobalVoiceHud { phase: GlobalVoicePhase; elapsedMs: number; zh: boolean }
