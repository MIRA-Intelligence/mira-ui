import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockElectron = vi.hoisted(() => ({
  homeDir: '',
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getAppPath: () => mockElectron.homeDir,
    getPath: () => mockElectron.homeDir,
  },
}))

import { LocalEngineManager, POWERSHELL_UTF8_BOM, buildElevatedScript, decodeCapturedOutput } from './manager'

function mockProcessPlatform(platform: NodeJS.Platform): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  })
  return () => {
    if (descriptor) {
      Object.defineProperty(process, 'platform', descriptor)
    }
  }
}

describe('LocalEngineManager', () => {
  const originalEnginePath = process.env.MIRA_ENGINE_PATH
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'mira-ui-engine-manager-'))
    mockElectron.homeDir = tempDir

    const executable = path.join(tempDir, 'mira-engine')
    await writeFile(executable, '#!/bin/sh\nexit 0\n', 'utf8')
    await chmod(executable, 0o755)
    process.env.MIRA_ENGINE_PATH = executable
  })

  afterEach(async () => {
    if (originalEnginePath === undefined) {
      delete process.env.MIRA_ENGINE_PATH
    } else {
      process.env.MIRA_ENGINE_PATH = originalEnginePath
    }
    vi.restoreAllMocks()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('reports a stalled Windows child as running but unhealthy until it responds', async () => {
    const manager = new LocalEngineManager()
    vi.spyOn(manager, 'isUserBundle').mockReturnValue(true)
    manager.desktop.instance = { id: 'qa', port: 41234, version: '0.7.2', pid: 42 }
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const request = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(Response.json({ status: 'ok', service: 'mira-gateway', running: true }))
    expect((await manager.status()).payload).toMatchObject({ running: true, healthy: false, pid: 42 })
    expect(timeout).toHaveBeenCalledWith(3_000)
    expect(request).toHaveBeenCalledWith('http://127.0.0.1:41234/health', expect.objectContaining({ redirect: 'error' }))
    expect((await manager.status()).payload).toMatchObject({ running: true, healthy: true, pid: 42 })
  })

  it('does not transfer a successful health check to a replacement Windows child', async () => {
    const manager = new LocalEngineManager()
    vi.spyOn(manager, 'isUserBundle').mockReturnValue(true)
    manager.desktop.instance = { id: 'old', port: 41234, version: '0.7.2', pid: 42 }
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      manager.desktop.instance = { id: 'new', port: 41235, version: '0.7.2', pid: 43 }
      return Response.json({ status: 'ok', service: 'mira-gateway', running: true })
    })
    expect((await manager.status()).payload).toMatchObject({ running: true, healthy: false, pid: 43 })
  })

  it('skips the slow status command when the local engine is already healthy', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response('{"status":"ok"}', { status: 200 })
      }
      if (url.endsWith('/version')) {
        return Response.json({ agent_version: '0.4.0' })
      }
      return new Response(null, { status: 404 })
    })
    const statusSpy = vi.spyOn(LocalEngineManager.prototype, 'status')

    const state = await new LocalEngineManager().bootstrapLocalEngine()

    expect(state.phase).toBe('ready')
    expect(state.version).toBe('0.4.0')
    expect(statusSpy).not.toHaveBeenCalled()
  })

  it('reinstalls directly (skipping the slow status path) when the live engine boot SHA differs from the bundled manifest', async () => {
    const executable = process.env.MIRA_ENGINE_PATH as string
    await writeFile(
      path.join(path.dirname(executable), 'mira-engine.manifest.json'),
      JSON.stringify({ sha256: 'bundled-sha' }),
      'utf8',
    )
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response('{"status":"ok"}', { status: 200 })
      }
      if (url.endsWith('/version')) {
        return Response.json({
          agent_version: '0.3.0',
          engine_sha256: 'old-sha',
          engine_sha256_at_boot: 'old-sha',
        })
      }
      return new Response(null, { status: 404 })
    })
    const statusSpy = vi.spyOn(LocalEngineManager.prototype, 'status')
    const reinstallSpy = vi
      .spyOn(LocalEngineManager.prototype as unknown as {
        reinstallBundledEngineService: LocalEngineManager['bootstrapLocalEngine']
      }, 'reinstallBundledEngineService')
      .mockResolvedValue({
        phase: 'ready',
        message: 'updated',
        executablePath: executable,
        healthUrl: '',
        version: '0.4.0',
        operation: null,
        serviceInstalled: true,
        serviceRunning: true,
        lastCommand: null,
        error: null,
      })

    const state = await new LocalEngineManager().bootstrapLocalEngine()

    expect(state.phase).toBe('ready')
    expect(reinstallSpy).toHaveBeenCalled()
    // The slow `mira-engine status` CLI reads SHA from the state file, not
    // the live process — trusting it here would silently skip the swap.
    expect(statusSpy).not.toHaveBeenCalled()
  })

  it('forces a reinstall when the live engine does not expose engine_sha256_at_boot (legacy engine)', async () => {
    const executable = process.env.MIRA_ENGINE_PATH as string
    await writeFile(
      path.join(path.dirname(executable), 'mira-engine.manifest.json'),
      JSON.stringify({ sha256: 'bundled-sha' }),
      'utf8',
    )
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response('{"status":"ok"}', { status: 200 })
      }
      if (url.endsWith('/version')) {
        // Legacy engine re-reads the manifest on every call. After a DMG
        // swap, its `engine_sha256` matches the *new* bundle even though
        // the running process is still the old one. The UI must NOT trust
        // this field alone — only the explicit `engine_sha256_at_boot`
        // marker proves the engine snapshots its identity at startup.
        return Response.json({ agent_version: '0.3.0', engine_sha256: 'bundled-sha' })
      }
      return new Response(null, { status: 404 })
    })
    const reinstallSpy = vi
      .spyOn(LocalEngineManager.prototype as unknown as {
        reinstallBundledEngineService: LocalEngineManager['bootstrapLocalEngine']
      }, 'reinstallBundledEngineService')
      .mockResolvedValue({
        phase: 'ready',
        message: 'updated',
        executablePath: executable,
        healthUrl: '',
        version: '0.4.0',
        operation: null,
        serviceInstalled: true,
        serviceRunning: true,
        lastCommand: null,
        error: null,
      })

    const state = await new LocalEngineManager().bootstrapLocalEngine()

    expect(state.phase).toBe('ready')
    expect(reinstallSpy).toHaveBeenCalled()
  })

  it('reports the offending process when the engine port is already taken', async () => {
    const manager = new LocalEngineManager() as unknown as {
      diagnoseBootstrapFailure: (
        logTail: string,
        port: number,
        holder: { pid: number; command: string } | null,
      ) => { message: string; error: string }
    }

    const diagnosis = manager.diagnoseBootstrapFailure('', 18790, { pid: 4242, command: 'node' })

    expect(diagnosis.message).toContain('18790')
    expect(diagnosis.message).toContain('node')
    expect(diagnosis.message).toContain('4242')
  })

  it('uses elevated service lifecycle commands on Windows', async () => {
    const restorePlatform = mockProcessPlatform('win32')
    try {
      const elevatedSpy = vi.spyOn(LocalEngineManager.prototype, 'runCommandElevated').mockResolvedValue({
        ok: true,
        code: 0,
        stdout: '',
        stderr: '',
        command: [],
        executablePath: process.env.MIRA_ENGINE_PATH ?? null,
      })
      const runCommandSpy = vi.spyOn(LocalEngineManager.prototype, 'runCommand')
      const manager = new LocalEngineManager()

      await manager.installService(18790)
      await manager.start()
      await manager.stop()
      await manager.restart()

      expect(elevatedSpy).toHaveBeenNthCalledWith(1, [
        'install-service',
        '--host',
        '127.0.0.1',
        '--port',
        '18790',
        '--home',
        tempDir,
        '--config',
        path.join(tempDir, '.mira', 'config.json'),
      ], { timeoutMs: 180_000 })
      expect(elevatedSpy).toHaveBeenNthCalledWith(2, ['start', '--home', tempDir], { timeoutMs: 180_000 })
      expect(elevatedSpy).toHaveBeenNthCalledWith(3, ['stop', '--home', tempDir], { timeoutMs: 180_000 })
      expect(elevatedSpy).toHaveBeenNthCalledWith(4, ['restart', '--home', tempDir], { timeoutMs: 180_000 })
      expect(runCommandSpy).not.toHaveBeenCalled()
    } finally {
      restorePlatform()
    }
  })

  it('uses one restart command on macOS', async () => {
    const restorePlatform = mockProcessPlatform('darwin')
    try {
      const command = vi.spyOn(LocalEngineManager.prototype, 'runCommand').mockResolvedValue({
        ok: true, code: 0, stdout: '', stderr: '', command: ['restart'], executablePath: null,
      })
      await new LocalEngineManager().restart()
      expect(command).toHaveBeenCalledExactlyOnceWith(['restart'])
    } finally { restorePlatform() }
  })

  it('preserves structured status errors from the engine', async () => {
    vi.spyOn(LocalEngineManager.prototype, 'runCommand').mockResolvedValue({
      ok: false, code: 1, stdout: JSON.stringify({ state: 'conflict', error: 'another installation' }),
      stderr: '', command: ['status'], executablePath: null,
    })
    const result = await new LocalEngineManager().status()
    expect(result.result.ok).toBe(false)
    expect(result.payload).toEqual({ state: 'conflict', error: 'another installation' })
  })

  it('takes the fast path when the live engine boot SHA matches the bundled manifest', async () => {
    const executable = process.env.MIRA_ENGINE_PATH as string
    await writeFile(
      path.join(path.dirname(executable), 'mira-engine.manifest.json'),
      JSON.stringify({ sha256: 'bundled-sha' }),
      'utf8',
    )
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response('{"status":"ok"}', { status: 200 })
      }
      if (url.endsWith('/version')) {
        return Response.json({
          agent_version: '0.4.0',
          engine_sha256: 'bundled-sha',
          engine_sha256_at_boot: 'bundled-sha',
        })
      }
      return new Response(null, { status: 404 })
    })
    const statusSpy = vi.spyOn(LocalEngineManager.prototype, 'status')

    const state = await new LocalEngineManager().bootstrapLocalEngine()

    expect(state.phase).toBe('ready')
    expect(state.version).toBe('0.4.0')
    expect(statusSpy).not.toHaveBeenCalled()
  })

  describe('Windows desktop upgrade with a retained home', () => {
    let stateFile: string
    let configFile: string
    const config = JSON.stringify({
      agents: { defaults: { provider: 'deepseek', model: 'deepseek/deepseek-chat', workspace: 'C:/old-workspace' } },
      providers: { deepseek: { enabled: true }, custom: { enabled: false, apiBase: 'http://127.0.0.1:9/v1' } },
      channels: { ui: { enabled: true, allowFrom: ['*'] } },
    })
    beforeEach(async () => {
      const restore = mockProcessPlatform('win32')
      const original = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
      Object.defineProperty(process, 'resourcesPath', { value: tempDir, configurable: true })
      const home = path.join(tempDir, '.mira')
      vi.stubEnv('MIRA_HOME', home)
      vi.stubEnv('MIRA_CONFIG_PATH', '')
      await mkdir(path.join(home, 'runtime'), { recursive: true })
      configFile = path.join(home, 'config.json')
      stateFile = path.join(home, 'runtime', 'agent-service-state.json')
      await writeFile(configFile, config)
      await writeFile(path.join(tempDir, 'user-engine.json'), '{}')
      const dir = path.join(tempDir, 'bundled-engine', 'win32', 'mira-engine')
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, 'mira-engine.exe'), '', { mode: 0o755 })
      await writeFile(path.join(dir, 'mira-engine.manifest.json'), JSON.stringify({ sha256: 'bundle' }))
      return () => {
        restore()
        if (original) Object.defineProperty(process, 'resourcesPath', original)
        else Reflect.deleteProperty(process, 'resourcesPath')
        vi.unstubAllEnvs()
      }
    })

    const absent = { service_mode: 'windows-service', installed: false, running: false, state: 'nonexistent' }
    function prepare(info: object, ok = true) {
      const manager = new LocalEngineManager()
      const status = vi.spyOn(manager, 'runCommand').mockResolvedValue({
        ok, code: ok ? 0 : 1, stdout: JSON.stringify(info), stderr: '', command: ['status'], executablePath: null,
      })
      const start = vi.spyOn(manager.desktop, 'start').mockResolvedValue({
        id: 'desktop', port: 18790, version: '0.7.1', pid: 123,
      })
      return { manager, status, start }
    }

    it('keeps existing settings after a normal service migration without probing the service', async () => {
      await writeFile(stateFile, JSON.stringify({ installed: false, running: false, service_mode: 'windows-service' }))
      const { manager, status, start } = prepare(absent)
      expect((await manager.bootstrapLocalEngine()).phase).toBe('ready')
      expect(status).not.toHaveBeenCalled()
      expect(start).toHaveBeenCalledTimes(1)
      expect(await readFile(configFile, 'utf8')).toBe(config)
    })

    it('uses a verified old service without starting a second writer', async () => {
      await writeFile(stateFile, JSON.stringify({ installed: true, service_mode: 'windows-service' }))
      const { manager, start } = prepare({
        installed: true, running: true, healthy: true, host: '127.0.0.1', port: 18790, config_path: configFile,
      })
      expect((await manager.bootstrapLocalEngine()).runtimeMode).toBe('windows-service')
      expect(start).not.toHaveBeenCalled()
    })

    it.each(['', '{"installed":', 'null'])('verifies service removal before recovering from %j', async (raw) => {
      await writeFile(stateFile, raw)
      const { manager, status, start } = prepare(absent)
      expect((await manager.bootstrapLocalEngine()).phase).toBe('ready')
      expect(status).toHaveBeenCalledExactlyOnceWith(['status'])
      expect(start).toHaveBeenCalledTimes(1)
      expect(await readFile(configFile, 'utf8')).toBe(config)
      expect(await readFile(stateFile, 'utf8')).toBe(raw)
    })

    it.each([
      [{ ...absent, installed: true, running: true, state: 'running' }, true],
      [{ ...absent, state: 'unknown' }, true],
      [{}, true],
      [absent, false],
    ] as const)('never starts a second engine on an unverified service result %j', async (info, ok) => {
      await writeFile(stateFile, '')
      const { manager, start } = prepare(info, ok)
      expect((await manager.bootstrapLocalEngine()).phase).toBe('error')
      expect(start).not.toHaveBeenCalled()
      expect(await readFile(configFile, 'utf8')).toBe(config)
    })
  })

  describe('macOS bundle registration', () => {
    const result = { ok: true, code: 0, stdout: '', stderr: '', command: [], executablePath: null }
    beforeEach(async () => {
      const restore = mockProcessPlatform('darwin')
      vi.stubEnv('MIRA_HOME', path.join(tempDir, '.mira'))
      vi.stubEnv('MIRA_CONFIG_PATH', '')
      await mkdir(path.join(tempDir, '.mira/runtime'), { recursive: true })
      await writeFile(path.join(tempDir, 'mira-engine.manifest.json'), JSON.stringify({ sha256: 'bundle' }))
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => String(url).endsWith('/version')
        ? Response.json({ agent_version: '0.6.1', engine_executable: process.env.MIRA_ENGINE_PATH, engine_sha256_at_boot: 'bundle' })
        : Response.json({ status: 'ok' }))
      return () => {
        restore()
        vi.unstubAllEnvs()
      }
    })

    async function register(overrides: Record<string, string>) {
      const saved = {
        installed: true, running: true, service_mode: 'launchd', engine_sha256: 'bundle',
        engine_executable: process.env.MIRA_ENGINE_PATH, config_path: path.join(tempDir, '.mira/config.json'),
        ...overrides,
      }
      await writeFile(path.join(tempDir, '.mira/runtime/agent-service-state.json'), JSON.stringify(saved))
      return saved
    }

    it.each([
      ['bootstrapLocalEngine', { config_path: '/tmp/mira-team-demo/config.json' }],
      ['restart', { engine_executable: '/dev-build/mira-engine' }],
      ['start', { engine_sha256: 'old' }],
    ] as const)('updates stale launchd metadata on %s before trusting a healthy endpoint', async (action, overrides) => {
      const manager = new LocalEngineManager()
      const stale = await register(overrides)
      vi.spyOn(manager, 'status').mockResolvedValue({ result, payload: stale })
      const install = vi.spyOn(manager, 'installService').mockImplementation(async () => {
        await register({})
        return result
      })
      const raw = vi.spyOn(manager, 'runCommand')
      const outcome = await manager[action]()
      if ('phase' in outcome) expect(outcome.phase).toBe('ready')
      else expect(outcome.ok).toBe(true)
      expect(install).toHaveBeenCalledExactlyOnceWith(18790)
      expect(raw).not.toHaveBeenCalled()
    })

    it('announces an update while waiting for an older engine to check ownership', async () => {
      await register({ engine_sha256: 'old' })
      const manager = new LocalEngineManager()
      const status = vi.spyOn(manager, 'status').mockImplementation(async () => {
        expect(manager.getState()).toMatchObject({ operation: 'update', phase: 'checking' })
        return { result: { ...result, ok: false }, payload: null }
      })
      const install = vi.spyOn(manager, 'installService')
      expect(await manager.bootstrapLocalEngine()).toMatchObject({ operation: 'update', phase: 'error' })
      expect(status).toHaveBeenCalledOnce()
      expect(install).not.toHaveBeenCalled()
    })

    async function enableCheckedUpdate() {
      await writeFile(path.join(tempDir, 'mira-engine.manifest.json'), JSON.stringify({
        sha256: 'bundle', checkedLaunchdUpdate: true,
      }))
    }

    it('shares one checked install between simultaneous requests and verifies the new boot', async () => {
      await enableCheckedUpdate()
      await register({ engine_sha256: 'old' })
      const manager = new LocalEngineManager()
      const cli = vi.spyOn(manager, 'runCommand').mockImplementation(async () => {
        expect(manager.getState()).toMatchObject({ operation: 'update', phase: 'updating' })
        await register({})
        return result
      })
      const states = await Promise.all([manager.bootstrapLocalEngine(), manager.bootstrapLocalEngine()])
      expect(states.map(s => s.phase)).toEqual(['ready', 'ready'])
      expect(cli).toHaveBeenCalledOnce()
      expect(cli.mock.calls[0][0]).toEqual(expect.arrayContaining(['install-service', '--checked-update']))
    })

    it.each(['old process', 'missing state', 'stale state'])('rejects a healthy endpoint with %s', async (scenario) => {
      await enableCheckedUpdate()
      await register({ engine_sha256: 'old' })
      const manager = new LocalEngineManager()
      vi.spyOn(manager, 'runCommand').mockImplementation(async () => {
        if (scenario === 'old process') {
          await register({})
          vi.mocked(globalThis.fetch).mockImplementation(async () => Response.json({
            engine_sha256: 'bundle', engine_sha256_at_boot: 'old',
          }))
        } else if (scenario === 'missing state') {
          await rm(path.join(tempDir, '.mira/runtime/agent-service-state.json'))
        }
        return result
      })
      expect(await manager.bootstrapLocalEngine()).toMatchObject({ operation: 'update', phase: 'error' })
    })

    it('never retries a rejected checked update as an unchecked install', async () => {
      await enableCheckedUpdate()
      await register({ engine_sha256: 'old' })
      const manager = new LocalEngineManager()
      const cli = vi.spyOn(manager, 'runCommand').mockResolvedValue({
        ...result, ok: false, code: 1, stderr: 'another installation',
      })
      expect(await manager.bootstrapLocalEngine()).toMatchObject({ operation: 'update', phase: 'error' })
      expect(cli).toHaveBeenCalledOnce()
      expect(cli.mock.calls[0][0]).toContain('--checked-update')
    })

    it('rejects a healthy response from an old executable after updating registration', async () => {
      const manager = new LocalEngineManager()
      const stale = await register({ engine_executable: '/dev-build/mira-engine' })
      vi.spyOn(manager, 'status').mockResolvedValue({ result, payload: stale })
      vi.spyOn(manager, 'installService').mockImplementation(async () => {
        await register({})
        return result
      })
      vi.mocked(globalThis.fetch).mockImplementation(async () => Response.json({
        engine_executable: '/dev-build/mira-engine', engine_sha256_at_boot: 'bundle',
      }))
      expect(await manager.bootstrapLocalEngine()).toMatchObject({ phase: 'error', operation: 'update' })
    })

    it('honors a configured MIRA_CONFIG_PATH and avoids reinstall on a matching registration', async () => {
      vi.stubEnv('MIRA_CONFIG_PATH', path.join(tempDir, 'custom.json'))
      await register({ config_path: path.join(tempDir, 'custom.json') })
      const manager = new LocalEngineManager()
      const status = vi.spyOn(manager, 'status')
      const install = vi.spyOn(manager, 'installService')
      expect((await manager.bootstrapLocalEngine()).phase).toBe('ready')
      expect(status).not.toHaveBeenCalled()
      expect(install).not.toHaveBeenCalled()
    })

    it('does not overwrite an agent belonging to a different MIRA_HOME', async () => {
      await register({ config_path: '/tmp/mira-team-demo/config.json' })
      const manager = new LocalEngineManager()
      vi.spyOn(manager, 'status').mockResolvedValue({
        result: { ...result, ok: false, code: 1 },
        payload: { state: 'conflict', last_launchctl_error: 'different MIRA_HOME' },
      })
      const install = vi.spyOn(manager, 'installService')
      expect(await manager.restart()).toMatchObject({ ok: false, stderr: 'different MIRA_HOME' })
      expect(install).not.toHaveBeenCalled()
    })
  })

  it('migrates a healthy legacy Windows background engine to a Windows service', async () => {
    const restorePlatform = mockProcessPlatform('win32')
    try {
      const executable = process.env.MIRA_ENGINE_PATH as string
      await writeFile(
        path.join(path.dirname(executable), 'mira-engine.manifest.json'),
        JSON.stringify({ sha256: 'bundled-sha' }),
        'utf8',
      )
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input)
        if (url.endsWith('/health')) {
          return new Response('{"status":"ok"}', { status: 200 })
        }
        if (url.endsWith('/version')) {
          return Response.json({
            agent_version: '0.4.0',
            engine_sha256: 'bundled-sha',
            engine_sha256_at_boot: 'bundled-sha',
          })
        }
        return new Response(null, { status: 404 })
      })
      vi.spyOn(LocalEngineManager.prototype, 'status').mockResolvedValue({
        result: {
          ok: true,
          code: 0,
          stdout: '{}',
          stderr: '',
          command: [executable, 'status'],
          executablePath: executable,
        },
        payload: {
          installed: true,
          running: true,
          port: 18790,
          service_mode: 'windows-background',
          log_file: path.join(tempDir, '.mira', 'logs', 'agent-service.log'),
          engine_manifest: { sha256: 'bundled-sha' },
        },
      })
      const reinstallSpy = vi
        .spyOn(LocalEngineManager.prototype as unknown as {
          reinstallBundledEngineService: LocalEngineManager['bootstrapLocalEngine']
        }, 'reinstallBundledEngineService')
        .mockResolvedValue({
          phase: 'ready',
          message: 'migrated',
          executablePath: executable,
          healthUrl: '',
          version: '0.4.0',
          operation: null,
          serviceInstalled: true,
          serviceRunning: true,
          lastCommand: null,
          error: null,
        })

      const state = await new LocalEngineManager().bootstrapLocalEngine()

      expect(reinstallSpy).toHaveBeenCalledWith(
        18790,
        path.join(tempDir, '.mira', 'logs', 'agent-service.log'),
      )
      expect(state.phase).toBe('ready')
      expect(state.message).toBe('migrated')
    } finally {
      restorePlatform()
    }
  })

  it('retries install-service once when the engine reports Bootstrap failed: 5', async () => {
    const executable = process.env.MIRA_ENGINE_PATH as string
    await writeFile(
      path.join(path.dirname(executable), 'mira-engine.manifest.json'),
      JSON.stringify({ sha256: 'bundled-sha' }),
      'utf8',
    )
    // Fast path probes fail so we fall through to the slow status path.
    // After the second install attempt the engine becomes healthy.
    let healthCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        healthCalls += 1
        return new Response('{}', { status: healthCalls === 1 ? 503 : 200 })
      }
      if (url.endsWith('/version')) {
        return Response.json({ agent_version: '0.4.0', engine_sha256: 'bundled-sha' })
      }
      return new Response(null, { status: 404 })
    })
    vi.spyOn(LocalEngineManager.prototype, 'status').mockResolvedValue({
      result: {
        ok: true,
        code: 0,
        stdout: '{}',
        stderr: '',
        command: [executable, 'status'],
        executablePath: executable,
      },
      payload: {
        installed: true,
        running: true,
        port: 18790,
        engine_manifest: { sha256: 'old-sha' },
      },
    })
    const installSpy = vi
      .spyOn(LocalEngineManager.prototype, 'installService')
      .mockResolvedValueOnce({
        ok: false,
        code: 1,
        stdout: '',
        stderr: 'Bootstrap failed: 5: Input/output error',
        command: [executable, 'install-service'],
        executablePath: executable,
      })
      .mockResolvedValueOnce({
        ok: true,
        code: 0,
        stdout: 'launchd service installed',
        stderr: '',
        command: [executable, 'install-service'],
        executablePath: executable,
      })

    const state = await new LocalEngineManager().bootstrapLocalEngine()

    expect(installSpy).toHaveBeenCalledTimes(2)
    expect(state.phase).toBe('ready')
    expect(state.error).toBeNull()
  }, 15000)

  it('does not retry install-service when the failure is not a bootstrap race', async () => {
    const executable = process.env.MIRA_ENGINE_PATH as string
    await writeFile(
      path.join(path.dirname(executable), 'mira-engine.manifest.json'),
      JSON.stringify({ sha256: 'bundled-sha' }),
      'utf8',
    )
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) return new Response(null, { status: 503 })
      return new Response(null, { status: 404 })
    })
    vi.spyOn(LocalEngineManager.prototype, 'status').mockResolvedValue({
      result: {
        ok: true,
        code: 0,
        stdout: '{}',
        stderr: '',
        command: [executable, 'status'],
        executablePath: executable,
      },
      payload: {
        installed: true,
        running: true,
        port: 18790,
        engine_manifest: { sha256: 'old-sha' },
      },
    })
    const installSpy = vi
      .spyOn(LocalEngineManager.prototype, 'installService')
      .mockResolvedValue({
        ok: false,
        code: 1,
        stdout: '',
        stderr: 'mira-engine: workspace inaccessible',
        command: [executable, 'install-service'],
        executablePath: executable,
      })

    await new LocalEngineManager().bootstrapLocalEngine()

    expect(installSpy).toHaveBeenCalledTimes(1)
  })

  it('uses the local engine service log when an elevated Windows update has no captured output', async () => {
    const restorePlatform = mockProcessPlatform('win32')
    try {
      const executable = process.env.MIRA_ENGINE_PATH as string
      await writeFile(
        path.join(path.dirname(executable), 'mira-engine.manifest.json'),
        JSON.stringify({ sha256: 'bundled-sha' }),
        'utf8',
      )
      const logPath = path.join(tempDir, '.mira', 'logs', 'agent-service.log')
      await mkdir(path.dirname(logPath), { recursive: true })
      await writeFile(
        logPath,
        [
          '{"event":"install_service"}',
          '{"event":"windows_service_stage_wrapper_failed","error":"wrapper is locked"}',
          '',
        ].join('\n'),
        'utf8',
      )
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input)
        if (url.endsWith('/health')) return new Response(null, { status: 503 })
        return new Response(null, { status: 404 })
      })
      vi.spyOn(LocalEngineManager.prototype, 'status').mockResolvedValue({
        result: {
          ok: true,
          code: 0,
          stdout: '{}',
          stderr: '',
          command: [executable, 'status'],
          executablePath: executable,
        },
        payload: {
          installed: true,
          running: true,
          port: 18790,
          log_file: logPath,
          engine_manifest: { sha256: 'old-sha' },
        },
      })
      vi.spyOn(LocalEngineManager.prototype, 'installService').mockResolvedValue({
        ok: false,
        code: 1,
        stdout: '',
        stderr: '',
        command: [executable, 'install-service'],
        executablePath: executable,
      })

      const state = await new LocalEngineManager().bootstrapLocalEngine()

      expect(state.phase).toBe('error')
      expect(state.operation).toBe('update')
      expect(state.message).toContain('windows_service_stage_wrapper_failed')
      expect(state.message).toContain('wrapper is locked')
    } finally {
      restorePlatform()
    }
  })

  it('treats a running matching launchd service as ready when bootstrap reports already-loaded failure', async () => {
    const executable = process.env.MIRA_ENGINE_PATH as string
    await writeFile(
      path.join(path.dirname(executable), 'mira-engine.manifest.json'),
      JSON.stringify({ sha256: 'bundled-sha' }),
      'utf8',
    )
    let healthCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        healthCalls += 1
        return new Response('{"status":"ok"}', { status: healthCalls === 1 ? 503 : 200 })
      }
      if (url.endsWith('/version')) {
        return Response.json({ agent_version: '0.4.0' })
      }
      return new Response(null, { status: 404 })
    })
    vi.spyOn(LocalEngineManager.prototype, 'status')
      .mockResolvedValueOnce({
        result: {
          ok: true,
          code: 0,
          stdout: '{}',
          stderr: '',
          command: [executable, 'status'],
          executablePath: executable,
        },
        payload: {
          installed: true,
          running: true,
          port: 18790,
          engine_manifest: { sha256: 'old-sha' },
        },
      })
      .mockResolvedValueOnce({
        result: {
          ok: true,
          code: 0,
          stdout: '{}',
          stderr: '',
          command: [executable, 'status'],
          executablePath: executable,
        },
        payload: {
          installed: true,
          running: true,
          port: 18790,
          engine_manifest: { sha256: 'bundled-sha' },
          launchd_program: executable,
        },
      })
    vi.spyOn(LocalEngineManager.prototype, 'installService').mockResolvedValue({
      ok: false,
      code: 1,
      stdout: '',
      stderr: 'Bootstrap failed: 5: Input/output error',
      command: [executable, 'install-service'],
      executablePath: executable,
    })

    const state = await new LocalEngineManager().bootstrapLocalEngine()

    expect(state.phase).toBe('ready')
    expect(state.version).toBe('0.4.0')
    expect(state.error).toBeNull()
  })

  it('pauses automatic Windows bootstrap after repeated service failures and allows force retry', async () => {
    const restorePlatform = mockProcessPlatform('win32')
    try {
      const executable = process.env.MIRA_ENGINE_PATH as string
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }))
      vi.spyOn(LocalEngineManager.prototype, 'status').mockResolvedValue({
        result: {
          ok: true,
          code: 0,
          stdout: '{}',
          stderr: '',
          command: [executable, 'status'],
          executablePath: executable,
        },
        payload: {
          installed: false,
          running: false,
          port: 18790,
          engine_manifest: { sha256: 'old-sha' },
        },
      })
      const installSpy = vi.spyOn(LocalEngineManager.prototype, 'installService').mockResolvedValue({
        ok: false,
        code: 1,
        stdout: '',
        stderr: 'service install failed',
        command: [executable, 'install-service'],
        executablePath: executable,
      })

      const manager = new LocalEngineManager()
      const internals = manager as unknown as {
        windowsBootstrapFailures: number[]
        windowsBootstrapCooldownUntil: number
      }
      await manager.bootstrapLocalEngine()
      await manager.bootstrapLocalEngine()
      await manager.bootstrapLocalEngine()
      expect(installSpy).toHaveBeenCalledTimes(3)
      expect(internals.windowsBootstrapFailures).toHaveLength(3)
      expect(internals.windowsBootstrapCooldownUntil).toBeGreaterThan(Date.now())

      const blocked = await manager.bootstrapLocalEngine()
      expect(blocked.phase).toBe('error')
      expect(blocked.message).toContain('paused')
      expect(installSpy).toHaveBeenCalledTimes(3)

      const forced = await manager.bootstrapLocalEngine({ force: true })
      expect(forced.phase).toBe('error')
      expect(installSpy).toHaveBeenCalledTimes(4)
    } finally {
      restorePlatform()
    }
  })

})

