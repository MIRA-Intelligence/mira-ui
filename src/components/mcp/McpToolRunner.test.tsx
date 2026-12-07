import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { McpToolRunner } from './McpToolRunner'
import * as mcp from '@/services/mcp'
import { useSettingsStore } from '@/stores/settingsStore'

vi.mock('@/services/mcp', () => ({
  fetchMcpTools: vi.fn(),
  fetchMcpManifest: vi.fn(),
  callMcpTool: vi.fn(),
}))

describe('McpToolRunner', () => {
  beforeEach(({ task }) => {
    useSettingsStore.setState({ language: 'en', activeEngineKey: task.id })
    vi.mocked(mcp.fetchMcpManifest).mockResolvedValue({
      ok: true,
      server: 'echo',
      manifest: null,
    })
    vi.mocked(mcp.fetchMcpTools).mockResolvedValue({
      ok: true,
      server: 'echo',
      timeout: 3600,
      tools: [
        {
          name: 'add',
          description: 'Add two integers.',
          input_schema: {
            type: 'object',
            properties: {
              a: { type: 'integer', description: 'first' },
              b: { type: 'integer' },
            },
            required: ['a', 'b'],
          },
        },
      ],
    })
    vi.mocked(mcp.callMcpTool).mockResolvedValue({
      ok: true,
      server: 'echo',
      tool: 'add',
      is_error: false,
      content: [{ type: 'text', text: '5' }],
      structured: { sum: 5 },
      elapsed_ms: 12,
    })
  })

  it('renders tools from the server schema and calls the selected one', async () => {
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('add')).toBeInTheDocument())
    expect(screen.getAllByText('Add two integers.').length).toBeGreaterThan(0)

    fireEvent.change(screen.getByLabelText('a'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('b'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))

    await waitFor(() =>
      expect(mcp.callMcpTool).toHaveBeenCalledWith('echo', 'add', { a: 2, b: 3 }, 3600),
    )
    expect(await screen.findByText('5')).toBeInTheDocument()
    expect(screen.getByText('OK')).toBeInTheDocument()
  })

  it('uses the raw JSON editor when JSON mode is on', async () => {
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('add')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'JSON mode' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{"a": 7, "b": 8}' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))

    await waitFor(() =>
      expect(mcp.callMcpTool).toHaveBeenCalledWith('echo', 'add', { a: 7, b: 8 }, 3600),
    )
  })

  it('shows tool errors without throwing', async () => {
    vi.mocked(mcp.callMcpTool).mockResolvedValue({
      ok: false,
      server: 'echo',
      tool: 'add',
      is_error: true,
      content: [],
      error: 'boom',
    })
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('add')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))

    expect(await screen.findByText('Failed')).toBeInTheDocument()
    expect(screen.getAllByText('boom').length).toBeGreaterThan(0)
  })

  it('maps enum, boolean and array fields and omits untouched optionals', async () => {
    vi.mocked(mcp.fetchMcpTools).mockResolvedValue({
      ok: true,
      server: 'echo',
      timeout: 3600,
      tools: [
        {
          name: 'scan',
          description: 'Scan with options.',
          input_schema: {
            type: 'object',
            properties: {
              mode: { type: 'string', enum: ['fast', 'slow'] },
              dry_run: { type: 'boolean' },
              roi: { type: 'array', items: { type: 'string' } },
              note: { type: 'string' },
            },
            required: ['mode'],
          },
        },
      ],
    })
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByLabelText('mode')).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('mode'), { target: { value: 'slow' } })
    fireEvent.click(screen.getByLabelText('dry_run'))
    fireEvent.change(screen.getByLabelText('roi'), { target: { value: 'liver, spleen' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))

    await waitFor(() =>
      expect(mcp.callMcpTool).toHaveBeenCalledWith(
        'echo',
        'scan',
        { mode: 'slow', dry_run: true, roi: ['liver', 'spleen'] },
        3600,
      ),
    )
  })

  it('submits the nullable ROI array in the official segmentation schema and keeps Unicode paths', async () => {
    vi.mocked(mcp.fetchMcpTools).mockResolvedValue({
      ok: true, server: 'TotalSegmentator', timeout: 3600, tools: [{
        name: 'run_segmentation', description: '', input_schema: {
          type: 'object', properties: {
            input_path: { type: 'string' },
            roi_subset: { anyOf: [{ items: { type: 'string' }, type: 'array' }, { type: 'null' }], default: null },
            speed: { type: 'string', enum: ['standard', 'fast', 'fastest'] },
          }, required: ['input_path', 'speed'],
        },
      }],
    })
    render(<McpToolRunner server="TotalSegmentator" onClose={vi.fn()} />)
    fireEvent.change(await screen.findByLabelText('input_path'), { target: { value: '/数据/例一.nii.gz' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => expect(mcp.callMcpTool).toHaveBeenLastCalledWith('TotalSegmentator', 'run_segmentation', {
      input_path: '/数据/例一.nii.gz', roi_subset: null, speed: 'standard',
    }, 3600))
    fireEvent.change(screen.getByLabelText('roi_subset'), { target: { value: 'liver， spleen' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => expect(mcp.callMcpTool).toHaveBeenLastCalledWith('TotalSegmentator', 'run_segmentation', {
      input_path: '/数据/例一.nii.gz', roi_subset: ['liver', 'spleen'], speed: 'standard',
    }, 3600))
  })

  it('retains nullable enum and boolean choices, defaults and omitted values', async () => {
    vi.mocked(mcp.fetchMcpTools).mockResolvedValue({
      ok: true, server: 'server', timeout: 180, tools: [{
        name: 'configure', description: '', input_schema: {
          type: 'object', properties: {
            task: { oneOf: [{ type: 'string', enum: ['总量', '快速'] }, { type: 'null' }], default: '总量' },
            enabled: { type: ['boolean', 'null'] },
          },
        },
      }],
    })
    render(<McpToolRunner server="server" onClose={vi.fn()} />)
    const task = await screen.findByLabelText('task')
    const enabled = screen.getByLabelText('enabled')
    expect(task).toHaveValue('总量')
    expect(enabled).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => expect(mcp.callMcpTool).toHaveBeenLastCalledWith('server', 'configure', { task: '总量' }, 180))
    fireEvent.change(task, { target: { value: '快速' } })
    fireEvent.change(enabled, { target: { value: 'false' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => expect(mcp.callMcpTool).toHaveBeenLastCalledWith('server', 'configure', { task: '快速', enabled: false }, 180))
    fireEvent.change(task, { target: { value: '' } })
    fireEvent.change(enabled, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    await waitFor(() => expect(mcp.callMcpTool).toHaveBeenLastCalledWith('server', 'configure', { task: null, enabled: null }, 180))
  })

  it('keeps a long confirmed call associated with its tool when the runner is reopened', async () => {
    vi.mocked(mcp.fetchMcpTools).mockResolvedValue({
      ok: true, server: 'server', timeout: 3600, tools: [
        { name: 'list_all_tasks', description: '', input_schema: {} },
        { name: 'run_segmentation', description: '', permission: 'confirm',
          input_schema: { type: 'object', properties: { input: { type: 'string' } } } },
      ],
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    let resolve!: (value: Awaited<ReturnType<typeof mcp.callMcpTool>>) => void
    vi.mocked(mcp.callMcpTool).mockReturnValueOnce(new Promise((done) => { resolve = done }))
    const closed = vi.fn()
    const first = render(<McpToolRunner server="server" onClose={closed} />)
    fireEvent.click(await screen.findByRole('button', { name: 'run_segmentation' }))
    fireEvent.change(screen.getByLabelText('input'), { target: { value: '/数据/test.nii.gz' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(mcp.callMcpTool).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(mcp.callMcpTool).toHaveBeenCalledWith('server', 'run_segmentation', { input: '/数据/test.nii.gz' }, 3600, true)
    expect(screen.getByRole('button', { name: 'list_all_tasks' })).toBeDisabled()
    expect(screen.getByLabelText('input')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(closed).toHaveBeenCalledOnce()
    first.unmount()
    render(<McpToolRunner server="server" onClose={vi.fn()} />)
    expect(await screen.findByRole('button', { name: 'Running…' })).toBeDisabled()
    expect(await screen.findByRole('button', { name: 'list_all_tasks' })).toBeDisabled()
    expect(screen.getByLabelText('input')).toHaveValue('/数据/test.nii.gz')
    await act(async () => resolve({
      ok: true, server: 'server', tool: 'run_segmentation', is_error: false,
      content: [{ type: 'text', text: 'completed run' }],
    }))
    expect(await screen.findByText('completed run')).toBeInTheDocument()
    expect(mcp.callMcpTool).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'list_all_tasks' }))
    expect(screen.queryByText('completed run')).toBeNull()
    confirm.mockRestore()
  })

  it('rejects invalid JSON without calling the server', async () => {
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('add')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'JSON mode' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{oops' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))

    expect(
      await screen.findByText(/JSON at position|not valid JSON|Unexpected token|Expected property name/i),
    ).toBeInTheDocument()
    expect(mcp.callMcpTool).not.toHaveBeenCalled()
  })

  it('renders image content and structured output', async () => {
    vi.mocked(mcp.callMcpTool).mockResolvedValue({
      ok: true,
      server: 'echo',
      tool: 'add',
      is_error: false,
      content: [
        { type: 'image', mime_type: 'image/png', data: 'AAEC' },
        { type: 'resource_link', uri: 'file:///tmp/report.json' },
      ],
      structured: { sum: 5 },
      elapsed_ms: 3,
    })
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('add')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))

    const image = await screen.findByRole('img', { name: 'Image returned by the tool' })
    expect(image).toHaveAttribute('src', 'data:image/png;base64,AAEC')
    expect(screen.getByText('file:///tmp/report.json')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Structured result'))
    expect(screen.getByText(/"sum": 5/)).toBeInTheDocument()
  })

  it('uses manifest roles and hides non-primary fields until asked', async () => {
    vi.mocked(mcp.fetchMcpManifest).mockResolvedValue({
      ok: true,
      server: 'echo',
      manifest: {
        roles: { execute: { tool: 'add', primary_fields: ['a'] } },
        tools: {
          add: {
            label: { en: 'Add numbers' },
            description: { en: 'Manifest description.' },
          },
        },
      },
    })
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('Add numbers')).toBeInTheDocument())
    expect(screen.getByText('Primary: execute')).toBeInTheDocument()
    expect(screen.getByText('Manifest description.')).toBeInTheDocument()
    expect(screen.getByLabelText('a')).toBeInTheDocument()
    expect(screen.queryByLabelText('b')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Show all fields' }))
    expect(screen.getByLabelText('b')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Primary fields only' }))
    expect(screen.queryByLabelText('b')).toBeNull()
  })

  it('renders manifest labels in Chinese while keeping the tool name', async () => {
    useSettingsStore.setState({ language: 'zh' })
    vi.mocked(mcp.fetchMcpManifest).mockResolvedValue({
      ok: true,
      server: 'echo',
      manifest: {
        tools: {
          add: {
            label: { zh: '加法' },
            description: { zh: '把两个整数相加。' },
          },
        },
      },
    })
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('加法')).toBeInTheDocument())
    expect(screen.getByText('把两个整数相加。')).toBeInTheDocument()
    expect(screen.getByText('add')).toBeInTheDocument()
  })

  it('shows a tool-list failure instead of an empty panel', async () => {
    vi.mocked(mcp.fetchMcpTools).mockRejectedValue(new Error('server failed to start'))
    render(<McpToolRunner server="echo" onClose={vi.fn()} />)

    expect(await screen.findByText('server failed to start')).toBeInTheDocument()
    expect(screen.getByText('Pick a tool on the left')).toBeInTheDocument()
  })
})
