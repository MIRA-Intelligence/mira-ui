// The renderer may only adopt loopback endpoints returned by the trusted main process.
let origin = 'http://127.0.0.1:18790'
export function localOrigin() { return origin }
export function localApiUrl() { return origin + '/api' }
export function localWsUrl() { return origin.replace('http:', 'ws:') + '/ws' }

export function adoptLocalEndpoint(health: string) {
  const url = new URL(health)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password ||
      url.pathname !== '/health' || url.search || url.hash) throw new Error('Invalid local engine endpoint')
  origin = url.origin
  return { apiUrl: localApiUrl(), wsUrl: localWsUrl() }
}
