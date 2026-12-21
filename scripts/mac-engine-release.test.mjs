import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sha256File } from './engine-payload-hash.mjs'
import { downloadMacEngine, macEngineAsset } from './mac-engine-release.mjs'

describe.skipIf(process.platform === 'win32')('macOS desktop Engine release', () => {
  const repo = 'MIRA-Intelligence/mira'
  const tag = 'v0.6.2rc1'
  const asset = macEngineAsset('x64')
  let dir, archive, digest
  const stage = vi.fn()
  const run = vi.fn()

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mac-bundle-test-'))
    const root = path.join(dir, 'mira-engine')
    mkdirSync(path.join(root, '_internal'), { recursive: true })
    for (const file of ['mira-engine', '_internal/uv']) {
      writeFileSync(path.join(root, file), 'fixture', { mode: 0o755 })
    }
    symlinkSync('uv', path.join(root, '_internal/link'))
    archive = path.join(dir, asset)
    execFileSync('tar', ['-czf', archive, '-C', dir, 'mira-engine'])
    digest = await sha256File(archive)
    run.mockImplementation((cmd, args, opts) => {
      if (cmd === 'gh') {
        const target = args[args.indexOf('--dir') + 1]
        expect(args).toEqual(['release', 'download', tag, '--repo', repo, '--dir', target,
          '--pattern', asset, '--pattern', 'SHA256SUMS.txt'])
        copyFileSync(archive, path.join(target, asset))
        writeFileSync(path.join(target, 'SHA256SUMS.txt'), `${digest}  ${asset}\n`)
      } else if (cmd !== 'lipo') return execFileSync(cmd, args, opts)
    })
  })

  afterEach(() => {
    run.mockReset()
    rmSync(dir, { recursive: true, force: true })
  })

  it('selects the native archive and preserves framework links', async () => {
    expect(macEngineAsset('arm64')).toBe('mira-engine-macos-arm64-onedir.tar.gz')
    expect(asset).toBe('mira-engine-macos-x86_64-onedir.tar.gz')
    await downloadMacEngine(repo, tag, 'x64', root => {
      expect(readlinkSync(path.join(root, '_internal/link'))).toBe('uv')
    }, run)
    expect(run).toHaveBeenCalledWith('lipo', [expect.stringMatching(/\/uv$/), '-verify_arch', 'x86_64'])
    expect(run).toHaveBeenCalledWith('lipo', [expect.stringMatching(/\/mira-engine$/), '-verify_arch', 'x86_64'])
  })

  it('rejects the wrong native architecture before staging', async () => {
    const realRun = run.getMockImplementation()
    run.mockImplementation((cmd, ...args) => {
      if (cmd === 'lipo') throw new Error('wrong architecture')
      return realRun(cmd, ...args)
    })
    await expect(downloadMacEngine(repo, tag, 'x64', stage, run)).rejects.toThrow('wrong architecture')
    expect(stage).not.toHaveBeenCalled()
  })

  it('rejects a corrupt download before extraction', async () => {
    writeFileSync(archive, 'truncated')
    await expect(downloadMacEngine(repo, tag, 'x64', stage, run)).rejects.toThrow(/SHA256/)
    expect(stage).not.toHaveBeenCalled()
  })

  it('rejects an ambiguous checksum', async () => {
    digest += `  ${asset}\n${digest}`
    await expect(downloadMacEngine(repo, tag, 'x64', stage, run)).rejects.toThrow(/SHA256/)
    expect(stage).not.toHaveBeenCalled()
  })

  it('fails when the pinned archive is unavailable', async () => {
    run.mockImplementationOnce(() => { throw new Error('asset unavailable') })
    await expect(downloadMacEngine(repo, tag, 'x64', stage, run)).rejects.toThrow('asset unavailable')
    expect(stage).not.toHaveBeenCalled()
  })
})
