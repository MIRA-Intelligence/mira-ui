import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { ComposerHints } from './ComposerHints'

beforeEach(() => {
  vi.useFakeTimers()
  useSettingsStore.setState({ language: 'zh', voiceMode: 'hold', voiceShortcut: { kind: 'right_option' }, sendShortcut: 'enter' })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
const tick = () => act(() => vi.advanceTimersByTime(8000))

it('rotates hints and pauses while recording, hovered, or hidden', () => {
  const { rerender } = render(<ComposerHints />)
  const hint = screen.getByTestId('composer-hint')
  expect(hint).toHaveTextContent('原草稿保留')
  tick()
  expect(hint).toHaveTextContent('Enter 发送')
  fireEvent.pointerEnter(hint)
  tick()
  expect(hint).toHaveTextContent('Enter 发送')
  fireEvent.pointerLeave(hint)
  rerender(<ComposerHints paused />)
  tick()
  expect(hint).toHaveTextContent('Enter 发送')
  rerender(<ComposerHints />)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  tick()
  expect(hint).toHaveTextContent('Enter 发送')
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  tick()
  expect(hint).toHaveTextContent('闪电图标')
  tick(); tick(); tick()
  expect(hint).toHaveTextContent('原草稿保留')
})

it('uses current voice and send preferences, including after a settings change', () => {
  render(<ComposerHints />)
  const hint = screen.getByTestId('composer-hint')
  act(() => useSettingsStore.setState({ voiceMode: 'toggle', sendShortcut: 'shift_enter' }))
  expect(hint).toHaveTextContent('点击开始，再点结束')
  tick()
  expect(hint).toHaveTextContent('Shift + Enter 发送，Enter 换行')
  act(() => useSettingsStore.setState({ language: 'en', voiceMode: 'hold', voiceShortcut: { kind: 'disabled' } }))
  expect(hint).toHaveTextContent('Hold the microphone')
})
