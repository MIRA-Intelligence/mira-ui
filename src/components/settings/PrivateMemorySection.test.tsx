import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PrivateMemorySection } from './PrivateMemorySection'
import { useSettingsStore } from '@/stores/settingsStore'

const API = 'http://agent.local/api'
const initialSettings = useSettingsStore.getState()

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('PrivateMemorySection', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    useSettingsStore.setState(initialSettings, true)
    useSettingsStore.setState({ language: 'en', deploymentMode: 'remoteManual', apiUrl: API })
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('lists private facts and moves one after confirmation', async () => {
    fetchMock.mockResolvedValueOnce(json({ content: '', facts: ['- Prefers metric units', '- Patient A is diabetic'] }))
    render(<PrivateMemorySection engine={{ apiUrl: API }} lang="en" />)
    expect(await screen.findByText('- Prefers metric units')).toBeTruthy()

    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    fireEvent.click(screen.getAllByText('Move to shared memory')[0])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(json({ content: '', facts: ['- Patient A is diabetic'] }))
    fireEvent.click(screen.getAllByText('Move to shared memory')[0])
    await waitFor(() => expect(screen.queryByText('- Prefers metric units')).toBeNull())
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toBe(`${API}/private-memory/promote`)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ text: '- Prefers metric units' })
  })

  it('says when nothing was learned yet', async () => {
    fetchMock.mockResolvedValueOnce(json({ content: '# Private Memory\n', facts: [] }))
    render(<PrivateMemorySection engine={{ apiUrl: API }} lang="en" />)
    expect(await screen.findByText(/Nothing learned in private chats/)).toBeTruthy()
  })

  it('renders nothing for an older engine', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }))
    const { container } = render(<PrivateMemorySection engine={{ apiUrl: API }} lang="en" />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })
})
