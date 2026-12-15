import { describe, expect, it, vi, beforeEach } from 'vitest'
import JSZip from 'jszip'

const fetchWorkflowSnapshotMock = vi.fn()

vi.mock('@/services/api', () => ({
  fetchWorkflowSnapshot: (...args: unknown[]) => fetchWorkflowSnapshotMock(...args),
  createWorkflowRun: vi.fn(),
  commandWorkflowRun: vi.fn(),
  commandWorkflowProject: vi.fn(),
}))

import { useWorkflowStore } from './workflowStore'
import { useUiStore } from './uiStore'
import { patchPptxForPreview } from '@/components/artifacts/PptxBody'

function makeSnapshot(projectId: string, seq: number, runId = 'run-1') {
  return {
    project_id: projectId,
    project_sequence: seq,
    workflow: {
      revision: seq,
      selected_run_id: runId,
      handoff_policy: { mode: 'manual' },
      module_index: [],
    },
    runs: [
      {
        run_id: runId,
        project_id: projectId,
        module_type: 'initiation',
        label: 'Research',
        status: 'running',
        revision: seq,
        module_data: {},
      },
    ],
    artifacts: [],
  }
}

describe('PR-19 Wave 3 UI performance', () => {
  beforeEach(() => {
    fetchWorkflowSnapshotMock.mockReset()
    useWorkflowStore.getState().clear()
  })

  it('coalesces concurrent workflowStore.loadProject bursts into 1 in-flight + 1 trailing refresh and prunes activity on removeProject', async () => {
    let resolveFirst!: (val: unknown) => void
    const firstDeferred = new Promise((res) => { resolveFirst = res })
    fetchWorkflowSnapshotMock
      .mockImplementationOnce(() => firstDeferred)
      .mockResolvedValueOnce(makeSnapshot('PRJ-1', 2, 'run-a'))

    const p1 = useWorkflowStore.getState().loadProject('PRJ-1')
    const p2 = useWorkflowStore.getState().loadProject('PRJ-1')
    const p3 = useWorkflowStore.getState().loadProject('PRJ-1')

    expect(fetchWorkflowSnapshotMock).toHaveBeenCalledTimes(1)
    resolveFirst(makeSnapshot('PRJ-1', 1, 'run-a'))
    await Promise.all([p1, p2, p3])

    // 3 overlapping triggers -> only 2 total network fetches (1 initial + 1 trailing).
    expect(fetchWorkflowSnapshotMock).toHaveBeenCalledTimes(2)
    expect(useWorkflowStore.getState().snapshots['PRJ-1']?.project_sequence).toBe(2)

    useWorkflowStore.getState().handleSocketMessage({
      message_type: 'activity',
      run_id: 'run-a',
      summary: 'Analyzing results',
    } as never)
    expect(useWorkflowStore.getState().activityByRun['run-a']).toBe('Analyzing results')

    useWorkflowStore.getState().removeProject('PRJ-1')
    expect(useWorkflowStore.getState().activityByRun['run-a']).toBeUndefined()
  })

  it('skips localStorage writes during panel drag (persist=false) and persists once on persistPanelWidths()', () => {
    const storeMap = new Map<string, string>()
    const setItem = vi.fn((k: string, v: string) => { storeMap.set(k, v) })
    const orig = globalThis.localStorage
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem,
      removeItem: (k: string) => { storeMap.delete(k) },
      clear: () => { storeMap.clear() },
      key: () => null,
      length: 0,
    })
    try {
      useUiStore.getState().setSidebarWidth(260, false)
      useUiStore.getState().setSidebarWidth(280, false)
      useUiStore.getState().setAgentPanelWidth(640, false)
      expect(setItem).not.toHaveBeenCalled()
      expect(useUiStore.getState().sidebarWidth).toBe(280)
      expect(useUiStore.getState().agentPanelWidth).toBe(640)

      useUiStore.getState().persistPanelWidths()
      expect(setItem).toHaveBeenCalledWith('mira:ui:sidebarWidth', '280')
      expect(setItem).toHaveBeenCalledWith('mira:ui:agentPanelWidth', '640')
    } finally {
      vi.stubGlobal('localStorage', orig)
    }
  })

  it('patches PPTX in a single JSZip load/generate pass and handles Target-before-Type .rels order', async () => {
    const zip = new JSZip()
    zip.file(
      'ppt/slideLayouts/slideLayout1.xml',
      '<?xml version="1.0" encoding="UTF-8"?><p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Decor"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title" idx="0"/></p:nvPr></p:nvSpPr><p:txBody><a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="2400"/></a:lvl1pPr></a:lstStyle></p:txBody></p:sp></p:spTree></p:cSld></p:sldLayout>',
    )
    // Put Target BEFORE Type in Relationship XML (previously broken by order-dependent regex).
    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="../slideLayouts/slideLayout1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout"/></Relationships>',
    )
    zip.file(
      'ppt/slides/slide1.xml',
      '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title" idx="0"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
    )
    const input = await zip.generateAsync({ type: 'arraybuffer' })

    const loadSpy = vi.spyOn(JSZip, 'loadAsync')
    const out = await patchPptxForPreview(input)
    expect(loadSpy).toHaveBeenCalledTimes(1)
    loadSpy.mockRestore()

    const outZip = await JSZip.loadAsync(out)
    const layoutOut = await outZip.file('ppt/slideLayouts/slideLayout1.xml')!.async('string')
    const slideOut = await outZip.file('ppt/slides/slide1.xml')!.async('string')
    expect(layoutOut).toContain('userDrawn="1"')
    expect(slideOut).toContain('algn="ctr"')
    expect(slideOut).toContain('sz="2400"')
  })
})
