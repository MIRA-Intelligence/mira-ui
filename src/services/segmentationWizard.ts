import { callMcpTool } from '@/services/mcp'
import type {
  McpCallResult,
  SegmentationDiscoveryResponse,
  SegmentationOptionsResponse,
  SegmentationPlanResponse,
  SegmentationRunResults,
  SegmentationRunStatus,
  SegmentationSubmitResponse,
} from '@/types'

/** The bundled segmentation server owns the TotalSegmentator workflow. */
const SERVER = 'segmentation'
/** Batch planning can stat hundreds of files; keep the server's long budget. */
const TIMEOUT_SECONDS = 3600

function toolError(result: McpCallResult): string {
  if (result.error) return result.error
  const text = result.content.find((block) => block.type === 'text' && block.text)?.text
  return text || 'MCP tool call failed'
}

/** Unwrap the tool's structured result, falling back to its JSON text block. */
async function callSegmentationTool<T>(
  tool: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await callMcpTool(SERVER, tool, args, TIMEOUT_SECONDS)
  if (!result.ok || result.is_error) throw new Error(toolError(result))
  if (result.structured && typeof result.structured === 'object') {
    return result.structured as T
  }
  const text = result.content.find((block) => block.type === 'text' && block.text)?.text
  if (!text) throw new Error(`MCP tool ${tool} returned no data`)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`MCP tool ${tool} returned invalid JSON`)
  }
}

/** The TotalSegmentator option surface, task catalogue and host capabilities. */
export async function fetchSegmentationOptions(): Promise<SegmentationOptionsResponse> {
  return callSegmentationTool<SegmentationOptionsResponse>('workflow_options', {})
}

/** Class names for one task; ``roi_subset`` accepts exactly these strings. */
export async function fetchSegmentationTaskClasses(task: string): Promise<Record<string, string>> {
  const data = await callSegmentationTool<{ classes?: Record<string, string> }>('task_classes', { task })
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
  return callSegmentationTool<SegmentationDiscoveryResponse>('discover_inputs', payload)
}

/** Dry-run a batch: subjects, command preview, estimates and warnings. */
export async function planSegmentation(payload: {
  input: string
  project_dir?: string
  experiment?: string
  options: Record<string, unknown>
  max_parallel?: number
}): Promise<SegmentationPlanResponse> {
  return callSegmentationTool<SegmentationPlanResponse>('plan_batch', payload)
}

/** Queue the batch from the wizard. */
export async function submitSegmentation(payload: {
  input: string
  project_dir?: string
  experiment?: string
  options: Record<string, unknown>
  max_parallel?: number
}): Promise<SegmentationSubmitResponse> {
  return callSegmentationTool<SegmentationSubmitResponse>('submit_batch', payload)
}

/** Poll one submitted run. */
export async function fetchSegmentationRunStatus(
  runId: string,
  projectDir?: string,
): Promise<SegmentationRunStatus> {
  return callSegmentationTool<SegmentationRunStatus>('run_status', {
    run_id: runId,
    ...(projectDir ? { project_dir: projectDir } : {}),
  })
}

/** Read back per-class volumes and masks once a run finishes. */
export async function fetchSegmentationRunResults(
  runId: string,
  projectDir?: string,
): Promise<SegmentationRunResults> {
  return callSegmentationTool<SegmentationRunResults>('run_results', {
    run_id: runId,
    ...(projectDir ? { project_dir: projectDir } : {}),
  })
}
