// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { App, LaunchItems } from 'electron'
import { ENGINE_LOGIN_ITEM, EngineLoginItem } from './loginItem'

const homes: string[] = []
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function fixture(supported = true, executable = 'C:\\Users\\QA\\MIRA.exe') {
  const home = mkdtempSync(path.join(tmpdir(), 'mira-login-')); homes.push(home)
  let items: LaunchItems[] = []
  const native = {
    getLoginItemSettings: vi.fn(() => ({ openAtLogin: false, launchItems: items })),
    setLoginItemSettings: vi.fn((value: { openAtLogin: boolean; enabled: boolean }) => {
      items = value.openAtLogin ? [{ name: ENGINE_LOGIN_ITEM, scope: 'user', path: executable, args: [], enabled: value.enabled }] : []
    }),
  }
  const create = () => new EngineLoginItem({ app: native as unknown as App, supported: () => supported, executable: () => executable, userData: () => home })
  return { native, home, create, login: create(), items: (value: LaunchItems[]) => { items = value }, entry: (enabled = true): LaunchItems => ({ name: ENGINE_LOGIN_ITEM, scope: 'user', path: executable, args: [], enabled }) }
}

describe('Windows Engine login preference', () => {
  it('reads the named user item even when openAtLogin is false', () => {
    const f = fixture(); f.items([f.entry()])
    expect(f.login.get()).toEqual({ supported: true, enabled: true, blockedBySystem: false })
  })
  it('does not confuse another app, machine scope, or executable with our item', () => {
    const f = fixture(); f.items([{ ...f.entry(), name: 'Other' }, { ...f.entry(), scope: 'machine' }, { ...f.entry(), path: 'C:\\other.exe' }])
    expect(f.login.get().enabled).toBe(false)
  })
  it('preserves a Task Manager disable and explicitly re-enables it on request', () => {
    const f = fixture(); f.items([f.entry(false)])
    f.login.initialize()
    expect(f.native.setLoginItemSettings).not.toHaveBeenCalled()
    expect(f.login.get()).toEqual({ supported: true, enabled: false, blockedBySystem: true })
    expect(f.login.set(true).enabled).toBe(true)
    expect(f.native.setLoginItemSettings).toHaveBeenCalledWith({ name: ENGINE_LOGIN_ITEM, path: 'C:\\Users\\QA\\MIRA.exe', args: ['--mira-background'], openAtLogin: true, enabled: true })
  })
  it('applies the existing first-run default once and preserves a later opt-out', () => {
    const f = fixture(); f.login.initialize()
    expect(f.login.get().enabled).toBe(true)
    expect(f.login.set(false).enabled).toBe(false)
    f.create().initialize()
    expect(f.native.setLoginItemSettings).toHaveBeenCalledTimes(2)
    expect(f.login.get().enabled).toBe(false)
  })
  it('preserves an existing opt-out marker from older versions', () => {
    const f = fixture(); writeFileSync(path.join(f.home, 'login-default-applied'), '1')
    f.login.initialize()
    expect(f.native.setLoginItemSettings).not.toHaveBeenCalled()
  })
  it('does not report success when Windows ignores the requested write', () => {
    const f = fixture(); f.native.setLoginItemSettings.mockImplementation(() => {})
    expect(() => f.login.set(true)).toThrow('Windows did not apply')
    expect(f.login.get().enabled).toBe(false)
  })
  it('leaves failed first-run registration retryable', () => {
    const f = fixture(); f.native.setLoginItemSettings.mockImplementation(() => { throw Error('Denied') })
    expect(() => f.login.initialize()).toThrow('Denied')
    expect(existsSync(path.join(f.home, 'login-default-applied'))).toBe(false)
  })
  it('rejects malformed values and unsupported installations without native writes', () => {
    const f = fixture(false)
    expect(f.login.get().supported).toBe(false)
    f.login.initialize()
    expect(() => f.login.set('true')).toThrow('Invalid')
    expect(() => f.login.set(true)).toThrow('unavailable')
    expect(f.native.setLoginItemSettings).not.toHaveBeenCalled()
    expect(f.native.getLoginItemSettings).not.toHaveBeenCalled()
  })
  it('supports Electron 36 lookups under Windows paths containing spaces', () => {
    const f = fixture(true, 'C:\\Users\\QA User\\MIRA.exe')
    f.native.getLoginItemSettings.mockImplementation((...args: unknown[]) => ({
      openAtLogin: false, launchItems: (args[0] as { path: string }).path.startsWith('"') ? [f.entry()] : [],
    }))
    f.login.set(true)
    expect(f.native.setLoginItemSettings).toHaveBeenCalledWith(expect.objectContaining({ path: '"C:\\Users\\QA User\\MIRA.exe"' }))
    expect(f.login.get().enabled).toBe(true)
    expect(f.native.getLoginItemSettings).toHaveBeenLastCalledWith({ path: '"C:\\Users\\QA User\\MIRA.exe"', args: ['--mira-background'] })
  })
})
