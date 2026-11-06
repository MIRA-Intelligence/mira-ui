import { useCallback, useEffect, useMemo, useState } from 'react'

import { PathInput } from '@/components/common/PathPicker'
import { cn } from '@/lib/utils'
import {
  discoverSegmentationData,
  fetchSegmentationOptions,
  fetchSegmentationTaskClasses,
  planSegmentation,
  submitSegmentation,
} from '@/services/segmentationWizard'
import { useProjectStore } from '@/stores/projectStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type {
  SegmentationDiscoveredSubject,
  SegmentationDiscoveryResponse,
  SegmentationOptionField,
  SegmentationOptionsResponse,
  SegmentationPlanResponse,
  SegmentationSubmitResponse,
  SegmentationTaskInfo,
  SegmentationWizardRequest,
} from '@/types'

const DRAFT_KEY = 'mira:segmentation:wizard:v1'
const ROI_TASKS = ['total', 'total_mr']

interface Draft {
  input: string
  projectDir: string
  experiment: string
  mode: 'link' | 'copy' | 'convert'
  minInstances: string
  maxParallel: string
  options: Record<string, unknown>
}

const EMPTY_DRAFT: Draft = {
  input: '',
  projectDir: '',
  experiment: '',
  mode: 'link',
  minInstances: '5',
  maxParallel: '1',
  options: {},
}

function loadDraft(): Draft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    if (!raw) return EMPTY_DRAFT
    const parsed = JSON.parse(raw) as Partial<Draft>
    return {
      ...EMPTY_DRAFT,
      ...parsed,
      mode: parsed.mode === 'copy' || parsed.mode === 'convert' ? parsed.mode : 'link',
      options: parsed.options && typeof parsed.options === 'object' ? parsed.options : {},
    }
  } catch {
    return EMPTY_DRAFT
  }
}

function saveDraft(draft: Draft) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
  } catch {
    // A private-mode browser may refuse localStorage; the wizard still works.
  }
}

