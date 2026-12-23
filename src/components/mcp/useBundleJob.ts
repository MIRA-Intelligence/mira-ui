import { useEffect, useState } from 'react'
import { fetchMcpBundleJob, type McpBundleJob } from '@/services/mcp'

// The MCP page owns its job even while the dialog is closed. Delivery cards
// use their own instance, optionally resuming a job from the conversation.
export function useBundleJob(signal?: AbortSignal, resumeJobId?: string) {
  const [job, setJob] = useState<McpBundleJob | null>(null)
  const [resume, setResume] = useState(resumeJobId)
  const [pollError, setPollError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [owner, setOwner] = useState(signal)

  // A forwarded URL can be reused. Never poll or adopt a previous engine's job.
  if (owner !== signal) {
    setOwner(signal)
    setJob(null)
    setResume(resumeJobId)
    setPollError(null)
    setSubmitting(false)
  }

  useEffect(() => {
    const id = job ? (job.state === 'running' ? job.id : undefined) : resume
    if (!signal || !id || pollError) return
    let cancelled = false
    const timer = setTimeout(async () => {
      if (signal.aborted) return
      try {
        const next = await fetchMcpBundleJob(id, signal)
        if (!cancelled && !signal.aborted) setJob(next)
      } catch (err) {
        if (!cancelled && !signal.aborted) setPollError(err instanceof Error ? err.message : String(err))
      }
    }, job ? 1000 : 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [job, pollError, signal, resume])

  return { job, setJob, resume, setResume, pollError, setPollError, submitting, setSubmitting }
}

export type BundleJobTracker = ReturnType<typeof useBundleJob>
