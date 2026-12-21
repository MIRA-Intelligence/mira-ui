import { execFileSync } from 'node:child_process'
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { sha256File } from './engine-payload-hash.mjs'

export function macEngineAsset(arch) {
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`Unsupported macOS architecture: ${arch}`)
  return `mira-engine-macos-${arch === 'x64' ? 'x86_64' : arch}-onedir.tar.gz`
}

// Use a fresh directory: a failed download must never select a previous Engine.
export async function downloadMacEngine(repo, tag, arch, stage, run = execFileSync) {
  const asset = macEngineAsset(arch)
  const dir = await mkdtemp(path.join(tmpdir(), 'mira-mac-engine-'))
  try {
    console.log(`Downloading ${repo}@${tag}/${asset}`)
    run('gh', [
      'release', 'download', tag, '--repo', repo, '--dir', dir,
      '--pattern', asset, '--pattern', 'SHA256SUMS.txt',
    ], { stdio: 'inherit' })
    const archive = path.join(dir, asset)
    const sums = await readFile(path.join(dir, 'SHA256SUMS.txt'), 'utf8')
    const matches = sums.split(/\r?\n/).filter(line => line.endsWith(`  ${asset}`))
    if (matches.length !== 1 || matches[0] !== `${await sha256File(archive)}  ${asset}`) {
      throw new Error(`Missing, ambiguous or invalid SHA256 for ${asset}`)
    }
    run('tar', ['-xzf', archive, '-C', dir, 'mira-engine'], { stdio: 'inherit' })
    const root = path.join(dir, 'mira-engine')
    if (!(await lstat(root)).isDirectory() || !(await lstat(path.join(root, '_internal'))).isDirectory()) {
      throw new Error('Invalid macOS onedir archive')
    }
    for (const file of ['mira-engine', '_internal/uv']) {
      const binary = path.join(root, file)
      const stat = await lstat(binary)
      if (!stat.isFile() || !(stat.mode & 0o111)) throw new Error(`Missing executable: ${file}`)
      run('lipo', [binary, '-verify_arch', arch === 'x64' ? 'x86_64' : arch])
    }
    await stage(root)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
