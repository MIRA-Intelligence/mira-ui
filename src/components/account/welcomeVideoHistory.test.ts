import { afterEach, expect, it, vi } from 'vitest'
import { installLocalStorage } from '@/test/localStorage'
import { hasSeenWelcome, rememberWelcome } from './welcomeVideoHistory'

const key = 'mira.welcomeVideoSeen'
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('migrates a legacy view on a direct upgrade without consuming the new tag', () => {
  const storage = installLocalStorage()
  storage.set(key, '1')
  expect(hasSeenWelcome('v0.8.0')).toBe(false)
  expect(storage.get(key)).toBe('{"v0.7.0":true}')
  rememberWelcome('v0.8.0')
  expect(hasSeenWelcome('v0.7.0')).toBe(true)
  expect(hasSeenWelcome('v0.8.0')).toBe(true)
  expect(hasSeenWelcome('v0.9.0')).toBe(false)
})

it.each(['bad json', 'null', '[]', '{"v0.7.0":"false"}'])('recovers from invalid history %s', raw => {
  installLocalStorage().set(key, raw)
  expect(hasSeenWelcome('v0.7.0')).toBe(false)
  rememberWelcome('v0.7.0')
  expect(hasSeenWelcome('v0.7.0')).toBe(true)
})

it('still honors the original flag if storage is read-only', () => {
  installLocalStorage().set(key, '1')
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('read-only') })
  expect(hasSeenWelcome('v0.7.0')).toBe(true)
  expect(() => rememberWelcome('v0.8.0')).not.toThrow()
})
