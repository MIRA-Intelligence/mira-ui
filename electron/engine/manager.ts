import { existsSync } from 'node:fs'
import { UserGateway, desktopCredential } from './userGateway'
import { execFile, spawn } from 'child_process'
import { logDesktopEvent } from '../diagnostics'
import { randomUUID } from 'crypto'
import { access, mkdir, open, readFile, rename, unlink, writeFile, type FileHandle } from 'fs/promises'
import { constants as fsConstants } from 'fs'
import { app } from 'electron'
import { tmpdir } from 'os'
import path from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export type LocalEnginePhase = 'idle' | 'checking' | 'installing' | 'updating' | 'repairing' | 'starting' | 'ready' | 'error'
export type LocalEngineOperation = 'bootstrap' | 'install' | 'update' | 'repair' | 'start' | null

type MacUpdateTarget = { executable: string; manifest: EngineManifest }

type EngineManifest = {
  checkedLaunchdUpdate?: boolean
  schema?: number
  kind?: string
  sha256?: string
  uiBundleVersion?: string | null
  engineReleaseTag?: string | null
  generatedAt?: string
  platform?: string
  arch?: string
  executable?: string
  size?: number
  feedbackConfigSha256?: string | null
}

export interface EngineCommandResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
  command: string[]
  executablePath: string | null
}

export interface EngineBootstrapState {
  phase: LocalEnginePhase
  message: string
  executablePath: string | null
  healthUrl: string
  instanceId?: string
  runtimeMode?: 'windows-user' | 'windows-service'
  version: string | null
  operation: LocalEngineOperation
  serviceInstalled: boolean | null
  serviceRunning: boolean | null
  lastCommand: string[] | null
  error: string | null
}

type EngineStatusPayload = {
  healthy?: boolean
  pid?: number
  installed?: boolean
  running?: boolean
  port?: number
  log_file?: string
  state?: string
  last_launchctl_error?: string
  config_path?: string
  service_mode?: string
  engine_executable?: string | null
  engine_manifest_path?: string | null
  engine_manifest?: EngineManifest | null
  engine_sha256?: string | null
  launchd_program?: string | null
  windows_service?: string
  windows_service_status?: string
}

const DEFAULT_PORT = 18790
const DEFAULT_HOST = '127.0.0.1'
const HEALTH_TIMEOUT_MS = 45_000
const HEALTH_FAST_PATH_TIMEOUT_MS = 350
const HEALTH_POLL_FAST_INTERVAL_MS = 250
const HEALTH_POLL_SLOW_INTERVAL_MS = 1_000
const HEALTH_POLL_FAST_WINDOW_MS = 5_000
const COMMAND_TIMEOUT_MS = 120_000
const REPAIR_TIMEOUT_MS = 180_000
const INSTALL_RETRY_DELAY_MS = 3_000
const WINDOWS_CRASH_LOOP_WINDOW_MS = 5 * 60_000
const WINDOWS_CRASH_LOOP_COOLDOWN_MS = 10 * 60_000
const WINDOWS_CRASH_LOOP_FAILURE_LIMIT = 3
const BUNDLE_SETUP_PROVIDER = 'custom'
const BUNDLE_SETUP_MODEL = 'custom/mira-ui-bundle-setup'
const BUNDLE_SETUP_API_BASE = 'http://127.0.0.1:9/v1'

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function legacyServiceState(home: string): Promise<'clear' | 'installed' | 'invalid'> {
  const file = path.join(home, 'runtime', 'agent-service-state.json')
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'clear'
    throw error
  }
  let state: unknown
  try { state = JSON.parse(raw) } catch { return 'invalid' }
  if (!isRecord(state) || typeof state.installed !== 'boolean' ||
      (state.installed && typeof state.service_mode !== 'string')) return 'invalid'
  return state.installed && state.service_mode === 'windows-service' ? 'installed' : 'clear'
}

function ensureRecord(parent: JsonRecord, key: string): JsonRecord {
  const current = parent[key]
  if (isRecord(current)) {
    return current
  }
  const next: JsonRecord = {}
  parent[key] = next
  return next
}

function hasProviderSetup(defaults: JsonRecord, providers: JsonRecord): boolean {
  // The Windows service can write AgentDefaults and empty ProviderConfig records
  // before Electron starts. Treat only those untouched defaults as a fresh setup.
  if (defaults.provider && defaults.provider !== 'auto') return true
  if (defaults.model && defaults.model !== 'anthropic/claude-opus-4-5') return true
  for (const role of ['supervisor', 'student', 'critic']) {
    const provider = defaults[`${role}Provider`] ?? defaults[`${role}_provider`]
    if ((provider && provider !== 'auto') || defaults[`${role}Model`] || defaults[`${role}_model`]) return true
  }
  // Even enabled: false is a choice. Empty records have only null, '' and [] values.
  return Object.values(providers).some((entry) => isRecord(entry) && Object.values(entry).some(
    (value) => value != null && value !== '' && !(Array.isArray(value) && value.length === 0),
  ))
}

function engineExecutableName(): string {
  return process.platform === 'win32' ? 'mira-engine.exe' : 'mira-engine'
}

function bundledEngineCandidates(): string[] {
  const platformDir = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'
  const baseDir = app.isPackaged
    ? process.resourcesPath
    : path.resolve(app.getAppPath(), '..')
  if (!baseDir) return []
  if (process.platform === 'win32') {
    return [
      path.join(baseDir, 'bundled-engine', platformDir, 'mira-engine', engineExecutableName()),
      path.join(baseDir, 'bundled-engine', platformDir, engineExecutableName()),
    ]
  }
  return [path.join(baseDir, 'bundled-engine', platformDir, engineExecutableName())]
}

function engineManifestCandidate(executablePath: string): string {
  return path.join(path.dirname(executablePath), 'mira-engine.manifest.json')
}

