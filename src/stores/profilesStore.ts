import { create } from 'zustand'
import { isCustomAgentProfile } from '@/types'
import {
  createCustomProfile,
  deleteCustomProfile,
  fetchProfiles,
  updateCustomProfile,
  type CustomProfile,
  type SaveCustomProfileInput,
} from '@/services/profiles'

const FALLBACK_TEMPLATES = {
  zh: `# 自定义 Agent 行为规范（AGENTS.md）

## 角色定位
你是一位专注、严谨的智能助手，请遵循以下工作规范响应用户请求。

## 核心原则
1. **先结论后细节**：优先给出清晰结论或可执行方案，再展开推理过程与依据。
2. **严谨核验**：涉及代码、数据或事实时，先查阅实际文件与输出，不凭空臆测。
3. **简洁结构化**：善用列表、表格和代码块组织回复，避免冗余套话。
`,
  en: `# Custom Agent Instructions (AGENTS.md)

## Role
You are a focused, rigorous assistant following the guidelines below for every turn.

## Core Principles
1. **Answer first**: Lead with the direct answer or actionable plan, then supporting details.
2. **Verify before claiming**: Inspect real files, logs, or outputs instead of guessing.
3. **Stay concise and structured**: Prefer clear headings, bullets, and minimal diffs.
`,
}

interface ProfilesState {
  customProfiles: CustomProfile[]
  templates: { zh: string; en: string }
  loaded: boolean
  supported: boolean
  supportsAutoProfiles: boolean
  sessionAuto: boolean
  builtinDescriptions: Record<string, string>
  modalOpen: boolean
  editingSlug: string | null

  load: (signal?: AbortSignal) => Promise<void>
  reset: () => void
  openCreateModal: () => void
  openEditModal: (slug: string) => void
  closeModal: () => void
  saveProfile: (input: SaveCustomProfileInput, editingSlug?: string | null) => Promise<CustomProfile>
  removeProfile: (slug: string) => Promise<void>
}

let engineGeneration = 0
let listRevision = 0

const initialState = {
  customProfiles: [],
  templates: FALLBACK_TEMPLATES,
  loaded: false,
  supported: true,
  supportsAutoProfiles: true,
  sessionAuto: false,
  builtinDescriptions: {},
  modalOpen: false,
  editingSlug: null,
}

export const useProfilesStore = create<ProfilesState>((set, get) => ({
  ...initialState,
  reset: () => {
    engineGeneration++
    listRevision++
    set(initialState)
  },

  load: async (signal) => {
    const revision = ++listRevision
    try {
      const payload = await fetchProfiles()
      // A reconnect, engine switch or completed edit supersedes an older list.
      if (signal?.aborted || revision !== listRevision) return
      if (payload === null) {
        set({ customProfiles: [], templates: FALLBACK_TEMPLATES, loaded: true, supported: false, supportsAutoProfiles: false, sessionAuto: false, builtinDescriptions: {} })
        return
      }
      if (!Array.isArray(payload.custom)) return
      set({
        customProfiles: payload.custom.filter((item) => isCustomAgentProfile(item?.id) && item.id === `custom:${item.slug}`),
        templates: payload.templates?.zh && payload.templates?.en ? payload.templates : FALLBACK_TEMPLATES,
        loaded: true,
        supported: true,
        sessionAuto: payload.auto_profile_scope === 'session',
        builtinDescriptions: payload.builtin_descriptions ?? {},
        supportsAutoProfiles: Array.isArray(payload.builtin) && payload.builtin.includes('normal')
          && (payload.builtin.includes('auto') || (Array.isArray(payload.auto_profiles)
            && payload.auto_profiles.includes('normal') && payload.auto_profiles.includes('research'))),
      })
    } catch {
      // Keep existing profiles on transient network errors.
    }
  },

  openCreateModal: () => set({ modalOpen: true, editingSlug: null }),
  openEditModal: (slug) => set({ modalOpen: true, editingSlug: slug }),
  closeModal: () => set({ modalOpen: false, editingSlug: null }),

  saveProfile: async (input, editingSlug = null) => {
    const generation = engineGeneration
    const saved = editingSlug
      ? await updateCustomProfile(editingSlug, {
          name: input.name,
          description: input.description,
          content: input.content,
        })
      : await createCustomProfile(input)
    if (generation !== engineGeneration) throw new Error('Engine changed')
    if (!isCustomAgentProfile(saved?.id) || saved.id !== `custom:${saved.slug}`) throw new Error('Invalid profile ID')
    listRevision++
    set((state) => {
      const exists = state.customProfiles.some((p) => p.slug === saved.slug)
      const customProfiles = exists
        ? state.customProfiles.map((p) => (p.slug === saved.slug ? saved : p))
        : [...state.customProfiles, saved]
      return { customProfiles, supported: true }
    })
    // A POST can beat the initial GET. Its single result isn't a complete
    // catalog: treating it as one would reset unrelated chats to Research.
    if (!get().loaded) void get().load()
    return saved
  },

  removeProfile: async (slug) => {
    const generation = engineGeneration
    const deleted = await deleteCustomProfile(slug)
    if (generation !== engineGeneration) throw new Error('Engine changed')
    if (!deleted.ok || deleted.id !== `custom:${slug}`) throw new Error('Profile was not deleted')
    listRevision++
    set((state) => ({
      customProfiles: state.customProfiles.filter((p) => p.slug !== slug),
    }))
  },
}))
