import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GlobalVoiceHold } from './globalVoiceHold'
import { DEFAULT_GLOBAL_VOICE_SHORTCUT } from '../src/lib/globalVoiceShortcut'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
function fixture() {
  const keys = { allowed: vi.fn(() => true), resolve: vi.fn(() => 49), held: vi.fn(() => true), request: vi.fn(() => true) }
  const emit = vi.fn()
  return { keys, emit, hold: new GlobalVoiceHold(keys, emit) }
}
it('starts once on down and sends once on release, including OS key repeat', () => {
  const { keys, emit, hold } = fixture()
  hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT); hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  vi.advanceTimersByTime(100)
  expect(emit.mock.calls).toEqual([['start']])
  keys.held.mockReturnValue(false)
  vi.advanceTimersByTime(40)
  expect(emit.mock.calls).toEqual([['start'], ['stop']])
  expect(vi.getTimerCount()).toBe(0)
})
it('cancel suppresses repeats until release without accidentally sending', () => {
  const { keys, emit, hold } = fixture()
  hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT); hold.cancel()
  hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT); vi.advanceTimersByTime(40)
  keys.held.mockReturnValue(false); vi.advanceTimersByTime(20)
  expect(emit.mock.calls).toEqual([['start'], ['cancel']])
  keys.held.mockReturnValue(true); hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  expect(emit).toHaveBeenLastCalledWith('start')
  hold.dispose()
})
it('does not start after a very short tap or without permission', () => {
  const { keys, emit, hold } = fixture()
  keys.held.mockReturnValue(false); hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  keys.held.mockReturnValue(true); keys.allowed.mockReturnValue(false)
  hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  expect(emit).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
it('revoked permission and disposal release the timer and cancel recording', () => {
  const { keys, emit, hold } = fixture()
  hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  keys.allowed.mockReturnValue(false); vi.advanceTimersByTime(20)
  expect(emit).toHaveBeenLastCalledWith('cancel')
  expect(vi.getTimerCount()).toBe(0)
})
it('bounds a missing release to five minutes and waits for a fresh press', () => {
  const { emit, hold } = fixture()
  hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  vi.advanceTimersByTime(301000)
  hold.press(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  expect(emit.mock.calls).toEqual([['start'], ['limit']])
  hold.dispose()
  expect(vi.getTimerCount()).toBe(0)
})

it('resolves a custom key once per hold and polls the same physical key until release', () => {
  const { keys, emit, hold } = fixture()
  keys.resolve.mockReturnValue(40)
  hold.press('Control+Shift+K')
  vi.advanceTimersByTime(60)
  expect(keys.resolve).toHaveBeenCalledExactlyOnceWith('K')
  expect(keys.held).toHaveBeenLastCalledWith(40, 3)
  keys.held.mockReturnValue(false); vi.advanceTimersByTime(20)
  expect(emit.mock.calls).toEqual([['start'], ['stop']])
})
it('rearming after shortcut editing waits for release and a fresh physical press', () => {
  const { keys, emit, hold } = fixture()
  hold.press('F10', true); hold.press('F10'); vi.advanceTimersByTime(60)
  expect(emit).not.toHaveBeenCalled()
  keys.held.mockReturnValue(false); vi.advanceTimersByTime(20)
  expect(emit).not.toHaveBeenCalled()
  keys.held.mockReturnValue(true); hold.press('F10')
  expect(emit.mock.calls).toEqual([['start']])
  hold.dispose()
})
it('never records an unresolved layout key', () => {
  const { keys, emit, hold } = fixture()
  keys.resolve.mockReturnValue(-1); hold.press('Control+Shift+K')
  expect(emit).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
