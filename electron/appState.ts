import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { isRememberablePath } from './rememberablePath'

// Single main-process state file under userData. Holds small, app-level bits
// that the main process needs before (or independently of) the renderer's
// localStorage is available — e.g. the update skip-list and a hint for which
// engine deployment mode the user last used, so the boot-time local-engine
// pre-warm can be skipped in remote mode.
export type DeploymentModeHint = 'localBundle' | 'remoteManual' | 'remoteSsh' | 'teamServer'

export function isDeploymentModeHint(value: unknown): value is DeploymentModeHint {
  return value === 'localBundle' || value === 'remoteManual' || value === 'remoteSsh' || value === 'teamServer'
}

export interface AppState {
  skippedVersions: string[]
  lastDeploymentMode: DeploymentModeHint | null
  // Remote-SSH: the remote mira path that last worked, per SSH host. A path,
  // not a credential.
  sshMiraPaths: Record<string, string>
  // Whether Mira asks GitHub for a newer release on its own (at start-up).
  autoCheckUpdates: boolean
}

const MAX_SSH_MIRA_PATHS = 100

const STATE_FILENAME = 'app-state.json'
// Pre-generalization the file only stored the update skip-list under this name.
const LEGACY_STATE_FILENAME = 'update-state.json'

function emptyState(): AppState {
  return { skippedVersions: [], lastDeploymentMode: null, sshMiraPaths: {}, autoCheckUpdates: true }
}

function stateFile(): string {
  return join(app.getPath('userData'), STATE_FILENAME)
}

function legacyStateFile(): string {
  return join(app.getPath('userData'), LEGACY_STATE_FILENAME)
}

function sanitize(parsed: unknown): AppState {
  if (!parsed || typeof parsed !== 'object') return emptyState()
  const obj = parsed as Record<string, unknown>
  const skippedVersions = Array.isArray(obj.skippedVersions)
    ? obj.skippedVersions.filter((v): v is string => typeof v === 'string')
    : []
  const lastDeploymentMode = isDeploymentModeHint(obj.lastDeploymentMode) ? obj.lastDeploymentMode : null
  const sshMiraPaths: Record<string, string> = {}
  if (obj.sshMiraPaths && typeof obj.sshMiraPaths === 'object' && !Array.isArray(obj.sshMiraPaths)) {
    for (const [host, value] of Object.entries(obj.sshMiraPaths as Record<string, unknown>)) {
      if (host && host.length <= 255 && isRememberablePath(value)) sshMiraPaths[host] = value
    }
  }
  const autoCheckUpdates = obj.autoCheckUpdates !== false
  return { skippedVersions, lastDeploymentMode, sshMiraPaths, autoCheckUpdates }
}

async function readFromFile(file: string): Promise<AppState | null> {
  try {
    const raw = await fs.readFile(file, 'utf8')
    return sanitize(JSON.parse(raw))
  } catch {
    return null
  }
}

let stateQueue: Promise<void> = Promise.resolve()

async function writeAppState(state: AppState): Promise<void> {
  const dir = app.getPath('userData')
  const file = stateFile()
  const tmp = join(dir, `.${STATE_FILENAME}.${randomUUID()}.tmp`)
  try {
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8')
    await fs.rename(tmp, file)
  } catch {
    await fs.unlink(tmp).catch(() => {})
    /* best-effort — persisted app state is non-critical */
  }
}

async function readAppStateUnlocked(): Promise<AppState> {
  const current = await readFromFile(stateFile())
  if (current) return current

  // One-time migration from the legacy update-only state file. Best-effort:
  // if the read/write fails we just start fresh (the skip-list is non-critical
  // and regenerates from user action).
  const legacy = await readFromFile(legacyStateFile())
  if (legacy) {
    await writeAppState(legacy)
    return legacy
  }

  return emptyState()
}

function enqueueMutation(mutator: (state: AppState) => void): Promise<void> {
  const task = stateQueue.then(async () => {
    const state = await readAppStateUnlocked()
    mutator(state)
    await writeAppState(state)
  })
  stateQueue = task.catch(() => {})
  return task
}

export async function readAppState(): Promise<AppState> {
  await stateQueue
  return readAppStateUnlocked()
}

export async function getSkippedVersions(): Promise<string[]> {
  return (await readAppState()).skippedVersions
}

export async function setSkippedVersions(versions: string[]): Promise<void> {
  const filtered = versions.filter((v) => typeof v === 'string')
  await enqueueMutation((state) => {
    state.skippedVersions = filtered
  })
}

export async function getAutoCheckUpdates(): Promise<boolean> {
  return (await readAppState()).autoCheckUpdates
}

export async function setAutoCheckUpdates(value: boolean): Promise<void> {
  await enqueueMutation((state) => {
    state.autoCheckUpdates = value
  })
}

export async function getLastDeploymentMode(): Promise<DeploymentModeHint | null> {
  return (await readAppState()).lastDeploymentMode
}

export async function setLastDeploymentMode(mode: DeploymentModeHint): Promise<void> {
  await enqueueMutation((state) => {
    state.lastDeploymentMode = mode
  })
}

export async function getSshMiraPath(host: string): Promise<string | null> {
  return (await readAppState()).sshMiraPaths[host] ?? null
}

export async function setSshMiraPath(host: string, path: string): Promise<void> {
  if (!host || host.length > 255 || !isRememberablePath(path)) return
  await enqueueMutation((state) => {
    // Most recent last; the oldest hosts are forgotten past the cap.
    delete state.sshMiraPaths[host]
    state.sshMiraPaths[host] = path
    const hosts = Object.keys(state.sshMiraPaths)
    for (const stale of hosts.slice(0, Math.max(0, hosts.length - MAX_SSH_MIRA_PATHS))) delete state.sshMiraPaths[stale]
  })
}