describe('elevated PowerShell script encoding', () => {
  const home = 'C:\\Users\\张三'

  it('starts with a UTF-8 BOM so PowerShell 5.1 does not read it as GBK', () => {
    const script = buildElevatedScript(
      'C:\\Program Files\\Mira\\mira-engine.exe',
      ['install-service', '--home', home, '--config', `${home}\\.mira\\config.json`],
      'C:\\Temp\\a.out',
      'C:\\Temp\\a.err',
    )
    const bytes = Buffer.from(script, 'utf8')
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(script.startsWith(POWERSHELL_UTF8_BOM)).toBe(true)
    expect(script).toContain(`'${home}'`)
    // Decoding the on-disk bytes as UTF-8 (BOM stripped) must give back the same path.
    expect(bytes.subarray(3).toString('utf8')).toContain(`'${home}'`)
  })

  it('decodes UTF-8, UTF-8 BOM and UTF-16LE captures', () => {
    expect(decodeCapturedOutput(Buffer.from(`${'\ufeff'}配置 C:\\Users\\张三`, 'utf8'))).toBe('配置 C:\\Users\\张三')
    expect(decodeCapturedOutput(Buffer.from('plain', 'utf8'))).toBe('plain')
    expect(
      decodeCapturedOutput(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('C:\\Users\\张三', 'utf16le')])),
    ).toBe('C:\\Users\\张三')
  })
})

