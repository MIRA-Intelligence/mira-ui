import { useEffect, useMemo, useState } from 'react'

import {
  discoverSegmentationData,
  fetchSegmentationOptions,
  fetchSegmentationTaskClasses,
  planSegmentation,
  submitSegmentation,
} from '@/services/segmentationWizard'
import {
  loadSegmentationAdvanced,
  saveSegmentationAdvanced,
} from '@/services/segmentationPrefs'
import { fetchMcpManifest } from '@/services/mcp'
import { useSettingsStore } from '@/stores/settingsStore'
import type {
  McpUiManifest,
  SegmentationDiscoveryResponse,
  SegmentationOptionsResponse,
  SegmentationPlanResponse,
  SegmentationSubmitResponse,
  SegmentationWizardRequest,
} from '@/types'

const SPEEDS = ['standard', 'fast', 'fastest'] as const
const DEVICES = ['gpu', 'cpu', 'auto'] as const

/** One line the card can show under a task chip. The code stays visible too. */
const TASK_EXPLAIN: Record<string, [string, string]> = {
  total: ['CT 全身分割，117 个器官与骨骼结构，常规 CT 首选', 'Whole-body CT, 117 organs and bones; the default for CT'],
  total_v3: ['CT 全身分割 v3，类别与 total 相同', 'Whole-body CT v3, same classes as total'],
  total_mr: ['MR 全身分割，50 个器官与骨骼结构，常规 MRI 首选', 'Whole-body MR, 50 organs and bones; the default for MR'],
  lung_vessels: ['肺血管与肺叶，适合胸部 CT', 'Lung vessels and lobes; thoracic CT'],
  lung_nodules: ['肺结节候选，适合胸部 CT', 'Lung nodule candidates; thoracic CT'],
  heartchambers_highres: ['高分辨率心脏腔室，适合心脏 CT', 'High-resolution heart chambers; cardiac CT'],
  coronary_arteries: ['冠状动脉，适合心脏 CT（需 license）', 'Coronary arteries; cardiac CT (license required)'],
  liver_segments: ['肝段划分，适合上腹部 CT', 'Liver segments; upper-abdomen CT'],
  liver_vessels: ['肝血管，适合上腹部 CT', 'Liver vessels; upper-abdomen CT'],
  liver_lesions: ['肝病灶，适合上腹部 CT', 'Liver lesions; upper-abdomen CT'],
  kidney_cysts: ['肾囊肿，适合腹部 CT', 'Kidney cysts; abdominal CT'],
  brain_structures: ['颅内结构，适合头颅 CT', 'Intracranial structures; head CT'],
  cerebral_bleed: ['脑出血，适合头颅 CT', 'Cerebral bleed; head CT'],
  vertebrae_mr: ['椎体与椎间盘，适合脊柱 MRI', 'Vertebrae and discs; spine MR'],
  vertebrae_pp: ['椎体后处理版，适合脊柱 CT', 'Vertebrae, post-processing variant; spine CT'],
  tissue_types: ['CT 组织类型（皮下/肌肉/骨等）', 'CT tissue types (fat, muscle, bone, ...)'],
  tissue_types_mr: ['MR 组织类型（皮下/肌肉等）', 'MR tissue types (fat, muscle, ...)'],
  appendicular_bones: ['四肢骨，适合四肢 CT', 'Appendicular bones; limb CT'],
  appendicular_bones_mr: ['四肢骨，适合四肢 MRI', 'Appendicular bones; limb MR'],
  thigh_shoulder_muscles: ['大腿与肩部肌肉，适合相应 CT', 'Thigh and shoulder muscles; matching CT'],
  thigh_shoulder_muscles_mr: ['大腿与肩部肌肉，适合相应 MRI', 'Thigh and shoulder muscles; matching MR'],
  body: ['身体轮廓，仅 2 类，速度快', 'Body contour, 2 classes; fast'],
  body_mr: ['身体轮廓，仅 2 类，速度快', 'Body contour, 2 classes; fast'],
}

