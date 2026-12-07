import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ServerEditorDialog,
  draftFromEntry,
  draftPayload,
  emptyServerDraft,
  type ServerDraft,
} from './ServerEditorDialog'
import * as mcpService from '@/services/mcp'
import { useSettingsStore } from '@/stores/settingsStore'

vi.mock('@/services/mcp', () => ({ fetchMcpTools: vi.fn() }))

const TOOLS = [
  { name: 'submit_batch', description: 'Run a batch', input_schema: {}, annotations: { destructiveHint: true } },
  { name: 'list_tasks', description: 'List tasks', input_schema: {}, annotations: {} },
]

describe('ServerEditorDialog tool policy', () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: 'en' })
    vi.mocked(mcpService.fetchMcpTools).mockReset()
    vi.mocked(mcpService.fetchMcpTools).mockResolvedValue({ ok: true, server: 'segmentation', tools: TOOLS })
  })

  it('preserves hidden credentials and an empty allowlist across edits', () => {
    const stored = { env_keys: ['KEEP', 'ROTATE', 'REMOVE'], header_keys: [] }
    const draft = draftFromEntry('echo', { ...stored, command: 'echo', enabled_tools: [] })
    expect(draft.allTools).toBe(false)
    draft.env = [['KEEP', ''], ['ROTATE', 'new']]
    expect(draftPayload(draft, stored).env).toEqual({ ROTATE: 'new', REMOVE: null })
  })

  it('loads tools and saves per-tool enablement and policy', async () => {
    const onSave = vi.fn()
    const initial = draftFromEntry('segmentation', {
      command: 'python',
      permission: 'auto',
      enabledTools: ['*'],
      permissionOverrides: { submit_batch: 'confirm' },
    })

    render(
      <ServerEditorDialog
        mode="edit"
        initial={initial}
        busy={false}
        error={null}
        onCancel={() => {}}
        onSave={onSave}
      />,
    )

    await screen.findByTestId('mcp-tool-row-submit_batch')
    expect(mcpService.fetchMcpTools).toHaveBeenCalledWith('segmentation', true)
    expect(screen.getByLabelText('submit_batch permission')).toHaveValue('confirm')

    fireEvent.click(screen.getByLabelText('list_tasks'))
    fireEvent.change(screen.getByLabelText('submit_batch permission'), { target: { value: 'auto' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const saved = onSave.mock.calls[0][0] as ServerDraft
    expect(saved.allTools).toBe(false)
    expect(saved.enabledTools.split('\n')).toEqual(['submit_batch'])
    expect(saved.toolPermissions).toEqual({ submit_batch: 'auto' })

    const payload = draftPayload(saved)
    expect(payload.enabled_tools).toEqual(['submit_batch'])
    expect(payload.permission_overrides).toEqual({ submit_batch: 'auto' })
  })

  it('falls back to the manual tool field when the server cannot be listed', async () => {
    vi.mocked(mcpService.fetchMcpTools).mockRejectedValue(new Error('not running'))
    const initial = draftFromEntry('files', { command: 'npx', enabledTools: ['read_file'] })

    render(
      <ServerEditorDialog
        mode="edit"
        initial={initial}
        busy={false}
        error={null}
        onCancel={() => {}}
        onSave={() => {}}
      />,
    )

    await waitFor(() =>
      expect(screen.getByLabelText('Enabled tools')).toHaveValue('read_file'),
    )
  })

  it('locks engine-managed connection fields for bundled servers', async () => {
    const initial = draftFromEntry('segmentation', {
      command: 'python',
      args: ['-m', 'mira_mcps.segmentation'],
      env: { TOTALSEG_HOME_DIR: '/tools/home' },
    })

    render(
      <ServerEditorDialog
        mode="edit"
        initial={initial}
        bundled
        busy={false}
        error={null}
        onCancel={() => {}}
        onSave={() => {}}
      />,
    )

    await screen.findByTestId('mcp-tool-row-submit_batch')
    expect(screen.getByLabelText('Transport')).toBeDisabled()
    expect(screen.getByLabelText('Command')).toBeDisabled()
    expect(screen.getByLabelText('Arguments (one per line)')).toBeDisabled()
    expect(screen.getByLabelText('Description')).toBeDisabled()
    expect(screen.getByText(/The connection and launch command are managed by the engine/)).toBeTruthy()
    expect(screen.getAllByLabelText('Variable')[0]).not.toBeDisabled()
  })

  it('treats unchecking every tool as none, not as all', async () => {
    const onSave = vi.fn()
    const initial = draftFromEntry('segmentation', { command: 'python', enabledTools: ['*'] })

    render(
      <ServerEditorDialog
        mode="edit"
        initial={initial}
        busy={false}
        error={null}
        onCancel={() => {}}
        onSave={onSave}
      />,
    )

    await screen.findByTestId('mcp-tool-row-submit_batch')
    fireEvent.click(screen.getByLabelText('submit_batch'))
    fireEvent.click(screen.getByLabelText('list_tasks'))
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const saved = onSave.mock.calls[0][0] as ServerDraft
    expect(saved.allTools).toBe(false)
    expect(draftPayload(saved).enabled_tools).toEqual([])
  })

  it('shows the manual field in add mode and does not call the list endpoint', () => {
    render(
      <ServerEditorDialog
        mode="add"
        initial={emptyServerDraft()}
        busy={false}
        error={null}
        onCancel={() => {}}
        onSave={() => {}}
      />,
    )

    expect(screen.getByLabelText('Enabled tools')).toBeTruthy()
    expect(mcpService.fetchMcpTools).not.toHaveBeenCalled()
  })

  it('parses camelCase overrides from the engine entry', () => {
    const draft = draftFromEntry('files', {
      permissionOverrides: { read_file: 'blocked', write_file: 'confirm' },
    })
    expect(draft.toolPermissions).toEqual({ read_file: 'blocked', write_file: 'confirm' })
    expect(draftPayload(draft).permission_overrides).toEqual({
      read_file: 'blocked',
      write_file: 'confirm',
    })
  })

  it('round-trips the server description', async () => {
    const onSave = vi.fn()
    const draft = draftFromEntry('files', {
      command: 'npx',
      description: 'Browse DICOM and NIfTI folders',
    })

    render(
      <ServerEditorDialog
        mode="add"
        initial={draft}
        busy={false}
        error={null}
        onCancel={() => {}}
        onSave={onSave}
      />,
    )

    const field = screen.getByLabelText('Description')
    expect(field).toHaveValue('Browse DICOM and NIfTI folders')
    fireEvent.change(field, { target: { value: 'NIfTI browser' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const saved = onSave.mock.calls[0][0] as ServerDraft
    expect(draftPayload(saved).description).toBe('NIfTI browser')
  })
})
