import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArtifactPreview } from '@/components/artifacts/ArtifactPreview'
import { detectArtifactKind } from '@/components/artifacts/detectKind'
import { BundleInstallForm } from '@/components/mcp/BundleInstallForm'
import { useConnectedEngine, type ConnectedEngine } from '@/hooks/useConnectedEngine'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { bundleContents, checkDelivery, deliveryFileUrl, downloadDelivery, type DeliveryAttachment } from '@/services/deliveries'
import { useAgentStore } from '@/stores/agentStore'
import type { Language } from '@/stores/settingsStore'

const statusLabels = {
  checking: 'deliveryChecking',
  unavailable: 'deliveryUnavailable',
  pending: 'deliveryPending',
  unverified: 'deliveryUnverified',
  verified: 'deliveryVerified',
  failed: 'deliveryFailed',
  missing: 'deliveryMissing',
  changed: 'deliveryChanged',
} as const

function fileSize(size: number) {
  if (size < 1024) return `${size} B`
  const unit = Math.min(4, Math.floor(Math.log2(size) / 10))
  return `${(size / 1024 ** unit).toFixed(1)} ${['B', 'KB', 'MB', 'GB', 'TB'][unit]}`
}

interface Props {
  sessionId: string
  lang: Language
}

class CardBoundary extends Component<{ children: ReactNode; lang: Language }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed
      ? <p role="alert" className="mt-2 text-xs">{t('deliveryUnavailable', this.props.lang)}</p>
      : this.props.children
  }
}

export function DeliveryCards({ sessionId, lang, files }: Props & { files: DeliveryAttachment[] }) {
  const binding = useConnectedEngine()
  if (!binding) return <p role="status" className="mt-2 text-xs">{t('settingsConnectEngine', lang)}</p>
  return files.map((file) => (
    <CardBoundary key={`${binding.generation}:${file.id}:${file.kind}:${file.sha256}`} lang={lang}>
      <DeliveryCard file={file} engine={binding.engine} sessionId={sessionId} lang={lang} />
    </CardBoundary>
  ))
}

type CardProps = Props & { file: DeliveryAttachment; engine: ConnectedEngine }

function BundleContents({ sessionId, lang, file, engine }: CardProps) {
  const [listing, setListing] = useState<Awaited<ReturnType<typeof bundleContents>> | 'error'>()
  useEffect(() => {
    let active = true
    void bundleContents(engine, sessionId, file).then(
      (data) => { if (active && !engine.signal.aborted) setListing(data) },
      () => { if (active && !engine.signal.aborted) setListing('error') },
    )
    return () => { active = false }
  }, [engine, file, sessionId])
  if (!listing) return <p>{t('artifactLoading', lang)}</p>
  if (listing === 'error') return <p role="alert">{t('deliveryUnavailable', lang)}</p>
  return (
    <div className="max-h-40 overflow-auto break-all font-mono text-[11px]">
      {listing.names.map((name, index) => <div key={index}><bdi>{name}</bdi></div>)}
      {listing.total > listing.names.length && <div>… (+{listing.total - listing.names.length})</div>}
    </div>
  )
}

