import { useEffect, useRef, useState } from 'react'
import type { ConnectedEngine } from '@/hooks/useConnectedEngine'
import { t } from '@/i18n'
import {
  discardMcpBundle,
  fetchMcpBundleJob,
  inspectMcpBundle,
  installMcpBundle,
  type McpBundleAttachment,
  type McpBundleJob,
  type McpBundlePlan,
} from '@/services/mcp'
import { useMcpStore } from '@/stores/mcpStore'
import type { Language } from '@/stores/settingsStore'
import { Field, inputClass, parsePairs, primaryButton, secondaryButton, textareaClass } from './McpFormFields'

interface Props {
  lang: Language
  engine: ConnectedEngine
  attachment?: McpBundleAttachment
  resumeJobId?: string
  onInstallError?: () => Promise<void>
  onInstalled?: (name: string) => void
}

/** The source picker differs, but inspection, consent and the install job are shared. */
export function BundleInstallForm({
  lang, engine: { signal }, attachment, resumeJobId, onInstalled, onInstallError,
}: Props) {
  const locked = useMcpStore((s) => s.locked)
  const adoptInstalled = useMcpStore((s) => s.adoptInstalled)
  const [file, setFile] = useState<File | null>(null)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [plan, setPlan] = useState<McpBundlePlan | null>(null)
  const [name, setName] = useState('')
  const registered = useMcpStore((s) => !!onInstalled && s.servers.some((server) => server.name === name.trim()))
  const [entry, setEntry] = useState('')
  const [env, setEnv] = useState('')
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [job, setJob] = useState<McpBundleJob | null>(null)
  const [resume, setResume] = useState(resumeJobId)
  const logRef = useRef<HTMLPreElement>(null)
  const stagedToken = useRef<string | null>(null)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (stagedToken.current && !signal.aborted) void discardMcpBundle(stagedToken.current, signal).catch(() => {})
    }
  }, [signal])

  // Only a confirmed install starts a job. Losing its status isn't an install failure.
  useEffect(() => {
    const id = job ? (job.state === 'running' ? job.id : undefined) : resume
    if (!id || error) return
    let cancelled = false
    const timer = setTimeout(async () => {
      if (signal.aborted) return
      try {
        const next = await fetchMcpBundleJob(id, signal)
        if (!cancelled && !signal.aborted) setJob(next)
      } catch (err) {
        if (!cancelled && !signal.aborted) setError(err instanceof Error ? err.message : String(err))
      }
    }, job ? 1000 : 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [job, error, signal, resume])

  useEffect(() => {
    // Replayed job snapshots can predate unrelated MCP configuration changes.
    if (job?.state === 'succeeded' && job.overview && !signal.aborted && !resume) {
      adoptInstalled(job.overview, job.name, job.test)
      onInstalled?.(job.name)
    }
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [job, adoptInstalled, onInstalled, signal, resume])

  // The config may have been saved even if the live agent could not reload it.
  useEffect(() => {
    if (job?.state === 'failed' && !attachment && !signal.aborted) {
      void useMcpStore.getState().load(signal)
    }
  }, [job, attachment, signal])

  const read = async () => {
    if (busy || locked || signal.aborted) return
    setBusy(true)
    setError(null)
    try {
      const next = await inspectMcpBundle(attachment ?? file ?? path.trim(), signal)
      if (signal.aborted) return
      if (!mounted.current) {
        void discardMcpBundle(next.token, signal).catch(() => {})
        return
      }
      stagedToken.current = next.token
      setName(next.name)
      setEntry(next.entry)
      setEnv(Object.entries(next.env).map(([key, value]) => `${key}=${value}`).join('\n'))
      setInputs({})
      setPlan(next)
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const back = () => {
    if (stagedToken.current && !signal.aborted) void discardMcpBundle(stagedToken.current, signal).catch(() => {})
    stagedToken.current = null
    setPlan(null)
    setJob(null)
    setResume(undefined)
    setError(null)
  }

  const install = async () => {
    if (!plan || !stagedToken.current || busy || locked || signal.aborted) return
    // Once submitted, closing the form must not discard a token being consumed.
    stagedToken.current = null
    setBusy(true)
    setError(null)
    try {
      const next = await installMcpBundle(plan.token, { name: name.trim(), entry, env: { ...parsePairs(env, '='), ...inputs } }, signal)
      if (!signal.aborted) setJob(next)
    } catch (err) {
      if (!signal.aborted) {
        stagedToken.current = plan.token
        setError(err instanceof Error ? err.message : String(err))
        await onInstallError?.()
      }
    } finally {
      setBusy(false)
    }
  }

  if (job || resume) {
    const log = job?.log.length ? (
      <pre ref={logRef} aria-label={t('mcpBundleLog', lang)} className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--color-bg-tertiary)] p-2 text-[11px]">
        {job.log.join('\n')}
      </pre>
    ) : null
    return (
      <>
        {(!job || job.state === 'running') && (error ? (
          <div role="alert" className="text-xs text-[var(--color-error-text)]">
            {t('mcpBundleStatusUnknown', lang)} {error}
            <button type="button" className={secondaryButton} onClick={() => setError(null)}>{t('deliveryRecheck', lang)}</button>
          </div>
        ) : <p role="status" className="text-xs text-[var(--color-text-muted)]">{t('mcpBundleInstallingHint', lang)}</p>)}
        {job?.state === 'succeeded' && (
          <p role="status" className="break-words text-xs">
            {t('mcpBundleInstalled', lang, { name: job.name })}
            {job.test && (job.test.ok
              ? ` · ${t('mcpTestOk', lang, { count: job.test.tools.length })}`
              : <span className="block text-[var(--color-error-text)]">{t('mcpBundleProbeFailed', lang)} {job.test.error}</span>)}
          </p>
        )}
        {job?.state === 'failed' && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-[var(--color-error-text)]">
            <div className="font-medium">{t('mcpBundleFailed', lang)}</div>
            <div className="break-words">{job.error}</div>
          </div>
        )}
        {attachment && job?.state === 'succeeded' && log ? (
          <details><summary className="cursor-pointer">{t('mcpBundleLog', lang)}</summary>{log}</details>
        ) : log}
        {job?.state === 'failed' && (
          <div className="flex justify-end">
            <button type="button" onClick={back} className={secondaryButton}>{t('mcpBundleBack', lang)}</button>
          </div>
        )}
      </>
    )
  }

  const alert = error && (
    <p role="alert" className="break-words text-xs text-[var(--color-error-text)]">
      {!plan && `${t('mcpBundleReadFailed', lang)} `}{error}
    </p>
  )
  if (!plan) {
    return (
      <>
        {!attachment && (
          <>
            <p className="text-xs text-[var(--color-text-muted)]">{t('mcpBundleHint', lang)}</p>
            <Field label={t('mcpBundleFile', lang)}>
              <input
                type="file"
                accept=".zip,application/zip"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="block w-full text-xs text-[var(--color-text-secondary)] file:mr-3 file:rounded-lg file:border file:border-[var(--color-border)] file:bg-transparent file:px-3 file:py-1.5 file:text-xs file:text-[var(--color-text-secondary)]"
              />
            </Field>
            <Field label={t('mcpBundlePath', lang)}>
              <input value={path} onChange={(e) => setPath(e.target.value)} disabled={!!file} placeholder="~/p2a/TISSUE-mcp.zip" className={inputClass} />
            </Field>
          </>
        )}
        {alert}
        {attachment && locked && <p className="text-xs">{t('mcpLocked', lang)}</p>}
        <div className="flex justify-end">
          <button
            type="button"
            data-testid={attachment && 'delivery-review'}
            disabled={locked || busy || (!attachment && !file && !path.trim())}
            onClick={() => void read()}
            className={primaryButton}
          >
            {busy ? t('mcpBundleReading', lang) : t(attachment ? 'deliveryReview' : 'mcpBundleRead', lang)}
          </button>
        </div>
      </>
    )
  }

  const ready = name.trim() && entry.trim() && plan.token && plan.inputs.every((item) => !item.required || inputs[item.key]?.trim())
  return (
    <>
      <p className="text-xs text-[var(--color-text-muted)]">
        {plan.source === 'manifest' ? t('mcpBundleFromManifest', lang) : t('mcpBundleInferred', lang)}
      </p>
      {plan.skipped_entries > 0 && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-[var(--color-notice-text)]">
          {t('mcpBundleSkipped', lang, { count: plan.skipped_entries })}
        </p>
      )}
      {!plan.requirements && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-[var(--color-notice-text)]">{t('mcpBundleNoRequirements', lang)}</p>
      )}
      <Field label={t('mcpName', lang)}>
        <input value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
      </Field>
      <Field label={t('mcpBundleEntry', lang)}>
        {plan.entry_candidates.length > 1 ? (
          <select value={entry} onChange={(e) => setEntry(e.target.value)} className={inputClass}>
            {plan.entry_candidates.map((candidate) => <option key={candidate} value={candidate}>{candidate}</option>)}
          </select>
        ) : (
          <div className="font-mono text-xs text-[var(--color-text-primary)]">{entry}</div>
        )}
      </Field>
      {plan.entry_candidates.length > 1 && <p className="-mt-2 text-[11px] text-[var(--color-notice-text)]">{t('mcpBundleEntryChoose', lang)}</p>}
      <dl className="grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-[var(--color-text-muted)]">{t('mcpBundlePython', lang)}</dt>
          <dd className="mt-0.5 font-mono text-[var(--color-text-primary)]">{plan.python || t('mcpBundlePythonDefault', lang)}</dd>
        </div>
        <div>
          <dt className="text-[var(--color-text-muted)]">{t('mcpBundleRequirements', lang)}</dt>
          <dd className="mt-0.5 font-mono break-all text-[var(--color-text-primary)]">{plan.requirements || t('mcpBundleNone', lang)}</dd>
        </div>
      </dl>
      <Field label={t('mcpEnv', lang)}>
        <textarea value={env} onChange={(e) => setEnv(e.target.value)} rows={2} className={textareaClass} />
      </Field>
      {plan.inputs.map((item) => (
        <Field key={item.key} label={`${item.label}${item.required ? ' *' : ''}`}>
          <input
            type={item.secret ? 'password' : 'text'}
            value={inputs[item.key] ?? ''}
            onChange={(e) => setInputs((prev) => ({ ...prev, [item.key]: e.target.value }))}
            className={inputClass}
          />
        </Field>
      ))}
      <p className="text-xs text-[var(--color-text-secondary)]">{t('mcpBundleTrust', lang)}</p>
      {alert}
      <div className="flex justify-end gap-2">
        <button type="button" disabled={busy} onClick={back} className={secondaryButton}>{t('mcpBundleBack', lang)}</button>
        {registered && onInstalled && (
          <button type="button" disabled={busy} onClick={() => onInstalled(name.trim())} className={secondaryButton}>
            {t('mcpViewInstalled', lang)}
          </button>
        )}
        <button type="button" data-testid={attachment && 'delivery-install'} disabled={locked || busy || !ready} onClick={() => void install()} className={primaryButton}>
          {busy ? t('mcpInstalling', lang) : t('mcpInstall', lang)}
        </button>
      </div>
    </>
  )
}
