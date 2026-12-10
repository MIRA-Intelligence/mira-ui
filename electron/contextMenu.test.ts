import { describe, expect, it, vi } from 'vitest'
import { buildContextMenuTemplate } from './contextMenu'

const baseEditFlags = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canDelete: false,
  canSelectAll: true,
  canEditRichly: false,
}

describe('buildContextMenuTemplate', () => {
  it('returns an empty menu when nothing is editable, selected, or a link', () => {
    const items = buildContextMenuTemplate(
      { isEditable: false, selectionText: '   ', linkURL: '', editFlags: baseEditFlags },
      { copyText: vi.fn(), openExternal: vi.fn() },
    )
    expect(items).toEqual([])
  })

  it('offers Copy and Select All when non-editable text is selected', () => {
    const items = buildContextMenuTemplate(
      { isEditable: false, selectionText: 'important finding', linkURL: '', editFlags: { ...baseEditFlags, canCopy: true } },
      { copyText: vi.fn(), openExternal: vi.fn() },
    )
    expect(items.map((item) => item.role)).toEqual(['copy', 'selectAll'])
  })

  it('offers full editing actions inside editable inputs and textareas', () => {
    const items = buildContextMenuTemplate(
      {
        isEditable: true,
        selectionText: 'draft',
        linkURL: '',
        editFlags: { ...baseEditFlags, canUndo: true, canCut: true, canCopy: true, canPaste: true, canDelete: true },
      },
      { copyText: vi.fn(), openExternal: vi.fn() },
    )
    const roles = items.map((item) => item.role).filter(Boolean)
    expect(roles).toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll'])
  })

  it('adds Copy Link and Open Link for safe https URLs and ignores unsafe schemes', () => {
    const copyText = vi.fn()
    const openExternal = vi.fn()
    const items = buildContextMenuTemplate(
      { isEditable: false, selectionText: '', linkURL: 'https://example.org/paper', editFlags: baseEditFlags },
      { copyText, openExternal },
    )
    expect(items.map((item) => item.label)).toEqual(['Copy Link Address', 'Open Link in Browser'])
    items[0].click?.({} as never, undefined, {} as never)
    items[1].click?.({} as never, undefined, {} as never)
    expect(copyText).toHaveBeenCalledWith('https://example.org/paper')
    expect(openExternal).toHaveBeenCalledWith('https://example.org/paper')

    const unsafe = buildContextMenuTemplate(
      { isEditable: false, selectionText: '', linkURL: 'file:///etc/passwd', editFlags: baseEditFlags },
      { copyText: vi.fn(), openExternal: vi.fn() },
    )
    expect(unsafe).toEqual([])
  })
})