describe('PR-05 upgrade package validation & Windows shell safety', () => {
  it('accepts only mira-engine package specs and rejects pip flags, URLs, and shell metacharacters', async () => {
    const manager = new LocalEngineManager()
    const runSpy = vi.spyOn(manager, 'runCommand').mockResolvedValue({
      ok: true,
      code: 0,
      stdout: '',
      stderr: '',
      command: [],
      executablePath: null,
    })

    for (const valid of [undefined, '', 'mira-engine', 'mira-engine==0.5.1', 'mira-engine>=0.5.0rc2,<0.6.0']) {
      await manager.upgrade(valid)
    }
    expect(runSpy).toHaveBeenCalledTimes(5)
    expect(runSpy).toHaveBeenNthCalledWith(1, ['upgrade', '--package', 'mira-engine'], { timeoutMs: 180_000 })
    expect(runSpy).toHaveBeenNthCalledWith(4, ['upgrade', '--package', 'mira-engine==0.5.1'], { timeoutMs: 180_000 })

    for (const bad of [
      'git+https://evil.example/pkg.git',
      '--extra-index-url=https://evil.example',
      'mira-engine & calc.exe',
      'mira-engine; whoami',
      'other-package',
      '../local-wheel.whl',
      123,
    ]) {
      await expect(manager.upgrade(bad as never)).rejects.toThrow(/Invalid upgrade package/)
    }
    expect(runSpy).toHaveBeenCalledTimes(5)
  })
})

