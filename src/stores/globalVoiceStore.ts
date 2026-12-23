import { create } from 'zustand'
import type { GlobalVoicePhase, GlobalVoiceRegistration } from '@/lib/globalVoiceShortcut'
import type { SpeechCapabilities } from '@/services/speech'

export const useGlobalVoiceStore = create<{
  paused: boolean
  shortcutRecording: boolean
  phase: GlobalVoicePhase
  elapsedMs: number
  registration: GlobalVoiceRegistration
  consent: SpeechCapabilities | null
}>(() => ({ paused: false, shortcutRecording: false, phase: 'idle', elapsedMs: 0, registration: { enabled: false }, consent: null }))
