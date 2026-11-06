import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as mcp from '@/services/mcp'
import {
  discoverSegmentationData,
  fetchSegmentationOptions,
  fetchSegmentationRunResults,
  fetchSegmentationRunStatus,
  fetchSegmentationTaskClasses,
  planSegmentation,
  submitSegmentation,
} from './segmentationWizard'

vi.mock('@/services/mcp', () => ({
  callMcpTool: vi.fn(),
}))

function ok(structured: unknown): void {
  vi.mocked(mcp.callMcpTool).mockResolvedValue({
    ok: true,
    server: 'segmentation',
    tool: 'x',
    is_error: false,
    content: [],
    structured,
  } as never)
}

describe('segmentation wizard service', () => {
  beforeEach(() => {
    vi.mocked(mcp.callMcpTool).mockReset()
  })

  it('reads options and task classes through generic MCP tools', async () => {
    ok({ available: true, schema: [{ key: 'task' }], defaults: {}, tasks: [] })
    const options = await fetchSegmentationOptions()
    expect(mcp.callMcpTool).toHaveBeenCalledWith('segmentation', 'workflow_options', {}, 3600)
    expect(options.available).toBe(true)

    ok({ classes: { '1': 'liver' } })
    await expect(fetchSegmentationTaskClasses('total')).resolves.toEqual({ '1': 'liver' })
    expect(mcp.callMcpTool).toHaveBeenLastCalledWith(
      'segmentation',
      'task_classes',
      { task: 'total' },
      3600,
    )
  })

  it('passes the wizard payloads to discover, plan and submit', async () => {
    ok({ input: '/data', subjects: [], skipped: [], warnings: [] })
    await discoverSegmentationData({ input: '/data', project_dir: '/p', mode: 'convert', min_instances: 3 })
    expect(mcp.callMcpTool).toHaveBeenLastCalledWith(
      'segmentation',
      'discover_inputs',
      { input: '/data', project_dir: '/p', mode: 'convert', min_instances: 3 },
      3600,
    )

    ok({ run_id: 'seg-1', subject_count: 2, project_dir: '/p', input: '/data', output_root: '/out' })
    await planSegmentation({ input: '/data', options: { task: 'total' }, max_parallel: 2 })
    expect(mcp.callMcpTool).toHaveBeenLastCalledWith(
      'segmentation',
      'plan_batch',
      { input: '/data', options: { task: 'total' }, max_parallel: 2 },
      3600,
    )

    ok({ run_id: 'seg-1', subject_count: 2, project_dir: '/p', output_root: '/out' })
    await submitSegmentation({ input: '/data', options: { task: 'total' } })
    expect(mcp.callMcpTool).toHaveBeenLastCalledWith(
      'segmentation',
      'submit_batch',
      { input: '/data', options: { task: 'total' } },
      3600,
    )
  })

  it('polls run status and reads results through the same channel', async () => {
    ok({ run_id: 'seg-1', status: 'running', counts: { running: 1 } })
    await fetchSegmentationRunStatus('seg-1', '/p')
    expect(mcp.callMcpTool).toHaveBeenLastCalledWith(
      'segmentation',
      'run_status',
      { run_id: 'seg-1', project_dir: '/p' },
      3600,
    )

    ok({ run_id: 'seg-1', output_root: '/out', finished: 1, subjects: [] })
    await fetchSegmentationRunResults('seg-1', '/p')
    expect(mcp.callMcpTool).toHaveBeenLastCalledWith(
      'segmentation',
      'run_results',
      { run_id: 'seg-1', project_dir: '/p' },
      3600,
    )
  })

  it('falls back to the JSON text block and surfaces tool errors', async () => {
    vi.mocked(mcp.callMcpTool).mockResolvedValue({
      ok: true,
      server: 'segmentation',
      tool: 'task_classes',
      is_error: false,
      content: [{ type: 'text', text: '{"classes":{"2":"spleen"}}' }],
    })
    await expect(fetchSegmentationTaskClasses('total')).resolves.toEqual({ '2': 'spleen' })

    vi.mocked(mcp.callMcpTool).mockResolvedValue({
      ok: false,
      server: 'segmentation',
      tool: 'plan_batch',
      is_error: true,
      content: [],
      error: 'input not found',
    })
    await expect(planSegmentation({ input: '/missing', options: {} })).rejects.toThrow('input not found')
  })
})
