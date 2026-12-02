import { useEffect, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@/i18n'
import { useOutboundConfirmStore } from '@/stores/outboundConfirmStore'
import { useSettingsStore } from '@/stores/settingsStore'

// A private session's agent wants to send something off this computer. The
// engine waits inside the tool call for this answer; closing the dialog or
// letting it expire is a deny.
export function OutboundConfirmDialog() {
  const lang = useSettingsStore((s) => s.language)
  const request = useOutboundConfirmStore((s) => s.queue[0])
  const respond = useOutboundConfirmStore((s) => s.respond)
  const expire = useOutboundConfirmStore((s) => s.expire)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!request) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [request])

  const secondsLeft = request ? Math.max(0, Math.ceil((request.expiresAt - now) / 1000)) : 0
  useEffect(() => {
    if (request && secondsLeft === 0) expire(request.id)
  }, [request, secondsLeft, expire])

  if (!request) return null
  // A private turn writing outside its own folder ("writing down"), or a
  // command the offline sandbox stopped that would run again outside it.
  const writeDown = request.kind === 'write'
  const unsandboxed = request.kind === 'unsandboxed'
  const titleKey = unsandboxed ? 'unsandboxedConfirmTitle' : writeDown ? 'writeDownConfirmTitle' : 'outboundConfirmTitle'
  // A remote MCP server is named by its URL: a third party on the internet.
  const remoteMcp = request.kind === 'mcp' && /^https?:\/\//i.test(request.target)
  const hintKey = unsandboxed ? 'unsandboxedConfirmHint' : writeDown ? 'writeDownConfirmHint'
    : remoteMcp ? 'outboundConfirmRemoteMcpHint' : 'outboundConfirmHint'

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      respond(request.id, false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/45 px-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="outbound-confirm-title"
      aria-describedby="outbound-confirm-hint"
      onKeyDown={onKeyDown}
    >
      <div className="w-full max-w-[520px] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] shadow-xl">
        <div className="px-4 py-3 border-b border-[var(--color-border)]">
          <h2 id="outbound-confirm-title" className="text-sm font-semibold text-[var(--color-text-primary)]">
            🔒 {t(titleKey, lang)}
          </h2>
          <p id="outbound-confirm-hint" className="mt-1 text-xs leading-relaxed text-[var(--color-text-secondary)]">
            {t(hintKey, lang)}
          </p>
        </div>

        <dl className="px-4 py-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
          <dt className="text-[var(--color-text-muted)]">{t('outboundConfirmTool', lang)}</dt>
          <dd className="font-mono text-[var(--color-text-primary)] break-all">{request.tool}</dd>
          <dt className="text-[var(--color-text-muted)]">{t('outboundConfirmTarget', lang)}</dt>
          <dd className="font-mono text-[var(--color-text-primary)] break-all">{request.target}</dd>
          {request.summary && (
            <>
              <dt className="text-[var(--color-text-muted)]">{t('outboundConfirmContent', lang)}</dt>
              <dd>
                <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--color-text-secondary)] max-h-40 overflow-y-auto">
                  {request.summary}
                </pre>
              </dd>
            </>
          )}
          {request.attachments.length > 0 && (
            <>
              <dt className="text-[var(--color-text-muted)]">{t('outboundConfirmAttachments', lang)}</dt>
              <dd className="font-mono text-[11px] text-[var(--color-text-secondary)] break-all">
                {request.attachments.map((path) => <div key={path}>{path}</div>)}
              </dd>
            </>
          )}
        </dl>

        <div className="px-4 py-3 border-t border-[var(--color-border)] flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--color-text-muted)]">
            {t('outboundConfirmExpires', lang, { seconds: secondsLeft })}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => respond(request.id, false)}
              className="h-7 px-3 rounded-md border border-[var(--color-border)] text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]"
            >
              {t(unsandboxed ? 'unsandboxedConfirmDeny' : 'outboundConfirmDeny', lang)}
            </button>
            <button
              type="button"
              onClick={() => respond(request.id, true)}
              className="h-7 px-3 rounded-md bg-[var(--color-accent)] text-xs font-medium text-white hover:opacity-90"
            >
              {t(unsandboxed ? 'unsandboxedConfirmAllow' : 'outboundConfirmAllow', lang)}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
