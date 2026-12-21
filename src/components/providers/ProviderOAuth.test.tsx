import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { ProviderOAuth } from './ProviderOAuth'

const initial = useSettingsStore.getState()
const url = 'https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=test'
const codex = { status: 'pending', url, flow_id: 'local-flow', manual: false, user_code: '' }
const github = { ...codex, url: 'https://github.com/login/device', user_code: 'ABCD-EFGH' }
const request = vi.fn()
const open = vi.fn()
const response = (value: object) => new Response(JSON.stringify(value))

function show(provider: 'github_copilot' | 'openai_codex' = 'openai_codex') {
  const engine = { apiUrl: 'http://127.0.0.1:18790/api', signal: new AbortController().signal }
  return render(<ProviderOAuth engine={engine} provider={provider}
    name={provider === 'openai_codex' ? 'OpenAI Codex' : 'GitHub Copilot'} />)
}

beforeEach(() => {
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('open', open)
  vi.stubGlobal('electronAPI', {})
  useSettingsStore.setState({ language: 'en', deploymentMode: 'localBundle' })
  request.mockReset().mockResolvedValueOnce(response({ status: 'signed_out' }))
  open.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useSettingsStore.setState(initial, true)
})

describe('Provider browser sign-in', () => {
  it('opens Codex in the desktop browser and updates the status after approval', async () => {
    vi.useFakeTimers()
    request.mockResolvedValueOnce(response(codex)).mockResolvedValueOnce(response({ status: 'authenticated' }))
    show()
    await act(async () => { fireEvent.click(screen.getByText('Authorize in browser')) })
    expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer')
    expect(request.mock.calls[1][0]).toBe('http://127.0.0.1:18790/api/providers/openai_codex/oauth/start')
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(screen.getByText(/OpenAI Codex authorized/)).toBeInTheDocument()
    expect(screen.getByText('Reauthorize')).toBeInTheDocument()
    expect(request.mock.calls[2][1].body).toBe(JSON.stringify({ flow_id: codex.flow_id }))
  })

  it('keeps a direct link and the device code when web popups are blocked, and cancels', async () => {
    vi.stubGlobal('electronAPI', undefined)
    useSettingsStore.setState({ language: 'zh' })
    request.mockResolvedValueOnce(response(github)).mockResolvedValueOnce(response({ status: 'cancelled' }))
    show('github_copilot')
    fireEvent.click(screen.getByText('网页授权'))
    expect(await screen.findByText(github.user_code)).toBeInTheDocument()
    expect(screen.getByRole('link')).toHaveAttribute('href', github.url)
    fireEvent.click(screen.getByText('取消'))
    expect(request.mock.calls[2][0]).toMatch(/github_copilot\/oauth\/cancel$/)
    expect(screen.queryByText(github.user_code)).toBeNull()
  })

  it('keeps the current flow after an invalid manual callback and releases it on unmount', async () => {
    useSettingsStore.setState({ deploymentMode: 'remoteSsh' })
    request.mockResolvedValueOnce(response({ ...codex, manual: true }))
      .mockResolvedValueOnce(response({ status: 'invalid_callback' }))
      .mockResolvedValueOnce(response({ status: 'cancelled' }))
    const view = show()
    fireEvent.click(screen.getByText('Authorize in browser'))
    const input = await screen.findByLabelText('Redirect URL')
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ manual: true })
    fireEvent.change(input, { target: { value: 'invalid' } })
    fireEvent.click(screen.getByText('Submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent(/does not match/)
    expect(input).toHaveValue('')
    view.unmount()
    expect(request.mock.calls.at(-1)?.[0]).toMatch(/oauth\/cancel$/)
  })

  it('blocks unexpected authorization origins and preserves existing authorization on error', async () => {
    request.mockReset().mockResolvedValueOnce(response({ status: 'authenticated' }))
      .mockResolvedValueOnce(response({ ...codex, url: url.replace('openai.com', 'openai.com.invalid') }))
      .mockResolvedValueOnce(response({ status: 'cancelled' }))
    show()
    fireEvent.click(await screen.findByText('Reauthorize'))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not complete/)
    expect(open).not.toHaveBeenCalled()
    expect(screen.getByText(/OpenAI Codex authorized/)).toBeInTheDocument()
  })

  it('explains how to log in with an old Engine', async () => {
    request.mockReset().mockResolvedValueOnce(new Response('', { status: 404 }))
    show()
    expect(await screen.findByRole('note')).toHaveTextContent('mira onboard --wizard')
    expect(screen.queryByText('Authorize in browser')).toBeNull()
  })
})
