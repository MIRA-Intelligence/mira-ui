import type { ConnectedEngine } from '@/hooks/useConnectedEngine'

export type OAuthProvider = 'openai_codex' | 'github_copilot'
export type Challenge = { flow_id: string; url: string; user_code: string; manual: boolean }
type LoginResult = { status: 'authenticated' | 'signed_out' | 'expired' | 'denied' | 'failed' |
  'cancelled' | 'invalid_callback' | 'unsupported' | 'pending' } & Partial<Challenge>

// Even a remote Engine must only be able to open the expected provider page.
export function validChallenge(provider: OAuthProvider, data: LoginResult): data is Challenge & LoginResult {
  if (data.status !== 'pending' || typeof data.flow_id !== 'string' || !data.flow_id
    || typeof data.url !== 'string' || typeof data.user_code !== 'string' || typeof data.manual !== 'boolean') return false
  try {
    const url = new URL(data.url)
    if (url.protocol !== 'https:' || url.username || url.password) return false
    if (provider === 'github_copilot') {
      return url.origin === 'https://github.com' && url.pathname === '/login/device' && !!data.user_code
    }
    return url.origin === 'https://auth.openai.com' && url.pathname === '/oauth/authorize'
      && url.searchParams.get('redirect_uri') === 'http://localhost:1455/auth/callback'
  } catch {
    return false
  }
}

export async function providerOAuth(
  engine: ConnectedEngine, provider: OAuthProvider,
  action: 'status' | 'start' | 'poll' | 'cancel' | 'callback', body?: object,
): Promise<LoginResult> {
  const base = engine.apiUrl.replace(/\/+$/, '') + '/providers/' + provider + '/oauth'
  const response = await fetch(action === 'status' ? base : base + '/' + action, {
    signal: engine.signal,
    ...(action === 'status' ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
    }),
  })
  if ([404, 405].includes(response.status)) return { status: 'unsupported' }
  if (!response.ok) throw new Error('Provider login unavailable')
  return await response.json()
}
