import { useSettingsStore } from '@/stores/settingsStore'
import type {
  SegmentationDiscoveryResponse,
  SegmentationOptionsResponse,
  SegmentationPlanResponse,
  SegmentationSubmitResponse,
} from '@/types'

function baseUrl(): string {
  return useSettingsStore.getState().apiUrl
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init)
  if (!resp.ok) {
    let message = `HTTP ${resp.status}`
    try {
      const data = await resp.json()
      if (typeof data?.error === 'string' && data.error) message = data.error
    } catch {
      // keep the status-based message
    }
    throw new Error(message)
  }
  return (await resp.json()) as T
}

function jsonPost(payload: Record<string, unknown>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }
}

/** The TotalSegmentator option surface, task catalogue and host capabilities. */
export async function fetchSegmentationOptions(): Promise<SegmentationOptionsResponse> {
  return request<SegmentationOptionsResponse>(`${baseUrl()}/segmentation/options`)
}

/** Class names for one task; ``roi_subset`` accepts exactly these strings. */
export async function fetchSegmentationTaskClasses(task: string): Promise<Record<string, string>> {
  const data = await request<{ classes?: Record<string, string> }>(
    `${baseUrl()}/segmentation/tasks/${encodeURIComponent(task)}/classes`,
  )
  return data.classes ?? {}
}

/** Inventory an input without writing anything (DICOM dry-run included). */
export async function discoverSegmentationData(payload: {
  input: string
  project_dir?: string
  mode?: string
  min_instances?: number
  include?: string[]
  exclude?: string[]
}): Promise<SegmentationDiscoveryResponse> {
  return request<SegmentationDiscoveryResponse>(
    `${baseUrl()}/segmentation/discover`,
    jsonPost(payload),
  )
}

/** Dry-run a batch: subjects, command preview, estimates and warnings. */
export async function planSegmentation(payload: {
  input: string
  project_dir?: string
  experiment?: string
  options: Record<string, unknown>
  max_parallel?: number
}): Promise<SegmentationPlanResponse> {
  return request<SegmentationPlanResponse>(`${baseUrl()}/segmentation/plan`, jsonPost(payload))
}

/** Queue the batch from the wizard. */
export async function submitSegmentation(payload: {
  input: string
  project_dir?: string
  experiment?: string
  options: Record<string, unknown>
  max_parallel?: number
}): Promise<SegmentationSubmitResponse> {
  return request<SegmentationSubmitResponse>(`${baseUrl()}/segmentation/submit`, jsonPost(payload))
}
