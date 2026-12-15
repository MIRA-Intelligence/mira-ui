import { app, BrowserWindow, ipcMain, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { request } from 'node:https'

import { compareVersions, isPrerelease, parseVersion } from '../src/lib/version'
import { getAutoCheckUpdates, getSkippedVersions, setAutoCheckUpdates, setSkippedVersions } from './appState'
import { isMainFrameSender } from './engineToken'

// GitHub repo to query for releases. Hard-coded since we own the repo and
// shipping a setting for "where to check for updates" would invite confusion.
const RELEASES_OWNER = 'MIRA-Intelligence'
const RELEASES_REPO = 'mira-ui'
const RELEASES_API = `https://api.github.com/repos/${RELEASES_OWNER}/${RELEASES_REPO}/releases?per_page=15`

// Soft cache so background re-checks (and a quick double-tap of "Check now")
// don't burn the unauthenticated 60-req/hour GitHub API budget.
const CACHE_TTL_MS = 60 * 60 * 1000
// Transient offline errors use a short backoff instead of suppressing checks for 1 hour.
const ERROR_CACHE_TTL_MS = 2 * 60 * 1000
const MAX_REDIRECTS = 5
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const REQUEST_DEADLINE_MS = 10_000

// Renderer-facing payload describing an actionable update offer.
export interface UpdateInfo {
  version: string        // normalized "0.4.0" or "0.4.0-rc.1"
  tagName: string        // raw GitHub tag e.g. "v0.4.0rc1"
  name: string           // GitHub release name
  url: string            // human-friendly release page
  publishedAt: string    // ISO timestamp
  isPrerelease: boolean
  notes: string          // release body markdown (truncated)
}

interface CacheEntry {
  checkedAt: number
  ttlMs: number
  includePrereleases: boolean
  result: UpdateInfo | null
}

interface RawRelease {
  tag_name?: string
  name?: string
  draft?: boolean
  prerelease?: boolean
  html_url?: string
  published_at?: string
  body?: string
}

let cache: CacheEntry | null = null
let getMainWindow: (() => BrowserWindow | null) | null = null

function fetchJson(url: string, hops = 0, deadline = Date.now() + REQUEST_DEADLINE_MS): Promise<unknown> {
  if (hops > MAX_REDIRECTS) {
    return Promise.reject(new Error(`Too many redirects (${MAX_REDIRECTS})`))
  }
  const remaining = deadline - Date.now()
  if (remaining <= 0) {
    return Promise.reject(new Error('Update check request timed out'))
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(totalTimer)
      fn()
    }
    const req = request(
      url,
      {
        method: 'GET',
        headers: {
          'User-Agent': `mira-ui/${app.getVersion()}`,
          Accept: 'application/vnd.github+json',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          let nextUrl: string
          try {
            nextUrl = new URL(res.headers.location, url).toString()
          } catch {
            finish(() => reject(new Error(`Invalid redirect location: ${res.headers.location}`)))
            return
          }
          fetchJson(nextUrl, hops + 1, deadline).then(
            (v) => finish(() => resolve(v)),
            (e) => finish(() => reject(e)),
          )
          return
        }
        if (status < 200 || status >= 300) {
          res.resume()
          finish(() => reject(new Error(`HTTP ${status} from ${url}`)))
          return
        }
        const chunks: Buffer[] = []
        let totalBytes = 0
        res.on('data', (c) => {
          const buf = Buffer.from(c)
          totalBytes += buf.length
          if (totalBytes > MAX_RESPONSE_BYTES) {
            res.destroy()
            finish(() => reject(new Error(`Update response exceeded ${MAX_RESPONSE_BYTES} bytes`)))
            return
          }
          chunks.push(buf)
        })
        res.on('error', (err) => finish(() => reject(err)))
        res.on('end', () => {
          finish(() => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)))
            }
          })
        })
      },
    )
    const totalTimer = setTimeout(() => {
      req.destroy(new Error('Update check request timed out'))
    }, remaining)
    req.on('error', (err) => finish(() => reject(err)))
    req.setTimeout(remaining, () => {
      req.destroy(new Error('Update check request timed out'))
    })
    req.end()
  })
}

function normalizeRelease(release: RawRelease): UpdateInfo | null {
  const tag = typeof release.tag_name === 'string' ? release.tag_name : ''
  const parsed = parseVersion(tag)
  if (!parsed) return null
  const prerel = parsed.prerelease
  const normalized = prerel
    ? `${parsed.major}.${parsed.minor}.${parsed.patch}-${prerel.label}.${prerel.number}`
    : `${parsed.major}.${parsed.minor}.${parsed.patch}`
  const url =
    typeof release.html_url === 'string' && release.html_url
      ? release.html_url
      : `https://github.com/${RELEASES_OWNER}/${RELEASES_REPO}/releases/tag/${tag}`
  return {
    version: normalized,
    tagName: tag,
    name: typeof release.name === 'string' && release.name ? release.name : tag,
    url,
    publishedAt: typeof release.published_at === 'string' ? release.published_at : '',
    isPrerelease: !!release.prerelease || isPrerelease(tag),
    notes: typeof release.body === 'string' ? release.body.slice(0, 4000) : '',
  }
}

