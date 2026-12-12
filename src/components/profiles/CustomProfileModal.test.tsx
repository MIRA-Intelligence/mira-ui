import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
    useProjectStore.setState({ appMode: 'normal', selectedTaskId: null, agentProfile: 'research' })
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
