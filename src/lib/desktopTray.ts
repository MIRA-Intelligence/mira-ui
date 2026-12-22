export interface TrayPreferences {
  visible: boolean
  background: boolean
  quiet: boolean
  hideTitles: boolean
}

export function trayPreferences(raw: unknown, hadVoice: boolean): TrayPreferences {
  const value = raw as Partial<TrayPreferences> | null
  return {
    visible: typeof value?.visible === 'boolean' ? value.visible : true,
    background: typeof value?.background === 'boolean' ? value.background : hadVoice,
    quiet: value?.quiet === true,
    hideTitles: value?.hideTitles === true,
  }
}

export type TaskStatus = 'waiting' | 'running' | 'failed' | 'done' | 'stopped'
export interface TrayTask {
  id: string
  project: boolean
  title: string
  status: TaskStatus
  unread: boolean
}
export interface TrayState extends TrayPreferences {
  scope: string
  zh: boolean
  dark: boolean
  connected: boolean
  shortcut: string
  voice: 'off' | 'paused' | 'ready' | 'unavailable' | 'recording'
  seconds: number
  tasks: TrayTask[]
  last: string | null
}
export type TrayCommand = { type: 'quiet' | 'voice' | 'settings' | 'cancel' }
  | { type: 'open'; id: string }
  | { type: 'send'; text: string }
export type TrayAction = TrayCommand | { type: 'main' | 'close' | 'quit' }
export type TrayRequest = { scope: string; command: TrayCommand; requestId: number }
export type TrayReply = { requestId: number; ok: boolean }
