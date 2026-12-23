export type LocalEnginePhase = 'idle' | 'checking' | 'installing' | 'updating' | 'repairing' | 'starting' | 'ready' | 'error'
export type LocalEngineOperation = 'bootstrap' | 'install' | 'update' | 'repair' | 'start' | null

export interface LocalEngineCommandResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
  command: string[]
  executablePath: string | null
}

export interface LocalEngineStatusResult {
  result: LocalEngineCommandResult
  payload: {
    installed?: boolean
    running?: boolean
    healthy?: boolean
    loaded?: boolean
    pid?: number | null
    state?: string
    config_path?: string
    last_launchctl_error?: string
    windows_service_status?: string
    error?: string
    endpoint_gateway?: { endpoint: string; config_path: string | null } | null
    port?: number
    engine_executable?: string | null
    engine_manifest?: { sha256?: string } | null
    engine_sha256?: string | null
    launchd_program?: string | null
  } | null
}

export interface LocalEngineBootstrapState {
  phase: LocalEnginePhase
  message: string
  executablePath: string | null
  instanceId?: string
  runtimeMode?: string
  healthUrl: string
  version: string | null
  operation: LocalEngineOperation
  serviceInstalled: boolean | null
  serviceRunning: boolean | null
  lastCommand: string[] | null
  error: string | null
}

function getElectronApi() {
  return window.electronAPI
}

export function hasDesktopEngineManager(): boolean {
  return typeof window !== 'undefined' && Boolean(getElectronApi()?.bootstrapLocalEngine)
}

export async function bootstrapLocalEngine(options?: { force?: boolean }): Promise<LocalEngineBootstrapState | null> {
  return getElectronApi()?.bootstrapLocalEngine?.(options) ?? null
}

// Record the deployment mode the user is currently on so the main process can
// decide, on the next launch, whether to pre-warm the bundled local engine.
// No-op outside the desktop bundle.
export async function setEngineModeHint(mode: 'localBundle' | 'remoteManual' | 'remoteSsh' | 'teamServer'): Promise<void> {
  await getElectronApi()?.setEngineModeHint?.(mode)
}

export async function getBootstrapState(): Promise<LocalEngineBootstrapState | null> {
  return getElectronApi()?.getBootstrapState?.() ?? null
}

export async function getLocalEngineStatus(): Promise<LocalEngineStatusResult | null> {
  return getElectronApi()?.getLocalEngineStatus?.() ?? null
}

export async function installLocalEngineService(): Promise<LocalEngineCommandResult | null> {
  return getElectronApi()?.installLocalEngineService?.() ?? null
}

export async function repairLocalEngineService(): Promise<LocalEngineBootstrapState | null> {
  return getElectronApi()?.repairLocalEngineService?.() ?? null
}

export async function startLocalEngine(): Promise<LocalEngineCommandResult | null> {
  return getElectronApi()?.startLocalEngine?.() ?? null
}

export async function stopLocalEngine(): Promise<LocalEngineCommandResult | null> {
  return getElectronApi()?.stopLocalEngine?.() ?? null
}

export async function restartLocalEngine(): Promise<LocalEngineCommandResult | null> {
  return getElectronApi()?.restartLocalEngine?.() ?? null
}

export async function doctorLocalEngine(): Promise<LocalEngineCommandResult | null> {
  return getElectronApi()?.doctorLocalEngine?.() ?? null
}

export async function upgradeLocalEngine(packageName = 'mira-engine'): Promise<LocalEngineCommandResult | null> {
  return getElectronApi()?.upgradeLocalEngine?.(packageName) ?? null
}
