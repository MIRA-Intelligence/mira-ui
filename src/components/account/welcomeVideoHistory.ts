// Change this only when replacing the bundled video, independently of the app version.
export const WELCOME_VIDEO_TAG: string = 'v0.7.0'
const key = 'mira.welcomeVideoSeen'

function save(history: Record<string, unknown>) {
  try { localStorage.setItem(key, JSON.stringify(history)) } catch { /* Storage can be disabled. */ }
}

function read(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(key)
    if (raw === '1') {
      // The old boolean referred only to the original video, even on a later upgrade.
      const original = { 'v0.7.0': true }
      save(original)
      return original
    }
    const history = raw && JSON.parse(raw)
    if (history && typeof history === 'object' && !Array.isArray(history)) return history
  } catch { /* Missing or malformed history leaves the intro available. */ }
  return {}
}

export function hasSeenWelcome(tag = WELCOME_VIDEO_TAG) {
  return read()[tag] === true
}

export function rememberWelcome(tag = WELCOME_VIDEO_TAG) {
  const history = read()
  if (history[tag] !== true) save({ ...history, [tag]: true })
}
