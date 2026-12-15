// Pages the renderer opens in a new window (window.open, target="_blank"):
// account and device-approval pages on *.mira-intelligence.com (or the
// engine's configured account site), docs, artifacts served by the engine.
// They go to the system browser, and only when they are web pages: other
// schemes (file:, smb:, custom app protocols) can launch local programs.
export function isExternalWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

// The scheme of a refused URL, for the diagnostics log (never the URL itself,
// which may carry tokens or private paths).
export function urlScheme(url: string): string {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(url)
  return match ? match[1].toLowerCase() : 'invalid'
}
