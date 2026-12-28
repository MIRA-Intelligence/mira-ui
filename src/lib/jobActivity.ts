const kinds = [
  'collecting', 'downloading', 'downloaded', 'building', 'built', 'installing', 'uninstalling',
  'resolved', 'prepared', 'installed', 'uninstalled', 'audited', 'retrying', 'timeout', 'error',
] as const

type InstallEvent = { kind: typeof kinds[number]; detail: string }

export interface CommandOutputRef {
  id: string
  sessionId: string
  turnId: string
  workflowRunId?: string
}

export interface JobActivity {
  pid: number
  installer: boolean
  elapsed: number
  remaining: number
  cpu?: number
  stdout?: number
  stderr?: number
  events: InstallEvent[]
  foreground: boolean
  output?: CommandOutputRef
  exitCode?: number
  timedOut: boolean
}

function count(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
}

// Retain only live, typed observations. Never display a shell command or an arbitrary log line.
export function readJobActivity(
  raw: unknown, tool: 'bg' | 'exec', owner: Omit<CommandOutputRef, 'id'>,
): JobActivity | undefined {
  if (!raw || typeof raw !== 'object') return
  const data = raw as Record<string, unknown>
  const pid = count(data.pid)
  const elapsed = count(data.elapsed_s)
  const remaining = count(data.remaining_s)
  if (!pid || elapsed == null || remaining == null || typeof data.installer !== 'boolean') return
  const events: InstallEvent[] = []
  if (data.installer && Array.isArray(data.events)) {
    for (const event of data.events.slice(0, 5)) {
      const kind = kinds.find(k => k === event?.kind)
      const detail = event?.detail ?? ''
      if (kind && typeof detail === 'string' && /^[a-z0-9_.-]{0,96}(?: \(\d{1,6}(?:\.\d{1,3})? ?[KMGT]?i?B\))?$/i.test(detail)) {
        events.push({ kind, detail })
      }
    }
  }
  const ref = typeof data.output_id === 'string' && /^[a-f0-9]{32}$/.test(data.output_id)
    ? { ...owner, id: data.output_id } : undefined
  return {
    pid, installer: data.installer, elapsed, remaining, events,
    foreground: tool === 'exec', output: ref, timedOut: data.timed_out === true,
    exitCode: typeof data.exit_code === 'number' && Number.isSafeInteger(data.exit_code) ? data.exit_code : undefined,
    stdout: count(data.stdout_bytes), stderr: count(data.stderr_bytes),
    cpu: typeof data.cpu_s === 'number' && Number.isFinite(data.cpu_s) && data.cpu_s >= 0 ? data.cpu_s : undefined,
  }
}
