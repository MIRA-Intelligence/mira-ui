import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')

function walkSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full))
    } else if (
      /\.(ts|tsx)$/.test(entry.name)
      && !entry.name.includes('.test.')
      && !entry.name.endsWith('.d.ts')
    ) {
      out.push(full)
    }
  }
  return out
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

describe('Wave 5 UI code-quality CI gates', () => {
  it('forbids bare use*Store() whole-store subscriptions in src/', () => {
    const offenders: string[] = []
    for (const file of walkSourceFiles(path.join(ROOT, 'src'))) {
      const cleaned = stripComments(readFileSync(file, 'utf8'))
      const matches = cleaned.match(/\buse[A-Z]\w*Store\(\s*\)/g)
      if (matches?.length) {
        offenders.push(`${path.relative(ROOT, file)}: ${matches.join(', ')}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps en and zh i18n dictionaries in strict key and placeholder parity', () => {
    const src = readFileSync(path.join(ROOT, 'src/i18n/index.ts'), 'utf8')
    const enStart = src.indexOf('  en: {')
    const zhStart = src.indexOf('  zh: {')
    const endIdx = src.indexOf('} as const')
    expect(enStart).toBeGreaterThan(-1)
    expect(zhStart).toBeGreaterThan(enStart)
    expect(endIdx).toBeGreaterThan(zhStart)

    const extract = (block: string) => {
      const map = new Map<string, string>()
      const re = /^\s{4}([A-Za-z0-9_]+):\s*(?:(["'`])((?:\\.|(?!\2)[\s\S])*?)\2|\n\s+(["'`])((?:\\.|(?!\4)[\s\S])*?)\4)/gm
      let m: RegExpExecArray | null
      while ((m = re.exec(block)) !== null) {
        map.set(m[1], m[3] ?? m[5] ?? '')
      }
      return map
    }

    const en = extract(src.slice(enStart, zhStart))
    const zh = extract(src.slice(zhStart, endIdx))
    expect(en.size).toBeGreaterThan(100)

    const onlyEn = [...en.keys()].filter((k) => !zh.has(k))
    const onlyZh = [...zh.keys()].filter((k) => !en.has(k))
    expect(onlyEn).toEqual([])
    expect(onlyZh).toEqual([])

    const placeholders = (text: string) =>
      [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(',')

    const diffs: string[] = []
    for (const [key, enVal] of en) {
      const zhVal = zh.get(key) ?? ''
      if (placeholders(enVal) !== placeholders(zhVal)) {
        diffs.push(`${key}: en={${placeholders(enVal)}} vs zh={${placeholders(zhVal)}}`)
      }
    }
    expect(diffs).toEqual([])
  })

  it('prevents placeholder invite links in feedback code and keeps appState decoupled from remoteSsh', () => {
    const feedbackSvc = readFileSync(path.join(ROOT, 'src/services/feedback/index.ts'), 'utf8')
    expect(feedbackSvc).not.toContain('PLACEHOLDER')

    const appState = readFileSync(path.join(ROOT, 'electron/appState.ts'), 'utf8')
    expect(appState).not.toMatch(/from ['"]\.\/remoteSsh['"]/)
  })
})
