import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { sha256Directory } from './engine-payload-hash.mjs'

const root = process.argv[2]
if (!root) throw new Error('Pass the installed Engine payload directory')
const manifest = JSON.parse(await readFile(path.join(root, 'mira-engine.manifest.json'), 'utf8'))
const actual = await sha256Directory(root, { exclude: [
  'mira-engine.manifest.json', 'mira-engine.feedback.json', 'MiraEngineService.exe', 'MiraEngineService.xml',
].map(name => path.join(root, name)) })
if (actual.sha256 !== manifest.sha256 || actual.size !== manifest.size) {
  throw new Error(`Installed Engine differs from its manifest: ${JSON.stringify({ actual, expected: manifest.sha256, expectedSize: manifest.size })}`)
}
console.log(`Installed Engine payload verified: ${actual.sha256}`)