export async function checkForUpdates(opts: {
  includePrereleases?: boolean
  forceRefresh?: boolean
} = {}): Promise<UpdateInfo | null> {
  const includePrereleases = !!opts.includePrereleases
  const now = Date.now()
  if (
    !opts.forceRefresh &&
    cache &&
    cache.includePrereleases === includePrereleases &&
    now - cache.checkedAt < cache.ttlMs
  ) {
    return cache.result
  }

  let payload: unknown
  try {
    payload = await fetchJson(RELEASES_API)
  } catch (err) {
    // Network failures are common (offline laptops, captive portals); never
    // throw to the renderer — apply a short backoff rather than a 1h cache.
    console.warn('[update] fetch failed:', err instanceof Error ? err.message : err)
    cache = { checkedAt: now, ttlMs: ERROR_CACHE_TTL_MS, includePrereleases, result: null }
    return null
  }

  if (!Array.isArray(payload)) {
    cache = { checkedAt: now, ttlMs: CACHE_TTL_MS, includePrereleases, result: null }
    return null
  }

  const candidates = (payload as RawRelease[])
    .filter((r) => r && !r.draft)
    .map(normalizeRelease)
    .filter((r): r is UpdateInfo => r !== null)
    .filter((r) => includePrereleases || !r.isPrerelease)

  if (candidates.length === 0) {
    cache = { checkedAt: now, ttlMs: CACHE_TTL_MS, includePrereleases, result: null }
    return null
  }

  // Pick the newest candidate by parsed version order, falling back to publish
  // date if two releases somehow parse to the same version.
  candidates.sort((a, b) => {
    const av = parseVersion(a.tagName)
    const bv = parseVersion(b.tagName)
    if (av && bv) {
      const cmp = compareVersions(av, bv)
      if (cmp !== 0) return -cmp
    }
    return (b.publishedAt || '').localeCompare(a.publishedAt || '')
  })

  const best = candidates[0]
  const current = parseVersion(app.getVersion())
  const bestParsed = parseVersion(best.tagName)
  if (!current || !bestParsed) {
    cache = { checkedAt: now, ttlMs: CACHE_TTL_MS, includePrereleases, result: null }
    return null
  }
  const isNewer = compareVersions(bestParsed, current) === 1
  const result = isNewer ? best : null
  cache = { checkedAt: now, ttlMs: CACHE_TTL_MS, includePrereleases, result }
  return result
}

async function notifyRendererIfActionable(info: UpdateInfo | null): Promise<void> {
  if (!info) return
  const skippedVersions = await getSkippedVersions()
  if (skippedVersions.includes(info.version)) return
  const win = getMainWindow?.()
  if (!win || win.isDestroyed()) return
  win.webContents.send('update:available', info)
}

export function isAllowedReleaseUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return false
    return u.hostname === 'github.com' || u.hostname.endsWith('.github.com')
  } catch {
    return false
  }
}

export function registerUpdateCheck(getWindow: () => BrowserWindow | null): void {
  getMainWindow = getWindow
  const requireMainFrame = (event: IpcMainInvokeEvent) => {
    if (!isMainFrameSender(event, getWindow()?.webContents)) {
      throw new Error('Invalid update sender')
    }
  }

  ipcMain.handle(
    'update:check',
    async (event, opts?: { includePrereleases?: boolean; forceRefresh?: boolean }) => {
      requireMainFrame(event)
      const info = await checkForUpdates({
        includePrereleases: !!opts?.includePrereleases,
        forceRefresh: !!opts?.forceRefresh,
      })
      // Notify too, so the banner appears even when the renderer asked via
      // an explicit "Check now" click (and not just via boot autocheck).
      await notifyRendererIfActionable(info)
      return info
    },
  )

  ipcMain.handle('update:get-app-version', (event) => {
    requireMainFrame(event)
    return app.getVersion()
  })

  ipcMain.handle('update:open-release', async (event, url: unknown) => {
    requireMainFrame(event)
    // Restrict to https://github.com to avoid being weaponized as an arbitrary
    // URL launcher via a compromised renderer.
    if (!isAllowedReleaseUrl(url)) return false
    await shell.openExternal(url)
    return true
  })

  ipcMain.handle('update:skip-version', async (event, version: string) => {
    requireMainFrame(event)
    if (typeof version !== 'string' || !version) return false
    const skippedVersions = await getSkippedVersions()
    if (!skippedVersions.includes(version)) {
      await setSkippedVersions([...skippedVersions, version])
    }
    return true
  })

  ipcMain.handle('update:get-skipped-versions', async (event) => {
    requireMainFrame(event)
    return getSkippedVersions()
  })

  ipcMain.handle('update:reset-skipped-versions', async (event) => {
    requireMainFrame(event)
    await setSkippedVersions([])
    return true
  })

  ipcMain.handle('update:get-auto-check', async (event) => {
    requireMainFrame(event)
    return getAutoCheckUpdates()
  })

  ipcMain.handle('update:set-auto-check', async (event, value: unknown) => {
    requireMainFrame(event)
    if (typeof value !== 'boolean') return false
    await setAutoCheckUpdates(value)
    return true
  })
}

// Schedule the boot-time check. Wait long enough that we don't compete with
// the local-engine bootstrap for renderer attention.
export function scheduleBootCheck(opts: { includePrereleases: boolean }): () => void {
  const timer = setTimeout(() => {
    void getAutoCheckUpdates()
      .then((enabled) => (enabled ? checkForUpdates({ includePrereleases: opts.includePrereleases }) : null))
      .then(notifyRendererIfActionable)
      .catch((err) => {
        console.warn('[update] boot check failed:', err instanceof Error ? err.message : err)
      })
  }, 5_000)
  timer.unref?.()
  return () => clearTimeout(timer)
}
