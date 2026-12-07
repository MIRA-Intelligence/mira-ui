import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { McpServersPage } from './McpServersPage'
import * as mcpService from '@/services/mcp'
import * as segmentation from '@/services/segmentationSetup'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'
import type { McpServerEntry, SegmentationSetupState } from '@/types'

/** A little more than the page's 2 s poll interval. */
const POLL_MARGIN_MS = 2200

const TOOL_DIR = '/homes/u/.mira/tools/segmentation'

/**
 * The engine ships exactly one server: it owns the whole TotalSegmentator
 * lifecycle, so the page renders one card and no upstream/batch split.
 */
function server(patch: Partial<McpServerEntry> = {}): McpServerEntry {
  return {
    name: 'segmentation',
    title: 'Segmentation',
    description: 'TotalSegmentator for this machine: install or remove the tool environment, browse tasks and classes, segment a single image, and prepare a clinical folder into units.',
    install: 'mira mcp install segmentation',
    registered: true,
    ready: true,
    entry: { command: '/toolenv/bin/python', args: [], env: { MIRA_PROJECTS_ROOT: '/tmp/ws' }, toolTimeout: 3600, enabledTools: ['*'] },
    available: true,
    version: '2.18.0',
    python: '/toolenv/bin/python',
    managed: false,
    source: 'PATH (totalseg_mcp)',
    install_plan: {
      provider: 'uv',
      commands: ['uv tool install --force TotalSegmentator[mcp] @ git+https://github.com/wasserth/TotalSegmentator.git'],
      env: {
        UV_TOOL_DIR: `${TOOL_DIR}/toolenv`,
        UV_TOOL_BIN_DIR: `${TOOL_DIR}/bin`,
        UV_PYTHON_INSTALL_DIR: `${TOOL_DIR}/python`,
        TOTALSEG_HOME_DIR: `${TOOL_DIR}/home`,
      },
      note: `uv 0.9.27 installs the vendor's git package into ${TOOL_DIR}.`,
      ready: true,
      target: TOOL_DIR,
      bin_dir: `${TOOL_DIR}/bin`,
      python: `${TOOL_DIR}/python/bin/python`,
    },
    adoptable: null,
    warnings: [],
    ...patch,
  }
}

function setupState(patch: Partial<SegmentationSetupState> = {}): SegmentationSetupState {
  return {
    status: 'idle',
    installed: false,
    venv: '/homes/u/.totalsegmentator',
    commands: ["uv tool install --force 'TotalSegmentator[mcp] @ git+https://github.com/wasserth/TotalSegmentator.git'"],
    log: '',
    ...patch,
  }
}

/** What a MIRA-managed install looks like on disk. */
function managedUsage() {
  return {
    tool_dir: TOOL_DIR,
    parts: {
      env: { path: `${TOOL_DIR}/toolenv`, bytes: 0 },
      bin: { path: `${TOOL_DIR}/bin`, bytes: 0 },
      cache: { path: `${TOOL_DIR}/home`, bytes: 0 },
      weights: { path: `${TOOL_DIR}/home/nnunet/results`, bytes: 413_470_078 },
      config: { path: `${TOOL_DIR}/home/config.json`, bytes: 512 },
    },
    env_bytes: 2.6 * 2 ** 30,
    optional_bytes: 413_470_078,
    total_bytes: 2.6 * 2 ** 30 + 413_470_078,
  }
}

/** Waits out one poll tick with the page's timers inside act(). */
async function advanceOnePoll() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, POLL_MARGIN_MS))
  })
}

/** Install/hardware controls live in the editor, not in the shared detail dialog. */
async function openBackend() {
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(await screen.findByText('Managed backend')).toBeTruthy()
}

