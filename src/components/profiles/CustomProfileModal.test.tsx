import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PipelineProgress } from '@/components/pipeline/PipelineProgress'
import { useProjectStore } from '@/stores/projectStore'
import { useChatStore } from '@/stores/chatStore'
import { useAgentStore } from '@/stores/agentStore'
import { useProfilesStore } from '@/stores/profilesStore'
import { useSettingsStore } from '@/stores/settingsStore'

describe('Unified Profile switcher & Custom AGENTS.md modal', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      language: 'zh',
      apiUrl: 'http://127.0.0.1:18890/api',
    })
    useAgentStore.setState({ connected: true, streamingBySession: {} })
    useProjectStore.setState({ appMode: 'normal', tasks: [], selectedTaskId: null, agentProfile: 'research' })
    useChatStore.setState({
      workspaceKey: '/tmp/ws',
      chats: [{ id: 'chat-prof-1', title: 'Chat 1', createdAt: 1, updatedAt: 1 }],
      activeChatId: 'chat-prof-1',
    })
    useProfilesStore.setState({
      customProfiles: [],
      loaded: false,
      supported: true,
      modalOpen: false,
      editingSlug: null,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('brings the full profile bar + `+` button to Quick Chat and creates/activates a custom AGENTS.md profile', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/profiles') && method === 'GET') {
        return new Response(
          JSON.stringify({
            builtin: ['engineer', 'research', 'team'],
            custom: [],
            templates: { zh: '# 自定义模板\n- 遵循规则', en: '# Template' },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/profiles') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; description?: string; content: string }
        return new Response(
          JSON.stringify({
            profile: {
              id: 'custom:rad-review',
              slug: 'rad-review',
              name: body.name,
              description: body.description ?? '',
              content: body.content,
              path: '/Users/test/.mira/profiles/rad-review/AGENTS.md',
              created_at: '2026-12-12T00:00:00Z',
              updated_at: '2026-12-12T00:00:00Z',
            },
          }),
          { status: 201 },
        )
      }
      return new Response('{}', { status: 200 })
    })

    render(<PipelineProgress />)

    // Built-in profiles (Engineer / Research / Team) + '+' button are visible in Quick Chat mode.
    const switcher = screen.getByTestId('agent-profile-switcher')
    expect(switcher).toHaveTextContent('工程')
    expect(switcher).toHaveTextContent('科研')
    expect(switcher).toHaveTextContent('团队')

    // Click '+' to open the custom AGENTS.md modal.
    fireEvent.click(screen.getByTestId('add-custom-profile-btn'))
    expect(await screen.findByTestId('custom-profile-modal')).toBeTruthy()

    const nameInput = screen.getByTestId('custom-profile-name-input')
    const contentInput = screen.getByTestId('custom-profile-content-input')
    fireEvent.change(nameInput, { target: { value: '放射科审稿' } })
    fireEvent.change(contentInput, { target: { value: '# 放射科审稿\n检查统计学假设与外部验证集。' } })
    await act(async () => useProfilesStore.getState().load())
    expect(nameInput).toHaveValue('放射科审稿')
    expect(contentInput).toHaveValue('# 放射科审稿\n检查统计学假设与外部验证集。')
    const description = screen.getByTestId('custom-profile-description-input')
    fireEvent.change(description, { target: { value: '    ' } })
    expect(screen.getByTestId('custom-profile-save-btn')).toBeDisabled()
    fireEvent.change(description, { target: { value: '审核医学影像论文' } })
    fireEvent.click(screen.getByTestId('custom-profile-save-btn'))

    await waitFor(() => {
      expect(screen.queryByTestId('custom-profile-modal')).toBeNull()
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18890/api/profiles',
      expect.objectContaining({ method: 'POST' }),
    )
    // Newly created custom profile appears in the switcher and is activated on the active chat!
    expect(screen.getByRole('button', { name: '放射科审稿' })).toHaveAttribute('aria-pressed', 'true')
    expect(useChatStore.getState().chats[0].agentProfile).toBe('custom:rad-review')
  })

  it('does not treat a fast create as a full profile list or reset other threads while the list is pending', async () => {
    const existing = { id: 'custom:existing', slug: 'existing', name: 'Existing' }
    const created = { id: 'custom:new', slug: 'new', name: 'New' }
    useChatStore.setState({ chats: [
      ...useChatStore.getState().chats,
      { id: 'chat-other', title: 'Other', createdAt: 1, updatedAt: 1, agentProfile: 'custom:existing' },
    ] })
    let finish!: (response: Response) => void
    const first = new Promise<Response>((resolve) => { finish = resolve })
    const request = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(first)
      .mockImplementation(async (_, init) => init?.method === 'POST'
        ? Response.json({ profile: created })
        : Response.json({ custom: [existing, created] }))
    render(<PipelineProgress />)
    fireEvent.click(screen.getByTestId('add-custom-profile-btn'))
    fireEvent.change(screen.getByTestId('custom-profile-name-input'), { target: { value: 'New' } })
    fireEvent.change(screen.getByTestId('custom-profile-description-input'), { target: { value: 'Review' } })
    fireEvent.click(screen.getByTestId('custom-profile-save-btn'))
    await waitFor(() => expect(screen.queryByTestId('custom-profile-modal')).toBeNull())
    await act(async () => finish(Response.json({ custom: [existing] })))
    expect(request).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('button', { name: 'Existing' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'New' })).toHaveAttribute('aria-pressed', 'true')
    expect(useChatStore.getState().chats.map((chat) => chat.agentProfile)).toEqual(['custom:new', 'custom:existing'])
  })

  it('falls back only for unavailable custom profiles on an older engine, leaving built-ins usable', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 404 }))
    useSettingsStore.setState({ language: 'en' })
    useChatStore.setState({ chats: [
      { id: 'chat-prof-1', title: 'Chat 1', createdAt: 1, updatedAt: 1, agentProfile: 'custom:gone' },
      { id: 'chat-prof-2', title: 'Chat 2', createdAt: 2, updatedAt: 2, agentProfile: 'team' },
    ] })
    render(<PipelineProgress />)
    await waitFor(() => expect(useProfilesStore.getState().supported).toBe(false))
    expect(useChatStore.getState().chats.map((chat) => chat.agentProfile)).toEqual(['research', 'team'])
    expect(screen.getByRole('button', { name: 'Research' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByTestId('add-custom-profile-btn'))
    expect(screen.getByTestId('custom-profile-modal')).toHaveTextContent('does not support custom profiles')
    expect(screen.queryByTestId('custom-profile-save-btn')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Team' }))
    expect(useChatStore.getState().chats[0].agentProfile).toBe('team')
  })

  it('ignores a late profile list from the previous engine and preserves the selection on a transient failure', async () => {
    let finish!: (response: Response) => void
    const first = new Promise<Response>((resolve) => { finish = resolve })
    const request = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(first)
      .mockImplementation(async () => new Response('', { status: 503 }))
    render(<PipelineProgress />)
    act(() => useSettingsStore.setState({ apiUrl: 'https://second.example/api' }))
    expect(request).toHaveBeenCalledWith('https://second.example/api/profiles')
    act(() => useChatStore.getState().setChatProfile('chat-prof-1', 'custom:second'))
    await act(async () => finish(Response.json({ custom: [{ id: 'custom:first', slug: 'first', name: 'Other engine' }] })))
    expect(screen.queryByText('Other engine')).toBeNull()
    expect(useChatStore.getState().chats[0].agentProfile).toBe('custom:second')
  })

  it('saves and deletes a project profile, persisting research and clearing only matching threads', async () => {
    const profile = { id: 'custom:review', slug: 'review', name: 'Review', description: '', content: '# Review' }
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).endsWith('/profiles')) return Response.json({ custom: [profile] })
      if (init?.method === 'DELETE') return Response.json({ ok: true, id: profile.id })
      return Response.json(JSON.parse(String(init?.body)))
    })
    useSettingsStore.setState({ language: 'en' })
    useProjectStore.setState({ appMode: 'project', selectedTaskId: 'PRJ-1' })
    useChatStore.setState({ chats: [
      { id: 'chat-prof-1', title: 'Chat 1', createdAt: 1, updatedAt: 1, agentProfile: 'team' },
      { id: 'chat-prof-2', title: 'Chat 2', createdAt: 2, updatedAt: 2, agentProfile: 'custom:review' },
    ] })
    render(<PipelineProgress />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }))
    expect(useProjectStore.getState().agentProfile).toBe('custom:review')
    fireEvent.click(screen.getByRole('button', { name: 'Edit custom AGENTS.md: Review' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
    await waitFor(() => expect(screen.queryByTestId('custom-profile-modal')).toBeNull())
    expect(useProjectStore.getState().agentProfile).toBe('research')
    expect(useChatStore.getState().chats.map((chat) => chat.agentProfile)).toEqual(['team', 'research'])
    expect(request.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([url, init]) => [
      String(url), JSON.parse(String(init?.body)).agent_profile,
    ])).toEqual([
      ['http://127.0.0.1:18890/api/projects/PRJ-1/meta', 'custom:review'],
      ['http://127.0.0.1:18890/api/projects/PRJ-1/meta', 'research'],
    ])
  })

  it('supports editing, previewing, and deleting an active custom profile with fallback to research', async () => {
    const existing = {
      id: 'custom:rad-review' as const,
      slug: 'rad-review',
      name: '放射科审稿',
      description: '旧说明',
      content: '# 审稿清单\n- 检查样本量',
      path: '/Users/test/.mira/profiles/rad-review/AGENTS.md',
      created_at: '2026-12-12T00:00:00Z',
      updated_at: '2026-12-12T00:00:00Z',
    }
    useProfilesStore.setState({ customProfiles: [existing], loaded: true, supported: true })
    useChatStore.setState({
      workspaceKey: '/tmp/ws',
      chats: [{ id: 'chat-prof-1', title: 'Chat 1', createdAt: 1, updatedAt: 1, agentProfile: 'custom:rad-review' }],
      activeChatId: 'chat-prof-1',
    })

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/profiles') && method === 'GET') {
        return new Response(
          JSON.stringify({ builtin: ['engineer', 'research', 'team'], custom: [existing], templates: { zh: '#', en: '#' } }),
          { status: 200 },
        )
      }
      if (url.endsWith('/profiles/rad-review') && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; content: string }
        return new Response(
          JSON.stringify({ profile: { ...existing, name: body.name, content: body.content } }),
          { status: 200 },
        )
      }
      if (url.endsWith('/profiles/rad-review') && method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true, id: 'custom:rad-review' }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })

    render(<PipelineProgress />)

    // Open editor via the edit icon on the custom profile pill.
    fireEvent.click(screen.getByRole('button', { name: /编辑自定义 AGENTS\.md: 放射科审稿/ }))
    expect(await screen.findByTestId('custom-profile-modal')).toBeTruthy()

    // Switch to Preview tab and verify Markdown renders.
    fireEvent.click(screen.getByRole('button', { name: '预览' }))
    expect(screen.getByText('审稿清单')).toBeInTheDocument()

    // Switch back to Edit, update name, and save.
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByTestId('custom-profile-name-input'), { target: { value: '放射科审稿 v2' } })
    fireEvent.click(screen.getByTestId('custom-profile-save-btn'))

    await waitFor(() => expect(screen.queryByTestId('custom-profile-modal')).toBeNull())
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18890/api/profiles/rad-review',
      expect.objectContaining({ method: 'PUT' }),
    )
    expect(screen.getByRole('button', { name: '放射科审稿 v2' })).toBeInTheDocument()

    // Reopen editor and delete the active profile -> falls back to research.
    fireEvent.click(screen.getByRole('button', { name: /编辑自定义 AGENTS\.md: 放射科审稿 v2/ }))
    fireEvent.click(await screen.findByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))

    await waitFor(() => expect(screen.queryByTestId('custom-profile-modal')).toBeNull())
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:18890/api/profiles/rad-review',
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(useChatStore.getState().chats[0].agentProfile).toBe('research')
  })
})
