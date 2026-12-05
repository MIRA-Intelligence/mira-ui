import { Fragment, useLayoutEffect, useState } from 'react'
import { hasEngineRole } from '@/lib/teamServerProtocol'
import { teamServerEndpoints } from '@/lib/teamServerUrl'
import type { EngineSettingsTarget } from '@/services/api'
import { tunnelEndpoints } from '@/services/remoteSsh'
import { useRemoteSshStore } from '@/stores/remoteSshStore'
import { useSettingsStore, type Language } from '@/stores/settingsStore'
import { useTeamServerStore } from '@/stores/teamServerStore'
import { PrivateMemorySection } from './PrivateMemorySection'
import { SandboxNetworkSection } from './SandboxNetworkSection'
import { VaultSection } from './VaultSection'

function connectedEngineKey(): string | null {
  const settings = useSettingsStore.getState()
  const { deploymentMode, apiUrl } = settings
  if (!apiUrl) return null
  if (deploymentMode === 'remoteSsh') {
    const ssh = useRemoteSshStore.getState().status
    if (settings.sshManuallyDisconnected || ssh.phase !== 'connected' ||
        ssh.host !== settings.sshHost.trim() || !ssh.localPort ||
        tunnelEndpoints(ssh.localPort).apiUrl !== apiUrl) return null
    return JSON.stringify([deploymentMode, ssh.host, apiUrl])
  }
  if (deploymentMode === 'teamServer') {
    const session = useTeamServerStore.getState()
    if (session.phase !== 'signedIn' || !session.origin || session.origin !== settings.serverUrl ||
        !session.user || !hasEngineRole(session.user) || teamServerEndpoints(session.origin).apiUrl !== apiUrl) return null
    return JSON.stringify([deploymentMode, apiUrl, session.user.name, session.sessionEpoch])
  }
  if (deploymentMode === 'localBundle' && settings.localEngineOperation) return null
  return JSON.stringify([deploymentMode, apiUrl])
}

export function EnginePrivacySettings({ lang }: { lang: Language }) {
  const [binding, setBinding] = useState<{ generation: number; engine: EngineSettingsTarget } | null>(null)
  useLayoutEffect(() => {
    let key: string | null = null
    let controller: AbortController | null = null
    let generation = 0
    // A forwarded port or Team Server URL can be reused. Invalidate pending
    // requests synchronously on disconnect, even between React renders.
    const update = () => {
      const next = connectedEngineKey()
      if (next === key) return
      key = next
      controller?.abort()
      if (next === null) {
        setBinding(null)
        return
      }
      controller = new AbortController()
      setBinding({
        generation: ++generation,
        engine: { apiUrl: useSettingsStore.getState().apiUrl, signal: controller.signal },
      })
    }
    const unsubscribe = [useSettingsStore.subscribe(update), useRemoteSshStore.subscribe(update), useTeamServerStore.subscribe(update)]
    update()
    return () => {
      unsubscribe.forEach((stop) => stop())
      controller?.abort()
    }
  }, [])

  if (!binding) return null
  return (
    <Fragment key={binding.generation}>
      <VaultSection engine={binding.engine} lang={lang} />
      <PrivateMemorySection engine={binding.engine} lang={lang} />
      <SandboxNetworkSection engine={binding.engine} lang={lang} />
    </Fragment>
  )
}
