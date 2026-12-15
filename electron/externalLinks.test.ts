import { describe, expect, it } from 'vitest'

import { isExternalWebUrl, urlScheme } from './externalLinks'

describe('isExternalWebUrl', () => {
  it.each([
    'https://account.mira-intelligence.com/device?code=ABCD-EFGH',
    'https://account.mira-intelligence.com/',
    'http://localhost:3000/device?code=ABCD-EFGH',
    'http://127.0.0.1:18790/api/projects/PRJ-1/artifacts/report.pdf',
    'https://docs.anthropic.com/en/api/overview',
  ])('opens %s in the browser', (url) => {
    expect(isExternalWebUrl(url)).toBe(true)
  })

  it.each([
    'file:///etc/passwd',
    'smb://evil.example/share',
    'slack://open',
    'javascript:alert(1)',
    'ms-msdt:/id PCWDiagnostic',
    'not a url',
    '',
  ])('refuses %s', (url) => {
    expect(isExternalWebUrl(url)).toBe(false)
  })
})

describe('urlScheme', () => {
  it('names only the scheme', () => {
    expect(urlScheme('file:///Users/ada/secret.txt')).toBe('file')
    expect(urlScheme('SLACK://open')).toBe('slack')
    expect(urlScheme('nonsense')).toBe('invalid')
  })
})