/** Region presets for the two tasks that accept ``roi_subset``. */
const REGION_PRESETS: Array<{
  id: string
  zh: string
  en: string
  match?: (name: string) => boolean
}> = [
  { id: 'all', zh: '全部结构', en: 'All structures' },
  {
    id: 'abdomen',
    zh: '腹部器官',
    en: 'Abdominal organs',
    match: (name) =>
      new Set([
        'liver', 'spleen', 'kidney_left', 'kidney_right', 'pancreas', 'gallbladder',
        'stomach', 'esophagus', 'duodenum', 'small_bowel', 'colon', 'urinary_bladder',
        'prostate', 'adrenal_gland_left', 'adrenal_gland_right',
        'portal_vein_and_splenic_vein',
      ]).has(name),
  },
  {
    id: 'thorax',
    zh: '胸部器官',
    en: 'Thoracic organs',
    match: (name) =>
      new Set([
        'lung_left', 'lung_right', 'lung_upper_lobe_left', 'lung_lower_lobe_left',
        'lung_middle_lobe_right', 'lung_lower_lobe_right', 'heart', 'aorta',
        'pulmonary_vein', 'superior_vena_cava', 'inferior_vena_cava', 'trachea',
        'esophagus', 'thyroid_gland',
      ]).has(name),
  },
  {
    id: 'vessels',
    zh: '心血管',
    en: 'Heart & vessels',
    match: (name) =>
      new Set([
        'heart', 'aorta', 'pulmonary_vein', 'superior_vena_cava', 'inferior_vena_cava',
        'brachiocephalic_trunk', 'subclavian_artery_left', 'subclavian_artery_right',
        'common_carotid_artery_left', 'common_carotid_artery_right',
        'iliac_artery_left', 'iliac_artery_right', 'iliac_vena_left', 'iliac_vena_right',
        'portal_vein_and_splenic_vein', 'atrial_appendage_left',
      ]).has(name),
  },
  {
    id: 'bones',
    zh: '骨骼',
    en: 'Bones',
    match: (name) =>
      /^(vertebrae|rib_|hip_|femur_|humerus_|clavicula_|scapula_|sacrum|skull|sternum)/.test(name),
  },
]

