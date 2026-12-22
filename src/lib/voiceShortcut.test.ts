import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HoldShortcut, defaultVoiceShortcut, normalizeVoiceShortcut, validVoiceCodes, voiceShortcutCodes } from './voiceShortcut'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
function setup(codes = ['AltRight']) {
  const actions = { allowed: vi.fn(() => true), start: vi.fn(), finish: vi.fn(), cancel: vi.fn(), interrupt: vi.fn() }
  return { keys: new HoldShortcut(codes, actions), actions }
}
describe('foreground hold shortcut', () => {
  it('uses F8 on Windows so AltGr typing cannot block the default voice shortcut', () => {
    const shortcut = defaultVoiceShortcut('Win32')
    expect(shortcut).toEqual({ kind: 'f8' })
    expect(defaultVoiceShortcut('MacIntel')).toEqual({ kind: 'right_option' })
    expect(normalizeVoiceShortcut(shortcut)).toEqual(shortcut)
    const { keys, actions } = setup(voiceShortcutCodes(shortcut))
    keys.keyDown('ControlLeft'); keys.keyDown('AltRight'); vi.advanceTimersByTime(300)
    keys.keyUp('AltRight'); keys.keyUp('ControlLeft')
    expect(actions.start).not.toHaveBeenCalled()
    keys.keyDown('F8'); vi.advanceTimersByTime(250); keys.keyUp('F8')
    expect(actions.start).toHaveBeenCalledTimes(1)
    expect(actions.finish).toHaveBeenCalledTimes(1)
  })
  it('distinguishes right Option, ignores repeat and completes only on release', () => {
    const { keys, actions } = setup()
    keys.keyDown('AltLeft'); vi.advanceTimersByTime(300); keys.keyUp('AltLeft')
    expect(actions.start).not.toHaveBeenCalled()
    keys.keyDown('AltRight'); vi.advanceTimersByTime(250)
    keys.keyDown('AltRight', true); keys.keyDown('AltRight')
    expect(actions.start).toHaveBeenCalledTimes(1)
    expect(actions.finish).not.toHaveBeenCalled()
    keys.keyUp('AltRight'); keys.keyUp('AltRight')
    expect(actions.finish).toHaveBeenCalledTimes(1)
  })
  it('does not start on taps, a chord or a blocked composer', () => {
    const { keys, actions } = setup()
    keys.keyDown('AltRight'); vi.advanceTimersByTime(100); keys.keyUp('AltRight'); vi.advanceTimersByTime(300)
    keys.keyDown('AltRight'); keys.keyDown('ArrowRight'); vi.advanceTimersByTime(300)
    keys.keyUp('ArrowRight'); keys.keyUp('AltRight')
    actions.allowed.mockReturnValue(false)
    keys.keyDown('AltRight'); vi.advanceTimersByTime(300); keys.keyUp('AltRight')
    expect(actions.start).not.toHaveBeenCalled(); expect(actions.finish).not.toHaveBeenCalled()
  })
  it('cancels on another key and cannot restart until all keys are released', () => {
    const { keys, actions } = setup()
    keys.keyDown('AltRight'); vi.advanceTimersByTime(250)
    keys.keyDown('KeyC'); keys.keyUp('KeyC'); keys.keyDown('AltRight', true); keys.keyUp('AltRight')
    expect(actions.cancel).toHaveBeenCalledTimes(1); expect(actions.finish).not.toHaveBeenCalled()
    keys.keyDown('AltRight'); vi.advanceTimersByTime(250); keys.keyUp('AltRight')
    expect(actions.finish).toHaveBeenCalledTimes(1)
  })
  it('preserves text on blur and never treats the later release as sending', () => {
    const { keys, actions } = setup()
    keys.keyDown('AltRight'); vi.advanceTimersByTime(250); keys.reset(); keys.keyUp('AltRight')
    expect(actions.interrupt).toHaveBeenCalledTimes(1); expect(actions.finish).not.toHaveBeenCalled()
    keys.keyDown('AltRight'); keys.reset(); vi.advanceTimersByTime(300)
    expect(actions.start).toHaveBeenCalledTimes(1)
  })
  it('supports a custom chord and ends when any required key is released', () => {
    const { keys, actions } = setup(['ControlLeft', 'Space'])
    keys.keyDown('ControlLeft'); vi.advanceTimersByTime(300)
    expect(actions.start).not.toHaveBeenCalled()
    keys.keyDown('Space'); vi.advanceTimersByTime(250)
    keys.keyUp('ControlLeft'); keys.keyUp('Space')
    expect(actions.start).toHaveBeenCalledTimes(1); expect(actions.finish).toHaveBeenCalledTimes(1)
  })
  it('validates saved and custom bindings without taking ordinary typing keys', () => {
    for (const codes of [['Space'], ['KeyA'], ['Escape'], ['AltRight', 'KeyC'], ['AltRight', 'AltRight']]) expect(validVoiceCodes(codes)).toBe(false)
    expect(validVoiceCodes(['AltRight'])).toBe(true)
    expect(validVoiceCodes(['F8'])).toBe(true)
    expect(normalizeVoiceShortcut({ kind: 'custom', codes: ['KeyA'] })).toEqual({ kind: 'right_option' })
    expect(normalizeVoiceShortcut({ kind: 'disabled' })).toEqual({ kind: 'disabled' })
  })
})
