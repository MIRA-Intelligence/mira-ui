import { create } from 'zustand'
import {
  assignOrganizationFolder,
  createOrganizationFolder,
  deleteOrganizationFolder,
  fetchOrganization,
  importOrganizationChats,
  renameOrganizationFolder,
  type OrganizationFolder,
  type OrganizationSnapshot,
  type RemoteChat,
} from '@/services/api'

export type OrganizationKind = 'chat' | 'project'

const emptyAssignments = (): OrganizationSnapshot['assignments'] => ({ chat: {}, project: {} })
const CACHE_PREFIX = 'mira.organization:'

function readCache(workspaceKey: string): Pick<OrganizationSnapshot, 'folders' | 'assignments'> | null {
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${workspaceKey}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<OrganizationSnapshot>
    if (!Array.isArray(parsed.folders) || !parsed.assignments) return null
    return { folders: parsed.folders, assignments: parsed.assignments }
  } catch {
    return null
  }
}

function writeCache(workspaceKey: string, folders: OrganizationFolder[], assignments: OrganizationSnapshot['assignments']) {
  if (!workspaceKey) return
  try {
    localStorage.setItem(`${CACHE_PREFIX}${workspaceKey}`, JSON.stringify({ folders, assignments }))
  } catch {
    // The backend remains authoritative if local cache storage is unavailable.
  }
}

interface OrganizationState {
  folders: OrganizationFolder[]
  assignments: OrganizationSnapshot['assignments']
  loaded: boolean
  loading: boolean
  error: string | null
  workspaceKey: string
  load: (cachedChats?: RemoteChat[], workspaceKey?: string) => Promise<OrganizationSnapshot | null>
  createFolder: (name: string, kind: OrganizationKind) => Promise<OrganizationFolder>
  renameFolder: (folderId: string, name: string) => Promise<void>
  deleteFolder: (folderId: string) => Promise<void>
  moveItem: (kind: OrganizationKind, itemId: string, folderId: string | null) => Promise<void>
  reset: () => void
}

export const useOrganizationStore = create<OrganizationState>((set, get) => ({
  folders: [],
  assignments: emptyAssignments(),
  loaded: false,
  loading: false,
  error: null,
  workspaceKey: '',

  load: async (cachedChats = [], workspaceKey = '') => {
    set({ loading: true, error: null, workspaceKey })
    try {
      if (cachedChats.length > 0) await importOrganizationChats(cachedChats)
      if (get().workspaceKey !== workspaceKey) return null
      const snapshot = await fetchOrganization()
      if (get().workspaceKey !== workspaceKey) return null
      set({
        folders: snapshot.folders,
        assignments: snapshot.assignments,
        loaded: true,
        loading: false,
      })
      writeCache(workspaceKey, snapshot.folders, snapshot.assignments)
      return snapshot
    } catch (error) {
      if (get().workspaceKey !== workspaceKey) return null
      const cached = readCache(workspaceKey)
      set({
        ...(cached ?? {}),
        loaded: false,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  },

  createFolder: async (name, kind) => {
    const folder = await createOrganizationFolder(name, kind)
    set((state) => {
      const folders = [...state.folders, folder]
      writeCache(state.workspaceKey, folders, state.assignments)
      return { folders }
    })
    return folder
  },

  renameFolder: async (folderId, name) => {
    const previousFolder = get().folders.find((folder) => folder.id === folderId)
    set((state) => ({
      folders: state.folders.map((folder) => folder.id === folderId ? { ...folder, name } : folder),
    }))
    try {
      const saved = await renameOrganizationFolder(folderId, name)
      set((state) => {
        const folders = state.folders.map((folder) => folder.id === folderId ? saved : folder)
        writeCache(state.workspaceKey, folders, state.assignments)
        return { folders }
      })
    } catch (error) {
      if (previousFolder) {
        set((state) => ({
          folders: state.folders.map((folder) =>
            folder.id === folderId && folder.name === name ? previousFolder : folder,
          ),
        }))
      }
      throw error
    }
  },

  deleteFolder: async (folderId) => {
    const previousFolder = get().folders.find((folder) => folder.id === folderId)
    const removedChats = Object.entries(get().assignments.chat).filter(([, value]) => value === folderId).map(([k]) => k)
    const removedProjects = Object.entries(get().assignments.project).filter(([, value]) => value === folderId).map(([k]) => k)
    const clearFolder = (mapping: Record<string, string>) => Object.fromEntries(
      Object.entries(mapping).filter(([, value]) => value !== folderId),
    )
    set((state) => ({
      folders: state.folders.filter((folder) => folder.id !== folderId),
      assignments: {
        chat: clearFolder(state.assignments.chat),
        project: clearFolder(state.assignments.project),
      },
    }))
    try {
      await deleteOrganizationFolder(folderId)
      const state = get()
      writeCache(state.workspaceKey, state.folders, state.assignments)
    } catch (error) {
      set((state) => {
        const folders = previousFolder && !state.folders.some((f) => f.id === folderId)
          ? [...state.folders, previousFolder]
          : state.folders
        const chat = { ...state.assignments.chat }
        const project = { ...state.assignments.project }
        for (const id of removedChats) if (!(id in chat)) chat[id] = folderId
        for (const id of removedProjects) if (!(id in project)) project[id] = folderId
        return { folders, assignments: { chat, project } }
      })
      throw error
    }
  },

  moveItem: async (kind, itemId, folderId) => {
    const previousFolderId = get().assignments[kind][itemId]
    set((state) => {
      const nextKind = { ...state.assignments[kind] }
      if (folderId) nextKind[itemId] = folderId
      else delete nextKind[itemId]
      return { assignments: { ...state.assignments, [kind]: nextKind } }
    })
    try {
      await assignOrganizationFolder(kind, itemId, folderId)
      const state = get()
      writeCache(state.workspaceKey, state.folders, state.assignments)
    } catch (error) {
      set((state) => {
        const nextKind = { ...state.assignments[kind] }
        if (nextKind[itemId] === (folderId ?? undefined)) {
          if (previousFolderId) nextKind[itemId] = previousFolderId
          else delete nextKind[itemId]
        }
        return { assignments: { ...state.assignments, [kind]: nextKind } }
      })
      throw error
    }
  },

  reset: () => set({ folders: [], assignments: emptyAssignments(), loaded: false, loading: false, error: null, workspaceKey: '' }),
}))
