import { createHash } from 'node:crypto'
import { readdir, readFile, readlink, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

export async function sha256File(filePath) {
  const hash = createHash('sha256')
  const raw = await readFile(filePath)
  hash.update(raw)
  return hash.digest('hex')
}

// electron-builder removes Finder metadata. Normalize the staged payload before
// recording its identity so the manifest describes the files users receive.
export async function removeFinderMetadata(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.name === '.DS_Store' || entry.name.startsWith('._')) {
      await rm(full, { recursive: true, force: true })
    } else if (entry.isDirectory()) {
      await removeFinderMetadata(full)
    }
  }
}

async function listFilesRecursive(dir, links) {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(full, links)))
    } else if (links && entry.isSymbolicLink()) {
      links.add(full)
      files.push(full)
    } else if (entry.isFile()) {
      files.push(full)
    }
  }
  return files
}

function toPosixRelative(dir, file) {
  return path.relative(dir, file).split(path.sep).join('/')
}

/**
 * Fingerprint an entire directory tree (e.g. a PyInstaller one-dir payload)
 * so that any change to a bundled file flips the digest. The hash folds in
 * each file's POSIX-relative path *and* its bytes, walked in a deterministic
 * sorted order, so the result is stable regardless of filesystem iteration
 * order. Paths listed in `exclude` are skipped — used for sidecar files we
 * manage separately (manifest, feedback config, WinSW wrapper) that must not
 * pollute the engine identity.
 */
export async function sha256Directory(dir, { exclude = [], includeLinks = false } = {}) {
  const links = includeLinks ? new Set() : null
  const root = includeLinks ? await realpath(dir) : null
  const excluded = new Set(exclude.map((entry) => path.resolve(entry)))
  const files = (await listFilesRecursive(dir, links)).filter((file) => !excluded.has(path.resolve(file)))
  files.sort((a, b) => {
    const ra = toPosixRelative(dir, a)
    const rb = toPosixRelative(dir, b)
    if (ra < rb) return -1
    if (ra > rb) return 1
    return 0
  })

  const hash = createHash('sha256')
  let size = 0
  for (const file of files) {
    let raw
    if (links?.has(file)) {
      // Mac Python.framework links must survive a move out of the build tree.
      const target = await readlink(file)
      if (path.isAbsolute(target) || !(await realpath(file)).startsWith(root + path.sep)) {
        throw new Error(`Non-portable engine symlink: ${file}`)
      }
      hash.update('symlink\u0000')
      raw = Buffer.from(target)
    } else {
      raw = await readFile(file)
    }
    hash.update(toPosixRelative(dir, file))
    hash.update('\u0000')
    hash.update(raw)
    hash.update('\u0000')
    size += raw.length
  }
  return { sha256: hash.digest('hex'), size }
}
