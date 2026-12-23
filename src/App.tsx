import { useEffect } from 'react'
import { resolveLanguage, useSettingsStore } from '@/stores/settingsStore'
import { connectDesktopTray } from '@/services/desktopTray'
import { AppLayout } from '@/components/layout/AppLayout'
import { GlobalVoice } from '@/components/agent/GlobalVoice'

export default function App() {
  const language = useSettingsStore(s => s.language)
  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  useEffect(() => {
    if (window.electronAPI?.systemLanguage) return
    const syncBrowserLanguage = () => {
      if (useSettingsStore.getState().languagePreference === 'system') {
        useSettingsStore.setState({ language: resolveLanguage('system') })
      }
    }
    window.addEventListener('languagechange', syncBrowserLanguage)
    return () => window.removeEventListener('languagechange', syncBrowserLanguage)
  }, [])

  useEffect(connectDesktopTray, [])
  return <><AppLayout /><GlobalVoice /></>
}
