import { describe, expect, it, vi } from 'vitest'

import { fetchSetupState, isSetupRunning, startSetup, uninstallSetup } from './segmentationSetup'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('segmentation installer service', () => {
  it('reads and starts the host-level installer', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'idle', installed: false, venv: '/v', commands: [], log: '' }))
      .mockResolvedValueOnce(jsonResponse({ started: true, state: { status: 'pending' } }))
    vi.stubGlobal('fetch', fetchMock)

    const state = await fetchSetupState(50)
    const started = await startSetup(true)

    expect(state.status).toBe('idle')
    expect(started.started).toBe(true)
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/segmentation/setup?tail=50')
    const init = fetchMock.mock.calls[1][1] as RequestInit
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ force: true, reuse_existing: false })
  })

  it('asks the installer to reuse the pre-MIRA weights and license', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ started: true, state: { status: 'pending' } }))
    vi.stubGlobal('fetch', fetchMock)

    await startSetup(false, true)

    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(JSON.parse(String(init.body))).toEqual({ force: false, reuse_existing: true })
  })

  it('removes MIRA\'s own install and reports what went away', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        removed: ['tool environment', 'commands'],
        warnings: [],
        installed: false,
        state: { status: 'idle', removed: ['tool environment', 'commands'] },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await uninstallSetup({ remove_weights: true, remove_license: false })

    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/segmentation/setup/uninstall')
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ remove_weights: true, remove_license: false })
    expect(result.removed).toEqual(['tool environment', 'commands'])
  })

  it('surfaces the engine reason when an uninstall is refused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({ ok: false, reason: 'an installer is still running; cancel it first' }, 409),
      ),
    )

    await expect(uninstallSetup()).rejects.toThrow('an installer is still running; cancel it first')
  })

  it('treats only the running states as active', () => {
    expect(isSetupRunning({ status: 'pending' })).toBe(true)
    expect(isSetupRunning({ status: 'installing' })).toBe(true)
    expect(isSetupRunning({ status: 'creating-venv' })).toBe(true)
    expect(isSetupRunning({ status: 'downloading' })).toBe(true)
    expect(isSetupRunning({ status: 'verifying' })).toBe(true)
    expect(isSetupRunning({ status: 'idle' })).toBe(false)
    expect(isSetupRunning({ status: 'done' })).toBe(false)
    expect(isSetupRunning({ status: 'failed' })).toBe(false)
    expect(isSetupRunning({ status: 'cancelled' })).toBe(false)
    expect(isSetupRunning(null)).toBe(false)
  })
})
