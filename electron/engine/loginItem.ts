import type { App } from 'electron'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { EngineLoginSettings } from '../../src/types/engineLogin'

export const ENGINE_LOGIN_ITEM = 'MIRA.UserDesktop'
export const ENGINE_BACKGROUND_ARGS = ['--mira-background']

type Dependencies = {
  app: Pick<App, 'getLoginItemSettings' | 'setLoginItemSettings'>
  supported: () => boolean
  executable: () => string
  userData: () => string
}

/** Windows owns the preference; do not keep a second copy in renderer storage. */
export class EngineLoginItem {
  constructor(private readonly deps: Dependencies) {}

  private entry() {
    const executable = this.deps.executable()
    const normalize = (value: string) => path.win32.normalize(value.replace(/^"|"$/g, '')).toLowerCase()
    const find = (query: string) => this.deps.app.getLoginItemSettings({
      path: query, args: ENGINE_BACKGROUND_ARGS,
    }).launchItems.find(item => item.name === ENGINE_LOGIN_ITEM && item.scope === 'user'
      && normalize(item.path) === normalize(executable))
    // Electron 36 parses an unquoted lookup path as a command line. Retry a
    // quoted lookup for Windows user names containing spaces (Electron #54364).
    return find(executable) ?? (/\s/.test(executable) ? find(`"${executable}"`) : undefined)
  }

  get(): EngineLoginSettings {
    if (!this.deps.supported()) return { supported: false, enabled: false, blockedBySystem: false }
    const entry = this.entry()
    return { supported: true, enabled: entry?.enabled === true, blockedBySystem: entry?.enabled === false }
  }

  initialize() {
    if (!this.deps.supported()) return
    const flag = path.join(this.deps.userData(), 'login-default-applied')
    if (existsSync(flag)) return
    // Preserve an existing Windows choice, including Task Manager disabling it.
    if (!this.entry()) this.write(true)
    writeFileSync(flag, '1')
  }

  set(enabled: unknown): EngineLoginSettings {
    if (typeof enabled !== 'boolean') throw new TypeError('Invalid engine login setting')
    if (!this.deps.supported()) throw new Error('Engine login startup is unavailable')
    this.write(enabled)
    // A user choice must survive initialization and subsequent app launches.
    writeFileSync(path.join(this.deps.userData(), 'login-default-applied'), '1')
    const actual = this.get()
    if (actual.enabled !== enabled) throw new Error('Windows did not apply the engine login setting')
    return actual
  }

  private write(enabled: boolean) {
    const executable = this.deps.executable()
    // Electron 36 writes this path verbatim to Run; quote it so Windows does not
    // split a user/install directory containing spaces into executable + args.
    const launchPath = /\s/.test(executable) ? `"${executable}"` : executable
    this.deps.app.setLoginItemSettings({
      name: ENGINE_LOGIN_ITEM, path: launchPath, args: ENGINE_BACKGROUND_ARGS,
      openAtLogin: enabled, enabled,
    })
  }
}
