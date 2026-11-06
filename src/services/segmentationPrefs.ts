/** Advanced TotalSegmentator options that survive across segmentation runs. */

const STORAGE_KEY = 'mira:segmentation:advanced:v1'

/**
 * Everything that is hardware or machine preference rather than per-dataset
 * choice. Task, regions, output format and preview stay in the card.
 */
export const ADVANCED_KEYS = [
  'device',
  'speed',
  'model_size',
  'statistics',
  'stats_include_incomplete',
  'statistics_extra',
  'stats_aggregation',
  'robust_crop',
  'higher_order_resampling',
  'remove_small_blobs',
  'nr_thr_resamp',
  'nr_thr_saving',
  'save_probabilities',
  'body_seg',
  'force_split',
  'extra_args',
] as const

export type SegmentationAdvanced = Partial<Record<(typeof ADVANCED_KEYS)[number], unknown>>

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** The saved advanced options, or ``null`` when the user has never run a batch. */
export function loadSegmentationAdvanced(): SegmentationAdvanced | null {
  const raw = storage()?.getItem(STORAGE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as SegmentationAdvanced) : null
  } catch {
    return null
  }
}

/** Persist the advanced subset of a full option object. */
export function saveSegmentationAdvanced(options: Record<string, unknown>): SegmentationAdvanced {
  const advanced: SegmentationAdvanced = {}
  for (const key of ADVANCED_KEYS) {
    if (options[key] !== undefined) advanced[key] = options[key]
  }
  storage()?.setItem(STORAGE_KEY, JSON.stringify(advanced))
  return advanced
}
