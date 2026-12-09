import { useState } from 'react'
import { t } from '@/i18n'
import { useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { PrimaryButton, SecondaryButton } from './MiraLoginFlow'

// After signing in while another provider already works, the engine keeps
// that provider; this asks whether to switch the primary model to Mira AI.
// (Inside the sign-in dialog the same question is part of the flow.)
export function MiraSwitchPrompt() {
  const lang = useSettingsStore((s) => s.language)
  const runtimeConfig = useSettingsStore((s) => s.runtimeConfig)
  const deploymentMode = useSettingsStore((s) => s.deploymentMode)
  const switchOffer = useAccountStore((s) => s.switchOffer)
  const phase = useAccountStore((s) => s.phase)
  const dialog = useAccountStore((s) => s.dialog)
  const recommended = useAccountStore((s) => s.account?.me?.recommended_model ?? null)
  const error = useAccountStore((s) => s.actionError)
  const dismiss = useAccountStore((s) => s.dismissSwitchOffer)
  const [busy, setBusy] = useState(false)

  if (!switchOffer || phase !== 'signedIn' || dialog || deploymentMode === 'teamServer') return null

  const providerName = runtimeConfig?.runtime.provider ?? ''
  const provider = runtimeConfig?.providers[providerName]?.display_name || providerName
  const confirm = async () => {
    setBusy(true)
    try {
      await useAccountStore.getState().useMiraAI()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      role="dialog"
      aria-labelledby="mira-switch-title"
      className="fixed bottom-10 right-4 z-[120] w-[340px] max-w-[calc(100vw-32px)] rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4 shadow-2xl space-y-3"
    >
      <h2 id="mira-switch-title" className="text-sm font-semibold text-[var(--color-text-primary)]">{t('accountSwitchTitle', lang)}</h2>
      <p className="text-xs leading-relaxed text-[var(--color-text-secondary)]">
        {provider
          ? t('accountSwitchBody', lang, { provider, model: recommended ?? 'Mira AI' })
          : t('accountSwitchBodyNoProvider', lang, { model: recommended ?? 'Mira AI' })}
      </p>
      {error && <p className="text-[11px] text-red-400">{t('accountSwitchFailed', lang, { error })}</p>}
      <div className="flex justify-end gap-2">
        <SecondaryButton disabled={busy} onClick={dismiss} className="px-3 py-1.5 text-xs">{t('accountSwitchKeep', lang)}</SecondaryButton>
        <PrimaryButton disabled={busy} onClick={() => void confirm()} className="px-3 py-1.5 text-xs">{t('accountSwitchConfirm', lang)}</PrimaryButton>
      </div>
    </section>
  )
}