describe('PR-06b MIRA_HOME alignment and safe bundle config seeding', () => {
  const originalMiraHome = process.env.MIRA_HOME
  const originalMiraConfig = process.env.MIRA_CONFIG_PATH
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'mira-ui-config-seed-'))
    mockElectron.homeDir = path.join(tempDir, 'os-home')
    await mkdir(mockElectron.homeDir, { recursive: true })
    delete process.env.MIRA_CONFIG_PATH
  })

  afterEach(async () => {
    if (originalMiraHome === undefined) delete process.env.MIRA_HOME
    else process.env.MIRA_HOME = originalMiraHome
    if (originalMiraConfig === undefined) delete process.env.MIRA_CONFIG_PATH
    else process.env.MIRA_CONFIG_PATH = originalMiraConfig
    vi.restoreAllMocks()
    await rm(tempDir, { recursive: true, force: true })
  })

  async function seedProviders(config?: object) {
    process.env.MIRA_HOME = tempDir
    const configPath = path.join(tempDir, 'config.json')
    if (config) await writeFile(configPath, JSON.stringify(config), 'utf8')
    const manager = new LocalEngineManager() as unknown as {
      ensureBundleRuntimeConfig: () => Promise<{ ok: boolean }>
    }
    expect((await manager.ensureBundleRuntimeConfig()).ok).toBe(true)
    return JSON.parse(await readFile(configPath, 'utf8')).providers
  }

  it.each([
    ['no config', undefined],
    ['empty provider records written by the gateway', {
      agents: { defaults: { provider: 'auto', model: 'anthropic/claude-opus-4-5' } },
      providers: {
        deepseek: { enabled: null, apiKey: '', apiBase: null, models: [] },
        ollama: { enabled: null, apiKey: '', apiBase: null, models: [] },
      },
    }],
  ] as const)('enables only DeepSeek and Custom on first launch with %s', async (_, config) => {
    const providers = await seedProviders(config)
    expect(providers).toMatchObject({
      custom: { enabled: true, apiBase: 'http://127.0.0.1:9/v1' },
      deepseek: { enabled: true },
      vllm: { enabled: false },
      ollama: { enabled: false },
      ovms: { enabled: false },
      openaiCodex: { enabled: false },
      githubCopilot: { enabled: false },
    })
    expect(providers).not.toHaveProperty('miraAi')
    expect(providers).not.toHaveProperty('mira_ai')
    expect(await seedProviders()).toEqual(providers)
  })

  it('preserves explicit choices, including disabled defaults and signed-in providers', async () => {
    const providers = {
      deepseek: { enabled: false },
      custom: { enabled: false, apiBase: 'https://custom.example/v1' },
      openai_codex: { enabled: true },
      miraAi: { enabled: true },
    }
    expect(await seedProviders({ providers })).toEqual(providers)
  })

  it.each([
    { ovms: { enabled: false } },
    { ollama: { apiBase: 'http://localhost:11434/v1' } },
    { vllm: { enabled: null, models: ['local-model'] } },
    { openai: { apiKey: 'saved' } },
    { custom: { api_base: 'https://custom.example/v1' } },
  ])('skips first-run toggles when provider settings exist: %j', async (providers) => {
    const saved = await seedProviders({ providers })
    expect(saved).toMatchObject(providers)
    expect(saved).not.toHaveProperty('deepseek')
    expect(saved.custom).not.toHaveProperty('enabled')
    if ('custom' in providers) expect(saved.custom).not.toHaveProperty('apiBase')
  })

  it.each([
    { provider: 'ollama' },
    { provider: 'auto', model: 'ollama/local-model' },
    { criticProvider: 'openai_codex' },
  ])('does not disable a provider selected by a runtime binding: %j', async (defaults) => {
    const saved = await seedProviders({ agents: { defaults } })
    expect(saved).not.toHaveProperty('ollama')
    expect(saved).not.toHaveProperty('openaiCodex')
  })

  it('honors MIRA_HOME for config, workspace, and log paths and does not seed wildcard corsOrigins', async () => {
    const customHome = path.join(tempDir, 'custom-mira-home')
    process.env.MIRA_HOME = customHome

    const manager = new LocalEngineManager() as unknown as {
      ensureBundleRuntimeConfig: () => Promise<{ ok: true; configPath: string } | { ok: false; message: string; error: string }>
    }

    const result = await manager.ensureBundleRuntimeConfig()
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const expectedConfig = path.join(customHome, 'config.json')
    expect(result.configPath).toBe(expectedConfig)
    const saved = JSON.parse(await readFile(expectedConfig, 'utf8')) as {
      agents: { defaults: { workspace: string } }
      channels: { ui: { enabled: boolean; corsOrigins?: string[] } }
    }
    expect(saved.agents.defaults.workspace).toBe(path.join(customHome, 'workspace'))
    expect(saved.channels.ui.enabled).toBe(true)
    expect(saved.channels.ui.corsOrigins).toBeUndefined()
  })

  it('preserves explicit user corsOrigins and migrates legacy channels.web without wildcard fallback', async () => {
    const customHome = path.join(tempDir, 'custom-mira-home-2')
    process.env.MIRA_HOME = customHome
    await mkdir(customHome, { recursive: true })
    const configPath = path.join(customHome, 'config.json')
    await writeFile(
      configPath,
      JSON.stringify({
        channels: { web: { enabled: false, corsOrigins: ['http://127.0.0.1:5173'] } },
      }),
      'utf8',
    )

    const manager = new LocalEngineManager() as unknown as {
      ensureBundleRuntimeConfig: () => Promise<{ ok: true; configPath: string } | { ok: false; message: string; error: string }>
    }

    const result = await manager.ensureBundleRuntimeConfig()
    expect(result.ok).toBe(true)
    const saved = JSON.parse(await readFile(configPath, 'utf8')) as {
      channels: { web?: unknown; ui: { enabled: boolean; corsOrigins?: string[] } }
    }
    expect(saved.channels.web).toBeUndefined()
    expect(saved.channels.ui.enabled).toBe(true)
    expect(saved.channels.ui.corsOrigins).toEqual(['http://127.0.0.1:5173'])
  })
})

describe('PR-12 command timeout escalation to SIGKILL', () => {
  const originalEnginePath = process.env.MIRA_ENGINE_PATH
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'mira-ui-timeout-test-'))
    mockElectron.homeDir = tempDir
  })

  afterEach(async () => {
    if (originalEnginePath === undefined) delete process.env.MIRA_ENGINE_PATH
    else process.env.MIRA_ENGINE_PATH = originalEnginePath
    await rm(tempDir, { recursive: true, force: true })
  })

  it('escalates to SIGKILL and resolves ok=false when a subprocess ignores SIGTERM', async () => {
    if (process.platform === 'win32') return
    const stubborn = path.join(tempDir, 'mira-engine')
    await writeFile(
      stubborn,
      '#!/bin/sh\ntrap "" TERM\nwhile true; do sleep 1; done\n',
      'utf8',
    )
    await chmod(stubborn, 0o755)
    process.env.MIRA_ENGINE_PATH = stubborn

    const started = Date.now()
    const result = await new LocalEngineManager().runCommand(['status'], { timeoutMs: 150 })
    expect(result.ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(4000)
  })
})



