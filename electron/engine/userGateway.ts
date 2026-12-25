import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { readGatewayToken } from '../engineToken'
import { logDesktopEvent } from '../diagnostics'

type Instance = { id: string; port: number; version: string; pid: number }
type Launch = { executable: string; home: string; config: string; sha: string }

export async function desktopCredential(home: string, config: string) {
  const override = process.env.MIRA_GATEWAY_TOKEN?.trim()
  if (override) return override
  const settings = JSON.parse(await readFile(config, 'utf8'))
  const key = settings.gateway?.authToken ?? settings.gateway?.auth_token
  return typeof key === 'string' && key.trim() ? key.trim() : readGatewayToken(home)
}

/** The inherited pipes bind this controller to one exact child, even if the OS reuses its PID. */
export class UserGateway {
  private child?: ChildProcessWithoutNullStreams
  private stopping?: Promise<void>
  private expected = false
  private crashes: number[] = []
  private retry?: ReturnType<typeof setTimeout>
  instance?: Instance
  onChange?: (expected: boolean) => void
  onRetry?: () => void

  get running() { return !!this.child }
  get draining() { return this.expected && this.running }

  async start(opts: Launch): Promise<Instance> {
    if (this.stopping) await this.stopping
    if (this.instance) return this.instance
    if (this.child) throw new Error('MIRA Engine is still starting or stopping.')
    clearTimeout(this.retry)
    this.expected = false
    const id = randomUUID()
    const at = Date.now()
    const child = spawn(opts.executable, ['run-gateway', '--host', '127.0.0.1', '--port', '18790'], {
      windowsHide: true, cwd: path.dirname(opts.executable), shell: false,
      env: { ...process.env, MIRA_HOME: opts.home, MIRA_CONFIG_PATH: opts.config,
        MIRA_LAUNCH_MODE: 'desktop', MIRA_DESKTOP_SESSION: id, PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' },
    })
    this.child = child
    child.stdin.on('error', () => {}) // the process may exit before its next control message
    let reason = 'Engine exited before readiness'
    child.stderr.setEncoding('utf8').on('data', (data: string) => {
      // Never put raw stderr (paths, configuration and credentials) into desktop diagnostics.
      if (/lease|already running/i.test(data)) reason = 'This data folder already has a running engine'
      else if (/PermissionError|WinError 5/i.test(data)) reason = 'Engine access denied'
      else if (/DLL load failed|ImportError|ModuleNotFoundError/i.test(data)) reason = 'Engine dependency failed to load'
    })
    return new Promise<Instance>((resolve, reject) => {
      let agent = false, port = 0, checking = false
      const fail = (error: Error) => {
        clearTimeout(timer)
        reject(error)
        if (this.child === child) void this.stop().catch(() => {})
      }
      const timer = setTimeout(() => fail(new Error('Engine initialization exceeded 90 seconds. Check desktop diagnostics.')), 90_000)
      const lines = createInterface({ input: child.stdout })
      child.once('error', (err) => fail(err))
      child.once('close', (code) => {
        clearTimeout(timer)
        lines.close()
        if (this.child !== child) return
        const retry = !this.expected && !!this.instance
        this.child = undefined
        this.instance = undefined
        reject(new Error(reason + ' (exit ' + code + ')'))
        logDesktopEvent('engine.user_exit', { code, expected: this.expected, duration_ms: Date.now() - at })
        this.onChange?.(this.expected)
        if (retry) {
          this.crashes = this.crashes.filter(t => Date.now() - t < 300000)
          this.crashes.push(Date.now())
          if (this.crashes.length <= 2) this.retry = setTimeout(() => this.onRetry?.(), 1000 * this.crashes.length)
        }
      })
      lines.on('line', (line) => {
        if (!line.startsWith('MIRA_DESKTOP ') || checking || this.expected) return
        let event
        try { event = JSON.parse(line.slice(13)) } catch { return }
        if (event.instance !== id || event.pid !== child.pid) return
        if (event.event === 'workspace-error') {
          reason = event.winerror === 17
            ? 'MIRA Engine could not migrate workspace data between drives (WinError 17). Keep your .mira folder and update MIRA.'
            : 'MIRA Engine could not initialize the workspace. Check the drive, free space and folder permissions.'
          return
        }
        if (event.event === 'agent-ready') agent = true
        if (event.event === 'listening' && Number.isInteger(event.port) && event.port > 0 && event.port <= 65535) port = event.port
        if (!port || !agent) return
        checking = true
        // Never probe or send a token to a port supplied by settings or a stale state file.
        void (async () => {
          const origin = 'http://127.0.0.1:' + port
          const version = await fetch(origin + '/version', { signal: AbortSignal.timeout(12000), redirect: 'error' })
          const identity = await version.json() as { engine_sha256_at_boot?: string; agent_version?: string }
          if (!version.ok || !opts.sha || identity.engine_sha256_at_boot !== opts.sha) throw new Error('Engine identity mismatch')
          const token = await desktopCredential(opts.home, opts.config)
          if (!token || this.child !== child || this.expected) throw new Error('Engine credentials unavailable')
          const response = await fetch(origin + '/api/config', {
            headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15000),
          })
          await response.body?.cancel()
          if (!response.ok || this.child !== child || this.expected) throw new Error('Engine connection failed (' + response.status + ')')
          clearTimeout(timer)
          this.instance = { id, port, version: identity.agent_version ?? '', pid: child.pid! }
          logDesktopEvent('engine.user_ready', { duration_ms: Date.now() - at, port, pid: child.pid! })
          resolve(this.instance)
        })().catch(fail)
      })
    })
  }

  async stop(drain = false): Promise<void> {
    clearTimeout(this.retry)
    const child = this.child
    if (!child) return
    if (this.stopping) {
      if (!drain) child.stdin.write('stop\n')
      return this.stopping
    }
    this.expected = true
    this.stopping = new Promise<void>((resolve, reject) => {
      const timer = drain ? undefined : setTimeout(() => reject(new Error('Engine did not stop. No replacement started.')), 16000)
      child.once('close', () => { clearTimeout(timer); resolve() })
      child.stdin.write(drain ? 'drain\n' : 'stop\n')
    }).finally(() => { this.stopping = undefined })
    return this.stopping
  }
}
