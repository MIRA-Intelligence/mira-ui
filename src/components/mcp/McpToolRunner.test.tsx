import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { McpToolRunner } from './McpToolRunner'
import * as mcp from '@/services/mcp'
import { useSettingsStore } from '@/stores/settingsStore'

vi.mock('@/services/mcp', () => ({
  fetchMcpTools: vi.fn(),
  callMcpTool: vi.fn(),
}))

describe('McpToolRunner', () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: 'en' })
    vi.mocked(mcp.fetchMcpTools).mockResolvedValue({
      ok: true,
      server: 'echo',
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
      expect(mcp.callMcpTool).toHaveBeenCalledWith('echo', 'add', { a: 2, b: 3 }),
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

    await waitFor(() => expect(mcp.callMcpTool).toHaveBeenCalledWith('echo', 'add', { a: 7, b: 8 }))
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
})
