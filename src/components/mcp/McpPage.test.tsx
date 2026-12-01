import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/mcp', () => ({
  fetchMcpOverview: vi.fn(),
  installMcpFromCatalog: vi.fn(),
  installCustomMcp: vi.fn(),
  updateMcpServer: vi.fn(),
  uninstallMcpServer: vi.fn(),
  testMcpServer: vi.fn(),
}))

import { McpPage } from './McpPage'
import {
  fetchMcpOverview,
  installCustomMcp,
  installMcpFromCatalog,
  testMcpServer,
  uninstallMcpServer,
  updateMcpServer,
  type McpCatalogEntry,
  type McpOverview,
  type McpServer,
} from '@/services/mcp'
import { useMcpStore } from '@/stores/mcpStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'

const initialMcp = useMcpStore.getState()
const initialUi = useUiStore.getState()
const initialSettings = useSettingsStore.getState()

function entry(over: Partial<McpCatalogEntry> = {}): McpCatalogEntry {
  return {
    id: 'arxiv',
    name: 'arXiv',
    author: 'blazickjp',
    category: 'research',
    icon: '📄',
    homepage: 'https://github.com/blazickjp/arxiv-mcp-server',
    description: { en: 'Search arXiv papers.', zh: '检索 arXiv 论文。' },
    transport: 'stdio',
    requires: ['uvx'],
    missing: [],
    inputs: [],
    ...over,
  }
}

function server(over: Partial<McpServer> = {}): McpServer {
  return {
    name: 'time',
    catalog_id: 'time',
    icon: '🕒',
    description: { en: 'Current time.', zh: '当前时间。' },
    homepage: '',
    enabled: true,
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-time'],
    url: '',
    env_keys: [],
    header_keys: [],
    tool_timeout: 30,
    enabled_tools: ['*'],
    status: { state: 'idle', tools: [], error: '' },
    ...over,
  }
}

function overview(over: Partial<McpOverview> = {}): McpOverview {
  return {
    servers: [server()],
    catalog: [
      entry(),
      entry({ id: 'time', name: 'Time', category: 'utility', icon: '🕒' }),
      entry({
        id: 'github', name: 'GitHub', author: 'GitHub', category: 'developer', icon: '🐙', transport: 'http', requires: [],
        inputs: [{ key: 'GITHUB_TOKEN', label: { en: 'GitHub token', zh: 'GitHub 令牌' }, required: true, secret: true }],
      }),
      entry({ id: 'memory', name: 'Memory', category: 'knowledge', requires: ['npx'], missing: ['npx'] }),
    ],
    locked: false,
    ...over,
  }
}