describe('McpServersPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useSettingsStore.setState({ language: 'en' })
    useUiStore.setState({ mcpServersOpen: true })
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([server()])
    vi.spyOn(segmentation, 'fetchSetupState').mockResolvedValue(setupState())
  })

  it('renders a single card for the one bundled server', async () => {
    render(<McpServersPage />)

    expect(await screen.findByText('MCP Servers')).toBeTruthy()
    expect(screen.getAllByTestId('mcp-server-card')).toHaveLength(1)
    expect(screen.getAllByRole('heading', { name: 'Segmentation' })).toHaveLength(1)
    // the old batch card is gone: the merged server is the only one left
    expect(screen.queryByRole('heading', { name: 'Batch segmentation' })).toBeNull()
    expect(screen.getByText('available')).toBeTruthy()
    // the version lives in the summary line, not in the chip
    expect(screen.queryByText(/backend ready · TotalSegmentator/)).toBeNull()
  })

  it('paints the cards before the backend scan finishes', async () => {
    let resolveFast!: (value: McpServerEntry[]) => void
    let resolveFull!: (value: McpServerEntry[]) => void
    const fast = new Promise<McpServerEntry[]>((resolve) => {
      resolveFast = resolve
    })
    const full = new Promise<McpServerEntry[]>((resolve) => {
      resolveFull = resolve
    })
    vi.spyOn(mcpService, 'fetchMcpServers').mockImplementation((_refresh, options) =>
      options?.status === false ? fast : full,
    )

    render(<McpServersPage />)

    expect(screen.getByTestId('mcp-servers-loading')).toBeTruthy()

    await act(async () => {
      resolveFast([server({ available: false, version: null, status_pending: true })])
    })

    expect(await screen.findByText('checking backend…')).toBeTruthy()
    expect(screen.queryByTestId('mcp-servers-loading')).toBeNull()

    await act(async () => {
      resolveFull([server()])
    })

    expect(await screen.findByText('available')).toBeTruthy()
    expect(screen.queryByText('checking backend…')).toBeNull()
  })

  it('renders user-configured servers next to the bundled one', async () => {
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({ bundled: true }),
      {
        name: 'files',
        title: 'files',
        description: 'Browse DICOM and NIfTI folders',
        bundled: false,
        registered: true,
        ready: true,
        entry: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '/data'],
          env: {},
          url: '',
          headers: {},
          toolTimeout: 3600,
          enabledTools: ['*'],
        },
      },
    ])

    render(<McpServersPage />)

    const card = await screen.findByTestId('mcp-user-server-card')
    expect(within(card).getByRole('heading', { name: 'files' })).toBeTruthy()
    expect(within(card).getByText('Browse DICOM and NIfTI folders')).toBeTruthy()
    expect(within(card).getByText(/npx -y @modelcontextprotocol\/server-filesystem \/data/)).toBeTruthy()
  })

  it('uses one button size on every card', async () => {
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({ bundled: true }),
      {
        name: 'files',
        title: 'files',
        description: 'Browse DICOM and NIfTI folders',
        bundled: false,
        registered: true,
        ready: true,
        entry: { type: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/data'] },
      },
    ])

    render(<McpServersPage />)

    const bundledCard = await screen.findByTestId('mcp-server-card')
    const userCard = await screen.findByTestId('mcp-user-server-card')
    const classes = (card: HTMLElement) =>
      ['Details', 'Edit', '⋯'].map((name) => within(card).getByText(name).className)
    expect(classes(userCard)).toEqual(classes(bundledCard))
    expect(within(bundledCard).getByText('Details').className).toContain('text-[11px]')
    expect(within(bundledCard).getByText('Details').className).not.toContain('text-xs')
  })

  it('shows the same single status chip on every card', async () => {
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({ bundled: true }),
      {
        name: 'files',
        title: 'files',
        description: 'Browse DICOM and NIfTI folders',
        bundled: false,
        registered: true,
        ready: true,
        available: true,
        entry: { type: 'stdio', command: 'npx', args: ['-y', 'server-filesystem', '/data'] },
      },
    ])

    render(<McpServersPage />)

    const bundledCard = await screen.findByTestId('mcp-server-card')
    const userCard = await screen.findByTestId('mcp-user-server-card')
    expect(within(bundledCard).getByText('available')).toBeTruthy()
    expect(within(userCard).getByText('available')).toBeTruthy()
    // no version-suffixed chip just for the bundled server
    expect(screen.queryByText(/backend ready · TotalSegmentator/)).toBeNull()
  })

  it('opens one generic detail panel for any server', async () => {
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({
        bundled: false,
        name: 'files',
        title: 'files',
        description: 'Browse DICOM and NIfTI folders',
        entry: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '/data'],
          toolTimeout: 3600,
          env: { DATA_ROOT: '/data' },
        },
      }),
    ])
    vi.spyOn(mcpService, 'fetchMcpManifest').mockResolvedValue({
      ok: false,
      server: 'files',
      manifest: null,
    })
    vi.spyOn(mcpService, 'fetchMcpTools').mockResolvedValue({
      ok: true,
      server: 'files',
      tools: [
        {
          name: 'read_file',
          description: 'Read a file',
          input_schema: { type: 'object', properties: { path: { type: 'string' } } },
        },
      ],
    })

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'files' })

    fireEvent.click(screen.getByRole('button', { name: 'Details' }))

    expect(await screen.findByText('Invocation: the agent calls these tools from chat')).toBeTruthy()
    expect(await screen.findByText('read_file')).toBeTruthy()
    expect(screen.getAllByText(/npx -y @modelcontextprotocol\/server-filesystem \/data/).length).toBeGreaterThan(0)
    expect(screen.getByText('DATA_ROOT')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Debug call' }))
    expect(await screen.findByRole('heading', { name: 'Run MCP tool' })).toBeTruthy()
  })

  it('keeps the detail dialog identical for the managed server', async () => {
    render(<McpServersPage />)

    await screen.findByRole('heading', { name: 'Segmentation' })
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))

    expect(await screen.findByText('Invocation: the agent calls these tools from chat')).toBeTruthy()
    // install/hardware details belong to the editor, so the detail page is the same for every server
    expect(screen.queryByText('Managed backend')).toBeNull()
    expect(screen.queryByText('Install TotalSegmentator')).toBeNull()
  })

  it('uses localized manifest title and description when present', async () => {
    useSettingsStore.setState({ language: 'zh' })
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({
        title: 'TotalSegmentator',
        description: 'English fallback',
        title_i18n: { zh: 'TotalSegmentator', en: 'TotalSegmentator' },
        description_i18n: { zh: 'TotalSegmentator 医学影像分割 MCP。', en: 'English fallback' },
      }),
    ])

    render(<McpServersPage />)

    expect(await screen.findByRole('heading', { name: 'TotalSegmentator' })).toBeTruthy()
    expect(screen.getByText('TotalSegmentator 医学影像分割 MCP。')).toBeTruthy()
  })

  it('deletes a user server after confirmation', async () => {
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({ bundled: true }),
      {
        name: 'files',
        title: 'files',
        description: 'User-configured MCP server',
        bundled: false,
        registered: true,
        ready: true,
        entry: { type: 'stdio', command: 'npx', args: [], env: {}, url: '', headers: {}, toolTimeout: 3600 },
      },
    ])
    const remove = vi.spyOn(mcpService, 'deleteMcpServer').mockResolvedValue({ changed: true })
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(<McpServersPage />)
    const card = await screen.findByTestId('mcp-user-server-card')
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(remove).toHaveBeenCalledWith('files'))
  })

  it('adds a server through the dialog', async () => {
    const create = vi.spyOn(mcpService, 'createMcpServer').mockResolvedValue({ changed: true })

    render(<McpServersPage />)
    await screen.findByText('MCP Servers')
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'remote' } })
    fireEvent.change(screen.getByLabelText('Transport'), { target: { value: 'streamableHttp' } })
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.test/mcp' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }))

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create.mock.calls[0][0]).toMatchObject({
      name: 'remote',
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
    })
  })

  it('copies the standard mcpServers JSON', async () => {
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({ bundled: true }),
      {
        name: 'files',
        title: 'files',
        description: 'User-configured MCP server',
        bundled: false,
        registered: true,
        ready: true,
        entry: { type: 'stdio', command: 'npx', args: ['-y', 'pkg'], env: {}, url: '', headers: {}, toolTimeout: 3600 },
      },
    ])
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    render(<McpServersPage />)
    const card = await screen.findByTestId('mcp-user-server-card')
    fireEvent.click(within(card).getByRole('button', { name: 'Copy JSON' }))

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const copied = JSON.parse(String(writeText.mock.calls[0][0]))
    expect(copied.mcpServers.files.command).toBe('npx')
  })

  it('renders the capability scan of the merged server', async () => {
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({
        device: { cuda: true, mps: false, preferred: 'gpu', gpu_name: 'RTX 3090', gpu_vram_bytes: 24 * 2 ** 30, gpu_count: 1 },
        hardware: { cpu_count: 32, ram_bytes: 128 * 2 ** 30, torch: '2.6.0' },
        weights: { dir: '/w', exists: true, tasks_cached: 4, bytes: 5 * 2 ** 30 },
        license: { set: true, masked: 'aca_…90' },
        disk: { path: '/', free_bytes: 200 * 2 ** 30 },
        summary: 'TotalSegmentator 2.18.0 · device gpu (RTX 3090)',
      }),
    ])

    render(<McpServersPage />)

    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    // the GPU also shows up in the summary line, so assert on the set of matches
    expect((await screen.findAllByText(/RTX 3090/)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/32 cores/).length).toBeGreaterThan(0)
    // the engine reports RAM in bytes — the line must not fall back to "—"
    expect(screen.getAllByText(/128\.0 GB/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/5\.0 GB/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/aca_…90/).length).toBeGreaterThan(0)
  })

  it('shows where an install would land before it starts', async () => {
    render(<McpServersPage />)

    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    expect(screen.getByText('Provider: uv')).toBeTruthy()
    expect(screen.getByText(`Installs into ${TOOL_DIR}`)).toBeTruthy()
    expect(screen.getByText(/uv 0\.9\.27 installs the vendor's git package/)).toBeTruthy()
    // the redirect variables are how the user verifies nothing lands in their home root
    expect(screen.getByText(`UV_TOOL_DIR=${TOOL_DIR}/toolenv`)).toBeTruthy()
    expect(screen.getByText(`TOTALSEG_HOME_DIR=${TOOL_DIR}/home`)).toBeTruthy()
    expect(screen.getByText(/uv tool install --force TotalSegmentator\[mcp\]/)).toBeTruthy()
  })

  it('reuses the pre-MIRA weights and license when the box is ticked', async () => {
    const start = vi.spyOn(segmentation, 'startSetup').mockResolvedValue({ started: true, state: setupState({ status: 'pending' }) })
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({
        adoptable: {
          home: '/homes/u/.totalsegmentator',
          weights_dir: '/homes/u/.totalsegmentator/nnunet/results',
          datasets: ['Dataset298_…', 'Dataset925_…'],
          bytes: 413_470_078,
          has_license: true,
        },
      }),
    ])

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    const reuse = screen.getByRole('checkbox', { name: /Reuse the weights and license from \/homes\/u\/\.totalsegmentator/ })
    expect((reuse as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText(/2 datasets/)).toBeTruthy()
    expect(screen.getByText(/license configuration is copied as well/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Install TotalSegmentator' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith(false, true))

    // unticking it means "install from scratch": the download runs, nothing is copied
    start.mockClear()
    fireEvent.click(reuse)
    fireEvent.click(screen.getByRole('button', { name: 'Install TotalSegmentator' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith(false, false))
  })

  it('disables the install and explains why when the host has no uv and no pip', async () => {
    const note = 'Neither uv nor pip is available on this host, so MIRA cannot install the tool environment.'
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({ available: false, version: null, managed: undefined, install_plan: { provider: null, commands: [], env: {}, note, ready: false, target: null } }),
    ])

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    expect(screen.getByRole('button', { name: 'Install TotalSegmentator' })).toBeDisabled()
    expect(screen.getByText(note)).toBeTruthy()
  })

  it('disables the uninstall and explains when the install in use is outside MIRA', async () => {
    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })

    expect(screen.getByRole('button', { name: 'Uninstall' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Uninstall' })).toHaveAttribute(
      'title',
      'The install in use is outside MIRA (PATH (totalseg_mcp)) — MIRA can only remove its own copy.',
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('uninstalls MIRA\'s own copy and keeps the weights unless they are ticked', async () => {
    const uninstall = vi.spyOn(segmentation, 'uninstallSetup').mockResolvedValue({
      ok: true,
      removed: ['tool environment', 'commands'],
      warnings: [],
      installed: false,
      state: setupState({ status: 'idle', installed: false, removed: ['tool environment', 'commands'] }),
    })
    const fetchServers = vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({ managed: true, source: `MIRA (tool env totalsegmentator)`, usage: managedUsage(), license: { set: true, masked: 'aca_…Z' } }),
    ])

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })

    fireEvent.click(screen.getByRole('button', { name: 'Uninstall' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(`Removes 2.6 GB (environment and commands) from ${TOOL_DIR}.`)).toBeTruthy()
    expect(within(dialog).getByText('Also delete the cached model weights (0.4 GB)')).toBeTruthy()
    expect(within(dialog).getByText('Also delete the license configuration')).toBeTruthy()
    expect(within(dialog).getByRole('checkbox', { name: /cached model weights/ })).not.toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: /license configuration/ })).not.toBeChecked()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Uninstall' }))

    await waitFor(() => expect(uninstall).toHaveBeenCalledWith({ remove_weights: false, remove_license: false }))
    expect(await screen.findByText('Uninstalled — removed tool environment, commands.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    // the chips flip now instead of after the engine's 600 s cache expires
    await waitFor(() => expect(fetchServers).toHaveBeenCalledWith(true))
  })

  it('asks for the weights and the license only when they are ticked', async () => {
    const uninstall = vi.spyOn(segmentation, 'uninstallSetup').mockResolvedValue({
      ok: true,
      removed: ['tool environment', 'commands', 'model weights', 'license configuration'],
      warnings: ['the license file could not be removed'],
      installed: false,
    })
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([
      server({ managed: true, usage: managedUsage(), license: { set: true, masked: 'aca_…Z' } }),
    ])

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })

    fireEvent.click(screen.getByRole('button', { name: 'Uninstall' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /cached model weights/ }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /license configuration/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Uninstall' }))

    await waitFor(() => expect(uninstall).toHaveBeenCalledWith({ remove_weights: true, remove_license: true }))
    expect(await screen.findByText('Uninstalled — removed tool environment, commands, model weights, license configuration.')).toBeTruthy()
    // the engine's warnings are not swallowed
    expect(screen.getByText('the license file could not be removed')).toBeTruthy()
  })

  it('reports a refused uninstall with the engine\'s reason and keeps the dialog open', async () => {
    vi.spyOn(segmentation, 'uninstallSetup').mockRejectedValue(new Error('an installer is still running; cancel it first'))
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([server({ managed: true, usage: managedUsage() })])

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })

    fireEvent.click(screen.getByRole('button', { name: 'Uninstall' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Uninstall' }))

    expect(await within(dialog).findByText('an installer is still running; cancel it first')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(/^Uninstalled/)).toBeNull()
  })

  it('says why an uninstall that came back refused removed nothing', async () => {
    vi.spyOn(segmentation, 'uninstallSetup').mockResolvedValue({ ok: false, reason: 'nothing is installed', installed: false })
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([server({ managed: true, usage: managedUsage() })])

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })

    fireEvent.click(screen.getByRole('button', { name: 'Uninstall' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Uninstall' }))

    expect(await within(dialog).findByText('nothing is installed')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(/^Uninstalled/)).toBeNull()
  })

  it('starts the tool environment install and registers the server', async () => {
    const start = vi.spyOn(segmentation, 'startSetup').mockResolvedValue({ started: true, state: setupState({ status: 'pending' }) })
    const unregister = vi.spyOn(mcpService, 'unregisterMcpServer').mockResolvedValue({ changed: true })

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    fireEvent.click(screen.getByRole('button', { name: 'Install TotalSegmentator' }))
    // no pre-MIRA install to adopt, so nothing is reused
    await waitFor(() => expect(start).toHaveBeenCalledWith(false, false))
    expect(await screen.findByText('installer started — watch the progress below')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Unregister' }))
    await waitFor(() => expect(unregister).toHaveBeenCalledWith('segmentation'))
  })

  it('registers the server when it is not in the engine config yet', async () => {
    const register = vi.spyOn(mcpService, 'registerMcpServer').mockResolvedValue({ changed: true })
    vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([server({ registered: false, ready: false })])

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })

    expect(screen.getByText('not registered')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Register' }))
    await waitFor(() => expect(register).toHaveBeenCalledWith('segmentation'))
  })

  it('tests a connection and lists the tools it found', async () => {
    vi.spyOn(mcpService, 'testMcpServer').mockResolvedValue({
      name: 'segmentation',
      ok: true,
      tools: ['prepare_inputs', 'submit_batch'],
      elapsed_ms: 812,
    })

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))

    expect(await screen.findByText(/connected — 2 tools/)).toBeTruthy()
    expect(screen.getByText('submit_batch')).toBeTruthy()
  })

  it('renders the live phase, the counters and the bar width from the install progress', async () => {
    vi.spyOn(segmentation, 'fetchSetupState').mockResolvedValue(
      setupState({
        status: 'downloading',
        started_at: 1_700_000_000,
        progress: {
          phase: 'downloading',
          percent: 42.5,
          packages_total: 124,
          packages_done: 42,
          bytes_total: 2.6 * 2 ** 30,
          bytes_done: 1.4 * 2 ** 30,
          elapsed_seconds: 412.3,
          eta_seconds: 350,
        },
      }),
    )

    render(<McpServersPage />)

    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    expect(await screen.findByText('downloading')).toBeTruthy()
    expect(screen.getByText('43%')).toBeTruthy()
    expect(screen.getByText(/42\/124 packages/)).toBeTruthy()
    expect(screen.getByText(/1\.4 GB \/ 2\.6 GB/)).toBeTruthy()
    expect(screen.getByText(/elapsed 6:52/)).toBeTruthy()
    expect(screen.getByText(/about 5:50 left/)).toBeTruthy()
    expect(screen.getByTestId('mcp-install-bar').style.width).toBe('42.5%')
    expect(screen.getByRole('button', { name: 'Cancel install' })).toBeTruthy()
    // the plan is for before a run: it does not compete with the live progress
    expect(screen.queryByText('Provider: uv')).toBeNull()
  })

  it('never lets the percent walk backwards while the same install runs', async () => {
    const fetchSetup = vi.spyOn(segmentation, 'fetchSetupState').mockResolvedValue(
      setupState({ status: 'installing', started_at: 1_700_000_000, progress: { percent: 40, elapsed_seconds: 60 } }),
    )

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()
    expect(await screen.findByText('40%')).toBeTruthy()

    fetchSetup.mockResolvedValue(
      setupState({ status: 'installing', started_at: 1_700_000_000, progress: { percent: 12, elapsed_seconds: 62 } }),
    )
    await advanceOnePoll()

    expect(fetchSetup.mock.calls.length).toBeGreaterThan(1)
    expect(screen.getByText('40%')).toBeTruthy()
    expect(screen.queryByText('12%')).toBeNull()
    expect(screen.getByTestId('mcp-install-bar').style.width).toBe('40%')
  })

  it('shows the failure reason and opens the log when the install failed', async () => {
    vi.spyOn(segmentation, 'fetchSetupState').mockResolvedValue(
      setupState({
        status: 'failed',
        error: 'command failed with exit code 1: uv tool install …',
        log: 'Resolved 147 packages\nDownloading torch (2.6 GB)',
        finished_at: 1_700_000_900,
      }),
    )

    render(<McpServersPage />)

    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    expect(await screen.findByText(/command failed with exit code 1/)).toBeTruthy()
    expect(screen.getByText('Install log').closest('details')?.open).toBe(true)
    expect(screen.getByText(/Downloading torch/)).toBeTruthy()
    expect(screen.queryByTestId('mcp-install-bar')).toBeNull()
  })

  it('renders the completed state without rescanning a long-finished install', async () => {
    const fetchServers = vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([server()])
    vi.spyOn(segmentation, 'fetchSetupState').mockResolvedValue(
      setupState({ status: 'done', installed: true, version: '2.18.0', finished_at: 1_700_001_000 }),
    )

    render(<McpServersPage />)

    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    expect(await screen.findByText('100%')).toBeTruthy()
    // the version shows in the readiness chip and again on the finished bar
    expect(screen.getAllByText(/2\.18\.0/).length).toBeGreaterThan(0)
    expect(screen.getByTestId('mcp-install-bar').style.width).toBe('100%')
    // Reopening the page must use the cached scan, not pay for another one.
    await waitFor(() => expect(fetchServers).toHaveBeenCalled())
    expect(fetchServers.mock.calls.filter(([refresh]) => refresh === true)).toHaveLength(0)
  })

  it('rescans once when an install finished just now', async () => {
    const fetchServers = vi.spyOn(mcpService, 'fetchMcpServers').mockResolvedValue([server()])
    vi.spyOn(segmentation, 'fetchSetupState').mockResolvedValue(
      setupState({
        status: 'done',
        installed: true,
        version: '2.18.0',
        finished_at: Date.now() / 1000 - 5,
      }),
    )

    render(<McpServersPage />)

    await waitFor(() => expect(fetchServers).toHaveBeenCalledWith(true))
    await advanceOnePoll()
    expect(fetchServers.mock.calls.filter(([refresh]) => refresh === true)).toHaveLength(1)
  })

  it('reports why an install did not start instead of claiming success', async () => {
    vi.spyOn(segmentation, 'startSetup').mockResolvedValue({
      started: false,
      reason: 'TotalSegmentator is already installed',
      state: setupState({ status: 'idle', installed: true }),
    })

    render(<McpServersPage />)
    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    fireEvent.click(screen.getByRole('button', { name: 'Install TotalSegmentator' }))

    const banner = await screen.findByText(/installer not started/)
    expect(banner.textContent).toContain('TotalSegmentator is already installed')
    expect(screen.queryByText(/installer started — watch/)).toBeNull()
  })

  it('drops counters the engine does not know instead of printing null', async () => {
    vi.spyOn(segmentation, 'fetchSetupState').mockResolvedValue(
      setupState({
        status: 'installing',
        progress: {
          phase: 'installing',
          percent: null,
          packages_total: null,
          packages_done: null,
          bytes_total: null,
          bytes_done: null,
          elapsed_seconds: null,
          eta_seconds: null,
        },
      }),
    )

    const { container } = render(<McpServersPage />)

    await screen.findByRole('heading', { name: 'Segmentation' })
    await openBackend()

    expect(await screen.findByText('installing')).toBeTruthy()
    expect(container.textContent).not.toMatch(/null|NaN|undefined|Infinity/)
    // an unknown percent falls back to the indeterminate bar
    expect(screen.queryByTestId('mcp-install-bar')).toBeNull()
  })
})
