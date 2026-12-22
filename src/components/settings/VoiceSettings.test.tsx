import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { VoiceSettings } from './VoiceSettings'
import { useGlobalVoiceStore } from '@/stores/globalVoiceStore'
import { DEFAULT_GLOBAL_VOICE_SHORTCUT } from '@/lib/globalVoiceShortcut'

const edit = vi.fn()
const changed = vi.fn()
beforeEach(() => {
  edit.mockReset().mockResolvedValue({ enabled: true }); changed.mockClear()
  useGlobalVoiceStore.setState({ shortcutRecording: false, registration: { enabled: true }, paused: false })
  window.electronAPI = { platform: 'win32', configureGlobalVoice: vi.fn(), setGlobalVoiceShortcutEditing: edit } as never
})
afterEach(() => { delete window.electronAPI })
function Settings() {
  const [shortcut, setShortcut] = useState(DEFAULT_GLOBAL_VOICE_SHORTCUT)
  return <VoiceSettings mode="hold" shortcut={{ kind: 'f8' }} zh={false} onMode={vi.fn()} onShortcut={vi.fn()}
    globalEnabled globalShortcut={shortcut} onGlobalEnabled={vi.fn()} onGlobalShortcut={value => { changed(value); setShortcut(value) }} />
}
async function record() {
  fireEvent.change(screen.getByLabelText('Global shortcut'), { target: { value: 'custom' } })
  await screen.findByText('Press keys… Esc cancels')
}
function chord(key = 'F10') {
  fireEvent.keyDown(window, { key, code: key })
  fireEvent.keyUp(window, { key, code: key })
}
it('pauses activation, captures one chord despite repeat and restores after every key is up', async () => {
  render(<Settings />); await record()
  expect(edit).toHaveBeenCalledWith(true)
  expect(useGlobalVoiceStore.getState().shortcutRecording).toBe(true)
  fireEvent.keyDown(window, { key: 'Control', code: 'ControlLeft', ctrlKey: true })
  fireEvent.keyDown(window, { key: 'Shift', code: 'ShiftRight', ctrlKey: true, shiftKey: true })
  fireEvent.keyDown(window, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true })
  fireEvent.keyDown(window, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true, repeat: true })
  expect(screen.getByText('Ctrl + Shift + K · Release to confirm')).toBeVisible()
  fireEvent.keyUp(window, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true })
  expect(changed).not.toHaveBeenCalled()
  fireEvent.keyUp(window, { key: 'Shift', code: 'ShiftRight', ctrlKey: true })
  fireEvent.keyUp(window, { key: 'Control', code: 'ControlLeft' })
  await waitFor(() => expect(useGlobalVoiceStore.getState().shortcutRecording).toBe(false))
  expect(changed).toHaveBeenCalledExactlyOnceWith('Control+Shift+K')
  expect(edit).toHaveBeenLastCalledWith(false)
  expect(screen.getByRole('button', { name: 'Record global shortcut' })).toHaveTextContent('Ctrl + Shift + K')
})
it('rejects the foreground binding and lets the user retry without losing the previous shortcut', async () => {
  render(<Settings />); await record(); chord('F8')
  expect(screen.getByRole('alert')).toHaveTextContent('matches the foreground voice shortcut')
  expect(changed).not.toHaveBeenCalled()
  chord('F10')
  await waitFor(() => expect(changed).toHaveBeenCalledWith('F10'))
})
it.each(['Escape', 'blur', 'unmount'])('restores the original shortcut on %s', async action => {
  const view = render(<Settings />); await record()
  if (action === 'Escape') fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' })
  if (action === 'blur') fireEvent.blur(window)
  if (action === 'unmount') view.unmount()
  await waitFor(() => expect(useGlobalVoiceStore.getState().shortcutRecording).toBe(false))
  expect(edit).toHaveBeenLastCalledWith(false)
  expect(changed).not.toHaveBeenCalled()
})
it('does not capture keys until the native shortcut has been unregistered', async () => {
  let ready!: (value: { enabled: boolean }) => void
  edit.mockImplementationOnce(() => new Promise(resolve => { ready = resolve }))
  render(<Settings />)
  fireEvent.change(screen.getByLabelText('Global shortcut'), { target: { value: 'custom' } })
  chord(); expect(changed).not.toHaveBeenCalled()
  await act(async () => { ready({ enabled: false }) })
  chord()
  await waitFor(() => expect(changed).toHaveBeenCalledWith('F10'))
})
it('handles Command keyup when macOS omits the letter release', async () => {
  window.electronAPI!.platform = 'darwin'
  render(<Settings />); await record()
  fireEvent.keyDown(window, { key: 'Meta', code: 'MetaLeft', metaKey: true })
  fireEvent.keyDown(window, { key: 'k', code: 'KeyK', metaKey: true })
  fireEvent.keyUp(window, { key: 'Meta', code: 'MetaLeft' })
  await waitFor(() => expect(changed).toHaveBeenCalledWith('Command+K'))
})
it('records logical letters on a non-US layout and rejects AltGr', async () => {
  render(<Settings />); await record()
  fireEvent.keyDown(window, { key: 'AltGraph', code: 'AltRight', modifierAltGraph: true })
  expect(changed).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: 'Control', code: 'ControlLeft', ctrlKey: true })
  fireEvent.keyDown(window, { key: 'Shift', code: 'ShiftLeft', ctrlKey: true, shiftKey: true })
  fireEvent.keyDown(window, { key: 'K', code: 'KeyD', ctrlKey: true, shiftKey: true })
  fireEvent.keyUp(window, { key: 'K', code: 'KeyD', ctrlKey: true, shiftKey: true })
  fireEvent.keyUp(window, { key: 'Shift', code: 'ShiftLeft', ctrlKey: true })
  fireEvent.keyUp(window, { key: 'Control', code: 'ControlLeft' })
  await waitFor(() => expect(changed).toHaveBeenCalledWith('Control+Shift+K'))
})
