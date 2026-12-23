import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/mcp', () => ({
  fetchMcpOverview: vi.fn(),
  installMcpFromCatalog: vi.fn(),
  installCustomMcp: vi.fn(),
  updateMcpServer: vi.fn(),
  uninstallMcpServer: vi.fn(),
  testMcpServer: vi.fn(),
  inspectMcpBundle: vi.fn(),
  installMcpBundle: vi.fn(),
  fetchMcpBundleJob: vi.fn(),
  discardMcpBundle: vi.fn(),
}))

import { McpPage } from './McpPage'
import {
  discardMcpBundle,
  fetchMcpBundleJob,
  inspectMcpBundle,
  installMcpBundle,
  type McpBundleJob,
  type McpBundlePlan,
  fetchMcpOverview,
  installCustomMcp,
  installMcpFromCatalog,
  testMcpServer,
  uninstallMcpServer,
  updateMcpServer,
  type McpCatalogEntry,
  type McpOverview,
  type McpServer,
  type McpTestResult,
} from '@/services/mcp'
import { useMcpStore } from '@/stores/mcpStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useAgentStore } from '@/stores/agentStore'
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

  const mr = server({ name: 'TotalSegmentatorMR', catalog_id: '', description: null, bundle: true })

  it('loads installed bundles when the local Windows service finishes starting on the same URL', async () => {
    useSettingsStore.setState({ deploymentMode: 'localBundle', localEngineOperation: 'bootstrap' })
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview({ servers: [] }))
    render(<McpPage />)
    expect(fetchMcpOverview).not.toHaveBeenCalled()
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview({ servers: [mr] }))
    act(() => useSettingsStore.setState({ localEngineOperation: null, localEnginePhase: 'ready' }))
    expect(await screen.findByRole('button', { name: mr.name })).toBeInTheDocument()
  })

  it('recovers from an unavailable engine when the connection comes back', async () => {
    vi.mocked(fetchMcpOverview).mockRejectedValueOnce(new Error('Engine offline'))
      .mockResolvedValueOnce(overview({ servers: [mr] }))
    render(<McpPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Engine offline')
    try {
      act(() => useAgentStore.setState({ connected: true }))
      expect(await screen.findByRole('button', { name: mr.name })).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    } finally {
      act(() => useAgentStore.setState({ connected: false }))
    }
  })

  it('does not hide installed bundles behind a previous search and Available filter on reopen', async () => {
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview({ servers: [mr] }))
    render(<McpPage />)
    await screen.findByRole('button', { name: mr.name })
    fireEvent.click(screen.getByRole('tab', { name: /Available/ }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'arxiv' } })
    act(() => useUiStore.getState().closeMcp())
    act(() => useUiStore.getState().openMcp())
    expect(await screen.findByRole('button', { name: mr.name })).toBeInTheDocument()
  })

  it('ignores an old empty overview arriving after the bundle was registered', async () => {
    let resolve!: (data: McpOverview) => void
    vi.mocked(fetchMcpOverview).mockReturnValueOnce(new Promise((done) => { resolve = done }))
    render(<McpPage />)
    act(() => useMcpStore.getState().adoptInstalled(overview({ servers: [mr] }), mr.name, null))
    await act(async () => resolve(overview({ servers: [] })))
    expect(screen.getByRole('button', { name: mr.name })).toBeInTheDocument()
  })

  it('keeps an existing official TotalSegmentator configuration as a single installed server', async () => {
    const name = 'TotalSegmentator'
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview({
      servers: [server({ name, catalog_id: '', command: 'totseg_mcp' })],
      catalog: [entry({ id: name, name })],
    }))
    render(<McpPage />)
    const card = await screen.findByRole('button', { name })
    expect(within(card).getByText('Ready')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /Available/ }))
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  })

  describe('TotalSegmentator package index', () => {
    const name = 'TotalSegmentator'
    const mirror = 'https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple'
    const catalog = [entry({ id: name, name, inputs: [
      { key: 'PYPI_INDEX_URL', label: { en: 'PyPI index / mirror', zh: 'PyPI 安装源 / 镜像' }, default: mirror, placeholder: mirror },
      { key: 'UV_PYTHON_INSTALL_MIRROR', label: { en: 'Python mirror', zh: 'Python 镜像' }, placeholder: 'https://mirror.example/python' },
    ] })]

    async function openInstallForm() {
      vi.mocked(fetchMcpOverview).mockResolvedValue(overview({ servers: [], catalog }))
      vi.mocked(installMcpFromCatalog).mockResolvedValue(overview({
        servers: [server({ name, catalog_id: name, command: 'uv' })], catalog,
      }))
      vi.mocked(testMcpServer).mockResolvedValue({ ok: true, tools: [], error: '' })
      render(<McpPage />)
      fireEvent.click(await screen.findByRole('button', { name }))
      return screen.getByRole('textbox', { name: 'PyPI index / mirror' })
    }

    async function submit(expected: string) {
      fireEvent.click(screen.getByRole('button', { name: 'Install and test' }))
      await waitFor(() => expect(installMcpFromCatalog).toHaveBeenCalledWith(name, { PYPI_INDEX_URL: expected }))
      const dialog = screen.getByRole('dialog', { name })
      expect(await within(dialog).findByText('Test passed')).toBeInTheDocument()
    }

    it('uses the suggested PyPI index on direct install without submitting other placeholders', async () => {
      const input = await openInstallForm()
      expect(input).toHaveAttribute('placeholder', mirror)
      expect(input).toHaveValue('')
      await submit(mirror)
    })

    it('accepts the mirror on plain Tab only and releases Tab once filled', async () => {
      const input = await openInstallForm()
      input.focus()
      expect(input).toHaveAttribute('aria-keyshortcuts', 'Tab')
      expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(true)
      expect(fireEvent.keyDown(input, { key: 'Tab', ctrlKey: true })).toBe(true)
      expect(input).toHaveValue('')
      expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(false)
      expect(input).toHaveValue(mirror)
      expect(input).not.toHaveAttribute('aria-keyshortcuts')
      expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true)
      const python = screen.getByRole('textbox', { name: 'Python mirror' })
      expect(fireEvent.keyDown(python, { key: 'Tab' })).toBe(true)
      expect(python).toHaveValue('')
      await submit(mirror)
    })

    it('leaves a custom index unchanged on Tab', async () => {
      const input = await openInstallForm()
      const custom = 'https://repo.example/simple'
      fireEvent.change(input, { target: { value: custom } })
      expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true)
      expect(input).toHaveValue(custom)
      await submit(custom)
    })

    it('honors an explicitly cleared mirror', async () => {
      const input = await openInstallForm()
      fireEvent.keyDown(input, { key: 'Tab' })
      fireEvent.change(input, { target: { value: '' } })
      await submit('')
    })
  })

  it('tests TotalSegmentator on installation and shows a failed startup instead of Ready', async () => {
    const name = 'TotalSegmentator'
    const catalog = [entry({ id: name, name })]
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview({ servers: [], catalog }))
    vi.mocked(installMcpFromCatalog).mockResolvedValue(overview({
      servers: [server({ name, catalog_id: name, command: 'uv' })], catalog,
    }))
    vi.mocked(testMcpServer).mockResolvedValue({ ok: false, tools: [], error: 'Select x64 Python' })
    render(<McpPage />)
    fireEvent.click(await screen.findByRole('button', { name }))
    fireEvent.click(screen.getByRole('button', { name: 'Install and test' }))
    expect(await screen.findByText('Select x64 Python')).toBeInTheDocument()
    expect(testMcpServer).toHaveBeenCalledExactlyOnceWith(name, expect.any(Function), expect.any(AbortSignal))
    expect(screen.queryByText('Ready')).not.toBeInTheDocument()
  })

  it('shows real progress during installation, scrolls to the latest step and clears it on retry', async () => {
    const name = 'TotalSegmentator'
    const catalog = [entry({ id: name, name })]
    const installed = server({ name, catalog_id: name, command: 'uv' })
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview({ servers: [], catalog }))
    vi.mocked(installMcpFromCatalog).mockResolvedValue(overview({ servers: [installed], catalog }))
    let finish!: (result: McpTestResult) => void
    vi.mocked(testMcpServer).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    render(<McpPage />)
    fireEvent.click(await screen.findByRole('button', { name }))
    fireEvent.click(screen.getByRole('button', { name: 'Install and test' }))
    const log = await screen.findByRole('log', { name: 'Test progress' })
    expect(log).toHaveTextContent('Waiting for MIRA Engine')
    const report = vi.mocked(testMcpServer).mock.calls[0][1]!
    Object.defineProperty(log, 'scrollHeight', { value: 280 })
    act(() => report({ stage: 'python_downloading', package: 'cpython-3.12', size: '23.8MiB' }))
    expect(log).toHaveTextContent('Downloading Python · cpython-3.12 (23.8MiB)')
    expect(log.scrollTop).toBe(280)
    act(() => report({ stage: 'downloading', package: 'torch', pending: '2' }))
    expect(screen.getByText('Downloads in progress · 2')).toBeInTheDocument()
    act(() => report({ stage: 'installed', count: '130' }))
    expect(screen.queryByText('Downloads in progress · 2')).not.toBeInTheDocument()
    expect(log).toHaveTextContent('Installed 130 packages')
    expect(screen.getByRole('button', { name: 'Testing…' })).toBeDisabled()
    finish({ ok: false, tools: [], error: 'Startup failed' })
    expect(await screen.findByText('Startup failed')).toBeInTheDocument()
    expect(log).toHaveTextContent('Installed 130 packages')
    vi.mocked(testMcpServer).mockResolvedValueOnce({ ok: true, tools: [], error: '' })
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    expect(await screen.findByText('Connected · 0 tools')).toBeInTheDocument()
    expect(screen.queryByText(/Installed 130 packages/)).not.toBeInTheDocument()
    expect(screen.queryByText('Startup failed')).not.toBeInTheDocument()
  })

  it('cancels an active test and ignores its late result after a retry', async () => {
    let finish!: (result: McpTestResult) => void
    vi.mocked(testMcpServer).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce({ ok: true, tools: [], error: '' })
    render(<McpPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Time' }))
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    const [, report, signal] = vi.mocked(testMcpServer).mock.calls[0]
    act(() => report?.({ stage: 'uv' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel test' }))
    expect(signal?.aborted).toBe(true)
    expect(screen.getByText('Test cancelled')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    await screen.findByText('Connected · 0 tools')
    await act(async () => {
      report?.({ stage: 'downloading', package: 'old-package' })
      finish({ ok: false, tools: [], error: 'old-test' })
    })
    expect(screen.getByText('Connected · 0 tools')).toBeInTheDocument()
    expect(screen.queryByText(/old-test|old-package/)).not.toBeInTheDocument()
  })

  it('discards late progress and results from a disconnected engine', async () => {
    let finish!: (result: McpTestResult) => void
    vi.mocked(testMcpServer).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    render(<McpPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Time' }))
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    const [, report, signal] = vi.mocked(testMcpServer).mock.calls[0]
    act(() => useSettingsStore.setState({ apiUrl: 'http://127.0.0.1:45678/api' }))
    await waitFor(() => expect(signal?.aborted).toBe(true))
    await act(async () => {
      report?.({ stage: 'downloading', package: 'old-package' })
      finish({ ok: false, tools: [], error: 'old-engine' })
    })
    expect(useMcpStore.getState().tests.time).toBeUndefined()
    expect(useMcpStore.getState().testLogs.time).toBeUndefined()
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
    expect(testMcpServer).not.toHaveBeenCalled()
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

  describe('bundle install', () => {
    const plan = (over: Partial<McpBundlePlan> = {}): McpBundlePlan => ({
      token: 'abcdef0123456789',
      name: 'tissue',
      entry: 'src/TISSUE_mcp.py',
      entry_candidates: ['src/TISSUE_mcp.py', 'src/helper.py'],
      python: '3.11',
      requirements: 'src/requirements.txt',
      env: { PYTHONPATH: 'src:repo/TISSUE' },
      inputs: [],
      tool_timeout: 600,
      source: 'inferred',
      skipped_entries: 3,
      ...over,
    })
    const job = (over: Partial<McpBundleJob> = {}): McpBundleJob => ({
      id: 'job1', name: 'paper', state: 'running', log: ['$ uv venv .venv'], error: '', test: null, overview: null, ...over,
    })

    beforeEach(() => {
      vi.mocked(discardMcpBundle).mockResolvedValue({ ok: true })
    })

    async function openBundleDialog() {
      render(<McpPage />)
      await screen.findByRole('button', { name: 'arXiv' })
      fireEvent.click(screen.getByRole('button', { name: '+ Install bundle' }))
      return screen.getByRole('dialog', { name: 'Install bundle' })
    }

    it('refreshes after a duplicate response and offers to open the registered bundle', async () => {
      vi.mocked(inspectMcpBundle).mockResolvedValue(plan({ name: mr.name }))
      vi.mocked(installMcpBundle).mockRejectedValue(new Error("an MCP server named 'TotalSegmentatorMR' is already installed"))
      const dialog = await openBundleDialog()
      fireEvent.change(within(dialog).getByLabelText('Or a folder or .zip path on the engine machine'), { target: { value: 'MR.zip' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Read bundle' }))
      const install = await within(dialog).findByRole('button', { name: 'Install' })
      vi.mocked(fetchMcpOverview).mockResolvedValue(overview({ servers: [mr] }))
      fireEvent.click(install)
      fireEvent.click(await within(dialog).findByRole('button', { name: 'View installed server' }))
      expect(screen.getByRole('dialog', { name: mr.name })).toBeInTheDocument()
      expect(installMcpBundle).toHaveBeenCalledTimes(1)
      expect(discardMcpBundle).toHaveBeenCalledOnce()
    })

    async function submitBundle() {
      vi.mocked(inspectMcpBundle).mockResolvedValue(plan())
      const dialog = await openBundleDialog()
      fireEvent.change(within(dialog).getByLabelText('Or a folder or .zip path on the engine machine'), { target: { value: 'paper.zip' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Read bundle' }))
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Install' }))
      return dialog
    }

    it('guards pending and running installs, restores the log and completes in the background', async () => {
      let accept!: (value: McpBundleJob) => void
      vi.mocked(installMcpBundle).mockReturnValue(new Promise((resolve) => { accept = resolve }))
      const installed = overview({ servers: [server({ name: 'paper', catalog_id: '', bundle: true })] })
      vi.mocked(fetchMcpBundleJob).mockResolvedValue(job({ state: 'succeeded', overview: installed }))
      const dialog = await submitBundle()
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
      fireEvent.click(dialog.firstElementChild!)
      expect(dialog).toBeInTheDocument()
      await act(async () => accept(job()))
      fireEvent.click(dialog.firstElementChild!)
      expect(dialog).toBeInTheDocument()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Run in background' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      act(() => useUiStore.getState().closeMcp())
      act(() => useUiStore.setState({ mcpOpen: true }))
      fireEvent.click(screen.getByRole('button', { name: 'View installation' }))
      expect(screen.getByText('$ uv venv .venv')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Run in background' }))
      vi.mocked(fetchMcpOverview).mockResolvedValue(installed)
      fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
      await waitFor(() => expect(useUiStore.getState().systemMessages.at(-1)?.severity).toBe('success'), { timeout: 3000 })
      expect(screen.getByRole('dialog', { name: 'arXiv' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'paper' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '+ Install bundle' })).toBeInTheDocument()
      expect(fetchMcpBundleJob).toHaveBeenCalledWith('job1', expect.any(AbortSignal))
      expect(installMcpBundle).toHaveBeenCalledOnce()
    })

    it('keeps a background failure and its log available after leaving the MCP page', async () => {
      vi.mocked(installMcpBundle).mockResolvedValue(job())
      vi.mocked(fetchMcpBundleJob).mockResolvedValue(job({ state: 'failed', error: 'bad wheel', log: ['install log'] }))
      await submitBundle()
      fireEvent.click(await screen.findByRole('button', { name: 'Run in background' }))
      act(() => useUiStore.getState().closeMcp())
      await waitFor(() => expect(useUiStore.getState().systemMessages.at(-1)?.severity).toBe('error'), { timeout: 3000 })
      act(() => useUiStore.setState({ mcpOpen: true }))
      fireEvent.click(screen.getByRole('button', { name: 'View installation' }))
      expect(screen.getByText('bad wheel')).toBeInTheDocument()
      expect(screen.getByText('install log')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
      expect(screen.getByRole('button', { name: 'Read bundle' })).toBeInTheDocument()
      expect(installMcpBundle).toHaveBeenCalledOnce()
    })

    it('rechecks a lost background status without submitting the bundle again', async () => {
      vi.mocked(installMcpBundle).mockResolvedValue(job())
      vi.mocked(fetchMcpBundleJob).mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(job({ state: 'failed', error: 'bad wheel' }))
      await submitBundle()
      fireEvent.click(await screen.findByRole('button', { name: 'Run in background' }))
      await screen.findByText(/Could not check installation status/, {}, { timeout: 3000 })
      fireEvent.click(screen.getByRole('button', { name: 'View installation' }))
      expect(screen.getByText(/offline/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      await screen.findByText('bad wheel', {}, { timeout: 3000 })
      expect(fetchMcpBundleJob).toHaveBeenCalledTimes(2)
      expect(installMcpBundle).toHaveBeenCalledOnce()
    })

    it('drops the background job when switching engines', async () => {
      vi.mocked(installMcpBundle).mockResolvedValue(job())
      await submitBundle()
      fireEvent.click(await screen.findByRole('button', { name: 'Run in background' }))
      act(() => useSettingsStore.setState({ apiUrl: 'http://127.0.0.1:5059/api' }))
      expect(screen.queryByRole('button', { name: 'View installation' })).toBeNull()
      expect(screen.getByRole('button', { name: '+ Install bundle' })).toBeInTheDocument()
      expect(vi.mocked(installMcpBundle).mock.calls[0][2]?.aborted).toBe(true)
    })

    it('uploads a ZIP, lets the user pick the entry, installs and opens the new server', async () => {
      vi.mocked(inspectMcpBundle).mockResolvedValue(plan())
      vi.mocked(installMcpBundle).mockResolvedValue(job())
      const installed = server({
        name: 'paper', catalog_id: '', icon: '', description: null, bundle: true,
        command: '/home/.mira/mcp/paper/.venv/bin/python', args: ['/home/.mira/mcp/paper/src/helper.py'],
      })
      vi.mocked(fetchMcpBundleJob).mockResolvedValue(job({
        state: 'succeeded',
        overview: overview({ servers: [server(), installed] }),
        test: { ok: true, tools: [{ name: 'predict', description: 'Predict genes' }], error: '' },
      }))
      const dialog = await openBundleDialog()
      const read = within(dialog).getByRole('button', { name: 'Read bundle' })
      expect(read).toBeDisabled()
      const zip = new File(['zip'], 'TISSUE-mcp.zip', { type: 'application/zip' })
      fireEvent.change(within(dialog).getByLabelText('ZIP file'), { target: { files: [zip] } })
      fireEvent.click(read)

      expect(await within(dialog).findByText(/Left out 3 bundled environment/)).toBeInTheDocument()
      expect(within(dialog).queryByText(/No requirements.txt/)).not.toBeInTheDocument()
      expect(inspectMcpBundle).toHaveBeenCalledWith(zip, expect.any(AbortSignal))
      expect(within(dialog).getByText(/Worked out from the files/)).toBeInTheDocument()
      expect(within(dialog).getByText('3.11')).toBeInTheDocument()
      expect(within(dialog).getByLabelText('Environment (KEY=value per line)')).toHaveValue('PYTHONPATH=src:repo/TISSUE')
      fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'paper' } })
      fireEvent.change(within(dialog).getByLabelText('Entry point'), { target: { value: 'src/helper.py' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Install' }))

      await waitFor(() => expect(installMcpBundle).toHaveBeenCalledWith('abcdef0123456789', {
        name: 'paper', entry: 'src/helper.py', env: { PYTHONPATH: 'src:repo/TISSUE' },
      }, expect.any(AbortSignal)))
      expect(await within(dialog).findByText(/Creating the Python environment/)).toBeInTheDocument()
      // The finished job switches the dialog to the installed server, with its tools listed.
      const serverDialog = await screen.findByRole('dialog', { name: 'paper' }, { timeout: 3000 })
      expect(within(serverDialog).getByText('predict')).toBeInTheDocument()
      expect(within(serverDialog).getByText('Connected · 1 tools')).toBeInTheDocument()
      fireEvent.click(within(serverDialog).getByRole('button', { name: 'Uninstall' }))
      expect(within(serverDialog).getByText(/also deletes its files/)).toBeInTheDocument()
    })

    it('reads an engine-side path and requires declared inputs', async () => {
      vi.mocked(inspectMcpBundle).mockResolvedValue(plan({
        entry_candidates: ['src/TISSUE_mcp.py'], source: 'manifest', skipped_entries: 0, python: '', requirements: '',
        inputs: [{ key: 'API_KEY', label: 'API key', required: true, secret: true }],
      }))
      const dialog = await openBundleDialog()
      fireEvent.change(within(dialog).getByLabelText('Or a folder or .zip path on the engine machine'), { target: { value: ' ~/b ' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Read bundle' }))
      expect(await within(dialog).findByText(/mira-mcp.json/)).toBeInTheDocument()
      expect(inspectMcpBundle).toHaveBeenCalledWith('~/b', expect.any(AbortSignal))
      expect(within(dialog).getByText('uv default')).toBeInTheDocument()
      expect(within(dialog).getByText(/No requirements.txt found/)).toBeInTheDocument()
      expect(within(dialog).queryByText(/Left out/)).not.toBeInTheDocument()
      expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
      const install = within(dialog).getByRole('button', { name: 'Install' })
      expect(install).toBeDisabled()
      fireEvent.change(within(dialog).getByLabelText('API key *'), { target: { value: 'k' } })
      expect(install).toBeEnabled()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }))
      expect(discardMcpBundle).toHaveBeenCalledWith('abcdef0123456789', expect.any(AbortSignal))
      expect(within(dialog).getByRole('button', { name: 'Read bundle' })).toBeInTheDocument()
    })

    it('shows a failed install with its log', async () => {
      vi.mocked(inspectMcpBundle).mockResolvedValue(plan())
      vi.mocked(installMcpBundle).mockResolvedValue(job())
      vi.mocked(fetchMcpBundleJob).mockResolvedValue(job({
        state: 'failed', error: "'uv pip' failed (exit 1): No matching distribution", log: ['$ uv pip install', 'No matching distribution'],
      }))
      const dialog = await openBundleDialog()
      fireEvent.change(within(dialog).getByLabelText('Or a folder or .zip path on the engine machine'), { target: { value: '/x' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Read bundle' }))
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Install' }))
      expect(await within(dialog).findByText('Install failed', {}, { timeout: 3000 })).toBeInTheDocument()
      expect(within(dialog).getByLabelText('install log')).toHaveTextContent('No matching distribution')
      expect(within(dialog).getAllByRole('alert')).toHaveLength(1)
    })

    it('shows a rejected bundle inside the dialog', async () => {
      vi.mocked(inspectMcpBundle).mockRejectedValue(new Error('no MCP server entry point found'))
      const dialog = await openBundleDialog()
      fireEvent.change(within(dialog).getByLabelText('Or a folder or .zip path on the engine machine'), { target: { value: '/x' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Read bundle' }))
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('no MCP server entry point found')
    })
  })

  it('marks remote servers as third party and says how private conversations call each kind', async () => {
    vi.mocked(fetchMcpOverview).mockResolvedValue(overview({
      servers: [
        server(),
        server({ name: 'hosted', catalog_id: '', description: null, transport: 'streamableHttp', command: '', args: [],
          url: 'https://paper2agent-tissue-mcp.hf.space/mcp' }),
        server({ name: 'tissue', catalog_id: '', description: null, command: '/m/tissue/.venv/bin/python', bundle: true }),
      ],
    }))
    render(<McpPage />)
    const hosted = await screen.findByRole('button', { name: 'hosted' })
    expect(within(hosted).getByText('Remote · third party')).toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: 'tissue' })).queryByText('Remote · third party')).not.toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: 'GitHub' })).getByText('Remote · third party')).toBeInTheDocument()

    fireEvent.click(hosted)
    let dialog = await screen.findByRole('dialog', { name: 'hosted' })
    expect(within(dialog).getByText(/goes to paper2agent-tissue-mcp\.hf\.space/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Cancel' })[0])

    fireEvent.click(screen.getByRole('button', { name: 'tissue' }))
    dialog = await screen.findByRole('dialog', { name: 'tissue' })
    expect(within(dialog).getByText(/supported sandbox.*runs offline.*regular server require approval/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Cancel' })[0])

    fireEvent.click(screen.getByRole('button', { name: 'Time' }))
    dialog = await screen.findByRole('dialog', { name: 'Time' })
    expect(within(dialog).getByText(/may still use the network/)).toBeInTheDocument()
  })

  it('surfaces load errors', async () => {
    vi.mocked(fetchMcpOverview).mockRejectedValue(new Error('MCP servers are not supported by this engine version.'))
    render(<McpPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('not supported by this engine version')
  })
})