function defaultsFromSchema(schema: SegmentationOptionField[]): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const field of schema) {
    if (field.default !== undefined && field.default !== null) values[field.key] = field.default
  }
  return values
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  return String(value)
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : []
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Whether ``path`` is the directory ``root`` or sits below it. */
function isInside(path: string, root: string): boolean {
  const trim = (value: string) => value.replace(/\/+$/, '')
  const base = trim(root.trim())
  const target = trim(path.trim())
  return Boolean(base) && (target === base || target.startsWith(`${base}/`))
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—'
  if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(1)} GB`
  return `${(bytes / 2 ** 20).toFixed(0)} MB`
}

function formatMinutes(low?: number | null, high?: number | null): string {
  if (low == null && high == null) return '—'
  if (low != null && high != null) return `${low}–${high} min`
  return `${low ?? high} min`
}

/** Strip the values the engine treats as absent before sending the options. */
function cleanOptions(options: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value) && value.length === 0 && key !== 'output_type') continue
    out[key] = value
  }
  return out
}

const GROUP_ORDER = ['model', 'region', 'output', 'statistics', 'performance', 'resampling', 'advanced']

const GROUP_LABEL: Record<string, [string, string]> = {
  model: ['模型与设备', 'Model & device'],
  region: ['分割范围', 'Region'],
  output: ['输出', 'Output'],
  statistics: ['统计', 'Statistics'],
  performance: ['性能', 'Performance'],
  resampling: ['重采样', 'Resampling'],
  advanced: ['高级', 'Advanced'],
}

const FIELD_LABEL: Record<string, [string, string]> = {
  task: ['任务', 'Task'],
  model_size: ['模型大小', 'Model size'],
  speed: ['速度', 'Speed'],
  device: ['设备', 'Device'],
  roi_subset: ['只分割这些结构', 'Only these classes'],
  roi_subset_robust: ['稳健模式结构', 'Robust class subset'],
  robust_crop: ['稳健裁剪', 'Robust crop'],
  higher_order_resampling: ['高阶重采样', 'Higher-order resampling'],
  higher_order_resampling_legacy: ['高阶重采样（旧）', 'Higher-order resampling (legacy)'],
  resampling_order: ['重采样阶数', 'Resampling order'],
  ml: ['单文件多标签', 'Multilabel file'],
  output_type: ['输出格式', 'Output type'],
  save_lowres: ['保存低分辨率', 'Save low resolution'],
  skip_saving: ['不保存 mask', 'Skip saving'],
  no_derived_masks: ['不生成派生 mask', 'No derived masks'],
  v1_order: ['v1 class 顺序', 'v1 class order'],
  remove_small_blobs: ['移除小连通域', 'Remove small blobs'],
  preview: ['PNG 预览', 'PNG preview'],
  save_probabilities: ['保存概率图', 'Save probabilities'],
  statistics: ['统计', 'Statistics'],
  stats_include_incomplete: ['统计包含不完整结构', 'Include incomplete classes'],
  statistics_extra: ['扩展统计', 'Extra statistics'],
  stats_aggregation: ['统计聚合', 'Stats aggregation'],
  radiomics: ['Radiomics', 'Radiomics'],
  body_seg: ['Body segmentation', 'Body segmentation'],
  force_split: ['强制分块', 'Force split'],
  nr_thr_resamp: ['重采样线程', 'Resampling threads'],
  nr_thr_saving: ['保存线程', 'Saving threads'],
  crop_path: ['裁剪 mask 目录', 'Crop mask directory'],
  extra_args: ['额外 CLI 参数', 'Extra CLI args'],
}

function fieldLabel(field: SegmentationOptionField, zh: boolean): string {
  const label = FIELD_LABEL[field.key]
  return label ? label[zh ? 0 : 1] : field.key
}

function taskLabel(task: SegmentationTaskInfo): string {
  const bits = [task.task]
  if (task.modality) bits.push(task.modality.toUpperCase())
  if (task.class_count != null) bits.push(`${task.class_count} classes`)
  if (task.license_required) bits.push('license')
  return bits.join(' · ')
}

export function SegmentationWizard({
  open,
  onClose,
  request,
}: {
  open: boolean
  onClose: (options?: Record<string, unknown>) => void
  request?: SegmentationWizardRequest | null
}) {
  const lang = useSettingsStore((state) => state.language)
  const workspacePath = useSettingsStore((state) => state.workspacePath)
  const zh = lang === 'zh'
  const L = (cn: string, en: string) => (zh ? cn : en)

  const activeProjectDir = useProjectStore((state) => {
    const task = state.tasks.find((item) => item.id === state.selectedTaskId)
    return task?.projectDir ?? ''
  })
  const initial = useMemo(loadDraft, [])
  const dataDir = activeProjectDir ? `${activeProjectDir.replace(/\/+$/, '')}/data` : ''
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [input, setInput] = useState(initial.input || dataDir || workspacePath)
  const [projectDir, setProjectDir] = useState(initial.projectDir || activeProjectDir)
  const [experiment, setExperiment] = useState(initial.experiment)
  const [mode, setMode] = useState<Draft['mode']>(initial.mode)
  const [minInstances, setMinInstances] = useState(initial.minInstances)
  const [maxParallel, setMaxParallel] = useState(initial.maxParallel)
  const [options, setOptions] = useState<Record<string, unknown>>(initial.options)

  const [meta, setMeta] = useState<SegmentationOptionsResponse | null>(null)
  const [metaError, setMetaError] = useState<string | null>(null)
  const [classesByTask, setClassesByTask] = useState<Record<string, Record<string, string>>>({})
  const [classesLoading, setClassesLoading] = useState<string | null>(null)

  const [discovery, setDiscovery] = useState<SegmentationDiscoveryResponse | null>(null)
  const [discovering, setDiscovering] = useState(false)
  const [discoverError, setDiscoverError] = useState<string | null>(null)

  const [plan, setPlan] = useState<SegmentationPlanResponse | null>(null)
  const [planDirty, setPlanDirty] = useState(false)
  const [planning, setPlanning] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)

  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState<SegmentationSubmitResponse | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    model: true,
    region: true,
    output: true,
  })

  /** The agent tool's draft replaces the saved draft and lands on the options step. */
  useEffect(() => {
    if (!open || !request) return
    if (!request.input && !request.options) return
    if (request.input) {
      setInput(request.input)
      // An agent request may come from another project: never inherit the
      // saved draft's project directory when the tool did not send one.
      setProjectDir(request.project_dir ?? '')
    } else if (request.project_dir !== undefined) {
      setProjectDir(request.project_dir ?? '')
    }
    setExperiment(request.experiment ?? '')
    if (request.max_parallel) setMaxParallel(String(request.max_parallel))
    if (request.options) setOptions((current) => ({ ...current, ...request.options }))
    setDiscovery(null)
    setPlan(null)
    setPlanDirty(true)
    setSubmitted(null)
    setSubmitError(null)
    setStep(request.options ? 2 : 1)
  }, [open, request])

  const task = asString(options.task) || 'total'
  const classes = classesByTask[task] ?? {}
  const selectedTask = meta?.tasks.find((item) => item.task === task) ?? null
  const roiSupported = ROI_TASKS.includes(task)

  const draft: Draft = useMemo(
    () => ({ input, projectDir, experiment, mode, minInstances, maxParallel, options }),
    [input, projectDir, experiment, mode, minInstances, maxParallel, options],
  )

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        saveDraft(draft)
        onClose(options)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, draft, onClose, options])

  useEffect(() => {
    if (!open || meta) return
    let cancelled = false
    setMetaError(null)
    void fetchSegmentationOptions()
      .then((payload) => {
        if (cancelled) return
        setMeta(payload)
        setOptions((current) => ({ ...defaultsFromSchema(payload.schema), ...current }))
      })
      .catch((error) => {
        if (!cancelled) setMetaError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      cancelled = true
    }
  }, [open, meta])

  const loadClasses = useCallback(async (targetTask: string) => {
    if (!targetTask || classesByTask[targetTask]) return
    setClassesLoading(targetTask)
    try {
      const loaded = await fetchSegmentationTaskClasses(targetTask)
      setClassesByTask((current) => (current[targetTask] ? current : { ...current, [targetTask]: loaded }))
    } catch {
      // The task card still works without class names; the engine validates the list.
    } finally {
      setClassesLoading((current) => (current === targetTask ? null : current))
    }
  }, [classesByTask])

  useEffect(() => {
    if (!open) return
    void loadClasses(task)
  }, [open, task, loadClasses])

  const setOption = (key: string, value: unknown) => {
    setOptions((current) => {
      const next = { ...current, [key]: value }
      if (key === 'task' && !ROI_TASKS.includes(String(value))) {
        next.roi_subset = []
        next.roi_subset_robust = []
      }
      return next
    })
    setPlanDirty(true)
  }

  const discover = async () => {
    if (!input.trim()) return
    setDiscovering(true)
    setDiscoverError(null)
    setDiscovery(null)
    try {
      const result = await discoverSegmentationData({
        input: input.trim(),
        project_dir: projectDir.trim() || undefined,
        mode,
        min_instances: Number(minInstances) || 5,
      })
      setDiscovery(result)
      if (result.project_dir && !projectDir.trim()) setProjectDir(result.project_dir)
    } catch (error) {
      setDiscoverError(error instanceof Error ? error.message : String(error))
    } finally {
      setDiscovering(false)
    }
  }

  const previewPlan = async () => {
    if (!input.trim()) return
    setPlanning(true)
    setPlanError(null)
    try {
      const result = await planSegmentation({
        input: input.trim(),
        project_dir: projectDir.trim() || undefined,
        experiment: experiment.trim() || undefined,
        options: cleanOptions(options),
        max_parallel: Number(maxParallel) || undefined,
      })
      setPlan(result)
      setPlanDirty(false)
      setSubmitted(null)
      setSubmitError(null)
      setStep(3)
    } catch (error) {
      setPlanError(error instanceof Error ? error.message : String(error))
    } finally {
      setPlanning(false)
    }
  }

  const submit = async () => {
    if (!plan || planDirty) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const result = await submitSegmentation({
        input: input.trim(),
        project_dir: projectDir.trim() || plan.project_dir,
        experiment: experiment.trim() || undefined,
        options: cleanOptions(options),
        max_parallel: Number(maxParallel) || undefined,
      })
      setSubmitted(result)
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error))
    } finally {
      setSubmitting(false)
    }
  }

  const close = () => {
    saveDraft(draft)
    onClose(options)
  }

  if (!open) return null

  const subjectCount = discovery?.subjects.length ?? 0
  const prepare = (discovery?.prepare ?? null) as Record<string, unknown> | null
  const asRows = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? (value.filter((item) => item && typeof item === 'object') as Record<string, unknown>[]) : []
  const prepareUnits = asRows(prepare?.units)
  const prepareSkipped = asRows(prepare?.skipped)
  const prepareAmbiguous = asRows(prepare?.ambiguous)
  const prepareWarnings = Array.isArray(prepare?.warnings) ? prepare.warnings.map(String) : []
  // Only a DICOM-only tree is described by the prepare plan; a mixed folder keeps
  // the raw discovery table so NIfTI subjects do not silently disappear.
  const dicomTree = (discovery?.subjects.length ?? 0) > 0
    && Boolean(discovery?.subjects.every((subject) => subject.kind === 'dicom-dir' || subject.kind === 'dicom-zip'))
  const showPrepared = prepareUnits.length > 0 && dicomTree
  /** A DICOM tree with skipped series or ambiguous studies must be prepared first. */
  const prepareBlocked = dicomTree && (prepareSkipped.length > 0 || prepareAmbiguous.length > 0)
  const grouped = new Map<string, SegmentationOptionField[]>()
  for (const field of meta?.schema ?? []) {
    const list = grouped.get(field.group) ?? []
    list.push(field)
    grouped.set(field.group, list)
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 px-4 py-6">
      <div className="flex h-full w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-primary)] shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border)] px-5 py-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--color-text-primary)]">
              {L('分割参数向导', 'Segmentation wizard')}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">
              {L('先清点数据，再调整参数，最后确认计划。', 'Inventory the data, tune the options, then confirm the plan.')}
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
          >
            {L('关闭', 'Close')}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-5 py-2 text-xs">
          {[
            [1, L('1 · 数据', '1 · Data')],
            [2, L('2 · 参数', '2 · Options')],
            [3, L('3 · 计划', '3 · Plan')],
          ].map(([value, label]) => (
            <button
              key={String(value)}
              type="button"
              onClick={() => setStep(value as 1 | 2 | 3)}
              disabled={value === 3 && !plan}
              className={cn(
                'rounded-full px-3 py-1 font-medium disabled:opacity-40',
                step === value
                  ? 'bg-[var(--color-accent)] text-white'
                  : 'bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)]',
              )}
            >
              {label as string}
            </button>
          ))}
          {meta?.summary && (
            <span className="ml-auto truncate text-[11px] text-[var(--color-text-muted)]" title={meta.summary}>
              {meta.summary}
            </span>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          {metaError && (
            <div className="mb-3 rounded-lg border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3 py-2 text-xs text-[var(--color-error)]">
              {metaError}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <div className="grid gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4 md:grid-cols-2">
                <label className="space-y-1 md:col-span-2">
                  <span className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                    {L('输入路径', 'Input path')}
                  </span>
                  <PathInput
                    value={input}
                    onChange={(value) => {
                      setInput(value)
                      // Switching projects must not keep the previous project
                      // directory: the engine would write there. Clearing it lets
                      // discovery/plan infer the project from the input path.
                      if (projectDir && !isInside(value, projectDir)) setProjectDir('')
                      setDiscovery(null)
                      setPlan(null)
                      setPlanDirty(true)
                    }}
                    root="workspace"
                    initialPath={workspacePath}
                    placeholder="~/.mira/workspace/PRJ-0001/data"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                    {L('项目目录', 'Project directory')}
                  </span>
                  <PathInput
                    value={projectDir}
                    onChange={(value) => {
                      setProjectDir(value)
                      setPlan(null)
                      setPlanDirty(true)
                    }}
                    root="workspace"
                    initialPath={workspacePath}
                    placeholder="~/.mira/workspace/PRJ-0001"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                    {L('实验名（可选）', 'Experiment (optional)')}
                  </span>
                  <input
                    value={experiment}
                    onChange={(event) => {
                      setExperiment(event.target.value)
                      setPlanDirty(true)
                    }}
                    placeholder="seg-baseline"
                    className="w-full rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2 py-1 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                    {L('准备方式', 'Preparation mode')}
                  </span>
                  <select
                    value={mode}
                    onChange={(event) => {
                      setMode(event.target.value as Draft['mode'])
                      setDiscovery(null)
                    }}
                    className="w-full rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2 py-1 text-xs"
                  >
                    <option value="link">link</option>
                    <option value="copy">copy</option>
                    <option value="convert">convert</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--color-text-secondary)]">
                    {L('最少 DICOM 实例', 'Min DICOM instances')}
                  </span>
                  <input
                    value={minInstances}
                    onChange={(event) => setMinInstances(event.target.value)}
                    inputMode="numeric"
                    className="w-full rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2 py-1 text-xs"
                  />
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void discover()}
                  disabled={!input.trim() || discovering}
                  className="rounded-lg bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {discovering ? L('扫描中…', 'Scanning…') : L('扫描数据', 'Scan data')}
                </button>
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  disabled={!discovery || subjectCount === 0 || prepareBlocked}
                  title={prepareBlocked ? L('请先整理 DICOM 数据', 'Prepare the DICOM data first') : undefined}
                  className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-40"
                >
                  {L('下一步：参数', 'Next: options')}
                </button>
              </div>

              {discoverError && (
                <div className="rounded-lg border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3 py-2 text-xs text-[var(--color-error)]">
                  {discoverError}
                </div>
              )}

              {discovery && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                    <Stat label={L('找到 subject', 'Subjects found')} value={String(subjectCount)} />
                    <Stat label={L('可直接运行', 'Ready units')} value={String(showPrepared ? prepareUnits.length : subjectCount)} />
                    <Stat label={L('待确认', 'Ambiguous')} value={String(prepareAmbiguous.length)} tone={prepareAmbiguous.length ? 'warn' : 'ok'} />
                    <Stat label={L('已跳过', 'Skipped')} value={String(prepareSkipped.length || discovery.skipped.length)} tone={prepareSkipped.length || discovery.skipped.length ? 'warn' : 'ok'} />
                  </div>
                  <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)]">
                    <div className="flex items-center justify-between border-b border-[var(--color-border)] px-3 py-2">
                      <p className="text-xs font-medium text-[var(--color-text-primary)]">
                        {L('数据清单', 'Data inventory')}
                      </p>
                      <p className="font-mono text-[10px] text-[var(--color-text-muted)]">{discovery.input}</p>
                    </div>
                    <div className="max-h-64 overflow-auto">
                      <table className="w-full text-left text-[11px]">
                        <thead className="sticky top-0 bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)]">
                          <tr>
                            <th className="px-3 py-1.5 font-medium">subject</th>
                            <th className="px-3 py-1.5 font-medium">{showPrepared ? 'modality' : 'kind'}</th>
                            <th className="px-3 py-1.5 font-medium">{showPrepared ? 'source_dir' : 'path'}</th>
                            {showPrepared && <th className="px-3 py-1.5 font-medium">description</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {showPrepared
                            ? prepareUnits.map((unit, index) => (
                                <tr key={`${asString(unit.key)}:${index}`} className="border-t border-[var(--color-border)]/60">
                                  <td className="px-3 py-1.5 font-mono text-[var(--color-text-primary)]">{asString(unit.key)}</td>
                                  <td className="px-3 py-1.5 text-[var(--color-text-muted)]">
                                    {asString(unit.modality) || '—'}
                                    <span className="ml-1 text-[10px]">· {asString(unit.instances)} inst</span>
                                  </td>
                                  <td className="max-w-[28rem] truncate px-3 py-1.5 font-mono text-[var(--color-text-muted)]" title={asString(unit.source_dir)}>
                                    {asString(unit.source_dir)}
                                  </td>
                                  <td className="max-w-[18rem] truncate px-3 py-1.5 text-[var(--color-text-muted)]" title={asString(unit.description)}>
                                    {asString(unit.description)}
                                  </td>
                                </tr>
                              ))
                            : discovery.subjects.map((subject) => (
                                <SubjectRow key={`${subject.kind}:${subject.path}`} subject={subject} />
                              ))}
                        </tbody>
                      </table>
                      {discovery.subjects.length === 0 && !showPrepared && (
                        <p className="px-3 py-4 text-xs text-[var(--color-text-muted)]">
                          {L('没有找到可运行的 subject。', 'No runnable subjects found.')}
                        </p>
                      )}
                    </div>
                  </div>
                  {prepareSkipped.length > 0 && (
                    <details className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2">
                      <summary className="cursor-pointer text-[11px] font-medium text-[var(--color-text-secondary)]">
                        {L(`跳过的序列（${prepareSkipped.length}）`, `Skipped series (${prepareSkipped.length})`)}
                      </summary>
                      <ul className="mt-1 space-y-0.5 text-[11px] text-[var(--color-text-muted)]">
                        {prepareSkipped.map((row, index) => (
                          <li key={`${asString(row.series)}:${index}`}>
                            <span className="font-mono">{asString(row.label) || asString(row.series)}</span>
                            {' · '}
                            {asString(row.reason)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}

                  {prepareAmbiguous.length > 0 && (
                    <details className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2">
                      <summary className="cursor-pointer text-[11px] font-medium text-amber-700 dark:text-amber-300">
                        {L(`待确认的研究（${prepareAmbiguous.length}）`, `Ambiguous studies (${prepareAmbiguous.length})`)}
                      </summary>
                      <div className="mt-1 space-y-2 text-[11px] text-amber-700 dark:text-amber-300">
                        {prepareAmbiguous.map((study, index) => (
                          <div key={`${asString(study.study)}:${index}`}>
                            <p className="font-mono">study {asString(study.study)}</p>
                            <ul className="ml-3 space-y-0.5">
                              {asRows(study.candidates).map((candidate, candidateIndex) => (
                                <li key={`${asString(candidate.series)}:${candidateIndex}`}>
                                  {asString(candidate.modality) || '?'} · {asString(candidate.description) || '—'} · {asString(candidate.instances)} inst
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

                  {prepareBlocked && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                      <p className="font-medium">
                        {L('这份 DICOM 数据需要先整理，不能直接进入计划。', 'This DICOM tree must be prepared before planning.')}
                      </p>
                      <p className="mt-1">
                        {L(
                          '当前向导只做了 dry-run 清点；跳过或待确认的序列不会被自动排除。请先用 Agent 执行 prepare_inputs，再把输入指向整理后的 data/seg-input。',
                          'The wizard only dry-ran the inventory; skipped or ambiguous series are not filtered automatically. Run prepare_inputs with the agent first, then point the input at the prepared data/seg-input.',
                        )}
                      </p>
                    </div>
                  )}

                  {(discovery.warnings.length > 0 || prepareWarnings.length > 0 || discovery.prepare_error) && (
                    <div className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                      {discovery.prepare_error && <p>{discovery.prepare_error}</p>}
                      {discovery.warnings.map((warning) => <p key={warning}>⚠ {warning}</p>)}
                      {prepareWarnings.map((warning) => <p key={warning}>⚠ {warning}</p>)}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
              <div className="space-y-3">
                {request?.input && (
                  <div className="rounded-lg border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/10 px-3 py-2 text-[11px] text-[var(--color-text-secondary)]">
                    {L(
                      `AI 已根据这次请求预填参数（${request.input}）。确认后点“预览计划”，改动后需要重新预览才能提交。`,
                      `The agent prefilled these options for ${request.input}. Preview the plan, and preview again after any change before starting.`,
                    )}
                  </div>
                )}
                {GROUP_ORDER.filter((group) => grouped.has(group)).map((group) => (
                  <details
                    key={group}
                    open={openGroups[group] ?? false}
                    onToggle={(event) => {
                      const isOpen = (event.currentTarget as HTMLDetailsElement).open
                      setOpenGroups((current) => ({ ...current, [group]: isOpen }))
                    }}
                    className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)]"
                  >
                    <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-[var(--color-text-primary)]">
                      {GROUP_LABEL[group]?.[zh ? 0 : 1] ?? group}
                    </summary>
                    <div className="grid gap-3 border-t border-[var(--color-border)] px-3 py-3 md:grid-cols-2">
                      {(grouped.get(group) ?? []).map((field) => (
                        <OptionControl
                          key={field.key}
                          field={field}
                          value={options[field.key]}
                          onChange={(value) => setOption(field.key, value)}
                          task={task}
                          classes={classes}
                          classesLoading={classesLoading === task}
                          roiSupported={roiSupported}
                          tasks={meta?.tasks ?? []}
                          gpuCount={Number(meta?.hardware?.gpu_count ?? 0)}
                          workspacePath={workspacePath}
                          zh={zh}
                          L={L}
                        />
                      ))}
                    </div>
                  </details>
                ))}
              </div>

              <div className="space-y-3">
                <div className="sticky top-0 space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3">
                  <p className="text-xs font-semibold text-[var(--color-text-primary)]">{L('当前选择', 'Current selection')}</p>
                  <InfoRow label={L('任务', 'Task')} value={selectedTask ? taskLabel(selectedTask) : task} />
                  <InfoRow
                    label={L('结构', 'Classes')}
                    value={
                      !roiSupported
                        ? L('该任务不支持 roi_subset', 'roi_subset is not supported for this task')
                        : asStringArray(options.roi_subset).length
                          ? `${asStringArray(options.roi_subset).length} / ${Object.keys(classes).length || '?'}`
                          : L('全部结构', 'All classes')
                    }
                  />
                  <InfoRow label={L('速度', 'Speed')} value={asString(options.speed) || 'standard'} />
                  <InfoRow label={L('设备', 'Device')} value={asString(options.device) || 'auto'} />
                  <InfoRow label={L('输出', 'Output')} value={asStringArray(options.output_type).join(', ') || 'nifti'} />
                  <InfoRow label={L('磁盘', 'Disk')} value={String(meta?.disk?.free_bytes ? `${formatBytes(Number(meta.disk.free_bytes))} free` : '—')} />
                  <InfoRow label={L('权重', 'Weights')} value={String(meta?.weights?.tasks_cached ?? '—')} />
                  <InfoRow label={L('License', 'License')} value={meta?.license?.set ? L('已配置', 'set') : L('未配置', 'missing')} />
                  {planError && <p className="text-[11px] text-[var(--color-error)]">{planError}</p>}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setStep(1)}
                      className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
                    >
                      {L('上一步', 'Back')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void previewPlan()}
                      disabled={!input.trim() || planning}
                      className="rounded-lg bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                      {planning ? L('预览中…', 'Previewing…') : L('预览计划', 'Preview plan')}
                    </button>
                    {plan && !planDirty && (
                      <button
                        type="button"
                        onClick={() => setStep(3)}
                        className="rounded-lg border border-[var(--color-accent)]/40 px-3 py-1.5 text-xs text-[var(--color-accent)] hover:bg-[var(--color-accent)]/10"
                      >
                        {L('查看计划', 'View plan')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 3 && plan && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <Stat label={L('subjects', 'Subjects')} value={String(plan.subject_count)} />
                <Stat
                  label={L('预计时间', 'Estimate')}
                  value={formatMinutes(plan.estimate?.wall_minutes_min, plan.estimate?.wall_minutes_max)}
                />
                <Stat label={L('磁盘', 'Disk')} value={formatBytes(plan.estimate?.disk_bytes)} />
                <Stat label={L('并行', 'Parallel')} value={String(plan.max_parallel ?? maxParallel)} />
              </div>

              <div className="grid gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4 text-xs md:grid-cols-2">
                <InfoRow label={L('run_id', 'run_id')} value={plan.run_id} mono />
                <InfoRow label={L('项目', 'Project')} value={plan.project_dir} mono />
                <InfoRow label={L('输入', 'Input')} value={plan.input} mono />
                <InfoRow label={L('输出', 'Output')} value={plan.output_root} mono />
              </div>

              {(plan.warnings?.length ?? 0) > 0 && (
                <div className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                  {plan.warnings?.map((warning) => <p key={warning}>⚠ {warning}</p>)}
                </div>
              )}

              <details className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3">
                <summary className="cursor-pointer text-xs font-medium text-[var(--color-text-primary)]">
                  {L('将提交的参数', 'Options to submit')}
                </summary>
                <pre className="mt-2 max-h-48 overflow-auto rounded border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] p-2 font-mono text-[10px] text-[var(--color-text-secondary)]">
                  {JSON.stringify(cleanOptions(options), null, 2)}
                </pre>
              </details>

              {plan.command_preview?.[0]?.command?.length ? (
                <details className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3">
                  <summary className="cursor-pointer text-xs font-medium text-[var(--color-text-primary)]">
                    {L('命令预览（第一个 subject）', 'Command preview (first subject)')}
                  </summary>
                  <pre className="mt-2 overflow-auto rounded border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] p-2 font-mono text-[10px] text-[var(--color-text-secondary)]">
                    {plan.command_preview[0].command.join(' ')}
                  </pre>
                </details>
              ) : null}

              {submitError && (
                <div className="rounded-lg border border-[var(--color-error)]/40 bg-[var(--color-error)]/10 px-3 py-2 text-xs text-[var(--color-error)]">
                  {submitError}
                </div>
              )}
              {submitted && (
                <div className="rounded-lg border border-[var(--color-success)]/40 bg-[var(--color-success)]/10 px-3 py-2 text-xs text-[var(--color-success)]">
                  <p className="font-medium">{L('已提交分割任务', 'Segmentation run submitted')} · {submitted.run_id}</p>
                  <p className="mt-1 font-mono break-all">{submitted.output_root}</p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
                >
                  {L('返回修改参数', 'Back to options')}
                </button>
                <button
                  type="button"
                  onClick={() => void previewPlan()}
                  disabled={planning}
                  className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
                >
                  {planning ? L('预览中…', 'Previewing…') : L('重新预览', 'Refresh plan')}
                </button>
                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={planDirty || submitting || Boolean(submitted)}
                  title={planDirty ? L('参数已修改，请先重新预览', 'Options changed; preview again first') : undefined}
                  className="ml-auto rounded-lg bg-[var(--color-accent)] px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {submitting ? L('提交中…', 'Submitting…') : L('开始分割', 'Start segmentation')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'warn' }) {
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2">
      <p className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">{label}</p>
      <p className={cn('mt-0.5 text-sm font-semibold', tone === 'warn' ? 'text-amber-600 dark:text-amber-300' : 'text-[var(--color-text-primary)]')}>{value}</p>
    </div>
  )
}

function InfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="shrink-0 text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">{label}</span>
      <span className={cn('min-w-0 truncate text-[11px] text-[var(--color-text-secondary)]', mono && 'font-mono')} title={value}>{value}</span>
    </div>
  )
}

function SubjectRow({ subject }: { subject: SegmentationDiscoveredSubject }) {
  return (
    <tr className="border-t border-[var(--color-border)]/60">
      <td className="px-3 py-1.5 font-mono text-[var(--color-text-primary)]">{subject.key}</td>
      <td className="px-3 py-1.5 text-[var(--color-text-muted)]">{subject.kind}</td>
      <td className="max-w-[28rem] truncate px-3 py-1.5 font-mono text-[var(--color-text-muted)]" title={subject.path}>{subject.path}</td>
    </tr>
  )
}

function OptionControl({
  field,
  value,
  onChange,
  task,
  classes,
  classesLoading,
  roiSupported,
  tasks,
  gpuCount,
  workspacePath,
  zh,
  L,
}: {
  field: SegmentationOptionField
  value: unknown
  onChange: (value: unknown) => void
  task: string
  classes: Record<string, string>
  classesLoading: boolean
  roiSupported: boolean
  tasks: SegmentationTaskInfo[]
  gpuCount: number
  workspacePath: string
  zh: boolean
  L: (cn: string, en: string) => string
}) {
  const label = fieldLabel(field, zh)
  const inputClass = 'w-full rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1 text-xs'
  const labelNode = (
    <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--color-text-secondary)]" title={field.help}>
      {label}
      <span className="font-mono text-[9px] text-[var(--color-text-muted)]">{field.flag}</span>
    </span>
  )

  if (field.kind === 'task') {
    return (
      <label className="space-y-1">
        {labelNode}
        <select value={asString(value) || 'total'} onChange={(event) => onChange(event.target.value)} className={inputClass}>
          {(tasks.length ? tasks : [{ task: 'total' }, { task: 'total_mr' }]).map((item) => (
            <option key={item.task} value={item.task}>{taskLabel(item)}</option>
          ))}
        </select>
      </label>
    )
  }

  if (field.kind === 'choice') {
    const values = field.key === 'device' && gpuCount > 0
      ? [...(field.values ?? []), ...Array.from({ length: gpuCount }, (_, index) => `gpu:${index}`)]
      : field.values ?? []
    return (
      <label className="space-y-1">
        {labelNode}
        <select value={asString(value)} onChange={(event) => onChange(event.target.value)} className={inputClass}>
          {field.default === null && <option value="">{L('默认', 'Default')}</option>}
          {values.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
    )
  }

  if (field.kind === 'flag' || field.kind === 'bool') {
    return (
      <label className="flex items-start gap-2 rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1.5">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
          className="mt-0.5"
        />
        <span className="min-w-0">
          <span className="block text-[11px] font-medium text-[var(--color-text-secondary)]">{label}</span>
          <span className="block text-[10px] text-[var(--color-text-muted)]" title={field.help}>{field.help}</span>
        </span>
      </label>
    )
  }

  if (field.kind === 'int') {
    return (
      <label className="space-y-1">
        {labelNode}
        <input
          type="number"
          min={field.min}
          max={field.max}
          value={asNumber(value) ?? ''}
          onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))}
          className={inputClass}
        />
      </label>
    )
  }

  if (field.kind === 'optional-int') {
    const enabled = value === true || typeof value === 'number'
    return (
      <div className="space-y-1">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => onChange(event.target.checked ? (typeof value === 'number' ? value : true) : null)}
          />
          {labelNode}
        </label>
        {enabled && (
          <input
            type="number"
            min={field.min}
            value={typeof value === 'number' ? value : ''}
            placeholder={L('默认值', 'Default')}
            onChange={(event) => onChange(event.target.value === '' ? true : Number(event.target.value))}
            className={inputClass}
          />
        )}
      </div>
    )
  }

  if (field.kind === 'class-list') {
    return (
      <div className="space-y-1 md:col-span-2">
        <div className="flex items-center justify-between gap-2">
          {labelNode}
          <span className="text-[10px] text-[var(--color-text-muted)]">
            {asStringArray(value).length ? L(`已选 ${asStringArray(value).length}`, `${asStringArray(value).length} selected`) : L('全部', 'All')}
          </span>
        </div>
        {!roiSupported ? (
          <p className="rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-2 py-1.5 text-[10px] text-[var(--color-text-muted)]">
            {L('roi_subset 只支持 total / total_mr。', 'roi_subset is supported only for total / total_mr.')}
          </p>
        ) : (
          <ClassPicker
            classes={classes}
            loading={classesLoading}
            value={asStringArray(value)}
            onChange={onChange}
            zh={zh}
            L={L}
          />
        )}
      </div>
    )
  }

  if (field.kind === 'path') {
    return (
      <label className="space-y-1 md:col-span-2">
        {labelNode}
        <PathInput
          value={asString(value)}
          onChange={(next) => onChange(next || null)}
          root="workspace"
          initialPath={workspacePath}
          placeholder={field.help}
        />
      </label>
    )
  }

  if (field.kind === 'string-list') {
    const values = field.values ?? []
    if (values.length) {
      const selected = asStringArray(value)
      return (
        <div className="space-y-1 md:col-span-2">
          {labelNode}
          <div className="flex flex-wrap gap-3">
            {values.map((item) => (
              <label key={item} className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-secondary)]">
                <input
                  type="checkbox"
                  checked={selected.includes(item)}
                  onChange={(event) => {
                    const next = event.target.checked
                      ? [...selected, item]
                      : selected.filter((entry) => entry !== item)
                    onChange(next)
                  }}
                />
                {item}
              </label>
            ))}
          </div>
        </div>
      )
    }
    return (
      <label className="space-y-1 md:col-span-2">
        {labelNode}
        <textarea
          value={asStringArray(value).join('\n')}
          onChange={(event) => onChange(event.target.value.split('\n').map((item) => item.trim()).filter(Boolean))}
          placeholder={field.help}
          className={cn(inputClass, 'h-16 resize-y font-mono')}
        />
      </label>
    )
  }

  return (
    <label className="space-y-1">
      {labelNode}
      <input value={asString(value)} onChange={(event) => onChange(event.target.value)} className={inputClass} />
    </label>
  )
}

function ClassPicker({
  classes,
  loading,
  value,
  onChange,
  zh,
  L,
}: {
  classes: Record<string, string>
  loading: boolean
  value: string[]
  onChange: (value: string[]) => void
  zh: boolean
  L: (cn: string, en: string) => string
}) {
  const [search, setSearch] = useState('')
  const entries = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return Object.entries(classes)
      .map(([index, name]) => ({ index, name }))
      .filter((entry) => !needle || entry.name.toLowerCase().includes(needle))
  }, [classes, search])

  return (
    <div className="rounded border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-2">
      <input
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={L('搜索器官 / 结构…', 'Search organs / structures…')}
        className="mb-2 w-full rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2 py-1 text-[11px]"
      />
      {loading && <p className="py-2 text-[10px] text-[var(--color-text-muted)]">{L('加载 class 列表…', 'Loading classes…')}</p>}
      {!loading && entries.length === 0 && (
        <p className="py-2 text-[10px] text-[var(--color-text-muted)]">{L('没有匹配的 class', 'No matching classes')}</p>
      )}
      <div className="max-h-40 overflow-auto">
        {entries.map((entry) => (
          <label key={entry.name} className="flex items-center gap-2 py-0.5 text-[11px] text-[var(--color-text-secondary)]">
            <input
              type="checkbox"
              checked={value.includes(entry.name)}
              onChange={(event) => {
                const next = event.target.checked
                  ? [...value, entry.name]
                  : value.filter((item) => item !== entry.name)
                onChange(Array.from(new Set(next)))
              }}
            />
            <span className="font-mono text-[10px] text-[var(--color-text-muted)]">{entry.index}</span>
            {entry.name}
          </label>
        ))}
      </div>
      <div className="mt-1 flex gap-2 text-[10px]">
        <button type="button" className="text-[var(--color-accent)]" onClick={() => onChange(Object.values(classes))}>
          {L('全选', 'Select all')}
        </button>
        <button type="button" className="text-[var(--color-accent)]" onClick={() => onChange([])}>
          {L('清空', 'Clear')}
        </button>
      </div>
    </div>
  )
}