const PATH_KEYWORDS: Array<[RegExp, string[]]> = [
  [/lung|thorax|chest|肺|胸/, ['lung_vessels', 'lung_nodules']],
  [/liver|hepato|肝/, ['liver_segments', 'liver_vessels', 'liver_lesions']],
  [/kidney|renal|肾/, ['kidney_cysts']],
  [/heart|cardiac|coronary|心/, ['heartchambers_highres', 'coronary_arteries']],
  [/brain|head|skull|脑|头/, ['brain_structures', 'cerebral_bleed']],
  [/vertebra|spine|椎|脊柱/, ['vertebrae_mr', 'vertebrae_pp']],
  [/femur|hip|thigh|shoulder|股骨|髋|肩/, ['appendicular_bones', 'thigh_shoulder_muscles']],
]

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`
}

function formatEstimate(plan: SegmentationPlanResponse | null): string | null {
  const estimate = plan?.estimate
  if (!estimate) return null
  const minutes = [estimate.wall_minutes_min, estimate.wall_minutes_max].filter(
    (value): value is number => typeof value === 'number',
  )
  const parts: string[] = []
  if (minutes.length === 2) parts.push(`${minutes[0]}–${minutes[1]} min`)
  if (estimate.disk_bytes) parts.push(formatBytes(estimate.disk_bytes))
  return parts.length > 0 ? parts.join(' · ') : null
}

/** CT or MR, from the task the agent picked or from the file / folder name. */
function inferModality(task: string, meta: SegmentationOptionsResponse | null, input: string): 'ct' | 'mr' | '' {
  const modality = meta?.tasks.find((item) => item.task === task)?.modality?.toLowerCase()
  if (modality === 'ct' || modality === 'mr') return modality
  const path = input.toLowerCase()
  if (/(^|[^a-z])(mri?|t1|t2|flair|dwi|adc|dixon|inphase|outphase|swi)/.test(path)) return 'mr'
  if (/(^|[^a-z])(ct|cbct|dexa)/.test(path)) return 'ct'
  return ''
}

function Chip({
  active,
  children,
  onClick,
  title,
}: {
  active: boolean
  children: React.ReactNode
  onClick: () => void
  title?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`rounded-full border px-2.5 py-0.5 text-[11px] transition ${
        active
          ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
          : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/60'
      }`}
      aria-pressed={active}
    >
      {children}
    </button>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-1.5">
      <span className="w-14 shrink-0 pt-0.5 text-[11px] text-[var(--color-text-muted)]">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
    </div>
  )
}

function optionList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function SegmentationInlineCard({
  request,
  onClose,
  onOpenFull,
}: {
  request: SegmentationWizardRequest
  onClose: () => void
  onOpenFull: (request: SegmentationWizardRequest) => void
}) {
  const lang = useSettingsStore((state) => state.language)
  const zh = request.locale ? request.locale === 'zh' : lang === 'zh'
  const L = (cn: string, en: string) => (zh ? cn : en)

  const input = request.input ?? ''
  const projectDir = request.project_dir ?? undefined
  const experiment = request.experiment ?? undefined
  const maxParallel = request.max_parallel

  const savedAdvanced = useMemo(loadSegmentationAdvanced, [])
  const initialOptions = useMemo(
    () => ({
      ...(savedAdvanced ?? {}),
      ...(request.plan?.options ?? {}),
      ...(request.options ?? {}),
    }),
    [request, savedAdvanced],
  )
  const [options, setOptions] = useState<Record<string, unknown>>(initialOptions)
  const [showAdvanced, setShowAdvanced] = useState(savedAdvanced === null)
  const [showAllTasks, setShowAllTasks] = useState(false)
  const [manifest, setManifest] = useState<McpUiManifest | null>(null)
  const [meta, setMeta] = useState<SegmentationOptionsResponse | null>(null)
  const [classesByTask, setClassesByTask] = useState<Record<string, Record<string, string>>>({})
  const [discovery, setDiscovery] = useState<SegmentationDiscoveryResponse | null>(null)
  const [discovering, setDiscovering] = useState(false)
  const [discoverError, setDiscoverError] = useState<string | null>(null)
  const [plan, setPlan] = useState<SegmentationPlanResponse | null>(request.plan ?? null)
  const [dirty, setDirty] = useState(!request.plan)
  const [planning, setPlanning] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState<SegmentationSubmitResponse | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void fetchMcpManifest('segmentation')
      .then((data) => {
        if (!cancelled) setManifest(data.manifest ?? null)
      })
      .catch(() => {
        if (!cancelled) setManifest(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetchSegmentationOptions()
      .then((data) => {
        if (cancelled) return
        setMeta(data)
        if (savedAdvanced === null) {
          setOptions((current) => ({ ...(data.defaults ?? {}), ...current }))
        }
      })
      .catch(() => {
        if (!cancelled) setMeta(null)
      })
    return () => {
      cancelled = true
    }
  }, [savedAdvanced])

  useEffect(() => {
    if (!input) return
    let cancelled = false
    setDiscovering(true)
    setDiscoverError(null)
    void discoverSegmentationData({ input, project_dir: projectDir })
      .then((data) => {
        if (!cancelled) setDiscovery(data)
      })
      .catch((error: unknown) => {
        if (!cancelled) setDiscoverError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (!cancelled) setDiscovering(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, projectDir])

  const task = typeof options.task === 'string' && options.task ? options.task : 'total'
  const device = typeof options.device === 'string' ? options.device : 'auto'
  const speed = typeof options.speed === 'string' ? options.speed : 'standard'
  const statistics = options.statistics !== false
  const multilabel = options.ml === true
  const preview = options.preview === true
  const roiSubset = optionList(options.roi_subset)
  const supportsRoi = task === 'total' || task === 'total_mr'

  useEffect(() => {
    if (classesByTask[task]) return
    let cancelled = false
    void fetchSegmentationTaskClasses(task)
      .then((classes) => {
        if (!cancelled) setClassesByTask((current) => ({ ...current, [task]: classes }))
      })
      .catch(() => {
        if (!cancelled) setClassesByTask((current) => ({ ...current, [task]: {} }))
      })
    return () => {
      cancelled = true
    }
  }, [task, classesByTask])

  const modality = inferModality(task, meta, input)
  const classes = classesByTask[task] ?? {}
  const classNames = useMemo(() => Object.values(classes), [classes])

  const explainFor = (name: string): [string, string] | undefined => {
    const localized = manifest?.task_explanations?.[name]
    if (localized) {
      const fallback = localized.en ?? localized.zh ?? name
      return [localized.zh ?? fallback, localized.en ?? fallback]
    }
    return TASK_EXPLAIN[name]
  }

  const regionPresets = useMemo(() => {
    if (!manifest?.regions?.length) return REGION_PRESETS
    return manifest.regions.map((item) => {
      const classes = item.classes ? new Set(item.classes) : null
      const pattern = item.pattern ? new RegExp(item.pattern) : null
      return {
        id: item.id,
        zh: item.label?.zh ?? item.id,
        en: item.label?.en ?? item.id,
        match: classes
          ? (name: string) => classes.has(name)
          : pattern
            ? (name: string) => pattern.test(name)
            : undefined,
      }
    })
  }, [manifest])

  const pathKeywords = useMemo(() => (
    manifest?.recommendations?.length
      ? manifest.recommendations.map((item) => [new RegExp(item.pattern, 'i'), item.tasks] as [RegExp, string[]])
      : PATH_KEYWORDS
  ), [manifest])

  const taskChoices = useMemo(() => {
    const known = meta?.tasks ?? []
    const family = modality === 'mr' ? 'total_mr' : modality === 'ct' ? 'total' : ''
    const fallbackFamily = modality === '' ? ['total', 'total_mr'] : []
    const keywords: string[] = []
    for (const [pattern, names] of pathKeywords) {
      if (pattern.test(input.toLowerCase())) keywords.push(...names)
    }
    const sameModality = known.filter(
      (item) => !modality || (item.modality ?? '').toLowerCase() === modality,
    ).sort((a, b) => (b.class_count ?? 0) - (a.class_count ?? 0))
    const picks = [task, family, ...fallbackFamily, ...keywords, ...sameModality.map((item) => item.task)]
    const deduped = Array.from(new Set(picks.filter(Boolean)))
    return deduped.filter((name) => !known.length || known.some((item) => item.task === name)).slice(0, 4)
  }, [meta, task, modality, input, pathKeywords])

  const allTasks = useMemo(() => {
    const known = meta?.tasks ?? []
    const filtered = modality
      ? known.filter((item) => (item.modality ?? '').toLowerCase() === modality)
      : known
    return [...filtered].sort((a, b) => (b.class_count ?? 0) - (a.class_count ?? 0))
  }, [meta, modality])

  const regions = useMemo(
    () =>
      regionPresets.map((preset) => ({
        ...preset,
        matched: preset.match ? classNames.filter(preset.match) : [],
      })).filter((preset) => preset.id === 'all' || preset.matched.length > 0),
    [classNames, regionPresets],
  )

  const activeRegion =
    roiSubset.length === 0
      ? 'all'
      : regions.find(
          (preset) =>
            preset.matched.length > 0 &&
            preset.matched.length === roiSubset.length &&
            preset.matched.every((name) => roiSubset.includes(name)),
        )?.id ?? 'custom'

  const update = (patch: Record<string, unknown>) => {
    setOptions((current) => ({ ...current, ...patch }))
    setDirty(true)
    setSubmitted(null)
    setSubmitError(null)
  }

  const chooseTask = (next: string) => {
    if (next === task) return
    update({ task: next, roi_subset: [] })
  }

  const chooseRegion = (preset: (typeof regions)[number]) => {
    update({ roi_subset: preset.id === 'all' ? [] : preset.matched })
  }

  const previewPlan = async () => {
    setPlanning(true)
    setPlanError(null)
    try {
      saveSegmentationAdvanced(options)
      const next = await planSegmentation({
        input,
        project_dir: projectDir,
        experiment,
        options,
        max_parallel: maxParallel,
      })
      setPlan(next)
      setDirty(false)
    } catch (error) {
      setPlanError(error instanceof Error ? error.message : String(error))
    } finally {
      setPlanning(false)
    }
  }

  const start = async () => {
    setSubmitting(true)
    setSubmitError(null)
    try {
      saveSegmentationAdvanced(options)
      setSubmitted(
        await submitSegmentation({
          input,
          project_dir: projectDir,
          experiment,
          options,
          max_parallel: maxParallel,
        }),
      )
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error))
    } finally {
      setSubmitting(false)
    }
  }

  const subjectCount = discovery?.subjects.length ?? plan?.subject_count
  const skippedCount = discovery?.skipped.length ?? plan?.skipped?.length ?? 0
  const warnings = [...(discovery?.warnings ?? []), ...(plan?.warnings ?? [])]
  const estimate = formatEstimate(plan)
  const explain = explainFor(task)
  const taskCount = meta?.tasks.find((item) => item.task === task)?.class_count
  const advancedSummary = [
    device,
    speed,
    statistics ? L('统计开', 'stats on') : L('统计关', 'stats off'),
  ].join(' · ')

  return (
    <aside
      className="mx-4 mb-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-3 py-2.5 shadow-sm"
      aria-label={L('分割设置', 'Segmentation settings')}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-sm">🧠</span>
          <span className="text-xs font-semibold text-[var(--color-text-primary)]">
            {L('分割设置', 'Segmentation settings')}
          </span>
          {discovering && (
            <span className="text-[11px] text-[var(--color-text-muted)]">
              {L('正在清点数据…', 'Scanning data…')}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() =>
              onOpenFull({
                ...request,
                input,
                project_dir: projectDir ?? null,
                experiment: experiment ?? null,
                options,
                requestedAt: Date.now(),
              })
            }
            className="rounded-md border border-[var(--color-border)] px-2 py-0.5 text-[11px] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]/60"
          >
            {L('全部参数', 'All options')}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={L('关闭', 'Close')}
            className="rounded-md px-1.5 py-0.5 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
          >
            ×
          </button>
        </div>
      </div>

      <p className="mt-1 flex min-w-0 items-center gap-2 text-[11px] text-[var(--color-text-muted)]">
        <span className="min-w-0 flex-1 truncate font-mono" title={input}>
          {input || L('未指定数据路径', 'No input path')}
        </span>
        <span className="shrink-0">
          {subjectCount != null
            ? L(`找到 ${subjectCount} 个受试者`, `${subjectCount} subjects found`)
            : ''}
          {skippedCount > 0 ? L(`，跳过 ${skippedCount} 项`, `, ${skippedCount} skipped`) : ''}
        </span>
        <button
          type="button"
          onClick={() => onOpenFull({ ...request, requestedAt: Date.now() })}
          className="shrink-0 underline hover:text-[var(--color-text-primary)]"
        >
          {L('修改', 'Change')}
        </button>
      </p>

      {discovery && (discovery.subjects.length > 0 || discovery.skipped.length > 0) && (
        <details className="mt-1 rounded-md border border-[var(--color-border)] px-2 py-1">
          <summary className="cursor-pointer text-[11px] text-[var(--color-text-secondary)]">
            {L(
              `已找到 ${discovery.subjects.length} 个受试者，查看清单`,
              `Found ${discovery.subjects.length} subjects — review list`,
            )}
          </summary>
          <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto">
            {discovery.subjects.map((subject) => (
              <li key={subject.key} className="flex min-w-0 gap-2 text-[10px]" title={subject.path}>
                <span className="shrink-0 font-mono text-[var(--color-text-secondary)]">{subject.key}</span>
                <span className="truncate text-[var(--color-text-muted)]">{subject.path}</span>
              </li>
            ))}
            {discovery.skipped.map((path) => (
              <li key={path} className="truncate text-[10px] text-[var(--color-text-muted)]" title={path}>
                {L('跳过：', 'Skipped: ')}{path}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-2 space-y-1.5">
        <Row label={L('任务', 'Task')}>
          {taskChoices.map((value) => (
            <Chip
              key={value}
              active={value === task}
              onClick={() => chooseTask(value)}
              title={explainFor(value)?.[zh ? 0 : 1] ?? value}
            >
              <span className="font-mono">{value}</span>
            </Chip>
          ))}
          <button
            type="button"
            onClick={() => setShowAllTasks((value) => !value)}
            className="text-[11px] text-[var(--color-accent)] underline"
          >
            {showAllTasks ? L('收起任务', 'Fewer tasks') : L('更多任务', 'More tasks')}
          </button>
        </Row>
        <p className="-mt-0.5 pl-[3.6rem] text-[11px] text-[var(--color-text-muted)]">
          {explain ? explain[zh ? 0 : 1] : `${task}${taskCount ? ` · ${taskCount} classes` : ''}`}
          {' · '}
          <span className="font-mono">{task}</span>
        </p>
        {showAllTasks && (
          <div className="ml-[3.6rem] max-h-32 overflow-y-auto rounded-lg border border-[var(--color-border)] p-1.5">
            <div className="flex flex-wrap gap-1">
              {allTasks.map((item) => (
                <Chip
                  key={item.task}
                  active={item.task === task}
                  onClick={() => chooseTask(item.task)}
                  title={explainFor(item.task)?.[zh ? 0 : 1] ?? item.task}
                >
                  <span className="font-mono">{item.task}</span>
                  {item.class_count != null && <span className="ml-1 opacity-60">{item.class_count}</span>}
                </Chip>
              ))}
            </div>
          </div>
        )}

        <Row label={L('区域', 'Regions')}>
          {supportsRoi ? (
            <>
              {regions.map((preset) => (
                <Chip
                  key={preset.id}
                  active={activeRegion === preset.id}
                  onClick={() => chooseRegion(preset)}
                  title={preset.id === 'all' ? L('不限制，输出全部类别', 'No subset; output every class') : undefined}
                >
                  {zh ? preset.zh : preset.en}
                  {preset.id !== 'all' && <span className="ml-1 opacity-60">{preset.matched.length}</span>}
                </Chip>
              ))}
              <button
                type="button"
                onClick={() => onOpenFull({ ...request, options, requestedAt: Date.now() })}
                className="text-[11px] text-[var(--color-accent)] underline"
              >
                {activeRegion === 'custom'
                  ? L(`自定义 ${roiSubset.length} 项`, `Custom ${roiSubset.length}`)
                  : L('自定义', 'Custom')}
              </button>
            </>
          ) : (
            <span className="text-[11px] text-[var(--color-text-muted)]">
              {L(
                `该任务固定输出全部 ${taskCount ?? ''} 个类别，不支持筛选区域`,
                `This task always outputs all ${taskCount ?? ''} classes; no region subset`,
              )}
            </span>
          )}
        </Row>
        {supportsRoi && roiSubset.length > 0 && (
          <p className="-mt-0.5 pl-[3.6rem] truncate text-[11px] text-[var(--color-text-muted)]" title={roiSubset.join(', ')}>
            {roiSubset.join(', ')}
          </p>
        )}

        <Row label={L('输出', 'Output')}>
          <Chip
            active={!multilabel}
            onClick={() => update({ ml: false, output_type: ['nifti'] })}
            title={L('每个结构一个 .nii.gz，便于按类读取', 'One .nii.gz per class; easiest to read per structure')}
          >
            {L('每类一个文件', 'One file per class')}
          </Chip>
          <Chip
            active={multilabel}
            onClick={() => update({ ml: true, output_type: ['nifti'] })}
            title={L('所有结构合并在一个多标签 .nii.gz', 'All classes in one multilabel .nii.gz')}
          >
            <span className="font-mono">multilabel</span>
          </Chip>
        </Row>

        <Row label={L('预览图', 'Preview')}>
          <Chip active={preview} onClick={() => update({ preview: true })}>
            {L('生成 PNG', 'PNG')}
          </Chip>
          <Chip active={!preview} onClick={() => update({ preview: false })}>
            {L('不需要', 'Off')}
          </Chip>
        </Row>

        <Row label={L('高级', 'Advanced')}>
          <span className="text-[11px] text-[var(--color-text-muted)]">{advancedSummary}</span>
          <button
            type="button"
            onClick={() => setShowAdvanced((value) => !value)}
            className="text-[11px] text-[var(--color-accent)] underline"
          >
            {showAdvanced ? L('收起', 'Hide') : L('展开', 'Edit')}
          </button>
          {showAdvanced && (
            <span className="text-[11px] text-[var(--color-text-muted)]">
              {L('（保存后下次自动复用）', '(saved and reused next time)')}
            </span>
          )}
        </Row>
        {showAdvanced && (
          <div className="space-y-1.5 pl-[3.6rem]">
            <Row label={L('设备', 'Device')}>
              {DEVICES.map((value) => (
                <Chip key={value} active={value === device} onClick={() => update({ device: value })}>
                  {value}
                </Chip>
              ))}
            </Row>
            <Row label={L('速度', 'Speed')}>
              {SPEEDS.map((value) => (
                <Chip key={value} active={value === speed} onClick={() => update({ speed: value })}>
                  {value}
                </Chip>
              ))}
            </Row>
            <Row label={L('统计', 'Stats')}>
              <Chip active={statistics} onClick={() => update({ statistics: true })}>
                {L('体积统计', 'Volume stats')}
              </Chip>
              <Chip active={!statistics} onClick={() => update({ statistics: false })}>
                {L('关闭', 'Off')}
              </Chip>
            </Row>
          </div>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-2">
        <div className="min-w-0 text-[11px] text-[var(--color-text-muted)]">
          {plan && !dirty ? (
            <span>
              {L(
                `计划：${plan.subject_count} 个受试者${estimate ? ` · 约 ${estimate}` : ''}`,
                `Plan: ${plan.subject_count} subjects${estimate ? ` · ~${estimate}` : ''}`,
              )}
            </span>
          ) : dirty && plan ? (
            <span className="text-amber-600 dark:text-amber-400">
              {L('参数已修改，请重新预览', 'Options changed, preview again')}
            </span>
          ) : (
            <span>{L('确认后先预览计划', 'Preview the plan before starting')}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void previewPlan()}
            disabled={!input || planning || submitting}
            className="rounded-md border border-[var(--color-border)] px-2.5 py-1 text-[11px] disabled:opacity-50"
          >
            {planning ? L('预览中…', 'Previewing…') : L('预览计划', 'Preview')}
          </button>
          <button
            type="button"
            onClick={() => void start()}
            disabled={!plan || dirty || planning || submitting}
            className="rounded-md bg-[var(--color-accent)] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
          >
            {submitting ? L('提交中…', 'Submitting…') : L('开始分割', 'Start')}
          </button>
        </div>
      </div>

      {discoverError && <p className="mt-1 text-[11px] text-red-500">{discoverError}</p>}
      {planError && <p className="mt-1 text-[11px] text-red-500">{planError}</p>}
      {submitError && <p className="mt-1 text-[11px] text-red-500">{submitError}</p>}
      {warnings.slice(0, 3).map((warning) => (
        <p key={warning} className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
          ⚠ {warning}
        </p>
      ))}
      {submitted && (
        <p className="mt-1 text-[11px] text-emerald-600 dark:text-emerald-400">
          {L(
            `已提交：${submitted.run_id}（${submitted.subject_count} 个受试者）`,
            `Submitted: ${submitted.run_id} (${submitted.subject_count} subjects)`,
          )}{' '}
          <button type="button" onClick={onClose} className="underline">
            {L('收起', 'Dismiss')}
          </button>
        </p>
      )}
    </aside>
  )
}
