import { afterEach, describe, expect, it } from 'vitest'
import { adoptLocalEndpoint, localApiUrl, localWsUrl } from './localEndpoint'

describe('local endpoint', () => {
  afterEach(() => { adoptLocalEndpoint('http://127.0.0.1:18790/health') })
  it('switches both HTTP and WS without accepting cross-origin credentials', () => {
    adoptLocalEndpoint('http://127.0.0.1:44019/health')
    expect(localApiUrl()).toBe('http://127.0.0.1:44019/api')
    expect(localWsUrl()).toBe('ws://127.0.0.1:44019/ws')
    for (const url of [
      'https://127.0.0.1:44019/health', 'http://localhost:44019/health',
      'http://127.0.0.1:44019@elsewhere.test/health', 'http://me@127.0.0.1:44019/health',
      'http://127.0.0.1:44019/health?url=elsewhere', 'http://127.0.0.1:44019/health#fragment',
    ]) expect(() => adoptLocalEndpoint(url)).toThrow()
    expect(localApiUrl()).toBe('http://127.0.0.1:44019/api')
  })
})
