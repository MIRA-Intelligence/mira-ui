import { useEffect } from 'react'
import { connectDesktopTray } from '@/services/desktopTray'
import { AppLayout } from '@/components/layout/AppLayout'
import { GlobalVoice } from '@/components/agent/GlobalVoice'

export default function App() {
  useEffect(connectDesktopTray, [])
  return <><AppLayout /><GlobalVoice /></>
}
