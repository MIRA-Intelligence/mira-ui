import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { TrayAction, TrayState } from '../src/lib/desktopTray'

// Deliberately separate from the main preload. No engine, account or file APIs.
contextBridge.exposeInMainWorld('trayAPI', {
  action: (scope: string, action: TrayAction) => ipcRenderer.invoke('tray:action', scope, action),
  resize: (height: number) => ipcRenderer.send('tray:resize', height),
  listen: (callback: (state: TrayState, compose: boolean) => void) => {
    const receive = (_: IpcRendererEvent, state: TrayState, compose: boolean) => callback(state, compose)
    ipcRenderer.on('tray:update', receive)
    ipcRenderer.send('tray:ready')
    return () => ipcRenderer.removeListener('tray:update', receive)
  },
})
