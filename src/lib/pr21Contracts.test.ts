import { describe, expect, it } from 'vitest'
import compatibility from '../../compatibility.json'
import { DEFAULT_INSTALL_SPEC } from '../../electron/remoteSsh'
import { isRememberablePath } from '../../electron/rememberablePath'
import { diagnosticLevelFor, diagnosticRoute, sanitizeDiagnosticEvent } from './diagnosticPrivacy'

describe('PR-21 cross-repo contracts & diagnostic alignment', () => {
  it('derives Remote-SSH DEFAULT_INSTALL_SPEC from compatibility.json min_agent_for_ui', () => {
    expect(DEFAULT_INSTALL_SPEC).toBe(`mira-engine>=${compatibility.min_agent_for_ui}`)
  })

  it('preserves static engine API segments while redacting dynamic identifiers', () => {
    expect(diagnosticRoute('/api/workflow/v1/projects/PRJ-secret-42/runs/run-abc')).toBe(
      '/api/workflow/v1/projects/:id/runs/:id',
    )
    expect(diagnosticRoute('/api/mcp/bundles/jobs/job-999')).toBe('/api/mcp/bundles/jobs/:id')
    expect(diagnosticRoute('/api/knowledge/kb-patient-1/sources/src-2')).toBe('/api/knowledge/:id/sources/:id')
    expect(diagnosticRoute('/api/sandbox/allowlist')).toBe('/api/sandbox/allowlist')
    expect(diagnosticRoute('/api/mesh/status')).toBe('/api/mesh/status')
    expect(diagnosticRoute('/api/chats/chat-private/turns')).toBe('/api/chats/:id/turns')
  })

  it('retains SSH diagnostic metadata and classifies failure/retry levels accurately', () => {
    const record = sanitizeDiagnosticEvent({
      event: 'remote_ssh.mira_found',
      level: diagnosticLevelFor('remote_ssh.mira_found', { source: 'launcher', ok: true }),
      fields: { source: 'launcher', ok: true, kind: 'password', retry: false, secret_path: '/Users/me/secret' },
    })
    expect(record?.level).toBe('INFO')
    expect(record?.fields).toEqual({ source: 'launcher', ok: true, kind: 'password', retry: false })

    expect(diagnosticLevelFor('remote_ssh.failed', { code: 'auth_failed' })).toBe('ERROR')
    expect(diagnosticLevelFor('remote_ssh.install', { phase: 'failed' })).toBe('ERROR')
    expect(diagnosticLevelFor('remote_ssh.tunnel_exited', { phase: 'reconnecting' })).toBe('WARNING')
    expect(diagnosticLevelFor('remote_ssh.prompt', { kind: 'password', retry: true })).toBe('WARNING')
  })

  it('validates rememberable remote paths via lightweight module', () => {
    expect(isRememberablePath('/home/alice/.mira/bin/mira')).toBe(true)
    expect(isRememberablePath('relative/mira')).toBe(false)
    expect(isRememberablePath('/bad\npath')).toBe(false)
  })
})
