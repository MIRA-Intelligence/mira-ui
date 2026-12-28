import { localApiUrl, localReadDeadline } from '@/lib/localEndpoint'
import compatibility from '../../compatibility.json'
import type { RuntimeConfigPayload, RuntimeSetupCode } from './runtimeConfig'
import { t } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { usesDesktopEngineToken } from './engineAuth'
import { activeTeamServerOrigin, teamServerEngineIssueMessage } from './teamServer'
import { useTeamServerStore } from '@/stores/teamServerStore'

export type EngineProbeStatus = 'compatible' | 'incompatible' | 'unreachable' | 'setup_required'

export interface EngineProbeResult {
  status: EngineProbeStatus
  message: string
  version: string | null
  // Seconds the engine process has been running, as reported by /version.
  // null when unreachable or when the engine predates the uptime field.
  uptimeSeconds: number | null
  // Why setup is required (only with status 'setup_required').
  setupCode?: RuntimeSetupCode | null
}

// Sourced from the repo-root compatibility.json (single source of truth shared
// with CI's validate-compatibility.mjs). Update that file, not these consts.
const COMPATIBILITY = {
  minAgentForUi: compatibility.min_agent_for_ui,
  apiContract: compatibility.api_contract,
}

interface VersionPayload {
  agent_version?: string
  api_contract?: string
  uptime_seconds?: number
}

function parseUptimeSeconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function currentLanguage() {
  return useSettingsStore.getState().language
}

function normalizeGatewayBase(apiUrl: string): string {
  return apiUrl.replace(/\/api\/?$/, '')
}

