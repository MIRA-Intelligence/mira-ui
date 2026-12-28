// @vitest-environment node
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { UserGateway } from './userGateway'

vi.mock('../diagnostics', () => ({ logDesktopEvent: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: vi.fn() }))

function launch() {
  const child = Object.assign(new EventEmitter(), {
    pid: 42, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  })
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>)
  const gateway = new UserGateway()
  const startup = gateway.start({ executable: 'mira-engine.exe', config: '', home: '', sha: 'hash' })
  const instance = vi.mocked(spawn).mock.calls.at(-1)?.[2]?.env?.MIRA_DESKTOP_SESSION
  const report = (event: string, pid = 42) => child.stdout.write(
    'MIRA_DESKTOP ' + JSON.stringify({ instance, event, pid, port: 40125 }) + '\n')
  return { child, startup, gateway, report, instance }
}

describe('private gateway', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers() })

  it.each([[17, 'WinError 17'], [null, 'initialize the workspace']])(
    'reports a workspace bootstrap error without disclosing paths (%s)', async (winerror, expected) => {
      const { child, startup, instance } = launch()
      child.stdout.write('MIRA_DESKTOP ' + JSON.stringify({
        instance, event: 'workspace-error', pid: child.pid, winerror, path: 'private-file',
      }) + '\n')
      child.emit('close', 1)
      await expect(startup).rejects.toThrow(String(expected))
      await expect(startup).rejects.not.toThrow('private-file')
    },
  )

  it('waits for both events from its own process and checks identity before authentication', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ engine_sha256_at_boot: 'different' }))
    vi.stubGlobal('fetch', fetch)
    const { startup, child, report } = launch()
    report('agent-ready', 43)
    report('listening')
    expect(fetch).not.toHaveBeenCalled()
    report('agent-ready')
    await expect(startup).rejects.toThrow('identity mismatch')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(child.stdin.read().toString()).toBe('stop\n')
    child.emit('close', 0)
  })

  it('authenticates on the selected endpoint and drains only the owned engine', async () => {
    vi.stubEnv('MIRA_GATEWAY_TOKEN', 'sentinel')
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ engine_sha256_at_boot: 'hash' }))
      .mockResolvedValueOnce(Response.json({}))
    vi.stubGlobal('fetch', fetch)
    const { startup, gateway, child, report } = launch()
    gateway.onChange = vi.fn()
    report('agent-ready')
    report('listening')
    expect((await startup).port).toBe(40125)
    expect(fetch).toHaveBeenLastCalledWith('http://127.0.0.1:40125/api/config',
      expect.objectContaining({ redirect: 'error', headers: { Authorization: 'Bearer sentinel' } }))
    const stopped = gateway.stop(true)
    expect(child.stdin.read().toString()).toBe('drain\n')
    child.emit('close', 0)
    await stopped
    expect(gateway.onChange).toHaveBeenCalledWith(true)
    expect(gateway.running).toBe(false)
  })
})