function DeliveryCard({ sessionId, lang, file, engine }: CardProps) {
  const [expanded, setExpanded] = useState(false)
  const [status, setStatus] = useState<keyof typeof statusLabels>('checking')
  const [jobId, setJobId] = useState<string>()
  const [revision, setRevision] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState(false)
  // null = idle; an older engine may stream without a turn ID.
  const writer = useAgentStore((s) => s.streamingBySession[sessionId] ? s.activeTurnIdBySession[sessionId] ?? '' : null)
  const waitingForWriter = useRef(writer)
  const isBundle = file.kind === 'mcp_bundle'
  const unavailable = status === 'unavailable' || status === 'missing' || status === 'changed'
  const refresh = () => setRevision((value) => value + 1)

  useEffect(() => {
    let cancelled = false
    setStatus('checking')
    setDownloadError(false)
    void checkDelivery(engine, sessionId, file).then(
      (next) => {
        if (cancelled || engine.signal.aborted) return
        setJobId(next.jobId)
        setStatus(next.verification)
      },
      () => { if (!cancelled && !engine.signal.aborted) setStatus('unavailable') },
    )
    return () => { cancelled = true }
  }, [engine, sessionId, file, revision])

  // History can beat turn sync. Remember only the writer relevant to this
  // delivery, including a queued handover without an intervening idle event.
  useEffect(() => {
    const previous = waitingForWriter.current
    if (previous !== null && (writer === null || (previous && writer && writer !== previous))) {
      waitingForWriter.current = null
      if (status !== 'verified') refresh()
    } else if (status === 'pending') {
      waitingForWriter.current = writer
    }
  }, [writer, status])

  // Recheck after a refused download or install. Never retry the write itself.
  const checkAfterFailure = async () => {
    const current = await checkDelivery(engine, sessionId, file).catch(() => null)
    if (!engine.signal.aborted && current && current.verification !== status) {
      setStatus(current.verification)
    }
  }

  const download = async () => {
    if (downloading || engine.signal.aborted) return
    setDownloading(true)
    setDownloadError(false)
    try {
      await downloadDelivery(engine, sessionId, file)
    } catch {
      if (!engine.signal.aborted) {
        setDownloadError(true)
        await checkAfterFailure()
      }
    } finally {
      setDownloading(false)
    }
  }

  return (
    <article
      data-testid="delivery-card"
      aria-label={file.name}
      className="mt-2 max-w-lg space-y-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-xs leading-relaxed text-[var(--color-text-secondary)]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-40">
          <p className="break-all text-sm font-medium text-[var(--color-text-primary)]"><bdi>{file.name}</bdi></p>
          {file.path !== file.name && <p className="break-all font-mono text-[11px]"><bdi>{file.path}</bdi></p>}
          <p>
            {isBundle && `${t('deliveryBundle', lang)} · `}
            {fileSize(file.size)}
            {isBundle && file.python && ` · Python ${file.python}`}
          </p>
        </div>
        <button
          type="button"
          data-testid="delivery-download"
          disabled={unavailable || status === 'checking' || downloading}
          onClick={() => void download()}
          className="rounded-lg border border-[var(--color-border)] px-3 py-1.5 hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
        >
          {t('downloadArtifact', lang)}
        </button>
      </div>
      <details className="text-[var(--color-text-muted)]" onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary className="cursor-pointer">{t('deliveryFileDetails', lang)}</summary>
        <p className="select-text break-all font-mono text-[11px]">SHA-256 · {file.sha256}</p>
        {expanded && !unavailable && status !== 'checking' && (isBundle ? (
          <BundleContents engine={engine} sessionId={sessionId} file={file} lang={lang} />
        ) : ['text', 'markdown', 'csv', 'tsv', 'json'].includes(detectArtifactKind(file.name)) && file.size <= 2 * 1024 ** 2 && (
          <div className="max-h-64 overflow-auto">
            <ArtifactPreview bodyOnly path={file.name} url={deliveryFileUrl(engine, sessionId, file)} />
          </div>
        ))}
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <span role={unavailable ? 'alert' : 'status'} className={cn(
          status === 'verified' && 'text-[var(--color-success)]',
          (unavailable || status === 'failed') && 'text-[var(--color-error-text)]',
        )}>
          {t(isBundle && status === 'verified' ? 'deliveryWorkflowVerified' : statusLabels[status], lang)}
        </span>
        {status !== 'checking' && (unavailable || (isBundle && status !== 'verified') || downloadError) && (
          <button type="button" disabled={downloading} onClick={refresh} className="underline underline-offset-2">
            {t('deliveryRecheck', lang)}
          </button>
        )}
      </div>
      {downloadError && <p role="alert" className="text-[var(--color-error-text)]">{t('deliveryDownloadFailed', lang)}</p>}
      {isBundle && status === 'verified' && (
        <BundleInstallForm lang={lang} engine={engine} attachment={{ session_id: sessionId, id: file.id }}
          resumeJobId={jobId} onInstallError={checkAfterFailure} />
      )}
    </article>
  )
}