async function isExecutable(candidate: string): Promise<boolean> {
  if (!candidate) return false
  try {
    await access(candidate, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

const UPGRADE_PACKAGE_SPEC_RE =
  /^mira-engine(?:(?:==|>=|<=|~=|!=|>|<)[0-9][A-Za-z0-9._-]*(?:,(?:==|>=|<=|~=|!=|>|<)[0-9][A-Za-z0-9._-]*)*)?$/

export function validateUpgradePackageSpec(raw: unknown): string {
  if (raw === undefined || raw === null) return 'mira-engine'
  if (typeof raw !== 'string') throw new Error('Invalid upgrade package specification')
  const trimmed = raw.trim()
  if (!trimmed) return 'mira-engine'
  if (!UPGRADE_PACKAGE_SPEC_RE.test(trimmed)) {
    throw new Error('Invalid upgrade package specification')
  }
  return trimmed
}

async function resolveExecutable(): Promise<string | null> {
  for (const bundled of bundledEngineCandidates()) {
    if (await isExecutable(bundled)) {
      return bundled
    }
  }

  const fromEnv = process.env.MIRA_ENGINE_PATH?.trim()
  if (fromEnv && await isExecutable(fromEnv)) {
    return fromEnv
  }

  const exeName = engineExecutableName()
  const pathEnv = process.env.PATH || ''
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim()
    if (!trimmed) continue
    const candidate = path.join(trimmed, exeName)
    if (await isExecutable(candidate)) {
      return candidate
    }
  }

  return null
}

async function readEngineManifest(executablePath: string | null): Promise<EngineManifest | null> {
  if (!executablePath) return null
  try {
    const raw = await readFile(engineManifestCandidate(executablePath), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as EngineManifest
  } catch {
    return null
  }
}

function psLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

// Windows PowerShell 5.1 reads a BOM-less .ps1 as the ANSI code page (GBK on
// zh-CN), which turns a non-ASCII user name in --home/--config into mojibake.
export const POWERSHELL_UTF8_BOM = '\ufeff'

export function buildElevatedScript(
  executablePath: string,
  args: string[],
  stdoutPath: string,
  stderrPath: string,
): string {
  const argumentList = args.map(psLiteral).join(', ')
  const lines = [
    "$ErrorActionPreference = 'Continue'",
    // The engine writes UTF-8; without this PowerShell decodes it as the OEM code page.
    'try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}',
    `$stdoutPath = ${psLiteral(stdoutPath)}`,
    `$stderrPath = ${psLiteral(stderrPath)}`,
    'try {',
    `  & ${psLiteral(executablePath)} @(${argumentList}) 1> $stdoutPath 2> $stderrPath`,
    '  if ($null -ne $LASTEXITCODE) { $exitCode = [int]$LASTEXITCODE } else { $exitCode = 0 }',
    '} catch {',
    '  $_ | Out-File -FilePath $stderrPath -Encoding UTF8 -Append',
    '  $exitCode = 1',
    '}',
    'exit $exitCode',
  ]
  return POWERSHELL_UTF8_BOM + lines.join('\r\n')
}

// PowerShell 5.1 `>` redirection writes UTF-16LE with a BOM; Out-File -Encoding UTF8 writes UTF-8.
export function decodeCapturedOutput(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le')
  }
  const text = buffer.toString('utf8')
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function defaultState(): EngineBootstrapState {
  return {
    phase: 'idle',
    message: 'Local engine bootstrap is idle.',
    executablePath: null,
    healthUrl: `http://${DEFAULT_HOST}:${DEFAULT_PORT}/health`,
    version: null,
    operation: null,
    serviceInstalled: null,
    serviceRunning: null,
    lastCommand: null,
    error: null,
  }
}

export class LocalEngineManager {
  private state: EngineBootstrapState = defaultState()
  private bootstrapPromise: Promise<EngineBootstrapState> | null = null
  private repairPromise: Promise<EngineBootstrapState> | null = null
  private windowsBootstrapFailures: number[] = []
  private windowsBootstrapCooldownUntil = 0

  readonly desktop = new UserGateway()
  onDesktopState?: (state: EngineBootstrapState) => void
  private legacy = false

  constructor() {
    this.desktop.onRetry = () => { void this.bootstrapLocalEngine() }
    this.desktop.onChange = (expected) => {
      this.setState({ phase: expected ? 'idle' : 'error', operation: null,
        message: 'Local engine stopped', serviceRunning: false, instanceId: undefined })
      this.onDesktopState?.(this.getState())
    }
  }

  isUserBundle() {
    return process.platform === 'win32' && app.isPackaged && !!process.resourcesPath
      && existsSync(path.join(process.resourcesPath, 'user-engine.json'))
  }

  async userToken() {
    if (this.desktop.draining || (!this.desktop.instance && !this.legacy)) return null
    return desktopCredential(this.miraHomeDir(), this.configPath())
  }

  private async startDesktop(): Promise<EngineBootstrapState> {
    if (this.desktop.instance && this.state.phase === 'ready' && !this.desktop.draining) return this.getState()
    const executable = bundledEngineCandidates()[0]
    const at = Date.now()
    let stage = 'executable'
    try {
      this.setState({ phase: 'starting', operation: 'bootstrap', executablePath: executable,
        message: 'Starting local engine...', error: null })
      const home = this.miraHomeDir()
      if (!this.desktop.running) {
        // Never overwrite an old install, silently switch its identity or start a second writer.
        if (!await isExecutable(executable)) throw new Error('Bundled Engine missing. Check protection history or repair MIRA.')
        stage = 'service_state'
        const legacy = await legacyServiceState(home)
        if (legacy !== 'clear') {
          stage = legacy === 'invalid' ? 'invalid_service_state' : 'legacy_service'
          // A damaged file is not evidence that Windows removed the service.
          // Only the bundled Engine's Windows service query can confirm that.
          const status = await this.runCommand(['status'])
          const unverified = 'Cannot verify previous MiraEngine service. Check its ownership before migrating.'
          if (!status.ok) throw new Error(unverified)
          let info: unknown
          try { info = JSON.parse(status.stdout) } catch { throw new Error(unverified) }
          if (!isRecord(info) || typeof info.installed !== 'boolean') throw new Error(unverified)
          if (legacy === 'invalid') {
            if (info.service_mode !== 'windows-service' || info.state !== 'nonexistent' ||
                info.installed || info.running !== false) throw new Error(unverified)
            logDesktopEvent('engine.legacy_state_invalid', { reason: 'service_absent' }, undefined, 'WARNING')
          }
          if (info.installed) {
            if (info.healthy !== true || info.running !== true || info.port !== DEFAULT_PORT ||
                info.host !== DEFAULT_HOST || typeof info.config_path !== 'string' ||
                path.resolve(info.config_path).toLowerCase() !== path.resolve(this.configPath()).toLowerCase()) throw new Error('Existing MiraEngine service requires maintenance. Stop and uninstall the legacy service before migrating.')
            this.legacy = true
            return this.setState({ phase: 'ready', operation: null, serviceRunning: true, serviceInstalled: true,
              runtimeMode: 'windows-service', message: 'Using existing Windows service', healthUrl: 'http://127.0.0.1:18790/health' })
          }
        }
      }
      this.legacy = false
      // Do not seed over an active engine's configuration. The Engine owns
      // stale lease reclamation and starts only after acquiring the home lock.
      stage = 'config'
      const configPath = this.configPath()
      const seeded = existsSync(path.join(home, 'engine.lease')) && existsSync(configPath)
        ? { ok: true as const, configPath } : await this.ensureBundleRuntimeConfig()
      if (!seeded.ok) throw new Error(seeded.message)
      stage = 'manifest'
      const manifest = await readEngineManifest(executable)
      if (!manifest?.sha256 || !await isExecutable(executable)) throw new Error('Bundled engine or manifest missing. Check Windows protection history and reinstall the signed package.')
      stage = 'gateway'
      const live = await this.desktop.start({ executable, home, config: seeded.configPath, sha: manifest.sha256 })
      const state = this.setState({ phase: 'ready', message: 'Local engine is ready.', operation: null,
        healthUrl: 'http://127.0.0.1:' + live.port + '/health', instanceId: live.id, version: live.version,
        runtimeMode: 'windows-user', serviceInstalled: false, serviceRunning: true, error: null })
      this.onDesktopState?.(state)
      return state
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logDesktopEvent('engine.user_start_failed', { source: stage, duration_ms: Date.now() - at }, error, 'ERROR')
      const state = this.setState({ phase: 'error', operation: null, serviceRunning: false, error: message, message })
      this.onDesktopState?.(state)
      return state
    }
  }

  private async userAction(action: 'start' | 'stop' | 'restart'): Promise<EngineCommandResult> {
    const base = { executablePath: this.state.executablePath, command: [action] }
    try {
      if (this.legacy && action !== 'start') throw new Error('Manage the existing system service from its original installation.')
      if (action !== 'start') await this.desktop.stop()
      if (action === 'stop') this.setState({ phase: 'idle', serviceRunning: false, operation: null })
      else {
        const state = await this.bootstrapLocalEngine({ force: true })
        if (state.phase !== 'ready') throw new Error(state.message)
      }
      return { ...base, ok: true, code: 0, stdout: this.state.message, stderr: '' }
    } catch (err) {
      return { ...base, ok: false, code: 1, stdout: '', stderr: String(err) }
    }
  }

  getState(): EngineBootstrapState {
    return { ...this.state, lastCommand: this.state.lastCommand ? [...this.state.lastCommand] : null }
  }

  private setState(patch: Partial<EngineBootstrapState>): EngineBootstrapState {
    const previousPhase = this.state.phase
    this.state = { ...this.state, ...patch }
    if (previousPhase !== this.state.phase) logDesktopEvent('engine.phase_changed', {
      phase: this.state.phase, operation: this.state.operation, version: this.state.version,
    }, undefined, this.state.phase === 'error' ? 'ERROR' : 'INFO')
    return this.getState()
  }

  private windowsCrashLoopCooldownState(): EngineBootstrapState | null {
    if (process.platform !== 'win32') return null
    const now = Date.now()
    if (now >= this.windowsBootstrapCooldownUntil) return null
    const seconds = Math.max(1, Math.ceil((this.windowsBootstrapCooldownUntil - now) / 1000))
    return this.setState({
      phase: 'error',
      operation: 'bootstrap',
      message: `Windows local engine auto-start is paused for ${seconds}s because repeated service start attempts failed. Use Repair service to force one manual attempt.`,
      serviceRunning: false,
      error: 'windows local engine crash-loop guard active',
    })
  }

  private recordWindowsBootstrapFailure(): void {
    if (process.platform !== 'win32') return
    const now = Date.now()
    const windowStart = now - WINDOWS_CRASH_LOOP_WINDOW_MS
    this.windowsBootstrapFailures = this.windowsBootstrapFailures.filter((timestamp) => timestamp >= windowStart)
    this.windowsBootstrapFailures.push(now)
    if (this.windowsBootstrapFailures.length >= WINDOWS_CRASH_LOOP_FAILURE_LIMIT) {
      this.windowsBootstrapCooldownUntil = now + WINDOWS_CRASH_LOOP_COOLDOWN_MS
    }
  }

  private clearWindowsBootstrapFailures(): void {
    this.windowsBootstrapFailures = []
    this.windowsBootstrapCooldownUntil = 0
  }

  private miraHomeDir(): string {
    const fromEnv = process.env.MIRA_HOME?.trim()
    if (fromEnv) return fromEnv
    return path.join(app.getPath('home'), '.mira')
  }

  private configPath(): string {
    const fromEnv = process.env.MIRA_CONFIG_PATH?.trim()
    if (fromEnv) return fromEnv
    return path.join(this.miraHomeDir(), 'config.json')
  }

  private defaultWorkspacePath(): string {
    return path.join(this.miraHomeDir(), 'workspace')
  }

  private defaultLogPath(): string {
    return path.join(this.miraHomeDir(), 'logs', 'agent-service.log')
  }

  private async ensureBundleRuntimeConfig(): Promise<{ ok: true; configPath: string } | { ok: false; message: string; error: string }> {
    const configPath = this.configPath()

    let root: JsonRecord = {}
    try {
      const raw = await readFile(configPath, 'utf8')
      if (raw.trim()) {
        const parsed = JSON.parse(raw)
        if (!isRecord(parsed)) {
          return {
            ok: false,
            message: `Existing Mira config is not a JSON object: ${configPath}`,
            error: 'config.json must contain a JSON object',
          }
        }
        root = parsed
      }
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException
      if (nodeError.code !== 'ENOENT') {
        return {
          ok: false,
          message: `Failed to read local engine config at ${configPath}.`,
          error: nodeError.message,
        }
      }
    }

    const agents = ensureRecord(root, 'agents')
    const defaults = ensureRecord(agents, 'defaults')
    const providers = ensureRecord(root, 'providers')
    const customProvider = ensureRecord(providers, BUNDLE_SETUP_PROVIDER)
    const channels = ensureRecord(root, 'channels')

    let changed = false

    // The engine renamed the "web" channel to "ui" in v0.4. If the user's
    // existing config still carries the legacy "channels.web" block we promote
    // it to "channels.ui" (and drop the legacy key) so both halves of the app
    // converge on the new name without losing any user-supplied settings.
    if (isRecord(channels.web)) {
      const legacyWeb = channels.web
      const existingUi = isRecord(channels.ui) ? channels.ui : {}
      const merged: JsonRecord = { ...legacyWeb, ...existingUi }
      channels.ui = merged
      delete channels.web
      changed = true
    }

    const uiChannel = ensureRecord(channels, 'ui')

    const setIfMissing = (target: JsonRecord, key: string, value: unknown) => {
      const current = target[key]
      const isMissing = current === undefined || current === null || (typeof current === 'string' && current.trim().length === 0)
      if (!isMissing) return
      target[key] = value
      changed = true
    }

    if (!hasProviderSetup(defaults, providers)) {
      customProvider.enabled = true
      ensureRecord(providers, 'deepseek').enabled = true
      // The engine auto-enables local and OAuth providers even without credentials.
      // Other empty providers are already off; Mira Account follows sign-in.
      for (const name of ['vllm', 'ollama', 'ovms', 'openaiCodex', 'githubCopilot']) {
        ensureRecord(providers, name).enabled = false
      }
      changed = true
    }

    setIfMissing(defaults, 'workspace', this.defaultWorkspacePath())
    setIfMissing(defaults, 'provider', BUNDLE_SETUP_PROVIDER)
    setIfMissing(defaults, 'model', BUNDLE_SETUP_MODEL)
    if (!customProvider.api_base) setIfMissing(customProvider, 'apiBase', BUNDLE_SETUP_API_BASE)

    if (uiChannel.enabled !== true) {
      uiChannel.enabled = true
      changed = true
    }
    if (!Array.isArray(uiChannel.allowFrom) || uiChannel.allowFrom.length === 0) {
      uiChannel.allowFrom = ['*']
      changed = true
    }

    if (!changed) {
      return { ok: true, configPath }
    }

    const dir = path.dirname(configPath)
    const tmpPath = path.join(dir, `.${path.basename(configPath)}.${randomUUID()}.tmp`)
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(tmpPath, `${JSON.stringify(root, null, 2)}\n`, 'utf8')
      await rename(tmpPath, configPath)
      return { ok: true, configPath }
    } catch (error) {
      await unlink(tmpPath).catch(() => {})
      const nodeError = error as NodeJS.ErrnoException
      return {
        ok: false,
        message: `Failed to write local engine config at ${configPath}.`,
        error: nodeError.message,
      }
    }
  }

  private async readLogTail(logPath?: string | null, maxLines = 60): Promise<string> {
    const target = logPath?.trim() || this.defaultLogPath()
    const maxBytes = 64 * 1024
    let fh: FileHandle | null = null
    try {
      fh = await open(target, 'r')
      const info = await fh.stat()
      if (info.size === 0) return ''
      const readSize = Math.min(info.size, maxBytes)
      const offset = info.size - readSize
      const buf = Buffer.alloc(readSize)
      const { bytesRead } = await fh.read(buf, 0, readSize, offset)
      let raw = buf.subarray(0, bytesRead).toString('utf8')
      if (offset > 0) {
        const nl = raw.indexOf('\n')
        if (nl >= 0) raw = raw.slice(nl + 1)
      }
      return raw.split(/\r?\n/).filter(Boolean).slice(-maxLines).join('\n')
    } catch {
      return ''
    } finally {
      if (fh) await fh.close().catch(() => {})
    }
  }

  private async commandFailureDetail(
    result: EngineCommandResult,
    fallback: string,
    logPath?: string | null,
  ): Promise<string> {
    const direct = result.stderr || result.stdout
    if (direct) return direct
    return await this.readLogTail(logPath) || fallback
  }

  private async probePortHolder(port: number): Promise<{ pid: number; command: string } | null> {
    // Best-effort identification of whichever process is squatting on the
    // engine port when health checks fail. Treat any error as "unknown" so
    // diagnostics never block the failure path.
    try {
      if (process.platform === 'win32') {
        let pid = Number.NaN
        try {
          const { stdout: psOut } = await execFileAsync(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess`,
            ],
            { timeout: 3000 },
          )
          pid = Number.parseInt(psOut.trim(), 10)
        } catch {
          // Fall back to netstat with exact local-port column matching (locale-independent).
        }
        if (!Number.isFinite(pid) || pid <= 0) {
          const { stdout } = await execFileAsync('netstat', ['-ano', '-p', 'TCP'], { timeout: 3000 })
          const localPortPattern = new RegExp(`:${port}$`)
          for (const rawRow of stdout.split(/\r?\n/)) {
            const parts = rawRow.trim().split(/\s+/)
            if (parts.length < 5 || !/^TCP$/i.test(parts[0])) continue
            const localAddr = parts[1] ?? ''
            const foreignAddr = parts[2] ?? ''
            if (!localPortPattern.test(localAddr)) continue
            // Listening sockets bind foreign port 0 (e.g. 0.0.0.0:0 or [::]:0) regardless of OS locale.
            if (!foreignAddr.endsWith(':0') && !/^LISTENING$/i.test(parts[3] ?? '')) continue
            const parsedPid = Number.parseInt(parts[parts.length - 1] ?? '', 10)
            if (Number.isFinite(parsedPid) && parsedPid > 0) {
              pid = parsedPid
              break
            }
          }
        }
        if (!Number.isFinite(pid) || pid <= 0) return null
        let command = `pid ${pid}`
        try {
          const { stdout: tasklist } = await execFileAsync(
            'tasklist',
            ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
            { timeout: 3000 },
          )
          const firstLine = tasklist.split(/\r?\n/).find((row) => row.trim().length > 0)
          if (firstLine) {
            const match = firstLine.match(/"([^"]+)"/)
            if (match) command = match[1]
          }
        } catch {
          // Fall back to pid-only label.
        }
        return { pid, command }
      }
      // macOS / Linux: lsof is available out of the box on macOS and on
      // most modern Linux distros. Use a short timeout so we never block
      // the bootstrap UX more than a second.
      const { stdout } = await execFileAsync(
        'lsof',
        ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'],
        { timeout: 1500 },
      )
      let pid = 0
      let command = ''
      for (const row of stdout.split(/\r?\n/)) {
        if (row.startsWith('p')) pid = Number.parseInt(row.slice(1), 10)
        else if (row.startsWith('c')) command = row.slice(1)
      }
      if (!Number.isFinite(pid) || pid <= 0) return null
      return { pid, command: command || `pid ${pid}` }
    } catch {
      return null
    }
  }

  private diagnoseBootstrapFailure(
    logTail: string,
    port: number,
    portHolder: { pid: number; command: string } | null = null,
  ): { message: string; error: string } {
    if (portHolder) {
      const detail = `${portHolder.command} (pid ${portHolder.pid})`
      return {
        message: `Local engine port ${port} is already in use by ${detail}. Quit that process or change the engine port, then retry.`,
        error: logTail || `port ${port} held by ${detail}`,
      }
    }

    if (logTail.includes("No such command 'run-gateway'")) {
      return {
        message: 'Bundled local engine is too old for bundle mode. Rebuild the bundle with a newer mira-engine asset.',
        error: logTail,
      }
    }

    const missingProvider = logTail.match(/Unable to match provider for model '([^']+)'/)
    if (missingProvider) {
      const model = missingProvider[1]
      return {
        message: `Local engine needs an LLM provider for model "${model}". Open Settings > Local Runtime Config and choose a provider before retrying.`,
        error: logTail,
      }
    }

    const missingApiKey = logTail.match(/No API key configured for model '([^']+)'/)
    if (missingApiKey) {
      const model = missingApiKey[1]
      return {
        message: `Local engine is running with model "${model}", but its provider API key is missing. Open Settings > Local Runtime Config and add the credential.`,
        error: logTail,
      }
    }

    if (logTail.includes('No model configured. Set agents.defaults.model in config.json.')) {
      return {
        message: 'Local engine config is missing a default model. Open Settings > Local Runtime Config and choose a model.',
        error: logTail,
      }
    }

    if (logTail.includes("Custom provider requires 'providers.custom.apiBase'")) {
      return {
        message: 'Local engine is using the custom provider, but API Base is empty. Open Settings > Local Runtime Config and set API Base.',
        error: logTail,
      }
    }

    if (logTail.includes('Failed to load config')) {
      return {
        message: 'Local engine config could not be parsed. Fix ~/.mira/config.json or refresh it from bundle settings.',
        error: logTail,
      }
    }

    if (logTail.includes('Mira workspace is not accessible')) {
      return {
        message: 'Local engine workspace is not accessible. Open Settings > Workspace and choose a valid path, or edit agents.defaults.workspace in ~/.mira/config.json.',
        error: logTail,
      }
    }

    return {
      message: `Timed out waiting for local engine health on http://${DEFAULT_HOST}:${port}/health.`,
      error: logTail || `Timed out waiting for local engine health on http://${DEFAULT_HOST}:${port}/health.`,
    }
  }

  async runCommand(args: string[], options?: { timeoutMs?: number }): Promise<EngineCommandResult> {
    const startedAt = Date.now()
    const operation = args[0] || 'unknown'
    const requestId = randomUUID()
    logDesktopEvent('engine.command_started', { operation, request_id: requestId })
    const resolvedExecutable = await resolveExecutable()
    const executablePath = resolvedExecutable ?? engineExecutableName()
    const command = [executablePath, ...args]

    this.setState({
      executablePath: resolvedExecutable,
      lastCommand: command,
    })

    return new Promise((resolve) => {
      const child = spawn(executablePath, args, {
        shell: false,
        env: { ...process.env, MIRA_DIAGNOSTIC_REQUEST_ID: requestId },
        windowsHide: true,
      })

      let stdout = ''
      let stderr = ''
      let settled = false
      let timedOut = false
      let killGrace: ReturnType<typeof setTimeout> | null = null
      const finish = (result: EngineCommandResult) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        if (killGrace) {
          clearTimeout(killGrace)
          killGrace = null
        }
        logDesktopEvent('engine.command_finished', { operation, request_id: requestId, code: result.code,
          timed_out: timedOut, duration_ms: Date.now() - startedAt }, undefined, result.ok ? 'INFO' : 'ERROR')
        resolve(result)
      }
      const timeoutMs = options?.timeoutMs ?? COMMAND_TIMEOUT_MS
      const timeout = setTimeout(() => {
        timedOut = true
        logDesktopEvent('engine.command_timeout', { operation, request_id: requestId }, undefined, 'ERROR')
        try { child.kill('SIGTERM') } catch { /* ignore */ }
        killGrace = setTimeout(() => {
          try { child.kill('SIGKILL') } catch { /* ignore */ }
          finish({
            ok: false,
            code: 1,
            stdout: stdout.trim(),
            stderr: `${stderr}\nCommand timed out after ${timeoutMs}ms`.trim(),
            command,
            executablePath: resolvedExecutable,
          })
        }, 1_500)
      }, timeoutMs)

      child.stdout.on('data', (chunk) => {
        stdout = (stdout + chunk.toString()).slice(-262144)
      })
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk.toString()).slice(-262144)
      })
      child.on('error', (err) => {
        clearTimeout(timeout)
        finish({
          ok: false,
          code: 1,
          stdout: stdout.trim(),
          stderr: `${stderr}\n${err.message}`.trim(),
          command,
          executablePath: resolvedExecutable,
        })
      })
      child.on('close', (code) => {
        clearTimeout(timeout)
        finish({
          ok: !timedOut && code === 0,
          code: code ?? 1,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          command,
          executablePath: resolvedExecutable,
        })
      })
    })
  }

  async runCommandElevated(args: string[], options?: { timeoutMs?: number }): Promise<EngineCommandResult> {
    if (process.platform !== 'win32') {
      return this.runCommand(args, options)
    }
    const startedAt = Date.now()
    logDesktopEvent('engine.elevated_command_started', { operation: args[0] || 'unknown' })

    const resolvedExecutable = await resolveExecutable()
    const executablePath = resolvedExecutable ?? engineExecutableName()
    const command = [executablePath, ...args]

    this.setState({
      executablePath: resolvedExecutable,
      lastCommand: command,
    })

    const tempPrefix = path.join(tmpdir(), `mira-engine-elevated-${randomUUID()}`)
    const scriptPath = `${tempPrefix}.ps1`
    const stdoutPath = `${tempPrefix}.out`
    const stderrPath = `${tempPrefix}.err`
    const elevatedScript = buildElevatedScript(executablePath, args, stdoutPath, stderrPath)
    await writeFile(scriptPath, elevatedScript, 'utf8') // BOM is part of the script text
    const script = [
      `$process = Start-Process -FilePath 'powershell.exe'`,
      `-ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ${psLiteral(scriptPath)})`,
      '-Verb RunAs -Wait -PassThru;',
      'exit $process.ExitCode',
    ].join(' ')

    return new Promise((resolve) => {
      const child = spawn('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        script,
      ], {
        env: process.env,
        windowsHide: true,
      })

      let stdout = ''
      let stderr = ''
      let settled = false
      let timedOut = false
      const timeoutMs = options?.timeoutMs ?? REPAIR_TIMEOUT_MS
      const timeout = setTimeout(() => {
        timedOut = true
        child.kill('SIGTERM')
      }, timeoutMs)

      const readCapture = async (target: string): Promise<string> => {
        try {
          return decodeCapturedOutput(await readFile(target)).trim()
        } catch {
          return ''
        }
      }

      const cleanup = async () => {
        await Promise.all(
          [scriptPath, stdoutPath, stderrPath].map((target) => unlink(target).catch(() => undefined)),
        )
      }

      const finish = async (code: number, extraStderr = '') => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        const [capturedStdout, capturedStderr] = await Promise.all([
          readCapture(stdoutPath),
          readCapture(stderrPath),
        ])
        await cleanup()
        const timeoutMessage = timedOut ? `elevated command timed out after ${timeoutMs}ms` : ''
        logDesktopEvent('engine.elevated_command_finished', { operation: args[0] || 'unknown',
          code, timed_out: timedOut, duration_ms: Date.now() - startedAt }, undefined,
          code === 0 && !timedOut ? 'INFO' : 'ERROR')
        resolve({
          ok: code === 0 && !timedOut,
          code,
          stdout: [stdout.trim(), capturedStdout].filter(Boolean).join('\n'),
          stderr: [stderr.trim(), capturedStderr, extraStderr, timeoutMessage].filter(Boolean).join('\n'),
          command,
          executablePath: resolvedExecutable,
        })
      }

      child.stdout.on('data', (chunk) => {
        stdout = (stdout + chunk.toString()).slice(-262144)
      })
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk.toString()).slice(-262144)
      })
      child.on('error', (err) => {
        void finish(1, err.message)
      })
      child.on('close', (code) => {
        void finish(code ?? 1)
      })
    })
  }

  async status(): Promise<{ result: EngineCommandResult; payload: EngineStatusPayload | null }> {
    if (this.isUserBundle() && !this.legacy) {
      // A live child can have a blocked event loop. Probe the actual dynamic port
      // without credentials and discard the result if the child was replaced.
      const target = this.desktop.instance
      let healthy = false
      if (target) {
        try {
          const response = await fetch(`http://127.0.0.1:${target.port}/health`, {
            signal: AbortSignal.timeout(3_000), redirect: 'error',
          })
          const health = response.ok && await response.json()
          healthy = health?.service === 'mira-gateway' && health.status === 'ok' && health.running === true
        } catch {
          // A failed status check must never stop or restart the child.
        }
      }
      const live = this.desktop.instance
      const payload = { installed: true, running: !!live, healthy: healthy && live === target, pid: live?.pid,
        port: live?.port, service_mode: 'windows-user', engine_executable: this.state.executablePath }
      return { result: { ok: true, code: 0, stdout: JSON.stringify(payload), stderr: '',
        executablePath: this.state.executablePath, command: ['status'] }, payload }
    }
    const result = await this.runCommand(['status'])
    try {
      return { result, payload: JSON.parse(result.stdout) as EngineStatusPayload }
    } catch {
      return { result, payload: null }
    }
  }

  async doctor(): Promise<EngineCommandResult> {
    return this.runCommand(['doctor'])
  }

  async exportDiagnostics(): Promise<EngineCommandResult> {
    return this.runCommand(['doctor', '--export'])
  }

  // A launchd restart reuses its registered binary and environment, even
  // when this command comes from a newly installed copy of MIRA.
  private async updateStaleMacService(): Promise<EngineCommandResult | null> {
    if (process.platform !== 'darwin') return null
    const executable = await resolveExecutable()
    const manifest = await readEngineManifest(executable)
    if (await this.macRegistration(executable, manifest) !== 'stale') return null

    // Installing the corrected LaunchAgent already starts the new service.
    const state = await this.bootstrapLocalEngine()
    const ok = state.phase === 'ready'
    return {
      ok, code: ok ? 0 : 1, executablePath: executable,
      command: state.lastCommand ?? [], stdout: ok ? state.message : '',
      stderr: ok ? '' : state.error || state.message,
    }
  }

  async start(): Promise<EngineCommandResult> {
    if (this.isUserBundle()) return this.userAction('start')
    return (await this.updateStaleMacService()) ?? this.startRegisteredService()
  }

  private async startRegisteredService(): Promise<EngineCommandResult> {
    if (process.platform === 'win32') {
      return this.runCommandElevated(this.commandWithHome('start'), { timeoutMs: REPAIR_TIMEOUT_MS })
    }
    return this.runCommand(['start'])
  }

  async stop(): Promise<EngineCommandResult> {
    if (this.isUserBundle()) return this.userAction('stop')
    if (process.platform === 'win32') {
      return this.runCommandElevated(this.commandWithHome('stop'), { timeoutMs: REPAIR_TIMEOUT_MS })
    }
    return this.runCommand(['stop'])
  }

  async restart(): Promise<EngineCommandResult> {
    if (this.isUserBundle()) return this.userAction('restart')
    if (process.platform === 'win32') {
      return this.runCommandElevated(this.commandWithHome('restart'), { timeoutMs: REPAIR_TIMEOUT_MS })
    }
    return (await this.updateStaleMacService()) ?? this.runCommand(['restart'])
  }

  private installServiceArgs(port = DEFAULT_PORT): string[] {
    return [
      'install-service',
      '--host',
      DEFAULT_HOST,
      '--port',
      String(port),
      '--home',
      app.getPath('home'),
      '--config',
      this.configPath(),
    ]
  }

  private commandWithHome(command: string): string[] {
    return [command, '--home', app.getPath('home')]
  }

  async installService(port = DEFAULT_PORT, checkedUpdate = false): Promise<EngineCommandResult> {
    if (this.isUserBundle()) return this.userAction('start')
    if (process.platform === 'win32') {
      return this.runCommandElevated(this.installServiceArgs(port), { timeoutMs: REPAIR_TIMEOUT_MS })
    }
    const args = this.installServiceArgs(port)
    if (checkedUpdate && process.platform === 'darwin') args.push('--checked-update')
    return this.runCommand(args)
  }

  async upgrade(packageName?: unknown): Promise<EngineCommandResult> {
    if (this.isUserBundle()) return { ok: false, code: 1, stdout: '',
      stderr: 'Update the MIRA desktop bundle to upgrade its Engine.', command: ['upgrade'], executablePath: this.state.executablePath }
    const validated = validateUpgradePackageSpec(packageName)
    return this.runCommand(['upgrade', '--package', validated], { timeoutMs: 180_000 })
  }

  private async probeHealth(port = DEFAULT_PORT, timeoutMs = HEALTH_FAST_PATH_TIMEOUT_MS): Promise<{
    ok: boolean
    version: string | null
    engineSha256: string | null
    engineShaAtBoot: string | null
    engineExecutable: string | null
    feedbackConfigSha256: string | null
  }> {
    const base = `http://${DEFAULT_HOST}:${port}`
    const fetchWithTimeout = async (url: string) => {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), timeoutMs)
      try {
        return await fetch(url, { signal: controller.signal })
      } finally {
        clearTimeout(timeout)
      }
    }

    try {
      const healthResp = await fetchWithTimeout(`${base}/health`)
      if (!healthResp.ok) {
        return { ok: false, version: null, engineSha256: null, engineShaAtBoot: null, engineExecutable: null, feedbackConfigSha256: null }
      }

      try {
        const versionResp = await fetchWithTimeout(`${base}/version`)
        if (versionResp.ok) {
          const payload = await versionResp.json() as {
            agent_version?: string
            engine_sha256?: string | null
            engine_sha256_at_boot?: string | null
            engine_executable?: string | null
            feedback_config_sha256?: string | null
          }
          return {
            ok: true,
            version: typeof payload.agent_version === 'string' ? payload.agent_version : null,
            engineSha256: typeof payload.engine_sha256 === 'string' ? payload.engine_sha256 : null,
            engineShaAtBoot: typeof payload.engine_sha256_at_boot === 'string' ? payload.engine_sha256_at_boot : null,
            engineExecutable: typeof payload.engine_executable === 'string' ? payload.engine_executable : null,
            feedbackConfigSha256: typeof payload.feedback_config_sha256 === 'string' ? payload.feedback_config_sha256 : null,
          }
        }
      } catch {
        // Ignore version probe failures when health already passed.
      }

      return { ok: true, version: null, engineSha256: null, engineShaAtBoot: null, engineExecutable: null, feedbackConfigSha256: null }
    } catch {
      return { ok: false, version: null, engineSha256: null, engineShaAtBoot: null, engineExecutable: null, feedbackConfigSha256: null }
    }
  }

  private liveEngineMatchesBundle(
    probe: { engineSha256: string | null; engineShaAtBoot: string | null; engineExecutable: string | null; feedbackConfigSha256: string | null },
    bundledExecutablePath: string | null,
    bundledManifest: EngineManifest | null,
  ): boolean {
    const expectedSha = typeof bundledManifest?.sha256 === 'string' ? bundledManifest.sha256 : null
    const expectedFeedbackSha = typeof bundledManifest?.feedbackConfigSha256 === 'string'
      ? bundledManifest.feedbackConfigSha256
      : null

    // Dev / test build with no bundled manifest — accept the live engine.
    if (!expectedSha) return true

    if (process.platform === 'darwin' && bundledExecutablePath && probe.engineExecutable
      && path.resolve(probe.engineExecutable) !== path.resolve(bundledExecutablePath)) return false

    // Authoritative path: only engines that snapshot their identity at
    // startup expose engine_sha256_at_boot. ``engine_sha256`` on its own is
    // unreliable because a DMG re-install overwrites the manifest file in
    // place, and the old running engine will re-read it on the next
    // /version call and falsely report the new SHA. Forcing the absence
    // of this marker to "mismatch" causes a one-time reinstall that swaps
    // the old engine for one that *does* snapshot at boot.
    if (probe.engineShaAtBoot != null) {
      if (probe.engineShaAtBoot !== expectedSha) return false
      return expectedFeedbackSha == null || probe.feedbackConfigSha256 === expectedFeedbackSha
    }

    // Engine pre-dates the boot-snapshot fix — its identity reporting
    // cannot be trusted. Force the reinstall path.
    return false
  }

  private async waitForHealth(port = DEFAULT_PORT, logPath?: string | null): Promise<{ ok: boolean; version: string | null; message: string; error?: string }> {
    const startedAt = Date.now()
    while (Date.now() - startedAt < HEALTH_TIMEOUT_MS) {
      const health = await this.probeHealth(port)
      if (health.ok) {
        return { ok: true, version: health.version, message: 'Local engine is ready.' }
      }

      const elapsed = Date.now() - startedAt
      const pollInterval = elapsed < HEALTH_POLL_FAST_WINDOW_MS
        ? HEALTH_POLL_FAST_INTERVAL_MS
        : HEALTH_POLL_SLOW_INTERVAL_MS
      await new Promise((resolve) => setTimeout(resolve, pollInterval))
    }
    const [logTail, portHolder] = await Promise.all([
      this.readLogTail(logPath),
      this.probePortHolder(port),
    ])
    return { ok: false, version: null, ...this.diagnoseBootstrapFailure(logTail, port, portHolder) }
  }

  private async macRegistration(executable: string | null, manifest: EngineManifest | null): Promise<'unknown' | 'current' | 'stale'> {
    if (process.platform !== 'darwin' || !manifest?.sha256 || !executable) return 'unknown'
    // Keep the normal startup path free of the packaged status subprocess.
    // This is registration metadata only. The boot SHA still comes from /version.
    try {
      const stateFile = path.join(this.miraHomeDir(), 'runtime', 'agent-service-state.json')
      const saved = JSON.parse(await readFile(stateFile, 'utf8')) as EngineStatusPayload
      if (saved?.service_mode !== 'launchd' || saved.installed !== true) return 'unknown'
      return this.serviceMatchesBundledEngine(saved, executable, manifest) ? 'current' : 'stale'
    } catch {
      return 'unknown'
    }
  }

  private serviceMatchesBundledEngine(
    payload: EngineStatusPayload | null,
    executablePath: string | null,
    manifest: EngineManifest | null,
  ): boolean {
    if (!payload?.installed) return true
    if (process.platform === 'darwin' && manifest?.sha256 && executablePath) {
      if (payload.config_path && path.resolve(payload.config_path) !== path.resolve(this.configPath())) return false
      for (const registered of [payload.engine_executable, payload.launchd_program]) {
        if (registered && path.resolve(registered) !== path.resolve(executablePath)) return false
      }
    }

    const expectedSha = typeof manifest?.sha256 === 'string' ? manifest.sha256 : null
    const installedSha = typeof payload.engine_manifest?.sha256 === 'string'
      ? payload.engine_manifest.sha256
      : payload.engine_sha256 ?? null
    if (expectedSha) {
      if (installedSha !== expectedSha) return false
      const expectedFeedbackSha = typeof manifest?.feedbackConfigSha256 === 'string'
        ? manifest.feedbackConfigSha256
        : null
      const installedFeedbackSha = typeof payload.engine_manifest?.feedbackConfigSha256 === 'string'
        ? payload.engine_manifest.feedbackConfigSha256
        : null
      if (expectedFeedbackSha && installedFeedbackSha !== expectedFeedbackSha) return false
      return true
    }

    if (!executablePath) return true
    const installedPath = payload.engine_executable ?? payload.launchd_program ?? null
    if (!installedPath) return false
    return path.normalize(installedPath) === path.normalize(executablePath)
  }

  private requiresWindowsServiceInstall(payload: EngineStatusPayload | null): boolean {
    return process.platform === 'win32' && payload?.service_mode !== 'windows-service'
  }

  private async runInstallServiceWithRetry(
    port: number,
    checkedUpdate = false,
  ): Promise<EngineCommandResult> {
    const runOnce = () => checkedUpdate ? this.installService(port, true) : this.installService(port)

    let attempt = await runOnce()
    // Race window: when the previous engine has active aiohttp/WebSocket
    // clients, `launchctl bootout` returns before the old process has
    // fully exited and the immediate bootstrap returns
    // `Bootstrap failed: 5: Input/output error`. The engine-side teardown
    // now polls launchctl to wait the label out, but we keep a UI-level
    // retry as a belt-and-suspenders for older bundled engines that ship
    // without that wait.
    if (
      !attempt.ok
      && /Bootstrap failed: 5|Input\/output error/i.test(`${attempt.stderr}\n${attempt.stdout}`)
    ) {
      await new Promise((resolve) => setTimeout(resolve, INSTALL_RETRY_DELAY_MS))
      attempt = await runOnce()
    }
    return attempt
  }

  private async reinstallBundledEngineService(
    port: number,
    logPath?: string | null,
    target?: MacUpdateTarget,
  ): Promise<EngineBootstrapState> {
    const checked = target?.manifest.checkedLaunchdUpdate === true
    const finishUpdate = async (version: string | null, message: string) => {
      // A healthy response may still belong to the previous process. Never
      // publish a transient ready state before verifying both identities.
      if (target) {
        const live = await this.probeHealth(port)
        if (!live.ok || !this.liveEngineMatchesBundle(live, target.executable, target.manifest)
          || await this.macRegistration(target.executable, target.manifest) !== 'current') {
          const error = 'Local MIRA Engine still differs from the installed bundle or its configuration.'
          return this.setState({ phase: 'error', operation: 'update', message: error, error })
        }
        version = live.version
      }
      this.clearWindowsBootstrapFailures()
      return this.setState({
        phase: 'ready', operation: null, message, version, error: null,
        serviceInstalled: true, serviceRunning: true,
        healthUrl: `http://${DEFAULT_HOST}:${port}/health`,
      })
    }

    this.setState({
      phase: 'updating',
      operation: 'update',
      message: 'Updating local engine service...',
      error: null,
    })

    const install = await this.runInstallServiceWithRetry(port, checked)
    if (!install.ok) {
      if (checked && !/Bootstrap failed: 5/i.test(`${install.stderr}\n${install.stdout}`)) {
        const error = install.stderr || install.stdout || 'Local engine service update failed.'
        return this.setState({ phase: 'error', operation: 'update', message: error, error })
      }
      const executablePath = install.executablePath ?? await resolveExecutable()
      const manifest = await readEngineManifest(executablePath)
      const status = await this.status()
      if (
        status.payload?.running
        && !this.requiresWindowsServiceInstall(status.payload)
        && this.serviceMatchesBundledEngine(status.payload, executablePath, manifest)
      ) {
        const health = await this.waitForHealth(port, logPath)
        if (health.ok) {
          return finishUpdate(health.version, health.message)
        }
      }
      const failureDetail = await this.commandFailureDetail(
        install,
        'Local engine service update failed.',
        status.payload?.log_file ?? logPath,
      )
      this.recordWindowsBootstrapFailure()
      return this.setState({
        phase: 'error',
        operation: 'update',
        message: failureDetail,
        executablePath: install.executablePath,
        serviceInstalled: false,
        serviceRunning: false,
        healthUrl: `http://${DEFAULT_HOST}:${port}/health`,
        error: failureDetail,
      })
    }

    this.setState({
      phase: 'starting',
      operation: 'update',
      message: 'Verifying updated local engine health...',
      executablePath: install.executablePath,
      serviceInstalled: true,
      serviceRunning: true,
      healthUrl: `http://${DEFAULT_HOST}:${port}/health`,
    })

    // On macOS/Linux, install-service writes the launchd/systemd unit and
    // bootstraps it with RunAtLoad=true — the engine is already starting.
    // Skip the explicit start() (which on macOS does `launchctl kickstart -k`
    // and would kill+restart the freshly-loaded service) and probe health
    // directly. Only fall back to start() if the service somehow didn't come
    // up on its own.
    let health = await this.waitForHealth(port, logPath)
    if (!health.ok) {
      const start = await this.startRegisteredService()
      if (!start.ok) {
        this.recordWindowsBootstrapFailure()
        return this.setState({
          phase: 'error',
          operation: 'update',
          message: start.stderr || start.stdout || 'Updated local engine service failed to start.',
          executablePath: start.executablePath,
          serviceInstalled: true,
          serviceRunning: false,
          healthUrl: `http://${DEFAULT_HOST}:${port}/health`,
          error: start.stderr || start.stdout || 'start failed',
        })
      }
      health = await this.waitForHealth(port, logPath)
    }

    if (!health.ok) {
      this.recordWindowsBootstrapFailure()
      return this.setState({
        phase: 'error',
        operation: 'update',
        message: health.message,
        serviceInstalled: true,
        serviceRunning: true,
        healthUrl: `http://${DEFAULT_HOST}:${port}/health`,
        version: null,
        error: health.error ?? health.message,
      })
    }

    return finishUpdate(health.version, health.message)
  }

  async repairLocalEngineService(): Promise<EngineBootstrapState> {
    if (this.isUserBundle()) return this.bootstrapLocalEngine({ force: true })
    if (this.repairPromise) {
      return this.repairPromise
    }
    this.repairPromise = this.runRepairLocalEngineService().finally(() => {
      this.repairPromise = null
    })
    return this.repairPromise
  }

  private async runRepairLocalEngineService(): Promise<EngineBootstrapState> {
    if (this.bootstrapPromise) {
      await this.bootstrapPromise.catch(() => {})
    }
    this.clearWindowsBootstrapFailures()
    this.setState({
      phase: 'repairing',
      operation: 'repair',
      message: 'Repairing local engine service...',
      error: null,
    })

    const ensuredConfig = await this.ensureBundleRuntimeConfig()
    if (!ensuredConfig.ok) {
      this.recordWindowsBootstrapFailure()
      return this.setState({
        phase: 'error',
        operation: 'repair',
        message: ensuredConfig.message,
        error: ensuredConfig.error,
      })
    }

    const status = await this.status()
    const port = status.payload?.port ?? DEFAULT_PORT
    const healthUrl = `http://${DEFAULT_HOST}:${port}/health`

    const install = await this.runInstallServiceWithRetry(port)
    if (!install.ok) {
      const failureDetail = await this.commandFailureDetail(
        install,
        'Local engine service repair failed.',
        status.payload?.log_file,
      )
      this.recordWindowsBootstrapFailure()
      return this.setState({
        phase: 'error',
        operation: 'repair',
        message: failureDetail,
        executablePath: install.executablePath,
        serviceInstalled: false,
        serviceRunning: false,
        healthUrl,
        error: failureDetail,
      })
    }

    // On macOS, launchd bootstrap may already have started the repaired service.
    const quickHealth = process.platform === 'darwin'
      ? await this.probeHealth(port, 1_500)
      : { ok: false, version: null, engineSha256: null, engineShaAtBoot: null, engineExecutable: null, feedbackConfigSha256: null }
    if (quickHealth.ok) {
      this.clearWindowsBootstrapFailures()
      return this.setState({
        phase: 'ready',
        operation: null,
        message: 'Local engine service is healthy.',
        serviceInstalled: true,
        serviceRunning: true,
        version: quickHealth.version,
        healthUrl,
        error: null,
      })
    }

    const start = await this.startRegisteredService()
    if (!start.ok) {
      this.recordWindowsBootstrapFailure()
      return this.setState({
        phase: 'error',
        operation: 'repair',
        message: start.stderr || start.stdout || 'Local engine service repaired but failed to start.',
        executablePath: start.executablePath,
        serviceInstalled: true,
        serviceRunning: false,
        healthUrl,
        error: start.stderr || start.stdout || 'start failed',
      })
    }

    this.setState({
      phase: 'starting',
      operation: 'repair',
      message: 'Waiting for repaired local engine health check...',
      executablePath: install.executablePath,
      serviceInstalled: true,
      serviceRunning: true,
      healthUrl,
    })

    const health = await this.waitForHealth(port, status.payload?.log_file)
    if (!health.ok) {
      this.recordWindowsBootstrapFailure()
      return this.setState({
        phase: 'error',
        operation: 'repair',
        message: health.message,
        serviceInstalled: true,
        serviceRunning: true,
        healthUrl,
        version: null,
        error: health.error ?? health.message,
      })
    }

    this.clearWindowsBootstrapFailures()
    return this.setState({
      phase: 'ready',
      operation: null,
      message: health.message,
      serviceInstalled: true,
      serviceRunning: true,
      version: health.version,
      healthUrl,
      error: null,
    })
  }

  async bootstrapLocalEngine(options: { force?: boolean } = {}): Promise<EngineBootstrapState> {
    if (!options.force) {
      const cooldownState = this.windowsCrashLoopCooldownState()
      if (cooldownState) return cooldownState
    } else {
      this.clearWindowsBootstrapFailures()
    }

    if (this.bootstrapPromise) {
      return this.bootstrapPromise
    }

    this.bootstrapPromise = this.isUserBundle() ? this.startDesktop() : (async () => {
      this.setState({
        phase: 'checking',
        operation: 'bootstrap',
        message: 'Checking bundled local engine...',
        error: null,
      })

      const seeded = await this.ensureBundleRuntimeConfig()
      if (!seeded.ok) {
        return this.setState({
          phase: 'error',
          operation: 'bootstrap',
          message: seeded.message,
          executablePath: this.state.executablePath,
          serviceInstalled: null,
          serviceRunning: null,
          error: seeded.error,
        })
      }

      const fastExecutablePath = await resolveExecutable()
      const bundledManifest = await readEngineManifest(fastExecutablePath)

      const macTarget = process.platform === 'darwin' && fastExecutablePath && bundledManifest?.sha256
        ? { executable: fastExecutablePath, manifest: bundledManifest } : undefined
      if (macTarget && await this.macRegistration(fastExecutablePath, bundledManifest) === 'stale') {
        this.setState({
          phase: 'checking', operation: 'update', executablePath: fastExecutablePath,
          message: 'Checking local engine service ownership...', error: null,
        })
        if (macTarget.manifest.checkedLaunchdUpdate === true) {
          return this.reinstallBundledEngineService(DEFAULT_PORT, null, macTarget)
        }
        // Older engines cannot check ownership inside the installer.
        const status = await this.status()
        if (!status.result.ok || !status.payload || status.payload.state === 'conflict') {
          const message = status.payload?.last_launchctl_error
            || status.result.stderr || 'Cannot verify local MIRA Engine service ownership.'
          return this.setState({ phase: 'error', operation: 'update', message, error: message })
        }
        return this.reinstallBundledEngineService(DEFAULT_PORT, status.payload.log_file, macTarget)
      }
      // A legacy installer may report only status metadata, without writing
      // a local launchd state file. Preserve its existing recovery path.
      const checkedTarget = macTarget?.manifest.checkedLaunchdUpdate === true ? macTarget : undefined
      const fastHealth = await this.probeHealth(DEFAULT_PORT)
      if (fastHealth.ok) {
        if (this.liveEngineMatchesBundle(fastHealth, fastExecutablePath, bundledManifest)) {
          if (process.platform !== 'win32') {
            this.clearWindowsBootstrapFailures()
            return this.setState({
              phase: 'ready',
              operation: null,
              message: 'Local engine is ready.',
              executablePath: fastExecutablePath,
              serviceInstalled: true,
              serviceRunning: true,
              healthUrl: `http://${DEFAULT_HOST}:${DEFAULT_PORT}/health`,
              version: fastHealth.version,
              error: null,
            })
          }

          const cachedStatus = await this.status()
          if (
            !cachedStatus.result.ok
            || this.requiresWindowsServiceInstall(cachedStatus.payload)
          ) {
            return this.reinstallBundledEngineService(
              DEFAULT_PORT,
              cachedStatus.payload?.log_file,
            )
          } else {
            this.clearWindowsBootstrapFailures()
            return this.setState({
              phase: 'ready',
              operation: null,
              message: 'Local engine is ready.',
              executablePath: fastExecutablePath,
              serviceInstalled: true,
              serviceRunning: true,
              healthUrl: `http://${DEFAULT_HOST}:${DEFAULT_PORT}/health`,
              version: fastHealth.version,
              error: null,
            })
          }
        }
        // A live engine is responding but its identity does not match the
        // bundle. Trigger the reinstall directly — the slow status path's
        // SHA check reads from the engine state file rather than the live
        // process, so trusting it here would silently skip the swap.
        return this.reinstallBundledEngineService(DEFAULT_PORT, null, checkedTarget)
      }

      const status = await this.status()
      if (process.platform === 'darwin' && status.payload?.state === 'conflict') {
        const message = status.payload.last_launchctl_error || 'Local MIRA Engine belongs to another configuration.'
        return this.setState({ phase: 'error', operation: 'bootstrap', message, error: message })
      }
      if (!status.result.ok && !status.result.executablePath) {
        return this.setState({
          phase: 'error',
          operation: 'bootstrap',
          message: 'Bundled local engine was not found. Install a bundle build or set MIRA_ENGINE_PATH.',
          executablePath: null,
          serviceInstalled: null,
          serviceRunning: null,
          error: status.result.stderr || 'mira-engine executable unavailable',
        })
      }

      let serviceInstalled = Boolean(status.payload?.installed)
      let serviceRunning = Boolean(status.payload?.running)
      const port = status.payload?.port ?? DEFAULT_PORT
      const healthUrl = `http://${DEFAULT_HOST}:${port}/health`

      if (port !== DEFAULT_PORT) {
        return this.setState({
          phase: 'error',
          message: `Bundled local engine reports legacy port ${port}, but MIRA expects ${DEFAULT_PORT}. Rebuild or upgrade the bundled engine asset.`,
          executablePath: status.result.executablePath,
          serviceInstalled,
          serviceRunning,
          healthUrl,
          error: `legacy bundled engine port ${port}`,
        })
      }

      this.setState({
        executablePath: fastExecutablePath ?? status.result.executablePath,
        serviceInstalled,
        serviceRunning,
        healthUrl,
      })

      if (
        this.requiresWindowsServiceInstall(status.payload)
        || !this.serviceMatchesBundledEngine(status.payload, fastExecutablePath, bundledManifest)
      ) {
        return this.reinstallBundledEngineService(port, status.payload?.log_file, checkedTarget)
      }

      if (!serviceInstalled) {
        this.setState({
          phase: 'installing',
          operation: 'install',
          message: 'Installing local engine service...',
          serviceInstalled: false,
          serviceRunning,
        })
        const install = await this.installService(port)
        if (!install.ok) {
          const failureDetail = await this.commandFailureDetail(
            install,
            'Local engine service install failed.',
            status.payload?.log_file,
          )
          this.recordWindowsBootstrapFailure()
          return this.setState({
            phase: 'error',
            operation: 'install',
            message: failureDetail,
            executablePath: install.executablePath,
            serviceInstalled: false,
            serviceRunning,
            error: failureDetail,
          })
        }

        const refreshed = await this.status()
        serviceInstalled = Boolean(refreshed.payload?.installed)
        serviceRunning = Boolean(refreshed.payload?.running)
      }

      if (!serviceRunning) {
        this.setState({
          phase: 'starting',
          operation: 'start',
          message: 'Starting local engine service...',
          serviceInstalled,
          serviceRunning: false,
        })
        const started = await this.startRegisteredService()
        if (!started.ok) {
          this.recordWindowsBootstrapFailure()
          return this.setState({
            phase: 'error',
            operation: 'start',
            message: started.stderr || 'Local engine service failed to start.',
            executablePath: started.executablePath,
            serviceInstalled,
            serviceRunning: false,
            error: started.stderr || started.stdout || 'start failed',
          })
        }
        serviceRunning = true
      }

      this.setState({
        phase: 'starting',
        operation: serviceInstalled ? 'start' : 'install',
        message: 'Waiting for local engine health check...',
        serviceInstalled,
        serviceRunning,
        healthUrl,
      })

      const health = await this.waitForHealth(port, status.payload?.log_file)
      if (!health.ok) {
        this.recordWindowsBootstrapFailure()
        return this.setState({
          phase: 'error',
          operation: serviceInstalled ? 'start' : 'install',
          message: health.message,
          serviceInstalled,
          serviceRunning,
          healthUrl,
          version: null,
          error: health.error ?? health.message,
        })
      }

      this.clearWindowsBootstrapFailures()
      return this.setState({
        phase: 'ready',
        operation: null,
        message: health.message,
        serviceInstalled,
        serviceRunning,
        version: health.version,
        error: null,
      })
    })()

    try {
      return await this.bootstrapPromise
    } finally {
      this.bootstrapPromise = null
    }
  }
}
