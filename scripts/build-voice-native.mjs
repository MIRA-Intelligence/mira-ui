import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export function buildVoiceNative() {
  if (process.platform !== 'darwin') return
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const output = path.join(root, 'dist-electron', 'native')
  mkdirSync(output, { recursive: true })
  // Node-API is ABI stable. Build both desktop Mac architectures for packaging.
  execFileSync('/usr/bin/clang++', ['-std=c++17', '-shared', '-fobjc-arc', '-fblocks',
    '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=11.0',
    '-DNAPI_VERSION=8', '-DNODE_GYP_MODULE_NAME=mira_voice_fn', '-undefined', 'dynamic_lookup',
    '-I', path.join(root, 'node_modules', 'node-api-headers', 'include'),
    '-framework', 'Cocoa', path.join(root, 'electron', 'native', 'voice-fn.mm'),
    '-o', path.join(output, 'voice-fn.node')], { stdio: 'inherit' })
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildVoiceNative()
