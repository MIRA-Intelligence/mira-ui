import { voiceShortcutCodes, type VoiceShortcut } from './voiceShortcut'

export const GLOBAL_VOICE_SHORTCUTS = ['CommandOrControl+Shift+Space', 'Alt+Shift+Space', 'CommandOrControl+Shift+F9'] as const
// Keep the stored accelerator string compatible with the original three presets.
// All persisted/IPC input goes through parseGlobalVoiceShortcut before use.
export type GlobalVoiceShortcut = string
export const DEFAULT_GLOBAL_VOICE_SHORTCUT: GlobalVoiceShortcut = GLOBAL_VOICE_SHORTCUTS[0]
const modifiers = ['CommandOrControl', 'Command', 'Control', 'Alt', 'Shift', 'Super'] as const
const mainKey = /^(Space|[A-Z0-9]|F(?:[1-9]|1[0-2]))$/
export function parseGlobalVoiceShortcut(value: unknown): GlobalVoiceShortcut | null {
  if (typeof value !== 'string' || value.length > 80) return null
  const parts = value.split('+'), key = parts.pop()!
  if (!mainKey.test(key) || parts.length > 4 || new Set(parts).size !== parts.length) return null
  if (parts.some(part => !(modifiers as readonly string[]).includes(part))) return null
  if (parts.includes('CommandOrControl') && (parts.includes('Command') || parts.includes('Control'))) return null
  if (parts.includes('Command') && parts.includes('Super')) return null
  // A bare letter/number/space, Shift+letter or a modifier alone would steal typing.
  if (!/^F\d+$/.test(key) && !parts.some(part => part !== 'Shift')) return null
  return [...modifiers.filter(mod => parts.includes(mod)), key].join('+')
}
export function normalizeGlobalVoiceShortcut(value: unknown): GlobalVoiceShortcut {
  return parseGlobalVoiceShortcut(value) ?? DEFAULT_GLOBAL_VOICE_SHORTCUT
}
export function globalVoiceShortcutLabel(value: GlobalVoiceShortcut, mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)): string {
  const names: Record<string, string> = { CommandOrControl: mac ? '⌘' : 'Ctrl', Command: '⌘', Control: 'Ctrl', Alt: mac ? '⌥' : 'Alt', Shift: mac ? '⇧' : 'Shift', Super: mac ? '⌘' : 'Win' }
  return value.split('+').map(part => names[part] ?? part).join(' + ')
}

export type GlobalShortcutError = 'invalid_shortcut' | 'reserved_shortcut' | 'foreground_conflict'
export function globalVoiceShortcutError(value: unknown, mac: boolean): GlobalShortcutError | null {
  const parsed = parseGlobalVoiceShortcut(value)
  if (!parsed) return 'invalid_shortcut'
  const parts = parsed.replace('CommandOrControl', mac ? 'Command' : 'Control').split('+')
  const key = parts.pop()!, mods = new Set(parts)
  if ((!mac && (mods.has('Command') || mods.has('Super') || key === 'F12')) || (mac && mods.has('Super'))) return 'reserved_shortcut'
  if (key === 'Space' && (mods.size === 1 || (mac && mods.has('Command') && mods.size === 2 && mods.has('Alt')))) return 'reserved_shortcut'
  if (!mac && mods.has('Alt') && key === 'F4') return 'reserved_shortcut'
  // Ctrl+Alt+printable keys are AltGr on many Windows layouts.
  if (!mac && mods.has('Control') && mods.has('Alt') && !/^F\d+$/.test(key)) return 'reserved_shortcut'
  const primary = mac ? 'Command' : 'Control'
  if (mods.has(primary) && !mods.has('Alt') && [...mods].every(mod => mod === primary || mod === 'Shift') && /^[ACVXZYSOQWHMNPFLRT]$/.test(key)) return 'reserved_shortcut'
  return null
}

/** Native modifier mask shared with voice-key-state.cc: Shift=1, Ctrl=2, Alt=4, Meta=8. */
export function globalVoiceKeySpec(value: GlobalVoiceShortcut, mac: boolean): { key: string; modifiers: number } | null {
  const parsed = parseGlobalVoiceShortcut(value)
  if (!parsed) return null
  const parts = parsed.split('+'), key = parts.pop()!
  const bits: Record<string, number> = { Shift: 1, Control: 2, Alt: 4, Command: 8, Super: 8, CommandOrControl: mac ? 8 : 2 }
  return { key, modifiers: parts.reduce((mask, mod) => mask | bits[mod], 0) }
}

export function globalVoiceShortcutFromCodes(codes: string[], mac: boolean): GlobalVoiceShortcut | null {
  const mods = new Set<string>(), keys: string[] = []
  for (const code of codes) {
    const mod = code.match(/^(Control|Alt|Shift|Meta)(Left|Right)$/)
    if (mod) mods.add(mod[1] === 'Meta' ? mac ? 'Command' : 'Super' : mod[1])
    else keys.push(code.replace(/^(Key|Digit)/, ''))
  }
  if (keys.length !== 1) return null
  return parseGlobalVoiceShortcut([...modifiers.filter(mod => mods.has(mod)), keys[0]].join('+'))
}

export function globalVoiceConflictsWithForeground(global: GlobalVoiceShortcut, foreground: VoiceShortcut, mac: boolean): boolean {
  const other = globalVoiceShortcutFromCodes(voiceShortcutCodes(foreground), mac)
  const a = globalVoiceKeySpec(global, mac), b = other && globalVoiceKeySpec(other, mac)
  return !!(a && b && a.key === b.key && a.modifiers === b.modifiers)
}

export function globalShortcutErrorLabel(error: GlobalShortcutError, zh: boolean): string {
  if (error === 'foreground_conflict') return zh ? '与前台语音快捷键相同，请更换其中一个。' : 'This matches the foreground voice shortcut. Change one of the two.'
  if (error === 'reserved_shortcut') return zh ? '此组合用于系统操作、文字编辑或输入法，请换一组快捷键。' : 'This combination is reserved for system, editing or input-method actions. Choose another.'
  return zh ? '请选择 F1–F12，或修饰键加字母、数字、空格、功能键；不支持单独的修饰键或 Fn。' : 'Choose F1–F12, or modifiers with a letter, number, Space or function key. Modifier-only shortcuts and Fn are not supported.'
}
export type GlobalVoicePhase = 'idle' | 'preparing' | 'recording' | 'finishing' | 'running'
export type GlobalVoiceCommand = 'start' | 'stop' | 'cancel' | 'limit'
export interface GlobalVoiceRegistration { enabled: boolean; error?: 'shortcut_in_use' | 'permission_required' | 'unavailable' | GlobalShortcutError }
export interface GlobalVoiceHud { phase: GlobalVoicePhase; elapsedMs: number; zh: boolean }
