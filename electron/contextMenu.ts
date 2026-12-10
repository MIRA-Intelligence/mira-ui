import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'
import { isExternalWebUrl } from './externalLinks'

export interface ContextMenuActions {
  copyText: (text: string) => void
  openExternal: (url: string) => void
}

/**
 * Build a native Electron context menu for the renderer webContents.
 *
 * Renderer views that want custom right-click actions (such as Agent Chat's
 * "Ask Mira about selection" menu) call `event.preventDefault()` on DOM
 * `contextmenu`, which suppresses Electron's `context-menu` event. Everything
 * else (inputs, textareas, selected text in documents/settings, external links)
 * gets standard native Copy / Cut / Paste / Select All / Open Link items.
 */
export function buildContextMenuTemplate(
  params: Pick<ContextMenuParams, 'isEditable' | 'selectionText' | 'linkURL' | 'editFlags'>,
  actions: ContextMenuActions,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []
  const hasSelection = params.selectionText.trim().length > 0
  const safeLink = params.linkURL && isExternalWebUrl(params.linkURL) ? params.linkURL : null

  if (params.isEditable) {
    items.push(
      { role: 'undo', enabled: params.editFlags.canUndo },
      { role: 'redo', enabled: params.editFlags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: params.editFlags.canCut },
      { role: 'copy', enabled: params.editFlags.canCopy || hasSelection },
      { role: 'paste', enabled: params.editFlags.canPaste },
      { role: 'pasteAndMatchStyle', enabled: params.editFlags.canPaste },
      { role: 'delete', enabled: params.editFlags.canDelete },
      { type: 'separator' },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll },
    )
    return items
  }

  if (hasSelection) {
    items.push(
      { role: 'copy', enabled: true },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll },
    )
  }

  if (safeLink) {
    if (items.length > 0) items.push({ type: 'separator' })
    items.push(
      {
        label: 'Copy Link Address',
        click: () => actions.copyText(safeLink),
      },
      {
        label: 'Open Link in Browser',
        click: () => actions.openExternal(safeLink),
      },
    )
  }

  return items
}
