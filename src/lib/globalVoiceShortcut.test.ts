import { describe, expect, it } from 'vitest'
import { DEFAULT_GLOBAL_VOICE_SHORTCUT, GLOBAL_VOICE_SHORTCUTS, globalVoiceConflictsWithForeground, globalVoiceKeySpec, globalVoiceShortcutError, globalVoiceShortcutFromCodes, globalVoiceShortcutLabel, normalizeGlobalVoiceShortcut, parseGlobalVoiceShortcut } from './globalVoiceShortcut'

describe('global voice shortcuts', () => {
  it.each(GLOBAL_VOICE_SHORTCUTS)('keeps the existing %s preference unchanged', shortcut => {
    expect(normalizeGlobalVoiceShortcut(shortcut)).toBe(shortcut)
    expect(globalVoiceShortcutError(shortcut, false)).toBeNull()
    expect(globalVoiceShortcutError(shortcut, true)).toBeNull()
  })
  it.each(['F10', 'Control+Shift+K', 'Alt+F9', 'Command+Control+7', 'Control+Shift+Space'])('accepts %s and round trips it', shortcut => {
    expect(normalizeGlobalVoiceShortcut(shortcut)).toBe(shortcut)
  })
  it.each([null, {}, [], '', 'A', 'Shift+A', 'Control', 'Fn', 'Control+Alt', 'Control+A+B', 'F13', 'Control+Control+K', 'Control+Escape', 'Command+Super+K', 'CommandOrControl+Control+K'])('rejects malformed or unsafe binding %j', shortcut => {
    expect(parseGlobalVoiceShortcut(shortcut)).toBeNull()
    expect(normalizeGlobalVoiceShortcut(shortcut)).toBe(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  })
  it('normalizes order and folds either side of a modifier', () => {
    expect(parseGlobalVoiceShortcut('Shift+Control+K')).toBe('Control+Shift+K')
    expect(globalVoiceShortcutFromCodes(['ShiftRight', 'KeyK', 'ControlLeft'], false)).toBe('Control+Shift+K')
    expect(globalVoiceShortcutFromCodes(['MetaRight', 'ShiftLeft', 'KeyK'], true)).toBe('Command+Shift+K')
    expect(globalVoiceShortcutFromCodes(['AltLeft', 'AltRight', 'F9'], false)).toBe('Alt+F9')
  })
  it.each(['Control+C', 'Control+Shift+Z', 'Alt+F4', 'Control+Space', 'Alt+Space', 'Super+L', 'F12', 'Control+Alt+E'])('protects Windows system/editing/AltGr binding %s', shortcut => {
    expect(globalVoiceShortcutError(shortcut, false)).toBe('reserved_shortcut')
  })
  it.each(['Command+Q', 'Command+Shift+W', 'Command+Space', 'Command+Alt+Space'])('protects macOS binding %s', shortcut => {
    expect(globalVoiceShortcutError(shortcut, true)).toBe('reserved_shortcut')
  })
  it('maps explicit Control and Command independently on macOS', () => {
    expect(globalVoiceKeySpec('Command+Control+Shift+K', true)).toEqual({ key: 'K', modifiers: 11 })
    expect(globalVoiceKeySpec(DEFAULT_GLOBAL_VOICE_SHORTCUT, true)).toEqual({ key: 'Space', modifiers: 9 })
    expect(globalVoiceKeySpec(DEFAULT_GLOBAL_VOICE_SHORTCUT, false)).toEqual({ key: 'Space', modifiers: 3 })
    expect(globalVoiceShortcutLabel('Command+Control+Shift+K', true)).toBe('⌘ + Ctrl + ⇧ + K')
  })
  it('detects foreground conflicts across side-specific keys and preset aliases', () => {
    expect(globalVoiceConflictsWithForeground('F8', { kind: 'f8' }, false)).toBe(true)
    expect(globalVoiceConflictsWithForeground('CommandOrControl+Shift+K', { kind: 'custom', codes: ['MetaRight', 'ShiftLeft', 'KeyK'] }, true)).toBe(true)
    expect(globalVoiceConflictsWithForeground('Alt+F8', { kind: 'f8' }, false)).toBe(false)
    expect(globalVoiceConflictsWithForeground('F8', { kind: 'disabled' }, false)).toBe(false)
  })
})
