import { useEffect, useLayoutEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { t } from '@/i18n'
import { shouldOfferOnboarding, useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTeamServerStore } from '@/stores/teamServerStore'
import { useUiStore } from '@/stores/uiStore'
import { accountDisplayName } from './AccountBits'
import { MiraLoginFlow, PrimaryButton, SecondaryButton } from './MiraLoginFlow'
import { AcademyLink, WelcomeVideo } from './WelcomeVideo'
import { hasSeenWelcome, rememberWelcome, WELCOME_VIDEO_TAG } from './welcomeVideoHistory'

// First-run onboarding and the "Sign in to Mira" dialog. Onboarding opens on
// its own while the engine waits for a provider (setup_required with no
// runtime or no API key; the WebSocket stays closed then) and offers Mira
// sign-in or an own API key. Once closed it stays closed for the session.
export function MiraAccountDialog() {
  const lang = useSettingsStore((s) => s.language)
  const deploymentMode = useSettingsStore((s) => s.deploymentMode)
  const engineStatus = useSettingsStore((s) => s.engineStatus)
  const setupCode = useSettingsStore((s) => s.engineSetupCode)
  const dialog = useAccountStore((s) => s.dialog)
  const phase = useAccountStore((s) => s.phase)
  const account = useAccountStore((s) => s.account)
  const login = useAccountStore((s) => s.login)
  const dismissed = useAccountStore((s) => s.onboardingDismissed)
  const openDialog = useAccountStore((s) => s.openDialog)
  const closeDialog = useAccountStore((s) => s.closeDialog)
  const openProviders = useUiStore((s) => s.openProviders)
  const accountPrompt = useAccountStore((s) => s.switchOffer || s.redeemOpen)
  const teamLogin = useTeamServerStore((s) => s.login)
  const settingsOpen = useSettingsStore((s) => s.settingsOpen)
  const providersOpen = useUiStore((s) => s.providersOpen)
  const [switching, setSwitching] = useState(false)
  const [introDismissed, setIntroDismissed] = useState(false)
  const [videoAvailable, setVideoAvailable] = useState(false)
  const desktopSetup = !!window.electronAPI && dialog === 'onboarding' && phase === 'signedOut' && deploymentMode !== 'teamServer'
  // A working engine also covers API-key users without Mira account support.
  // Keep setup, sign-in and the highlights in the same modal slot.
  const configured = !!window.electronAPI && engineStatus === 'compatible' && !dialog && !dismissed
    && !login && !accountPrompt && !teamLogin && !settingsOpen && !providersOpen
  const eligible = !introDismissed && (configured || (desktopSetup && !login))

  // Recheck when returning from Settings (the video can finish there). Keep
  // the current end card open when playback itself marks the video as seen.
  useLayoutEffect(() => {
    setVideoAvailable(eligible && !hasSeenWelcome())
  }, [eligible])

  const showIntro = eligible && videoAvailable
  const highlights = showIntro && configured

  const dismissIntro = () => {
    rememberWelcome()
    setIntroDismissed(true)
  }

  useEffect(() => {
    if (desktopSetup && login && !introDismissed) dismissIntro()
  }, [desktopSetup, login, introDismissed])

  const wanted = shouldOfferOnboarding({ deploymentMode, engineStatus, setupCode, phase, dismissed })

  useEffect(() => {
    if (wanted && !useAccountStore.getState().dialog) openDialog('onboarding')
  }, [wanted, openDialog])

  // Set up some other way meanwhile (e.g. a key saved in Providers).
  useEffect(() => {
    if (dialog === 'onboarding' && engineStatus === 'compatible' && !login) closeDialog()
  }, [dialog, engineStatus, login, closeDialog])

  if (!highlights && (!dialog || deploymentMode === 'teamServer' || phase === 'disabled')) return null

  const onboarding = dialog === 'onboarding'
  const me = phase === 'signedIn' ? account?.me ?? null : null
  // Onboarding while already signed in (e.g. after switching providers away):
  // offer Mira AI directly.
  const offerMiraAI = onboarding && me && !login

  const close = () => {
    if (showIntro) dismissIntro()
    if (dialog) closeDialog()
  }

  const useOwnKey = () => {
    close()
    openProviders()
  }

  const switchToMiraAI = async () => {
    setSwitching(true)
    try {
      if (await useAccountStore.getState().useMiraAI()) closeDialog()
    } finally {
      setSwitching(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center">
      <div className="absolute inset-0 bg-[var(--color-overlay)]" />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="mira-account-dialog-title"
        className={cn(
          'relative max-h-[calc(100dvh-32px)] max-w-[calc(100vw-32px)] overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-2xl',
          showIntro ? 'w-[1120px]' : 'w-[440px]',
        )}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--color-border)]">
          <h2 id="mira-account-dialog-title" className="text-base font-semibold text-[var(--color-text-primary)]">
            {highlights
              ? t('welcomeHighlights', lang, { tag: WELCOME_VIDEO_TAG })
              : t(onboarding ? 'onboardingTitle' : 'accountSignInToMira', lang)}
          </h2>
          {showIntro && (
            <button type="button" className="ml-auto mr-5 text-sm text-[var(--color-text-secondary)] hover:underline" onClick={dismissIntro}>
              {t('welcomeSkip', lang)}
            </button>
          )}
          <button
            type="button"
            onClick={close}
            aria-label={t('cancel', lang)}
            className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors text-lg leading-none"
          >
            ✕
          </button>
        </div>
        {showIntro ? (
          <WelcomeVideo lang={lang} highlights={highlights}>
            {highlights ? (
              <>
                <PrimaryButton onClick={dismissIntro}>{t('welcomeTryNow', lang)}</PrimaryButton>
                <div className="text-center"><AcademyLink lang={lang} /></div>
              </>
            ) : (
              <>
                <MiraLoginFlow lang={lang} onDone={closeDialog} className="[&_button]:w-full" />
                <SecondaryButton onClick={useOwnKey}>{t('onboardingOwnKey', lang)}</SecondaryButton>
              </>
            )}
          </WelcomeVideo>
        ) : (
          <div className="p-5 space-y-4">
            {offerMiraAI ? (
              <>
                <p className="text-sm leading-relaxed text-[var(--color-text-secondary)]">
                  {t('onboardingSignedInBody', lang, { name: accountDisplayName(me, lang) })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <PrimaryButton disabled={switching} onClick={() => void switchToMiraAI()}>{t('onboardingUseMiraAI', lang)}</PrimaryButton>
                  <SecondaryButton onClick={useOwnKey}>{t('onboardingOwnKey', lang)}</SecondaryButton>
                </div>
              </>
            ) : (
              <>
                {onboarding && !login && (
                  <p className="text-sm leading-relaxed text-[var(--color-text-secondary)]">{t('onboardingBody', lang)}</p>
                )}
                <MiraLoginFlow lang={lang} onDone={closeDialog} />
                {onboarding && login?.status !== 'authorized' && (
                  <div className="pt-3 border-t border-[var(--color-border)]">
                    <button
                      type="button"
                      onClick={useOwnKey}
                      className="text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:underline"
                    >
                      {t('onboardingOwnKey', lang)}
                    </button>
                  </div>
                )}
              </>
            )}
            {desktopSetup && !login && <AcademyLink lang={lang} />}
          </div>
        )}
      </section>
    </div>
  )
}
