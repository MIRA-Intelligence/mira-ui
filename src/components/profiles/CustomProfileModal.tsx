import { useEffect, useRef, useState } from 'react'
import { useProfilesStore } from '@/stores/profilesStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { MarkdownContent } from '@/components/common/MarkdownContent'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { AgentProfile } from '@/types'

interface CustomProfileModalProps {
  onActivateProfile: (profile: AgentProfile) => void
  onDeletedActiveProfile?: (deletedId: AgentProfile) => void
}

export function CustomProfileModal({
  onActivateProfile,
  onDeletedActiveProfile,
}: CustomProfileModalProps) {
  const lang = useSettingsStore((s) => s.language)
  const modalOpen = useProfilesStore((s) => s.modalOpen)
  const editingSlug = useProfilesStore((s) => s.editingSlug)
  const customProfiles = useProfilesStore((s) => s.customProfiles)
  const templates = useProfilesStore((s) => s.templates)
  const supported = useProfilesStore((s) => s.supported)
  const sessionAuto = useProfilesStore((s) => s.sessionAuto)
  const closeModal = useProfilesStore((s) => s.closeModal)
  const openCreateModal = useProfilesStore((s) => s.openCreateModal)
  const openEditModal = useProfilesStore((s) => s.openEditModal)
  const saveProfile = useProfilesStore((s) => s.saveProfile)
  const removeProfile = useProfilesStore((s) => s.removeProfile)

  const editingProfile = editingSlug
    ? customProfiles.find((p) => p.slug === editingSlug) ?? null
    : null

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [content, setContent] = useState('')
  const [editorTab, setEditorTab] = useState<'edit' | 'preview'>('edit')
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const initialized = useRef<string | null>(null)

  useEffect(() => {
    if (!modalOpen) {
      initialized.current = null
      return
    }
    // A late template fetch or reconnect must not replace an open draft.
    const key = editingSlug ?? ''
    if (initialized.current === key) return
    initialized.current = key
    setError(null)
    setConfirmDelete(false)
    setEditorTab('edit')
    if (editingProfile) {
      setName(editingProfile.name)
      setDescription(editingProfile.description)
      setContent(editingProfile.content)
    } else {
      setName('')
      setDescription('')
      setContent(lang === 'zh' ? templates.zh : templates.en)
    }
  }, [modalOpen, editingSlug, editingProfile, lang, templates])

  useEffect(() => {
    if (!modalOpen || saving) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeModal()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [modalOpen, closeModal, saving])

  if (!modalOpen) return null

  const handleSave = async () => {
    const cleanName = name.trim()
    const cleanContent = content.trim()
    if (!cleanName || !description.trim() || !cleanContent) {
      setError(
        lang === 'zh'
          ? '请填写名称、适用场景和 AGENTS.md 内容。'
          : 'Enter a name, description and AGENTS.md content.',
      )
      return
    }
    setSaving(true)
    setError(null)
    try {
      const saved = await saveProfile(
        { name: cleanName, description: description.trim(), content: cleanContent },
        editingSlug,
      )
      onActivateProfile(saved.id)
      closeModal()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!editingProfile) return
    setSaving(true)
    setError(null)
    try {
      const deletedId = editingProfile.id
      await removeProfile(editingProfile.slug)
      onDeletedActiveProfile?.(deletedId)
      closeModal()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      data-testid="custom-profile-modal"
      role="dialog"
      aria-modal="true"
      aria-label={t('customProfileModalTitle', lang)}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onMouseDown={(event) => {
        if (!saving && event.target === event.currentTarget) closeModal()
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-2xl text-[var(--color-text-primary)]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--color-border)] px-5 py-3.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm font-semibold truncate">{t('customProfileModalTitle', lang)}</h2>
          </div>
          <button
            type="button"
            aria-label={lang === 'zh' ? '关闭' : 'Close'}
            disabled={saving}
            onClick={closeModal}
            className="cursor-pointer rounded px-2 py-0.5 text-base text-[var(--color-text-muted)] hover:bg-[var(--color-bg-hover)] hover:text-[var(--color-text-primary)]"
          >
            ×
          </button>
        </div>

        {!supported ? (
          <div className="p-6 text-sm text-[var(--color-text-secondary)]">
            {t('customProfileUnsupported', lang)}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            {/* Existing custom profiles sidebar */}
            {customProfiles.length > 0 && (
              <aside className="w-full shrink-0 border-b border-[var(--color-border)] bg-[var(--color-bg-primary)]/40 p-3 sm:w-52 sm:border-b-0 sm:border-r overflow-y-auto">
                <button
                  type="button"
                  disabled={saving}
                  onClick={openCreateModal}
                  className={cn(
                    'mb-2 flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                    !editingProfile
                      ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                      : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]',
                  )}
                >
                  <span>+</span>
                  <span>{t('customProfileNew', lang)}</span>
                </button>
                <div className="space-y-1">
                  {customProfiles.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={saving}
                      onClick={() => openEditModal(item.slug)}
                      className={cn(
                        'block w-full cursor-pointer truncate rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                        editingProfile?.slug === item.slug
                          ? 'bg-[var(--color-accent)]/15 font-medium text-[var(--color-text-primary)]'
                          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]',
                      )}
                      title={item.description || item.name}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              </aside>
            )}

            {/* Main form */}
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                    {t('customProfileName', lang)} *
                  </span>
                  <input
                    data-testid="custom-profile-name-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t('customProfileNamePlaceholder', lang)}
                    maxLength={60}
                    className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-3 py-1.5 text-xs text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                    {t('customProfileDescription', lang)} *
                  </span>
                  <input
                    data-testid="custom-profile-description-input"
                    required
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={t('customProfileDescriptionPlaceholder', lang)}
                    aria-describedby={sessionAuto ? "auto-description-hint" : undefined}
                    maxLength={240}
                    className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-3 py-1.5 text-xs text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)]"
                  />
                </label>
              </div>
              {sessionAuto && (
                <p id="auto-description-hint" className="text-xs text-[var(--color-text-secondary)]">
                  {t('profileDescriptionNotice', lang)}
                </p>
              )}

              <div className="flex min-h-0 flex-1 flex-col space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--color-text-secondary)]">
                    {t('customProfileContent', lang)} *
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setContent(lang === 'zh' ? templates.zh : templates.en)}
                      className="cursor-pointer text-[11px] text-[var(--color-accent)] hover:underline"
                    >
                      {t('customProfileInsertTemplate', lang)}
                    </button>
                    <div className="inline-flex rounded-md border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setEditorTab('edit')}
                        className={cn(
                          'cursor-pointer rounded px-2 py-0.5 transition-colors',
                          editorTab === 'edit'
                            ? 'bg-[var(--color-accent)]/20 font-medium text-[var(--color-text-primary)]'
                            : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]',
                        )}
                      >
                        {t('customProfileEditTab', lang)}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditorTab('preview')}
                        className={cn(
                          'cursor-pointer rounded px-2 py-0.5 transition-colors',
                          editorTab === 'preview'
                            ? 'bg-[var(--color-accent)]/20 font-medium text-[var(--color-text-primary)]'
                            : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]',
                        )}
                      >
                        {t('customProfilePreviewTab', lang)}
                      </button>
                    </div>
                  </div>
                </div>

                {editorTab === 'edit' ? (
                  <textarea
                    data-testid="custom-profile-content-input"
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    rows={13}
                    spellCheck={false}
                    className="min-h-[240px] w-full flex-1 resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-3 font-mono text-xs leading-relaxed text-[var(--color-text-primary)] outline-none focus:border-[var(--color-accent)]"
                  />
                ) : (
                  <div className="min-h-[240px] flex-1 overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-3 text-xs leading-relaxed">
                    <MarkdownContent content={content || '*Empty*'} />
                  </div>
                )}

                {editingProfile?.path && (
                  <p className="font-mono text-[10px] text-[var(--color-text-muted)] truncate" title={editingProfile.path}>
                    {t('customProfilePathHint', lang, { path: editingProfile.path })}
                  </p>
                )}
              </div>

              {error && (
                <p role="alert" className="text-xs text-red-400">
                  {error}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-[var(--color-border)] px-5 py-3 shrink-0">
          <div>
            {editingProfile && !confirmDelete && (
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmDelete(true)}
                className="cursor-pointer rounded-lg border border-red-400/40 px-3 py-1.5 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-40"
              >
                {t('customProfileDelete', lang)}
              </button>
            )}
            {editingProfile && confirmDelete && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleDelete()}
                  className="cursor-pointer rounded-lg bg-red-500 px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
                >
                  {t('customProfileDeleteConfirm', lang)}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmDelete(false)}
                  className="cursor-pointer rounded-lg px-2 py-1.5 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                >
                  {t('cancel', lang)}
                </button>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={closeModal}
              className="cursor-pointer rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
            >
              {t('cancel', lang)}
            </button>
            {supported && (
              <button
                type="button"
                data-testid="custom-profile-save-btn"
                disabled={saving || !name.trim() || !description.trim() || !content.trim()}
                onClick={() => void handleSave()}
                className="cursor-pointer rounded-lg bg-[var(--color-accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
              >
                {saving ? t('customProfileSaving', lang) : t('customProfileSaveAndUse', lang)}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
