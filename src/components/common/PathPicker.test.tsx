import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PathDialog, PathInput } from './PathPicker'
import { createDirectory, listDirectory } from '@/services/fs'
import { useSettingsStore } from '@/stores/settingsStore'
import type { FsListing } from '@/types'

vi.mock('@/services/fs', () => ({
  listDirectory: vi.fn(),
  createDirectory: vi.fn(),
}))

const listDirectoryMock = vi.mocked(listDirectory)
const createDirectoryMock = vi.mocked(createDirectory)

function listing(patch: Partial<FsListing> & Pick<FsListing, 'path' | 'parent'>): FsListing {
  return { root: 'workspace', root_path: '/ws', entries: [], truncated: false, ...patch }
}

const ROOT = listing({
  path: '/ws',
  parent: null,
  entries: [
    { name: 'PRJ-0001', path: '/ws/PRJ-0001', kind: 'dir', size: null, hint: 'project' },
    { name: 'dicoms', path: '/ws/dicoms', kind: 'dir', size: null, hint: 'dicom' },
    { name: 'volume.nii.gz', path: '/ws/volume.nii.gz', kind: 'file', size: 2048, hint: 'nifti' },
  ],
})

const PROJECT = listing({
  path: '/ws/PRJ-0001',
  parent: '/ws',
  entries: [{ name: 'data', path: '/ws/PRJ-0001/data', kind: 'dir', size: null, hint: 'dicom' }],
})

const MIRA_ROOT: FsListing = {
  root: 'mira',
  root_path: '/home/u/.mira',
  path: '/home/u/.mira',
  parent: null,
  entries: [{ name: 'workspace', path: '/home/u/.mira/workspace', kind: 'dir', size: null, hint: null }],
  truncated: false,
}

beforeEach(() => {
  useSettingsStore.setState({ language: 'en' })
  listDirectoryMock.mockImplementation(async (params) => {
    if (params.root === 'mira') return MIRA_ROOT
    if (params.path === '/ws/PRJ-0001') return PROJECT
    return ROOT
  })
  createDirectoryMock.mockResolvedValue({ path: '/ws/new-folder' })
})

describe('PathInput', () => {
  it('commits the typed path on Enter', () => {
    const onChange = vi.fn()
    render(<PathInput value="data/raw" onChange={onChange} root="workspace" />)

    const input = screen.getByDisplayValue('data/raw')
    fireEvent.change(input, { target: { value: '/ws/PRJ-0001/data' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onChange).toHaveBeenCalledWith('/ws/PRJ-0001/data')
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('opens the dialog on Browse and renders entries with hint badges', async () => {
    render(<PathInput value="data/raw" onChange={vi.fn()} root="workspace" initialPath="/ws" />)

    fireEvent.click(screen.getByRole('button', { name: /Browse/ }))

    expect(await screen.findByTestId('fs-entry-PRJ-0001')).toBeTruthy()
    expect(screen.getByText('project')).toBeTruthy()
    expect(screen.getByText('dicom')).toBeTruthy()
    expect(screen.getByText('nifti')).toBeTruthy()
  })

  it('closes on Escape', async () => {
    render(<PathInput value="data/raw" onChange={vi.fn()} root="workspace" initialPath="/ws" />)

    fireEvent.click(screen.getByRole('button', { name: /Browse/ }))
    await screen.findByTestId('fs-entry-PRJ-0001')

    fireEvent.keyDown(document, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('PathDialog', () => {
  it('navigates up and through the breadcrumb', async () => {
    render(
      <PathDialog open root="workspace" initialPath="/ws/PRJ-0001" onSelect={vi.fn()} onClose={vi.fn()} />,
    )

    await screen.findByTestId('fs-entry-data')

    // The breadcrumb walks back to the workspace root.
    fireEvent.click(screen.getByTestId('path-crumb-0'))
    await waitFor(() =>
      expect(listDirectoryMock).toHaveBeenCalledWith(expect.objectContaining({ root: 'workspace', path: '/ws' })),
    )
    await screen.findByTestId('fs-entry-PRJ-0001')

    // Enter the project again, then walk up one level.
    fireEvent.doubleClick(screen.getByTestId('fs-entry-PRJ-0001'))
    await screen.findByTestId('fs-entry-data')
    fireEvent.click(screen.getByRole('button', { name: 'Up' }))

    await screen.findByTestId('fs-entry-PRJ-0001')
    expect(listDirectoryMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/ws' }))
  })

  it('enters a directory on double click', async () => {
    render(<PathDialog open root="workspace" initialPath="/ws" onSelect={vi.fn()} onClose={vi.fn()} />)

    fireEvent.doubleClick(await screen.findByTestId('fs-entry-PRJ-0001'))

    expect(await screen.findByTestId('fs-entry-data')).toBeTruthy()
    expect(listDirectoryMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/ws/PRJ-0001' }))
  })

  it('selects a highlighted directory', async () => {
    const onSelect = vi.fn()
    render(<PathDialog open root="workspace" initialPath="/ws" onSelect={onSelect} onClose={vi.fn()} />)

    fireEvent.click(await screen.findByTestId('fs-entry-PRJ-0001'))
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))

    expect(onSelect).toHaveBeenCalledWith('/ws/PRJ-0001')
  })

  it('selects the current directory when nothing is highlighted', async () => {
    const onSelect = vi.fn()
    render(<PathDialog open root="workspace" initialPath="/ws/PRJ-0001" onSelect={onSelect} onClose={vi.fn()} />)

    await screen.findByTestId('fs-entry-data')
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))

    expect(onSelect).toHaveBeenCalledWith('/ws/PRJ-0001')
  })

  it('switches roots', async () => {
    render(<PathDialog open root="workspace" initialPath="/ws" onSelect={vi.fn()} onClose={vi.fn()} />)

    await screen.findByTestId('fs-entry-PRJ-0001')
    fireEvent.click(screen.getByTestId('path-root-mira'))

    expect(await screen.findByTestId('fs-entry-workspace')).toBeTruthy()
    expect(listDirectoryMock).toHaveBeenLastCalledWith(expect.objectContaining({ root: 'mira', path: undefined }))
  })

  it('creates a folder and refreshes the listing', async () => {
    render(<PathDialog open root="workspace" initialPath="/ws" onSelect={vi.fn()} onClose={vi.fn()} />)

    await screen.findByTestId('fs-entry-PRJ-0001')
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    fireEvent.change(screen.getByPlaceholderText('Folder name'), { target: { value: 'new-folder' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(createDirectoryMock).toHaveBeenCalledWith({ root: 'workspace', path: '/ws', name: 'new-folder' }),
    )
    await waitFor(() => expect(listDirectoryMock).toHaveBeenCalledTimes(2))
  })

  it('keeps a service error inline and the dialog open', async () => {
    listDirectoryMock.mockRejectedValue(new Error('path is outside /ws'))

    render(<PathDialog open root="workspace" initialPath="/etc" onSelect={vi.fn()} onClose={vi.fn()} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('path is outside /ws')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})