describe('McpPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useMcpStore.setState(initialMcp, true)
    useUiStore.setState({ ...initialUi, mcpOpen: true }, true)
    useSettingsStore.setState({ ...initialSettings, language: 'en' }, true)
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview())
  })

  it('shows installed and installable servers as a grid of cards', async () => {
    render(<McpPage />)
    expect(await screen.findByRole('button', { name: 'arXiv' })).toBeInTheDocument()
    // The installed catalog entry appears once, as installed, not again as installable.
    const time = screen.getByRole('button', { name: 'Time' })
    expect(within(time).getByText('Ready')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Time' })).toHaveLength(1)
    expect(within(screen.getByRole('button', { name: 'Memory' })).getByText('Needs npx')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: /Installed/ }))
    expect(screen.queryByRole('button', { name: 'arXiv' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Time' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: /All/ }))
    fireEvent.change(screen.getByLabelText('Search MCP servers'), { target: { value: 'github' } })
    expect(screen.getByRole('button', { name: 'GitHub' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'arXiv' })).not.toBeInTheDocument()
  })

  it('installs a catalog entry once its required inputs are filled', async () => {
    vi.mocked(installMcpFromCatalog).mockResolvedValue(
      overview({ servers: [server(), server({ name: 'github', catalog_id: 'github', icon: '🐙', transport: 'streamableHttp', header_keys: ['Authorization'] })] }),
    )
    render(<McpPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'GitHub' }))
    const dialog = screen.getByRole('dialog', { name: 'GitHub' })
    const install = within(dialog).getByRole('button', { name: 'Install' })
    expect(install).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('GitHub token *'), { target: { value: 'tok' } })
    fireEvent.click(install)

    await waitFor(() => expect(installMcpFromCatalog).toHaveBeenCalledWith('github', { GITHUB_TOKEN: 'tok' }))
    // The dialog switches to the installed server.
    expect(await within(screen.getByRole('dialog', { name: 'GitHub' })).findByText('Authorization')).toBeInTheDocument()
  })

  it('tests, disables and uninstalls an installed server', async () => {
    vi.mocked(testMcpServer).mockResolvedValue({ ok: true, tools: [{ name: 'get_current_time', description: 'Now' }], error: '' })
    vi.mocked(updateMcpServer).mockResolvedValue(
      overview({ servers: [server({ enabled: false, status: { state: 'disabled', tools: [], error: '' } })] }),
    )
    vi.mocked(uninstallMcpServer).mockResolvedValue(overview({ servers: [] }))
    render(<McpPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Time' }))
    const dialog = screen.getByRole('dialog', { name: 'Time' })
    expect(within(dialog).getByText('uvx mcp-server-time')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Test connection' }))
    expect(await within(dialog).findByText('Connected · 1 tools')).toBeInTheDocument()
    expect(within(dialog).getByText('get_current_time')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('switch'))
    await waitFor(() => expect(updateMcpServer).toHaveBeenCalledWith('time', { enabled: false }))
    expect(await within(dialog).findByText('Disabled')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Uninstall' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm uninstall' }))
    await waitFor(() => expect(uninstallMcpServer).toHaveBeenCalledWith('time'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('shows a failed test and a failed connection', async () => {
    vi.mocked(fetchMcpOverview).mockResolvedValue(
      overview({ servers: [server({ status: { state: 'failed', tools: [], error: 'FileNotFoundError: uvx' } })] }),
    )
    vi.mocked(testMcpServer).mockResolvedValue({ ok: false, tools: [], error: 'no answer within 120s' })
    render(<McpPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Time' }))
    const dialog = screen.getByRole('dialog', { name: 'Time' })
    expect(within(dialog).getByText('FileNotFoundError: uvx')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test connection' }))
    expect(await within(dialog).findByText('no answer within 120s')).toBeInTheDocument()
  })

  it('adds a custom stdio server', async () => {
    vi.mocked(installCustomMcp).mockResolvedValue(
      overview({ servers: [server(), server({ name: 'paper', catalog_id: '', icon: '', description: null, command: 'python', args: ['-m', 'paper_mcp'], env_keys: ['KEY'] })] }),
    )
    render(<McpPage />)
    await screen.findByRole('button', { name: 'arXiv' })
    fireEvent.click(screen.getByRole('button', { name: '+ Add custom' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'paper' } })
    fireEvent.change(within(dialog).getByLabelText('Command'), { target: { value: 'python' } })
    fireEvent.change(within(dialog).getByLabelText('Arguments (one per line)'), { target: { value: '-m\npaper_mcp\n' } })
    fireEvent.change(within(dialog).getByLabelText('Environment (KEY=value per line)'), { target: { value: 'KEY=a=b' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }))
    await waitFor(() => expect(installCustomMcp).toHaveBeenCalledWith('paper', {
      command: 'python',
      args: ['-m', 'paper_mcp'],
      env: { KEY: 'a=b' },
    }))
    expect(await screen.findByRole('dialog', { name: 'paper' })).toBeInTheDocument()
  })

  it('disables changes when the host policy locks MCP', async () => {
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview({ locked: true }))
    render(<McpPage />)
    expect(await screen.findByText(/turned off by your administrator/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ Add custom' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    expect(within(screen.getByRole('dialog', { name: 'arXiv' })).getByRole('button', { name: 'Install' })).toBeDisabled()
  })

  it('shows a loading state instead of empty counts until the overview arrives', async () => {
    let resolve: (value: McpOverview) => void = () => {}
    vi.mocked(fetchMcpOverview).mockReturnValue(new Promise((r) => { resolve = r }))
    render(<McpPage />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'All' })).toHaveTextContent(/^All$/)
    expect(screen.queryByText('No MCP servers match.')).not.toBeInTheDocument()

    resolve(overview())
    expect(await screen.findByRole('button', { name: 'arXiv' })).toBeInTheDocument()
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument()
  })

  it('shows an install error inside the open dialog, not behind it', async () => {
    vi.mocked(installCustomMcp).mockRejectedValue(new Error("an MCP server named 'time' is already installed"))
    render(<McpPage />)
    await screen.findByRole('button', { name: 'arXiv' })
    fireEvent.click(screen.getByRole('button', { name: '+ Add custom' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'time' } })
    fireEvent.change(within(dialog).getByLabelText('Command'), { target: { value: 'python' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already installed')
    expect(screen.getAllByRole('alert')).toHaveLength(1)

    // Closing the dialog and opening another starts clean.
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Cancel' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('surfaces load errors', async () => {
    vi.mocked(fetchMcpOverview).mockRejectedValue(new Error('MCP servers are not supported by this engine version.'))
    render(<McpPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('not supported by this engine version')
  })
})
