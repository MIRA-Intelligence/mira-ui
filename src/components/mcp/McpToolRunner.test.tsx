import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  beforeEach(() => {
    useSettingsStore.setState({ language: 'en' })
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
