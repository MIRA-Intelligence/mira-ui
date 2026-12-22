import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { t } from '@/i18n'
import { shouldOfferOnboarding, useAccountStore } from '@/stores/accountStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUiStore } from '@/stores/uiStore'
import { accountDisplayName } from './AccountBits'
import { MiraLoginFlow, PrimaryButton, SecondaryButton } from './MiraLoginFlow'
import { AcademyLink, WelcomeVideo } from './WelcomeVideo'

const welcomeSeenKey = 'mira.welcomeVideoSeen'

function hasSeenWelcome() {
  try { return localStorage.getItem(welcomeSeenKey) === '1' } catch { return false }
}

function rememberWelcome() {
  try { localStorage.setItem(welcomeSeenKey, '1') } catch { /* Storage can be disabled. */ }
}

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
  const [switching, setSwitching] = useState(false)
  const [introDismissed, setIntroDismissed] = useState(hasSeenWelcome)
  const desktopSetup = !!window.electronAPI && dialog === 'onboarding' && phase === 'signedOut' && deploymentMode !== 'teamServer'
  const showIntro = desktopSetup && !login && !introDismissed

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

  if (!dialog || deploymentMode === 'teamServer' || phase === 'disabled') return null

  const onboarding = dialog === 'onboarding'
  const me = phase === 'signedIn' ? account?.me ?? null : null
  // Onboarding while already signed in (e.g. after switching providers away):
  // offer Mira AI directly.
  const offerMiraAI = onboarding && me && !login

  const close = () => {
    if (showIntro) dismissIntro()
    closeDialog()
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
            {t(onboarding ? 'onboardingTitle' : 'accountSignInToMira', lang)}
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
        <div className={showIntro ? 'grid items-center min-[900px]:grid-cols-[minmax(0,1fr)_330px]' : undefined}>
          {showIntro && (
            <div className="min-w-0 p-5 min-[900px]:border-r border-[var(--color-border)]">
              <WelcomeVideo lang={lang} onComplete={rememberWelcome} />
            </div>
          )}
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
            {desktopSetup && !showIntro && !login && <AcademyLink lang={lang} />}
          </div>
        </div>
      </section>
    </div>
  )
}
