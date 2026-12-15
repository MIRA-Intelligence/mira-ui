import { t } from '@/i18n'
import type { Language } from '@/stores/settingsStore'

export function EngineSettingStatus({ lang, feature, error }: {
  lang: Language
  feature: string
  error: string | null
}) {
  const message = !error ? 'settingsFeatureLoading'
    : error === 'unsupported' ? 'settingsFeatureUnsupported' : 'settingsFeatureFailed'
  return <p role="status" className="text-sm text-[var(--color-text-muted)]">{t(message, lang, { feature })}</p>
}
