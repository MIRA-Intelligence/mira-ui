import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { sha256Directory, sha256File } from './engine-payload-hash.mjs'
const require = createRequire(import.meta.url)
const asar = require('@electron/asar')
const root = path.resolve('release-bundle/win-unpacked')
const app = path.join(root, 'resources/app.asar')
const pkg = JSON.parse(asar.extractFile(app, 'package.json'))
const expected = process.env.MIRA_UI_BUNDLE_VERSION
if (!expected || pkg.version !== expected || pkg.main !== 'dist-electron/main.js') throw Error('Wrong app version or entrypoint')
const main = asar.extractFile(app, 'dist-electron/main.js').toString()
if (!main.includes('Backspace') || !main.includes('voice-key-state.node')) throw Error('Global voice fixes missing')
const entries = asar.listPackage(app).map(p => p.replaceAll('\\', '/'))
if (entries.some(p => p.includes('test-launcher') || p.includes('voice-test.wav'))) throw Error('Test harness leaked into package')
const renderer = entries.filter(p => p.startsWith('/dist/assets/') && p.endsWith('.js')).map(p => asar.extractFile(app, path.normalize(p.slice(1))).toString())
if (!renderer.some(s => s.includes('F8'))) throw Error('Foreground F8 shortcut missing')
function verifyX64(file) {
  const b = fs.readFileSync(file)
  if (b.toString('ascii', 0, 2) !== 'MZ' || b.readUInt16LE(b.readUInt32LE(0x3c) + 4) !== 0x8664) throw Error('Not x64 PE: ' + file)
}
const engine = path.join(root, 'resources/bundled-engine/win32/mira-engine')
const native = path.join(root, 'resources/app.asar.unpacked/dist-electron/native/voice-key-state.node')
for (const p of [path.join(root, 'MIRA.exe'), path.join(engine, 'mira-engine.exe'), path.join(engine, 'MiraEngineService.exe'), native]) verifyX64(p)
const nativeModule = require(native)
if (nativeModule.allowed() !== true || typeof nativeModule.held(0) !== 'boolean') throw Error('Native global shortcut module failed to load')
const manifest = JSON.parse(fs.readFileSync(path.join(engine, 'mira-engine.manifest.json')))
const exclude = ['mira-engine.manifest.json', 'mira-engine.feedback.json', 'MiraEngineService.exe', 'MiraEngineService.xml'].map(f => path.join(engine, f))
const payload = await sha256Directory(engine, { exclude })
const original = await sha256Directory(path.resolve('engine-src/dist/mira-engine'))
if (payload.sha256 !== manifest.sha256 || payload.size !== manifest.size || original.sha256 !== payload.sha256 || manifest.uiBundleVersion !== expected) throw Error('Engine payload mismatch: ' + JSON.stringify({ payload, original, manifestSha256: manifest.sha256, manifestSize: manifest.size, manifestVersion: manifest.uiBundleVersion, expected }))
const installer = path.resolve(`release-bundle/MIRA-bundle-${expected}-win-x64-setup.exe`)
const sha256 = await sha256File(installer)
const gitSha = cwd => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
const report = {
  version: expected, target: 'win32-x64', uiGitSha: gitSha('.'), engineGitSha: gitSha('engine-src'),
  runUrl: `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
  installer: path.basename(installer), installerSha256: sha256, installerBytes: fs.statSync(installer).size,
  engineManifest: manifest,
  checks: { appVersion: true, normalEntrypoint: true, globalVoiceCancellationFix: true, foregroundF8: true, nativeModuleLoad: true, x64Payloads: true, engineManifestAndSourceMatch: true, testHarnessAbsent: true },
}
fs.writeFileSync(installer + '.build.json', JSON.stringify(report, null, 2) + '\n')
fs.writeFileSync(installer + '.sha256', `${sha256}  ${path.basename(installer)}\n`)
console.log(JSON.stringify(report, null, 2))
