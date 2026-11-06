import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SegmentationInlineCard } from './SegmentationInlineCard'
import * as mcp from '@/services/mcp'
import * as service from '@/services/segmentationWizard'
import { useSettingsStore } from '@/stores/settingsStore'
import type { SegmentationWizardRequest } from '@/types'

vi.mock('@/services/mcp', () => ({
  fetchMcpManifest: vi.fn(),
}))

vi.mock('@/services/segmentationWizard', () => ({
  fetchSegmentationOptions: vi.fn(),
  fetchSegmentationTaskClasses: vi.fn(),
  discoverSegmentationData: vi.fn(),
  planSegmentation: vi.fn(),
  submitSegmentation: vi.fn(),
}))

const request: SegmentationWizardRequest = {
  input: '/data/PRJ-0001/Inphase.nii.gz',
  project_dir: '/data/PRJ-0001',
  options: { task: 'total_mr', speed: 'fast', device: 'gpu' },
  requestedAt: 1,
}

const CLASSES = {
  '1': 'liver',
  '2': 'spleen',
  '3': 'kidney_left',
  '4': 'kidney_right',
  '5': 'heart',
  '6': 'aorta',
  '7': 'lung_left',
  '8': 'lung_right',
}

async function mount(onOpenFull = vi.fn()) {
  render(<SegmentationInlineCard request={request} onClose={vi.fn()} onOpenFull={onOpenFull} />)
  await waitFor(() => expect(screen.getByText(/2 subjects found/)).toBeInTheDocument())
  return onOpenFull
}

