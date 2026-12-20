import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LocalEngineUpdateModal } from './LocalEngineUpdateModal'
import { useSettingsStore } from '@/stores/settingsStore'

const initial = useSettingsStore.getState()

describe('LocalEngineUpdateModal', () => {
  beforeEach(() => {
    useSettingsStore.setState(initial, true)
  })

  it('renders nothing unless a local-bundle update is in progress', () => {
    useSettingsStore.setState({ deploymentMode: 'remoteManual' } as never)
    const { container } = render(<LocalEngineUpdateModal />)
    expect(container.firstChild).toBeNull()
  })

  it('shows the in-progress update state', () => {
    useSettingsStore.setState({
      deploymentMode: 'localBundle',
      localEngineOperation: 'update',
      localEnginePhase: 'updating',
      engineMessage: 'pulling wheels',
      localEngineExecutablePath: '/usr/local/bin/mira',
    } as never)
    render(<LocalEngineUpdateModal />)
    expect(screen.getByText('Updating local engine')).toBeInTheDocument()
    expect(screen.getByText('pulling wheels')).toBeInTheDocument()
    expect(screen.getByText(/usr\/local\/bin\/mira/)).toBeInTheDocument()
  })

  it.each([
    ['checking', '正在核对本机服务的配置和归属'],
    ['updating', '正在更新本机服务'],
    ['starting', '正在启动并验证新版本'],
  ])('shows the current update step in Chinese during %s', (phase, text) => {
    useSettingsStore.setState({
      language: 'zh', deploymentMode: 'localBundle', localEngineOperation: 'update', localEnginePhase: phase,
    } as never)
    render(<LocalEngineUpdateModal />)
    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it('shows the failed state and opens settings', () => {
    const openSettings = vi.fn()
    useSettingsStore.setState({
      deploymentMode: 'localBundle',
      localEngineOperation: 'update',
      localEnginePhase: 'error',
      openSettings,
    } as never)
    render(<LocalEngineUpdateModal />)
    expect(screen.getByText('Local engine update failed')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Open settings'))
    expect(openSettings).toHaveBeenCalled()
  })
})
