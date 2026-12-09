import { Fragment } from 'react'
import { useConnectedEngine } from '@/hooks/useConnectedEngine'
import { t } from '@/i18n'
import { useSettingsStore, type Language } from '@/stores/settingsStore'
import { PrivateMemorySection } from './PrivateMemorySection'
import { SandboxNetworkSection } from './SandboxNetworkSection'
import { VaultSection } from './VaultSection'

type Props = { lang: Language; page: 'vault' | 'privacy' }

function ConnectionNotice({ lang }: { lang: Language }) {
  return <p role="status" className="text-sm text-[var(--color-text-muted)]">{t('settingsConnectEngine', lang)}</p>
}

export function EnginePrivacySettings(props: Props) {
  const offline = useSettingsStore((s) => s.engineStatus === 'unreachable' || s.engineAuthRejected)
  return offline ? <ConnectionNotice lang={props.lang} /> : <ConnectedSettings {...props} />
}

function ConnectedSettings({ lang, page }: Props) {
  const binding = useConnectedEngine()
  if (!binding) return <ConnectionNotice lang={lang} />
  if (page === 'vault') return <VaultSection key={binding.generation} engine={binding.engine} lang={lang} />
  return (
    <Fragment key={binding.generation}>
      <PrivateMemorySection engine={binding.engine} lang={lang} />
      <SandboxNetworkSection engine={binding.engine} lang={lang} />
    </Fragment>
  )
}