function parseSemver(input: string): [number, number, number] | null {
  const match = input.match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function isVersionLower(lhs: string, rhs: string): boolean {
  const l = parseSemver(lhs)
  const r = parseSemver(rhs)
  if (!l || !r) return false
  for (let i = 0; i < 3; i += 1) {
    if (l[i] < r[i]) return true
    if (l[i] > r[i]) return false
  }
  return false
}

// The desktop bundle seeds a placeholder runtime (electron/engine/manager.ts)
// that engines report as a missing API base of "Custom". It means no provider
// has been chosen yet.
const BUNDLE_SETUP_MODEL = 'custom/mira-ui-bundle-setup'

// Why setup is required. An engine that does not flag setup_required but has
// no provider/model is missing its runtime.
function runtimeSetupCode(payload: Partial<RuntimeConfigPayload>): RuntimeSetupCode | null {
  if (!payload.runtime?.setup_required) return 'missing_runtime'
  if (payload.runtime.model === BUNDLE_SETUP_MODEL) return 'missing_runtime'
  return payload.runtime.setup_code ?? null
}

function explainRuntimeSetup(payload: Partial<RuntimeConfigPayload>): string | null {
  const provider = typeof payload.runtime?.provider === 'string' ? payload.runtime.provider.trim() : ''
  const model = typeof payload.runtime?.model === 'string' ? payload.runtime.model.trim() : ''
  const lang = currentLanguage()

  if (payload.runtime?.setup_required) {
    const setupCode = runtimeSetupCode(payload)
    const setupSubject = typeof payload.runtime.setup_subject === 'string'
      ? payload.runtime.setup_subject.trim()
      : ''
    const subject = setupSubject || provider || 'runtime'

    switch (setupCode) {
      case 'missing_runtime':
        return t('runtimeSetupIncomplete', lang)
      case 'unknown_provider':
        return t('runtimeSetupUnknownProvider', lang, { provider: subject })
      case 'missing_api_base':
        return t('runtimeSetupMissingApiBase', lang, { provider: subject })
      case 'missing_api_key':
        return t('runtimeSetupMissingApiKey', lang, { provider: subject })
      default:
        break
    }

    const setupMessage = typeof payload.runtime.setup_message === 'string'
      ? payload.runtime.setup_message.trim()
      : ''
    return setupMessage || t('runtimeSetupIncomplete', lang)
  }

  if (!provider || !model) {
    return t('runtimeSetupIncomplete', currentLanguage())
  }

  return null
}

// Team server: why Mira Server could not reach the user's engine (the fetch
// wrapper has already waited out engine_starting and tried a token refresh).
function teamServerHealthMessage(status: number, origin: string): string | null {
  const lang = currentLanguage()
  if (status === 401) return t('teamServerSessionExpired', lang, { host: new URL(origin).host })
  const issue = useTeamServerStore.getState().engineIssue
  if ((status === 503 || status === 409) && issue) return teamServerEngineIssueMessage(issue.code, lang, origin, issue.message)
  if (status === 503) return t('teamServerEngineStarting', lang, { host: new URL(origin).host })
  return null
}

export async function probeEngineCompatibility(apiUrl: string): Promise<EngineProbeResult> {
  const base = normalizeGatewayBase(apiUrl)
  const lang = currentLanguage()
  const teamOrigin = activeTeamServerOrigin()
  const teamServer = teamOrigin !== null && base === teamOrigin
  // Mira Server proxies only /api/*; the engine serves health and version there too.
  const probeBase = teamServer ? `${base}/api` : base
  const signal = teamServer ? undefined : localReadDeadline(apiUrl)
  try {
    // One round-trip instead of three: /version answers the health question
    // as well, and the runtime config is fetched alongside it. The config
    // response is only consulted once the version/contract checks pass.
    const [versionResp, configResp] = await Promise.all([
      fetch(`${probeBase}/version`, { signal }),
      fetch(`${base}/api/config`, { signal }),
    ])
    if (!versionResp.ok) {
      const teamMessage = teamServer ? teamServerHealthMessage(versionResp.status, teamOrigin) : null
      if (teamMessage) return { status: 'unreachable', message: teamMessage, version: null, uptimeSeconds: null }
      return {
        status: 'unreachable',
        message: t('engineVersionCheckFailed', lang, { status: versionResp.status }),
        version: null,
        uptimeSeconds: null,
      }
    }

    const payload = (await versionResp.json()) as VersionPayload
    const version = payload.agent_version ?? null
    const contract = payload.api_contract ?? ''
    const uptimeSeconds = parseUptimeSeconds(payload.uptime_seconds)

    if (!version) {
      return {
        status: 'incompatible',
        message: t('engineMissingVersion', lang),
        version: null,
        uptimeSeconds,
      }
    }

    if (contract !== COMPATIBILITY.apiContract) {
      return {
        status: 'incompatible',
        message: t('engineApiContractMismatch', lang, {
          expected: COMPATIBILITY.apiContract,
          actual: contract || 'unknown',
        }),
        version,
        uptimeSeconds,
      }
    }

    if (isVersionLower(version, COMPATIBILITY.minAgentForUi)) {
      return {
        status: 'incompatible',
        message: t('engineVersionTooOld', lang, {
          version,
          minimum: COMPATIBILITY.minAgentForUi,
        }),
        version,
        uptimeSeconds,
      }
    }

    if (configResp.status === 401) {
      // Reachable and compatible, but our gateway token is missing or stale.
      return {
        status: 'unreachable',
        message: teamServer
          ? t('teamServerSessionExpired', lang, { host: new URL(base).host })
          : t(
            useSettingsStore.getState().deploymentMode === 'remoteSsh'
              ? 'engineTokenRejectedSsh'
              : usesDesktopEngineToken(base) ? 'engineTokenRejectedDesktop' : 'engineTokenRejectedRemote',
            lang,
          ),
        version,
        uptimeSeconds,
      }
    }
    if (!configResp.ok) {
      return {
        status: 'incompatible',
        message: configResp.status === 404 || configResp.status === 405
          ? t('engineRuntimeConfigUnavailable', lang)
          : t('engineConfigCheckFailed', lang, { status: configResp.status }),
        version,
        uptimeSeconds,
      }
    }

    const runtimePayload = (await configResp.json()) as Partial<RuntimeConfigPayload>
    const setupMessage = explainRuntimeSetup(runtimePayload)
    if (setupMessage) {
      return {
        status: 'setup_required',
        message: setupMessage,
        version,
        uptimeSeconds,
        setupCode: runtimeSetupCode(runtimePayload),
      }
    }

    return { status: 'compatible', message: t('engineCompatible', lang), version, uptimeSeconds }
  } catch {
    return {
      status: 'unreachable',
      message: t(signal?.aborted ? 'engineLocalReadTimeout' : 'engineUnreachable', lang),
      version: null,
      uptimeSeconds: null,
    }
  }
}

// Probe the active engine again and publish the result, e.g. after the runtime
// config changed (provider saved, Mira sign-in) so an engine that was waiting
// for setup becomes compatible and the WebSocket connects.
export async function refreshEngineStatus(): Promise<EngineProbeResult> {
  const settings = useSettingsStore.getState()
  const apiUrl = settings.deploymentMode === 'localBundle' ? localApiUrl() : settings.apiUrl
  const probe = await probeEngineCompatibility(apiUrl)
  useSettingsStore.getState().setEngineBootstrap({
    status: probe.status,
    message: probe.status === 'compatible' ? null : probe.message,
    version: probe.version,
    uptimeSeconds: probe.uptimeSeconds,
    setupCode: probe.setupCode,
  })
  return probe
}
