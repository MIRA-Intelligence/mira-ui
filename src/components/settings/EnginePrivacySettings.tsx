import { Fragment } from 'react'
import { useConnectedEngine } from '@/hooks/useConnectedEngine'
import type { Language } from '@/stores/settingsStore'
import { PrivateMemorySection } from './PrivateMemorySection'
import { SandboxNetworkSection } from './SandboxNetworkSection'
import { VaultSection } from './VaultSection'

export function EnginePrivacySettings({ lang }: { lang: Language }) {
  const binding = useConnectedEngine()
  if (!binding) return null
  return (
    <Fragment key={binding.generation}>
      <VaultSection engine={binding.engine} lang={lang} />
      <PrivateMemorySection engine={binding.engine} lang={lang} />
      <SandboxNetworkSection engine={binding.engine} lang={lang} />
    </Fragment>
  )
}
