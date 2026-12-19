import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LiteratureSources } from './LiteratureSources'

afterEach(() => vi.restoreAllMocks())

describe('Engine literature sources', () => {
  it('adds a database, keeps the key out of subsequent edits, and confirms removal', async () => {
    let sources: { key: string; kind: string; label: string }[] = []
    const requests: [string, Record<string, string>][] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      expect(String(url)).toContain('/workflow/v1/literature/sources')
      if (init?.method) {
        const body = JSON.parse(String(init.body ?? '{}'))
        requests.push([init.method, body])
        sources = init.method === 'DELETE' ? [] : [{ key: 'custom_w', kind: body.kind, label: body.label }]
      }
      return Response.json({ sources, tools: [], changed: 'custom_w' })
    })
    render(<LiteratureSources lang="zh" />)
    fireEvent.click(screen.getByRole('button', { name: /添加文献来源/ }))
    fireEvent.change(screen.getByLabelText('检索方式'), { target: { value: 'wos' } })
    expect(screen.getByLabelText('来源名称')).toHaveValue('Web of Science')
    expect(screen.getByText('保存来源')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByText('保存来源'))
    fireEvent.click(await screen.findByText('编辑'))
    expect(screen.getByLabelText('API Key')).toHaveValue('')
    fireEvent.change(screen.getByLabelText('来源名称'), { target: { value: 'WoS' } })
    fireEvent.click(screen.getByText('保存来源'))
    expect(await screen.findByText('WoS')).toBeInTheDocument()
    expect(requests[0]).toEqual(['POST', { label: 'Web of Science', kind: 'wos', api_key: 'secret' }])
    expect(requests[1]).toEqual(['PUT', { label: 'WoS', kind: 'wos' }])
    fireEvent.click(screen.getByText('删除'))
    expect(requests).toHaveLength(2)
    fireEvent.click(screen.getByText('确认删除'))
    await waitFor(() => expect(screen.queryByText('WoS')).not.toBeInTheDocument())
    expect(requests[2][0]).toBe('DELETE')
  })

  it('offers connected MCP tools and sends only the chosen tool name', async () => {
    const calls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
      if (init?.body) calls.push(String(init.body))
      return Response.json({ sources: [], tools: [{ tool: 'mcp_library_find', server: 'library', original: 'find', field: 'q' }] })
    })
    render(<LiteratureSources lang="en" />)
    fireEvent.click(screen.getByText(/Add literature source/))
    fireEvent.change(screen.getByLabelText('Search method'), { target: { value: 'mcp' } })
    await screen.findByText('library / find (q)')
    fireEvent.change(screen.getByLabelText('Connected search tool'), { target: { value: 'mcp_library_find' } })
    fireEvent.change(screen.getByLabelText('Source name'), { target: { value: 'Library' } })
    fireEvent.click(screen.getByText('Save source'))
    await waitFor(() => expect(screen.queryByText('Save source')).not.toBeInTheDocument())
    expect(JSON.parse(calls[0])).toEqual({ label: 'Library', kind: 'mcp', tool: 'mcp_library_find' })
  })
})
