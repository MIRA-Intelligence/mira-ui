import { useEffect, useMemo, useState } from 'react'

import { SchemaForm, buildArguments, defaultsFor, type JsonSchema } from '@/components/mcp/SchemaForm'
import { answerInteraction } from '@/services/mcp'
import { useAgentStore } from '@/stores/agentStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type {
  AskUserInteraction,
  ConfirmToolInteraction,
  McpFormInteraction,
  UserInteractionRequest,
  UserQuestion,
} from '@/types'

type Answers = Record<string, string | string[]>

function initialAnswers(questions: UserQuestion[]): Answers {
  const answers: Answers = {}
  for (const question of questions) {
    if (question.default === undefined) continue
    answers[question.id] = Array.isArray(question.default)
      ? question.default
      : question.default
  }
  return answers
}

function answerText(question: UserQuestion, answers: Answers, custom: Record<string, string>): string | string[] | null {
  const customText = (custom[question.id] ?? '').trim()
  const selected = answers[question.id]
  if (question.kind === 'multi') {
    const values = Array.isArray(selected) ? selected : []
    return customText ? [...values, customText] : values
  }
  if (customText) return customText
  if (typeof selected === 'string' && selected.trim()) return selected
  return null
}

function QuestionBlock({
  question,
  value,
  custom,
  lang,
  onSelect,
  onCustom,
}: {
  question: UserQuestion
  value: string | string[] | undefined
  custom: string
  lang: 'zh' | 'en'
  onSelect: (value: string) => void
  onCustom: (value: string) => void
}) {
  const selected = new Set(Array.isArray(value) ? value : value ? [value] : [])
  return (
    <div className="space-y-2">
      <div>
        {question.header && (
          <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
            {question.header}
          </div>
        )}
        <div className="text-xs font-medium text-[var(--color-text-primary)]">{question.question}</div>
      </div>
      {question.kind !== 'text' && question.options.length > 0 && (
        <div className="space-y-1.5">
          {question.options.map((option) => {
            const active = selected.has(option.value)
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(option.value)}
                className={`flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
                  active
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10'
                    : 'border-[var(--color-border)] hover:bg-[var(--color-bg-hover)]'
                }`}
              >
                <span className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${
                  question.kind === 'multi' ? 'rounded-[3px]' : 'rounded-full'
                } ${active ? 'border-[var(--color-accent)] bg-[var(--color-accent)]' : 'border-[var(--color-border)]'}`}>
                  {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-xs text-[var(--color-text-primary)]">{option.label}</span>
                  {option.description && (
                    <span className="mt-0.5 block text-[10px] leading-relaxed text-[var(--color-text-muted)]">
                      {option.description}
                    </span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      )}
      {(question.kind === 'text' || question.allow_custom) && (
        <textarea
          value={custom}
          aria-label={lang === 'zh' ? `${question.question}的自定义答案` : `Custom answer for ${question.question}`}
          onChange={(event) => onCustom(event.target.value)}
          rows={2}
          placeholder={lang === 'zh' ? '也可以直接输入你的答案…' : 'Or type your own answer…'}
          className="w-full resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] px-3 py-2 text-xs outline-none focus:border-[var(--color-accent)]"
        />
      )}
    </div>
  )
}

function AskUserCard({
  interaction,
  sessionId,
  conversationId,
}: {
  interaction: AskUserInteraction
  sessionId: string
  conversationId: string
}) {
  const uiLang = useSettingsStore((state) => state.language)
  const lang = interaction.locale ?? (uiLang === 'zh' ? 'zh' : 'en')
  const [answers, setAnswers] = useState<Answers>(() => initialAnswers(interaction.questions))
  const [custom, setCustom] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setAnswers(initialAnswers(interaction.questions))
    setCustom({})
    setError(null)
  }, [interaction.interaction_id, interaction.questions])

  const complete = interaction.questions.every((question) => {
    if (question.required === false) return true
    const answer = answerText(question, answers, custom)
    return Array.isArray(answer) ? answer.length > 0 : Boolean(answer)
  })

  const submit = async () => {
    setPending(true)
    setError(null)
    const payloadAnswers: Answers = {}
    const payloadCustom: Record<string, string> = {}
    for (const question of interaction.questions) {
      const answer = answerText(question, answers, custom)
      if (answer !== null) payloadAnswers[question.id] = answer
      if ((custom[question.id] ?? '').trim()) payloadCustom[question.id] = custom[question.id].trim()
    }
    try {
      await answerInteraction(interaction.interaction_id, { answers: payloadAnswers, custom: payloadCustom })
      useAgentStore.getState().resolveUserInteraction(sessionId, interaction.interaction_id)
      useAgentStore.getState().addLog(conversationId, {
        id: `interaction-answer-${interaction.interaction_id}`,
        timestamp: new Date().toISOString(),
        content: JSON.stringify(payloadAnswers, null, 2),
        type: 'response',
        metadata: { _user: true, _interaction_answer: true },
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="mx-4 mb-3 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent)]/5 p-4">
      <div className="mb-3">
        <div className="text-xs font-semibold text-[var(--color-text-primary)]">
          {lang === 'zh' ? '需要你确认' : 'Your input is needed'}
        </div>
        {interaction.context && (
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">{interaction.context}</p>
        )}
      </div>
      <div className="space-y-4">
        {interaction.questions.map((question) => {
          const current = answers[question.id]
          return (
            <QuestionBlock
              key={question.id}
              question={question}
              value={current}
              custom={custom[question.id] ?? ''}
              lang={lang}
              onSelect={(value) => {
                setAnswers((existing) => {
                  if (question.kind !== 'multi') return { ...existing, [question.id]: value }
                  const values = new Set(Array.isArray(existing[question.id]) ? existing[question.id] as string[] : [])
                  if (values.has(value)) values.delete(value)
                  else values.add(value)
                  return { ...existing, [question.id]: [...values] }
                })
              }}
              onCustom={(value) => setCustom((existing) => ({ ...existing, [question.id]: value }))}
            />
          )
        })}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={!complete || pending}
          onClick={() => void submit()}
          className="rounded-md bg-[var(--color-accent)] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
        >
          {pending ? (lang === 'zh' ? '提交中…' : 'Submitting…') : (lang === 'zh' ? '提交并继续' : 'Submit and continue')}
        </button>
      </div>
      {error && <div className="mt-2 text-xs text-[var(--color-error)]">{error}</div>}
    </div>
  )
}

function McpFormCard({
  interaction,
  sessionId,
  conversationId,
}: {
  interaction: McpFormInteraction
  sessionId: string
  conversationId: string
}) {
  const uiLang = useSettingsStore((state) => state.language)
  const lang = interaction.locale ?? (uiLang === 'zh' ? 'zh' : 'en')
  const schema = interaction.schema as JsonSchema
  const initial = useMemo(
    () => ({ ...defaultsFor(schema), ...(interaction.prefill ?? {}) }),
    [interaction.interaction_id, schema, interaction.prefill],
  )
  const [values, setValues] = useState<Record<string, unknown>>(initial)
  const [rawMode, setRawMode] = useState(false)
  const [rawText, setRawText] = useState(() => JSON.stringify(initial, null, 2))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const destructive = interaction.annotations?.destructiveHint === true

  useEffect(() => {
    setValues(initial)
    setRawText(JSON.stringify(initial, null, 2))
    setRawMode(false)
    setError(null)
  }, [interaction.interaction_id, initial])

  const finish = async (response: Record<string, unknown>) => {
    setPending(true)
    setError(null)
    try {
      await answerInteraction(interaction.interaction_id, response)
      useAgentStore.getState().resolveUserInteraction(sessionId, interaction.interaction_id)
      useAgentStore.getState().addLog(conversationId, {
        id: `interaction-answer-${interaction.interaction_id}`,
        timestamp: new Date().toISOString(),
        content: `${interaction.server}/${interaction.tool}: ${JSON.stringify(response.arguments ?? response)}`,
        type: 'response',
        metadata: { _user: true, _interaction_answer: true },
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(false)
    }
  }

  const submit = async () => {
    try {
      let argumentsPayload: Record<string, unknown>
      if (rawMode) {
        const parsed = JSON.parse(rawText || '{}')
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(lang === 'zh' ? '参数必须是 JSON 对象' : 'Arguments must be a JSON object')
        }
        argumentsPayload = parsed as Record<string, unknown>
      } else {
        argumentsPayload = buildArguments(schema, values)
      }
      await finish({ arguments: argumentsPayload })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  return (
    <div className="mx-4 mb-3 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent)]/5 p-4">
      <div className="mb-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[var(--color-text-primary)]">
            {interaction.title || (lang === 'zh' ? '设置 MCP 参数' : 'Set MCP arguments')}
          </span>
          <span className="font-mono text-[10px] text-[var(--color-text-muted)]">
            {interaction.server}/{interaction.tool}
          </span>
        </div>
        {interaction.description && (
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">{interaction.description}</p>
        )}
        {destructive && (
          <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-700 dark:text-amber-300">
            {lang === 'zh' ? '这个工具可能修改数据，请确认参数后再提交。' : 'This tool may change data. Review the arguments before submitting.'}
          </p>
        )}
      </div>
      <div className="mb-2 flex justify-end">
        <button
          type="button"
          onClick={() => {
            if (!rawMode) setRawText(JSON.stringify(values, null, 2))
            setRawMode((current) => !current)
          }}
          className="text-[11px] text-[var(--color-accent)] underline"
        >
          {rawMode ? (lang === 'zh' ? '表单模式' : 'Form mode') : (lang === 'zh' ? 'JSON 模式' : 'JSON mode')}
        </button>
      </div>
      {rawMode ? (
        <textarea
          value={rawText}
          onChange={(event) => setRawText(event.target.value)}
          rows={8}
          spellCheck={false}
          className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-2 font-mono text-[11px]"
        />
      ) : (
        <SchemaForm
          schema={schema}
          values={values}
          onChange={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
          empty={<p className="text-[11px] text-[var(--color-text-muted)]">{lang === 'zh' ? '该工具不需要参数' : 'This tool takes no arguments'}</p>}
        />
      )}
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => void submit()}
          className="rounded-md bg-[var(--color-accent)] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
        >
          {pending ? (lang === 'zh' ? '提交中…' : 'Submitting…') : (lang === 'zh' ? '使用这些参数' : 'Use these arguments')}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => void finish({ cancelled: true })}
          className="rounded-md border border-[var(--color-border)] px-3 py-2 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
        >
          {lang === 'zh' ? '取消' : 'Cancel'}
        </button>
      </div>
      {error && <div className="mt-2 text-xs text-[var(--color-error)]">{error}</div>}
    </div>
  )
}

function ConfirmCard({
  interaction,
  sessionId,
  conversationId,
}: {
  interaction: ConfirmToolInteraction
  sessionId: string
  conversationId: string
}) {
  const uiLang = useSettingsStore((state) => state.language)
  const lang = interaction.locale ?? (uiLang === 'zh' ? 'zh' : 'en')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (approved: boolean) => {
    setPending(true)
    setError(null)
    try {
      await answerInteraction(interaction.interaction_id, { approved })
      useAgentStore.getState().resolveUserInteraction(sessionId, interaction.interaction_id)
      useAgentStore.getState().addLog(conversationId, {
        id: `interaction-answer-${interaction.interaction_id}`,
        timestamp: new Date().toISOString(),
        content: approved ? (lang === 'zh' ? '已允许执行' : 'Allowed') : (lang === 'zh' ? '已拒绝执行' : 'Denied'),
        type: 'response',
        metadata: { _user: true, _interaction_answer: true },
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="mx-4 mb-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4">
      <div className="text-xs font-semibold text-[var(--color-text-primary)]">{interaction.title}</div>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-text-secondary)]">{interaction.question}</p>
      {interaction.arguments && (
        <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-primary)] p-2 text-[10px]">
          {JSON.stringify(interaction.arguments, null, 2)}
        </pre>
      )}
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => void submit(true)}
          className="rounded-md bg-[var(--color-accent)] px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
        >
          {lang === 'zh' ? '允许执行' : 'Allow once'}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => void submit(false)}
          className="rounded-md border border-[var(--color-border)] px-3 py-2 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] disabled:opacity-50"
        >
          {lang === 'zh' ? '拒绝' : 'Deny'}
        </button>
      </div>
      {error && <div className="mt-2 text-xs text-[var(--color-error)]">{error}</div>}
    </div>
  )
}

export function UserInteractionPanel({
  sessionId,
  conversationId,
  interactions,
}: {
  sessionId: string
  conversationId: string
  interactions: UserInteractionRequest[]
}) {
  if (interactions.length === 0) return null
  return (
    <>
      {interactions.map((interaction) => {
        if (interaction.kind === 'question') {
          return (
            <AskUserCard
              key={interaction.interaction_id}
              interaction={interaction}
              sessionId={sessionId}
              conversationId={conversationId}
            />
          )
        }
        if (interaction.kind === 'mcp_form') {
          return (
            <McpFormCard
              key={interaction.interaction_id}
              interaction={interaction}
              sessionId={sessionId}
              conversationId={conversationId}
            />
          )
        }
        return (
          <ConfirmCard
            key={interaction.interaction_id}
            interaction={interaction}
            sessionId={sessionId}
            conversationId={conversationId}
          />
        )
      })}
    </>
  )
}
