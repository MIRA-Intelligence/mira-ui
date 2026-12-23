import { execFileSync } from 'node:child_process'
import { mkdirSync, copyFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export function buildVoiceNative() {
  if (!['darwin', 'win32'].includes(process.platform)) return
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const output = path.join(root, 'dist-electron', 'native')
  mkdirSync(output, { recursive: true })
  if (process.platform === 'win32') {
    const require = createRequire(import.meta.url)
    const electronVersion = require('electron/package.json').version
    const nativeRoot = path.join(root, 'electron', 'native')
    execFileSync(process.execPath, [require.resolve('node-gyp/bin/node-gyp.js'), 'rebuild',
      `--target=${electronVersion}`, '--dist-url=https://electronjs.org/headers'], { cwd: nativeRoot, stdio: 'inherit' })
    copyFileSync(path.join(nativeRoot, 'build', 'Release', 'voice-key-state.node'), path.join(output, 'voice-key-state.node'))
    return
  }
  execFileSync('/usr/bin/clang++', ['-std=c++17', '-shared',
    '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=11.0',
    '-DNAPI_VERSION=8', '-DNODE_GYP_MODULE_NAME=mira_voice_keys', '-undefined', 'dynamic_lookup',
    '-I', path.join(root, 'node_modules', 'node-api-headers', 'include'),
    '-framework', 'ApplicationServices', '-framework', 'Carbon', path.join(root, 'electron', 'native', 'voice-key-state.cc'),
    '-o', path.join(output, 'voice-key-state.node')], { stdio: 'inherit' })
  // Node-API is ABI stable. Build both desktop Mac architectures for packaging.
  execFileSync('/usr/bin/clang++', ['-std=c++17', '-shared', '-fobjc-arc', '-fblocks',
    '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=11.0',
    '-DNAPI_VERSION=8', '-DNODE_GYP_MODULE_NAME=mira_voice_fn', '-undefined', 'dynamic_lookup',
    '-I', path.join(root, 'node_modules', 'node-api-headers', 'include'),
    '-framework', 'Cocoa', path.join(root, 'electron', 'native', 'voice-fn.mm'),
    '-o', path.join(output, 'voice-fn.node')], { stdio: 'inherit' })
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildVoiceNative()
