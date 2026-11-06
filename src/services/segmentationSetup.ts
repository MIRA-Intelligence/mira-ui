import { useSettingsStore } from '@/stores/settingsStore'
import type {
  SegmentationSetupResult,
  SegmentationSetupState,
  SegmentationUninstallOptions,
  SegmentationUninstallResult,
} from '@/types'

/**
 * The host-level installer behind the MCP page. Segmentation *runs* are the
 * agent's job (through the MCP server); the UI only manages the tool
 * environment and points at the server that uses it.
 */

const SETUP_PATH = '/segmentation/setup'

function baseUrl(): string {
  return useSettingsStore.getState().apiUrl
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init)
  if (!resp.ok) {
    let message = `HTTP ${resp.status}`
    try {
      const data = await resp.json()
      if (typeof data?.error === 'string' && data.error) message = data.error
    } catch {
      // keep the status-based message
    }
    throw new Error(message)
  }
  return (await resp.json()) as T
}

/** Installer state for TotalSegmentator, including a log tail. */
export async function fetchSetupState(tail = 200): Promise<SegmentationSetupState> {
  const query = `?tail=${encodeURIComponent(String(tail))}`
  return request<SegmentationSetupState>(`${baseUrl()}${SETUP_PATH}${query}`)
}

/**
 * Start the background installer (downloads PyTorch and the model weights).
 * ``reuseExisting`` copies the weights and the license from a pre-MIRA install
 * first, so the download is skipped — only meaningful when the engine reports
 * an ``adoptable`` install.
 */
export async function startSetup(force = false, reuseExisting = false): Promise<SegmentationSetupResult> {
  return request<SegmentationSetupResult>(`${baseUrl()}${SETUP_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force, reuse_existing: reuseExisting }),
  })
}

/**
 * Remove MIRA's own install (synchronous, a few seconds). Weights and license
 * are kept unless asked for. A refusal (409) carries its reason in ``reason``
 * rather than ``error``, so it is read explicitly instead of surfacing "HTTP 409".
 */
export async function uninstallSetup(
  options: SegmentationUninstallOptions = {},
): Promise<SegmentationUninstallResult> {
  const resp = await fetch(`${baseUrl()}${SETUP_PATH}/uninstall`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      remove_weights: Boolean(options.remove_weights),
      remove_license: Boolean(options.remove_license),
    }),
  })
  let data: SegmentationUninstallResult | null = null
  try {
    data = (await resp.json()) as SegmentationUninstallResult
  } catch {
    // no body: fall back to the status line
  }
  if (!resp.ok) throw new Error(refusalReason(data, resp.status))
  // a 200 without a body would otherwise read as a success we cannot confirm
  return data ?? { ok: false, reason: 'the engine returned no answer' }
}

/** The honest message for a refused uninstall: the engine's reason, else ``error``, else the status. */
function refusalReason(data: SegmentationUninstallResult | null, status: number): string {
  const reason = typeof data?.reason === 'string' ? data.reason.trim() : ''
  if (reason) return reason
  return `HTTP ${status}`
}

export async function cancelSetup(): Promise<{ cancelled: boolean; state: SegmentationSetupState }> {
  return request(`${baseUrl()}${SETUP_PATH}/cancel`, { method: 'POST' })
}

/** The installer is live: keep polling and show progress. */
export function isSetupRunning(state: { status: string } | null): boolean {
  return !!state && ['pending', 'creating-venv', 'downloading', 'installing', 'verifying'].includes(state.status)
}