describe('SegmentationInlineCard', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useSettingsStore.setState({ language: 'en' })
    vi.mocked(mcp.fetchMcpManifest).mockResolvedValue({
      ok: true,
      server: 'segmentation',
      manifest: null,
    })
    vi.mocked(service.fetchSegmentationOptions).mockResolvedValue({
      available: true,
      schema: [],
      defaults: {},
      tasks: [
        { task: 'total', modality: 'CT', class_count: 117 },
        { task: 'total_mr', modality: 'MR', class_count: 50 },
        { task: 'liver_segments', modality: 'CT', class_count: 8 },
        { task: 'vertebrae_mr', modality: 'MR', class_count: 25 },
      ],
    } as never)
    vi.mocked(service.fetchSegmentationTaskClasses).mockResolvedValue(CLASSES)
    vi.mocked(service.discoverSegmentationData).mockResolvedValue({
      input: request.input ?? '',
      subjects: [
        { key: 'a', path: '/data/a.nii.gz', kind: 'nifti' },
        { key: 'b', path: '/data/b.nii.gz', kind: 'nifti' },
      ],
      skipped: ['/data/c.dcm'],
      warnings: [],
    })
    vi.mocked(service.planSegmentation).mockResolvedValue({
      run_id: 'seg-1',
      project_dir: '/data/PRJ-0001',
      input: request.input ?? '',
      output_root: '/data/PRJ-0001/outputs/segmentation/seg-1',
      subject_count: 2,
      estimate: { wall_minutes_min: 1, wall_minutes_max: 2, disk_bytes: 1024 ** 3 },
    })
    vi.mocked(service.submitSegmentation).mockResolvedValue({
      run_id: 'seg-1',
      project_dir: '/data/PRJ-0001',
      output_root: '/data/PRJ-0001/outputs/segmentation/seg-1',
      subject_count: 2,
    })
  })

  it('summarises the data, task and explanation in the user’s language', async () => {
    await mount()
    expect(screen.getByText(request.input ?? '')).toBeInTheDocument()
    expect(screen.getByText(/1 skipped/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'total_mr' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/Whole-body MR/)).toBeInTheDocument()
  })

  it('lets the user review every discovered subject and skipped path', async () => {
    await mount()
    fireEvent.click(screen.getByText(/Found 2 subjects — review list/))

    expect(screen.getByText('/data/a.nii.gz')).toBeInTheDocument()
    expect(screen.getByText('/data/b.nii.gz')).toBeInTheDocument()
    expect(screen.getByText(/Skipped: \/data\/c\.dcm/)).toBeInTheDocument()
  })

  it('recommends tasks for the inferred modality', async () => {
    await mount()
    expect(screen.getByRole('button', { name: 'total_mr' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'vertebrae_mr' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'total' })).toBeNull()
  })

  it('expands the full task list inline instead of opening the modal', async () => {
    const onOpenFull = await mount()
    fireEvent.click(screen.getByRole('button', { name: 'More tasks' }))
    expect(onOpenFull).not.toHaveBeenCalled()

    const matches = screen.getAllByRole('button', { name: /^vertebrae_mr/ })
    fireEvent.click(matches[matches.length - 1])
    expect(
      screen
        .getAllByRole('button', { name: /^vertebrae_mr/ })
        .every((button) => button.getAttribute('aria-pressed') === 'true'),
    ).toBe(true)
    expect(screen.getByText(/Vertebrae and discs/)).toBeInTheDocument()
  })

  it('applies a region preset from the task classes', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: /Abdominal organs/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(service.planSegmentation).toHaveBeenCalled())
    expect(vi.mocked(service.planSegmentation).mock.calls.at(-1)?.[0].options.roi_subset).toEqual(
      expect.arrayContaining(['liver', 'spleen', 'kidney_left']),
    )
  })

  it('switches between per-class files and a multilabel output', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'multilabel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(service.planSegmentation).toHaveBeenCalled())
    expect(vi.mocked(service.planSegmentation).mock.calls.at(-1)?.[0].options).toMatchObject({
      ml: true,
      output_type: ['nifti'],
    })
  })

  it('previews with the edited speed and only then enables start', async () => {
    await mount()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled())

    fireEvent.click(screen.getByRole('button', { name: 'fastest' }))
    expect(screen.getByText(/Options changed, preview again/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(service.planSegmentation).toHaveBeenCalledTimes(2))
    expect(vi.mocked(service.planSegmentation).mock.calls.at(-1)?.[0].options).toMatchObject({
      task: 'total_mr',
      speed: 'fastest',
    })
  })

  it('persists the advanced options after a preview', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(service.planSegmentation).toHaveBeenCalled())
    const saved = JSON.parse(window.localStorage.getItem('mira:segmentation:advanced:v1') ?? '{}')
    expect(saved).toMatchObject({ device: 'gpu', speed: 'fast' })
  })

  it('reuses the saved advanced options instead of asking again', async () => {
    window.localStorage.setItem(
      'mira:segmentation:advanced:v1',
      JSON.stringify({ device: 'cpu', speed: 'fastest', statistics: false }),
    )
    render(
      <SegmentationInlineCard
        request={{ input: request.input, options: { task: 'total_mr' }, requestedAt: 2 }}
        onClose={vi.fn()}
        onOpenFull={vi.fn()}
      />,
    )
    await waitFor(() => expect(screen.getByText(/2 subjects found/)).toBeInTheDocument())
    expect(screen.getByText(/cpu · fastest · stats off/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'fastest' })).toBeNull()
  })

  it('overrides explanations, regions and recommendations from the manifest', async () => {
    vi.mocked(mcp.fetchMcpManifest).mockResolvedValue({
      ok: true,
      server: 'segmentation',
      manifest: {
        task_explanations: { total_mr: { en: 'Custom MR explanation' } },
        regions: [
          { id: 'perfused', label: { en: 'Perfused organs' }, classes: ['liver', 'spleen'] },
        ],
        recommendations: [{ pattern: 'inphase', tasks: ['liver_segments'] }],
      },
    })
    await mount()

    await waitFor(() => expect(screen.getByTitle('Custom MR explanation')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'liver_segments' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Abdominal organs/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Perfused organs/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(service.planSegmentation).toHaveBeenCalled())
    expect(vi.mocked(service.planSegmentation).mock.calls.at(-1)?.[0].options.roi_subset).toEqual([
      'liver',
      'spleen',
    ])
  })

  it('hands the current draft to the full wizard', async () => {
    const onOpenFull = await mount()
    fireEvent.click(screen.getByRole('button', { name: 'All options' }))
    expect(onOpenFull).toHaveBeenCalledWith(
      expect.objectContaining({
        input: request.input,
        options: expect.objectContaining({ task: 'total_mr', speed: 'fast' }),
      }),
    )
  })
})
